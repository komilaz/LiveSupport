// ZZChat Cloudflare Workers Entrypoint (Hono + D1 + R2 + Durable Objects + Static Assets)

import { Hono, type Context, type MiddlewareHandler } from 'hono';
import {
  CUSTOMER_EXPORT_COLUMNS,
  type Admin,
  type AdminPermissions,
  type AnalyticsDateRange,
  type CustomerDirectoryItem,
  type CustomerExportField,
  type LineAuthMode,
  type LineBroadcastBlock,
  type LineBroadcastMode,
  type SiteSettings,
} from '../src/shared/types.ts';
import {
  getCustomerVisibleAdminName,
  getWidgetSigningSecret,
  hasPermission,
  neutralizeSpreadsheetCell,
  verifyCustomerSessionToken,
} from './auth.ts';
import { ChatHub } from './chatHub.ts';
import {
  acceptRoom,
  canAdminAccessCustomer,
  canAdminAccessRoom,
  changeOwnPassword,
  cleanupExpiredSessions,
  cleanupStuckLineBroadcasts,
  createAdmin,
  createCannedResponse,
  createCategory,
  createFaq,
  createLineChannel,
  createTag,
  deleteAdmin,
  deleteCannedResponse,
  deleteCategory,
  deleteFaq,
  deleteLineChannel,
  deleteTag,
  getAdminBySessionToken,
  getAnalyticsSummary,
  getAuthStatus,
  getCustomerDetailHistory,
  getCustomerMessagesBefore,
  getCustomerMessagesSince,
  getDemoBootstrapData,
  getLineChannelPublicById,
  getLineChannelRawById,
  getLineChannelRawByWebhookKey,
  getMessageById,
  getMutedRoomIds,
  getPinnedRoomIds,
  getReadDb,
  getRoomById,
  getRoomDetailBundle,
  getSiteSettings,
  handoffRoom,
  isLineFormTokenUsed,
  listAdmins,
  listCannedResponses,
  listCategories,
  listCustomerDirectory,
  listFaqs,
  listLineBroadcasts,
  listLineChannelTestRecipients,
  listLineChannels,
  listMulticastRecipientUserIds,
  listRooms,
  listTags,
  loginAdmin,
  markLineFormTokenUsed,
  markRoomReadAndFetchLineToken,
  reorderFaqs,
  resolveRoom,
  resolveRoomByCustomer,
  revokeSession,
  sanitizeLineChannelForAdmin,
  sanitizeRoomForCustomer,
  saveMessage,
  setCustomerTags,
  startOrResumeWidgetSession,
  toggleRoomMute,
  toggleRoomPin,
  updateAdmin,
  updateCannedResponse,
  updateCategory,
  updateCustomerProfile,
  updateFaq,
  updateLineChannel,
  updateOwnProfile,
  updateSiteSettings,
  type AuthEnvOverrides,
} from './db.ts';
import {
  encryptLineSecret,
  generateWebhookKey,
  getLineMasterSecret,
  getLineMasterSecrets,
  hashLineFormToken,
  maskSecretHint,
  verifyLineFormTokenWithFallbacks,
  verifyLineSignature,
} from './lineCrypto.ts';
import { clearStatelessTokenCache } from './lineApi.ts';
import {
  decryptChannelSecret,
  deliverAdminMessageToLine,
  executeLineBroadcast,
  processLineQueueBatch,
  processLineWebhookEvents,
  refreshLineChannelQuota,
  resolvePublicMediaUrl,
  sendLineContactFormToRoom,
  sendLineLoadingAnimationAsync,
  sendLineMarkAsReadWithToken,
  sendTestLineBroadcast,
  verifyAndSyncLineChannel,
  type LineWebhookEvent,
} from './lineService.ts';
import type { LineQueueJob } from './env.d.ts';

export { ChatHub };

type AppVariables = {
  admin: Admin;
  authToken: string;
};

type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

const SESSION_COOKIE_NAME = 'ed_session';
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB (keeps shared 10 GB free R2 safe across all sites)
const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024; // 1 MB

const IMAGE_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const ALLOWED_MIME: Record<string, string> = {
  ...IMAGE_MIME,
};

// Note: .pdf is intentionally EXCLUDED so PDFs always download as attachment (prevents same-origin PDF XSS)
const INLINE_SAFE_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.aac',
  '.webm',
  '.mp4',
]);

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
};

function normalizeMime(raw: string): string {
  return (raw || '').split(';')[0].trim().toLowerCase();
}

function matchesMagicBytes(mime: string, head: Uint8Array): boolean {
  if (head.length === 0) return false;
  const startsWith = (...bytes: number[]) =>
    head.length >= bytes.length && bytes.every((b, idx) => head[idx] === b);
  const asciiAt = (offset: number, str: string) => {
    if (head.length < offset + str.length) return false;
    for (let i = 0; i < str.length; i++) {
      if (head[offset + i] !== str.charCodeAt(i)) return false;
    }
    return true;
  };

  switch (mime) {
    case 'image/png':
      return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case 'image/jpeg':
      return startsWith(0xff, 0xd8, 0xff);
    case 'image/gif':
      return asciiAt(0, 'GIF87a') || asciiAt(0, 'GIF89a');
    case 'image/webp':
      return asciiAt(0, 'RIFF') && asciiAt(8, 'WEBP');
    case 'application/pdf':
      return asciiAt(0, '%PDF-');
    case 'application/zip':
    case 'application/x-zip-compressed':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return startsWith(0x50, 0x4b, 0x03, 0x04) || startsWith(0x50, 0x4b, 0x05, 0x06) || startsWith(0x50, 0x4b, 0x07, 0x08);
    case 'application/msword':
    case 'application/vnd.ms-excel':
      return startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    case 'audio/ogg':
      return asciiAt(0, 'OggS');
    case 'audio/wav':
      return asciiAt(0, 'RIFF') && asciiAt(8, 'WAVE');
    case 'audio/mpeg':
      return asciiAt(0, 'ID3') || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
    case 'audio/aac':
      return (head.length >= 2 && head[0] === 0xff && (head[1] & 0xf0) === 0xf0) || asciiAt(0, 'ADIF') || asciiAt(4, 'ftyp');
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'video/mp4':
      return asciiAt(4, 'ftyp');
    case 'audio/webm':
    case 'video/webm':
      return startsWith(0x1a, 0x45, 0xdf, 0xa3);
    case 'text/plain':
    case 'text/csv':
      // Reject binary files containing NUL bytes
      for (let i = 0; i < head.length; i++) {
        if (head[i] === 0x00) return false;
      }
      return true;
    default:
      return false;
  }
}

function getHub(env: Env): DurableObjectStub<ChatHub> {
  return env.CHAT_HUB.getByName('hub', { locationHint: 'apac-se' });
}

function runHubAsync(c: Context<AppEnv>, task: () => Promise<unknown>): void {
  const safePromise = Promise.resolve()
    .then(task)
    .catch((err) => {
      console.error(
        JSON.stringify({
          message: 'hub_notify_error',
          error: err instanceof Error ? err.message : String(err),
        })
      );
    });
  try {
    c.executionCtx.waitUntil(safePromise);
  } catch {
    // Fallback when executionCtx is unavailable
  }
}

function getEnvWidgetSecret(env: Env): string | undefined {
  const e = env as unknown as Record<string, string | undefined>;
  return e.WIDGET_SIGNING_SECRET;
}

function getAuthOverrides(env: Env): AuthEnvOverrides {
  const e = env as unknown as Record<string, string | undefined>;
  return {
    superadminUsername: e.SUPERADMIN_USERNAME,
    superadminPassword: e.SUPERADMIN_PASSWORD,
  };
}

function getDemoHost(env: Env): string {
  const e = env as unknown as Record<string, string | undefined>;
  return (e.DEMO_HOST || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
}

function getPublicChatOrigin(env: Env): string {
  const e = env as unknown as Record<string, string | undefined>;
  const raw = (e.PUBLIC_CHAT_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

function getPublicMediaOrigin(env: Env): string {
  const e = env as unknown as Record<string, string | undefined>;
  const raw = (e.PUBLIC_MEDIA_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
}

function getContrastFgHex(hex: string): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec((hex || '').trim());
  if (!m) return '#ffffff';
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.36 ? '#0f172a' : '#ffffff';
}

function getRequestHostname(c: Context<AppEnv>): string {
  const hostHeader = (c.req.header('host') || '').trim().toLowerCase();
  if (hostHeader) {
    return hostHeader.split(':')[0];
  }
  try {
    return new URL(c.req.url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

interface TurnstileConfig {
  enabled: boolean;
  misconfigured: boolean;
  siteKey: string;
  secretKey: string;
  allowedHostnames: Set<string>;
}

function getTurnstileConfig(env: Env): TurnstileConfig {
  const e = env as unknown as Record<string, string | undefined>;
  const siteKey = (e.TURNSTILE_SITE_KEY || '').trim();
  const secretKey = (e.TURNSTILE_SECRET_KEY || '').trim();
  const rawHostnames = (e.TURNSTILE_HOSTNAMES || '').trim();
  const allowedHostnames = new Set(
    rawHostnames
      .split(',')
      .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0])
      .filter(Boolean)
  );
  const enabled = Boolean(siteKey && secretKey);
  const misconfigured = Boolean(siteKey) !== Boolean(secretKey);
  return { enabled, misconfigured, siteKey, secretKey, allowedHostnames };
}

async function verifyTurnstileLogin(
  c: Context<AppEnv>,
  cfg: TurnstileConfig,
  token: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!token || token.length > 2048) {
    return { ok: false, error: 'กรุณายืนยันตัวตนผ่านระบบป้องกันบอตก่อนเข้าสู่ระบบ' };
  }

  const reqHost = getRequestHostname(c);
  const allowedHosts = cfg.allowedHostnames.size > 0 ? cfg.allowedHostnames : new Set(reqHost ? [reqHost] : []);
  if (allowedHosts.size === 0) {
    return { ok: false, error: 'ไม่สามารถตรวจสอบโดเมนของระบบป้องกันบอตได้' };
  }

  const remoteIp =
    (c.req.header('cf-connecting-ip') || '').trim() ||
    (c.req.header('x-forwarded-for') || '').split(',')[0].trim();

  const formParams = new URLSearchParams({
    secret: cfg.secretKey,
    response: token,
  });
  if (remoteIp) {
    formParams.set('remoteip', remoteIp);
  }

  try {
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: formParams,
    });
    if (!resp.ok) {
      throw new Error(`siteverify HTTP ${resp.status}`);
    }
    const result = (await resp.json()) as {
      success?: boolean;
      action?: string;
      hostname?: string;
      'error-codes'?: string[];
    };

    const verifiedHost = typeof result.hostname === 'string' ? result.hostname.trim().toLowerCase() : '';
    const actionValid = result.action === 'admin_login';
    if (!result.success || !actionValid || !allowedHosts.has(verifiedHost)) {
      console.warn(
        JSON.stringify({
          message: 'turnstile_verify_rejected',
          success: Boolean(result.success),
          action: result.action ?? null,
          hostnameMatched: allowedHosts.has(verifiedHost),
          errorCodes: result['error-codes'] ?? [],
        })
      );
      return { ok: false, error: 'การยืนยันตัวตนป้องกันบอตไม่ผ่าน กรุณาลองใหม่อีกครั้ง' };
    }
    return { ok: true };
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'turnstile_verify_error',
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return { ok: false, error: 'ไม่สามารถเชื่อมต่อระบบป้องกันบอตได้ กรุณาลองใหม่อีกครั้ง' };
  }
}

function isHttpsRequest(c: Context<AppEnv>): boolean {
  const xfProto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  if (xfProto === 'https') return true;
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

function buildSessionCookie(c: Context<AppEnv>, token: string): string {
  const encoded = encodeURIComponent(token);
  const parts = [`${SESSION_COOKIE_NAME}=${encoded}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_MAX_AGE_SEC}`];
  if (isHttpsRequest(c)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function buildClearSessionCookie(c: Context<AppEnv>): string {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttpsRequest(c)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function extractCookieToken(c: Context<AppEnv>): string | null {
  const cookieHeader = c.req.header('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === SESSION_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim()) || null;
      } catch {
        return part.slice(idx + 1).trim() || null;
      }
    }
  }
  return null;
}

function extractBearerToken(c: Context<AppEnv>): string | null {
  const header = c.req.header('authorization') || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim() || null;
  }
  return null;
}

function isSameOriginOrCustomHeader(c: Context<AppEnv>): boolean {
  const expectedProto = isHttpsRequest(c) ? 'https:' : new URL(c.req.url).protocol;
  const expectedHost = (c.req.header('host') || new URL(c.req.url).host).toLowerCase();
  const expectedOrigin = `${expectedProto}//${expectedHost}`;

  const origin = c.req.header('origin');
  if (origin) {
    try {
      return new URL(origin).origin.toLowerCase() === expectedOrigin;
    } catch {
      return false;
    }
  }

  const referer = c.req.header('referer');
  if (referer) {
    try {
      return new URL(referer).origin.toLowerCase() === expectedOrigin;
    } catch {
      return false;
    }
  }

  // Require an explicit custom header if neither Origin nor Referer is present
  return Boolean(c.req.header('x-requested-with'));
}

async function readJsonBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const contentLength = Number(c.req.header('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
    return {};
  }
  try {
    const rawText = await c.req.text();
    if (rawText.length > MAX_JSON_BODY_BYTES) return {};
    const data = JSON.parse(rawText);
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatDateForExport(ts: number): string {
  return new Date(ts).toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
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

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseAnalyticsDateParam(raw: string | undefined, boundary: 'start' | 'end', tzOffsetMinutes: number): number | null {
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
      const utcMs =
        boundary === 'start'
          ? Date.UTC(year, month - 1, day, 0, 0, 0, 0)
          : Date.UTC(year, month - 1, day, 23, 59, 59, 999);
      if (Number.isFinite(utcMs)) {
        return utcMs - tzOffsetMinutes * 60_000;
      }
    }
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

async function parseAnalyticsQuery(
  c: Context<AppEnv>
): Promise<{ range: AnalyticsDateRange; fromTs: number | null; toTs: number | null; settings: SiteSettings }> {
  const settings = await getSiteSettings(getReadDb(c.env.DB));
  const tzOffsetMin = Number.isFinite(settings.businessHours?.timezoneOffsetMinutes)
    ? settings.businessHours.timezoneOffsetMinutes
    : 420;
  const rawRange = c.req.query('range') || 'all';
  const range: AnalyticsDateRange =
    rawRange === 'today' || rawRange === '7d' || rawRange === '30d' || rawRange === 'custom' ? rawRange : 'all';
  const fromTs = parseAnalyticsDateParam(c.req.query('from'), 'start', tzOffsetMin);
  const toTs = parseAnalyticsDateParam(c.req.query('to'), 'end', tzOffsetMin);
  return { range, fromTs, toTs, settings };
}

// --- Hono App & Middlewares ---
const app = new Hono<AppEnv>();

// Global baseline security headers on all Worker responses (preserves route-specific overrides)
app.use('*', async (c, next) => {
  await next();
  if (!c.res.headers.has('X-Content-Type-Options')) {
    c.header('X-Content-Type-Options', 'nosniff');
  }
  if (!c.res.headers.has('Referrer-Policy')) {
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!c.res.headers.has('Permissions-Policy')) {
    c.header('Permissions-Policy', 'camera=(), geolocation=()');
  }
});

const ADMIN_HTML_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://static.cloudflareinsights.com; frame-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https://challenges.cloudflare.com https://cloudflareinsights.com ws: wss:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

const LINE_FORM_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

// Dedicated Demo Host guard (e.g. demo1.zzchat.xyz / demo-staging.zzchat.xyz):
// Serves ONLY the public demo page on `/` and `/demo`, and blocks all Admin SPA & Admin APIs.
app.use('*', async (c, next) => {
  const demoHost = getDemoHost(c.env);
  if (demoHost && getRequestHostname(c) === demoHost) {
    const pathname = new URL(c.req.url).pathname;
    if (c.req.method === 'GET' && (pathname === '/' || pathname === '/demo' || pathname === '/demo/')) {
      return handleDemoPage(c);
    }
    if (c.req.method === 'GET' && pathname === '/favicon.ico') {
      return new Response(null, { status: 204 });
    }
    return c.json({ error: 'ไม่พบหน้าที่ร้องขอ' }, 404);
  }
  await next();
});

const widgetCors: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Customer-Token',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  await next();
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Customer-Token');
};

const widgetReadOnlyCors: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  await next();
  if (c.req.method === 'GET') {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
    c.header('Access-Control-Allow-Headers', 'Content-Type');
  }
};

// Short-lived isolate session cache (20s TTL) cuts repetitive D1 auth queries by 80-90%;
// immediately invalidated on logout, password change, profile update, or admin edit/delete.
const AUTH_SESSION_CACHE_TTL_MS = 20_000;
const authSessionCache = new Map<string, { admin: Admin; expiresAt: number }>();

async function getCachedAdminByToken(db: D1Database, token: string): Promise<Admin | null> {
  const now = Date.now();
  const cached = authSessionCache.get(token);
  if (cached && cached.expiresAt > now) {
    return cached.admin;
  }
  const admin = await getAdminBySessionToken(db, token);
  if (!admin) {
    authSessionCache.delete(token);
    return null;
  }
  if (authSessionCache.size > 200) authSessionCache.clear();
  authSessionCache.set(token, { admin, expiresAt: now + AUTH_SESSION_CACHE_TTL_MS });
  return admin;
}

function invalidateSessionCache(options?: { token?: string; adminId?: string }): void {
  if (!options) {
    authSessionCache.clear();
    return;
  }
  if (options.token) {
    authSessionCache.delete(options.token);
  }
  if (options.adminId) {
    for (const [tok, entry] of Array.from(authSessionCache.entries())) {
      if (entry.admin.id === options.adminId) {
        authSessionCache.delete(tok);
      }
    }
  }
}

const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const bearer = extractBearerToken(c);
  const cookie = bearer ? null : extractCookieToken(c);
  const token = bearer || cookie;
  if (!token) {
    return c.json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' }, 401);
  }
  const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase());
  if (!bearer && cookie && isMutating && !isSameOriginOrCustomHeader(c)) {
    return c.json({ error: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา' }, 403);
  }
  const admin = await getCachedAdminByToken(c.env.DB, token);
  if (!admin) {
    return c.json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' }, 401);
  }
  c.set('admin', admin);
  c.set('authToken', token);
  await next();
};

const requireSuperadmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const admin = c.get('admin');
  if (!admin || admin.accountRole !== 'superadmin') {
    return c.json({ error: 'เฉพาะ Superadmin เท่านั้นที่ดำเนินการนี้ได้' }, 403);
  }
  await next();
};

function requirePermission(perm: keyof AdminPermissions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const admin = c.get('admin');
    if (!admin || !hasPermission(admin, perm)) {
      return c.json({ error: 'บัญชีของคุณไม่ได้รับสิทธิ์สำหรับฟังก์ชันนี้' }, 403);
    }
    await next();
  };
}

// Global error handler — never expose raw stack traces or D1/R2 errors to clients
app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: 'unhandled_worker_error',
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err),
    })
  );
  return c.json({ error: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง' }, 500);
});

