import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  CUSTOMER_EXPORT_COLUMNS,
  type Admin,
  type AdminPermissions,
  type AnalyticsDateRange,
  type CustomerDirectoryItem,
  type CustomerExportField,
} from './src/shared/types.ts';
import { getCustomerVisibleAdminName, hasPermission, neutralizeSpreadsheetCell } from './server/auth.ts';
import {
  acceptRoom,
  canAdminAccessRoom,
  changeOwnPassword,
  createAdmin,
  createCannedResponse,
  createCategory,
  createFaq,
  createTag,
  deleteAdmin,
  deleteCannedResponse,
  deleteCategory,
  deleteFaq,
  deleteTag,
  getAdminBySessionToken,
  getAnalyticsSummary,
  getAuthStatus,
  getCustomerDetailHistory,
  getCustomerFullMessages,
  getCustomerPastRooms,
  getMutedRoomIds,
  getPinnedRoomIds,
  getRoomById,
  getRoomHandoffLogs,
  getSiteSettings,
  handoffRoom,
  listAdmins,
  listCannedResponses,
  listCategories,
  listCustomerDirectory,
  listFaqs,
  listRooms,
  listTags,
  loginAdmin,
  markRoomRead,
  reorderFaqs,
  resolveRoom,
  revokeSession,
  sanitizeRoomForCustomer,
  saveMessage,
  setCustomerTags,
  startOrResumeWidgetSession,
  submitRoomCsat,
  toggleRoomMute,
  toggleRoomPin,
  updateAdmin,
  updateCannedResponse,
  updateCategory,
  updateFaq,
  updateOwnProfile,
  updateSiteSettings,
} from './server/db.ts';
import { RealtimeHub } from './server/realtime.ts';
import { buildWidgetScript } from './server/widgetBundle.ts';

function resolvePort(): number {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const parsed = Number(process.argv[idx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (process.env.NODE_ENV === 'production' && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  return Number(process.env.DEFAULT_APP_PORT) || 3000;
}

const PORT = resolvePort();
const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const IMAGE_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const ALLOWED_MIME: Record<string, string> = {
  ...IMAGE_MIME,
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/zip': '.zip',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/wav': '.wav',
  'audio/aac': '.aac',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

function normalizeMime(raw: string): string {
  return (raw || '').split(';')[0].trim().toLowerCase();
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = ALLOWED_MIME[normalizeMime(file.mimetype)] || '.bin';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const baseMime = normalizeMime(file.mimetype);
    if (ALLOWED_MIME[baseMime]) cb(null, true);
    else cb(new Error('อนุญาตเฉพาะรูปภาพ เอกสาร PDF/Word/Excel/ZIP ไฟล์เสียง หรือวิดีโอ MP4/WebM (สูงสุด 10MB)'));
  },
});

interface AuthedRequest extends express.Request {
  admin?: Admin;
  authToken?: string;
}

const SESSION_COOKIE_NAME = 'ed_session';
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;

function isHttpsRequest(req: express.Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(req.secure || xfProto === 'https');
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const encoded = encodeURIComponent(token);
  const parts = [`${SESSION_COOKIE_NAME}=${encoded}`, 'Path=/', 'HttpOnly', `Max-Age=${SESSION_MAX_AGE_SEC}`];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractCookieToken(req: express.Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === SESSION_COOKIE_NAME) {
      try {
        const val = decodeURIComponent(part.slice(idx + 1).trim());
        return val || null;
      } catch {
        return part.slice(idx + 1).trim() || null;
      }
    }
  }
  return null;
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim() || null;
  }
  return null;
}

