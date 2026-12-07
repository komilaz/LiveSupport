import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ChatMessage, Room, WsClientEvent, WsServerEvent } from '../src/shared/types.ts';
import { getCustomerVisibleAdminName, hasPermission } from './auth.ts';
import {
  acceptRoom,
  canAdminAccessRoom,
  getAdminById,
  getAdminBySessionToken,
  getCustomerFullMessages,
  getMutedRoomIds,
  getPinnedRoomIds,
  getRoomById,
  getSiteSettings,
  handoffRoom,
  listAdmins,
  listCategories,
  listFaqs,
  listRooms,
  listTags,
  markRoomRead,
  resolveRoom,
  sanitizeRoomForCustomer,
  saveMessage,
} from './db.ts';

interface AdminSocketMeta {
  role: 'admin';
  adminId: string;
  token: string;
}

interface CustomerSocketMeta {
  role: 'customer';
  roomId: string;
  customerId: string;
}

type SocketMeta = AdminSocketMeta | CustomerSocketMeta;

function parseCookieToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === 'ed_session') {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

export class RealtimeHub {
  private wss: WebSocketServer;
  private clients = new Map<WebSocket, SocketMeta>();
  private cookieTokens = new WeakMap<WebSocket, string | null>();

  constructor(httpServer: HttpServer) {
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    this.wss.on('connection', (ws, req) => {
      this.cookieTokens.set(ws, parseCookieToken(req.headers.cookie));
      ws.on('message', (raw) => {
        try {
          const event = JSON.parse(String(raw)) as WsClientEvent;
          this.handleClientEvent(ws, event);
        } catch {
          this.send(ws, { type: 'error', message: 'รูปแบบข้อความ WebSocket ไม่ถูกต้อง' });
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
      });
    });
  }

  private send(ws: WebSocket, payload: WsServerEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private broadcastAdmins(payload: WsServerEvent): void {
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        this.send(ws, payload);
      }
    }
  }

  private broadcastAdminsFilteredRooms(newQueuedRoomId?: string): void {
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        const admin = getAdminById(meta.adminId);
        if (!admin) continue;
        const rooms = listRooms('all', admin);
        const visibleNewId = newQueuedRoomId && rooms.some((r) => r.id === newQueuedRoomId) ? newQueuedRoomId : undefined;
        this.send(ws, { type: 'queue:updated', rooms, newQueuedRoomId: visibleNewId });
      }
    }
  }

  private broadcastRoomUpdated(room: Room): void {
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        const admin = getAdminById(meta.adminId);
        if (!admin) continue;
        if (canAdminAccessRoom(admin, room)) {
          const withPin = getRoomById(room.id, admin.id) || room;
          this.send(ws, { type: 'room:updated', room: withPin });
        }
      } else if (meta.role === 'customer' && meta.roomId === room.id) {
        this.send(ws, { type: 'room:updated', room: sanitizeRoomForCustomer(room) });
      }
    }
  }

  private broadcastCustomerRoom(roomId: string, payload: WsServerEvent): void {
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'customer' && meta.roomId === roomId) {
        this.send(ws, payload);
      }
    }
  }

  private broadcastAllCustomersQueueState(): void {
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'customer') {
        const room = getRoomById(meta.roomId);
        if (room) {
          this.send(ws, { type: 'room:updated', room: sanitizeRoomForCustomer(room) });
        }
      }
    }
  }

  public notifyQueueUpdated(newQueuedRoomId?: string): void {
    this.broadcastAdminsFilteredRooms(newQueuedRoomId);
    this.broadcastAllCustomersQueueState();
  }

  public notifyAdminsUpdated(): void {
    this.broadcastAdmins({ type: 'admins:updated', admins: listAdmins() });
    this.broadcastAllCustomersQueueState();
  }

  public notifyCategoriesUpdated(): void {
    this.broadcastAdmins({ type: 'categories:updated', categories: listCategories() });
  }

  public notifyTagsUpdated(): void {
    this.broadcastAdmins({ type: 'tags:updated', tags: listTags() });
    this.broadcastAdminsFilteredRooms();
  }

  public notifyPinsUpdated(adminId: string): void {
    const pinnedRoomIds = getPinnedRoomIds(adminId);
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin' && meta.adminId === adminId) {
        this.send(ws, { type: 'pins:updated', pinnedRoomIds });
      }
    }
  }

  public notifyMutesUpdated(adminId: string): void {
    const mutedRoomIds = getMutedRoomIds(adminId);
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin' && meta.adminId === adminId) {
        this.send(ws, { type: 'mutes:updated', mutedRoomIds });
      }
    }
  }

  public notifySettingsUpdated(): void {
    const siteSettings = getSiteSettings();
    for (const [ws] of this.clients.entries()) {
      this.send(ws, { type: 'settings:updated', siteSettings });
    }
  }

  public notifyFaqsUpdated(): void {
    const allFaqs = listFaqs(false);
    const publicFaqs = allFaqs.filter((f) => f.isActive);
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        this.send(ws, { type: 'faqs:updated', faqs: allFaqs });
      } else {
        this.send(ws, { type: 'faqs:updated', faqs: publicFaqs });
      }
    }
  }

  public notifyMessageCreated(message: ChatMessage, room: Room): void {
    const isInternal = Boolean(message.isInternal);
    const mentionedSet = new Set(isInternal && Array.isArray(message.mentionedAdminIds) ? message.mentionedAdminIds : []);

    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        const admin = getAdminById(meta.adminId);
        if (admin && canAdminAccessRoom(admin, room)) {
          const withPin = getRoomById(room.id, admin.id) || room;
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
      } else if (!isInternal && meta.role === 'customer' && meta.roomId === room.id) {
        this.send(ws, { type: 'message:created', message, room: sanitizeRoomForCustomer(room) });
      }
    }
  }

  public notifyCsatSubmitted(room: Room, rating: number, comment: string): void {
    this.broadcastRoomUpdated(room);
    for (const [ws, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        const admin = getAdminById(meta.adminId);
        if (admin && canAdminAccessRoom(admin, room)) {
          const withPin = getRoomById(room.id, admin.id) || room;
          this.send(ws, { type: 'room:csat_submitted', room: withPin, rating, comment });
        }
      }
    }
  }

  private getAuthedAdmin(ws: WebSocket) {
    const meta = this.clients.get(ws);
    if (!meta || meta.role !== 'admin') return null;
    return getAdminBySessionToken(meta.token);
  }

  private handleClientEvent(ws: WebSocket, event: WsClientEvent): void {
    switch (event.type) {
      case 'ping': {
        this.send(ws, { type: 'pong' });
        return;
      }

      case 'admin:subscribe': {
        const resolvedToken = event.token || this.cookieTokens.get(ws) || '';
        const admin = getAdminBySessionToken(resolvedToken);
        if (!admin) {
          this.send(ws, { type: 'error', message: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' });
          return;
        }
        this.clients.set(ws, { role: 'admin', adminId: admin.id, token: resolvedToken });
        this.send(ws, {
          type: 'init:admin',
          rooms: listRooms('all', admin),
          categories: listCategories(),
          admins: listAdmins(),
          tags: listTags(),
          pinnedRoomIds: getPinnedRoomIds(admin.id),
          mutedRoomIds: getMutedRoomIds(admin.id),
          siteSettings: getSiteSettings(),
          faqs: listFaqs(false),
        });
        return;
      }

      case 'customer:subscribe': {
        const room = getRoomById(event.roomId);
        if (!room) {
          this.send(ws, { type: 'error', message: 'ไม่พบห้องแชทที่ระบุ' });
          return;
        }
        this.clients.set(ws, { role: 'customer', roomId: room.id, customerId: room.customerId });
        const safeRoom = sanitizeRoomForCustomer(room);
        this.send(ws, {
          type: 'init:customer',
          room: safeRoom,
          messages: getCustomerFullMessages(room.customerId, false),
          queuePosition: safeRoom.queuePosition,
          siteSettings: getSiteSettings(),
          faqs: listFaqs(true),
        });
        return;
      }

      case 'message:send': {
        const content = (event.content || '').trim();
        const imageUrl = event.imageUrl ?? null;
        const attachmentUrl = event.attachmentUrl ?? null;
        if (!content && !imageUrl && !attachmentUrl) return;
        const room = getRoomById(event.roomId);
        if (!room) return;

        if (event.senderType === 'admin') {
          const admin = this.getAuthedAdmin(ws);
          if (!admin || !canAdminAccessRoom(admin, room)) {
            this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ส่งข้อความในห้องแชทนี้' });
            return;
          }
          const saved = saveMessage({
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
          });
          this.notifyMessageCreated(saved.message, saved.room);
          return;
        }

        const meta = this.clients.get(ws);
        if (!meta || meta.role !== 'customer' || meta.roomId !== room.id) return;
        if (room.status === 'resolved') {
          this.send(ws, { type: 'error', message: 'เคสนี้ปิดการสนทนาแล้ว กรุณากดเริ่มการสนทนารอบใหม่' });
          return;
        }
        const saved = saveMessage({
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
        this.notifyMessageCreated(saved.message, saved.room);
        return;
      }

      case 'typing:update': {
        if (event.senderType === 'customer') {
          const senderMeta = this.clients.get(ws);
          if (!senderMeta || senderMeta.role !== 'customer' || senderMeta.roomId !== event.roomId) return;
          const room = getRoomById(event.roomId);
          if (!room || room.status === 'resolved') return;
          for (const [clientWs, meta] of this.clients.entries()) {
            if (meta.role === 'admin') {
              const recipient = getAdminById(meta.adminId);
              if (recipient && canAdminAccessRoom(recipient, room)) {
                this.send(clientWs, {
                  type: 'typing:state',
                  roomId: event.roomId,
                  senderType: 'customer',
                  senderName: room.customer?.fullName || 'ลูกค้า',
                  isTyping: Boolean(event.isTyping),
                });
              }
            }
          }
        } else {
          const admin = this.getAuthedAdmin(ws);
          const room = getRoomById(event.roomId);
          if (!admin || !room || !canAdminAccessRoom(admin, room)) return;
          this.broadcastCustomerRoom(event.roomId, {
            type: 'typing:state',
            roomId: event.roomId,
            senderType: 'admin',
            senderName: getCustomerVisibleAdminName(admin),
            isTyping: Boolean(event.isTyping),
          });
        }
        return;
      }

      case 'room:accept': {
        const admin = this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = getRoomById(event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์รับแชตในหมวดหมู่นี้' });
          return;
        }
        const result = acceptRoom(event.roomId, admin.id);
        if (!result) return;
        this.broadcastRoomUpdated(result.room);
        this.notifyMessageCreated(result.systemMessage, result.room);
        this.notifyQueueUpdated();
        return;
      }

      case 'room:handoff': {
        const admin = this.getAuthedAdmin(ws);
        if (!admin || !hasPermission(admin, 'canTransferChat')) {
          this.send(ws, { type: 'error', message: 'บัญชีของคุณไม่มีสิทธิ์โอนแชต' });
          return;
        }
        const targetRoom = getRoomById(event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์เข้าถึงห้องแชทนี้' });
          return;
        }
        const result = handoffRoom({
          roomId: event.roomId,
          fromAdminId: admin.id,
          toAdminId: event.toAdminId,
          toCategoryId: event.toCategoryId,
          note: event.note || '',
        });
        if (!result) return;
        this.notifyHandoff(result);
        return;
      }

      case 'room:resolve': {
        const admin = this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = getRoomById(event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) {
          this.send(ws, { type: 'error', message: 'ไม่มีสิทธิ์ปิดงานในหมวดหมู่นี้' });
          return;
        }
        const result = resolveRoom(event.roomId, admin.id);
        if (!result) return;
        this.broadcastRoomUpdated(result.room);
        this.notifyMessageCreated(result.systemMessage, result.room);
        this.notifyQueueUpdated();
        return;
      }

      case 'room:mark_read': {
        const admin = this.getAuthedAdmin(ws);
        if (!admin) return;
        const targetRoom = getRoomById(event.roomId);
        if (!targetRoom || !canAdminAccessRoom(admin, targetRoom)) return;
        const updated = markRoomRead(event.roomId);
        if (updated) {
          this.broadcastRoomUpdated(updated);
        }
        return;
      }
    }
  }

  public notifyHandoff(result: NonNullable<ReturnType<typeof handoffRoom>>) {
    for (const [clientWs, meta] of this.clients.entries()) {
      if (meta.role === 'admin') {
        const recipient = getAdminById(meta.adminId);
        if (recipient && canAdminAccessRoom(recipient, result.room)) {
          const withPin = getRoomById(result.room.id, recipient.id) || result.room;
          this.send(clientWs, {
            type: 'room:handoff_notice',
            roomId: result.room.id,
            handoff: result.handoff,
            room: withPin,
            systemMessage: result.systemMessage,
          });
        }
      }
    }
    const fromAdmin = result.handoff.fromAdminId ? getAdminById(result.handoff.fromAdminId) : null;
    const toAdmin = result.handoff.toAdminId ? getAdminById(result.handoff.toAdminId) : null;
    const customerSafeHandoff = {
      ...result.handoff,
      fromAdminName: fromAdmin ? getCustomerVisibleAdminName(fromAdmin) : result.handoff.fromAdminName,
      toAdminName: toAdmin ? getCustomerVisibleAdminName(toAdmin) : result.handoff.toAdminName,
      note: '',
    };
    this.broadcastCustomerRoom(result.room.id, {
      type: 'room:handoff_notice',
      roomId: result.room.id,
      handoff: customerSafeHandoff,
      room: sanitizeRoomForCustomer(result.room),
      systemMessage: result.systemMessage,
    });
    this.notifyQueueUpdated();
  }
}