// --- WebSocket Upgrade -> Single Hub Durable Object ---
// Dedicated channels (/ws/admin vs /ws/widget) allow Cloudflare Access to protect admin WS independently
app.get('/ws/admin', (c) => {
  return getHub(c.env).fetch(c.req.raw);
});
app.get('/ws/widget', (c) => {
  return getHub(c.env).fetch(c.req.raw);
});

// --- Public Widget & Uploads (Static Assets + R2 + Cloudflare Edge CDN Cache) ---
function getEdgeCache(): Cache | null {
  try {
    const c = (caches as unknown as { default?: Cache }).default;
    return c ?? null;
  } catch {
    return null;
  }
}

function waitUntilSafe(c: Context<AppEnv>, promise: Promise<unknown>): void {
  const safe = promise.catch(() => {});
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // Ignore when executionCtx is unavailable
  }
}

async function computeShortEtag(prefix: string, body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `"${prefix}-${hash}"`;
}

async function servePublicJsonCached(
  c: Context<AppEnv>,
  canonicalPath: string,
  loader: () => Promise<unknown>
): Promise<Response> {
  const reqUrl = new URL(c.req.url);
  const cacheKey = new Request(`${reqUrl.origin}${canonicalPath}`, { method: 'GET' });
  const ifNoneMatch = (c.req.header('if-none-match') || '').trim();
  const edgeCache = getEdgeCache();

  const buildClientHeaders = (etag: string) => ({
    'Content-Type': 'application/json; charset=utf-8',
    ETag: etag,
    // Short browser cache + SWR saves Worker requests across page navigations on embedded sites;
    // Zone Browser Cache TTL is set to 0 (Respect Existing Headers), and WS pushes live updates on edits.
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    Vary: 'Accept-Encoding',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
  });

  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey).catch(() => undefined);
    if (cached) {
      const cachedEtag = cached.headers.get('ETag') || '';
      if (ifNoneMatch && cachedEtag && (ifNoneMatch === cachedEtag || ifNoneMatch === `W/${cachedEtag}`)) {
        return new Response(null, { status: 304, headers: buildClientHeaders(cachedEtag) });
      }
      const bodyText = await cached.text();
      return new Response(bodyText, {
        status: 200,
        headers: buildClientHeaders(cachedEtag),
      });
    }
  }

  const data = await loader();
  const jsonBody = JSON.stringify(data);
  const etag = await computeShortEtag('api', jsonBody);

  if (edgeCache) {
    const cacheableResponse = new Response(jsonBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ETag: etag,
        'Cache-Control': 'public, max-age=60',
      },
    });
    waitUntilSafe(c, edgeCache.put(cacheKey, cacheableResponse));
  }

  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `W/${etag}`)) {
    return new Response(null, { status: 304, headers: buildClientHeaders(etag) });
  }

  return new Response(jsonBody, {
    status: 200,
    headers: buildClientHeaders(etag),
  });
}

async function purgePublicApiCache(c: Context<AppEnv>, canonicalPath: string): Promise<void> {
  const edgeCache = getEdgeCache();
  if (!edgeCache) return;
  const reqUrl = new URL(c.req.url);
  const cacheKey = new Request(`${reqUrl.origin}${canonicalPath}`, { method: 'GET' });
  await edgeCache.delete(cacheKey).catch(() => {});
}

app.use('/widget.js', widgetReadOnlyCors);
app.get('/widget.js', async (c) => {
  // Primary path serves dist/widget.js via Cloudflare Static Assets (0 Worker JS bloat & unlimited bandwidth);
  // keep Worker fallback delegating to ASSETS so direct Worker invocations keep identical headers.
  const assetReq = new Request(new URL('/widget.js', c.req.url).toString(), c.req.raw);
  const assetRes = await c.env.ASSETS.fetch(assetReq);
  const headers = new Headers(assetRes.headers);
  if (assetRes.ok) {
    headers.set('Content-Type', 'application/javascript; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=900, stale-while-revalidate=86400');
  }
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(assetRes.status === 304 ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
});

app.use('/uploads/*', widgetReadOnlyCors);
app.get('/uploads/*', async (c) => {
  const reqUrl = new URL(c.req.url);
  const rawKey = reqUrl.pathname.replace(/^\/uploads\//, '');
  if (!rawKey || rawKey.includes('..') || !/^(?:(?:chat|line|branding)\/)?[a-zA-Z0-9._-]+$/.test(rawKey)) {
    return c.json({ error: 'ไม่พบไฟล์ที่ร้องขอ' }, 404);
  }
  const baseFilename = rawKey.includes('/') ? rawKey.slice(rawKey.lastIndexOf('/') + 1) : rawKey;
  const dotIdx = baseFilename.lastIndexOf('.');
  const ext = dotIdx >= 0 ? baseFilename.slice(dotIdx).toLowerCase() : '';

  const rangeHeader = (c.req.header('range') || '').trim();
  const ifNoneMatch = (c.req.header('if-none-match') || '').trim();
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(`${reqUrl.origin}/uploads/${rawKey}`, { method: 'GET' });

  // Serve full responses from Cloudflare Edge Cache when no Range header is requested
  if (!rangeHeader && edgeCache) {
    const cached = await edgeCache.match(cacheKey).catch(() => undefined);
    if (cached) {
      const cachedEtag = cached.headers.get('ETag') || '';
      if (ifNoneMatch && cachedEtag && (ifNoneMatch === cachedEtag || ifNoneMatch === `W/${cachedEtag}`)) {
        return new Response(null, { status: 304, headers: cached.headers });
      }
      return cached;
    }
  }

  // Parse HTTP Range header (required for iOS Safari audio/video playback & scrubbing)
  let parsedRange: { offset: number; length?: number; start: number; end?: number } | null = null;
  if (rangeHeader) {
    const m = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : undefined;
      if (Number.isFinite(start) && start >= 0 && (end === undefined || (Number.isFinite(end) && end >= start))) {
        parsedRange = {
          offset: start,
          length: end !== undefined ? end - start + 1 : undefined,
          start,
          end,
        };
      }
    }
  }

  const obj = parsedRange
    ? await c.env.UPLOADS.get(rawKey, { range: { offset: parsedRange.offset, length: parsedRange.length } })
    : await c.env.UPLOADS.get(rawKey);
  if (!obj) {
    return c.json({ error: 'ไม่พบไฟล์ที่ร้องขอ' }, 404);
  }

  const contentType = obj.httpMetadata?.contentType || EXT_TO_CONTENT_TYPE[ext] || 'application/octet-stream';
  const totalSize = obj.size;

  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('CDN-Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  headers.set('Access-Control-Allow-Origin', '*');
  if (obj.httpEtag) {
    headers.set('ETag', obj.httpEtag);
  }
  if (!INLINE_SAFE_EXT.has(ext)) {
    headers.set('Content-Disposition', `attachment; filename="${baseFilename}"`);
  }

  if (!parsedRange && ifNoneMatch && obj.httpEtag && (ifNoneMatch === obj.httpEtag || ifNoneMatch === `W/${obj.httpEtag}`)) {
    void obj.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }

  if (parsedRange && totalSize > 0) {
    if (parsedRange.start >= totalSize) {
      void obj.body?.cancel().catch(() => {});
      headers.set('Content-Range', `bytes */${totalSize}`);
      return new Response(null, { status: 416, headers });
    }
    const actualEnd = parsedRange.end !== undefined ? Math.min(parsedRange.end, totalSize - 1) : totalSize - 1;
    const contentLen = actualEnd - parsedRange.start + 1;
    headers.set('Content-Range', `bytes ${parsedRange.start}-${actualEnd}/${totalSize}`);
    headers.set('Content-Length', String(contentLen));
    return new Response(obj.body, { status: 206, headers });
  }

  if (totalSize >= 0) {
    headers.set('Content-Length', String(totalSize));
  }
  const response = new Response(obj.body, { status: 200, headers });
  if (edgeCache) {
    waitUntilSafe(c, edgeCache.put(cacheKey, response.clone()));
  }
  return response;
});

app.use('/api/uploads', widgetCors);
app.use('/api/widget/session', widgetCors);
app.use('/api/widget/bootstrap', widgetReadOnlyCors);
app.use('/api/widget/rooms/:id/messages', widgetCors);
app.use('/api/widget/rooms/:id/end', widgetCors);
app.use('/api/categories', widgetReadOnlyCors);
app.use('/api/settings/public', widgetReadOnlyCors);
app.use('/api/faqs/public', widgetReadOnlyCors);
app.use('/api/rooms/:id/messages', widgetCors);

app.post('/api/uploads', async (c) => {
  // Reject oversized uploads BEFORE reading/parsing multipart body into memory (prevents OOM / DoS)
  const rawContentLength = c.req.header('content-length');
  if (rawContentLength) {
    const declaredBytes = Number(rawContentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_UPLOAD_BYTES + 2 * 1024 * 1024) {
      return c.json({ error: 'ขนาดไฟล์เกินกำหนด (สูงสุด 5MB)' }, 413);
    }
  }

  // Require either an authenticated Admin session OR a valid signed Customer widget token BEFORE formData()
  let authedAdmin: Admin | null = null;
  let authorized = false;
  let customerRoomId: string | null = null;
  const bearer = extractBearerToken(c);
  const cookie = bearer ? null : extractCookieToken(c);
  const adminToken = bearer || cookie;
  if (adminToken) {
    if (bearer || isSameOriginOrCustomHeader(c)) {
      authedAdmin = await getCachedAdminByToken(c.env.DB, adminToken);
      if (authedAdmin) authorized = true;
    }
  }

  if (!authorized) {
    const headerCustToken = (c.req.header('x-customer-token') || '').trim();
    if (headerCustToken) {
      const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
      const verified = await verifyCustomerSessionToken(secret, headerCustToken);
      if (verified) {
        authorized = true;
        customerRoomId = verified.rid;
      }
    }
  }

  if (!authorized) {
    return c.json({ error: 'กรุณาเข้าสู่ระบบหรือเริ่มเซสชันแชตก่อนอัปโหลดไฟล์' }, 401);
  }

  // Prevent customers from uploading files into already resolved rooms
  if (customerRoomId) {
    const roomRow = await c.env.DB.prepare('SELECT status FROM rooms WHERE id = ?')
      .bind(customerRoomId)
      .first<{ status: string }>();
    if (!roomRow || roomRow.status === 'resolved') {
      return c.json({ error: 'เคสนี้ปิดการสนทนาแล้ว ไม่สามารถอัปโหลดไฟล์ได้' }, 400);
    }
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: 'รูปแบบข้อมูลอัปโหลดไม่ถูกต้อง' }, 400);
  }

  const entry = formData.get('file');
  if (!entry || !(entry instanceof File)) {
    return c.json({ error: 'ไม่พบไฟล์ที่อัปโหลด' }, 400);
  }

  if (entry.size === 0) {
    return c.json({ error: 'ไฟล์ที่อัปโหลดว่างเปล่า' }, 400);
  }
  if (entry.size > MAX_UPLOAD_BYTES) {
    return c.json({ error: 'ขนาดไฟล์เกินกำหนด (สูงสุด 5MB)' }, 400);
  }

  const baseMime = normalizeMime(entry.type);
  const ext = ALLOWED_MIME[baseMime];
  if (!ext) {
    return c.json(
      { error: 'อนุญาตเฉพาะรูปภาพ JPG, PNG, WebP หรือ GIF เท่านั้น (สูงสุด 5MB)' },
      400
    );
  }

  // Validate Magic Bytes using only the first 32 bytes (avoids double-buffering the whole file)
  const headBuf = await entry.slice(0, 32).arrayBuffer();
  if (!matchesMagicBytes(baseMime, new Uint8Array(headBuf))) {
    return c.json({ error: 'เนื้อหาไฟล์ไม่ตรงกับประเภทไฟล์ที่ระบุ' }, 400);
  }

  const canonicalMime = baseMime;
  // Separate R2 prefixes (`branding/` vs `chat/`) so R2 Lifecycle Rules can safely expire chat media without deleting logos/welcome/FAQ assets
  const rawPurpose = formData.get('purpose');
  const wantsBranding = !customerRoomId && typeof rawPurpose === 'string' && rawPurpose.trim() === 'branding';
  const canUploadBranding =
    Boolean(authedAdmin) &&
    (authedAdmin!.accountRole === 'superadmin' ||
      hasPermission(authedAdmin!, 'canManageCanned') ||
      hasPermission(authedAdmin!, 'canSendLineBroadcast'));
  if (wantsBranding && !canUploadBranding) {
    return c.json({ error: 'ไม่มีสิทธิ์อัปโหลดไฟล์ประเภทแบรนด์หรือสื่อถาวร' }, 403);
  }
  const isBrandingUpload = wantsBranding && canUploadBranding;
  const prefix = isBrandingUpload ? 'branding' : 'chat';
  const key = `${prefix}/${crypto.randomUUID()}${ext}`;
  // Pass File/Blob directly to R2 without allocating a duplicate ArrayBuffer in Worker memory
  await c.env.UPLOADS.put(key, entry, {
    httpMetadata: {
      contentType: canonicalMime,
      cacheControl: 'public, max-age=31536000, immutable',
    },
  });

  const originalName = (entry.name || key).slice(0, 180);
  // Serve both branding and chat images directly via R2 Custom Domain (0 Worker Reqs) when PUBLIC_MEDIA_ORIGIN is configured
  const publicUrl = resolvePublicMediaUrl(c.env, key);
  return c.json({
    url: publicUrl,
    size: entry.size,
    mimeType: canonicalMime,
    originalName,
    isImage: Boolean(IMAGE_MIME[canonicalMime]),
  });
});

