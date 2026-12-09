// LINE Messaging API Client for Cloudflare Workers
// Supports Stateless Channel Access Token (v3) with in-memory caching + Long-lived tokens,
// bot info, webhook endpoint sync & verification, quota tracking, reply/push/broadcast/multicast, and media download.

const LINE_API_BASE = 'https://api.line.me';
const LINE_DATA_API_BASE = 'https://api-data.line.me';
const REQUEST_TIMEOUT_MS = 15_000;
const STATELESS_CACHE_BUFFER_MS = 180_000; // refresh 3 min before 15-min expiry

export type LineOutboundMessage =
  | { type: 'text'; text: string }
  | { type: 'image'; originalContentUrl: string; previewImageUrl: string }
  | { type: 'video'; originalContentUrl: string; previewImageUrl: string }
  | { type: 'audio'; originalContentUrl: string; duration: number }
  | { type: 'flex'; altText: string; contents: Record<string, unknown> };

export interface LineApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  rawError?: string;
  duplicate?: boolean;
  invalidReplyToken?: boolean;
  quotaExceeded?: boolean;
  unverifiedAccount?: boolean;
}

export interface LineBotInfo {
  userId: string;
  basicId: string;
  displayName: string;
  pictureUrl?: string;
  chatMode?: string;
  markAsReadMode?: string;
}

export interface LineWebhookEndpointInfo {
  endpoint: string;
  active: boolean;
}

export interface LineWebhookTestInfo {
  success: boolean;
  timestamp?: string;
  statusCode?: number;
  reason?: string;
  detail?: string;
}

export interface LineQuotaInfo {
  type: 'limited' | 'none' | string;
  value?: number;
}

export interface LineQuotaConsumptionInfo {
  totalUsage: number;
}

export interface LineUserProfile {
  userId: string;
  displayName: string;
  pictureUrl?: string;
  statusMessage?: string;
}

interface CachedStatelessToken {
  token: string;
  expiresAt: number;
}

const statelessTokenCache = new Map<string, CachedStatelessToken>();

export function buildStatelessTokenCacheKey(channelId: string, channelSecret: string, cacheKey?: string): string {
  const fingerprint = `${channelId.trim()}:${channelSecret.trim().slice(-8)}:${channelSecret.trim().length}`;
  return cacheKey ? `${cacheKey}:${fingerprint}` : fingerprint;
}

export function getStatelessTokenFromMemory(key: string): string | null {
  const cached = statelessTokenCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }
  if (cached) {
    statelessTokenCache.delete(key);
  }
  return null;
}

export function setStatelessTokenInMemory(key: string, token: string, ttlMs: number): void {
  if (!key || !token) return;
  const safeTtl = Math.max(30_000, ttlMs);
  statelessTokenCache.set(key, {
    token,
    expiresAt: Date.now() + safeTtl,
  });
}

export function clearStatelessTokenCache(cacheKey?: string): void {
  if (cacheKey) {
    for (const k of Array.from(statelessTokenCache.keys())) {
      if (k === cacheKey || k.startsWith(`${cacheKey}:`)) {
        statelessTokenCache.delete(k);
      }
    }
  } else {
    statelessTokenCache.clear();
  }
}

