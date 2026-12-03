import {
  ArrowLeft,
  ArrowRightLeft,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  ImagePlus,
  Info,
  MessageSquare,
  Phone,
  Pin,
  Search,
  Send,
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
  queued: 'รอรับสาย',
  active: 'กำลังดูแล',
  resolved: 'ปิดเคสแล้ว',
};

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
  const [uploading, setUploading] = useState(false);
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

  const me = desk.currentAdmin;
  const canTransfer = canDo(me, 'canTransferChat');
  const canManageTags = canDo(me, 'canManageTags');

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
  const setCurrentDraft = (val: string) => {
    if (!selectedRoomId) return;
    setDraftsByRoom((prev) => ({ ...prev, [selectedRoomId]: val }));
  };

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

  const matchingCanned = useMemo(() => {
    const trimmed = currentDraft.trim();
    const q = trimmed.startsWith('/') ? trimmed.toLowerCase() : '';
    return desk.cannedResponses.filter((c) => {
      if (!q) return true;
      return c.shortcut.toLowerCase().includes(q) || c.title.toLowerCase().includes(q) || c.content.toLowerCase().includes(q);
    });
  }, [desk.cannedResponses, currentDraft]);

  const handleOpenRoom = (room: Room) => {
    onSelectRoom(room.id);
    setMobileChatOpen(true);
    setShowCannedMenu(false);
  };

  const handleAccept = () => {
    if (!selectedRoom) return;
    desk.sendWs({ type: 'room:accept', roomId: selectedRoom.id });
    setLineTab('mine');
    toast.success(`รับสายคุณ ${selectedRoom.customer?.fullName ?? ''} เข้า "แชทของฉัน" แล้ว`);
  };

  const handleResolve = () => {
    if (!selectedRoom) return;
    desk.sendWs({ type: 'room:resolve', roomId: selectedRoom.id });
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

  const handleConfirmHandoff = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom) return;
    desk.sendWs({
      type: 'room:handoff',
      roomId: selectedRoom.id,
      toAdminId: handoffTargetAdminId || null,
      toCategoryId: handoffTargetCategoryId || selectedRoom.categoryId,
      note: handoffNote.trim(),
    });
    setHandoffOpen(false);
    toast.success('โอนสายการสนทนาเรียบร้อยแล้ว');
  };

  const emitTyping = (isTyping: boolean) => {
    if (!selectedRoom) return;
    desk.sendWs({
      type: 'typing:update',
      roomId: selectedRoom.id,
      senderType: 'admin',
      senderName: me.displayName,
      isTyping,
    });
  };

  const handleSendMessage = (contentOverride?: string, imageUrl?: string | null) => {
    if (!selectedRoom) return;
    const text = (contentOverride ?? currentDraft).trim();
    if (!text && !imageUrl) return;
    const clientMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    desk.sendWs({
      type: 'message:send',
      roomId: selectedRoom.id,
      customerId: selectedRoom.customerId,
      senderType: 'admin',
      senderId: me.id,
      senderName: me.displayName,
      content: text,
      imageUrl: imageUrl ?? null,
      clientMessageId,
    });
    if (contentOverride === undefined) {
      setCurrentDraft('');
      setShowCannedMenu(false);
    }
    emitTyping(false);
  };

  const handleUploadImage = async (file: File) => {
    if (!selectedRoom) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'อัปโหลดรูปไม่สำเร็จ');
      handleSendMessage('', data.url);
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดรูปไม่สำเร็จ');
    } finally {
      setUploading(false);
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
              {assignedAdmin ? `${assignedAdmin.displayName || assignedAdmin.name}` : 'รอรับสาย'}
            </dd>
            <dt className="text-muted-foreground">เวลารอรับสาย</dt>
            <dd className="text-right font-mono tabular-nums text-foreground">
              {selectedRoom.acceptedAt
                ? formatDurationSeconds(Math.round((selectedRoom.acceptedAt - selectedRoom.createdAt) / 1000))
                : formatElapsedTimer(selectedRoom.createdAt, nowTs)}
            </dd>
          </dl>

          {/* Mobile/Tablet Quick Actions inside Sheet */}
          <div className="flex flex-wrap gap-2 pt-2 xl:hidden">
            {selectedRoom.status === 'queued' && (
              <Button size="sm" className="flex-1 h-10" onClick={handleAccept}>
                <UserCheck className="h-4 w-4" />
                รับสายลูกค้า
              </Button>
            )}
            {selectedRoom.status === 'active' && (
              <>
                {canTransfer && (
                  <Button size="sm" variant="outline" className="flex-1 h-10" onClick={openHandoffDialog}>
                    <ArrowRightLeft className="h-4 w-4" />
                    โอนสาย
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
          <h3 className="text-xs font-semibold text-muted-foreground">ประวัติการโอนสาย</h3>
          {handoffLogs.length === 0 ? (
            <p className="text-xs text-muted-foreground">ยังไม่มีการโอนสายในห้องนี้</p>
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
              { id: 'queued', label: 'รอรับสาย', count: counts.queued, alert: counts.queued > 0 },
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
        </div>

        {/* Chat Room Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/70">
          {filteredRooms.length === 0 ? (
            <div className="flex flex-col items-center justify-center text-center px-6 py-14 text-muted-foreground">
              <MessageSquare className="h-7 w-7 mb-2.5 opacity-40" />
              <p className="text-sm font-medium text-foreground">
                {lineTab === 'mine'
                  ? 'ยังไม่มีห้องแชทที่คุณกำลังดูแล'
                  : lineTab === 'queued'
                    ? 'ไม่มีคิวรอรับสายในขณะนี้'
                    : 'ไม่มีรายการแชทในแท็บนี้'}
              </p>
              {lineTab === 'mine' && counts.queued > 0 && (
                <Button size="sm" variant="outline" className="mt-3" onClick={() => setLineTab('queued')}>
                  ดูคิวรอรับสาย ({counts.queued})
                </Button>
              )}
            </div>
          ) : (
            filteredRooms.map((room) => {
              const isSelected = room.id === selectedRoomId;
              const isQueued = room.status === 'queued';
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
                    <span className="font-mono tabular-nums text-[11px] text-muted-foreground shrink-0">
                      {isQueued ? formatElapsedTimer(room.createdAt, nowTs) : formatTime(room.lastMessageAt)}
                    </span>
                  </div>

                  {/* Clean unboxed metadata + tag dots */}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0 truncate text-muted-foreground">
                      <span
                        className={cn(
                          'font-medium shrink-0',
                          isQueued
                            ? 'text-amber-600 dark:text-amber-400'
                            : room.status === 'active'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-muted-foreground'
                        )}
                      >
                        {isQueued ? `คิว #${room.queuePosition ?? 1}` : STATUS_LABEL[room.status]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{room.category?.name || 'ทั่วไป'}</span>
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
              คุณสามารถรับสายและดูแลลูกค้าได้หลายห้องพร้อมกัน สลับห้องได้โดยไม่เสียข้อความที่พิมพ์ค้างไว้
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
                    <span className="hidden sm:inline">รับสายลูกค้า</span>
                    <span className="sm:hidden">รับสาย</span>
                  </Button>
                )}
                {selectedRoom.status === 'active' && (
                  <>
                    {canTransfer && (
                      <Button size="sm" variant="outline" onClick={openHandoffDialog} className="hidden sm:inline-flex">
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        โอนสาย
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
                  title="ข้อมูลลูกค้า แท็ก และโอนสาย"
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
            <div className="border-t border-border bg-card p-3 sm:p-3.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] relative shrink-0">
              {selectedRoom.status === 'queued' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                  <div className="text-xs text-muted-foreground">
                    ลูกค้ารายนี้รอรับสาย (คิว #{selectedRoom.queuePosition ?? 1}) กดรับสายเพื่อเริ่มตอบในนาม{' '}
                    <span className="font-medium text-foreground">{me.displayName}</span>
                  </div>
                  <Button size="sm" onClick={handleAccept} className="w-full sm:w-auto h-10 sm:h-9">
                    <UserCheck className="h-4 w-4" />
                    รับสายเข้าแชทของฉัน
                  </Button>
                </div>
              ) : selectedRoom.status === 'resolved' ? (
                <div className="text-center text-xs text-muted-foreground py-1.5">
                  เคสนี้ปิดการสนทนาแล้ว ประวัติทั้งหมดถูกบันทึกไว้และจะแสดงอัตโนมัติเมื่อลูกค้าติดต่อกลับมาอีกครั้ง
                </div>
              ) : (
                <>
                  {(showCannedMenu || currentDraft.startsWith('/')) && matchingCanned.length > 0 && (
                    <div className="absolute bottom-full left-3 right-3 mb-2 max-h-60 overflow-y-auto rounded-xl border border-border bg-popover shadow-lg divide-y divide-border/70 z-20">
                      <div className="px-3 py-2 text-[11px] font-medium text-muted-foreground flex items-center justify-between">
                        <span>ข้อความตอบกลับด่วน (แตะเพื่อแทรก)</span>
                        <button
                          type="button"
                          onClick={() => setShowCannedMenu(false)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          ปิด
                        </button>
                      </div>
                      {matchingCanned.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCurrentDraft(c.content);
                            setShowCannedMenu(false);
                          }}
                          className="w-full text-left px-3 py-2.5 hover:bg-secondary/70 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-primary">{c.shortcut}</span>
                            <span className="font-medium text-foreground">{c.title}</span>
                          </div>
                          <p className="text-xs text-muted-foreground truncate mt-0.5">{c.content}</p>
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-end gap-1.5 sm:gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          handleUploadImage(file);
                          e.target.value = '';
                        }
                      }}
                    />

                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-10 w-10 sm:h-9 sm:w-9 shrink-0"
                      title="แนบรูปภาพ"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImagePlus className="h-4 w-4" />
                    </Button>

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

                    <Textarea
                      value={currentDraft}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCurrentDraft(val);
                        emitTyping(val.trim().length > 0);
                        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                        typingTimerRef.current = setTimeout(() => emitTyping(false), 1800);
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
                          ? 'กำลังอัปโหลดรูป...'
                          : `ตอบในนาม "${me.displayName}"... (พิมพ์ / เพื่อใช้ข้อความด่วน)`
                      }
                      className="min-h-[40px] sm:min-h-[38px] max-h-28 resize-none py-2 text-sm"
                    />

                    <Button
                      type="button"
                      onClick={() => handleSendMessage()}
                      disabled={!currentDraft.trim() || uploading}
                      className="h-10 sm:h-9 px-3.5 sm:px-4 shrink-0"
                    >
                      <Send className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                      <span className="hidden sm:inline">ส่ง</span>
                    </Button>
                  </div>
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
        title="โอนสายการสนทนา (Chat Handoff)"
        description="ส่งต่อห้องแชทและประวัติทั้งหมดไปยังแอดมินคนอื่นหรือย้ายไปหมวดหมู่ที่เกี่ยวข้อง"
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
                    {adm.name} ({adm.displayName}) — {adm.status === 'online' ? 'พร้อมรับสาย' : adm.status === 'busy' ? 'ติดสาย' : 'ออฟไลน์'}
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
              ยืนยันโอนสาย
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
