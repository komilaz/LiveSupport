import {
  AlertCircle,
  ArrowRightLeft,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Download,
  FilePlus2,
  FileText,
  Globe,
  Lock,
  Pencil,
  Phone,
  Pin,
  RotateCw,
  Sparkles,
  Tag as TagIcon,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import React, { memo, useSyncExternalStore } from 'react';
import type { PastRoomSummary } from '../../../hooks/useLiveDesk.ts';
import { getAccessibleSolidColor } from '../../../lib/branding.ts';
import { cn, formatDate, formatDateTime, formatDurationSeconds, formatElapsedTimer, formatTime } from '../../../lib/utils.ts';
import type { Admin, ChatMessage, HandoffLog, Room, RoomStatus, Tag } from '../../../shared/types.ts';
import { Button } from '../../ui/button.tsx';

// Single shared 1-second clock for all queued rooms (0 timers when no queued room is rendered)
let sharedNow = Date.now();
let sharedTimer: ReturnType<typeof setInterval> | null = null;
const clockListeners = new Set<() => void>();

function subscribeQueueClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (!sharedTimer) {
    sharedNow = Date.now();
    sharedTimer = setInterval(() => {
      sharedNow = Date.now();
      for (const l of clockListeners) l();
    }, 1000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && sharedTimer) {
      clearInterval(sharedTimer);
      sharedTimer = null;
    }
  };
}

function getQueueClockSnapshot(): number {
  return sharedNow;
}

function useQueueClock(): number {
  return useSyncExternalStore(subscribeQueueClock, getQueueClockSnapshot, getQueueClockSnapshot);
}

export const STATUS_LABEL: Record<RoomStatus, string> = {
  queued: 'รอรับแชต',
  active: 'กำลังดูแล',
  resolved: 'ปิดเคสแล้ว',
};

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ElapsedWaitTimer = memo(function ElapsedWaitTimer({
  createdAt,
  slaWarnMs,
  slaBreachMs,
  showStatusSuffix = false,
}: {
  createdAt: number;
  slaWarnMs: number;
  slaBreachMs: number;
  showStatusSuffix?: boolean;
}) {
  const now = useQueueClock();
  const waitMs = Math.max(0, now - createdAt);
  const isBreach = waitMs >= slaBreachMs;
  const isWarn = !isBreach && waitMs >= slaWarnMs;
  return (
    <span
      className={cn(
        'font-mono tabular-nums',
        isBreach
          ? 'text-red-600 dark:text-red-400 font-semibold'
          : isWarn
            ? 'text-amber-600 dark:text-amber-400 font-semibold'
            : 'text-muted-foreground'
      )}
    >
      {formatElapsedTimer(createdAt, now)}
      {showStatusSuffix && (isBreach ? ' (รอนานเกินกำหนด)' : isWarn ? ' (ใกล้ครบเวลารอ)' : '')}
    </span>
  );
});

export const QueuedSlaLabel = memo(function QueuedSlaLabel({
  createdAt,
  queuePosition,
  slaWarnMs,
  slaBreachMs,
}: {
  createdAt: number;
  queuePosition: number | null;
  slaWarnMs: number;
  slaBreachMs: number;
}) {
  const now = useQueueClock();
  const waitMs = Math.max(0, now - createdAt);
  const isBreach = waitMs >= slaBreachMs;
  const isWarn = !isBreach && waitMs >= slaWarnMs;
  return (
    <span
      className={cn(
        'font-medium shrink-0',
        isBreach ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'
      )}
    >
      {isBreach
        ? `คิว #${queuePosition ?? 1} · รอนานเกินกำหนด`
        : isWarn
          ? `คิว #${queuePosition ?? 1} · ใกล้ครบเวลารอ`
          : `คิว #${queuePosition ?? 1}`}
    </span>
  );
});

const ActiveSmartReplyCountdown = memo(function ActiveSmartReplyCountdown({
  replyTokenExpiresAt,
}: {
  replyTokenExpiresAt: number;
}) {
  const now = useQueueClock();
  const remainingSec = Math.max(0, Math.ceil((replyTokenExpiresAt - now) / 1000));

  if (remainingSec > 0) {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-md bg-[var(--line-tint)] border border-[var(--line-border)] px-2 py-0.5 text-[11px] font-medium text-[var(--line-text)]">
        <Sparkles className="h-3 w-3 shrink-0" />
        <span>
          ตอบฟรี (Reply API) เหลือ <span className="font-mono tabular-nums font-bold">{remainingSec}</span> วิ
        </span>
      </div>
    );
  }
  return (
    <div
      className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/12 border border-amber-500/30 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300"
      title="หมดเวลาตอบฟรีหรือใช้สิทธิ์ไปแล้ว การส่งข้อความถัดไปจะใช้ Push API (นับ 1 โควต้า)"
    >
      <span>Push API (ใช้ 1 โควต้า)</span>
    </div>
  );
});

