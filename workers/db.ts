// Async Cloudflare D1 Repository for ZZChat
// 100% parameterized prepared statements + D1 batch() atomicity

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
  ChannelType,
  ChatMessage,
  Customer,
  CustomerDirectoryItem,
  FaqItem,
  HandoffLog,
  LineAccountType,
  LineAuthMode,
  LineBroadcastBlock,
  LineBroadcastMode,
  LineBroadcastRecord,
  LineBroadcastStatus,
  LineChannelPublic,
  LineConnectionStatus,
  LineDeliveryMethod,
  LineFollowStatus,
  PublicAdminInfo,
  Room,
  RoomStatus,
  SenderType,
  SiteSettings,
  Tag,
  WelcomeBlock,
  WidgetSessionResponse,
} from '../src/shared/types.ts';
import {
  ALL_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_BUSINESS_HOURS,
  DEFAULT_SITE_SETTINGS,
  MAX_WELCOME_BLOCKS,
  isWithinBusinessHours,
} from '../src/shared/types.ts';
import {
  constantTimeEqualString,
  generateSessionToken,
  getCustomerVisibleAdminName,
  hashPassword,
  hashSessionToken,
  hasPermission,
  signCustomerSessionToken,
  verifyCustomerSessionToken,
  verifyPassword,
} from './auth.ts';

export interface AuthEnvOverrides {
  superadminUsername?: string;
  superadminPassword?: string;
}

export type D1Queryable = Pick<D1Database, 'prepare' | 'batch'>;

/**
 * Returns a D1 Read Replication session (`first-unconstrained`) when supported by the runtime,
 * falling back seamlessly to the primary D1Database binding in local dev.
 */
export function getReadDb(db: D1Database): D1Queryable {
  const withSession = (db as unknown as { withSession?: (constraint?: string) => D1DatabaseSession }).withSession;
  if (typeof withSession === 'function') {
    try {
      return withSession.call(db, 'first-unconstrained');
    } catch {
      return db;
    }
  }
  return db;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SAFE_UPLOAD_PATH_RE = /^\/uploads\/(?:(?:chat|line|branding)\/)?[a-zA-Z0-9._-]+$/;
const SAFE_CUSTOMER_UPLOAD_PATH_RE = /^\/uploads\/chat\/[a-zA-Z0-9._-]+$/;
const SAFE_CUSTOMER_MEDIA_KEY_RE = /^\/chat\/[a-zA-Z0-9._-]+$/;
const MAX_RESOLVED_ROOMS_IN_INBOX = 150;
const MAX_WELCOME_IMAGES = 10;
const MAX_FAQ_IMAGES = 6;
const MAX_PASSWORD_LENGTH = 128;
const MAX_MESSAGE_CONTENT_LENGTH = 4000;
const MAX_HANDOFF_NOTE_LENGTH = 1000;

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

export function sanitizeCustomerUploadUrl(
  url: string | null | undefined,
  publicMediaOrigin?: string | null
): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('..')) return null;
  if (SAFE_CUSTOMER_UPLOAD_PATH_RE.test(trimmed)) {
    return trimmed;
  }
  const normalizedOrigin = (publicMediaOrigin || '').trim().replace(/\/+$/, '');
  if (normalizedOrigin && normalizedOrigin.startsWith('https://') && trimmed.startsWith(normalizedOrigin)) {
    const rest = trimmed.slice(normalizedOrigin.length);
    if (SAFE_CUSTOMER_MEDIA_KEY_RE.test(rest)) {
      return trimmed;
    }
  }
  return null;
}

