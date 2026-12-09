import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  HelpCircle,
  Link2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { getAccessibleSolidColor } from '../../lib/branding.ts';
import { cn, formatDateTime } from '../../lib/utils.ts';
import type { LineAuthMode, LineChannelPublic, LineConnectionStatus } from '../../shared/types.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Input, Select } from '../ui/input.tsx';

const LINE_COLOR_PRESETS = ['#058B3E', '#0D9488', '#0284C7', '#4F46E5', '#7C3AED', '#DB2777', '#D97706'];

const STATUS_META: Record<
  LineConnectionStatus,
  { label: string; badgeClass: string; dotClass: string; hint: string }
> = {
  connected: {
    label: 'เชื่อมต่อสมบูรณ์',
    badgeClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    dotClass: 'bg-emerald-500',
    hint: 'พร้อมรับแชตและตอบกลับอัตโนมัติ',
  },
  action_needed: {
    label: 'รอเปิดสวิตช์ Webhook',
    badgeClass: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30',
    dotClass: 'bg-amber-500',
    hint: 'คีย์ถูกต้องแล้ว แต่ต้องเปิด Webhook ใน LINE OA Manager',
  },
  error: {
    label: 'เชื่อมต่อขัดข้อง',
    badgeClass: 'bg-red-500/12 text-red-700 dark:text-red-300 border-red-500/30',
    dotClass: 'bg-red-500',
    hint: 'กรุณาตรวจสอบคีย์หรือกดทดสอบการเชื่อมต่ออีกครั้ง',
  },
  disabled: {
    label: 'ปิดรับชั่วคราว',
    badgeClass: 'bg-secondary text-muted-foreground border-border',
    dotClass: 'bg-muted-foreground',
    hint: 'หยุดรับข้อความเข้าชั่วคราว',
  },
  unverified: {
    label: 'ยังไม่ทดสอบเชื่อมต่อ',
    badgeClass: 'bg-secondary text-muted-foreground border-border',
    dotClass: 'bg-slate-400',
    hint: 'กดปุ่มทดสอบการเชื่อมต่อเพื่อยืนยันสถานะ',
  },
};

