// Cloudflare Durable Object Real-time Hub using WebSocket Hibernation API
// All per-socket metadata is stored via ws.serializeAttachment() / ws.deserializeAttachment()
// so the Durable Object can safely hibernate between events without losing session state.

import { DurableObject } from 'cloudflare:workers';
import type { Admin, ChatMessage, HandoffLog, Room, WsClientEvent, WsServerEvent } from '../src/shared/types.ts';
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
  getAdminSessionByTokenHash,
  getCustomerMessagesSince,
  getMutedRoomIds,
  getPinMuteMapsForAdmins,
  getPinnedRoomIds,
  getRoomById,
  getRoomPinMuteAdminIds,
  getSiteSettings,
  handoffRoom,
  listAdmins,
  listCannedResponses,
  listCategories,
  listFaqs,
  listLineChannels,
  listOpenRooms,
  listRooms,
  listRoomsByCustomer,
  listTags,
  markRoomReadIfUnread,
  resolveRoom,
  sanitizeLineChannelForAdmin,
  sanitizeRoomForCustomer,
  saveMessage,
} from './db.ts';

const MAX_WS_FRAME_BYTES = 64 * 1024; // 64 KiB max frame size
const ADMINS_CACHE_TTL_MS = 30_000; // 30s in-memory cache inside DO (invalidated on admin mutations)

type WsChannel = 'admin' | 'widget';

