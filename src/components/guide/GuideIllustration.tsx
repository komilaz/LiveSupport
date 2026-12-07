import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BellOff,
  BellRing,
  ChevronRight,
  Download,
  GripVertical,
  HelpCircle,
  ImagePlus,
  Inbox,
  KeyRound,
  MessageSquare,
  Palette,
  Pin,
  Plus,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  UserRound,
  Users,
  Volume2,
} from 'lucide-react';
import React from 'react';
import { cn } from '../../lib/utils.ts';
import type { GuideChapterId, GuideDeviceMode } from './guideData.ts';

interface GuideIllustrationProps {
  chapterId: GuideChapterId;
  deviceMode: GuideDeviceMode;
  brandName: string;
  logoUrl: string | null;
  activePin: number | null;
  onSelectPin: (pin: number) => void;
}

function CalloutPin({
  num,
  active,
  onClick,
  className,
}: {
  num: number;
  active: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={`ดูคำอธิบายขั้นตอนที่ ${num}`}
      aria-label={`ขั้นตอนที่ ${num}`}
      className={cn(
        'h-6 w-6 rounded-full font-mono tabular-nums text-[11px] font-bold inline-flex items-center justify-center transition-transform duration-150 shadow-md cursor-pointer select-none border-2 border-white dark:border-slate-950 shrink-0 z-10',
        active
          ? 'bg-primary text-primary-foreground scale-125 ring-4 ring-primary/35'
          : 'bg-primary text-primary-foreground hover:scale-110',
        className
      )}
    >
      {num}
    </button>
  );
}

function DesktopFrame({
  brandName,
  logoUrl,
  activeNav,
  topRight,
  children,
}: {
  brandName: string;
  logoUrl: string | null;
  activeNav: string;
  topRight?: React.ReactNode;
  children: React.ReactNode;
}) {
  const navList = ['กล่องแชท & คิว', 'รายชื่อลูกค้า', 'สถิติซัพพอร์ต', 'ตั้งค่าระบบ & FAQ'];
  return (
    <div className="w-full rounded-xl border border-border bg-card shadow-sm overflow-hidden text-foreground select-none">
      {/* Browser Chrome */}
      <div className="h-8 px-3 border-b border-border bg-secondary/50 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
        </div>
        <div className="flex-1 max-w-[260px] h-5 rounded-md bg-background/80 border border-border px-2 flex items-center gap-1.5 text-[10px] text-muted-foreground truncate">
          {logoUrl ? (
            <img src={logoUrl} alt="" className="h-3 w-3 rounded-xs object-cover shrink-0" />
          ) : (
            <span className="h-2.5 w-2.5 rounded-xs bg-primary shrink-0" />
          )}
          <span className="truncate font-mono">{brandName.toLowerCase().replace(/\s+/g, '')}.app/admin</span>
        </div>
        <span className="text-[10px] text-muted-foreground font-mono">Desktop</span>
      </div>

      {/* App Shell */}
      <div className="grid grid-cols-[128px_1fr] min-h-[285px]">
        {/* Mini Sidebar */}
        <div className="border-r border-border bg-card p-2 flex flex-col justify-between">
          <div className="space-y-1">
            <div className="px-1.5 py-1.5 flex items-center gap-1.5 border-b border-border/70 mb-1.5">
              {logoUrl ? (
                <img src={logoUrl} alt="" className="h-4 w-4 rounded-sm object-cover shrink-0" />
              ) : (
                <span className="h-4 w-4 rounded-sm bg-primary text-primary-foreground text-[9px] font-bold inline-flex items-center justify-center shrink-0">
                  {(brandName.charAt(0) || 'E').toUpperCase()}
                </span>
              )}
              <span className="text-[11px] font-bold truncate">{brandName}</span>
            </div>
            {navList.map((label) => (
              <div
                key={label}
                className={cn(
                  'px-2 py-1.5 rounded-md text-[10px] font-medium truncate',
                  activeNav === label ? 'bg-accent text-accent-foreground font-semibold' : 'text-muted-foreground'
                )}
              >
                {label}
              </div>
            ))}
          </div>
          <div className="rounded-md border border-border bg-background/70 px-2 py-1.5 text-[9.5px]">
            <div className="font-semibold text-foreground truncate">แอดมินพิม</div>
            <div className="text-muted-foreground truncate">Superadmin</div>
          </div>
        </div>

        {/* Main Workspace */}
        <div className="flex flex-col min-w-0 bg-background/60">
          <div className="h-9 px-3 border-b border-border bg-card flex items-center justify-between gap-2">
            <div className="text-[10.5px] text-muted-foreground truncate">
              {brandName} / <span className="text-foreground font-medium">{activeNav}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">{topRight}</div>
          </div>
          <div className="flex-1 p-3 relative">{children}</div>
        </div>
      </div>
    </div>
  );
}

