import { RefreshCw } from 'lucide-react';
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
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { formatDurationSeconds } from '../../lib/utils.ts';
import type { AdminStatus, AnalyticsSummary } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';

const ADMIN_STATUS_LABEL: Record<AdminStatus, string> = {
  online: 'พร้อมรับสาย',
  busy: 'ติดสาย',
  offline: 'ออฟไลน์',
};

export function AnalyticsView({ desk }: { desk: LiveDeskState }) {
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await desk.authFetch('/api/analytics');
      if (res.ok) setData(await res.json());
    } finally {
      setLoading(false);
    }
  }, [desk.authFetch]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics, desk.rooms.length]);

  if (!data && loading) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-28 rounded-xl border border-border bg-card animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">สรุปสถิติซัพพอร์ต</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            ข้อมูลคำนวณแบบเรียลไทม์จากฐานข้อมูล SQLite (เวลารอเฉลี่ย สัดส่วนหมวดหมู่ และภาระงานทีม)
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadAnalytics}>
          <RefreshCw className="h-3.5 w-3.5" />
          อัปเดตตัวเลข
        </Button>
      </div>

      {/* Responsive KPI Grid (2-col on mobile, 4-col on desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <p className="text-xs font-medium text-muted-foreground">เวลารอรับสายเฉลี่ย</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
            {formatDurationSeconds(data.avgWaitSeconds)}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-muted-foreground">ตั้งแต่เข้าคิวจนรับสาย</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <p className="text-xs font-medium text-muted-foreground">คิวที่รอรับสาย</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {data.queuedCount}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-muted-foreground">กำลังสนทนา {data.activeCount} ห้อง</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <p className="text-xs font-medium text-muted-foreground">ปิดเคสสำเร็จแล้ว</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {data.resolvedCount}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-muted-foreground">จากทั้งหมด {data.totalRooms} ห้อง</p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <p className="text-xs font-medium text-muted-foreground">ลูกค้าทั้งหมด</p>
          <p className="mt-2 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-foreground">
            {data.totalCustomers}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-muted-foreground">กลับมาทักซ้ำ {data.returningCustomers} ราย</p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-foreground">จำนวนแชทแยกตามหมวดหมู่</h2>
            <p className="text-xs text-muted-foreground mt-0.5">สัดส่วนคำขอติดต่อในแต่ละหมวดหมู่บริการ</p>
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
            <h2 className="text-sm font-semibold text-foreground">ปริมาณแชทรายชั่วโมง (12 ชม. ล่าสุด)</h2>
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
                  <th className="text-right font-medium px-2.5 py-2.5">รอคิว</th>
                  <th className="text-right font-medium px-2.5 py-2.5">กำลังคุย</th>
                  <th className="text-right font-medium px-2.5 py-2.5">ปิดแล้ว</th>
                  <th className="text-right font-medium px-4 py-2.5">รอเฉลี่ย</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {data.categoryBreakdown.map((row) => (
                  <tr key={row.categoryId} className="hover:bg-secondary/40 transition-colors">
                    <td className="px-4 py-2.5 font-medium text-foreground whitespace-nowrap">{row.categoryName}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      {row.queued}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-foreground">{row.active}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                      {row.resolved}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted-foreground whitespace-nowrap">
                      {formatDurationSeconds(row.avgWaitSeconds)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-border">
            <h2 className="text-sm font-semibold text-foreground">ภาระงานเจ้าหน้าที่ซัพพอร์ต</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="text-left font-medium px-4 py-2.5">เจ้าหน้าที่ / นามแฝง</th>
                  <th className="text-left font-medium px-2.5 py-2.5">สถานะ</th>
                  <th className="text-right font-medium px-2.5 py-2.5">กำลังดูแล</th>
                  <th className="text-right font-medium px-4 py-2.5">ปิดเคสแล้ว</th>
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
                    <td className="px-2.5 py-2.5 text-xs whitespace-nowrap">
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
                    <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-foreground">{row.activeChats}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground">{row.resolvedChats}</td>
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
