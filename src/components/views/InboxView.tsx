import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Info,
  Lock,
  MessageSquare,
  Mic,
  Paperclip,
  Phone,
  Pin,
  Search,
  Send,
  Star,
  Tag as TagIcon,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { canDo, type LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { cn, formatDate, formatDateTime, formatDurationSeconds, formatElapsedTimer, formatTime } from '../../lib/utils.ts';
import type { Admin, Room, RoomStatus } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Select, Textarea } from '../ui/input.tsx';

interface InboxViewProps {
  desk: LiveDeskState;
  selectedRoomId: string | null;
  onSelectRoom: (roomId: string | null) => void;
  compactMode?: boolean;
  onMobileChatOpenChange?: (open: boolean) => void;
}

type LineTab = 'mine' | 'queued' | 'team' | 'resolved';

const STATUS_LABEL: Record<RoomStatus, string> = {
  queued: 'รอรับแชต',
  active: 'กำลังดูแล',
  resolved: 'ปิดเคสแล้ว',
};

function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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
  onMobileChatOpenChange,
}: InboxViewProps) {
  const [lineTab, setLineTab] = useState<LineTab>('mine');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [draftsByRoom, setDraftsByRoom] = useState<Record<string, string>>({});
  const [pendingImageByRoom, setPendingImageByRoom] = useState<Record<string, string | null>>({});
  const [composerMode, setComposerMode] = useState<'reply' | 'internal'>('reply');
  const [showInternalOnNonActive, setShowInternalOnNonActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [showCannedMenu, setShowCannedMenu] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffTargetAdminId, setHandoffTargetAdminId] = useState<string>('');
  const [handoffTargetCategoryId, setHandoffTargetCategoryId] = useState<string>('');
  const [handoffNote, setHandoffNote] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [infoDrawerOpen, setInfoDrawerOpen] = useState(false);
  const [pastRooms, setPastRooms] = useState<
    Array<{ id: string; categoryName: string; status: string; createdAt: number; resolvedAt: number | null }>
  >([]);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelRecordingRef = useRef(false);

  const me = desk.currentAdmin;
  const canTransfer = canDo(me, 'canTransferChat');
  const canManageTags = canDo(me, 'canManageTags');
  const slaWarnMs = Math.max(1, desk.siteSettings.slaWarningMinutes || 3) * 60_000;
  const slaBreachMs = Math.max(1, desk.siteSettings.slaBreachMinutes || 5) * 60_000;

  useEffect(() => {
    onMobileChatOpenChange?.(mobileChatOpen);
    return () => onMobileChatOpenChange?.(false);
  }, [mobileChatOpen, onMobileChatOpenChange]);

  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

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
      if (categoryFilter !== 'all' && r.categoryId !== categoryFilter) return false;
      if (tagFilter !== 'all' && !r.customer?.tags?.some((t) => t.id === tagFilter)) return false;
      if (!q) return true;
      const name = r.customer?.fullName.toLowerCase() ?? '';
      const phone = r.customer?.phone.toLowerCase() ?? '';
      const preview = r.lastMessagePreview.toLowerCase();
      return name.includes(q) || phone.includes(q) || preview.includes(q);
    });

    // Float pinned rooms to top, then order by latest message / FIFO queue
    return [...list].sort((a, b) => {
      const aPin = desk.pinnedRoomIds.includes(a.id) ? 1 : 0;
      const bPin = desk.pinnedRoomIds.includes(b.id) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      if (lineTab === 'queued') return a.createdAt - b.createdAt;
      return b.lastMessageAt - a.lastMessageAt;
    });
  }, [desk.rooms, desk.pinnedRoomIds, lineTab, me.id, categoryFilter, tagFilter, searchQuery]);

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

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      try {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedRoomId) return;
    let cancelled = false;
    desk.loadRoomDetail(selectedRoomId).then((detail) => {
      if (!cancelled && detail) setPastRooms(detail.pastRooms || []);
    });
    desk.sendWs({ type: 'room:mark_read', roomId: selectedRoomId });
    return () => {
      cancelled = true;
    };
  }, [selectedRoomId, desk.loadRoomDetail, desk.sendWs]);

  const messages = useMemo(() => {
    if (!selectedRoom) return [];
    return desk.messagesByCustomer[selectedRoom.customerId] || [];
  }, [desk.messagesByCustomer, selectedRoom]);

  const handoffLogs = useMemo(() => {
    if (!selectedRoom) return [];
    return desk.handoffLogsByRoom[selectedRoom.id] || [];
  }, [desk.handoffLogsByRoom, selectedRoom]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedRoomId]);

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

  const handleOpenRoom = (room: Room) => {
    onSelectRoom(room.id);
    setMobileChatOpen(true);
    setShowCannedMenu(false);
  };

  const handleAccept = async () => {
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    const customerName = selectedRoom.customer?.fullName ?? '';
    const sent = desk.sendWs({ type: 'room:accept', roomId });
    if (!sent) {
      try {
        const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/accept`, { method: 'POST' });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          toast.error(err.error || 'รับแชตไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId)]);
      } catch {
        toast.error('ไม่สามารถเชื่อมต่อเพื่อรับแชตได้ กรุณาลองใหม่');
        return;
      }
    }
    setLineTab('mine');
    toast.success(`รับแชตคุณ ${customerName} เข้า "แชตของฉัน" แล้ว`);
  };

  const handleResolve = async () => {
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    const sent = desk.sendWs({ type: 'room:resolve', roomId });
    if (!sent) {
      try {
        const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/resolve`, { method: 'POST' });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          toast.error(err.error || 'ปิดเคสไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId)]);
      } catch {
        toast.error('ไม่สามารถเชื่อมต่อเพื่อปิดเคสได้ กรุณาลองใหม่');
        return;
      }
    }
    setInfoDrawerOpen(false);
    toast.success('ปิดเคสการสนทนาเรียบร้อยแล้ว');
  };

  const openHandoffDialog = () => {
    if (!selectedRoom) return;
    setHandoffTargetCategoryId(selectedRoom.categoryId);
    const otherAdmin = desk.admins.find((a) => a.id !== me.id);
    setHandoffTargetAdminId(otherAdmin?.id ?? '');
    setHandoffNote('');
    setInfoDrawerOpen(false);
    setHandoffOpen(true);
  };

  const handleConfirmHandoff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom) return;
    const roomId = selectedRoom.id;
    const payload = {
      toAdminId: handoffTargetAdminId || null,
      toCategoryId: handoffTargetCategoryId || selectedRoom.categoryId,
      note: handoffNote.trim(),
    };
    const sent = desk.sendWs({
      type: 'room:handoff',
      roomId,
      ...payload,
    });
    if (!sent) {
      try {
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
        await Promise.all([desk.refreshRooms(), desk.loadRoomDetail(roomId)]);
      } catch {
        toast.error('ไม่สามารถเชื่อมต่อเพื่อโอนแชตได้ กรุณาลองใหม่');
        return;
      }
    }
    setHandoffOpen(false);
    toast.success('โอนแชตเรียบร้อยแล้ว');
  };

  const emitTyping = (isTyping: boolean) => {
    if (!selectedRoom || effectiveInternalMode) return;
    desk.sendWs({
      type: 'typing:update',
      roomId: selectedRoom.id,
      senderType: 'admin',
      senderName: me.displayName,
      isTyping,
    });
  };

  const extractMentionedAdminIds = (text: string): string[] => {
    const lower = text.toLowerCase();
    const ids: string[] = [];
    for (const adm of desk.admins) {
      const tokens = [adm.displayName, adm.name, adm.username]
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      if (tokens.some((tok) => lower.includes(`@${tok}`))) {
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
    } | null
  ) => {
    if (!selectedRoom) return;
    const text = (contentOverride ?? currentDraft).trim();
    const resolvedImageUrl = imageUrlOverride !== undefined ? imageUrlOverride : currentPendingImage;
    if (!text && !resolvedImageUrl && !attachment) return;
    const isInternal = effectiveInternalMode;
    const mentionedAdminIds = isInternal ? extractMentionedAdminIds(text) : [];
    const clientMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const roomId = selectedRoom.id;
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
    const sent = desk.sendWs({
      type: 'message:send',
      roomId,
      customerId: selectedRoom.customerId,
      ...msgPayload,
    });
    if (!sent) {
      try {
        const res = await desk.authFetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msgPayload),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          toast.error(err.error || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่');
          return;
        }
        await Promise.all([desk.loadRoomDetail(roomId), desk.refreshRooms()]);
      } catch {
        toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถส่งข้อความได้');
        return;
      }
    }
    if (contentOverride === undefined) {
      setCurrentDraft('');
      setCurrentPendingImage(null);
      setShowCannedMenu(false);
    }
    emitTyping(false);
  };

  const handleInsertMention = (adm: Admin) => {
    const replaced = currentDraft.replace(/(^|\s)@([^\s@]*)$/, `$1@${adm.displayName} `);
    setCurrentDraft(replaced);
  };

  const handleUploadFile = async (file: File) => {
    if (!selectedRoom) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'อัปโหลดไฟล์ไม่สำเร็จ');
      if (data.isImage) {
        await handleSendMessage('', data.url, null);
      } else {
        await handleSendMessage('', null, {
          attachmentUrl: data.url,
          attachmentName: data.originalName || file.name,
          attachmentMime: data.mimeType || file.type || 'application/octet-stream',
          attachmentSize: data.size || file.size,
        });
      }
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดไฟล์ไม่สำเร็จ');
    } finally {
      setUploading(false);
    }
  };

  const cleanupRecording = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    try {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
    setIsRecording(false);
    setRecordingSeconds(0);
  };

  const startVoiceRecording = async () => {
    if (!selectedRoom || isRecording || uploading) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('เบราว์เซอร์นี้ไม่รองรับการอัดข้อความเสียง');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordingChunksRef.current = [];
      cancelRecordingRef.current = false;

      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) recordingChunksRef.current.push(evt.data);
      };

      recorder.onstop = async () => {
        const wasCancelled = cancelRecordingRef.current;
        const mimeType = recorder.mimeType || chosenMime || 'audio/webm';
        const baseMime = mimeType.split(';')[0];
        const blob = new Blob(recordingChunksRef.current, { type: baseMime });
        cleanupRecording();
        if (wasCancelled || blob.size < 200) return;

        const ext = baseMime.includes('mp4') ? 'm4a' : baseMime.includes('ogg') ? 'ogg' : 'webm';
        const file = new File([blob], `voice-note-${Date.now()}.${ext}`, { type: baseMime });
        await handleUploadFile(file);
      };

      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch {
      cleanupRecording();
      toast.error('ไม่สามารถเข้าถึงไมโครโฟนได้ กรุณาอนุญาตสิทธิ์ไมโครโฟนในเบราว์เซอร์');
    }
  };

  const stopVoiceRecording = (cancel: boolean) => {
    cancelRecordingRef.current = cancel;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      cleanupRecording();
    }
  };

  const handleToggleTag = async (tagId: string) => {
    if (!selectedRoom?.customer || !canManageTags) return;
    const current = selectedRoom.customer.tags || [];
    const exists = current.some((t) => t.id === tagId);
    const nextIds = exists ? current.filter((t) => t.id !== tagId).map((t) => t.id) : [...current.map((t) => t.id), tagId];
    await desk.updateCustomerTags(selectedRoom.customer.id, nextIds);
  };

  const isSelectedPinned = selectedRoom ? desk.pinnedRoomIds.includes(selectedRoom.id) : false;
  const isSelectedMuted = selectedRoom ? desk.mutedRoomIds.includes(selectedRoom.id) : false;

  const renderCustomerContextContent = () => {
    if (!selectedRoom) {
      return <div className="p-5 text-xs text-muted-foreground">ยังไม่ได้เลือกห้องแชท</div>;
    }
    const assignedAdmin = selectedRoom.assignedAdmin as Admin | null | undefined;
    return (
      <div className="divide-y divide-border">
        {/* Customer Profile */}
        <div className="p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs font-semibold text-muted-foreground">ข้อมูลลูกค้า</h3>
              <p className="text-sm font-semibold text-foreground mt-1 truncate">{selectedRoom.customer?.fullName}</p>
              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums">
                <Phone className="h-3.5 w-3.5 shrink-0" />
                <span>{selectedRoom.customer?.phone}</span>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="sm"
                variant={isSelectedMuted ? 'secondary' : 'outline'}
                onClick={() => desk.toggleMuteRoom(selectedRoom.id)}
                className="h-8 px-2 text-xs"
                title="ปิด/เปิดเสียงแจ้งเตือนเฉพาะห้องนี้ (แยกเฉพาะบัญชีคุณ)"
              >
                {isSelectedMuted ? (
                  <>
                    <BellOff className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>ปิดเสียงอยู่</span>
                  </>
                ) : (
                  <>
                    <Bell className="h-3.5 w-3.5" />
                    <span>ปิดเสียง</span>
                  </>
                )}
              </Button>
              {canManageTags && (
                <Button
                  size="icon"
                  variant={isSelectedPinned ? 'secondary' : 'outline'}
                  onClick={() => desk.togglePinRoom(selectedRoom.id)}
                  className="h-8 w-8"
                  title={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชท'}
                  aria-label={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชท'}
                >
                  <Pin className={cn('h-3.5 w-3.5', isSelectedPinned && 'text-primary')} />
                </Button>
              )}
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-y-2 text-xs pt-1">
            <dt className="text-muted-foreground">ประวัติติดต่อ</dt>
            <dd className="text-right font-mono tabular-nums text-foreground font-medium">
              {selectedRoom.customer?.totalRooms ?? 1} รอบ
            </dd>
            <dt className="text-muted-foreground">หมวดหมู่เคส</dt>
            <dd className="text-right text-foreground font-medium truncate">{selectedRoom.category?.name}</dd>
            <dt className="text-muted-foreground">ผู้ดูแล</dt>
            <dd className="text-right text-foreground truncate">
              {assignedAdmin ? `${assignedAdmin.displayName || assignedAdmin.name}` : 'รอรับแชต'}
            </dd>
            <dt className="text-muted-foreground">เวลารอรับแชต</dt>
            <dd className="text-right font-mono tabular-nums text-foreground">
              {selectedRoom.acceptedAt ? (
                formatDurationSeconds(Math.round((selectedRoom.acceptedAt - selectedRoom.createdAt) / 1000))
              ) : (
                <span
                  className={cn(
                    nowTs - selectedRoom.createdAt >= slaBreachMs
                      ? 'text-red-600 dark:text-red-400 font-semibold'
                      : nowTs - selectedRoom.createdAt >= slaWarnMs
                        ? 'text-amber-600 dark:text-amber-400 font-semibold'
                        : ''
                  )}
                >
                  {formatElapsedTimer(selectedRoom.createdAt, nowTs)}
                  {selectedRoom.status === 'queued' && nowTs - selectedRoom.createdAt >= slaBreachMs
                    ? ' (รอนานเกินกำหนด)'
                    : selectedRoom.status === 'queued' && nowTs - selectedRoom.createdAt >= slaWarnMs
                      ? ' (ใกล้ครบเวลารอ)'
                      : ''}
                </span>
              )}
            </dd>
          </dl>

          {/* Post-Resolution CSAT Rating Summary */}
          {selectedRoom.csatRating != null && (
            <div className="rounded-lg border border-border bg-secondary/40 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">ผลประเมินความพึงพอใจ</span>
                <span className="font-mono tabular-nums text-xs font-semibold text-amber-600 dark:text-amber-400">
                  {selectedRoom.csatRating}.0 / 5
                </span>
              </div>
              <div className="flex items-center gap-0.5" aria-label={`คะแนน ${selectedRoom.csatRating} จาก 5 ดาว`}>
                {[1, 2, 3, 4, 5].map((star) => (
                  <Star
                    key={star}
                    className={cn(
                      'h-3.5 w-3.5',
                      star <= (selectedRoom.csatRating || 0)
                        ? 'fill-amber-400 text-amber-500'
                        : 'text-muted-foreground/30'
                    )}
                  />
                ))}
              </div>
              {selectedRoom.csatComment && (
                <p className="text-xs text-muted-foreground leading-relaxed">“{selectedRoom.csatComment}”</p>
              )}
              {selectedRoom.csatAt && (
                <div className="text-[10.5px] text-muted-foreground font-mono tabular-nums">
                  {formatDateTime(selectedRoom.csatAt)}
                </div>
              )}
            </div>
          )}

          {/* Mobile/Tablet Quick Actions inside Sheet */}
          <div className="flex flex-wrap gap-2 pt-2 xl:hidden">
            {selectedRoom.status === 'queued' && (
              <Button size="sm" className="flex-1 h-10" onClick={handleAccept}>
                <UserCheck className="h-4 w-4" />
                รับแชตลูกค้า
              </Button>
            )}
            {selectedRoom.status === 'active' && (
              <>
                {canTransfer && (
                  <Button size="sm" variant="outline" className="flex-1 h-10" onClick={openHandoffDialog}>
                    <ArrowRightLeft className="h-4 w-4" />
                    โอนแชต
                  </Button>
                )}
                <Button size="sm" variant="secondary" className="flex-1 h-10" onClick={handleResolve}>
                  <CheckCircle2 className="h-4 w-4" />
                  ปิดเคส
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Customer Tags */}
        <div className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
              <TagIcon className="h-3.5 w-3.5" />
              <span>แท็กสถานะลูกค้า</span>
            </h3>
            {!canManageTags && <span className="text-[11px] text-muted-foreground">ดูอย่างเดียว</span>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {desk.tags.map((tag) => {
              const active = selectedRoom.customer?.tags?.some((t) => t.id === tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  disabled={!canManageTags}
                  onClick={() => handleToggleTag(tag.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border transition-colors',
                    canManageTags ? 'cursor-pointer' : 'cursor-default opacity-80',
                    active
                      ? 'bg-accent border-primary/40 text-foreground font-medium'
                      : 'bg-background border-border text-muted-foreground hover:text-foreground'
                  )}
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tag.color }} />
                  <span>{tag.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Customer Past Sessions */}
        <div className="p-4 space-y-2.5">
          <h3 className="text-xs font-semibold text-muted-foreground">ประวัติรอบการสนทนา</h3>
          {pastRooms.length === 0 ? (
            <p className="text-xs text-muted-foreground">ยังไม่มีรอบก่อนหน้า</p>
          ) : (
            <ul className="space-y-2">
              {pastRooms.map((pr) => (
                <li key={pr.id} className="text-xs flex flex-col gap-0.5 py-1.5 border-b border-border/50 last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground truncate">{pr.categoryName}</span>
                    <span className="text-[11px] text-muted-foreground shrink-0">
                      {STATUS_LABEL[pr.status as RoomStatus] || pr.status}
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground font-mono tabular-nums">
                    {formatDateTime(pr.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Handoff Logs */}
        <div className="p-4 space-y-2.5">
          <h3 className="text-xs font-semibold text-muted-foreground">ประวัติการโอนแชต</h3>
          {handoffLogs.length === 0 ? (
            <p className="text-xs text-muted-foreground">ยังไม่มีการโอนแชตในห้องนี้</p>
          ) : (
            <ul className="space-y-2.5">
              {handoffLogs.map((log) => (
                <li key={log.id} className="text-xs space-y-0.5 border-b border-border/50 pb-2 last:border-0">
                  <div className="font-medium text-foreground">
                    {log.fromAdminName || 'ระบบ'} → {log.toAdminName || `คิว ${log.toCategoryName}`}
                  </div>
                  {log.note && <p className="text-muted-foreground">{log.note}</p>}
                  <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono tabular-nums">
                    <Clock className="h-3 w-3" />
                    <span>{formatDateTime(log.createdAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={cn(
        'grid h-full min-h-0 bg-card border-border md:border md:rounded-xl overflow-hidden',
        compactMode
          ? 'grid-cols-1 md:grid-cols-[260px_1fr]'
          : 'grid-cols-1 md:grid-cols-[310px_1fr] xl:grid-cols-[320px_1fr_296px]'
      )}
    >
      {/* Left Pane: LINE OA Multi-Chat List */}
      <aside
        className={cn(
          'flex-col min-h-0 md:border-r border-border bg-card',
          mobileChatOpen ? 'hidden md:flex' : 'flex'
        )}
      >
        <div className="p-3 border-b border-border space-y-2.5">
          {/* LINE OA Multi-Chat Tabs */}
          <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-secondary/80">
            {[
              { id: 'mine', label: 'ของฉัน', count: counts.mine, alert: counts.mineUnread > 0 },
              { id: 'queued', label: 'รอรับแชต', count: counts.queued, alert: counts.queued > 0 },
              { id: 'team', label: 'ทีม', count: counts.team, alert: false },
              { id: 'resolved', label: 'ปิดแล้ว', count: counts.resolved, alert: false },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLineTab(tab.id as LineTab)}
                className={cn(
                  'min-h-[36px] md:min-h-[32px] px-1.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap flex items-center justify-center gap-1 cursor-pointer',
                  lineTab === tab.id ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    'font-mono tabular-nums text-[11px]',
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
          </div>
          {/* Wait-Time Alert Strip */}
          {desk.slaBreachedRoomIds.length > 0 && (
            <div className="rounded-lg border border-red-300/70 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 px-2.5 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 text-red-700 dark:text-red-300 font-medium min-w-0">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  ลูกค้ารอนานเกินกำหนด <span className="font-mono tabular-nums font-bold">{desk.slaBreachedRoomIds.length}</span> ห้อง
                </span>
              </div>
              {lineTab !== 'queued' && (
                <button
                  type="button"
                  onClick={() => setLineTab('queued')}
                  className="text-[11px] font-semibold text-red-700 dark:text-red-300 underline shrink-0 cursor-pointer"
                >
                  ดูคิว
                </button>
              )}
            </div>
          )}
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
            filteredRooms.map((room) => {
              const isSelected = room.id === selectedRoomId;
              const isQueued = room.status === 'queued';
              const waitMs = isQueued ? Math.max(0, nowTs - room.createdAt) : 0;
              const isSlaBreach = isQueued && waitMs >= slaBreachMs;
              const isSlaWarn = isQueued && !isSlaBreach && waitMs >= slaWarnMs;
              const isPinned = desk.pinnedRoomIds.includes(room.id);
              const isMuted = desk.mutedRoomIds.includes(room.id);
              const roomDraft = (draftsByRoom[room.id] || '').trim();
              const custTags = room.customer?.tags || [];
              return (
                <button
                  key={room.id}
                  type="button"
                  onClick={() => handleOpenRoom(room)}
                  className={cn(
                    'w-full text-left px-4 py-3.5 md:px-3.5 md:py-3 min-h-[72px] transition-colors duration-150 cursor-pointer flex flex-col gap-1',
                    isSelected ? 'bg-accent/70' : 'hover:bg-secondary/50 active:bg-accent/40'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isPinned && <Pin className="h-3 w-3 text-primary shrink-0" />}
                      <span className="text-sm font-semibold text-foreground truncate">
                        {room.customer?.fullName || 'ลูกค้าไม่ระบุชื่อ'}
                      </span>
                      {isMuted && (
                        <BellOff
                          className="h-3 w-3 text-muted-foreground shrink-0"
                          aria-label="ปิดเสียงแจ้งเตือนห้องนี้แล้ว"
                        />
                      )}
                    </div>
                    <span
                      className={cn(
                        'font-mono tabular-nums text-[11px] shrink-0',
                        isSlaBreach
                          ? 'text-red-600 dark:text-red-400 font-semibold'
                          : isSlaWarn
                            ? 'text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-muted-foreground'
                      )}
                    >
                      {isQueued ? formatElapsedTimer(room.createdAt, nowTs) : formatTime(room.lastMessageAt)}
                    </span>
                  </div>

                  {/* Clean unboxed metadata + SLA text + tag dots */}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0 truncate text-muted-foreground">
                      <span
                        className={cn(
                          'font-medium shrink-0',
                          isSlaBreach
                            ? 'text-red-600 dark:text-red-400'
                            : isQueued
                              ? 'text-amber-600 dark:text-amber-400'
                              : room.status === 'active'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-muted-foreground'
                        )}
                      >
                        {isQueued
                          ? isSlaBreach
                            ? `คิว #${room.queuePosition ?? 1} · รอนานเกินกำหนด`
                            : isSlaWarn
                              ? `คิว #${room.queuePosition ?? 1} · ใกล้ครบเวลารอ`
                              : `คิว #${room.queuePosition ?? 1}`
                          : STATUS_LABEL[room.status]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{room.category?.name || 'ทั่วไป'}</span>
                      {room.csatRating != null && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-mono tabular-nums shrink-0">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                            <span>{room.csatRating}</span>
                          </span>
                        </>
                      )}
                      {custTags.slice(0, 2).map((t) => (
                        <React.Fragment key={t.id}>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 shrink-0 text-foreground">
                            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
                            <span>{t.name}</span>
                          </span>
                        </React.Fragment>
                      ))}
                    </div>
                    {room.unreadByAdmin > 0 && (
                      <span className="font-mono tabular-nums text-xs font-bold text-primary shrink-0">
                        +{room.unreadByAdmin}
                      </span>
                    )}
                  </div>

                  {/* Per-Room Draft Preview OR Last Message */}
                  <p className="text-xs truncate">
                    {roomDraft ? (
                      <>
                        <span className="font-medium text-amber-600 dark:text-amber-400">ร่าง: </span>
                        <span className="text-muted-foreground">{roomDraft}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">{room.lastMessagePreview || 'เริ่มการสนทนาใหม่'}</span>
                    )}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Center Pane: Active Conversation */}
      <section
        className={cn(
          'flex-col min-h-0 bg-background/50',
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
            <header className="flex items-center justify-between gap-2 px-3 sm:px-5 py-3 border-b border-border bg-card shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileChatOpen(false)}
                  className="md:hidden inline-flex h-11 w-11 -ml-1.5 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer shrink-0"
                  aria-label="กลับไปยังรายการแชท"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {isSelectedPinned && <Pin className="h-3.5 w-3.5 text-primary shrink-0" />}
                    <h2 className="text-sm font-semibold text-foreground truncate">
                      {selectedRoom.customer?.fullName || 'ลูกค้า'}
                    </h2>
                    {selectedRoom.customer && (selectedRoom.customer.totalRooms ?? 1) > 1 && (
                      <span className="hidden sm:inline text-xs text-primary font-medium whitespace-nowrap">
                        · ลูกค้าเดิม ({selectedRoom.customer.totalRooms} ครั้ง)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5 truncate">
                    <span className="font-mono tabular-nums">{selectedRoom.customer?.phone}</span>
                    <span aria-hidden="true">·</span>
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
                      <Button size="sm" variant="outline" onClick={openHandoffDialog} className="hidden sm:inline-flex">
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        โอนแชต
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" onClick={handleResolve} className="hidden sm:inline-flex">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      ปิดเคส
                    </Button>
                  </>
                )}

                {/* Per-Admin Per-Room Mute Button (Mobile, Tablet & Desktop) */}
                <Button
                  size="icon"
                  variant={isSelectedMuted ? 'secondary' : 'outline'}
                  className="h-10 w-10 sm:h-9 sm:w-9"
                  onClick={() => desk.toggleMuteRoom(selectedRoom.id)}
                  title={
                    isSelectedMuted
                      ? 'เปิดเสียงแจ้งเตือนแชทนี้ (กำลังปิดเสียงเฉพาะบัญชีคุณ)'
                      : 'ปิดเสียงแจ้งเตือนเฉพาะแชทนี้ (มีผลเฉพาะบัญชีคุณ)'
                  }
                  aria-label={isSelectedMuted ? 'เปิดเสียงแจ้งเตือนแชทนี้' : 'ปิดเสียงแจ้งเตือนแชทนี้'}
                >
                  {isSelectedMuted ? (
                    <BellOff className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <Bell className="h-4 w-4" />
                  )}
                </Button>

                {canManageTags && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="hidden xl:inline-flex h-9 w-9"
                    onClick={() => desk.togglePinRoom(selectedRoom.id)}
                    title={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชท'}
                  >
                    <Pin className={cn('h-4 w-4', isSelectedPinned && 'text-primary')} />
                  </Button>
                )}

                {/* Mobile/Tablet Customer Info, Tags & Actions Sheet Trigger */}
                <Button
                  size="icon"
                  variant="outline"
                  className="xl:hidden h-10 w-10 sm:h-9 sm:w-9"
                  onClick={() => setInfoDrawerOpen(true)}
                  title="ข้อมูลลูกค้า แท็ก และโอนแชต"
                  aria-label="ข้อมูลลูกค้าและเครื่องมือ"
                >
                  <Info className="h-4 w-4" />
                </Button>
              </div>
            </header>

            {/* Messages Timeline */}
            <div className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-3">
              {messages.map((m, idx) => {
                const prevRoomId = idx > 0 ? messages[idx - 1].roomId : null;
                const showDivider = m.roomId !== prevRoomId;
                const isPastRoom = m.roomId !== selectedRoom.id;

                return (
                  <React.Fragment key={m.id}>
                    {showDivider && (
                      <div className="flex items-center gap-3 py-2 text-[11px] text-muted-foreground">
                        <div className="h-px flex-1 bg-border" />
                        <span className="whitespace-nowrap">
                          {isPastRoom ? 'ประวัติก่อนหน้า · ' : 'รอบแชทปัจจุบัน · '}
                          {formatDate(m.roomCreatedAt || m.createdAt)} · {m.roomCategoryName || 'สนทนา'}
                        </span>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                    )}

                    {m.senderType === 'system' ? (
                      <div className="text-center text-xs text-muted-foreground py-1">
                        {m.content} · <span className="font-mono tabular-nums">{formatTime(m.createdAt)}</span>
                      </div>
                    ) : m.isInternal ? (
                      /* Admin-only Internal Whisper Note */
                      <div className="ml-auto max-w-[88%] sm:max-w-[80%] flex flex-col items-end gap-1">
                        <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400 px-0.5 font-medium">
                          <Lock className="h-3 w-3 shrink-0" />
                          <span>โน้ตภายใน · ลูกค้าไม่เห็น</span>
                          <span aria-hidden="true">·</span>
                          <span>{m.senderName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatTime(m.createdAt)}</span>
                        </div>
                        <div className="rounded-xl rounded-br-sm border border-amber-300/80 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-sm leading-relaxed text-foreground whitespace-pre-wrap break-words space-y-2">
                          {m.content && <div>{m.content}</div>}
                          {m.imageUrl && (
                            <img
                              src={m.imageUrl}
                              alt="รูปภาพในโน้ตภายใน"
                              referrerPolicy="no-referrer"
                              onClick={() => setLightboxUrl(m.imageUrl)}
                              className="max-w-[220px] max-h-[220px] rounded-lg border border-amber-300/60 object-cover cursor-zoom-in"
                            />
                          )}
                          {m.attachmentUrl && (
                            m.attachmentMime?.startsWith('audio/') ? (
                              <audio controls src={m.attachmentUrl} className="w-60 max-w-full h-9" />
                            ) : m.attachmentMime?.startsWith('video/') ? (
                              <video controls src={m.attachmentUrl} className="max-w-[240px] max-h-[200px] rounded-lg border border-border bg-black" />
                            ) : (
                              <a
                                href={m.attachmentUrl}
                                target="_blank"
                                rel="noreferrer"
                                download={m.attachmentName || undefined}
                                className="inline-flex items-center gap-2 rounded-lg border border-amber-300/70 dark:border-amber-700/60 bg-background/80 px-3 py-2 text-xs hover:bg-background transition-colors"
                              >
                                <FileText className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                <span className="truncate max-w-[180px] font-medium">{m.attachmentName || 'ไฟล์แนบ'}</span>
                                {m.attachmentSize ? (
                                  <span className="text-[11px] text-muted-foreground font-mono tabular-nums shrink-0">
                                    {formatFileSize(m.attachmentSize)}
                                  </span>
                                ) : null}
                                <Download className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                              </a>
                            )
                          )}
                        </div>
                      </div>
                    ) : (
                      <div
                        className={cn(
                          'flex flex-col max-w-[85%] sm:max-w-[78%] gap-1',
                          m.senderType === 'admin' ? 'ml-auto items-end' : 'mr-auto items-start'
                        )}
                      >
                        <div className="text-[11px] text-muted-foreground px-0.5">
                          <span>{m.senderName}</span>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatTime(m.createdAt)}</span>
                        </div>
                        {m.content && (
                          <div
                            className={cn(
                              'rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words',
                              m.senderType === 'admin'
                                ? 'bg-primary text-primary-foreground rounded-br-sm'
                                : 'bg-card border border-border text-foreground rounded-bl-sm'
                            )}
                          >
                            {m.content}
                          </div>
                        )}
                        {m.imageUrl && (
                          <img
                            src={m.imageUrl}
                            alt="รูปภาพประกอบการสนทนา"
                            referrerPolicy="no-referrer"
                            onClick={() => setLightboxUrl(m.imageUrl)}
                            className="mt-1 max-w-[240px] max-h-[240px] rounded-xl border border-border object-cover cursor-zoom-in"
                          />
                        )}
                        {m.attachmentUrl && (
                          m.attachmentMime?.startsWith('audio/') ? (
                            <div className="mt-1 rounded-xl border border-border bg-card px-2.5 py-1.5">
                              <audio controls src={m.attachmentUrl} className="w-60 max-w-full h-9" />
                            </div>
                          ) : m.attachmentMime?.startsWith('video/') ? (
                            <video
                              controls
                              src={m.attachmentUrl}
                              className="mt-1 max-w-[260px] max-h-[220px] rounded-xl border border-border bg-black"
                            />
                          ) : (
                            <a
                              href={m.attachmentUrl}
                              target="_blank"
                              rel="noreferrer"
                              download={m.attachmentName || undefined}
                              className="mt-1 inline-flex items-center gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground hover:bg-secondary/60 transition-colors max-w-full"
                            >
                              <FileText className="h-4 w-4 text-primary shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium truncate max-w-[190px]">{m.attachmentName || 'ไฟล์แนบ'}</div>
                                {m.attachmentSize ? (
                                  <div className="text-[11px] text-muted-foreground font-mono tabular-nums">
                                    {formatFileSize(m.attachmentSize)}
                                  </div>
                                ) : null}
                              </div>
                              <Download className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            </a>
                          )
                        )}
                      </div>
                    )}
                  </React.Fragment>
                );
              })}

              {desk.typingByRoom[selectedRoom.id] && (
                <div className="text-xs text-muted-foreground italic">{desk.typingByRoom[selectedRoom.id]}</div>
              )}
              <div ref={messagesEndRef} />
            </div>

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
                          <span>โน้ตภายใน (ลูกค้าไม่เห็น)</span>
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
                  </div>

                  {/* @Mention Autocomplete Popover (Internal Note Mode) */}
                  {effectiveInternalMode && matchingMentionAdmins.length > 0 && (
                    <div className="absolute bottom-full left-3 right-3 mb-2 max-h-52 overflow-y-auto rounded-xl border border-amber-300/70 dark:border-amber-700/60 bg-popover shadow-lg divide-y divide-border/70 z-20">
                      <div className="px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                        แท็กเรียกเพื่อนร่วมทีม (@mention)
                      </div>
                      {matchingMentionAdmins.map((adm) => (
                        <button
                          key={adm.id}
                          type="button"
                          onClick={() => handleInsertMention(adm)}
                          className="w-full text-left px-3 py-2 hover:bg-secondary/70 transition-colors cursor-pointer flex items-center justify-between gap-2 text-xs"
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
                  {!effectiveInternalMode && (showCannedMenu || currentDraft.startsWith('/')) && matchingCanned.length > 0 && (
                    <div className="absolute bottom-full left-3 right-3 mb-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover shadow-lg divide-y divide-border/70 z-20">
                      <div className="px-3 py-2 text-[11px] font-medium text-muted-foreground flex items-center justify-between">
                        <span>ข้อความตอบกลับด่วน (แทนค่าตัวแปรลูกค้าอัตโนมัติ)</span>
                        <button
                          type="button"
                          onClick={() => setShowCannedMenu(false)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          ปิด
                        </button>
                      </div>
                      {matchingCanned.map((c) => {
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
                            onClick={() => {
                              setCurrentDraft(previewText);
                              setCurrentPendingImage(c.imageUrl ?? null);
                              setShowCannedMenu(false);
                            }}
                            className="w-full text-left px-3 py-2.5 hover:bg-secondary/70 transition-colors cursor-pointer flex items-start gap-2.5"
                          >
                            {c.imageUrl && (
                              <img
                                src={c.imageUrl}
                                alt=""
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

                  {/* Voice Recording Strip OR Input Bar */}
                  {isRecording ? (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-red-300/80 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 px-3 py-2">
                      <div className="flex items-center gap-2 text-xs font-medium text-red-700 dark:text-red-300">
                        <span className="h-2.5 w-2.5 rounded-full bg-red-600 animate-pulse" />
                        <span>กำลังอัดข้อความเสียง</span>
                        <span className="font-mono tabular-nums font-semibold">
                          {String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                          {String(recordingSeconds % 60).padStart(2, '0')}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => stopVoiceRecording(true)}
                          className="h-8 text-xs"
                        >
                          <X className="h-3.5 w-3.5" />
                          ยกเลิก
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => stopVoiceRecording(false)}
                          className="h-8 text-xs"
                        >
                          <Send className="h-3.5 w-3.5" />
                          ส่งเสียง
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-end gap-1.5 sm:gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.zip,audio/*,video/mp4,video/webm"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            handleUploadFile(file);
                            e.target.value = '';
                          }
                        }}
                      />

                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-10 w-10 sm:h-9 sm:w-9 shrink-0"
                        title="แนบรูปภาพ เอกสาร PDF/Word/Excel หรือวิดีโอ (สูงสุด 10MB)"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Paperclip className="h-4 w-4" />
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-10 w-10 sm:h-9 sm:w-9 shrink-0"
                        title="อัดข้อความเสียง (Voice Note)"
                        disabled={uploading}
                        onClick={startVoiceRecording}
                      >
                        <Mic className="h-4 w-4" />
                      </Button>

                      {!effectiveInternalMode && (
                        <Button
                          type="button"
                          variant={showCannedMenu ? 'secondary' : 'outline'}
                          size="icon"
                          className="h-10 w-10 sm:h-9 sm:w-9 shrink-0"
                          title="ข้อความตอบกลับด่วน"
                          onClick={() => setShowCannedMenu((v) => !v)}
                        >
                          <Zap className="h-4 w-4" />
                        </Button>
                      )}

                      <Textarea
                        value={currentDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCurrentDraft(val);
                          if (!effectiveInternalMode) {
                            emitTyping(val.trim().length > 0);
                            if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                            typingTimerRef.current = setTimeout(() => emitTyping(false), 1800);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSendMessage();
                          }
                        }}
                        rows={1}
                        placeholder={
                          uploading
                            ? 'กำลังอัปโหลดไฟล์...'
                            : effectiveInternalMode
                              ? 'พิมพ์โน้ตภายในถึงทีมงาน... (พิมพ์ @ เพื่อเรียกเพื่อนร่วมทีม)'
                              : `ตอบในนาม "${me.displayName}"... (พิมพ์ / เพื่อใช้ข้อความด่วน)`
                        }
                        className="min-h-[40px] sm:min-h-[38px] max-h-28 resize-none py-2 text-sm"
                      />

                      <Button
                        type="button"
                        onClick={() => handleSendMessage()}
                        disabled={(!currentDraft.trim() && !currentPendingImage) || uploading}
                        className="h-10 sm:h-9 px-3.5 sm:px-4 shrink-0"
                      >
                        {effectiveInternalMode ? (
                          <Lock className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                        ) : (
                          <Send className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                        )}
                        <span className="hidden sm:inline">{effectiveInternalMode ? 'บันทึกโน้ต' : 'ส่ง'}</span>
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </section>

      {/* Right Pane (Desktop >= xl) */}
      {!compactMode && (
        <aside className="hidden xl:flex flex-col min-h-0 border-l border-border bg-card overflow-y-auto">
          {renderCustomerContextContent()}
        </aside>
      )}

      {/* Mobile Bottom Sheet / Tablet Slide-Over Drawer for Customer Context */}
      {infoDrawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end md:items-stretch md:justify-end"
          onClick={() => setInfoDrawerOpen(false)}
        >
          <div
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
            <div className="flex-1 overflow-y-auto pb-6">{renderCustomerContextContent()}</div>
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

      {/* Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 cursor-zoom-out"
          onClick={() => setLightboxUrl(null)}
        >
          <img
            src={lightboxUrl}
            alt="ภาพขยาย"
            referrerPolicy="no-referrer"
            className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
