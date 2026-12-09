// Cloudflare Durable Object Real-time Hub using WebSocket Hibernation API + DO SQLite Hot Read Cache
// All per-socket metadata is stored via ws.serializeAttachment() / ws.deserializeAttachment()
// so the Durable Object can safely hibernate between events without losing session state.

import { DurableObject } from 'cloudflare:workers';
import type {
  Admin,
  ChatMessage,
  FaqItem,
  HandoffLog,
  Room,
  SiteSettings,
  WsClientEvent,
  WsServerEvent,
} from '../src/shared/types.ts';
import {
  getCustomerVisibleAdminName,
  getWidgetSigningSecret,
  hasPermission,
  hashSessionToken,
  verifyCustomerSessionToken,
} from './auth.ts';
import {
  acceptRoom,
  canAdminAccessRoom,
  getAdminInitBundle,
  getAdminSessionByToken,
  getCustomerMessagesSince,
  getMutedRoomIds,
  getPinnedRoomIds,
  getRoomById,
  getSiteSettings,
  handoffRoom,
  listAdmins,
  listCannedResponses,
  listCategories,
  listFaqs,
  listLineChannels,
  listRoomsByCustomer,
  listTags,
  markRoomReadAndFetchLineToken,
  resolveRoom,
  sanitizeLineChannelForAdmin,
  sanitizeRoomForCustomer,
  saveMessage,
} from './db.ts';
import {
  sendLineLoadingAnimationAsync,
  sendLineMarkAsReadWithToken,
  type DirectLineTokenCache,
} from './lineService.ts';

const MAX_WS_FRAME_BYTES = 64 * 1024; // 64 KiB max frame size
const HOT_CACHE_TTL_MS = 5 * 60 * 1000; // 5-min DO SQLite hot read cache (invalidated immediately on mutations)

type WsChannel = 'admin' | 'widget';

interface PendingSocketMeta {
  role: 'pending';
  channel: WsChannel;
  cookieToken: string | null;
  originValid: boolean;
  expectedRoomId?: string | null;
}

interface AdminSocketMeta {
  role: 'admin';
  channel: WsChannel;
  adminId: string;
  tokenHash: string;
  expiresAt?: number;
}

interface CustomerSocketMeta {
  role: 'customer';
  channel: WsChannel;
  roomId: string;
  customerId: string;
  since: number;
}

type SocketMeta = PendingSocketMeta | AdminSocketMeta | CustomerSocketMeta;

function parseCookieToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === 'ed_session') {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim()) || null;
      } catch {
        return part.slice(idx + 1).trim() || null;
      }
    }
  }
  return null;
}