export const SmartReplyStatusStrip = memo(function SmartReplyStatusStrip({
  replyTokenExpiresAt,
  replyTokenAvailable,
}: {
  replyTokenExpiresAt?: number | null;
  replyTokenAvailable?: boolean;
}) {
  // Only subscribe to the shared 1-second clock while a reply token is actually active
  if (replyTokenAvailable && replyTokenExpiresAt && replyTokenExpiresAt > Date.now()) {
    return <ActiveSmartReplyCountdown replyTokenExpiresAt={replyTokenExpiresAt} />;
  }
  return (
    <div
      className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/12 border border-amber-500/30 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300"
      title="หมดเวลาตอบฟรีหรือใช้สิทธิ์ไปแล้ว การส่งข้อความถัดไปจะใช้ Push API (นับ 1 โควต้า)"
    >
      <span>Push API (ใช้ 1 โควต้า)</span>
    </div>
  );
});

export function ChannelBadge({
  channelType,
  lineChannelName,
  lineChannelColor,
  compact = false,
}: {
  channelType?: 'web' | 'line';
  lineChannelName?: string | null;
  lineChannelColor?: string | null;
  compact?: boolean;
}) {
  if (channelType === 'line') {
    const color = getAccessibleSolidColor(lineChannelColor || '#058B3E', '#058B3E');
    const label = lineChannelName && !compact ? `LINE · ${lineChannelName}` : 'LINE';
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold text-white shrink-0 max-w-[150px] shadow-xs"
        style={{ backgroundColor: color }}
        title={lineChannelName ? `LINE OA: ${lineChannelName}` : 'LINE OA'}
      >
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 rounded-md bg-secondary border border-border/70 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground shrink-0">
      <Globe className="h-2.5 w-2.5 shrink-0" />
      <span>Web</span>
    </span>
  );
}