app.post('/api/widget/session', async (c) => {
  const body = await readJsonBody(c);
  const { firstName, lastName, phone, categoryId, forceNewRoom, resumeOnly } = body;
  const sessionToken =
    typeof body.sessionToken === 'string' && body.sessionToken.trim()
      ? body.sessionToken.trim()
      : (c.req.header('x-customer-token') || '').trim();

  const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
  const verifiedExisting = sessionToken ? await verifyCustomerSessionToken(secret, sessionToken) : null;

  if (Boolean(resumeOnly)) {
    if (!verifiedExisting) {
      return c.json({ hasActiveRoom: false });
    }
    const resumed = await startOrResumeWidgetSession(c.env.DB, {
      categoryId: typeof categoryId === 'string' ? categoryId : 'cat_general',
      resumeOnly: true,
      sessionToken,
      signingSecret: secret,
    });
    if (!resumed.hasActiveRoom || !resumed.session) {
      return c.json({ hasActiveRoom: false });
    }
    return c.json(resumed.session);
  }

  if (
    !verifiedExisting &&
    (typeof firstName !== 'string' ||
      !firstName.trim() ||
      typeof lastName !== 'string' ||
      !lastName.trim() ||
      typeof phone !== 'string' ||
      !phone.trim())
  ) {
    return c.json({ error: 'กรุณากรอกชื่อ นามสกุล และเบอร์โทรศัพท์ให้ครบถ้วน' }, 400);
  }
  const result = await startOrResumeWidgetSession(c.env.DB, {
    firstName: typeof firstName === 'string' ? firstName : undefined,
    lastName: typeof lastName === 'string' ? lastName : undefined,
    phone: typeof phone === 'string' ? phone : undefined,
    categoryId: typeof categoryId === 'string' ? categoryId : 'cat_general',
    forceNewRoom: Boolean(forceNewRoom),
    sessionToken: sessionToken || undefined,
    signingSecret: secret,
  });
  if (!result.hasActiveRoom || !result.session) {
    return c.json({ hasActiveRoom: false });
  }
  if (result.isNewRoom) {
    // Delta 1-room broadcast (passes newly created room directly -> 0 full-list scans!)
    runHubAsync(c, () => getHub(c.env).notifyQueueUpdated(result.session.room.id, result.session.room));
  }
  return c.json(result.session);
});

// Cursor pagination for older messages in Web Widget
app.get('/api/widget/rooms/:id/messages', async (c) => {
  const roomId = c.req.param('id');
  const customerToken = (c.req.header('x-customer-token') || '').trim();
  const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
  const verified = await verifyCustomerSessionToken(secret, customerToken);
  if (!verified || verified.rid !== roomId) {
    return c.json({ error: 'ไม่สามารถยืนยันตัวตนเซสชันแชตได้' }, 403);
  }
  const before = Number(c.req.query('before') || '0');
  const beforeId = (c.req.query('beforeId') || '').trim() || null;
  const limit = Number(c.req.query('limit') || '50');
  if (!Number.isFinite(before) || before <= 0) {
    return c.json({ messages: [], hasMoreMessages: false });
  }
  const page = await getCustomerMessagesSince(getReadDb(c.env.DB), verified.cid, verified.since, {
    limit,
    beforeTs: before,
    beforeId,
  });
  return c.json(page);
});

