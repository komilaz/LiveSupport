import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  type LineChannelPublic,
  type Room,
  type SiteSettings,
  type Tag,
  type WsClientEvent,
  type WsServerEvent,
} from '../shared/types.ts';

const MAX_CACHED_CUSTOMER_THREADS = 40;
const ROOM_DETAIL_TTL_MS = 30_000;
const WS_PING_INTERVAL_MS = 50_000;
const WS_PONG_TIMEOUT_MS = 15_000;
const WS_WAKE_PONG_TIMEOUT_MS = 4_000;
const WS_ACTION_ACK_TIMEOUT_MS = 6_000;

export interface WsActionAckResult {
  ok: boolean;
  error?: string;
  room?: Room;
  message?: ChatMessage;
}

function recomputeQueuePositions(rooms: Room[]): Room[] {
  const queued = rooms
    .filter((r) => r.status === 'queued')
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const posMap = new Map<string, number>();
  queued.forEach((r, idx) => posMap.set(r.id, idx + 1));
  let changed = false;
  const next = rooms.map((r) => {
    const expectedPos = r.status === 'queued' ? (posMap.get(r.id) ?? null) : null;
    if (r.queuePosition !== expectedPos) {
      changed = true;
      return { ...r, queuePosition: expectedPos };
    }
    return r;
  });
  return changed ? next : rooms;
}

async function safeJson<T = any>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt);
}

function capCustomerCache(
  cache: Record<string, ChatMessage[]>,
  latestCustomerId: string
): Record<string, ChatMessage[]> {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_CACHED_CUSTOMER_THREADS) return cache;
  const next: Record<string, ChatMessage[]> = {};
  const keep = keys.filter((k) => k !== latestCustomerId).slice(-(MAX_CACHED_CUSTOMER_THREADS - 1));
  for (const k of keep) next[k] = cache[k];
  next[latestCustomerId] = cache[latestCustomerId];
  return next;
}

export function canDo(admin: Admin | null, key: keyof AdminPermissions): boolean {
  if (!admin) return false;
  if (admin.accountRole === 'superadmin') return true;
  return Boolean(admin.permissions?.[key]);
}

export interface PastRoomSummary {
  id: string;
  categoryName: string;
  status: string;
  createdAt: number;
  resolvedAt: number | null;
}