function translateLineError(status: number, bodyMessage: string): string {
  const lower = (bodyMessage || '').toLowerCase();
  if (status === 401) {
    return 'Channel ID / Channel Secret หรือ Access Token ไม่ถูกต้อง หรือถูกยกเลิกแล้ว';
  }
  if (status === 403) {
    if (lower.includes('not available') || lower.includes('verified') || lower.includes('permission')) {
      return 'ฟีเจอร์นี้ใช้ได้เฉพาะบัญชี LINE OA ที่รับรองแล้ว (โล่สีน้ำเงินหรือโล่เขียว)';
    }
    return 'ไม่มีสิทธิ์เรียกใช้คำสั่งนี้จาก LINE API';
  }
  if (status === 429) {
    if (lower.includes('monthly limit') || lower.includes('quota')) {
      return 'โควต้าข้อความรายเดือนของ LINE OA เต็มแล้ว กรุณาอัปเกรดแพ็กเกจหรือรอขึ้นเดือนใหม่';
    }
    return 'ส่งคำขอไปยัง LINE API ถี่เกินไป กรุณาลองใหม่อีกครั้ง';
  }
  if (status === 400) {
    if (lower.includes('invalid reply token')) {
      return 'Reply Token หมดอายุหรือถูกใช้งานไปแล้ว';
    }
    if (lower.includes('invalid client') || lower.includes('client_secret')) {
      return 'Channel ID หรือ Channel Secret ไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง';
    }
    if (lower.includes('https')) {
      return 'LINE กำหนดให้ URL รูปภาพ/Webhook ต้องเป็น HTTPS ที่เข้าถึงได้จากภายนอก';
    }
  }
  return bodyMessage || `LINE API ตอบกลับข้อผิดพลาด (HTTP ${status})`;
}

async function parseLineJsonResponse<T>(res: Response, hasRetryKey = false): Promise<LineApiResult<T>> {
  const status = res.status;
  const text = await res.text().catch(() => '');
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (res.ok) {
    return { ok: true, status, data: (parsed as T) ?? ({} as T) };
  }

  // Per LINE Messaging API spec: HTTP 409 Conflict with X-Line-Retry-Key means the request was already accepted & delivered
  if (status === 409 && hasRetryKey) {
    return { ok: true, status: 409, duplicate: true, data: (parsed as T) ?? ({} as T) };
  }

  const msg =
    (typeof parsed?.message === 'string' && parsed.message) ||
    (typeof parsed?.error_description === 'string' && parsed.error_description) ||
    (typeof parsed?.error === 'string' && parsed.error) ||
    text.slice(0, 240);
  const details = Array.isArray(parsed?.details)
    ? parsed.details
        .map((d: any) => (typeof d?.message === 'string' ? d.message : ''))
        .filter(Boolean)
        .join('; ')
    : '';
  const combinedRaw = details ? `${msg} (${details})` : msg;
  const lower = combinedRaw.toLowerCase();

  return {
    ok: false,
    status,
    rawError: combinedRaw,
    error: translateLineError(status, combinedRaw),
    invalidReplyToken: status === 400 && lower.includes('invalid reply token'),
    quotaExceeded: status === 429 && (lower.includes('monthly limit') || lower.includes('quota')),
    unverifiedAccount: status === 403,
  };
}

