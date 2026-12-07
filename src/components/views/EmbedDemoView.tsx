import {
  Check,
  ChevronRight,
  Clock,
  Code2,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HelpCircle,
  Maximize2,
  MessageSquare,
  Moon,
  Paperclip,
  RotateCcw,
  Send,
  Star,
  Sun,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { getContrastForeground, normalizeHexColor } from '../../lib/branding.ts';
import { cn, formatDate, formatTime } from '../../lib/utils.ts';
import {
  DEFAULT_SITE_SETTINGS,
  isWithinBusinessHours,
  type ChatMessage,
  type Customer,
  type FaqItem,
  type Room,
  type WsServerEvent,
} from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Input, Select, Textarea } from '../ui/input.tsx';
import { InboxView } from './InboxView.tsx';

function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface EmbedDemoViewProps {
  desk: LiveDeskState;
  appTheme: 'light' | 'dark';
  selectedRoomId: string | null;
  onSelectRoom: (roomId: string | null) => void;
}

interface LocalFaqTimelineItem {
  id: string;
  roomId: string;
  senderType: 'customer' | 'admin';
  senderName: string;
  content: string;
  imageUrls: string[];
  createdAt: number;
  isLocalFaq: true;
}

function loadLocalFaqHistory(roomId: string): LocalFaqTimelineItem[] {
  try {
    const raw = sessionStorage.getItem(`edgedesk_local_faq_${roomId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalFaqHistory(roomId: string, items: LocalFaqTimelineItem[]): void {
  try {
    sessionStorage.setItem(`edgedesk_local_faq_${roomId}`, JSON.stringify(items));
  } catch {
    // ignore storage quota
  }
}

function LiveCustomerChatTester({
  desk,
  widgetTheme,
  widgetTitle,
  onToggleWidgetTheme,
}: {
  desk: LiveDeskState;
  widgetTheme: 'light' | 'dark';
  widgetTitle: string;
  onToggleWidgetTheme: () => void;
}) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [categoryId, setCategoryId] = useState(desk.categories[0]?.id || 'cat_general');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [isReturning, setIsReturning] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [localFaqItems, setLocalFaqItems] = useState<LocalFaqTimelineItem[]>([]);
  const [faqDrawerOpen, setFaqDrawerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [uploading, setUploading] = useState(false);
  const [typingText, setTypingText] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [csatHover, setCsatHover] = useState<number>(0);
  const [csatSelected, setCsatSelected] = useState<number>(0);
  const [csatComment, setCsatComment] = useState('');
  const [csatSubmitting, setCsatSubmitting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeFaqs = useMemo(() => desk.faqs.filter((f) => f.isActive), [desk.faqs]);
  const isOutsideHours = useMemo(
    () => !isWithinBusinessHours(desk.siteSettings.businessHours),
    [desk.siteSettings.businessHours]
  );

  useEffect(() => {
    if (room?.id) {
      setLocalFaqItems(loadLocalFaqHistory(room.id));
    } else {
      setLocalFaqItems([]);
      setFaqDrawerOpen(false);
    }
  }, [room?.id]);

  useEffect(() => {
    if (desk.categories.length > 0 && !desk.categories.some((c) => c.id === categoryId)) {
      setCategoryId(desk.categories[0].id);
    }
  }, [desk.categories, categoryId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, localFaqItems.length, room?.id]);

  // Connect live Customer WebSocket whenever room & customer are active
  useEffect(() => {
    if (!room?.id || !customer?.id) return;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'customer:subscribe',
            roomId: room.id,
            customerId: customer.id,
          })
        );
      };

      ws.onmessage = (evt) => {
        try {
          const event = JSON.parse(evt.data) as WsServerEvent;
          if (event.type === 'init:customer') {
            setRoom(event.room);
            setMessages(Array.isArray(event.messages) ? event.messages : []);
          } else if (event.type === 'room:updated') {
            if (event.room.id === room.id) setRoom(event.room);
          } else if (event.type === 'room:csat_submitted') {
            if (event.room.id === room.id) setRoom(event.room);
          } else if (event.type === 'message:created') {
            if (event.message.customerId === customer.id && !event.message.isInternal) {
              setMessages((prev) =>
                prev.some((m) => m.id === event.message.id) ? prev : [...prev, event.message]
              );
              if (event.room.id === room.id) setRoom(event.room);
            }
          } else if (event.type === 'room:handoff_notice') {
            if (event.roomId === room.id) {
              setRoom(event.room);
              setMessages((prev) =>
                prev.some((m) => m.id === event.systemMessage.id) ? prev : [...prev, event.systemMessage]
              );
            }
          } else if (event.type === 'typing:state') {
            if (event.roomId === room.id && event.senderType === 'admin') {
              setTypingText(event.isTyping ? `${event.senderName} กำลังพิมพ์...` : '');
            }
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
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
      wsRef.current = null;
    };
  }, [room?.id, customer?.id]);

  const startSession = async (
    fn: string,
    ln: string,
    ph: string,
    catId: string,
    forceNewRoom = false
  ) => {
    setSubmitting(true);
    setErrorText('');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch('/api/widget/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: fn.trim(),
          lastName: ln.trim(),
          phone: ph.trim(),
          categoryId: catId || desk.categories[0]?.id || 'cat_general',
          forceNewRoom,
        }),
        signal: controller.signal,
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        // non-JSON
      }
      if (!res.ok) {
        throw new Error(data?.error || `ไม่สามารถเริ่มแชทได้ (รหัส ${res.status})`);
      }
      if (!data?.room || !data?.customer) {
        throw new Error('ข้อมูลห้องแชทไม่สมบูรณ์ กรุณาลองใหม่');
      }
      setCustomer(data.customer);
      setIsReturning(Boolean(data.isReturning));
      setRoom(data.room);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setTypingText('');
    } catch (err: any) {
      setErrorText(
        err?.name === 'AbortError'
          ? 'การเชื่อมต่อหมดเวลา กรุณากดเริ่มการสนทนาอีกครั้ง'
          : err?.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่'
      );
    } finally {
      clearTimeout(timeout);
      setSubmitting(false);
    }
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!firstName.trim() || !lastName.trim() || !phone.trim()) {
      setErrorText('กรุณากรอกชื่อ นามสกุล และเบอร์โทรศัพท์ให้ครบถ้วน');
      return;
    }
    startSession(firstName, lastName, phone, categoryId, false);
  };

  const handleSendMessage = async (
    contentOverride?: string,
    imageUrl?: string | null,
    attachment?: {
      attachmentUrl: string;
      attachmentName: string;
      attachmentMime: string;
      attachmentSize: number;
    } | null
  ) => {
    if (!room || !customer) return;
    const text = (contentOverride ?? draft).trim();
    if (!text && !imageUrl && !attachment) return;
    const clientMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (contentOverride === undefined) {
      setDraft('');
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'message:send',
          roomId: room.id,
          customerId: customer.id,
          senderType: 'customer',
          senderId: customer.id,
          senderName: customer.fullName,
          content: text,
          imageUrl: imageUrl ?? null,
          attachmentUrl: attachment?.attachmentUrl ?? null,
          attachmentName: attachment?.attachmentName ?? null,
          attachmentMime: attachment?.attachmentMime ?? null,
          attachmentSize: attachment?.attachmentSize ?? null,
          clientMessageId,
        })
      );
      wsRef.current.send(
        JSON.stringify({
          type: 'typing:update',
          roomId: room.id,
          senderType: 'customer',
          senderName: customer.fullName,
          isTyping: false,
        })
      );
    } else {
      const res = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderType: 'customer',
          senderId: customer.id,
          senderName: customer.fullName,
          content: text,
          imageUrl: imageUrl ?? null,
          attachmentUrl: attachment?.attachmentUrl ?? null,
          attachmentName: attachment?.attachmentName ?? null,
          attachmentMime: attachment?.attachmentMime ?? null,
          attachmentSize: attachment?.attachmentSize ?? null,
          clientMessageId,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.message) {
          setMessages((prev) =>
            prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]
          );
        }
      }
    }
  };

  const handleUploadFile = async (file: File) => {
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

  const handleSubmitCsat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room || !customer || csatSelected < 1 || csatSubmitting) return;
    setCsatSubmitting(true);
    try {
      const res = await fetch(`/api/widget/rooms/${encodeURIComponent(room.id)}/csat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: customer.id,
          rating: csatSelected,
          comment: csatComment.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ส่งคะแนนประเมินไม่สำเร็จ');
        return;
      }
      if (data.room) {
        setRoom(data.room);
      } else {
        setRoom((prev) =>
          prev
            ? { ...prev, csatRating: csatSelected, csatComment: csatComment.trim() }
            : prev
        );
      }
      toast.success('ขอบคุณสำหรับการประเมินความพึงพอใจครับ');
    } catch {
      toast.error('ส่งคะแนนประเมินไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setCsatSubmitting(false);
    }
  };

  const handleSelectFaq = (faq: FaqItem) => {
    if (!room) return;
    const now = Date.now();
    const uid = Math.random().toString(36).slice(2, 7);
    const brandName = desk.siteSettings.siteName || 'ZZChat';
    const nextEntries: LocalFaqTimelineItem[] = [
      {
        id: `local_faq_q_${now}_${uid}`,
        roomId: room.id,
        senderType: 'customer',
        senderName: 'คุณ',
        content: faq.question,
        imageUrls: [],
        createdAt: now,
        isLocalFaq: true,
      },
      {
        id: `local_faq_a_${now + 1}_${uid}`,
        roomId: room.id,
        senderType: 'admin',
        senderName: `${brandName} · ตอบกลับอัตโนมัติ`,
        content: faq.answer,
        imageUrls: faq.imageUrls || [],
        createdAt: now + 1,
        isLocalFaq: true,
      },
    ];
    setLocalFaqItems((prev) => {
      const updated = [...prev, ...nextEntries];
      saveLocalFaqHistory(room.id, updated);
      return updated;
    });
    setFaqDrawerOpen(false);
  };

  const resetSession = () => {
    wsRef.current?.close();
    wsRef.current = null;
    setRoom(null);
    setCustomer(null);
    setMessages([]);
    setLocalFaqItems([]);
    setFaqDrawerOpen(false);
    setIsReturning(false);
    setTypingText('');
    setErrorText('');
    setDraft('');
    setCsatSelected(0);
    setCsatHover(0);
    setCsatComment('');
  };

  type MergedEntry =
    | { kind: 'server'; msg: ChatMessage }
    | { kind: 'local'; item: LocalFaqTimelineItem };

  const mergedTimeline = useMemo<MergedEntry[]>(() => {
    const combined: MergedEntry[] = [
      ...messages.map((msg) => ({ kind: 'server' as const, msg })),
      ...localFaqItems.map((item) => ({ kind: 'local' as const, item })),
    ];
    combined.sort((a, b) => {
      const ta = a.kind === 'server' ? a.msg.createdAt : a.item.createdAt;
      const tb = b.kind === 'server' ? b.msg.createdAt : b.item.createdAt;
      return ta - tb;
    });
    return combined;
  }, [messages, localFaqItems]);

  const faqAnchorIndex = useMemo(() => {
    if (!room) return -1;
    let lastWelcomeIdx = -1;
    let firstSystemIdx = -1;
    let firstRoomIdx = -1;
    mergedTimeline.forEach((entry, idx) => {
      if (entry.kind !== 'server' || entry.msg.roomId !== room.id) return;
      if (firstRoomIdx === -1) firstRoomIdx = idx;
      if (entry.msg.id.startsWith('msg_welcome_')) lastWelcomeIdx = idx;
      if (firstSystemIdx === -1 && entry.msg.senderType === 'system') firstSystemIdx = idx;
    });
    if (lastWelcomeIdx !== -1) return lastWelcomeIdx;
    if (firstSystemIdx !== -1) return firstSystemIdx;
    return firstRoomIdx;
  }, [mergedTimeline, room]);

  const primaryHex = normalizeHexColor(desk.siteSettings.primaryColor, DEFAULT_SITE_SETTINGS.primaryColor);
  const primaryFg = getContrastForeground(primaryHex);
  const isDark = widgetTheme === 'dark';

  const statusSub = !room
    ? 'ทีมซัพพอร์ตพร้อมดูแลแบบ Real-time'
    : room.status === 'queued'
      ? `กำลังรอเจ้าหน้าที่รับแชต · คิวที่ #${room.queuePosition ?? 1}`
      : room.status === 'active'
        ? room.assignedAdmin
          ? `ดูแลโดย ${room.assignedAdmin.displayName || ('name' in room.assignedAdmin ? room.assignedAdmin.name : 'เจ้าหน้าที่')}`
          : 'กำลังสนทนากับเจ้าหน้าที่'
        : 'การสนทนาสิ้นสุดแล้ว';

  return (
    <div
      className={cn(
        'relative flex flex-col h-full min-h-0 rounded-xl border overflow-hidden transition-colors',
        isDark ? 'bg-[#111622] border-[#1f2937] text-[#f8fafc]' : 'bg-white border-slate-200 text-slate-900'
      )}
    >
      {/* Widget Header */}
      <div
        className={cn(
          'px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0',
          isDark ? 'bg-[#111622] border-[#1f2937]' : 'bg-white border-slate-200'
        )}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {desk.siteSettings.logoUrl && (
            <img
              src={desk.siteSettings.logoUrl}
              alt={desk.siteSettings.siteName}
              className="h-7 w-7 rounded-lg object-cover border border-black/10 shrink-0"
            />
          )}
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{widgetTitle}</div>
            <div className={cn('text-xs truncate', isDark ? 'text-slate-400' : 'text-slate-500')}>
              {statusSub}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {room && (
            <button
              type="button"
              onClick={resetSession}
              title="เปลี่ยนผู้ใช้งาน / กรอกฟอร์มใหม่"
              className={cn(
                'h-8 w-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer',
                isDark ? 'text-slate-400 hover:bg-slate-800 hover:text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
              )}
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleWidgetTheme}
            title={isDark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด'}
            className={cn(
              'h-8 w-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer',
              isDark ? 'text-slate-400 hover:bg-slate-800 hover:text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
            )}
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Body */}
      {!room ? (
        <div
          className={cn(
            'flex-1 overflow-y-auto p-4 sm:p-5',
            isDark ? 'bg-[#0b0f17]' : 'bg-slate-50/70'
          )}
        >
          <form onSubmit={handleSubmitForm} className="max-w-md mx-auto space-y-3.5">
            {isOutsideHours && (
              <div
                className={cn(
                  'rounded-lg border px-3 py-2.5 text-xs flex items-start gap-2',
                  isDark
                    ? 'bg-amber-950/40 border-amber-800/60 text-amber-200'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                )}
              >
                <Clock className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span>ขณะนี้อยู่นอกเวลาทำการ คุณสามารถฝากข้อความและเบอร์ติดต่อกลับไว้ได้ทันที</span>
              </div>
            )}

            <p className={cn('text-xs leading-relaxed', isDark ? 'text-slate-400' : 'text-slate-600')}>
              กรอกข้อมูลด้านล่างเพื่อเริ่มแชทกับเจ้าหน้าที่ หากเคยติดต่อมาก่อนระบบจะโหลดประวัติแชทเดิมให้อัตโนมัติ
            </p>

            {errorText && (
              <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs text-red-500 font-medium">
                {errorText}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-xs font-medium">ชื่อ *</label>
                <Input
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  required
                  placeholder="เช่น สมชาย"
                  className={cn(
                    'h-10 text-sm',
                    isDark ? 'bg-[#111622] border-[#1f2937] text-white placeholder:text-slate-500' : 'bg-white border-slate-200 text-slate-900'
                  )}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">นามสกุล *</label>
                <Input
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  required
                  placeholder="เช่น ใจดี"
                  className={cn(
                    'h-10 text-sm',
                    isDark ? 'bg-[#111622] border-[#1f2937] text-white placeholder:text-slate-500' : 'bg-white border-slate-200 text-slate-900'
                  )}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">เบอร์โทรศัพท์ *</label>
              <Input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                placeholder="เช่น 081-234-5678"
                className={cn(
                  'h-10 text-sm',
                  isDark ? 'bg-[#111622] border-[#1f2937] text-white placeholder:text-slate-500' : 'bg-white border-slate-200 text-slate-900'
                )}
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">หมวดหมู่ที่ต้องการติดต่อ *</label>
              <Select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className={cn(
                  'h-10 text-sm',
                  isDark ? 'bg-[#111622] border-[#1f2937] text-white' : 'bg-white border-slate-200 text-slate-900'
                )}
              >
                {(desk.categories.length > 0
                  ? desk.categories
                  : [{ id: 'cat_general', name: 'สอบถามทั่วไป' }]
                ).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 rounded-xl text-sm font-semibold transition-opacity disabled:opacity-60 cursor-pointer"
              style={{ backgroundColor: primaryHex, color: primaryFg }}
            >
              {submitting ? 'กำลังเชื่อมต่อห้องแชท...' : 'เริ่มการสนทนา'}
            </button>

            <div
              className={cn(
                'pt-3 border-t flex flex-wrap items-center justify-between gap-2 text-xs',
                isDark ? 'border-[#1f2937] text-slate-400' : 'border-slate-200 text-slate-500'
              )}
            >
              <span>ทดสอบเร็ว:</span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setFirstName('สมชาย');
                    setLastName('ใจดี');
                    setPhone('081-234-5678');
                    setErrorText('');
                  }}
                  className={cn(
                    'px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors',
                    isDark ? 'border-[#1f2937] hover:bg-slate-800 text-slate-200' : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                  )}
                >
                  ลูกค้าเดิม (สมชาย)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const rand = String(Math.floor(1000 + Math.random() * 9000));
                    setFirstName('ลูกค้าใหม่');
                    setLastName(`#${rand}`);
                    setPhone(`089-000-${rand}`);
                    setErrorText('');
                  }}
                  className={cn(
                    'px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors',
                    isDark ? 'border-[#1f2937] hover:bg-slate-800 text-slate-200' : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                  )}
                >
                  สุ่มลูกค้าใหม่ (ดูข้อความต้อนรับ)
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : (
        <>
          {/* Status Bar */}
          <div
            className={cn(
              'px-4 py-2 border-b text-xs flex items-center justify-between gap-2 shrink-0',
              isDark ? 'bg-[#0b0f17] border-[#1f2937] text-slate-400' : 'bg-slate-50 border-slate-200 text-slate-600'
            )}
          >
            <span className="truncate">
              {customer?.fullName} · {room.category?.name || 'ทั่วไป'}
              {isReturning ? ' · เชื่อมประวัติเดิมแล้ว' : ''}
            </span>
            {room.status === 'queued' && (
              <span className="font-mono tabular-nums font-semibold shrink-0" style={{ color: primaryHex }}>
                คิว #{room.queuePosition ?? 1}
              </span>
            )}
          </div>

          {isOutsideHours && (
            <div
              className={cn(
                'px-4 py-2 border-b text-[11.5px] flex items-center gap-1.5 shrink-0',
                isDark
                  ? 'bg-amber-950/35 border-amber-800/50 text-amber-200'
                  : 'bg-amber-50 border-amber-200/80 text-amber-900'
              )}
            >
              <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="truncate">อยู่นอกเวลาทำการ · ฝากข้อความไว้ได้ทันที ทีมงานจะรีบติดต่อกลับ</span>
            </div>
          )}

          {/* Messages */}
          <div
            className={cn(
              'flex-1 overflow-y-auto px-4 py-3.5 space-y-2.5',
              isDark ? 'bg-[#0b0f17]' : 'bg-slate-50/70'
            )}
          >
            {(() => {
              const renderFaqCard = () => {
                if (activeFaqs.length === 0) return null;
                return (
                  <div
                    className={cn(
                      'max-w-[92%] mr-auto rounded-xl border overflow-hidden',
                      isDark ? 'bg-[#111622] border-[#1f2937]' : 'bg-white border-slate-200'
                    )}
                  >
                    <div
                      className={cn(
                        'px-3.5 py-2.5 border-b flex items-center justify-between gap-2',
                        isDark ? 'border-[#1f2937] bg-[#161d2d]' : 'border-slate-100 bg-slate-50/80'
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <HelpCircle className="h-3.5 w-3.5 shrink-0" style={{ color: primaryHex }} />
                        <span>คำถามที่พบบ่อย</span>
                      </div>
                      <span className={cn('text-[11px]', isDark ? 'text-slate-400' : 'text-slate-500')}>
                        เลือกดูคำตอบอัตโนมัติได้หลายข้อ
                      </span>
                    </div>
                    <div className={cn('divide-y', isDark ? 'divide-[#1f2937]' : 'divide-slate-100')}>
                      {activeFaqs.map((faq) => (
                        <button
                          key={faq.id}
                          type="button"
                          onClick={() => handleSelectFaq(faq)}
                          className={cn(
                            'w-full px-3.5 py-2.5 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer min-h-[42px]',
                            isDark
                              ? 'text-slate-100 hover:bg-slate-800/70'
                              : 'text-slate-800 hover:bg-slate-50'
                          )}
                        >
                          <span className="leading-snug">{faq.question}</span>
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" style={{ color: primaryHex }} />
                        </button>
                      ))}
                    </div>
                  </div>
                );
              };

              return (
                <>
                  {mergedTimeline.map((entry, idx) => {
                    const currentRoomId = entry.kind === 'server' ? entry.msg.roomId : entry.item.roomId;
                    const prevEntry = idx > 0 ? mergedTimeline[idx - 1] : null;
                    const prevRoomId = prevEntry
                      ? prevEntry.kind === 'server'
                        ? prevEntry.msg.roomId
                        : prevEntry.item.roomId
                      : null;
                    const showDivider = currentRoomId !== prevRoomId;
                    const isPast = currentRoomId !== room.id;

                    const dividerMeta =
                      entry.kind === 'server'
                        ? {
                            createdAt: entry.msg.roomCreatedAt || entry.msg.createdAt,
                            categoryName: entry.msg.roomCategoryName || 'สนทนา',
                          }
                        : {
                            createdAt: room.createdAt,
                            categoryName: room.category?.name || 'สนทนา',
                          };

                    return (
                      <React.Fragment key={entry.kind === 'server' ? entry.msg.id : entry.item.id}>
                        {showDivider && (
                          <div className="flex items-center gap-2 py-1 text-[11px] text-slate-400">
                            <div className={cn('h-px flex-1', isDark ? 'bg-[#1f2937]' : 'bg-slate-200')} />
                            <span className="whitespace-nowrap">
                              {isPast ? 'ประวัติเดิม · ' : ''}
                              {formatDate(dividerMeta.createdAt)} · {dividerMeta.categoryName}
                            </span>
                            <div className={cn('h-px flex-1', isDark ? 'bg-[#1f2937]' : 'bg-slate-200')} />
                          </div>
                        )}

                        {entry.kind === 'server' ? (
                          entry.msg.senderType === 'system' ? (
                            <div className="text-center text-[11px] text-slate-400 py-0.5">{entry.msg.content}</div>
                          ) : (
                            <div
                              className={cn(
                                'flex flex-col max-w-[84%] gap-1',
                                entry.msg.senderType === 'customer' ? 'ml-auto items-end' : 'mr-auto items-start'
                              )}
                            >
                              <div className="text-[10.5px] text-slate-400 px-0.5">
                                {entry.msg.senderType === 'customer' ? 'คุณ' : entry.msg.senderName} ·{' '}
                                <span className="font-mono tabular-nums">{formatTime(entry.msg.createdAt)}</span>
                              </div>
                              {entry.msg.content && (
                                <div
                                  className={cn(
                                    'rounded-xl px-3.5 py-2 text-xs sm:text-sm leading-relaxed whitespace-pre-wrap break-words',
                                    entry.msg.senderType === 'customer'
                                      ? 'rounded-br-sm'
                                      : isDark
                                        ? 'bg-[#1a2234] text-slate-100 rounded-bl-sm'
                                        : 'bg-white border border-slate-200 text-slate-900 rounded-bl-sm'
                                  )}
                                  style={
                                    entry.msg.senderType === 'customer'
                                      ? { backgroundColor: primaryHex, color: primaryFg }
                                      : undefined
                                  }
                                >
                                  {entry.msg.content}
                                </div>
                              )}
                              {entry.msg.imageUrl && (
                                <img
                                  src={entry.msg.imageUrl}
                                  alt="รูปภาพในแชท"
                                  referrerPolicy="no-referrer"
                                  onClick={() => setLightboxUrl(entry.msg.imageUrl)}
                                  className={cn(
                                    'max-w-[230px] max-h-[230px] rounded-xl border object-cover cursor-zoom-in',
                                    isDark ? 'border-[#1f2937]' : 'border-slate-200'
                                  )}
                                />
                              )}
                              {entry.msg.attachmentUrl && (
                                entry.msg.attachmentMime?.startsWith('audio/') ? (
                                  <div
                                    className={cn(
                                      'rounded-xl border px-2 py-1.5',
                                      isDark ? 'bg-[#1a2234] border-[#1f2937]' : 'bg-white border-slate-200'
                                    )}
                                  >
                                    <audio controls src={entry.msg.attachmentUrl} className="w-52 max-w-full h-8" />
                                  </div>
                                ) : entry.msg.attachmentMime?.startsWith('video/') ? (
                                  <video
                                    controls
                                    src={entry.msg.attachmentUrl}
                                    className={cn(
                                      'max-w-[230px] max-h-[190px] rounded-xl border bg-black',
                                      isDark ? 'border-[#1f2937]' : 'border-slate-200'
                                    )}
                                  />
                                ) : (
                                  <a
                                    href={entry.msg.attachmentUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    download={entry.msg.attachmentName || undefined}
                                    className={cn(
                                      'inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors max-w-full',
                                      isDark
                                        ? 'bg-[#1a2234] border-[#1f2937] text-slate-100 hover:bg-slate-800'
                                        : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                                    )}
                                  >
                                    <FileText className="h-4 w-4 shrink-0" style={{ color: primaryHex }} />
                                    <div className="min-w-0">
                                      <div className="font-medium truncate max-w-[160px]">
                                        {entry.msg.attachmentName || 'ไฟล์แนบ'}
                                      </div>
                                      {entry.msg.attachmentSize ? (
                                        <div className="text-[10.5px] opacity-70 font-mono tabular-nums">
                                          {formatFileSize(entry.msg.attachmentSize)}
                                        </div>
                                      ) : null}
                                    </div>
                                    <Download className="h-3.5 w-3.5 opacity-60 shrink-0" />
                                  </a>
                                )
                              )}
                            </div>
                          )
                        ) : (
                          /* Client-only FAQ Question / Auto-Reply Bubble */
                          <div
                            className={cn(
                              'flex flex-col max-w-[84%] gap-1.5',
                              entry.item.senderType === 'customer' ? 'ml-auto items-end' : 'mr-auto items-start'
                            )}
                          >
                            <div className="text-[10.5px] text-slate-400 px-0.5">
                              {entry.item.senderName} ·{' '}
                              <span className="font-mono tabular-nums">{formatTime(entry.item.createdAt)}</span>
                            </div>
                            {entry.item.content && (
                              <div
                                className={cn(
                                  'rounded-xl px-3.5 py-2 text-xs sm:text-sm leading-relaxed whitespace-pre-wrap break-words',
                                  entry.item.senderType === 'customer'
                                    ? 'rounded-br-sm'
                                    : isDark
                                      ? 'bg-[#1a2234] text-slate-100 rounded-bl-sm'
                                      : 'bg-white border border-slate-200 text-slate-900 rounded-bl-sm'
                                )}
                                style={
                                  entry.item.senderType === 'customer'
                                    ? { backgroundColor: primaryHex, color: primaryFg }
                                    : undefined
                                }
                              >
                                {entry.item.content}
                              </div>
                            )}
                            {entry.item.imageUrls.map((imgUrl, imgIdx) => (
                              <img
                                key={`${entry.item.id}-img-${imgIdx}`}
                                src={imgUrl}
                                alt={`รูปภาพคำตอบอัตโนมัติ ${imgIdx + 1}`}
                                referrerPolicy="no-referrer"
                                onClick={() => setLightboxUrl(imgUrl)}
                                className={cn(
                                  'max-w-[230px] max-h-[230px] rounded-xl border object-cover cursor-zoom-in',
                                  isDark ? 'border-[#1f2937]' : 'border-slate-200'
                                )}
                              />
                            ))}
                          </div>
                        )}

                        {idx === faqAnchorIndex && renderFaqCard()}
                      </React.Fragment>
                    );
                  })}
                  {faqAnchorIndex === -1 && renderFaqCard()}
                </>
              );
            })()}
            {typingText && <div className="text-xs italic text-slate-400">{typingText}</div>}
            <div ref={messagesEndRef} />
          </div>

          {/* Persistent FAQ Quick-Picker Drawer (above composer) */}
          {faqDrawerOpen && activeFaqs.length > 0 && (
            <div
              className={cn(
                'border-t max-h-56 overflow-y-auto shrink-0',
                isDark ? 'bg-[#111622] border-[#1f2937]' : 'bg-white border-slate-200'
              )}
            >
              <div
                className={cn(
                  'px-3.5 py-2 border-b flex items-center justify-between gap-2 sticky top-0',
                  isDark ? 'bg-[#161d2d] border-[#1f2937]' : 'bg-slate-50 border-slate-100'
                )}
              >
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <HelpCircle className="h-3.5 w-3.5" style={{ color: primaryHex }} />
                  <span>คำถามที่พบบ่อย (เลือกเพื่อรับคำตอบทันที)</span>
                </span>
                <button
                  type="button"
                  onClick={() => setFaqDrawerOpen(false)}
                  className={cn(
                    'h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer',
                    isDark ? 'text-slate-400 hover:bg-slate-800' : 'text-slate-500 hover:bg-slate-200/70'
                  )}
                  aria-label="ปิดรายการคำถามที่พบบ่อย"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className={cn('divide-y', isDark ? 'divide-[#1f2937]' : 'divide-slate-100')}>
                {activeFaqs.map((faq) => (
                  <button
                    key={faq.id}
                    type="button"
                    onClick={() => handleSelectFaq(faq)}
                    className={cn(
                      'w-full px-3.5 py-2.5 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer min-h-[42px]',
                      isDark ? 'text-slate-100 hover:bg-slate-800/70' : 'text-slate-800 hover:bg-slate-50'
                    )}
                  >
                    <span className="leading-snug">{faq.question}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" style={{ color: primaryHex }} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Composer or Resolved CSAT + Reopen */}
          {room.status === 'resolved' ? (
            <div
              className={cn(
                'p-3.5 border-t space-y-2.5 shrink-0',
                isDark ? 'bg-[#111622] border-[#1f2937]' : 'bg-white border-slate-200'
              )}
            >
              {/* Post-Resolution CSAT Card */}
              {room.csatRating != null ? (
                <div
                  className={cn(
                    'rounded-xl border p-3 text-center space-y-1',
                    isDark ? 'bg-[#161d2d] border-[#1f2937]' : 'bg-slate-50 border-slate-200'
                  )}
                >
                  <div className="text-xs font-semibold">ขอบคุณสำหรับคะแนนประเมินครับ</div>
                  <div className="flex items-center justify-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <Star
                        key={star}
                        className={cn(
                          'h-4 w-4',
                          star <= (room.csatRating || 0) ? 'fill-amber-400 text-amber-500' : 'text-slate-400/40'
                        )}
                      />
                    ))}
                    <span className="ml-1 font-mono tabular-nums text-xs font-semibold">{room.csatRating}.0 / 5</span>
                  </div>
                  {room.csatComment && <div className="text-[11px] opacity-75">“{room.csatComment}”</div>}
                </div>
              ) : (
                <form
                  onSubmit={handleSubmitCsat}
                  className={cn(
                    'rounded-xl border p-3 space-y-2',
                    isDark ? 'bg-[#161d2d] border-[#1f2937]' : 'bg-slate-50 border-slate-200'
                  )}
                >
                  <div className="text-xs font-semibold text-center">ประเมินความพึงพอใจในการบริการ</div>
                  <div className="flex items-center justify-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const active = star <= (csatHover || csatSelected);
                      return (
                        <button
                          key={star}
                          type="button"
                          onMouseEnter={() => setCsatHover(star)}
                          onMouseLeave={() => setCsatHover(0)}
                          onClick={() => setCsatSelected(star)}
                          className="h-9 w-9 inline-flex items-center justify-center rounded-lg cursor-pointer transition-transform hover:scale-110"
                          aria-label={`ให้คะแนน ${star} ดาว`}
                        >
                          <Star
                            className={cn(
                              'h-5 w-5 transition-colors',
                              active ? 'fill-amber-400 text-amber-500' : 'text-slate-400/50'
                            )}
                          />
                        </button>
                      );
                    })}
                  </div>
                  {csatSelected > 0 && (
                    <div className="flex items-center gap-1.5">
                      <Input
                        value={csatComment}
                        onChange={(e) => setCsatComment(e.target.value)}
                        maxLength={500}
                        placeholder="ข้อเสนอแนะเพิ่มเติม (ไม่บังคับ)"
                        className={cn(
                          'h-9 text-xs',
                          isDark ? 'bg-[#0b0f17] border-[#1f2937] text-white' : 'bg-white border-slate-200 text-slate-900'
                        )}
                      />
                      <button
                        type="submit"
                        disabled={csatSubmitting}
                        className="h-9 px-3 rounded-lg text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-60"
                        style={{ backgroundColor: primaryHex, color: primaryFg }}
                      >
                        {csatSubmitting ? '...' : 'ส่งคะแนน'}
                      </button>
                    </div>
                  )}
                </form>
              )}

              <div className="flex items-center gap-2">
                {activeFaqs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFaqDrawerOpen((v) => !v)}
                    className={cn(
                      'h-10 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer',
                      isDark
                        ? 'border-[#1f2937] bg-[#0b0f17] text-slate-200 hover:bg-slate-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    )}
                  >
                    <HelpCircle className="h-3.5 w-3.5" style={{ color: primaryHex }} />
                    <span>FAQ</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    customer && startSession(customer.firstName, customer.lastName, customer.phone, room.categoryId, true)
                  }
                  className="flex-1 h-10 rounded-xl text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: primaryHex, color: primaryFg }}
                >
                  เริ่มการสนทนารอบใหม่
                </button>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'p-3 border-t flex items-end gap-2 shrink-0',
                isDark ? 'bg-[#111622] border-[#1f2937]' : 'bg-white border-slate-200'
              )}
            >
              {activeFaqs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFaqDrawerOpen((v) => !v)}
                  title="เปิดดูคำถามที่พบบ่อย (FAQ)"
                  className={cn(
                    'h-10 px-2.5 rounded-lg border inline-flex items-center justify-center gap-1 text-xs font-medium shrink-0 cursor-pointer transition-colors',
                    faqDrawerOpen
                      ? 'border-transparent'
                      : isDark
                        ? 'border-[#1f2937] bg-[#0b0f17] text-slate-200 hover:bg-slate-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  )}
                  style={faqDrawerOpen ? { backgroundColor: primaryHex, color: primaryFg } : undefined}
                >
                  <HelpCircle className="h-4 w-4 shrink-0" />
                  <span className="hidden sm:inline">FAQ</span>
                </button>
              )}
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
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title="แนบรูปภาพ หรือไฟล์เอกสาร (PDF, Word, Excel)"
                className={cn(
                  'h-10 w-10 rounded-lg border inline-flex items-center justify-center shrink-0 cursor-pointer',
                  isDark
                    ? 'border-[#1f2937] bg-[#0b0f17] text-slate-300 hover:bg-slate-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                )}
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <Textarea
                value={draft}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraft(val);
                  if (wsRef.current?.readyState === WebSocket.OPEN && room && customer) {
                    wsRef.current.send(
                      JSON.stringify({
                        type: 'typing:update',
                        roomId: room.id,
                        senderType: 'customer',
                        senderName: customer.fullName,
                        isTyping: val.trim().length > 0,
                      })
                    );
                    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                    typingTimerRef.current = setTimeout(() => {
                      if (wsRef.current?.readyState === WebSocket.OPEN) {
                        wsRef.current.send(
                          JSON.stringify({
                            type: 'typing:update',
                            roomId: room.id,
                            senderType: 'customer',
                            senderName: customer.fullName,
                            isTyping: false,
                          })
                        );
                      }
                    }, 1800);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
                rows={1}
                placeholder={uploading ? 'กำลังอัปโหลดไฟล์...' : 'พิมพ์ข้อความ...'}
                className={cn(
                  'min-h-[40px] max-h-24 resize-none py-2 text-sm',
                  isDark ? 'bg-[#0b0f17] border-[#1f2937] text-white placeholder:text-slate-500' : 'bg-slate-50 border-slate-200 text-slate-900'
                )}
              />
              <button
                type="button"
                disabled={!draft.trim() || uploading}
                onClick={() => handleSendMessage()}
                className="h-10 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: primaryHex, color: primaryFg }}
              >
                <Send className="h-3.5 w-3.5" />
                <span>ส่ง</span>
              </button>
            </div>
          )}
        </>
      )}

      {/* Lightbox */}
      {lightboxUrl && (
        <div
          className="absolute inset-0 z-30 bg-black/85 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-3 right-3 h-9 w-9 rounded-lg bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
            aria-label="ปิดภาพขยาย"
          >
            <X className="h-4 w-4" />
          </button>
          <img src={lightboxUrl} alt="ภาพขยาย" className="max-w-full max-h-full rounded-xl object-contain" />
        </div>
      )}
    </div>
  );
}

export function EmbedDemoView({ desk, appTheme, selectedRoomId, onSelectRoom }: EmbedDemoViewProps) {
  const defaultTitle = `${desk.siteSettings.siteName || 'ZZChat'} Support`;
  const [widgetTheme, setWidgetTheme] = useState<'light' | 'dark'>(appTheme);
  const [widgetTitle, setWidgetTitle] = useState(defaultTitle);
  const [titleEdited, setTitleEdited] = useState(false);
  const [splitMode, setSplitMode] = useState(true);
  const [mobileSection, setMobileSection] = useState<'preview' | 'code'>('preview');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!titleEdited) {
      setWidgetTitle(`${desk.siteSettings.siteName || 'ZZChat'} Support`);
    }
  }, [desk.siteSettings.siteName, titleEdited]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain.com';

  const embedCode = useMemo(() => {
    const safeTitle = widgetTitle.replace(/"/g, '&quot;').trim() || defaultTitle;
    return `<script src="${origin}/widget.js" data-theme="${widgetTheme}" data-title="${safeTitle}" async></script>`;
  }, [origin, widgetTheme, widgetTitle, defaultTitle]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(embedCode);
      setCopied(true);
      toast.success('คัดลอก Embed Code เรียบร้อยแล้ว');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณากด Ctrl+C จากกล่องโค้ด');
    }
  };

  const demoSrc = `/demo?theme=${widgetTheme}&title=${encodeURIComponent(widgetTitle.trim() || defaultTitle)}`;

  return (
    <div className="flex flex-col h-full min-h-0 gap-3 md:gap-4">
      {/* Mobile-only compact mode switcher */}
      <div className="md:hidden grid grid-cols-2 p-1 rounded-xl bg-secondary shrink-0">
        <button
          type="button"
          onClick={() => setMobileSection('preview')}
          className={cn(
            'inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer',
            mobileSection === 'preview' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
          )}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>ทดสอบแชทลูกค้า</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileSection('code')}
          className={cn(
            'inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer',
            mobileSection === 'code' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
          )}
        >
          <Code2 className="h-3.5 w-3.5" />
          <span>โค้ดฝัง & ตั้งค่า</span>
        </button>
      </div>

      {/* Embed Code & Config Card */}
      <div
        className={cn(
          'rounded-xl border border-border bg-card p-4 space-y-3.5 shrink-0',
          mobileSection === 'code' ? 'block' : 'hidden md:block'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              ทดสอบแชทฝั่งลูกค้า & โค้ดฝัง Widget
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              ทดสอบเริ่มแชท รับข้อความต้อนรับ/รูปโปรโมชั่น และโต้ตอบ Real-time ได้ทันที หรือคัดลอกสคริปต์{' '}
              <span className="font-mono">/widget.js</span> ไปฝังบนเว็บไซต์จริง
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden xl:flex items-center p-1 rounded-lg bg-secondary">
              <button
                type="button"
                onClick={() => setSplitMode(true)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  splitMode ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Columns2 className="h-3.5 w-3.5" />
                ทดสอบ 2 ฝั่งพร้อมกัน
              </button>
              <button
                type="button"
                onClick={() => setSplitMode(false)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  !splitMode ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Maximize2 className="h-3.5 w-3.5" />
                เต็มหน้าจอฝั่งลูกค้า
              </button>
            </div>

            <a
              href={demoSrc}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-9 sm:h-8 px-3 rounded-lg border border-border bg-card text-xs font-medium text-foreground hover:bg-secondary/70 transition-colors whitespace-nowrap"
            >
              เปิดหน้า Demo แยกแท็บ
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[180px_140px_1fr_auto] gap-2.5 items-end">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">ชื่อหัวหน้าต่าง Widget</label>
            <Input
              value={widgetTitle}
              onChange={(e) => {
                setTitleEdited(true);
                setWidgetTitle(e.target.value);
              }}
              className="h-9 sm:h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">ธีมเริ่มต้น Widget</label>
            <Select
              value={widgetTheme}
              onChange={(e) => setWidgetTheme(e.target.value as 'light' | 'dark')}
              className="h-9 sm:h-8 text-xs"
            >
              <option value="light">Light Mode</option>
              <option value="dark">Dark Mode</option>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2 lg:col-span-1 min-w-0">
            <label className="text-[11px] font-medium text-muted-foreground">
              Embed Code (วางก่อนปิดแท็ก &lt;/body&gt;)
            </label>
            <div className="h-9 sm:h-8 px-3 rounded-lg border border-border bg-secondary/50 flex items-center overflow-x-auto">
              <code className="text-xs font-mono text-foreground whitespace-nowrap">{embedCode}</code>
            </div>
          </div>
          <Button size="sm" onClick={handleCopy} className="h-9 sm:h-8 w-full sm:w-auto">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'คัดลอกแล้ว' : 'คัดลอกโค้ด'}
          </Button>
        </div>
      </div>

      {/* Live Same-Origin Customer Tester + Optional Split Admin Inbox */}
      <div
        className={cn(
          'flex-1 min-h-0 grid gap-4',
          mobileSection === 'preview' ? 'grid' : 'hidden md:grid',
          splitMode ? 'grid-cols-1 xl:grid-cols-[1fr_1.15fr]' : 'grid-cols-1'
        )}
      >
        <div className="min-h-0 h-full flex flex-col">
          <LiveCustomerChatTester
            desk={desk}
            widgetTheme={widgetTheme}
            widgetTitle={widgetTitle.trim() || defaultTitle}
            onToggleWidgetTheme={() => setWidgetTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          />
        </div>

        {splitMode && (
          <div className="hidden xl:flex min-h-0 flex-col">
            <InboxView desk={desk} selectedRoomId={selectedRoomId} onSelectRoom={onSelectRoom} compactMode />
          </div>
        )}
      </div>
    </div>
  );
}
