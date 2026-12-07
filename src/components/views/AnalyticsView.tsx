import { Calendar, Download, FileSpreadsheet, RefreshCw, Star } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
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

export function AnalyticsView({ desk }: { desk: LiveDeskState }) {
  const [range, setRange] = useState<AnalyticsDateRange>('7d');
  const [fromDate, setFromDate] = useState(() => toDateInputValue(Date.now() - 6 * 86_400_000));
  const [toDate, setToDate] = useState(() => toDateInputValue(Date.now()));
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);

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

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const params = buildQueryParams();
      const res = await desk.authFetch(`/api/analytics?${params.toString()}`);
      if (res.ok) {
        setData(await res.json());
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || 'โหลดข้อมูลรายงานไม่สำเร็จ');
      }
    } catch {
      toast.error('ไม่สามารถเชื่อมต่อเพื่อโหลดข้อมูลรายงานได้');
    } finally {
      setLoading(false);
    }
  }, [desk.authFetch, buildQueryParams]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics, desk.rooms.length]);

  const handleExport = async (format: 'csv' | 'xlsx') => {
    setExporting(format);
    try {
      const params = buildQueryParams();
      params.set('format', format);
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
      a.download = `zzchat-analytics-${range}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`ส่งออกรายงาน ${format.toUpperCase()} เรียบร้อยแล้ว`);
    } catch {
      toast.error('ไม่สามารถดาวน์โหลดรายงานได้ กรุณาลองใหม่');
    } finally {
      setExporting(null);
    }
  };

  if (!data && loading) {
    return (
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 sm:gap-4">
        {[1, 2, 3, 4, 5, 6].map((n) => (
          <div key={n} className="h-28 rounded-xl border border-border bg-card animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-5 pb-8">
      {/* Header + Export Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">สรุปสถิติซัพพอร์ต</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            ช่วงข้อมูล: <span className="font-medium text-foreground">{data.rangeLabel}</span> · เวลารอเฉลี่ย คะแนนความพึงพอใจ อัตราตอบกลับทันเวลา และภาระงานทีม
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={exporting !== null}
            onClick={() => handleExport('csv')}
          >
            <Download className="h-3.5 w-3.5" />
            {exporting === 'csv' ? 'กำลังสร้าง...' : 'ส่งออก CSV'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={exporting !== null}
            onClick={() => handleExport('xlsx')}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {exporting === 'xlsx' ? 'กำลังสร้าง...' : 'ส่งออก Excel'}
          </Button>
          <Button variant="outline" size="sm" onClick={loadAnalytics} disabled={loading}>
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
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
              aria-label="จากวันที่"
            />
            <span className="text-muted-foreground">ถึง</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
              aria-label="ถึงวันที่"
            />
          </div>
        )}
      </div>

      {/* Responsive 6-Card KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 sm:gap-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">เวลารอรับแชตเฉลี่ย</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
            {formatDurationSeconds(data.avgWaitSeconds)}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">ตั้งแต่เข้าคิวจนรับแชต</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">คะแนนความพึงพอใจ</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
            {data.avgCsat != null ? (
              <>
                <Star className="h-5 w-5 fill-amber-400 text-amber-500 shrink-0" />
                <span>{data.avgCsat.toFixed(1)}</span>
              </>
            ) : (
              <span className="text-muted-foreground text-lg">—</span>
            )}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground font-mono tabular-nums">
            จาก {data.csatCount} การประเมิน
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">ตอบกลับทันเวลา</p>
          <p
            className={cn(
              'mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums',
              data.slaComplianceRate >= 90
                ? 'text-emerald-600 dark:text-emerald-400'
                : data.slaComplianceRate >= 75
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-red-600 dark:text-red-400'
            )}
          >
            {data.slaComplianceRate}%
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground font-mono tabular-nums">
            ตอบช้ากว่ากำหนด {data.slaBreachCount} เคส
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">คิวที่รอรับแชต</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {data.queuedCount}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">กำลังสนทนา {data.activeCount} ห้อง</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">ปิดเคสสำเร็จแล้ว</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {data.resolvedCount}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">จากทั้งหมด {data.totalRooms} ห้อง</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">ลูกค้าทั้งหมด</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
            {data.totalCustomers}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">กลับมาทักซ้ำ {data.returningCustomers} ราย</p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-foreground">จำนวนแชทแยกตามหมวดหมู่</h2>
            <p className="text-xs text-muted-foreground mt-0.5">สัดส่วนคำขอติดต่อในแต่ละหมวดหมู่บริการ ({data.rangeLabel})</p>
          </div>
          <div className="h-60 sm:h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.categoryBreakdown} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
                <YAxis dataKey="categoryName" type="category" width={105} tick={{ fontSize: 11, fill: 'var(--foreground)' }} />
                <Tooltip
                  cursor={{ fill: 'var(--secondary)', opacity: 0.45 }}
                  contentStyle={{
                    backgroundColor: 'var(--popover)',
                    borderColor: 'var(--border)',
                    borderRadius: '10px',
                    fontSize: '12px',
                    color: 'var(--popover-foreground)',
                  }}
                />
                <Bar dataKey="total" name="จำนวนห้องแชท" radius={[0, 6, 6, 0]} barSize={20}>
                  {data.categoryBreakdown.map((entry) => (
                    <Cell key={entry.categoryId} fill={entry.color || '#4F46E5'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-foreground">
              {range === 'today' ? 'ปริมาณแชทรายชั่วโมง (วันนี้)' : `ปริมาณแชทตามช่วงเวลา (${data.rangeLabel})`}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">แนวโน้มช่วงเวลาที่ลูกค้าติดต่อเข้ามามากที่สุด</p>
          </div>
          <div className="h-60 sm:h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.hourlyVolume} margin={{ top: 8, right: 12, left: -18, bottom: 4 }}>
                <defs>
                  <linearGradient id="edVolumeGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--primary)" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="var(--primary)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="hour" tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--popover)',
                    borderColor: 'var(--border)',
                    borderRadius: '10px',
                    fontSize: '12px',
                    color: 'var(--popover-foreground)',
                  }}
                />
                <Area type="monotone" dataKey="count" name="ห้องแชทใหม่" stroke="var(--primary)" strokeWidth={2} fill="url(#edVolumeGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border">
            <h2 className="text-sm font-semibold text-foreground">รายละเอียดรายหมวดหมู่</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="text-left font-medium px-4 py-2.5">หมวดหมู่</th>
                  <th className="text-right font-medium px-2 py-2.5">รอคิว</th>
                  <th className="text-right font-medium px-2 py-2.5">กำลังคุย</th>
                  <th className="text-right font-medium px-2 py-2.5">ปิดแล้ว</th>
                  <th className="text-right font-medium px-2 py-2.5">รอเฉลี่ย</th>
                  <th className="text-right font-medium px-4 py-2.5">ความพึงพอใจ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {data.categoryBreakdown.map((row) => (
                  <tr key={row.categoryId} className="hover:bg-secondary/40 transition-colors">
                    <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">{row.categoryName}</td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      {row.queued}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">{row.active}</td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                      {row.resolved}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-muted-foreground whitespace-nowrap">
                      {formatDurationSeconds(row.avgWaitSeconds)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {row.avgCsat != null ? (
                        <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-medium">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                          <span>{row.avgCsat.toFixed(1)}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border">
            <h2 className="text-sm font-semibold text-foreground">ภาระงานและคะแนนประเมินเจ้าหน้าที่</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="text-left font-medium px-4 py-2.5">เจ้าหน้าที่ / นามแฝง</th>
                  <th className="text-left font-medium px-2 py-2.5">สถานะ</th>
                  <th className="text-right font-medium px-2 py-2.5">กำลังดูแล</th>
                  <th className="text-right font-medium px-2 py-2.5">ปิดเคส</th>
                  <th className="text-right font-medium px-4 py-2.5">ความพึงพอใจ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {data.agentWorkload.map((row) => (
                  <tr key={row.adminId} className="hover:bg-secondary/40 transition-colors">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-foreground">{row.name}</div>
                      <div className="text-xs text-muted-foreground">
                        นามแฝง: {row.displayName} · {row.role}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-xs whitespace-nowrap">
                      <span
                        className={
                          row.status === 'online'
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : row.status === 'busy'
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : 'text-muted-foreground'
                        }
                      >
                        {ADMIN_STATUS_LABEL[row.status]}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">{row.activeChats}</td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">{row.resolvedChats}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {row.avgCsat != null ? (
                        <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-medium">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                          <span>{row.avgCsat.toFixed(1)}</span>
                          <span className="text-[11px] text-muted-foreground">({row.csatCount})</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
