import {
  ArrowLeft,
  ArrowRightLeft,
  Bell,
  BellOff,
  CheckCircle2,
  FilePlus2,
  Info,
  Lock,
  MessageSquare,
  Paperclip,
  Pin,
  Search,
  Send,
  Sparkles,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { canDo, type LiveDeskState } from '../../hooks/useLiveDesk.ts';
import {
  cleanManualNameSelection,
  detectContactSuggestion,
  extractPhoneFromText,
  formatThaiPhone,
} from '../../lib/contactExtractor.ts';
import { prepareImageForLine } from '../../lib/lineImagePrep.ts';
import { cn } from '../../lib/utils.ts';
import type { Admin, ChatMessage, Room } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Select, Textarea } from '../ui/input.tsx';
import {
  ChannelBadge,
  CustomerContextPane,
  MessageTimeline,
  RoomListRow,
  SmartReplyStatusStrip,
} from './inbox/InboxPanes.tsx';

interface InboxViewProps {
  desk: LiveDeskState;
  selectedRoomId: string | null;
  onSelectRoom: (roomId: string | null) => void;
  compactMode?: boolean;
  mobileChatOpen?: boolean;
  onMobileChatOpenChange?: (open: boolean) => void;
  isActive?: boolean;
}

type LineTab = 'mine' | 'queued' | 'team' | 'resolved';

function applyCannedVariables(template: string, room: Room | null, admin: Admin, siteName: string): string {
  const firstName = room?.customer?.firstName || room?.customer?.fullName || 'ลูกค้า';
  const fullName = room?.customer?.fullName || 'ลูกค้า';
  const phone = room?.customer?.phone || '-';
  const adminName = admin.displayName || admin.name;
  const brand = siteName || 'ZZChat';
  return template
    .replace(/\{\{\s*ชื่อลูกค้า\s*\}\}/g, firstName)
    .replace(/\{\{\s*ชื่อเต็มลูกค้า\s*\}\}/g, fullName)
    .replace(/\{\{\s*เบอร์โทร\s*\}\}/g, phone)
    .replace(/\{\{\s*ชื่อแอดมิน\s*\}\}/g, adminName)
    .replace(/\{\{\s*ชื่อแบรนด์\s*\}\}/g, brand);
}