function isSameOriginOrCustomHeader(req: express.Request): boolean {
  if (req.headers['x-requested-with']) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

const requireAuth: express.RequestHandler = (req: AuthedRequest, res, next) => {
  const bearer = extractBearerToken(req);
  const cookie = bearer ? null : extractCookieToken(req);
  const token = bearer || cookie;
  if (!token) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
    return;
  }
  // CSRF check for cookie-only mutating requests
  const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
  if (!bearer && cookie && isMutating && !isSameOriginOrCustomHeader(req)) {
    res.status(403).json({ error: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา' });
    return;
  }
  const admin = getAdminBySessionToken(token);
  if (!admin) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
    return;
  }
  req.admin = admin;
  req.authToken = token;
  next();
};

const requireSuperadmin: express.RequestHandler = (req: AuthedRequest, res, next) => {
  if (!req.admin || req.admin.accountRole !== 'superadmin') {
    res.status(403).json({ error: 'เฉพาะ Superadmin เท่านั้นที่ดำเนินการนี้ได้' });
    return;
  }
  next();
};

function requirePermission(perm: keyof AdminPermissions): express.RequestHandler {
  return (req: AuthedRequest, res, next) => {
    if (!req.admin || !hasPermission(req.admin, perm)) {
      res.status(403).json({ error: 'บัญชีของคุณไม่ได้รับสิทธิ์สำหรับฟังก์ชันนี้' });
      return;
    }
    next();
  };
}

function formatDateForExport(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString('th-TH', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const safe = neutralizeSpreadsheetCell(val);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const hub = new RealtimeHub(httpServer);

  const widgetCors: express.RequestHandler = (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  // --- Public Widget & Demo Endpoints ---
  app.get('/widget.js', widgetCors, (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(buildWidgetScript());
  });

  app.get('/uploads/:filename', widgetCors, (req, res) => {
    const filename = path.basename(req.params.filename || '');
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'ไม่พบไฟล์ที่ร้องขอ' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const ext = path.extname(filename).toLowerCase();
    const inlineSafe = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.webm', '.mp4', '.pdf']);
    if (!inlineSafe.has(ext)) {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    res.sendFile(resolved);
  });

  app.options('/api/uploads', widgetCors);
  app.options('/api/widget/session', widgetCors);
  app.options('/api/widget/rooms/:id/csat', widgetCors);
  app.options('/api/categories', widgetCors);
  app.options('/api/settings/public', widgetCors);
  app.options('/api/faqs/public', widgetCors);

  app.post('/api/uploads', widgetCors, (req, res) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || 'อัปโหลดไฟล์ไม่สำเร็จ (ขนาดไม่เกิน 10MB)' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'ไม่พบไฟล์ที่อัปโหลด' });
        return;
      }
      const baseMime = normalizeMime(req.file.mimetype);
      let originalName = req.file.originalname || req.file.filename;
      try {
        const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
        if (!decoded.includes('\uFFFD')) originalName = decoded;
      } catch {
        // keep original
      }
      res.json({
        url: `/uploads/${req.file.filename}`,
        size: req.file.size,
        mimeType: baseMime,
        originalName: originalName.slice(0, 180),
        isImage: Boolean(IMAGE_MIME[baseMime]),
      });
    });
  });

  app.post('/api/widget/session', widgetCors, (req, res) => {
    const { firstName, lastName, phone, categoryId, forceNewRoom } = req.body || {};
    if (
      typeof firstName !== 'string' ||
      !firstName.trim() ||
      typeof lastName !== 'string' ||
      !lastName.trim() ||
      typeof phone !== 'string' ||
      !phone.trim()
    ) {
      res.status(400).json({ error: 'กรุณากรอกชื่อ นามสกุล และเบอร์โทรศัพท์ให้ครบถ้วน' });
      return;
    }
    const { session, isNewRoom } = startOrResumeWidgetSession({
      firstName,
      lastName,
      phone,
      categoryId: typeof categoryId === 'string' ? categoryId : 'cat_general',
      forceNewRoom: Boolean(forceNewRoom),
    });
    if (isNewRoom) {
      hub.notifyQueueUpdated(session.room.id);
    }
    res.json(session);
  });

  app.post('/api/widget/rooms/:id/csat', widgetCors, (req, res) => {
    const { customerId, rating, comment = '' } = req.body || {};
    if (typeof customerId !== 'string' || !customerId.trim()) {
      res.status(400).json({ error: 'ไม่พบข้อมูลลูกค้าสำหรับยืนยันการให้คะแนน' });
      return;
    }
    const result = submitRoomCsat({
      roomId: req.params.id,
      customerId: customerId.trim(),
      rating: Number(rating),
      comment: typeof comment === 'string' ? comment : '',
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyCsatSubmitted(result.room, Number(rating), typeof comment === 'string' ? comment.trim() : '');
    res.json({
      ok: true,
      rating: result.room.csatRating,
      comment: result.room.csatComment,
      room: sanitizeRoomForCustomer(result.room),
    });
  });

  // Public read-only categories & branding settings for Widget and Login screen
  app.get('/api/categories', widgetCors, (_req, res) => {
    res.json(listCategories());
  });

  app.get('/api/settings/public', widgetCors, (_req, res) => {
    res.json(getSiteSettings());
  });

  app.get('/api/faqs/public', widgetCors, (_req, res) => {
    res.json(listFaqs(true));
  });

  // Superadmin-only Site Branding, Business Hours, SLA, Auto-Assign & Multi-Image Auto Welcome update
  app.patch('/api/settings/site', requireAuth, requireSuperadmin, (req, res) => {
    const {
      siteName,
      logoUrl,
      primaryColor,
      secondaryColor,
      welcomeEnabled,
      welcomeMessage,
      welcomeImageUrl,
      welcomeImages,
      businessHours,
      slaWarningMinutes,
      slaBreachMinutes,
      autoAssignEnabled,
    } = req.body || {};

    const result = updateSiteSettings({
      siteName: typeof siteName === 'string' ? siteName : undefined,
      logoUrl: logoUrl === null || typeof logoUrl === 'string' ? logoUrl : undefined,
      primaryColor: typeof primaryColor === 'string' ? primaryColor : undefined,
      secondaryColor: typeof secondaryColor === 'string' ? secondaryColor : undefined,
      welcomeEnabled: typeof welcomeEnabled === 'boolean' ? welcomeEnabled : undefined,
      welcomeMessage: typeof welcomeMessage === 'string' ? welcomeMessage : undefined,
      welcomeImageUrl: welcomeImageUrl === null || typeof welcomeImageUrl === 'string' ? welcomeImageUrl : undefined,
      welcomeImages: Array.isArray(welcomeImages)
        ? welcomeImages.filter((u): u is string => typeof u === 'string')
        : undefined,
      businessHours: businessHours && typeof businessHours === 'object' ? businessHours : undefined,
      slaWarningMinutes: typeof slaWarningMinutes === 'number' ? slaWarningMinutes : undefined,
      slaBreachMinutes: typeof slaBreachMinutes === 'number' ? slaBreachMinutes : undefined,
      autoAssignEnabled: typeof autoAssignEnabled === 'boolean' ? autoAssignEnabled : undefined,
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    hub.notifySettingsUpdated();
    res.json(result.siteSettings);
  });

  // --- Authentication Routes (Username & Password + HttpOnly Cookie Persistence) ---
  app.get('/api/auth/status', (_req, res) => {
    res.json(getAuthStatus());
  });

  app.post('/api/auth/login', (req, res) => {
    const { username = '', password = '' } = req.body || {};
    const result = loginAdmin(String(username), String(password));
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    setSessionCookie(req, res, result.token);
    res.json({ token: result.token, admin: result.admin });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ admin: req.admin, token: req.authToken });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthedRequest, res) => {
    const { displayName, status, name } = req.body || {};
    const updated = updateOwnProfile(req.admin!.id, {
      displayName: typeof displayName === 'string' ? displayName : undefined,
      status: status === 'online' || status === 'busy' || status === 'offline' ? status : undefined,
      name: typeof name === 'string' ? name : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'ไม่พบข้อมูลบัญชี' });
      return;
    }
    hub.notifyAdminsUpdated();
    res.json({ admin: updated });
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
    const { currentPassword = '', newPassword = '' } = req.body || {};
    const result = changeOwnPassword(req.admin!.id, String(currentPassword), String(newPassword));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    setSessionCookie(req, res, result.token);
    res.json({ token: result.token, admin: result.admin });
  });

  app.post('/api/auth/logout', (req: AuthedRequest, res) => {
    const token = extractBearerToken(req) || extractCookieToken(req);
    if (token) revokeSession(token);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // --- Categories Management (requires canManageCategories or Superadmin) ---
  app.post('/api/categories', requireAuth, requirePermission('canManageCategories'), (req, res) => {
    const { name, description = '', color = '#4F46E5' } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'กรุณาระบุชื่อหมวดหมู่' });
      return;
    }
    const created = createCategory({ name, description: String(description), color: String(color) });
    hub.notifyCategoriesUpdated();
    res.status(201).json(created);
  });

  app.patch('/api/categories/:id', requireAuth, requirePermission('canManageCategories'), (req, res) => {
    const updated = updateCategory(req.params.id, req.body || {});
    if (!updated) {
      res.status(404).json({ error: 'ไม่พบหมวดหมู่' });
      return;
    }
    hub.notifyCategoriesUpdated();
    res.json(updated);
  });

  app.delete('/api/categories/:id', requireAuth, requirePermission('canManageCategories'), (req, res) => {
    const result = deleteCategory(req.params.id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyCategoriesUpdated();
    res.json({ ok: true });
  });

  // --- Admins & RBAC Management (read for authed team, write for Superadmin only) ---
  app.get('/api/admins', requireAuth, (_req, res) => {
    res.json(listAdmins());
  });

  app.post('/api/admins', requireAuth, requireSuperadmin, (req, res) => {
    const {
      username = '',
      name = '',
      displayName = '',
      role = 'เจ้าหน้าที่ซัพพอร์ต',
      accountRole = 'admin',
      password = '',
      status = 'online',
      categoryIds = [],
      permissions = {},
      avatarColor = '#4F46E5',
    } = req.body || {};
    if (!String(username).trim() || !String(name).trim()) {
      res.status(400).json({ error: 'กรุณาระบุชื่อและชื่อผู้ใช้ (Username)' });
      return;
    }
    const result = createAdmin({
      username: String(username),
      name: String(name),
      displayName: String(displayName),
      role: String(role),
      accountRole: accountRole === 'superadmin' ? 'superadmin' : 'admin',
      password: String(password),
      status,
      categoryIds: Array.isArray(categoryIds) ? categoryIds : [],
      permissions,
      avatarColor: String(avatarColor),
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyAdminsUpdated();
    res.status(201).json(result.admin);
  });

  app.patch('/api/admins/:id', requireAuth, requireSuperadmin, (req, res) => {
    const result = updateAdmin(req.params.id, req.body || {});
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyAdminsUpdated();
    res.json(result.admin);
  });

  app.delete('/api/admins/:id', requireAuth, requireSuperadmin, (req: AuthedRequest, res) => {
    if (req.params.id === req.admin!.id) {
      res.status(400).json({ error: 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้' });
      return;
    }
    const result = deleteAdmin(req.params.id);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyAdminsUpdated();
    res.json({ ok: true });
  });

  // --- Tags & Customer Tags ---
  app.get('/api/tags', requireAuth, (_req, res) => {
    res.json(listTags());
  });

  app.post('/api/tags', requireAuth, requirePermission('canManageTags'), (req, res) => {
    const { name = '', color = '#4F46E5' } = req.body || {};
    if (!String(name).trim()) {
      res.status(400).json({ error: 'กรุณาระบุชื่อแท็ก' });
      return;
    }
    const tag = createTag({ name: String(name), color: String(color) });
    hub.notifyTagsUpdated();
    res.status(201).json(tag);
  });

  app.delete('/api/tags/:id', requireAuth, requirePermission('canManageTags'), (req, res) => {
    deleteTag(req.params.id);
    hub.notifyTagsUpdated();
    res.json({ ok: true });
  });

  app.put('/api/customers/:id/tags', requireAuth, requirePermission('canManageTags'), (req, res) => {
    const { tagIds = [] } = req.body || {};
    const tags = setCustomerTags(req.params.id, Array.isArray(tagIds) ? tagIds.map(String) : []);
    hub.notifyTagsUpdated();
    res.json({ tags });
  });

  // --- Customer Directory, Per-Customer History & CSV/Excel Export ---
  app.get('/api/customers', requireAuth, requirePermission('canViewCustomers'), (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const tagId = typeof req.query.tagId === 'string' ? req.query.tagId : 'all';
    const categoryId = typeof req.query.categoryId === 'string' ? req.query.categoryId : 'all';
    res.json(listCustomerDirectory({ q, tagId, categoryId }));
  });

  app.get('/api/customers/export', requireAuth, requirePermission('canExportCustomers'), async (req, res) => {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const tagId = typeof req.query.tagId === 'string' ? req.query.tagId : 'all';
    const categoryId = typeof req.query.categoryId === 'string' ? req.query.categoryId : 'all';

    const colMap = new Map(CUSTOMER_EXPORT_COLUMNS.map((col) => [col.key, col]));
    const rawFields = typeof req.query.fields === 'string' ? req.query.fields.trim() : '';
    let selectedCols = CUSTOMER_EXPORT_COLUMNS.filter((c) => c.defaultSelected);
    if (rawFields) {
      const seen = new Set<CustomerExportField>();
      const picked = [];
      for (const part of rawFields.split(',')) {
        const key = part.trim() as CustomerExportField;
        const col = colMap.get(key);
        if (col && !seen.has(col.key)) {
          seen.add(col.key);
          picked.push(col);
        }
      }
      if (picked.length === 0) {
        res.status(400).json({ error: 'กรุณาเลือกคอลัมน์อย่างน้อย 1 รายการก่อนส่งออก' });
        return;
      }
      selectedCols = picked;
    }

    const STATUS_THAI: Record<string, string> = {
      queued: 'รอรับแชต',
      active: 'กำลังดูแล',
      resolved: 'ปิดเคสแล้ว',
    };

    const getCellValue = (
      c: CustomerDirectoryItem,
      key: CustomerExportField,
      forExcel: boolean
    ): string | number => {
      switch (key) {
        case 'fullName': {
          const val = c.fullName || `${c.firstName} ${c.lastName}`.trim();
          return forExcel ? neutralizeSpreadsheetCell(val) : val;
        }
        case 'phone':
          return forExcel ? neutralizeSpreadsheetCell(c.phone) : c.phone;
        case 'tags': {
          const val = c.tags.map((t) => t.name).join(forExcel ? ', ' : ' / ');
          return forExcel ? neutralizeSpreadsheetCell(val) : val;
        }
        case 'lastCategoryName':
          return forExcel ? neutralizeSpreadsheetCell(c.lastCategoryName) : c.lastCategoryName;
        case 'lastRoomStatus': {
          const label = c.lastRoomStatus ? STATUS_THAI[c.lastRoomStatus] || c.lastRoomStatus : '-';
          return label;
        }
        case 'totalRooms':
          return c.totalRooms;
        case 'totalMessages':
          return c.totalMessages;
        case 'createdAt':
          return formatDateForExport(c.createdAt);
        case 'lastSeenAt':
          return formatDateForExport(c.lastSeenAt);
        case 'id':
          return forExcel ? neutralizeSpreadsheetCell(c.id) : c.id;
      }
    };

    const rows = listCustomerDirectory({ q, tagId, categoryId });
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const headers = selectedCols.map((col) => col.label);
      const lines = [headers.map(escapeCsvCell).join(',')];
      for (const c of rows) {
        lines.push(
          selectedCols
            .map((col) => getCellValue(c, col.key, false))
            .map(escapeCsvCell)
            .join(',')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="zzchat-customers-${stamp}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    // Excel (.xlsx) export using ExcelJS (lazy-loaded to keep server startup fast)
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ZZChat';
    const sheet = workbook.addWorksheet('รายชื่อลูกค้า');

    sheet.columns = selectedCols.map((col) => ({
      header: col.label,
      key: col.key,
      width: col.excelWidth,
    }));

    sheet.getRow(1).font = { bold: true };
    if (selectedCols.some((col) => col.key === 'phone')) {
      sheet.getColumn('phone').numFmt = '@'; // Keep leading zeros intact
    }

    for (const c of rows) {
      const rowObj: Record<string, string | number> = {};
      for (const col of selectedCols) {
        rowObj[col.key] = getCellValue(c, col.key, true);
      }
      sheet.addRow(rowObj);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="zzchat-customers-${stamp}.xlsx"`);
    res.send(Buffer.from(buffer));
  });

  app.get('/api/customers/:id/history', requireAuth, requirePermission('canViewCustomers'), (req, res) => {
    const detail = getCustomerDetailHistory(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'ไม่พบข้อมูลลูกค้า' });
      return;
    }
    res.json(detail);
  });

  // --- Canned Responses (Rich with optional image attachment) ---
  app.get('/api/canned-responses', requireAuth, (_req, res) => {
    res.json(listCannedResponses());
  });

  app.post('/api/canned-responses', requireAuth, requirePermission('canManageCanned'), (req, res) => {
    const { shortcut, title, content, categoryId = null, imageUrl = null } = req.body || {};
    if (!shortcut?.trim() || !title?.trim() || (!content?.trim() && !imageUrl)) {
      res.status(400).json({ error: 'กรุณากรอกคีย์ลัด หัวข้อ และข้อความหรือรูปภาพให้ครบถ้วน' });
      return;
    }
    res.status(201).json(
      createCannedResponse({
        shortcut,
        title,
        content: String(content || ''),
        categoryId,
        imageUrl: typeof imageUrl === 'string' ? imageUrl : null,
      })
    );
  });

  app.patch('/api/canned-responses/:id', requireAuth, requirePermission('canManageCanned'), (req, res) => {
    const updated = updateCannedResponse(req.params.id, req.body || {});
    if (!updated) {
      res.status(404).json({ error: 'ไม่พบข้อความตอบกลับด่วน' });
      return;
    }
    res.json(updated);
  });

  app.delete('/api/canned-responses/:id', requireAuth, requirePermission('canManageCanned'), (req, res) => {
    deleteCannedResponse(req.params.id);
    res.json({ ok: true });
  });

  // --- FAQs (Admin & Superadmin shared management) ---
  app.get('/api/faqs', requireAuth, (_req, res) => {
    res.json(listFaqs(false));
  });

  app.post('/api/faqs', requireAuth, (req, res) => {
    const { question, answer = '', imageUrls = [], isActive = true } = req.body || {};
    const result = createFaq({
      question: typeof question === 'string' ? question : '',
      answer: typeof answer === 'string' ? answer : '',
      imageUrls: Array.isArray(imageUrls) ? imageUrls.filter((u): u is string => typeof u === 'string') : [],
      isActive: typeof isActive === 'boolean' ? isActive : true,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyFaqsUpdated();
    res.status(201).json(result.faq);
  });

  app.put('/api/faqs/reorder', requireAuth, (req, res) => {
    const { ids } = req.body || {};
    if (!Array.isArray(ids)) {
      res.status(400).json({ error: 'รูปแบบรายการจัดเรียงไม่ถูกต้อง' });
      return;
    }
    const faqs = reorderFaqs(ids.filter((id): id is string => typeof id === 'string'));
    hub.notifyFaqsUpdated();
    res.json(faqs);
  });

  app.patch('/api/faqs/:id', requireAuth, (req, res) => {
    const { question, answer, imageUrls, isActive, sortOrder } = req.body || {};
    const result = updateFaq(req.params.id, {
      question: typeof question === 'string' ? question : undefined,
      answer: typeof answer === 'string' ? answer : undefined,
      imageUrls: Array.isArray(imageUrls) ? imageUrls.filter((u): u is string => typeof u === 'string') : undefined,
      isActive: typeof isActive === 'boolean' ? isActive : undefined,
      sortOrder: typeof sortOrder === 'number' ? sortOrder : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    hub.notifyFaqsUpdated();
    res.json(result.faq);
  });

  app.delete('/api/faqs/:id', requireAuth, (req, res) => {
    const removed = deleteFaq(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'ไม่พบคำถามที่พบบ่อยที่ต้องการลบ' });
      return;
    }
    hub.notifyFaqsUpdated();
    res.json({ ok: true });
  });

  // --- Rooms & Pins ---
  app.get('/api/rooms', requireAuth, (req: AuthedRequest, res) => {
    res.json(listRooms('all', req.admin!));
  });

  app.get('/api/rooms/:id', requireAuth, (req: AuthedRequest, res) => {
    const room = getRoomById(req.params.id, req.admin!.id);
    if (!room) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    if (!canAdminAccessRoom(req.admin!, room)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทในหมวดหมู่นี้' });
      return;
    }
    res.json({
      room,
      messages: getCustomerFullMessages(room.customerId, true),
      pastRooms: getCustomerPastRooms(room.customerId),
      handoffLogs: getRoomHandoffLogs(room.id),
    });
  });

  app.post('/api/rooms/:id/pin', requireAuth, requirePermission('canManageTags'), (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' });
      return;
    }
    const result = toggleRoomPin(req.admin!.id, req.params.id);
    hub.notifyPinsUpdated(req.admin!.id);
    res.json(result);
  });

  app.get('/api/pins', requireAuth, (req: AuthedRequest, res) => {
    res.json({ pinnedRoomIds: getPinnedRoomIds(req.admin!.id) });
  });

  app.post('/api/rooms/:id/mute', requireAuth, (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' });
      return;
    }
    const result = toggleRoomMute(req.admin!.id, req.params.id);
    hub.notifyMutesUpdated(req.admin!.id);
    res.json(result);
  });

  app.get('/api/mutes', requireAuth, (req: AuthedRequest, res) => {
    res.json({ mutedRoomIds: getMutedRoomIds(req.admin!.id) });
  });

  // Fallback HTTP message endpoint for Customer Widget & Admin (when WS offline)
  app.post('/api/rooms/:id/messages', widgetCors, (req: AuthedRequest, res) => {
    const room = getRoomById(req.params.id);
    if (!room) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    const {
      senderType = 'customer',
      senderId = null,
      senderName = 'ลูกค้า',
      content = '',
      imageUrl = null,
      attachmentUrl = null,
      attachmentName = null,
      attachmentMime = null,
      attachmentSize = null,
      isInternal = false,
      mentionedAdminIds = [],
      clientMessageId,
    } = req.body || {};
    if (!String(content).trim() && !imageUrl && !attachmentUrl) {
      res.status(400).json({ error: 'กรุณาระบุข้อความ รูปภาพ หรือไฟล์แนบ' });
      return;
    }
    if (senderType === 'admin') {
      const bearer = extractBearerToken(req);
      const cookie = bearer ? null : extractCookieToken(req);
      const token = bearer || cookie;
      if (!bearer && cookie && !isSameOriginOrCustomHeader(req)) {
        res.status(403).json({ error: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา' });
        return;
      }
      const admin = getAdminBySessionToken(token);
      if (!admin) {
        res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
        return;
      }
      if (!canAdminAccessRoom(admin, room)) {
        res.status(403).json({ error: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชทนี้' });
        return;
      }
      const saved = saveMessage({
        id: clientMessageId,
        roomId: room.id,
        customerId: room.customerId,
        senderType: 'admin',
        senderId: admin.id,
        senderName: getCustomerVisibleAdminName(admin),
        content: String(content),
        imageUrl,
        attachmentUrl,
        attachmentName,
        attachmentMime,
        attachmentSize: typeof attachmentSize === 'number' ? attachmentSize : null,
        isInternal: Boolean(isInternal),
        mentionedAdminIds: Array.isArray(mentionedAdminIds) ? mentionedAdminIds : [],
      });
      hub.notifyMessageCreated(saved.message, saved.room);
      res.status(201).json(saved);
      return;
    }
    if (typeof senderId !== 'string' || senderId.trim() !== room.customerId) {
      res.status(403).json({ error: 'ไม่สามารถยืนยันตัวตนผู้ส่งข้อความได้' });
      return;
    }
    if (room.status === 'resolved') {
      res.status(400).json({ error: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่' });
      return;
    }
    const saved = saveMessage({
      id: clientMessageId,
      roomId: room.id,
      customerId: room.customerId,
      senderType: 'customer',
      senderId: room.customerId,
      senderName: room.customer?.fullName || String(senderName),
      content: String(content),
      imageUrl,
      attachmentUrl,
      attachmentName,
      attachmentMime,
      attachmentSize: typeof attachmentSize === 'number' ? attachmentSize : null,
      isInternal: false,
      mentionedAdminIds: [],
    });
    hub.notifyMessageCreated(saved.message, saved.room);
    res.status(201).json(saved);
  });

  app.post('/api/rooms/:id/accept', requireAuth, (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' });
      return;
    }
    const result = acceptRoom(req.params.id, req.admin!.id);
    if (!result) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    hub.notifyMessageCreated(result.systemMessage, result.room);
    hub.notifyQueueUpdated();
    res.json(result);
  });

  app.post('/api/rooms/:id/handoff', requireAuth, requirePermission('canTransferChat'), (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' });
      return;
    }
    const { toAdminId = null, toCategoryId = null, note = '' } = req.body || {};
    const result = handoffRoom({
      roomId: req.params.id,
      fromAdminId: req.admin!.id,
      toAdminId,
      toCategoryId,
      note: String(note),
    });
    if (!result) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    hub.notifyHandoff(result);
    res.json(result);
  });

  app.post('/api/rooms/:id/resolve', requireAuth, (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' });
      return;
    }
    const result = resolveRoom(req.params.id, req.admin!.id);
    if (!result) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    hub.notifyMessageCreated(result.systemMessage, result.room);
    hub.notifyQueueUpdated();
    res.json(result);
  });

  app.post('/api/rooms/:id/read', requireAuth, (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' });
      return;
    }
    const room = markRoomRead(req.params.id);
    if (!room) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    hub.notifyQueueUpdated();
    res.json(room);
  });

  // --- Analytics (Date Range Filtering & CSV/Excel Report Export) ---
  function parseAnalyticsDateParam(raw: unknown, boundary: 'start' | 'end'): number | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : null;
    }
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dateMatch) {
      const year = Number(dateMatch[1]);
      const month = Number(dateMatch[2]);
      const day = Number(dateMatch[3]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const dt =
          boundary === 'start'
            ? new Date(year, month - 1, day, 0, 0, 0, 0)
            : new Date(year, month - 1, day, 23, 59, 59, 999);
        if (Number.isFinite(dt.getTime())) return dt.getTime();
      }
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function parseAnalyticsQuery(req: express.Request): { range: AnalyticsDateRange; fromTs: number | null; toTs: number | null } {
    const rawRange = String(req.query.range || 'all');
    const range: AnalyticsDateRange =
      rawRange === 'today' || rawRange === '7d' || rawRange === '30d' || rawRange === 'custom' ? rawRange : 'all';
    const fromTs = parseAnalyticsDateParam(req.query.from, 'start');
    const toTs = parseAnalyticsDateParam(req.query.to, 'end');
    return {
      range,
      fromTs,
      toTs,
    };
  }

  app.get('/api/analytics', requireAuth, requirePermission('canViewAnalytics'), (req, res) => {
    res.json(getAnalyticsSummary(parseAnalyticsQuery(req)));
  });

  app.get('/api/analytics/export', requireAuth, requirePermission('canViewAnalytics'), async (req, res) => {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const summary = getAnalyticsSummary(parseAnalyticsQuery(req));
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const lines: string[] = [];
      lines.push(['รายงานสถิติซัพพอร์ต', summary.rangeLabel].map(escapeCsvCell).join(','));
      lines.push('');
      lines.push(['ตัวชี้วัดภาพรวม', 'ค่า'].map(escapeCsvCell).join(','));
      lines.push(['เวลารอรับแชตเฉลี่ย (วินาที)', summary.avgWaitSeconds].map(escapeCsvCell).join(','));
      lines.push(['ห้องแชททั้งหมด', summary.totalRooms].map(escapeCsvCell).join(','));
      lines.push(['กำลังสนทนา', summary.activeCount].map(escapeCsvCell).join(','));
      lines.push(['รอรับแชต', summary.queuedCount].map(escapeCsvCell).join(','));
      lines.push(['ปิดเคสแล้ว', summary.resolvedCount].map(escapeCsvCell).join(','));
      lines.push(['คะแนนความพึงพอใจเฉลี่ย', summary.avgCsat ?? '-'].map(escapeCsvCell).join(','));
      lines.push(['จำนวนผู้ประเมินความพึงพอใจ', summary.csatCount].map(escapeCsvCell).join(','));
      lines.push(['อัตราตอบกลับทันเวลา (%)', `${summary.slaComplianceRate}%`].map(escapeCsvCell).join(','));
      lines.push(['จำนวนเคสที่ตอบช้ากว่ากำหนด', summary.slaBreachCount].map(escapeCsvCell).join(','));
      lines.push('');
      lines.push(['รายละเอียดรายหมวดหมู่'].map(escapeCsvCell).join(','));
      lines.push(['หมวดหมู่', 'ทั้งหมด', 'รอคิว', 'กำลังคุย', 'ปิดแล้ว', 'รอเฉลี่ย (วินาที)', 'คะแนนความพึงพอใจเฉลี่ย'].map(escapeCsvCell).join(','));
      for (const c of summary.categoryBreakdown) {
        lines.push([c.categoryName, c.total, c.queued, c.active, c.resolved, c.avgWaitSeconds, c.avgCsat ?? '-'].map(escapeCsvCell).join(','));
      }
      lines.push('');
      lines.push(['ผลงานเจ้าหน้าที่ซัพพอร์ต'].map(escapeCsvCell).join(','));
      lines.push(['ชื่อ', 'นามแฝง', 'ตำแหน่ง', 'กำลังดูแล', 'ปิดเคสแล้ว', 'รอเฉลี่ย (วินาที)', 'คะแนนความพึงพอใจเฉลี่ย', 'จำนวนรีวิว'].map(escapeCsvCell).join(','));
      for (const a of summary.agentWorkload) {
        lines.push([a.name, a.displayName, a.role, a.activeChats, a.resolvedChats, a.avgWaitSeconds, a.avgCsat ?? '-', a.csatCount].map(escapeCsvCell).join(','));
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="zzchat-analytics-${stamp}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ZZChat';

    const kpiSheet = workbook.addWorksheet('ภาพรวมสถิติ');
    kpiSheet.columns = [
      { header: 'ตัวชี้วัด', key: 'metric', width: 32 },
      { header: 'ค่า', key: 'value', width: 22 },
    ];
    kpiSheet.getRow(1).font = { bold: true };
    kpiSheet.addRows([
      { metric: 'ช่วงเวลาที่รายงาน', value: neutralizeSpreadsheetCell(summary.rangeLabel) },
      { metric: 'เวลารอรับแชตเฉลี่ย (วินาที)', value: summary.avgWaitSeconds },
      { metric: 'ห้องแชททั้งหมด', value: summary.totalRooms },
      { metric: 'กำลังสนทนา', value: summary.activeCount },
      { metric: 'คิวรอรับแชต', value: summary.queuedCount },
      { metric: 'ปิดเคสสำเร็จแล้ว', value: summary.resolvedCount },
      { metric: 'ลูกค้าทั้งหมด', value: summary.totalCustomers },
      { metric: 'ลูกค้ากลับมาทักซ้ำ', value: summary.returningCustomers },
      { metric: 'คะแนนความพึงพอใจเฉลี่ย', value: summary.avgCsat ?? '-' },
      { metric: 'จำนวนการประเมินความพึงพอใจ', value: summary.csatCount },
      { metric: 'อัตราตอบกลับทันเวลา (%)', value: `${summary.slaComplianceRate}%` },
      { metric: 'จำนวนเคสที่ตอบช้ากว่ากำหนด', value: summary.slaBreachCount },
    ]);

    const catSheet = workbook.addWorksheet('แยกตามหมวดหมู่');
    catSheet.columns = [
      { header: 'หมวดหมู่', key: 'categoryName', width: 24 },
      { header: 'ทั้งหมด', key: 'total', width: 12 },
      { header: 'รอคิว', key: 'queued', width: 12 },
      { header: 'กำลังคุย', key: 'active', width: 12 },
      { header: 'ปิดแล้ว', key: 'resolved', width: 12 },
      { header: 'รอเฉลี่ย (วินาที)', key: 'avgWaitSeconds', width: 18 },
      { header: 'คะแนนความพึงพอใจเฉลี่ย', key: 'avgCsat', width: 22 },
    ];
    catSheet.getRow(1).font = { bold: true };
    for (const c of summary.categoryBreakdown) {
      catSheet.addRow({
        categoryName: neutralizeSpreadsheetCell(c.categoryName),
        total: c.total,
        queued: c.queued,
        active: c.active,
        resolved: c.resolved,
        avgWaitSeconds: c.avgWaitSeconds,
        avgCsat: c.avgCsat ?? '-',
      });
    }

    const agentSheet = workbook.addWorksheet('ภาระงานเจ้าหน้าที่');
    agentSheet.columns = [
      { header: 'ชื่อเจ้าหน้าที่', key: 'name', width: 22 },
      { header: 'ชื่อนามแฝง', key: 'displayName', width: 20 },
      { header: 'ตำแหน่ง', key: 'role', width: 22 },
      { header: 'กำลังดูแล', key: 'activeChats', width: 12 },
      { header: 'ปิดเคสแล้ว', key: 'resolvedChats', width: 12 },
      { header: 'รอเฉลี่ย (วินาที)', key: 'avgWaitSeconds', width: 18 },
      { header: 'คะแนนความพึงพอใจเฉลี่ย', key: 'avgCsat', width: 22 },
      { header: 'จำนวนรีวิว', key: 'csatCount', width: 12 },
    ];
    agentSheet.getRow(1).font = { bold: true };
    for (const a of summary.agentWorkload) {
      agentSheet.addRow({
        name: neutralizeSpreadsheetCell(a.name),
        displayName: neutralizeSpreadsheetCell(a.displayName),
        role: neutralizeSpreadsheetCell(a.role),
        activeChats: a.activeChats,
        resolvedChats: a.resolvedChats,
        avgWaitSeconds: a.avgWaitSeconds,
        avgCsat: a.avgCsat ?? '-',
        csatCount: a.csatCount,
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="zzchat-analytics-${stamp}.xlsx"`);
    res.send(Buffer.from(buffer));
  });

  // --- Standalone Customer Demo Page ---
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  app.get('/demo', (req, res) => {
    const settings = getSiteSettings();
    const theme = req.query.theme === 'dark' ? 'dark' : 'light';
    const isDark = theme === 'dark';
    const rawTitle =
      typeof req.query.title === 'string' && req.query.title.trim()
        ? req.query.title.trim().slice(0, 60)
        : `${settings.siteName} Support`;
    const safeTitle = escapeHtml(rawTitle);
    const safeSiteName = escapeHtml(settings.siteName);
    const safePrimary = /^#[0-9a-fA-F]{6}$/.test(settings.primaryColor) ? settings.primaryColor : '#4F46E5';
    const safeLogo = settings.logoUrl ? escapeHtml(settings.logoUrl) : '';
    const autoOpen = req.query.autoOpen === '1';

    const bootstrapJson = JSON.stringify({
      siteSettings: settings,
      categories: listCategories(),
      faqs: listFaqs(true),
    }).replace(/</g, '\\u003c');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="th" class="${isDark ? 'dark' : ''}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ร้านค้าตัวอย่าง — ทดสอบฝัง ${safeSiteName} Widget</title>
  ${safeLogo ? `<link rel="icon" href="${safeLogo}" />` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Thai:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: "Plus Jakarta Sans", "IBM Plex Sans Thai", sans-serif; background: ${isDark ? '#0b0f17' : '#f8fafc'}; color: ${isDark ? '#f8fafc' : '#0f172a'}; min-height: 100vh; }
    header { border-bottom: 1px solid ${isDark ? '#1f2937' : '#e2e8f0'}; background: ${isDark ? '#111622' : '#ffffff'}; padding: 12px 18px; display: flex; align-items: center; justify-content: space-between; }
    .brand { font-weight: 700; font-size: 14px; display: flex; align-items: center; gap: 8px; }
    .brand img { width: 22px; height: 22px; border-radius: 6px; object-fit: cover; }
    nav { display: flex; gap: 14px; font-size: 12.5px; color: ${isDark ? '#94a3b8' : '#64748b'}; }
    main { max-width: 920px; margin: 18px auto; padding: 0 14px 96px; }
    .hero { padding: 20px; border-radius: 14px; border: 1px solid ${isDark ? '#1f2937' : '#e2e8f0'}; background: ${isDark ? '#111622' : '#ffffff'}; margin-bottom: 14px; }
    .hero h1 { font-size: 18px; font-weight: 700; margin-bottom: 6px; line-height: 1.35; }
    .hero p { font-size: 13px; color: ${isDark ? '#94a3b8' : '#64748b'}; line-height: 1.6; margin-bottom: 14px; }
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; background: ${safePrimary}; color: #fff; border: none; padding: 11px 16px; border-radius: 10px; font-size: 13.5px; font-weight: 600; cursor: pointer; font-family: inherit; width: 100%; max-width: 280px; }
    .btn:hover { filter: brightness(0.92); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .card { padding: 16px; border-radius: 12px; border: 1px solid ${isDark ? '#1f2937' : '#e2e8f0'}; background: ${isDark ? '#111622' : '#ffffff'}; }
    .card h3 { font-size: 13.5px; font-weight: 600; margin-bottom: 4px; }
    .card p { font-size: 12.5px; color: ${isDark ? '#94a3b8' : '#64748b'}; line-height: 1.55; }
  </style>
</head>
<body>
  <header>
    <div class="brand">${safeLogo ? `<img src="${safeLogo}" alt="${safeSiteName}" />` : ''}<span>${safeSiteName} Store</span></div>
    <nav><span>สินค้า</span><span>ชำระเงิน</span><span>ช่วยเหลือ</span></nav>
  </header>
  <main>
    <section class="hero">
      <h1>หน้าเว็บจำลองลูกค้าที่ฝังสคริปต์ Widget จริง</h1>
      <p>กดปุ่มด้านล่างหรือปุ่มแชทมุมขวาล่างเพื่อทดสอบข้อความต้อนรับ/โปรโมชั่น ส่งข้อความและรูปภาพเข้าหลังบ้านแอดมิน พร้อมสีแบรนด์และโลโก้ล่าสุด</p>
      <button class="btn" onclick="window.ZZChatWidget && window.ZZChatWidget.open()">เปิดหน้าต่างแชทซัพพอร์ต</button>
    </section>
    <div class="grid">
      <div class="card"><h3>ทดสอบประวัติลูกค้าเดิม</h3><p>ลองกรอกชื่อ <strong>สมชาย ใจดี</strong> หรือเบอร์ <strong>081-234-5678</strong> เพื่อดูประวัติการคุยเก่าแสดงต่อเนื่องทันที</p></div>
      <div class="card"><h3>ทดสอบข้อความต้อนรับและเสียง</h3><p>กรอกชื่อใหม่และเริ่มแชทเพื่อดูข้อความต้อนรับ/รูปโปรโมชั่นอัตโนมัติ พร้อมเสียงกริ่งเข้าหลังบ้านแอดมินทันที</p></div>
    </div>
  </main>
  <script>window.__ZZCHAT_BOOTSTRAP__ = ${bootstrapJson};</script>
  <script src="/widget.js" data-theme="${theme}" data-title="${safeTitle}"></script>
  ${autoOpen ? `<script>window.addEventListener('load', function(){ if (window.ZZChatWidget) window.ZZChatWidget.open(); });</script>` : ''}
</body>
</html>`);
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : undefined,
        watch: disableHmr ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ZZChat running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