interface PendingSocketMeta {
  role: 'pending';
  channel: WsChannel;
  cookieToken: string | null;
  originValid: boolean;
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
  private adminsCache: { data: Admin[]; fetchedAt: number } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Reply to heartbeat pings without waking the Durable Object from hibernation
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')
    );
  }

  private async getCachedAdmins(forceRefresh = false): Promise<Admin[]> {
    const now = Date.now();
    if (!forceRefresh && this.adminsCache && now - this.adminsCache.fetchedAt < ADMINS_CACHE_TTL_MS) {
      return this.adminsCache.data;
    }
    const admins = await listAdmins(this.env.DB);
    this.adminsCache = { data: admins, fetchedAt: now };
    return admins;
  }

  private getEnvSecret(): string | undefined {
    const e = this.env as unknown as Record<string, string | undefined>;
    return e.WIDGET_SIGNING_SECRET;
  }

  private getPublicOrigin(): string {
    const e = this.env as unknown as Record<string, string | undefined>;
    return (e.PUBLIC_CHAT_ORIGIN || '').trim().replace(/\/+$/, '');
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
    if (channel === 'widget') {
      if (roomHint && /^[a-zA-Z0-9_-]{4,80}$/.test(roomHint)) {
        tags.push(`room:${roomHint}`);
      } else {
        tags.push('widget-unindexed');
      }
    }

    this.ctx.acceptWebSocket(server, tags);
    const initialMeta: PendingSocketMeta = { role: 'pending', channel, cookieToken, originValid };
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

  private async getAuthedAdmin(ws: WebSocket) {
    const meta = this.getMeta(ws);
    if (!meta || meta.role !== 'admin') return null;
    if (typeof meta.expiresAt === 'number' && meta.expiresAt > 0 && meta.expiresAt <= Date.now()) {
      this.closeUnauthorized(ws);
      return null;
    }
    const session = await getAdminSessionByTokenHash(this.env.DB, meta.tokenHash);
    if (!session) {
      this.closeUnauthorized(ws);
      return null;
    }
    return session.admin;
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
        const [messages, siteSettings, faqs] = await Promise.all([
          getCustomerMessagesSince(db, room.customerId, verified.since),
          getSiteSettings(db),
          listFaqs(db, true),
        ]);

        this.send(ws, {
          type: 'init:customer',
          room: safeRoom,
          messages,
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
        if (!content && !imageUrl && !attachmentUrl) return;
        const room = await getRoomById(db, event.roomId);
        if (!room) return;

        if (event.senderType === 'admin') {
          const admin = await this.getAuthedAdmin(ws);
          if (!admin || !canAdminAccessRoom(admin, room)) {
            this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชตนี้' });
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
            attachmentUrl,
            attachmentName: event.attachmentName ?? null,
            attachmentMime: event.attachmentMime ?? null,
            attachmentSize: event.attachmentSize ?? null,
            isInternal: Boolean(event.isInternal),
            mentionedAdminIds: Array.isArray(event.mentionedAdminIds) ? event.mentionedAdminIds : [],
            channelType: room.channelType || 'web',
          });
          await this.notifyMessageCreated(saved.message, saved.room);
          return;
        }

        const meta = this.getMeta(ws);
        if (!meta || meta.role !== 'customer' || meta.roomId !== room.id || meta.customerId !== room.customerId) {
          return;
        }
        if (room.status === 'resolved') {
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
          attachmentUrl,
          attachmentName: event.attachmentName ?? null,
          attachmentMime: event.attachmentMime ?? null,
          attachmentSize: event.attachmentSize ?? null,
          isInternal: false,
          mentionedAdminIds: [],
        });
        await this.notifyMessageCreated(saved.message, saved.room);
        return;
      }

      case 'room:accept': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' });
          return;
        }
        const result = await acceptRoom(db, event.roomId, admin.id);
        if (!result) {
          this.send(ws, { type: 'error', message: 'ห้องแชตนี้ถูกรับดูแลไปแล้ว' });
          return;
        }
        await this.notifyRoomAction(result.systemMessage, result.room);
        return;
      }

      case 'room:handoff': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin || !hasPermission(admin, 'canTransferChat')) {
          this.send(ws, { type: 'error', message: 'บัญชีของคุณไม่มีสิทธิ์โอนแชต' });
          return;
        }
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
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
          this.send(ws, { type: 'error', message: 'ไม่สามารถโอนห้องแชตที่ปิดเคสแล้วได้' });
          return;
        }
        await this.notifyHandoff(result);
        return;
      }

      case 'room:resolve': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' });
          return;
        }
        const result = await resolveRoom(db, event.roomId, admin.id);
        if (!result) return;
        await this.notifyRoomAction(result.systemMessage, result.room);
        return;
      }

      case 'room:mark_read': {
        const admin = await this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = await getRoomById(db, event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) return;
        if (targetRoom.unreadByAdmin <= 0) return;
        const changed = await markRoomReadIfUnread(db, event.roomId);
        if (changed) {
          await this.broadcastRoomUpdated({ ...targetRoom, unreadByAdmin: 0 });
        }
        return;
      }
    }
  }

  // --- Internal Broadcast Helpers (Zero N+1 queries) ---
  private broadcastAdmins(payload: WsServerEvent): void {
    for (const { ws } of this.getCandidateAdminSockets()) {
      this.send(ws, payload);
    }
  }

  private broadcastCustomerRoom(roomId: string, payload: WsServerEvent): void {
    for (const { ws } of this.getCandidateCustomerSockets(roomId)) {
      this.send(ws, payload);
    }
  }

  private async broadcastAdminsFilteredRooms(newQueuedRoomId?: string, preloadedRooms?: Room[]): Promise<Room[] | null> {
    const adminSockets = this.getCandidateAdminSockets();
    if (adminSockets.length === 0) return preloadedRooms ?? null;

    const db = this.env.DB;
    const uniqueAdminIds = Array.from(new Set(adminSockets.map((s) => s.meta.adminId)));
    const [allRooms, admins, pinMuteMap] = await Promise.all([
      preloadedRooms ? Promise.resolve(preloadedRooms) : listRooms(db, 'all'),
      this.getCachedAdmins(),
      getPinMuteMapsForAdmins(db, uniqueAdminIds),
    ]);
    const adminsMap = new Map(admins.map((a) => [a.id, a]));

    for (const { ws, meta } of adminSockets) {
      const admin = adminsMap.get(meta.adminId);
      if (!admin) continue;
      const pm = pinMuteMap.get(meta.adminId);
      const rooms = allRooms
        .filter((r) => canAdminAccessRoom(admin, r))
        .map((r) => ({
          ...r,
          isPinned: pm?.pins.has(r.id) ?? false,
          isMuted: pm?.mutes.has(r.id) ?? false,
        }));
      const visibleNewId = newQueuedRoomId && rooms.some((r) => r.id === newQueuedRoomId) ? newQueuedRoomId : undefined;
      this.send(ws, { type: 'queue:updated', rooms, newQueuedRoomId: visibleNewId });
    }
    return allRooms;
  }

  private async broadcastRoomUpdated(room: Room): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const customerSockets = this.getCandidateCustomerSockets(room.id);
    if (adminSockets.length === 0 && customerSockets.length === 0) return;

    if (adminSockets.length > 0) {
      const db = this.env.DB;
      const [admins, pinMute] = await Promise.all([this.getCachedAdmins(), getRoomPinMuteAdminIds(db, room.id)]);
      const adminsMap = new Map(admins.map((a) => [a.id, a]));

      for (const { ws, meta } of adminSockets) {
        const admin = adminsMap.get(meta.adminId);
        if (!admin || !canAdminAccessRoom(admin, room)) continue;
        const withPin: Room = {
          ...room,
          isPinned: pinMute.pinnedBy.has(admin.id),
          isMuted: pinMute.mutedBy.has(admin.id),
        };
        this.send(ws, { type: 'room:updated', room: withPin });
      }
    }

    if (customerSockets.length > 0) {
      const safeRoom = sanitizeRoomForCustomer(room);
      for (const { ws } of customerSockets) {
        this.send(ws, { type: 'room:updated', room: safeRoom });
      }
    }
  }

  private async broadcastAllCustomersQueueState(preloadedRooms?: Room[]): Promise<void> {
    const customerSockets = this.getCandidateCustomerSockets();
    if (customerSockets.length === 0) return;

    // Only query queued/active rooms when no preloaded rooms were supplied (never scan resolved history!)
    const sourceRooms = preloadedRooms ?? (await listOpenRooms(this.env.DB));
    const roomMap = new Map(sourceRooms.map((r) => [r.id, r]));

    for (const { ws, meta } of customerSockets) {
      const room = roomMap.get(meta.roomId);
      if (room) {
        this.send(ws, { type: 'room:updated', room: sanitizeRoomForCustomer(room) });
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

  async notifyQueueUpdated(newQueuedRoomId?: string): Promise<void> {
    const adminSockets = this.getCandidateAdminSockets();
    const customerSockets = this.getCandidateCustomerSockets();
    if (adminSockets.length === 0 && customerSockets.length === 0) return;
    if (adminSockets.length > 0) {
      // Single D1 read shared between admin queue broadcast and customer queue position updates
      const rooms = await this.broadcastAdminsFilteredRooms(newQueuedRoomId);
      if (customerSockets.length > 0 && rooms) {
        await this.broadcastAllCustomersQueueState(rooms);
      }
    } else {
      await this.broadcastAllCustomersQueueState();
    }
  }

  // Composite RPC for accept / resolve / contact form — saves 1-2 DO RPC calls per action
  async notifyRoomAction(systemMessage: ChatMessage, room: Room, newQueuedRoomId?: string): Promise<void> {
    await this.notifyMessageCreated(systemMessage, room);
    await this.notifyQueueUpdated(newQueuedRoomId);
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
    await this.broadcastAllCustomersQueueState();
  }

  async notifyCategoriesUpdated(): Promise<void> {
    const categories = await listCategories(this.env.DB);
    this.broadcastAdmins({ type: 'categories:updated', categories });
  }

  async notifyTagsUpdated(customerId?: string): Promise<void> {
    const tags = await listTags(this.env.DB);
    this.broadcastAdmins({ type: 'tags:updated', tags });
    if (customerId) {
      await this.notifyCustomerRoomsUpdated(customerId);
    } else {
      await this.broadcastAdminsFilteredRooms();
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
    const siteSettings = await getSiteSettings(this.env.DB);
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
    const db = this.env.DB;
    const [admins, pinMute] = await Promise.all([this.getCachedAdmins(), getRoomPinMuteAdminIds(db, room.id)]);
    const adminsMap = new Map(admins.map((a) => [a.id, a]));
    for (const { ws, meta } of adminSockets) {
      const admin = adminsMap.get(meta.adminId);
      if (admin && canAdminAccessRoom(admin, room)) {
        const withPin: Room = {
          ...room,
          isPinned: pinMute.pinnedBy.has(admin.id),
          isMuted: pinMute.mutedBy.has(admin.id),
        };
        this.send(ws, { type: 'message:updated', message, room: withPin });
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
      const db = this.env.DB;
      const [admins, pinMute] = await Promise.all([this.getCachedAdmins(), getRoomPinMuteAdminIds(db, room.id)]);
      const adminsMap = new Map(admins.map((a) => [a.id, a]));

      for (const { ws, meta } of adminSockets) {
        const admin = adminsMap.get(meta.adminId);
        if (admin && canAdminAccessRoom(admin, room)) {
          const withPin: Room = {
            ...room,
            isPinned: pinMute.pinnedBy.has(admin.id),
            isMuted: pinMute.mutedBy.has(admin.id),
          };
          this.send(ws, { type: 'message:created', message, room: withPin });
          if (mentionedSet.has(admin.id) && message.senderId !== admin.id) {
            this.send(ws, {
              type: 'admin:mentioned',
              roomId: room.id,
              fromAdminName: message.senderName,
              content: message.content,
              room: withPin,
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

    const db = this.env.DB;
    const [admins, pinMute] = await Promise.all([
      listAdmins(db),
      adminSockets.length > 0
        ? getRoomPinMuteAdminIds(db, result.room.id)
        : Promise.resolve({ pinnedBy: new Set<string>(), mutedBy: new Set<string>() }),
    ]);
    const adminsMap = new Map(admins.map((a) => [a.id, a]));

    for (const { ws, meta } of adminSockets) {
      const recipient = adminsMap.get(meta.adminId);
      if (recipient && canAdminAccessRoom(recipient, result.room)) {
        const withPin: Room = {
          ...result.room,
          isPinned: pinMute.pinnedBy.has(recipient.id),
          isMuted: pinMute.mutedBy.has(recipient.id),
        };
        this.send(ws, {
          type: 'room:handoff_notice',
          roomId: result.room.id,
          handoff: result.handoff,
          room: withPin,
          systemMessage: result.systemMessage,
        });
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

    await this.notifyQueueUpdated();
  }
}