export interface LiveDeskState {
  connected: boolean;
  wsInitSeq: number;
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
  lineChannels: LineChannelPublic[];
  soundEnabled: boolean;
  setSoundEnabled: (v: boolean) => void;
  desktopNotifEnabled: boolean;
  desktopNotifPermission: NotificationPermission | 'unsupported';
  toggleDesktopNotifications: () => Promise<void>;
  messagesByCustomer: Record<string, ChatMessage[]>;
  hasMoreMessagesByCustomer: Record<string, boolean>;
  pastRoomsByCustomer: Record<string, PastRoomSummary[]>;
  handoffLogsByRoom: Record<string, HandoffLog[]>;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  sendWs: (event: WsClientEvent) => boolean;
  sendWsAction: (event: WsClientEvent & { requestId?: string }) => Promise<WsActionAckResult | null>;
  loadRoomDetail: (
    roomId: string,
    options?: { signal?: AbortSignal; force?: boolean }
  ) => Promise<{
    room: Room;
    messages: ChatMessage[];
    hasMoreMessages: boolean;
    pastRooms: PastRoomSummary[];
    handoffLogs: HandoffLog[];
  } | null>;
  loadOlderMessages: (roomId: string) => Promise<boolean>;
  togglePinRoom: (roomId: string) => Promise<void>;
  toggleMuteRoom: (roomId: string) => Promise<void>;
  updateCustomerTags: (customerId: string, tagIds: string[]) => Promise<Tag[] | null>;
  refreshCannedResponses: () => Promise<void>;
  refreshCategories: () => Promise<void>;
  refreshAdmins: () => Promise<void>;
  refreshTags: () => Promise<void>;
  refreshRooms: () => Promise<void>;
  refreshSiteSettings: () => Promise<void>;
  refreshFaqs: () => Promise<void>;
  refreshLineChannels: () => Promise<void>;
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
  const [wsInitSeq, setWsInitSeq] = useState(0);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [pinnedRoomIds, setPinnedRoomIds] = useState<string[]>([]);
  const [mutedRoomIds, setMutedRoomIds] = useState<string[]>([]);
  const [siteSettings, setSiteSettings] = useState<SiteSettings>(initialSiteSettings ?? DEFAULT_SITE_SETTINGS);
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [lineChannels, setLineChannels] = useState<LineChannelPublic[]>([]);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [desktopNotifPermission, setDesktopNotifPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [desktopNotifEnabled, setDesktopNotifEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return false;
    try {
      const saved = localStorage.getItem('zzchat_desktop_notif') ?? localStorage.getItem('edgedesk_desktop_notif');
      return saved === '1' && Notification.permission === 'granted';
    } catch {
      return false;
    }
  });
  const [messagesByCustomer, setMessagesByCustomer] = useState<Record<string, ChatMessage[]>>({});
  const [hasMoreMessagesByCustomer, setHasMoreMessagesByCustomer] = useState<Record<string, boolean>>({});
  const [pastRoomsByCustomer, setPastRoomsByCustomer] = useState<Record<string, PastRoomSummary[]>>({});
  const [handoffLogsByRoom, setHandoffLogsByRoom] = useState<Record<string, HandoffLog[]>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const pendingWsAcksRef = useRef<
    Map<string, { resolve: (res: WsActionAckResult | null) => void; timer: ReturnType<typeof setTimeout> }>
  >(new Map());
  const notifiedNewQueuedRef = useRef<Set<string>>(new Set());
  const roomDetailFetchedAtRef = useRef<Map<string, number>>(new Map());
  const messagesByCustomerRef = useRef<Record<string, ChatMessage[]>>(messagesByCustomer);
  const hasMoreMessagesByCustomerRef = useRef<Record<string, boolean>>(hasMoreMessagesByCustomer);
  const pastRoomsByCustomerRef = useRef<Record<string, PastRoomSummary[]>>(pastRoomsByCustomer);
  const handoffLogsByRoomRef = useRef<Record<string, HandoffLog[]>>(handoffLogsByRoom);
  const soundRef = useRef(soundEnabled);
  const desktopNotifRef = useRef(desktopNotifEnabled);
  const mutedRoomIdsRef = useRef<string[]>(mutedRoomIds);
  const adminRef = useRef(currentAdmin);
  const siteSettingsRef = useRef(siteSettings);
  const roomsRef = useRef<Room[]>(rooms);
  const unauthorizedTriggeredRef = useRef(false);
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
    messagesByCustomerRef.current = messagesByCustomer;
  }, [messagesByCustomer]);

  useEffect(() => {
    hasMoreMessagesByCustomerRef.current = hasMoreMessagesByCustomer;
  }, [hasMoreMessagesByCustomer]);

  useEffect(() => {
    pastRoomsByCustomerRef.current = pastRoomsByCustomer;
  }, [pastRoomsByCustomer]);

  useEffect(() => {
    handoffLogsByRoomRef.current = handoffLogsByRoom;
  }, [handoffLogsByRoom]);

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
        localStorage.setItem('zzchat_desktop_notif', '0');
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
        localStorage.setItem('zzchat_desktop_notif', '1');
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

  const applySettingsUpdate = useCallback((next: SiteSettings) => {
    setSiteSettings(next);
    onSiteSettingsUpdatedRef.current?.(next);
  }, []);

  const triggerUnauthorizedOnce = useCallback(() => {
    if (unauthorizedTriggeredRef.current) return;
    unauthorizedTriggeredRef.current = true;
    onUnauthorizedRef.current();
  }, []);

  const authFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers || {});
      if (token) headers.set('Authorization', `Bearer ${token}`);
      headers.set('X-Requested-With', 'ZZChat');
      const res = await fetch(url, { ...init, headers, credentials: 'same-origin' });
      if (res.status === 401) {
        triggerUnauthorizedOnce();
      }
      return res;
    },
    [token, triggerUnauthorizedOnce]
  );

  const refreshCannedResponses = useCallback(async () => {
    const res = await authFetch('/api/canned-responses');
    if (res.ok) {
      const data = await safeJson<CannedResponse[]>(res);
      if (Array.isArray(data)) setCannedResponses(data);
    }
  }, [authFetch]);

  const refreshCategories = useCallback(async () => {
    const res = await authFetch('/api/categories', { cache: 'no-cache' });
    if (res.ok) {
      const data = await safeJson<Category[]>(res);
      if (Array.isArray(data)) setCategories(data);
    }
  }, [authFetch]);

  const refreshAdmins = useCallback(async () => {
    const res = await authFetch('/api/admins');
    if (res.ok) {
      const list = await safeJson<Admin[]>(res);
      if (Array.isArray(list)) {
        setAdmins(list);
        const me = list.find((a) => a.id === adminRef.current.id);
        if (me) onAdminUpdatedRef.current(me);
      }
    }
  }, [authFetch]);

  const refreshTags = useCallback(async () => {
    const res = await authFetch('/api/tags');
    if (res.ok) {
      const data = await safeJson<Tag[]>(res);
      if (Array.isArray(data)) setTags(data);
    }
  }, [authFetch]);

  const refreshRooms = useCallback(async () => {
    const res = await authFetch('/api/rooms');
    if (res.ok) {
      const data = await safeJson<Room[]>(res);
      if (Array.isArray(data)) setRooms(data);
    }
  }, [authFetch]);

  const refreshMutes = useCallback(async () => {
    const res = await authFetch('/api/mutes');
    if (res.ok) {
      const data = await safeJson<{ mutedRoomIds?: string[] }>(res);
      const ids: string[] = Array.isArray(data?.mutedRoomIds) ? data.mutedRoomIds : [];
      mutedRoomIdsRef.current = ids;
      setMutedRoomIds(ids);
    }
  }, [authFetch]);

  const refreshSiteSettings = useCallback(async () => {
    const res = await fetch('/api/settings/public', { cache: 'no-cache' });
    if (res.ok) {
      const data = await safeJson<SiteSettings>(res);
      if (data) applySettingsUpdate(data);
    }
  }, [applySettingsUpdate]);

  const refreshFaqs = useCallback(async () => {
    const res = await authFetch('/api/faqs');
    if (res.ok) {
      const data = await safeJson<FaqItem[]>(res);
      if (Array.isArray(data)) setFaqs(data);
    }
  }, [authFetch]);

  const refreshLineChannels = useCallback(async () => {
    const res = await authFetch('/api/line/channels');
    if (res.ok) {
      const data = await safeJson<LineChannelPublic[]>(res);
      if (Array.isArray(data)) setLineChannels(data);
    }
  }, [authFetch]);

  const loadRoomDetail = useCallback(
    async (roomId: string, options?: { signal?: AbortSignal; force?: boolean }) => {
      const now = Date.now();
      const existingRoom = roomsRef.current.find((r) => r.id === roomId) || null;
      const lastFetched = roomDetailFetchedAtRef.current.get(roomId) ?? 0;
      if (
        !options?.force &&
        existingRoom &&
        now - lastFetched < ROOM_DETAIL_TTL_MS &&
        messagesByCustomerRef.current[existingRoom.customerId]
      ) {
        return {
          room: existingRoom,
          messages: messagesByCustomerRef.current[existingRoom.customerId] || [],
          hasMoreMessages: Boolean(hasMoreMessagesByCustomerRef.current[existingRoom.customerId]),
          pastRooms: pastRoomsByCustomerRef.current[existingRoom.customerId] || [],
          handoffLogs: handoffLogsByRoomRef.current[roomId] || [],
        };
      }

      let res: Response;
      try {
        res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
          signal: options?.signal,
        });
      } catch (err: any) {
        if (err?.name === 'AbortError') return null;
        throw err;
      }
      if (!res.ok) return null;
      const data = await safeJson<{
        room?: Room;
        messages?: ChatMessage[];
        hasMoreMessages?: boolean;
        pastRooms?: PastRoomSummary[];
        handoffLogs?: HandoffLog[];
      }>(res);
      if (!data?.room) return null;
      const cid = data.room.customerId;
      roomDetailFetchedAtRef.current.set(roomId, Date.now());
      if (Array.isArray(data.messages)) {
        setMessagesByCustomer((prev) => {
          const merged = mergeMessages(prev[cid] || [], data.messages!);
          return capCustomerCache({ ...prev, [cid]: merged }, cid);
        });
      }
      setHasMoreMessagesByCustomer((prev) => ({
        ...prev,
        [cid]: Boolean(data.hasMoreMessages),
      }));
      if (Array.isArray(data.pastRooms)) {
        setPastRoomsByCustomer((prev) => ({
          ...prev,
          [cid]: data.pastRooms!,
        }));
      }
      if (Array.isArray(data.handoffLogs)) {
        setHandoffLogsByRoom((prev) => ({
          ...prev,
          [roomId]: data.handoffLogs!,
        }));
      }
      return {
        room: data.room,
        messages: data.messages || [],
        hasMoreMessages: Boolean(data.hasMoreMessages),
        pastRooms: data.pastRooms || [],
        handoffLogs: data.handoffLogs || [],
      };
    },
    [authFetch]
  );

  const loadOlderMessages = useCallback(
    async (roomId: string): Promise<boolean> => {
      const room = roomsRef.current.find((r) => r.id === roomId);
      if (!room) return false;
      const cid = room.customerId;
      const existing = messagesByCustomerRef.current[cid] || [];
      if (existing.length === 0) return false;
      const oldest = existing[0];
      const oldestTs = oldest.createdAt;
      const oldestId = oldest.id || '';
      const res = await authFetch(
        `/api/rooms/${encodeURIComponent(roomId)}/messages?before=${encodeURIComponent(String(oldestTs))}${oldestId ? `&beforeId=${encodeURIComponent(oldestId)}` : ''}&limit=50`
      );
      if (!res.ok) return false;
      const data = await safeJson<{ messages?: ChatMessage[]; hasMoreMessages?: boolean }>(res);
      if (!data || !Array.isArray(data.messages)) return false;
      setMessagesByCustomer((prev) => {
        const merged = mergeMessages(data.messages!, prev[cid] || []);
        return capCustomerCache({ ...prev, [cid]: merged }, cid);
      });
      setHasMoreMessagesByCustomer((prev) => ({
        ...prev,
        [cid]: Boolean(data.hasMoreMessages),
      }));
      return true;
    },
    [authFetch]
  );

  const togglePinRoom = useCallback(
    async (roomId: string) => {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}/pin`, { method: 'POST' });
      const data = await safeJson<{ pinnedRoomIds?: string[]; isPinned?: boolean; error?: string }>(res);
      if (res.ok && data) {
        setPinnedRoomIds(data.pinnedRoomIds || []);
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, isPinned: data.isPinned } : r)));
        toast.success(data.isPinned ? 'ปักหมุดแชตไว้ด้านบนสุดแล้ว' : 'ยกเลิกปักหมุดแชตแล้ว');
      } else {
        toast.error(data?.error || 'ไม่สามารถปักหมุดแชตได้');
      }
    },
    [authFetch]
  );

  const toggleMuteRoom = useCallback(
    async (roomId: string) => {
      const res = await authFetch(`/api/rooms/${encodeURIComponent(roomId)}/mute`, { method: 'POST' });
      const data = await safeJson<{ mutedRoomIds?: string[]; isMuted?: boolean; error?: string }>(res);
      if (res.ok && data) {
        const nextMutedIds: string[] = Array.isArray(data.mutedRoomIds) ? data.mutedRoomIds : [];
        mutedRoomIdsRef.current = nextMutedIds;
        setMutedRoomIds(nextMutedIds);
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, isMuted: Boolean(data.isMuted) } : r)));
        toast.success(data.isMuted ? 'ปิดเสียงแจ้งเตือนเฉพาะห้องนี้แล้ว (มีผลเฉพาะบัญชีคุณ)' : 'เปิดเสียงแจ้งเตือนห้องนี้แล้ว');
      } else {
        toast.error(data?.error || 'ไม่สามารถสลับเสียงแจ้งเตือนห้องนี้ได้');
      }
    },
    [authFetch]
  );

  const updateCustomerTags = useCallback(
    async (customerId: string, tagIds: string[]): Promise<Tag[] | null> => {
      const res = await authFetch(`/api/customers/${encodeURIComponent(customerId)}/tags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tagIds }),
      });
      const data = await safeJson<{ tags?: Tag[]; error?: string }>(res);
      if (res.ok && data) {
        const updatedTags = data.tags || [];
        setRooms((prev) =>
          prev.map((r) =>
            r.customerId === customerId && r.customer ? { ...r, customer: { ...r.customer, tags: updatedTags } } : r
          )
        );
        return updatedTags;
      } else {
        toast.error(data?.error || 'ไม่สามารถอัปเดตแท็กได้');
        return null;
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

  const sendWsAction = useCallback(
    (event: WsClientEvent & { requestId?: string }): Promise<WsActionAckResult | null> => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return Promise.resolve(null);
      }
      const requestId = event.requestId || `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<WsActionAckResult | null>((resolve) => {
        const timer = setTimeout(() => {
          pendingWsAcksRef.current.delete(requestId);
          resolve(null);
        }, WS_ACTION_ACK_TIMEOUT_MS);
        pendingWsAcksRef.current.set(requestId, { resolve, timer });
        try {
          ws.send(JSON.stringify({ ...event, requestId }));
        } catch {
          clearTimeout(timer);
          pendingWsAcksRef.current.delete(requestId);
          resolve(null);
        }
      });
    },
    []
  );

  useEffect(() => {
    // All initial resources (including cannedResponses) arrive in WS `init:admin`.
    // Fall back to REST only if WS init does not arrive within 3 seconds.
    let closed = false;
    let initReceived = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingInterval: ReturnType<typeof setInterval> | null = null;
    let pongTimeout: ReturnType<typeof setTimeout> | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!closed && !initReceived && wsRef.current?.readyState !== WebSocket.OPEN) {
        refreshCannedResponses();
        refreshCategories();
        refreshAdmins();
        refreshTags();
        refreshRooms();
        refreshMutes();
        refreshSiteSettings();
        refreshFaqs();
        refreshLineChannels();
      }
    }, 5000);

    const clearHeartbeat = () => {
      if (pingInterval) {
        clearInterval(pingInterval);
        pingInterval = null;
      }
      if (pongTimeout) {
        clearTimeout(pongTimeout);
        pongTimeout = null;
      }
    };

    const connect = () => {
      if (closed) return;
      clearHeartbeat();
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/admin`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws || closed) return;
        ws.send(JSON.stringify({ type: 'admin:subscribe', ...(token ? { token } : {}) }));
      };

      ws.onmessage = (evt) => {
        if (wsRef.current !== ws || closed) return;
        try {
          const event = JSON.parse(evt.data) as WsServerEvent;
          switch (event.type) {
            case 'pong': {
              if (pongTimeout) {
                clearTimeout(pongTimeout);
                pongTimeout = null;
              }
              break;
            }

            case 'init:admin': {
              initReceived = true;
              reconnectAttempt = 0;
              if (fallbackTimer) {
                clearTimeout(fallbackTimer);
                fallbackTimer = null;
              }
              setConnected(true);
              clearHeartbeat();
              // 50s heartbeat keeps DO Hibernation auto-response alive; skip disconnects while tab is backgrounded
              pingInterval = setInterval(() => {
                if (ws.readyState !== WebSocket.OPEN) return;
                if (typeof document !== 'undefined' && document.hidden) return;
                try {
                  ws.send('{"type":"ping"}');
                  if (pongTimeout) clearTimeout(pongTimeout);
                  pongTimeout = setTimeout(() => {
                    if (wsRef.current === ws && !(typeof document !== 'undefined' && document.hidden)) {
                      try {
                        ws.close(4000, 'Heartbeat timeout');
                      } catch {
                        // ignore
                      }
                    }
                  }, WS_PONG_TIMEOUT_MS);
                } catch {
                  // ignore
                }
              }, WS_PING_INTERVAL_MS);

              const mutedIds = event.mutedRoomIds || [];
              mutedRoomIdsRef.current = mutedIds;
              roomDetailFetchedAtRef.current.clear();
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
              if (Array.isArray(event.cannedResponses)) {
                setCannedResponses(event.cannedResponses);
              } else {
                refreshCannedResponses();
              }
              if (Array.isArray(event.lineChannels)) {
                setLineChannels(event.lineChannels);
              } else {
                refreshLineChannels();
              }
              setWsInitSeq((seq) => seq + 1);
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

            case 'action:ack': {
              const pending = pendingWsAcksRef.current.get(event.requestId);
              if (pending) {
                clearTimeout(pending.timer);
                pendingWsAcksRef.current.delete(event.requestId);
                pending.resolve({
                  ok: event.ok,
                  error: event.error,
                  room: event.room,
                  message: event.message,
                });
              }
              break;
            }

            case 'room:updated':
              setRooms((prev) => {
                const exists = prev.some((r) => r.id === event.room.id);
                const merged: Room = {
                  ...event.room,
                  isMuted: mutedRoomIdsRef.current.includes(event.room.id),
                };
                const next = !exists
                  ? [merged, ...prev]
                  : prev.map((r) => (r.id === event.room.id ? { ...merged, isPinned: r.isPinned } : r));
                return recomputeQueuePositions(next);
              });
              if (event.isNewQueued && !notifiedNewQueuedRef.current.has(event.room.id)) {
                notifiedNewQueuedRef.current.add(event.room.id);
                if (notifiedNewQueuedRef.current.size > 200) {
                  notifiedNewQueuedRef.current.clear();
                  notifiedNewQueuedRef.current.add(event.room.id);
                }
                if (soundRef.current && !mutedRoomIdsRef.current.includes(event.room.id)) {
                  playQueueChime('queue');
                }
                const label = event.room.customer
                  ? `คิวใหม่: ${event.room.customer.fullName} (${event.room.category?.name ?? 'ทั่วไป'})`
                  : 'มีลูกค้าเข้าคิวใหม่';
                toast.info(label);
                fireDesktopNotification(siteSettingsRef.current.siteName || 'ZZChat', label, event.room.id);
              }
              break;

            case 'message:created':
              setRooms((prev) => {
                const exists = prev.some((r) => r.id === event.room.id);
                const merged: Room = {
                  ...event.room,
                  isMuted: mutedRoomIdsRef.current.includes(event.room.id),
                };
                const next = exists
                  ? prev.map((r) => (r.id === event.room.id ? { ...merged, isPinned: r.isPinned } : r))
                  : [merged, ...prev];
                return recomputeQueuePositions(next);
              });
              setMessagesByCustomer((prev) => {
                const cid = event.message.customerId;
                const list = prev[cid] || [];
                if (list.some((m) => m.id === event.message.id)) return prev;
                return capCustomerCache({ ...prev, [cid]: [...list, event.message] }, cid);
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
              } else if (
                event.message.senderType === 'system' &&
                event.message.content.includes('ออกจากห้องแชต') &&
                !mutedRoomIdsRef.current.includes(event.room.id)
              ) {
                toast.info(event.message.content);
                fireDesktopNotification('ลูกค้าจบการสนทนา', event.message.content, event.room.id);
              }
              break;

            case 'message:updated':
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
                const cid = event.message.customerId;
                const list = prev[cid] || [];
                const idx = list.findIndex((m) => m.id === event.message.id);
                if (idx === -1) {
                  // Upsert if message:updated arrived before message:created
                  const next = [...list, event.message].sort((a, b) => a.createdAt - b.createdAt);
                  return capCustomerCache({ ...prev, [cid]: next }, cid);
                }
                const next = [...list];
                next[idx] = event.message;
                return { ...prev, [cid]: next };
              });
              if (event.message.lineDeliveryMethod === 'failed' && event.message.lineDeliveryError) {
                toast.error(`ส่งข้อความไปยัง LINE ไม่สำเร็จ: ${event.message.lineDeliveryError}`);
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

            case 'room:handoff_notice':
              setRooms((prev) => {
                const exists = prev.some((r) => r.id === event.room.id);
                const merged: Room = {
                  ...event.room,
                  isMuted: mutedRoomIdsRef.current.includes(event.room.id),
                };
                const next = exists
                  ? prev.map((r) => (r.id === event.room.id ? { ...merged, isPinned: r.isPinned } : r))
                  : [merged, ...prev];
                return recomputeQueuePositions(next);
              });
              setMessagesByCustomer((prev) => {
                const cid = event.systemMessage.customerId;
                const list = prev[cid] || [];
                if (list.some((m) => m.id === event.systemMessage.id)) return prev;
                return capCustomerCache({ ...prev, [cid]: [...list, event.systemMessage] }, cid);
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
                  event.handoff.note || event.room.customer?.fullName || 'คลิกเพื่อเปิดห้องแชต',
                  event.roomId
                );
              }
              break;

            case 'room:removed':
              setRooms((prev) => {
                if (!prev.some((r) => r.id === event.roomId)) return prev;
                return recomputeQueuePositions(prev.filter((r) => r.id !== event.roomId));
              });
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

            case 'tags:updated': {
              setTags(event.tags);
              const validTagIds = new Set(event.tags.map((t) => t.id));
              setRooms((prev) =>
                prev.map((r) => {
                  const custTags = r.customer?.tags;
                  if (!custTags || custTags.length === 0) return r;
                  const filtered = custTags.filter((t) => validTagIds.has(t.id));
                  if (filtered.length === custTags.length) return r;
                  return { ...r, customer: { ...r.customer!, tags: filtered } };
                })
              );
              break;
            }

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

            case 'canned:updated':
              if (Array.isArray(event.cannedResponses)) {
                setCannedResponses(event.cannedResponses);
              }
              break;

            case 'line_channels:updated':
              if (Array.isArray(event.lineChannels)) {
                setLineChannels(event.lineChannels);
              }
              break;

            case 'error':
              if (event.code === 'AUTH_EXPIRED') {
                closed = true;
                clearHeartbeat();
                setConnected(false);
                triggerUnauthorizedOnce();
              } else {
                toast.error(event.message);
              }
              break;
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        clearHeartbeat();
        // Release any in-flight WS action acks immediately so callers can cleanly fall back to REST
        for (const [reqId, pending] of Array.from(pendingWsAcksRef.current.entries())) {
          clearTimeout(pending.timer);
          pendingWsAcksRef.current.delete(reqId);
          pending.resolve(null);
        }
        setConnected(false);
        if (ev.code === 4001) {
          closed = true;
          triggerUnauthorizedOnce();
          return;
        }
        if (!closed) {
          const baseDelay = Math.min(25_000, 1500 * Math.pow(2, Math.min(reconnectAttempt, 4)));
          const jitter = Math.floor(Math.random() * 1000);
          reconnectAttempt++;
          reconnectTimer = setTimeout(connect, baseDelay + jitter);
        }
      };
    };

    const handleWakeUp = () => {
      if (closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        reconnectAttempt = 0;
        connect();
      } else if (ws.readyState === WebSocket.OPEN) {
        // P1-1 Fix: probe WS liveness with 0-cost auto-response ping (4s timeout) instead of wiping cache & re-fetching 13 SQL on every tab switch!
        try {
          ws.send('{"type":"ping"}');
          if (pongTimeout) clearTimeout(pongTimeout);
          pongTimeout = setTimeout(() => {
            if (wsRef.current === ws && !(typeof document !== 'undefined' && document.hidden)) {
              try {
                ws.close(4000, 'Wakeup ping timeout');
              } catch {
                // ignore
              }
            }
          }, WS_WAKE_PONG_TIMEOUT_MS);
        } catch {
          // ignore
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWakeUp);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleWakeUp);
    }

    connect();
    return () => {
      closed = true;
      clearHeartbeat();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWakeUp);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleWakeUp);
      }
      if (fallbackTimer) clearTimeout(fallbackTimer);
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
    refreshLineChannels,
    refreshTags,
    applySettingsUpdate,
    fireDesktopNotification,
    triggerUnauthorizedOnce,
  ]);

  return useMemo(
    () => ({
      connected,
      wsInitSeq,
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
      lineChannels,
      soundEnabled,
      setSoundEnabled,
      desktopNotifEnabled,
      desktopNotifPermission,
      toggleDesktopNotifications,
      messagesByCustomer,
      hasMoreMessagesByCustomer,
      pastRoomsByCustomer,
      handoffLogsByRoom,
      authFetch,
      sendWs,
      sendWsAction,
      loadRoomDetail,
      loadOlderMessages,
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
      refreshLineChannels,
    }),
    [
      connected,
      wsInitSeq,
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
      lineChannels,
      soundEnabled,
      desktopNotifEnabled,
      desktopNotifPermission,
      toggleDesktopNotifications,
      messagesByCustomer,
      hasMoreMessagesByCustomer,
      pastRoomsByCustomer,
      handoffLogsByRoom,
      authFetch,
      sendWs,
      sendWsAction,
      loadRoomDetail,
      loadOlderMessages,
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
      refreshLineChannels,
    ]
  );
}
