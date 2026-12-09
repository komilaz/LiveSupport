import { Calendar, Download, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { cn, formatDurationSeconds } from '../../lib/utils.ts';
import type { AdminStatus, AnalyticsDateRange, AnalyticsSummary } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';

const ADMIN_STATUS_LABEL: Record<AdminStatus, string> = {
  online: 'พร้อมรับแชต',
  busy: 'ติดแชต',
  offline: 'ออฟไลน์',
};

const RANGE_OPTIONS: Array<{ id: AnalyticsDateRange; label: string }> = [
  { id: 'today', label: 'วันนี้' },
  { id: '7d', label: '7 วันล่าสุด' },
  { id: '30d', label: '30 วันล่าสุด' },
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'custom', label: 'กำหนดเอง' },
];

function toDateInputValue(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const ANALYTICS_CACHE_TTL_MS = 20_000;

export function AnalyticsView({ desk, isActive = true }: { desk: LiveDeskState; isActive?: boolean }) {
  const [range, setRange] = useState<AnalyticsDateRange>('7d');
  const [fromDate, setFromDate] = useState(() => toDateInputValue(Date.now() - 6 * 86_400_000));
  const [toDate, setToDate] = useState(() => toDateInputValue(Date.now()));
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const cacheRef = useRef<Map<string, { summary: AnalyticsSummary; fetchedAt: number }>>(new Map());
  const abortRef = useRef<AbortController | null>(null);

  const roomsFingerprint = useMemo(() => {
    let q = 0;
    let a = 0;
    let r = 0;
    for (const room of desk.rooms) {
      if (room.status === 'queued') q++;
      else if (room.status === 'active') a++;
      else r++;
    }
    return `${desk.rooms.length}:${q}:${a}:${r}`;
  }, [desk.rooms]);
  const roomsFingerprintRef = useRef(roomsFingerprint);

  const buildQueryParams = useCallback(() => {
    const params = new URLSearchParams({ range });
    if (range === 'custom') {
      const start = fromDate && toDate && fromDate > toDate ? toDate : fromDate;
      const end = fromDate && toDate && fromDate > toDate ? fromDate : toDate;
      if (start) params.set('from', start);
      if (end) params.set('to', end);
    }
    return params;
  }, [range, fromDate, toDate]);

  const loadAnalytics = useCallback(
    async (options?: { force?: boolean }) => {
      const params = buildQueryParams();
      const cacheKey = params.toString();
      const cached = cacheRef.current.get(cacheKey);
      const now = Date.now();

      if (cached) {
        setData(cached.summary);
        setError(null);
        if (!options?.force && now - cached.fetchedAt < ANALYTICS_CACHE_TTL_MS) {
          setLoading(false);
          return;
        }
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      try {
        const res = await desk.authFetch(`/api/analytics?${cacheKey}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.ok) {
          const parsed = (await res.json().catch(() => null)) as AnalyticsSummary | null;
          if (parsed) {
            cacheRef.current.set(cacheKey, { summary: parsed, fetchedAt: Date.now() });
            setData(parsed);
          } else if (!cached) {
            setError('รูปแบบข้อมูลรายงานไม่ถูกต้อง');
            toast.error('โหลดข้อมูลรายงานไม่สำเร็จ');
          }
        } else if (!cached) {
          const err = await res.json().catch(() => ({}));
          const msg = err.error || 'โหลดข้อมูลรายงานไม่สำเร็จ';
          setError(msg);
          toast.error(msg);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (!cached) {
          const msg = 'ไม่สามารถเชื่อมต่อเพื่อโหลดข้อมูลรายงานได้';
          setError(msg);
          toast.error(msg);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [desk.authFetch, buildQueryParams]
  );

  useEffect(() => {
    if (!isActive) return;
    void loadAnalytics();
  }, [loadAnalytics, isActive]);

  useEffect(() => {
    if (roomsFingerprint === roomsFingerprintRef.current) return;
    roomsFingerprintRef.current = roomsFingerprint;
    cacheRef.current.clear();
    if (!isActive) return;
    const timer = setTimeout(() => {
      void loadAnalytics({ force: true });
    }, 12_000);
    return () => clearTimeout(timer);
  }, [roomsFingerprint, isActive, loadAnalytics]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const params = buildQueryParams();
      params.set('format', 'csv');
      const res = await desk.authFetch(`/api/analytics/export?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'ส่งออกรายงานไม่สำเร็จ');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `zzchat-analytics-${range}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('ส่งออกรายงาน CSV เรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถดาวน์โหลดรายงานได้ กรุณาลองใหม่');
    } finally {
      setExporting(false);
    }
  };

  if (!data && loading) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-28 rounded-xl border border-border bg-card animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-border bg-card p-8 text-center space-y-3 max-w-md mx-auto my-10">
        <p className="text-sm font-semibold text-foreground">ไม่สามารถโหลดข้อมูลสถิติได้</p>
        <p className="text-xs text-muted-foreground">{error || 'กรุณาลองใหม่อีกครั้ง'}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => loadAnalytics({ force: true })} disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          ลองโหลดใหม่
        </Button>
      </div>
    );
  }

  const maxCatTotal = Math.max(1, ...data.categoryBreakdown.map((c) => c.total));
  const maxHourlyCount = Math.max(1, ...data.hourlyVolume.map((h) => h.count));
  const maxChannelTotal = Math.max(1, ...(data.channelBreakdown || []).map((c) => c.total));
  const maxAgentTotal = Math.max(1, ...data.agentWorkload.map((a) => a.activeChats + a.resolvedChats));
  const volumeGranularity: 'hour' | 'day' | 'month' =
    data.volumeGranularity || (data.hourlyVolume[0]?.hour.includes(':') ? 'hour' : 'day');
  const volumeChartTitle =
    volumeGranularity === 'month'
      ? 'ปริมาณแชตตามเดือน (รายเดือน)'
      : volumeGranularity === 'day'
        ? 'ปริมาณแชตตามวัน (รายวัน)'
        : 'ปริมาณแชตตามช่วงเวลา (รายชั่วโมง)';
  const volumeChartSubtitle =
    volumeGranularity === 'month'
      ? 'แสดงจำนวนห้องแชตในแต่ละเดือนในช่วงเวลานี้'
      : volumeGranularity === 'day'
        ? 'แสดงวันที่ที่มีลูกค้าทักเข้ามามากที่สุดในช่วงเวลานี้'
        : 'แสดงชั่วโมงที่มีลูกค้าทักเข้ามามากที่สุดในช่วงเวลานี้';

  return (
    <div className="space-y-5 pb-8">
      {/* Header + Export Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">สรุปสถิติซัพพอร์ต</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            ช่วงข้อมูล: <span className="font-medium text-foreground">{data.rangeLabel}</span> · ภาพรวมปริมาณแชต ช่องทาง Web/LINE OA เวลารอเฉลี่ย และภาระงานทีม
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={exporting} onClick={handleExportCsv}>
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'กำลังสร้าง...' : 'ส่งออก CSV'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => loadAnalytics({ force: true })} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            อัปเดตตัวเลข
          </Button>
        </div>
      </div>

      {/* Date Range Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
        <div className="overflow-x-auto max-w-full">
          <div className="inline-flex items-center p-1 rounded-lg bg-secondary gap-1">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer',
                  range === opt.id ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {range === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Calendar className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <input
              type="date"
              aria-label="วันที่เริ่มต้น"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-8 rounded-md border border-input bg-[var(--input-bg)] px-2 font-mono text-xs text-foreground"
            />
            <span className="text-muted-foreground">ถึง</span>
            <input
              type="date"
              aria-label="วันที่สิ้นสุด"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-8 rounded-md border border-input bg-[var(--input-bg)] px-2 font-mono text-xs text-foreground"
            />
            {fromDate && toDate && fromDate > toDate && (
              <span className="text-[11px] text-amber-600 dark:text-amber-400">
                (สลับช่วงวันให้อัตโนมัติ)
              </span>
            )}
          </div>
        )}
      </div>

      {/* 4 Focused KPI Cards */}
      <div
        className={cn(
          'grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 transition-opacity duration-150',
          loading && 'opacity-70'
        )}
      >
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="text-xs font-medium text-muted-foreground">แชตทั้งหมดในช่วงนี้</div>
          <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {data.totalRooms.toLocaleString()}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            ปิดเคสแล้ว{' '}
            <span className="font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
              {data.resolvedCount}
            </span>{' '}
            ห้อง
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="text-xs font-medium text-muted-foreground">กำลังเปิดอยู่ตอนนี้</div>
          <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {(data.activeCount + data.queuedCount).toLocaleString()}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            รอรับคิว{' '}
            <span className="font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400">
              {data.queuedCount}
            </span>{' '}
            · กำลังคุย{' '}
            <span className="font-mono tabular-nums font-semibold text-primary">{data.activeCount}</span>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="text-xs font-medium text-muted-foreground">เวลารอรับแชตเฉลี่ย</div>
          <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {formatDurationSeconds(data.avgWaitSeconds)}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            เฉลี่ยตั้งแต่ลูกค้าทักจนแอดมินรับเคส
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="text-xs font-medium text-muted-foreground">ฐานลูกค้าทั้งหมด</div>
          <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {data.totalCustomers.toLocaleString()}
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            กลับมาทักซ้ำ{' '}
            <span className="font-mono tabular-nums font-semibold text-primary">
              {data.returningCustomers}
            </span>{' '}
            ราย
          </div>
        </div>
      </div>

      {/* Volume Distribution (Zero-dependency CSS Bar Sparkline) */}
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">{volumeChartTitle}</h2>
            <p className="text-xs text-muted-foreground">{volumeChartSubtitle}</p>
          </div>
        </div>

        {data.hourlyVolume.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted-foreground">ยังไม่มีข้อมูลช่วงเวลา</div>
        ) : (
          <div className="overflow-x-auto pb-1">
            <div
              className={cn(
                'flex items-end gap-1.5 h-40 pt-4 px-1',
                data.hourlyVolume.length > 16 ? 'min-w-[660px]' : 'min-w-[460px]'
              )}
            >
              {data.hourlyVolume.map((pt) => {
                const pct = pt.count > 0 ? Math.max(6, Math.round((pt.count / maxHourlyCount) * 100)) : 3;
                const tooltipText =
                  volumeGranularity === 'hour'
                    ? `${pt.hour} น.: ${pt.count} ห้อง`
                    : volumeGranularity === 'month'
                      ? `เดือน ${pt.hour}: ${pt.count} ห้อง`
                      : `วันที่ ${pt.hour}: ${pt.count} ห้อง`;
                const xAxisText = volumeGranularity === 'hour' ? pt.hour.slice(0, 2) : pt.hour;
                return (
                  <div
                    key={pt.hour}
                    className="flex-1 min-w-[16px] h-full flex flex-col items-center justify-end gap-1.5 group"
                    title={tooltipText}
                  >
                    <span className="text-[10px] font-mono tabular-nums text-muted-foreground group-hover:text-foreground transition-colors">
                      {pt.count > 0 ? pt.count : ''}
                    </span>
                    <div className="w-full max-w-[22px] flex-1 flex items-end">
                      <div
                        className={cn(
                          'w-full rounded-t-md transition-all',
                          pt.count > 0 ? 'bg-primary/85 group-hover:bg-primary' : 'bg-secondary'
                        )}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="text-[9.5px] font-mono tabular-nums text-muted-foreground whitespace-nowrap">
                      {xAxisText}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Two-Column Breakdown: Channels (Web vs LINE OA) & Categories */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Channel Breakdown */}
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">แยกตามช่องทางติดต่อ (Web vs LINE OA)</h2>
            <p className="text-xs text-muted-foreground">เปรียบเทียบปริมาณแชตและเวลารอเฉลี่ยของแต่ละช่องทาง</p>
          </div>
          {!data.channelBreakdown || data.channelBreakdown.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">ยังไม่มีข้อมูลช่องทางในช่วงเวลานี้</div>
          ) : (
            <div className="space-y-3">
              {data.channelBreakdown.map((ch) => {
                const pct = Math.round((ch.total / maxChannelTotal) * 100);
                return (
                  <div key={`${ch.channelType}:${ch.lineChannelId || 'web'}`} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: ch.color || (ch.channelType === 'line' ? '#058B3E' : '#4F46E5') }}
                        />
                        <span className="font-medium text-foreground truncate">{ch.label}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono tabular-nums text-muted-foreground">
                        <span className="font-semibold text-foreground">{ch.total} ห้อง</span>
                        <span>· ปิด {ch.resolved}</span>
                        <span>· รอ {formatDurationSeconds(ch.avgWaitSeconds)}</span>
                      </div>
                    </div>
                    <div className="h-2 w-full rounded-full bg-secondary overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(ch.total > 0 ? 4 : 0, pct)}%`,
                          backgroundColor: ch.color || (ch.channelType === 'line' ? '#058B3E' : '#4F46E5'),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Category Breakdown */}
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">ปริมาณแชตแยกตามหมวดหมู่</h2>
            <p className="text-xs text-muted-foreground">จำนวนห้องแชตและสถานะการปิดเคสของแต่ละหมวด</p>
          </div>
          {data.categoryBreakdown.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">ยังไม่มีข้อมูลหมวดหมู่ในช่วงเวลานี้</div>
          ) : (
            <div className="space-y-3">
              {data.categoryBreakdown.map((cat) => {
                const pct = Math.round((cat.total / maxCatTotal) * 100);
                return (
                  <div key={cat.categoryId} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: cat.color }} />
                        <span className="font-medium text-foreground truncate">{cat.categoryName}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono tabular-nums text-muted-foreground">
                        <span className="font-semibold text-foreground">{cat.total} ห้อง</span>
                        <span>· ปิด {cat.resolved}</span>
                        <span>· รอ {formatDurationSeconds(cat.avgWaitSeconds)}</span>
                      </div>
                    </div>
                    <div className="h-2 w-full rounded-full bg-secondary overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(cat.total > 0 ? 4 : 0, pct)}%`,
                          backgroundColor: cat.color,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Agent Workload Table + Bars */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-border">
          <h2 className="text-sm font-semibold text-foreground">ภาระงานและผลงานเจ้าหน้าที่ซัพพอร์ต</h2>
          <p className="text-xs text-muted-foreground">สรุปแชตที่กำลังดูแล ปิดเคสแล้ว และเวลารับแชตเฉลี่ยรายบุคคล</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-secondary/40 text-muted-foreground">
              <tr>
                <th className="text-left font-medium px-4 py-2.5">เจ้าหน้าที่</th>
                <th className="text-left font-medium px-3 py-2.5">สถานะ</th>
                <th className="text-right font-medium px-3 py-2.5">กำลังดูแล</th>
                <th className="text-right font-medium px-3 py-2.5">ปิดเคสแล้ว</th>
                <th className="text-right font-medium px-3 py-2.5">รอรับเฉลี่ย</th>
                <th className="text-left font-medium px-4 py-2.5 hidden md:table-cell w-44">สัดส่วนงาน</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {data.agentWorkload.map((agent) => {
                const totalHandled = agent.activeChats + agent.resolvedChats;
                const pct = Math.round((totalHandled / maxAgentTotal) * 100);
                return (
                  <tr key={agent.adminId} className="hover:bg-secondary/20 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground">{agent.displayName}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {agent.name} · {agent.role}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 text-[11px] font-medium',
                          agent.status === 'online'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : agent.status === 'busy'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-muted-foreground'
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            agent.status === 'online'
                              ? 'bg-emerald-500'
                              : agent.status === 'busy'
                                ? 'bg-amber-500'
                                : 'bg-muted-foreground/50'
                          )}
                        />
                        {ADMIN_STATUS_LABEL[agent.status]}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums font-medium text-primary">
                      {agent.activeChats}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                      {agent.resolvedChats}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-muted-foreground">
                      {formatDurationSeconds(agent.avgWaitSeconds)}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell">
                      <div className="h-2 w-full rounded-full bg-secondary overflow-hidden">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{ width: `${Math.max(totalHandled > 0 ? 5 : 0, pct)}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
