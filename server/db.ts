import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountRole,
  Admin,
  AdminPermissions,
  AdminStatus,
  AnalyticsDateRange,
  AnalyticsSummary,
  BusinessHoursConfig,
  CannedResponse,
  Category,
  ChatMessage,
  Customer,
  CustomerDirectoryItem,
  FaqItem,
  HandoffLog,
  PublicAdminInfo,
  Room,
  RoomStatus,
  SenderType,
  SiteSettings,
  Tag,
  WidgetSessionResponse,
} from '../src/shared/types.ts';
import {
  ALL_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_BUSINESS_HOURS,
  DEFAULT_SITE_SETTINGS,
  isWithinBusinessHours,
} from '../src/shared/types.ts';
import {
  generateSessionToken,
  getCustomerVisibleAdminName,
  hashPassword,
  hashSessionToken,
  hasPermission,
  verifyPassword,
} from './auth.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'edgedesk.sqlite');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Cloudflare D1-compatible SQL schema
db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#4F46E5',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'เจ้าหน้าที่ซัพพอร์ต',
    account_role TEXT NOT NULL DEFAULT 'admin',
    email TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'online',
    category_ids_json TEXT NOT NULL DEFAULT '[]',
    permissions_json TEXT NOT NULL DEFAULT '{}',
    initials TEXT NOT NULL DEFAULT 'AD',
    avatar_color TEXT NOT NULL DEFAULT '#4F46E5',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    normalized_phone TEXT NOT NULL,
    normalized_full_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(normalized_phone);
  CREATE INDEX IF NOT EXISTS idx_customers_fullname ON customers(normalized_full_name);

  CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#4F46E5',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS customer_tags (
    customer_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (customer_id, tag_id),
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    category_id TEXT NOT NULL,
    assigned_admin_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at INTEGER NOT NULL,
    accepted_at INTEGER,
    resolved_at INTEGER,
    last_message_at INTEGER NOT NULL,
    last_message_preview TEXT NOT NULL DEFAULT '',
    unread_by_admin INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_rooms_customer ON rooms(customer_id);
  CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status, created_at);

  CREATE TABLE IF NOT EXISTS room_pins (
    admin_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (admin_id, room_id),
    FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS room_mutes (
    admin_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    muted_at INTEGER NOT NULL,
    PRIMARY KEY (admin_id, room_id),
    FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS site_settings (
    id TEXT PRIMARY KEY,
    site_name TEXT NOT NULL DEFAULT 'ZZChat',
    logo_url TEXT,
    primary_color TEXT NOT NULL DEFAULT '#4F46E5',
    secondary_color TEXT NOT NULL DEFAULT '#4F46E5',
    welcome_enabled INTEGER NOT NULL DEFAULT 1,
    welcome_message TEXT NOT NULL DEFAULT '',
    welcome_image_url TEXT,
    welcome_images_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    sender_type TEXT NOT NULL,
    sender_id TEXT,
    sender_name TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_customer ON messages(customer_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);

  CREATE TABLE IF NOT EXISTS canned_responses (
    id TEXT PRIMARY KEY,
    shortcut TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    category_id TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS handoff_logs (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    from_admin_id TEXT,
    to_admin_id TEXT,
    from_category_id TEXT,
    to_category_id TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS faqs (
    id TEXT PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    images_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_faqs_order ON faqs(is_active, sort_order, created_at);
`);

// Safe incremental migrations for existing databases
function runMigrations(): void {
  const cols = (db.prepare('PRAGMA table_info(admins)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes('username')) {
    db.exec("ALTER TABLE admins ADD COLUMN username TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('display_name')) {
    db.exec("ALTER TABLE admins ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('account_role')) {
    db.exec("ALTER TABLE admins ADD COLUMN account_role TEXT NOT NULL DEFAULT 'admin'");
  }
  if (!cols.includes('password_hash')) {
    db.exec("ALTER TABLE admins ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('permissions_json')) {
    db.exec("ALTER TABLE admins ADD COLUMN permissions_json TEXT NOT NULL DEFAULT '{}'");
  }

  // Migrate site_settings to include welcome_images_json, business hours, SLA, and auto-assign
  const settingCols = (db.prepare('PRAGMA table_info(site_settings)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!settingCols.includes('welcome_images_json')) {
    db.exec("ALTER TABLE site_settings ADD COLUMN welcome_images_json TEXT NOT NULL DEFAULT '[]'");
    const existingRow = db.prepare("SELECT welcome_image_url FROM site_settings WHERE id = 'default'").get() as
      | { welcome_image_url?: string | null }
      | undefined;
    if (existingRow?.welcome_image_url) {
      db.prepare("UPDATE site_settings SET welcome_images_json = ? WHERE id = 'default'").run(
        JSON.stringify([existingRow.welcome_image_url])
      );
    }
  }
  if (!settingCols.includes('business_hours_json')) {
    db.exec("ALTER TABLE site_settings ADD COLUMN business_hours_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!settingCols.includes('sla_warning_minutes')) {
    db.exec('ALTER TABLE site_settings ADD COLUMN sla_warning_minutes INTEGER NOT NULL DEFAULT 2');
  }
  if (!settingCols.includes('sla_breach_minutes')) {
    db.exec('ALTER TABLE site_settings ADD COLUMN sla_breach_minutes INTEGER NOT NULL DEFAULT 5');
  }
  if (!settingCols.includes('auto_assign_enabled')) {
    db.exec('ALTER TABLE site_settings ADD COLUMN auto_assign_enabled INTEGER NOT NULL DEFAULT 0');
  }

  // Migrate rooms for CSAT ratings
  const roomCols = (db.prepare('PRAGMA table_info(rooms)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!roomCols.includes('csat_rating')) {
    db.exec('ALTER TABLE rooms ADD COLUMN csat_rating INTEGER');
  }
  if (!roomCols.includes('csat_comment')) {
    db.exec("ALTER TABLE rooms ADD COLUMN csat_comment TEXT NOT NULL DEFAULT ''");
  }
  if (!roomCols.includes('csat_at')) {
    db.exec('ALTER TABLE rooms ADD COLUMN csat_at INTEGER');
  }

  // Migrate messages for Internal Notes (@mention) & rich attachments (PDF/doc/voice/video)
  const msgCols = (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!msgCols.includes('is_internal')) {
    db.exec('ALTER TABLE messages ADD COLUMN is_internal INTEGER NOT NULL DEFAULT 0');
  }
  if (!msgCols.includes('mentioned_admin_ids_json')) {
    db.exec("ALTER TABLE messages ADD COLUMN mentioned_admin_ids_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!msgCols.includes('attachment_url')) {
    db.exec('ALTER TABLE messages ADD COLUMN attachment_url TEXT');
  }
  if (!msgCols.includes('attachment_name')) {
    db.exec('ALTER TABLE messages ADD COLUMN attachment_name TEXT');
  }
  if (!msgCols.includes('attachment_mime')) {
    db.exec('ALTER TABLE messages ADD COLUMN attachment_mime TEXT');
  }
  if (!msgCols.includes('attachment_size')) {
    db.exec('ALTER TABLE messages ADD COLUMN attachment_size INTEGER');
  }

  // Migrate canned_responses for optional image attachment
  const cannedCols = (db.prepare('PRAGMA table_info(canned_responses)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!cannedCols.includes('image_url')) {
    db.exec('ALTER TABLE canned_responses ADD COLUMN image_url TEXT');
  }

  // Backfill username, display_name & permissions for any pre-existing rows
  const adminRows = db
    .prepare('SELECT id, username, name, display_name, account_role, password_hash, permissions_json FROM admins')
    .all() as any[];

  const legacyUsernameMap: Record<string, string> = {
    adm_pim: 'superadmin',
    adm_natt: 'admin',
    adm_kan: 'kan',
    adm_ton: 'ton',
  };
  const aliasMap: Record<string, string> = {
    adm_pim: 'แอดมินพิม',
    adm_natt: 'แอดมินณัฐ',
    adm_kan: 'แอดมินกานต์',
    adm_ton: 'แอดมินต้น',
  };

  for (const row of adminRows) {
    if (!row.display_name) {
      const alias = aliasMap[row.id] || `แอดมิน${String(row.name || '').trim().split(/\s+/)[0] || ''}`;
      db.prepare('UPDATE admins SET display_name = ? WHERE id = ?').run(alias, row.id);
    }
    if (!row.username) {
      const fallbackUser = legacyUsernameMap[row.id] || row.id.replace(/^adm_/, 'user_');
      db.prepare('UPDATE admins SET username = ? WHERE id = ?').run(fallbackUser, row.id);
    }
    if (row.id === 'adm_pim') {
      db.prepare('UPDATE admins SET account_role = ?, permissions_json = ? WHERE id = ?').run(
        'superadmin',
        JSON.stringify(ALL_PERMISSIONS),
        row.id
      );
      if (!row.password_hash) {
        db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword('123456'), row.id);
      }
    } else {
      if (!row.permissions_json || row.permissions_json === '{}') {
        db.prepare('UPDATE admins SET permissions_json = ? WHERE id = ?').run(
          JSON.stringify(row.account_role === 'superadmin' ? ALL_PERMISSIONS : DEFAULT_ADMIN_PERMISSIONS),
          row.id
        );
      }
      if (!row.password_hash) {
        db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword('123456'), row.id);
      }
    }
  }
}

runMigrations();

function ensureDefaultTestAccounts(): void {
  const now = Date.now();
  const allCatIds = (db.prepare('SELECT id FROM categories').all() as Array<{ id: string }>).map((c) => c.id);

  // Ensure superadmin account exists (superadmin:123456)
  const existingSuper = db.prepare("SELECT id, password_hash FROM admins WHERE LOWER(username) = 'superadmin'").get() as any;
  if (!existingSuper) {
    db.prepare(
      `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
       VALUES (?, 'superadmin', 'พิม', 'แอดมินพิม', 'Superadmin', 'superadmin', '', ?, 'online', ?, ?, 'SA', '#4F46E5', ?)`
    ).run(
      'adm_superadmin',
      hashPassword('123456'),
      JSON.stringify(allCatIds),
      JSON.stringify(ALL_PERMISSIONS),
      now
    );
  } else if (!existingSuper.password_hash) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword('123456'), existingSuper.id);
  }

  // Ensure standard test admin account exists (admin:123456)
  const existingAdmin = db.prepare("SELECT id, password_hash FROM admins WHERE LOWER(username) = 'admin'").get() as any;
  if (!existingAdmin) {
    const defaultCats = allCatIds.length > 0 ? allCatIds.slice(0, 2) : [];
    db.prepare(
      `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
       VALUES (?, 'admin', 'ณัฐ', 'แอดมินณัฐ', 'เจ้าหน้าที่ซัพพอร์ต', 'admin', '', ?, 'online', ?, ?, 'AD', '#D97706', ?)`
    ).run(
      'adm_test_admin',
      hashPassword('123456'),
      JSON.stringify(defaultCats),
      JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
      now
    );
  } else if (!existingAdmin.password_hash) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword('123456'), existingAdmin.id);
  }
}

export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function normalizeFullName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function makeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function seedTagsIfEmpty(): void {
  const tagCount = (db.prepare('SELECT COUNT(*) as c FROM tags').get() as { c: number }).c;
  if (tagCount > 0) return;
  const now = Date.now();
  const ins = db.prepare('INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, ?, ?)');
  ins.run('tag_vip', 'VIP', '#7C3AED', now);
  ins.run('tag_pending_pay', 'รอโอนเงิน', '#D97706', now);
  ins.run('tag_followup', 'ติดตามผล', '#0284C7', now);
  ins.run('tag_urgent', 'เคสด่วน', '#DC2626', now);
  ins.run('tag_regular', 'ลูกค้าประจำ', '#16A34A', now);

  // Attach sample tags if seeded customers exist
  const hasSomchai = db.prepare("SELECT id FROM customers WHERE id = 'cust_somchai'").get();
  if (hasSomchai) {
    db.prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)').run(
      'cust_somchai',
      'tag_vip',
      now
    );
    db.prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)').run(
      'cust_somchai',
      'tag_regular',
      now
    );
  }
  const hasSuda = db.prepare("SELECT id FROM customers WHERE id = 'cust_suda'").get();
  if (hasSuda) {
    db.prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)').run(
      'cust_suda',
      'tag_pending_pay',
      now
    );
  }
  const hasWichai = db.prepare("SELECT id FROM customers WHERE id = 'cust_wichai'").get();
  if (hasWichai) {
    db.prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)').run(
      'cust_wichai',
      'tag_followup',
      now
    );
  }
}

function seedIfEmpty(): void {
  const catCount = (db.prepare('SELECT COUNT(*) as c FROM categories').get() as { c: number }).c;
  if (catCount > 0) {
    seedTagsIfEmpty();
    return;
  }

  const now = Date.now();
  const minute = 60_000;
  const hour = 3_600_000;

  const insertCat = db.prepare(
    'INSERT INTO categories (id, name, description, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertCat.run('cat_general', 'สอบถามทั่วไป', 'ข้อมูลบริการ ราคา และคำถามทั่วไป', '#4F46E5', 1, now - 72 * hour);
  insertCat.run('cat_billing', 'ปัญหาการชำระเงิน', 'ใบเสร็จ โอนเงิน ตัดบัตร และขอคืนเงิน', '#D97706', 2, now - 72 * hour);
  insertCat.run('cat_tech', 'แจ้งปัญหาทางเทคนิค', 'บั๊ก ระบบล่ม การตั้งค่าและการเชื่อมต่อ', '#0284C7', 3, now - 72 * hour);
  insertCat.run('cat_order', 'ติดตามคำสั่งซื้อ', 'สถานะจัดส่ง เปลี่ยนที่อยู่ และเคลมสินค้า', '#16A34A', 4, now - 72 * hour);

  const insertAdmin = db.prepare(
    'INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const defaultHash = hashPassword('123456');
  insertAdmin.run(
    'adm_pim',
    'superadmin',
    'พิม',
    'แอดมินพิม',
    'หัวหน้าทีมซัพพอร์ต',
    'superadmin',
    '',
    defaultHash,
    'online',
    JSON.stringify(['cat_general', 'cat_billing', 'cat_tech', 'cat_order']),
    JSON.stringify(ALL_PERMISSIONS),
    'พ',
    '#4F46E5',
    now - 72 * hour
  );
  insertAdmin.run(
    'adm_natt',
    'admin',
    'ณัฐ',
    'แอดมินณัฐ',
    'เจ้าหน้าที่ซัพพอร์ต',
    'admin',
    '',
    defaultHash,
    'online',
    JSON.stringify(['cat_billing', 'cat_order', 'cat_general']),
    JSON.stringify({ ...DEFAULT_ADMIN_PERMISSIONS, canViewAnalytics: true }),
    'ณ',
    '#D97706',
    now - 72 * hour
  );
  insertAdmin.run(
    'adm_kan',
    'kan',
    'กานต์',
    'แอดมินกานต์',
    'วิศวกรซัพพอร์ตเทคนิค',
    'admin',
    '',
    defaultHash,
    'online',
    JSON.stringify(['cat_tech', 'cat_general']),
    JSON.stringify({ ...DEFAULT_ADMIN_PERMISSIONS, canAccessEmbedDemo: true }),
    'ก',
    '#0284C7',
    now - 72 * hour
  );
  insertAdmin.run(
    'adm_ton',
    'ton',
    'ต้น',
    'แอดมินต้น',
    'เจ้าหน้าที่บริการลูกค้า',
    'admin',
    '',
    defaultHash,
    'busy',
    JSON.stringify(['cat_general', 'cat_order']),
    JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
    'ต',
    '#16A34A',
    now - 72 * hour
  );

  const insertCanned = db.prepare(
    'INSERT INTO canned_responses (id, shortcut, title, content, category_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertCanned.run('can_hello', '/hello', 'ทักทายลูกค้า', 'สวัสดีครับ/ค่ะ ยินดีให้บริการครับ ไม่ทราบว่ามีเรื่องใดให้ทีมงานช่วยดูแลเพิ่มเติมไหมครับ', null, now - 70 * hour);
  insertCanned.run('can_slip', '/slip', 'ขอสลิปการโอนเงิน', 'รบกวนส่งภาพสลิปการโอนเงินหรือหมายเลขคำสั่งซื้อเข้ามาในแชทนี้ได้เลยนะครับ เดี๋ยวเจ้าหน้าที่ตรวจสอบยอดให้ทันทีครับ', 'cat_billing', now - 70 * hour);
  insertCanned.run('can_check', '/check', 'กำลังตรวจสอบข้อมูล', 'ได้รับข้อมูลเรียบร้อยแล้วครับ ขอเวลาตรวจสอบในระบบสักครู่ (ประมาณ 1-2 นาที) แล้วจะรีบแจ้งผลทันทีนะครับ', null, now - 70 * hour);
  insertCanned.run('can_transfer', '/transfer', 'แจ้งโอนแชตให้เจ้าหน้าที่เฉพาะทาง', 'เพื่อความรวดเร็วและแม่นยำ ขออนุญาตโอนแชตนี้ให้เจ้าหน้าที่เฉพาะทางดูแลต่อนะครับ ประวัติแชททั้งหมดจะถูกส่งต่อไปด้วยโดยไม่ต้องเล่าซ้ำครับ', null, now - 70 * hour);
  insertCanned.run('can_track', '/track', 'แจ้งอัปเดตพัสดุ', 'ตรวจสอบสถานะพัสดุล่าสุดเรียบร้อยแล้วครับ สินค้าอยู่ระหว่างนำจ่ายโดยขนส่ง และจะได้รับภายในวันนี้ครับ', 'cat_order', now - 70 * hour);
  insertCanned.run('can_close', '/close', 'ขอบคุณและปิดการสนทนา', 'ขอบคุณที่ติดต่อเข้ามานะครับ หากมีข้อสงสัยเพิ่มเติมสามารถทักแชทกลับมาได้ตลอดเวลาเลยครับ ประวัติการคุยจะยังอยู่ครบถ้วนครับ', null, now - 70 * hour);

  const insertCust = db.prepare(
    'INSERT INTO customers (id, first_name, last_name, phone, normalized_phone, normalized_full_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  insertCust.run('cust_somchai', 'สมชาย', 'ใจดี', '081-234-5678', normalizePhone('081-234-5678'), normalizeFullName('สมชาย', 'ใจดี'), now - 26 * hour, now - 5 * hour);
  insertCust.run('cust_suda', 'สุดา', 'รัตนโชติ', '089-456-1122', normalizePhone('089-456-1122'), normalizeFullName('สุดา', 'รัตนโชติ'), now - 4 * hour, now - 2 * minute);
  insertCust.run('cust_wichai', 'วิชัย', 'เจริญกิจ', '092-789-3344', normalizePhone('092-789-3344'), normalizeFullName('วิชัย', 'เจริญกิจ'), now - 18 * hour, now - 12 * minute);
  insertCust.run('cust_nipa', 'นิภา', 'สุวรรณภูมิ', '086-555-9080', normalizePhone('086-555-9080'), normalizeFullName('นิภา', 'สุวรรณภูมิ'), now - 36 * hour, now - 14 * hour);

  const insertRoom = db.prepare(
    'INSERT INTO rooms (id, customer_id, category_id, assigned_admin_id, status, created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertMsg = db.prepare(
    'INSERT INTO messages (id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );

  insertRoom.run('room_somchai_1', 'cust_somchai', 'cat_billing', 'adm_natt', 'resolved', now - 25 * hour, now - 25 * hour + 38_000, now - 24 * hour, now - 24 * hour, 'ขอบคุณมากครับ ได้รับใบกำกับภาษีเรียบร้อยแล้วครับ', 0);
  insertMsg.run('msg_s1', 'room_somchai_1', 'cust_somchai', 'customer', 'cust_somchai', 'สมชาย ใจดี', 'สวัสดีครับ ขอใบกำกับภาษีสำหรับคำสั่งซื้อ #ED-9402 หน่อยครับ', null, now - 25 * hour + 5_000);
  insertMsg.run('msg_s2', 'room_somchai_1', 'cust_somchai', 'system', null, 'ระบบ', 'แอดมินณัฐ เข้าร่วมการสนทนาแล้ว', null, now - 25 * hour + 38_000);
  insertMsg.run('msg_s3', 'room_somchai_1', 'cust_somchai', 'admin', 'adm_natt', 'แอดมินณัฐ', 'สวัสดีครับคุณสมชาย ตรวจสอบออเดอร์ #ED-9402 เรียบร้อยแล้วครับ ส่งไฟล์ใบกำกับภาษีเข้าอีเมลให้เรียบร้อยแล้วนะครับ', null, now - 24.5 * hour);
  insertMsg.run('msg_s4', 'room_somchai_1', 'cust_somchai', 'customer', 'cust_somchai', 'สมชาย ใจดี', 'ขอบคุณมากครับ ได้รับใบกำกับภาษีเรียบร้อยแล้วครับ', null, now - 24 * hour);

  insertRoom.run('room_suda_live', 'cust_suda', 'cat_billing', null, 'queued', now - 2 * minute, null, null, now - 2 * minute + 8_000, 'โอนเงินชำระแพ็กเกจรายปีไปแล้วแต่สถานะยังไม่ปรับเป็น Pro ค่ะ', 1);
  insertMsg.run('msg_su1', 'room_suda_live', 'cust_suda', 'customer', 'cust_suda', 'สุดา รัตนโชติ', 'สวัสดีค่ะ โอนเงินชำระแพ็กเกจรายปีไปแล้วเมื่อ 10 นาทีก่อน แต่สถานะยังไม่ปรับเป็น Pro ค่ะ ช่วยตรวจสอบให้หน่อยนะคะ', null, now - 2 * minute + 8_000);

  insertRoom.run('room_wichai_old', 'cust_wichai', 'cat_general', 'adm_pim', 'resolved', now - 18 * hour, now - 18 * hour + 45_000, now - 17 * hour, now - 17 * hour, 'เข้าใจขั้นตอนแล้วครับ เดี๋ยวลองนำไปติดตั้งดูครับ', 0);
  insertMsg.run('msg_w0', 'room_wichai_old', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'สอบถามครับ ตัว Widget แชทสามารถนำไปแปะบนเว็บ WordPress ได้ไหมครับ', null, now - 18 * hour + 4_000);
  insertMsg.run('msg_w0b', 'room_wichai_old', 'cust_wichai', 'admin', 'adm_pim', 'แอดมินพิม', 'ได้เลยครับ นำสคริปต์ <script> ไปวางก่อนปิดแท็ก </body> ได้ทันที สไตล์แยกด้วย Shadow DOM ไม่ตีกับธีม WordPress ครับ', null, now - 17.5 * hour);
  insertMsg.run('msg_w0c', 'room_wichai_old', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'เข้าใจขั้นตอนแล้วครับ เดี๋ยวลองนำไปติดตั้งดูครับ', null, now - 17 * hour);

  insertRoom.run('room_wichai_active', 'cust_wichai', 'cat_tech', 'adm_pim', 'active', now - 15 * minute, now - 14 * minute, null, now - 3 * minute, 'ติดตั้งสคริปต์แล้วครับ อยากให้ตั้งค่าเริ่มต้นเป็นโหมดมืดต้องเพิ่ม attribute อะไรครับ', 1);
  insertMsg.run('msg_w1', 'room_wichai_active', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'ติดตั้งสคริปต์แล้วครับ อยากให้ตั้งค่าเริ่มต้นเป็นโหมดมืดต้องเพิ่ม attribute อะไรครับ', null, now - 15 * minute);
  insertMsg.run('msg_w2', 'room_wichai_active', 'cust_wichai', 'system', null, 'ระบบ', 'แอดมินพิม เข้าร่วมการสนทนาแล้ว', null, now - 14 * minute);
  insertMsg.run('msg_w3', 'room_wichai_active', 'cust_wichai', 'admin', 'adm_pim', 'แอดมินพิม', 'ยินดีต้อนรับกลับครับคุณวิชัย สามารถเพิ่ม data-theme="dark" ในแท็ก script ได้เลยครับ หรือถ้าอยากให้ทีมเทคนิคช่วยเช็กเพิ่ม เดี๋ยวโอนแชตให้แอดมินกานต์ช่วยตรวจได้นะครับ', null, now - 12 * minute);
  insertMsg.run('msg_w4', 'room_wichai_active', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'ขอบคุณครับ ลองใส่แล้วขึ้นธีมมืดสวยมากครับ ช่วยโอนแชตให้ทีมเทคนิคเช็กเรื่อง CSP header นิดนึงได้ไหมครับ', null, now - 3 * minute);

  insertRoom.run('room_nipa_1', 'cust_nipa', 'cat_order', 'adm_ton', 'resolved', now - 15 * hour, now - 15 * hour + 52_000, now - 14 * hour, now - 14 * hour, 'ได้รับเลขพัสดุแล้วค่ะ ขอบคุณมากค่ะ', 0);
  insertMsg.run('msg_n1', 'room_nipa_1', 'cust_nipa', 'customer', 'cust_nipa', 'นิภา สุวรรณภูมิ', 'ขอเช็กเลขพัสดุของออเดอร์เมื่อวานหน่อยค่ะ', null, now - 15 * hour + 6_000);
  insertMsg.run('msg_n2', 'room_nipa_1', 'cust_nipa', 'admin', 'adm_ton', 'แอดมินต้น', 'เลขพัสดุของคุณนิภาคือ TH2026881920 ครับ ตอนนี้กำลังนำจ่ายโดยขนส่งครับ', null, now - 14.5 * hour);
  insertMsg.run('msg_n3', 'room_nipa_1', 'cust_nipa', 'customer', 'cust_nipa', 'นิภา สุวรรณภูมิ', 'ได้รับเลขพัสดุแล้วค่ะ ขอบคุณมากค่ะ', null, now - 14 * hour);

  seedTagsIfEmpty();
}

seedIfEmpty();
ensureDefaultTestAccounts();

// Normalize legacy default seed/system wording from "สาย" -> "แชต" without touching user-edited content
db.prepare(
  `UPDATE canned_responses
   SET title = 'แจ้งโอนแชตให้เจ้าหน้าที่เฉพาะทาง',
       content = 'เพื่อความรวดเร็วและแม่นยำ ขออนุญาตโอนแชตนี้ให้เจ้าหน้าที่เฉพาะทางดูแลต่อนะครับ ประวัติแชททั้งหมดจะถูกส่งต่อไปด้วยโดยไม่ต้องเล่าซ้ำครับ'
   WHERE id = 'can_transfer' AND title = 'แจ้งโอนสายเจ้าหน้าที่เฉพาะทาง'`
).run();
db.prepare(
  `UPDATE messages SET content = REPLACE(content, 'โอนสาย', 'โอนแชต') WHERE id IN ('msg_w3', 'msg_w4') AND content LIKE '%โอนสาย%'`
).run();
db.prepare(
  `UPDATE messages SET content = REPLACE(REPLACE(content, 'รับสาย', 'รับแชต'), 'โอนสาย', 'โอนแชต') WHERE sender_type = 'system' AND (content LIKE '%รับสาย%' OR content LIKE '%โอนสาย%')`
).run();

function ensureSiteSettingsRow(): void {
  const existing = db.prepare("SELECT id, site_name FROM site_settings WHERE id = 'default'").get() as
    | { id: string; site_name: string }
    | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO site_settings (id, site_name, logo_url, primary_color, secondary_color, welcome_enabled, welcome_message, welcome_image_url, updated_at)
       VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      DEFAULT_SITE_SETTINGS.siteName,
      DEFAULT_SITE_SETTINGS.logoUrl,
      DEFAULT_SITE_SETTINGS.primaryColor,
      DEFAULT_SITE_SETTINGS.secondaryColor,
      DEFAULT_SITE_SETTINGS.welcomeEnabled ? 1 : 0,
      DEFAULT_SITE_SETTINGS.welcomeMessage,
      DEFAULT_SITE_SETTINGS.welcomeImageUrl,
      Date.now()
    );
  } else if (existing.site_name === 'EdgeDesk' || existing.site_name === 'EdgeDesk Live Support') {
    db.prepare("UPDATE site_settings SET site_name = ?, updated_at = ? WHERE id = 'default'").run(
      DEFAULT_SITE_SETTINGS.siteName,
      Date.now()
    );
  }
}

ensureSiteSettingsRow();

function seedFaqsOnce(): void {
  const alreadySeeded = db.prepare("SELECT value FROM app_meta WHERE key = 'faqs_seeded'").get();
  if (alreadySeeded) return;
  const existingCount = (db.prepare('SELECT COUNT(*) as c FROM faqs').get() as { c: number }).c;
  if (existingCount === 0) {
    const now = Date.now();
    const ins = db.prepare(
      `INSERT INTO faqs (id, question, answer, images_json, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run(
      'faq_hours',
      'เวลาทำการและช่องทางติดต่อเจ้าหน้าที่',
      'ทีมงานพร้อมให้บริการและตอบแชททุกวัน เวลา 09:00 – 22:00 น.\nหากติดต่อนอกเวลาทำการ สามารถทิ้งข้อความไว้ได้เลย เจ้าหน้าที่จะรีบติดต่อกลับในเช้าวันถัดไปครับ',
      '[]',
      1,
      0,
      now - 3_000,
      now - 3_000
    );
    ins.run(
      'faq_payment',
      'วิธีชำระเงินและแจ้งโอนเงิน',
      'สามารถชำระเงินผ่านการโอนเข้าบัญชีธนาคาร หรือสแกน PromptPay ได้ทันที\nหลังจากโอนเรียบร้อยแล้ว รบกวนส่งภาพสลิปพร้อมชื่อ-เบอร์โทรเข้ามาในช่องแชทนี้ เพื่อให้เจ้าหน้าที่ยืนยันยอดภายใน 5 นาทีครับ',
      '[]',
      1,
      1,
      now - 2_000,
      now - 2_000
    );
    ins.run(
      'faq_shipping',
      'ระยะเวลาจัดส่งและวิธีเช็กเลขพัสดุ',
      'ตัดรอบจัดส่งสินค้าเวลา 14:00 น. ของทุกวัน\n• กรุงเทพฯ และปริมณฑล ได้รับภายใน 1–2 วันทำการ\n• ต่างจังหวัด ได้รับภายใน 2–3 วันทำการ\nสามารถพิมพ์หมายเลขคำสั่งซื้อในแชทนี้เพื่อให้เจ้าหน้าที่เช็กสถานะล่าสุดได้ทันทีครับ',
      '[]',
      1,
      2,
      now - 1_000,
      now - 1_000
    );
  }
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('faqs_seeded', '1')").run();
}

seedFaqsOnce();

// Row mappers
function mapCategory(row: any): Category {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: row.color,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function mapTag(row: any): Tag {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
  };
}

function mapAdmin(row: any): Admin {
  let categoryIds: string[] = [];
  let permissions: AdminPermissions = { ...DEFAULT_ADMIN_PERMISSIONS };
  try {
    categoryIds = JSON.parse(row.category_ids_json || '[]');
  } catch {
    categoryIds = [];
  }
  const accountRole: AccountRole = row.account_role === 'superadmin' ? 'superadmin' : 'admin';
  if (accountRole === 'superadmin') {
    permissions = { ...ALL_PERMISSIONS };
  } else {
    try {
      const parsed = JSON.parse(row.permissions_json || '{}');
      permissions = { ...DEFAULT_ADMIN_PERMISSIONS, ...parsed };
    } catch {
      permissions = { ...DEFAULT_ADMIN_PERMISSIONS };
    }
  }
  const displayName = (row.display_name || '').trim() || getCustomerVisibleAdminName({ name: row.name });
  return {
    id: row.id,
    username: row.username || row.id,
    name: row.name,
    displayName,
    role: row.role,
    accountRole,
    status: row.status as AdminStatus,
    categoryIds,
    permissions,
    hasPassword: Boolean(row.password_hash && row.password_hash.length > 0),
    initials: row.initials,
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
  };
}

export function toPublicAdmin(admin: Admin | null | undefined): PublicAdminInfo | null {
  if (!admin) return null;
  return {
    id: admin.id,
    displayName: getCustomerVisibleAdminName(admin),
    status: admin.status,
  };
}

export function sanitizeRoomForCustomer(room: Room): Room {
  const assigned =
    room.assignedAdmin && 'name' in room.assignedAdmin
      ? toPublicAdmin(room.assignedAdmin as Admin)
      : room.assignedAdmin ?? null;
  return {
    ...room,
    assignedAdmin: assigned,
    isPinned: undefined,
    isMuted: undefined,
  };
}

function getAllCustomerTagsMap(): Map<string, Tag[]> {
  const rows = db
    .prepare(
      `SELECT ct.customer_id, t.*
       FROM customer_tags ct
       JOIN tags t ON t.id = ct.tag_id
       ORDER BY ct.created_at ASC`
    )
    .all() as any[];
  const map = new Map<string, Tag[]>();
  for (const r of rows) {
    const arr = map.get(r.customer_id) || [];
    arr.push(mapTag(r));
    map.set(r.customer_id, arr);
  }
  return map;
}

function mapCustomer(row: any, tags: Tag[] = []): Customer {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    fullName: `${row.first_name} ${row.last_name}`.trim(),
    phone: row.phone,
    tags,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    totalRooms: typeof row.total_rooms === 'number' ? row.total_rooms : undefined,
  };
}

function mapMessage(row: any): ChatMessage {
  let mentionedAdminIds: string[] | undefined;
  if (typeof row.mentioned_admin_ids_json === 'string' && row.mentioned_admin_ids_json.trim() && row.mentioned_admin_ids_json !== '[]') {
    try {
      const parsed = JSON.parse(row.mentioned_admin_ids_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        mentionedAdminIds = parsed.map(String);
      }
    } catch {
      // ignore
    }
  }
  return {
    id: row.id,
    roomId: row.room_id,
    customerId: row.customer_id,
    senderType: row.sender_type as SenderType,
    senderId: row.sender_id ?? null,
    senderName: row.sender_name,
    content: row.content,
    imageUrl: row.image_url ?? null,
    attachmentUrl: row.attachment_url ?? null,
    attachmentName: row.attachment_name ?? null,
    attachmentMime: row.attachment_mime ?? null,
    attachmentSize: typeof row.attachment_size === 'number' ? row.attachment_size : null,
    isInternal: Boolean(row.is_internal),
    mentionedAdminIds,
    createdAt: row.created_at,
    roomCategoryName: row.room_category_name ?? undefined,
    roomCreatedAt: row.room_created_at ?? undefined,
  };
}

// --- Authentication (Username & Password) ---
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function getAuthStatus(): { needsSetup: boolean; envConfigured: boolean } {
  const envPass = (process.env.SUPERADMIN_PASSWORD || '').trim();
  return { needsSetup: false, envConfigured: Boolean(envPass) };
}

export function loginAdmin(
  usernameRaw: string,
  password: string
): { ok: true; token: string; admin: Admin } | { ok: false; error: string } {
  const username = usernameRaw.trim().toLowerCase();
  if (!username || !password) {
    return { ok: false, error: 'กรุณากรอกชื่อผู้ใช้ (Username) และรหัสผ่าน' };
  }

  // Check optional env override first (SUPERADMIN_PASSWORD takes precedence if configured)
  const envPass = (process.env.SUPERADMIN_PASSWORD || '').trim();
  const envUsername = (process.env.SUPERADMIN_USERNAME || 'superadmin').trim().toLowerCase();
  if (envPass && username === envUsername) {
    const a = Buffer.from(password);
    const b = Buffer.from(envPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      let existing = db.prepare('SELECT * FROM admins WHERE LOWER(username) = ?').get(username) as any;
      if (!existing) {
        const allCatIds = listCategories().map((c) => c.id);
        const id = `adm_${crypto.randomUUID().slice(0, 8)}`;
        db.prepare(
          `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
           VALUES (?, ?, 'Superadmin', 'แอดมินหลัก', 'Superadmin', 'superadmin', '', ?, 'online', ?, ?, 'SA', '#4F46E5', ?)`
        ).run(id, username, hashPassword(envPass), JSON.stringify(allCatIds), JSON.stringify(ALL_PERMISSIONS), Date.now());
        existing = db.prepare('SELECT * FROM admins WHERE id = ?').get(id);
      } else if (existing.account_role !== 'superadmin') {
        db.prepare("UPDATE admins SET account_role = 'superadmin', permissions_json = ? WHERE id = ?").run(
          JSON.stringify(ALL_PERMISSIONS),
          existing.id
        );
      }
      const token = createSession(existing.id);
      return { ok: true, token, admin: getAdminById(existing.id)! };
    }
  }

  const row = db.prepare('SELECT * FROM admins WHERE LOWER(username) = ?').get(username) as any;
  if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
    return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }

  const token = createSession(row.id);
  return { ok: true, token, admin: mapAdmin(row) };
}

export function createSession(adminId: string): string {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    adminId,
    now,
    now + SESSION_TTL_MS
  );
  return token;
}

export function getAdminBySessionToken(token: string | null | undefined): Admin | null {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT a.*
       FROM sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, now) as any;
  return row ? mapAdmin(row) : null;
}

export function revokeSession(token: string): void {
  const tokenHash = hashSessionToken(token);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function updateOwnProfile(
  adminId: string,
  input: { displayName?: string; status?: AdminStatus; name?: string }
): Admin | null {
  const existing = db.prepare('SELECT * FROM admins WHERE id = ?').get(adminId) as any;
  if (!existing) return null;
  const nextName = input.name !== undefined && input.name.trim() ? input.name.trim() : existing.name;
  const nextDisplay =
    input.displayName !== undefined && input.displayName.trim() ? input.displayName.trim() : existing.display_name;
  const nextStatus = input.status ?? existing.status;
  db.prepare('UPDATE admins SET name = ?, display_name = ?, status = ?, initials = ? WHERE id = ?').run(
    nextName,
    nextDisplay,
    nextStatus,
    makeInitials(nextName),
    adminId
  );
  return getAdminById(adminId);
}

export function changeOwnPassword(
  adminId: string,
  currentPassword: string,
  newPassword: string
): { ok: true; token: string; admin: Admin } | { ok: false; error: string } {
  const existing = db.prepare('SELECT * FROM admins WHERE id = ?').get(adminId) as any;
  if (!existing) return { ok: false, error: 'ไม่พบข้อมูลบัญชี' };

  const envPass = (process.env.SUPERADMIN_PASSWORD || '').trim();
  const envUsername = (process.env.SUPERADMIN_USERNAME || 'superadmin').trim().toLowerCase();
  const isEnvMatch =
    Boolean(envPass) &&
    String(existing.username).toLowerCase() === envUsername &&
    Buffer.from(currentPassword).length === Buffer.from(envPass).length &&
    crypto.timingSafeEqual(Buffer.from(currentPassword), Buffer.from(envPass));

  const isHashMatch = Boolean(existing.password_hash) && verifyPassword(currentPassword, existing.password_hash);
  if (!isHashMatch && !isEnvMatch) {
    return { ok: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  }
  if (!newPassword || newPassword.length < 6) {
    return { ok: false, error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร' };
  }

  const nextHash = hashPassword(newPassword);
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(nextHash, adminId);
  // Rotate sessions: revoke all previous tokens for this admin and issue a fresh token
  db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(adminId);
  const token = createSession(adminId);
  return { ok: true, token, admin: getAdminById(adminId)! };
}

// --- Categories CRUD ---
export function listCategories(): Category[] {
  return db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC').all().map(mapCategory);
}

export function createCategory(input: { name: string; description: string; color: string }): Category {
  const id = `cat_${crypto.randomUUID().slice(0, 8)}`;
  const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM categories').get() as { m: number }).m;
  const now = Date.now();
  db.prepare('INSERT INTO categories (id, name, description, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    input.name.trim(),
    input.description.trim(),
    input.color || '#4F46E5',
    maxOrder + 1,
    now
  );
  return mapCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
}

export function updateCategory(id: string, input: { name?: string; description?: string; color?: string }): Category | null {
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as any;
  if (!existing) return null;
  db.prepare('UPDATE categories SET name = ?, description = ?, color = ? WHERE id = ?').run(
    input.name !== undefined ? input.name.trim() : existing.name,
    input.description !== undefined ? input.description.trim() : existing.description,
    input.color !== undefined ? input.color : existing.color,
    id
  );
  return mapCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
}

export function deleteCategory(id: string): { ok: boolean; error?: string } {
  const roomCount = (db.prepare('SELECT COUNT(*) as c FROM rooms WHERE category_id = ?').get(id) as { c: number }).c;
  if (roomCount > 0) return { ok: false, error: 'ไม่สามารถลบหมวดหมู่ที่มีประวัติห้องแชทผูกอยู่ได้' };
  const totalCats = (db.prepare('SELECT COUNT(*) as c FROM categories').get() as { c: number }).c;
  if (totalCats <= 1) return { ok: false, error: 'ต้องมีหมวดหมู่อย่างน้อย 1 รายการในระบบ' };
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  return { ok: true };
}

// --- Tags & Customer Tags ---
export function listTags(): Tag[] {
  return db.prepare('SELECT * FROM tags ORDER BY created_at ASC').all().map(mapTag);
}

export function createTag(input: { name: string; color: string }): Tag {
  const id = `tag_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  db.prepare('INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    input.name.trim(),
    input.color || '#4F46E5',
    now
  );
  return mapTag(db.prepare('SELECT * FROM tags WHERE id = ?').get(id));
}

export function deleteTag(id: string): void {
  db.prepare('DELETE FROM tags WHERE id = ?').run(id);
}

export function setCustomerTags(customerId: string, tagIds: string[]): Tag[] {
  const now = Date.now();
  const tx = db.transaction((cid: string, tids: string[]) => {
    db.prepare('DELETE FROM customer_tags WHERE customer_id = ?').run(cid);
    const ins = db.prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)');
    for (const tid of tids) {
      ins.run(cid, tid, now);
    }
  });
  tx(customerId, tagIds);
  return getAllCustomerTagsMap().get(customerId) || [];
}

// --- Room Pins (per Admin) ---
export function getPinnedRoomIds(adminId: string): string[] {
  return (
    db.prepare('SELECT room_id FROM room_pins WHERE admin_id = ? ORDER BY pinned_at DESC').all(adminId) as Array<{
      room_id: string;
    }>
  ).map((r) => r.room_id);
}

export function toggleRoomPin(adminId: string, roomId: string): { isPinned: boolean; pinnedRoomIds: string[] } {
  const existing = db.prepare('SELECT 1 FROM room_pins WHERE admin_id = ? AND room_id = ?').get(adminId, roomId);
  if (existing) {
    db.prepare('DELETE FROM room_pins WHERE admin_id = ? AND room_id = ?').run(adminId, roomId);
    return { isPinned: false, pinnedRoomIds: getPinnedRoomIds(adminId) };
  }
  db.prepare('INSERT OR REPLACE INTO room_pins (admin_id, room_id, pinned_at) VALUES (?, ?, ?)').run(
    adminId,
    roomId,
    Date.now()
  );
  return { isPinned: true, pinnedRoomIds: getPinnedRoomIds(adminId) };
}

// --- Room Mutes (per Admin) ---
export function getMutedRoomIds(adminId: string): string[] {
  return (
    db.prepare('SELECT room_id FROM room_mutes WHERE admin_id = ? ORDER BY muted_at DESC').all(adminId) as Array<{
      room_id: string;
    }>
  ).map((r) => r.room_id);
}

export function toggleRoomMute(adminId: string, roomId: string): { isMuted: boolean; mutedRoomIds: string[] } {
  const existing = db.prepare('SELECT 1 FROM room_mutes WHERE admin_id = ? AND room_id = ?').get(adminId, roomId);
  if (existing) {
    db.prepare('DELETE FROM room_mutes WHERE admin_id = ? AND room_id = ?').run(adminId, roomId);
    return { isMuted: false, mutedRoomIds: getMutedRoomIds(adminId) };
  }
  db.prepare('INSERT OR REPLACE INTO room_mutes (admin_id, room_id, muted_at) VALUES (?, ?, ?)').run(
    adminId,
    roomId,
    Date.now()
  );
  return { isMuted: true, mutedRoomIds: getMutedRoomIds(adminId) };
}

// --- Site Branding, Unified Brand Color & Multi-Image Auto Welcome Settings ---
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_WELCOME_IMAGES = 10;

function parseWelcomeImages(row: any): string[] {
  const result: string[] = [];
  if (typeof row?.welcome_images_json === 'string' && row.welcome_images_json.trim()) {
    try {
      const parsed = JSON.parse(row.welcome_images_json);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const safe = sanitizeImageUrl(typeof item === 'string' ? item : null);
          if (safe && result.length < MAX_WELCOME_IMAGES) result.push(safe);
        }
      }
    } catch {
      // ignore invalid json
    }
  }
  if (result.length === 0 && row?.welcome_image_url) {
    const legacy = sanitizeImageUrl(row.welcome_image_url);
    if (legacy) result.push(legacy);
  }
  return result;
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function sanitizeBusinessHours(input: unknown): BusinessHoursConfig {
  const base: BusinessHoursConfig = {
    enabled: DEFAULT_BUSINESS_HOURS.enabled,
    timezoneOffsetMinutes: DEFAULT_BUSINESS_HOURS.timezoneOffsetMinutes,
    offlineMessage: DEFAULT_BUSINESS_HOURS.offlineMessage,
    schedule: DEFAULT_BUSINESS_HOURS.schedule.map((d) => ({ ...d })),
  };
  if (!input || typeof input !== 'object') return base;
  const raw = input as Record<string, unknown>;
  if (typeof raw.enabled === 'boolean') base.enabled = raw.enabled;
  if (typeof raw.timezoneOffsetMinutes === 'number' && Number.isFinite(raw.timezoneOffsetMinutes)) {
    base.timezoneOffsetMinutes = Math.max(-720, Math.min(840, Math.round(raw.timezoneOffsetMinutes)));
  }
  if (typeof raw.offlineMessage === 'string' && raw.offlineMessage.trim()) {
    base.offlineMessage = raw.offlineMessage.trim().slice(0, 2000);
  }
  if (Array.isArray(raw.schedule)) {
    const byDay = new Map<number, { day: number; enabled: boolean; start: string; end: string }>();
    for (const item of raw.schedule) {
      if (!item || typeof item !== 'object') continue;
      const d = Number((item as any).day);
      if (!Number.isInteger(d) || d < 0 || d > 6) continue;
      const start = HHMM_RE.test(String((item as any).start || '')) ? String((item as any).start) : '09:00';
      const end = HHMM_RE.test(String((item as any).end || '')) ? String((item as any).end) : '18:00';
      byDay.set(d, { day: d, enabled: Boolean((item as any).enabled), start, end });
    }
    base.schedule = [0, 1, 2, 3, 4, 5, 6].map((day) => byDay.get(day) ?? base.schedule[day]);
  }
  return base;
}

function mapSiteSettings(row: any): SiteSettings {
  if (!row) return { ...DEFAULT_SITE_SETTINGS, welcomeImages: [], businessHours: sanitizeBusinessHours(null) };
  const primary = HEX_COLOR_RE.test(row.primary_color || '')
    ? row.primary_color.toUpperCase()
    : DEFAULT_SITE_SETTINGS.primaryColor;
  const welcomeImages = parseWelcomeImages(row);
  let parsedBh: unknown = null;
  if (typeof row.business_hours_json === 'string' && row.business_hours_json.trim()) {
    try {
      parsedBh = JSON.parse(row.business_hours_json);
    } catch {
      parsedBh = null;
    }
  }
  const slaWarning = Math.max(1, Math.min(1440, Number(row.sla_warning_minutes ?? DEFAULT_SITE_SETTINGS.slaWarningMinutes) || 2));
  const slaBreach = Math.max(
    slaWarning,
    Math.min(1440, Number(row.sla_breach_minutes ?? DEFAULT_SITE_SETTINGS.slaBreachMinutes) || 5)
  );
  return {
    siteName: row.site_name || DEFAULT_SITE_SETTINGS.siteName,
    logoUrl: row.logo_url || null,
    primaryColor: primary,
    secondaryColor: primary,
    welcomeEnabled: Boolean(row.welcome_enabled),
    welcomeMessage: row.welcome_message ?? '',
    welcomeImageUrl: welcomeImages[0] ?? null,
    welcomeImages,
    businessHours: sanitizeBusinessHours(parsedBh),
    slaWarningMinutes: slaWarning,
    slaBreachMinutes: slaBreach,
    autoAssignEnabled: Boolean(row.auto_assign_enabled),
    updatedAt: row.updated_at || Date.now(),
  };
}

export function getSiteSettings(): SiteSettings {
  const row = db.prepare("SELECT * FROM site_settings WHERE id = 'default'").get();
  return mapSiteSettings(row);
}

export function updateSiteSettings(input: {
  siteName?: string;
  logoUrl?: string | null;
  primaryColor?: string;
  secondaryColor?: string;
  welcomeEnabled?: boolean;
  welcomeMessage?: string;
  welcomeImageUrl?: string | null;
  welcomeImages?: string[];
  businessHours?: BusinessHoursConfig;
  slaWarningMinutes?: number;
  slaBreachMinutes?: number;
  autoAssignEnabled?: boolean;
}): { ok: true; siteSettings: SiteSettings } | { ok: false; error: string } {
  const current = getSiteSettings();

  const nextSiteName =
    input.siteName !== undefined ? input.siteName.trim().slice(0, 60) : current.siteName;
  if (!nextSiteName) {
    return { ok: false, error: 'กรุณาระบุชื่อเว็บไซต์หรือชื่อระบบ' };
  }

  let nextPrimary = current.primaryColor;
  if (input.primaryColor !== undefined) {
    const clean = input.primaryColor.trim().toUpperCase();
    if (!HEX_COLOR_RE.test(clean)) {
      return { ok: false, error: 'รูปแบบสีธีมไม่ถูกต้อง ต้องเป็นรหัส HEX เช่น #4F46E5' };
    }
    nextPrimary = clean;
  }

  // Unified single color for both Light & Dark UI
  const nextSecondary = nextPrimary;

  const nextLogoUrl = input.logoUrl !== undefined ? sanitizeImageUrl(input.logoUrl) : current.logoUrl;
  const nextWelcomeEnabled = input.welcomeEnabled !== undefined ? Boolean(input.welcomeEnabled) : current.welcomeEnabled;
  const nextWelcomeMessage =
    input.welcomeMessage !== undefined ? input.welcomeMessage.trim().slice(0, 2000) : current.welcomeMessage;

  let nextWelcomeImages = current.welcomeImages;
  if (Array.isArray(input.welcomeImages)) {
    nextWelcomeImages = input.welcomeImages
      .map((u) => sanitizeImageUrl(typeof u === 'string' ? u : null))
      .filter((u): u is string => Boolean(u))
      .slice(0, MAX_WELCOME_IMAGES);
  } else if (input.welcomeImageUrl !== undefined) {
    const single = sanitizeImageUrl(input.welcomeImageUrl);
    nextWelcomeImages = single ? [single] : [];
  }
  const nextWelcomeImageUrl = nextWelcomeImages[0] ?? null;

  const nextBusinessHours =
    input.businessHours !== undefined ? sanitizeBusinessHours(input.businessHours) : current.businessHours;
  const nextSlaWarning =
    typeof input.slaWarningMinutes === 'number' && Number.isFinite(input.slaWarningMinutes)
      ? Math.max(1, Math.min(1440, Math.round(input.slaWarningMinutes)))
      : current.slaWarningMinutes;
  const rawSlaBreach =
    typeof input.slaBreachMinutes === 'number' && Number.isFinite(input.slaBreachMinutes)
      ? Math.max(1, Math.min(1440, Math.round(input.slaBreachMinutes)))
      : current.slaBreachMinutes;
  const nextSlaBreach = Math.max(nextSlaWarning, rawSlaBreach);
  const nextAutoAssign =
    input.autoAssignEnabled !== undefined ? Boolean(input.autoAssignEnabled) : current.autoAssignEnabled;

  const now = Date.now();
  db.prepare(
    `UPDATE site_settings
     SET site_name = ?, logo_url = ?, primary_color = ?, secondary_color = ?,
         welcome_enabled = ?, welcome_message = ?, welcome_image_url = ?, welcome_images_json = ?,
         business_hours_json = ?, sla_warning_minutes = ?, sla_breach_minutes = ?, auto_assign_enabled = ?,
         updated_at = ?
     WHERE id = 'default'`
  ).run(
    nextSiteName,
    nextLogoUrl,
    nextPrimary,
    nextSecondary,
    nextWelcomeEnabled ? 1 : 0,
    nextWelcomeMessage,
    nextWelcomeImageUrl,
    JSON.stringify(nextWelcomeImages),
    JSON.stringify(nextBusinessHours),
    nextSlaWarning,
    nextSlaBreach,
    nextAutoAssign ? 1 : 0,
    now
  );

  return { ok: true, siteSettings: getSiteSettings() };
}

// --- Frequently Asked Questions (FAQ Auto-Reply) ---
const MAX_FAQ_IMAGES = 6;

function parseFaqImages(rawJson: unknown): string[] {
  const result: string[] = [];
  if (typeof rawJson === 'string' && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const safe = sanitizeImageUrl(typeof item === 'string' ? item : null);
          if (safe && result.length < MAX_FAQ_IMAGES) result.push(safe);
        }
      }
    } catch {
      // ignore invalid json
    }
  }
  return result;
}

function mapFaq(row: any): FaqItem {
  return {
    id: row.id,
    question: row.question || '',
    answer: row.answer || '',
    imageUrls: parseFaqImages(row.images_json),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: Number(row.created_at ?? Date.now()),
    updatedAt: Number(row.updated_at ?? Date.now()),
  };
}

export function listFaqs(activeOnly = false): FaqItem[] {
  const sql = activeOnly
    ? 'SELECT * FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC'
    : 'SELECT * FROM faqs ORDER BY sort_order ASC, created_at ASC';
  return db.prepare(sql).all().map(mapFaq);
}

export function createFaq(input: {
  question: string;
  answer?: string;
  imageUrls?: string[];
  isActive?: boolean;
}): { ok: true; faq: FaqItem } | { ok: false; error: string } {
  const question = (input.question || '').trim().slice(0, 200);
  const answer = (input.answer || '').trim().slice(0, 2000);
  const imageUrls = Array.isArray(input.imageUrls)
    ? input.imageUrls
        .map((u) => sanitizeImageUrl(typeof u === 'string' ? u : null))
        .filter((u): u is string => Boolean(u))
        .slice(0, MAX_FAQ_IMAGES)
    : [];

  if (!question) {
    return { ok: false, error: 'กรุณาระบุหัวข้อคำถามที่พบบ่อย' };
  }
  if (!answer && imageUrls.length === 0) {
    return { ok: false, error: 'กรุณาระบุคำตอบหรือแนบรูปภาพคำตอบอย่างน้อย 1 รายการ' };
  }

  const maxSortRow = db.prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM faqs').get() as { m: number };
  const nextOrder = Number(maxSortRow?.m ?? -1) + 1;
  const now = Date.now();
  const id = `faq_${crypto.randomUUID().slice(0, 10)}`;

  db.prepare(
    `INSERT INTO faqs (id, question, answer, images_json, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    question,
    answer,
    JSON.stringify(imageUrls),
    input.isActive === false ? 0 : 1,
    nextOrder,
    now,
    now
  );

  return { ok: true, faq: mapFaq(db.prepare('SELECT * FROM faqs WHERE id = ?').get(id)) };
}

export function updateFaq(
  id: string,
  input: {
    question?: string;
    answer?: string;
    imageUrls?: string[];
    isActive?: boolean;
    sortOrder?: number;
  }
): { ok: true; faq: FaqItem } | { ok: false; error: string } {
  const existingRow = db.prepare('SELECT * FROM faqs WHERE id = ?').get(id);
  if (!existingRow) {
    return { ok: false, error: 'ไม่พบคำถามที่พบบ่อยที่ต้องการแก้ไข' };
  }
  const current = mapFaq(existingRow);

  const nextQuestion = input.question !== undefined ? input.question.trim().slice(0, 200) : current.question;
  const nextAnswer = input.answer !== undefined ? input.answer.trim().slice(0, 2000) : current.answer;
  const nextImageUrls = Array.isArray(input.imageUrls)
    ? input.imageUrls
        .map((u) => sanitizeImageUrl(typeof u === 'string' ? u : null))
        .filter((u): u is string => Boolean(u))
        .slice(0, MAX_FAQ_IMAGES)
    : current.imageUrls;
  const nextIsActive = input.isActive !== undefined ? Boolean(input.isActive) : current.isActive;
  const nextSortOrder =
    typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
      ? Math.max(0, Math.floor(input.sortOrder))
      : current.sortOrder;

  if (!nextQuestion) {
    return { ok: false, error: 'กรุณาระบุหัวข้อคำถามที่พบบ่อย' };
  }
  if (!nextAnswer && nextImageUrls.length === 0) {
    return { ok: false, error: 'กรุณาระบุคำตอบหรือแนบรูปภาพคำตอบอย่างน้อย 1 รายการ' };
  }

  const now = Date.now();
  db.prepare(
    `UPDATE faqs
     SET question = ?, answer = ?, images_json = ?, is_active = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextQuestion, nextAnswer, JSON.stringify(nextImageUrls), nextIsActive ? 1 : 0, nextSortOrder, now, id);

  return { ok: true, faq: mapFaq(db.prepare('SELECT * FROM faqs WHERE id = ?').get(id)) };
}

export function reorderFaqs(ids: string[]): FaqItem[] {
  const cleanIds = ids.filter((id) => typeof id === 'string' && id.trim().length > 0);
  const now = Date.now();
  const tx = db.transaction((orderedIds: string[]) => {
    const stmt = db.prepare('UPDATE faqs SET sort_order = ?, updated_at = ? WHERE id = ?');
    orderedIds.forEach((id, idx) => {
      stmt.run(idx, now, id);
    });
  });
  tx(cleanIds);
  return listFaqs(false);
}

export function deleteFaq(id: string): boolean {
  const result = db.prepare('DELETE FROM faqs WHERE id = ?').run(id);
  return result.changes > 0;
}

// --- Admins CRUD ---
export function listAdmins(): Admin[] {
  return db.prepare('SELECT * FROM admins ORDER BY account_role DESC, created_at ASC').all().map(mapAdmin);
}

export function getAdminById(id: string): Admin | null {
  const row = db.prepare('SELECT * FROM admins WHERE id = ?').get(id);
  return row ? mapAdmin(row) : null;
}

export function createAdmin(input: {
  username: string;
  name: string;
  displayName?: string;
  role: string;
  accountRole: AccountRole;
  password: string;
  status: AdminStatus;
  categoryIds: string[];
  permissions?: Partial<AdminPermissions>;
  avatarColor?: string;
}): { ok: true; admin: Admin } | { ok: false; error: string } {
  const username = input.username.trim().toLowerCase();
  if (!username || !/^[a-z0-9._-]{2,32}$/.test(username)) {
    return { ok: false, error: 'ชื่อผู้ใช้ (Username) ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 2-32 ตัว (ไม่มีเว้นวรรค)' };
  }
  if (!input.password || input.password.length < 6) {
    return { ok: false, error: 'กรุณากำหนดรหัสผ่านอย่างน้อย 6 ตัวอักษร' };
  }
  const dup = db.prepare('SELECT id FROM admins WHERE LOWER(username) = ?').get(username);
  if (dup) return { ok: false, error: 'ชื่อผู้ใช้นี้ถูกใช้งานแล้วในระบบ' };

  const id = `adm_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const cleanName = input.name.trim() || username;
  const displayName = (input.displayName || '').trim() || getCustomerVisibleAdminName({ name: cleanName });
  const perms: AdminPermissions =
    input.accountRole === 'superadmin'
      ? { ...ALL_PERMISSIONS }
      : { ...DEFAULT_ADMIN_PERMISSIONS, ...(input.permissions || {}) };

  db.prepare(
    `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    username,
    cleanName,
    displayName,
    input.role.trim() || (input.accountRole === 'superadmin' ? 'Superadmin' : 'เจ้าหน้าที่ซัพพอร์ต'),
    input.accountRole,
    hashPassword(input.password),
    input.status || 'online',
    JSON.stringify(input.categoryIds || []),
    JSON.stringify(perms),
    makeInitials(cleanName),
    input.avatarColor || '#4F46E5',
    now
  );
  return { ok: true, admin: getAdminById(id)! };
}

export function updateAdmin(
  id: string,
  input: {
    username?: string;
    name?: string;
    displayName?: string;
    role?: string;
    accountRole?: AccountRole;
    password?: string;
    status?: AdminStatus;
    categoryIds?: string[];
    permissions?: Partial<AdminPermissions>;
    avatarColor?: string;
  }
): { ok: true; admin: Admin } | { ok: false; error: string } {
  const existing = db.prepare('SELECT * FROM admins WHERE id = ?').get(id) as any;
  if (!existing) return { ok: false, error: 'ไม่พบแอดมิน' };

  const nextUsername = input.username !== undefined ? input.username.trim().toLowerCase() : existing.username;
  if (!nextUsername || !/^[a-z0-9._-]{2,32}$/.test(nextUsername)) {
    return { ok: false, error: 'ชื่อผู้ใช้ (Username) ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 2-32 ตัว' };
  }
  if (nextUsername !== String(existing.username).toLowerCase()) {
    const dup = db.prepare('SELECT id FROM admins WHERE LOWER(username) = ? AND id != ?').get(nextUsername, id);
    if (dup) return { ok: false, error: 'ชื่อผู้ใช้นี้ถูกใช้งานแล้วโดยบัญชีอื่น' };
  }

  const nextAccountRole: AccountRole = input.accountRole ?? (existing.account_role === 'superadmin' ? 'superadmin' : 'admin');
  if (existing.account_role === 'superadmin' && nextAccountRole !== 'superadmin') {
    const supCount = (db.prepare("SELECT COUNT(*) as c FROM admins WHERE account_role = 'superadmin'").get() as { c: number }).c;
    if (supCount <= 1) {
      return { ok: false, error: 'ต้องมีบัญชี Superadmin อย่างน้อย 1 บัญชีในระบบ' };
    }
  }

  let nextPasswordHash = existing.password_hash;
  if (input.password !== undefined && input.password.trim().length > 0) {
    if (input.password.length < 6) {
      return { ok: false, error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร' };
    }
    nextPasswordHash = hashPassword(input.password);
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextDisplay =
    input.displayName !== undefined ? input.displayName.trim() || getCustomerVisibleAdminName({ name: nextName }) : existing.display_name;

  let currentPerms: AdminPermissions = { ...DEFAULT_ADMIN_PERMISSIONS };
  try {
    currentPerms = { ...DEFAULT_ADMIN_PERMISSIONS, ...JSON.parse(existing.permissions_json || '{}') };
  } catch {
    currentPerms = { ...DEFAULT_ADMIN_PERMISSIONS };
  }
  const nextPerms: AdminPermissions =
    nextAccountRole === 'superadmin'
      ? { ...ALL_PERMISSIONS }
      : input.permissions
        ? { ...currentPerms, ...input.permissions }
        : currentPerms;

  db.prepare(
    `UPDATE admins
     SET username = ?, name = ?, display_name = ?, role = ?, account_role = ?, password_hash = ?,
         status = ?, category_ids_json = ?, permissions_json = ?, initials = ?, avatar_color = ?
     WHERE id = ?`
  ).run(
    nextUsername,
    nextName,
    nextDisplay,
    input.role !== undefined ? input.role.trim() : existing.role,
    nextAccountRole,
    nextPasswordHash,
    input.status !== undefined ? input.status : existing.status,
    input.categoryIds !== undefined ? JSON.stringify(input.categoryIds) : existing.category_ids_json,
    JSON.stringify(nextPerms),
    makeInitials(nextName),
    input.avatarColor !== undefined ? input.avatarColor : existing.avatar_color,
    id
  );
  return { ok: true, admin: getAdminById(id)! };
}

export function deleteAdmin(id: string): { ok: boolean; error?: string } {
  const existing = db.prepare('SELECT account_role FROM admins WHERE id = ?').get(id) as any;
  if (!existing) return { ok: false, error: 'ไม่พบแอดมิน' };
  if (existing.account_role === 'superadmin') {
    const supCount = (db.prepare("SELECT COUNT(*) as c FROM admins WHERE account_role = 'superadmin'").get() as { c: number }).c;
    if (supCount <= 1) return { ok: false, error: 'ไม่สามารถลบ Superadmin คนสุดท้ายของระบบได้' };
  }
  db.prepare('UPDATE rooms SET assigned_admin_id = NULL WHERE assigned_admin_id = ?').run(id);
  db.prepare('DELETE FROM admins WHERE id = ?').run(id);
  return { ok: true };
}

// --- Canned Responses CRUD (Rich with optional image attachment & template variables) ---
export function listCannedResponses(): CannedResponse[] {
  const rows = db.prepare('SELECT * FROM canned_responses ORDER BY created_at DESC').all() as any[];
  return rows.map((r) => ({
    id: r.id,
    shortcut: r.shortcut,
    title: r.title,
    content: r.content,
    categoryId: r.category_id ?? null,
    imageUrl: sanitizeImageUrl(r.image_url),
    createdAt: r.created_at,
  }));
}

export function createCannedResponse(input: {
  shortcut: string;
  title: string;
  content: string;
  categoryId: string | null;
  imageUrl?: string | null;
}): CannedResponse {
  const id = `can_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const normalizedShortcut = input.shortcut.trim().startsWith('/') ? input.shortcut.trim() : `/${input.shortcut.trim()}`;
  const safeImg = sanitizeImageUrl(input.imageUrl);
  db.prepare(
    'INSERT INTO canned_responses (id, shortcut, title, content, category_id, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, normalizedShortcut, input.title.trim(), input.content.trim(), input.categoryId || null, safeImg, now);
  const row = db.prepare('SELECT * FROM canned_responses WHERE id = ?').get(id) as any;
  return {
    id: row.id,
    shortcut: row.shortcut,
    title: row.title,
    content: row.content,
    categoryId: row.category_id ?? null,
    imageUrl: sanitizeImageUrl(row.image_url),
    createdAt: row.created_at,
  };
}

export function updateCannedResponse(
  id: string,
  input: { shortcut?: string; title?: string; content?: string; categoryId?: string | null; imageUrl?: string | null }
): CannedResponse | null {
  const existing = db.prepare('SELECT * FROM canned_responses WHERE id = ?').get(id) as any;
  if (!existing) return null;
  const rawShortcut = input.shortcut !== undefined ? input.shortcut.trim() : existing.shortcut;
  const normalizedShortcut = rawShortcut.startsWith('/') ? rawShortcut : `/${rawShortcut}`;
  const nextImageUrl = input.imageUrl !== undefined ? sanitizeImageUrl(input.imageUrl) : existing.image_url;
  db.prepare(
    'UPDATE canned_responses SET shortcut = ?, title = ?, content = ?, category_id = ?, image_url = ? WHERE id = ?'
  ).run(
    normalizedShortcut,
    input.title !== undefined ? input.title.trim() : existing.title,
    input.content !== undefined ? input.content.trim() : existing.content,
    input.categoryId !== undefined ? input.categoryId : existing.category_id,
    nextImageUrl,
    id
  );
  const row = db.prepare('SELECT * FROM canned_responses WHERE id = ?').get(id) as any;
  return {
    id: row.id,
    shortcut: row.shortcut,
    title: row.title,
    content: row.content,
    categoryId: row.category_id ?? null,
    imageUrl: sanitizeImageUrl(row.image_url),
    createdAt: row.created_at,
  };
}

export function deleteCannedResponse(id: string): void {
  db.prepare('DELETE FROM canned_responses WHERE id = ?').run(id);
}

// --- Rooms & Queue ---
function hydrateRooms(rawRooms: any[], forAdminId?: string): Room[] {
  const categories = new Map(listCategories().map((c) => [c.id, c]));
  const admins = new Map(listAdmins().map((a) => [a.id, a]));
  const tagsByCustomer = getAllCustomerTagsMap();
  const pinnedSet = new Set(forAdminId ? getPinnedRoomIds(forAdminId) : []);
  const mutedSet = new Set(forAdminId ? getMutedRoomIds(forAdminId) : []);

  const customerRoomCounts = new Map<string, number>();
  const countRows = db.prepare('SELECT customer_id, COUNT(*) as c FROM rooms GROUP BY customer_id').all() as Array<{
    customer_id: string;
    c: number;
  }>;
  for (const r of countRows) customerRoomCounts.set(r.customer_id, r.c);

  const queuedIds = (
    db.prepare("SELECT id FROM rooms WHERE status = 'queued' ORDER BY created_at ASC").all() as Array<{ id: string }>
  ).map((r) => r.id);
  const queuePosMap = new Map<string, number>();
  queuedIds.forEach((qid, idx) => queuePosMap.set(qid, idx + 1));

  const getCustomerStmt = db.prepare('SELECT * FROM customers WHERE id = ?');

  return rawRooms.map((row) => {
    const custRow = getCustomerStmt.get(row.customer_id) as any;
    const customer = custRow
      ? mapCustomer({ ...custRow, total_rooms: customerRoomCounts.get(custRow.id) ?? 1 }, tagsByCustomer.get(custRow.id) || [])
      : undefined;
    return {
      id: row.id,
      customerId: row.customer_id,
      categoryId: row.category_id,
      assignedAdminId: row.assigned_admin_id ?? null,
      status: row.status as RoomStatus,
      queuePosition: row.status === 'queued' ? (queuePosMap.get(row.id) ?? 1) : null,
      createdAt: row.created_at,
      acceptedAt: row.accepted_at ?? null,
      resolvedAt: row.resolved_at ?? null,
      lastMessageAt: row.last_message_at,
      lastMessagePreview: row.last_message_preview || '',
      unreadByAdmin: row.unread_by_admin ?? 0,
      csatRating: typeof row.csat_rating === 'number' ? row.csat_rating : null,
      csatComment: row.csat_comment || null,
      csatAt: typeof row.csat_at === 'number' ? row.csat_at : null,
      isPinned: pinnedSet.has(row.id),
      isMuted: mutedSet.has(row.id),
      customer,
      category: categories.get(row.category_id),
      assignedAdmin: row.assigned_admin_id ? (admins.get(row.assigned_admin_id) ?? null) : null,
    };
  });
}

export function canAdminAccessRoom(admin: Admin, room: Room): boolean {
  if (hasPermission(admin, 'canViewAllCategories')) return true;
  if (room.assignedAdminId === admin.id) return true;
  if (admin.categoryIds.length === 0) return true;
  return admin.categoryIds.includes(room.categoryId);
}

export function listRooms(filterStatus?: RoomStatus | 'all', forAdmin?: Admin): Room[] {
  let rows: any[];
  if (filterStatus && filterStatus !== 'all') {
    rows = db.prepare('SELECT * FROM rooms WHERE status = ? ORDER BY last_message_at DESC').all(filterStatus);
  } else {
    rows = db
      .prepare(
        `SELECT * FROM rooms
         ORDER BY
           CASE status WHEN 'queued' THEN 0 WHEN 'active' THEN 1 ELSE 2 END ASC,
           last_message_at DESC`
      )
      .all();
  }
  const hydrated = hydrateRooms(rows, forAdmin?.id);
  if (!forAdmin) return hydrated;
  return hydrated.filter((r) => canAdminAccessRoom(forAdmin, r));
}

export function getRoomById(roomId: string, forAdminId?: string): Room | null {
  const row = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  if (!row) return null;
  return hydrateRooms([row], forAdminId)[0] ?? null;
}

export function getCustomerFullMessages(customerId: string, includeInternal = false): ChatMessage[] {
  const sql = includeInternal
    ? `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.customer_id = ?
       ORDER BY m.created_at ASC`
    : `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.customer_id = ? AND COALESCE(m.is_internal, 0) = 0
       ORDER BY m.created_at ASC`;
  const rows = db.prepare(sql).all(customerId);
  return rows.map(mapMessage);
}

export function getCustomerPastRooms(customerId: string) {
  const rows = db
    .prepare(
      `SELECT r.id, r.status, r.created_at, r.resolved_at, COALESCE(c.name, 'ทั่วไป') AS category_name
       FROM rooms r
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE r.customer_id = ?
       ORDER BY r.created_at DESC`
    )
    .all(customerId) as any[];
  return rows.map((r) => ({
    id: r.id,
    categoryName: r.category_name,
    status: r.status as RoomStatus,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? null,
  }));
}

export function getRoomHandoffLogs(roomId: string): HandoffLog[] {
  const rows = db
    .prepare(
      `SELECT h.*,
         fa.name AS from_admin_name,
         ta.name AS to_admin_name,
         fc.name AS from_category_name,
         tc.name AS to_category_name
       FROM handoff_logs h
       LEFT JOIN admins fa ON fa.id = h.from_admin_id
       LEFT JOIN admins ta ON ta.id = h.to_admin_id
       LEFT JOIN categories fc ON fc.id = h.from_category_id
       LEFT JOIN categories tc ON tc.id = h.to_category_id
       WHERE h.room_id = ?
       ORDER BY h.created_at DESC`
    )
    .all(roomId) as any[];
  return rows.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    fromAdminId: r.from_admin_id ?? null,
    fromAdminName: r.from_admin_name ?? null,
    toAdminId: r.to_admin_id ?? null,
    toAdminName: r.to_admin_name ?? null,
    fromCategoryId: r.from_category_id ?? null,
    fromCategoryName: r.from_category_name ?? null,
    toCategoryId: r.to_category_id ?? null,
    toCategoryName: r.to_category_name ?? null,
    note: r.note,
    createdAt: r.created_at,
  }));
}

// --- Customer Directory & Full Per-Customer History ---
export function listCustomerDirectory(filters: { q?: string; tagId?: string; categoryId?: string }): CustomerDirectoryItem[] {
  const custRows = db.prepare('SELECT * FROM customers ORDER BY last_seen_at DESC').all() as any[];
  const tagsMap = getAllCustomerTagsMap();
  const categoriesMap = new Map(listCategories().map((c) => [c.id, c.name]));

  const roomStatsStmt = db.prepare(
    `SELECT id, category_id, status, last_message_preview, created_at
     FROM rooms WHERE customer_id = ? ORDER BY last_message_at DESC`
  );
  const msgCountStmt = db.prepare('SELECT COUNT(*) as c FROM messages WHERE customer_id = ?');

  const q = (filters.q || '').trim().toLowerCase();
  const qDigits = normalizePhone(q);
  const matchingCustomerIdsByMsg = new Set<string>();
  if (q) {
    const mRows = db
      .prepare('SELECT DISTINCT customer_id FROM messages WHERE LOWER(content) LIKE ?')
      .all(`%${q}%`) as Array<{ customer_id: string }>;
    for (const r of mRows) matchingCustomerIdsByMsg.add(r.customer_id);
  }

  const items: CustomerDirectoryItem[] = [];
  for (const row of custRows) {
    const tags = tagsMap.get(row.id) || [];
    const rooms = roomStatsStmt.all(row.id) as any[];
    const latest = rooms[0] || null;
    const totalMessages = (msgCountStmt.get(row.id) as { c: number }).c;

    if (filters.tagId && filters.tagId !== 'all' && !tags.some((t) => t.id === filters.tagId)) {
      continue;
    }
    if (filters.categoryId && filters.categoryId !== 'all' && !rooms.some((r) => r.category_id === filters.categoryId)) {
      continue;
    }

    const fullName = `${row.first_name} ${row.last_name}`.trim();
    if (q) {
      const hitName = fullName.toLowerCase().includes(q);
      const hitPhone = row.phone.toLowerCase().includes(q) || (qDigits.length >= 3 && row.normalized_phone.includes(qDigits));
      const hitTag = tags.some((t) => t.name.toLowerCase().includes(q));
      const hitMsg = matchingCustomerIdsByMsg.has(row.id);
      if (!hitName && !hitPhone && !hitTag && !hitMsg) continue;
    }

    items.push({
      ...mapCustomer({ ...row, total_rooms: rooms.length }, tags),
      totalRooms: rooms.length,
      totalMessages,
      lastCategoryId: latest?.category_id ?? null,
      lastCategoryName: latest ? categoriesMap.get(latest.category_id) || 'ทั่วไป' : '-',
      lastRoomId: latest?.id ?? null,
      lastRoomStatus: (latest?.status as RoomStatus) ?? null,
      lastMessagePreview: latest?.last_message_preview || '',
    });
  }

  return items;
}

export function getCustomerDetailHistory(customerId: string) {
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as any;
  if (!row) return null;
  const tags = getAllCustomerTagsMap().get(customerId) || [];
  const pastRooms = getCustomerPastRooms(customerId);
  const messages = getCustomerFullMessages(customerId, true);
  return {
    customer: mapCustomer({ ...row, total_rooms: pastRooms.length }, tags),
    pastRooms,
    messages,
  };
}

function pickAutoAssignAdmin(categoryId: string): Admin | null {
  const onlineAdmins = listAdmins().filter((a) => a.status === 'online');
  if (onlineAdmins.length === 0) return null;
  const categoryMatched = onlineAdmins.filter(
    (a) => a.accountRole === 'superadmin' || a.permissions.canViewAllCategories || a.categoryIds.length === 0 || a.categoryIds.includes(categoryId)
  );
  const candidates = categoryMatched.length > 0 ? categoryMatched : onlineAdmins;
  const activeCountStmt = db.prepare("SELECT COUNT(*) as c FROM rooms WHERE status = 'active' AND assigned_admin_id = ?");
  const lastAssignStmt = db.prepare('SELECT COALESCE(MAX(accepted_at), 0) as t FROM rooms WHERE assigned_admin_id = ?');
  const scored = candidates.map((adm) => ({
    admin: adm,
    activeCount: (activeCountStmt.get(adm.id) as { c: number }).c,
    lastAssignedAt: (lastAssignStmt.get(adm.id) as { t: number }).t,
  }));
  scored.sort((a, b) => a.activeCount - b.activeCount || a.lastAssignedAt - b.lastAssignedAt);
  return scored[0]?.admin ?? null;
}

// Start or resume Customer Widget session
export function startOrResumeWidgetSession(input: {
  firstName: string;
  lastName: string;
  phone: string;
  categoryId: string;
  forceNewRoom?: boolean;
}): { session: WidgetSessionResponse; isNewRoom: boolean; autoAssignedAdminId: string | null } {
  const now = Date.now();
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const phone = input.phone.trim();
  const normPhone = normalizePhone(phone);
  const normName = normalizeFullName(firstName, lastName);

  let categoryId = input.categoryId;
  const catRow = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(categoryId) as any;
  if (!catRow) {
    const firstCat = db.prepare('SELECT id, name FROM categories ORDER BY sort_order ASC LIMIT 1').get() as any;
    categoryId = firstCat?.id ?? 'cat_general';
  }

  const existingCustomer = db
    .prepare(
      `SELECT * FROM customers
       WHERE (normalized_phone = ? AND normalized_phone != '')
          OR (normalized_full_name = ? AND normalized_full_name != '')
       ORDER BY last_seen_at DESC
       LIMIT 1`
    )
    .get(normPhone, normName) as any;

  let customerId: string;
  let isReturning = false;

  if (existingCustomer) {
    customerId = existingCustomer.id;
    isReturning = true;
    db.prepare("UPDATE customers SET last_seen_at = ?, phone = COALESCE(NULLIF(?, ''), phone) WHERE id = ?").run(
      now,
      phone,
      customerId
    );
  } else {
    customerId = `cust_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(
      'INSERT INTO customers (id, first_name, last_name, phone, normalized_phone, normalized_full_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(customerId, firstName, lastName, phone, normPhone, normName, now, now);
  }

  const openRoomRow = !input.forceNewRoom
    ? (db
        .prepare("SELECT * FROM rooms WHERE customer_id = ? AND status IN ('queued', 'active') ORDER BY created_at DESC LIMIT 1")
        .get(customerId) as any)
    : null;

  let isNewRoom = false;
  let autoAssignedAdminId: string | null = null;
  let roomId: string;

  if (openRoomRow) {
    roomId = openRoomRow.id;
    if (openRoomRow.status === 'queued' && openRoomRow.category_id !== categoryId) {
      db.prepare('UPDATE rooms SET category_id = ? WHERE id = ?').run(categoryId, roomId);
    }
  } else {
    isNewRoom = true;
    roomId = `room_${crypto.randomUUID().slice(0, 10)}`;
    const catName = (db.prepare('SELECT name FROM categories WHERE id = ?').get(categoryId) as any)?.name ?? 'ทั่วไป';
    const siteSettings = getSiteSettings();
    const isOpenNow = isWithinBusinessHours(siteSettings.businessHours, now);
    const autoAdmin = isOpenNow && siteSettings.autoAssignEnabled ? pickAutoAssignAdmin(categoryId) : null;
    autoAssignedAdminId = autoAdmin?.id ?? null;

    db.prepare(
      `INSERT INTO rooms (id, customer_id, category_id, assigned_admin_id, status, created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1)`
    ).run(
      roomId,
      customerId,
      categoryId,
      autoAdmin ? autoAdmin.id : null,
      autoAdmin ? 'active' : 'queued',
      now,
      autoAdmin ? now : null,
      now,
      `เปิดแชทใหม่ (${catName})`
    );

    const insertSysOrAuto = db.prepare(
      'INSERT INTO messages (id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    let seq = 0;

    insertSysOrAuto.run(
      `msg_${crypto.randomUUID().slice(0, 10)}`,
      roomId,
      customerId,
      'system',
      null,
      'ระบบ',
      autoAdmin
        ? `เริ่มคำขอติดต่อใหม่ในหมวด "${catName}" — มอบหมายให้ ${getCustomerVisibleAdminName(autoAdmin)} ดูแลอัตโนมัติ`
        : `เริ่มคำขอติดต่อใหม่ในหมวด "${catName}" — กำลังรอเจ้าหน้าที่รับแชต`,
      null,
      now + seq++
    );

    // Send automatic Welcome Message & Ordered Promo Images immediately if enabled
    const welcomeText = siteSettings.welcomeMessage.trim();
    const welcomeImages =
      siteSettings.welcomeImages.length > 0
        ? siteSettings.welcomeImages
        : siteSettings.welcomeImageUrl
          ? [siteSettings.welcomeImageUrl]
          : [];
    const senderLabel = siteSettings.siteName || 'ZZChat';

    if (siteSettings.welcomeEnabled && (welcomeText || welcomeImages.length > 0)) {
      if (welcomeText) {
        insertSysOrAuto.run(
          `msg_welcome_${crypto.randomUUID().slice(0, 10)}`,
          roomId,
          customerId,
          'admin',
          null,
          senderLabel,
          welcomeText,
          null,
          now + seq++
        );
      }
      for (const imgUrl of welcomeImages) {
        insertSysOrAuto.run(
          `msg_welcome_${crypto.randomUUID().slice(0, 10)}`,
          roomId,
          customerId,
          'admin',
          null,
          senderLabel,
          '',
          imgUrl,
          now + seq++
        );
      }
    }

    // If outside Business Hours, send automatic Away / Offline callback message
    if (!isOpenNow && siteSettings.businessHours.offlineMessage.trim()) {
      insertSysOrAuto.run(
        `msg_away_${crypto.randomUUID().slice(0, 10)}`,
        roomId,
        customerId,
        'admin',
        null,
        `${senderLabel} (นอกเวลาทำการ)`,
        siteSettings.businessHours.offlineMessage.trim(),
        null,
        now + seq++
      );
    }
  }

  const room = sanitizeRoomForCustomer(getRoomById(roomId)!);
  const custRow = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as any;
  const totalRooms = (db.prepare('SELECT COUNT(*) as c FROM rooms WHERE customer_id = ?').get(customerId) as { c: number }).c;
  const customer = mapCustomer({ ...custRow, total_rooms: totalRooms }, []);
  const messages = getCustomerFullMessages(customerId, false);
  const pastRooms = getCustomerPastRooms(customerId);

  return {
    isNewRoom,
    autoAssignedAdminId,
    session: {
      customer,
      isReturning,
      room,
      messages,
      pastRooms,
    },
  };
}

function sanitizeImageUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/uploads/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function saveMessage(input: {
  id?: string;
  roomId: string;
  customerId: string;
  senderType: SenderType;
  senderId: string | null;
  senderName: string;
  content: string;
  imageUrl?: string | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  attachmentSize?: number | null;
  isInternal?: boolean;
  mentionedAdminIds?: string[];
}): { message: ChatMessage; room: Room; created: boolean } {
  const safeImageUrl = sanitizeImageUrl(input.imageUrl);
  const safeAttachmentUrl = sanitizeImageUrl(input.attachmentUrl);
  const safeAttachmentName = input.attachmentName ? String(input.attachmentName).trim().slice(0, 180) : null;
  const safeAttachmentMime = input.attachmentMime ? String(input.attachmentMime).trim().slice(0, 120) : null;
  const safeAttachmentSize =
    typeof input.attachmentSize === 'number' && Number.isFinite(input.attachmentSize) && input.attachmentSize >= 0
      ? Math.round(input.attachmentSize)
      : null;
  const isInternal = Boolean(input.isInternal) && input.senderType === 'admin';
  const mentionedIds = isInternal && Array.isArray(input.mentionedAdminIds)
    ? input.mentionedAdminIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 20)
    : [];

  const msgId = input.id?.trim() || `msg_${crypto.randomUUID().slice(0, 12)}`;
  const existing = db
    .prepare(
      `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.id = ?`
    )
    .get(msgId) as any;

  if (existing) {
    return {
      message: mapMessage(existing),
      room: getRoomById(input.roomId)!,
      created: false,
    };
  }

  // Ensure admin messages store customer-visible alias
  let finalSenderName = input.senderName;
  if (input.senderType === 'admin' && input.senderId) {
    const adm = getAdminById(input.senderId);
    if (adm) finalSenderName = getCustomerVisibleAdminName(adm);
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO messages (
      id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url,
      attachment_url, attachment_name, attachment_mime, attachment_size,
      is_internal, mentioned_admin_ids_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    msgId,
    input.roomId,
    input.customerId,
    input.senderType,
    input.senderId,
    finalSenderName,
    input.content.trim(),
    safeImageUrl,
    safeAttachmentUrl,
    safeAttachmentName,
    safeAttachmentMime,
    safeAttachmentSize,
    isInternal ? 1 : 0,
    JSON.stringify(mentionedIds),
    now
  );

  if (!isInternal) {
    const attachmentPreview = safeAttachmentUrl
      ? safeAttachmentMime?.startsWith('audio/')
        ? '[ข้อความเสียง]'
        : safeAttachmentMime?.startsWith('video/')
          ? '[วิดีโอ]'
          : `[ไฟล์: ${safeAttachmentName || 'เอกสาร'}]`
      : '';
    const preview = input.content.trim() || (safeImageUrl ? '[ส่งรูปภาพ]' : attachmentPreview);
    if (input.senderType === 'customer') {
      db.prepare('UPDATE rooms SET last_message_at = ?, last_message_preview = ?, unread_by_admin = unread_by_admin + 1 WHERE id = ?').run(
        now,
        preview,
        input.roomId
      );
      db.prepare('UPDATE customers SET last_seen_at = ? WHERE id = ?').run(now, input.customerId);
    } else {
      db.prepare('UPDATE rooms SET last_message_at = ?, last_message_preview = ?, unread_by_admin = 0 WHERE id = ?').run(
        now,
        preview,
        input.roomId
      );
    }
  }

  const row = db
    .prepare(
      `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.id = ?`
    )
    .get(msgId) as any;

  return {
    message: mapMessage(row),
    room: getRoomById(input.roomId)!,
    created: true,
  };
}

export function acceptRoom(roomId: string, adminId: string): { room: Room; systemMessage: ChatMessage } | null {
  const roomRow = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId) as any;
  const admin = getAdminById(adminId);
  if (!roomRow || !admin) return null;

  const now = Date.now();
  const acceptedAt = roomRow.accepted_at ?? now;
  db.prepare("UPDATE rooms SET status = 'active', assigned_admin_id = ?, accepted_at = ?, unread_by_admin = 0 WHERE id = ?").run(
    adminId,
    acceptedAt,
    roomId
  );

  const alias = getCustomerVisibleAdminName(admin);
  const saved = saveMessage({
    roomId,
    customerId: roomRow.customer_id,
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `${alias} เข้าร่วมการสนทนาแล้ว`,
  });

  return { room: saved.room, systemMessage: saved.message };
}

export function handoffRoom(input: {
  roomId: string;
  fromAdminId: string;
  toAdminId: string | null;
  toCategoryId: string | null;
  note: string;
}): { room: Room; handoff: HandoffLog; systemMessage: ChatMessage } | null {
  const roomRow = db.prepare('SELECT * FROM rooms WHERE id = ?').get(input.roomId) as any;
  if (!roomRow) return null;

  const fromAdmin = getAdminById(input.fromAdminId);
  const toAdmin = input.toAdminId ? getAdminById(input.toAdminId) : null;
  const nextCategoryId = input.toCategoryId || roomRow.category_id;
  const toCategory = db.prepare('SELECT * FROM categories WHERE id = ?').get(nextCategoryId) as any;
  const now = Date.now();

  const nextStatus: RoomStatus = toAdmin ? 'active' : 'queued';
  db.prepare('UPDATE rooms SET assigned_admin_id = ?, category_id = ?, status = ?, unread_by_admin = 1 WHERE id = ?').run(
    toAdmin ? toAdmin.id : null,
    nextCategoryId,
    nextStatus,
    input.roomId
  );

  const logId = `ho_${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(
    `INSERT INTO handoff_logs (id, room_id, from_admin_id, to_admin_id, from_category_id, to_category_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(logId, input.roomId, fromAdmin?.id ?? null, toAdmin?.id ?? null, roomRow.category_id, nextCategoryId, input.note.trim(), now);

  // Customer-facing system notice uses Aliases (never leaks private real names)
  const fromAlias = getCustomerVisibleAdminName(fromAdmin);
  const toAlias = toAdmin ? getCustomerVisibleAdminName(toAdmin) : null;
  const targetText = toAlias
    ? `ให้ ${toAlias}${toCategory ? ` (หมวด ${toCategory.name})` : ''}`
    : `เข้าคิวหมวด "${toCategory?.name ?? 'ทั่วไป'}"`;
  const systemText = `${fromAlias} โอนแชต${targetText}`;

  const saved = saveMessage({
    roomId: input.roomId,
    customerId: roomRow.customer_id,
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: systemText,
  });

  const logs = getRoomHandoffLogs(input.roomId);
  return {
    room: saved.room,
    handoff: logs[0]!,
    systemMessage: saved.message,
  };
}

export function resolveRoom(roomId: string, adminId: string): { room: Room; systemMessage: ChatMessage } | null {
  const roomRow = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId) as any;
  if (!roomRow) return null;
  const admin = getAdminById(adminId);
  const now = Date.now();

  db.prepare("UPDATE rooms SET status = 'resolved', resolved_at = ?, unread_by_admin = 0 WHERE id = ?").run(now, roomId);

  const alias = getCustomerVisibleAdminName(admin);
  const saved = saveMessage({
    roomId,
    customerId: roomRow.customer_id,
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `${alias} ปิดเคสการสนทนาเรียบร้อยแล้ว`,
  });

  return { room: saved.room, systemMessage: saved.message };
}

export function markRoomRead(roomId: string): Room | null {
  db.prepare('UPDATE rooms SET unread_by_admin = 0 WHERE id = ?').run(roomId);
  return getRoomById(roomId);
}

export function submitRoomCsat(input: {
  roomId: string;
  customerId: string;
  rating: number;
  comment?: string;
}): { ok: true; room: Room } | { ok: false; error: string } {
  const rating = Math.round(Number(input.rating));
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { ok: false, error: 'กรุณาให้คะแนนความพึงพอใจระหว่าง 1 ถึง 5 ดาว' };
  }
  const row = db.prepare('SELECT id, customer_id FROM rooms WHERE id = ?').get(input.roomId) as any;
  if (!row || row.customer_id !== input.customerId) {
    return { ok: false, error: 'ไม่พบห้องแชทหรือไม่มีสิทธิ์ให้คะแนนห้องนี้' };
  }
  const comment = (input.comment || '').trim().slice(0, 500);
  const now = Date.now();
  db.prepare('UPDATE rooms SET csat_rating = ?, csat_comment = ?, csat_at = ? WHERE id = ?').run(
    rating,
    comment,
    now,
    input.roomId
  );
  return { ok: true, room: getRoomById(input.roomId)! };
}

export function getAnalyticsSummary(options?: {
  range?: AnalyticsDateRange;
  fromTs?: number | null;
  toTs?: number | null;
}): AnalyticsSummary {
  const now = Date.now();
  const range: AnalyticsDateRange =
    options?.range === 'today' ||
    options?.range === '7d' ||
    options?.range === '30d' ||
    options?.range === 'custom'
      ? options.range
      : 'all';

  let fromTs: number | null = null;
  let toTs: number | null = null;
  let rangeLabel = 'ทั้งหมด';

  if (range === 'today') {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    fromTs = startOfDay.getTime();
    toTs = now;
    rangeLabel = 'วันนี้';
  } else if (range === '7d') {
    fromTs = now - 7 * 24 * 3_600_000;
    toTs = now;
    rangeLabel = '7 วันล่าสุด';
  } else if (range === '30d') {
    fromTs = now - 30 * 24 * 3_600_000;
    toTs = now;
    rangeLabel = '30 วันล่าสุด';
  } else if (range === 'custom' && typeof options?.fromTs === 'number' && Number.isFinite(options.fromTs)) {
    fromTs = options.fromTs;
    toTs =
      typeof options?.toTs === 'number' && Number.isFinite(options.toTs)
        ? Math.max(options.fromTs, options.toTs)
        : now;
    const fmt = (t: number) =>
      new Date(t).toLocaleDateString('th-TH', { day: '2-digit', month: 'short', year: '2-digit' });
    rangeLabel = `${fmt(fromTs)} – ${fmt(toTs)}`;
  }

  const rooms = (
    fromTs !== null && toTs !== null
      ? db.prepare('SELECT * FROM rooms WHERE created_at >= ? AND created_at <= ?').all(fromTs, toTs)
      : db.prepare('SELECT * FROM rooms').all()
  ) as any[];
  const categories = listCategories();
  const admins = listAdmins();
  const settings = getSiteSettings();
  const slaBreachMs = Math.max(1, settings.slaBreachMinutes) * 60_000;

  const customerRoomCounts = new Map<string, number>();
  for (const r of rooms) {
    customerRoomCounts.set(r.customer_id, (customerRoomCounts.get(r.customer_id) ?? 0) + 1);
  }
  const totalCustomers =
    fromTs !== null
      ? customerRoomCounts.size
      : (db.prepare('SELECT COUNT(*) as c FROM customers').get() as { c: number }).c;
  const returningCustomers =
    fromTs !== null
      ? Array.from(customerRoomCounts.values()).filter((c) => c > 1).length
      : (
          db
            .prepare('SELECT COUNT(*) as c FROM (SELECT customer_id FROM rooms GROUP BY customer_id HAVING COUNT(*) > 1)')
            .get() as { c: number }
        ).c;

  let waitSumMs = 0;
  let waitCount = 0;
  let activeCount = 0;
  let queuedCount = 0;
  let resolvedCount = 0;
  let csatSum = 0;
  let csatCount = 0;
  let slaBreachCount = 0;
  let slaCheckedCount = 0;

  for (const r of rooms) {
    if (r.status === 'active') activeCount++;
    else if (r.status === 'queued') queuedCount++;
    else if (r.status === 'resolved') resolvedCount++;

    if (r.accepted_at && r.created_at && r.accepted_at >= r.created_at) {
      const waitMs = r.accepted_at - r.created_at;
      waitSumMs += waitMs;
      waitCount++;
      slaCheckedCount++;
      if (waitMs > slaBreachMs) slaBreachCount++;
    } else if (r.status === 'queued' && r.created_at) {
      const waitMs = now - r.created_at;
      slaCheckedCount++;
      if (waitMs > slaBreachMs) slaBreachCount++;
    }

    if (typeof r.csat_rating === 'number' && r.csat_rating >= 1 && r.csat_rating <= 5) {
      csatSum += r.csat_rating;
      csatCount++;
    }
  }

  const avgWaitSeconds = waitCount > 0 ? Math.round(waitSumMs / waitCount / 1000) : 0;
  const avgCsat = csatCount > 0 ? Math.round((csatSum / csatCount) * 100) / 100 : null;
  const slaComplianceRate =
    slaCheckedCount > 0 ? Math.round(((slaCheckedCount - slaBreachCount) / slaCheckedCount) * 100) : 100;

  const categoryBreakdown = categories.map((cat) => {
    const catRooms = rooms.filter((r) => r.category_id === cat.id);
    let cWait = 0;
    let cWaitCount = 0;
    let cCsat = 0;
    let cCsatCount = 0;
    for (const r of catRooms) {
      if (r.accepted_at && r.accepted_at >= r.created_at) {
        cWait += r.accepted_at - r.created_at;
        cWaitCount++;
      }
      if (typeof r.csat_rating === 'number' && r.csat_rating >= 1 && r.csat_rating <= 5) {
        cCsat += r.csat_rating;
        cCsatCount++;
      }
    }
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      color: cat.color,
      total: catRooms.length,
      queued: catRooms.filter((r) => r.status === 'queued').length,
      active: catRooms.filter((r) => r.status === 'active').length,
      resolved: catRooms.filter((r) => r.status === 'resolved').length,
      avgWaitSeconds: cWaitCount > 0 ? Math.round(cWait / cWaitCount / 1000) : 0,
      avgCsat: cCsatCount > 0 ? Math.round((cCsat / cCsatCount) * 100) / 100 : null,
    };
  });

  // Adaptive trend series: hourly for today/all (12h), daily for 7d/30d/custom (> 48h)
  const hourlyVolume: Array<{ hour: string; count: number }> = [];
  const spanMs = fromTs !== null && toTs !== null ? toTs - fromTs : 0;
  if (range === '7d' || range === '30d' || (range === 'custom' && spanMs > 48 * 3_600_000)) {
    const days = range === '7d' ? 7 : range === '30d' ? 14 : Math.min(14, Math.max(2, Math.ceil(spanMs / 86_400_000)));
    const endMs = toTs ?? now;
    const startMs = fromTs ?? endMs - days * 86_400_000;
    const stepMs = Math.max(3_600_000, Math.ceil((endMs - startMs) / days));
    for (let i = 0; i < days; i++) {
      const bStart = startMs + i * stepMs;
      const bEnd = i === days - 1 ? endMs + 1 : startMs + (i + 1) * stepMs;
      const d = new Date(bStart);
      const label = `${d.getDate()}/${d.getMonth() + 1}`;
      const count = rooms.filter((r) => r.created_at >= bStart && r.created_at < bEnd).length;
      hourlyVolume.push({ hour: label, count });
    }
  } else {
    const endRef = toTs ?? now;
    for (let i = 11; i >= 0; i--) {
      const bucketStart = endRef - (i + 1) * 3_600_000;
      const bucketEnd = endRef - i * 3_600_000;
      const d = new Date(bucketEnd);
      const label = `${String(d.getHours()).padStart(2, '0')}:00`;
      const count = rooms.filter((r) => r.created_at >= bucketStart && r.created_at < bucketEnd).length;
      hourlyVolume.push({ hour: label, count });
    }
  }

  const agentWorkload = admins.map((adm) => {
    const admRooms = rooms.filter((r) => r.assigned_admin_id === adm.id);
    let aWait = 0;
    let aWaitCount = 0;
    let aCsat = 0;
    let aCsatCount = 0;
    for (const r of admRooms) {
      if (r.accepted_at && r.accepted_at >= r.created_at) {
        aWait += r.accepted_at - r.created_at;
        aWaitCount++;
      }
      if (typeof r.csat_rating === 'number' && r.csat_rating >= 1 && r.csat_rating <= 5) {
        aCsat += r.csat_rating;
        aCsatCount++;
      }
    }
    return {
      adminId: adm.id,
      name: adm.name,
      displayName: adm.displayName,
      role: adm.role,
      status: adm.status,
      activeChats: admRooms.filter((r) => r.status === 'active').length,
      resolvedChats: admRooms.filter((r) => r.status === 'resolved').length,
      avgWaitSeconds: aWaitCount > 0 ? Math.round(aWait / aWaitCount / 1000) : 0,
      avgCsat: aCsatCount > 0 ? Math.round((aCsat / aCsatCount) * 100) / 100 : null,
      csatCount: aCsatCount,
    };
  });

  return {
    range,
    rangeLabel,
    fromTs,
    toTs,
    avgWaitSeconds,
    activeCount,
    queuedCount,
    resolvedCount,
    totalRooms: rooms.length,
    totalCustomers,
    returningCustomers,
    avgCsat,
    csatCount,
    slaBreachCount,
    slaComplianceRate,
    categoryBreakdown,
    hourlyVolume,
    agentWorkload,
  };
}