export function sanitizeImageUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('..')) return null;
  if (trimmed.startsWith('/uploads/')) {
    return SAFE_UPLOAD_PATH_RE.test(trimmed) ? trimmed : null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

// --- Row Mappers ---
function mapCategory(row: Record<string, unknown>): Category {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    color: String(row.color ?? '#4F46E5'),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

function mapTag(row: Record<string, unknown>): Tag {
  return {
    id: String(row.id),
    name: String(row.name),
    color: String(row.color ?? '#4F46E5'),
    createdAt: Number(row.created_at ?? 0),
  };
}

function mapAdmin(row: Record<string, unknown>): Admin {
  let categoryIds: string[] = [];
  let permissions: AdminPermissions = { ...DEFAULT_ADMIN_PERMISSIONS };
  try {
    const parsed = JSON.parse(String(row.category_ids_json || '[]'));
    categoryIds = Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    categoryIds = [];
  }
  const accountRole: AccountRole = row.account_role === 'superadmin' ? 'superadmin' : 'admin';
  if (accountRole === 'superadmin') {
    permissions = { ...ALL_PERMISSIONS };
  } else {
    try {
      const parsed = JSON.parse(String(row.permissions_json || '{}'));
      permissions = { ...DEFAULT_ADMIN_PERMISSIONS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      permissions = { ...DEFAULT_ADMIN_PERMISSIONS };
    }
  }
  const name = String(row.name ?? '');
  const displayName = String(row.display_name || '').trim() || getCustomerVisibleAdminName({ name });
  const passwordHash = String(row.password_hash ?? '');
  return {
    id: String(row.id),
    username: String(row.username || row.id),
    name,
    displayName,
    role: String(row.role ?? 'เจ้าหน้าที่ซัพพอร์ต'),
    accountRole,
    status: (row.status as AdminStatus) || 'online',
    categoryIds,
    permissions,
    hasPassword: passwordHash.length > 0,
    initials: String(row.initials ?? 'AD'),
    avatarColor: String(row.avatar_color ?? '#4F46E5'),
    createdAt: Number(row.created_at ?? 0),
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

export function sanitizeCustomerForWidget(customer: Customer | undefined): Customer | undefined {
  if (!customer) return undefined;
  return {
    id: customer.id,
    firstName: customer.firstName,
    lastName: customer.lastName,
    fullName: customer.fullName,
    phone: customer.phone,
    notes: '',
    tags: [],
    createdAt: customer.createdAt,
    lastSeenAt: customer.lastSeenAt,
    channelType: customer.channelType,
    avatarUrl: customer.avatarUrl,
  };
}

export function sanitizeRoomForCustomer(room: Room): Room {
  const assigned =
    room.assignedAdmin && 'name' in room.assignedAdmin
      ? toPublicAdmin(room.assignedAdmin as Admin)
      : room.assignedAdmin ?? null;
  return {
    ...room,
    customer: sanitizeCustomerForWidget(room.customer),
    assignedAdmin: assigned,
    unreadByAdmin: 0,
    isPinned: undefined,
    isMuted: undefined,
    lineReplyTokenExpiresAt: undefined,
    lineReplyTokenAvailable: undefined,
  };
}

export function sanitizeLineChannelForAdmin(channel: LineChannelPublic, canManage: boolean): LineChannelPublic {
  if (canManage) return channel;
  return {
    ...channel,
    channelId: '',
    channelSecretHint: '',
    accessTokenHint: '',
    webhookKey: '',
    webhookUrl: '',
    webhookEndpointUrl: '',
  };
}

export interface LineChannelBrief {
  id: string;
  name: string;
  badgeColor: string;
}

export function computeLineConnectionStatus(row: Record<string, unknown>): LineConnectionStatus {
  const enabled = Boolean(row.enabled);
  if (!enabled) return 'disabled';
  const lastError = String(row.last_error ?? '').trim();
  if (lastError) return 'error';
  const lastVerifiedAt = typeof row.last_verified_at === 'number' ? row.last_verified_at : null;
  if (!lastVerifiedAt) return 'unverified';
  const webhookActive = Boolean(row.webhook_active);
  const endpointVerified = Boolean(row.webhook_endpoint_verified);
  if (!webhookActive || !endpointVerified) return 'action_needed';
  return 'connected';
}

export function mapLineChannelPublic(
  row: Record<string, unknown>,
  originOverride = '',
  followerCount?: number
): LineChannelPublic {
  const webhookKey = String(row.webhook_key ?? '');
  const baseOrigin = (originOverride || String(row.public_origin ?? '')).trim().replace(/\/+$/, '');
  const webhookUrl = baseOrigin ? `${baseOrigin}/api/webhooks/line/${webhookKey}` : `/api/webhooks/line/${webhookKey}`;
  const rawName = String(row.name ?? '').trim();
  const botDisplayName = String(row.bot_display_name ?? '').trim();
  const displayLabel = rawName || botDisplayName || 'LINE OA';
  const rawColor = String(row.badge_color ?? '');
  const badgeColor = HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E';
  const authMode: LineAuthMode = row.auth_mode === 'long_lived' ? 'long_lived' : 'stateless';
  const accountType: LineAccountType =
    row.account_type === 'verified' || row.account_type === 'unverified' ? row.account_type : 'unknown';

  return {
    id: String(row.id),
    name: displayLabel,
    badgeColor,
    enabled: Boolean(row.enabled),
    authMode,
    channelId: String(row.channel_id ?? ''),
    hasChannelSecret: Boolean(String(row.channel_secret_enc ?? '').trim()),
    channelSecretHint: String(row.channel_secret_hint ?? ''),
    hasAccessToken: Boolean(String(row.access_token_enc ?? '').trim()),
    accessTokenHint: String(row.access_token_hint ?? ''),
    webhookKey,
    webhookUrl,
    defaultCategoryId: String(row.default_category_id || 'cat_general'),
    welcomeOnFollow: Boolean(row.welcome_on_follow),
    sendOfflineAutoReply: row.send_offline_auto_reply === undefined ? true : Boolean(row.send_offline_auto_reply),
    botUserId: String(row.bot_user_id ?? ''),
    botBasicId: String(row.bot_basic_id ?? ''),
    botDisplayName,
    botPictureUrl: sanitizeImageUrl(typeof row.bot_picture_url === 'string' ? row.bot_picture_url : null) || '',
    botChatMode: String(row.bot_chat_mode ?? ''),
    botMarkAsReadMode: String(row.bot_mark_as_read_mode ?? ''),
    accountType,
    webhookActive: Boolean(row.webhook_active),
    webhookEndpointVerified: Boolean(row.webhook_endpoint_verified),
    webhookEndpointUrl: String(row.webhook_endpoint_url ?? ''),
    connectionStatus: computeLineConnectionStatus(row),
    lastVerifiedAt: typeof row.last_verified_at === 'number' ? row.last_verified_at : null,
    lastWebhookAt: typeof row.last_webhook_at === 'number' ? row.last_webhook_at : null,
    lastError: String(row.last_error ?? ''),
    quotaType: String(row.quota_type ?? ''),
    quotaLimit: typeof row.quota_limit === 'number' ? row.quota_limit : null,
    quotaUsed: typeof row.quota_used === 'number' ? row.quota_used : null,
    quotaUpdatedAt: typeof row.quota_updated_at === 'number' ? row.quota_updated_at : null,
    monthlyReplySavedCount: Number(row.monthly_reply_saved_count ?? 0),
    monthlyReplySavedYm: String(row.monthly_reply_saved_ym ?? ''),
    followerCount: typeof followerCount === 'number' ? followerCount : undefined,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapCustomer(
  row: Record<string, unknown>,
  tags: Tag[] = [],
  totalRooms?: number,
  lineChannelsMap?: Map<string, LineChannelBrief>
): Customer {
  const firstName = String(row.first_name ?? '');
  const lastName = String(row.last_name ?? '');
  const lineDisplayName = String(row.line_display_name ?? '');
  const combinedName = `${firstName} ${lastName}`.trim() || lineDisplayName || 'ลูกค้า LINE';
  const channelType: ChannelType = row.channel_type === 'line' ? 'line' : 'web';
  const lineChannelId = row.line_channel_id ? String(row.line_channel_id) : null;
  const lineChannel = lineChannelId && lineChannelsMap ? lineChannelsMap.get(lineChannelId) : undefined;
  const rawFollow = String(row.line_follow_status ?? 'unknown');
  const lineFollowStatus: LineFollowStatus =
    rawFollow === 'following' || rawFollow === 'unfollowed' ? rawFollow : 'unknown';

  return {
    id: String(row.id),
    firstName,
    lastName,
    fullName: combinedName,
    phone: String(row.phone ?? ''),
    notes: String(row.notes ?? ''),
    channelType,
    lineChannelId,
    lineChannelName: lineChannel?.name ?? null,
    lineChannelColor: lineChannel?.badgeColor ?? null,
    lineUserId: row.line_user_id ? String(row.line_user_id) : null,
    lineDisplayName,
    avatarUrl: sanitizeImageUrl(typeof row.avatar_url === 'string' ? row.avatar_url : null),
    lineFollowStatus,
    profileNameVerified: Boolean(row.profile_name_verified),
    tags,
    createdAt: Number(row.created_at ?? 0),
    lastSeenAt: Number(row.last_seen_at ?? 0),
    totalRooms: typeof totalRooms === 'number' ? totalRooms : typeof row.total_rooms === 'number' ? row.total_rooms : undefined,
  };
}

function mapMessage(row: Record<string, unknown>): ChatMessage {
  let mentionedAdminIds: string[] | undefined;
  const rawMentions = row.mentioned_admin_ids_json;
  if (typeof rawMentions === 'string' && rawMentions.trim() && rawMentions !== '[]') {
    try {
      const parsed = JSON.parse(rawMentions);
      if (Array.isArray(parsed) && parsed.length > 0) {
        mentionedAdminIds = parsed.map(String);
      }
    } catch {
      // ignore invalid json
    }
  }
  const channelType: ChannelType = row.channel_type === 'line' ? 'line' : 'web';
  const rawDelivery = row.line_delivery_method ? String(row.line_delivery_method) : null;
  const lineDeliveryMethod: LineDeliveryMethod | null =
    rawDelivery === 'reply' || rawDelivery === 'push' || rawDelivery === 'failed' ? rawDelivery : null;
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    customerId: String(row.customer_id),
    senderType: row.sender_type as SenderType,
    senderId: row.sender_id ? String(row.sender_id) : null,
    senderName: String(row.sender_name ?? ''),
    content: String(row.content ?? ''),
    imageUrl: row.image_url ? String(row.image_url) : null,
    attachmentUrl: row.attachment_url ? String(row.attachment_url) : null,
    attachmentName: row.attachment_name ? String(row.attachment_name) : null,
    attachmentMime: row.attachment_mime ? String(row.attachment_mime) : null,
    attachmentSize: typeof row.attachment_size === 'number' ? row.attachment_size : null,
    isInternal: Boolean(row.is_internal),
    mentionedAdminIds,
    channelType,
    lineDeliveryMethod,
    lineDeliveryError: row.line_delivery_error ? String(row.line_delivery_error) : null,
    createdAt: Number(row.created_at ?? 0),
    roomCategoryName: row.room_category_name ? String(row.room_category_name) : undefined,
    roomCreatedAt: typeof row.room_created_at === 'number' ? row.room_created_at : undefined,
  };
}

function parseWelcomeImages(row: Record<string, unknown> | null | undefined): string[] {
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
  if (result.length === 0 && typeof row?.welcome_image_url === 'string' && row.welcome_image_url) {
    const legacy = sanitizeImageUrl(row.welcome_image_url);
    if (legacy) result.push(legacy);
  }
  return result;
}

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
      const obj = item as Record<string, unknown>;
      const d = Number(obj.day);
      if (!Number.isInteger(d) || d < 0 || d > 6) continue;
      const start = HHMM_RE.test(String(obj.start || '')) ? String(obj.start) : '09:00';
      const end = HHMM_RE.test(String(obj.end || '')) ? String(obj.end) : '18:00';
      byDay.set(d, { day: d, enabled: Boolean(obj.enabled), start, end });
    }
    base.schedule = [0, 1, 2, 3, 4, 5, 6].map((day) => byDay.get(day) ?? base.schedule[day]);
  }
  return base;
}

function sanitizeWelcomeBlocksInput(input: unknown): WelcomeBlock[] {
  if (!Array.isArray(input)) return [];
  const out: WelcomeBlock[] = [];
  for (let i = 0; i < input.length && out.length < MAX_WELCOME_BLOCKS; i++) {
    const raw = input[i];
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : `wb_${i}_${crypto.randomUUID().slice(0, 6)}`;
    if (obj.type === 'text') {
      const content = typeof obj.content === 'string' ? obj.content.trim().slice(0, 2000) : '';
      if (!content) continue;
      out.push({ id: rawId, type: 'text', content });
    } else if (obj.type === 'image') {
      const safeUrl = sanitizeImageUrl(typeof obj.imageUrl === 'string' ? obj.imageUrl : null);
      if (!safeUrl) continue;
      out.push({ id: rawId, type: 'image', imageUrl: safeUrl });
    }
  }
  return out;
}

function parseWelcomeBlocks(row: Record<string, unknown>, legacyMessage: string, legacyImages: string[]): WelcomeBlock[] {
  if (typeof row.welcome_blocks_json === 'string' && row.welcome_blocks_json.trim()) {
    try {
      const parsed = JSON.parse(row.welcome_blocks_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return sanitizeWelcomeBlocksInput(parsed);
      }
    } catch {
      // fall through to legacy synthesis
    }
  }
  const synthesized: WelcomeBlock[] = [];
  if (legacyMessage.trim()) {
    synthesized.push({ id: 'wb_legacy_text', type: 'text', content: legacyMessage.trim() });
  }
  for (let i = 0; i < legacyImages.length && synthesized.length < MAX_WELCOME_BLOCKS; i++) {
    synthesized.push({ id: `wb_legacy_img_${i}`, type: 'image', imageUrl: legacyImages[i] });
  }
  return synthesized;
}

function mapSiteSettings(row: Record<string, unknown> | null | undefined): SiteSettings {
  if (!row) {
    return {
      ...DEFAULT_SITE_SETTINGS,
      welcomeImages: [],
      welcomeBlocks: [...(DEFAULT_SITE_SETTINGS.welcomeBlocks || [])],
      businessHours: sanitizeBusinessHours(null),
    };
  }
  const rawPrimary = String(row.primary_color || '');
  const primary = HEX_COLOR_RE.test(rawPrimary) ? rawPrimary.toUpperCase() : DEFAULT_SITE_SETTINGS.primaryColor;
  const welcomeImages = parseWelcomeImages(row);
  const welcomeMessage = String(row.welcome_message ?? '');
  const welcomeBlocks = parseWelcomeBlocks(row, welcomeMessage, welcomeImages);
  let parsedBh: unknown = null;
  if (typeof row.business_hours_json === 'string' && row.business_hours_json.trim()) {
    try {
      parsedBh = JSON.parse(row.business_hours_json);
    } catch {
      parsedBh = null;
    }
  }
  const slaWarning = Math.max(
    1,
    Math.min(1440, Number(row.sla_warning_minutes ?? DEFAULT_SITE_SETTINGS.slaWarningMinutes) || 2)
  );
  const slaBreach = Math.max(
    slaWarning,
    Math.min(1440, Number(row.sla_breach_minutes ?? DEFAULT_SITE_SETTINGS.slaBreachMinutes) || 5)
  );
  return {
    siteName: String(row.site_name || DEFAULT_SITE_SETTINGS.siteName),
    logoUrl: sanitizeImageUrl(typeof row.logo_url === 'string' ? row.logo_url : null),
    primaryColor: primary,
    secondaryColor: primary,
    welcomeEnabled: Boolean(row.welcome_enabled),
    welcomeMessage,
    welcomeImageUrl: welcomeImages[0] ?? null,
    welcomeImages,
    welcomeBlocks,
    businessHours: sanitizeBusinessHours(parsedBh),
    slaWarningMinutes: slaWarning,
    slaBreachMinutes: slaBreach,
    autoAssignEnabled: Boolean(row.auto_assign_enabled),
    updatedAt: Number(row.updated_at || Date.now()),
  };
}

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

function mapFaq(row: Record<string, unknown>): FaqItem {
  return {
    id: String(row.id),
    question: String(row.question || ''),
    answer: String(row.answer || ''),
    imageUrls: parseFaqImages(row.images_json),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: Number(row.created_at ?? Date.now()),
    updatedAt: Number(row.updated_at ?? Date.now()),
  };
}

// --- Authentication & Sessions ---
export function getAuthStatus(envOverrides?: AuthEnvOverrides): { needsSetup: boolean; envConfigured: boolean } {
  const envPass = (envOverrides?.superadminPassword || '').trim();
  return { needsSetup: false, envConfigured: Boolean(envPass) };
}

export async function createSession(db: D1Database, adminId: string): Promise<string> {
  const token = generateSessionToken();
  const tokenHash = await hashSessionToken(token);
  const now = Date.now();
  await db
    .prepare('INSERT INTO sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, adminId, now, now + SESSION_TTL_MS)
    .run();
  return token;
}

export async function loginAdmin(
  db: D1Database,
  usernameRaw: string,
  password: string,
  envOverrides?: AuthEnvOverrides
): Promise<{ ok: true; token: string; admin: Admin } | { ok: false; error: string }> {
  const username = usernameRaw.trim().toLowerCase();
  if (!username || !password) {
    return { ok: false, error: 'กรุณากรอกชื่อผู้ใช้ (Username) และรหัสผ่าน' };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }

  const row = await db
    .prepare('SELECT * FROM admins WHERE LOWER(username) = ?')
    .bind(username)
    .first<Record<string, unknown>>();

  const envPass = (envOverrides?.superadminPassword || '').trim();
  const envUsername = (envOverrides?.superadminUsername || 'superadmin').trim().toLowerCase();

  // Only allow env SUPERADMIN_PASSWORD bootstrap when the account does not exist yet
  // or has no DB password hash. Once a password hash exists in DB, DB password is the sole authority
  // so changing password in the dashboard immediately invalidates any old env secret.
  if (envPass && username === envUsername && (!row || !row.password_hash)) {
    const matched = await constantTimeEqualString(password, envPass);
    if (matched) {
      let existing = row;
      if (!existing) {
        const allCatIds = (await listCategories(db)).map((c) => c.id);
        const id = `adm_${crypto.randomUUID().slice(0, 8)}`;
        const passHash = await hashPassword(envPass);
        await db
          .prepare(
            `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
             VALUES (?, ?, 'Superadmin', 'แอดมินหลัก', 'Superadmin', 'superadmin', '', ?, 'online', ?, ?, 'SA', '#4F46E5', ?)`
          )
          .bind(id, username, passHash, JSON.stringify(allCatIds), JSON.stringify(ALL_PERMISSIONS), Date.now())
          .run();
        existing = await db.prepare('SELECT * FROM admins WHERE id = ?').bind(id).first<Record<string, unknown>>();
      } else {
        const passHash = await hashPassword(envPass);
        await db
          .prepare("UPDATE admins SET account_role = 'superadmin', password_hash = ?, permissions_json = ? WHERE id = ?")
          .bind(passHash, JSON.stringify(ALL_PERMISSIONS), String(existing.id))
          .run();
      }
      const adminId = String(existing!.id);
      const token = await createSession(db, adminId);
      const admin = (await getAdminById(db, adminId))!;
      return { ok: true, token, admin };
    }
  }

  if (!row || !row.password_hash) {
    return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  const valid = await verifyPassword(password, String(row.password_hash));
  if (!valid) {
    return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }

  const token = await createSession(db, String(row.id));
  return { ok: true, token, admin: mapAdmin(row) };
}

export async function getAdminSessionByToken(
  db: D1Database,
  token: string | null | undefined
): Promise<{ admin: Admin; expiresAt: number } | null> {
  if (!token) return null;
  const tokenHash = await hashSessionToken(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT a.*, s.expires_at AS session_expires_at
       FROM sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .bind(tokenHash, now)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return { admin: mapAdmin(row), expiresAt: Number(row.session_expires_at ?? 0) };
}

export async function getAdminBySessionToken(
  db: D1Database,
  token: string | null | undefined
): Promise<Admin | null> {
  const session = await getAdminSessionByToken(db, token);
  return session ? session.admin : null;
}

export async function revokeSession(db: D1Database, token: string): Promise<string> {
  const tokenHash = await hashSessionToken(token);
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  return tokenHash;
}

export async function revokeAllSessionsForAdmin(db: D1Database, adminId: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(adminId).run();
}

export async function cleanupExpiredSessions(db: D1Database): Promise<number> {
  const now = Date.now();
  const cutoff48h = now - 48 * 60 * 60 * 1000;
  const [sessRes] = await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM line_form_submissions WHERE submitted_at <= ?').bind(cutoff48h),
    db.prepare('DELETE FROM line_webhook_events WHERE created_at <= ?').bind(cutoff48h),
  ]);
  return sessRes.meta?.changes ?? 0;
}

export async function isLineFormTokenUsed(db: D1Database, tokenHash: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM line_form_submissions WHERE token_hash = ?')
    .bind(tokenHash)
    .first();
  return Boolean(row);
}

export async function markLineFormTokenUsed(db: D1Database, tokenHash: string, now = Date.now()): Promise<boolean> {
  const res = await db
    .prepare('INSERT OR IGNORE INTO line_form_submissions (token_hash, submitted_at) VALUES (?, ?)')
    .bind(tokenHash, now)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function updateOwnProfile(
  db: D1Database,
  adminId: string,
  input: { displayName?: string; status?: AdminStatus; name?: string }
): Promise<Admin | null> {
  const existing = await db
    .prepare('SELECT * FROM admins WHERE id = ?')
    .bind(adminId)
    .first<Record<string, unknown>>();
  if (!existing) return null;
  const nextName = input.name !== undefined && input.name.trim() ? input.name.trim() : String(existing.name);
  const nextDisplay =
    input.displayName !== undefined && input.displayName.trim()
      ? input.displayName.trim()
      : String(existing.display_name);
  const nextStatus = input.status ?? (existing.status as AdminStatus);
  await db
    .prepare('UPDATE admins SET name = ?, display_name = ?, status = ?, initials = ? WHERE id = ?')
    .bind(nextName, nextDisplay, nextStatus, makeInitials(nextName), adminId)
    .run();
  return getAdminById(db, adminId);
}

export async function changeOwnPassword(
  db: D1Database,
  adminId: string,
  currentPassword: string,
  newPassword: string,
  envOverrides?: AuthEnvOverrides
): Promise<{ ok: true; token: string; tokenHash: string; admin: Admin } | { ok: false; error: string }> {
  const existing = await db
    .prepare('SELECT * FROM admins WHERE id = ?')
    .bind(adminId)
    .first<Record<string, unknown>>();
  if (!existing) return { ok: false, error: 'ไม่พบข้อมูลบัญชี' };

  if (!currentPassword || currentPassword.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  }

  const hasDbHash = Boolean(existing.password_hash);
  const envPass = (envOverrides?.superadminPassword || '').trim();
  const envUsername = (envOverrides?.superadminUsername || 'superadmin').trim().toLowerCase();
  const isEnvMatch =
    !hasDbHash &&
    Boolean(envPass) &&
    String(existing.username).toLowerCase() === envUsername &&
    (await constantTimeEqualString(currentPassword, envPass));

  const isHashMatch =
    hasDbHash && (await verifyPassword(currentPassword, String(existing.password_hash)));
  if (!isHashMatch && !isEnvMatch) {
    return { ok: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  }
  if (!newPassword || newPassword.length < 6 || newPassword.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: 'รหัสผ่านใหม่ต้องมี 6–128 ตัวอักษร' };
  }

  const nextHash = await hashPassword(newPassword);
  const newToken = generateSessionToken();
  const newTokenHash = await hashSessionToken(newToken);
  const now = Date.now();

  await db.batch([
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').bind(nextHash, adminId),
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(adminId),
    db
      .prepare('INSERT INTO sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(newTokenHash, adminId, now, now + SESSION_TTL_MS),
  ]);

  const admin = (await getAdminById(db, adminId))!;
  return { ok: true, token: newToken, tokenHash: newTokenHash, admin };
}

// --- Categories CRUD ---
export async function listCategories(db: D1Queryable): Promise<Category[]> {
  const { results } = await db
    .prepare('SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC')
    .all<Record<string, unknown>>();
  return results.map(mapCategory);
}

export async function createCategory(
  db: D1Database,
  input: { name: string; description: string; color: string }
): Promise<Category> {
  const id = `cat_${crypto.randomUUID().slice(0, 8)}`;
  const maxRow = await db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories')
    .first<{ m: number }>();
  const maxOrder = Number(maxRow?.m ?? 0);
  const now = Date.now();
  await db
    .prepare('INSERT INTO categories (id, name, description, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, input.name.trim(), input.description.trim(), input.color || '#4F46E5', maxOrder + 1, now)
    .run();
  const row = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return mapCategory(row!);
}

export async function updateCategory(
  db: D1Database,
  id: string,
  input: { name?: string; description?: string; color?: string }
): Promise<Category | null> {
  const existing = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!existing) return null;
  await db
    .prepare('UPDATE categories SET name = ?, description = ?, color = ? WHERE id = ?')
    .bind(
      input.name !== undefined ? input.name.trim() : String(existing.name),
      input.description !== undefined ? input.description.trim() : String(existing.description),
      input.color !== undefined ? input.color : String(existing.color),
      id
    )
    .run();
  const row = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? mapCategory(row) : null;
}

export async function deleteCategory(db: D1Database, id: string): Promise<{ ok: boolean; error?: string }> {
  const roomCountRow = await db
    .prepare('SELECT COUNT(*) AS c FROM rooms WHERE category_id = ?')
    .bind(id)
    .first<{ c: number }>();
  if (Number(roomCountRow?.c ?? 0) > 0) {
    return { ok: false, error: 'ไม่สามารถลบหมวดหมู่ที่มีประวัติห้องแชทผูกอยู่ได้' };
  }
  const totalCatsRow = await db.prepare('SELECT COUNT(*) AS c FROM categories').first<{ c: number }>();
  if (Number(totalCatsRow?.c ?? 0) <= 1) {
    return { ok: false, error: 'ต้องมีหมวดหมู่อย่างน้อย 1 รายการในระบบ' };
  }
  await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  return { ok: true };
}

// --- Tags & Customer Tags ---
export async function listTags(db: D1Database): Promise<Tag[]> {
  const { results } = await db.prepare('SELECT * FROM tags ORDER BY created_at ASC').all<Record<string, unknown>>();
  return results.map(mapTag);
}

export async function createTag(db: D1Database, input: { name: string; color: string }): Promise<Tag> {
  const id = `tag_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  await db
    .prepare('INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, input.name.trim(), input.color || '#4F46E5', now)
    .run();
  const row = await db.prepare('SELECT * FROM tags WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return mapTag(row!);
}

export async function deleteTag(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM tags WHERE id = ?').bind(id).run();
}

export async function canAdminAccessCustomer(
  db: D1Database,
  admin: Admin,
  customerId: string
): Promise<boolean> {
  if (hasPermission(admin, 'canViewAllCategories')) return true;
  const { results: rawRooms } = await db
    .prepare('SELECT id, category_id, assigned_admin_id FROM rooms WHERE customer_id = ?')
    .bind(customerId)
    .all<Record<string, unknown>>();
  return rawRooms.some((r) => canAdminAccessRawRoom(admin, r));
}

export async function setCustomerTags(db: D1Database, customerId: string, tagIds: string[]): Promise<Tag[]> {
  const now = Date.now();
  const uniqueIds = Array.from(new Set(tagIds.filter((t) => typeof t === 'string' && t.trim().length > 0)));
  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM customer_tags WHERE customer_id = ?').bind(customerId),
  ];
  for (const tid of uniqueIds) {
    stmts.push(
      db
        .prepare('INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES (?, ?, ?)')
        .bind(customerId, tid, now)
    );
  }
  await db.batch(stmts);
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.color, t.created_at
       FROM customer_tags ct
       JOIN tags t ON t.id = ct.tag_id
       WHERE ct.customer_id = ?
       ORDER BY ct.created_at ASC`
    )
    .bind(customerId)
    .all<Record<string, unknown>>();
  return results.map(mapTag);
}

// --- Room Pins & Mutes (per Admin) ---
export async function getPinnedRoomIds(db: D1Database, adminId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT room_id FROM room_pins WHERE admin_id = ? ORDER BY pinned_at DESC')
    .bind(adminId)
    .all<{ room_id: string }>();
  return results.map((r) => r.room_id);
}

export async function toggleRoomPin(
  db: D1Database,
  adminId: string,
  roomId: string
): Promise<{ isPinned: boolean; pinnedRoomIds: string[] }> {
  const existing = await db
    .prepare('SELECT 1 AS ok FROM room_pins WHERE admin_id = ? AND room_id = ?')
    .bind(adminId, roomId)
    .first();
  if (existing) {
    await db.prepare('DELETE FROM room_pins WHERE admin_id = ? AND room_id = ?').bind(adminId, roomId).run();
    return { isPinned: false, pinnedRoomIds: await getPinnedRoomIds(db, adminId) };
  }
  await db
    .prepare('INSERT OR REPLACE INTO room_pins (admin_id, room_id, pinned_at) VALUES (?, ?, ?)')
    .bind(adminId, roomId, Date.now())
    .run();
  return { isPinned: true, pinnedRoomIds: await getPinnedRoomIds(db, adminId) };
}

export async function getMutedRoomIds(db: D1Database, adminId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT room_id FROM room_mutes WHERE admin_id = ? ORDER BY muted_at DESC')
    .bind(adminId)
    .all<{ room_id: string }>();
  return results.map((r) => r.room_id);
}

export async function toggleRoomMute(
  db: D1Database,
  adminId: string,
  roomId: string
): Promise<{ isMuted: boolean; mutedRoomIds: string[] }> {
  const existing = await db
    .prepare('SELECT 1 AS ok FROM room_mutes WHERE admin_id = ? AND room_id = ?')
    .bind(adminId, roomId)
    .first();
  if (existing) {
    await db.prepare('DELETE FROM room_mutes WHERE admin_id = ? AND room_id = ?').bind(adminId, roomId).run();
    return { isMuted: false, mutedRoomIds: await getMutedRoomIds(db, adminId) };
  }
  await db
    .prepare('INSERT OR REPLACE INTO room_mutes (admin_id, room_id, muted_at) VALUES (?, ?, ?)')
    .bind(adminId, roomId, Date.now())
    .run();
  return { isMuted: true, mutedRoomIds: await getMutedRoomIds(db, adminId) };
}

// --- Site Settings ---
export async function getSiteSettings(db: D1Queryable): Promise<SiteSettings> {
  const row = await db
    .prepare("SELECT * FROM site_settings WHERE id = 'default'")
    .first<Record<string, unknown>>();
  return mapSiteSettings(row);
}

export async function updateSiteSettings(
  db: D1Database,
  input: {
    siteName?: string;
    logoUrl?: string | null;
    primaryColor?: string;
    secondaryColor?: string;
    welcomeEnabled?: boolean;
    welcomeMessage?: string;
    welcomeImageUrl?: string | null;
    welcomeImages?: string[];
    welcomeBlocks?: WelcomeBlock[];
    businessHours?: BusinessHoursConfig;
    slaWarningMinutes?: number;
    slaBreachMinutes?: number;
    autoAssignEnabled?: boolean;
  }
): Promise<{ ok: true; siteSettings: SiteSettings } | { ok: false; error: string }> {
  const current = await getSiteSettings(db);

  const nextSiteName = input.siteName !== undefined ? input.siteName.trim().slice(0, 60) : current.siteName;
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
  const nextSecondary = nextPrimary;

  const nextLogoUrl = input.logoUrl !== undefined ? sanitizeImageUrl(input.logoUrl) : current.logoUrl;
  const nextWelcomeEnabled =
    input.welcomeEnabled !== undefined ? Boolean(input.welcomeEnabled) : current.welcomeEnabled;

  let nextWelcomeBlocks: WelcomeBlock[] = current.welcomeBlocks || [];
  let nextWelcomeMessage =
    input.welcomeMessage !== undefined ? input.welcomeMessage.trim().slice(0, 2000) : current.welcomeMessage;
  let nextWelcomeImages = current.welcomeImages;

  if (Array.isArray(input.welcomeBlocks)) {
    if (input.welcomeBlocks.length > MAX_WELCOME_BLOCKS) {
      return { ok: false, error: `ข้อความและรูปภาพต้อนรับรวมกันได้สูงสุด ${MAX_WELCOME_BLOCKS} รายการ` };
    }
    nextWelcomeBlocks = sanitizeWelcomeBlocksInput(input.welcomeBlocks);
    const firstText = nextWelcomeBlocks.find((b) => b.type === 'text' && b.content)?.content ?? '';
    const imgs = nextWelcomeBlocks
      .filter((b) => b.type === 'image' && b.imageUrl)
      .map((b) => b.imageUrl as string);
    nextWelcomeMessage = firstText;
    nextWelcomeImages = imgs;
  } else {
    if (Array.isArray(input.welcomeImages)) {
      nextWelcomeImages = input.welcomeImages
        .map((u) => sanitizeImageUrl(typeof u === 'string' ? u : null))
        .filter((u): u is string => Boolean(u))
        .slice(0, MAX_WELCOME_BLOCKS);
    } else if (input.welcomeImageUrl !== undefined) {
      const single = sanitizeImageUrl(input.welcomeImageUrl);
      nextWelcomeImages = single ? [single] : [];
    }
    if (input.welcomeMessage !== undefined || Array.isArray(input.welcomeImages) || input.welcomeImageUrl !== undefined) {
      const rebuilt: WelcomeBlock[] = [];
      if (nextWelcomeMessage.trim()) {
        rebuilt.push({ id: 'wb_text_1', type: 'text', content: nextWelcomeMessage.trim() });
      }
      for (let i = 0; i < nextWelcomeImages.length && rebuilt.length < MAX_WELCOME_BLOCKS; i++) {
        rebuilt.push({ id: `wb_img_${i + 1}`, type: 'image', imageUrl: nextWelcomeImages[i] });
      }
      nextWelcomeBlocks = rebuilt;
    }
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
  await db
    .prepare(
      `INSERT INTO site_settings (
         id, site_name, logo_url, primary_color, secondary_color,
         welcome_enabled, welcome_message, welcome_image_url, welcome_images_json, welcome_blocks_json,
         business_hours_json, sla_warning_minutes, sla_breach_minutes, auto_assign_enabled, updated_at
       ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         site_name = excluded.site_name,
         logo_url = excluded.logo_url,
         primary_color = excluded.primary_color,
         secondary_color = excluded.secondary_color,
         welcome_enabled = excluded.welcome_enabled,
         welcome_message = excluded.welcome_message,
         welcome_image_url = excluded.welcome_image_url,
         welcome_images_json = excluded.welcome_images_json,
         welcome_blocks_json = excluded.welcome_blocks_json,
         business_hours_json = excluded.business_hours_json,
         sla_warning_minutes = excluded.sla_warning_minutes,
         sla_breach_minutes = excluded.sla_breach_minutes,
         auto_assign_enabled = excluded.auto_assign_enabled,
         updated_at = excluded.updated_at`
    )
    .bind(
      nextSiteName,
      nextLogoUrl,
      nextPrimary,
      nextSecondary,
      nextWelcomeEnabled ? 1 : 0,
      nextWelcomeMessage,
      nextWelcomeImageUrl,
      JSON.stringify(nextWelcomeImages),
      JSON.stringify(nextWelcomeBlocks),
      JSON.stringify(nextBusinessHours),
      nextSlaWarning,
      nextSlaBreach,
      nextAutoAssign ? 1 : 0,
      now
    )
    .run();

  return { ok: true, siteSettings: await getSiteSettings(db) };
}

// --- FAQs CRUD ---
export async function listFaqs(db: D1Queryable, activeOnly = false): Promise<FaqItem[]> {
  const sql = activeOnly
    ? 'SELECT * FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC'
    : 'SELECT * FROM faqs ORDER BY sort_order ASC, created_at ASC';
  const { results } = await db.prepare(sql).all<Record<string, unknown>>();
  return results.map(mapFaq);
}

export async function createFaq(
  db: D1Database,
  input: { question: string; answer?: string; imageUrls?: string[]; isActive?: boolean }
): Promise<{ ok: true; faq: FaqItem } | { ok: false; error: string }> {
  const question = (input.question || '').trim().slice(0, 200);
  const answer = (input.answer || '').trim().slice(0, 2000);
  const imageUrls = Array.isArray(input.imageUrls)
    ? input.imageUrls
        .map((u) => sanitizeImageUrl(typeof u === 'string' ? u : null))
        .filter((u): u is string => Boolean(u))
        .slice(0, MAX_FAQ_IMAGES)
    : [];

  if (!question) return { ok: false, error: 'กรุณาระบุหัวข้อคำถามที่พบบ่อย' };
  if (!answer && imageUrls.length === 0) {
    return { ok: false, error: 'กรุณาระบุคำตอบหรือแนบรูปภาพคำตอบอย่างน้อย 1 รายการ' };
  }

  const maxSortRow = await db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM faqs').first<{ m: number }>();
  const nextOrder = Number(maxSortRow?.m ?? -1) + 1;
  const now = Date.now();
  const id = `faq_${crypto.randomUUID().slice(0, 10)}`;

  await db
    .prepare(
      `INSERT INTO faqs (id, question, answer, images_json, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(id, question, answer, JSON.stringify(imageUrls), input.isActive === false ? 0 : 1, nextOrder, now, now)
    .run();

  const row = await db.prepare('SELECT * FROM faqs WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return { ok: true, faq: mapFaq(row!) };
}

export async function updateFaq(
  db: D1Database,
  id: string,
  input: { question?: string; answer?: string; imageUrls?: string[]; isActive?: boolean; sortOrder?: number }
): Promise<{ ok: true; faq: FaqItem } | { ok: false; error: string }> {
  const existingRow = await db.prepare('SELECT * FROM faqs WHERE id = ?').bind(id).first<Record<string, unknown>>();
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

  if (!nextQuestion) return { ok: false, error: 'กรุณาระบุหัวข้อคำถามที่พบบ่อย' };
  if (!nextAnswer && nextImageUrls.length === 0) {
    return { ok: false, error: 'กรุณาระบุคำตอบหรือแนบรูปภาพคำตอบอย่างน้อย 1 รายการ' };
  }

  const now = Date.now();
  await db
    .prepare(
      `UPDATE faqs
       SET question = ?, answer = ?, images_json = ?, is_active = ?, sort_order = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(nextQuestion, nextAnswer, JSON.stringify(nextImageUrls), nextIsActive ? 1 : 0, nextSortOrder, now, id)
    .run();

  const row = await db.prepare('SELECT * FROM faqs WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return { ok: true, faq: mapFaq(row!) };
}

export async function reorderFaqs(db: D1Database, ids: string[]): Promise<FaqItem[]> {
  const cleanIds = ids.filter((id) => typeof id === 'string' && id.trim().length > 0);
  if (cleanIds.length > 0) {
    const now = Date.now();
    const stmts = cleanIds.map((id, idx) =>
      db.prepare('UPDATE faqs SET sort_order = ?, updated_at = ? WHERE id = ?').bind(idx, now, id)
    );
    await db.batch(stmts);
  }
  return listFaqs(db, false);
}

export async function deleteFaq(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM faqs WHERE id = ?').bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

// --- Admins CRUD ---
export async function listAdmins(db: D1Database): Promise<Admin[]> {
  const { results } = await db
    .prepare('SELECT * FROM admins ORDER BY account_role DESC, created_at ASC')
    .all<Record<string, unknown>>();
  return results.map(mapAdmin);
}

export async function getAdminById(db: D1Database, id: string): Promise<Admin | null> {
  const row = await db.prepare('SELECT * FROM admins WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? mapAdmin(row) : null;
}

export async function createAdmin(
  db: D1Database,
  input: {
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
  }
): Promise<{ ok: true; admin: Admin } | { ok: false; error: string }> {
  const username = input.username.trim().toLowerCase();
  if (!username || !/^[a-z0-9._-]{2,32}$/.test(username)) {
    return { ok: false, error: 'ชื่อผู้ใช้ (Username) ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 2-32 ตัว (ไม่มีเว้นวรรค)' };
  }
  if (!input.password || input.password.length < 6 || input.password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: 'กรุณากำหนดรหัสผ่าน 6–128 ตัวอักษร' };
  }
  const dup = await db.prepare('SELECT id FROM admins WHERE LOWER(username) = ?').bind(username).first();
  if (dup) return { ok: false, error: 'ชื่อผู้ใช้นี้ถูกใช้งานแล้วในระบบ' };

  const id = `adm_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const cleanName = input.name.trim() || username;
  const displayName = (input.displayName || '').trim() || getCustomerVisibleAdminName({ name: cleanName });
  const perms: AdminPermissions =
    input.accountRole === 'superadmin'
      ? { ...ALL_PERMISSIONS }
      : { ...DEFAULT_ADMIN_PERMISSIONS, ...(input.permissions || {}) };
  const passHash = await hashPassword(input.password);

  await db
    .prepare(
      `INSERT INTO admins (id, username, name, display_name, role, account_role, email, password_hash, status, category_ids_json, permissions_json, initials, avatar_color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      username,
      cleanName,
      displayName,
      input.role.trim() || (input.accountRole === 'superadmin' ? 'Superadmin' : 'เจ้าหน้าที่ซัพพอร์ต'),
      input.accountRole,
      passHash,
      input.status || 'online',
      JSON.stringify(input.categoryIds || []),
      JSON.stringify(perms),
      makeInitials(cleanName),
      input.avatarColor || '#4F46E5',
      now
    )
    .run();

  return { ok: true, admin: (await getAdminById(db, id))! };
}

export async function updateAdmin(
  db: D1Database,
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
): Promise<{ ok: true; admin: Admin; revokedSessions: boolean } | { ok: false; error: string }> {
  const existing = await db.prepare('SELECT * FROM admins WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!existing) return { ok: false, error: 'ไม่พบแอดมิน' };

  const nextUsername = input.username !== undefined ? input.username.trim().toLowerCase() : String(existing.username);
  if (!nextUsername || !/^[a-z0-9._-]{2,32}$/.test(nextUsername)) {
    return { ok: false, error: 'ชื่อผู้ใช้ (Username) ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 2-32 ตัว' };
  }
  if (nextUsername !== String(existing.username).toLowerCase()) {
    const dup = await db
      .prepare('SELECT id FROM admins WHERE LOWER(username) = ? AND id != ?')
      .bind(nextUsername, id)
      .first();
    if (dup) return { ok: false, error: 'ชื่อผู้ใช้นี้ถูกใช้งานแล้วโดยบัญชีอื่น' };
  }

  const nextAccountRole: AccountRole =
    input.accountRole ?? (existing.account_role === 'superadmin' ? 'superadmin' : 'admin');
  if (existing.account_role === 'superadmin' && nextAccountRole !== 'superadmin') {
    const supCountRow = await db
      .prepare("SELECT COUNT(*) AS c FROM admins WHERE account_role = 'superadmin'")
      .first<{ c: number }>();
    if (Number(supCountRow?.c ?? 0) <= 1) {
      return { ok: false, error: 'ต้องมีบัญชี Superadmin อย่างน้อย 1 บัญชีในระบบ' };
    }
  }

  let nextPasswordHash = String(existing.password_hash ?? '');
  let passwordChanged = false;
  if (input.password !== undefined && input.password.trim().length > 0) {
    if (input.password.length < 6 || input.password.length > MAX_PASSWORD_LENGTH) {
      return { ok: false, error: 'รหัสผ่านใหม่ต้องมี 6–128 ตัวอักษร' };
    }
    nextPasswordHash = await hashPassword(input.password);
    passwordChanged = true;
  }

  const nextName = input.name !== undefined ? input.name.trim() : String(existing.name);
  const nextDisplay =
    input.displayName !== undefined
      ? input.displayName.trim() || getCustomerVisibleAdminName({ name: nextName })
      : String(existing.display_name);

  const existingAccountRole: AccountRole = existing.account_role === 'superadmin' ? 'superadmin' : 'admin';
  let currentPerms: AdminPermissions =
    existingAccountRole === 'superadmin' ? { ...ALL_PERMISSIONS } : { ...DEFAULT_ADMIN_PERMISSIONS };
  if (existingAccountRole !== 'superadmin') {
    try {
      currentPerms = { ...DEFAULT_ADMIN_PERMISSIONS, ...JSON.parse(String(existing.permissions_json || '{}')) };
    } catch {
      currentPerms = { ...DEFAULT_ADMIN_PERMISSIONS };
    }
  }
  const nextPerms: AdminPermissions =
    nextAccountRole === 'superadmin'
      ? { ...ALL_PERMISSIONS }
      : input.permissions
        ? { ...currentPerms, ...input.permissions }
        : currentPerms;

  let currentCategoryIds: string[] = [];
  try {
    const parsedCats = JSON.parse(String(existing.category_ids_json || '[]'));
    currentCategoryIds = Array.isArray(parsedCats) ? parsedCats.map(String) : [];
  } catch {
    currentCategoryIds = [];
  }
  const nextCategoryIds = input.categoryIds !== undefined ? input.categoryIds.map(String) : currentCategoryIds;
  const nextCategoryIdsJson = JSON.stringify(nextCategoryIds);
  const nextPermsJson = JSON.stringify(nextPerms);

  const permsDiffer = (Object.keys(ALL_PERMISSIONS) as Array<keyof AdminPermissions>).some(
    (k) => Boolean(currentPerms[k]) !== Boolean(nextPerms[k])
  );
  const catsDiffer =
    currentCategoryIds.length !== nextCategoryIds.length ||
    [...currentCategoryIds].sort().join('\0') !== [...nextCategoryIds].sort().join('\0');

  const privilegeChanged =
    passwordChanged ||
    nextAccountRole !== existingAccountRole ||
    permsDiffer ||
    catsDiffer;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE admins
         SET username = ?, name = ?, display_name = ?, role = ?, account_role = ?, password_hash = ?,
             status = ?, category_ids_json = ?, permissions_json = ?, initials = ?, avatar_color = ?
         WHERE id = ?`
      )
      .bind(
        nextUsername,
        nextName,
        nextDisplay,
        input.role !== undefined ? input.role.trim() : String(existing.role),
        nextAccountRole,
        nextPasswordHash,
        input.status !== undefined ? input.status : String(existing.status),
        nextCategoryIdsJson,
        nextPermsJson,
        makeInitials(nextName),
        input.avatarColor !== undefined ? input.avatarColor : String(existing.avatar_color),
        id
      ),
  ];

  if (privilegeChanged) {
    stmts.push(db.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id));
  }

  await db.batch(stmts);

  return { ok: true, admin: (await getAdminById(db, id))!, revokedSessions: privilegeChanged };
}

export async function deleteAdmin(
  db: D1Database,
  id: string
): Promise<{ ok: boolean; error?: string; requeuedRoomIds?: string[] }> {
  const existing = await db
    .prepare('SELECT account_role FROM admins WHERE id = ?')
    .bind(id)
    .first<{ account_role: string }>();
  if (!existing) return { ok: false, error: 'ไม่พบแอดมิน' };
  if (existing.account_role === 'superadmin') {
    const supCountRow = await db
      .prepare("SELECT COUNT(*) AS c FROM admins WHERE account_role = 'superadmin'")
      .first<{ c: number }>();
    if (Number(supCountRow?.c ?? 0) <= 1) {
      return { ok: false, error: 'ไม่สามารถลบ Superadmin คนสุดท้ายของระบบได้' };
    }
  }
  const activeRoomsRes = await db
    .prepare("SELECT id FROM rooms WHERE assigned_admin_id = ? AND status = 'active'")
    .bind(id)
    .all<{ id: string }>();
  const requeuedRoomIds = activeRoomsRes.results.map((r) => r.id);

  await db.batch([
    // Re-queue active rooms assigned to the deleted admin so customers are not stranded
    db
      .prepare("UPDATE rooms SET status = 'queued', assigned_admin_id = NULL WHERE assigned_admin_id = ? AND status = 'active'")
      .bind(id),
    db.prepare('UPDATE rooms SET assigned_admin_id = NULL WHERE assigned_admin_id = ?').bind(id),
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id),
    db.prepare('DELETE FROM admins WHERE id = ?').bind(id),
  ]);
  return { ok: true, requeuedRoomIds };
}

// --- Canned Responses CRUD ---
function mapCanned(r: Record<string, unknown>): CannedResponse {
  return {
    id: String(r.id),
    shortcut: String(r.shortcut),
    title: String(r.title),
    content: String(r.content),
    categoryId: r.category_id ? String(r.category_id) : null,
    imageUrl: sanitizeImageUrl(typeof r.image_url === 'string' ? r.image_url : null),
    createdAt: Number(r.created_at ?? 0),
  };
}

export async function listCannedResponses(db: D1Database): Promise<CannedResponse[]> {
  const { results } = await db
    .prepare('SELECT * FROM canned_responses ORDER BY created_at DESC')
    .all<Record<string, unknown>>();
  return results.map(mapCanned);
}

export async function createCannedResponse(
  db: D1Database,
  input: { shortcut: string; title: string; content: string; categoryId: string | null; imageUrl?: string | null }
): Promise<CannedResponse> {
  const id = `can_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const normalizedShortcut = input.shortcut.trim().startsWith('/') ? input.shortcut.trim() : `/${input.shortcut.trim()}`;
  const safeImg = sanitizeImageUrl(input.imageUrl);
  await db
    .prepare(
      'INSERT INTO canned_responses (id, shortcut, title, content, category_id, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(id, normalizedShortcut, input.title.trim(), input.content.trim(), input.categoryId || null, safeImg, now)
    .run();
  const row = await db.prepare('SELECT * FROM canned_responses WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return mapCanned(row!);
}

export async function updateCannedResponse(
  db: D1Database,
  id: string,
  input: { shortcut?: string; title?: string; content?: string; categoryId?: string | null; imageUrl?: string | null }
): Promise<CannedResponse | null> {
  const existing = await db
    .prepare('SELECT * FROM canned_responses WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) return null;
  const rawShortcut = input.shortcut !== undefined ? input.shortcut.trim() : String(existing.shortcut);
  const normalizedShortcut = rawShortcut.startsWith('/') ? rawShortcut : `/${rawShortcut}`;
  const nextImageUrl =
    input.imageUrl !== undefined
      ? sanitizeImageUrl(input.imageUrl)
      : typeof existing.image_url === 'string'
        ? existing.image_url
        : null;
  await db
    .prepare('UPDATE canned_responses SET shortcut = ?, title = ?, content = ?, category_id = ?, image_url = ? WHERE id = ?')
    .bind(
      normalizedShortcut,
      input.title !== undefined ? input.title.trim() : String(existing.title),
      input.content !== undefined ? input.content.trim() : String(existing.content),
      input.categoryId !== undefined ? input.categoryId : existing.category_id ?? null,
      nextImageUrl,
      id
    )
    .run();
  const row = await db.prepare('SELECT * FROM canned_responses WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? mapCanned(row) : null;
}

export async function deleteCannedResponse(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM canned_responses WHERE id = ?').bind(id).run();
}

function chunkIds(ids: string[], size = 80): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

// --- Rooms & Queue ---
interface HydrateRoomsPreloaded {
  categoriesList?: Category[];
  adminsList?: Admin[];
  pinnedIds?: string[];
  mutedIds?: string[];
  lineChannelsMap?: Map<string, LineChannelBrief>;
}

async function hydrateRooms(
  db: D1Database,
  rawRooms: Record<string, unknown>[],
  forAdminId?: string,
  preloaded?: HydrateRoomsPreloaded
): Promise<Room[]> {
  if (rawRooms.length === 0) return [];

  const uniqueCustomerIds = Array.from(new Set(rawRooms.map((r) => String(r.customer_id))));
  const customerChunks = chunkIds(uniqueCustomerIds, 80);
  const hasQueued = rawRooms.some((r) => r.status === 'queued');
  const hasLineRooms = rawRooms.some((r) => r.channel_type === 'line' || Boolean(r.line_channel_id));

  const stmts: D1PreparedStatement[] = [];
  let idxCategories = -1;
  let idxAdmins = -1;
  let idxPins = -1;
  let idxMutes = -1;
  let idxQueued = -1;
  let idxLineChannels = -1;
  const custChunkIndices: number[] = [];
  const tagChunkIndices: number[] = [];
  const countChunkIndices: number[] = [];

  if (!preloaded?.categoriesList) {
    idxCategories = stmts.length;
    stmts.push(db.prepare('SELECT * FROM categories ORDER BY created_at ASC'));
  }
  if (!preloaded?.adminsList) {
    idxAdmins = stmts.length;
    stmts.push(db.prepare('SELECT * FROM admins ORDER BY account_role DESC, created_at ASC'));
  }
  if (forAdminId && !preloaded?.pinnedIds) {
    idxPins = stmts.length;
    stmts.push(db.prepare('SELECT room_id FROM room_pins WHERE admin_id = ? ORDER BY pinned_at DESC').bind(forAdminId));
  }
  if (forAdminId && !preloaded?.mutedIds) {
    idxMutes = stmts.length;
    stmts.push(db.prepare('SELECT room_id FROM room_mutes WHERE admin_id = ? ORDER BY muted_at DESC').bind(forAdminId));
  }
  if (hasQueued) {
    idxQueued = stmts.length;
    stmts.push(db.prepare("SELECT id FROM rooms WHERE status = 'queued' ORDER BY created_at ASC"));
  }
  if (hasLineRooms && !preloaded?.lineChannelsMap) {
    idxLineChannels = stmts.length;
    stmts.push(db.prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels'));
  }

  for (const chunk of customerChunks) {
    const ph = chunk.map(() => '?').join(', ');
    custChunkIndices.push(stmts.length);
    stmts.push(db.prepare(`SELECT * FROM customers WHERE id IN (${ph})`).bind(...chunk));

    tagChunkIndices.push(stmts.length);
    stmts.push(
      db
        .prepare(
          `SELECT ct.customer_id, t.id, t.name, t.color, t.created_at
           FROM customer_tags ct
           JOIN tags t ON t.id = ct.tag_id
           WHERE ct.customer_id IN (${ph})
           ORDER BY ct.created_at ASC`
        )
        .bind(...chunk)
    );

    countChunkIndices.push(stmts.length);
    stmts.push(
      db.prepare(`SELECT customer_id, COUNT(*) AS c FROM rooms WHERE customer_id IN (${ph}) GROUP BY customer_id`).bind(...chunk)
    );
  }

  const batchResults = stmts.length > 0 ? await db.batch(stmts) : [];

  const categoriesList =
    preloaded?.categoriesList ??
    (idxCategories >= 0
      ? (batchResults[idxCategories].results as Record<string, unknown>[]).map(mapCategory)
      : []);
  const adminsList =
    preloaded?.adminsList ??
    (idxAdmins >= 0 ? (batchResults[idxAdmins].results as Record<string, unknown>[]).map(mapAdmin) : []);
  const pinnedIds =
    preloaded?.pinnedIds ??
    (idxPins >= 0 ? (batchResults[idxPins].results as Array<{ room_id: string }>).map((r) => r.room_id) : []);
  const mutedIds =
    preloaded?.mutedIds ??
    (idxMutes >= 0 ? (batchResults[idxMutes].results as Array<{ room_id: string }>).map((r) => r.room_id) : []);

  const lineChannelsMap = new Map<string, LineChannelBrief>(preloaded?.lineChannelsMap ?? []);
  if (idxLineChannels >= 0) {
    for (const ch of batchResults[idxLineChannels].results as Record<string, unknown>[]) {
      const id = String(ch.id);
      const label = String(ch.name ?? '').trim() || String(ch.bot_display_name ?? '').trim() || 'LINE OA';
      const rawColor = String(ch.badge_color ?? '');
      lineChannelsMap.set(id, {
        id,
        name: label,
        badgeColor: HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E',
      });
    }
  }

  const categories = new Map(categoriesList.map((c) => [c.id, c]));
  const admins = new Map(adminsList.map((a) => [a.id, a]));
  const pinnedSet = new Set(pinnedIds);
  const mutedSet = new Set(mutedIds);

  const queuePosMap = new Map<string, number>();
  if (idxQueued >= 0) {
    (batchResults[idxQueued].results as Array<{ id: string }>).forEach((r, idx) => queuePosMap.set(r.id, idx + 1));
  }

  const customersMap = new Map<string, Record<string, unknown>>();
  for (const idx of custChunkIndices) {
    for (const c of batchResults[idx].results as Record<string, unknown>[]) {
      customersMap.set(String(c.id), c);
    }
  }

  const tagsByCustomer = new Map<string, Tag[]>();
  for (const idx of tagChunkIndices) {
    for (const r of batchResults[idx].results as Record<string, unknown>[]) {
      const cid = String(r.customer_id);
      const arr = tagsByCustomer.get(cid) || [];
      arr.push(mapTag(r));
      tagsByCustomer.set(cid, arr);
    }
  }

  const customerRoomCounts = new Map<string, number>();
  for (const idx of countChunkIndices) {
    for (const r of batchResults[idx].results as Array<{ customer_id: string; c: number }>) {
      customerRoomCounts.set(r.customer_id, Number(r.c));
    }
  }

  const now = Date.now();
  return rawRooms.map((row) => {
    const cid = String(row.customer_id);
    const rid = String(row.id);
    const custRow = customersMap.get(cid);
    const customer = custRow
      ? mapCustomer(custRow, tagsByCustomer.get(cid) || [], customerRoomCounts.get(cid) ?? 1, lineChannelsMap)
      : undefined;
    const status = row.status as RoomStatus;
    const assignedAdminId = row.assigned_admin_id ? String(row.assigned_admin_id) : null;
    const channelType: ChannelType = row.channel_type === 'line' ? 'line' : 'web';
    const lineChannelId = row.line_channel_id ? String(row.line_channel_id) : null;
    const lineChannel = lineChannelId ? lineChannelsMap.get(lineChannelId) : undefined;
    const replyExpiresAt =
      typeof row.line_reply_token_expires_at === 'number' ? row.line_reply_token_expires_at : null;
    const replyAvailable = Boolean(
      channelType === 'line' &&
        row.line_reply_token &&
        !row.line_reply_token_used &&
        replyExpiresAt &&
        replyExpiresAt > now
    );
    return {
      id: rid,
      customerId: cid,
      categoryId: String(row.category_id),
      assignedAdminId,
      status,
      channelType,
      lineChannelId,
      lineChannelName: lineChannel?.name ?? null,
      lineChannelColor: lineChannel?.badgeColor ?? null,
      lineReplyTokenExpiresAt: replyAvailable ? replyExpiresAt : null,
      lineReplyTokenAvailable: replyAvailable,
      queuePosition: status === 'queued' ? (queuePosMap.get(rid) ?? 1) : null,
      createdAt: Number(row.created_at ?? 0),
      acceptedAt: typeof row.accepted_at === 'number' ? row.accepted_at : null,
      resolvedAt: typeof row.resolved_at === 'number' ? row.resolved_at : null,
      lastMessageAt: Number(row.last_message_at ?? 0),
      lastMessagePreview: String(row.last_message_preview || ''),
      unreadByAdmin: Number(row.unread_by_admin ?? 0),
      csatRating: typeof row.csat_rating === 'number' ? row.csat_rating : null,
      csatComment: row.csat_comment ? String(row.csat_comment) : null,
      csatAt: typeof row.csat_at === 'number' ? row.csat_at : null,
      isPinned: pinnedSet.has(rid),
      isMuted: mutedSet.has(rid),
      customer,
      category: categories.get(String(row.category_id)),
      assignedAdmin: assignedAdminId ? (admins.get(assignedAdminId) ?? null) : null,
    };
  });
}

export async function getAdminInitBundle(db: D1Database, admin: Admin, publicOrigin = '') {
  const scope = buildAdminRoomScopeSql(admin, 'rooms');
  const scopeAnd = scope.sql === '1=1' ? '' : ` AND ${scope.sql}`;
  const [
    openRoomsRes,
    resolvedRoomsRes,
    catsRes,
    adminsRes,
    tagsRes,
    pinsRes,
    mutesRes,
    settingsRes,
    faqsRes,
    cannedRes,
    lineChannelsRes,
    lineFollowerCountsRes,
  ] = await db.batch([
    db
      .prepare(
        `SELECT * FROM rooms
         WHERE status IN ('queued', 'active')${scopeAnd}
         ORDER BY
           CASE status WHEN 'queued' THEN 0 ELSE 1 END ASC,
           last_message_at DESC`
      )
      .bind(...scope.binds),
    db
      .prepare(`SELECT * FROM rooms WHERE status = 'resolved'${scopeAnd} ORDER BY last_message_at DESC LIMIT ?`)
      .bind(...scope.binds, MAX_RESOLVED_ROOMS_IN_INBOX),
    db.prepare('SELECT * FROM categories ORDER BY created_at ASC'),
    db.prepare('SELECT * FROM admins ORDER BY account_role DESC, created_at ASC'),
    db.prepare('SELECT * FROM tags ORDER BY created_at ASC'),
    db.prepare('SELECT room_id FROM room_pins WHERE admin_id = ? ORDER BY pinned_at DESC').bind(admin.id),
    db.prepare('SELECT room_id FROM room_mutes WHERE admin_id = ? ORDER BY muted_at DESC').bind(admin.id),
    db.prepare("SELECT * FROM site_settings WHERE id = 'default'"),
    db.prepare('SELECT * FROM faqs ORDER BY sort_order ASC, created_at ASC'),
    db.prepare('SELECT * FROM canned_responses ORDER BY created_at DESC'),
    db.prepare('SELECT * FROM line_channels ORDER BY created_at ASC'),
    db.prepare(
      "SELECT line_channel_id, COUNT(*) AS c FROM customers WHERE channel_type = 'line' AND line_channel_id IS NOT NULL AND line_follow_status != 'unfollowed' GROUP BY line_channel_id"
    ),
  ]);

  const categories = (catsRes.results as Record<string, unknown>[]).map(mapCategory);
  const admins = (adminsRes.results as Record<string, unknown>[]).map(mapAdmin);
  const tags = (tagsRes.results as Record<string, unknown>[]).map(mapTag);
  const pinnedRoomIds = (pinsRes.results as Array<{ room_id: string }>).map((r) => r.room_id);
  const mutedRoomIds = (mutesRes.results as Array<{ room_id: string }>).map((r) => r.room_id);
  const siteSettings = mapSiteSettings((settingsRes.results[0] as Record<string, unknown> | undefined) ?? null);
  const faqs = (faqsRes.results as Record<string, unknown>[]).map(mapFaq);
  const cannedResponses = (cannedRes.results as Record<string, unknown>[]).map(mapCanned);

  const followerCountMap = new Map<string, number>();
  for (const r of lineFollowerCountsRes.results as Array<{ line_channel_id: string; c: number }>) {
    followerCountMap.set(String(r.line_channel_id), Number(r.c ?? 0));
  }
  const canManageLine = hasPermission(admin, 'canManageLineChannel');
  const lineChannels = (lineChannelsRes.results as Record<string, unknown>[]).map((row) =>
    sanitizeLineChannelForAdmin(
      mapLineChannelPublic(row, publicOrigin, followerCountMap.get(String(row.id)) ?? 0),
      canManageLine
    )
  );
  const lineChannelsMap = new Map<string, LineChannelBrief>(
    lineChannels.map((ch) => [ch.id, { id: ch.id, name: ch.name, badgeColor: ch.badgeColor }])
  );

  const combinedRawRooms = [
    ...(openRoomsRes.results as Record<string, unknown>[]),
    ...(resolvedRoomsRes.results as Record<string, unknown>[]),
  ];
  const accessibleRawRooms = combinedRawRooms.filter((r) => canAdminAccessRawRoom(admin, r));
  const rooms = await hydrateRooms(db, accessibleRawRooms, admin.id, {
    categoriesList: categories,
    adminsList: admins,
    pinnedIds: pinnedRoomIds,
    mutedIds: mutedRoomIds,
    lineChannelsMap,
  });

  return {
    rooms,
    categories,
    admins,
    tags,
    pinnedRoomIds,
    mutedRoomIds,
    siteSettings,
    faqs,
    cannedResponses,
    lineChannels,
  };
}

export async function getDemoBootstrapData(db: D1Queryable) {
  const [settingsRes, catsRes, faqsRes] = await db.batch([
    db.prepare("SELECT * FROM site_settings WHERE id = 'default'"),
    db.prepare('SELECT * FROM categories ORDER BY created_at ASC'),
    db.prepare('SELECT * FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC'),
  ]);
  return {
    settings: mapSiteSettings((settingsRes.results[0] as Record<string, unknown> | undefined) ?? null),
    categories: (catsRes.results as Record<string, unknown>[]).map(mapCategory),
    faqs: (faqsRes.results as Record<string, unknown>[]).map(mapFaq),
  };
}

function buildAdminRoomScopeSql(admin: Admin, alias: string): { sql: string; binds: string[] } {
  if (hasPermission(admin, 'canViewAllCategories')) {
    return { sql: '1=1', binds: [] };
  }
  if (admin.categoryIds.length === 0) {
    return { sql: `${alias}.assigned_admin_id = ?`, binds: [admin.id] };
  }
  const ph = admin.categoryIds.map(() => '?').join(', ');
  return {
    sql: `(${alias}.assigned_admin_id = ? OR ${alias}.category_id IN (${ph}))`,
    binds: [admin.id, ...admin.categoryIds],
  };
}

export function canAdminAccessRoom(admin: Admin, room: Room): boolean {
  if (hasPermission(admin, 'canViewAllCategories')) return true;
  if (room.assignedAdminId === admin.id) return true;
  if (admin.categoryIds.length === 0) return false;
  return admin.categoryIds.includes(room.categoryId);
}

export async function listRoomsByCustomer(
  db: D1Database,
  customerId: string,
  preloaded?: HydrateRoomsPreloaded
): Promise<Room[]> {
  const { results } = await db
    .prepare('SELECT * FROM rooms WHERE customer_id = ? ORDER BY last_message_at DESC LIMIT 20')
    .bind(customerId)
    .all<Record<string, unknown>>();
  return hydrateRooms(db, results, undefined, preloaded);
}

export async function listRooms(
  db: D1Database,
  filterStatus?: RoomStatus | 'all',
  forAdmin?: Admin,
  preloaded?: HydrateRoomsPreloaded
): Promise<Room[]> {
  const scope = forAdmin ? buildAdminRoomScopeSql(forAdmin, 'rooms') : { sql: '1=1', binds: [] };
  const scopeAnd = scope.sql === '1=1' ? '' : ` AND ${scope.sql}`;
  let results: Record<string, unknown>[];
  if (filterStatus && filterStatus !== 'all') {
    const limitSql = filterStatus === 'resolved' ? ` LIMIT ${MAX_RESOLVED_ROOMS_IN_INBOX}` : '';
    const res = await db
      .prepare(`SELECT * FROM rooms WHERE status = ?${scopeAnd} ORDER BY last_message_at DESC${limitSql}`)
      .bind(filterStatus, ...scope.binds)
      .all<Record<string, unknown>>();
    results = res.results;
  } else {
    const [openRes, resolvedRes] = await db.batch([
      db
        .prepare(
          `SELECT * FROM rooms
           WHERE status IN ('queued', 'active')${scopeAnd}
           ORDER BY
             CASE status WHEN 'queued' THEN 0 ELSE 1 END ASC,
             last_message_at DESC`
        )
        .bind(...scope.binds),
      db
        .prepare(`SELECT * FROM rooms WHERE status = 'resolved'${scopeAnd} ORDER BY last_message_at DESC LIMIT ?`)
        .bind(...scope.binds, MAX_RESOLVED_ROOMS_IN_INBOX),
    ]);
    results = [
      ...(openRes.results as Record<string, unknown>[]),
      ...(resolvedRes.results as Record<string, unknown>[]),
    ];
  }
  const scoped = forAdmin ? results.filter((r) => canAdminAccessRawRoom(forAdmin, r)) : results;
  return hydrateRooms(db, scoped, forAdmin?.id, preloaded);
}

function buildRoomFromBatchResults(
  row: Record<string, unknown>,
  custRow: Record<string, unknown> | undefined,
  catRow: Record<string, unknown> | undefined,
  assignedRow: Record<string, unknown> | undefined,
  tagRows: Record<string, unknown>[],
  roomCountRow: { c: number } | undefined,
  queuePosRow: { c: number } | undefined,
  isPinned: boolean,
  isMuted: boolean,
  lineChannelRow?: Record<string, unknown> | undefined
): Room {
  const cid = String(row.customer_id);
  const catId = String(row.category_id);
  const assignedAdminId = row.assigned_admin_id ? String(row.assigned_admin_id) : null;
  const status = row.status as RoomStatus;
  const createdAt = Number(row.created_at ?? 0);
  const tags = tagRows.map(mapTag);
  const channelType: ChannelType = row.channel_type === 'line' ? 'line' : 'web';
  const lineChannelId = row.line_channel_id ? String(row.line_channel_id) : null;
  const lineChannelsMap = new Map<string, LineChannelBrief>();
  let lineChannelName: string | null = null;
  let lineChannelColor: string | null = null;
  if (lineChannelRow && lineChannelId) {
    lineChannelName =
      String(lineChannelRow.name ?? '').trim() || String(lineChannelRow.bot_display_name ?? '').trim() || 'LINE OA';
    const rawColor = String(lineChannelRow.badge_color ?? '');
    lineChannelColor = HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E';
    lineChannelsMap.set(lineChannelId, { id: lineChannelId, name: lineChannelName, badgeColor: lineChannelColor });
  }
  const customer = custRow ? mapCustomer(custRow, tags, Number(roomCountRow?.c ?? 1), lineChannelsMap) : undefined;
  const now = Date.now();
  const replyExpiresAt =
    typeof row.line_reply_token_expires_at === 'number' ? row.line_reply_token_expires_at : null;
  const replyAvailable = Boolean(
    channelType === 'line' &&
      row.line_reply_token &&
      !row.line_reply_token_used &&
      replyExpiresAt &&
      replyExpiresAt > now
  );

  return {
    id: String(row.id),
    customerId: cid,
    categoryId: catId,
    assignedAdminId,
    status,
    channelType,
    lineChannelId,
    lineChannelName,
    lineChannelColor,
    lineReplyTokenExpiresAt: replyAvailable ? replyExpiresAt : null,
    lineReplyTokenAvailable: replyAvailable,
    queuePosition: status === 'queued' ? Number(queuePosRow?.c ?? 0) + 1 : null,
    createdAt,
    acceptedAt: typeof row.accepted_at === 'number' ? row.accepted_at : null,
    resolvedAt: typeof row.resolved_at === 'number' ? row.resolved_at : null,
    lastMessageAt: Number(row.last_message_at ?? 0),
    lastMessagePreview: String(row.last_message_preview || ''),
    unreadByAdmin: Number(row.unread_by_admin ?? 0),
    csatRating: typeof row.csat_rating === 'number' ? row.csat_rating : null,
    csatComment: row.csat_comment ? String(row.csat_comment) : null,
    csatAt: typeof row.csat_at === 'number' ? row.csat_at : null,
    isPinned,
    isMuted,
    customer,
    category: catRow ? mapCategory(catRow) : undefined,
    assignedAdmin: assignedRow ? mapAdmin(assignedRow) : null,
  };
}

export async function getRoomById(db: D1Database, roomId: string, forAdminId?: string): Promise<Room | null> {
  const stmts: D1PreparedStatement[] = [
    db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId),
    db.prepare('SELECT * FROM customers WHERE id = (SELECT customer_id FROM rooms WHERE id = ?)').bind(roomId),
    db.prepare('SELECT * FROM categories WHERE id = (SELECT category_id FROM rooms WHERE id = ?)').bind(roomId),
    db.prepare('SELECT * FROM admins WHERE id = (SELECT assigned_admin_id FROM rooms WHERE id = ?)').bind(roomId),
    db
      .prepare(
        `SELECT t.id, t.name, t.color, t.created_at
         FROM customer_tags ct
         JOIN tags t ON t.id = ct.tag_id
         WHERE ct.customer_id = (SELECT customer_id FROM rooms WHERE id = ?)
         ORDER BY ct.created_at ASC`
      )
      .bind(roomId),
    db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE customer_id = (SELECT customer_id FROM rooms WHERE id = ?)').bind(roomId),
    db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM rooms r2
         JOIN rooms target ON target.id = ?
         WHERE target.status = 'queued'
           AND r2.status = 'queued'
           AND (r2.created_at < target.created_at OR (r2.created_at = target.created_at AND r2.id < target.id))`
      )
      .bind(roomId),
    db
      .prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels WHERE id = (SELECT line_channel_id FROM rooms WHERE id = ?)')
      .bind(roomId),
  ];

  if (forAdminId) {
    stmts.push(db.prepare('SELECT 1 AS ok FROM room_pins WHERE admin_id = ? AND room_id = ?').bind(forAdminId, roomId));
    stmts.push(db.prepare('SELECT 1 AS ok FROM room_mutes WHERE admin_id = ? AND room_id = ?').bind(forAdminId, roomId));
  }

  const res = await db.batch(stmts);
  const row = res[0].results[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  return buildRoomFromBatchResults(
    row,
    res[1].results[0] as Record<string, unknown> | undefined,
    res[2].results[0] as Record<string, unknown> | undefined,
    res[3].results[0] as Record<string, unknown> | undefined,
    res[4].results as Record<string, unknown>[],
    res[5].results[0] as { c: number } | undefined,
    res[6].results[0] as { c: number } | undefined,
    Boolean(forAdminId && res[8]?.results.length > 0),
    Boolean(forAdminId && res[9]?.results.length > 0),
    res[7].results[0] as Record<string, unknown> | undefined
  );
}

export async function getRoomDetailBundle(
  db: D1Queryable,
  roomId: string,
  admin: Admin,
  options?: { limit?: number }
) {
  const limit = Math.max(10, Math.min(200, Number(options?.limit) || 50));
  const scope = buildAdminRoomScopeSql(admin, 'r');
  const scopeClause = scope.sql === '1=1' ? '' : ` AND ${scope.sql}`;
  const res = await db.batch([
    db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId),
    db.prepare('SELECT * FROM customers WHERE id = (SELECT customer_id FROM rooms WHERE id = ?)').bind(roomId),
    db.prepare('SELECT * FROM categories WHERE id = (SELECT category_id FROM rooms WHERE id = ?)').bind(roomId),
    db.prepare('SELECT * FROM admins WHERE id = (SELECT assigned_admin_id FROM rooms WHERE id = ?)').bind(roomId),
    db
      .prepare(
        `SELECT t.id, t.name, t.color, t.created_at
         FROM customer_tags ct
         JOIN tags t ON t.id = ct.tag_id
         WHERE ct.customer_id = (SELECT customer_id FROM rooms WHERE id = ?)
         ORDER BY ct.created_at ASC`
      )
      .bind(roomId),
    db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE customer_id = (SELECT customer_id FROM rooms WHERE id = ?)').bind(roomId),
    db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM rooms r2
         JOIN rooms target ON target.id = ?
         WHERE target.status = 'queued'
           AND r2.status = 'queued'
           AND (r2.created_at < target.created_at OR (r2.created_at = target.created_at AND r2.id < target.id))`
      )
      .bind(roomId),
    db.prepare('SELECT 1 AS ok FROM room_pins WHERE admin_id = ? AND room_id = ?').bind(admin.id, roomId),
    db.prepare('SELECT 1 AS ok FROM room_mutes WHERE admin_id = ? AND room_id = ?').bind(admin.id, roomId),
    db
      .prepare(
        `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
         FROM messages m
         JOIN rooms r ON r.id = m.room_id
         LEFT JOIN categories c ON c.id = r.category_id
         WHERE m.customer_id = (SELECT customer_id FROM rooms WHERE id = ?)${scopeClause}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .bind(roomId, ...scope.binds, limit + 1),
    db
      .prepare(
        `SELECT r.id, r.status, r.created_at, r.resolved_at, COALESCE(c.name, 'ทั่วไป') AS category_name
         FROM rooms r
         LEFT JOIN categories c ON c.id = r.category_id
         WHERE r.customer_id = (SELECT customer_id FROM rooms WHERE id = ?)${scopeClause}
         ORDER BY r.created_at DESC`
      )
      .bind(roomId, ...scope.binds),
    db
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
      .bind(roomId),
    db
      .prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels WHERE id = (SELECT line_channel_id FROM rooms WHERE id = ?)')
      .bind(roomId),
  ]);

  const row = res[0].results[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const room = buildRoomFromBatchResults(
    row,
    res[1].results[0] as Record<string, unknown> | undefined,
    res[2].results[0] as Record<string, unknown> | undefined,
    res[3].results[0] as Record<string, unknown> | undefined,
    res[4].results as Record<string, unknown>[],
    res[5].results[0] as { c: number } | undefined,
    res[6].results[0] as { c: number } | undefined,
    res[7].results.length > 0,
    res[8].results.length > 0,
    res[12].results[0] as Record<string, unknown> | undefined
  );

  if (!canAdminAccessRoom(admin, room)) {
    return { forbidden: true as const };
  }

  const rawMsgRows = res[9].results as Record<string, unknown>[];
  const hasMoreMessages = rawMsgRows.length > limit;
  const messages = (hasMoreMessages ? rawMsgRows.slice(0, limit) : rawMsgRows).map(mapMessage).reverse();
  const pastRooms = (res[10].results as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    categoryName: String(r.category_name),
    status: r.status as RoomStatus,
    createdAt: Number(r.created_at ?? 0),
    resolvedAt: typeof r.resolved_at === 'number' ? r.resolved_at : null,
  }));
  const handoffLogs: HandoffLog[] = (res[11].results as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    roomId: String(r.room_id),
    fromAdminId: r.from_admin_id ? String(r.from_admin_id) : null,
    fromAdminName: r.from_admin_name ? String(r.from_admin_name) : null,
    toAdminId: r.to_admin_id ? String(r.to_admin_id) : null,
    toAdminName: r.to_admin_name ? String(r.to_admin_name) : null,
    fromCategoryId: r.from_category_id ? String(r.from_category_id) : null,
    fromCategoryName: r.from_category_name ? String(r.from_category_name) : null,
    toCategoryId: r.to_category_id ? String(r.to_category_id) : null,
    toCategoryName: r.to_category_name ? String(r.to_category_name) : null,
    note: String(r.note ?? ''),
    createdAt: Number(r.created_at ?? 0),
  }));

  return { forbidden: false as const, room, messages, hasMoreMessages, pastRooms, handoffLogs };
}

export async function getCustomerMessagesSince(
  db: D1Queryable,
  customerId: string,
  sinceTs: number,
  options?: { limit?: number; beforeTs?: number; beforeId?: string | null }
): Promise<{ messages: ChatMessage[]; hasMoreMessages: boolean }> {
  const limit = Math.max(10, Math.min(200, Number(options?.limit) || 50));
  const hasBefore = typeof options?.beforeTs === 'number' && Number.isFinite(options.beforeTs) && options.beforeTs > 0;
  const beforeId = typeof options?.beforeId === 'string' && options.beforeId.trim() ? options.beforeId.trim() : null;
  const cursorSql = hasBefore
    ? beforeId
      ? ' AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))'
      : ' AND m.created_at < ?'
    : '';
  const binds: unknown[] = [customerId, sinceTs];
  if (hasBefore) {
    if (beforeId) binds.push(options!.beforeTs!, options!.beforeTs!, beforeId);
    else binds.push(options!.beforeTs!);
  }
  binds.push(limit + 1);
  const sql = `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.customer_id = ? AND m.created_at >= ?${cursorSql} AND COALESCE(m.is_internal, 0) = 0
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  const hasMoreMessages = results.length > limit;
  const messages = (hasMoreMessages ? results.slice(0, limit) : results).map(mapMessage).reverse();
  return { messages, hasMoreMessages };
}

export async function getCustomerMessagesBefore(
  db: D1Queryable,
  customerId: string,
  beforeTs: number,
  options?: { limit?: number; includeInternal?: boolean; beforeId?: string | null; forAdmin?: Admin }
): Promise<{ messages: ChatMessage[]; hasMoreMessages: boolean }> {
  const limit = Math.max(10, Math.min(200, Number(options?.limit) || 50));
  const includeInternal = options?.includeInternal !== false;
  const beforeId = typeof options?.beforeId === 'string' && options.beforeId.trim() ? options.beforeId.trim() : null;
  const cursorSql = beforeId ? '(m.created_at < ? OR (m.created_at = ? AND m.id < ?))' : 'm.created_at < ?';
  const internalSql = includeInternal ? '' : ' AND COALESCE(m.is_internal, 0) = 0';
  const scope = options?.forAdmin ? buildAdminRoomScopeSql(options.forAdmin, 'r') : { sql: '1=1', binds: [] };
  const scopeSql = scope.sql === '1=1' ? '' : ` AND ${scope.sql}`;
  const binds: unknown[] = [customerId];
  if (beforeId) binds.push(beforeTs, beforeTs, beforeId);
  else binds.push(beforeTs);
  binds.push(...scope.binds, limit + 1);

  const sql = `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.customer_id = ? AND ${cursorSql}${internalSql}${scopeSql}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  const hasMoreMessages = results.length > limit;
  const messages = (hasMoreMessages ? results.slice(0, limit) : results).map(mapMessage).reverse();
  return { messages, hasMoreMessages };
}

export async function getRoomMessages(
  db: D1Queryable,
  roomId: string,
  includeInternal = false,
  limit = 50
): Promise<{ messages: ChatMessage[]; hasMoreMessages: boolean }> {
  const safeLimit = Math.max(10, Math.min(200, limit));
  const sql = includeInternal
    ? `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.room_id = ?
       ORDER BY m.created_at DESC
       LIMIT ?`
    : `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.room_id = ? AND COALESCE(m.is_internal, 0) = 0
       ORDER BY m.created_at DESC
       LIMIT ?`;
  const { results } = await db.prepare(sql).bind(roomId, safeLimit + 1).all<Record<string, unknown>>();
  const hasMoreMessages = results.length > safeLimit;
  const messages = (hasMoreMessages ? results.slice(0, safeLimit) : results).map(mapMessage).reverse();
  return { messages, hasMoreMessages };
}

export async function getRoomHandoffLogs(db: D1Database, roomId: string): Promise<HandoffLog[]> {
  const { results } = await db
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
    .bind(roomId)
    .all<Record<string, unknown>>();
  return results.map((r) => ({
    id: String(r.id),
    roomId: String(r.room_id),
    fromAdminId: r.from_admin_id ? String(r.from_admin_id) : null,
    fromAdminName: r.from_admin_name ? String(r.from_admin_name) : null,
    toAdminId: r.to_admin_id ? String(r.to_admin_id) : null,
    toAdminName: r.to_admin_name ? String(r.to_admin_name) : null,
    fromCategoryId: r.from_category_id ? String(r.from_category_id) : null,
    fromCategoryName: r.from_category_name ? String(r.from_category_name) : null,
    toCategoryId: r.to_category_id ? String(r.to_category_id) : null,
    toCategoryName: r.to_category_name ? String(r.to_category_name) : null,
    note: String(r.note ?? ''),
    createdAt: Number(r.created_at ?? 0),
  }));
}

// --- Customer Directory & Full History ---
function canAdminAccessRawRoom(admin: Admin | undefined, row: Record<string, unknown>): boolean {
  if (!admin) return true;
  if (hasPermission(admin, 'canViewAllCategories')) return true;
  if (row.assigned_admin_id && String(row.assigned_admin_id) === admin.id) return true;
  if (admin.categoryIds.length === 0) return false;
  return admin.categoryIds.includes(String(row.category_id));
}

export async function listCustomerDirectory(
  db: D1Queryable,
  filters: { q?: string; tagId?: string; categoryId?: string; channel?: string; searchMessages?: boolean; limit?: number; offset?: number },
  forAdmin?: Admin
): Promise<CustomerDirectoryItem[]> {
  const q = (filters.q || '').trim().toLowerCase().slice(0, 200);
  const qDigits = normalizePhone(q);
  const limit = Math.max(1, Math.min(5000, Number(filters.limit) || 50));
  const offset = Math.max(0, Number(filters.offset) || 0);
  const isRestrictedAdmin = Boolean(forAdmin && !hasPermission(forAdmin, 'canViewAllCategories'));

  // Build SQL WHERE clauses so filtering + pagination happen inside D1 (avoiding full-table scans in Worker memory).
  // Uses INSTR(LOWER(...), ?) > 0 instead of LIKE to avoid D1's 50-byte LIKE pattern crash on Thai text.
  const whereParts: string[] = [];
  const binds: unknown[] = [];

  const adminScope = isRestrictedAdmin && forAdmin ? buildAdminRoomScopeSql(forAdmin, 'r') : null;
  const buildRoomScopeSql = (alias: string) => {
    if (!forAdmin || !isRestrictedAdmin) return '1=1';
    return buildAdminRoomScopeSql(forAdmin, alias).sql;
  };
  const pushRoomScopeBinds = () => {
    if (!adminScope) return;
    binds.push(...adminScope.binds);
  };

  if (isRestrictedAdmin) {
    whereParts.push(`EXISTS (SELECT 1 FROM rooms r WHERE r.customer_id = c.id AND ${buildRoomScopeSql('r')})`);
    pushRoomScopeBinds();
  }

  if (filters.channel && filters.channel !== 'all') {
    if (filters.channel === 'web') {
      whereParts.push("COALESCE(c.channel_type, 'web') = 'web'");
    } else if (filters.channel === 'line') {
      whereParts.push("c.channel_type = 'line'");
    } else if (filters.channel.startsWith('line:')) {
      const chId = filters.channel.slice(5).trim();
      if (chId) {
        whereParts.push("c.channel_type = 'line' AND c.line_channel_id = ?");
        binds.push(chId);
      }
    }
  }

  if (filters.tagId && filters.tagId !== 'all') {
    whereParts.push('EXISTS (SELECT 1 FROM customer_tags ct WHERE ct.customer_id = c.id AND ct.tag_id = ?)');
    binds.push(filters.tagId);
  }

  if (filters.categoryId && filters.categoryId !== 'all') {
    if (isRestrictedAdmin) {
      whereParts.push(
        `EXISTS (SELECT 1 FROM rooms r WHERE r.customer_id = c.id AND r.category_id = ? AND ${buildRoomScopeSql('r')})`
      );
      binds.push(filters.categoryId);
      pushRoomScopeBinds();
    } else {
      whereParts.push('EXISTS (SELECT 1 FROM rooms r WHERE r.customer_id = c.id AND r.category_id = ?)');
      binds.push(filters.categoryId);
    }
  }

  if (q) {
    const qOr: string[] = [
      "INSTR(LOWER(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, ''))), ?) > 0",
      "INSTR(LOWER(COALESCE(c.line_display_name, '')), ?) > 0",
      "INSTR(LOWER(COALESCE(c.phone, '')), ?) > 0",
      "INSTR(LOWER(COALESCE(c.notes, '')), ?) > 0",
      'EXISTS (SELECT 1 FROM customer_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.customer_id = c.id AND INSTR(LOWER(t.name), ?) > 0)',
    ];
    binds.push(q, q, q, q, q);

    if (qDigits.length >= 3) {
      qOr.push("INSTR(COALESCE(c.normalized_phone, ''), ?) > 0");
      binds.push(qDigits);
    }

    if (filters.searchMessages) {
      if (isRestrictedAdmin) {
        qOr.push(
          `EXISTS (SELECT 1 FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.customer_id = c.id AND INSTR(LOWER(m.content), ?) > 0 AND ${buildRoomScopeSql('r')})`
        );
        binds.push(q);
        pushRoomScopeBinds();
      } else {
        qOr.push('EXISTS (SELECT 1 FROM messages m WHERE m.customer_id = c.id AND INSTR(LOWER(m.content), ?) > 0)');
        binds.push(q);
      }
    }

    whereParts.push(`(${qOr.join(' OR ')})`);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const [custBatchRes, catBatchRes, lineChBatchRes] = await db.batch([
    db
      .prepare(`SELECT c.* FROM customers c ${whereSql} ORDER BY c.last_seen_at DESC LIMIT ? OFFSET ?`)
      .bind(...binds, limit, offset),
    db.prepare('SELECT * FROM categories ORDER BY created_at ASC'),
    db.prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels'),
  ]);

  const customerRows = custBatchRes.results as Record<string, unknown>[];
  if (customerRows.length === 0) return [];

  const categoriesList = (catBatchRes.results as Record<string, unknown>[]).map(mapCategory);
  const categoriesMap = new Map(categoriesList.map((c) => [c.id, c.name]));
  const lineChannelsMap = new Map<string, LineChannelBrief>();
  for (const ch of lineChBatchRes.results as Record<string, unknown>[]) {
    const id = String(ch.id);
    const label = String(ch.name ?? '').trim() || String(ch.bot_display_name ?? '').trim() || 'LINE OA';
    const rawColor = String(ch.badge_color ?? '');
    lineChannelsMap.set(id, {
      id,
      name: label,
      badgeColor: HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E',
    });
  }

  // Round-trip 2: hydrate tags, rooms, and message counts ONLY for the matched customer IDs
  const matchedIds = customerRows.map((row) => String(row.id));
  const idChunks = chunkIds(matchedIds, 80);
  const hydrateStmts: D1PreparedStatement[] = [];
  const tagIdxList: number[] = [];
  const roomIdxList: number[] = [];
  const msgCountIdxList: number[] = [];

  for (const chunk of idChunks) {
    const ph = chunk.map(() => '?').join(', ');
    tagIdxList.push(hydrateStmts.length);
    hydrateStmts.push(
      db
        .prepare(
          `SELECT ct.customer_id, t.id, t.name, t.color, t.created_at
           FROM customer_tags ct
           JOIN tags t ON t.id = ct.tag_id
           WHERE ct.customer_id IN (${ph})
           ORDER BY ct.created_at ASC`
        )
        .bind(...chunk)
    );

    roomIdxList.push(hydrateStmts.length);
    hydrateStmts.push(
      db
        .prepare(
          `SELECT id, customer_id, category_id, assigned_admin_id, status, last_message_preview, created_at
           FROM rooms
           WHERE customer_id IN (${ph})
           ORDER BY last_message_at DESC`
        )
        .bind(...chunk)
    );

    msgCountIdxList.push(hydrateStmts.length);
    hydrateStmts.push(
      db
        .prepare(
          `SELECT customer_id, room_id, COUNT(*) AS c
           FROM messages
           WHERE customer_id IN (${ph})
           GROUP BY customer_id, room_id`
        )
        .bind(...chunk)
    );
  }

  const hydrateRes = await db.batch(hydrateStmts);

  const tagsMap = new Map<string, Tag[]>();
  for (const idx of tagIdxList) {
    for (const r of hydrateRes[idx].results as Record<string, unknown>[]) {
      const cid = String(r.customer_id);
      const arr = tagsMap.get(cid) || [];
      arr.push(mapTag(r));
      tagsMap.set(cid, arr);
    }
  }

  const roomsByCustomer = new Map<string, Record<string, unknown>[]>();
  const accessibleRoomIds = new Set<string>();
  for (const idx of roomIdxList) {
    for (const r of hydrateRes[idx].results as Record<string, unknown>[]) {
      if (isRestrictedAdmin && !canAdminAccessRawRoom(forAdmin, r)) continue;
      const rid = String(r.id);
      accessibleRoomIds.add(rid);
      const cid = String(r.customer_id);
      const arr = roomsByCustomer.get(cid) || [];
      arr.push(r);
      roomsByCustomer.set(cid, arr);
    }
  }

  const msgCountMap = new Map<string, number>();
  for (const idx of msgCountIdxList) {
    for (const r of hydrateRes[idx].results as Array<{ customer_id: string; room_id: string; c: number }>) {
      if (isRestrictedAdmin && !accessibleRoomIds.has(r.room_id)) continue;
      msgCountMap.set(r.customer_id, (msgCountMap.get(r.customer_id) ?? 0) + Number(r.c));
    }
  }

  return customerRows.map((row) => {
    const cid = String(row.id);
    const rooms = roomsByCustomer.get(cid) || [];
    const tags = tagsMap.get(cid) || [];
    const latest = rooms[0] || null;
    const totalMessages = msgCountMap.get(cid) ?? 0;

    return {
      ...mapCustomer(row, tags, rooms.length, lineChannelsMap),
      totalRooms: rooms.length,
      totalMessages,
      lastCategoryId: latest ? String(latest.category_id) : null,
      lastCategoryName: latest ? categoriesMap.get(String(latest.category_id)) || 'ทั่วไป' : '-',
      lastRoomId: latest ? String(latest.id) : null,
      lastRoomStatus: latest ? (latest.status as RoomStatus) : null,
      lastMessagePreview: latest ? String(latest.last_message_preview || '') : '',
    };
  });
}

export async function getCustomerDetailHistory(
  db: D1Queryable,
  customerId: string,
  forAdmin?: Admin,
  options?: { limit?: number }
) {
  const limit = Math.max(10, Math.min(200, Number(options?.limit) || 50));
  const isRestrictedAdmin = Boolean(forAdmin && !hasPermission(forAdmin, 'canViewAllCategories'));
  const scope = isRestrictedAdmin && forAdmin ? buildAdminRoomScopeSql(forAdmin, 'r') : { sql: '1=1', binds: [] };
  const scopeClause = scope.sql === '1=1' ? '' : ` AND ${scope.sql}`;

  const [custRes, tagsRes, rawRoomsRes, msgRes, lineChRes] = await db.batch([
    db.prepare('SELECT * FROM customers WHERE id = ?').bind(customerId),
    db
      .prepare(
        `SELECT t.id, t.name, t.color, t.created_at
         FROM customer_tags ct
         JOIN tags t ON t.id = ct.tag_id
         WHERE ct.customer_id = ?
         ORDER BY ct.created_at ASC`
      )
      .bind(customerId),
    db
      .prepare(
        `SELECT r.id, r.category_id, r.assigned_admin_id, r.status, r.created_at, r.resolved_at, COALESCE(c.name, 'ทั่วไป') AS category_name
         FROM rooms r
         LEFT JOIN categories c ON c.id = r.category_id
         WHERE r.customer_id = ?
         ORDER BY r.created_at DESC`
      )
      .bind(customerId),
    db
      .prepare(
        `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
         FROM messages m
         JOIN rooms r ON r.id = m.room_id
         LEFT JOIN categories c ON c.id = r.category_id
         WHERE m.customer_id = ?${scopeClause}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .bind(customerId, ...scope.binds, limit + 1),
    db
      .prepare(
        'SELECT id, name, bot_display_name, badge_color FROM line_channels WHERE id = (SELECT line_channel_id FROM customers WHERE id = ?)'
      )
      .bind(customerId),
  ]);

  const row = custRes.results[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const lineChannelsMap = new Map<string, LineChannelBrief>();
  const lineCh = lineChRes.results[0] as Record<string, unknown> | undefined;
  if (lineCh) {
    const id = String(lineCh.id);
    const label = String(lineCh.name ?? '').trim() || String(lineCh.bot_display_name ?? '').trim() || 'LINE OA';
    const rawColor = String(lineCh.badge_color ?? '');
    lineChannelsMap.set(id, {
      id,
      name: label,
      badgeColor: HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E',
    });
  }

  const rawRooms = rawRoomsRes.results as Record<string, unknown>[];
  const rawMsgRows = msgRes.results as Record<string, unknown>[];
  const hasMoreMessages = rawMsgRows.length > limit;
  const messages = (hasMoreMessages ? rawMsgRows.slice(0, limit) : rawMsgRows).map(mapMessage).reverse();

  const allowedRawRooms = isRestrictedAdmin
    ? rawRooms.filter((r) => canAdminAccessRawRoom(forAdmin, r))
    : rawRooms;

  if (isRestrictedAdmin && allowedRawRooms.length === 0) {
    return { forbidden: true as const };
  }

  const pastRooms = allowedRawRooms.map((r) => ({
    id: String(r.id),
    categoryName: String(r.category_name),
    status: r.status as RoomStatus,
    createdAt: Number(r.created_at ?? 0),
    resolvedAt: typeof r.resolved_at === 'number' ? r.resolved_at : null,
  }));

  return {
    forbidden: false as const,
    customer: mapCustomer(row, (tagsRes.results as Record<string, unknown>[]).map(mapTag), pastRooms.length, lineChannelsMap),
    pastRooms,
    messages,
    hasMoreMessages,
  };
}

export async function updateCustomerProfile(
  db: D1Database,
  customerId: string,
  input: {
    firstName?: string;
    lastName?: string;
    phone?: string;
    notes?: string;
    profileNameVerified?: boolean;
  },
  forAdmin?: Admin
): Promise<{ ok: true; customer: Customer } | { ok: false; status: 400 | 403 | 404; error: string }> {
  const row = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(customerId).first<Record<string, unknown>>();
  if (!row) {
    return { ok: false, status: 404, error: 'ไม่พบข้อมูลลูกค้า' };
  }

  const isRestrictedAdmin = Boolean(forAdmin && !hasPermission(forAdmin, 'canViewAllCategories'));
  if (isRestrictedAdmin) {
    const { results: rawRooms } = await db
      .prepare('SELECT id, category_id, assigned_admin_id FROM rooms WHERE customer_id = ?')
      .bind(customerId)
      .all<Record<string, unknown>>();
    if (!rawRooms.some((r) => canAdminAccessRawRoom(forAdmin, r))) {
      return { ok: false, status: 403, error: 'ไม่มีสิทธิ์แก้ไขข้อมูลลูกค้าในหมวดหมู่นี้' };
    }
  }

  const isLineCustomer = row.channel_type === 'line';
  const firstName =
    input.firstName !== undefined ? input.firstName.trim().slice(0, 80) : String(row.first_name ?? '');
  const lastName =
    input.lastName !== undefined ? input.lastName.trim().slice(0, 80) : String(row.last_name ?? '');
  const phone =
    input.phone !== undefined ? input.phone.trim().slice(0, 40) : String(row.phone ?? '');
  const notes =
    input.notes !== undefined ? input.notes.trim().slice(0, 2000) : String(row.notes ?? '');

  if (!firstName) {
    return { ok: false, status: 400, error: 'กรุณาระบุชื่อลูกค้า' };
  }
  if (!phone && !isLineCustomer) {
    return { ok: false, status: 400, error: 'กรุณาระบุเบอร์โทรศัพท์ลูกค้า' };
  }

  const normalizedPhone = normalizePhone(phone);
  const normalizedFullName = normalizeFullName(firstName, lastName);
  const nameChanged = input.firstName !== undefined || input.lastName !== undefined;
  const profileNameVerified =
    input.profileNameVerified !== undefined
      ? input.profileNameVerified
        ? 1
        : 0
      : nameChanged && isLineCustomer
        ? 1
        : Number(row.profile_name_verified ?? 0);

  await db
    .prepare(
      `UPDATE customers
       SET first_name = ?, last_name = ?, phone = ?, normalized_phone = ?, normalized_full_name = ?, notes = ?, profile_name_verified = ?
       WHERE id = ?`
    )
    .bind(firstName, lastName, phone, normalizedPhone, normalizedFullName, notes, profileNameVerified, customerId)
    .run();

  const [updatedRow, tagsRes, roomCountRow, lineChRow] = await Promise.all([
    db.prepare('SELECT * FROM customers WHERE id = ?').bind(customerId).first<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT t.id, t.name, t.color, t.created_at
         FROM customer_tags ct
         JOIN tags t ON t.id = ct.tag_id
         WHERE ct.customer_id = ?
         ORDER BY ct.created_at ASC`
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE customer_id = ?').bind(customerId).first<{ c: number }>(),
    row.line_channel_id
      ? db
          .prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels WHERE id = ?')
          .bind(String(row.line_channel_id))
          .first<Record<string, unknown>>()
      : Promise.resolve(null),
  ]);

  const lineChannelsMap = new Map<string, LineChannelBrief>();
  if (lineChRow) {
    const id = String(lineChRow.id);
    const label = String(lineChRow.name ?? '').trim() || String(lineChRow.bot_display_name ?? '').trim() || 'LINE OA';
    const rawColor = String(lineChRow.badge_color ?? '');
    lineChannelsMap.set(id, {
      id,
      name: label,
      badgeColor: HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E',
    });
  }

  return {
    ok: true,
    customer: mapCustomer(updatedRow || row, tagsRes.results.map(mapTag), Number(roomCountRow?.c ?? 0), lineChannelsMap),
  };
}

// --- Start or Resume Widget Session ---
export async function startOrResumeWidgetSession(
  db: D1Database,
  input: {
    firstName?: string;
    lastName?: string;
    phone?: string;
    categoryId: string;
    forceNewRoom?: boolean;
    resumeOnly?: boolean;
    sessionToken?: string;
    signingSecret: string;
  }
): Promise<
  | { hasActiveRoom: false; session: null; isNewRoom: false; autoAssignedAdminId: null }
  | { hasActiveRoom: true; session: WidgetSessionResponse; isNewRoom: boolean; autoAssignedAdminId: string | null }
> {
  const now = Date.now();
  const firstName = (input.firstName || '').trim().slice(0, 100);
  const lastName = (input.lastName || '').trim().slice(0, 100);
  const phone = (input.phone || '').trim().slice(0, 32);
  const normPhone = normalizePhone(phone);
  const normName = normalizeFullName(firstName, lastName);

  // 1. Verify signed customer session token (HMAC-SHA256) if provided
  const verifiedToken = await verifyCustomerSessionToken(input.signingSecret, input.sessionToken);

  // P0-1 Ghost Room Prevention: fast-path for passive auto-resume on page load
  if (input.resumeOnly) {
    if (!verifiedToken) {
      return { hasActiveRoom: false, session: null, isNewRoom: false, autoAssignedAdminId: null };
    }
    const [verifiedCust, openRoom] = await db.batch([
      db.prepare('SELECT * FROM customers WHERE id = ?').bind(verifiedToken.cid),
      db
        .prepare(
          "SELECT id FROM rooms WHERE customer_id = ? AND status IN ('queued', 'active') ORDER BY created_at DESC LIMIT 1"
        )
        .bind(verifiedToken.cid),
    ]);
    const custRow = verifiedCust.results[0] as Record<string, unknown> | undefined;
    const openRoomRow = openRoom.results[0] as { id: string } | undefined;
    if (!custRow || !openRoomRow) {
      return { hasActiveRoom: false, session: null, isNewRoom: false, autoAssignedAdminId: null };
    }

    const customerId = String(custRow.id);
    const roomId = String(openRoomRow.id);
    const sessionSince = verifiedToken.since;

    const [fullRoom, totalRoomsRow, pagedMsgs, pastRooms, sessionToken] = await Promise.all([
      getRoomById(db, roomId),
      db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE customer_id = ?').bind(customerId).first<{ c: number }>(),
      getCustomerMessagesSince(db, customerId, sessionSince, { limit: 50 }),
      db
        .prepare(
          `SELECT r.id, r.status, r.created_at, r.resolved_at, COALESCE(c.name, 'ทั่วไป') AS category_name
           FROM rooms r
           LEFT JOIN categories c ON c.id = r.category_id
           WHERE r.customer_id = ? AND r.created_at >= ?
           ORDER BY r.created_at DESC`
        )
        .bind(customerId, sessionSince)
        .all<Record<string, unknown>>()
        .then(({ results }) =>
          results.map((r) => ({
            id: String(r.id),
            categoryName: String(r.category_name),
            status: r.status as RoomStatus,
            createdAt: Number(r.created_at ?? 0),
            resolvedAt: typeof r.resolved_at === 'number' ? r.resolved_at : null,
          }))
        ),
      signCustomerSessionToken(input.signingSecret, customerId, roomId, sessionSince),
    ]);

    if (!fullRoom) {
      return { hasActiveRoom: false, session: null, isNewRoom: false, autoAssignedAdminId: null };
    }
    return {
      hasActiveRoom: true,
      isNewRoom: false,
      autoAssignedAdminId: null,
      session: {
        hasActiveRoom: true,
        customer: sanitizeCustomerForWidget(mapCustomer(custRow, [], Number(totalRoomsRow?.c ?? 1)))!,
        isReturning: true,
        room: sanitizeRoomForCustomer(fullRoom),
        messages: pagedMsgs.messages,
        hasMoreMessages: pagedMsgs.hasMoreMessages,
        pastRooms,
        sessionToken,
      },
    };
  }

  // Ensure at least one valid category exists (defensive guard for fresh production D1)
  let categoryId = input.categoryId;
  let catRow = await db
    .prepare('SELECT id, name FROM categories WHERE id = ?')
    .bind(categoryId)
    .first<{ id: string; name: string }>();
  if (!catRow) {
    catRow = await db
      .prepare('SELECT id, name FROM categories ORDER BY sort_order ASC LIMIT 1')
      .first<{ id: string; name: string }>();
    if (!catRow) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO categories (id, name, description, color, sort_order, created_at)
           VALUES ('cat_general', 'สอบถามทั่วไป', 'ข้อมูลบริการ ราคา และคำถามทั่วไป', '#4F46E5', 1, ?)`
        )
        .bind(now)
        .run();
      catRow = { id: 'cat_general', name: 'สอบถามทั่วไป' };
    }
    categoryId = catRow.id;
  }
  const catName = catRow.name;

  let verifiedCustomerRow: Record<string, unknown> | null = null;
  if (verifiedToken) {
    verifiedCustomerRow = await db
      .prepare('SELECT * FROM customers WHERE id = ?')
      .bind(verifiedToken.cid)
      .first<Record<string, unknown>>();
  }

  let customerId: string;
  let isReturning = false;
  let isVerifiedSession = false;

  if (verifiedCustomerRow) {
    customerId = String(verifiedCustomerRow.id);
    isReturning = true;
    isVerifiedSession = true;
    await db.prepare('UPDATE customers SET last_seen_at = ? WHERE id = ?').bind(now, customerId).run();
  } else {
    // Without a verified session token, only link to an existing customer CRM record when BOTH
    // normalized phone AND normalized full name match (never OR), and NEVER expose past transcripts
    // or hijack an existing open room to an unauthenticated caller.
    const existingCustomer =
      normPhone.length >= 6 && normName.length > 0
        ? await db
            .prepare(
              `SELECT * FROM customers
               WHERE normalized_phone = ? AND normalized_full_name = ? AND COALESCE(channel_type, 'web') = 'web'
               ORDER BY last_seen_at DESC
               LIMIT 1`
            )
            .bind(normPhone, normName)
            .first<Record<string, unknown>>()
        : null;

    if (existingCustomer) {
      customerId = String(existingCustomer.id);
      isReturning = true;
      await db.prepare('UPDATE customers SET last_seen_at = ? WHERE id = ?').bind(now, customerId).run();
    } else {
      customerId = `cust_${crypto.randomUUID()}`;
      await db
        .prepare(
          'INSERT INTO customers (id, first_name, last_name, phone, normalized_phone, normalized_full_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(customerId, firstName, lastName, phone, normPhone, normName, now, now)
        .run();
    }
  }

  // Only allow resuming an existing open room when caller proved ownership via signed sessionToken
  const openRoomRow =
    isVerifiedSession && !input.forceNewRoom
      ? await db
          .prepare("SELECT * FROM rooms WHERE customer_id = ? AND status IN ('queued', 'active') ORDER BY created_at DESC LIMIT 1")
          .bind(customerId)
          .first<Record<string, unknown>>()
      : null;

  let isNewRoom = false;
  let autoAssignedAdminId: string | null = null;
  let roomId: string;

  if (openRoomRow) {
    roomId = String(openRoomRow.id);
    if (openRoomRow.status === 'queued' && String(openRoomRow.category_id) !== categoryId) {
      await db.prepare('UPDATE rooms SET category_id = ? WHERE id = ?').bind(categoryId, roomId).run();
    }
  } else {
    isNewRoom = true;
    roomId = `room_${crypto.randomUUID()}`;
    const siteSettings = await getSiteSettings(db);
    const isOpenNow = isWithinBusinessHours(siteSettings.businessHours, now);
    autoAssignedAdminId = null;

    const batchStmts: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO rooms (id, customer_id, category_id, assigned_admin_id, status, created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin)
           VALUES (?, ?, ?, NULL, 'queued', ?, NULL, NULL, ?, ?, 1)`
        )
        .bind(roomId, customerId, categoryId, now, now, `เปิดแชตใหม่ (${catName})`),
    ];

    const insertMsgSql =
      'INSERT INTO messages (id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
    let seq = 0;

    batchStmts.push(
      db
        .prepare(insertMsgSql)
        .bind(
          `msg_${crypto.randomUUID()}`,
          roomId,
          customerId,
          'system',
          null,
          'ระบบ',
          `เริ่มคำขอติดต่อใหม่ในหมวด "${catName}" — กำลังรอเจ้าหน้าที่รับแชต`,
          null,
          now + seq++
        )
    );

    const welcomeBlocks =
      Array.isArray(siteSettings.welcomeBlocks) && siteSettings.welcomeBlocks.length > 0
        ? siteSettings.welcomeBlocks.slice(0, MAX_WELCOME_BLOCKS)
        : [];
    const senderLabel = siteSettings.siteName || 'ZZChat';

    if (siteSettings.welcomeEnabled && welcomeBlocks.length > 0) {
      for (const block of welcomeBlocks) {
        if (block.type === 'text' && block.content?.trim()) {
          batchStmts.push(
            db
              .prepare(insertMsgSql)
              .bind(
                `msg_welcome_${crypto.randomUUID()}`,
                roomId,
                customerId,
                'admin',
                null,
                senderLabel,
                block.content.trim(),
                null,
                now + seq++
              )
          );
        } else if (block.type === 'image' && block.imageUrl) {
          batchStmts.push(
            db
              .prepare(insertMsgSql)
              .bind(
                `msg_welcome_${crypto.randomUUID()}`,
                roomId,
                customerId,
                'admin',
                null,
                senderLabel,
                '',
                block.imageUrl,
                now + seq++
              )
          );
        }
      }
    }

    if (!isOpenNow && siteSettings.businessHours.offlineMessage.trim()) {
      batchStmts.push(
        db
          .prepare(insertMsgSql)
          .bind(
            `msg_away_${crypto.randomUUID()}`,
            roomId,
            customerId,
            'admin',
            null,
            `${senderLabel} (นอกเวลาทำการ)`,
            siteSettings.businessHours.offlineMessage.trim(),
            null,
            now + seq++
          )
      );
    }

    await db.batch(batchStmts);
  }

  const sessionSince = verifiedToken ? verifiedToken.since : now;

  const [fullRoom, custRow, totalRoomsRow, pagedMsgs, pastRooms, sessionToken] = await Promise.all([
    getRoomById(db, roomId),
    db.prepare('SELECT * FROM customers WHERE id = ?').bind(customerId).first<Record<string, unknown>>(),
    db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE customer_id = ?').bind(customerId).first<{ c: number }>(),
    isVerifiedSession
      ? getCustomerMessagesSince(db, customerId, sessionSince, { limit: 50 })
      : getRoomMessages(db, roomId, false, 50),
    isVerifiedSession
      ? db
          .prepare(
            `SELECT r.id, r.status, r.created_at, r.resolved_at, COALESCE(c.name, 'ทั่วไป') AS category_name
             FROM rooms r
             LEFT JOIN categories c ON c.id = r.category_id
             WHERE r.customer_id = ? AND r.created_at >= ?
             ORDER BY r.created_at DESC`
          )
          .bind(customerId, sessionSince)
          .all<Record<string, unknown>>()
          .then(({ results }) =>
            results.map((r) => ({
              id: String(r.id),
              categoryName: String(r.category_name),
              status: r.status as RoomStatus,
              createdAt: Number(r.created_at ?? 0),
              resolvedAt: typeof r.resolved_at === 'number' ? r.resolved_at : null,
            }))
          )
      : Promise.resolve([]),
    signCustomerSessionToken(input.signingSecret, customerId, roomId, sessionSince),
  ]);

  const room = sanitizeRoomForCustomer(fullRoom!);
  const customer = isVerifiedSession
    ? sanitizeCustomerForWidget(mapCustomer(custRow!, [], Number(totalRoomsRow?.c ?? 1)))!
    : {
        id: customerId,
        firstName,
        lastName,
        fullName: `${firstName} ${lastName}`.trim(),
        phone,
        notes: '',
        tags: [],
        createdAt: now,
        lastSeenAt: now,
      };

  return {
    hasActiveRoom: true,
    isNewRoom,
    autoAssignedAdminId,
    session: {
      hasActiveRoom: true,
      customer,
      isReturning,
      room,
      messages: pagedMsgs.messages,
      hasMoreMessages: pagedMsgs.hasMoreMessages,
      pastRooms,
      sessionToken,
    },
  };
}

// --- Messages & Room Actions ---
export async function saveMessage(
  db: D1Database,
  input: {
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
    channelType?: ChannelType;
    externalMessageId?: string | null;
    lineDeliveryMethod?: LineDeliveryMethod | null;
    lineDeliveryError?: string | null;
    allowExternalImageUrl?: boolean;
    preserveUnread?: boolean;
    preservePreview?: boolean;
    skipAdminLookup?: boolean;
    skipExternalDedupCheck?: boolean;
    skipCustomerLastSeenUpdate?: boolean;
    preloadedRoom?: Room;
    publicMediaOrigin?: string;
  }
): Promise<{ message: ChatMessage; room: Room; created: boolean }> {
  const isCustomerSender = input.senderType === 'customer';
  const safeImageUrl =
    isCustomerSender && !input.allowExternalImageUrl
      ? sanitizeCustomerUploadUrl(input.imageUrl, input.publicMediaOrigin)
      : sanitizeImageUrl(input.imageUrl);
  const safeAttachmentUrl = isCustomerSender
    ? sanitizeCustomerUploadUrl(input.attachmentUrl, input.publicMediaOrigin)
    : sanitizeImageUrl(input.attachmentUrl);
  const safeAttachmentName = input.attachmentName ? String(input.attachmentName).trim().slice(0, 180) : null;
  const safeAttachmentMime = input.attachmentMime ? String(input.attachmentMime).trim().slice(0, 120) : null;
  const safeAttachmentSize =
    typeof input.attachmentSize === 'number' && Number.isFinite(input.attachmentSize) && input.attachmentSize >= 0
      ? Math.round(input.attachmentSize)
      : null;
  const isInternal = Boolean(input.isInternal) && input.senderType === 'admin';
  const mentionedIds =
    isInternal && Array.isArray(input.mentionedAdminIds)
      ? input.mentionedAdminIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 20)
      : [];
  const safeContent = (input.content || '').trim().slice(0, MAX_MESSAGE_CONTENT_LENGTH);
  const channelType: ChannelType = input.channelType === 'line' ? 'line' : 'web';
  const externalMessageId = input.externalMessageId ? String(input.externalMessageId).trim().slice(0, 160) : null;
  const lineDeliveryMethod = input.lineDeliveryMethod ?? null;
  const lineDeliveryError = input.lineDeliveryError ? String(input.lineDeliveryError).trim().slice(0, 500) : null;

  const requestedId = input.id?.trim().slice(0, 120);
  let msgId = requestedId || `msg_${crypto.randomUUID()}`;
  const selectMsgSql = `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
     FROM messages m
     JOIN rooms r ON r.id = m.room_id
     LEFT JOIN categories c ON c.id = r.category_id
     WHERE m.id = ?`;

  // Idempotency for LINE webhook redelivery (room_id + external_message_id)
  if (externalMessageId && !input.skipExternalDedupCheck) {
    const existingExt = await db
      .prepare(
        `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
         FROM messages m
         JOIN rooms r ON r.id = m.room_id
         LEFT JOIN categories c ON c.id = r.category_id
         WHERE m.room_id = ? AND m.external_message_id = ?`
      )
      .bind(input.roomId, externalMessageId)
      .first<Record<string, unknown>>();
    if (existingExt) {
      return {
        message: mapMessage(existingExt),
        room: input.preloadedRoom ?? (await getRoomById(db, input.roomId))!,
        created: false,
      };
    }
  }

  // Scoped idempotency check: prevent cross-customer & internal-note IDOR via clientMessageId
  if (requestedId) {
    const existing = await db.prepare(selectMsgSql).bind(msgId).first<Record<string, unknown>>();
    if (existing) {
      const sameScope =
        String(existing.room_id) === input.roomId &&
        String(existing.customer_id) === input.customerId &&
        String(existing.sender_type) === input.senderType &&
        (!isCustomerSender || !Boolean(existing.is_internal));
      if (sameScope) {
        return {
          message: mapMessage(existing),
          room: input.preloadedRoom ?? (await getRoomById(db, input.roomId))!,
          created: false,
        };
      }
      // Collision with another room/customer/sender or internal note: never disclose existing row
      msgId = `msg_${crypto.randomUUID()}`;
    }
  }

  let finalSenderName = input.senderName.trim().slice(0, 100);
  if (input.senderType === 'admin' && input.senderId && !input.skipAdminLookup) {
    const adm = await getAdminById(db, input.senderId);
    if (adm) finalSenderName = getCustomerVisibleAdminName(adm);
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO messages (
          id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url,
          attachment_url, attachment_name, attachment_mime, attachment_size,
          is_internal, mentioned_admin_ids_json, channel_type, external_message_id,
          line_delivery_method, line_delivery_error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        msgId,
        input.roomId,
        input.customerId,
        input.senderType,
        input.senderId,
        finalSenderName,
        safeContent,
        safeImageUrl,
        safeAttachmentUrl,
        safeAttachmentName,
        safeAttachmentMime,
        safeAttachmentSize,
        isInternal ? 1 : 0,
        JSON.stringify(mentionedIds),
        channelType,
        externalMessageId,
        lineDeliveryMethod,
        lineDeliveryError,
        now
      ),
  ];

  let nextPreview: string | null = null;
  if (!isInternal) {
    const attachmentPreview = safeAttachmentUrl
      ? safeAttachmentMime?.startsWith('audio/')
        ? '[ข้อความเสียง]'
        : safeAttachmentMime?.startsWith('video/')
          ? '[วิดีโอ]'
          : `[ไฟล์: ${safeAttachmentName || 'เอกสาร'}]`
      : '';
    const preview = (safeContent || (safeImageUrl ? '[ส่งรูปภาพ]' : attachmentPreview)).slice(0, 200);
    nextPreview = preview;
    if (input.senderType === 'customer') {
      stmts.push(
        db
          .prepare('UPDATE rooms SET last_message_at = ?, last_message_preview = ?, unread_by_admin = unread_by_admin + 1 WHERE id = ?')
          .bind(now, preview, input.roomId)
      );
      if (!input.skipCustomerLastSeenUpdate) {
        stmts.push(db.prepare('UPDATE customers SET last_seen_at = ? WHERE id = ?').bind(now, input.customerId));
      }
    } else if (input.senderType === 'system' || input.preserveUnread) {
      if (input.preservePreview) {
        nextPreview = null;
        stmts.push(db.prepare('UPDATE rooms SET last_message_at = ? WHERE id = ?').bind(now, input.roomId));
      } else {
        stmts.push(
          db
            .prepare('UPDATE rooms SET last_message_at = ?, last_message_preview = ? WHERE id = ?')
            .bind(now, preview, input.roomId)
        );
      }
    } else {
      stmts.push(
        db
          .prepare('UPDATE rooms SET last_message_at = ?, last_message_preview = ?, unread_by_admin = 0 WHERE id = ?')
          .bind(now, preview, input.roomId)
      );
    }
  }

  try {
    await db.batch(stmts);
  } catch (err) {
    // Handle concurrent webhook redelivery race on UNIQUE (room_id, external_message_id)
    if (externalMessageId && String(err instanceof Error ? err.message : err).includes('UNIQUE')) {
      const existingExt = await db
        .prepare(
          `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
           FROM messages m
           JOIN rooms r ON r.id = m.room_id
           LEFT JOIN categories c ON c.id = r.category_id
           WHERE m.room_id = ? AND m.external_message_id = ?`
        )
        .bind(input.roomId, externalMessageId)
        .first<Record<string, unknown>>();
      if (existingExt) {
        return {
          message: mapMessage(existingExt),
          room: input.preloadedRoom ?? (await getRoomById(db, input.roomId))!,
          created: false,
        };
      }
    }
    throw err;
  }

  // Fast path: when caller already supplied preloadedRoom, build ChatMessage & updated Room in memory
  // (cuts 9 SQL queries / 1 D1 round-trip per message down to 0!)
  if (input.preloadedRoom) {
    const baseRoom = input.preloadedRoom;
    const updatedRoom: Room = isInternal
      ? baseRoom
      : {
          ...baseRoom,
          lastMessageAt: now,
          lastMessagePreview: nextPreview !== null ? nextPreview : baseRoom.lastMessagePreview,
          unreadByAdmin:
            input.senderType === 'customer'
              ? baseRoom.unreadByAdmin + 1
              : input.senderType === 'system' || input.preserveUnread
                ? baseRoom.unreadByAdmin
                : 0,
        };
    const builtMessage: ChatMessage = {
      id: msgId,
      roomId: input.roomId,
      customerId: input.customerId,
      senderType: input.senderType,
      senderId: input.senderId,
      senderName: finalSenderName,
      content: safeContent,
      imageUrl: safeImageUrl,
      attachmentUrl: safeAttachmentUrl,
      attachmentName: safeAttachmentName,
      attachmentMime: safeAttachmentMime,
      attachmentSize: safeAttachmentSize,
      isInternal,
      mentionedAdminIds: mentionedIds,
      channelType,
      lineDeliveryMethod,
      lineDeliveryError,
      createdAt: now,
      roomCategoryName: baseRoom.category?.name,
      roomCreatedAt: baseRoom.createdAt,
    };
    return {
      message: builtMessage,
      room: updatedRoom,
      created: true,
    };
  }

  const [row, room] = await Promise.all([
    db.prepare(selectMsgSql).bind(msgId).first<Record<string, unknown>>(),
    getRoomById(db, input.roomId),
  ]);

  return {
    message: mapMessage(row!),
    room: room!,
    created: true,
  };
}

export async function acceptRoom(
  db: D1Database,
  roomId: string,
  adminId: string
): Promise<{ room: Room; systemMessage: ChatMessage } | null> {
  const [roomRow, admin] = await Promise.all([
    db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first<Record<string, unknown>>(),
    getAdminById(db, adminId),
  ]);
  if (!roomRow || !admin) return null;

  const now = Date.now();
  // Atomic CAS update: only transition queued -> active once so concurrent accepts don't duplicate notices
  const updateRes = await db
    .prepare(
      "UPDATE rooms SET status = 'active', assigned_admin_id = ?, accepted_at = COALESCE(accepted_at, ?), unread_by_admin = 0 WHERE id = ? AND status = 'queued'"
    )
    .bind(adminId, now, roomId)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    return null;
  }

  const alias = getCustomerVisibleAdminName(admin);
  const saved = await saveMessage(db, {
    roomId,
    customerId: String(roomRow.customer_id),
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `${alias} เข้าร่วมการสนทนาแล้ว`,
  });

  return { room: saved.room, systemMessage: saved.message };
}

export async function handoffRoom(
  db: D1Database,
  input: {
    roomId: string;
    fromAdminId: string;
    toAdminId: string | null;
    toCategoryId: string | null;
    note: string;
  }
): Promise<{ room: Room; handoff: HandoffLog; systemMessage: ChatMessage } | null> {
  const roomRow = await db.prepare('SELECT * FROM rooms WHERE id = ?').bind(input.roomId).first<Record<string, unknown>>();
  if (!roomRow || roomRow.status === 'resolved') return null;

  const nextCategoryId = input.toCategoryId || String(roomRow.category_id);
  const now = Date.now();
  // Idempotency guard against WS timeout -> REST fallback duplicate handoffs within 15s
  const recentDup = await db
    .prepare(
      `SELECT h.*, fa.name AS from_admin_name, ta.name AS to_admin_name, fc.name AS from_category_name, tc.name AS to_category_name
       FROM handoff_logs h
       LEFT JOIN admins fa ON fa.id = h.from_admin_id
       LEFT JOIN admins ta ON ta.id = h.to_admin_id
       LEFT JOIN categories fc ON fc.id = h.from_category_id
       LEFT JOIN categories tc ON tc.id = h.to_category_id
       WHERE h.room_id = ?
         AND COALESCE(h.from_admin_id, '') = ?
         AND COALESCE(h.to_admin_id, '') = ?
         AND COALESCE(h.to_category_id, '') = ?
         AND h.created_at >= ?
       ORDER BY h.created_at DESC
       LIMIT 1`
    )
    .bind(input.roomId, input.fromAdminId || '', input.toAdminId || '', nextCategoryId, now - 15_000)
    .first<Record<string, unknown>>();
  if (recentDup) {
    const existingRoom = await getRoomById(db, input.roomId);
    const existingSys = await db
      .prepare("SELECT * FROM messages WHERE room_id = ? AND sender_type = 'system' ORDER BY created_at DESC LIMIT 1")
      .bind(input.roomId)
      .first<Record<string, unknown>>();
    if (existingRoom && existingSys) {
      return {
        room: existingRoom,
        handoff: {
          id: String(recentDup.id),
          roomId: String(recentDup.room_id),
          fromAdminId: recentDup.from_admin_id ? String(recentDup.from_admin_id) : null,
          fromAdminName: recentDup.from_admin_name ? String(recentDup.from_admin_name) : null,
          toAdminId: recentDup.to_admin_id ? String(recentDup.to_admin_id) : null,
          toAdminName: recentDup.to_admin_name ? String(recentDup.to_admin_name) : null,
          fromCategoryId: recentDup.from_category_id ? String(recentDup.from_category_id) : null,
          fromCategoryName: recentDup.from_category_name ? String(recentDup.from_category_name) : null,
          toCategoryId: recentDup.to_category_id ? String(recentDup.to_category_id) : null,
          toCategoryName: recentDup.to_category_name ? String(recentDup.to_category_name) : null,
          note: String(recentDup.note ?? ''),
          createdAt: Number(recentDup.created_at ?? 0),
        },
        systemMessage: mapMessage(existingSys),
      };
    }
  }

  const [fromAdmin, toAdmin, toCategory] = await Promise.all([
    getAdminById(db, input.fromAdminId),
    input.toAdminId ? getAdminById(db, input.toAdminId) : Promise.resolve(null),
    db.prepare('SELECT * FROM categories WHERE id = ?').bind(nextCategoryId).first<Record<string, unknown>>(),
  ]);

  const nextStatus: RoomStatus = toAdmin ? 'active' : 'queued';
  const logId = `ho_${crypto.randomUUID().slice(0, 10)}`;

  const updateRes = await db
    .prepare("UPDATE rooms SET assigned_admin_id = ?, category_id = ?, status = ?, unread_by_admin = 1 WHERE id = ? AND status != 'resolved'")
    .bind(toAdmin ? toAdmin.id : null, nextCategoryId, nextStatus, input.roomId)
    .run();
  if ((updateRes.meta?.changes ?? 0) === 0) {
    return null;
  }

  await db
    .prepare(
      `INSERT INTO handoff_logs (id, room_id, from_admin_id, to_admin_id, from_category_id, to_category_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      logId,
      input.roomId,
      fromAdmin?.id ?? null,
      toAdmin?.id ?? null,
      String(roomRow.category_id),
      nextCategoryId,
      input.note.trim().slice(0, MAX_HANDOFF_NOTE_LENGTH),
      now
    )
    .run();

  // Customer-facing system notice uses Aliases (never leaks private real names)
  const fromAlias = getCustomerVisibleAdminName(fromAdmin);
  const toAlias = toAdmin ? getCustomerVisibleAdminName(toAdmin) : null;
  const targetText = toAlias
    ? `ให้ ${toAlias}${toCategory ? ` (หมวด ${String(toCategory.name)})` : ''}`
    : `เข้าคิวหมวด "${toCategory ? String(toCategory.name) : 'ทั่วไป'}"`;
  const systemText = `${fromAlias} โอนแชต${targetText}`;

  const saved = await saveMessage(db, {
    roomId: input.roomId,
    customerId: String(roomRow.customer_id),
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: systemText,
    preserveUnread: true,
  });

  const logs = await getRoomHandoffLogs(db, input.roomId);
  return {
    room: saved.room,
    handoff: logs[0]!,
    systemMessage: saved.message,
  };
}

export async function resolveRoom(
  db: D1Database,
  roomId: string,
  adminId: string
): Promise<{ room: Room; systemMessage: ChatMessage } | null> {
  const [roomRow, admin] = await Promise.all([
    db.prepare('SELECT * FROM rooms WHERE id = ?').bind(roomId).first<Record<string, unknown>>(),
    getAdminById(db, adminId),
  ]);
  if (!roomRow || roomRow.status === 'resolved') return null;

  const now = Date.now();
  const updateRes = await db
    .prepare("UPDATE rooms SET status = 'resolved', resolved_at = ?, unread_by_admin = 0 WHERE id = ? AND status != 'resolved'")
    .bind(now, roomId)
    .run();
  if ((updateRes.meta?.changes ?? 0) === 0) {
    return null;
  }

  const alias = getCustomerVisibleAdminName(admin);
  const saved = await saveMessage(db, {
    roomId,
    customerId: String(roomRow.customer_id),
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `${alias} ปิดเคสการสนทนาเรียบร้อยแล้ว`,
  });

  return { room: saved.room, systemMessage: saved.message };
}

export async function resolveRoomByCustomer(
  db: D1Database,
  roomId: string,
  customerId: string
): Promise<{ room: Room; systemMessage: ChatMessage | null; alreadyResolved: boolean } | null> {
  const [roomRow, custRow] = await Promise.all([
    db
      .prepare('SELECT * FROM rooms WHERE id = ? AND customer_id = ?')
      .bind(roomId, customerId)
      .first<Record<string, unknown>>(),
    db
      .prepare('SELECT first_name, last_name, line_display_name FROM customers WHERE id = ?')
      .bind(customerId)
      .first<Record<string, unknown>>(),
  ]);
  if (!roomRow) return null;

  if (roomRow.status === 'resolved') {
    const existingRoom = await getRoomById(db, roomId);
    if (!existingRoom) return null;
    return { room: existingRoom, systemMessage: null, alreadyResolved: true };
  }

  const now = Date.now();
  const updateRes = await db
    .prepare("UPDATE rooms SET status = 'resolved', resolved_at = ? WHERE id = ? AND customer_id = ? AND status != 'resolved'")
    .bind(now, roomId, customerId)
    .run();
  if ((updateRes.meta?.changes ?? 0) === 0) {
    const existingRoom = await getRoomById(db, roomId);
    if (!existingRoom) return null;
    return { room: existingRoom, systemMessage: null, alreadyResolved: true };
  }

  const customerName =
    [String(custRow?.first_name || '').trim(), String(custRow?.last_name || '').trim()].filter(Boolean).join(' ') ||
    String(custRow?.line_display_name || '').trim() ||
    'ลูกค้า';
  const saved = await saveMessage(db, {
    roomId,
    customerId,
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `${customerName} ออกจากห้องแชต จบการสนทนาแล้ว`,
    preserveUnread: true,
  });

  return { room: saved.room, systemMessage: saved.message, alreadyResolved: false };
}

export async function markRoomReadAndFetchLineToken(
  db: D1Database,
  roomId: string
): Promise<{ changed: boolean; markAsReadToken: string | null; lineChannelId: string | null }> {
  const [selectRes, updateRes] = await db.batch([
    db
      .prepare(
        "SELECT line_mark_as_read_token, line_channel_id FROM rooms WHERE id = ? AND line_mark_as_read_token IS NOT NULL AND line_mark_as_read_token != ''"
      )
      .bind(roomId),
    db
      .prepare(
        "UPDATE rooms SET unread_by_admin = 0, line_mark_as_read_token = NULL WHERE id = ? AND (unread_by_admin > 0 OR (line_mark_as_read_token IS NOT NULL AND line_mark_as_read_token != ''))"
      )
      .bind(roomId),
  ]);
  const changed = (updateRes.meta?.changes ?? 0) > 0;
  const row = selectRes.results[0] as { line_mark_as_read_token?: string; line_channel_id?: string } | undefined;
  return {
    changed,
    markAsReadToken: row?.line_mark_as_read_token ? String(row.line_mark_as_read_token) : null,
    lineChannelId: row?.line_channel_id ? String(row.line_channel_id) : null,
  };
}

// --- Analytics ---
export async function getAnalyticsSummary(
  db: D1Queryable,
  options?: { range?: AnalyticsDateRange; fromTs?: number | null; toTs?: number | null; settings?: SiteSettings }
): Promise<AnalyticsSummary> {
  const now = Date.now();
  const settings = options?.settings ?? (await getSiteSettings(db));

  const tzOffsetMin = Number.isFinite(settings.businessHours?.timezoneOffsetMinutes)
    ? settings.businessHours.timezoneOffsetMinutes
    : 420;
  const tzOffsetMs = tzOffsetMin * 60_000;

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

  const shiftedNow = new Date(now + tzOffsetMs);
  const todayMidnightUtc = Date.UTC(
    shiftedNow.getUTCFullYear(),
    shiftedNow.getUTCMonth(),
    shiftedNow.getUTCDate(),
    0,
    0,
    0,
    0
  );

  if (range === 'today') {
    fromTs = todayMidnightUtc - tzOffsetMs;
    toTs = now;
    rangeLabel = 'วันนี้';
  } else if (range === '7d') {
    fromTs = todayMidnightUtc - 6 * 86_400_000 - tzOffsetMs;
    toTs = now;
    rangeLabel = '7 วันล่าสุด';
  } else if (range === '30d') {
    fromTs = todayMidnightUtc - 29 * 86_400_000 - tzOffsetMs;
    toTs = now;
    rangeLabel = '30 วันล่าสุด';
  } else if (range === 'custom' && typeof options?.fromTs === 'number' && Number.isFinite(options.fromTs)) {
    fromTs = options.fromTs;
    toTs =
      typeof options?.toTs === 'number' && Number.isFinite(options.toTs)
        ? Math.max(options.fromTs, options.toTs)
        : now;
    const fmt = (t: number) =>
      new Date(t).toLocaleDateString('th-TH', {
        timeZone: 'Asia/Bangkok',
        day: '2-digit',
        month: 'short',
        year: '2-digit',
      });
    rangeLabel = `${fmt(fromTs)} – ${fmt(toTs)}`;
  }

  const hasRange = fromTs !== null && toTs !== null;
  const whereClause = hasRange ? 'WHERE created_at >= ? AND created_at <= ?' : '';
  const rangeBinds: number[] = hasRange ? [fromTs!, toTs!] : [];

  // Determine bucket parameters for hourly / daily / monthly volume SQL GROUP BY
  const spanMs = hasRange ? toTs! - fromTs! : 0;
  let volumeGranularity: 'hour' | 'day' | 'month' = 'hour';
  let bucketStartOrigin = todayMidnightUtc - tzOffsetMs;
  let bucketStepMs = 3_600_000;
  let bucketCount = 24;
  let bucketLabels: string[] = [];
  let monthKeys: string[] = [];

  if (range === 'all') {
    const minRow = await db.prepare('SELECT MIN(created_at) AS min_ts FROM rooms').first<{ min_ts: number | null }>();
    const minTs = typeof minRow?.min_ts === 'number' && minRow.min_ts > 0 ? minRow.min_ts : null;
    if (!minTs || minTs >= todayMidnightUtc - tzOffsetMs) {
      volumeGranularity = 'hour';
      bucketCount = 24;
      bucketStepMs = 3_600_000;
      bucketStartOrigin = todayMidnightUtc - tzOffsetMs;
      for (let i = 0; i < bucketCount; i++) {
        bucketLabels.push(`${String(i).padStart(2, '0')}:00`);
      }
    } else if (now - minTs <= 35 * 86_400_000) {
      volumeGranularity = 'day';
      const minShifted = new Date(minTs + tzOffsetMs);
      const minMidnightUtc = Date.UTC(
        minShifted.getUTCFullYear(),
        minShifted.getUTCMonth(),
        minShifted.getUTCDate(),
        0,
        0,
        0,
        0
      );
      bucketCount = Math.max(2, Math.min(35, Math.round((todayMidnightUtc - minMidnightUtc) / 86_400_000) + 1));
      bucketStepMs = 86_400_000;
      bucketStartOrigin = todayMidnightUtc - (bucketCount - 1) * 86_400_000 - tzOffsetMs;
      for (let i = 0; i < bucketCount; i++) {
        const d = new Date(bucketStartOrigin + i * 86_400_000 + tzOffsetMs);
        bucketLabels.push(`${d.getUTCDate()}/${d.getUTCMonth() + 1}`);
      }
    } else {
      volumeGranularity = 'month';
      const curYear = shiftedNow.getUTCFullYear();
      const curMonth = shiftedNow.getUTCMonth();
      const minShifted = new Date(minTs + tzOffsetMs);
      const totalMonthsSpan =
        (curYear - minShifted.getUTCFullYear()) * 12 + (curMonth - minShifted.getUTCMonth()) + 1;
      bucketCount = Math.max(2, Math.min(12, totalMonthsSpan));
      for (let i = bucketCount - 1; i >= 0; i--) {
        const d = new Date(Date.UTC(curYear, curMonth - i, 1));
        const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        monthKeys.push(ym);
        bucketLabels.push(`${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(-2)}`);
      }
    }
  } else if (range === 'today' || (range === 'custom' && spanMs <= 48 * 3_600_000)) {
    volumeGranularity = 'hour';
    if (range === 'today') {
      bucketCount = 24;
      bucketStepMs = 3_600_000;
      bucketStartOrigin = todayMidnightUtc - tzOffsetMs;
      for (let i = 0; i < bucketCount; i++) {
        bucketLabels.push(`${String(i).padStart(2, '0')}:00`);
      }
    } else {
      bucketStepMs = 3_600_000;
      bucketCount = Math.max(1, Math.min(48, Math.ceil(Math.max(3_600_000, spanMs) / 3_600_000)));
      bucketStartOrigin = fromTs!;
      for (let i = 0; i < bucketCount; i++) {
        const d = new Date(bucketStartOrigin + i * bucketStepMs + tzOffsetMs);
        bucketLabels.push(`${String(d.getUTCHours()).padStart(2, '0')}:00`);
      }
    }
  } else {
    volumeGranularity = 'day';
    if (range === '7d') {
      bucketCount = 7;
      bucketStepMs = 86_400_000;
      bucketStartOrigin = fromTs!;
    } else if (range === '30d') {
      bucketCount = 30;
      bucketStepMs = 86_400_000;
      bucketStartOrigin = fromTs!;
    } else {
      bucketCount = Math.min(30, Math.max(2, Math.ceil(spanMs / 86_400_000)));
      bucketStartOrigin = fromTs!;
      bucketStepMs = Math.max(3_600_000, Math.ceil((toTs! - bucketStartOrigin) / bucketCount));
    }
    for (let i = 0; i < bucketCount; i++) {
      const bStart = bucketStartOrigin + i * bucketStepMs;
      const d = new Date(bStart + tzOffsetMs);
      bucketLabels.push(`${d.getUTCDate()}/${d.getUTCMonth() + 1}`);
    }
  }
  const bucketRangeEnd =
    volumeGranularity === 'day'
      ? Math.max(toTs ?? now, bucketStartOrigin + bucketCount * bucketStepMs)
      : bucketStartOrigin + bucketCount * bucketStepMs;
  const volumeQueryStmt =
    volumeGranularity === 'month'
      ? db
          .prepare(
            `SELECT
               strftime('%Y-%m', (created_at + ?) / 1000, 'unixepoch') AS month_key,
               COUNT(*) AS c
             FROM rooms
             GROUP BY month_key`
          )
          .bind(tzOffsetMs)
      : db
          .prepare(
            `SELECT
               CAST((created_at - ?) / ? AS INTEGER) AS bucket_idx,
               COUNT(*) AS c
             FROM rooms
             WHERE created_at >= ? AND created_at <= ?
             GROUP BY bucket_idx`
          )
          .bind(bucketStartOrigin, bucketStepMs, bucketStartOrigin, bucketRangeEnd);

  // Execute all metadata + lean SQL GROUP BY aggregations in 1 single D1 batch round-trip
  // (Overall totals are derived from category GROUP BY; customer totals & returning are collapsed into 1 scan; CSAT/SLA scans removed)
  const [
    catsBatchRes,
    adminsBatchRes,
    catBatchRes,
    agentBatchRes,
    volumeBatchRes,
    custAggBatchRes,
    allCustomersCountRes,
    channelAggBatchRes,
    lineChannelsMetaRes,
  ] = await db.batch([
    db.prepare('SELECT * FROM categories ORDER BY created_at ASC'),
    db.prepare('SELECT * FROM admins ORDER BY account_role DESC, created_at ASC'),
    db
      .prepare(
        `SELECT
           category_id,
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved,
           SUM(CASE WHEN accepted_at IS NOT NULL AND created_at > 0 AND accepted_at >= created_at THEN accepted_at - created_at ELSE 0 END) AS wait_sum_ms,
           SUM(CASE WHEN accepted_at IS NOT NULL AND created_at > 0 AND accepted_at >= created_at THEN 1 ELSE 0 END) AS wait_count
         FROM rooms ${whereClause}
         GROUP BY category_id`
      )
      .bind(...rangeBinds),

    db
      .prepare(
        `SELECT
           assigned_admin_id,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_chats,
           SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved_chats,
           SUM(CASE WHEN accepted_at IS NOT NULL AND created_at > 0 AND accepted_at >= created_at THEN accepted_at - created_at ELSE 0 END) AS wait_sum_ms,
           SUM(CASE WHEN accepted_at IS NOT NULL AND created_at > 0 AND accepted_at >= created_at THEN 1 ELSE 0 END) AS wait_count
         FROM rooms
         ${hasRange ? 'WHERE assigned_admin_id IS NOT NULL AND created_at >= ? AND created_at <= ?' : 'WHERE assigned_admin_id IS NOT NULL'}
         GROUP BY assigned_admin_id`
      )
      .bind(...rangeBinds),

    volumeQueryStmt,

    db
      .prepare(
        `SELECT
           COUNT(*) AS distinct_cust,
           SUM(CASE WHEN room_cnt > 1 THEN 1 ELSE 0 END) AS returning_cust
         FROM (SELECT customer_id, COUNT(*) AS room_cnt FROM rooms ${whereClause} GROUP BY customer_id)`
      )
      .bind(...rangeBinds),

    hasRange
      ? db.prepare('SELECT 0 AS c')
      : db.prepare('SELECT COUNT(*) AS c FROM customers'),

    db
      .prepare(
        `SELECT
           COALESCE(channel_type, 'web') AS channel_type,
           COALESCE(line_channel_id, '') AS line_channel_id,
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved,
           SUM(CASE WHEN accepted_at IS NOT NULL AND accepted_at >= created_at THEN accepted_at - created_at ELSE 0 END) AS wait_sum_ms,
           SUM(CASE WHEN accepted_at IS NOT NULL AND accepted_at >= created_at THEN 1 ELSE 0 END) AS wait_count
         FROM rooms ${whereClause}
         GROUP BY COALESCE(channel_type, 'web'), COALESCE(line_channel_id, '')`
      )
      .bind(...rangeBinds),

    db.prepare('SELECT id, name, bot_display_name, badge_color FROM line_channels ORDER BY created_at ASC'),
  ]);

  const categories = (catsBatchRes.results as Record<string, unknown>[]).map(mapCategory);
  const admins = (adminsBatchRes.results as Record<string, unknown>[]).map(mapAdmin);
  const catRows = { results: catBatchRes.results as Record<string, unknown>[] };
  const agentRows = { results: agentBatchRes.results as Record<string, unknown>[] };
  const volumeRows = { results: volumeBatchRes.results as Array<{ bucket_idx: number; c: number }> };
  const custAggRow = custAggBatchRes.results[0] as { distinct_cust?: number; returning_cust?: number } | undefined;
  const totalCustomers = hasRange
    ? Number(custAggRow?.distinct_cust ?? 0)
    : Number((allCustomersCountRes.results[0] as { c: number } | undefined)?.c ?? 0);
  const returningCustomers = Number(custAggRow?.returning_cust ?? 0);

  let totalRooms = 0;
  let activeCount = 0;
  let queuedCount = 0;
  let resolvedCount = 0;
  let waitSumMs = 0;
  let waitCount = 0;
  for (const r of catRows.results) {
    totalRooms += Number(r.total ?? 0);
    activeCount += Number(r.active ?? 0);
    queuedCount += Number(r.queued ?? 0);
    resolvedCount += Number(r.resolved ?? 0);
    waitSumMs += Number(r.wait_sum_ms ?? 0);
    waitCount += Number(r.wait_count ?? 0);
  }

  const avgWaitSeconds = waitCount > 0 ? Math.round(waitSumMs / waitCount / 1000) : 0;
  const avgCsat: number | null = null;
  const csatCount = 0;
  const slaBreachCount = 0;
  const slaComplianceRate = 100;

  const catAggMap = new Map(catRows.results.map((r) => [String(r.category_id), r]));
  const categoryBreakdown = categories.map((cat) => {
    const agg = catAggMap.get(cat.id);
    const cWait = Number(agg?.wait_sum_ms ?? 0);
    const cWaitCount = Number(agg?.wait_count ?? 0);
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      color: cat.color,
      total: Number(agg?.total ?? 0),
      queued: Number(agg?.queued ?? 0),
      active: Number(agg?.active ?? 0),
      resolved: Number(agg?.resolved ?? 0),
      avgWaitSeconds: cWaitCount > 0 ? Math.round(cWait / cWaitCount / 1000) : 0,
      avgCsat: null,
    };
  });

  const volMap = new Map<number, number>();
  if (volumeGranularity === 'month') {
    const monthIdxMap = new Map(monthKeys.map((ym, i) => [ym, i]));
    for (const r of volumeBatchRes.results as Array<{ month_key?: string; c: number }>) {
      const idx = r.month_key ? monthIdxMap.get(String(r.month_key)) : undefined;
      if (idx !== undefined) {
        volMap.set(idx, (volMap.get(idx) ?? 0) + Number(r.c));
      }
    }
  } else {
    for (const r of volumeRows.results) {
      const idx = Math.max(0, Math.min(bucketCount - 1, Number(r.bucket_idx)));
      volMap.set(idx, (volMap.get(idx) ?? 0) + Number(r.c));
    }
  }
  const hourlyVolume = bucketLabels.map((label, idx) => ({
    hour: label,
    count: volMap.get(idx) ?? 0,
  }));

  const agentAggMap = new Map(agentRows.results.map((r) => [String(r.assigned_admin_id), r]));
  const agentWorkload = admins.map((adm) => {
    const agg = agentAggMap.get(adm.id);
    const aWait = Number(agg?.wait_sum_ms ?? 0);
    const aWaitCount = Number(agg?.wait_count ?? 0);
    return {
      adminId: adm.id,
      name: adm.name,
      displayName: adm.displayName,
      role: adm.role,
      status: adm.status,
      activeChats: Number(agg?.active_chats ?? 0),
      resolvedChats: Number(agg?.resolved_chats ?? 0),
      avgWaitSeconds: aWaitCount > 0 ? Math.round(aWait / aWaitCount / 1000) : 0,
      avgCsat: null,
      csatCount: 0,
    };
  });

  const lineChMetaMap = new Map<string, { label: string; color: string }>();
  for (const ch of lineChannelsMetaRes.results as Record<string, unknown>[]) {
    const id = String(ch.id);
    const label = String(ch.name ?? '').trim() || String(ch.bot_display_name ?? '').trim() || 'LINE OA';
    const rawColor = String(ch.badge_color ?? '');
    lineChMetaMap.set(id, {
      label: `LINE · ${label}`,
      color: HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E',
    });
  }

  const channelBreakdown = (channelAggBatchRes.results as Record<string, unknown>[]).map((r) => {
    const chType: ChannelType = r.channel_type === 'line' ? 'line' : 'web';
    const chId = String(r.line_channel_id ?? '').trim() || null;
    const meta = chId ? lineChMetaMap.get(chId) : undefined;
    const waitSum = Number(r.wait_sum_ms ?? 0);
    const waitCnt = Number(r.wait_count ?? 0);
    return {
      channelKey: chType === 'line' ? `line:${chId || 'default'}` : 'web',
      channelType: chType,
      lineChannelId: chId,
      label: chType === 'web' ? 'แชตหน้าเว็บ (Web)' : meta?.label || 'LINE OA',
      color: chType === 'web' ? '#4F46E5' : meta?.color || '#058B3E',
      total: Number(r.total ?? 0),
      queued: Number(r.queued ?? 0),
      active: Number(r.active ?? 0),
      resolved: Number(r.resolved ?? 0),
      avgWaitSeconds: waitCnt > 0 ? Math.round(waitSum / waitCnt / 1000) : 0,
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
    totalRooms,
    totalCustomers,
    returningCustomers,
    avgCsat,
    csatCount,
    slaBreachCount,
    slaComplianceRate,
    categoryBreakdown,
    hourlyVolume,
    volumeGranularity,
    agentWorkload,
    channelBreakdown,
  };
}


// --- Multi-LINE OA Channels, Customers, Smart Reply & Broadcasts ---

export interface LineChannelRawRow {
  id: string;
  name: string;
  badge_color: string;
  enabled: number;
  auth_mode: string;
  channel_id: string;
  channel_secret_enc: string;
  channel_secret_hint: string;
  access_token_enc: string;
  access_token_hint: string;
  webhook_key: string;
  public_origin: string;
  default_category_id: string;
  welcome_on_follow: number;
  send_offline_auto_reply: number;
  bot_user_id: string;
  bot_basic_id: string;
  bot_display_name: string;
  bot_picture_url: string;
  bot_chat_mode: string;
  bot_mark_as_read_mode: string;
  account_type: string;
  webhook_active: number;
  webhook_endpoint_verified: number;
  webhook_endpoint_url: string;
  last_verified_at: number | null;
  last_webhook_at: number | null;
  last_error: string;
  quota_type: string;
  quota_limit: number | null;
  quota_used: number | null;
  quota_updated_at: number | null;
  monthly_reply_saved_count: number;
  monthly_reply_saved_ym: string;
  updated_by_admin_id: string | null;
  created_at: number;
  updated_at: number;
}

export async function listLineChannels(db: D1Database, publicOrigin = ''): Promise<LineChannelPublic[]> {
  const [channelsRes, countsRes] = await db.batch([
    db.prepare('SELECT * FROM line_channels ORDER BY created_at ASC'),
    db.prepare(
      "SELECT line_channel_id, COUNT(*) AS c FROM customers WHERE channel_type = 'line' AND line_channel_id IS NOT NULL AND line_follow_status != 'unfollowed' GROUP BY line_channel_id"
    ),
  ]);
  const countsMap = new Map<string, number>();
  for (const r of countsRes.results as Array<{ line_channel_id: string; c: number }>) {
    countsMap.set(String(r.line_channel_id), Number(r.c ?? 0));
  }
  return (channelsRes.results as Record<string, unknown>[]).map((row) =>
    mapLineChannelPublic(row, publicOrigin, countsMap.get(String(row.id)) ?? 0)
  );
}

export async function getLineChannelPublicById(
  db: D1Database,
  id: string,
  publicOrigin = ''
): Promise<LineChannelPublic | null> {
  const [chRes, countRes] = await db.batch([
    db.prepare('SELECT * FROM line_channels WHERE id = ?').bind(id),
    db
      .prepare(
        "SELECT COUNT(*) AS c FROM customers WHERE channel_type = 'line' AND line_channel_id = ? AND line_follow_status != 'unfollowed'"
      )
      .bind(id),
  ]);
  const row = chRes.results[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const count = Number((countRes.results[0] as { c: number } | undefined)?.c ?? 0);
  return mapLineChannelPublic(row, publicOrigin, count);
}

export async function getLineChannelRawById(db: D1Database, id: string): Promise<LineChannelRawRow | null> {
  const row = await db.prepare('SELECT * FROM line_channels WHERE id = ?').bind(id).first<LineChannelRawRow>();
  return row ?? null;
}

export async function getLineChannelRawByWebhookKey(
  db: D1Database,
  webhookKey: string
): Promise<LineChannelRawRow | null> {
  const row = await db
    .prepare('SELECT * FROM line_channels WHERE webhook_key = ?')
    .bind(webhookKey)
    .first<LineChannelRawRow>();
  return row ?? null;
}

export async function createLineChannel(
  db: D1Database,
  input: {
    name: string;
    badgeColor: string;
    enabled: boolean;
    authMode: LineAuthMode;
    channelId: string;
    channelSecretEnc: string;
    channelSecretHint: string;
    accessTokenEnc: string;
    accessTokenHint: string;
    webhookKey: string;
    publicOrigin: string;
    defaultCategoryId: string;
    welcomeOnFollow: boolean;
    sendOfflineAutoReply: boolean;
    updatedByAdminId: string;
  }
): Promise<LineChannelRawRow> {
  const id = `line_ch_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const safeColor = HEX_COLOR_RE.test(input.badgeColor) ? input.badgeColor.toUpperCase() : '#058B3E';
  const safeName = input.name.trim().slice(0, 80);
  const safeOrigin = input.publicOrigin.trim().replace(/\/+$/, '');

  await db
    .prepare(
      `INSERT INTO line_channels (
        id, name, badge_color, enabled, auth_mode, channel_id,
        channel_secret_enc, channel_secret_hint, access_token_enc, access_token_hint,
        webhook_key, public_origin, default_category_id, welcome_on_follow, send_offline_auto_reply,
        updated_by_admin_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      safeName,
      safeColor,
      input.enabled ? 1 : 0,
      input.authMode === 'long_lived' ? 'long_lived' : 'stateless',
      input.channelId.trim().slice(0, 64),
      input.channelSecretEnc,
      input.channelSecretHint,
      input.accessTokenEnc,
      input.accessTokenHint,
      input.webhookKey,
      safeOrigin,
      input.defaultCategoryId || 'cat_general',
      input.welcomeOnFollow ? 1 : 0,
      input.sendOfflineAutoReply ? 1 : 0,
      input.updatedByAdminId,
      now,
      now
    )
    .run();

  return (await getLineChannelRawById(db, id))!;
}

export async function updateLineChannel(
  db: D1Database,
  id: string,
  input: {
    name?: string;
    badgeColor?: string;
    enabled?: boolean;
    authMode?: LineAuthMode;
    channelId?: string;
    channelSecretEnc?: string;
    channelSecretHint?: string;
    accessTokenEnc?: string;
    accessTokenHint?: string;
    publicOrigin?: string;
    defaultCategoryId?: string;
    welcomeOnFollow?: boolean;
    sendOfflineAutoReply?: boolean;
    updatedByAdminId: string;
  }
): Promise<LineChannelRawRow | null> {
  const existing = await getLineChannelRawById(db, id);
  if (!existing) return null;

  const nextName = input.name !== undefined ? input.name.trim().slice(0, 80) : existing.name;
  const nextColor =
    input.badgeColor !== undefined && HEX_COLOR_RE.test(input.badgeColor)
      ? input.badgeColor.toUpperCase()
      : existing.badge_color;
  const nextEnabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled;
  const nextAuthMode =
    input.authMode !== undefined
      ? input.authMode === 'long_lived'
        ? 'long_lived'
        : 'stateless'
      : existing.auth_mode;
  const nextChannelId =
    input.channelId !== undefined ? input.channelId.trim().slice(0, 64) : existing.channel_id;
  const nextSecretEnc = input.channelSecretEnc !== undefined ? input.channelSecretEnc : existing.channel_secret_enc;
  const nextSecretHint =
    input.channelSecretHint !== undefined ? input.channelSecretHint : existing.channel_secret_hint;
  const nextTokenEnc = input.accessTokenEnc !== undefined ? input.accessTokenEnc : existing.access_token_enc;
  const nextTokenHint = input.accessTokenHint !== undefined ? input.accessTokenHint : existing.access_token_hint;
  const nextOrigin =
    input.publicOrigin !== undefined ? input.publicOrigin.trim().replace(/\/+$/, '') : existing.public_origin;
  const nextCatId =
    input.defaultCategoryId !== undefined && input.defaultCategoryId.trim()
      ? input.defaultCategoryId.trim()
      : existing.default_category_id;
  const nextWelcome =
    input.welcomeOnFollow !== undefined ? (input.welcomeOnFollow ? 1 : 0) : existing.welcome_on_follow;
  const nextOffline =
    input.sendOfflineAutoReply !== undefined
      ? input.sendOfflineAutoReply
        ? 1
        : 0
      : existing.send_offline_auto_reply;

  await db
    .prepare(
      `UPDATE line_channels
       SET name = ?, badge_color = ?, enabled = ?, auth_mode = ?, channel_id = ?,
           channel_secret_enc = ?, channel_secret_hint = ?, access_token_enc = ?, access_token_hint = ?,
           public_origin = ?, default_category_id = ?, welcome_on_follow = ?, send_offline_auto_reply = ?,
           updated_by_admin_id = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      nextColor,
      nextEnabled,
      nextAuthMode,
      nextChannelId,
      nextSecretEnc,
      nextSecretHint,
      nextTokenEnc,
      nextTokenHint,
      nextOrigin,
      nextCatId,
      nextWelcome,
      nextOffline,
      input.updatedByAdminId,
      Date.now(),
      id
    )
    .run();

  return getLineChannelRawById(db, id);
}

export async function updateLineChannelHealth(
  db: D1Database,
  id: string,
  health: {
    botUserId?: string;
    botBasicId?: string;
    botDisplayName?: string;
    botPictureUrl?: string;
    botChatMode?: string;
    botMarkAsReadMode?: string;
    accountType?: LineAccountType;
    webhookActive?: boolean;
    webhookEndpointVerified?: boolean;
    webhookEndpointUrl?: string;
    lastVerifiedAt?: number;
    lastError?: string;
    quotaType?: string;
    quotaLimit?: number | null;
    quotaUsed?: number | null;
    quotaUpdatedAt?: number | null;
    autoFillNameIfEmpty?: boolean;
  }
): Promise<void> {
  const existing = await getLineChannelRawById(db, id);
  if (!existing) return;

  const botDisplayName = health.botDisplayName !== undefined ? health.botDisplayName.slice(0, 120) : existing.bot_display_name;
  const nextName =
    health.autoFillNameIfEmpty && !existing.name.trim() && botDisplayName
      ? botDisplayName.slice(0, 80)
      : existing.name;

  await db
    .prepare(
      `UPDATE line_channels
       SET name = ?,
           bot_user_id = ?,
           bot_basic_id = ?,
           bot_display_name = ?,
           bot_picture_url = ?,
           bot_chat_mode = ?,
           bot_mark_as_read_mode = ?,
           account_type = ?,
           webhook_active = ?,
           webhook_endpoint_verified = ?,
           webhook_endpoint_url = ?,
           last_verified_at = ?,
           last_error = ?,
           quota_type = ?,
           quota_limit = ?,
           quota_used = ?,
           quota_updated_at = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      health.botUserId !== undefined ? health.botUserId : existing.bot_user_id,
      health.botBasicId !== undefined ? health.botBasicId : existing.bot_basic_id,
      botDisplayName,
      health.botPictureUrl !== undefined ? health.botPictureUrl : existing.bot_picture_url,
      health.botChatMode !== undefined ? health.botChatMode : existing.bot_chat_mode,
      health.botMarkAsReadMode !== undefined ? health.botMarkAsReadMode : existing.bot_mark_as_read_mode,
      health.accountType !== undefined ? health.accountType : existing.account_type,
      health.webhookActive !== undefined ? (health.webhookActive ? 1 : 0) : existing.webhook_active,
      health.webhookEndpointVerified !== undefined
        ? health.webhookEndpointVerified
          ? 1
          : 0
        : existing.webhook_endpoint_verified,
      health.webhookEndpointUrl !== undefined ? health.webhookEndpointUrl : existing.webhook_endpoint_url,
      health.lastVerifiedAt !== undefined ? health.lastVerifiedAt : existing.last_verified_at,
      health.lastError !== undefined ? health.lastError.slice(0, 500) : existing.last_error,
      health.quotaType !== undefined ? health.quotaType : existing.quota_type,
      health.quotaLimit !== undefined ? health.quotaLimit : existing.quota_limit,
      health.quotaUsed !== undefined ? health.quotaUsed : existing.quota_used,
      health.quotaUpdatedAt !== undefined ? health.quotaUpdatedAt : existing.quota_updated_at,
      Date.now(),
      id
    )
    .run();
}

export async function touchLineChannelWebhook(
  db: D1Database,
  id: string,
  now = Date.now(),
  clearError = false
): Promise<void> {
  if (clearError) {
    await db
      .prepare(
        "UPDATE line_channels SET last_webhook_at = ?, webhook_active = 1, webhook_endpoint_verified = 1, last_error = '', updated_at = ? WHERE id = ?"
      )
      .bind(now, now, id)
      .run();
  } else {
    await db
      .prepare(
        'UPDATE line_channels SET last_webhook_at = ?, webhook_active = 1, webhook_endpoint_verified = 1, updated_at = ? WHERE id = ?'
      )
      .bind(now, now, id)
      .run();
  }
}

export async function recordLineWebhookEventIfNew(
  db: D1Database,
  eventId: string,
  channelId: string,
  now = Date.now()
): Promise<boolean> {
  const cleanId = (eventId || '').trim().slice(0, 128);
  if (!cleanId) return true;
  try {
    const res = await db
      .prepare('INSERT OR IGNORE INTO line_webhook_events (event_id, channel_id, created_at) VALUES (?, ?, ?)')
      .bind(cleanId, channelId, now)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  } catch {
    return true;
  }
}

export async function incrementLineReplySaved(db: D1Database, id: string, now = Date.now()): Promise<void> {
  const bkk = new Date(now + 7 * 3_600_000);
  const ym = `${bkk.getUTCFullYear()}-${String(bkk.getUTCMonth() + 1).padStart(2, '0')}`;
  await db
    .prepare(
      `UPDATE line_channels
       SET monthly_reply_saved_count = CASE WHEN monthly_reply_saved_ym = ? THEN monthly_reply_saved_count + 1 ELSE 1 END,
           monthly_reply_saved_ym = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(ym, ym, now, id)
    .run();
}

export async function deleteLineChannel(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM line_channels WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function getExistingLineCustomerRow(
  db: D1Database,
  lineChannelId: string,
  lineUserId: string
): Promise<Record<string, unknown> | null> {
  return db
    .prepare('SELECT * FROM customers WHERE line_channel_id = ? AND line_user_id = ?')
    .bind(lineChannelId, lineUserId)
    .first<Record<string, unknown>>();
}

export async function upsertLineCustomer(
  db: D1Database,
  input: {
    lineChannelId: string;
    lineUserId: string;
    displayName?: string;
    avatarUrl?: string | null;
    followStatus?: LineFollowStatus;
    profileSyncedAt?: number | null;
    existingRow?: Record<string, unknown> | null;
    skipLastSeenUpdateIfUnchanged?: boolean;
    now?: number;
  }
): Promise<{ customerId: string; isNew: boolean; displayName: string; wroteCustomer: boolean }> {
  const now = input.now ?? Date.now();
  const cleanDisplay = (input.displayName || '').trim().slice(0, 120);
  const safeAvatar = sanitizeImageUrl(input.avatarUrl ?? null);

  const updateExisting = async (existing: Record<string, unknown>) => {
    const cid = String(existing.id);
    const verifiedName = Boolean(existing.profile_name_verified);
    const prevLineDisplay = String(existing.line_display_name ?? '');
    const prevFirstName = String(existing.first_name ?? '');
    const prevLastName = String(existing.last_name ?? '');
    const prevAvatar = typeof existing.avatar_url === 'string' ? existing.avatar_url : null;
    const prevFollowStatus = String(existing.line_follow_status ?? 'following') as LineFollowStatus;
    const prevProfileSyncedAt =
      typeof existing.line_profile_synced_at === 'number' ? existing.line_profile_synced_at : null;

    const nextLineDisplay = cleanDisplay || prevLineDisplay;
    const nextFirstName = verifiedName ? prevFirstName : nextLineDisplay || prevFirstName || 'ลูกค้า LINE';
    const nextLastName = prevLastName;
    const nextAvatar = safeAvatar || prevAvatar;
    const nextFollowStatus = input.followStatus ?? prevFollowStatus;
    const nextFollowedAt =
      nextFollowStatus === 'following'
        ? (typeof existing.line_followed_at === 'number' ? existing.line_followed_at : now)
        : (typeof existing.line_followed_at === 'number' ? existing.line_followed_at : null);
    const nextUnfollowedAt =
      nextFollowStatus === 'unfollowed'
        ? now
        : nextFollowStatus === 'following'
          ? null
          : (typeof existing.line_unfollowed_at === 'number' ? existing.line_unfollowed_at : null);
    const nextProfileSyncedAt =
      input.profileSyncedAt !== undefined ? input.profileSyncedAt : prevProfileSyncedAt;

    const fieldsUnchanged =
      nextFirstName === prevFirstName &&
      nextLastName === prevLastName &&
      nextLineDisplay === prevLineDisplay &&
      nextAvatar === prevAvatar &&
      nextFollowStatus === prevFollowStatus &&
      nextProfileSyncedAt === prevProfileSyncedAt;

    // Skip redundant UPDATE customers when profile hasn't changed and saveMessage will update last_seen_at
    if (fieldsUnchanged && input.skipLastSeenUpdateIfUnchanged) {
      return {
        customerId: cid,
        isNew: false,
        displayName: `${nextFirstName} ${nextLastName}`.trim() || nextLineDisplay || 'ลูกค้า LINE',
        wroteCustomer: false,
      };
    }

    await db
      .prepare(
        `UPDATE customers
         SET first_name = ?,
             last_name = ?,
             normalized_full_name = ?,
             line_display_name = ?,
             avatar_url = ?,
             line_follow_status = ?,
             line_followed_at = ?,
             line_unfollowed_at = ?,
             line_profile_synced_at = ?,
             last_seen_at = ?
         WHERE id = ?`
      )
      .bind(
        nextFirstName,
        nextLastName,
        normalizeFullName(nextFirstName, nextLastName),
        nextLineDisplay,
        nextAvatar,
        nextFollowStatus,
        nextFollowedAt,
        nextUnfollowedAt,
        nextProfileSyncedAt,
        now,
        cid
      )
      .run();

    return {
      customerId: cid,
      isNew: false,
      displayName: `${nextFirstName} ${nextLastName}`.trim() || nextLineDisplay || 'ลูกค้า LINE',
      wroteCustomer: true,
    };
  };

  const existing =
    input.existingRow !== undefined
      ? input.existingRow
      : await db
          .prepare('SELECT * FROM customers WHERE line_channel_id = ? AND line_user_id = ?')
          .bind(input.lineChannelId, input.lineUserId)
          .first<Record<string, unknown>>();

  if (existing) {
    return updateExisting(existing);
  }

  const cid = `cust_${crypto.randomUUID()}`;
  const initialName = cleanDisplay || 'ลูกค้า LINE';
  const followStatus: LineFollowStatus = input.followStatus ?? 'following';

  try {
    await db
      .prepare(
        `INSERT INTO customers (
          id, first_name, last_name, phone, normalized_phone, normalized_full_name,
          channel_type, line_channel_id, line_user_id, line_display_name, avatar_url,
          line_follow_status, line_followed_at, line_unfollowed_at, profile_name_verified,
          line_profile_synced_at, created_at, last_seen_at
        ) VALUES (?, ?, '', '', '', ?, 'line', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .bind(
        cid,
        initialName,
        normalizeFullName(initialName, ''),
        input.lineChannelId,
        input.lineUserId,
        cleanDisplay,
        safeAvatar,
        followStatus,
        followStatus === 'following' ? now : null,
        followStatus === 'unfollowed' ? now : null,
        input.profileSyncedAt ?? null,
        now,
        now
      )
      .run();
    return { customerId: cid, isNew: true, displayName: initialName, wroteCustomer: true };
  } catch (err) {
    // Handle concurrent webhook race on UNIQUE (line_channel_id, line_user_id)
    if (String(err instanceof Error ? err.message : err).includes('UNIQUE')) {
      const raced = await db
        .prepare('SELECT * FROM customers WHERE line_channel_id = ? AND line_user_id = ?')
        .bind(input.lineChannelId, input.lineUserId)
        .first<Record<string, unknown>>();
      if (raced) {
        return updateExisting(raced);
      }
    }
    throw err;
  }
}

export async function markLineCustomerUnfollowed(
  db: D1Database,
  lineChannelId: string,
  lineUserId: string,
  now = Date.now()
): Promise<void> {
  await db
    .prepare(
      "UPDATE customers SET line_follow_status = 'unfollowed', line_unfollowed_at = ? WHERE line_channel_id = ? AND line_user_id = ?"
    )
    .bind(now, lineChannelId, lineUserId)
    .run();
}

export async function findOrOpenLineRoom(
  db: D1Database,
  input: {
    customerId: string;
    lineChannelId: string;
    defaultCategoryId: string;
    replyToken?: string | null;
    replyTokenExpiresAt?: number | null;
    markAsReadToken?: string | null;
    previewText?: string;
    now?: number;
  }
): Promise<{ roomId: string; isNewRoom: boolean; isOpenBusinessHours: boolean; offlineMessage: string }> {
  const now = input.now ?? Date.now();
  const openRow = await db
    .prepare(
      "SELECT id FROM rooms WHERE customer_id = ? AND channel_type = 'line' AND line_channel_id = ? AND status IN ('queued', 'active') ORDER BY created_at DESC LIMIT 1"
    )
    .bind(input.customerId, input.lineChannelId)
    .first<{ id: string }>();

  if (openRow) {
    const hasReply = Boolean(input.replyToken && input.replyTokenExpiresAt);
    const hasMarkRead = Boolean(input.markAsReadToken);
    if (hasReply && hasMarkRead) {
      await db
        .prepare(
          'UPDATE rooms SET line_reply_token = ?, line_reply_token_expires_at = ?, line_reply_token_used = 0, line_mark_as_read_token = ? WHERE id = ?'
        )
        .bind(input.replyToken, input.replyTokenExpiresAt, input.markAsReadToken, openRow.id)
        .run();
    } else if (hasReply) {
      await db
        .prepare(
          'UPDATE rooms SET line_reply_token = ?, line_reply_token_expires_at = ?, line_reply_token_used = 0 WHERE id = ?'
        )
        .bind(input.replyToken, input.replyTokenExpiresAt, openRow.id)
        .run();
    } else if (hasMarkRead) {
      await db
        .prepare('UPDATE rooms SET line_mark_as_read_token = ? WHERE id = ?')
        .bind(input.markAsReadToken, openRow.id)
        .run();
    }
    return {
      roomId: openRow.id,
      isNewRoom: false,
      isOpenBusinessHours: true,
      offlineMessage: '',
    };
  }

  // Only load siteSettings & category when actually opening a NEW room (saves 1-2 D1 queries on every follow-up message!)
  let categoryId = input.defaultCategoryId || 'cat_general';
  const [settingsRes, catBatchRes] = await db.batch([
    db.prepare("SELECT * FROM site_settings WHERE id = 'default'"),
    db.prepare('SELECT id, name FROM categories WHERE id = ?').bind(categoryId),
  ]);
  const siteSettings = mapSiteSettings((settingsRes.results[0] as Record<string, unknown> | undefined) ?? null);
  const isOpenBusinessHours = isWithinBusinessHours(siteSettings.businessHours, now);

  let catRow = catBatchRes.results[0] as { id: string; name: string } | undefined;
  if (!catRow) {
    catRow = (await db
      .prepare('SELECT id, name FROM categories ORDER BY sort_order ASC LIMIT 1')
      .first<{ id: string; name: string }>()) ?? undefined;
    if (!catRow) {
      await db
        .prepare(
          "INSERT OR IGNORE INTO categories (id, name, description, color, sort_order, created_at) VALUES ('cat_general', 'สอบถามทั่วไป', 'ข้อมูลบริการ ราคา และคำถามทั่วไป', '#4F46E5', 1, ?)"
        )
        .bind(now)
        .run();
      catRow = { id: 'cat_general', name: 'สอบถามทั่วไป' };
    }
    categoryId = catRow.id;
  }

  const roomId = `room_${crypto.randomUUID()}`;
  const preview = (input.previewText || `แชตใหม่จาก LINE (${catRow.name})`).slice(0, 200);

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO rooms (
            id, customer_id, category_id, assigned_admin_id, status,
            channel_type, line_channel_id, line_reply_token, line_reply_token_expires_at, line_reply_token_used,
            line_mark_as_read_token,
            created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin
          ) VALUES (?, ?, ?, NULL, 'queued', 'line', ?, ?, ?, 0, ?, ?, NULL, NULL, ?, ?, 0)`
        )
        .bind(
          roomId,
          input.customerId,
          categoryId,
          input.lineChannelId,
          input.replyToken ?? null,
          input.replyTokenExpiresAt ?? null,
          input.markAsReadToken ?? null,
          now,
          now,
          preview
        ),
      db
        .prepare(
          `INSERT INTO messages (id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url, channel_type, created_at)
           VALUES (?, ?, ?, 'system', NULL, 'ระบบ', ?, NULL, 'line', ?)`
        )
        .bind(
          `msg_${crypto.randomUUID()}`,
          roomId,
          input.customerId,
          `เริ่มแชตใหม่จาก LINE OA ในหมวด "${catRow.name}" — กำลังรอเจ้าหน้าที่รับแชต`,
          now
        ),
    ]);
  } catch (err) {
    // Handle concurrent webhook race on UNIQUE open LINE room index (idx_rooms_line_open_unique)
    if (String(err instanceof Error ? err.message : err).includes('UNIQUE')) {
      const racedRoom = await db
        .prepare(
          "SELECT id FROM rooms WHERE customer_id = ? AND channel_type = 'line' AND line_channel_id = ? AND status IN ('queued', 'active') ORDER BY created_at DESC LIMIT 1"
        )
        .bind(input.customerId, input.lineChannelId)
        .first<{ id: string }>();
      if (racedRoom) {
        if (input.replyToken && input.replyTokenExpiresAt) {
          await db
            .prepare(
              'UPDATE rooms SET line_reply_token = ?, line_reply_token_expires_at = ?, line_reply_token_used = 0, line_mark_as_read_token = COALESCE(?, line_mark_as_read_token) WHERE id = ?'
            )
            .bind(input.replyToken, input.replyTokenExpiresAt, input.markAsReadToken ?? null, racedRoom.id)
            .run();
        }
        return {
          roomId: racedRoom.id,
          isNewRoom: false,
          isOpenBusinessHours,
          offlineMessage: siteSettings.businessHours.offlineMessage.trim(),
        };
      }
    }
    throw err;
  }

  return {
    roomId,
    isNewRoom: true,
    isOpenBusinessHours,
    offlineMessage: siteSettings.businessHours.offlineMessage.trim(),
  };
}

export async function claimRoomReplyToken(
  db: D1Database,
  roomId: string,
  now = Date.now()
): Promise<string | null> {
  const row = await db
    .prepare(
      `UPDATE rooms
       SET line_reply_token_used = 1
       WHERE id = ?
         AND line_reply_token IS NOT NULL
         AND line_reply_token != ''
         AND line_reply_token_used = 0
         AND line_reply_token_expires_at > ?
       RETURNING line_reply_token`
    )
    .bind(roomId, now)
    .first<{ line_reply_token: string }>();
  return row?.line_reply_token ?? null;
}

export async function updateMessageLineDelivery(
  db: D1Database,
  messageId: string,
  method: LineDeliveryMethod,
  error?: string | null,
  existingMessage?: ChatMessage
): Promise<ChatMessage | null> {
  const cleanError = error ? error.slice(0, 500) : null;
  await db
    .prepare('UPDATE messages SET line_delivery_method = ?, line_delivery_error = ? WHERE id = ?')
    .bind(method, cleanError, messageId)
    .run();
  if (existingMessage) {
    return {
      ...existingMessage,
      lineDeliveryMethod: method,
      lineDeliveryError: cleanError,
    };
  }
  return getMessageById(db, messageId);
}

export async function updateMessageMediaInDb(
  db: D1Database,
  messageId: string,
  patch: {
    content?: string;
    imageUrl?: string | null;
    attachmentUrl?: string | null;
    attachmentName?: string | null;
    attachmentMime?: string | null;
    attachmentSize?: number | null;
  },
  existingMessage?: ChatMessage
): Promise<ChatMessage | null> {
  const nextContent = patch.content !== undefined ? patch.content.slice(0, MAX_MESSAGE_CONTENT_LENGTH) : (existingMessage?.content ?? '');
  const nextImageUrl = patch.imageUrl !== undefined ? patch.imageUrl : (existingMessage?.imageUrl ?? null);
  const nextAttUrl = patch.attachmentUrl !== undefined ? patch.attachmentUrl : (existingMessage?.attachmentUrl ?? null);
  const nextAttName = patch.attachmentName !== undefined ? patch.attachmentName : (existingMessage?.attachmentName ?? null);
  const nextAttMime = patch.attachmentMime !== undefined ? patch.attachmentMime : (existingMessage?.attachmentMime ?? null);
  const nextAttSize = patch.attachmentSize !== undefined ? patch.attachmentSize : (existingMessage?.attachmentSize ?? null);

  await db
    .prepare(
      `UPDATE messages
       SET content = ?, image_url = ?, attachment_url = ?, attachment_name = ?, attachment_mime = ?, attachment_size = ?
       WHERE id = ?`
    )
    .bind(nextContent, nextImageUrl, nextAttUrl, nextAttName, nextAttMime, nextAttSize, messageId)
    .run();

  if (existingMessage) {
    return {
      ...existingMessage,
      content: nextContent,
      imageUrl: nextImageUrl,
      attachmentUrl: nextAttUrl,
      attachmentName: nextAttName,
      attachmentMime: nextAttMime,
      attachmentSize: nextAttSize,
    };
  }
  return getMessageById(db, messageId);
}

export async function getMessageById(db: D1Database, messageId: string): Promise<ChatMessage | null> {
  const row = await db
    .prepare(
      `SELECT m.*, c.name AS room_category_name, r.created_at AS room_created_at
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       LEFT JOIN categories c ON c.id = r.category_id
       WHERE m.id = ?`
    )
    .bind(messageId)
    .first<Record<string, unknown>>();
  return row ? mapMessage(row) : null;
}

export async function incrementLineBroadcastProgress(
  db: D1Database,
  broadcastId: string,
  sentDelta: number,
  completedChunkDelta: number,
  failedChunkDelta: number,
  errorMessage?: string
): Promise<{
  sentRecipients: number;
  completedChunks: number;
  failedChunks: number;
  totalChunks: number;
  estimatedRecipients: number;
  status: LineBroadcastStatus;
} | null> {
  const row = await db
    .prepare(
      `UPDATE line_broadcasts
       SET sent_recipients = sent_recipients + ?,
           completed_chunks = completed_chunks + ?,
           failed_chunks = failed_chunks + ?,
           error_message = CASE WHEN ? != '' THEN ? ELSE error_message END
       WHERE id = ?
       RETURNING sent_recipients, completed_chunks, failed_chunks, total_chunks, estimated_recipients, status`
    )
    .bind(
      sentDelta,
      completedChunkDelta,
      failedChunkDelta,
      errorMessage || '',
      (errorMessage || '').slice(0, 500),
      broadcastId
    )
    .first<{
      sent_recipients: number;
      completed_chunks: number;
      failed_chunks: number;
      total_chunks: number;
      estimated_recipients: number;
      status: string;
    }>();
  if (!row) return null;
  return {
    sentRecipients: Number(row.sent_recipients ?? 0),
    completedChunks: Number(row.completed_chunks ?? 0),
    failedChunks: Number(row.failed_chunks ?? 0),
    totalChunks: Number(row.total_chunks ?? 0),
    estimatedRecipients: Number(row.estimated_recipients ?? 0),
    status: (row.status as LineBroadcastStatus) || 'sending',
  };
}

export async function listMulticastRecipientUserIds(
  db: D1Database,
  lineChannelId: string,
  tagIds: string[]
): Promise<string[]> {
  const cleanTags = Array.from(new Set(tagIds.map((t) => t.trim()).filter(Boolean)));
  if (cleanTags.length === 0) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT line_user_id
         FROM customers
         WHERE channel_type = 'line'
           AND line_channel_id = ?
           AND line_user_id IS NOT NULL
           AND line_user_id != ''
           AND line_follow_status != 'unfollowed'`
      )
      .bind(lineChannelId)
      .all<{ line_user_id: string }>();
    return results.map((r) => r.line_user_id);
  }

  const userIdSet = new Set<string>();
  for (const tagChunk of chunkIds(cleanTags, 50)) {
    const ph = tagChunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT DISTINCT c.line_user_id
         FROM customers c
         JOIN customer_tags ct ON ct.customer_id = c.id
         WHERE c.channel_type = 'line'
           AND c.line_channel_id = ?
           AND c.line_user_id IS NOT NULL
           AND c.line_user_id != ''
           AND c.line_follow_status != 'unfollowed'
           AND ct.tag_id IN (${ph})`
      )
      .bind(lineChannelId, ...tagChunk)
      .all<{ line_user_id: string }>();
    for (const r of results) {
      userIdSet.add(r.line_user_id);
    }
  }
  return Array.from(userIdSet);
}

export async function listLineChannelTestRecipients(
  db: D1Database,
  lineChannelId: string,
  q = '',
  limit = 30
): Promise<Array<{ id: string; fullName: string; lineDisplayName: string; lineUserId: string; avatarUrl: string | null }>> {
  const cleanQ = q.trim().toLowerCase().slice(0, 100);
  const whereExtra = cleanQ
    ? "AND (INSTR(LOWER(TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, ''))), ?) > 0 OR INSTR(LOWER(COALESCE(line_display_name, '')), ?) > 0 OR INSTR(LOWER(COALESCE(phone, '')), ?) > 0)"
    : '';
  const binds: unknown[] = cleanQ ? [lineChannelId, cleanQ, cleanQ, cleanQ, limit] : [lineChannelId, limit];
  const { results } = await db
    .prepare(
      `SELECT id, first_name, last_name, line_display_name, line_user_id, avatar_url
       FROM customers
       WHERE channel_type = 'line'
         AND line_channel_id = ?
         AND line_user_id IS NOT NULL
         AND line_user_id != ''
         AND line_follow_status != 'unfollowed'
         ${whereExtra}
       ORDER BY last_seen_at DESC
       LIMIT ?`
    )
    .bind(...binds)
    .all<Record<string, unknown>>();
  return results.map((r) => {
    const fn = String(r.first_name ?? '');
    const ln = String(r.last_name ?? '');
    const ld = String(r.line_display_name ?? '');
    return {
      id: String(r.id),
      fullName: `${fn} ${ln}`.trim() || ld || 'ลูกค้า LINE',
      lineDisplayName: ld,
      lineUserId: String(r.line_user_id),
      avatarUrl: sanitizeImageUrl(typeof r.avatar_url === 'string' ? r.avatar_url : null),
    };
  });
}

export async function createLineBroadcastRecord(
  db: D1Database,
  input: {
    lineChannelId: string;
    mode: LineBroadcastMode;
    targetTagIds: string[];
    messages: LineBroadcastBlock[];
    estimatedRecipients: number;
    totalChunks?: number;
    retryKey: string;
    createdByAdminId: string;
  }
): Promise<string> {
  const id = `lbc_${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO line_broadcasts (
        id, line_channel_id, mode, target_tag_ids_json, messages_json,
        estimated_recipients, sent_recipients, failed_chunks, total_chunks, completed_chunks,
        status, retry_key, error_message, created_by_admin_id, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 0, 'sending', ?, '', ?, ?, NULL)`
    )
    .bind(
      id,
      input.lineChannelId,
      input.mode,
      JSON.stringify(input.targetTagIds),
      JSON.stringify(input.messages),
      input.estimatedRecipients,
      Math.max(0, Math.round(input.totalChunks ?? 0)),
      input.retryKey,
      input.createdByAdminId,
      now
    )
    .run();
  return id;
}

export async function updateLineBroadcastRecord(
  db: D1Database,
  id: string,
  patch: {
    sentRecipients: number;
    failedChunks: number;
    status: LineBroadcastStatus;
    errorMessage?: string;
    completedAt?: number | null;
    onlyIfSending?: boolean;
  }
): Promise<void> {
  const sendingGuard = patch.onlyIfSending ? " AND status = 'sending'" : '';
  await db
    .prepare(
      `UPDATE line_broadcasts
       SET sent_recipients = ?,
           failed_chunks = ?,
           status = ?,
           error_message = CASE WHEN ? != '' THEN ? ELSE error_message END,
           completed_at = ?
       WHERE id = ?${sendingGuard}`
    )
    .bind(
      patch.sentRecipients,
      patch.failedChunks,
      patch.status,
      (patch.errorMessage || '').slice(0, 500),
      (patch.errorMessage || '').slice(0, 500),
      patch.completedAt ?? Date.now(),
      id
    )
    .run();
}

export async function cleanupStuckLineBroadcasts(db: D1Database, maxAgeMs = 3_600_000): Promise<number> {
  const now = Date.now();
  const cutoff = now - maxAgeMs;
  const res = await db
    .prepare(
      `UPDATE line_broadcasts
       SET status = CASE WHEN sent_recipients > 0 THEN 'partial_failed' ELSE 'failed' END,
           completed_at = ?,
           error_message = CASE WHEN error_message = '' THEN 'ส่งข้อความหมดเวลาในคิว (Timeout)' ELSE error_message END
       WHERE status = 'sending' AND created_at < ?`
    )
    .bind(now, cutoff)
    .run();
  return res.meta?.changes ?? 0;
}

export async function listLineBroadcasts(
  db: D1Queryable,
  lineChannelId?: string,
  limit = 40
): Promise<LineBroadcastRecord[]> {
  const hasFilter = Boolean(lineChannelId && lineChannelId !== 'all');
  const stmt = hasFilter
    ? db
        .prepare(
          `SELECT b.*,
             ch.name AS ch_name, ch.bot_display_name AS ch_bot_name, ch.badge_color AS ch_color,
             a.display_name AS admin_display_name, a.name AS admin_name
           FROM line_broadcasts b
           LEFT JOIN line_channels ch ON ch.id = b.line_channel_id
           LEFT JOIN admins a ON a.id = b.created_by_admin_id
           WHERE b.line_channel_id = ?
           ORDER BY b.created_at DESC
           LIMIT ?`
        )
        .bind(lineChannelId!, Math.max(1, Math.min(100, limit)))
    : db
        .prepare(
          `SELECT b.*,
             ch.name AS ch_name, ch.bot_display_name AS ch_bot_name, ch.badge_color AS ch_color,
             a.display_name AS admin_display_name, a.name AS admin_name
           FROM line_broadcasts b
           LEFT JOIN line_channels ch ON ch.id = b.line_channel_id
           LEFT JOIN admins a ON a.id = b.created_by_admin_id
           ORDER BY b.created_at DESC
           LIMIT ?`
        )
        .bind(Math.max(1, Math.min(100, limit)));

  const { results } = await stmt.all<Record<string, unknown>>();
  return results.map((r) => {
    let targetTagIds: string[] = [];
    let messages: LineBroadcastBlock[] = [];
    try {
      const parsedTags = JSON.parse(String(r.target_tag_ids_json || '[]'));
      if (Array.isArray(parsedTags)) targetTagIds = parsedTags.map(String);
    } catch {
      targetTagIds = [];
    }
    try {
      const parsedMsgs = JSON.parse(String(r.messages_json || '[]'));
      if (Array.isArray(parsedMsgs)) messages = parsedMsgs as LineBroadcastBlock[];
    } catch {
      messages = [];
    }
    const chLabel = String(r.ch_name ?? '').trim() || String(r.ch_bot_name ?? '').trim() || 'LINE OA';
    const rawColor = String(r.ch_color ?? '');
    const chColor = HEX_COLOR_RE.test(rawColor) ? rawColor.toUpperCase() : '#058B3E';
    return {
      id: String(r.id),
      lineChannelId: String(r.line_channel_id),
      lineChannelName: chLabel,
      lineChannelColor: chColor,
      mode: r.mode === 'multicast' ? 'multicast' : 'broadcast',
      targetTagIds,
      messages,
      estimatedRecipients: Number(r.estimated_recipients ?? 0),
      sentRecipients: Number(r.sent_recipients ?? 0),
      failedChunks: Number(r.failed_chunks ?? 0),
      totalChunks: Number(r.total_chunks ?? 0),
      completedChunks: Number(r.completed_chunks ?? 0),
      status: (r.status as LineBroadcastStatus) || 'completed',
      errorMessage: String(r.error_message ?? ''),
      createdByAdminId: String(r.created_by_admin_id ?? ''),
      createdByAdminName: String(r.admin_display_name || r.admin_name || 'แอดมิน'),
      createdAt: Number(r.created_at ?? 0),
      completedAt: typeof r.completed_at === 'number' ? r.completed_at : null,
    };
  });
}