export const RoomListRow = memo(function RoomListRow({
  room,
  isSelected,
  isPinned,
  isMuted,
  roomDraft,
  slaWarnMs,
  slaBreachMs,
  showLineOaName = false,
  onOpenRoom,
}: {
  room: Room;
  isSelected: boolean;
  isPinned: boolean;
  isMuted: boolean;
  roomDraft: string;
  slaWarnMs: number;
  slaBreachMs: number;
  showLineOaName?: boolean;
  onOpenRoom: (room: Room) => void;
}) {
  const isQueued = room.status === 'queued';
  const custTags = room.customer?.tags || [];
  return (
    <button
      type="button"
      onClick={() => onOpenRoom(room)}
      className={cn(
        'w-full text-left px-4 py-3.5 md:px-3.5 md:py-3 min-h-[72px] transition-colors duration-150 cursor-pointer flex flex-col gap-1',
        isSelected ? 'bg-accent/70' : 'hover:bg-secondary/50 active:bg-accent/40'
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {room.customer?.avatarUrl && (
            <img
              src={room.customer.avatarUrl}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-5 w-5 rounded-full object-cover border border-border shrink-0"
            />
          )}
          {isPinned && <Pin className="h-3 w-3 text-primary shrink-0" />}
          <span className="text-sm font-semibold text-foreground truncate">
            {room.customer?.fullName || 'ลูกค้าไม่ระบุชื่อ'}
          </span>
          <ChannelBadge
            channelType={room.channelType}
            lineChannelName={room.lineChannelName}
            lineChannelColor={room.lineChannelColor}
            compact={!showLineOaName}
          />
          {isMuted && (
            <BellOff
              className="h-3 w-3 text-muted-foreground shrink-0"
              aria-label="ปิดเสียงแจ้งเตือนห้องนี้แล้ว"
            />
          )}
        </div>
        <span className="font-mono tabular-nums text-[11px] shrink-0 text-muted-foreground">
          {isQueued ? (
            <ElapsedWaitTimer createdAt={room.createdAt} slaWarnMs={slaWarnMs} slaBreachMs={slaBreachMs} />
          ) : (
            formatTime(room.lastMessageAt)
          )}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0 truncate text-muted-foreground">
          {isQueued ? (
            <QueuedSlaLabel
              createdAt={room.createdAt}
              queuePosition={room.queuePosition}
              slaWarnMs={slaWarnMs}
              slaBreachMs={slaBreachMs}
            />
          ) : (
            <span
              className={cn(
                'font-medium shrink-0',
                room.status === 'active'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-muted-foreground'
              )}
            >
              {STATUS_LABEL[room.status]}
            </span>
          )}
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
});

export const MessageTimeline = memo(function MessageTimeline({
  messages,
  selectedRoomId,
  messagesEndRef,
  onOpenLightbox,
  onTagBubble,
  onRetryLineMessage,
  hasMoreMessages = false,
  loadingOlderMessages = false,
  onLoadOlderMessages,
  scrollContainerRef,
}: {
  messages: ChatMessage[];
  selectedRoomId: string;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  onOpenLightbox: (url: string | null) => void;
  onTagBubble?: (mode: 'name' | 'phone' | 'note', message: ChatMessage) => void;
  onRetryLineMessage?: (messageId: string) => void;
  hasMoreMessages?: boolean;
  loadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => void;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-3">
      {hasMoreMessages && onLoadOlderMessages && (
        <div className="flex justify-center pb-1">
          <button
            type="button"
            disabled={loadingOlderMessages}
            onClick={onLoadOlderMessages}
            className="rounded-full border border-border bg-card hover:bg-secondary px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 cursor-pointer"
          >
            {loadingOlderMessages ? 'กำลังโหลดข้อความก่อนหน้า...' : 'โหลดข้อความก่อนหน้า'}
          </button>
        </div>
      )}
      {messages.map((m, idx) => {
        const prevRoomId = idx > 0 ? messages[idx - 1].roomId : null;
        const showDivider = m.roomId !== prevRoomId;
        const isPastRoom = m.roomId !== selectedRoomId;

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
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onClick={() => onOpenLightbox(m.imageUrl)}
                      className="max-w-[220px] max-h-[220px] rounded-lg border border-amber-300/60 object-cover cursor-zoom-in"
                    />
                  )}
                  {m.attachmentUrl && (
                    m.attachmentMime?.startsWith('audio/') ? (
                      <div className="space-y-1">
                        <audio controls preload="metadata" src={m.attachmentUrl} className="w-60 max-w-full" />
                        <a
                          href={m.attachmentUrl}
                          download={m.attachmentName || 'voice-note'}
                          className="inline-flex items-center gap-1 text-[11px] text-amber-800 dark:text-amber-300 hover:underline"
                        >
                          <Download className="h-3 w-3" />
                          ดาวน์โหลดไฟล์เสียง
                        </a>
                      </div>
                    ) : m.attachmentMime?.startsWith('video/') ? (
                      <video
                        controls
                        playsInline
                        preload="metadata"
                        src={m.attachmentUrl}
                        className="max-w-[240px] max-h-[200px] rounded-lg border border-border bg-black"
                      />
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
                  'group flex flex-col max-w-[85%] sm:max-w-[78%] gap-1',
                  m.senderType === 'admin' ? 'ml-auto items-end' : 'mr-auto items-start'
                )}
              >
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground px-0.5">
                  <span>{m.senderName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatTime(m.createdAt)}</span>
                  {m.senderType === 'admin' && m.lineDeliveryMethod === 'reply' && (
                    <span className="text-emerald-600 dark:text-emerald-400 font-medium">· ฟรี</span>
                  )}
                  {m.senderType === 'admin' && m.lineDeliveryMethod === 'push' && (
                    <span className="text-amber-600 dark:text-amber-400 font-medium">· โควต้า</span>
                  )}
                  {m.senderType === 'admin' && m.lineDeliveryMethod === 'failed' && (
                    <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                      <AlertCircle className="h-3 w-3" />
                      ส่งไป LINE ไม่สำเร็จ
                      {onRetryLineMessage && (
                        <button
                          type="button"
                          onClick={() => onRetryLineMessage(m.id)}
                          className="inline-flex items-center gap-0.5 underline hover:no-underline cursor-pointer ml-0.5"
                        >
                          <RotateCw className="h-2.5 w-2.5" />
                          ลองใหม่
                        </button>
                      )}
                    </span>
                  )}
                </div>
                {m.content && (
                  <div
                    className={cn(
                      'rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words',
                      m.senderType === 'admin'
                        ? 'bg-primary text-primary-foreground rounded-br-sm shadow-xs'
                        : 'bg-popover border border-border text-foreground rounded-bl-sm shadow-xs'
                    )}
                  >
                    {m.content}
                  </div>
                )}
                {m.senderType === 'customer' && m.content && onTagBubble && (
                  <div className="flex flex-wrap items-center gap-1 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity pt-0.5">
                    <button
                      type="button"
                      onClick={() => onTagBubble('name', m)}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card hover:bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                      title="บันทึกข้อความนี้เป็นชื่อ-นามสกุลลูกค้า"
                    >
                      <UserPlus className="h-2.5 w-2.5" />
                      <span>บันทึกชื่อ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onTagBubble('phone', m)}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card hover:bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                      title="บันทึกข้อความนี้เป็นเบอร์โทรลูกค้า"
                    >
                      <Phone className="h-2.5 w-2.5" />
                      <span>บันทึกเบอร์</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onTagBubble('note', m)}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card hover:bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                      title="เพิ่มข้อความนี้เข้าโน้ตข้อมูลลูกค้า"
                    >
                      <FilePlus2 className="h-2.5 w-2.5" />
                      <span>เพิ่มโน้ต</span>
                    </button>
                  </div>
                )}
                {m.imageUrl && (
                  <img
                    src={m.imageUrl}
                    alt="รูปภาพประกอบการสนทนา"
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onClick={() => onOpenLightbox(m.imageUrl)}
                    className="mt-1 max-w-[240px] max-h-[240px] rounded-xl border border-border object-cover cursor-zoom-in"
                  />
                )}
                {m.attachmentUrl && (
                  m.attachmentMime?.startsWith('audio/') ? (
                    <div className="mt-1 rounded-xl border border-border bg-card px-2.5 py-2 space-y-1 max-w-[280px]">
                      <audio controls preload="metadata" src={m.attachmentUrl} className="w-60 max-w-full" />
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="truncate">{m.attachmentName || 'ข้อความเสียง'}</span>
                        <a
                          href={m.attachmentUrl}
                          download={m.attachmentName || 'voice-note'}
                          className="inline-flex items-center gap-1 text-primary hover:underline shrink-0"
                        >
                          <Download className="h-3 w-3" />
                          ดาวน์โหลด
                        </a>
                      </div>
                    </div>
                  ) : m.attachmentMime?.startsWith('video/') ? (
                    <video
                      controls
                      playsInline
                      preload="metadata"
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

      <div ref={messagesEndRef} />
    </div>
  );
});

export const CustomerContextPane = memo(function CustomerContextPane({
  selectedRoom,
  isSelectedPinned,
  isSelectedMuted,
  compactMode,
  canTransfer,
  canManageTags,
  slaWarnMs,
  slaBreachMs,
  tags,
  pastRooms,
  handoffLogs,
  onToggleMute,
  onTogglePin,
  onAccept,
  onOpenHandoff,
  onOpenResolve,
  onToggleTag,
  onOpenEditCustomer,
  onSendLineContactForm,
  sendingLineForm = false,
}: {
  selectedRoom: Room | null;
  isSelectedPinned: boolean;
  isSelectedMuted: boolean;
  compactMode: boolean;
  canTransfer: boolean;
  canManageTags: boolean;
  slaWarnMs: number;
  slaBreachMs: number;
  tags: Tag[];
  pastRooms: PastRoomSummary[];
  handoffLogs: HandoffLog[];
  onToggleMute: (roomId: string) => void;
  onTogglePin: (roomId: string) => void;
  onAccept: () => void;
  onOpenHandoff: () => void;
  onOpenResolve: () => void;
  onToggleTag: (tagId: string) => void;
  onOpenEditCustomer?: () => void;
  onSendLineContactForm?: () => void;
  sendingLineForm?: boolean;
}) {
  if (!selectedRoom) {
    return <div className="p-5 text-xs text-muted-foreground">ยังไม่ได้เลือกห้องแชท</div>;
  }
  const assignedAdmin = selectedRoom.assignedAdmin as Admin | null | undefined;
  const isLine = selectedRoom.channelType === 'line';
  return (
    <div className="divide-y divide-border">
      {/* Customer Profile */}
      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            {selectedRoom.customer?.avatarUrl && (
              <img
                src={selectedRoom.customer.avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-9 w-9 rounded-full object-cover border border-border shrink-0 mt-0.5"
              />
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-xs font-semibold text-muted-foreground">ข้อมูลลูกค้า</h3>
                <ChannelBadge
                  channelType={selectedRoom.channelType}
                  lineChannelName={selectedRoom.lineChannelName}
                  lineChannelColor={selectedRoom.lineChannelColor}
                />
              </div>
              <p className="text-sm font-semibold text-foreground mt-1 truncate">{selectedRoom.customer?.fullName}</p>
              {isLine && selectedRoom.customer?.lineDisplayName && selectedRoom.customer.lineDisplayName !== selectedRoom.customer.fullName && (
                <p className="text-[11px] text-muted-foreground truncate">
                  ชื่อ LINE: {selectedRoom.customer.lineDisplayName}
                </p>
              )}
              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums">
                <Phone className="h-3.5 w-3.5 shrink-0" />
                <span>{selectedRoom.customer?.phone || 'ยังไม่ระบุเบอร์โทร'}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              size="sm"
              variant={isSelectedMuted ? 'secondary' : 'outline'}
              onClick={() => onToggleMute(selectedRoom.id)}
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
            <Button
              size="icon"
              variant={isSelectedPinned ? 'secondary' : 'outline'}
              onClick={() => onTogglePin(selectedRoom.id)}
              className="h-8 w-8"
              title={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชท'}
              aria-label={isSelectedPinned ? 'ยกเลิกปักหมุด' : 'ปักหมุดแชท'}
            >
              <Pin className={cn('h-3.5 w-3.5', isSelectedPinned && 'text-primary')} />
            </Button>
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
            ) : selectedRoom.status === 'resolved' ? (
              <span className="text-muted-foreground">ลูกค้าออกก่อนรับแชต</span>
            ) : (
              <ElapsedWaitTimer
                createdAt={selectedRoom.createdAt}
                slaWarnMs={slaWarnMs}
                slaBreachMs={slaBreachMs}
                showStatusSuffix={selectedRoom.status === 'queued'}
              />
            )}
          </dd>
        </dl>

        {/* Customer Notes & Quick Profile Actions */}
        {selectedRoom.customer?.notes && (
          <div className="rounded-lg border border-border bg-secondary/25 p-2.5 text-xs text-foreground whitespace-pre-wrap break-words">
            <div className="text-[10.5px] font-medium text-muted-foreground mb-0.5">โน้ตข้อมูลลูกค้า</div>
            {selectedRoom.customer.notes}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {onOpenEditCustomer && (
            <Button type="button" size="sm" variant="outline" className="h-8 text-xs flex-1" onClick={onOpenEditCustomer}>
              <Pencil className="h-3 w-3" />
              แก้ไขชื่อ-เบอร์
            </Button>
          )}
          {isLine && selectedRoom.status !== 'resolved' && onSendLineContactForm && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={sendingLineForm}
              className="h-8 text-xs flex-1"
              onClick={onSendLineContactForm}
              title="ส่งการ์ดแบบฟอร์มให้ลูกค้ากรอกชื่อ-นามสกุลและเบอร์โทรเองใน LINE"
            >
              <FilePlus2 className="h-3 w-3 text-[var(--line-text)]" />
              {sendingLineForm ? 'กำลังส่ง...' : 'ส่งฟอร์มขอชื่อ-เบอร์'}
            </Button>
          )}
        </div>

        {/* Mobile/Tablet Quick Actions inside Sheet */}
        <div className={cn('flex flex-wrap gap-2 pt-2', !compactMode && '2xl:hidden')}>
          {selectedRoom.status === 'queued' && (
            <Button size="sm" className="flex-1 h-10" onClick={onAccept}>
              <UserCheck className="h-4 w-4" />
              รับแชตลูกค้า
            </Button>
          )}
          {selectedRoom.status === 'active' && (
            <>
              {canTransfer && (
                <Button size="sm" variant="outline" className="flex-1 h-10" onClick={onOpenHandoff}>
                  <ArrowRightLeft className="h-4 w-4" />
                  โอนแชต
                </Button>
              )}
              <Button size="sm" variant="secondary" className="flex-1 h-10" onClick={onOpenResolve}>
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
          {tags.map((tag) => {
            const active = selectedRoom.customer?.tags?.some((t) => t.id === tag.id);
            return (
              <button
                key={tag.id}
                type="button"
                disabled={!canManageTags}
                onClick={() => onToggleTag(tag.id)}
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
});