function isOriginSameAsRequest(request: Request): boolean {
  const origin = request.headers.get('Origin');
  // Non-browser clients (e.g. CLI/tests) do not send Origin
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const reqUrl = new URL(request.url);
    const xfProto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    const expectedProto = xfProto === 'https' ? 'https:' : reqUrl.protocol;
    const expectedHost = (request.headers.get('host') || reqUrl.host).toLowerCase();
    return originUrl.protocol === expectedProto && originUrl.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

export class ChatHub extends DurableObject<Env> {
  // L1 RAM cache backed by L2 DO SQLite (`this.ctx.storage.sql`) — survives hibernation with 0ms local read latency!
  private memCache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Reply to heartbeat pings without waking the Durable Object from hibernation (0 req, 0 GB-s)
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')
    );
    // Initialize lightweight DO SQLite hot cache table once
    this.ctx.blockConcurrencyWhile(async () => {
      try {
        this.ctx.storage.sql.exec(`
          CREATE TABLE IF NOT EXISTS kv_cache (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            expires_at INTEGER NOT NULL
          )
        `);
        this.ctx.storage.sql.exec('DELETE FROM kv_cache WHERE expires_at <= ?', Date.now());
      } catch {
        // Ignore if SQLite storage is unavailable in legacy test harness
      }
    });
  }

  // --- DO SQLite + L1 RAM Hot Read Cache Helpers (0 network hops!) ---
  private cacheGet<T>(key: string): T | null {
    const now = Date.now();
    const mem = this.memCache.get(key);
    if (mem && mem.expiresAt > now) {
      return mem.value as T;
    }
    try {
      const rows = this.ctx.storage.sql
        .exec<{ value: string; expires_at: number }>('SELECT value, expires_at FROM kv_cache WHERE key = ?', key)
        .toArray();
      const row = rows[0];
      if (row && Number(row.expires_at) > now) {
        const parsed = JSON.parse(row.value) as T;
        this.memCache.set(key, { value: parsed, expiresAt: Number(row.expires_at) });
        return parsed;
      }
    } catch {
      // Ignore cache read failure
    }
    return null;
  }

  private cacheSet<T>(key: string, value: T, ttlMs = HOT_CACHE_TTL_MS): void {
    const expiresAt = Date.now() + ttlMs;
    this.memCache.set(key, { value, expiresAt });
    try {
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO kv_cache (key, value, expires_at) VALUES (?, ?, ?)',
        key,
        JSON.stringify(value),
        expiresAt
      );
    } catch {
      // Ignore cache write failure
    }
  }

  private cacheSetIfMissingOrStale<T>(key: string, value: T, ttlMs = HOT_CACHE_TTL_MS): void {
    if (this.cacheGet<T>(key) !== null) return;
    this.cacheSet(key, value, ttlMs);
  }

  private cacheDeletePrefix(prefix: string): void {
    for (const k of Array.from(this.memCache.keys())) {
      if (k === prefix || k.startsWith(prefix)) {
        this.memCache.delete(k);
      }
    }
    try {
      this.ctx.storage.sql.exec('DELETE FROM kv_cache WHERE key = ? OR key LIKE ?', prefix, `${prefix}%`);
    } catch {
      // Ignore cache delete failure
    }
  }

  private async getCachedAdmins(forceRefresh = false): Promise<Admin[]> {
    if (!forceRefresh) {
      const cached = this.cacheGet<Admin[]>('admins');
      if (cached) return cached;
    }
    const admins = await listAdmins(this.env.DB);
    this.cacheSet('admins', admins, HOT_CACHE_TTL_MS);
    return admins;
  }

  private async getCachedSiteSettings(forceRefresh = false): Promise<SiteSettings> {
    if (!forceRefresh) {
      const cached = this.cacheGet<SiteSettings>('site_settings');
      if (cached) return cached;
    }
    const settings = await getSiteSettings(this.env.DB);
    this.cacheSet('site_settings', settings, HOT_CACHE_TTL_MS);
    return settings;
  }

  private async getCachedPublicFaqs(forceRefresh = false): Promise<FaqItem[]> {
    if (!forceRefresh) {
      const cached = this.cacheGet<FaqItem[]>('public_faqs');
      if (cached) return cached;
    }
    const faqs = await listFaqs(this.env.DB, true);
    this.cacheSet('public_faqs', faqs, HOT_CACHE_TTL_MS);
    return faqs;
  }

  // --- Shared LINE Stateless Token Cache RPCs (eliminates OAuth cold-miss across Worker isolates) ---
  async getCachedLineToken(key: string): Promise<string | null> {
    return this.cacheGet<string>(`line_tok:${key}`);
  }

  async setCachedLineToken(key: string, token: string, ttlMs: number): Promise<void> {
    this.cacheSet(`line_tok:${key}`, token, Math.max(30_000, ttlMs));
  }

  async clearCachedLineToken(prefix?: string): Promise<void> {
    this.cacheDeletePrefix(prefix ? `line_tok:${prefix}` : 'line_tok:');
  }

  private getEnvSecret(): string | undefined {
    const e = this.env as unknown as Record<string, string | undefined>;
    return e.WIDGET_SIGNING_SECRET;
  }

  private getPublicOrigin(): string {
    const e = this.env as unknown as Record<string, string | undefined>;
    return (e.PUBLIC_CHAT_ORIGIN || '').trim().replace(/\/+$/, '');
  }

  private getPublicMediaOrigin(): string {
    const e = this.env as unknown as Record<string, string | undefined>;
    return (e.PUBLIC_MEDIA_ORIGIN || '').trim().replace(/\/+$/, '');
  }

  private getDirectTokenCache(): DirectLineTokenCache {
    return {
      getToken: (key: string) => this.cacheGet<string>(`line_tok:${key}`),
      setToken: (key: string, token: string, ttlMs: number) => {
        this.cacheSet(`line_tok:${key}`, token, Math.max(30_000, ttlMs));
      },
    };
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    if (url.pathname !== '/ws/admin' && url.pathname !== '/ws/widget') {
      return new Response('Not found', { status: 404 });
    }
    const channel: WsChannel = url.pathname === '/ws/admin' ? 'admin' : 'widget';
    const originValid = isOriginSameAsRequest(request);

    // Block cross-site WebSocket hijacking (CSWSH) on admin channel at upgrade time
    if (channel === 'admin' && !originValid) {
      return new Response('Forbidden origin', { status: 403 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const cookieToken = channel === 'admin' ? parseCookieToken(request.headers.get('Cookie')) : null;
    const tags: string[] = [channel];
    const roomHint = url.searchParams.get('roomId');
    let expectedRoomId: string | null = null;
    if (channel === 'widget') {
      if (roomHint && /^[a-zA-Z0-9_-]{4,80}$/.test(roomHint)) {
        expectedRoomId = roomHint;
        tags.push(`room:${roomHint}`);
      } else {
        tags.push('widget-unindexed');
      }
    }

    this.ctx.acceptWebSocket(server, tags);
    const initialMeta: PendingSocketMeta = { role: 'pending', channel, cookieToken, originValid, expectedRoomId };
    server.serializeAttachment(initialMeta);

    return new Response(null, { status: 101, webSocket: client });
  }

  private getMeta(ws: WebSocket): SocketMeta | null {
    try {
      const raw = ws.deserializeAttachment() as SocketMeta | null | undefined;
      return raw ?? null;
    } catch {
      return null;
    }
  }

  private send(ws: WebSocket, payload: WsServerEvent): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing/closed sockets
    }
  }

  private sendAck(
    ws: WebSocket,
    requestId: string | undefined,
    result: { ok: boolean; error?: string; room?: Room; message?: ChatMessage }
  ): void {
    if (!requestId) return;
    this.send(ws, {
      type: 'action:ack',
      requestId,
      ok: result.ok,
      error: result.error,
      room: result.room,
      message: result.message,
    });
  }

  private getCandidateAdminSockets(): Array<{ ws: WebSocket; meta: AdminSocketMeta }> {
    const out: Array<{ ws: WebSocket; meta: AdminSocketMeta }> = [];
    const seen = new Set<WebSocket>();
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets('admin')) {
      if (seen.has(ws)) continue;
      seen.add(ws);
      const meta = this.getMeta(ws);
      if (meta?.role === 'admin') {
        if (typeof meta.expiresAt === 'number' && meta.expiresAt > 0 && meta.expiresAt <= now) {
          this.closeUnauthorized(ws);
          continue;
        }
        out.push({ ws, meta });
      }
    }
    return out;
  }

  private getCandidateCustomerSockets(roomId?: string): Array<{ ws: WebSocket; meta: CustomerSocketMeta }> {
    const out: Array<{ ws: WebSocket; meta: CustomerSocketMeta }> = [];
    const seen = new Set<WebSocket>();
    // O(1) lookup by room:<id> tag for real widget clients; only fall back to unindexed sockets if present
    const tags = roomId ? [`room:${roomId}`, 'widget-unindexed'] : ['widget'];
    for (const tag of tags) {
      for (const ws of this.ctx.getWebSockets(tag)) {
        if (seen.has(ws)) continue;
        seen.add(ws);
        const meta = this.getMeta(ws);
        if (meta?.role === 'customer' && (!roomId || meta.roomId === roomId)) {
          out.push({ ws, meta });
        }
      }
    }
    return out;
  }

  private closeUnauthorized(ws: WebSocket, message = 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'): void {
    this.send(ws, { type: 'error', code: 'AUTH_EXPIRED', message });
    try {
      ws.close(4001, 'Unauthorized');
    } catch {
      // Ignore already closed
    }
  }

  // Fast 0-D1-query admin auth inside DO: session validity is enforced at subscribe time + immediate revocation via revoke*Sockets()
  private async getAuthedAdmin(ws: WebSocket): Promise<Admin | null> {
    const meta = this.getMeta(ws);
    if (!meta || meta.role !== 'admin') return null;
    if (typeof meta.expiresAt === 'number' && meta.expiresAt > 0 && meta.expiresAt <= Date.now()) {
      this.closeUnauthorized(ws);
      return null;
    }
    const admins = await this.getCachedAdmins();
    const admin = admins.find((a) => a.id === meta.adminId) ?? null;
    if (!admin) {
      this.closeUnauthorized(ws);
      return null;
    }
    return admin;
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const byteLength =
      typeof message === 'string' ? new TextEncoder().encode(message).byteLength : message.byteLength;
    if (byteLength > MAX_WS_FRAME_BYTES) {
      this.send(ws, { type: 'error', message: 'ขนาดข้อความ WebSocket เกินกำหนด' });
      return;
    }

    let rawText: string;
    if (typeof message === 'string') {
      rawText = message;
    } else {
      rawText = new TextDecoder().decode(message);
    }

    let event: WsClientEvent;
    try {
      event = JSON.parse(rawText) as WsClientEvent;
    } catch {
      this.send(ws, { type: 'error', message: 'รูปแบบข้อความ WebSocket ไม่ถูกต้อง' });
      return;
    }

    try {
      await this.handleClientEvent(ws, event);
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'ws_event_error',
          eventType: event?.type ?? 'unknown',
          error: err instanceof Error ? err.message : String(err),
        })
      );
      const reqId = (event as { requestId?: string })?.requestId;
      if (reqId) {
        this.sendAck(ws, reqId, { ok: false, error: 'เกิดข้อผิดพลาดในการประมวลผลคำสั่ง' });
      }
      this.send(ws, { type: 'error', message: 'เกิดข้อผิดพลาดในการประมวลผลข้อความ' });
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): void {
    try {
      ws.close(code, reason);
    } catch {
      // Socket already closed
    }
  }

  webSocketError(ws: WebSocket, error: unknown): void {
    console.error(
      JSON.stringify({
        message: 'ws_socket_error',
        error: error instanceof Error ? error.message : String(error),
      })
    );
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // Ignore close error
    }
  }

  private async handleClientEvent(ws: WebSocket, event: WsClientEvent): Promise<void> {
    const db = this.env.DB;

    switch (event.type) {
      case 'ping': {
        this.send(ws, { type: 'pong' });
        return;
      }

      case 'admin:subscribe': {
        const currentMeta = this.getMeta(ws);
        if (!currentMeta) return;
        if (currentMeta.channel !== 'admin') {
          this.closeUnauthorized(ws, 'ช่องทางนี้ไม่รองรับการเชื่อมต่อแอดมิน กรุณาใช้ /ws/admin');
          return;
        }
        if (currentMeta.role === 'pending' && !currentMeta.originValid) {
          this.closeUnauthorized(ws, 'คำขอเชื่อมต่อไม่ผ่านการตรวจสอบแหล่งที่มา');
          return;
        }
        const cookieFallback = currentMeta.role === 'pending' ? currentMeta.cookieToken : null;
        const resolvedToken = (typeof event.token === 'string' && event.token.trim()) || cookieFallback || '';
        const session = await getAdminSessionByToken(db, resolvedToken);
        if (!session) {
          this.closeUnauthorized(ws);
          return;
        }
        const { admin, expiresAt } = session;
        const tokenHash = await hashSessionToken(resolvedToken);
        const adminMeta: AdminSocketMeta = {
          role: 'admin',
          channel: currentMeta.channel,
          adminId: admin.id,
          tokenHash,
          expiresAt,
        };
        ws.serializeAttachment(adminMeta);

        const initBundle = await getAdminInitBundle(db, admin, this.getPublicOrigin());
        // Warm DO SQLite hot cache only when empty or expired (avoids redundant SQLite writes on reconnects)
        this.cacheSetIfMissingOrStale('admins', initBundle.admins, HOT_CACHE_TTL_MS);
        this.cacheSetIfMissingOrStale('site_settings', initBundle.siteSettings, HOT_CACHE_TTL_MS);
        this.cacheSetIfMissingOrStale(
          'public_faqs',
          initBundle.faqs.filter((f) => f.isActive),
          HOT_CACHE_TTL_MS
        );

        this.send(ws, {
          type: 'init:admin',
          ...initBundle,
        });
        return;
      }

      case 'customer:subscribe': {
        const currentMeta = this.getMeta(ws);
        if (!currentMeta) return;
        if (currentMeta.channel === 'admin') {
          this.closeUnauthorized(ws, 'ช่องทางนี้ไม่รองรับการเชื่อมต่อลูกค้า');
          return;
        }

        const secret = await getWidgetSigningSecret(db, this.getEnvSecret());
        const verified = await verifyCustomerSessionToken(secret, event.sessionToken);
        if (!verified || verified.rid !== event.roomId || verified.cid !== event.customerId) {
          this.closeUnauthorized(ws, 'ไม่สามารถยืนยันตัวตนเซสชันแชตได้ กรุณาเริ่มเซสชันใหม่');
          return;
        }
        if (
          (currentMeta.role === 'pending' && currentMeta.expectedRoomId && currentMeta.expectedRoomId !== event.roomId) ||
          (currentMeta.role === 'customer' && currentMeta.roomId !== event.roomId)
        ) {
          this.closeUnauthorized(ws, 'รหัสห้องแชตไม่ตรงกับการเชื่อมต่อ กรุณาเชื่อมต่อใหม่');
          return;
        }

        const room = await getRoomById(db, event.roomId);
        if (!room || room.customerId !== verified.cid) {
          this.send(ws, { type: 'error', message: 'ไม่พบห้องแชตที่ระบุ' });
          return;
        }
        const customerMeta: CustomerSocketMeta = {
          role: 'customer',
          channel: currentMeta.channel,
          roomId: room.id,
          customerId: room.customerId,
          since: verified.since,
        };
        ws.serializeAttachment(customerMeta);

        const safeRoom = sanitizeRoomForCustomer(room);
        // siteSettings & publicFaqs served from DO SQLite hot cache (0 D1 queries!); messages paginated LIMIT 50
        const [pagedMsgs, siteSettings, faqs] = await Promise.all([
          getCustomerMessagesSince(db, room.customerId, verified.since, { limit: 50 }),
          this.getCachedSiteSettings(),
          this.getCachedPublicFaqs(),
        ]);

        this.send(ws, {
          type: 'init:customer',
          room: safeRoom,
          messages: pagedMsgs.messages,
          hasMoreMessages: pagedMsgs.hasMoreMessages,
          queuePosition: safeRoom.queuePosition,
          siteSettings,
          faqs,
        });
        return;
      }

      case 'message:send': {
        const content = (event.content || '').trim();
        const imageUrl = event.imageUrl ?? null;
        const attachmentUrl = event.attachmentUrl ?? null;
        if (attachmentUrl) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ระบบรองรับเฉพาะการส่งข้อความและรูปภาพเท่านั้น' });
          return;
        }
        if (!content && !imageUrl) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'กรุณาระบุข้อความหรือรูปภาพ' });
          return;
        }
        const room = await getRoomById(db, event.roomId);
        if (!room) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่พบห้องแชต' });
          return;
        }

        if (event.senderType === 'admin') {
          const admin = await this.getAuthedAdmin(ws);
          if (!admin || !canAdminAccessRoom(admin, room)) {
            this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชตนี้' });
            this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชตนี้' });
            return;
          }
          if (room.channelType === 'line' && !event.isInternal) {
            this.sendAck(ws, event.requestId, { ok: false, error: 'ข้อความตอบกลับลูกค้า LINE OA ต้องส่งผ่าน REST API' });
            return;
          }
          const saved = await saveMessage(db, {
            id: event.clientMessageId,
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
            isInternal: Boolean(event.isInternal),
            mentionedAdminIds: Array.isArray(event.mentionedAdminIds) ? event.mentionedAdminIds : [],
            channelType: room.channelType || 'web',
            skipAdminLookup: true,
            preloadedRoom: room,
            publicMediaOrigin: this.getPublicMediaOrigin(),
          });
          await this.notifyMessageCreated(saved.message, saved.room);
          this.sendAck(ws, event.requestId, { ok: true, room: saved.room, message: saved.message });
          return;
        }

        const meta = this.getMeta(ws);
        if (!meta || meta.role !== 'customer' || meta.roomId !== room.id || meta.customerId !== room.customerId) {
          return;
        }
        if (room.status === 'resolved') {
          this.sendAck(ws, event.requestId, {
            ok: false,
            error: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่',
          });
          this.send(ws, {
            type: 'error',
            code: 'ROOM_RESOLVED',
            message: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่',
          });
          return;
        }
        const saved = await saveMessage(db, {
          id: event.clientMessageId,
          roomId: room.id,
          customerId: room.customerId,
          senderType: 'customer',
          senderId: room.customerId,
          senderName: room.customer?.fullName || event.senderName || 'ลูกค้า',
          content,
          imageUrl,
          attachmentUrl: null,
          attachmentName: null,
          attachmentMime: null,
          attachmentSize: null,
          isInternal: false,
          mentionedAdminIds: [],
          preloadedRoom: room,
          publicMediaOrigin: this.getPublicMediaOrigin(),
        });
        await this.notifyMessageCreated(saved.message, saved.room);
        this.sendAck(ws, event.requestId, {
          ok: true,
          room: sanitizeRoomForCustomer(saved.room),
          message: saved.message,
        });
        return;
      }

      case 'room:accept': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'เซสชันหมดอายุ' });
          return;
        }
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' });
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' });
          return;
        }
        const result = await acceptRoom(db, event.roomId, admin.id);
        if (!result) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ห้องแชตนี้ถูกรับดูแลไปแล้ว' });
          this.send(ws, { type: 'error', message: 'ห้องแชตนี้ถูกรับดูแลไปแล้ว' });
          return;
        }
        await this.notifyRoomAction(result.systemMessage, result.room);
        this.sendAck(ws, event.requestId, { ok: true, room: result.room, message: result.systemMessage });
        // Free 0-quota LINE Loading Animation when admin accepts a LINE chat (offload to Queue when bound so DO hibernates immediately!)
        if (result.room.channelType === 'line' && result.room.lineChannelId && result.room.customer?.lineUserId) {
          if (this.env.LINE_QUEUE) {
            this.ctx.waitUntil(
              this.env.LINE_QUEUE.send({
                kind: 'line_loading_animation',
                lineChannelId: result.room.lineChannelId,
                lineUserId: result.room.customer.lineUserId,
                loadingSeconds: 15,
              }).catch(() => {})
            );
          } else {
            this.ctx.waitUntil(
              sendLineLoadingAnimationAsync(
                this.env,
                result.room.lineChannelId,
                result.room.customer.lineUserId,
                15,
                this.getDirectTokenCache()
              )
            );
          }
        }
        return;
      }

      case 'room:handoff': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin || !hasPermission(admin, 'canTransferChat')) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'บัญชีของคุณไม่มีสิทธิ์โอนแชต' });
          this.send(ws, { type: 'error', message: 'บัญชีของคุณไม่มีสิทธิ์โอนแชต' });
          return;
        }
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' });
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์เข้าถึงห้องแชตนี้' });
          return;
        }
        const result = await handoffRoom(db, {
          roomId: event.roomId,
          fromAdminId: admin.id,
          toAdminId: event.toAdminId,
          toCategoryId: event.toCategoryId,
          note: event.note || '',
        });
        if (!result) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่สามารถโอนห้องแชตที่ปิดเคสแล้วได้' });
          this.send(ws, { type: 'error', message: 'ไม่สามารถโอนห้องแชตที่ปิดเคสแล้วได้' });
          return;
        }
        await this.notifyHandoff(result);
        this.sendAck(ws, event.requestId, { ok: true, room: result.room, message: result.systemMessage });
        return;
      }

      case 'room:resolve': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'เซสชันหมดอายุ' });
          return;
        }
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' });
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' });
          return;
        }
        const result = await resolveRoom(db, event.roomId, admin.id);
        if (!result) {
          this.sendAck(ws, event.requestId, { ok: false, error: 'ไม่พบห้องแชตหรือปิดเคสไปแล้ว' });
          return;
        }
        await this.notifyRoomAction(result.systemMessage, result.room);
        this.sendAck(ws, event.requestId, { ok: true, room: result.room, message: result.systemMessage });
        return;
      }

      case 'room:mark_read': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) return;
        const readRes = await markRoomReadAndFetchLineToken(db, event.roomId);
        // Free 0-quota LINE Mark as Read API (offload to Queue when bound so DO never self-RPCs or blocks hibernation!)
        if (targetRoom.channelType === 'line' && readRes.markAsReadToken && readRes.lineChannelId) {
          if (this.env.LINE_QUEUE) {
            this.ctx.waitUntil(
              this.env.LINE_QUEUE.send({
                kind: 'line_mark_read',
                lineChannelId: readRes.lineChannelId,
                markAsReadToken: readRes.markAsReadToken,
              }).catch(() => {})
            );
          } else {
            this.ctx.waitUntil(
              sendLineMarkAsReadWithToken(
                this.env,
                readRes.lineChannelId,
                readRes.markAsReadToken,
                this.getDirectTokenCache()
              )
            );
          }
        }
        if (readRes.changed && targetRoom.unreadByAdmin > 0) {
          await this.broadcastRoomUpdated({ ...targetRoom, unreadByAdmin: 0 });
        }
        return;
      }
    }
  }

  // --- Internal Broadcast Helpers (Zero Pin/Mute D1 Queries, Delta-only Admin Broadcasts!) ---
  private broadcastAdmins(payload: WsServerEvent): void {
    for (const { ws } of this.getCandidateAdminSockets()) {
      this.send(ws, payload);
    }
  }

  private async broadcastRoomUpdated(room: Room, isNewQueued = false): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const customerSockets = this.getCandidateCustomerSockets(room.id);
    if (adminSockets.length === 0 && customerSockets.length === 0) return;

    if (adminSockets.length > 0) {
      // Zero D1 pin/mute queries! Frontend preserves each admin's isPinned/isMuted state locally.
      const admins = await this.getCachedAdmins();
      const adminsMap = new Map(admins.map((a) => [a.id, a]));

      for (const { ws, meta } of adminSockets) {
        const admin = adminsMap.get(meta.adminId);
        if (!admin || !canAdminAccessRoom(admin, room)) continue;
        this.send(ws, {
          type: 'room:updated',
          room,
          ...(isNewQueued ? { isNewQueued: true } : {}),
        });
      }
    }

    if (customerSockets.length > 0) {
      const safeRoom = sanitizeRoomForCustomer(room);
      for (const { ws } of customerSockets) {
        this.send(ws, { type: 'room:updated', room: safeRoom });
      }
    }
  }

  // Lightweight queued position sync (1 index-backed SELECT id query, zero customer/admin joins)
  private async broadcastQueuedCustomersPosition(): Promise<void> {
    const customerSockets = this.getCandidateCustomerSockets();
    if (customerSockets.length === 0) return;

    const { results } = await this.env.DB.prepare(
      "SELECT id FROM rooms WHERE status = 'queued' ORDER BY created_at ASC, id ASC"
    ).all<{ id: string }>();
    if (!results || results.length === 0) return;

    const posMap = new Map<string, number>();
    for (let i = 0; i < results.length; i++) {
      posMap.set(String(results[i].id), i + 1);
    }

    for (const { ws, meta } of customerSockets) {
      const pos = posMap.get(meta.roomId);
      if (pos !== undefined) {
        this.send(ws, { type: 'queue:position', roomId: meta.roomId, queuePosition: pos });
      }
    }
  }

  // --- Public Durable Object RPC Methods (called from REST Worker) ---
  async revokeSessionSockets(tokenHash: string): Promise<void> {
    for (const { ws, meta } of this.getCandidateAdminSockets()) {
      if (meta.tokenHash === tokenHash) {
        this.closeUnauthorized(ws, 'ออกจากระบบแล้ว');
      }
    }
  }

  async revokeAdminSockets(adminId: string, exceptTokenHash?: string): Promise<void> {
    for (const { ws, meta } of this.getCandidateAdminSockets()) {
      if (meta.adminId === adminId && (!exceptTokenHash || meta.tokenHash !== exceptTokenHash)) {
        this.closeUnauthorized(ws, 'สิทธิ์หรือรหัสผ่านของคุณถูกเปลี่ยนแปลง กรุณาเข้าสู่ระบบใหม่');
      }
    }
  }

  async notifyRoomUpdatedToAdmins(room: Room): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    if (adminSockets.length === 0) return;
    const admins = await this.getCachedAdmins();
    const adminsMap = new Map(admins.map((a) => [a.id, a]));
    for (const { ws, meta } of adminSockets) {
      const admin = adminsMap.get(meta.adminId);
      if (admin && canAdminAccessRoom(admin, room)) {
        this.send(ws, { type: 'room:updated', room });
      }
    }
  }

  async notifyRoomsRequeued(roomIds: string[]): Promise<void> {
    if (!roomIds || roomIds.length === 0) return;
    for (const roomId of roomIds) {
      const room = await getRoomById(this.env.DB, roomId);
      if (room) {
        await this.broadcastRoomUpdated(room, true);
      }
    }
    await this.broadcastQueuedCustomersPosition();
  }

  // Delta-only queue update: sends 1 single changed room (~1-2 KB) instead of 150-200 rooms (~200 KB)!
  async notifyQueueUpdated(newQueuedRoomId?: string, changedRoom?: Room): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const customerSockets = this.getCandidateCustomerSockets();
    if (adminSockets.length === 0 && customerSockets.length === 0) return;

    let targetRoom = changedRoom ?? null;
    if (!targetRoom && newQueuedRoomId) {
      targetRoom = await getRoomById(this.env.DB, newQueuedRoomId);
    }

    if (targetRoom) {
      await this.broadcastRoomUpdated(targetRoom, Boolean(newQueuedRoomId));
    }
    if (customerSockets.length > 0) {
      await this.broadcastQueuedCustomersPosition();
    }
  }

  // Composite RPC for accept / resolve / new LINE room / contact form — Delta-only (0 full-list scans!)
  async notifyRoomAction(systemMessage: ChatMessage, room: Room, newQueuedRoomId?: string): Promise<void> {
    await this.notifyMessageCreated(systemMessage, room);
    if (newQueuedRoomId) {
      await this.broadcastRoomUpdated(room, true);
    } else {
      // Notify the target room's customer socket(s) of status transition (e.g., queued -> active / active -> resolved); outbound WS is free!
      const customerSockets = this.getCandidateCustomerSockets(room.id);
      if (customerSockets.length > 0) {
        const safeRoom = sanitizeRoomForCustomer(room);
        for (const { ws } of customerSockets) {
          this.send(ws, { type: 'room:updated', room: safeRoom });
        }
      }
    }
    // Re-sync queue positions ONLY for queued web widget customers if any are connected
    await this.broadcastQueuedCustomersPosition();
  }

  // Scoped broadcast when a customer's profile or tags change — avoids scanning all rooms in D1
  async notifyCustomerRoomsUpdated(customerId: string): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    if (adminSockets.length === 0) return;
    const rooms = await listRoomsByCustomer(this.env.DB, customerId);
    for (const room of rooms) {
      await this.broadcastRoomUpdated(room);
    }
  }

  async notifyAdminsUpdated(): Promise<void> {
    const admins = await this.getCachedAdmins(true);
    this.broadcastAdmins({ type: 'admins:updated', admins });
  }

  async notifyCategoriesUpdated(): Promise<void> {
    const categories = await listCategories(this.env.DB);
    this.cacheSet('categories', categories, HOT_CACHE_TTL_MS);
    this.broadcastAdmins({ type: 'categories:updated', categories });
  }

  async notifyTagsUpdated(customerId?: string): Promise<void> {
    const tags = await listTags(this.env.DB);
    this.broadcastAdmins({ type: 'tags:updated', tags });
    if (customerId) {
      await this.notifyCustomerRoomsUpdated(customerId);
    }
  }

  async notifyPinsUpdated(adminId: string): Promise<void> {
    const pinnedRoomIds = await getPinnedRoomIds(this.env.DB, adminId);
    for (const { ws, meta } of this.getCandidateAdminSockets()) {
      if (meta.adminId === adminId) {
        this.send(ws, { type: 'pins:updated', pinnedRoomIds });
      }
    }
  }

  async notifyMutesUpdated(adminId: string): Promise<void> {
    const mutedRoomIds = await getMutedRoomIds(this.env.DB, adminId);
    for (const { ws, meta } of this.getCandidateAdminSockets()) {
      if (meta.adminId === adminId) {
        this.send(ws, { type: 'mutes:updated', mutedRoomIds });
      }
    }
  }

  async notifySettingsUpdated(): Promise<void> {
    const siteSettings = await this.getCachedSiteSettings(true);
    for (const { ws } of this.getCandidateAdminSockets()) {
      this.send(ws, { type: 'settings:updated', siteSettings });
    }
    for (const { ws } of this.getCandidateCustomerSockets()) {
      this.send(ws, { type: 'settings:updated', siteSettings });
    }
  }

  async notifyFaqsUpdated(): Promise<void> {
    const allFaqs = await listFaqs(this.env.DB, false);
    const publicFaqs = allFaqs.filter((f) => f.isActive);
    this.cacheSet('public_faqs', publicFaqs, HOT_CACHE_TTL_MS);
    for (const { ws } of this.getCandidateAdminSockets()) {
      this.send(ws, { type: 'faqs:updated', faqs: allFaqs });
    }
    for (const { ws } of this.getCandidateCustomerSockets()) {
      this.send(ws, { type: 'faqs:updated', faqs: publicFaqs });
    }
  }

  async notifyCannedUpdated(): Promise<void> {
    const cannedResponses = await listCannedResponses(this.env.DB);
    this.broadcastAdmins({ type: 'canned:updated', cannedResponses });
  }

  async notifyLineChannelsUpdated(publicOrigin?: string): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    if (adminSockets.length === 0) return;
    const [fullChannels, admins] = await Promise.all([
      listLineChannels(this.env.DB, publicOrigin || this.getPublicOrigin()),
      this.getCachedAdmins(),
    ]);
    const adminsMap = new Map(admins.map((a) => [a.id, a]));
    const redactedChannels = fullChannels.map((ch) => sanitizeLineChannelForAdmin(ch, false));
    for (const { ws, meta } of adminSockets) {
      const admin = adminsMap.get(meta.adminId);
      if (!admin) continue;
      const canManage = hasPermission(admin, 'canManageLineChannel');
      this.send(ws, {
        type: 'line_channels:updated',
        lineChannels: canManage ? fullChannels : redactedChannels,
      });
    }
  }

  async notifyMessageUpdated(message: ChatMessage, room: Room): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    if (adminSockets.length === 0) return;
    const admins = await this.getCachedAdmins();
    const adminsMap = new Map(admins.map((a) => [a.id, a]));
    for (const { ws, meta } of adminSockets) {
      const admin = adminsMap.get(meta.adminId);
      if (admin && canAdminAccessRoom(admin, room)) {
        this.send(ws, { type: 'message:updated', message, room });
      }
    }
  }

  async notifyMessageCreated(message: ChatMessage, room: Room): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const isInternal = Boolean(message.isInternal);
    const customerSockets = isInternal ? [] : this.getCandidateCustomerSockets(room.id);
    if (adminSockets.length === 0 && customerSockets.length === 0) return;

    if (adminSockets.length > 0) {
      const mentionedSet = new Set(
        isInternal && Array.isArray(message.mentionedAdminIds) ? message.mentionedAdminIds : []
      );
      // Zero D1 pin/mute queries! Served directly from DO SQLite/RAM admins cache (0ms!)
      const admins = await this.getCachedAdmins();
      const adminsMap = new Map(admins.map((a) => [a.id, a]));

      for (const { ws, meta } of adminSockets) {
        const admin = adminsMap.get(meta.adminId);
        if (admin && canAdminAccessRoom(admin, room)) {
          this.send(ws, { type: 'message:created', message, room });
          if (mentionedSet.has(admin.id) && message.senderId !== admin.id) {
            this.send(ws, {
              type: 'admin:mentioned',
              roomId: room.id,
              fromAdminName: message.senderName,
              content: message.content,
              room,
            });
          }
        }
      }
    }

    if (customerSockets.length > 0) {
      const safeRoom = sanitizeRoomForCustomer(room);
      for (const { ws } of customerSockets) {
        this.send(ws, { type: 'message:created', message, room: safeRoom });
      }
    }
  }

  async notifyHandoff(result: { room: Room; handoff: HandoffLog; systemMessage: ChatMessage }): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const customerSockets = this.getCandidateCustomerSockets(result.room.id);

    // Use DO SQLite/RAM cached admins (0 D1 round-trips!)
    const admins = await this.getCachedAdmins();
    const adminsMap = new Map(admins.map((a) => [a.id, a]));

    for (const { ws, meta } of adminSockets) {
      const recipient = adminsMap.get(meta.adminId);
      if (!recipient) continue;
      if (canAdminAccessRoom(recipient, result.room)) {
        this.send(ws, {
          type: 'room:handoff_notice',
          roomId: result.room.id,
          handoff: result.handoff,
          room: result.room,
          systemMessage: result.systemMessage,
        });
      } else {
        this.send(ws, { type: 'room:removed', roomId: result.room.id });
      }
    }

    if (customerSockets.length > 0) {
      const fromAdmin = result.handoff.fromAdminId ? adminsMap.get(result.handoff.fromAdminId) ?? null : null;
      const toAdmin = result.handoff.toAdminId ? adminsMap.get(result.handoff.toAdminId) ?? null : null;
      const customerSafeHandoff: HandoffLog = {
        ...result.handoff,
        fromAdminName: fromAdmin ? getCustomerVisibleAdminName(fromAdmin) : result.handoff.fromAdminName,
        toAdminName: toAdmin ? getCustomerVisibleAdminName(toAdmin) : result.handoff.toAdminName,
        note: '',
      };
      const safeRoom = sanitizeRoomForCustomer(result.room);
      for (const { ws } of customerSockets) {
        this.send(ws, {
          type: 'room:handoff_notice',
          roomId: result.room.id,
          handoff: customerSafeHandoff,
          room: safeRoom,
          systemMessage: result.systemMessage,
        });
      }
    }

    await this.broadcastQueuedCustomersPosition();
  }
}