export async function issueStatelessAccessToken(
  channelId: string,
  channelSecret: string,
  cacheKey?: string,
  forceRefresh = false
): Promise<LineApiResult<{ accessToken: string; expiresIn: number }>> {
  const key = buildStatelessTokenCacheKey(channelId, channelSecret, cacheKey);
  const now = Date.now();
  if (!forceRefresh) {
    const cachedToken = getStatelessTokenFromMemory(key);
    if (cachedToken) {
      const entry = statelessTokenCache.get(key);
      return {
        ok: true,
        status: 200,
        data: { accessToken: cachedToken, expiresIn: entry ? Math.floor((entry.expiresAt - now) / 1000) : 600 },
      };
    }
  }

  try {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: channelId.trim(),
      client_secret: channelSecret.trim(),
    });
    const res = await fetch(`${LINE_API_BASE}/oauth2/v3/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = await parseLineJsonResponse<{ access_token?: string; expires_in?: number }>(res);
    if (!parsed.ok || !parsed.data?.access_token) {
      return {
        ok: false,
        status: parsed.status,
        error: parsed.error || 'ไม่สามารถออก Stateless Access Token จาก LINE ได้',
        rawError: parsed.rawError,
      };
    }
    const expiresIn = Number(parsed.data.expires_in) || 900;
    const ttlMs = Math.max(60_000, expiresIn * 1000 - STATELESS_CACHE_BUFFER_MS);
    statelessTokenCache.set(key, {
      token: parsed.data.access_token,
      expiresAt: now + ttlMs,
    });
    return {
      ok: true,
      status: 200,
      data: { accessToken: parsed.data.access_token, expiresIn },
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ LINE OAuth ได้ กรุณาลองใหม่อีกครั้ง',
      rawError: err instanceof Error ? err.message : String(err),
    };
  }
}

async function lineRequest<T>(
  path: string,
  accessToken: string,
  options?: { method?: string; body?: unknown; retryKey?: string; baseUrl?: string }
): Promise<LineApiResult<T>> {
  const method = options?.method || 'GET';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.retryKey) {
    headers['X-Line-Retry-Key'] = options.retryKey;
  }

  try {
    const res = await fetch(`${options?.baseUrl || LINE_API_BASE}${path}`, {
      method,
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return parseLineJsonResponse<T>(res, Boolean(options?.retryKey));
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: 'ไม่สามารถเชื่อมต่อ LINE Messaging API ได้ กรุณาลองใหม่',
      rawError: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getBotInfo(accessToken: string): Promise<LineApiResult<LineBotInfo>> {
  return lineRequest<LineBotInfo>('/v2/bot/info', accessToken);
}

export async function getWebhookEndpoint(accessToken: string): Promise<LineApiResult<LineWebhookEndpointInfo>> {
  return lineRequest<LineWebhookEndpointInfo>('/v2/bot/channel/webhook/endpoint', accessToken);
}

export async function setWebhookEndpoint(
  accessToken: string,
  endpoint: string
): Promise<LineApiResult<Record<string, never>>> {
  return lineRequest('/v2/bot/channel/webhook/endpoint', accessToken, {
    method: 'PUT',
    body: { endpoint },
  });
}

export async function testWebhookEndpoint(
  accessToken: string,
  endpoint?: string
): Promise<LineApiResult<LineWebhookTestInfo>> {
  return lineRequest<LineWebhookTestInfo>('/v2/bot/channel/webhook/test', accessToken, {
    method: 'POST',
    body: endpoint ? { endpoint } : {},
  });
}

export async function getMessageQuota(accessToken: string): Promise<LineApiResult<LineQuotaInfo>> {
  return lineRequest<LineQuotaInfo>('/v2/bot/message/quota', accessToken);
}

export async function getMessageQuotaConsumption(
  accessToken: string
): Promise<LineApiResult<LineQuotaConsumptionInfo>> {
  return lineRequest<LineQuotaConsumptionInfo>('/v2/bot/message/quota/consumption', accessToken);
}

export async function getUserProfile(accessToken: string, userId: string): Promise<LineApiResult<LineUserProfile>> {
  return lineRequest<LineUserProfile>(`/v2/bot/profile/${encodeURIComponent(userId)}`, accessToken);
}

// Free 0-quota LINE Messaging API: marks customer messages as "Read" in LINE app
export async function markChatAsRead(
  accessToken: string,
  markAsReadToken: string
): Promise<LineApiResult<Record<string, unknown>>> {
  return lineRequest('/v2/bot/chat/markAsRead', accessToken, {
    method: 'POST',
    body: { markAsReadToken },
  });
}

// Free 0-quota LINE Messaging API: shows typing/loading dots (5-60s, multiple of 5) in customer's LINE chat
export async function startLoadingAnimation(
  accessToken: string,
  chatId: string,
  loadingSeconds = 15
): Promise<LineApiResult<Record<string, unknown>>> {
  const clamped = Math.max(5, Math.min(60, Math.round(loadingSeconds / 5) * 5));
  return lineRequest('/v2/bot/chat/loading/start', accessToken, {
    method: 'POST',
    body: { chatId, loadingSeconds: clamped },
  });
}

export async function replyMessage(
  accessToken: string,
  replyToken: string,
  messages: LineOutboundMessage[]
): Promise<LineApiResult<Record<string, unknown>>> {
  return lineRequest('/v2/bot/message/reply', accessToken, {
    method: 'POST',
    body: { replyToken, messages: messages.slice(0, 5) },
  });
}

export async function pushMessage(
  accessToken: string,
  to: string,
  messages: LineOutboundMessage[],
  retryKey?: string
): Promise<LineApiResult<Record<string, unknown>>> {
  return lineRequest('/v2/bot/message/push', accessToken, {
    method: 'POST',
    body: { to, messages: messages.slice(0, 5) },
    retryKey,
  });
}

export async function broadcastMessage(
  accessToken: string,
  messages: LineOutboundMessage[],
  retryKey?: string
): Promise<LineApiResult<Record<string, unknown>>> {
  return lineRequest('/v2/bot/message/broadcast', accessToken, {
    method: 'POST',
    body: { messages: messages.slice(0, 5) },
    retryKey,
  });
}

export async function multicastMessage(
  accessToken: string,
  to: string[],
  messages: LineOutboundMessage[],
  retryKey?: string
): Promise<LineApiResult<Record<string, unknown>>> {
  return lineRequest('/v2/bot/message/multicast', accessToken, {
    method: 'POST',
    body: { to: to.slice(0, 500), messages: messages.slice(0, 5) },
    retryKey,
  });
}

export const LINE_MAX_INBOUND_BYTES = 5 * 1024 * 1024; // 5 MB (matches ZZChat R2 storage policy)

export async function streamLineMessageContentToR2(
  accessToken: string,
  messageId: string,
  bucket: R2Bucket,
  resolveKeyAndMeta: (contentType: string) => { key: string; mime: string; ext: string; isImage: boolean } | null,
  options?: { maxBytes?: number; previewOnly?: boolean }
): Promise<
  | { ok: true; key: string; mime: string; ext: string; isImage: boolean; size: number }
  | { ok: false; status?: number; tooLarge?: boolean; unsupported?: boolean; error: string }
> {
  const maxBytes = options?.maxBytes ?? LINE_MAX_INBOUND_BYTES;
  const suffix = options?.previewOnly ? '/content/preview' : '/content';
  try {
    const res = await fetch(`${LINE_DATA_API_BASE}/v2/bot/message/${encodeURIComponent(messageId)}${suffix}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, error: `ดาวน์โหลดไฟล์จาก LINE ไม่สำเร็จ (HTTP ${res.status})` };
    }
    const contentType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const contentLengthHeader = res.headers.get('content-length');
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;

    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, tooLarge: true, error: `ขนาดไฟล์เกิน ${Math.round(maxBytes / (1024 * 1024))}MB` };
    }

    const meta = resolveKeyAndMeta(contentType);
    if (!meta) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, unsupported: true, error: 'ไม่รองรับประเภทไฟล์นี้' };
    }

    // Fast 0-copy streaming path into R2 when Content-Length is known (avoids buffering MBs into Worker V8 RAM!)
    if (Number.isFinite(contentLength) && contentLength > 0 && res.body) {
      const fixed = new FixedLengthStream(contentLength);
      const pipePromise = res.body.pipeTo(fixed.writable);
      const putPromise = bucket.put(meta.key, fixed.readable, {
        httpMetadata: { contentType: meta.mime, cacheControl: 'public, max-age=31536000, immutable' },
      });
      await Promise.all([pipePromise, putPromise]);
      return { ok: true, ...meta, size: contentLength };
    }

    // Chunked fallback without Content-Length: read stream incrementally and abort immediately if > maxBytes
    if (!res.body) {
      return { ok: false, error: 'ไม่พบเนื้อหาไฟล์จาก LINE' };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, tooLarge: true, error: `ขนาดไฟล์เกิน ${Math.round(maxBytes / (1024 * 1024))}MB` };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (total === 0) {
      return { ok: false, error: 'ไฟล์จาก LINE ว่างเปล่า' };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    await bucket.put(meta.key, merged, {
      httpMetadata: { contentType: meta.mime, cacheControl: 'public, max-age=31536000, immutable' },
    });
    return { ok: true, ...meta, size: total };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'ไม่สามารถดาวน์โหลดไฟล์จาก LINE ได้',
    };
  }
}