function MobileFrame({
  brandName,
  headerTitle,
  topRight,
  activeTab,
  hideBottomNav,
  children,
}: {
  brandName: string;
  headerTitle: string;
  topRight?: React.ReactNode;
  activeTab: string;
  hideBottomNav?: boolean;
  children: React.ReactNode;
}) {
  const bottomTabs = [
    { id: 'แชท', icon: Inbox },
    { id: 'ลูกค้า', icon: Users },
    { id: 'ตั้งค่า', icon: Settings },
    { id: 'คู่มือ', icon: HelpCircle },
  ];

  return (
    <div className="mx-auto w-full max-w-[296px] rounded-[26px] border-2 border-border bg-card shadow-sm overflow-hidden text-foreground select-none">
      {/* Phone Top Notch / Status Bar */}
      <div className="h-6 px-4 bg-card flex items-center justify-between text-[9.5px] font-mono tabular-nums text-muted-foreground border-b border-border/50">
        <span>09:41</span>
        <span className="h-1.5 w-12 rounded-full bg-border" />
        <span>5G</span>
      </div>

      {/* Mobile Header */}
      <div className="h-10 px-3 border-b border-border bg-card flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-bold truncate">{brandName}</span>
          <span className="text-muted-foreground text-[10px]">/</span>
          <span className="text-[10.5px] font-medium text-muted-foreground truncate">{headerTitle}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">{topRight}</div>
      </div>

      {/* Mobile Content */}
      <div className="min-h-[300px] bg-background/70 p-2.5 relative flex flex-col">{children}</div>

      {/* Mobile Bottom Nav */}
      {!hideBottomNav && (
        <div className="h-12 border-t border-border bg-card grid grid-cols-4 items-center px-1">
          {bottomTabs.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <div
                key={item.id}
                className={cn(
                  'flex flex-col items-center justify-center gap-0.5 text-[9.5px] font-medium',
                  isActive ? 'text-primary' : 'text-muted-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.id}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function GuideIllustration({
  chapterId,
  deviceMode,
  brandName,
  logoUrl,
  activePin,
  onSelectPin,
}: GuideIllustrationProps) {
  const pin = (num: number, className?: string) => (
    <CalloutPin num={num} active={activePin === num} onClick={() => onSelectPin(num)} className={className} />
  );

  // =========================================================================
  // CHAPTER 01: Login, Display Alias & Personal Profile
  // =========================================================================
  if (chapterId === 'login-profile') {
    if (deviceMode === 'desktop') {
      return (
        <DesktopFrame
          brandName={brandName}
          logoUrl={logoUrl}
          activeNav="กล่องแชท & คิว"
          topRight={
            <div className="relative flex items-center gap-1.5">
              <div className="h-6 px-2 rounded-md border border-primary/50 bg-accent/50 flex items-center gap-1 text-[10px] font-medium">
                <ShieldCheck className="h-3 w-3 text-primary" />
                <span>แอดมินพิม</span>
              </div>
              {pin(2, '-ml-1')}
            </div>
          }
        >
          <div className="grid grid-cols-2 gap-3 h-full">
            {/* Left: Login Card Preview */}
            <div className="rounded-lg border border-border bg-card p-3 space-y-2 relative">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold">เข้าสู่ระบบหลังบ้าน</div>
                {pin(1)}
              </div>
              <div className="space-y-1.5">
                <div className="rounded-md border border-border bg-background px-2 py-1 text-[10px] text-muted-foreground">
                  ชื่อผู้ใช้: <span className="font-mono text-foreground">admin</span>
                </div>
                <div className="rounded-md border border-border bg-background px-2 py-1 text-[10px] text-muted-foreground">
                  รหัสผ่าน: <span className="font-mono text-foreground">••••••</span>
                </div>
                <div className="rounded-md bg-primary text-primary-foreground py-1.5 text-center text-[10px] font-semibold">
                  เข้าสู่ระบบ
                </div>
              </div>
            </div>

            {/* Right: Profile Alias & Password Modal */}
            <div className="rounded-lg border border-border bg-card p-3 space-y-2.5">
              <div className="flex items-center justify-between border-b border-border pb-1.5">
                <span className="text-[11px] font-semibold">ตั้งค่าโปรไฟล์และนามแฝง</span>
                <div className="flex items-center gap-1 text-[9.5px]">
                  <span className="px-1.5 py-0.5 rounded bg-accent text-accent-foreground font-medium">โปรไฟล์</span>
                  <span className="px-1.5 py-0.5 text-muted-foreground flex items-center gap-0.5">
                    <KeyRound className="h-2.5 w-2.5" /> รหัสผ่าน
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 relative">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] text-muted-foreground">ชื่อนามแฝง (ลูกค้าเห็น)</span>
                  {pin(3)}
                </div>
                <div className="rounded-md border border-primary/50 bg-background px-2 py-1 text-[10.5px] font-medium">
                  แอดมินพิม
                </div>
                <div className="flex items-center gap-2 text-[9.5px] text-muted-foreground pt-0.5">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">● ออนไลน์</span>
                  <span>· ไม่ว่าง · ออฟไลน์</span>
                </div>
              </div>

              <div className="pt-2 border-t border-border/70 flex items-center justify-between gap-2">
                <div className="text-[10px] text-muted-foreground flex items-center gap-1">
                  <KeyRound className="h-3 w-3 text-primary" />
                  <span>เปลี่ยนรหัสผ่านของตนเองได้ทันที</span>
                </div>
                {pin(4)}
              </div>
            </div>
          </div>
        </DesktopFrame>
      );
    }

    return (
      <MobileFrame
        brandName={brandName}
        headerTitle="โปรไฟล์"
        activeTab="แชท"
        topRight={
          <div className="flex items-center gap-1">
            <span className="px-1.5 py-0.5 rounded border border-primary/50 bg-accent/50 text-[9.5px] font-medium">
              แอดมินพิม
            </span>
            {pin(2)}
          </div>
        }
      >
        <div className="space-y-2.5">
          <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold">ล็อกอินหลังบ้าน</span>
              {pin(1)}
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[9.5px]">
              <div className="rounded border border-border bg-background px-2 py-1 font-mono">admin</div>
              <div className="rounded border border-border bg-background px-2 py-1 font-mono">••••••</div>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold">แก้ไขชื่อนามแฝง & สถานะ</span>
              {pin(3)}
            </div>
            <div className="rounded border border-primary/50 bg-background px-2 py-1.5 text-[10px] font-medium">
              แอดมินพิม (ชื่อที่แสดงให้ลูกค้าเห็น)
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-border/60 text-[10px]">
              <span className="flex items-center gap-1 text-muted-foreground">
                <KeyRound className="h-3 w-3 text-primary" /> แท็บเปลี่ยนรหัสผ่าน
              </span>
              {pin(4)}
            </div>
          </div>
        </div>
      </MobileFrame>
    );
  }

  // =========================================================================
  // CHAPTER 02: Queue, Inbox Chat, Canned Responses & Chat Handoff
  // =========================================================================
  if (chapterId === 'inbox-handoff') {
    if (deviceMode === 'desktop') {
      return (
        <DesktopFrame brandName={brandName} logoUrl={logoUrl} activeNav="กล่องแชท & คิว">
          <div className="grid grid-cols-[155px_1fr] gap-2.5 h-full min-h-[235px]">
            {/* Queue & Room List */}
            <div className="rounded-lg border border-border bg-card flex flex-col overflow-hidden">
              <div className="px-2 py-1.5 border-b border-border flex items-center justify-between">
                <span className="text-[10px] font-semibold">รอรับแชต (2) · แชทฉัน</span>
                {pin(1)}
              </div>
              <div className="divide-y divide-border/60 text-[10px]">
                <div className="p-2 bg-accent/50">
                  <div className="flex items-center justify-between font-semibold">
                    <span className="truncate">สุดา รัตนโชติ</span>
                    <span className="font-mono text-amber-600 dark:text-amber-400">คิว #1</span>
                  </div>
                  <div className="text-[9.5px] text-muted-foreground truncate">แจ้งชำระเงินแพ็กเกจค่ะ</div>
                </div>
                <div className="p-2">
                  <div className="font-medium truncate">วิชัย เจริญกิจ</div>
                  <div className="text-[9.5px] text-muted-foreground truncate">สอบถามการติดตั้ง Widget</div>
                </div>
              </div>
            </div>

            {/* Active Chat Window */}
            <div className="rounded-lg border border-border bg-card flex flex-col overflow-hidden">
              <div className="px-2.5 py-1.5 border-b border-border flex items-center justify-between gap-1">
                <div className="text-[10.5px] font-semibold truncate">สุดา รัตนโชติ · ชำระเงิน</div>
                <div className="flex items-center gap-1">
                  <span className="px-1.5 py-0.5 rounded border border-border text-[9.5px]">โอนแชต</span>
                  <span className="px-1.5 py-0.5 rounded border border-border text-[9.5px]">ปิดเคส</span>
                  {pin(4)}
                </div>
              </div>

              <div className="flex-1 p-2.5 space-y-2 bg-background/50">
                <div className="flex items-center justify-between rounded-md border border-primary/40 bg-accent/40 px-2 py-1.5">
                  <span className="text-[10px] font-medium">ลูกค้ารอรับแชตในคิว #1</span>
                  <div className="flex items-center gap-1">
                    <span className="px-2 py-0.5 rounded bg-primary text-primary-foreground text-[9.5px] font-semibold">
                      รับแชตนี้
                    </span>
                    {pin(2)}
                  </div>
                </div>

                <div className="max-w-[78%] rounded-lg border border-border bg-card px-2.5 py-1.5 text-[10px]">
                  โอนเงินชำระแพ็กเกจรายปีไปแล้วค่ะ ช่วยเช็กให้หน่อย
                </div>
                <div className="ml-auto max-w-[78%] rounded-lg bg-primary text-primary-foreground px-2.5 py-1.5 text-[10px]">
                  สวัสดีครับ แอดมินพิมตรวจสอบยอดให้ทันทีครับ
                </div>
              </div>

              <div className="px-2 py-1.5 border-t border-border flex items-center gap-1.5">
                <ImagePlus className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <div className="flex-1 rounded border border-border bg-background px-2 py-1 text-[9.5px] text-muted-foreground">
                  พิมพ์ <span className="font-mono text-primary font-semibold">/slip</span> เพื่อแทรกข้อความด่วน...
                </div>
                {pin(3)}
                <span className="h-6 w-6 rounded bg-primary text-primary-foreground inline-flex items-center justify-center">
                  <Send className="h-3 w-3" />
                </span>
              </div>
            </div>
          </div>
        </DesktopFrame>
      );
    }

    return (
      <MobileFrame
        brandName={brandName}
        headerTitle="ห้องแชท"
        activeTab="แชท"
        hideBottomNav
        topRight={
          <div className="flex items-center gap-1">
            <span className="px-1.5 py-0.5 rounded border border-border text-[9px]">โอนแชต</span>
            {pin(4)}
          </div>
        }
      >
        <div className="flex-1 flex flex-col justify-between gap-2">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[10px] pb-1 border-b border-border/70">
              <span className="flex items-center gap-1 font-semibold">
                <ArrowLeft className="h-3 w-3" /> สุดา รัตนโชติ
              </span>
              {pin(1)}
            </div>

            <div className="rounded-lg border border-primary/40 bg-accent/40 px-2.5 py-2 flex items-center justify-between gap-1">
              <span className="text-[10px] font-medium">รอรับแชต คิว #1</span>
              <div className="flex items-center gap-1">
                <span className="px-2 py-0.5 rounded bg-primary text-primary-foreground text-[9.5px] font-semibold">
                  รับแชต
                </span>
                {pin(2)}
              </div>
            </div>

            <div className="max-w-[85%] rounded-lg border border-border bg-card px-2.5 py-1.5 text-[10px]">
              โอนเงินแล้วค่ะ ส่งสลิปให้ดูนะคะ
            </div>
            <div className="ml-auto max-w-[85%] rounded-lg bg-primary text-primary-foreground px-2.5 py-1.5 text-[10px]">
              ได้รับสลิปแล้วครับ กำลังอัปเดตให้ครับ
            </div>
          </div>

          <div className="pt-2 border-t border-border flex items-center gap-1.5">
            <ImagePlus className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="flex-1 rounded-md border border-border bg-card px-2 py-1.5 text-[10px] text-muted-foreground">
              พิมพ์ / หรือข้อความ...
            </div>
            {pin(3)}
            <span className="h-7 w-7 rounded-md bg-primary text-primary-foreground inline-flex items-center justify-center shrink-0">
              <Send className="h-3.5 w-3.5" />
            </span>
          </div>
        </div>
      </MobileFrame>
    );
  }

  // =========================================================================
  // CHAPTER 03: Distinct Browser Sounds, Pin & Per-Admin Room Mute
  // =========================================================================
  if (chapterId === 'sound-mute-pin') {
    if (deviceMode === 'desktop') {
      return (
        <DesktopFrame
          brandName={brandName}
          logoUrl={logoUrl}
          activeNav="กล่องแชท & คิว"
          topRight={
            <div className="flex items-center gap-1">
              <span className="h-6 w-6 rounded border border-primary/60 bg-accent/60 inline-flex items-center justify-center">
                <Volume2 className="h-3.5 w-3.5 text-primary" />
              </span>
              {pin(1)}
            </div>
          }
        >
          <div className="grid grid-cols-[1fr_190px] gap-3 h-full">
            {/* Left: Chat Header with Mute & Pin */}
            <div className="rounded-lg border border-border bg-card flex flex-col overflow-hidden">
              <div className="px-2.5 py-2 border-b border-border flex items-center justify-between gap-1">
                <span className="text-[10.5px] font-semibold truncate">สมชาย ใจดี</span>
                <div className="flex items-center gap-1">
                  <span className="h-6 px-1.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 inline-flex items-center gap-1 text-[9.5px] font-medium">
                    <BellOff className="h-3 w-3" /> ปิดเสียงห้องนี้
                  </span>
                  {pin(3)}
                  <span className="h-6 px-1.5 rounded border border-primary/40 bg-accent/50 text-primary inline-flex items-center gap-1 text-[9.5px] font-medium">
                    <Pin className="h-3 w-3" /> ปักหมุด
                  </span>
                  {pin(4)}
                </div>
              </div>
              <div className="p-2.5 space-y-2 text-[10px]">
                <div className="rounded-md border border-border bg-background/60 p-2 flex items-center justify-between">
                  <span className="font-medium">ลูกค้า #1 สมชาย</span>
                  <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <BellOff className="h-3 w-3" /> ปิดเสียงเฉพาะบัญชีคุณ
                  </span>
                </div>
                <div className="rounded-md border border-border bg-background/60 p-2 flex items-center justify-between">
                  <span className="font-medium">ลูกค้า #2 สุดา</span>
                  <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                    <BellRing className="h-3 w-3" /> เปิดเสียงปกติ
                  </span>
                </div>
              </div>
            </div>

            {/* Right: Browser Sound Popover */}
            <div className="rounded-lg border border-border bg-card p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold">ทดสอบเสียงแยก 2 แบบ</span>
                {pin(2)}
              </div>
              <div className="rounded-md border border-border bg-background/60 px-2 py-1.5 flex items-center justify-between text-[9.5px]">
                <span className="flex items-center gap-1 font-medium">
                  <BellRing className="h-3 w-3 text-primary" /> เสียงกริ่ง (แชทใหม่)
                </span>
                <span className="text-primary font-semibold">ทดสอบ</span>
              </div>
              <div className="rounded-md border border-border bg-background/60 px-2 py-1.5 flex items-center justify-between text-[9.5px]">
                <span className="flex items-center gap-1 font-medium">
                  <MessageSquare className="h-3 w-3 text-emerald-500" /> เสียงบริ๊ง (ข้อความ)
                </span>
                <span className="text-primary font-semibold">ทดสอบ</span>
              </div>
              <p className="text-[9.5px] text-muted-foreground leading-relaxed">
                แอดมินแต่ละคนกดปิดเสียงรายห้องได้อิสระโดยไม่กระทบแอดมินท่านอื่น
              </p>
            </div>
          </div>
        </DesktopFrame>
      );
    }

    return (
      <MobileFrame
        brandName={brandName}
        headerTitle="เสียงแจ้งเตือน"
        activeTab="แชท"
        topRight={
          <div className="flex items-center gap-1">
            <span className="h-6 w-6 rounded border border-primary/50 bg-accent/50 inline-flex items-center justify-center">
              <Volume2 className="h-3.5 w-3.5 text-primary" />
            </span>
            {pin(1)}
          </div>
        }
      >
        <div className="space-y-2.5">
          <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold">เมนูทดสอบเสียงเบราว์เซอร์</span>
              {pin(2)}
            </div>
            <div className="rounded border border-border bg-background px-2 py-1.5 flex justify-between text-[9.5px]">
              <span>เสียงกริ่ง · ลูกค้าเปิดแชทใหม่</span>
              <span className="text-primary font-semibold">ทดสอบ</span>
            </div>
            <div className="rounded border border-border bg-background px-2 py-1.5 flex justify-between text-[9.5px]">
              <span>เสียงบริ๊ง · ลูกค้าส่งข้อความ</span>
              <span className="text-primary font-semibold">ทดสอบ</span>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-2.5 space-y-2">
            <div className="text-[10px] font-semibold">ควบคุมรายห้องแชท (แยกต่อแอดมิน)</div>
            <div className="flex items-center justify-between rounded border border-border bg-background px-2 py-1.5 text-[9.5px]">
              <span>ปิดเสียงเฉพาะลูกค้าคนนี้</span>
              <div className="flex items-center gap-1">
                <BellOff className="h-3.5 w-3.5 text-amber-500" />
                {pin(3)}
              </div>
            </div>
            <div className="flex items-center justify-between rounded border border-border bg-background px-2 py-1.5 text-[9.5px]">
              <span>ปักหมุดแชทไว้ด้านบนสุด</span>
              <div className="flex items-center gap-1">
                <Pin className="h-3.5 w-3.5 text-primary" />
                {pin(4)}
              </div>
            </div>
          </div>
        </div>
      </MobileFrame>
    );
  }

  // =========================================================================
  // CHAPTER 04: Customer Directory, Chat History & CSV/Excel Export
  // =========================================================================
  if (chapterId === 'customers-export') {
    if (deviceMode === 'desktop') {
      return (
        <DesktopFrame brandName={brandName} logoUrl={logoUrl} activeNav="รายชื่อลูกค้า">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-1">
                <div className="flex-1 max-w-[190px] rounded-md border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground flex items-center gap-1">
                  <Search className="h-3 w-3" /> ค้นหาชื่อ / เบอร์โทร...
                </div>
                {pin(1)}
              </div>
              <div className="flex items-center gap-1">
                <span className="px-2 py-1 rounded-md border border-border bg-card text-[9.5px] font-medium inline-flex items-center gap-1">
                  <Download className="h-3 w-3" /> CSV
                </span>
                <span className="px-2 py-1 rounded-md bg-primary text-primary-foreground text-[9.5px] font-semibold inline-flex items-center gap-1">
                  <Download className="h-3 w-3" /> Excel
                </span>
                {pin(4)}
              </div>
            </div>

            <div className="grid grid-cols-[1.15fr_1fr] gap-2.5">
              {/* Directory Table */}
              <div className="rounded-lg border border-border bg-card overflow-hidden text-[10px]">
                <div className="px-2.5 py-1.5 border-b border-border bg-secondary/40 font-medium text-muted-foreground flex justify-between">
                  <span>ชื่อ-สกุล / เบอร์โทร</span>
                  <span>รอบแชท</span>
                </div>
                <div className="divide-y divide-border/60">
                  <div className="px-2.5 py-2 bg-accent/50 flex items-center justify-between gap-1">
                    <div className="min-w-0">
                      <div className="font-semibold truncate">สมชาย ใจดี</div>
                      <div className="text-[9.5px] font-mono text-muted-foreground">081-234-5678 · VIP</div>
                    </div>
                    {pin(2)}
                  </div>
                  <div className="px-2.5 py-2 flex items-center justify-between">
                    <div>
                      <div className="font-medium">นิภา สุวรรณภูมิ</div>
                      <div className="text-[9.5px] font-mono text-muted-foreground">086-555-9080</div>
                    </div>
                    <span className="font-mono tabular-nums text-muted-foreground">2</span>
                  </div>
                </div>
              </div>

              {/* History Panel */}
              <div className="rounded-lg border border-border bg-card p-2.5 space-y-2 text-[10px]">
                <div className="flex items-center justify-between border-b border-border pb-1.5">
                  <span className="font-semibold">ประวัติแชท · สมชาย ใจดี</span>
                  {pin(3)}
                </div>
                <div className="space-y-1.5">
                  <div className="rounded bg-secondary/60 px-2 py-1 text-[9.5px]">ขอใบกำกับภาษี #ED-9402 ครับ</div>
                  <div className="rounded bg-primary/15 px-2 py-1 text-[9.5px]">ส่งเข้าอีเมลเรียบร้อยแล้วครับ</div>
                </div>
                <div className="rounded-md bg-primary text-primary-foreground py-1 text-center text-[9.5px] font-semibold">
                  เปิดคุยต่อในกล่องแชท
                </div>
              </div>
            </div>
          </div>
        </DesktopFrame>
      );
    }

    return (
      <MobileFrame brandName={brandName} headerTitle="รายชื่อลูกค้า" activeTab="ลูกค้า">
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="flex-1 rounded-md border border-border bg-card px-2 py-1.5 text-[10px] text-muted-foreground flex items-center gap-1">
              <Search className="h-3 w-3" /> ค้นหาชื่อ / เบอร์...
            </div>
            {pin(1)}
          </div>

          <div className="flex items-center justify-between gap-1.5">
            <span className="flex-1 rounded-md border border-border bg-card py-1.5 text-center text-[9.5px] font-medium">
              ส่งออก CSV
            </span>
            <span className="flex-1 rounded-md bg-primary text-primary-foreground py-1.5 text-center text-[9.5px] font-semibold">
              ส่งออก Excel
            </span>
            {pin(4)}
          </div>

          <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[10.5px] font-semibold">สมชาย ใจดี</div>
                <div className="text-[9.5px] font-mono text-muted-foreground">081-234-5678 · 3 รอบแชท</div>
              </div>
              {pin(2)}
            </div>
            <div className="pt-1.5 border-t border-border/70 flex items-center justify-between text-[9.5px]">
              <span className="text-primary font-medium">ดูประวัติแชทเก่า · ติดแท็ก VIP</span>
              {pin(3)}
            </div>
          </div>
        </div>
      </MobileFrame>
    );
  }

  // =========================================================================
  // CHAPTER 05: FAQ Auto-Reply Manager
  // =========================================================================
  if (chapterId === 'faq-manager') {
    if (deviceMode === 'desktop') {
      return (
        <DesktopFrame brandName={brandName} logoUrl={logoUrl} activeNav="ตั้งค่าระบบ & FAQ">
          <div className="space-y-2.5">
            {/* Settings Tabs */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-secondary/70 p-0.5 rounded-md text-[9.5px]">
                <span className="px-2 py-1 text-muted-foreground">แบรนด์ & ต้อนรับ</span>
                <span className="px-2 py-1 rounded bg-card font-semibold text-foreground">คำถามที่พบบ่อย (FAQ)</span>
                {pin(1)}
              </div>
              <div className="flex items-center gap-1">
                <span className="px-2 py-1 rounded-md bg-primary text-primary-foreground text-[9.5px] font-semibold inline-flex items-center gap-1">
                  <Plus className="h-3 w-3" /> เพิ่ม FAQ
                </span>
                {pin(2)}
              </div>
            </div>

            <div className="grid grid-cols-[1.2fr_1fr] gap-2.5">
              {/* Drag & Drop FAQ Rows */}
              <div className="rounded-lg border border-border bg-card divide-y divide-border/70 text-[10px]">
                <div className="p-2 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0">
                    <GripVertical className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold truncate">1. วิธีชำระเงินและแจ้งโอน</div>
                      <div className="text-[9px] text-muted-foreground">แสดงอยู่ · รูปคำตอบ 2 รูป</div>
                    </div>
                  </div>
                  {pin(3)}
                </div>
                <div className="p-2 flex items-center gap-1.5">
                  <GripVertical className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium truncate">2. เวลาทำการของร้าน</div>
                    <div className="text-[9px] text-muted-foreground">แสดงอยู่ · ข้อความอย่างเดียว</div>
                  </div>
                </div>
              </div>

              {/* Customer-Only Auto-Reply Preview */}
              <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[9.5px] font-semibold">
                  <span>หน้าจอลูกค้า (ตอบอัตโนมัติ)</span>
                  {pin(4)}
                </div>
                <div className="rounded-md border border-border bg-background/70 divide-y divide-border/60 text-[9.5px]">
                  <div className="px-2 py-1 flex items-center justify-between font-medium">
                    <span>วิธีชำระเงินและแจ้งโอน</span>
                    <ChevronRight className="h-3 w-3 text-primary" />
                  </div>
                  <div className="px-2 py-1 flex items-center justify-between">
                    <span>เวลาทำการของร้าน</span>
                    <ChevronRight className="h-3 w-3 text-primary" />
                  </div>
                </div>
                <div className="text-[9px] text-muted-foreground">
                  ไม่ส่งเข้า Inbox แอดมิน · มีปุ่ม FAQ ข้างช่องพิมพ์ตลอด
                </div>
              </div>
            </div>
          </div>
        </DesktopFrame>
      );
    }

    return (
      <MobileFrame brandName={brandName} headerTitle="ตั้งค่า FAQ" activeTab="ตั้งค่า">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-1">
            <span className="px-2 py-1 rounded bg-card border border-border text-[9.5px] font-semibold">
              แท็บ: คำถามที่พบบ่อย (FAQ)
            </span>
            {pin(1)}
          </div>

          <div className="rounded-lg bg-primary text-primary-foreground py-1.5 px-2.5 flex items-center justify-between text-[10px] font-semibold">
            <span className="flex items-center gap-1">
              <Plus className="h-3.5 w-3.5" /> เพิ่มหัวข้อ คำตอบ & รูปหลายรูป
            </span>
            {pin(2)}
          </div>

          <div className="rounded-lg border border-border bg-card p-2 space-y-1.5 text-[9.5px]">
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold truncate">1. วิธีชำระเงินและแจ้งโอน</span>
              <div className="flex items-center gap-1 shrink-0">
                <ArrowUp className="h-3 w-3 text-muted-foreground" />
                <ArrowDown className="h-3 w-3 text-muted-foreground" />
                {pin(3)}
              </div>
            </div>
            <div className="pt-1 border-t border-border/60 flex items-center justify-between text-muted-foreground">
              <span>ลูกค้ากดดูได้หลายข้อ · ไม่รบกวน Inbox</span>
              {pin(4)}
            </div>
          </div>
        </div>
      </MobileFrame>
    );
  }

  // =========================================================================
  // CHAPTER 06: Superadmin Branding, Unified Color Picker, Promo Gallery & RBAC
  // =========================================================================
  if (deviceMode === 'desktop') {
    return (
      <DesktopFrame brandName={brandName} logoUrl={logoUrl} activeNav="ตั้งค่าระบบ & FAQ">
        <div className="grid grid-cols-2 gap-2.5 h-full">
          {/* Left: Branding + Modern Single Color Picker */}
          <div className="rounded-lg border border-border bg-card p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold flex items-center gap-1">
                <Palette className="h-3.5 w-3.5 text-primary" /> ชื่อเว็บ & โลโก้ (Favicon)
              </span>
              {pin(1)}
            </div>
            <div className="flex items-center gap-2 rounded-md border border-border bg-background/70 px-2 py-1 text-[9.5px]">
              <span className="h-4 w-4 rounded bg-primary text-primary-foreground inline-flex items-center justify-center font-bold text-[9px]">
                {(brandName.charAt(0) || 'E').toUpperCase()}
              </span>
              <span className="font-medium truncate">{brandName}</span>
            </div>

            <div className="space-y-1.5 pt-1 border-t border-border/70">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-medium">สีธีมเดียว (Light & Dark)</span>
                {pin(2)}
              </div>
              <div
                className="h-10 rounded-md border border-border relative"
                style={{
                  background:
                    'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, var(--primary))',
                }}
              >
                <span className="h-3 w-3 rounded-full border-2 border-white shadow absolute right-4 top-2.5" />
              </div>
              <div className="h-2 rounded-full bg-gradient-to-r from-red-500 via-emerald-500 to-indigo-500" />
            </div>
          </div>

          {/* Right: Multi-Image Promo Gallery & Admin RBAC */}
          <div className="space-y-2.5">
            <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5 text-primary" /> รูปโปรโมชั่นหลายรูป
                </span>
                {pin(3)}
              </div>
              <div className="rounded border border-dashed border-border bg-secondary/30 py-1.5 text-center text-[9px] text-muted-foreground flex items-center justify-center gap-1">
                <UploadCloud className="h-3 w-3 text-primary" /> ลากวางอัปโหลด & ลากสลับลำดับ #1 #2
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" /> ทีมแอดมิน & 9 สิทธิ์
                </span>
                {pin(4)}
              </div>
              <div className="text-[9.5px] text-muted-foreground flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <UserRound className="h-3 w-3" /> @admin · แอดมินณัฐ
                </span>
                <span className="font-mono text-foreground font-medium">5/9 สิทธิ์</span>
              </div>
            </div>
          </div>
        </div>
      </DesktopFrame>
    );
  }

  return (
    <MobileFrame brandName={brandName} headerTitle="Superadmin" activeTab="ตั้งค่า">
      <div className="space-y-2 text-[9.5px]">
        <div className="rounded-lg border border-border bg-card p-2 flex items-center justify-between">
          <span className="font-semibold">ชื่อเว็บ & โลโก้ (Favicon)</span>
          {pin(1)}
        </div>

        <div className="rounded-lg border border-border bg-card p-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold">เลือกสีธีมเดียว (Light/Dark)</span>
            {pin(2)}
          </div>
          <div
            className="h-9 rounded-md border border-border"
            style={{
              background:
                'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, var(--primary))',
            }}
          />
        </div>

        <div className="rounded-lg border border-border bg-card p-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold">รูปโปรโมชั่นหลายรูป (#1 → #N)</span>
            {pin(3)}
          </div>
          <div className="flex items-center justify-between text-muted-foreground">
            <span>แตะเลือกหลายรูป · กดลูกศรเรียงลำดับ</span>
            <span className="inline-flex items-center gap-0.5">
              <ArrowLeft className="h-3 w-3" />
              <ArrowRight className="h-3 w-3" />
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-2 flex items-center justify-between">
          <span className="font-semibold">จัดการทีมแอดมิน & 9 สิทธิ์</span>
          {pin(4)}
        </div>
      </div>
    </MobileFrame>
  );
}
