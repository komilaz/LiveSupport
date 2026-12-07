import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { playQueueChime } from '../lib/sound.ts';
import {
  DEFAULT_SITE_SETTINGS,
  type Admin,
  type AdminPermissions,
  type CannedResponse,
  type Category,
  type ChatMessage,
  type FaqItem,
  type HandoffLog,
  type Room,
  type SiteSettings,
  type Tag,
  type WsClientEvent,
  type WsServerEvent,
} from '../shared/types.ts';

export function canDo(admin: Admin | null, key: keyof AdminPermissions): boolean {
  if (!admin) return false;
  if (admin.accountRole === 'superadmin') return true;
  return Boolean(admin.permissions?.[key]);
}

export interface LiveDeskState {
  connected: boolean;
  currentAdmin: Admin;
  token: string;
  rooms: Room[];
  categories: Category[];
  admins: Admin[];
  tags: Tag[];
  pinnedRoomIds: string[];
  mutedRoomIds: string[];
  siteSettings: SiteSettings;
  cannedResponses: CannedResponse[];
  faqs: FaqItem[];
  soundEnabled: boolean;
  setSoundEnabled: (v: boolean) => void;
  desktopNotifEnabled: boolean;
  desktopNotifPermission: NotificationPermission | 'unsupported';
  toggleDesktopNotifications: () => Promise<void>;
  slaBreachedRoomIds: string[];
  typingByRoom: Record<string, string | null>;
  messagesByCustomer: Record<string, ChatMessage[]>;
  handoffLogsByRoom: Record<string, HandoffLog[]>;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  sendWs: (event: WsClientEvent) => boolean;
  loadRoomDetail: (roomId: string) => Promise<{
    room: Room;
    messages: ChatMessage[];
    pastRooms: Array<{ id: string; categoryName: string; status: string; createdAt: number; resolvedAt: number | null }>;
    handoffLogs: HandoffLog[];
  } | null>;
  togglePinRoom: (roomId: string) => Promise<void>;
  toggleMuteRoom: (roomId: string) => Promise<void>;
  updateCustomerTags: (customerId: string, tagIds: string[]) => Promise<void>;
  refreshCannedResponses: () => Promise<void>;
  refreshCategories: () => Promise<void>;
  refreshAdmins: () => Promise<void>;
  refreshTags: () => Promise<void>;
  refreshRooms: () => Promise<void>;
  refreshSiteSettings: () => Promise<void>;
  refreshFaqs: () => Promise<void>;
}