// Dedicated customer widget HTTP fallback endpoint (allows Cloudflare Access to protect /api/rooms/*)
app.post('/api/widget/rooms/:id/messages', async (c) => {
  const roomId = c.req.param('id');
  const room = await getRoomById(c.env.DB, roomId);
  if (!room) {
    return c.json({ error: 'ไม่พบห้องแชต' }, 404);
  }
  const body = await readJsonBody(c);
  const customerToken =
    (c.req.header('x-customer-token') || '').trim() ||
    (typeof body.sessionToken === 'string' ? body.sessionToken.trim() : '');
  const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
  const verified = await verifyCustomerSessionToken(secret, customerToken);
  const senderId = typeof body.senderId === 'string' ? body.senderId.trim() : '';

  if (!verified || verified.rid !== room.id || verified.cid !== room.customerId || (senderId && senderId !== room.customerId)) {
    return c.json({ error: 'ไม่สามารถยืนยันตัวตนผู้ส่งข้อความได้' }, 403);
  }
  if (room.status === 'resolved') {
    return c.json({ error: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่' }, 400);
  }

  const content = String(body.content ?? '');
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl : null;
  const attachmentUrl = typeof body.attachmentUrl === 'string' ? body.attachmentUrl : null;
  if (attachmentUrl) {
    return c.json({ error: 'ระบบรองรับเฉพาะการส่งข้อความและรูปภาพเท่านั้น' }, 400);
  }
  if (!content.trim() && !imageUrl) {
    return c.json({ error: 'กรุณาระบุข้อความหรือรูปภาพ' }, 400);
  }

  const saved = await saveMessage(c.env.DB, {
    id: typeof body.clientMessageId === 'string' ? body.clientMessageId : undefined,
    roomId: room.id,
    customerId: room.customerId,
    senderType: 'customer',
    senderId: room.customerId,
    senderName: room.customer?.fullName || (typeof body.senderName === 'string' ? body.senderName : 'ลูกค้า'),
    content,
    imageUrl,
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    isInternal: false,
    mentionedAdminIds: [],
    preloadedRoom: room,
    publicMediaOrigin: getPublicMediaOrigin(c.env),
  });
  runHubAsync(c, () => getHub(c.env).notifyMessageCreated(saved.message, saved.room));
  return c.json({ ...saved, room: sanitizeRoomForCustomer(saved.room) }, 201);
});

// Customer explicitly ends & leaves the chat room from Web Widget (notifies admins in real time)
app.post('/api/widget/rooms/:id/end', async (c) => {
  const roomId = c.req.param('id');
  const room = await getRoomById(c.env.DB, roomId);
  if (!room) {
    return c.json({ error: 'ไม่พบห้องแชต' }, 404);
  }
  const body = await readJsonBody(c);
  const customerToken =
    (c.req.header('x-customer-token') || '').trim() ||
    (typeof body.sessionToken === 'string' ? body.sessionToken.trim() : '');
  const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
  const verified = await verifyCustomerSessionToken(secret, customerToken);

  if (!verified || verified.rid !== room.id || verified.cid !== room.customerId) {
    return c.json({ error: 'ไม่สามารถยืนยันตัวตนเซสชันแชตได้' }, 403);
  }

  const result = await resolveRoomByCustomer(c.env.DB, room.id, room.customerId);
  if (!result) {
    return c.json({ error: 'ไม่พบห้องแชต' }, 404);
  }
  if (!result.alreadyResolved && result.systemMessage) {
    runHubAsync(c, () => getHub(c.env).notifyRoomAction(result.systemMessage!, result.room));
  }
  return c.json({
    ok: true,
    alreadyResolved: result.alreadyResolved,
    room: sanitizeRoomForCustomer(result.room),
    systemMessage: result.systemMessage,
  });
});

app.get('/api/widget/bootstrap', (c) =>
  servePublicJsonCached(c, '/api/widget/bootstrap', async () => {
    const boot = await getDemoBootstrapData(getReadDb(c.env.DB));
    return {
      siteSettings: boot.settings,
      categories: boot.categories,
      faqs: boot.faqs,
    };
  })
);

app.get('/api/categories', (c) =>
  servePublicJsonCached(c, '/api/categories', () => listCategories(getReadDb(c.env.DB)))
);

app.get('/api/settings/public', (c) =>
  servePublicJsonCached(c, '/api/settings/public', () => getSiteSettings(getReadDb(c.env.DB)))
);

app.get('/api/faqs/public', (c) =>
  servePublicJsonCached(c, '/api/faqs/public', () => listFaqs(getReadDb(c.env.DB), true))
);

// --- Site Settings (Superadmin) ---
app.patch('/api/settings/site', requireAuth, requireSuperadmin, async (c) => {
  const body = await readJsonBody(c);
  const result = await updateSiteSettings(c.env.DB, {
    siteName: typeof body.siteName === 'string' ? body.siteName : undefined,
    logoUrl: body.logoUrl === null || typeof body.logoUrl === 'string' ? body.logoUrl : undefined,
    primaryColor: typeof body.primaryColor === 'string' ? body.primaryColor : undefined,
    secondaryColor: typeof body.secondaryColor === 'string' ? body.secondaryColor : undefined,
    welcomeEnabled: typeof body.welcomeEnabled === 'boolean' ? body.welcomeEnabled : undefined,
    welcomeMessage: typeof body.welcomeMessage === 'string' ? body.welcomeMessage : undefined,
    welcomeImageUrl:
      body.welcomeImageUrl === null || typeof body.welcomeImageUrl === 'string' ? body.welcomeImageUrl : undefined,
    welcomeImages: Array.isArray(body.welcomeImages)
      ? body.welcomeImages.filter((u): u is string => typeof u === 'string')
      : undefined,
    welcomeBlocks: Array.isArray(body.welcomeBlocks) ? (body.welcomeBlocks as any) : undefined,
    businessHours:
      body.businessHours && typeof body.businessHours === 'object' ? (body.businessHours as any) : undefined,
    slaWarningMinutes: typeof body.slaWarningMinutes === 'number' ? body.slaWarningMinutes : undefined,
    slaBreachMinutes: typeof body.slaBreachMinutes === 'number' ? body.slaBreachMinutes : undefined,
    autoAssignEnabled: typeof body.autoAssignEnabled === 'boolean' ? body.autoAssignEnabled : undefined,
  });
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/settings/public'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifySettingsUpdated());
  return c.json(result.siteSettings);
});

// --- Authentication & Profile ---
app.get('/api/auth/status', (c) => {
  const ts = getTurnstileConfig(c.env);
  return c.json({
    ...getAuthStatus(getAuthOverrides(c.env)),
    turnstileEnabled: ts.enabled,
    turnstileSiteKey: ts.enabled ? ts.siteKey : null,
  });
});

app.post('/api/auth/login', async (c) => {
  const body = await readJsonBody(c);
  const ts = getTurnstileConfig(c.env);
  if (ts.misconfigured) {
    console.error(JSON.stringify({ message: 'turnstile_misconfigured' }));
    return c.json({ error: 'ระบบยืนยันตัวตนป้องกันบอตตั้งค่าไม่ครบถ้วน กรุณาติดต่อผู้ดูแลระบบ' }, 503);
  }
  if (ts.enabled) {
    const rawToken =
      typeof body.turnstileToken === 'string'
        ? body.turnstileToken.trim()
        : typeof body['cf-turnstile-response'] === 'string'
          ? body['cf-turnstile-response'].trim()
          : '';
    const check = await verifyTurnstileLogin(c, ts, rawToken);
    if (!check.ok) {
      return c.json({ error: check.error }, 403);
    }
  }
  const result = await loginAdmin(
    c.env.DB,
    String(body.username ?? ''),
    String(body.password ?? ''),
    getAuthOverrides(c.env)
  );
  if (!result.ok) {
    return c.json({ error: result.error }, 401);
  }
  c.header('Set-Cookie', buildSessionCookie(c, result.token));
  return c.json({ token: result.token, admin: result.admin });
});

app.get('/api/auth/me', async (c) => {
  // Always verify /api/auth/me authoritatively against D1 (bypassing 20s isolate cache)
  // so logout/password-change/admin-delete is reflected immediately across sibling Edge isolates.
  const bearer = extractBearerToken(c);
  const token = bearer || extractCookieToken(c);
  if (!token) {
    return c.json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' }, 401);
  }
  const admin = await getAdminBySessionToken(c.env.DB, token);
  if (!admin) {
    invalidateSessionCache({ token });
    return c.json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' }, 401);
  }
  // Never echo raw HttpOnly session token in JSON response
  return c.json({ admin });
});

app.patch('/api/auth/profile', requireAuth, async (c) => {
  const body = await readJsonBody(c);
  const updated = await updateOwnProfile(c.env.DB, c.get('admin').id, {
    displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
    status:
      body.status === 'online' || body.status === 'busy' || body.status === 'offline' ? body.status : undefined,
    name: typeof body.name === 'string' ? body.name : undefined,
  });
  if (!updated) {
    return c.json({ error: 'ไม่พบข้อมูลบัญชี' }, 404);
  }
  invalidateSessionCache({ adminId: updated.id });
  runHubAsync(c, () => getHub(c.env).notifyAdminsUpdated());
  return c.json({ admin: updated });
});

app.post('/api/auth/change-password', requireAuth, async (c) => {
  const body = await readJsonBody(c);
  const adminId = c.get('admin').id;
  const result = await changeOwnPassword(
    c.env.DB,
    adminId,
    String(body.currentPassword ?? ''),
    String(body.newPassword ?? ''),
    getAuthOverrides(c.env)
  );
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  invalidateSessionCache({ adminId });
  // Disconnect all other active WebSocket sessions for this admin immediately
  await getHub(c.env)
    .revokeAdminSockets(adminId, result.tokenHash)
    .catch(() => {});
  c.header('Set-Cookie', buildSessionCookie(c, result.token));
  return c.json({ token: result.token, admin: result.admin });
});

app.post('/api/auth/logout', async (c) => {
  const bearer = extractBearerToken(c);
  const cookie = bearer ? null : extractCookieToken(c);
  if (!bearer && cookie && !isSameOriginOrCustomHeader(c)) {
    return c.json({ error: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา' }, 403);
  }
  const token = bearer || cookie;
  if (token) {
    invalidateSessionCache({ token });
    const tokenHash = await revokeSession(c.env.DB, token);
    await getHub(c.env)
      .revokeSessionSockets(tokenHash)
      .catch(() => {});
  }
  c.header('Set-Cookie', buildClearSessionCookie(c));
  return c.json({ ok: true });
});

// --- Categories CRUD ---
app.post('/api/categories', requireAuth, requirePermission('canManageCategories'), async (c) => {
  const body = await readJsonBody(c);
  const name = body.name;
  if (typeof name !== 'string' || !name.trim()) {
    return c.json({ error: 'กรุณาระบุชื่อหมวดหมู่' }, 400);
  }
  const created = await createCategory(c.env.DB, {
    name,
    description: String(body.description ?? ''),
    color: String(body.color ?? '#4F46E5'),
  });
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/categories'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyCategoriesUpdated());
  return c.json(created, 201);
});

app.patch('/api/categories/:id', requireAuth, requirePermission('canManageCategories'), async (c) => {
  const body = await readJsonBody(c);
  const updated = await updateCategory(c.env.DB, c.req.param('id'), {
    name: typeof body.name === 'string' ? body.name : undefined,
    description: typeof body.description === 'string' ? body.description : undefined,
    color: typeof body.color === 'string' ? body.color : undefined,
  });
  if (!updated) {
    return c.json({ error: 'ไม่พบหมวดหมู่' }, 404);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/categories'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyCategoriesUpdated());
  return c.json(updated);
});

app.delete('/api/categories/:id', requireAuth, requirePermission('canManageCategories'), async (c) => {
  const result = await deleteCategory(c.env.DB, c.req.param('id'));
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/categories'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyCategoriesUpdated());
  return c.json({ ok: true });
});

// --- Admins & RBAC ---
app.get('/api/admins', requireAuth, async (c) => {
  return c.json(await listAdmins(c.env.DB));
});

app.post('/api/admins', requireAuth, requireSuperadmin, async (c) => {
  const body = await readJsonBody(c);
  const username = String(body.username ?? '');
  const name = String(body.name ?? '');
  if (!username.trim() || !name.trim()) {
    return c.json({ error: 'กรุณาระบุชื่อและชื่อผู้ใช้ (Username)' }, 400);
  }
  const result = await createAdmin(c.env.DB, {
    username,
    name,
    displayName: String(body.displayName ?? ''),
    role: String(body.role ?? 'เจ้าหน้าที่ซัพพอร์ต'),
    accountRole: body.accountRole === 'superadmin' ? 'superadmin' : 'admin',
    password: String(body.password ?? ''),
    status: body.status === 'busy' || body.status === 'offline' ? body.status : 'online',
    categoryIds: Array.isArray(body.categoryIds) ? body.categoryIds.map(String) : [],
    permissions: body.permissions && typeof body.permissions === 'object' ? (body.permissions as any) : {},
    avatarColor: String(body.avatarColor ?? '#4F46E5'),
  });
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  runHubAsync(c, () => getHub(c.env).notifyAdminsUpdated());
  return c.json(result.admin, 201);
});

app.patch('/api/admins/:id', requireAuth, requireSuperadmin, async (c) => {
  const body = await readJsonBody(c);
  const targetId = c.req.param('id');
  if (targetId === c.get('admin').id && body.accountRole === 'admin') {
    return c.json({ error: 'ไม่สามารถลดระดับบัญชี Superadmin ของตนเองได้' }, 400);
  }
  const rawPerms = body.permissions && typeof body.permissions === 'object' ? (body.permissions as Record<string, unknown>) : null;
  const safePerms: Partial<AdminPermissions> | undefined = rawPerms
    ? {
        ...(typeof rawPerms.canViewAllCategories === 'boolean' ? { canViewAllCategories: rawPerms.canViewAllCategories } : {}),
        ...(typeof rawPerms.canTransferChat === 'boolean' ? { canTransferChat: rawPerms.canTransferChat } : {}),
        ...(typeof rawPerms.canManageTags === 'boolean' ? { canManageTags: rawPerms.canManageTags } : {}),
        ...(typeof rawPerms.canManageCanned === 'boolean' ? { canManageCanned: rawPerms.canManageCanned } : {}),
        ...(typeof rawPerms.canViewCustomers === 'boolean' ? { canViewCustomers: rawPerms.canViewCustomers } : {}),
        ...(typeof rawPerms.canExportCustomers === 'boolean' ? { canExportCustomers: rawPerms.canExportCustomers } : {}),
        ...(typeof rawPerms.canViewAnalytics === 'boolean' ? { canViewAnalytics: rawPerms.canViewAnalytics } : {}),
        ...(typeof rawPerms.canAccessEmbedDemo === 'boolean' ? { canAccessEmbedDemo: rawPerms.canAccessEmbedDemo } : {}),
        ...(typeof rawPerms.canManageCategories === 'boolean' ? { canManageCategories: rawPerms.canManageCategories } : {}),
        ...(typeof rawPerms.canManageLineChannel === 'boolean' ? { canManageLineChannel: rawPerms.canManageLineChannel } : {}),
        ...(typeof rawPerms.canSendLineBroadcast === 'boolean' ? { canSendLineBroadcast: rawPerms.canSendLineBroadcast } : {}),
      }
    : undefined;

  const result = await updateAdmin(c.env.DB, targetId, {
    username: typeof body.username === 'string' ? body.username : undefined,
    name: typeof body.name === 'string' ? body.name : undefined,
    displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
    role: typeof body.role === 'string' ? body.role : undefined,
    accountRole:
      body.accountRole === 'superadmin' || body.accountRole === 'admin' ? body.accountRole : undefined,
    password: typeof body.password === 'string' ? body.password : undefined,
    status:
      body.status === 'online' || body.status === 'busy' || body.status === 'offline' ? body.status : undefined,
    categoryIds: Array.isArray(body.categoryIds) ? body.categoryIds.map(String) : undefined,
    permissions: safePerms,
    avatarColor: typeof body.avatarColor === 'string' ? body.avatarColor : undefined,
  });
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  invalidateSessionCache({ adminId: targetId });
  if (result.revokedSessions) {
    await getHub(c.env)
      .revokeAdminSockets(targetId)
      .catch(() => {});
  }
  runHubAsync(c, () => getHub(c.env).notifyAdminsUpdated());
  return c.json(result.admin);
});

app.delete('/api/admins/:id', requireAuth, requireSuperadmin, async (c) => {
  const targetId = c.req.param('id');
  if (targetId === c.get('admin').id) {
    return c.json({ error: 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้' }, 400);
  }
  const result = await deleteAdmin(c.env.DB, targetId);
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  invalidateSessionCache({ adminId: targetId });
  await getHub(c.env)
    .revokeAdminSockets(targetId)
    .catch(() => {});
  runHubAsync(c, async () => {
    const hub = getHub(c.env);
    await hub.notifyAdminsUpdated();
    if (result.requeuedRoomIds && result.requeuedRoomIds.length > 0) {
      await hub.notifyRoomsRequeued(result.requeuedRoomIds);
    }
  });
  return c.json({ ok: true });
});

// --- Tags & Customer Tags ---
app.get('/api/tags', requireAuth, async (c) => {
  return c.json(await listTags(c.env.DB));
});

app.post('/api/tags', requireAuth, requirePermission('canManageTags'), async (c) => {
  const body = await readJsonBody(c);
  const name = String(body.name ?? '');
  if (!name.trim()) {
    return c.json({ error: 'กรุณาระบุชื่อแท็ก' }, 400);
  }
  const tag = await createTag(c.env.DB, { name, color: String(body.color ?? '#4F46E5') });
  runHubAsync(c, () => getHub(c.env).notifyTagsUpdated());
  return c.json(tag, 201);
});

app.delete('/api/tags/:id', requireAuth, requirePermission('canManageTags'), async (c) => {
  await deleteTag(c.env.DB, c.req.param('id'));
  runHubAsync(c, () => getHub(c.env).notifyTagsUpdated());
  return c.json({ ok: true });
});

app.put('/api/customers/:id/tags', requireAuth, requirePermission('canManageTags'), async (c) => {
  const customerId = c.req.param('id');
  const allowed = await canAdminAccessCustomer(c.env.DB, c.get('admin'), customerId);
  if (!allowed) {
    return c.json({ error: 'ไม่มีสิทธิ์จัดการแท็กลูกค้าในหมวดหมู่นี้' }, 403);
  }
  const body = await readJsonBody(c);
  const tagIds = Array.isArray(body.tagIds) ? body.tagIds.map(String) : [];
  const tags = await setCustomerTags(c.env.DB, customerId, tagIds);
  runHubAsync(c, () => getHub(c.env).notifyTagsUpdated(customerId));
  return c.json({ tags });
});

// --- Customer Directory, History & CSV/Excel Export ---
app.get('/api/customers', requireAuth, requirePermission('canViewCustomers'), async (c) => {
  const q = c.req.query('q') || '';
  const tagId = c.req.query('tagId') || 'all';
  const categoryId = c.req.query('categoryId') || 'all';
  const channel = c.req.query('channel') || 'all';
  const searchMessages = c.req.query('searchMessages') === '1';
  const limit = Number(c.req.query('limit') || '50');
  const offset = Number(c.req.query('offset') || '0');
  return c.json(
    await listCustomerDirectory(getReadDb(c.env.DB), { q, tagId, categoryId, channel, searchMessages, limit, offset }, c.get('admin'))
  );
});

app.get('/api/customers/export', requireAuth, requirePermission('canExportCustomers'), async (c) => {
  const q = c.req.query('q') || '';
  const tagId = c.req.query('tagId') || 'all';
  const categoryId = c.req.query('categoryId') || 'all';
  const channel = c.req.query('channel') || 'all';

  const colMap = new Map(CUSTOMER_EXPORT_COLUMNS.map((col) => [col.key, col]));
  const rawFields = (c.req.query('fields') || '').trim();
  let selectedCols = CUSTOMER_EXPORT_COLUMNS.filter((col) => col.defaultSelected);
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
      return c.json({ error: 'กรุณาเลือกคอลัมน์อย่างน้อย 1 รายการก่อนส่งออก' }, 400);
    }
    selectedCols = picked;
  }

  const STATUS_THAI: Record<string, string> = {
    queued: 'รอรับแชต',
    active: 'กำลังดูแล',
    resolved: 'ปิดเคสแล้ว',
  };

  const getCellValue = (item: CustomerDirectoryItem, key: CustomerExportField): string | number => {
    switch (key) {
      case 'fullName':
        return item.fullName || `${item.firstName} ${item.lastName}`.trim();
      case 'phone':
        return item.phone;
      case 'channelType':
        return item.channelType === 'line'
          ? item.lineChannelName
            ? `LINE (${item.lineChannelName})`
            : 'LINE OA'
          : 'แชตหน้าเว็บ';
      case 'lineDisplayName':
        return item.lineDisplayName || '';
      case 'notes':
        return item.notes || '';
      case 'tags':
        return item.tags.map((t) => t.name).join(' / ');
      case 'lastCategoryName':
        return item.lastCategoryName;
      case 'lastRoomStatus':
        return item.lastRoomStatus ? STATUS_THAI[item.lastRoomStatus] || item.lastRoomStatus : '-';
      case 'totalRooms':
        return item.totalRooms;
      case 'totalMessages':
        return item.totalMessages;
      case 'createdAt':
        return formatDateForExport(item.createdAt);
      case 'lastSeenAt':
        return formatDateForExport(item.lastSeenAt);
      case 'id':
        return item.id;
    }
  };

  const rows = await listCustomerDirectory(getReadDb(c.env.DB), { q, tagId, categoryId, channel, limit: 5000 }, c.get('admin'));
  const stamp = new Date().toISOString().slice(0, 10);

  const headers = selectedCols.map((col) => col.label);
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const item of rows) {
    lines.push(selectedCols.map((col) => getCellValue(item, col.key)).map(escapeCsvCell).join(','));
  }
  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="zzchat-customers-${stamp}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  });
});

app.get('/api/customers/:id/history', requireAuth, requirePermission('canViewCustomers'), async (c) => {
  const limit = Number(c.req.query('limit') || '50');
  const detail = await getCustomerDetailHistory(getReadDb(c.env.DB), c.req.param('id'), c.get('admin'), { limit });
  if (!detail) {
    return c.json({ error: 'ไม่พบข้อมูลลูกค้า' }, 404);
  }
  if (detail.forbidden) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงประวัติลูกค้าในหมวดหมู่นี้' }, 403);
  }
  return c.json({
    customer: detail.customer,
    pastRooms: detail.pastRooms,
    messages: detail.messages,
    hasMoreMessages: detail.hasMoreMessages,
  });
});

app.get('/api/customers/:id/messages', requireAuth, requirePermission('canViewCustomers'), async (c) => {
  const admin = c.get('admin');
  const customerId = c.req.param('id');
  const allowed = await canAdminAccessCustomer(c.env.DB, admin, customerId);
  if (!allowed) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงประวัติลูกค้าในหมวดหมู่นี้' }, 403);
  }
  const before = Number(c.req.query('before') || '0');
  const beforeId = (c.req.query('beforeId') || '').trim() || null;
  const limit = Number(c.req.query('limit') || '50');
  if (!Number.isFinite(before) || before <= 0) {
    return c.json({ messages: [], hasMoreMessages: false });
  }
  return c.json(
    await getCustomerMessagesBefore(getReadDb(c.env.DB), customerId, before, {
      limit,
      includeInternal: true,
      beforeId,
      forAdmin: admin,
    })
  );
});

app.patch('/api/customers/:id', requireAuth, requirePermission('canViewCustomers'), async (c) => {
  const body = await readJsonBody(c);
  const result = await updateCustomerProfile(
    c.env.DB,
    c.req.param('id'),
    {
      firstName: typeof body.firstName === 'string' ? body.firstName : undefined,
      lastName: typeof body.lastName === 'string' ? body.lastName : undefined,
      phone: typeof body.phone === 'string' ? body.phone : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
    },
    c.get('admin')
  );
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  runHubAsync(c, () => getHub(c.env).notifyCustomerRoomsUpdated(c.req.param('id')));
  return c.json({ customer: result.customer });
});

// --- Canned Responses ---
app.get('/api/canned-responses', requireAuth, async (c) => {
  return c.json(await listCannedResponses(c.env.DB));
});

app.post('/api/canned-responses', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const body = await readJsonBody(c);
  const shortcut = typeof body.shortcut === 'string' ? body.shortcut : '';
  const title = typeof body.title === 'string' ? body.title : '';
  const content = typeof body.content === 'string' ? body.content : '';
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl : null;
  if (!shortcut.trim() || !title.trim() || (!content.trim() && !imageUrl)) {
    return c.json({ error: 'กรุณากรอกคีย์ลัด หัวข้อ และข้อความหรือรูปภาพให้ครบถ้วน' }, 400);
  }
  const created = await createCannedResponse(c.env.DB, {
    shortcut,
    title,
    content,
    categoryId: typeof body.categoryId === 'string' ? body.categoryId : null,
    imageUrl,
  });
  runHubAsync(c, () => getHub(c.env).notifyCannedUpdated());
  return c.json(created, 201);
});

app.patch('/api/canned-responses/:id', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const body = await readJsonBody(c);
  const updated = await updateCannedResponse(c.env.DB, c.req.param('id'), {
    shortcut: typeof body.shortcut === 'string' ? body.shortcut : undefined,
    title: typeof body.title === 'string' ? body.title : undefined,
    content: typeof body.content === 'string' ? body.content : undefined,
    categoryId: body.categoryId === null || typeof body.categoryId === 'string' ? body.categoryId : undefined,
    imageUrl: body.imageUrl === null || typeof body.imageUrl === 'string' ? body.imageUrl : undefined,
  });
  if (!updated) {
    return c.json({ error: 'ไม่พบข้อความตอบกลับด่วน' }, 404);
  }
  runHubAsync(c, () => getHub(c.env).notifyCannedUpdated());
  return c.json(updated);
});

