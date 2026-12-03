import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import type { Admin, AdminPermissions } from './src/shared/types.ts';
import { hasPermission, neutralizeSpreadsheetCell } from './server/auth.ts';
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
  saveMessage,
  setCustomerTags,
  startOrResumeWidgetSession,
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

const ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = ALLOWED_MIME[file.mimetype] || '.bin';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME[file.mimetype]) cb(null, true);
    else cb(new Error('อนุญาตเฉพาะไฟล์รูปภาพ PNG, JPG, WebP หรือ GIF เท่านั้น'));
  },
});

interface AuthedRequest extends express.Request {
  admin?: Admin;
  authToken?: string;
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

const requireAuth: express.RequestHandler = (req: AuthedRequest, res, next) => {
  const token = extractBearerToken(req);
  const admin = getAdminBySessionToken(token);
  if (!admin || !token) {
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
      res.status(404).json({ error: 'ไม่พบไฟล์รูปภาพ' });
      return;
    }
    res.sendFile(resolved);
  });

  app.options('/api/uploads', widgetCors);
  app.options('/api/widget/session', widgetCors);
  app.options('/api/categories', widgetCors);
  app.options('/api/settings/public', widgetCors);
  app.options('/api/faqs/public', widgetCors);

  app.post('/api/uploads', widgetCors, (req, res) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || 'อัปโหลดรูปไม่สำเร็จ (ขนาดไม่เกิน 5MB)' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'ไม่พบไฟล์ที่อัปโหลด' });
        return;
      }
      res.json({ url: `/uploads/${req.file.filename}`, size: req.file.size, mimeType: req.file.mimetype });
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

  // Superadmin-only Site Branding, Unified Brand Color & Multi-Image Auto Welcome update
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
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    hub.notifySettingsUpdated();
    res.json(result.siteSettings);
  });

  // --- Authentication Routes (Username & Password) ---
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
    res.json({ token: result.token, admin: result.admin });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ admin: req.admin });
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
    res.json({ token: result.token, admin: result.admin });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.authToken) revokeSession(req.authToken);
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
    const rows = listCustomerDirectory({ q, tagId, categoryId });
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const headers = [
        'รหัสลูกค้า',
        'ชื่อ',
        'นามสกุล',
        'ชื่อ-นามสกุล',
        'เบอร์โทรศัพท์',
        'แท็กสถานะ',
        'จำนวนรอบแชท',
        'จำนวนข้อความ',
        'หมวดหมู่ล่าสุด',
        'ติดต่อครั้งแรก',
        'ติดต่อล่าสุด',
      ];
      const lines = [headers.map(escapeCsvCell).join(',')];
      for (const c of rows) {
        lines.push(
          [
            c.id,
            c.firstName,
            c.lastName,
            c.fullName,
            c.phone,
            c.tags.map((t) => t.name).join(' / '),
            c.totalRooms,
            c.totalMessages,
            c.lastCategoryName,
            formatDateForExport(c.createdAt),
            formatDateForExport(c.lastSeenAt),
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="edgedesk-customers-${stamp}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    // Excel (.xlsx) export using ExcelJS (lazy-loaded to keep server startup fast)
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'EdgeDesk Live Support';
    const sheet = workbook.addWorksheet('รายชื่อลูกค้า');

    sheet.columns = [
      { header: 'รหัสลูกค้า', key: 'id', width: 18 },
      { header: 'ชื่อ', key: 'firstName', width: 16 },
      { header: 'นามสกุล', key: 'lastName', width: 18 },
      { header: 'ชื่อ-นามสกุล', key: 'fullName', width: 24 },
      { header: 'เบอร์โทรศัพท์', key: 'phone', width: 18 },
      { header: 'แท็กสถานะ', key: 'tags', width: 22 },
      { header: 'จำนวนรอบแชท', key: 'totalRooms', width: 14 },
      { header: 'จำนวนข้อความ', key: 'totalMessages', width: 14 },
      { header: 'หมวดหมู่ล่าสุด', key: 'lastCategoryName', width: 20 },
      { header: 'ติดต่อครั้งแรก', key: 'createdAt', width: 20 },
      { header: 'ติดต่อล่าสุด', key: 'lastSeenAt', width: 20 },
    ];

    sheet.getRow(1).font = { bold: true };
    sheet.getColumn('phone').numFmt = '@'; // Keep leading zeros intact

    for (const c of rows) {
      sheet.addRow({
        id: neutralizeSpreadsheetCell(c.id),
        firstName: neutralizeSpreadsheetCell(c.firstName),
        lastName: neutralizeSpreadsheetCell(c.lastName),
        fullName: neutralizeSpreadsheetCell(c.fullName),
        phone: neutralizeSpreadsheetCell(c.phone),
        tags: neutralizeSpreadsheetCell(c.tags.map((t) => t.name).join(', ')),
        totalRooms: c.totalRooms,
        totalMessages: c.totalMessages,
        lastCategoryName: neutralizeSpreadsheetCell(c.lastCategoryName),
        createdAt: formatDateForExport(c.createdAt),
        lastSeenAt: formatDateForExport(c.lastSeenAt),
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="edgedesk-customers-${stamp}.xlsx"`);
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

  // --- Canned Responses ---
  app.get('/api/canned-responses', requireAuth, (_req, res) => {
    res.json(listCannedResponses());
  });

  app.post('/api/canned-responses', requireAuth, requirePermission('canManageCanned'), (req, res) => {
    const { shortcut, title, content, categoryId = null } = req.body || {};
    if (!shortcut?.trim() || !title?.trim() || !content?.trim()) {
      res.status(400).json({ error: 'กรุณากรอกคีย์ลัด หัวข้อ และข้อความให้ครบถ้วน' });
      return;
    }
    res.status(201).json(createCannedResponse({ shortcut, title, content, categoryId }));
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
      messages: getCustomerFullMessages(room.customerId),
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

  // Fallback HTTP message endpoint for Customer Widget (when WS offline)
  app.post('/api/rooms/:id/messages', widgetCors, (req: AuthedRequest, res) => {
    const room = getRoomById(req.params.id);
    if (!room) {
      res.status(404).json({ error: 'ไม่พบห้องแชท' });
      return;
    }
    const { senderType = 'customer', senderId = null, senderName = 'ลูกค้า', content = '', imageUrl = null, clientMessageId } =
      req.body || {};
    if (!String(content).trim() && !imageUrl) {
      res.status(400).json({ error: 'กรุณาระบุข้อความหรือรูปภาพ' });
      return;
    }
    if (senderType === 'admin') {
      const admin = getAdminBySessionToken(extractBearerToken(req));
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
        senderName: admin.displayName || admin.name,
        content: String(content),
        imageUrl,
      });
      hub.notifyMessageCreated(saved.message, saved.room);
      res.status(201).json(saved);
      return;
    }
    const saved = saveMessage({
      id: clientMessageId,
      roomId: room.id,
      customerId: room.customerId,
      senderType: 'customer',
      senderId: senderId || room.customerId,
      senderName: room.customer?.fullName || String(senderName),
      content: String(content),
      imageUrl,
    });
    hub.notifyMessageCreated(saved.message, saved.room);
    res.status(201).json(saved);
  });

  app.post('/api/rooms/:id/accept', requireAuth, (req: AuthedRequest, res) => {
    const target = getRoomById(req.params.id);
    if (!target || !canAdminAccessRoom(req.admin!, target)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์รับสายในหมวดหมู่นี้' });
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
    hub.notifyMessageCreated(result.systemMessage, result.room);
    hub.notifyQueueUpdated();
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

  // --- Analytics ---
  app.get('/api/analytics', requireAuth, requirePermission('canViewAnalytics'), (_req, res) => {
    res.json(getAnalyticsSummary());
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
      <button class="btn" onclick="window.EdgeDeskWidget && window.EdgeDeskWidget.open()">เปิดหน้าต่างแชทซัพพอร์ต</button>
    </section>
    <div class="grid">
      <div class="card"><h3>ทดสอบประวัติลูกค้าเดิม</h3><p>ลองกรอกชื่อ <strong>สมชาย ใจดี</strong> หรือเบอร์ <strong>081-234-5678</strong> เพื่อดูประวัติการคุยเก่าแสดงต่อเนื่องทันที</p></div>
      <div class="card"><h3>ทดสอบข้อความต้อนรับและเสียง</h3><p>กรอกชื่อใหม่และเริ่มแชทเพื่อดูข้อความต้อนรับ/รูปโปรโมชั่นอัตโนมัติ พร้อมเสียงกริ่งเข้าหลังบ้านแอดมินทันที</p></div>
    </div>
  </main>
  <script>window.__EDGEDESK_BOOTSTRAP__ = ${bootstrapJson};</script>
  <script src="/widget.js" data-theme="${theme}" data-title="${safeTitle}"></script>
  ${autoOpen ? `<script>window.addEventListener('load', function(){ if (window.EdgeDeskWidget) window.EdgeDeskWidget.open(); });</script>` : ''}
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
    console.log(`EdgeDesk Live Support running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
