import {
  BarChart3,
  BellRing,
  BookOpen,
  Code2,
  Inbox,
  MessageSquare,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { AuthGate } from './components/AuthGate.tsx';
import { ProfileAliasModal } from './components/ProfileAliasModal.tsx';
import { Button } from './components/ui/button.tsx';
import { AnalyticsView } from './components/views/AnalyticsView.tsx';
import { CustomersView } from './components/views/CustomersView.tsx';
import { EmbedDemoView } from './components/views/EmbedDemoView.tsx';
import { GuideView } from './components/views/GuideView.tsx';
import { InboxView } from './components/views/InboxView.tsx';
import { SettingsView } from './components/views/SettingsView.tsx';
import { canDo, useLiveDesk } from './hooks/useLiveDesk.ts';
import { applySiteBranding } from './lib/branding.ts';
import { installBrowserAudioUnlock, playQueueChime, unlockBrowserAudio } from './lib/sound.ts';
import { cn } from './lib/utils.ts';
import { DEFAULT_SITE_SETTINGS, type Admin, type SiteSettings } from './shared/types.ts';

type NavTab = 'inbox' | 'customers' | 'analytics' | 'demo' | 'settings' | 'guide';

function AuthenticatedWorkspace({
  token,
  currentAdmin,
  theme,
  siteSettings,
  onSiteSettingsUpdated,
  onToggleTheme,
  onAdminUpdated,
  onSessionRotated,
  onLogout,
}: {
  token: string;
  currentAdmin: Admin;
  theme: 'light' | 'dark';
  siteSettings: SiteSettings;
  onSiteSettingsUpdated: (settings: SiteSettings) => void;
  onToggleTheme: () => void;
  onAdminUpdated: (admin: Admin) => void;
  onSessionRotated: (session: { token: string; admin: Admin }) => void;
  onLogout: () => void;
}) {
  const [activeTab, setActiveTab] = useState<NavTab>('inbox');
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [soundMenuOpen, setSoundMenuOpen] = useState(false);
  const soundMenuRef = useRef<HTMLDivElement | null>(null);

  const desk = useLiveDesk({
    token,
    currentAdmin,
    initialSiteSettings: siteSettings,
    onSiteSettingsUpdated,
    onAdminUpdated,
    onUnauthorized: onLogout,
    onOpenRoomFromNotification: (roomId) => {
      setSelectedRoomId(roomId);
      setActiveTab('inbox');
      setMobileChatOpen(true);
    },
  });

  useEffect(() => {
    if (!soundMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (soundMenuRef.current && !soundMenuRef.current.contains(e.target as Node)) {
        setSoundMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [soundMenuOpen]);

  const brandName = desk.siteSettings.siteName || 'ZZChat';
  const brandMonogram = brandName.trim().slice(0, 2).toUpperCase() || 'ZZ';

  const navItems = useMemo(() => {
    const items: Array<{ id: NavTab; label: string; mobileLabel: string; icon: typeof Inbox; breadcrumb: string }> = [
      { id: 'inbox', label: 'กล่องแชท & คิว', mobileLabel: 'แชท', icon: Inbox, breadcrumb: 'กล่องแชทและคิวลูกค้า' },
    ];
    if (canDo(currentAdmin, 'canViewCustomers')) {
      items.push({
        id: 'customers',
        label: 'รายชื่อลูกค้า',
        mobileLabel: 'ลูกค้า',
        icon: Users,
        breadcrumb: 'รายชื่อลูกค้าและประวัติแชท',
      });
    }
    if (canDo(currentAdmin, 'canViewAnalytics')) {
      items.push({
        id: 'analytics',
        label: 'สถิติซัพพอร์ต',
        mobileLabel: 'สถิติ',
        icon: BarChart3,
        breadcrumb: 'สรุปสถิติและภาระงาน',
      });
    }
    if (canDo(currentAdmin, 'canAccessEmbedDemo')) {
      items.push({
        id: 'demo',
        label: 'ฝัง Widget & ทดสอบ',
        mobileLabel: 'ทดสอบ',
        icon: Code2,
        breadcrumb: 'ทดสอบหน้าเว็บลูกค้าและ Embed Code',
      });
    }
    items.push({
      id: 'settings',
      label: 'ตั้งค่าระบบ & FAQ',
      mobileLabel: 'ตั้งค่า',
      icon: Settings,
      breadcrumb: 'จัดการบัญชี แบรนด์ FAQ และระบบ',
    });
    items.push({
      id: 'guide',
      label: 'คู่มือการใช้งาน',
      mobileLabel: 'คู่มือ',
      icon: BookOpen,
      breadcrumb: 'คู่มือการใช้งานระบบหลังบ้าน',
    });
    return items;
  }, [currentAdmin]);

  // Ensure activeTab stays permitted if permissions change live
  useEffect(() => {
    if (!navItems.some((n) => n.id === activeTab)) {
      setActiveTab('inbox');
    }
  }, [navItems, activeTab]);

  const queuedCount = useMemo(() => desk.rooms.filter((r) => r.status === 'queued').length, [desk.rooms]);
  const myActiveCount = useMemo(
    () => desk.rooms.filter((r) => r.status === 'active' && r.assignedAdminId === currentAdmin.id).length,
    [desk.rooms, currentAdmin.id]
  );
  const unreadBadgeCount = useMemo(() => {
    const myUnread = desk.rooms
      .filter((r) => r.status === 'active' && r.assignedAdminId === currentAdmin.id)
      .reduce((sum, r) => sum + r.unreadByAdmin, 0);
    return myUnread + queuedCount;
  }, [desk.rooms, currentAdmin.id, queuedCount]);

  const currentNav = navItems.find((i) => i.id === activeTab) || navItems[0];

  const handleToggleMasterSound = () => {
    unlockBrowserAudio();
    const next = !desk.soundEnabled;
    desk.setSoundEnabled(next);
    if (next) {
      playQueueChime('queue');
      toast.success('เปิดเสียงแจ้งเตือนในเบราว์เซอร์แล้ว');
    } else {
      toast('ปิดเสียงแจ้งเตือนทั้งหมดชั่วคราวแล้ว');
    }
  };

  const handleTestSound = (variant: 'queue' | 'message') => {
    unlockBrowserAudio();
    playQueueChime(variant);
  };

  const handleLogoutClick = async () => {
    setProfileOpen(false);
    try {
      await desk.authFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    onLogout();
  };

  const hideMobileChrome = activeTab === 'inbox' && mobileChatOpen;

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden bg-background text-foreground">
      {/* Adaptive Sidebar: Hidden on Mobile (< md), Icon Rail on Tablet (md..lg), Full 248px on Desktop (>= lg) */}
      <aside className="hidden md:flex md:w-[72px] lg:w-[248px] shrink-0 border-r border-border bg-card flex-col justify-between transition-[width] duration-150">
        <div>
          <div className="h-14 px-3 lg:px-5 border-b border-border flex items-center justify-center lg:justify-start gap-2.5">
            {desk.siteSettings.logoUrl ? (
              <img
                src={desk.siteSettings.logoUrl}
                alt={brandName}
                className="h-7 w-7 rounded-lg object-cover border border-border shrink-0"
              />
            ) : (
              <span className="h-7 w-7 rounded-lg bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center shrink-0 lg:hidden">
                {brandMonogram}
              </span>
            )}
            <span className="text-base font-bold tracking-tight text-foreground truncate hidden lg:inline">
              {brandName}
            </span>
          </div>

          <nav className="p-2.5 lg:p-3 space-y-1" aria-label="เมนูหลัก">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileChatOpen(false);
                  }}
                  className={cn(
                    'w-full flex items-center justify-center lg:justify-between gap-2.5 px-2.5 lg:px-3 py-2.5 lg:py-2 rounded-lg text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap relative',
                    isActive
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate hidden lg:inline">{item.label}</span>
                  </span>
                  {item.id === 'inbox' && unreadBadgeCount > 0 && (
                    <span className="font-mono tabular-nums text-[11px] font-semibold text-amber-600 dark:text-amber-400 hidden lg:inline">
                      {unreadBadgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Workspace Summary & Self Alias Shortcut (Desktop) */}
        <div className="p-3 lg:p-4 border-t border-border text-xs text-muted-foreground space-y-2">
          <div className="hidden lg:block space-y-1.5">
            <div className="flex items-center justify-between">
              <span>แชทของฉัน</span>
              <span className="font-mono tabular-nums font-medium text-foreground">{myActiveCount} ห้อง</span>
            </div>
            <div className="flex items-center justify-between">
              <span>คิวรอรับแชต</span>
              <span className="font-mono tabular-nums font-medium text-foreground">{queuedCount} คิว</span>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-border/60">
              <span>การเชื่อมต่อสด</span>
              <span className={desk.connected ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400'}>
                {desk.connected ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อม...'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="w-full flex items-center justify-center lg:justify-between gap-2 rounded-lg border border-border bg-background/60 hover:bg-secondary/60 px-2.5 py-2 transition-colors cursor-pointer"
            title="ตั้งค่าโปรไฟล์และชื่อนามแฝง"
          >
            <div className="min-w-0 text-left hidden lg:block">
              <div className="text-xs font-semibold text-foreground truncate">{currentAdmin.displayName}</div>
              <div className="text-[11px] text-muted-foreground truncate">
                {currentAdmin.accountRole === 'superadmin' ? 'Superadmin' : 'Admin'} · แก้ไขนามแฝง
              </div>
            </div>
            {currentAdmin.accountRole === 'superadmin' ? (
              <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
            ) : (
              <UserRound className="h-4 w-4 text-muted-foreground shrink-0" />
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top Bar (Hidden on mobile when inside an active full-screen chat thread) */}
        <header
          className={cn(
            'h-13 md:h-14 shrink-0 border-b border-border bg-card px-4 md:px-6 items-center justify-between gap-3',
            hideMobileChrome ? 'hidden md:flex' : 'flex'
          )}
        >
          <div className="flex items-center gap-2 text-sm min-w-0">
            {desk.siteSettings.logoUrl && (
              <img
                src={desk.siteSettings.logoUrl}
                alt={brandName}
                className="h-6 w-6 rounded-md object-cover border border-border md:hidden shrink-0"
              />
            )}
            <span className="font-bold tracking-tight text-foreground md:hidden whitespace-nowrap truncate max-w-[120px]">
              {brandName}
            </span>
            <span className="hidden md:inline text-muted-foreground whitespace-nowrap">{brandName}</span>
            <span className="text-muted-foreground" aria-hidden="true">/</span>
            <span className="font-medium text-foreground truncate">{currentNav.breadcrumb}</span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Quick Access User Guide Button on Top Bar */}
            <Button
              type="button"
              variant={activeTab === 'guide' ? 'default' : 'outline'}
              size="icon"
              className="h-10 w-10 md:h-8 md:w-8"
              onClick={() => {
                setActiveTab('guide');
                setMobileChatOpen(false);
              }}
              title="คู่มือการใช้งานระบบหลังบ้าน"
              aria-label="เปิดคู่มือการใช้งานระบบหลังบ้าน"
              aria-pressed={activeTab === 'guide'}
            >
              <BookOpen className="h-4 w-4" />
            </Button>

            {/* Browser Audio Control & Distinct Sound Tester Popover */}
            <div className="relative" ref={soundMenuRef}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-10 w-10 md:h-8 md:w-8"
                onClick={() => {
                  unlockBrowserAudio();
                  setSoundMenuOpen((v) => !v);
                }}
                title="ตั้งค่าและทดสอบเสียงแจ้งเตือน"
                aria-label="ตั้งค่าเสียงแจ้งเตือน"
              >
                {desk.soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4 text-muted-foreground" />}
              </Button>

              {soundMenuOpen && (
                <div className="absolute right-0 mt-2 w-72 rounded-xl border border-border bg-popover p-3.5 shadow-lg z-50 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                    <div>
                      <div className="text-xs font-semibold text-foreground">เสียงแจ้งเตือนเบราว์เซอร์</div>
                      <div className="text-[11px] text-muted-foreground">แยกเสียงแชทใหม่และข้อความเข้า</div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={desk.soundEnabled ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-xs"
                      onClick={handleToggleMasterSound}
                    >
                      {desk.soundEnabled ? 'เปิดอยู่' : 'ปิดเสียง'}
                    </Button>
                  </div>

                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => handleTestSound('queue')}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border border-border bg-card hover:bg-secondary/70 px-3 py-2 text-left transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <BellRing className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="text-xs font-medium text-foreground truncate">เสียงกริ่ง · แชทใหม่เข้าคิว</span>
                      </span>
                      <span className="text-[11px] font-medium text-primary shrink-0">ทดสอบ</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleTestSound('message')}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border border-border bg-card hover:bg-secondary/70 px-3 py-2 text-left transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span className="text-xs font-medium text-foreground truncate">เสียงบริ๊ง · ลูกค้าส่งข้อความ</span>
                      </span>
                      <span className="text-[11px] font-medium text-primary shrink-0">ทดสอบ</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                    <div>
                      <div className="text-xs font-semibold text-foreground">แจ้งเตือนเด้งนอกเบราว์เซอร์</div>
                      <div className="text-[11px] text-muted-foreground">
                        {desk.desktopNotifPermission === 'unsupported'
                          ? 'เบราว์เซอร์นี้ไม่รองรับ'
                          : desk.desktopNotifPermission === 'denied'
                            ? 'ถูกบล็อกในการตั้งค่าเบราว์เซอร์'
                            : 'แจ้งเตือนเมื่อพับหน้าต่างหรือสลับแท็บ'}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={desk.desktopNotifEnabled ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-xs shrink-0"
                      disabled={desk.desktopNotifPermission === 'unsupported'}
                      onClick={() => desk.toggleDesktopNotifications()}
                    >
                      {desk.desktopNotifEnabled ? 'เปิดอยู่' : 'เปิดใช้'}
                    </Button>
                  </div>

                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    สามารถกดปุ่มกระดิ่งในแต่ละห้องแชทเพื่อปิดเสียงเฉพาะลูกค้ารายนั้นได้ โดยแยกอิสระเฉพาะบัญชีของคุณ
                    {desk.mutedRoomIds.length > 0 && (
                      <span className="block mt-1 font-medium text-foreground">
                        กำลังปิดเสียงอยู่ {desk.mutedRoomIds.length} ห้อง
                      </span>
                    )}
                  </p>
                </div>
              )}
            </div>

            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 md:h-8 md:w-8"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด'}
              aria-label="สลับธีม Light/Dark"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>

            {/* Profile / Display Alias Button */}
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              className="inline-flex items-center gap-2 h-10 md:h-8 px-2.5 sm:px-3 rounded-lg border border-border bg-card hover:bg-secondary/70 text-xs font-medium text-foreground transition-colors cursor-pointer max-w-[150px] sm:max-w-[200px]"
              title="จัดการชื่อนามแฝงและบัญชี"
            >
              {currentAdmin.accountRole === 'superadmin' ? (
                <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
              ) : (
                <UserRound className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              )}
              <span className="truncate">{currentAdmin.displayName}</span>
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main
          className={cn(
            'flex-1 min-h-0 overflow-y-auto',
            activeTab === 'inbox' ? 'p-0 md:p-4 lg:p-5' : 'p-4 md:p-5',
            !hideMobileChrome && 'pb-20 md:pb-5'
          )}
        >
          {activeTab === 'inbox' && (
            <div className="h-full min-h-0">
              <InboxView
                desk={desk}
                selectedRoomId={selectedRoomId}
                onSelectRoom={setSelectedRoomId}
                onMobileChatOpenChange={setMobileChatOpen}
              />
            </div>
          )}

          {activeTab === 'customers' && canDo(currentAdmin, 'canViewCustomers') && (
            <div className="h-full min-h-0">
              <CustomersView
                desk={desk}
                onOpenInInbox={(roomId) => {
                  setSelectedRoomId(roomId);
                  setActiveTab('inbox');
                  setMobileChatOpen(true);
                }}
              />
            </div>
          )}

          {activeTab === 'analytics' && canDo(currentAdmin, 'canViewAnalytics') && <AnalyticsView desk={desk} />}

          {activeTab === 'demo' && canDo(currentAdmin, 'canAccessEmbedDemo') && (
            <div className="h-full min-h-0">
              <EmbedDemoView
                desk={desk}
                appTheme={theme}
                selectedRoomId={selectedRoomId}
                onSelectRoom={setSelectedRoomId}
              />
            </div>
          )}

          {activeTab === 'settings' && <SettingsView desk={desk} />}

          {activeTab === 'guide' && (
            <GuideView
              desk={desk}
              onNavigateTab={(tab) => {
                setActiveTab(tab);
                setMobileChatOpen(false);
              }}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar (LINE OA style, hidden while inside full-screen chat) */}
      {!hideMobileChrome && (
        <nav
          aria-label="เมนูหลักมือถือ"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-card/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
        >
          <div
            className="grid items-center h-16"
            style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileChatOpen(false);
                  }}
                  className={cn(
                    'flex flex-col items-center justify-center min-h-[48px] gap-1 transition-colors relative cursor-pointer',
                    isActive ? 'text-primary' : 'text-muted-foreground'
                  )}
                >
                  <div className="relative">
                    <Icon className="h-5 w-5" />
                    {item.id === 'inbox' && unreadBadgeCount > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] font-mono font-bold flex items-center justify-center">
                        {unreadBadgeCount > 99 ? '99+' : unreadBadgeCount}
                      </span>
                    )}
                  </div>
                  <span className="text-[10.5px] font-medium leading-none truncate max-w-full px-0.5">
                    {item.mobileLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Self-Service Display Alias, Change Password & Account Modal */}
      <ProfileAliasModal
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        desk={desk}
        onProfileUpdated={onAdminUpdated}
        onSessionRotated={onSessionRotated}
        onLogout={handleLogoutClick}
      />
    </div>
  );
}

export default function App() {
  // Keep auth Bearer token in React memory + automatically restored via HttpOnly cookie on reload
  const [session, setSession] = useState<{ token: string; admin: Admin } | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [siteSettings, setSiteSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light';
    const saved = localStorage.getItem('edgedesk_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  // Auto-restore authenticated session from HttpOnly cookie on page refresh
  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'ZZChat' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { admin?: Admin; token?: string } | null) => {
        if (active && data?.admin && data?.token) {
          setSession({ token: data.token, admin: data.admin });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setRestoringSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Load public branding on boot (for Login screen, tab title, favicon, and CSS colors)
  useEffect(() => {
    let active = true;
    fetch('/api/settings/public')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SiteSettings | null) => {
        if (active && data && typeof data.siteName === 'string') {
          setSiteSettings(data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Unlock Web Audio API on first user tap/click/key anywhere in the browser
  useEffect(() => {
    return installBrowserAudioUnlock();
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('edgedesk_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    applySiteBranding(siteSettings, theme);
  }, [siteSettings, theme]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  return (
    <>
      <Toaster position="top-center" theme={theme} richColors />
      {restoringSession ? (
        <div className="h-[100dvh] w-screen flex items-center justify-center bg-background text-muted-foreground text-sm">
          กำลังตรวจสอบสถานะการเข้าสู่ระบบ...
        </div>
      ) : !session ? (
        <AuthGate
          theme={theme}
          siteSettings={siteSettings}
          onToggleTheme={toggleTheme}
          onAuthenticated={setSession}
        />
      ) : (
        <AuthenticatedWorkspace
          token={session.token}
          currentAdmin={session.admin}
          theme={theme}
          siteSettings={siteSettings}
          onSiteSettingsUpdated={setSiteSettings}
          onToggleTheme={toggleTheme}
          onAdminUpdated={(admin) => setSession((prev) => (prev ? { ...prev, admin } : null))}
          onSessionRotated={setSession}
          onLogout={() => {
            setSession(null);
            toast('ออกจากระบบแล้ว');
          }}
        />
      )}
    </>
  );
}