app.delete('/api/canned-responses/:id', requireAuth, requirePermission('canManageCanned'), async (c) => {
  await deleteCannedResponse(c.env.DB, c.req.param('id'));
  runHubAsync(c, () => getHub(c.env).notifyCannedUpdated());
  return c.json({ ok: true });
});

// --- FAQs ---
app.get('/api/faqs', requireAuth, async (c) => {
  return c.json(await listFaqs(c.env.DB, false));
});

app.post('/api/faqs', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const body = await readJsonBody(c);
  const result = await createFaq(c.env.DB, {
    question: typeof body.question === 'string' ? body.question : '',
    answer: typeof body.answer === 'string' ? body.answer : '',
    imageUrls: Array.isArray(body.imageUrls)
      ? body.imageUrls.filter((u): u is string => typeof u === 'string')
      : [],
    isActive: typeof body.isActive === 'boolean' ? body.isActive : true,
  });
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/faqs/public'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyFaqsUpdated());
  return c.json(result.faq, 201);
});

app.put('/api/faqs/reorder', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const body = await readJsonBody(c);
  if (!Array.isArray(body.ids)) {
    return c.json({ error: 'รูปแบบรายการจัดเรียงไม่ถูกต้อง' }, 400);
  }
  const faqs = await reorderFaqs(
    c.env.DB,
    body.ids.filter((id): id is string => typeof id === 'string')
  );
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/faqs/public'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyFaqsUpdated());
  return c.json(faqs);
});

app.patch('/api/faqs/:id', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const body = await readJsonBody(c);
  const result = await updateFaq(c.env.DB, c.req.param('id'), {
    question: typeof body.question === 'string' ? body.question : undefined,
    answer: typeof body.answer === 'string' ? body.answer : undefined,
    imageUrls: Array.isArray(body.imageUrls)
      ? body.imageUrls.filter((u): u is string => typeof u === 'string')
      : undefined,
    isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
    sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : undefined,
  });
  if (!result.ok) {
    return c.json({ error: result.error }, 400);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/faqs/public'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyFaqsUpdated());
  return c.json(result.faq);
});

app.delete('/api/faqs/:id', requireAuth, requirePermission('canManageCanned'), async (c) => {
  const removed = await deleteFaq(c.env.DB, c.req.param('id'));
  if (!removed) {
    return c.json({ error: 'ไม่พบคำถามที่พบบ่อยที่ต้องการลบ' }, 404);
  }
  waitUntilSafe(c, Promise.all([purgePublicApiCache(c, '/api/faqs/public'), purgePublicApiCache(c, '/api/widget/bootstrap')]));
  runHubAsync(c, () => getHub(c.env).notifyFaqsUpdated());
  return c.json({ ok: true });
});

// --- Rooms, Pins, Mutes & HTTP Fallback ---
app.get('/api/rooms', requireAuth, async (c) => {
  return c.json(await listRooms(c.env.DB, 'all', c.get('admin')));
});

app.get('/api/rooms/:id', requireAuth, async (c) => {
  const admin = c.get('admin');
  const limit = Number(c.req.query('limit') || '50');
  const detail = await getRoomDetailBundle(getReadDb(c.env.DB), c.req.param('id'), admin, { limit });
  if (!detail) {
    return c.json({ error: 'ไม่พบห้องแชท' }, 404);
  }
  if (detail.forbidden) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทในหมวดหมู่นี้' }, 403);
  }
  return c.json({
    room: detail.room,
    messages: detail.messages,
    hasMoreMessages: detail.hasMoreMessages,
    pastRooms: detail.pastRooms,
    handoffLogs: detail.handoffLogs,
  });
});

// Cursor pagination for loading older messages in Admin Inbox
app.get('/api/rooms/:id/messages', requireAuth, async (c) => {
  const admin = c.get('admin');
  const room = await getRoomById(c.env.DB, c.req.param('id'));
  if (!room) {
    return c.json({ error: 'ไม่พบห้องแชท' }, 404);
  }
  if (!canAdminAccessRoom(admin, room)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทในหมวดหมู่นี้' }, 403);
  }
  const before = Number(c.req.query('before') || '0');
  const beforeId = (c.req.query('beforeId') || '').trim() || null;
  const limit = Number(c.req.query('limit') || '50');
  if (!Number.isFinite(before) || before <= 0) {
    return c.json({ messages: [], hasMoreMessages: false });
  }
  return c.json(
    await getCustomerMessagesBefore(getReadDb(c.env.DB), room.customerId, before, {
      limit,
      includeInternal: true,
      beforeId,
      forAdmin: admin,
    })
  );
});

app.post('/api/rooms/:id/pin', requireAuth, async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' }, 403);
  }
  const result = await toggleRoomPin(c.env.DB, admin.id, roomId);
  runHubAsync(c, () => getHub(c.env).notifyPinsUpdated(admin.id));
  return c.json(result);
});

app.get('/api/pins', requireAuth, async (c) => {
  return c.json({ pinnedRoomIds: await getPinnedRoomIds(c.env.DB, c.get('admin').id) });
});

app.post('/api/rooms/:id/mute', requireAuth, async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' }, 403);
  }
  const result = await toggleRoomMute(c.env.DB, admin.id, roomId);
  runHubAsync(c, () => getHub(c.env).notifyMutesUpdated(admin.id));
  return c.json(result);
});

app.get('/api/mutes', requireAuth, async (c) => {
  return c.json({ mutedRoomIds: await getMutedRoomIds(c.env.DB, c.get('admin').id) });
});

app.post('/api/rooms/:id/messages', async (c) => {
  const room = await getRoomById(c.env.DB, c.req.param('id'));
  if (!room) {
    return c.json({ error: 'ไม่พบห้องแชต' }, 404);
  }
  const body = await readJsonBody(c);
  const senderType = body.senderType === 'admin' ? 'admin' : 'customer';
  const senderId = typeof body.senderId === 'string' ? body.senderId : null;
  const senderName = typeof body.senderName === 'string' ? body.senderName : 'ลูกค้า';
  const content = String(body.content ?? '');
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl : null;
  const attachmentUrl = typeof body.attachmentUrl === 'string' ? body.attachmentUrl : null;
  const attachmentName = typeof body.attachmentName === 'string' ? body.attachmentName : null;
  const attachmentMime = typeof body.attachmentMime === 'string' ? body.attachmentMime : null;
  const attachmentSize = typeof body.attachmentSize === 'number' ? body.attachmentSize : null;
  const isInternal = Boolean(body.isInternal);
  const mentionedAdminIds = Array.isArray(body.mentionedAdminIds) ? body.mentionedAdminIds.map(String) : [];
  const clientMessageId = typeof body.clientMessageId === 'string' ? body.clientMessageId : undefined;

  if (attachmentUrl) {
    return c.json({ error: 'ระบบรองรับเฉพาะการส่งข้อความและรูปภาพเท่านั้น' }, 400);
  }
  if (!content.trim() && !imageUrl) {
    return c.json({ error: 'กรุณาระบุข้อความหรือรูปภาพ' }, 400);
  }

  if (senderType === 'admin') {
    const bearer = extractBearerToken(c);
    const cookie = bearer ? null : extractCookieToken(c);
    const token = bearer || cookie;
    if (!bearer && cookie && !isSameOriginOrCustomHeader(c)) {
      return c.json({ error: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา' }, 403);
    }
    const admin = token ? await getCachedAdminByToken(c.env.DB, token) : null;
    if (!admin) {
      return c.json({ error: 'กรุณาเข้าสู่ระบบ' }, 401);
    }
    if (!canAdminAccessRoom(admin, room)) {
      return c.json({ error: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชตนี้' }, 403);
    }
    const saved = await saveMessage(c.env.DB, {
      id: clientMessageId,
      roomId: room.id,
      customerId: room.customerId,
      senderType: 'admin',
      senderId: admin.id,
      senderName: getCustomerVisibleAdminName(admin),
      content,
      imageUrl,
      attachmentUrl: null,
      attachmentName: null,
      attachmentMime: null,
      attachmentSize: null,
      isInternal,
      mentionedAdminIds,
      channelType: room.channelType || 'web',
      skipAdminLookup: true,
      preloadedRoom: room,
      publicMediaOrigin: getPublicMediaOrigin(c.env),
    });
    if (saved.created && room.channelType === 'line' && !isInternal) {
      // Deliver to LINE on the Stateless Worker first, then emit ONE DO RPC with the final delivery status
      // (cuts 2-3 DO RPCs -> 1 RPC per outbound LINE reply and eliminates created/updated race conditions)
      const reqOrigin = new URL(c.req.url).origin;
      const delivered = await deliverAdminMessageToLine(c.env, saved.room, saved.message, {
        requestOrigin: reqOrigin,
      });
      runHubAsync(c, () => getHub(c.env).notifyMessageCreated(delivered.message, delivered.room));
      return c.json({ ...saved, message: delivered.message, room: delivered.room, lineError: delivered.error }, 201);
    }
    runHubAsync(c, () => getHub(c.env).notifyMessageCreated(saved.message, saved.room));
    return c.json(saved, 201);
  }

  const customerToken =
    (c.req.header('x-customer-token') || '').trim() ||
    (typeof body.sessionToken === 'string' ? body.sessionToken.trim() : '');
  const secret = await getWidgetSigningSecret(c.env.DB, getEnvWidgetSecret(c.env));
  const verified = await verifyCustomerSessionToken(secret, customerToken);

  if (
    !verified ||
    verified.rid !== room.id ||
    verified.cid !== room.customerId ||
    typeof senderId !== 'string' ||
    senderId.trim() !== room.customerId
  ) {
    return c.json({ error: 'ไม่สามารถยืนยันตัวตนผู้ส่งข้อความได้' }, 403);
  }
  if (room.status === 'resolved') {
    return c.json({ error: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่' }, 400);
  }
  const saved = await saveMessage(c.env.DB, {
    id: clientMessageId,
    roomId: room.id,
    customerId: room.customerId,
    senderType: 'customer',
    senderId: room.customerId,
    senderName: room.customer?.fullName || senderName,
    content,
    imageUrl,
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    isInternal: false,
    mentionedAdminIds: [],
    preloadedRoom: room,
    publicMediaOrigin: getPublicMediaOrigin(c.env),
  });
  runHubAsync(c, () => getHub(c.env).notifyMessageCreated(saved.message, saved.room));
  return c.json({ ...saved, room: sanitizeRoomForCustomer(saved.room) }, 201);
});

app.post('/api/rooms/:id/accept', requireAuth, async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' }, 403);
  }
  const result = await acceptRoom(c.env.DB, roomId, admin.id);
  if (!result) {
    return c.json({ error: 'ห้องแชตนี้ถูกรับดูแลไปแล้วหรือไม่พบห้องแชต' }, 409);
  }
  runHubAsync(c, () => getHub(c.env).notifyRoomAction(result.systemMessage, result.room));
  // Free 0-quota LINE Loading Animation when admin accepts a LINE chat
  if (result.room.channelType === 'line' && result.room.lineChannelId && result.room.customer?.lineUserId) {
    waitUntilSafe(
      c,
      sendLineLoadingAnimationAsync(c.env, result.room.lineChannelId, result.room.customer.lineUserId, 15)
    );
  }
  return c.json(result);
});

app.post('/api/rooms/:id/handoff', requireAuth, requirePermission('canTransferChat'), async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' }, 403);
  }
  const body = await readJsonBody(c);
  const result = await handoffRoom(c.env.DB, {
    roomId,
    fromAdminId: admin.id,
    toAdminId: typeof body.toAdminId === 'string' ? body.toAdminId : null,
    toCategoryId: typeof body.toCategoryId === 'string' ? body.toCategoryId : null,
    note: String(body.note ?? ''),
  });
  if (!result) {
    return c.json({ error: 'ไม่พบห้องแชต' }, 404);
  }
  runHubAsync(c, () => getHub(c.env).notifyHandoff(result));
  return c.json(result);
});

app.post('/api/rooms/:id/resolve', requireAuth, async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' }, 403);
  }
  const result = await resolveRoom(c.env.DB, roomId, admin.id);
  if (!result) {
    return c.json({ error: 'ไม่พบห้องแชตหรือปิดเคสไปแล้ว' }, 404);
  }
  runHubAsync(c, () => getHub(c.env).notifyRoomAction(result.systemMessage, result.room));
  return c.json(result);
});