export function LineSettingsSection({ desk }: { desk: LiveDeskState }) {
  const channels = desk.lineChannels;
  const { refreshLineChannels } = desk;

  // Refresh latest monthlyReplySavedCount & follower counts on tab open (avoids per-message DO RPC broadcasts)
  useEffect(() => {
    void refreshLineChannels();
  }, [refreshLineChannels]);
  const [guideOpen, setGuideOpen] = useState(() => channels.length === 0);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LineChannelPublic | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LineChannelPublic | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [badgeColor, setBadgeColor] = useState('#058B3E');
  const [authMode, setAuthMode] = useState<LineAuthMode>('stateless');
  const [channelId, setChannelId] = useState('');
  const [channelSecret, setChannelSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [defaultCategoryId, setDefaultCategoryId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [welcomeOnFollow, setWelcomeOnFollow] = useState(false);
  const [sendOfflineAutoReply, setSendOfflineAutoReply] = useState(true);
  const [saving, setSaving] = useState(false);

  // Per-channel async action tracking
  const [busyByChannel, setBusyByChannel] = useState<Record<string, string | null>>({});
  const [deleting, setDeleting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const summary = useMemo(() => {
    let connected = 0;
    let actionNeeded = 0;
    let error = 0;
    let totalSavedReplies = 0;
    for (const ch of channels) {
      if (ch.connectionStatus === 'connected') connected++;
      else if (ch.connectionStatus === 'action_needed') actionNeeded++;
      else if (ch.connectionStatus === 'error') error++;
      totalSavedReplies += ch.monthlyReplySavedCount || 0;
    }
    return { total: channels.length, connected, actionNeeded, error, totalSavedReplies };
  }, [channels]);

  const setChannelBusy = (id: string, action: string | null) => {
    setBusyByChannel((prev) => ({ ...prev, [id]: action }));
  };

  const openAddModal = () => {
    const nextColor = LINE_COLOR_PRESETS[channels.length % LINE_COLOR_PRESETS.length];
    setEditing(null);
    setName('');
    setBadgeColor(nextColor);
    setAuthMode('stateless');
    setChannelId('');
    setChannelSecret('');
    setAccessToken('');
    setDefaultCategoryId(desk.categories[0]?.id || 'cat_general');
    setEnabled(true);
    setWelcomeOnFollow(false);
    setSendOfflineAutoReply(true);
    setModalOpen(true);
  };

  const openEditModal = (ch: LineChannelPublic) => {
    setEditing(ch);
    setName(ch.name || '');
    setBadgeColor(ch.badgeColor || '#058B3E');
    setAuthMode(ch.authMode || 'stateless');
    setChannelId(ch.channelId || '');
    setChannelSecret('');
    setAccessToken('');
    setDefaultCategoryId(ch.defaultCategoryId || desk.categories[0]?.id || 'cat_general');
    setEnabled(ch.enabled);
    setWelcomeOnFollow(ch.welcomeOnFollow);
    setSendOfflineAutoReply(ch.sendOfflineAutoReply);
    setModalOpen(true);
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing && !channelSecret.trim()) {
      toast.error('กรุณากรอก Channel Secret');
      return;
    }
    if (authMode === 'stateless' && !channelId.trim()) {
      toast.error('กรุณากรอก Channel ID');
      return;
    }
    if (authMode === 'long_lived' && !editing?.hasAccessToken && !accessToken.trim()) {
      toast.error('กรุณากรอก Channel Access Token (Long-lived)');
      return;
    }

    setSaving(true);
    try {
      const credentialsChanged =
        !editing ||
        Boolean(channelSecret.trim()) ||
        Boolean(accessToken.trim()) ||
        authMode !== editing.authMode ||
        channelId.trim() !== editing.channelId;
      const payload: Record<string, unknown> = {
        name: name.trim(),
        badgeColor,
        authMode,
        channelId: channelId.trim(),
        defaultCategoryId: defaultCategoryId || desk.categories[0]?.id || 'cat_general',
        enabled,
        welcomeOnFollow,
        sendOfflineAutoReply,
        ...(credentialsChanged ? { autoSetWebhook: true, verify: true } : { skipVerify: true }),
      };
      if (channelSecret.trim()) payload.channelSecret = channelSecret.trim();
      if (accessToken.trim()) payload.accessToken = accessToken.trim();

      const url = editing ? `/api/line/channels/${encodeURIComponent(editing.id)}` : '/api/line/channels';
      const method = editing ? 'PATCH' : 'POST';
      const res = await desk.authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'บันทึกการเชื่อมต่อ LINE OA ไม่สำเร็จ');
        return;
      }

      setModalOpen(false);
      if (!desk.connected) await desk.refreshLineChannels();

      if (data.ok && data.checks?.webhookActive && data.checks?.webhookEndpointMatches) {
        toast.success('เชื่อมต่อ LINE OA และตั้งค่า Webhook สำเร็จเรียบร้อยแล้ว');
      } else if (data.ok && data.checks && !data.checks.webhookEndpointMatches) {
        toast.warning('บันทึกและยืนยันคีย์สำเร็จแล้ว แต่ Webhook URL บน LINE ยังไม่ตรงกับเว็บนี้ กรุณากด "ตั้ง Webhook อัตโนมัติ"');
      } else if (data.ok && data.checks && !data.checks.webhookActive) {
        toast.warning('บันทึกและยืนยันคีย์สำเร็จแล้ว เหลือเปิดสวิตช์ Webhook ใน LINE Official Account Manager แล้วกดทดสอบอีกครั้ง');
      } else if (data.ok) {
        toast.success('บันทึกการเชื่อมต่อ LINE OA เรียบร้อยแล้ว');
      } else {
        toast.warning(data.error || 'บันทึกแล้ว แต่การตรวจสอบการเชื่อมต่อยังไม่ผ่าน กรุณาตรวจคีย์อีกครั้ง');
      }
    } catch {
      toast.error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาลองใหม่');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyChannel = async (ch: LineChannelPublic, syncWebhook = false) => {
    setChannelBusy(ch.id, syncWebhook ? 'sync_webhook' : 'verify');
    try {
      const endpoint = syncWebhook
        ? `/api/line/channels/${encodeURIComponent(ch.id)}/webhook/sync`
        : `/api/line/channels/${encodeURIComponent(ch.id)}/verify`;
      const res = await desk.authFetch(endpoint, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!desk.connected) await desk.refreshLineChannels();
      if (!res.ok || !data.ok) {
        toast.error(data.error || 'ทดสอบการเชื่อมต่อไม่สำเร็จ');
        return;
      }
      if (data.checks?.webhookActive && data.checks?.webhookEndpointMatches) {
        toast.success(`LINE OA "${data.channel?.name || ch.name}" เชื่อมต่อสมบูรณ์และพร้อมรับแชตแล้ว`);
      } else if (data.checks?.isLocalHttp) {
        toast.info('ยืนยันตัวตน LINE API ผ่านแล้ว (Webhook อัตโนมัติจะทำงานเมื่ออยู่บนโดเมน HTTPS จริง)');
      } else {
        toast.warning('คีย์ถูกต้องแล้ว แต่สวิตช์ Webhook ฝั่ง LINE OA ยังปิดอยู่ กรุณาเปิดใน "ตั้งค่าการตอบกลับ" แล้วทดสอบอีกครั้ง');
      }
    } catch {
      toast.error('การเชื่อมต่อขัดข้อง ไม่สามารถทดสอบการเชื่อมต่อได้');
    } finally {
      setChannelBusy(ch.id, null);
    }
  };

  const handleToggleEnabled = async (ch: LineChannelPublic) => {
    setChannelBusy(ch.id, 'toggle');
    try {
      const res = await desk.authFetch(`/api/line/channels/${encodeURIComponent(ch.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !ch.enabled, skipVerify: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'เปลี่ยนสถานะไม่สำเร็จ');
        return;
      }
      if (!desk.connected) await desk.refreshLineChannels();
      toast.success(!ch.enabled ? `เปิดรับแชตจาก "${ch.name}" แล้ว` : `หยุดรับแชตชั่วคราวสำหรับ "${ch.name}" แล้ว`);
    } catch {
      toast.error('ไม่สามารถเปลี่ยนสถานะได้ กรุณาลองใหม่');
    } finally {
      setChannelBusy(ch.id, null);
    }
  };

  const handleRefreshQuota = async (ch: LineChannelPublic) => {
    setChannelBusy(ch.id, 'quota');
    try {
      const res = await desk.authFetch(`/api/line/channels/${encodeURIComponent(ch.id)}/quota`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!desk.connected) await desk.refreshLineChannels();
      if (!res.ok || !data.ok) {
        toast.error(data.error || 'ดึงข้อมูลโควต้าไม่สำเร็จ');
        return;
      }
      toast.success('อัปเดตโควต้าข้อความเดือนนี้เรียบร้อยแล้ว');
    } catch {
      toast.error('ไม่สามารถดึงข้อมูลโควต้าได้ กรุณาลองใหม่');
    } finally {
      setChannelBusy(ch.id, null);
    }
  };

  const handleDeleteChannel = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const res = await desk.authFetch(`/api/line/channels/${encodeURIComponent(pendingDelete.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'ยกเลิกการเชื่อมต่อไม่สำเร็จ');
        return;
      }
      setPendingDelete(null);
      if (!desk.connected) await desk.refreshLineChannels();
      toast.success('ยกเลิกการเชื่อมต่อ LINE OA เรียบร้อยแล้ว (ประวัติแชตและรายชื่อลูกค้าเดิมยังถูกเก็บไว้)');
    } catch {
      toast.error('ไม่สามารถยกเลิกการเชื่อมต่อได้ กรุณาลองใหม่');
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyWebhook = async (ch: LineChannelPublic) => {
    try {
      await navigator.clipboard.writeText(ch.webhookUrl);
      setCopiedId(ch.id);
      toast.success('คัดลอก Webhook URL แล้ว');
      setTimeout(() => setCopiedId((curr) => (curr === ch.id ? null : curr)), 2000);
    } catch {
      toast.error('ไม่สามารถคัดลอกได้ กรุณาคัดลอกจากช่องข้อความ');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Multi-OA Summary Card */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#058B3E]" />
              <span>เชื่อมต่อ LINE Official Account (รองรับหลายบัญชีแยกสถานะชัดเจน)</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              รวมแชตจาก LINE OA หลายบัญชีเข้า Inbox เดียว พร้อมสีป้ายแยกแต่ละบัญชี ระบบตอบกลับฟรี Smart Reply และตรวจสอบสถานะแบบเรียลไทม์
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setGuideOpen((v) => !v)}
              className="flex-1 sm:flex-none h-9"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {guideOpen ? 'ซ่อนวิธีเชื่อมต่อ' : 'คู่มือวิธีเอา API Token'}
              {guideOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </Button>
            <Button type="button" size="sm" onClick={openAddModal} className="flex-1 sm:flex-none h-9">
              <Plus className="h-3.5 w-3.5" />
              เพิ่มการเชื่อมต่อ LINE OA
            </Button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border text-xs">
          <div className="p-3.5">
            <div className="text-muted-foreground">บัญชี LINE OA ทั้งหมด</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-foreground">{summary.total}</div>
          </div>
          <div className="p-3.5">
            <div className="text-muted-foreground">เชื่อมต่อสมบูรณ์</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {summary.connected}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-muted-foreground">รอเปิด Webhook / ขัดข้อง</div>
            <div
              className={cn(
                'mt-1 text-lg font-semibold font-mono tabular-nums',
                summary.error > 0
                  ? 'text-red-600 dark:text-red-400'
                  : summary.actionNeeded > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-foreground'
              )}
            >
              {summary.actionNeeded + summary.error}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-muted-foreground">ประหยัดโควต้า (ตอบฟรีเดือนนี้)</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-[var(--line-text)]">
              {summary.totalSavedReplies.toLocaleString()} <span className="text-xs font-normal text-muted-foreground">ข้อความ</span>
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible 4-Step Setup Guide (How to connect & get API Token) */}
      {guideOpen && (
        <div className="rounded-xl border border-primary/25 bg-primary/[0.03] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-4 w-4 text-primary shrink-0" />
              <h3 className="text-sm font-semibold text-foreground">
                วิธีเชื่อมต่อ LINE OA และวิธีเอาคีย์ API มากรอก (ง่ายใน 4 ขั้นตอน)
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <a
                href="https://manager.line.biz/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground hover:bg-secondary transition-colors"
              >
                <span>เปิด LINE OA Manager</span>
                <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href="https://developers.line.biz/console/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground hover:bg-secondary transition-colors"
              >
                <span>เปิด LINE Developers Console</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg border border-border bg-card p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                  1
                </span>
                <span className="font-semibold text-foreground">เปิด Messaging API</span>
              </div>
              <p className="text-muted-foreground leading-relaxed">
                เข้า <strong>LINE Official Account Manager</strong> → เลือกร้าน → กด <strong>ตั้งค่า (ฟันเฟือง)</strong> → เมนู <strong>Messaging API</strong> → กดปุ่ม <strong>“ใช้ Messaging API”</strong> (ครั้งแรกให้ตั้งชื่อ Provider เป็นชื่อร้าน)
              </p>
            </div>

            <div className="rounded-lg border border-border bg-card p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                  2
                </span>
                <span className="font-semibold text-foreground">คัดลอก Channel ID & Secret</span>
              </div>
              <p className="text-muted-foreground leading-relaxed">
                <strong>แบบง่าย (แนะนำ):</strong> หน้าเดิมจะแสดง <strong>Channel ID</strong> และ <strong>Channel Secret</strong> ทันที กดคัดลอกมากรอกใน ZZChat ได้เลย <span className="text-foreground">(ไม่ต้องไปออก Token ยาวๆ เพิ่ม)</span> หรือถ้ามี Long-lived Token จาก LINE Developers Console → แท็บ Messaging API → ปุ่ม Issue ก็สลับมากรอกได้เช่นกัน
              </p>
            </div>

            <div className="rounded-lg border border-border bg-card p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                  3
                </span>
                <span className="font-semibold text-foreground">กด “บันทึกและเชื่อมต่อ”</span>
              </div>
              <p className="text-muted-foreground leading-relaxed">
                กดปุ่ม <strong>+ เพิ่มการเชื่อมต่อ LINE OA</strong> วางคีย์แล้วกดบันทึก ระบบจะตรวจสอบข้อมูล OA และ <strong>ตั้งค่า Webhook URL ให้ LINE อัตโนมัติ</strong> พร้อมเข้ารหัสคีย์ปลอดภัยด้วย AES-256
              </p>
            </div>

            <div className="rounded-lg border border-border bg-card p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                  4
                </span>
                <span className="font-semibold text-foreground">เปิดสวิตช์ Webhook ฝั่ง LINE</span>
              </div>
              <p className="text-muted-foreground leading-relaxed">
                ไปที่ LINE OA Manager → <strong>ตั้งค่าการตอบกลับ (Response settings)</strong> → เปิด <strong>Webhook = เปิดใช้งาน</strong> (เปิด <strong>แชต</strong> ควบคู่ได้ และแนะนำปิดข้อความตอบกลับอัตโนมัติหากไม่ต้องการให้ตอบชน) แล้วกลับมากด <strong>ทดสอบการเชื่อมต่อ</strong>
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-border bg-card/80 px-3 py-2 text-[11.5px] text-muted-foreground">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              <strong>ความปลอดภัย:</strong> คีย์ Channel Secret และ Access Token ถูกเข้ารหัสแบบ AES-256-GCM ก่อนบันทึกลงฐานข้อมูล และจะไม่ถูกส่งค่าจริงกลับมาแสดงบนหน้าเว็บ · หากต้องการให้แอดมินคนอื่นช่วยตั้งค่า LINE OA ให้ Superadmin ติ๊กเปิดสิทธิ์ <em>“ตั้งค่าการเชื่อมต่อ LINE OA”</em> ในแท็บ <strong>ทีมแอดมิน & สิทธิ์</strong> ได้เลย
            </span>
          </div>
        </div>
      )}

      {/* Channel Cards List */}
      {channels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-10 text-center space-y-3">
          <div className="mx-auto h-12 w-12 rounded-2xl bg-[var(--line-tint)] text-[var(--line-text)] flex items-center justify-center">
            <Link2 className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">ยังไม่ได้เชื่อมต่อ LINE Official Account</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              เชื่อมต่อได้ตั้งแต่ 1 บัญชีขึ้นไป (รองรับหลาย LINE OA พร้อมกัน) เพื่อรวมแชตลูกค้าทั้งหมดมาตอบใน Inbox เดียวพร้อมป้ายแยกบัญชีชัดเจน
            </p>
          </div>
          <Button type="button" size="sm" onClick={openAddModal}>
            <Plus className="h-4 w-4" />
            เริ่มเชื่อมต่อ LINE OA บัญชีแรก
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {channels.map((ch) => {
            const meta = STATUS_META[ch.connectionStatus] || STATUS_META.unverified;
            const busy = busyByChannel[ch.id];
            const defaultCatName = desk.categories.find((c) => c.id === ch.defaultCategoryId)?.name || 'สอบถามทั่วไป';
            const quotaPct =
              ch.quotaType === 'limited' && ch.quotaLimit && ch.quotaLimit > 0 && ch.quotaUsed != null
                ? Math.min(100, Math.round((ch.quotaUsed / ch.quotaLimit) * 100))
                : null;

            return (
              <div key={ch.id} className="rounded-xl border border-border bg-card overflow-hidden">
                {/* Card Header: OA Identity + Status Badge + Primary Actions */}
                <div className="px-4 sm:px-5 py-3.5 border-b border-border flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative h-11 w-11 rounded-xl border border-border bg-secondary/40 flex items-center justify-center overflow-hidden shrink-0">
                      {ch.botPictureUrl ? (
                        <img
                          src={ch.botPictureUrl}
                          alt={ch.name}
                          className="h-full w-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <span
                          className="text-xs font-bold text-white px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: getAccessibleSolidColor(ch.badgeColor || '#058B3E') }}
                        >
                          LINE
                        </span>
                      )}
                      <span
                        className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-card"
                        style={{ backgroundColor: ch.badgeColor }}
                        title="สีป้ายแยกบัญชี OA ใน Inbox"
                      />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-foreground truncate">{ch.name}</h3>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium',
                            meta.badgeClass
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                          {meta.label}
                        </span>
                        {ch.accountType !== 'unknown' && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-secondary text-[10.5px] text-muted-foreground">
                            {ch.accountType === 'verified' ? 'บัญชีรับรอง (ดึงผู้ติดตามได้)' : 'บัญชีทั่วไป (โล่เทา)'}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        {ch.botBasicId && <span className="font-mono text-foreground">{ch.botBasicId}</span>}
                        {ch.botDisplayName && ch.botDisplayName !== ch.name && <span>ชื่อบน LINE: {ch.botDisplayName}</span>}
                        <span>โหมดคีย์: {ch.authMode === 'stateless' ? 'ด่วน 2 ช่อง (Stateless)' : 'Long-lived Token'}</span>
                        <span>หมวดเริ่มต้น: {defaultCatName}</span>
                        <span className="font-mono tabular-nums">ผู้ติดตามในระบบ: {(ch.followerCount ?? 0).toLocaleString()} ราย</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(busy)}
                      onClick={() => handleVerifyChannel(ch, false)}
                      className="h-8 text-xs"
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', busy === 'verify' && 'animate-spin')} />
                      ทดสอบการเชื่อมต่อ
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      disabled={Boolean(busy)}
                      onClick={() => handleToggleEnabled(ch)}
                      className="h-8 w-8"
                      title={ch.enabled ? 'ปิดรับแชตชั่วคราว' : 'เปิดรับแชต'}
                      aria-label={ch.enabled ? `ปิดรับแชตชั่วคราวสำหรับ ${ch.name}` : `เปิดรับแชตสำหรับ ${ch.name}`}
                    >
                      <Power className={cn('h-3.5 w-3.5', ch.enabled ? 'text-emerald-600' : 'text-muted-foreground')} />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      onClick={() => openEditModal(ch)}
                      className="h-8 w-8"
                      title="แก้ไขการตั้งค่า"
                      aria-label={`แก้ไขการตั้งค่า ${ch.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      onClick={() => setPendingDelete(ch)}
                      className="h-8 w-8"
                      title="ยกเลิกการเชื่อมต่อ"
                      aria-label={`ยกเลิกการเชื่อมต่อ ${ch.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>

                {/* Actionable Alert Banner if Action Needed or Error */}
                {ch.connectionStatus === 'action_needed' && (
                  <div className="px-4 sm:px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        {!ch.webhookActive
                          ? 'เหลืออีก 1 ขั้นตอน: เปิดสวิตช์ "Webhook = เปิดใช้งาน" ใน LINE Official Account Manager → ตั้งค่าการตอบกลับ แล้วกดทดสอบการเชื่อมต่อ'
                          : 'Webhook URL บน LINE ยังไม่ตรงกับเว็บนี้ กดปุ่ม "ตั้ง Webhook อัตโนมัติ" เพื่อให้ระบบอัปเดตให้ทันที'}
                      </span>
                    </div>
                    {!ch.webhookEndpointVerified && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(busy)}
                        onClick={() => handleVerifyChannel(ch, true)}
                        className="h-7 text-xs bg-card"
                      >
                        ตั้ง Webhook อัตโนมัติ
                      </Button>
                    )}
                  </div>
                )}

                {ch.lastError && (
                  <div className="px-4 sm:px-5 py-2.5 bg-red-500/10 border-b border-red-500/20 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{ch.lastError}</span>
                  </div>
                )}

                {/* Card Body: 4-Point Health Check + Webhook URL + Quota */}
                <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
                  {/* Column 1: 4-Point Connection Health Checklist */}
                  <div className="rounded-lg border border-border bg-secondary/20 p-3.5 space-y-2">
                    <div className="font-semibold text-foreground flex items-center justify-between">
                      <span>สถานะเช็กลิสต์เชื่อมต่อ</span>
                      {ch.lastVerifiedAt && (
                        <span className="text-[10.5px] font-normal text-muted-foreground font-mono">
                          ตรวจล่าสุด {formatDateTime(ch.lastVerifiedAt)}
                        </span>
                      )}
                    </div>
                    <ul className="space-y-1.5">
                      <li className="flex items-center gap-2">
                        {ch.botUserId ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <WifiOff className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        )}
                        <span className={ch.botUserId ? 'text-foreground' : 'text-muted-foreground'}>
                          ยืนยันตัวตน LINE API {ch.botUserId ? 'ผ่านแล้ว' : 'ยังไม่ยืนยัน'}
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        {ch.webhookEndpointVerified ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        )}
                        <span className={ch.webhookEndpointVerified ? 'text-foreground' : 'text-muted-foreground'}>
                          Webhook URL ตรงและรับสัญญาณได้
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        {ch.webhookActive ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        )}
                        <span className={ch.webhookActive ? 'text-foreground' : 'text-muted-foreground'}>
                          สวิตช์ Webhook ฝั่ง LINE: {ch.webhookActive ? 'เปิดอยู่' : 'ปิดอยู่'}
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        {ch.lastWebhookAt ? (
                          <Wifi className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <Wifi className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        )}
                        <span className="text-muted-foreground">
                          รับ Event จริงล่าสุด:{' '}
                          <span className="text-foreground font-mono">
                            {ch.lastWebhookAt ? formatDateTime(ch.lastWebhookAt) : 'ยังไม่มีข้อความเข้า'}
                          </span>
                        </span>
                      </li>
                    </ul>
                  </div>

                  {/* Column 2: Webhook URL & Auto-Sync */}
                  <div className="rounded-lg border border-border bg-secondary/20 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">Webhook URL ประจำบัญชีนี้</span>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => handleVerifyChannel(ch, true)}
                        className="text-[11px] font-medium text-primary hover:underline cursor-pointer disabled:opacity-50"
                      >
                        {busy === 'sync_webhook' ? 'กำลังตั้งค่า...' : 'ตั้ง Webhook อัตโนมัติ'}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        readOnly
                        value={ch.webhookUrl}
                        className="flex-1 min-w-0 h-8 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground"
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        className="h-8 w-8 shrink-0"
                        onClick={() => handleCopyWebhook(ch)}
                        title="คัดลอก Webhook URL"
                      >
                        {copiedId === ch.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span>Secret: <code className="text-foreground">{ch.channelSecretHint || 'ตั้งค่าแล้ว'}</code></span>
                      {ch.botChatMode && (
                        <span>· โหมด OA: <strong className="text-foreground">{ch.botChatMode}</strong></span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                      {ch.welcomeOnFollow && (
                        <span className="px-2 py-0.5 rounded bg-secondary text-foreground">ต้อนรับเมื่อเพิ่มเพื่อน (ฟรี)</span>
                      )}
                      {ch.sendOfflineAutoReply && (
                        <span className="px-2 py-0.5 rounded bg-secondary text-foreground">ตอบนอกเวลาทำการ (ฟรี)</span>
                      )}
                    </div>
                  </div>

                  {/* Column 3: Monthly Quota & Smart Reply Savings */}
                  <div className="rounded-lg border border-border bg-secondary/20 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">โควต้าข้อความเดือนนี้</span>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => handleRefreshQuota(ch)}
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={cn('h-3 w-3', busy === 'quota' && 'animate-spin')} />
                        รีเฟรช
                      </button>
                    </div>
                    {ch.quotaType === 'limited' && ch.quotaLimit != null ? (
                      <div className="space-y-1.5">
                        <div className="flex items-baseline justify-between font-mono tabular-nums">
                          <span className="text-sm font-semibold text-foreground">
                            {(ch.quotaUsed ?? 0).toLocaleString()} / {ch.quotaLimit.toLocaleString()}
                          </span>
                          <span className="text-[11px] text-muted-foreground">{quotaPct ?? 0}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-secondary overflow-hidden">
                          <div
                            className={cn(
                              'h-full rounded-full transition-all',
                              (quotaPct ?? 0) >= 90 ? 'bg-red-500' : (quotaPct ?? 0) >= 70 ? 'bg-amber-500' : 'bg-[var(--line-solid)]'
                            )}
                            style={{ width: `${quotaPct ?? 0}%` }}
                          />
                        </div>
                      </div>
                    ) : ch.quotaType === 'none' ? (
                      <div className="text-xs text-foreground">
                        ใช้ไปแล้ว <span className="font-mono font-semibold">{(ch.quotaUsed ?? 0).toLocaleString()}</span> ข้อความ (ไม่จำกัดเพดาน)
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">กด “ทดสอบการเชื่อมต่อ” หรือ “รีเฟรช” เพื่อดูโควต้าล่าสุด</div>
                    )}
                    <div className="pt-1 border-t border-border/60 flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground inline-flex items-center gap-1">
                        <Sparkles className="h-3 w-3 text-[var(--line-text)]" />
                        ประหยัดด้วย Reply ฟรีเดือนนี้
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-[var(--line-text)]">
                        {(ch.monthlyReplySavedCount || 0).toLocaleString()} ข้อความ
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit LINE OA Modal */}
      <Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `แก้ไขการเชื่อมต่อ LINE OA — ${editing.name}` : 'เพิ่มการเชื่อมต่อ LINE Official Account'}
        description="กรอกแค่ Channel ID และ Channel Secret ระบบจะดึงข้อมูล OA และตั้งค่า Webhook ให้อัตโนมัติ"
        className="max-w-lg"
      >
        <form onSubmit={handleSaveChannel} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">ชื่อเรียกบัญชีในหลังบ้าน (เว้นว่างให้ดึงชื่อ OA อัตโนมัติ)</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="เช่น LINE ร้านหลัก, LINE ฝ่ายขาย"
                maxLength={80}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">สีป้ายแยก OA</label>
              <div className="flex items-center gap-1.5 h-9">
                {LINE_COLOR_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setBadgeColor(c)}
                    className={cn(
                      'h-6 w-6 rounded-full cursor-pointer transition-transform',
                      badgeColor === c && 'ring-2 ring-offset-2 ring-foreground scale-110'
                    )}
                    style={{ backgroundColor: c }}
                    aria-label={`เลือกสี ${c}`}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Auth Mode Toggle */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">รูปแบบการเชื่อมต่อ API</label>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-secondary">
              <button
                type="button"
                onClick={() => setAuthMode('stateless')}
                className={cn(
                  'py-1.5 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  authMode === 'stateless' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                เชื่อมต่อด่วน 2 ช่อง (แนะนำ)
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('long_lived')}
                className={cn(
                  'py-1.5 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  authMode === 'long_lived' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                กรอก Access Token เอง
              </button>
            </div>
          </div>

          {authMode === 'stateless' ? (
            <div className="space-y-3 rounded-lg border border-border bg-secondary/20 p-3.5">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">Channel ID *</label>
                <Input
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  placeholder="ตัวเลข 10 หลัก เช่น 2001234567"
                  className="font-mono"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  Channel Secret {editing?.hasChannelSecret ? `(เว้นว่างเพื่อใช้ค่าเดิม ${editing.channelSecretHint})` : '*'}
                </label>
                <Input
                  type="password"
                  value={channelSecret}
                  onChange={(e) => setChannelSecret(e.target.value)}
                  placeholder={editing?.hasChannelSecret ? 'กรอกเฉพาะเมื่อต้องการเปลี่ยน Secret ใหม่' : 'วาง Channel Secret จาก LINE OA Manager'}
                  className="font-mono"
                  required={!editing?.hasChannelSecret}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                ระบบจะขอ Stateless Access Token (อายุ 15 นาที) ให้อัตโนมัติ ปลอดภัยกว่าและไม่ต้องเข้าไปกด Issue Token ยาวๆ
              </p>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-border bg-secondary/20 p-3.5">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  Channel Secret {editing?.hasChannelSecret ? `(เว้นว่างเพื่อใช้ค่าเดิม ${editing.channelSecretHint})` : '*'}
                </label>
                <Input
                  type="password"
                  value={channelSecret}
                  onChange={(e) => setChannelSecret(e.target.value)}
                  placeholder="จาก LINE Developers Console → แท็บ Basic settings"
                  className="font-mono"
                  required={!editing?.hasChannelSecret}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  Channel Access Token (Long-lived){' '}
                  {editing?.hasAccessToken ? `(เว้นว่างเพื่อใช้ค่าเดิม ${editing.accessTokenHint})` : '*'}
                </label>
                <Input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="จาก LINE Developers Console → แท็บ Messaging API → Issue"
                  className="font-mono"
                  required={!editing?.hasAccessToken}
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">หมวดหมู่เริ่มต้นสำหรับแชตใหม่จาก LINE OA นี้</label>
            <Select value={defaultCategoryId} onChange={(e) => setDefaultCategoryId(e.target.value)}>
              {desk.categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="mt-0.5 rounded border-border accent-primary"
              />
              <span>
                <strong className="text-foreground">เปิดรับแชตจากบัญชีนี้ทันที</strong>
                <span className="block text-[11px] text-muted-foreground">รับข้อความและแจ้งเตือนเข้า Inbox แบบเรียลไทม์</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={welcomeOnFollow}
                onChange={(e) => setWelcomeOnFollow(e.target.checked)}
                className="mt-0.5 rounded border-border accent-primary"
              />
              <span>
                <strong className="text-foreground">ส่งชุดข้อความต้อนรับของ ZZChat เมื่อลูกค้าเพิ่มเพื่อน (ฟรี 0 โควต้า)</strong>
                <span className="block text-[11px] text-muted-foreground">ใช้ข้อความ/รูปต้อนรับจากแท็บ แบรนด์ & ต้อนรับ (แนะนำปิดข้อความทักทายเดิมฝั่ง LINE เพื่อไม่ให้ส่งซ้อน)</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={sendOfflineAutoReply}
                onChange={(e) => setSendOfflineAutoReply(e.target.checked)}
                className="mt-0.5 rounded border-border accent-primary"
              />
              <span>
                <strong className="text-foreground">ส่งข้อความนอกเวลาทำการอัตโนมัติ (ฟรี 0 โควต้า)</strong>
                <span className="block text-[11px] text-muted-foreground">ส่งผ่าน Reply Token ฟรีเมื่อลูกค้าทักเปิดเคสใหม่นอกเวลาทำการ</span>
              </span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)} disabled={saving}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'กำลังตรวจสอบและเชื่อมต่อ...' : editing ? 'บันทึกและตรวจสอบการเชื่อมต่อ' : 'บันทึกและเชื่อมต่อ LINE OA'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Confirm Delete Channel Dialog */}
      <Dialog
        open={Boolean(pendingDelete)}
        onClose={() => !deleting && setPendingDelete(null)}
        title="ยืนยันการยกเลิกเชื่อมต่อ LINE OA"
        description={
          pendingDelete
            ? `ต้องการลบการเชื่อมต่อ "${pendingDelete.name}" ออกจากระบบหรือไม่? ระบบจะหยุดรับแชตจากบัญชีนี้ แต่ประวัติแชตและรายชื่อลูกค้าเดิมทั้งหมดจะยังคงอยู่ในฐานข้อมูล`
            : ''
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => setPendingDelete(null)} disabled={deleting}>
            ยกเลิก
          </Button>
          <Button type="button" variant="destructive" onClick={handleDeleteChannel} disabled={deleting}>
            {deleting ? 'กำลังลบ...' : 'ยืนยันยกเลิกการเชื่อมต่อ'}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