export function InboxView({
  desk,
  selectedRoomId,
  onSelectRoom,
  compactMode = false,
  mobileChatOpen: controlledMobileChatOpen,
  onMobileChatOpenChange,
  isActive = true,
}: InboxViewProps) {
  const [lineTab, setLineTab] = useState<LineTab>('mine');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [draftsByRoom, setDraftsByRoom] = useState<Record<string, string>>({});
  const [pendingImageByRoom, setPendingImageByRoom] = useState<Record<string, string | null>>({});
  const [composerMode, setComposerMode] = useState<'reply' | 'internal'>('reply');
  const [showInternalOnNonActive, setShowInternalOnNonActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [sendingLineForm, setSendingLineForm] = useState(false);
  const [dismissedDetectIds, setDismissedDetectIds] = useState<Record<string, boolean>>({});
  // 1-Click Bubble Tagging & Quick Customer Profile Edit Modal
  const [contactEditOpen, setContactEditOpen] = useState(false);
  const [contactEditTitle, setContactEditTitle] = useState('แก้ไขข้อมูลลูกค้า');
  const [contactFirstName, setContactFirstName] = useState('');
  const [contactLastName, setContactLastName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactNotes, setContactNotes] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [showCannedMenu, setShowCannedMenu] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [resolveConfirmOpen, setResolveConfirmOpen] = useState(false);
  const [handoffTargetAdminId, setHandoffTargetAdminId] = useState<string>('');
  const [handoffTargetCategoryId, setHandoffTargetCategoryId] = useState<string>('');
  const [handoffNote, setHandoffNote] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [uncontrolledMobileChatOpen, setUncontrolledMobileChatOpen] = useState(false);
  const mobileChatOpen =
    controlledMobileChatOpen !== undefined ? controlledMobileChatOpen : uncontrolledMobileChatOpen;
  const setMobileChatOpen = useCallback(
    (next: boolean) => {
      if (controlledMobileChatOpen === undefined) {
        setUncontrolledMobileChatOpen(next);
      }
      onMobileChatOpenChange?.(next);
    },
    [controlledMobileChatOpen, onMobileChatOpenChange]
  );
  const [infoDrawerOpen, setInfoDrawerOpen] = useState(false);
  const [isDesktopLayout, setIsDesktopLayout] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  const [mentionDismissedDraft, setMentionDismissedDraft] = useState<string | null>(null);
  const [cannedDismissedDraft, setCannedDismissedDraft] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const lastScrolledRoomIdRef = useRef<string | null>(null);
  const lastScrolledLastMsgIdRef = useRef<string | null>(null);
  const pendingPrependAnchorRef = useRef<{ roomId: string; scrollHeight: number; scrollTop: number } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const me = desk.currentAdmin;
  const canTransfer = canDo(me, 'canTransferChat');
  const canManageTags = canDo(me, 'canManageTags');
  const canEditCustomers = canDo(me, 'canViewCustomers');
  const slaWarnMs = Math.max(1, desk.siteSettings.slaWarningMinutes || 3) * 60_000;
  const slaBreachMs = Math.max(1, desk.siteSettings.slaBreachMinutes || 5) * 60_000;
  const [cannedActiveIdx, setCannedActiveIdx] = useState(0);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktopLayout(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!infoDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInfoDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [infoDrawerOpen]);

  useEffect(() => {
    if (!lightboxUrl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxUrl(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxUrl]);

  const counts = useMemo(() => {
    let mine = 0;
    let mineUnread = 0;
    let queued = 0;
    let team = 0;
    let resolved = 0;
    for (const r of desk.rooms) {
      if (r.status === 'queued') queued++;
      else if (r.status === 'active') {
        if (r.assignedAdminId === me.id) {
          mine++;
          mineUnread += r.unreadByAdmin;
        } else {
          team++;
        }
      } else {
        resolved++;
      }
    }
    return { mine, mineUnread, queued, team, resolved };
  }, [desk.rooms, me.id]);

  // If my active tab is empty on initial load but there's a queued room, show queued neatly
  const initializedTabRef = useRef(false);
  useEffect(() => {
    if (!initializedTabRef.current && desk.rooms.length > 0) {
      initializedTabRef.current = true;
      if (counts.mine === 0 && counts.queued > 0) {
        setLineTab('queued');
      }
    }
  }, [desk.rooms.length, counts.mine, counts.queued]);

  const filteredRooms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = desk.rooms.filter((r) => {
      if (lineTab === 'mine' && !(r.status === 'active' && r.assignedAdminId === me.id)) return false;
      if (lineTab === 'queued' && r.status !== 'queued') return false;
      if (lineTab === 'team' && !(r.status === 'active' && r.assignedAdminId !== me.id)) return false;
      if (lineTab === 'resolved' && r.status !== 'resolved') return false;
      if (channelFilter === 'web' && (r.channelType || 'web') !== 'web') return false;
      if (channelFilter === 'line' && r.channelType !== 'line') return false;
      if (channelFilter.startsWith('line:') && r.lineChannelId !== channelFilter.slice(5)) return false;
      if (categoryFilter !== 'all' && r.categoryId !== categoryFilter) return false;
      if (tagFilter !== 'all' && !r.customer?.tags?.some((t) => t.id === tagFilter)) return false;
      if (!q) return true;
      const name = r.customer?.fullName.toLowerCase() ?? '';
      const lineName = r.customer?.lineDisplayName?.toLowerCase() ?? '';
      const phone = r.customer?.phone.toLowerCase() ?? '';
      const preview = r.lastMessagePreview.toLowerCase();
      return name.includes(q) || lineName.includes(q) || phone.includes(q) || preview.includes(q);
    });

    // Float pinned rooms to top, then order by latest message / FIFO queue
    return [...list].sort((a, b) => {
      const aPin = desk.pinnedRoomIds.includes(a.id) ? 1 : 0;
      const bPin = desk.pinnedRoomIds.includes(b.id) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      if (lineTab === 'queued') return a.createdAt - b.createdAt;
      return b.lastMessageAt - a.lastMessageAt;
    });
  }, [desk.rooms, desk.pinnedRoomIds, lineTab, me.id, channelFilter, categoryFilter, tagFilter, searchQuery]);

  // Desktop auto-select first visible room
  useEffect(() => {
    if (!selectedRoomId && filteredRooms.length > 0) {
      onSelectRoom(filteredRooms[0].id);
    }
  }, [selectedRoomId, filteredRooms, onSelectRoom]);

  const selectedRoom: Room | null = useMemo(
    () => desk.rooms.find((r) => r.id === selectedRoomId) || null,
    [desk.rooms, selectedRoomId]
  );

  const currentDraft = selectedRoomId ? draftsByRoom[selectedRoomId] || '' : '';
  const currentPendingImage = selectedRoomId ? pendingImageByRoom[selectedRoomId] || null : null;
  const setCurrentDraft = (val: string) => {
    if (!selectedRoomId) return;
    setDraftsByRoom((prev) => ({ ...prev, [selectedRoomId]: val }));
  };
  const setCurrentPendingImage = (url: string | null) => {
    if (!selectedRoomId) return;
    setPendingImageByRoom((prev) => ({ ...prev, [selectedRoomId]: url }));
  };

  useEffect(() => {
    setShowInternalOnNonActive(false);
  }, [selectedRoomId]);

  // Keep left-pane tab & filters aligned when jumping to a room from another view (e.g. CustomersView "เปิดในกล่องแชต")
  const prevExternalRoomIdRef = useRef<string | null>(selectedRoomId);
  useEffect(() => {
    if (!selectedRoomId || !isActive || prevExternalRoomIdRef.current === selectedRoomId) return;
    prevExternalRoomIdRef.current = selectedRoomId;
    const room = desk.rooms.find((r) => r.id === selectedRoomId);
    if (!room) return;
    const targetTab: LineTab =
      room.status === 'queued'
        ? 'queued'
        : room.status === 'resolved'
          ? 'resolved'
          : room.assignedAdminId === me.id
            ? 'mine'
            : 'team';
    if (lineTab !== targetTab) setLineTab(targetTab);
    if (searchQuery) setSearchQuery('');
    if (categoryFilter !== 'all' && room.categoryId !== categoryFilter) setCategoryFilter('all');
    if (channelFilter !== 'all') {
      const chMatch =
        (channelFilter === 'web' && (room.channelType || 'web') === 'web') ||
        (channelFilter === 'line' && room.channelType === 'line') ||
        (channelFilter.startsWith('line:') && room.lineChannelId === channelFilter.slice(5));
      if (!chMatch) setChannelFilter('all');
    }
    if (tagFilter !== 'all' && !room.customer?.tags?.some((t) => t.id === tagFilter)) {
      setTagFilter('all');
    }
  }, [selectedRoomId, isActive, desk.rooms, me.id, lineTab, searchQuery, categoryFilter, channelFilter, tagFilter]);

  const lastReconciledRef = useRef<string>('');
  const lastWsInitSeqRef = useRef<number>(desk.wsInitSeq);

  // Load room detail with AbortController + TTL cache (force-reloads on WS reconnect / wake-up)
  useEffect(() => {
    if (!selectedRoomId || !isActive) return;
    const wsReconnected = lastWsInitSeqRef.current !== desk.wsInitSeq;
    lastWsInitSeqRef.current = desk.wsInitSeq;
    const controller = new AbortController();
    void desk
      .loadRoomDetail(selectedRoomId, { signal: controller.signal, force: wsReconnected })
      .catch(() => {});
    return () => {
      controller.abort();
    };
  }, [selectedRoomId, isActive, desk.wsInitSeq, desk.loadRoomDetail]);

  // Only emit WS room:mark_read when the selected room actually has unread messages (> 0) AND is actually open (skip auto-selected room on mobile list screen!)
  const selectedRoomUnread = selectedRoom?.unreadByAdmin ?? 0;
  useEffect(() => {
    if (!selectedRoomId || !isActive || selectedRoomUnread <= 0) return;
    if (!isDesktopLayout && !mobileChatOpen) return;
    desk.sendWs({ type: 'room:mark_read', roomId: selectedRoomId });
  }, [selectedRoomId, isActive, selectedRoomUnread, isDesktopLayout, mobileChatOpen, desk.sendWs]);

  const messages = useMemo(() => {
    if (!selectedRoom) return [];
    return desk.messagesByCustomer[selectedRoom.customerId] || [];
  }, [desk.messagesByCustomer, selectedRoom]);

  // Auto-Reconciliation: if sidebar room.lastMessageAt is newer than the newest message loaded in this room
  // (e.g. missed WS frame during brief network blip), force-fetch room detail automatically so sidebar & chat never desync.
  const selectedRoomLastMessageAt = selectedRoom?.lastMessageAt ?? 0;
  const latestLoadedRoomMsgAt = useMemo(() => {
    if (!selectedRoomId || messages.length === 0) return 0;
    let maxTs = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.roomId === selectedRoomId && !m.isInternal && m.createdAt > maxTs) {
        maxTs = m.createdAt;
      }
    }
    return maxTs;
  }, [messages, selectedRoomId]);

  useEffect(() => {
    if (!selectedRoomId || !isActive || selectedRoomLastMessageAt <= 0) return;
    if (latestLoadedRoomMsgAt >= selectedRoomLastMessageAt) return;
    const key = `${selectedRoomId}:${selectedRoomLastMessageAt}`;
    if (lastReconciledRef.current === key) return;
    const timer = setTimeout(() => {
      lastReconciledRef.current = key;
      void desk.loadRoomDetail(selectedRoomId, { force: true }).catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [selectedRoomId, isActive, selectedRoomLastMessageAt, latestLoadedRoomMsgAt, desk.loadRoomDetail]);

  const pastRooms = useMemo(() => {
    if (!selectedRoom) return [];
    return desk.pastRoomsByCustomer[selectedRoom.customerId] || [];
  }, [desk.pastRoomsByCustomer, selectedRoom]);

  const handoffLogs = useMemo(() => {
    if (!selectedRoom) return [];
    return desk.handoffLogsByRoom[selectedRoom.id] || [];
  }, [desk.handoffLogsByRoom, selectedRoom]);

  // Instant scroll on room switch; preserve anchor on prepend; smooth-scroll on new tail messages only when near bottom or sent by admin
  useLayoutEffect(() => {
    if (!selectedRoomId) return;
    const isRoomSwitch = lastScrolledRoomIdRef.current !== selectedRoomId;
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const lastMsgId = lastMsg?.id ?? null;

    if (isRoomSwitch) {
      lastScrolledRoomIdRef.current = selectedRoomId;
      lastScrolledLastMsgIdRef.current = lastMsgId;
      pendingPrependAnchorRef.current = null;
      messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
      return;
    }

    const anchor = pendingPrependAnchorRef.current;
    const container = timelineScrollRef.current;
    if (anchor && anchor.roomId === selectedRoomId && container) {
      pendingPrependAnchorRef.current = null;
      container.scrollTop = Math.max(0, container.scrollHeight - anchor.scrollHeight + anchor.scrollTop);
      lastScrolledLastMsgIdRef.current = lastMsgId;
      return;
    }

    if (lastMsgId && lastMsgId !== lastScrolledLastMsgIdRef.current) {
      lastScrolledLastMsgIdRef.current = lastMsgId;
      const isNearBottom =
        !container || container.scrollHeight - container.scrollTop - container.clientHeight < 200;
      if (isNearBottom || lastMsg?.senderType === 'admin') {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    }
  }, [messages, selectedRoomId]);

  const effectiveInternalMode =
    selectedRoom?.status === 'active' ? composerMode === 'internal' : showInternalOnNonActive;

  const matchingCanned = useMemo(() => {
    if (effectiveInternalMode) return [];
    const trimmed = currentDraft.trim();
    const q = trimmed.startsWith('/') ? trimmed.toLowerCase() : '';
    return desk.cannedResponses.filter((c) => {
      if (!q) return true;
      return c.shortcut.toLowerCase().includes(q) || c.title.toLowerCase().includes(q) || c.content.toLowerCase().includes(q);
    });
  }, [desk.cannedResponses, currentDraft, effectiveInternalMode]);

  const mentionMatch = useMemo(() => {
    if (!effectiveInternalMode) return null;
    const match = currentDraft.match(/(?:^|\s)@([^\s@]*)$/);
    return match ? match[1].toLowerCase() : null;
  }, [currentDraft, effectiveInternalMode]);

  const matchingMentionAdmins = useMemo(() => {
    if (mentionMatch === null) return [];
    return desk.admins.filter((a) => {
      if (!mentionMatch) return true;
      return (
        a.displayName.toLowerCase().includes(mentionMatch) ||
        a.name.toLowerCase().includes(mentionMatch) ||
        a.username.toLowerCase().includes(mentionMatch)
      );
    });
  }, [desk.admins, mentionMatch]);

  const isCannedPopoverOpen =
    !effectiveInternalMode &&
    (showCannedMenu || (currentDraft.startsWith('/') && cannedDismissedDraft !== currentDraft)) &&
    matchingCanned.length > 0;
  const isMentionPopoverOpen =
    effectiveInternalMode && matchingMentionAdmins.length > 0 && mentionDismissedDraft !== currentDraft;

  useEffect(() => {
    setCannedActiveIdx(0);
  }, [matchingCanned.length, currentDraft, showCannedMenu]);

  useEffect(() => {
    setMentionActiveIdx(0);
  }, [matchingMentionAdmins.length, mentionMatch]);

  const handleOpenRoom = useCallback(
    (room: Room) => {
      onSelectRoom(room.id);
      setMobileChatOpen(true);
      setShowCannedMenu(false);
    },
    [onSelectRoom, setMobileChatOpen]
  );

  const handleLoadOlderMessages = useCallback(async () => {
    if (!selectedRoom || loadingOlderMessages) return;
    const container = timelineScrollRef.current;
    if (container) {
      pendingPrependAnchorRef.current = {
        roomId: selectedRoom.id,
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      };
    }
    setLoadingOlderMessages(true);
    try {
      const ok = await desk.loadOlderMessages(selectedRoom.id);
      if (!ok) {
        pendingPrependAnchorRef.current = null;
      }
    } catch {
      pendingPrependAnchorRef.current = null;
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [selectedRoom, loadingOlderMessages, desk.loadOlderMessages]);

  const handleAccept = useCallback(async () => {
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    const customerName = selectedRoom.customer?.fullName ?? '';
    try {
      // Phase B-4: Use WebSocket 20:1 billing first (0 Worker Reqs + 0.05 DO req), fall back to REST if disconnected
      const wsAck = await desk.sendWsAction({ type: 'room:accept', roomId });
      if (wsAck) {
        if (!wsAck.ok) {
          toast.error(wsAck.error || 'รับแชตไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        setLineTab('mine');
        toast.success(`รับแชตคุณ ${customerName} เข้า "แชตของฉัน" แล้ว`);
        return;
      }
      const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/accept`, { method: 'POST' });
      if (!res.ok) {
        if (res.status === 409) {
          const [, detail] = await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId, { force: true })]);
          if (detail?.room.assignedAdminId === me.id) {
            setLineTab('mine');
            toast.success(`รับแชตคุณ ${customerName} เข้า "แชตของฉัน" แล้ว`);
            return;
          }
        }
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'รับแชตไม่สำเร็จ กรุณาลองใหม่');
        return;
      }
      if (!desk.connected) {
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId, { force: true })]);
      }
      setLineTab('mine');
      toast.success(`รับแชตคุณ ${customerName} เข้า "แชตของฉัน" แล้ว`);
    } catch {
      toast.error('ไม่สามารถเชื่อมต่อเพื่อรับแชตได้ กรุณาลองใหม่');
    }
  }, [selectedRoom, desk.connected, desk.sendWsAction, desk.authFetch, desk.refreshRooms, desk.loadRoomDetail]);

  const handleResolve = useCallback(async () => {
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    try {
      const wsAck = await desk.sendWsAction({ type: 'room:resolve', roomId });
      if (wsAck) {
        if (!wsAck.ok) {
          toast.error(wsAck.error || 'ปิดเคสไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        setInfoDrawerOpen(false);
        toast.success('ปิดเคสการสนทนาเรียบร้อยแล้ว');
        return;
      }
      const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/resolve`, { method: 'POST' });
      if (!res.ok) {
        if (res.status === 404 || res.status === 409) {
          const [, detail] = await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId, { force: true })]);
          if (detail?.room.status === 'resolved') {
            setInfoDrawerOpen(false);
            toast.success('ปิดเคสการสนทนาเรียบร้อยแล้ว');
            return;
          }
        }
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ปิดเคสไม่สำเร็จ กรุณาลองใหม่');
        return;
      }
      if (!desk.connected) {
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId, { force: true })]);
      }
      setInfoDrawerOpen(false);
      toast.success('ปิดเคสการสนทนาเรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถเชื่อมต่อเพื่อปิดเคสได้ กรุณาลองใหม่');
    }
  }, [selectedRoom, desk.connected, desk.sendWsAction, desk.authFetch, desk.refreshRooms, desk.loadRoomDetail]);

  const openHandoffDialog = useCallback(() => {
    if (!selectedRoom) return;
    setHandoffTargetCategoryId(selectedRoom.categoryId);
    const otherAdmin = desk.admins.find((a) => a.id !== me.id);
    setHandoffTargetAdminId(otherAdmin?.id ?? '');
    setHandoffNote('');
    setInfoDrawerOpen(false);
    setHandoffOpen(true);
  }, [selectedRoom, desk.admins, me.id]);

  const handleOpenResolveFromContext = useCallback(() => {
    setInfoDrawerOpen(false);
    setResolveConfirmOpen(true);
  }, []);

  const handleConfirmHandoff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    const payload = {
      toAdminId: handoffTargetAdminId || null,
      toCategoryId: handoffTargetCategoryId || selectedRoom.categoryId,
      note: handoffNote.trim(),
    };
    try {
      const wsAck = await desk.sendWsAction({
        type: 'room:handoff',
        roomId,
        ...payload,
      });
      if (wsAck) {
        if (!wsAck.ok) {
          toast.error(wsAck.error || 'โอนแชตไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        setHandoffOpen(false);
        toast.success('โอนแชตเรียบร้อยแล้ว');
        return;
      }
      const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'โอนแชตไม่สำเร็จ กรุณาลองใหม่');
        return;
      }
      if (!desk.connected) {
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId, { force: true })]);
      }
      setHandoffOpen(false);
      toast.success('โอนแชตเรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถเชื่อมต่อเพื่อโอนแชตได้ กรุณาลองใหม่');
    }
  };

  const extractMentionedAdminIds = (text: string): string[] => {
    const lower = text.toLowerCase();
    const ids: string[] = [];
    for (const adm of desk.admins) {
      const tokens = [adm.displayName, adm.name, adm.username]
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const matched = tokens.some((tok) => {
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:^|\\s)@${escaped}(?=\\s|$|[.,!?:;])`, 'i');
        return re.test(lower);
      });
      if (matched) {
        ids.push(adm.id);
      }
    }
    return ids;
  };

  const handleSendMessage = async (
    contentOverride?: string,
    imageUrlOverride?: string | null,
    attachment?: {
      attachmentUrl: string;
      attachmentName: string;
      attachmentMime: string;
      attachmentSize: number;
    } | null,
    targetOverride?: { roomId: string; customerId: string } | null,
    isInternalOverride?: boolean
  ) => {
    if (sendingRef.current) return;
    const roomId = targetOverride?.roomId ?? selectedRoom?.id;
    const customerId = targetOverride?.customerId ?? selectedRoom?.customerId;
    if (!roomId || !customerId) return;
    const text = (contentOverride ?? currentDraft).trim();
    const resolvedImageUrl = imageUrlOverride !== undefined ? imageUrlOverride : currentPendingImage;
    if (!text && !resolvedImageUrl && !attachment) return;
    const isInternal = isInternalOverride !== undefined ? isInternalOverride : effectiveInternalMode;
    const mentionedAdminIds = isInternal ? extractMentionedAdminIds(text) : [];
    const clientMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const msgPayload = {
      senderType: 'admin' as const,
      senderId: me.id,
      senderName: me.displayName,
      content: text,
      imageUrl: resolvedImageUrl ?? null,
      attachmentUrl: attachment?.attachmentUrl ?? null,
      attachmentName: attachment?.attachmentName ?? null,
      attachmentMime: attachment?.attachmentMime ?? null,
      attachmentSize: attachment?.attachmentSize ?? null,
      isInternal,
      mentionedAdminIds,
      clientMessageId,
    };
    const targetRoomObj = desk.rooms.find((r) => r.id === roomId);
    const isLineOutbound = targetRoomObj?.channelType === 'line' && !isInternal;

    const restoreDraftOnFail = () => {
      if (contentOverride === undefined) {
        if (text) setDraftsByRoom((prev) => ({ ...prev, [roomId]: text }));
        if (resolvedImageUrl) setPendingImageByRoom((prev) => ({ ...prev, [roomId]: resolvedImageUrl }));
      }
    };
    const clearDraftForTarget = () => {
      if (contentOverride === undefined) {
        setDraftsByRoom((prev) => ({ ...prev, [roomId]: '' }));
        setPendingImageByRoom((prev) => ({ ...prev, [roomId]: null }));
        setShowCannedMenu(false);
        setCannedDismissedDraft(null);
      }
    };

    sendingRef.current = true;
    try {
      // Route outbound LINE messages via Stateless Worker REST so Durable Object Hibernation is never blocked by LINE API fetches;
      // route Web Chat & internal notes via WebSocket 20:1 billing with ack confirmation (0 Worker Reqs + 0.05 DO req).
      if (!isLineOutbound) {
        clearDraftForTarget();
        const wsAck = await desk.sendWsAction({
          type: 'message:send',
          roomId,
          customerId,
          ...msgPayload,
        });
        if (wsAck) {
          if (!wsAck.ok) {
            restoreDraftOnFail();
            toast.error(wsAck.error || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่');
          }
          return;
        }
        // WS disconnected/timed out -> fall back to REST below
      } else {
        clearDraftForTarget();
      }
      const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msgPayload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        restoreDraftOnFail();
        toast.error(err.error || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (data?.lineError) {
        toast.error(`ส่งข้อความไปยัง LINE ไม่สำเร็จ: ${data.lineError}`);
      }
      if (!desk.connected) {
        await Promise.all([desk.loadRoomDetail(roomId, { force: true }), desk.refreshRooms()]);
      }
    } catch {
      restoreDraftOnFail();
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถส่งข้อความได้');
    } finally {
      sendingRef.current = false;
    }
  };

  const handleInsertMention = (adm: Admin) => {
    const replaced = currentDraft.replace(/(^|\s)@([^\s@]*)$/, `$1@${adm.displayName} `);
    setMentionDismissedDraft(null);
    setCurrentDraft(replaced);
  };

  const handleUploadFile = async (file: File, targetOverride?: { roomId: string; customerId: string } | null) => {
    const target =
      targetOverride ?? (selectedRoom ? { roomId: selectedRoom.id, customerId: selectedRoom.customerId } : null);
    if (!target) return;
    const capturedInternal = effectiveInternalMode;
    const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
    if (!allowedMimes.has(file.type.toLowerCase())) {
      toast.error('อนุญาตเฉพาะรูปภาพ JPG, PNG, WebP หรือ GIF เท่านั้น');
      return;
    }
    setUploading(true);
    try {
      const targetRoomObj = desk.rooms.find((r) => r.id === target.roomId);
      const isLineImage = targetRoomObj?.channelType === 'line';
      const uploadFile = isLineImage ? await prepareImageForLine(file) : file;
      if (uploadFile.size > 5 * 1024 * 1024) {
        throw new Error('ขนาดรูปภาพเกินกำหนด (สูงสุด 5MB)');
      }
      const fd = new FormData();
      fd.append('file', uploadFile);
      const res = await desk.authFetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'อัปโหลดรูปภาพไม่สำเร็จ');
      await handleSendMessage('', data.url, null, target, capturedInternal);
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดรูปภาพไม่สำเร็จ');
    } finally {
      setUploading(false);
    }
  };

  const handleToggleTag = useCallback(
    async (tagId: string) => {
      if (!selectedRoom?.customer || !canManageTags) return;
      const current = selectedRoom.customer.tags || [];
      const exists = current.some((t) => t.id === tagId);
      const nextIds = exists
        ? current.filter((t) => t.id !== tagId).map((t) => t.id)
        : [...current.map((t) => t.id), tagId];
      await desk.updateCustomerTags(selectedRoom.customer.id, nextIds);
    },
    [selectedRoom, canManageTags, desk.updateCustomerTags]
  );

  // Auto-detect customer name/phone suggestion (non-destructive: always requires admin click)
  const contactSuggestion = useMemo(() => {
    if (!selectedRoom?.customer) return null;
    const suggestion = detectContactSuggestion(messages, selectedRoom.customer);
    if (!suggestion) return null;
    if (dismissedDetectIds[`${selectedRoom.customer.id}:${suggestion.sourceMessageId}`]) return null;
    return suggestion;
  }, [messages, selectedRoom?.customer, dismissedDetectIds]);

  const openContactEditor = useCallback(
    (opts?: {
      title?: string;
      firstName?: string;
      lastName?: string;
      phone?: string;
      notes?: string;
    }) => {
      if (!selectedRoom?.customer) return;
      const cust = selectedRoom.customer;
      setContactEditTitle(opts?.title || 'แก้ไขข้อมูลลูกค้า');
      setContactFirstName(opts?.firstName !== undefined ? opts.firstName : cust.firstName || '');
      setContactLastName(opts?.lastName !== undefined ? opts.lastName : cust.lastName || '');
      setContactPhone(opts?.phone !== undefined ? opts.phone : cust.phone || '');
      setContactNotes(opts?.notes !== undefined ? opts.notes : cust.notes || '');
      setInfoDrawerOpen(false);
      setContactEditOpen(true);
    },
    [selectedRoom?.customer]
  );

  const handleTagBubble = useCallback(
    (mode: 'name' | 'phone' | 'note', msg: ChatMessage) => {
      if (!selectedRoom?.customer) return;
      const cust = selectedRoom.customer;
      if (mode === 'name') {
        const parsed = cleanManualNameSelection(msg.content);
        openContactEditor({
          title: 'บันทึกชื่อ-นามสกุลจากข้อความแชต',
          firstName: parsed.firstName || cust.firstName || '',
          lastName: parsed.lastName || '',
        });
      } else if (mode === 'phone') {
        const extracted = extractPhoneFromText(msg.content) || formatThaiPhone(msg.content);
        openContactEditor({
          title: 'บันทึกเบอร์โทรจากข้อความแชต',
          phone: extracted,
        });
      } else {
        const existing = (cust.notes || '').trim();
        const appended = existing ? `${existing}\n${msg.content.trim()}` : msg.content.trim();
        openContactEditor({
          title: 'เพิ่มข้อความเข้าโน้ตข้อมูลลูกค้า',
          notes: appended.slice(0, 2000),
        });
      }
    },
    [selectedRoom?.customer, openContactEditor]
  );

  const saveCustomerQuickPatch = useCallback(
    async (patch: { firstName?: string; lastName?: string; phone?: string; notes?: string }) => {
      if (!selectedRoom?.customer) return false;
      setSavingContact(true);
      try {
        const res = await desk.authFetch(`/api/customers/${encodeURIComponent(selectedRoom.customer.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data.error || 'บันทึกข้อมูลลูกค้าไม่สำเร็จ');
          return false;
        }
        if (!desk.connected) await desk.refreshRooms();
        toast.success('บันทึกข้อมูลลูกค้าเรียบร้อยแล้ว (อัปเดตในรายชื่อลูกค้าและ Export ทันที)');
        return true;
      } catch {
        toast.error('ไม่สามารถบันทึกข้อมูลลูกค้าได้ กรุณาลองใหม่');
        return false;
      } finally {
        setSavingContact(false);
      }
    },
    [selectedRoom?.customer, desk.authFetch, desk.connected, desk.refreshRooms]
  );

  const handleConfirmContactModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom?.customer) return;
    const isLine = selectedRoom.customer.channelType === 'line';
    if (!contactFirstName.trim()) {
      toast.error('กรุณาระบุชื่อลูกค้า');
      return;
    }
    if (!isLine && !contactPhone.trim()) {
      toast.error('กรุณาระบุเบอร์โทรศัพท์ลูกค้า');
      return;
    }
    const ok = await saveCustomerQuickPatch({
      firstName: contactFirstName.trim(),
      lastName: contactLastName.trim(),
      phone: contactPhone.trim(),
      notes: contactNotes.trim(),
    });
    if (ok) {
      setContactEditOpen(false);
    }
  };

  const handleSendLineContactForm = useCallback(async () => {
    if (!selectedRoom || selectedRoom.channelType !== 'line') return;
    setSendingLineForm(true);
    try {
      const res = await desk.authFetch(`/api/line/rooms/${encodeURIComponent(selectedRoom.id)}/send-form`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ส่งแบบฟอร์มขอชื่อ-เบอร์ไม่สำเร็จ');
        return;
      }
      setInfoDrawerOpen(false);
      toast.success('ส่งการ์ดแบบฟอร์มขอชื่อ-เบอร์ไปยังแชต LINE ลูกค้าแล้ว');
    } catch {
      toast.error('ไม่สามารถส่งแบบฟอร์มได้ กรุณาลองใหม่');
    } finally {
      setSendingLineForm(false);
    }
  }, [selectedRoom, desk.authFetch]);

  const handleRetryLineMessage = useCallback(
    async (messageId: string) => {
      try {
        const res = await desk.authFetch(`/api/line/messages/${encodeURIComponent(messageId)}/retry`, {
          method: 'POST',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data.error || 'ส่งข้อความซ้ำไปยัง LINE ไม่สำเร็จ');
          return;
        }
        toast.success('ส่งข้อความไปยัง LINE เรียบร้อยแล้ว');
      } catch {
        toast.error('ไม่สามารถเชื่อมต่อเพื่อส่งข้อความใหม่ได้');
      }
    },
    [desk.authFetch]
  );

  const hasMultipleLineOAs = desk.lineChannels.length > 1;

  const pinnedSet = useMemo(() => new Set(desk.pinnedRoomIds), [desk.pinnedRoomIds]);
  const mutedSet = useMemo(() => new Set(desk.mutedRoomIds), [desk.mutedRoomIds]);
  const isSelectedPinned = selectedRoom ? pinnedSet.has(selectedRoom.id) : false;
  const isSelectedMuted = selectedRoom ? mutedSet.has(selectedRoom.id) : false;

  return (
    <div
      className={cn(
        'grid h-full min-h-0 bg-card border-border md:border md:rounded-xl overflow-hidden',
        compactMode
          ? 'grid-cols-1 md:grid-cols-[240px_minmax(0,1fr)]'
          : 'grid-cols-1 md:grid-cols-[276px_minmax(0,1fr)] lg:grid-cols-[300px_minmax(0,1fr)] 2xl:grid-cols-[310px_minmax(0,1fr)_296px]'
      )}
    >
      {/* Left Pane: LINE OA Multi-Chat List */}
      <aside
        className={cn(
          'flex-col min-h-0 min-w-0 md:border-r border-border bg-card',
          mobileChatOpen ? 'hidden md:flex' : 'flex'
        )}
      >
        <div className="p-3 border-b border-border space-y-2.5">
          {/* LINE OA Multi-Chat Tabs */}
          <div className={cn('grid gap-0.5 sm:gap-1 p-1 rounded-lg bg-secondary/80', compactMode ? 'grid-cols-2' : 'grid-cols-4')}>
            {[
              { id: 'mine', label: 'ของฉัน', count: counts.mine, alert: counts.mineUnread > 0 },
              { id: 'queued', label: 'รอคิว', fullLabel: 'รอรับแชต', count: counts.queued, alert: counts.queued > 0 },
              { id: 'team', label: 'ทีม', count: counts.team, alert: false },
              { id: 'resolved', label: 'ปิดแล้ว', count: counts.resolved, alert: false },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLineTab(tab.id as LineTab)}
                className={cn(
                  'min-h-[36px] md:min-h-[32px] px-1 py-1 rounded-md text-[11px] lg:text-xs font-medium transition-colors whitespace-nowrap flex items-center justify-center gap-0.5 lg:gap-1 cursor-pointer min-w-0',
                  lineTab === tab.id ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {tab.fullLabel ? (
                  <>
                    <span className="md:hidden lg:inline">{tab.fullLabel}</span>
                    <span className="hidden md:inline lg:hidden">{tab.label}</span>
                  </>
                ) : (
                  <span>{tab.label}</span>
                )}
                <span
                  className={cn(
                    'font-mono tabular-nums text-[10.5px] lg:text-[11px]',
                    tab.alert ? 'text-primary font-semibold' : 'opacity-70'
                  )}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* Search + Tag & Category Filters */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหาชื่อลูกค้า เบอร์ หรือข้อความ..."
                className="h-9 md:h-8 pl-8 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <Select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-9 md:h-8 text-xs px-2"
                aria-label="กรองตามหมวดหมู่"
              >
                <option value="all">ทุกหมวดหมู่</option>
                {desk.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="h-9 md:h-8 text-xs px-2"
                aria-label="กรองตามแท็ก"
              >
                <option value="all">ทุกแท็กสถานะ</option>
                {desk.tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </div>
            {(desk.lineChannels.length > 0 || desk.rooms.some((r) => r.channelType === 'line')) && (
              <Select
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="h-9 md:h-8 text-xs px-2"
                aria-label="กรองตามช่องทางติดต่อ"
              >
                <option value="all">ทุกช่องทาง (Web + LINE OA)</option>
                <option value="web">แชตหน้าเว็บ (Web)</option>
                <option value="line">LINE OA ทั้งหมด</option>
                {desk.lineChannels.map((ch) => (
                  <option key={ch.id} value={`line:${ch.id}`}>
                    LINE · {ch.name}
                    {ch.botBasicId ? ` (${ch.botBasicId})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>

        {/* Chat Room Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/70">
          {filteredRooms.length === 0 ? (
            <div className="flex flex-col items-center justify-center text-center px-6 py-14 text-muted-foreground">
              <MessageSquare className="h-7 w-7 mb-2.5 opacity-40" />
              <p className="text-sm font-medium text-foreground">
                {lineTab === 'mine'
                  ? 'ยังไม่มีห้องแชตที่คุณกำลังดูแล'
                  : lineTab === 'queued'
                    ? 'ไม่มีคิวรอรับแชตในขณะนี้'
                    : 'ไม่มีรายการแชตในแท็บนี้'}
              </p>
              {lineTab === 'mine' && counts.queued > 0 && (
                <Button size="sm" variant="outline" className="mt-3" onClick={() => setLineTab('queued')}>
                  ดูคิวรอรับแชต ({counts.queued})
                </Button>
              )}
            </div>
          ) : (
            filteredRooms.map((room) => (
              <RoomListRow
                key={room.id}
                room={room}
                isSelected={room.id === selectedRoomId}
                isPinned={pinnedSet.has(room.id)}
                isMuted={mutedSet.has(room.id)}
                roomDraft={(draftsByRoom[room.id] || '').trim()}
                slaWarnMs={slaWarnMs}
                slaBreachMs={slaBreachMs}
                showLineOaName={hasMultipleLineOAs}
                onOpenRoom={handleOpenRoom}
              />
            ))
          )}
        </div>
      </aside>

      {/* Center Pane: Active Conversation */}
      <section
        className={cn(
          'flex-col min-h-0 min-w-0 bg-background/50',
          mobileChatOpen ? 'flex' : 'hidden md:flex'
        )}
      >
        {!selectedRoom ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-muted-foreground">
            <MessageSquare className="h-9 w-9 mb-3 opacity-35" />
            <p className="text-sm font-medium text-foreground">เลือกห้องแชทจากด้านซ้ายเพื่อเริ่มดูแลลูกค้า</p>
            <p className="mt-1 text-xs max-w-xs">
              คุณสามารถรับแชตและดูแลลูกค้าได้หลายห้องพร้อมกัน สลับห้องได้โดยไม่เสียข้อความที่พิมพ์ค้างไว้
            </p>
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <header className="border-b border-border bg-card shrink-0">
              {/* Row 1: Primary Customer Identity + Actions */}
              <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2.5">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setMobileChatOpen(false)}
                    className="md:hidden inline-flex h-9 w-9 -ml-1 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer shrink-0"
                    aria-label="กลับไปยังรายการแชท"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  {selectedRoom.customer?.avatarUrl && (
                    <img
                      src={selectedRoom.customer.avatarUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-9 w-9 rounded-full object-cover border border-border shrink-0"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isSelectedPinned && <Pin className="h-3.5 w-3.5 text-primary shrink-0" />}
                      <h2 className="text-sm font-semibold text-foreground truncate">
                        {selectedRoom.customer?.fullName || 'ลูกค้า'}
                      </h2>
                      {/* Web badge inline on all screens; LINE badge + form button inline on sm+ */}
                      {selectedRoom.channelType !== 'line' && (
                        <ChannelBadge
                          channelType={selectedRoom.channelType}
                          lineChannelName={selectedRoom.lineChannelName}
                          lineChannelColor={selectedRoom.lineChannelColor}
                        />
                      )}
                      {selectedRoom.channelType === 'line' && (
                        <div className="hidden sm:inline-flex items-center gap-1.5 shrink-0">
                          <ChannelBadge
                            channelType={selectedRoom.channelType}
                            lineChannelName={selectedRoom.lineChannelName}
                            lineChannelColor={selectedRoom.lineChannelColor}
                          />
                          {selectedRoom.status !== 'resolved' && (() => {
                            const hasCompleteContact = Boolean(
                              selectedRoom.customer?.profileNameVerified && selectedRoom.customer?.phone?.trim()
                            );
                            return (
                              <button
                                type="button"
                                disabled={sendingLineForm}
                                onClick={handleSendLineContactForm}
                                title="ส่งการ์ดแบบฟอร์มให้ลูกค้ากรอกชื่อ-นามสกุลและเบอร์โทรใน LINE"
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap',
                                  hasCompleteContact
                                    ? 'border border-border bg-secondary/70 hover:bg-secondary text-foreground'
                                    : 'border border-[var(--line-border)] bg-[var(--line-tint)] hover:bg-[var(--line-solid)] hover:text-white text-[var(--line-text)]'
                                )}
                              >
                                <FilePlus2 className="h-3 w-3 shrink-0" />
                                <span>
                                  {sendingLineForm
                                    ? 'กำลังส่ง...'
                                    : hasCompleteContact
                                      ? 'ส่งฟอร์มอีกครั้ง'
                                      : 'ส่งฟอร์มขอชื่อ-เบอร์'}
                                </span>
                              </button>
                            );
                          })()}
                        </div>
                      )}
                      {selectedRoom.customer && (selectedRoom.customer.totalRooms ?? 1) > 1 && (
                        <span className="hidden xl:inline text-xs text-primary font-medium whitespace-nowrap shrink-0">
                          · ลูกค้าเดิม ({selectedRoom.customer.totalRooms} ครั้ง)
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11.5px] sm:text-xs text-muted-foreground mt-0.5 min-w-0">
                      <span className="font-mono tabular-nums shrink-0">
                        {selectedRoom.customer?.phone || 'ยังไม่ระบุเบอร์โทร'}
                      </span>
                      <span aria-hidden="true" className="shrink-0">·</span>
                      <span className="truncate">{selectedRoom.category?.name || 'ทั่วไป'}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selectedRoom.status === 'queued' && (
                    <Button size="sm" onClick={handleAccept} className="h-9">
                      <UserCheck className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">รับแชตลูกค้า</span>
                      <span className="sm:hidden">รับแชต</span>
                    </Button>
                  )}
                  {selectedRoom.status === 'active' && (
                    <>
                      {canTransfer && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={openHandoffDialog}
                          className="hidden sm:inline-flex h-9 px-2.5 lg:px-3"
                          title="โอนแชต"
                          aria-label="โอนแชต"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" />
                          <span className="hidden lg:inline">โอนแชต</span>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setResolveConfirmOpen(true)}
                        className="hidden sm:inline-flex h-9 px-2.5 lg:px-3"
                        title="ปิดเคส"
                        aria-label="ปิดเคส"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span className="hidden lg:inline">ปิดเคส</span>
                      </Button>
                    </>
                  )}

                  {/* Per-Admin Per-Room Mute Button (Mobile, Tablet & Desktop) */}
                  <Button
                    size="icon"
                    variant={isSelectedMuted ? 'secondary' : 'outline'}
                    className="h-9 w-9"
                    onClick={() => desk.toggleMuteRoom(selectedRoom.id)}
                    title={
                      isSelectedMuted
                        ? 'เปิดเสียงแจ้งเตือนแชตนี้ (กำลังปิดเสียงเฉพาะบัญชีคุณ)'
                        : 'ปิดเสียงแจ้งเตือนเฉพาะแชตนี้ (มีผลเฉพาะบัญชีคุณ)'
                    }
                    aria-label={isSelectedMuted ? 'เปิดเสียงแจ้งเตือนแชตนี้' : 'ปิดเสียงแจ้งเตือนแชตนี้'}
                  >
                    {isSelectedMuted ? (
                      <BellOff className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <Bell className="h-4 w-4" />
                    )}
                  </Button>

                  {!compactMode && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="hidden 2xl:inline-flex h-9 w-9"
                      onClick={() => desk.togglePinRoom(selectedRoom.id)}
                      title={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชต'}
                      aria-label={isSelectedPinned ? 'ยกเลิกปักหมุดแชต' : 'ปักหมุดแชต'}
                    >
                      <Pin className={cn('h-4 w-4', isSelectedPinned && 'text-primary')} />
                    </Button>
                  )}

                  {/* Mobile/Tablet/CompactMode Customer Info, Tags & Actions Sheet Trigger */}
                  <Button
                    size="icon"
                    variant="outline"
                    className={cn('h-9 w-9', !compactMode && '2xl:hidden')}
                    onClick={() => setInfoDrawerOpen(true)}
                    title="ข้อมูลลูกค้า แท็ก และโอนแชต"
                    aria-label="ข้อมูลลูกค้าและเครื่องมือ"
                  >
                    <Info className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Row 2 (Mobile-only compact LINE OA bar: Channel Badge left, Send Form button right) */}
              {selectedRoom.channelType === 'line' && (
                <div className="sm:hidden flex items-center justify-between gap-2 px-3 py-1.5 border-t border-border/60 bg-secondary/25">
                  <ChannelBadge
                    channelType={selectedRoom.channelType}
                    lineChannelName={selectedRoom.lineChannelName}
                    lineChannelColor={selectedRoom.lineChannelColor}
                  />
                  {selectedRoom.status !== 'resolved' && (() => {
                    const hasCompleteContact = Boolean(
                      selectedRoom.customer?.profileNameVerified && selectedRoom.customer?.phone?.trim()
                    );
                    return (
                      <button
                        type="button"
                        disabled={sendingLineForm}
                        onClick={handleSendLineContactForm}
                        title="ส่งการ์ดแบบฟอร์มให้ลูกค้ากรอกชื่อ-นามสกุลและเบอร์โทรใน LINE"
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0',
                          hasCompleteContact
                            ? 'border border-border bg-card hover:bg-secondary text-foreground'
                            : 'border border-[var(--line-border)] bg-[var(--line-tint)] hover:bg-[var(--line-solid)] hover:text-white text-[var(--line-text)]'
                        )}
                      >
                        <FilePlus2 className="h-3 w-3 shrink-0" />
                        <span>
                          {sendingLineForm
                            ? 'กำลังส่ง...'
                            : hasCompleteContact
                              ? 'ส่งฟอร์มอีกครั้ง'
                              : 'ส่งฟอร์มขอชื่อ-เบอร์'}
                        </span>
                      </button>
                    );
                  })()}
                </div>
              )}
            </header>

            {/* Messages Timeline (Memoized so typing in composer does not re-render messages) */}
            <MessageTimeline
              messages={messages}
              selectedRoomId={selectedRoom.id}
              messagesEndRef={messagesEndRef}
              scrollContainerRef={timelineScrollRef}
              onOpenLightbox={setLightboxUrl}
              onTagBubble={canEditCustomers ? handleTagBubble : undefined}
              onRetryLineMessage={handleRetryLineMessage}
              hasMoreMessages={Boolean(desk.hasMoreMessagesByCustomer[selectedRoom.customerId])}
              loadingOlderMessages={loadingOlderMessages}
              onLoadOlderMessages={handleLoadOlderMessages}
            />

            {/* Auto-Detect Contact Suggestion Banner (Non-destructive: admin confirms before saving) */}
            {canEditCustomers && contactSuggestion && selectedRoom.customer && (
              <div className="px-3.5 py-2 border-t border-emerald-500/25 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 min-w-0">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    พบข้อมูลในแชต:
                    {contactSuggestion.fullName && (
                      <strong className="mx-1">ชื่อ “{contactSuggestion.fullName}”</strong>
                    )}
                    {contactSuggestion.phone && (
                      <strong className="mx-1 font-mono">เบอร์ {contactSuggestion.phone}</strong>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingContact}
                    onClick={async () => {
                      const ok = await saveCustomerQuickPatch({
                        ...(contactSuggestion.firstName !== undefined
                          ? { firstName: contactSuggestion.firstName, lastName: contactSuggestion.lastName || '' }
                          : {}),
                        ...(contactSuggestion.phone ? { phone: contactSuggestion.phone } : {}),
                      });
                      if (ok && selectedRoom.customer) {
                        setDismissedDetectIds((prev) => ({
                          ...prev,
                          [`${selectedRoom.customer!.id}:${contactSuggestion.sourceMessageId}`]: true,
                        }));
                      }
                    }}
                    className="h-7 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    บันทึกเลย
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      openContactEditor({
                        title: 'ตรวจสอบและบันทึกข้อมูลที่ตรวจพบ',
                        ...(contactSuggestion.firstName !== undefined
                          ? { firstName: contactSuggestion.firstName, lastName: contactSuggestion.lastName || '' }
                          : {}),
                        ...(contactSuggestion.phone ? { phone: contactSuggestion.phone } : {}),
                      })
                    }
                    className="h-7 px-2 text-[11px] bg-card"
                  >
                    แก้ไขก่อน
                  </Button>
                  <button
                    type="button"
                    onClick={() =>
                      setDismissedDetectIds((prev) => ({
                        ...prev,
                        [`${selectedRoom.customer!.id}:${contactSuggestion.sourceMessageId}`]: true,
                      }))
                    }
                    className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-secondary cursor-pointer"
                    aria-label="ปิดแถบแนะนำ"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Composer */}
            <div
              className={cn(
                'border-t border-border p-3 sm:p-3.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] relative shrink-0 transition-colors',
                effectiveInternalMode ? 'bg-amber-50/70 dark:bg-amber-950/25' : 'bg-card'
              )}
            >
              {selectedRoom.status !== 'active' && !showInternalOnNonActive ? (
                selectedRoom.status === 'queued' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2.5 py-1">
                    <div className="text-xs text-muted-foreground">
                      ลูกค้ารายนี้รอรับแชต (คิว #{selectedRoom.queuePosition ?? 1}) กดรับแชตเพื่อเริ่มตอบในนาม{' '}
                      <span className="font-medium text-foreground">{me.displayName}</span>
                    </div>
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setShowInternalOnNonActive(true)}
                        className="h-10 sm:h-9 flex-1 sm:flex-initial"
                      >
                        <Lock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                        โน้ตภายใน
                      </Button>
                      <Button size="sm" onClick={handleAccept} className="h-10 sm:h-9 flex-1 sm:flex-initial">
                        <UserCheck className="h-4 w-4" />
                        รับแชตเข้ากล่องของฉัน
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 py-1">
                    <span className="text-xs text-muted-foreground">
                      เคสนี้ปิดการสนทนาแล้ว ประวัติทั้งหมดถูกบันทึกไว้และจะแสดงอัตโนมัติเมื่อลูกค้าติดต่อกลับมาอีกครั้ง
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setShowInternalOnNonActive(true)}
                      className="h-9 shrink-0"
                    >
                      <Lock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      เพิ่มโน้ตภายใน
                    </Button>
                  </div>
                )
              ) : (
                <>
                  {/* Reply vs Internal Note Mode Bar */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    {selectedRoom.status === 'active' ? (
                      <div className="inline-flex items-center rounded-lg bg-secondary/80 p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setComposerMode('reply')}
                          className={cn(
                            'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap',
                            composerMode === 'reply'
                              ? 'bg-card text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground'
                          )}
                        >
                          ตอบลูกค้า
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setComposerMode('internal');
                            setShowCannedMenu(false);
                          }}
                          className={cn(
                            'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap',
                            composerMode === 'internal'
                              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                              : 'text-muted-foreground hover:text-foreground'
                          )}
                        >
                          <Lock className="h-3 w-3" />
                          <span>
                            โน้ตภายใน<span className="hidden sm:inline"> (ลูกค้าไม่เห็น)</span>
                          </span>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300">
                        <Lock className="h-3.5 w-3.5" />
                        <span>โหมดโน้ตภายใน · ลูกค้าจะไม่เห็นข้อความนี้</span>
                      </div>
                    )}

                    {selectedRoom.status !== 'active' && (
                      <button
                        type="button"
                        onClick={() => setShowInternalOnNonActive(false)}
                        className="text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        ปิดโน้ต
                      </button>
                    )}

                    {selectedRoom.channelType === 'line' && !effectiveInternalMode && (
                      <div className="ml-auto">
                        <SmartReplyStatusStrip
                          replyTokenExpiresAt={selectedRoom.lineReplyTokenExpiresAt}
                          replyTokenAvailable={selectedRoom.lineReplyTokenAvailable}
                        />
                      </div>
                    )}
                  </div>

                  {/* @Mention Autocomplete Popover (Internal Note Mode) */}
                  {isMentionPopoverOpen && (
                    <div className="absolute bottom-full left-3 right-3 mb-2 max-h-52 overflow-y-auto rounded-xl border border-amber-300/70 dark:border-amber-700/60 bg-popover shadow-lg divide-y divide-border/70 z-20">
                      <div className="px-3 py-1.5 text-[11px] font-medium text-muted-foreground flex items-center justify-between">
                        <span>แท็กเรียกเพื่อนร่วมทีม (@mention)</span>
                        <span className="text-[10px]">↑↓ เลือก · Enter ยืนยัน</span>
                      </div>
                      {matchingMentionAdmins.map((adm, idx) => (
                        <button
                          key={adm.id}
                          type="button"
                          onMouseEnter={() => setMentionActiveIdx(idx)}
                          onClick={() => handleInsertMention(adm)}
                          className={cn(
                            'w-full text-left px-3 py-2 transition-colors cursor-pointer flex items-center justify-between gap-2 text-xs',
                            idx === mentionActiveIdx ? 'bg-accent text-accent-foreground' : 'hover:bg-secondary/70'
                          )}
                        >
                          <span className="font-medium text-foreground">
                            @{adm.displayName}{' '}
                            <span className="text-muted-foreground font-normal">({adm.name})</span>
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">@{adm.username}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Rich Canned Responses Menu */}
                  {isCannedPopoverOpen && (
                    <div className="absolute bottom-full left-3 right-3 mb-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover shadow-lg divide-y divide-border/70 z-20">
                      <div className="px-3 py-2 text-[11px] font-medium text-muted-foreground flex items-center justify-between gap-2">
                        <span>ข้อความตอบกลับด่วน (↑↓ เลือก · Enter ยืนยัน)</span>
                        <button
                          type="button"
                          onClick={() => setShowCannedMenu(false)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          ปิด
                        </button>
                      </div>
                      {matchingCanned.map((c, idx) => {
                        const previewText = applyCannedVariables(
                          c.content,
                          selectedRoom,
                          me,
                          desk.siteSettings.siteName
                        );
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onMouseEnter={() => setCannedActiveIdx(idx)}
                            onClick={() => {
                              setCurrentDraft(previewText);
                              setCurrentPendingImage(c.imageUrl ?? null);
                              setShowCannedMenu(false);
                            }}
                            className={cn(
                              'w-full text-left px-3 py-2.5 transition-colors cursor-pointer flex items-start gap-2.5',
                              idx === cannedActiveIdx ? 'bg-accent/80' : 'hover:bg-secondary/70'
                            )}
                          >
                            {c.imageUrl && (
                              <img
                                src={c.imageUrl}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="h-9 w-9 rounded-md border border-border object-cover shrink-0 mt-0.5"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 text-xs">
                                <span className="font-mono font-semibold text-primary">{c.shortcut}</span>
                                <span className="font-medium text-foreground truncate">{c.title}</span>
                                {c.imageUrl && (
                                  <span className="text-[10.5px] text-primary shrink-0">· มีรูปแนบ</span>
                                )}
                              </div>
                              <p className="text-xs text-muted-foreground truncate mt-0.5">{previewText}</p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Staged Canned Image Preview */}
                  {currentPendingImage && (
                    <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/50 p-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <img
                          src={currentPendingImage}
                          alt="รูปที่เตรียมส่ง"
                          className="h-10 w-10 rounded-md border border-border object-cover shrink-0"
                        />
                        <span className="text-xs text-muted-foreground truncate">
                          รูปภาพจากข้อความด่วน (จะส่งพร้อมข้อความเมื่อกดส่ง)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCurrentPendingImage(null)}
                        className="h-7 w-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:bg-secondary cursor-pointer shrink-0"
                        aria-label="นำรูปที่เตรียมส่งออก"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Input Bar */}
                  <div
                    className={cn(
                      'rounded-xl border transition-shadow focus-within:ring-2 focus-within:ring-ring/40',
                      effectiveInternalMode
                        ? 'border-amber-400/70 dark:border-amber-700/70 bg-amber-50/40 dark:bg-amber-950/30'
                        : 'border-input bg-[var(--input-bg)]'
                    )}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          handleUploadFile(file);
                          e.target.value = '';
                        }
                      }}
                    />

                      <Textarea
                        value={currentDraft}
                        onChange={(e) => {
                          setMentionDismissedDraft(null);
                          setCannedDismissedDraft(null);
                          setCurrentDraft(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (isMentionPopoverOpen) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setMentionActiveIdx((i) => (i + 1) % matchingMentionAdmins.length);
                              return;
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setMentionActiveIdx((i) => (i - 1 + matchingMentionAdmins.length) % matchingMentionAdmins.length);
                              return;
                            }
                            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                              e.preventDefault();
                              const picked = matchingMentionAdmins[mentionActiveIdx] || matchingMentionAdmins[0];
                              if (picked) handleInsertMention(picked);
                              return;
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setMentionDismissedDraft(currentDraft);
                              return;
                            }
                          }
                          if (isCannedPopoverOpen) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setCannedActiveIdx((i) => (i + 1) % matchingCanned.length);
                              return;
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setCannedActiveIdx((i) => (i - 1 + matchingCanned.length) % matchingCanned.length);
                              return;
                            }
                            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                              e.preventDefault();
                              const picked = matchingCanned[cannedActiveIdx] || matchingCanned[0];
                              if (picked && selectedRoom) {
                                const previewText = applyCannedVariables(
                                  picked.content,
                                  selectedRoom,
                                  me,
                                  desk.siteSettings.siteName
                                );
                                setCurrentDraft(previewText);
                                setCurrentPendingImage(picked.imageUrl ?? null);
                                setShowCannedMenu(false);
                              }
                              return;
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setShowCannedMenu(false);
                              setCannedDismissedDraft(currentDraft);
                              return;
                            }
                          }
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSendMessage();
                          }
                        }}
                        rows={2}
                        placeholder={
                          uploading
                            ? 'กำลังอัปโหลดรูปภาพ...'
                            : effectiveInternalMode
                              ? 'พิมพ์โน้ตภายในถึงทีมงาน... (พิมพ์ @ เพื่อเรียกเพื่อนร่วมทีม)'
                              : `พิมพ์ข้อความตอบในนาม "${me.displayName}"... (พิมพ์ / เพื่อใช้ตอบด่วน)`
                        }
                        className="min-h-[48px] max-h-32 resize-none border-0 bg-transparent px-3 py-2.5 text-sm shadow-none focus-visible:ring-0"
                      />

                      {/* Tier 2: Single-Row Labeled Thai Action Toolbar + Compact Send */}
                      <div className="flex items-center justify-between gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1.5 sm:py-2 border-t border-border/70">
                        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                          <button
                            type="button"
                            disabled={uploading}
                            onClick={() => fileInputRef.current?.click()}
                            title="แนบรูปภาพ JPG, PNG, WebP หรือ GIF (สูงสุด 5MB)"
                            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-border bg-card hover:bg-secondary text-xs font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            <Paperclip className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <span>แนบรูปภาพ</span>
                          </button>

                          {!effectiveInternalMode && (
                            <button
                              type="button"
                              onClick={() => {
                                setCannedDismissedDraft(null);
                                setShowCannedMenu((v) => !v);
                              }}
                              title="เลือกข้อความตอบกลับด่วน หรือพิมพ์ / ในช่องข้อความ"
                              className={cn(
                                'inline-flex items-center gap-1 sm:gap-1.5 h-8 px-2 sm:px-2.5 rounded-lg border text-[11px] sm:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0',
                                showCannedMenu
                                  ? 'border-primary/40 bg-accent text-accent-foreground'
                                  : 'border-border bg-card hover:bg-secondary text-foreground'
                              )}
                            >
                              <Zap className="h-3.5 w-3.5 text-primary shrink-0" />
                              <span>ตอบด่วน</span>
                              <span className="hidden sm:inline font-mono text-[10.5px] text-muted-foreground">(/)</span>
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="hidden lg:inline text-[11px] text-muted-foreground select-none whitespace-nowrap">
                            Enter ส่ง · Shift+Enter ขึ้นบรรทัด
                          </span>
                          <Button
                            type="button"
                            onClick={() => handleSendMessage()}
                            disabled={(!currentDraft.trim() && !currentPendingImage) || uploading}
                            className={cn(
                              'h-8 px-2.5 sm:px-3.5 shrink-0 text-xs gap-1.5',
                              effectiveInternalMode && 'bg-amber-600 hover:bg-amber-700 text-white'
                            )}
                          >
                            {effectiveInternalMode ? (
                              <Lock className="h-3.5 w-3.5" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            {effectiveInternalMode ? (
                              <>
                                <span className="sm:hidden">บันทึก</span>
                                <span className="hidden sm:inline">บันทึกโน้ต</span>
                              </>
                            ) : (
                              <span>ส่ง</span>
                            )}
                          </Button>
                        </div>
                      </div>
                    </div>
                </>
              )}
            </div>
          </>
        )}
      </section>

      {/* Right Pane (Desktop >= 2xl) */}
      {!compactMode && (
        <aside className="hidden 2xl:flex flex-col min-h-0 min-w-0 border-l border-border bg-card overflow-y-auto">
          <CustomerContextPane
            selectedRoom={selectedRoom}
            isSelectedPinned={isSelectedPinned}
            isSelectedMuted={isSelectedMuted}
            compactMode={compactMode}
            canTransfer={canTransfer}
            canManageTags={canManageTags}
            slaWarnMs={slaWarnMs}
            slaBreachMs={slaBreachMs}
            tags={desk.tags}
            pastRooms={pastRooms}
            handoffLogs={handoffLogs}
            onToggleMute={desk.toggleMuteRoom}
            onTogglePin={desk.togglePinRoom}
            onAccept={handleAccept}
            onOpenHandoff={openHandoffDialog}
            onOpenResolve={handleOpenResolveFromContext}
            onToggleTag={handleToggleTag}
            onOpenEditCustomer={canEditCustomers ? () => openContactEditor() : undefined}
            onSendLineContactForm={handleSendLineContactForm}
            sendingLineForm={sendingLineForm}
          />
        </aside>
      )}

      {/* Mobile Bottom Sheet / Tablet Slide-Over Drawer for Customer Context */}
      {infoDrawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end md:items-stretch md:justify-end"
          onClick={() => setInfoDrawerOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="ข้อมูลลูกค้าและเครื่องมือแชท"
            className="w-full md:w-[360px] max-h-[85vh] md:max-h-full bg-card border-t md:border-t-0 md:border-l border-border rounded-t-3xl md:rounded-none flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md:hidden w-10 h-1.5 bg-muted-foreground/30 rounded-full mx-auto mt-3 mb-1" />
            <div className="px-4 py-3 border-b border-border flex items-center justify-between">
              <span className="text-sm font-semibold text-foreground">ข้อมูลลูกค้าและเครื่องมือแชท</span>
              <button
                type="button"
                onClick={() => setInfoDrawerOpen(false)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary cursor-pointer"
                aria-label="ปิดหน้าต่างข้อมูลลูกค้า"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pb-6">
              <CustomerContextPane
                selectedRoom={selectedRoom}
                isSelectedPinned={isSelectedPinned}
                isSelectedMuted={isSelectedMuted}
                compactMode={compactMode}
                canTransfer={canTransfer}
                canManageTags={canManageTags}
                slaWarnMs={slaWarnMs}
                slaBreachMs={slaBreachMs}
                tags={desk.tags}
                pastRooms={pastRooms}
                handoffLogs={handoffLogs}
                onToggleMute={desk.toggleMuteRoom}
                onTogglePin={desk.togglePinRoom}
                onAccept={handleAccept}
                onOpenHandoff={openHandoffDialog}
                onOpenResolve={handleOpenResolveFromContext}
                onToggleTag={handleToggleTag}
                onOpenEditCustomer={canEditCustomers ? () => openContactEditor() : undefined}
                onSendLineContactForm={handleSendLineContactForm}
                sendingLineForm={sendingLineForm}
              />
            </div>
          </div>
        </div>
      )}

      {/* Handoff Dialog */}
      <Dialog
        open={handoffOpen}
        onClose={() => setHandoffOpen(false)}
        title="โอนแชตให้ทีมงาน (Chat Handoff)"
        description="ส่งต่อห้องแชตและประวัติทั้งหมดไปยังแอดมินคนอื่นหรือย้ายไปหมวดหมู่ที่เกี่ยวข้อง"
      >
        <form onSubmit={handleConfirmHandoff} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">เลือกแอดมินปลายทาง</label>
            <Select value={handoffTargetAdminId} onChange={(e) => setHandoffTargetAdminId(e.target.value)} className="h-10">
              <option value="">ส่งกลับเข้าคิวรวมของหมวดหมู่ (ไม่ระบุคน)</option>
              {desk.admins
                .filter((a) => a.id !== me.id)
                .map((adm) => (
                  <option key={adm.id} value={adm.id}>
                    {adm.name} ({adm.displayName}) — {adm.status === 'online' ? 'พร้อมรับแชต' : adm.status === 'busy' ? 'ติดแชต' : 'ออฟไลน์'}
                  </option>
                ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">หมวดหมู่เคส</label>
            <Select value={handoffTargetCategoryId} onChange={(e) => setHandoffTargetCategoryId(e.target.value)} className="h-10">
              {desk.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">หมายเหตุส่งต่อสำหรับทีมงาน (ลูกค้าไม่เห็น)</label>
            <Textarea
              value={handoffNote}
              onChange={(e) => setHandoffNote(e.target.value)}
              placeholder="เช่น ลูกค้าส่งสลิปโอนเงินแล้ว รบกวนช่วยตรวจสอบยอดให้หน่อยครับ"
              rows={3}
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setHandoffOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="submit">
              <ArrowRightLeft className="h-3.5 w-3.5" />
              ยืนยันโอนแชต
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Confirm Resolve Room Dialog */}
      <Dialog
        open={resolveConfirmOpen}
        onClose={() => setResolveConfirmOpen(false)}
        title="ยืนยันปิดเคสการสนทนา"
        description="เมื่อปิดเคสแล้ว ห้องแชตจะย้ายไปอยู่ในแท็บ &quot;ปิดแล้ว&quot; และลูกค้าสามารถกดเริ่มแชตรอบใหม่ได้หากมีคำถามเพิ่มเติม"
      >
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            ต้องการปิดเคสของ <span className="font-semibold">{selectedRoom?.customer?.fullName || 'ลูกค้า'}</span> ใช่หรือไม่?
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" onClick={() => setResolveConfirmOpen(false)}>
              ยกเลิก
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setResolveConfirmOpen(false);
                void handleResolve();
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              ยืนยันปิดเคส
            </Button>
          </div>
        </div>
      </Dialog>

      {/* 1-Click Bubble Tagging & Quick Customer Profile Edit Dialog */}
      <Dialog
        open={contactEditOpen}
        onClose={() => !savingContact && setContactEditOpen(false)}
        title={contactEditTitle}
        description="ตรวจสอบหรือตัดคำเกินก่อนกดยืนยัน ข้อมูลจะอัปเดตเข้าหน้ารายชื่อลูกค้าและไฟล์ Export ทันที"
      >
        <form onSubmit={handleConfirmContactModal} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">ชื่อจริง *</label>
              <Input
                value={contactFirstName}
                onChange={(e) => setContactFirstName(e.target.value)}
                placeholder="เช่น สมชาย"
                maxLength={80}
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">นามสกุล</label>
              <Input
                value={contactLastName}
                onChange={(e) => setContactLastName(e.target.value)}
                placeholder="เช่น ใจดี"
                maxLength={80}
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground">
              เบอร์โทรศัพท์ {selectedRoom?.customer?.channelType === 'line' ? '(ไม่บังคับ)' : '*'}
            </label>
            <Input
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="เช่น 081-234-5678"
              maxLength={40}
              required={selectedRoom?.customer?.channelType !== 'line'}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground">รายละเอียด / โน้ตลูกค้า</label>
            <Textarea
              value={contactNotes}
              onChange={(e) => setContactNotes(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="ที่อยู่จัดส่ง เลขคำสั่งซื้อ หรือบันทึกเพิ่มเติม"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" onClick={() => setContactEditOpen(false)} disabled={savingContact}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={savingContact}>
              {savingContact ? 'กำลังบันทึก...' : 'ยืนยันบันทึกข้อมูล'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 cursor-zoom-out"
          role="dialog"
          aria-modal="true"
          aria-label="ภาพขยาย"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="fixed top-4 right-4 h-10 w-10 rounded-full bg-black/70 text-white hover:bg-black inline-flex items-center justify-center cursor-pointer border border-white/20"
            aria-label="ปิดภาพขยาย"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="ภาพขยาย"
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88dvh] max-w-[92vw] rounded-xl object-contain cursor-default"
          />
        </div>
      )}
    </div>
  );
}