app.post('/api/rooms/:id/read', requireAuth, async (c) => {
  const admin = c.get('admin');
  const roomId = c.req.param('id');
  const target = await getRoomById(c.env.DB, roomId);
  if (!target || !canAdminAccessRoom(admin, target)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' }, 403);
  }
  const readRes = await markRoomReadAndFetchLineToken(c.env.DB, roomId);
  if (target.channelType === 'line' && readRes.markAsReadToken && readRes.lineChannelId) {
    waitUntilSafe(c, sendLineMarkAsReadWithToken(c.env, readRes.lineChannelId, readRes.markAsReadToken));
  }
  const updatedRoom = target.unreadByAdmin > 0 ? { ...target, unreadByAdmin: 0 } : target;
  if (readRes.changed && target.unreadByAdmin > 0) {
    runHubAsync(c, () => getHub(c.env).notifyRoomUpdatedToAdmins(updatedRoom));
  }
  return c.json(updatedRoom);
});

// --- Analytics & Export ---
const analyticsCache = new Map<string, { data: unknown; expiresAt: number }>();

app.get('/api/analytics', requireAuth, requirePermission('canViewAnalytics'), async (c) => {
  const query = await parseAnalyticsQuery(c);
  const cacheKey = `${query.range}:${query.fromTs ?? ''}:${query.toTs ?? ''}`;
  const now = Date.now();
  const force = c.req.query('force') === '1';
  if (!force) {
    const cached = analyticsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return c.json(cached.data);
    }
  }
  const summary = await getAnalyticsSummary(getReadDb(c.env.DB), query);
  if (analyticsCache.size > 30) analyticsCache.clear();
  analyticsCache.set(cacheKey, { data: summary, expiresAt: now + 30_000 });
  return c.json(summary);
});