export function useLiveDesk(params: {
  token: string;
  currentAdmin: Admin;
  initialSiteSettings?: SiteSettings;
  onSiteSettingsUpdated?: (settings: SiteSettings) => void;
  onAdminUpdated: (admin: Admin) => void;
  onUnauthorized: () => void;
  onOpenRoomFromNotification?: (roomId: string) => void;
}): LiveDeskState {
  const {
    token,
    currentAdmin,
    initialSiteSettings,
    onSiteSettingsUpdated,
    onAdminUpdated,
    onUnauthorized,
    onOpenRoomFromNotification,
  } = params;

  const [connected, setConnected] = useState(false);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [pinnedRoomIds, setPinnedRoomIds] = useState<string[]>([]);
  const [mutedRoomIds, setMutedRoomIds] = useState<string[]>([]);
  const [siteSettings, setSiteSettings] = useState<SiteSettings>(initialSiteSettings ?? DEFAULT_SITE_SETTINGS);
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [desktopNotifPermission, setDesktopNotifPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [desktopNotifEnabled, setDesktopNotifEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return false;
    try {
      return localStorage.getItem('edgedesk_desktop_notif') === '1' && Notification.permission === 'granted';
    } catch {
      return false;
    }
  });
  const [slaBreachedRoomIds, setSlaBreachedRoomIds] = useState<string[]>([]);
  const [typingByRoom, setTypingByRoom] = useState<Record<string, string | null>>({});
  const [messagesByCustomer, setMessagesByCustomer] = useState<Record<string, ChatMessage[]>>({});
  const [handoffLogsByRoom, setHandoffLogsByRoom] = useState<Record<string, HandoffLog[]>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const soundRef = useRef(soundEnabled);
  const desktopNotifRef = useRef(desktopNotifEnabled);
  const mutedRoomIdsRef = useRef<string[]>(mutedRoomIds);
  const adminRef = useRef(currentAdmin);
  const siteSettingsRef = useRef(siteSettings);
  const roomsRef = useRef<Room[]>(rooms);
  const slaAlertedRef = useRef<Set<string>>(new Set());
  const onAdminUpdatedRef = useRef(onAdminUpdated);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onSiteSettingsUpdatedRef = useRef(onSiteSettingsUpdated);
  const onOpenRoomNotifRef = useRef(onOpenRoomFromNotification);

  useEffect(() => {
    soundRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    desktopNotifRef.current = desktopNotifEnabled;
  }, [desktopNotifEnabled]);

  useEffect(() => {
    mutedRoomIdsRef.current = mutedRoomIds;
  }, [mutedRoomIds]);

  useEffect(() => {
    adminRef.current = currentAdmin;
  }, [currentAdmin]);

  useEffect(() => {
    siteSettingsRef.current = siteSettings;
  }, [siteSettings]);

  useEffect(() => {
    roomsRef.current = rooms;
  }, [rooms]);

  useEffect(() => {
    onAdminUpdatedRef.current = onAdminUpdated;
  }, [onAdminUpdated]);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    onSiteSettingsUpdatedRef.current = onSiteSettingsUpdated;
  }, [onSiteSettingsUpdated]);

  useEffect(() => {
    onOpenRoomNotifRef.current = onOpenRoomFromNotification;
  }, [onOpenRoomFromNotification]);

  useEffect(() => {
    if (initialSiteSettings) {
      setSiteSettings(initialSiteSettings);
    }
  }, [initialSiteSettings]);

  const fireDesktopNotification = useCallback((title: string, body: string, roomId?: string) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (!desktopNotifRef.current || Notification.permission !== 'granted') return;
    if (!document.hidden && document.hasFocus()) return;
    try {
      const n = new Notification(title, {
        body,
        icon: siteSettingsRef.current.logoUrl || undefined,
        tag: roomId ? `zzchat-${roomId}` : 'zzchat-alert',
      });
      n.onclick = () => {
        window.focus();
        if (roomId) onOpenRoomNotifRef.current?.(roomId);
        n.close();
      };
    } catch {
      // ignore if blocked by iframe/browser policy
    }
  }, []);

  const toggleDesktopNotifications = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      toast.error('เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนนอกหน้าต่าง');
      return;
    }
    if (desktopNotifEnabled) {
      setDesktopNotifEnabled(false);
      try {
        localStorage.setItem('edgedesk_desktop_notif', '0');
      } catch {
        // ignore
      }
      toast('ปิดการแจ้งเตือนบนเดสก์ท็อปแล้ว');
      return;
    }
    let perm: NotificationPermission = Notification.permission;
    if (perm === 'default') {
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = 'denied';
      }
    }
    setDesktopNotifPermission(perm);
    if (perm === 'granted') {
      setDesktopNotifEnabled(true);
      try {
        localStorage.setItem('edgedesk_desktop_notif', '1');
      } catch {
        // ignore
      }
      toast.success('เปิดการแจ้งเตือนบนเดสก์ท็อปเรียบร้อยแล้ว');
      try {
        new Notification(siteSettingsRef.current.siteName || 'ZZChat', {
          body: 'เปิดการแจ้งเตือนเด้งนอกเบราว์เซอร์เรียบร้อยแล้ว',
        });
      } catch {
        // ignore
      }
    } else {
      toast.error('เบราว์เซอร์ไม่อนุญาตการแจ้งเตือน กรุณาอนุญาตในการตั้งค่าเว็บไซต์');
    }
  }, [desktopNotifEnabled]);

  // SLA Breach Escalation Monitor (runs every 10 seconds)
  useEffect(() => {
    const checkSla = () => {
      const now = Date.now();
      const breachMs = Math.max(1, siteSettingsRef.current.slaBreachMinutes || 5) * 60_000;
      const breached: string[] = [];
      for (const r of roomsRef.current) {
        if (r.status === 'queued' && now - r.createdAt >= breachMs) {
          breached.push(r.id);
          if (!slaAlertedRef.current.has(r.id)) {
            slaAlertedRef.current.add(r.id);
            const customerName = r.customer?.fullName || 'ลูกค้าในคิว';
            if (soundRef.current && !mutedRoomIdsRef.current.includes(r.id)) {
              playQueueChime('queue');
            }
            toast.warning(`ลูกค้ารอนานเกินกำหนด (${siteSettingsRef.current.slaBreachMinutes} นาที): ${customerName}`);
            fireDesktopNotification(
              `ลูกค้ารอนานเกินกำหนด`,
              `${customerName} รอรับแชตเกิน ${siteSettingsRef.current.slaBreachMinutes} นาทีแล้ว`,
              r.id
            );
          }
        }
      }
      // Clean up resolved/accepted rooms from alerted set
      const activeQueued = new Set(roomsRef.current.filter((r) => r.status === 'queued').map((r) => r.id));
      for (const alertedId of Array.from(slaAlertedRef.current)) {
        if (!activeQueued.has(alertedId)) slaAlertedRef.current.delete(alertedId);
      }
      setSlaBreachedRoomIds((prev) =>
        prev.length === breached.length && prev.every((id, i) => id === breached[i]) ? prev : breached
      );
    };

    checkSla();
    const timer = setInterval(checkSla, 10_000);
    return () => clearInterval(timer);
  }, [rooms, siteSettings.slaBreachMinutes, fireDesktopNotification]);

  const applySettingsUpdate = useCallback((next: SiteSettings) => {
    setSiteSettings(next);
    onSiteSettingsUpdatedRef.current?.(next);
  }, []);

  const authFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers || {});
      if (token) headers.set('Authorization', `Bearer ${token}`);
      headers.set('X-Requested-With', 'ZZChat');
      const res = await fetch(url, { ...init, headers, credentials: 'same-origin' });
      if (res.status === 401) {
        onUnauthorizedRef.current();
      }
      return res;
    },
    [token]
  );

  const refreshCannedResponses = useCallback(async () => {
    const res = await authFetch('/api/canned-responses');
    if (res.ok) setCannedResponses(await res.json());
  }, [authFetch]);

  const refreshCategories = useCallback(async () => {
    const res = await authFetch('/api/categories');
    if (res.ok) setCategories(await res.json());
  }, [authFetch]);

  const refreshAdmins = useCallback(async () => {
    const res = await authFetch('/api/admins');
    if (res.ok) {
      const list: Admin[] = await res.json();
      setAdmins(list);
      const me = list.find((a) => a.id === adminRef.current.id);
      if (me) onAdminUpdatedRef.current(me);
    }
  }, [authFetch]);

  const refreshTags = useCallback(async () => {
    const res = await authFetch('/api/tags');
    if (res.ok) setTags(await res.json());
  }, [authFetch]);

  const refreshRooms = useCallback(async () => {
    const res = await authFetch('/api/rooms');
    if (res.ok) setRooms(await res.json());
  }, [authFetch]);

  const refreshMutes = useCallback(async () => {
    const res = await authFetch('/api/mutes');
    if (res.ok) {
      const data = await res.json();
      const ids: string[] = Array.isArray(data.mutedRoomIds) ? data.mutedRoomIds : [];
      mutedRoomIdsRef.current = ids;
      setMutedRoomIds(ids);
    }
  }, [authFetch]);

  const refreshSiteSettings = useCallback(async () => {
    const res = await fetch('/api/settings/public');
    if (res.ok) {
      const data = (await res.json()) as SiteSettings;
      applySettingsUpdate(data);
    }
  }, [applySettingsUpdate]);

  const refreshFaqs = useCallback(async () => {
    const res = await authFetch('/api/faqs');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) setFaqs(data);
    }
  }, [authFetch]);

  const loadRoomDetail = useCallback(
    async (roomId: string) => {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}`);
      if (!res.ok) return null;
      const data = await res.json();
      if (data.room && Array.isArray(data.messages)) {
        setMessagesByCustomer((prev) => ({
          ...prev,
          [data.room.customerId]: data.messages,
        }));
      }
      if (Array.isArray(data.handoffLogs)) {
        setHandoffLogsByRoom((prev) => ({
          ...prev,
          [roomId]: data.handoffLogs,
        }));
      }
      return data;
    },
    [authFetch]
  );

  const togglePinRoom = useCallback(
    async (roomId: string) => {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}/pin`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setPinnedRoomIds(data.pinnedRoomIds || []);
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, isPinned: data.isPinned } : r)));
        toast.success(data.isPinned ? 'ปักหมุดแชทไว้ด้านบนสุดแล้ว' : 'ยกเลิกปักหมุดแชทแล้ว');
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ไม่สามารถปักหมุดแชทได้');
      }
    },
    [authFetch]
  );

  const toggleMuteRoom = useCallback(
    async (roomId: string) => {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}/mute`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        const nextMutedIds: string[] = Array.isArray(data.mutedRoomIds) ? data.mutedRoomIds : [];
        mutedRoomIdsRef.current = nextMutedIds;
        setMutedRoomIds(nextMutedIds);
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, isMuted: Boolean(data.isMuted) } : r)));
        toast.success(data.isMuted ? 'ปิดเสียงแจ้งเตือนเฉพาะห้องนี้แล้ว (มีผลเฉพาะบัญชีคุณ)' : 'เปิดเสียงแจ้งเตือนห้องนี้แล้ว');
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ไม่สามารถสลับเสียงแจ้งเตือนห้องนี้ได้');
      }
    },
    [authFetch]
  );

  const updateCustomerTags = useCallback(
    async (customerId: string, tagIds: string[]) => {
      const res = await authFetch(`/api/customers/${encodeURIComponent(customerId)}/tags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagIds }),
      });
      if (res.ok) {
        const data = await res.json();
        setRooms((prev) =>
          prev.map((r) => (r.customerId === customerId && r.customer ? { ...r, customer: { ...r.customer, tags: data.tags } } : r))
        );
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ไม่สามารถอัปเดตแท็กได้');
      }
    },
    [authFetch]
  );

  const sendWs = useCallback((event: WsClientEvent): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(event));
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    refreshCannedResponses();
    refreshCategories();
    refreshAdmins();
    refreshTags();
    refreshRooms();
    refreshMutes();
    refreshSiteSettings();
    refreshFaqs();

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ type: 'admin:subscribe', token }));
      };

      ws.onmessage = (evt) => {
        try {
          const event = JSON.parse(evt.data) as WsServerEvent;
          switch (event.type) {
            case 'init:admin': {
              const mutedIds = event.mutedRoomIds || [];
              mutedRoomIdsRef.current = mutedIds;
              setRooms(event.rooms);
              setCategories(event.categories);
              setAdmins(event.admins);
              setTags(event.tags || []);
              setPinnedRoomIds(event.pinnedRoomIds || []);
              setMutedRoomIds(mutedIds);
              if (event.siteSettings) {
                applySettingsUpdate(event.siteSettings);
              }
              if (Array.isArray(event.faqs)) {
                setFaqs(event.faqs);
              }
              break;
            }

            case 'queue:updated':
              setRooms(event.rooms);
              if (event.newQueuedRoomId) {
                const target = event.rooms.find((r) => r.id === event.newQueuedRoomId);
                if (soundRef.current && !mutedRoomIdsRef.current.includes(event.newQueuedRoomId)) {
                  playQueueChime('queue');
                }
                const label = target?.customer
                  ? `คิวใหม่: ${target.customer.fullName} (${target.category?.name ?? 'ทั่วไป'})`
                  : 'มีลูกค้าเข้าคิวใหม่';
                toast.info(label);
                fireDesktopNotification(siteSettingsRef.current.siteName || 'ZZChat', label, event.newQueuedRoomId);
              }
              break;

            case 'room:updated':
              setRooms((prev) => {
                const exists = prev.some((r) => r.id === event.room.id);
                const merged: Room = {
                  ...event.room,
                  isMuted: mutedRoomIdsRef.current.includes(event.room.id),
                };
                if (!exists) return [merged, ...prev];
                return prev.map((r) => (r.id === event.room.id ? { ...merged, isPinned: r.isPinned } : r));
              });
              break;

            case 'message:created':
              setRooms((prev) => {
                const exists = prev.some((r) => r.id === event.room.id);
                const merged: Room = {
                  ...event.room,
                  isMuted: mutedRoomIdsRef.current.includes(event.room.id),
                };
                return exists
                  ? prev.map((r) => (r.id === event.room.id ? { ...merged, isPinned: r.isPinned } : r))
                  : [merged, ...prev];
              });
              setMessagesByCustomer((prev) => {
                const list = prev[event.message.customerId] || [];
                if (list.some((m) => m.id === event.message.id)) return prev;
                return { ...prev, [event.message.customerId]: [...list, event.message] };
              });
              if (event.message.senderType === 'customer' && !mutedRoomIdsRef.current.includes(event.room.id)) {
                if (soundRef.current) {
                  playQueueChime('message');
                }
                fireDesktopNotification(
                  `ข้อความใหม่จาก ${event.message.senderName}`,
                  event.message.content || (event.message.imageUrl ? '[ส่งรูปภาพ]' : '[ส่งไฟล์แนบ]'),
                  event.room.id
                );
              }
              break;

            case 'admin:mentioned':
              if (soundRef.current) {
                playQueueChime('handoff');
              }
              toast.info(`${event.fromAdminName} แท็กคุณในโน้ตภายใน: ${event.content.slice(0, 60)}`);
              fireDesktopNotification(
                `${event.fromAdminName} แท็กคุณในโน้ตภายใน`,
                event.content.slice(0, 120),
                event.roomId
              );
              break;

            case 'room:csat_submitted':
              setRooms((prev) =>
                prev.map((r) =>
                  r.id === event.room.id
                    ? { ...event.room, isPinned: r.isPinned, isMuted: mutedRoomIdsRef.current.includes(event.room.id) }
                    : r
                )
              );
              toast.success(
                `ลูกค้า ${event.room.customer?.fullName ?? ''} ให้คะแนนความพึงพอใจ ${event.rating}/5 ดาว`
              );
              break;

            case 'room:handoff_notice':
              setRooms((prev) =>
                prev.map((r) =>
                  r.id === event.room.id
                    ? { ...event.room, isPinned: r.isPinned, isMuted: mutedRoomIdsRef.current.includes(event.room.id) }
                    : r
                )
              );
              setMessagesByCustomer((prev) => {
                const list = prev[event.systemMessage.customerId] || [];
                if (list.some((m) => m.id === event.systemMessage.id)) return prev;
                return { ...prev, [event.systemMessage.customerId]: [...list, event.systemMessage] };
              });
              setHandoffLogsByRoom((prev) => ({
                ...prev,
                [event.roomId]: [event.handoff, ...(prev[event.roomId] || [])],
              }));
              if (event.handoff.toAdminId === adminRef.current.id) {
                if (soundRef.current && !mutedRoomIdsRef.current.includes(event.roomId)) {
                  playQueueChime('handoff');
                }
                const handoffText = `ได้รับโอนแชตจาก ${event.handoff.fromAdminName ?? 'เจ้าหน้าที่'}`;
                toast.info(handoffText);
                fireDesktopNotification(
                  handoffText,
                  event.handoff.note || event.room.customer?.fullName || 'คลิกเพื่อเปิดห้องแชท',
                  event.roomId
                );
              }
              break;

            case 'typing:state':
              if (event.senderType === 'customer') {
                setTypingByRoom((prev) => ({
                  ...prev,
                  [event.roomId]: event.isTyping ? `${event.senderName} กำลังพิมพ์...` : null,
                }));
              }
              break;

            case 'admins:updated': {
              setAdmins(event.admins);
              const me = event.admins.find((a) => a.id === adminRef.current.id);
              if (me) onAdminUpdatedRef.current(me);
              break;
            }

            case 'categories:updated':
              setCategories(event.categories);
              break;

            case 'tags:updated':
              setTags(event.tags);
              break;

            case 'pins:updated':
              setPinnedRoomIds(event.pinnedRoomIds);
              setRooms((prev) => prev.map((r) => ({ ...r, isPinned: event.pinnedRoomIds.includes(r.id) })));
              break;

            case 'mutes:updated':
              mutedRoomIdsRef.current = event.mutedRoomIds;
              setMutedRoomIds(event.mutedRoomIds);
              setRooms((prev) => prev.map((r) => ({ ...r, isMuted: event.mutedRoomIds.includes(r.id) })));
              break;

            case 'settings:updated':
              applySettingsUpdate(event.siteSettings);
              break;

            case 'faqs:updated':
              if (Array.isArray(event.faqs)) {
                setFaqs(event.faqs);
              }
              break;

            case 'error':
              toast.error(event.message);
              break;
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2200);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [
    token,
    refreshAdmins,
    refreshCannedResponses,
    refreshCategories,
    refreshMutes,
    refreshRooms,
    refreshSiteSettings,
    refreshFaqs,
    refreshTags,
    applySettingsUpdate,
    fireDesktopNotification,
  ]);

  return {
    connected,
    currentAdmin,
    token,
    rooms,
    categories,
    admins,
    tags,
    pinnedRoomIds,
    mutedRoomIds,
    siteSettings,
    cannedResponses,
    faqs,
    soundEnabled,
    setSoundEnabled,
    desktopNotifEnabled,
    desktopNotifPermission,
    toggleDesktopNotifications,
    slaBreachedRoomIds,
    typingByRoom,
    messagesByCustomer,
    handoffLogsByRoom,
    authFetch,
    sendWs,
    loadRoomDetail,
    togglePinRoom,
    toggleMuteRoom,
    updateCustomerTags,
    refreshCannedResponses,
    refreshCategories,
    refreshAdmins,
    refreshTags,
    refreshRooms,
    refreshSiteSettings,
    refreshFaqs,
  };
}
