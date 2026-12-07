import { ArrowLeft, ArrowUpRight, Check, Download, FileSpreadsheet, Lock, Paperclip, Phone, Search, Tag as TagIcon, Users } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { canDo, type LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { cn, formatDate, formatDateTime, formatTime } from '../../lib/utils.ts';
import {
  CUSTOMER_EXPORT_COLUMNS,
  type ChatMessage,
  type Customer,
  type CustomerDirectoryItem,
  type CustomerExportField,
  type RoomStatus,
} from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Select } from '../ui/input.tsx';

const EXPORT_FIELDS_STORAGE_KEY = 'edgedesk_customer_export_fields_v1';

function loadSavedExportFields(): CustomerExportField[] {
  const validKeys = new Set(CUSTOMER_EXPORT_COLUMNS.map((c) => c.key));
  const defaults = CUSTOMER_EXPORT_COLUMNS.filter((c) => c.defaultSelected).map((c) => c.key);
  try {
    const raw = localStorage.getItem(EXPORT_FIELDS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;
    const cleaned = parsed.filter((k): k is CustomerExportField => typeof k === 'string' && validKeys.has(k as CustomerExportField));
    return cleaned.length > 0 ? cleaned : defaults;
  } catch {
    return defaults;
  }
}

function formatAttachmentSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface CustomersViewProps {
  desk: LiveDeskState;
  onOpenInInbox: (roomId: string) => void;
}

const STATUS_LABEL: Record<RoomStatus, string> = {
  queued: 'รอรับแชต',
  active: 'กำลังดูแล',
  resolved: 'ปิดเคสแล้ว',
};

export function CustomersView({ desk, onOpenInInbox }: CustomersViewProps) {
  const [query, setQuery] = useState('');
  const [tagId, setTagId] = useState('all');
  const [categoryId, setCategoryId] = useState('all');
  const [customers, setCustomers] = useState<CustomerDirectoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'xlsx'>('xlsx');
  const [selectedExportFields, setSelectedExportFields] = useState<CustomerExportField[]>(loadSavedExportFields);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    customer: Customer;
    pastRooms: Array<{ id: string; categoryName: string; status: RoomStatus; createdAt: number; resolvedAt: number | null }>;
    messages: ChatMessage[];
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const latestCustomerReqRef = useRef(0);

  const canExport = canDo(desk.currentAdmin, 'canExportCustomers');
  const canManageTags = canDo(desk.currentAdmin, 'canManageTags');

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (tagId !== 'all') params.set('tagId', tagId);
      if (categoryId !== 'all') params.set('categoryId', categoryId);
      const res = await desk.authFetch(`/api/customers?${params.toString()}`);
      if (res.ok) {
        setCustomers(await res.json());
      }
    } finally {
      setLoading(false);
    }
  }, [desk.authFetch, query, tagId, categoryId]);

  useEffect(() => {
    const id = setTimeout(fetchList, 180);
    return () => clearTimeout(id);
  }, [fetchList]);

  const openCustomer = async (custId: string) => {
    const reqId = ++latestCustomerReqRef.current;
    setSelectedId(custId);
    setLoadingDetail(true);
    try {
      const res = await desk.authFetch(`/api/customers/${encodeURIComponent(custId)}/history`);
      if (reqId !== latestCustomerReqRef.current) return;
      if (res.ok) {
        setDetail(await res.json());
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'โหลดประวัติลูกค้าไม่สำเร็จ');
      }
    } catch {
      if (reqId === latestCustomerReqRef.current) {
        toast.error('ไม่สามารถโหลดประวัติลูกค้าได้ กรุณาลองใหม่');
      }
    } finally {
      if (reqId === latestCustomerReqRef.current) {
        setLoadingDetail(false);
      }
    }
  };

  const handleToggleTagOnCustomer = async (tId: string) => {
    if (!detail || !canManageTags) return;
    const exists = detail.customer.tags.some((t) => t.id === tId);
    const nextIds = exists
      ? detail.customer.tags.filter((t) => t.id !== tId).map((t) => t.id)
      : [...detail.customer.tags.map((t) => t.id), tId];
    await desk.updateCustomerTags(detail.customer.id, nextIds);
    await Promise.all([openCustomer(detail.customer.id), fetchList()]);
  };

  const updateExportFields = (next: CustomerExportField[]) => {
    setSelectedExportFields(next);
    try {
      localStorage.setItem(EXPORT_FIELDS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const toggleExportField = (key: CustomerExportField) => {
    const exists = selectedExportFields.includes(key);
    const next = exists
      ? selectedExportFields.filter((k) => k !== key)
      : CUSTOMER_EXPORT_COLUMNS.map((c) => c.key).filter((k) => k === key || selectedExportFields.includes(k));
    updateExportFields(next);
  };

  const openExportDialog = (format: 'csv' | 'xlsx') => {
    setExportFormat(format);
    setExportDialogOpen(true);
  };

  const handleExport = async (format: 'csv' | 'xlsx') => {
    if (!canExport) return;
    if (selectedExportFields.length === 0) {
      toast.error('กรุณาเลือกข้อมูลอย่างน้อย 1 คอลัมน์ก่อนส่งออก');
      return;
    }
    setExporting(format);
    try {
      const orderedFields = CUSTOMER_EXPORT_COLUMNS.map((c) => c.key).filter((k) =>
        selectedExportFields.includes(k)
      );
      const params = new URLSearchParams({
        format,
        fields: orderedFields.join(','),
      });
      if (query.trim()) params.set('q', query.trim());
      if (tagId !== 'all') params.set('tagId', tagId);
      if (categoryId !== 'all') params.set('categoryId', categoryId);
      const res = await desk.authFetch(`/api/customers/export?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'ส่งออกไฟล์ไม่สำเร็จ');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `zzchat-customers-${stamp}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportDialogOpen(false);
      toast.success(
        `ส่งออกรายชื่อลูกค้า (${orderedFields.length} คอลัมน์) เป็นไฟล์ .${format.toUpperCase()} เรียบร้อยแล้ว`
      );
    } catch (err: any) {
      toast.error(err.message || 'ส่งออกไฟล์ไม่สำเร็จ');
    } finally {
      setExporting(null);
    }
  };

  const selectedListItem = customers.find((c) => c.id === selectedId) || null;

  return (
    <div className="flex flex-col h-full min-h-0 space-y-4">
      {/* Header & Filters */}
      <div className={cn('space-y-3 shrink-0', selectedId ? 'hidden lg:block' : 'block')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">รายชื่อลูกค้าและประวัติแชท</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              ดูรายชื่อลูกค้าทั้งหมด ชื่อ-นามสกุล เบอร์โทร แท็กสถานะ เปิดอ่านแชทเก่ารายคน และเลือกคอลัมน์ส่งออกไฟล์ CSV / Excel
            </p>
          </div>

          {canExport && (
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Button
                size="sm"
                variant="outline"
                disabled={exporting !== null}
                onClick={() => openExportDialog('csv')}
                className="flex-1 sm:flex-none h-9"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </Button>
              <Button
                size="sm"
                disabled={exporting !== null}
                onClick={() => openExportDialog('xlsx')}
                className="flex-1 sm:flex-none h-9"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Export Excel (.xlsx)
              </Button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_160px_170px] gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหาชื่อ-สกุล, เบอร์โทร, แท็ก หรือข้อความในแชท..."
              className="pl-9 h-10 sm:h-9"
            />
          </div>
          <Select value={tagId} onChange={(e) => setTagId(e.target.value)} className="h-10 sm:h-9">
            <option value="all">ทุกแท็กสถานะ</option>
            {desk.tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="h-10 sm:h-9">
            <option value="all">ทุกหมวดหมู่</option>
            {desk.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* Master-Detail Responsive Grid */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4">
        {/* Customer Directory List */}
        <div
          className={cn(
            'rounded-xl border border-border bg-card flex flex-col min-h-0 overflow-hidden',
            selectedId ? 'hidden lg:flex' : 'flex'
          )}
        >
          <div className="px-4 py-3 border-b border-border flex items-center justify-between text-xs text-muted-foreground">
            <span>รายชื่อลูกค้าทั้งหมด</span>
            <span className="font-mono tabular-nums">{customers.length} ราย</span>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-6 text-xs text-muted-foreground">กำลังโหลดรายชื่อลูกค้า...</div>
            ) : customers.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 px-6 text-center text-muted-foreground">
                <Users className="h-8 w-8 mb-2.5 opacity-35" />
                <p className="text-sm font-medium text-foreground">ไม่พบรายชื่อลูกค้าตามเงื่อนไขที่ค้นหา</p>
                <p className="text-xs mt-1">ลองล้างตัวกรองหรือค้นหาด้วยชื่อหรือเบอร์โทรอื่น</p>
              </div>
            ) : (
              <>
                {/* Desktop/Tablet Table */}
                <table className="hidden md:table w-full text-sm">
                  <thead className="sticky top-0 bg-card border-b border-border text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left font-medium px-4 py-2.5">ชื่อ-นามสกุล</th>
                      <th className="text-left font-medium px-3 py-2.5">เบอร์โทรศัพท์</th>
                      <th className="text-left font-medium px-3 py-2.5">แท็กสถานะ</th>
                      <th className="text-right font-medium px-3 py-2.5">รอบแชท</th>
                      <th className="text-right font-medium px-4 py-2.5">ติดต่อล่าสุด</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {customers.map((c) => {
                      const active = selectedId === c.id;
                      return (
                        <tr
                          key={c.id}
                          onClick={() => openCustomer(c.id)}
                          className={cn(
                            'cursor-pointer transition-colors',
                            active ? 'bg-accent/70' : 'hover:bg-secondary/45'
                          )}
                        >
                          <td className="px-4 py-3">
                            <div className="font-medium text-foreground">{c.fullName}</div>
                            <div className="text-xs text-muted-foreground truncate max-w-[180px]">{c.lastCategoryName}</div>
                          </td>
                          <td className="px-3 py-3 font-mono tabular-nums text-xs text-foreground whitespace-nowrap">
                            {c.phone}
                          </td>
                          <td className="px-3 py-3 text-xs text-muted-foreground">
                            {c.tags.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                {c.tags.map((t) => (
                                  <span key={t.id} className="inline-flex items-center gap-1 whitespace-nowrap">
                                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
                                    <span className="text-foreground">{t.name}</span>
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span>-</span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-xs text-foreground">
                            {c.totalRooms}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-muted-foreground whitespace-nowrap">
                            {formatDateTime(c.lastSeenAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {/* Mobile Touch List Rows (>= 64px height) */}
                <div className="md:hidden divide-y divide-border/70">
                  {customers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => openCustomer(c.id)}
                      className="w-full text-left px-4 py-3.5 min-h-[72px] hover:bg-secondary/50 active:bg-accent/50 transition-colors cursor-pointer flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground truncate">{c.fullName}</span>
                        <span className="font-mono tabular-nums text-[11px] text-muted-foreground shrink-0">
                          {formatDate(c.lastSeenAt)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono tabular-nums text-foreground">{c.phone}</span>
                        <span aria-hidden="true">·</span>
                        <span>{c.totalRooms} รอบ</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{c.lastCategoryName}</span>
                      </div>
                      {c.tags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] pt-0.5">
                          {c.tags.map((t) => (
                            <span key={t.id} className="inline-flex items-center gap-1 text-muted-foreground">
                              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
                              <span>{t.name}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Customer Detail & Full Chat History Viewer */}
        <div
          className={cn(
            'rounded-xl border border-border bg-card flex flex-col min-h-0 overflow-hidden',
            selectedId ? 'flex' : 'hidden lg:flex'
          )}
        >
          {!selectedId ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
              <p className="text-sm font-medium text-foreground">เลือกลูกค้าจากรายชื่อเพื่อดูประวัติแชททั้งหมด</p>
              <p className="text-xs mt-1">ระบบรวมประวัติข้อความและรูปภาพครบทุกรอบของลูกค้ารายนั้นไว้ในที่เดียว</p>
            </div>
          ) : loadingDetail || !detail ? (
            <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
              กำลังโหลดประวัติแชทของลูกค้า...
            </div>
          ) : (
            <>
              <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="lg:hidden inline-flex h-10 w-10 -ml-2 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer shrink-0"
                    aria-label="กลับไปหน้ารายชื่อลูกค้า"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-foreground truncate">{detail.customer.fullName}</h2>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums">
                      <Phone className="h-3 w-3 shrink-0" />
                      <span>{detail.customer.phone}</span>
                      <span>·</span>
                      <span>{detail.pastRooms.length} รอบแชท</span>
                    </div>
                  </div>
                </div>
                {selectedListItem?.lastRoomId && (
                  <Button size="sm" variant="outline" onClick={() => onOpenInInbox(selectedListItem.lastRoomId!)}>
                    เปิดใน Inbox
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>

              {/* Inline Tag Manager */}
              {desk.tags.length > 0 && (
                <div className="px-4 py-2.5 border-b border-border bg-secondary/25 flex flex-wrap items-center gap-1.5 shrink-0">
                  <TagIcon className="h-3.5 w-3.5 text-muted-foreground mr-1" />
                  {desk.tags.map((t) => {
                    const active = detail.customer.tags.some((ct) => ct.id === t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        disabled={!canManageTags}
                        onClick={() => handleToggleTagOnCustomer(t.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-colors border',
                          canManageTags ? 'cursor-pointer' : 'cursor-default opacity-80',
                          active
                            ? 'bg-card border-primary/50 text-foreground font-medium'
                            : 'bg-transparent border-transparent text-muted-foreground hover:bg-secondary'
                        )}
                      >
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />
                        <span>{t.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Cross-Session Complete Chat Transcript */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-background/40">
                {detail.messages.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-8">ยังไม่มีข้อความสนทนา</p>
                ) : (
                  detail.messages.map((m, idx) => {
                    const prevRoomId = idx > 0 ? detail.messages[idx - 1].roomId : null;
                    const showDivider = m.roomId !== prevRoomId;
                    const roomMeta = detail.pastRooms.find((r) => r.id === m.roomId);
                    return (
                      <React.Fragment key={m.id}>
                        {showDivider && (
                          <div className="flex items-center gap-3 py-1.5 text-[11px] text-muted-foreground">
                            <div className="h-px flex-1 bg-border" />
                            <span className="whitespace-nowrap">
                              {formatDate(m.roomCreatedAt || m.createdAt)} · {m.roomCategoryName || 'สนทนา'}
                              {roomMeta ? ` · ${STATUS_LABEL[roomMeta.status]}` : ''}
                            </span>
                            <div className="h-px flex-1 bg-border" />
                          </div>
                        )}
                        {m.senderType === 'system' ? (
                          <div className="text-center text-xs text-muted-foreground">{m.content}</div>
                        ) : (
                          <div
                            className={cn(
                              'flex flex-col max-w-[85%] gap-1',
                              m.senderType === 'admin' ? 'ml-auto items-end' : 'mr-auto items-start'
                            )}
                          >
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              {m.isInternal && (
                                <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                  <Lock className="h-2.5 w-2.5" />
                                  โน้ตภายใน
                                </span>
                              )}
                              <span>
                                {m.senderName} · <span className="font-mono tabular-nums">{formatTime(m.createdAt)}</span>
                              </span>
                            </span>
                            {m.content && (
                              <div
                                className={cn(
                                  'rounded-xl px-3 py-2 text-xs sm:text-sm leading-relaxed whitespace-pre-wrap break-words',
                                  m.isInternal
                                    ? 'bg-amber-500/10 text-amber-950 dark:text-amber-100 border border-amber-500/35'
                                    : m.senderType === 'admin'
                                      ? 'bg-primary text-primary-foreground'
                                      : 'bg-card border border-border text-foreground'
                                )}
                              >
                                {m.content}
                              </div>
                            )}
                            {m.imageUrl && (
                              <img
                                src={m.imageUrl}
                                alt="ภาพประกอบแชท"
                                referrerPolicy="no-referrer"
                                onClick={() => setLightboxUrl(m.imageUrl)}
                                className="max-w-[220px] rounded-lg border border-border object-cover cursor-zoom-in"
                              />
                            )}
                            {m.attachmentUrl && (
                              m.attachmentMime?.startsWith('audio/') ? (
                                <div className="rounded-xl border border-border bg-card px-2.5 py-2 max-w-[280px]">
                                  <audio controls preload="metadata" src={m.attachmentUrl} className="w-full h-8" />
                                  {m.attachmentName && (
                                    <div className="mt-1 text-[11px] text-muted-foreground truncate">
                                      {m.attachmentName}
                                    </div>
                                  )}
                                </div>
                              ) : m.attachmentMime?.startsWith('video/') ? (
                                <video
                                  controls
                                  preload="metadata"
                                  src={m.attachmentUrl}
                                  className="max-w-[260px] max-h-[220px] rounded-lg border border-border bg-black"
                                />
                              ) : (
                                <a
                                  href={m.attachmentUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  download={m.attachmentName || undefined}
                                  className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-foreground hover:bg-secondary/60 transition-colors max-w-[280px]"
                                >
                                  <Paperclip className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span className="truncate font-medium">{m.attachmentName || 'ไฟล์แนบ'}</span>
                                  {m.attachmentSize ? (
                                    <span className="text-[11px] text-muted-foreground font-mono shrink-0">
                                      {formatAttachmentSize(m.attachmentSize)}
                                    </span>
                                  ) : null}
                                  <Download className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                </a>
                              )
                            )}
                          </div>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <Dialog
        open={exportDialogOpen}
        onClose={() => !exporting && setExportDialogOpen(false)}
        title="เลือกข้อมูลที่ต้องการส่งออก (Export ลูกค้า)"
        description={`จะส่งออกรายชื่อลูกค้าตามตัวกรองปัจจุบันทั้งหมด ${customers.length} ราย`}
        className="max-w-xl"
      >
        <div className="space-y-4">
          {/* Format Toggle */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">รูปแบบไฟล์</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setExportFormat('xlsx')}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer',
                  exportFormat === 'xlsx'
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                )}
              >
                <FileSpreadsheet className="h-4 w-4" />
                Excel (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => setExportFormat('csv')}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer',
                  exportFormat === 'csv'
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                )}
              >
                <Download className="h-4 w-4" />
                CSV (.csv)
              </button>
            </div>
          </div>

          {/* Column Selection Header & Quick Actions */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                เลือกคอลัมน์ที่ต้องการดึงออก ({selectedExportFields.length}/{CUSTOMER_EXPORT_COLUMNS.length})
              </span>
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => updateExportFields(CUSTOMER_EXPORT_COLUMNS.map((c) => c.key))}
                  className="px-2 py-1 rounded-md border border-border bg-secondary/40 hover:bg-secondary text-foreground transition-colors cursor-pointer"
                >
                  เลือกทั้งหมด
                </button>
                <button
                  type="button"
                  onClick={() => updateExportFields(['fullName', 'phone'])}
                  className="px-2 py-1 rounded-md border border-border bg-secondary/40 hover:bg-secondary text-foreground transition-colors cursor-pointer"
                >
                  เฉพาะชื่อ-เบอร์โทร
                </button>
                <button
                  type="button"
                  onClick={() => updateExportFields([])}
                  className="px-2 py-1 rounded-md border border-border bg-card hover:bg-secondary/60 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  ล้างทั้งหมด
                </button>
              </div>
            </div>

            {/* Checkbox Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {CUSTOMER_EXPORT_COLUMNS.map((col) => {
                const checked = selectedExportFields.includes(col.key);
                return (
                  <button
                    key={col.key}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggleExportField(col.key)}
                    className={cn(
                      'flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors cursor-pointer',
                      checked
                        ? 'border-primary/60 bg-primary/5'
                        : 'border-border bg-card hover:bg-secondary/40'
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
                        checked
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-input bg-background'
                      )}
                    >
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-foreground">{col.label}</span>
                      <span className="block text-[11px] text-muted-foreground leading-snug">
                        {col.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exporting !== null}
              onClick={() => setExportDialogOpen(false)}
            >
              ยกเลิก
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={exporting !== null || selectedExportFields.length === 0}
              onClick={() => handleExport(exportFormat)}
            >
              {exportFormat === 'xlsx' ? (
                <FileSpreadsheet className="h-3.5 w-3.5" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exporting
                ? 'กำลังสร้างไฟล์...'
                : `ดาวน์โหลด ${exportFormat === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)'}`}
            </Button>
          </div>
        </div>
      </Dialog>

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