app.get('/api/analytics/export', requireAuth, requirePermission('canViewAnalytics'), async (c) => {
  const query = await parseAnalyticsQuery(c);
  const summary = await getAnalyticsSummary(getReadDb(c.env.DB), query);
  const stamp = new Date().toISOString().slice(0, 10);

  const lines: string[] = [];
  lines.push(['รายงานสถิติซัพพอร์ต', summary.rangeLabel].map(escapeCsvCell).join(','));
  lines.push('');
  lines.push(['ตัวชี้วัดภาพรวม', 'ค่า'].map(escapeCsvCell).join(','));
  lines.push(['เวลารอรับแชตเฉลี่ย (วินาที)', summary.avgWaitSeconds].map(escapeCsvCell).join(','));
  lines.push(['ห้องแชททั้งหมด', summary.totalRooms].map(escapeCsvCell).join(','));
  lines.push(['กำลังสนทนา', summary.activeCount].map(escapeCsvCell).join(','));
  lines.push(['รอรับแชต', summary.queuedCount].map(escapeCsvCell).join(','));
  lines.push(['ปิดเคสแล้ว', summary.resolvedCount].map(escapeCsvCell).join(','));
  lines.push(['ลูกค้าทั้งหมด', summary.totalCustomers].map(escapeCsvCell).join(','));
  lines.push(['ลูกค้ากลับมาทักซ้ำ', summary.returningCustomers].map(escapeCsvCell).join(','));
  lines.push('');
  lines.push(['รายละเอียดรายหมวดหมู่'].map(escapeCsvCell).join(','));
  lines.push(['หมวดหมู่', 'ทั้งหมด', 'รอคิว', 'กำลังคุย', 'ปิดแล้ว', 'รอเฉลี่ย (วินาที)'].map(escapeCsvCell).join(','));
  for (const cat of summary.categoryBreakdown) {
    lines.push(
      [cat.categoryName, cat.total, cat.queued, cat.active, cat.resolved, cat.avgWaitSeconds]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  lines.push('');
  lines.push(['ผลงานเจ้าหน้าที่ซัพพอร์ต'].map(escapeCsvCell).join(','));
  lines.push(['ชื่อ', 'นามแฝง', 'ตำแหน่ง', 'กำลังดูแล', 'ปิดเคสแล้ว', 'รอเฉลี่ย (วินาที)'].map(escapeCsvCell).join(','));
  for (const a of summary.agentWorkload) {
    lines.push([a.name, a.displayName, a.role, a.activeChats, a.resolvedChats, a.avgWaitSeconds].map(escapeCsvCell).join(','));
  }

  if (summary.channelBreakdown && summary.channelBreakdown.length > 0) {
    lines.push('');
    lines.push(['แยกตามช่องทางติดต่อ'].map(escapeCsvCell).join(','));
    lines.push(['ช่องทาง', 'ทั้งหมด', 'รอคิว', 'กำลังคุย', 'ปิดแล้ว', 'รอเฉลี่ย (วินาที)'].map(escapeCsvCell).join(','));
    for (const ch of summary.channelBreakdown) {
      lines.push(
        [ch.label, ch.total, ch.queued, ch.active, ch.resolved, ch.avgWaitSeconds].map(escapeCsvCell).join(',')
      );
    }
  }

  return new Response('\uFEFF' + lines.join('\r\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="zzchat-analytics-${stamp}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  });
});

// --- Multi-LINE OA Webhook, Channel Management, Contact Form & Broadcasts ---

function getEffectiveOriginForLine(c: Context<AppEnv>): string {
  const envOrigin = getPublicChatOrigin(c.env);
  if (envOrigin) return envOrigin;
  try {
    return new URL(c.req.url).origin;
  } catch {
    return '';
  }
}

function sanitizeBroadcastBlocks(raw: unknown): LineBroadcastBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: LineBroadcastBlock[] = [];
  for (let i = 0; i < raw.length && out.length < 5; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `lbb_${i}_${crypto.randomUUID().slice(0, 6)}`;
    if (obj.type === 'text') {
      const content = typeof obj.content === 'string' ? obj.content.trim().slice(0, 5000) : '';
      if (!content) continue;
      out.push({ id, type: 'text', content });
    } else if (obj.type === 'image') {
      const url = typeof obj.imageUrl === 'string' ? obj.imageUrl.trim() : '';
      if (!url || (!url.startsWith('/uploads/') && !url.startsWith('https://'))) continue;
      out.push({ id, type: 'image', imageUrl: url });
    }
  }
  return out;
}

// Inbound LINE Messaging API Webhook (2-layer auth: random webhookKey + HMAC-SHA256 X-Line-Signature)
app.post('/api/webhooks/line/:webhookKey', async (c) => {
  const webhookKey = (c.req.param('webhookKey') || '').trim();
  if (!webhookKey || !/^[A-Za-z0-9_-]{16,80}$/.test(webhookKey)) {
    return c.json({ error: 'Invalid webhook endpoint' }, 404);
  }
  const channelRow = await getLineChannelRawByWebhookKey(c.env.DB, webhookKey);
  if (!channelRow) {
    return c.json({ error: 'Webhook channel not found' }, 404);
  }

  const rawBody = await c.req.text();
  if (rawBody.length > MAX_JSON_BODY_BYTES) {
    return c.json({ error: 'Payload too large' }, 413);
  }

  const signature = c.req.header('x-line-signature') || '';
  const channelSecret = await decryptChannelSecret(c.env, channelRow);
  if (!channelSecret) {
    return c.json({ error: 'Channel secret not configured' }, 500);
  }

  const valid = await verifyLineSignature(channelSecret, rawBody, signature);
  if (!valid) {
    return c.json({ error: 'Invalid X-Line-Signature' }, 401);
  }

  let payload: { destination?: string; events?: LineWebhookEvent[] } = {};
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const events = Array.isArray(payload.events) ? payload.events : [];
  const reqOrigin = getEffectiveOriginForLine(c);

  // Return 200 OK immediately after signature verification; process events asynchronously in waitUntil
  // so LINE Platform never times out on media downloads or bursts.
  const processPromise = (async () => {
    try {
      const hub = getHub(c.env);
      const res = await processLineWebhookEvents(c.env, channelRow, events, reqOrigin, {
        onMessageCreated: async (message, room, newQueuedRoomId) => {
          if (newQueuedRoomId) {
            await hub.notifyRoomAction(message, room, newQueuedRoomId);
          } else {
            await hub.notifyMessageCreated(message, room);
          }
        },
        onMessageUpdated: async (message, room) => {
          await hub.notifyMessageUpdated(message, room);
        },
      });
      if (res.shouldNotifyChannels) {
        await hub.notifyLineChannelsUpdated(reqOrigin);
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'line_webhook_process_error',
          channelId: channelRow.id,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  })();
  waitUntilSafe(c, processPromise);

  return c.json({ ok: true });
});

// List all LINE OA channels (public safe metadata + masked hints, webhookKey redacted unless canManageLineChannel)
app.get('/api/line/channels', requireAuth, async (c) => {
  const origin = getEffectiveOriginForLine(c);
  const canManage = hasPermission(c.get('admin'), 'canManageLineChannel');
  const channels = await listLineChannels(c.env.DB, origin);
  return c.json(channels.map((ch) => sanitizeLineChannelForAdmin(ch, canManage)));
});

// Create a new LINE OA channel connection
app.post('/api/line/channels', requireAuth, requirePermission('canManageLineChannel'), async (c) => {
  const body = await readJsonBody(c);
  const authMode: LineAuthMode = body.authMode === 'long_lived' ? 'long_lived' : 'stateless';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const badgeColor = typeof body.badgeColor === 'string' ? body.badgeColor.trim() : '#058B3E';
  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  const channelSecret = typeof body.channelSecret === 'string' ? body.channelSecret.trim() : '';
  const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
  const defaultCategoryId = typeof body.defaultCategoryId === 'string' && body.defaultCategoryId.trim() ? body.defaultCategoryId.trim() : 'cat_general';
  const welcomeOnFollow = Boolean(body.welcomeOnFollow);
  const sendOfflineAutoReply = body.sendOfflineAutoReply === undefined ? true : Boolean(body.sendOfflineAutoReply);
  const enabled = body.enabled === undefined ? true : Boolean(body.enabled);
  const skipVerify = Boolean(body.skipVerify);

  if (!channelSecret) {
    return c.json({ error: 'กรุณากรอก Channel Secret ของ LINE OA' }, 400);
  }
  if (authMode === 'stateless' && !channelId) {
    return c.json({ error: 'กรุณากรอก Channel ID (สำหรับโหมดเชื่อมต่อด่วน 2 ช่อง)' }, 400);
  }
  if (authMode === 'long_lived' && !accessToken) {
    return c.json({ error: 'กรุณากรอก Channel Access Token (Long-lived)' }, 400);
  }

  const origin = getEffectiveOriginForLine(c);
  const master = await getLineMasterSecret(c.env.DB, c.env);
  const secretEnc = await encryptLineSecret(master, channelSecret);
  const tokenEnc = accessToken ? await encryptLineSecret(master, accessToken) : '';

  const created = await createLineChannel(c.env.DB, {
    name,
    badgeColor,
    enabled,
    authMode,
    channelId,
    channelSecretEnc: secretEnc,
    channelSecretHint: maskSecretHint(channelSecret),
    accessTokenEnc: tokenEnc,
    accessTokenHint: accessToken ? maskSecretHint(accessToken) : '',
    webhookKey: generateWebhookKey(),
    publicOrigin: origin,
    defaultCategoryId,
    welcomeOnFollow,
    sendOfflineAutoReply,
    updatedByAdminId: c.get('admin').id,
  });

  if (skipVerify) {
    const channel = await getLineChannelPublicById(c.env.DB, created.id, origin);
    runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
    return c.json({ ok: true, channel, checks: null }, 201);
  }

  const verified = await verifyAndSyncLineChannel(c.env, created.id, {
    autoSetWebhook: true,
    requestOrigin: origin,
  });
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  return c.json(
    {
      ok: verified.ok,
      channel: verified.channel,
      checks: verified.checks,
      error: verified.error,
    },
    201
  );
});

// Update an existing LINE OA channel
app.patch('/api/line/channels/:id', requireAuth, requirePermission('canManageLineChannel'), async (c) => {
  const id = c.req.param('id');
  const existing = await getLineChannelRawById(c.env.DB, id);
  if (!existing) {
    return c.json({ error: 'ไม่พบการเชื่อมต่อ LINE OA ที่ระบุ' }, 404);
  }
  const body = await readJsonBody(c);
  const origin = getEffectiveOriginForLine(c);
  const master = await getLineMasterSecret(c.env.DB, c.env);

  const nextAuthMode: LineAuthMode | undefined =
    body.authMode === 'long_lived' || body.authMode === 'stateless' ? body.authMode : undefined;
  const newSecret = typeof body.channelSecret === 'string' && body.channelSecret.trim() ? body.channelSecret.trim() : null;
  const newToken = typeof body.accessToken === 'string' && body.accessToken.trim() ? body.accessToken.trim() : null;

  const secretEnc = newSecret ? await encryptLineSecret(master, newSecret) : undefined;
  const tokenEnc = newToken ? await encryptLineSecret(master, newToken) : undefined;

  const effectiveAuthMode = nextAuthMode ?? (existing.auth_mode === 'long_lived' ? 'long_lived' : 'stateless');
  const effectiveChannelId =
    typeof body.channelId === 'string' ? body.channelId.trim() : existing.channel_id;
  if (effectiveAuthMode === 'stateless' && !effectiveChannelId) {
    return c.json({ error: 'กรุณาระบุ Channel ID สำหรับโหมดเชื่อมต่อด่วน' }, 400);
  }
  if (effectiveAuthMode === 'long_lived' && !newToken && !existing.access_token_enc) {
    return c.json({ error: 'กรุณากรอก Channel Access Token (Long-lived)' }, 400);
  }

  await updateLineChannel(c.env.DB, id, {
    name: typeof body.name === 'string' ? body.name : undefined,
    badgeColor: typeof body.badgeColor === 'string' ? body.badgeColor : undefined,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    authMode: nextAuthMode,
    channelId: typeof body.channelId === 'string' ? body.channelId : undefined,
    channelSecretEnc: secretEnc,
    channelSecretHint: newSecret ? maskSecretHint(newSecret) : undefined,
    accessTokenEnc: tokenEnc,
    accessTokenHint: newToken ? maskSecretHint(newToken) : undefined,
    publicOrigin: origin || undefined,
    defaultCategoryId: typeof body.defaultCategoryId === 'string' ? body.defaultCategoryId : undefined,
    welcomeOnFollow: typeof body.welcomeOnFollow === 'boolean' ? body.welcomeOnFollow : undefined,
    sendOfflineAutoReply: typeof body.sendOfflineAutoReply === 'boolean' ? body.sendOfflineAutoReply : undefined,
    updatedByAdminId: c.get('admin').id,
  });
  clearStatelessTokenCache(id);
  await getHub(c.env)
    .clearCachedLineToken(id)
    .catch(() => {});

  const shouldVerify = Boolean(body.verify) || Boolean(newSecret) || Boolean(newToken) || Boolean(nextAuthMode) || typeof body.channelId === 'string';
  if (shouldVerify && !body.skipVerify) {
    const verified = await verifyAndSyncLineChannel(c.env, id, {
      autoSetWebhook: Boolean(body.autoSetWebhook),
      requestOrigin: origin,
    });
    runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
    return c.json(verified);
  }

  const channel = await getLineChannelPublicById(c.env.DB, id, origin);
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  return c.json({ ok: true, channel, checks: null });
});

// Live verify connection + bot info + webhook status + test + quota
app.post('/api/line/channels/:id/verify', requireAuth, requirePermission('canManageLineChannel'), async (c) => {
  const id = c.req.param('id');
  const origin = getEffectiveOriginForLine(c);
  const result = await verifyAndSyncLineChannel(c.env, id, { autoSetWebhook: false, requestOrigin: origin });
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  if (!result.channel) return c.json({ error: result.error || 'ไม่พบช่องทาง LINE OA' }, 404);
  return c.json(result);
});

// Auto-set Webhook URL on LINE Platform + re-verify
app.post('/api/line/channels/:id/webhook/sync', requireAuth, requirePermission('canManageLineChannel'), async (c) => {
  const id = c.req.param('id');
  const origin = getEffectiveOriginForLine(c);
  const result = await verifyAndSyncLineChannel(c.env, id, { autoSetWebhook: true, requestOrigin: origin });
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  if (!result.channel) return c.json({ error: result.error || 'ไม่พบช่องทาง LINE OA' }, 404);
  return c.json(result);
});

// Refresh live quota for a LINE OA channel
app.post('/api/line/channels/:id/quota', requireAuth, async (c) => {
  const admin = c.get('admin');
  if (!hasPermission(admin, 'canManageLineChannel') && !hasPermission(admin, 'canSendLineBroadcast')) {
    return c.json({ error: 'บัญชีของคุณไม่ได้รับสิทธิ์ดูโควต้า LINE OA' }, 403);
  }
  const id = c.req.param('id');
  const origin = getEffectiveOriginForLine(c);
  const res = await refreshLineChannelQuota(c.env, id, origin);
  if (!res.channel) return c.json({ error: res.error || 'ไม่พบช่องทาง LINE OA' }, 404);
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  return c.json(res);
});

// Delete a LINE OA channel connection (preserves existing customers, rooms & chat history)
app.delete('/api/line/channels/:id', requireAuth, requirePermission('canManageLineChannel'), async (c) => {
  const id = c.req.param('id');
  const removed = await deleteLineChannel(c.env.DB, id);
  if (!removed) {
    return c.json({ error: 'ไม่พบการเชื่อมต่อ LINE OA ที่ต้องการลบ' }, 404);
  }
  clearStatelessTokenCache(id);
  runHubAsync(c, () => getHub(c.env).clearCachedLineToken(id));
  const origin = getEffectiveOriginForLine(c);
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  return c.json({ ok: true });
});

// Send branded contact-capture form card to a LINE room
app.post('/api/line/rooms/:id/send-form', requireAuth, async (c) => {
  const admin = c.get('admin');
  const room = await getRoomById(c.env.DB, c.req.param('id'));
  if (!room || !canAdminAccessRoom(admin, room)) {
    return c.json({ error: 'ไม่พบห้องแชตหรือไม่มีสิทธิ์เข้าถึงห้องแชตนี้' }, 403);
  }
  const origin = getEffectiveOriginForLine(c);
  const res = await sendLineContactFormToRoom(
    c.env,
    room,
    { id: admin.id, displayName: getCustomerVisibleAdminName(admin) },
    origin
  );
  if (!res.ok) {
    // Still broadcast the failed message bubble so admin sees the failure and can click Retry
    if (res.message && res.room) {
      runHubAsync(c, () => getHub(c.env).notifyMessageCreated(res.message!, res.room!));
    }
    return c.json({ error: res.error, message: res.message, room: res.room }, 400);
  }
  runHubAsync(c, () => getHub(c.env).notifyMessageCreated(res.message, res.room));
  return c.json({ ok: true, message: res.message, room: res.room });
});

// Retry sending a failed admin message to LINE (via Push API)
app.post('/api/line/messages/:id/retry', requireAuth, async (c) => {
  const admin = c.get('admin');
  const msg = await getMessageById(c.env.DB, c.req.param('id'));
  if (!msg) return c.json({ error: 'ไม่พบข้อความที่ระบุ' }, 404);
  if (msg.lineDeliveryMethod !== 'failed') {
    return c.json({ error: 'ข้อความนี้ถูกส่งไปยัง LINE เรียบร้อยแล้ว ไม่สามารถส่งซ้ำได้' }, 400);
  }
  const room = await getRoomById(c.env.DB, msg.roomId);
  if (!room || !canAdminAccessRoom(admin, room)) {
    return c.json({ error: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' }, 403);
  }
  const origin = getEffectiveOriginForLine(c);
  const delivered = await deliverAdminMessageToLine(c.env, room, msg, {
    requestOrigin: origin,
    forcePush: true,
  });
  runHubAsync(c, () => getHub(c.env).notifyMessageUpdated(delivered.message, delivered.room));
  if (!delivered.delivered) {
    return c.json({ error: delivered.error || 'ส่งข้อความไปยัง LINE ไม่สำเร็จ', message: delivered.message }, 400);
  }
  return c.json({ ok: true, message: delivered.message, room: delivered.room });
});

// Broadcast preview (multicast recipient count + quota)
app.post('/api/line/broadcast/preview', requireAuth, requirePermission('canSendLineBroadcast'), async (c) => {
  const body = await readJsonBody(c);
  const lineChannelId = typeof body.lineChannelId === 'string' ? body.lineChannelId.trim() : '';
  const mode: LineBroadcastMode = body.mode === 'multicast' ? 'multicast' : 'broadcast';
  const targetTagIds = Array.isArray(body.targetTagIds) ? body.targetTagIds.map(String) : [];
  if (!lineChannelId) return c.json({ error: 'กรุณาเลือกบัญชี LINE OA' }, 400);
  const origin = getEffectiveOriginForLine(c);
  const channel = await getLineChannelPublicById(c.env.DB, lineChannelId, origin);
  if (!channel) return c.json({ error: 'ไม่พบบัญชี LINE OA ที่เลือก' }, 404);

  const recipientsCount =
    mode === 'multicast'
      ? (await listMulticastRecipientUserIds(c.env.DB, lineChannelId, targetTagIds)).length
      : channel.followerCount ?? 0;
  return c.json({
    ok: true,
    mode,
    recipientsCount,
    chunksNeeded: mode === 'multicast' ? Math.ceil(recipientsCount / 500) : 1,
    channel,
  });
});

// List LINE customers of a specific OA for "Test Send to Myself" picker
app.get('/api/line/channels/:id/test-recipients', requireAuth, requirePermission('canSendLineBroadcast'), async (c) => {
  const id = c.req.param('id');
  const q = c.req.query('q') || '';
  return c.json(await listLineChannelTestRecipients(c.env.DB, id, q, 30));
});

// Send test broadcast message to 1 LINE user
app.post('/api/line/broadcast/test', requireAuth, requirePermission('canSendLineBroadcast'), async (c) => {
  const body = await readJsonBody(c);
  const lineChannelId = typeof body.lineChannelId === 'string' ? body.lineChannelId.trim() : '';
  const lineUserId = typeof body.lineUserId === 'string' ? body.lineUserId.trim() : '';
  const blocks = sanitizeBroadcastBlocks(body.blocks);
  if (!lineChannelId || !lineUserId) {
    return c.json({ error: 'กรุณาเลือกบัญชี LINE OA และผู้รับทดสอบ' }, 400);
  }
  const res = await sendTestLineBroadcast(c.env, {
    lineChannelId,
    lineUserId,
    blocks,
    requestOrigin: getEffectiveOriginForLine(c),
  });
  if (!res.ok) return c.json({ error: res.error || 'ส่งข้อความทดสอบไม่สำเร็จ' }, 400);
  return c.json({ ok: true });
});

// Execute Broadcast or Multicast
app.post('/api/line/broadcast', requireAuth, requirePermission('canSendLineBroadcast'), async (c) => {
  const body = await readJsonBody(c);
  const lineChannelId = typeof body.lineChannelId === 'string' ? body.lineChannelId.trim() : '';
  const mode: LineBroadcastMode = body.mode === 'multicast' ? 'multicast' : 'broadcast';
  const targetTagIds = Array.isArray(body.targetTagIds) ? body.targetTagIds.map(String) : [];
  const blocks = sanitizeBroadcastBlocks(body.blocks);
  if (!lineChannelId) return c.json({ error: 'กรุณาเลือกบัญชี LINE OA' }, 400);
  if (blocks.length === 0) return c.json({ error: 'กรุณาเพิ่มข้อความหรือรูปภาพอย่างน้อย 1 รายการ' }, 400);

  const origin = getEffectiveOriginForLine(c);
  const result = await executeLineBroadcast(c.env, {
    lineChannelId,
    mode,
    targetTagIds,
    blocks,
    adminId: c.get('admin').id,
    requestOrigin: origin,
  });
  runHubAsync(c, () => getHub(c.env).notifyLineChannelsUpdated(origin));
  if (!result.ok) {
    return c.json({ error: result.error || 'ส่งข้อความบรอดแคสต์ไม่สำเร็จ', ...result }, 400);
  }
  return c.json(result, 201);
});

// List Broadcast history (filterable by lineChannelId)
app.get('/api/line/broadcasts', requireAuth, requirePermission('canSendLineBroadcast'), async (c) => {
  const lineChannelId = c.req.query('lineChannelId') || 'all';
  return c.json(await listLineBroadcasts(getReadDb(c.env.DB), lineChannelId, 50));
});

// Public Branded Customer Contact Form for LINE customers (/line-form/:token)
app.get('/line-form/:token', async (c) => {
  const token = c.req.param('token') || '';
  const { primary, fallbacks } = await getLineMasterSecrets(c.env.DB, c.env);
  const verified = await verifyLineFormTokenWithFallbacks(primary, fallbacks, token);
  const settings = await getSiteSettings(getReadDb(c.env.DB));
  const safeBrand = escapeHtml(settings.siteName || 'ZZChat');
  const safePrimary = /^#[0-9a-fA-F]{6}$/.test(settings.primaryColor) ? settings.primaryColor : '#058B3E';
  const safePrimaryFg = getContrastFgHex(safePrimary);
  const safeLogo = settings.logoUrl ? escapeHtml(settings.logoUrl) : '';

  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', LINE_FORM_CSP);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');

  const alreadyUsed = verified ? await isLineFormTokenUsed(c.env.DB, await hashLineFormToken(token)) : false;
  if (!verified || alreadyUsed) {
    const title = alreadyUsed ? 'ส่งข้อมูลเรียบร้อยแล้ว' : 'ลิงก์กรอกข้อมูลหมดอายุแล้ว';
    const desc = alreadyUsed
      ? 'แบบฟอร์มนี้ได้รับการบันทึกข้อมูลแล้ว หากต้องการแก้ไขเพิ่มเติม กรุณาแจ้งเจ้าหน้าที่ในแชต LINE OA ได้เลยครับ'
      : 'กรุณาทักแจ้งเจ้าหน้าที่ในแชต LINE OA เพื่อขอลิงก์แบบฟอร์มใหม่ได้เลยครับ';
    const expiredHtml = `<!doctype html><html lang="th"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${title} — ${safeBrand}</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#EEF2F7;color:#172030;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}.card{max-width:400px;width:100%;background:#F9FAFC;border:1px solid #D6DFEA;border-radius:16px;padding:24px;text-align:center}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#526075;line-height:1.6;margin:0}</style></head><body><div class="card"><h1>${title}</h1><p>${desc}</p></div></body></html>`;
    return c.html(expiredHtml, alreadyUsed ? 200 : 410);
  }

  const cust = await c.env.DB.prepare('SELECT first_name, last_name, phone, profile_name_verified FROM customers WHERE id = ?')
    .bind(verified.cid)
    .first<{ first_name: string; last_name: string; phone: string; profile_name_verified: number }>();

  const preFirst = cust?.profile_name_verified ? escapeHtml(cust.first_name || '') : '';
  const preLast = cust?.profile_name_verified ? escapeHtml(cust.last_name || '') : '';
  const prePhone = escapeHtml(cust?.phone || '');
  const safeToken = escapeHtml(token);

  const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>กรอกข้อมูลติดต่อกลับ — ${safeBrand}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: "IBM Plex Sans Thai", system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
    .card { width: 100%; max-width: 420px; background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 24px; box-shadow: 0 8px 30px rgba(15,23,42,0.06); }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
    .brand img { width: 32px; height: 32px; border-radius: 8px; object-fit: contain; border: 1px solid #e2e8f0; padding: 2px; }
    .brand span { font-weight: 700; font-size: 15px; }
    h1 { font-size: 18px; margin: 0 0 6px; }
    .sub { font-size: 13px; color: #64748b; margin: 0 0 18px; line-height: 1.5; }
    label { display: block; font-size: 12.5px; font-weight: 600; margin-bottom: 6px; color: #334155; }
    input { width: 100%; height: 44px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 0 12px; font-size: 16px; margin-bottom: 14px; font-family: inherit; }
    input:focus { outline: none; border-color: ${safePrimary}; box-shadow: 0 0 0 3px ${safePrimary}26; }
    button { width: 100%; height: 46px; border: none; border-radius: 10px; background: ${safePrimary}; color: ${safePrimaryFg}; font-size: 15px; font-weight: 600; cursor: pointer; font-family: inherit; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .msg { margin-top: 14px; font-size: 13px; border-radius: 10px; padding: 12px; display: none; }
    .msg.ok { display: block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
    .msg.err { display: block; background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">${safeLogo ? `<img src="${safeLogo}" alt="${safeBrand}" />` : ''}<span>${safeBrand}</span></div>
    <h1>ข้อมูลติดต่อกลับ</h1>
    <p class="sub">กรุณากรอกชื่อ-นามสกุล และเบอร์โทรศัพท์ เพื่อให้เจ้าหน้าที่ดูแลและบันทึกประวัติของคุณอย่างถูกต้อง</p>
    <form id="contact-form">
      <label for="firstName">ชื่อจริง *</label>
      <input id="firstName" name="firstName" type="text" required maxlength="80" placeholder="เช่น สมชาย" value="${preFirst}" />
      <label for="lastName">นามสกุล</label>
      <input id="lastName" name="lastName" type="text" maxlength="80" placeholder="เช่น ใจดี" value="${preLast}" />
      <label for="phone">เบอร์โทรศัพท์ *</label>
      <input id="phone" name="phone" type="tel" required maxlength="30" placeholder="เช่น 081-234-5678" value="${prePhone}" />
      <button type="submit" id="submit-btn">ยืนยันส่งข้อมูล</button>
    </form>
    <div id="status-msg" class="msg"></div>
  </div>
  <script>
    const form = document.getElementById('contact-form');
    const btn = document.getElementById('submit-btn');
    const statusEl = document.getElementById('status-msg');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      btn.textContent = 'กำลังบันทึก...';
      statusEl.className = 'msg';
      try {
        const ac = new AbortController();
        const tid = setTimeout(() => ac.abort(), 15000);
        const res = await fetch('/api/line/form/${safeToken}', {
          method: 'POST',
          signal: ac.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firstName: document.getElementById('firstName').value.trim(),
            lastName: document.getElementById('lastName').value.trim(),
            phone: document.getElementById('phone').value.trim(),
          })
        });
        clearTimeout(tid);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'บันทึกข้อมูลไม่สำเร็จ');
        statusEl.textContent = 'บันทึกข้อมูลเรียบร้อยแล้วครับ สามารถปิดหน้านี้และกลับเข้าแชต LINE ได้เลย';
        statusEl.className = 'msg ok';
        form.style.display = 'none';
      } catch (err) {
        statusEl.textContent = err && err.name === 'AbortError' ? 'การเชื่อมต่อหมดเวลา กรุณาลองใหม่อีกครั้ง' : (err.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่');
        statusEl.className = 'msg err';
        btn.disabled = false;
        btn.textContent = 'ยืนยันส่งข้อมูล';
      }
    });
  </script>
</body>
</html>`;
  c.header('X-Frame-Options', 'DENY');
  return c.html(html);
});

app.post('/api/line/form/:token', async (c) => {
  c.header('Cache-Control', 'no-store');
  const token = c.req.param('token') || '';
  const { primary, fallbacks } = await getLineMasterSecrets(c.env.DB, c.env);
  const verified = await verifyLineFormTokenWithFallbacks(primary, fallbacks, token);
  if (!verified) {
    return c.json({ error: 'ลิงก์แบบฟอร์มหมดอายุหรือไม่ถูกต้อง กรุณาขอลิงก์ใหม่จากเจ้าหน้าที่' }, 410);
  }
  const tokenHash = await hashLineFormToken(token);
  if (await isLineFormTokenUsed(c.env.DB, tokenHash)) {
    return c.json({ error: 'แบบฟอร์มนี้ถูกส่งข้อมูลไปแล้ว หากต้องการแก้ไขกรุณาแจ้งเจ้าหน้าที่ในแชต' }, 409);
  }
  const body = await readJsonBody(c);
  const firstName = typeof body.firstName === 'string' ? body.firstName.trim() : '';
  const lastName = typeof body.lastName === 'string' ? body.lastName.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  if (!firstName) return c.json({ error: 'กรุณากรอกชื่อจริง' }, 400);
  if (!phone || phone.replace(/\D/g, '').length < 8) {
    return c.json({ error: 'กรุณากรอกเบอร์โทรศัพท์ที่ถูกต้อง' }, 400);
  }

  const updated = await updateCustomerProfile(c.env.DB, verified.cid, {
    firstName,
    lastName,
    phone,
    profileNameVerified: true,
  });
  if (!updated.ok) {
    return c.json({ error: updated.error }, updated.status);
  }

  const marked = await markLineFormTokenUsed(c.env.DB, tokenHash);
  if (!marked) {
    return c.json({ error: 'แบบฟอร์มนี้ถูกส่งข้อมูลไปแล้ว' }, 409);
  }

  const saved = await saveMessage(c.env.DB, {
    roomId: verified.rid,
    customerId: verified.cid,
    senderType: 'system',
    senderId: null,
    senderName: 'ระบบ',
    content: `ลูกค้ากรอกข้อมูลผ่านแบบฟอร์ม LINE แล้ว: ${updated.customer.fullName} · เบอร์ ${updated.customer.phone}`,
    channelType: 'line',
    preserveUnread: true,
  });
  runHubAsync(c, () => getHub(c.env).notifyRoomAction(saved.message, saved.room));
  // Never return full customer record (notes/tags/internal metadata) to public form endpoint
  return c.json({ ok: true });
});

// --- Standalone Customer Demo Page (Staging DEMO_HOST & local dev only; disabled on Production hosts) ---
const handleDemoPage = async (c: Context<AppEnv>) => {
  const reqUrl = new URL(c.req.url);
  const demoHost = getDemoHost(c.env);
  const host = getRequestHostname(c);
  const isLocalDev = host === '127.0.0.1' || host === 'localhost';
  if (!demoHost && !isLocalDev) {
    return c.json({ error: 'ไม่พบหน้าที่ร้องขอ' }, 404);
  }
  const theme = c.req.query('theme') === 'dark' ? 'dark' : 'light';
  const rawTitleParam = c.req.query('title') || '';
  const autoOpen = c.req.query('autoOpen') === '1';
  const edgeCache = getEdgeCache();
  const demoCacheKey = new Request(
    `${reqUrl.origin}/demo?theme=${theme}&autoOpen=${autoOpen ? '1' : '0'}&title=${encodeURIComponent(rawTitleParam.slice(0, 60))}`,
    { method: 'GET' }
  );
  if (edgeCache) {
    const cached = await edgeCache.match(demoCacheKey).catch(() => undefined);
    if (cached) return cached;
  }

  const { settings, categories, faqs } = await getDemoBootstrapData(getReadDb(c.env.DB));
  const isDedicatedDemoHost = Boolean(demoHost && host === demoHost);
  const publicChatOrigin = isDedicatedDemoHost ? getPublicChatOrigin(c.env) : '';
  const widgetScriptSrc = publicChatOrigin ? `${publicChatOrigin}/widget.js` : '/widget.js';

  const isDark = theme === 'dark';
  const rawTitle =
    rawTitleParam.trim()
      ? rawTitleParam.trim().slice(0, 60)
      : `${settings.siteName} Support`;
  const safeTitle = escapeHtml(rawTitle);
  const safeSiteName = escapeHtml(settings.siteName);
  const safePrimary = /^#[0-9a-fA-F]{6}$/.test(settings.primaryColor) ? settings.primaryColor : '#4F46E5';
  const safePrimaryFg = getContrastFgHex(safePrimary);
  const resolvedLogoUrl =
    settings.logoUrl && publicChatOrigin && settings.logoUrl.startsWith('/uploads/')
      ? `${publicChatOrigin}${settings.logoUrl}`
      : settings.logoUrl || '';
  const safeLogo = resolvedLogoUrl ? escapeHtml(resolvedLogoUrl) : '';

  const bootstrapJson = JSON.stringify({
    siteSettings: settings,
    categories,
    faqs,
  }).replace(/</g, '\\u003c');

  const demoCsp = publicChatOrigin
    ? `default-src 'self'; script-src 'self' 'unsafe-inline' ${publicChatOrigin} https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' ${publicChatOrigin} data: blob: https:; media-src 'self' ${publicChatOrigin} blob: https:; connect-src 'self' ${publicChatOrigin} https://cloudflareinsights.com ws: wss:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`
    : ADMIN_HTML_CSP;

  const html = `<!doctype html>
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
    .brand img { width: 22px; height: 22px; border-radius: 6px; object-fit: contain; }
    nav { display: flex; gap: 14px; font-size: 12.5px; color: ${isDark ? '#94a3b8' : '#64748b'}; }
    main { max-width: 920px; margin: 18px auto; padding: 0 14px 96px; }
    .hero { padding: 20px; border-radius: 14px; border: 1px solid ${isDark ? '#1f2937' : '#e2e8f0'}; background: ${isDark ? '#111622' : '#ffffff'}; margin-bottom: 14px; }
    .hero h1 { font-size: 18px; font-weight: 700; margin-bottom: 6px; line-height: 1.35; }
    .hero p { font-size: 13px; color: ${isDark ? '#94a3b8' : '#64748b'}; line-height: 1.6; margin-bottom: 14px; }
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; background: ${safePrimary}; color: ${safePrimaryFg}; border: none; padding: 11px 16px; border-radius: 10px; font-size: 13.5px; font-weight: 600; cursor: pointer; font-family: inherit; width: 100%; max-width: 280px; }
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
      <p>กดปุ่มด้านล่างหรือปุ่มแชตมุมขวาล่างเพื่อทดสอบข้อความต้อนรับ/โปรโมชั่น ส่งข้อความและรูปภาพเข้าหลังบ้านแอดมิน พร้อมสีแบรนด์และโลโก้ล่าสุด</p>
      <button class="btn" id="open-demo-widget-btn" type="button">เปิดหน้าต่างแชตซัพพอร์ต</button>
    </section>
    <div class="grid">
      <div class="card"><h3>ทดสอบเซสชันลูกค้าต่อเนื่อง</h3><p>เริ่มแชตในเบราว์เซอร์นี้แล้วลองรีเฟรชหน้า ระบบจะจดจำเซสชันที่ลงนามปลอดภัยและกู้คืนห้องสนทนาให้อัตโนมัติ</p></div>
      <div class="card"><h3>ทดสอบข้อความต้อนรับและเสียง</h3><p>กรอกชื่อใหม่และเริ่มแชตเพื่อดูข้อความต้อนรับ/รูปโปรโมชั่นอัตโนมัติ พร้อมเสียงกริ่งเข้าหลังบ้านแอดมินทันที</p></div>
    </div>
  </main>
  <script>
    window.__ZZCHAT_BOOTSTRAP__ = ${bootstrapJson};
    document.getElementById('open-demo-widget-btn').addEventListener('click', function () {
      if (window.ZZChatWidget) window.ZZChatWidget.open();
    });
  </script>
  <script src="${escapeHtml(widgetScriptSrc)}" data-theme="${theme}" data-title="${safeTitle}" data-demo="true"></script>
  ${autoOpen ? `<script>window.addEventListener('load', function(){ if (window.ZZChatWidget) window.ZZChatWidget.open(); });</script>` : ''}
</body>
</html>`;

  const response = new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=30, s-maxage=60',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': demoCsp,
    },
  });
  if (edgeCache) {
    waitUntilSafe(c, edgeCache.put(demoCacheKey, response.clone()));
  }
  return response;
};

app.get('/demo', handleDemoPage);
app.get('/demo/', handleDemoPage);

// --- Fallback: 404 for unknown /api/*, Static Assets SPA for everything else ---
app.all('/api/*', (c) => {
  return c.json({ error: 'ไม่พบเส้นทาง API ที่ร้องขอ' }, 404);
});

app.all('*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    const headers = new Headers(res.headers);
    headers.set('X-Frame-Options', 'DENY');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Content-Security-Policy', ADMIN_HTML_CSP);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
  return res;
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<unknown>, env: Env) {
    const hub = getHub(env);
    await processLineQueueBatch(batch as MessageBatch<LineQueueJob>, env, async (message, room) => {
      await hub.notifyMessageUpdated(message, room);
    });
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      Promise.allSettled([
        cleanupExpiredSessions(env.DB),
        cleanupStuckLineBroadcasts(env.DB),
      ]).then(([sessResult, broadcastResult]) => {
        const deletedSessions = sessResult.status === 'fulfilled' ? sessResult.value : -1;
        const timedOutBroadcasts = broadcastResult.status === 'fulfilled' ? broadcastResult.value : -1;
        console.log(JSON.stringify({ message: 'cron_daily_cleanup', deletedSessions, timedOutBroadcasts }));
        if (sessResult.status === 'rejected') {
          console.error(JSON.stringify({ message: 'cron_session_cleanup_error', error: String(sessResult.reason) }));
        }
        if (broadcastResult.status === 'rejected') {
          console.error(JSON.stringify({ message: 'cron_broadcast_cleanup_error', error: String(broadcastResult.reason) }));
        }
      })
    );
  },
} satisfies ExportedHandler<Env>;
