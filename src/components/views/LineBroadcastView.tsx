import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  ImagePlus,
  Megaphone,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { getAccessibleSolidColor } from '../../lib/branding.ts';
import { prepareImageForLine } from '../../lib/lineImagePrep.ts';
import { cn, formatDateTime } from '../../lib/utils.ts';
import type { LineBroadcastBlock, LineBroadcastMode, LineBroadcastRecord } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Select, Textarea } from '../ui/input.tsx';

interface TestRecipient {
  id: string;
  fullName: string;
  lineDisplayName: string;
  lineUserId: string;
  avatarUrl: string | null;
}

const MAX_BLOCKS = 5;

export function LineBroadcastView({
  desk,
  isActive = true,
  onGoToLineSettings,
}: {
  desk: LiveDeskState;
  isActive?: boolean;
  onGoToLineSettings?: () => void;
}) {
  const channels = desk.lineChannels;
  const activeChannels = useMemo(() => channels.filter((c) => c.enabled), [channels]);

  const [selectedChannelId, setSelectedChannelId] = useState<string>(() => activeChannels[0]?.id || channels[0]?.id || '');
  const [mode, setMode] = useState<LineBroadcastMode>('broadcast');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [blocks, setBlocks] = useState<LineBroadcastBlock[]>([
    { id: 'lbb_init_1', type: 'text', content: '' },
  ]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  // Audience preview
  const [previewCount, setPreviewCount] = useState<number>(0);
  const [previewChunks, setPreviewChunks] = useState<number>(1);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Test send modal
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testRecipients, setTestRecipients] = useState<TestRecipient[]>([]);
  const [selectedTestUserId, setSelectedTestUserId] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  // Send confirmation modal
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);

  // History
  const [historyFilterChannelId, setHistoryFilterChannelId] = useState<string>('all');
  const [history, setHistory] = useState<LineBroadcastRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const previewAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);
  const lastHistoryFetchRef = useRef<{ filter: string; at: number }>({ filter: '', at: 0 });

  // Reset test recipient whenever selected LINE OA changes (prevents sending test to user ID from previous OA!)
  useEffect(() => {
    setSelectedTestUserId('');
    setTestRecipients([]);
  }, [selectedChannelId]);

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      historyAbortRef.current?.abort();
    };
  }, []);

  // Keep selectedChannelId valid
  useEffect(() => {
    if (!selectedChannelId && (activeChannels[0] || channels[0])) {
      setSelectedChannelId((activeChannels[0] || channels[0]).id);
    } else if (selectedChannelId && !channels.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId((activeChannels[0] || channels[0])?.id || '');
    }
  }, [channels, activeChannels, selectedChannelId]);

  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || null,
    [channels, selectedChannelId]
  );

  const loadHistory = useCallback(async (force = false) => {
    const now = Date.now();
    if (
      !force &&
      lastHistoryFetchRef.current.filter === historyFilterChannelId &&
      now - lastHistoryFetchRef.current.at < 30_000
    ) {
      return;
    }
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    setLoadingHistory(true);
    try {
      const qs = historyFilterChannelId !== 'all' ? `?lineChannelId=${encodeURIComponent(historyFilterChannelId)}` : '';
      const res = await desk.authFetch(`/api/line/broadcasts${qs}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.ok) {
        const data = (await res.json()) as LineBroadcastRecord[];
        if (Array.isArray(data)) {
          setHistory(data);
          lastHistoryFetchRef.current = { filter: historyFilterChannelId, at: Date.now() };
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      toast.error('ไม่สามารถโหลดประวัติการส่งบรอดแคสต์ได้');
    } finally {
      if (!controller.signal.aborted) {
        setLoadingHistory(false);
      }
    }
  }, [desk.authFetch, historyFilterChannelId]);

  const loadPreview = useCallback(async () => {
    if (!selectedChannelId) return;
    // Broadcast mode targets all OA followers directly — no need to query multicast preview endpoint
    if (mode === 'broadcast') {
      previewAbortRef.current?.abort();
      setPreviewCount(selectedChannel?.followerCount ?? 0);
      setPreviewChunks(1);
      setLoadingPreview(false);
      return;
    }
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setLoadingPreview(true);
    try {
      const res = await desk.authFetch('/api/line/broadcast/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          lineChannelId: selectedChannelId,
          mode,
          targetTagIds: selectedTagIds,
        }),
      });
      if (controller.signal.aborted) return;
      if (res.ok) {
        const data = await res.json();
        setPreviewCount(Number(data.recipientsCount || 0));
        setPreviewChunks(Number(data.chunksNeeded || 1));
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
    } finally {
      if (!controller.signal.aborted) {
        setLoadingPreview(false);
      }
    }
  }, [desk.authFetch, selectedChannelId, selectedChannel?.followerCount, mode, selectedTagIds]);

  useEffect(() => {
    if (!isActive) return;
    void loadHistory();
  }, [isActive, loadHistory]);

  useEffect(() => {
    if (!isActive || !selectedChannelId) return;
    void loadPreview();
  }, [isActive, selectedChannelId, loadPreview]);

  const validBlocks = useMemo(
    () =>
      blocks.filter((b) => (b.type === 'text' ? Boolean(b.content?.trim()) : Boolean(b.imageUrl))).slice(0, MAX_BLOCKS),
    [blocks]
  );

  const toggleTag = (tid: string) => {
    setSelectedTagIds((prev) => (prev.includes(tid) ? prev.filter((id) => id !== tid) : [...prev, tid]));
  };

  const addTextBlock = () => {
    if (blocks.length >= MAX_BLOCKS) {
      toast.error(`ส่งได้สูงสุด ${MAX_BLOCKS} บล็อกต่อ 1 รอบบรอดแคสต์`);
      return;
    }
    setBlocks((prev) => [...prev, { id: `lbb_t_${Date.now()}`, type: 'text', content: '' }]);
  };

  const handleUploadBlockImage = async (file: File) => {
    if (blocks.length >= MAX_BLOCKS) {
      toast.error(`ส่งได้สูงสุด ${MAX_BLOCKS} บล็อกต่อ 1 รอบบรอดแคสต์`);
      return;
    }
    setUploadingImage(true);
    try {
      const prepared = await prepareImageForLine(file);
      const fd = new FormData();
      fd.append('file', prepared);
      fd.append('purpose', 'branding');
      const res = await desk.authFetch('/api/uploads', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'อัปโหลดรูปภาพไม่สำเร็จ');
      if (!data.isImage) throw new Error('กรุณาเลือกไฟล์รูปภาพ (JPG, PNG)');
      setBlocks((prev) => [...prev, { id: `lbb_i_${Date.now()}`, type: 'image', imageUrl: data.url }]);
      toast.success('เพิ่มรูปภาพในชุดบรอดแคสต์แล้ว');
    } catch (err: any) {
      toast.error(err.message || 'อัปโหลดรูปภาพไม่สำเร็จ');
    } finally {
      setUploadingImage(false);
    }
  };

  const moveBlock = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= blocks.length) return;
    setBlocks((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const removeBlock = (id: string) => {
    setBlocks((prev) => {
      const next = prev.filter((b) => b.id !== id);
      return next.length > 0 ? next : [{ id: `lbb_t_${Date.now()}`, type: 'text', content: '' }];
    });
  };

  const openTestSendModal = async () => {
    if (!selectedChannelId || validBlocks.length === 0) {
      toast.error('กรุณาเลือกบัญชี LINE OA และใส่ข้อความหรือรูปภาพอย่างน้อย 1 รายการ');
      return;
    }
    setTestModalOpen(true);
    try {
      const res = await desk.authFetch(`/api/line/channels/${encodeURIComponent(selectedChannelId)}/test-recipients`);
      if (res.ok) {
        const list = (await res.json()) as TestRecipient[];
        setTestRecipients(list);
        setSelectedTestUserId((prev) =>
          list.some((r) => r.lineUserId === prev) ? prev : list[0]?.lineUserId || ''
        );
      }
    } catch {
      toast.error('ไม่สามารถโหลดรายชื่อผู้รับทดสอบได้');
    }
  };

  const handleSendTest = async () => {
    if (!selectedChannelId || !selectedTestUserId) {
      toast.error('กรุณาเลือกผู้รับทดสอบ');
      return;
    }
    setSendingTest(true);
    try {
      const res = await desk.authFetch('/api/line/broadcast/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lineChannelId: selectedChannelId,
          lineUserId: selectedTestUserId,
          blocks: validBlocks,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ส่งข้อความทดสอบไม่สำเร็จ');
        return;
      }
      setTestModalOpen(false);
      toast.success('ส่งข้อความทดสอบไปยัง LINE เรียบร้อยแล้ว กรุณาตรวจสอบในแอป LINE');
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถส่งข้อความทดสอบได้');
    } finally {
      setSendingTest(false);
    }
  };

  const handleConfirmSend = async () => {
    if (!selectedChannelId || validBlocks.length === 0) return;
    setSending(true);
    try {
      const res = await desk.authFetch('/api/line/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lineChannelId: selectedChannelId,
          mode,
          targetTagIds: mode === 'multicast' ? selectedTagIds : [],
          blocks: validBlocks,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ส่งข้อความบรอดแคสต์ไม่สำเร็จ');
        return;
      }
      setConfirmOpen(false);
      setBlocks([{ id: `lbb_t_${Date.now()}`, type: 'text', content: '' }]);
      await Promise.all([loadHistory(true), !desk.connected ? desk.refreshLineChannels() : Promise.resolve()]);
      if (mode === 'broadcast') {
        toast.success(`ส่ง Broadcast ผ่าน "${selectedChannel?.name}" เรียบร้อยแล้ว`);
      } else if (data.queued) {
        toast.info(
          `นำเข้าคิวส่ง Multicast จำนวน ${Number(data.sentRecipients || 0).toLocaleString()} รายแล้ว กำลังทยอยส่งเบื้องหลัง...`
        );
      } else {
        toast.success(
          `ส่ง Multicast สำเร็จ ${Number(data.sentRecipients || 0).toLocaleString()} ราย${data.failedChunks ? ` (บางรอบไม่สำเร็จ ${data.failedChunks} รอบ)` : ''}`
        );
      }
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง กรุณาตรวจสอบประวัติการส่งก่อนลองใหม่');
    } finally {
      setSending(false);
    }
  };

  if (channels.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card p-10 text-center space-y-3 max-w-lg mx-auto my-8">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-[var(--line-tint)] text-[var(--line-text)] flex items-center justify-center">
          <Megaphone className="h-6 w-6" />
        </div>
        <h2 className="text-base font-semibold text-foreground">ยังไม่ได้เชื่อมต่อบัญชี LINE OA</h2>
        <p className="text-xs text-muted-foreground leading-relaxed">
          กรุณาเพิ่มการเชื่อมต่อ LINE Official Account ในหน้าตั้งค่าก่อนจึงจะสามารถส่งข้อความ Broadcast หรือ Multicast ได้ครับ
        </p>
        {onGoToLineSettings && (
          <Button type="button" size="sm" onClick={onGoToLineSettings}>
            ไปตั้งค่าเชื่อมต่อ LINE OA
          </Button>
        )}
      </div>
    );
  }

  const quotaRemaining =
    selectedChannel?.quotaType === 'limited' && selectedChannel.quotaLimit != null && selectedChannel.quotaUsed != null
      ? Math.max(0, selectedChannel.quotaLimit - selectedChannel.quotaUsed)
      : null;

  return (
    <div className="space-y-5 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-[var(--line-text)]" />
            <span>บรอดแคสต์ข้อความ LINE OA (Broadcast & Multicast)</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            ส่งข้อความหรือรูปโปรโมชั่นหาผู้ติดตามทุกคน (Broadcast) หรือเจาะจงตามแท็กลูกค้าใน ZZChat (Multicast แบ่งรอบอัตโนมัติ 500 คน/รอบ)
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => { void loadHistory(true); void desk.refreshLineChannels(); }}>
          <RefreshCw className="h-3.5 w-3.5" />
          อัปเดตข้อมูล
        </Button>
      </div>

      {/* Main Composer + Mobile Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.4fr)_340px] gap-5 items-start">
        {/* Left: Target OA + Audience + 5-Block Composer */}
        <div className="space-y-4">
          {/* Step 1: Select LINE OA Account */}
          <div className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">1. เลือกบัญชี LINE OA ที่ต้องการส่งออก</h2>
              <span className="text-[11px] text-muted-foreground">แยกโควต้าและรายชื่อผู้ติดตามตามแต่ละบัญชี</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {channels.map((ch) => {
                const active = ch.id === selectedChannelId;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSelectedChannelId(ch.id)}
                    className={cn(
                      'flex items-center gap-3 p-3 rounded-xl border text-left transition-colors cursor-pointer',
                      active ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/30' : 'border-border hover:bg-secondary/40',
                      !ch.enabled && 'opacity-60'
                    )}
                  >
                    <div className="relative h-9 w-9 rounded-lg border border-border bg-secondary/40 flex items-center justify-center overflow-hidden shrink-0">
                      {ch.botPictureUrl ? (
                        <img src={ch.botPictureUrl} alt={ch.name} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                      ) : (
                        <span
                          className="text-[10px] font-bold text-white px-1 rounded"
                          style={{ backgroundColor: getAccessibleSolidColor(ch.badgeColor || '#058B3E') }}
                        >
                          LINE
                        </span>
                      )}
                      <span
                        className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card"
                        style={{ backgroundColor: ch.badgeColor }}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-foreground truncate">{ch.name}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {ch.botBasicId || 'LINE OA'} · ผู้ติดตามในระบบ {(ch.followerCount ?? 0).toLocaleString()} ราย
                      </div>
                      {ch.quotaType === 'limited' && ch.quotaLimit != null && (
                        <div className="text-[10.5px] font-mono text-muted-foreground mt-0.5">
                          โควต้าใช้ไป {(ch.quotaUsed ?? 0).toLocaleString()} / {ch.quotaLimit.toLocaleString()}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 2: Select Mode & Audience */}
          <div className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5">
            <h2 className="text-sm font-semibold text-foreground">2. เลือกรูปแบบกลุ่มเป้าหมาย</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode('broadcast')}
                className={cn(
                  'p-3.5 rounded-xl border text-left space-y-1 transition-colors cursor-pointer',
                  mode === 'broadcast' ? 'border-primary bg-primary/[0.04]' : 'border-border hover:bg-secondary/40'
                )}
              >
                <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Megaphone className="h-3.5 w-3.5 text-[var(--line-text)]" />
                  <span>Broadcast — ส่งหาผู้ติดตามทุกคนใน OA</span>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  ส่งถึงเพื่อนทุกคนของ LINE OA นี้ทันที <strong className="text-foreground">ใช้ได้แม้เป็นบัญชีโล่เทา</strong> โดยไม่ต้องมีรายชื่อครบในฐานข้อมูล
                </p>
              </button>

              <button
                type="button"
                onClick={() => setMode('multicast')}
                className={cn(
                  'p-3.5 rounded-xl border text-left space-y-1 transition-colors cursor-pointer',
                  mode === 'multicast' ? 'border-primary bg-primary/[0.04]' : 'border-border hover:bg-secondary/40'
                )}
              >
                <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <TagIcon className="h-3.5 w-3.5 text-primary" />
                  <span>Multicast — ส่งเจาะจงตามแท็กลูกค้า</span>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  เลือกส่งเฉพาะกลุ่มลูกค้าที่ติดแท็กใน ZZChat (คัดคนบล็อกออกอัตโนมัติ + แบ่งรอบยิงทีละ 500 คน)
                </p>
              </button>
            </div>

            {mode === 'multicast' && (
              <div className="rounded-lg border border-border bg-secondary/20 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">เลือกแท็กลูกค้า (ไม่เลือกเลย = ส่งหาลูกค้า LINE ทุกคนในฐานข้อมูลของ OA นี้)</span>
                  {selectedTagIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedTagIds([])}
                      className="text-[11px] text-primary hover:underline cursor-pointer"
                    >
                      ล้างแท็ก
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {desk.tags.length === 0 ? (
                    <span className="text-xs text-muted-foreground">ยังไม่มีแท็กในระบบ</span>
                  ) : (
                    desk.tags.map((t) => {
                      const active = selectedTagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => toggleTag(t.id)}
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors',
                            active
                              ? 'bg-primary text-primary-foreground border-primary font-medium'
                              : 'bg-card border-border text-foreground hover:bg-secondary'
                          )}
                        >
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: active ? '#fff' : t.color }} />
                          <span>{t.name}</span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="pt-1 border-t border-border/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground inline-flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" />
                    ผู้รับเป้าหมายที่ตรงเงื่อนไข:
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-foreground">
                    {loadingPreview ? 'กำลังคำนวณ...' : `${previewCount.toLocaleString()} ราย (${previewChunks} รอบยิง)`}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Step 3: 5-Block Composer */}
          <div className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">3. สร้างเนื้อหาบรอดแคสต์ (สูงสุด 5 บล็อก)</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  ตามกฎ LINE API การส่งสูงสุด 5 บล็อกในรอบเดียวกันนับเป็น <strong>1 โควต้าต่อผู้รับ 1 คน</strong> เท่านั้น
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={imgInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      void handleUploadBlockImage(f);
                      e.target.value = '';
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={blocks.length >= MAX_BLOCKS}
                  onClick={addTextBlock}
                  className="h-8 text-xs"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  เพิ่มข้อความ
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={blocks.length >= MAX_BLOCKS || uploadingImage}
                  onClick={() => imgInputRef.current?.click()}
                  className="h-8 text-xs"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  {uploadingImage ? 'กำลังอัปโหลด...' : 'เพิ่มรูปภาพ'}
                </Button>
              </div>
            </div>

            <div className="space-y-2.5">
              {blocks.map((block, idx) => (
                <div key={block.id} className="rounded-xl border border-border bg-secondary/15 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-muted-foreground">
                      บล็อกที่ {idx + 1} · {block.type === 'text' ? 'ข้อความ' : 'รูปภาพ'}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        disabled={idx === 0}
                        onClick={() => moveBlock(idx, -1)}
                        aria-label="เลื่อนขึ้น"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        disabled={idx === blocks.length - 1}
                        onClick={() => moveBlock(idx, 1)}
                        aria-label="เลื่อนลง"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => removeBlock(block.id)}
                        aria-label="ลบบล็อก"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  </div>
                  {block.type === 'text' ? (
                    <Textarea
                      value={block.content || ''}
                      onChange={(e) =>
                        setBlocks((prev) =>
                          prev.map((b) => (b.id === block.id ? { ...b, content: e.target.value } : b))
                        )
                      }
                      rows={3}
                      maxLength={5000}
                      placeholder="พิมพ์ข้อความโปรโมชั่นหรือข่าวสารที่ต้องการส่งถึงลูกค้า LINE..."
                    />
                  ) : (
                    <div className="flex items-center gap-3">
                      <img
                        src={block.imageUrl}
                        alt="รูปบรอดแคสต์"
                        className="h-24 w-24 rounded-lg border border-border object-cover bg-card"
                      />
                      <div className="text-[11px] text-muted-foreground">
                        ปรับรูปแบบเป็น JPEG/PNG รองรับแอป LINE เรียบร้อยแล้ว
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!selectedChannel?.enabled || validBlocks.length === 0}
                onClick={openTestSendModal}
              >
                <Sparkles className="h-3.5 w-3.5" />
                ส่งทดสอบเข้า LINE ตัวเอง
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={
                  !selectedChannel?.enabled ||
                  validBlocks.length === 0 ||
                  (mode === 'multicast' && previewCount === 0)
                }
                onClick={() => setConfirmOpen(true)}
                className="bg-[var(--line-solid)] hover:brightness-95 text-white"
              >
                <Send className="h-3.5 w-3.5" />
                {mode === 'broadcast' ? 'ส่ง Broadcast ถึงทุกคนใน OA' : `ส่ง Multicast (${previewCount.toLocaleString()} ราย)`}
              </Button>
            </div>
          </div>
        </div>

        {/* Right: Mobile LINE Chat Preview */}
        <div className="rounded-2xl border border-border bg-card overflow-hidden sticky top-4">
          <div className="px-4 py-3 bg-[#243447] text-white flex items-center gap-2.5">
            {selectedChannel?.botPictureUrl ? (
              <img src={selectedChannel.botPictureUrl} alt="" className="h-7 w-7 rounded-full object-cover" referrerPolicy="no-referrer" />
            ) : (
              <span
                className="h-7 w-7 rounded-full text-[10px] font-bold flex items-center justify-center"
                style={{ backgroundColor: getAccessibleSolidColor(selectedChannel?.badgeColor || '#058B3E') }}
              >
                OA
              </span>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate">{selectedChannel?.name || 'LINE OA'}</div>
              <div className="text-[10px] text-white/70">ตัวอย่างหน้าจอฝั่งลูกค้าบนแอป LINE</div>
            </div>
          </div>
          <div className="p-3.5 min-h-[300px] max-h-[480px] overflow-y-auto bg-[#8CABD9]/35 dark:bg-slate-900/80 space-y-2.5">
            {validBlocks.length === 0 ? (
              <div className="h-56 flex items-center justify-center text-center text-xs text-muted-foreground px-4">
                พิมพ์ข้อความหรือเพิ่มรูปภาพด้านซ้ายเพื่อดูตัวอย่างจริงก่อนส่ง
              </div>
            ) : (
              validBlocks.map((b) => (
                <div key={b.id} className="flex items-start gap-2 max-w-[90%]">
                  <div
                    className="h-6 w-6 rounded-full shrink-0 mt-0.5 text-[9px] font-bold text-white flex items-center justify-center"
                    style={{ backgroundColor: getAccessibleSolidColor(selectedChannel?.badgeColor || '#058B3E') }}
                  >
                    OA
                  </div>
                  {b.type === 'text' ? (
                    <div className="rounded-2xl rounded-tl-xs bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words shadow-xs">
                      {b.content}
                    </div>
                  ) : (
                    <img
                      src={b.imageUrl}
                      alt="ตัวอย่างรูป"
                      className="max-w-[200px] max-h-[220px] rounded-xl border border-black/10 object-cover shadow-xs"
                    />
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Broadcast History */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">ประวัติการส่งบรอดแคสต์</h2>
            <p className="text-xs text-muted-foreground">บันทึกทุกครั้งที่ส่ง พร้อมระบุบัญชี LINE OA โหมด และผลลัพธ์</p>
          </div>
          <Select
            value={historyFilterChannelId}
            onChange={(e) => setHistoryFilterChannelId(e.target.value)}
            className="h-8 text-xs w-full sm:w-56"
          >
            <option value="all">ทุกบัญชี LINE OA</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="divide-y divide-border/70">
          {loadingHistory ? (
            <div className="p-6 text-xs text-muted-foreground">กำลังโหลดประวัติการส่ง...</div>
          ) : history.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">ยังไม่มีประวัติการส่งบรอดแคสต์</div>
          ) : (
            history.map((item) => {
              const firstText = item.messages.find((m) => m.type === 'text')?.content || '';
              const imgCount = item.messages.filter((m) => m.type === 'image').length;
              return (
                <div key={item.id} className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium text-white"
                        style={{ backgroundColor: getAccessibleSolidColor(item.lineChannelColor, '#058B3E') }}
                      >
                        {item.lineChannelName}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-secondary text-foreground font-medium text-[10.5px]">
                        {item.mode === 'broadcast' ? 'Broadcast (ทุกคน)' : `Multicast (${item.sentRecipients.toLocaleString()} ราย)`}
                      </span>
                      {item.status === 'completed' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          สำเร็จ
                        </span>
                      ) : item.status === 'queued' || item.status === 'sending' ? (
                        <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 font-medium">
                          <Clock className="h-3.5 w-3.5" />
                          กำลังส่ง...
                        </span>
                      ) : item.status === 'partial_failed' ? (
                        <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          สำเร็จบางส่วน (พลาด {item.failedChunks} รอบ)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                          <XCircle className="h-3.5 w-3.5" />
                          ไม่สำเร็จ
                        </span>
                      )}
                    </div>
                    <div className="text-foreground truncate max-w-2xl">
                      {firstText || (imgCount > 0 ? `[ส่งรูปภาพ ${imgCount} รูป]` : '[ข้อความบรอดแคสต์]')}
                      {firstText && imgCount > 0 && <span className="text-muted-foreground"> (+{imgCount} รูป)</span>}
                    </div>
                    {item.errorMessage && <div className="text-[11px] text-red-600 dark:text-red-400">{item.errorMessage}</div>}
                  </div>
                  <div className="text-right text-[11px] text-muted-foreground shrink-0 space-y-0.5">
                    <div>โดย {item.createdByAdminName}</div>
                    <div className="font-mono tabular-nums inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatDateTime(item.createdAt)}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Test Send Modal */}
      <Dialog
        open={testModalOpen}
        onClose={() => !sendingTest && setTestModalOpen(false)}
        title="ส่งข้อความทดสอบเข้า LINE"
        description="เลือกรายชื่อลูกค้า LINE (เช่น บัญชี LINE ส่วนตัวของคุณที่เคยทักเข้า OA นี้) เพื่อดูการแสดงผลจริงก่อนส่งหาลูกค้าทั้งหมด"
      >
        <div className="space-y-4">
          {testRecipients.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              ยังไม่พบรายชื่อลูกค้าใน LINE OA นี้ กรุณาลองแอดเพื่อนหรือทักแชตเข้า OA ด้วยบัญชี LINE ส่วนตัวของคุณก่อน 1 ครั้ง
            </p>
          ) : (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">เลือกผู้รับทดสอบ ({selectedChannel?.name})</label>
              <Select value={selectedTestUserId} onChange={(e) => setSelectedTestUserId(e.target.value)}>
                {testRecipients.map((r) => (
                  <option key={r.id} value={r.lineUserId}>
                    {r.fullName} {r.lineDisplayName && r.lineDisplayName !== r.fullName ? `(${r.lineDisplayName})` : ''}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setTestModalOpen(false)} disabled={sendingTest}>
              ปิด
            </Button>
            <Button
              type="button"
              onClick={handleSendTest}
              disabled={sendingTest || !selectedTestUserId}
            >
              {sendingTest ? 'กำลังส่ง...' : 'ส่งทดสอบ (ใช้ 1 โควต้า)'}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Confirm Live Broadcast Modal */}
      <Dialog
        open={confirmOpen}
        onClose={() => !sending && setConfirmOpen(false)}
        title="ยืนยันการส่งข้อความบรอดแคสต์ LINE OA"
        description="การส่งบรอดแคสต์จะถูกนับโควต้าข้อความตามจำนวนผู้รับจริงและไม่สามารถยกเลิกหลังกดส่งได้"
      >
        <div className="space-y-4 text-xs">
          <dl className="rounded-lg border border-border bg-secondary/25 p-3.5 space-y-2">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">บัญชี LINE OA:</dt>
              <dd className="font-semibold text-foreground">{selectedChannel?.name}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">รูปแบบการส่ง:</dt>
              <dd className="font-semibold text-foreground">
                {mode === 'broadcast' ? 'Broadcast (ผู้ติดตามทุกคนใน OA)' : 'Multicast (เจาะจงตามแท็ก)'}
              </dd>
            </div>
            {mode === 'multicast' && (
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">จำนวนผู้รับเป้าหมาย:</dt>
                <dd className="font-mono font-semibold text-foreground">
                  {previewCount.toLocaleString()} ราย ({previewChunks} รอบ)
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">จำนวนบล็อกข้อความ/รูป:</dt>
              <dd className="font-mono font-semibold text-foreground">{validBlocks.length} บล็อก (นับ 1 โควต้า/คน)</dd>
            </div>
            {quotaRemaining !== null && (
              <div className="flex justify-between gap-2 pt-1.5 border-t border-border/60">
                <dt className="text-muted-foreground">โควต้าคงเหลือเดือนนี้ (ประมาณ):</dt>
                <dd className="font-mono font-semibold text-[var(--line-text)]">{quotaRemaining.toLocaleString()} ข้อความ</dd>
              </div>
            )}
          </dl>

          {quotaRemaining !== null && mode === 'multicast' && previewCount > quotaRemaining && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                จำนวนผู้รับเป้าหมาย ({previewCount.toLocaleString()} ราย) มากกว่าโควต้าคงเหลือโดยประมาณ ({quotaRemaining.toLocaleString()} ข้อความ) บางรอบอาจส่งไม่สำเร็จหรือมีค่าใช้จ่ายเพิ่มตามแพ็กเกจ LINE OA
              </span>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)} disabled={sending}>
              ยกเลิก
            </Button>
            <Button
              type="button"
              onClick={handleConfirmSend}
              disabled={sending}
              className="bg-[var(--line-solid)] hover:brightness-95 text-white"
            >
              {sending ? 'กำลังส่ง...' : 'ยืนยันส่งทันที'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
