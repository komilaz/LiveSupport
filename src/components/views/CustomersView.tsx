import { ArrowLeft, ArrowUpRight, Check, Download, FileSpreadsheet, FileText, Lock, Paperclip, Pencil, Phone, Plus, Search, Tag as TagIcon, Users, X } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { Input, Select, Textarea } from '../ui/input.tsx';
import { ChannelBadge } from './inbox/InboxPanes.tsx';

const EXPORT_FIELDS_STORAGE_KEY = 'zzchat_customer_export_fields_v1';

function loadSavedExportFields(): CustomerExportField[] {
  const validKeys = new Set(CUSTOMER_EXPORT_COLUMNS.map((c) => c.key));
  const defaults = CUSTOMER_EXPORT_COLUMNS.filter((c) => c.defaultSelected).map((c) => c.key);
  try {
    const raw =
      localStorage.getItem(EXPORT_FIELDS_STORAGE_KEY) ||
      localStorage.getItem('edgedesk_customer_export_fields_v1');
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
  isActive?: boolean;
}

interface CustomerHistoryDetail {
  customer: Customer;
  pastRooms: Array<{ id: string; categoryName: string; status: RoomStatus; createdAt: number; resolvedAt: number | null }>;
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
}

const MAX_DETAIL_CACHE = 30;
const STALE_TTL_MS = 60_000;
const CUSTOMERS_PAGE_SIZE = 50;

const STATUS_LABEL: Record<RoomStatus, string> = {
  queued: 'รอรับแชต',
  active: 'กำลังดูแล',
  resolved: 'ปิดเคสแล้ว',
};

export function CustomersView({ desk, onOpenInInbox, isActive = true }: CustomersViewProps) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [channelFilter, setChannelFilter] = useState('all');
  const [tagId, setTagId] = useState('all');
  const [categoryId, setCategoryId] = useState('all');
  const [customers, setCustomers] = useState<CustomerDirectoryItem[]>([]);
  const [hasMoreCustomers, setHasMoreCustomers] = useState(false);
  const [loadingMoreCustomers, setLoadingMoreCustomers] = useState(false);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [selectedExportFields, setSelectedExportFields] = useState<CustomerExportField[]>(loadSavedExportFields);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CustomerHistoryDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingOlderDetailMsgs, setLoadingOlderDetailMsgs] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const latestCustomerReqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const listCacheRef = useRef<Map<string, { items: CustomerDirectoryItem[]; hasMore: boolean; fetchedAt: number }>>(new Map());
  const detailCacheRef = useRef<Map<string, { data: CustomerHistoryDetail; fetchedAt: number }>>(new Map());
  const wasActiveRef = useRef(isActive);
  const historyScrollRef = useRef<HTMLDivElement | null>(null);
  const pendingHistoryAnchorRef = useRef<{ customerId: string; scrollHeight: number; scrollTop: number } | null>(null);

  // Edit customer profile modal state
  const [editOpen, setEditOpen] = useState(false);
  const [editFirstName, setEditFirstName] = useState('');
  const [editLastName, setEditLastName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingCustomer, setSavingCustomer] = useState(false);

  // Quick create tag inline state
  const [quickTagOpen, setQuickTagOpen] = useState(false);
  const [quickTagName, setQuickTagName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);

  useEffect(() => {
    if (!lightboxUrl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxUrl(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxUrl]);

  useLayoutEffect(() => {
    const anchor = pendingHistoryAnchorRef.current;
    const container = historyScrollRef.current;
    if (!anchor || !detail || detail.customer.id !== anchor.customerId || !container) return;
    pendingHistoryAnchorRef.current = null;
    container.scrollTop = Math.max(0, container.scrollHeight - anchor.scrollHeight + anchor.scrollTop);
  }, [detail?.messages, detail?.customer.id]);

  const canExport = canDo(desk.currentAdmin, 'canExportCustomers');
  const canManageTags = canDo(desk.currentAdmin, 'canManageTags');

  // Debounce ONLY the free-text search input (0 ms delay on initial mount and dropdown changes)
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === debouncedQuery) return;
    const id = setTimeout(() => setDebouncedQuery(trimmed), 180);
    return () => clearTimeout(id);
  }, [query, debouncedQuery]);

  const setCachedDetail = useCallback((custId: string, data: CustomerHistoryDetail) => {
    const cache = detailCacheRef.current;
    if (cache.has(custId)) cache.delete(custId);
    cache.set(custId, { data, fetchedAt: Date.now() });
    if (cache.size > MAX_DETAIL_CACHE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
  }, []);

  const fetchList = useCallback(
    async (options?: { silent?: boolean; force?: boolean }) => {
      const cacheKey = `${debouncedQuery}|${tagId}|${categoryId}|${channelFilter}`;
      const cached = listCacheRef.current.get(cacheKey);
      const now = Date.now();

      if (cached) {
        setCustomers(cached.items);
        setHasMoreCustomers(cached.hasMore);
        setLoading(false);
        if (!options?.force && now - cached.fetchedAt < STALE_TTL_MS) {
          return;
        }
      } else if (!options?.silent) {
        setLoading(true);
      }

      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;

      try {
        setListError(null);
        const params = new URLSearchParams();
        if (debouncedQuery) params.set('q', debouncedQuery);
        if (tagId !== 'all') params.set('tagId', tagId);
        if (categoryId !== 'all') params.set('categoryId', categoryId);
        if (channelFilter !== 'all') params.set('channel', channelFilter);
        params.set('limit', String(CUSTOMERS_PAGE_SIZE + 1));
        params.set('offset', '0');
        const res = await desk.authFetch(`/api/customers?${params.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.ok) {
          const raw = (await res.json()) as CustomerDirectoryItem[];
          const hasMore = raw.length > CUSTOMERS_PAGE_SIZE;
          const items = hasMore ? raw.slice(0, CUSTOMERS_PAGE_SIZE) : raw;
          listCacheRef.current.set(cacheKey, { items, hasMore, fetchedAt: Date.now() });
          setCustomers(items);
          setHasMoreCustomers(hasMore);
        } else if (!cached) {
          const err = await res.json().catch(() => ({}));
          setListError(err.error || 'โหลดรายชื่อลูกค้าไม่สำเร็จ');
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (!cached) {
          setListError('ไม่สามารถเชื่อมต่อเพื่อโหลดรายชื่อลูกค้าได้ กรุณาลองใหม่');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [desk.authFetch, debouncedQuery, tagId, categoryId, channelFilter]
  );

  const handleLoadMoreCustomers = useCallback(async () => {
    if (loadingMoreCustomers || !hasMoreCustomers) return;
    setLoadingMoreCustomers(true);
    try {
      const params = new URLSearchParams();
      if (debouncedQuery) params.set('q', debouncedQuery);
      if (tagId !== 'all') params.set('tagId', tagId);
      if (categoryId !== 'all') params.set('categoryId', categoryId);
      if (channelFilter !== 'all') params.set('channel', channelFilter);
      params.set('limit', String(CUSTOMERS_PAGE_SIZE + 1));
      params.set('offset', String(customers.length));
      const res = await desk.authFetch(`/api/customers?${params.toString()}`);
      if (!res.ok) {
        toast.error('โหลดรายชื่อลูกค้าเพิ่มเติมไม่สำเร็จ');
        return;
      }
      const raw = (await res.json()) as CustomerDirectoryItem[];
      const hasMore = raw.length > CUSTOMERS_PAGE_SIZE;
      const pageItems = hasMore ? raw.slice(0, CUSTOMERS_PAGE_SIZE) : raw;
      const cacheKey = `${debouncedQuery}|${tagId}|${categoryId}|${channelFilter}`;
      setCustomers((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        const merged = [...prev, ...pageItems.filter((c) => !seen.has(c.id))];
        listCacheRef.current.set(cacheKey, { items: merged, hasMore, fetchedAt: Date.now() });
        return merged;
      });
      setHasMoreCustomers(hasMore);
    } catch {
      toast.error('เกิดข้อผิดพลาดในการโหลดรายชื่อลูกค้า');
    } finally {
      setLoadingMoreCustomers(false);
    }
  }, [loadingMoreCustomers, hasMoreCustomers, debouncedQuery, tagId, categoryId, channelFilter, customers.length, desk.authFetch]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  // Respect 60s SWR cache when returning to Customers tab (do NOT wipe cache & fire 21 SQL on every tab switch!)
  useEffect(() => {
    if (isActive && !wasActiveRef.current) {
      void fetchList({ silent: true, force: false });
      if (selectedId) {
        void openCustomer(selectedId, { force: false });
      }
    }
    wasActiveRef.current = isActive;
  }, [isActive, fetchList, selectedId]);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
  }, []);

  const openCustomer = async (custId: string, options?: { force?: boolean }) => {
    const reqId = ++latestCustomerReqRef.current;
    setSelectedId(custId);
    setDetailError(null);

    const cached = detailCacheRef.current.get(custId);
    const now = Date.now();
    if (cached) {
      setDetail(cached.data);
      setLoadingDetail(false);
      if (!options?.force && now - cached.fetchedAt < STALE_TTL_MS) {
        return;
      }
    } else {
      setDetail(null);
      setLoadingDetail(true);
    }

    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    try {
      const res = await desk.authFetch(`/api/customers/${encodeURIComponent(custId)}/history`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || reqId !== latestCustomerReqRef.current) return;
      if (res.ok) {
        const parsed = (await res.json().catch(() => null)) as CustomerHistoryDetail | null;
        if (parsed) {
          setCachedDetail(custId, parsed);
          setDetail(parsed);
        } else if (!cached) {
          setDetailError('ข้อมูลประวัติลูกค้าไม่ถูกต้อง');
          toast.error('โหลดประวัติลูกค้าไม่สำเร็จ');
        }
      } else if (!cached) {
        const err = await res.json().catch(() => ({}));
        const msg = err.error || 'โหลดประวัติลูกค้าไม่สำเร็จ';
        setDetailError(msg);
        toast.error(msg);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      if (reqId === latestCustomerReqRef.current && !cached) {
        const msg = 'ไม่สามารถโหลดประวัติลูกค้าได้ กรุณาลองใหม่';
        setDetailError(msg);
        toast.error(msg);
      }
    } finally {
      if (!controller.signal.aborted && reqId === latestCustomerReqRef.current) {
        setLoadingDetail(false);
      }
    }
  };

  const applyCustomerTagsLocally = (customerId: string, nextTags: Customer['tags']) => {
    setDetail((prev) => {
      if (!prev || prev.customer.id !== customerId) return prev;
      const updated: CustomerHistoryDetail = { ...prev, customer: { ...prev.customer, tags: nextTags } };
      setCachedDetail(customerId, updated);
      return updated;
    });
    setCustomers((prev) => {
      const next = prev.map((c) => (c.id === customerId ? { ...c, tags: nextTags } : c));
      const cacheKey = `${debouncedQuery}|${tagId}|${categoryId}|${channelFilter}`;
      const existingCache = listCacheRef.current.get(cacheKey);
      if (existingCache) {
        listCacheRef.current.set(cacheKey, { items: next, hasMore: existingCache.hasMore, fetchedAt: existingCache.fetchedAt });
      }
      return next;
    });
  };

  const handleLoadOlderDetailMessages = async () => {
    if (!detail || loadingOlderDetailMsgs || !detail.hasMoreMessages || detail.messages.length === 0) return;
    const custId = detail.customer.id;
    const oldest = detail.messages[0];
    const oldestTs = oldest.createdAt;
    const oldestId = oldest.id || '';
    const container = historyScrollRef.current;
    if (container) {
      pendingHistoryAnchorRef.current = {
        customerId: custId,
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      };
    }
    setLoadingOlderDetailMsgs(true);
    try {
      const res = await desk.authFetch(
        `/api/customers/${encodeURIComponent(custId)}/messages?before=${encodeURIComponent(String(oldestTs))}${oldestId ? `&beforeId=${encodeURIComponent(oldestId)}` : ''}&limit=50`
      );
      if (!res.ok) {
        pendingHistoryAnchorRef.current = null;
        toast.error('โหลดประวัติแชทก่อนหน้าไม่สำเร็จ');
        return;
      }
      const page = (await res.json().catch(() => null)) as { messages?: ChatMessage[]; hasMoreMessages?: boolean } | null;
      if (!page || !Array.isArray(page.messages)) {
        pendingHistoryAnchorRef.current = null;
        return;
      }
      setDetail((prev) => {
        if (!prev || prev.customer.id !== custId) return prev;
        const seen = new Set(prev.messages.map((m) => m.id));
        const prepended = page.messages!.filter((m) => !seen.has(m.id));
        const next: CustomerHistoryDetail = {
          ...prev,
          messages: [...prepended, ...prev.messages],
          hasMoreMessages: Boolean(page.hasMoreMessages),
        };
        setCachedDetail(custId, next);
        return next;
      });
    } catch {
      pendingHistoryAnchorRef.current = null;
      toast.error('เกิดข้อผิดพลาดในการโหลดประวัติแชท');
    } finally {
      setLoadingOlderDetailMsgs(false);
    }
  };

  const handleToggleTagOnCustomer = async (tId: string) => {
    if (!detail || !canManageTags) return;
    const customerId = detail.customer.id;
    const prevTags = detail.customer.tags;
    const exists = prevTags.some((t) => t.id === tId);
    const nextTags = exists
      ? prevTags.filter((t) => t.id !== tId)
      : [...prevTags, ...desk.tags.filter((t) => t.id === tId)];
    const nextIds = nextTags.map((t) => t.id);

    // Optimistic UI update — instant feedback without waiting for 3 sequential fetches
    applyCustomerTagsLocally(customerId, nextTags);

    const updatedTags = await desk.updateCustomerTags(customerId, nextIds);
    if (updatedTags) {
      applyCustomerTagsLocally(customerId, updatedTags);
      // Invalidate filtered tag caches if a tag filter is active
      if (tagId !== 'all') {
        void fetchList({ silent: true, force: true });
      }
    } else {
      // Revert optimistic update on error
      applyCustomerTagsLocally(customerId, prevTags);
    }
  };

  const openEditModal = () => {
    if (!detail) return;
    setEditFirstName(detail.customer.firstName || '');
    setEditLastName(detail.customer.lastName || '');
    setEditPhone(detail.customer.phone || '');
    setEditNotes(detail.customer.notes || '');
    setEditOpen(true);
  };

  const handleSaveCustomerProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const isLine = detail.customer.channelType === 'line';
    if (!editFirstName.trim() || (!isLine && !editPhone.trim())) {
      toast.error(isLine ? 'กรุณาระบุชื่อลูกค้า' : 'กรุณาระบุชื่อและเบอร์โทรศัพท์ของลูกค้า');
      return;
    }
    setSavingCustomer(true);
    try {
      const res = await desk.authFetch(`/api/customers/${encodeURIComponent(detail.customer.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: editFirstName.trim(),
          lastName: editLastName.trim(),
          phone: editPhone.trim(),
          notes: editNotes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกข้อมูลลูกค้าไม่สำเร็จ');
        return;
      }
      if (data.customer) {
        const updatedCustomer = data.customer as Customer;
        setDetail((prev) => {
          if (!prev) return prev;
          const next = { ...prev, customer: updatedCustomer };
          setCachedDetail(updatedCustomer.id, next);
          return next;
        });
        setCustomers((prev) =>
          prev.map((c) =>
            c.id === updatedCustomer.id
              ? {
                  ...c,
                  firstName: updatedCustomer.firstName,
                  lastName: updatedCustomer.lastName,
                  fullName: updatedCustomer.fullName,
                  phone: updatedCustomer.phone,
                  notes: updatedCustomer.notes,
                }
              : c
          )
        );
      }
      setEditOpen(false);
      listCacheRef.current.clear();
      void fetchList({ silent: true, force: true });
      toast.success('บันทึกข้อมูลลูกค้าเรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถบันทึกข้อมูลลูกค้าได้ กรุณาลองใหม่');
    } finally {
      setSavingCustomer(false);
    }
  };

  const handleQuickCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTags || !quickTagName.trim()) return;
    setCreatingTag(true);
    try {
      const res = await desk.authFetch('/api/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: quickTagName.trim(), color: '#4F46E5' }),
      });
      const created = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(created.error || 'สร้างแท็กไม่สำเร็จ');
        return;
      }
      setQuickTagName('');
      setQuickTagOpen(false);
      if (!desk.connected) {
        await desk.refreshTags();
      }
      if (detail && created.id) {
        const nextTags = [...detail.customer.tags, created];
        applyCustomerTagsLocally(detail.customer.id, nextTags);
        const updatedTags = await desk.updateCustomerTags(
          detail.customer.id,
          nextTags.map((t) => t.id)
        );
        if (updatedTags) {
          applyCustomerTagsLocally(detail.customer.id, updatedTags);
        }
      }
      toast.success('สร้างและติดแท็กให้ลูกค้าเรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถสร้างแท็กได้ กรุณาลองใหม่');
    } finally {
      setCreatingTag(false);
    }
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

  const handleExport = async () => {
    if (!canExport) return;
    if (selectedExportFields.length === 0) {
      toast.error('กรุณาเลือกข้อมูลอย่างน้อย 1 คอลัมน์ก่อนส่งออก');
      return;
    }
    setExporting(true);
    try {
      const orderedFields = CUSTOMER_EXPORT_COLUMNS.map((c) => c.key).filter((k) =>
        selectedExportFields.includes(k)
      );
      const params = new URLSearchParams({
        format: 'csv',
        fields: orderedFields.join(','),
      });
      if (query.trim()) params.set('q', query.trim());
      if (tagId !== 'all') params.set('tagId', tagId);
      if (categoryId !== 'all') params.set('categoryId', categoryId);
      if (channelFilter !== 'all') params.set('channel', channelFilter);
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
      a.download = `zzchat-customers-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportDialogOpen(false);
      toast.success(`ส่งออกรายชื่อลูกค้า (${orderedFields.length} คอลัมน์) เป็นไฟล์ .CSV เรียบร้อยแล้ว`);
    } catch (err: any) {
      toast.error(err.message || 'ส่งออกไฟล์ไม่สำเร็จ');
    } finally {
      setExporting(false);
    }
  };

  const selectedListItem = customers.find((c) => c.id === selectedId) || null;

  return (
    <div className="flex flex-col h-full min-h-0 space-y-4">
      {/* Header & Filters */}
      <div className={cn('space-y-3 shrink-0', selectedId ? 'hidden 2xl:block' : 'block')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">รายชื่อลูกค้าและประวัติแชท</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              ดูรายชื่อลูกค้าทั้งหมด ชื่อ-นามสกุล เบอร์โทร แท็กสถานะ เปิดอ่านแชทเก่ารายคน และเลือกคอลัมน์ส่งออกไฟล์ CSV (เปิดใน Excel ได้ทันที)
            </p>
          </div>

          {canExport && (
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Button
                size="sm"
                disabled={exporting}
                onClick={() => setExportDialogOpen(true)}
                className="flex-1 sm:flex-none h-9"
              >
                <Download className="h-3.5 w-3.5" />
                ส่งออก CSV
              </Button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_180px_160px_160px] gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหาชื่อ-สกุล, ชื่อ LINE, เบอร์โทร หรือแท็ก..."
              className="pl-9 h-10 sm:h-9"
            />
          </div>
          <Select value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)} className="h-10 sm:h-9">
            <option value="all">ทุกช่องทาง</option>
            <option value="web">แชตหน้าเว็บ (Web)</option>
            <option value="line">LINE OA ทั้งหมด</option>
            {desk.lineChannels.map((ch) => (
              <option key={ch.id} value={`line:${ch.id}`}>
                LINE · {ch.name}
              </option>
            ))}
          </Select>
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

      {/* Master-Detail Responsive Grid (2 columns from 2xl: so 1280px laptops get spacious uncramped table) */}
      <div className="flex-1 min-h-0 grid grid-cols-1 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4">
        {/* Customer Directory List */}
        <div
          className={cn(
            'rounded-xl border border-border bg-card flex flex-col min-h-0 min-w-0 overflow-hidden',
            selectedId ? 'hidden 2xl:flex' : 'flex'
          )}
        >
          <div className="px-4 py-3 border-b border-border flex items-center justify-between text-xs text-muted-foreground">
            <span>รายชื่อลูกค้าทั้งหมด</span>
            <span className="font-mono tabular-nums">{customers.length}{hasMoreCustomers ? '+' : ''} ราย</span>
          </div>

          <div className="flex-1 overflow-auto">
            {loading ? (
              <div className="p-6 text-xs text-muted-foreground">กำลังโหลดรายชื่อลูกค้า...</div>
            ) : listError ? (
              <div className="flex flex-col items-center justify-center py-16 px-6 text-center space-y-3">
                <p className="text-sm font-medium text-foreground">{listError}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => fetchList({ force: true })}>
                  ลองโหลดใหม่
                </Button>
              </div>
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
                            <div className="flex items-center gap-2">
                              {c.avatarUrl && (
                                <img
                                  src={c.avatarUrl}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  referrerPolicy="no-referrer"
                                  className="h-7 w-7 rounded-full object-cover border border-border shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-medium text-foreground truncate">{c.fullName}</span>
                                  <ChannelBadge
                                    channelType={c.channelType}
                                    lineChannelName={c.lineChannelName}
                                    lineChannelColor={c.lineChannelColor}
                                    compact={desk.lineChannels.length <= 1}
                                  />
                                </div>
                                <div className="text-xs text-muted-foreground truncate max-w-[200px]">
                                  {c.notes ? c.notes : c.lineDisplayName && c.lineDisplayName !== c.fullName ? `LINE: ${c.lineDisplayName}` : c.lastCategoryName}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3 font-mono tabular-nums text-xs text-foreground whitespace-nowrap">
                            {c.phone || <span className="text-muted-foreground">-</span>}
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
                        <div className="flex items-center gap-1.5 min-w-0">
                          {c.avatarUrl && (
                            <img
                              src={c.avatarUrl}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-5 w-5 rounded-full object-cover border border-border shrink-0"
                            />
                          )}
                          <span className="text-sm font-semibold text-foreground truncate">{c.fullName}</span>
                          <ChannelBadge
                            channelType={c.channelType}
                            lineChannelName={c.lineChannelName}
                            lineChannelColor={c.lineChannelColor}
                            compact={desk.lineChannels.length <= 1}
                          />
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-muted-foreground shrink-0">
                          {formatDate(c.lastSeenAt)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono tabular-nums text-foreground">{c.phone || 'ยังไม่ระบุเบอร์'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{c.totalRooms} รอบ</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{c.lastCategoryName}</span>
                      </div>
                      {c.notes && (
                        <div className="text-xs text-muted-foreground truncate pt-0.5">{c.notes}</div>
                      )}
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
                {hasMoreCustomers && (
                  <div className="p-3 border-t border-border/70 flex justify-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={loadingMoreCustomers}
                      onClick={handleLoadMoreCustomers}
                      className="text-xs"
                    >
                      {loadingMoreCustomers ? 'กำลังโหลดเพิ่มเติม...' : 'โหลดลูกค้าเพิ่มเติม'}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Customer Detail & Full Chat History Viewer */}
        <div
          className={cn(
            'rounded-xl border border-border bg-card flex flex-col min-h-0 min-w-0 overflow-hidden',
            selectedId ? 'flex' : 'hidden 2xl:flex'
          )}
        >
          {!selectedId ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted-foreground">
              <p className="text-sm font-medium text-foreground">เลือกลูกค้าจากรายชื่อเพื่อดูประวัติแชตทั้งหมด</p>
              <p className="text-xs mt-1">ระบบรวมประวัติข้อความและรูปภาพครบทุกรอบของลูกค้ารายนั้นไว้ในที่เดียว</p>
            </div>
          ) : loadingDetail ? (
            <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
              กำลังโหลดประวัติแชตของลูกค้า...
            </div>
          ) : !detail ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
              <p className="text-sm font-medium text-foreground">{detailError || 'ไม่สามารถโหลดประวัติลูกค้าได้'}</p>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setSelectedId(null)} className="2xl:hidden">
                  กลับหน้ารายชื่อ
                </Button>
                                <Button type="button" size="sm" variant="outline" onClick={() => openCustomer(selectedId, { force: true })}>
                                  ลองโหลดใหม่
                                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="2xl:hidden inline-flex h-10 w-10 -ml-2 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer shrink-0"
                    aria-label="กลับไปหน้ารายชื่อลูกค้า"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  {detail.customer.avatarUrl && (
                    <img
                      src={detail.customer.avatarUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-9 w-9 rounded-full object-cover border border-border shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="text-sm font-semibold text-foreground truncate">{detail.customer.fullName}</h2>
                      <ChannelBadge
                        channelType={detail.customer.channelType}
                        lineChannelName={detail.customer.lineChannelName}
                        lineChannelColor={detail.customer.lineChannelColor}
                      />
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums">
                      <Phone className="h-3 w-3 shrink-0" />
                      <span>{detail.customer.phone || 'ยังไม่ระบุเบอร์โทร'}</span>
                      <span>·</span>
                      <span>{detail.pastRooms.length} รอบแชท</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button size="sm" variant="outline" onClick={openEditModal} className="h-9 px-2.5 sm:px-3">
                    <Pencil className="h-3.5 w-3.5" />
                    <span>แก้ไขข้อมูล</span>
                  </Button>
                  {selectedListItem?.lastRoomId && (
                    <Button size="sm" variant="outline" onClick={() => onOpenInInbox(selectedListItem.lastRoomId!)} className="h-9 px-2.5 sm:px-3">
                      <span className="hidden sm:inline">เปิดใน Inbox</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>

              {/* Customer Notes Summary */}
              {detail.customer.notes && (
                <div className="px-4 py-2.5 border-b border-border bg-secondary/15 flex items-start justify-between gap-2 shrink-0">
                  <div className="flex items-start gap-2 min-w-0 text-xs">
                    <FileText className="h-3.5 w-3.5 text-muted-foreground mt-0.5 shrink-0" />
                    <p className="text-foreground whitespace-pre-wrap break-words leading-relaxed">
                      {detail.customer.notes}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={openEditModal}
                    className="text-[11px] text-primary hover:underline shrink-0 cursor-pointer"
                  >
                    แก้ไข
                  </button>
                </div>
              )}

              {/* Inline Tag Manager (always accessible even when case is resolved) */}
              <div className="px-4 py-2.5 border-b border-border bg-secondary/25 space-y-2 shrink-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <TagIcon className="h-3.5 w-3.5 text-muted-foreground mr-0.5 shrink-0" />
                  {desk.tags.length === 0 ? (
                    <span className="text-xs text-muted-foreground">ยังไม่มีแท็กสถานะในระบบ</span>
                  ) : (
                    desk.tags.map((t) => {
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
                              ? 'bg-card border-primary/60 text-foreground font-medium shadow-xs'
                              : 'bg-transparent border-border/60 text-muted-foreground hover:bg-secondary'
                          )}
                        >
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />
                          <span>{t.name}</span>
                          {active && <Check className="h-3 w-3 text-primary" />}
                        </button>
                      );
                    })
                  )}
                  {canManageTags && !quickTagOpen && (
                    <button
                      type="button"
                      onClick={() => setQuickTagOpen(true)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs border border-dashed border-border text-muted-foreground hover:text-foreground hover:border-primary/50 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      <span>สร้างแท็ก</span>
                    </button>
                  )}
                </div>

                {canManageTags && quickTagOpen && (
                  <form onSubmit={handleQuickCreateTag} className="flex items-center gap-1.5 max-w-xs">
                    <Input
                      value={quickTagName}
                      onChange={(e) => setQuickTagName(e.target.value)}
                      placeholder="ชื่อแท็กใหม่ เช่น VIP, รอโอนเงิน"
                      className="h-8 text-xs"
                      maxLength={40}
                      autoFocus
                    />
                    <Button type="submit" size="sm" disabled={creatingTag || !quickTagName.trim()} className="h-8 px-2.5 text-xs">
                      เพิ่ม
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setQuickTagOpen(false)} className="h-8 px-2 text-xs">
                      ยกเลิก
                    </Button>
                  </form>
                )}
              </div>

              {/* Cross-Session Complete Chat Transcript */}
              <div ref={historyScrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-background/40">
                {detail.hasMoreMessages && (
                  <div className="flex justify-center pb-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={loadingOlderDetailMsgs}
                      onClick={handleLoadOlderDetailMessages}
                      className="h-7 rounded-full text-xs"
                    >
                      {loadingOlderDetailMsgs ? 'กำลังโหลดข้อความก่อนหน้า...' : 'โหลดข้อความก่อนหน้า'}
                    </Button>
                  </div>
                )}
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
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                onClick={() => setLightboxUrl(m.imageUrl)}
                                className="max-w-[220px] rounded-lg border border-border object-cover cursor-zoom-in"
                              />
                            )}
                            {m.attachmentUrl && (
                              m.attachmentMime?.startsWith('audio/') ? (
                                <div className="rounded-xl border border-border bg-card px-2.5 py-2 max-w-[280px] space-y-1">
                                  <audio controls preload="metadata" src={m.attachmentUrl} className="w-full" />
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

      {/* Edit Customer Profile Dialog */}
      <Dialog
        open={editOpen}
        onClose={() => !savingCustomer && setEditOpen(false)}
        title="แก้ไขข้อมูลลูกค้า"
        description="แก้ไขชื่อ นามสกุล เบอร์โทรศัพท์ และรายละเอียดเพิ่มเติมของลูกค้า (ใช้ได้แม้ปิดเคสแล้ว)"
      >
        <form onSubmit={handleSaveCustomerProfile} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ชื่อ</label>
              <Input
                value={editFirstName}
                onChange={(e) => setEditFirstName(e.target.value)}
                required
                maxLength={80}
                placeholder="ชื่อจริงลูกค้า"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">นามสกุล</label>
              <Input
                value={editLastName}
                onChange={(e) => setEditLastName(e.target.value)}
                maxLength={80}
                placeholder="นามสกุลลูกค้า"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              เบอร์โทรศัพท์ {detail?.customer.channelType === 'line' ? '(ไม่บังคับสำหรับลูกค้า LINE)' : ''}
            </label>
            <Input
              value={editPhone}
              onChange={(e) => setEditPhone(e.target.value)}
              required={detail?.customer.channelType !== 'line'}
              maxLength={40}
              placeholder="เช่น 081-234-5678"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">รายละเอียดลูกค้า / หมายเหตุเพิ่มเติม</label>
            <Textarea
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              rows={4}
              maxLength={2000}
              placeholder="เช่น ที่อยู่จัดส่ง, ข้อมูลใบกำกับภาษี, รหัสสมาชิก, ความต้องการพิเศษ..."
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" disabled={savingCustomer} onClick={() => setEditOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" size="sm" disabled={savingCustomer}>
              {savingCustomer ? 'กำลังบันทึก...' : 'บันทึกข้อมูลลูกค้า'}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={exportDialogOpen}
        onClose={() => !exporting && setExportDialogOpen(false)}
        title="เลือกข้อมูลที่ต้องการส่งออกเป็น CSV"
        description={`จะส่งออกรายชื่อลูกค้าตามตัวกรองปัจจุบันทั้งหมด ${customers.length}${hasMoreCustomers ? '+' : ''} ราย (รองรับภาษาไทยใน Excel / Google Sheets)`}
        className="max-w-xl"
      >
        <div className="space-y-4">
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
              disabled={exporting}
              onClick={() => setExportDialogOpen(false)}
            >
              ยกเลิก
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={exporting || selectedExportFields.length === 0}
              onClick={handleExport}
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'กำลังสร้างไฟล์...' : 'ดาวน์โหลด CSV (.csv)'}
            </Button>
          </div>
        </div>
      </Dialog>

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
