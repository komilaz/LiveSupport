import {
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Lightbulb,
  ListChecks,
  Maximize2,
  Monitor,
  Search,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { canDo, type LiveDeskState } from '../../hooks/useLiveDesk.ts';
import { cn } from '../../lib/utils.ts';
import {
  GUIDE_CHAPTERS,
  GUIDE_SECTIONS,
  type GuideChapter,
  type GuideChapterId,
  type GuideDeviceMode,
  type GuideFilterGroup,
  type GuideSettingsSubTab,
  type GuideTargetTab,
} from '../guide/guideData.ts';
import { GuideIllustration } from '../guide/GuideIllustration.tsx';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';

type RoleFilter = 'all' | GuideFilterGroup;

interface GuideViewProps {
  desk: LiveDeskState;
  onNavigateTab: (tab: GuideTargetTab, settingsSubTab?: GuideSettingsSubTab) => void;
}

export function GuideView({ desk, onNavigateTab }: GuideViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [globalDevice, setGlobalDevice] = useState<GuideDeviceMode>(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return 'mobile';
    }
    return 'desktop';
  });
  const [chapterDeviceOverrides, setChapterDeviceOverrides] = useState<
    Partial<Record<GuideChapterId, GuideDeviceMode>>
  >({});
  const [activeChapterId, setActiveChapterId] = useState<GuideChapterId>(GUIDE_CHAPTERS[0].id);
  const [activePin, setActivePin] = useState<number>(1);
  const [showHighlight, setShowHighlight] = useState(true);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const brandName = desk.siteSettings.siteName || 'ZZChat';
  const isSuperadmin = desk.currentAdmin.accountRole === 'superadmin';

  const filteredChapters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return GUIDE_CHAPTERS.filter((chapter) => {
      if (roleFilter !== 'all' && !chapter.filterGroups.includes(roleFilter)) return false;
      if (!q) return true;
      const haystack = [
        chapter.number,
        chapter.shortTitle,
        chapter.title,
        chapter.summary,
        chapter.audienceLabel,
        chapter.requiredPermissionLabel,
        ...chapter.keywords,
        ...chapter.keyFacts.flatMap((f) => [f.label, f.value]),
        ...chapter.steps.flatMap((s) => [s.title, s.description, s.desktopHint, s.mobileHint]),
        ...(chapter.reference
          ? [
              chapter.reference.title,
              chapter.reference.subtitle ?? '',
              ...chapter.reference.items.flatMap((item) => [item.label, item.detail]),
            ]
          : []),
        ...chapter.tips,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [searchQuery, roleFilter]);

  const groupedChapters = useMemo(() => {
    return GUIDE_SECTIONS.map((sec) => ({
      ...sec,
      chapters: filteredChapters.filter((ch) => ch.section === sec.id),
    })).filter((g) => g.chapters.length > 0);
  }, [filteredChapters]);

  const activeChapter: GuideChapter | null = useMemo(() => {
    if (filteredChapters.length === 0) return null;
    return filteredChapters.find((c) => c.id === activeChapterId) ?? filteredChapters[0];
  }, [filteredChapters, activeChapterId]);

  const activeIndex = activeChapter
    ? filteredChapters.findIndex((c) => c.id === activeChapter.id)
    : -1;

  const totalSteps = activeChapter?.steps.length ?? 4;

  // Keep activeChapterId synced if filter hides the previously selected chapter
  useEffect(() => {
    if (activeChapter && activeChapter.id !== activeChapterId) {
      setActiveChapterId(activeChapter.id);
      setActivePin(1);
    }
  }, [activeChapter, activeChapterId]);

  // Keyboard navigation in Lightbox (Esc closes, Left/Right switches steps)
  useEffect(() => {
    if (!lightboxOpen || !activeChapter) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxOpen(false);
      } else if (e.key === 'ArrowLeft') {
        setActivePin((p) => Math.max(1, p - 1));
      } else if (e.key === 'ArrowRight') {
        setActivePin((p) => Math.min(activeChapter.steps.length, p + 1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxOpen, activeChapter]);

  const effectiveDevice: GuideDeviceMode = activeChapter
    ? chapterDeviceOverrides[activeChapter.id] ?? globalDevice
    : globalDevice;

  const handleGlobalDeviceChange = (mode: GuideDeviceMode) => {
    setGlobalDevice(mode);
    setChapterDeviceOverrides({});
  };

  const handleChapterDeviceChange = (chapterId: GuideChapterId, mode: GuideDeviceMode) => {
    setChapterDeviceOverrides((prev) => ({ ...prev, [chapterId]: mode }));
  };

  const handleSelectChapter = (id: GuideChapterId) => {
    setActiveChapterId(id);
    setActivePin(1);
    const scrollParent = rootRef.current?.closest('main') || rootRef.current?.parentElement;
    if (scrollParent && typeof scrollParent.scrollTo === 'function') {
      scrollParent.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const canAccessTargetTab = (chapter: GuideChapter): boolean => {
    const tab = chapter.targetTab;
    if (tab === 'inbox') return true;
    if (tab === 'customers') return canDo(desk.currentAdmin, 'canViewCustomers');
    if (tab === 'broadcast') return canDo(desk.currentAdmin, 'canSendLineBroadcast');
    if (tab === 'analytics') return canDo(desk.currentAdmin, 'canViewAnalytics');
    if (tab === 'settings') {
      const sub = chapter.targetSettingsSubTab;
      if (sub === 'admins' || sub === 'branding' || sub === 'operations') return isSuperadmin;
      if (sub === 'line') return canDo(desk.currentAdmin, 'canManageLineChannel');
      if (sub === 'widget') return canDo(desk.currentAdmin, 'canAccessEmbedDemo');
      if (sub === 'faqs' || sub === 'canned') return canDo(desk.currentAdmin, 'canManageCanned');
      if (sub === 'categories') return canDo(desk.currentAdmin, 'canManageCategories');
      if (sub === 'tags') return canDo(desk.currentAdmin, 'canManageTags');
      return (
        isSuperadmin ||
        canDo(desk.currentAdmin, 'canManageLineChannel') ||
        canDo(desk.currentAdmin, 'canAccessEmbedDemo') ||
        canDo(desk.currentAdmin, 'canManageCanned') ||
        canDo(desk.currentAdmin, 'canManageCategories') ||
        canDo(desk.currentAdmin, 'canManageTags')
      );
    }
    return true;
  };

  const activeStepObj = activeChapter?.steps.find((s) => s.pin === activePin) ?? activeChapter?.steps[0] ?? null;

  return (
    <div ref={rootRef} className="max-w-6xl mx-auto space-y-4">
      {/* Page Header & Global Filter Controls */}
      <section className="rounded-xl border border-border bg-card p-4 md:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-lg md:text-xl font-semibold tracking-tight text-foreground">
              คู่มือการใช้งานระบบหลังบ้าน
            </h1>
            <p className="text-xs sm:text-sm text-muted-foreground">
              {brandName} · <span className="font-mono tabular-nums font-medium text-foreground">{GUIDE_CHAPTERS.length}</span> บทเรียนครบทุกหน้าจอ (หลังบ้าน + ฝั่งลูกค้า) · ภาพหน้าจอจริงแยกคอมพิวเตอร์และมือถือ
            </p>
          </div>

          {/* Global Device Mode Toggle */}
          <div className="flex items-center gap-2 self-start md:self-auto">
            <span className="text-xs text-muted-foreground hidden sm:inline">มุมมองภาพรวม:</span>
            <div
              className="inline-flex items-center rounded-lg border border-border bg-secondary/40 p-0.5"
              role="group"
              aria-label="เลือกมุมมองภาพประกอบทั้งหมด"
            >
              <button
                type="button"
                onClick={() => handleGlobalDeviceChange('desktop')}
                className={cn(
                  'inline-flex items-center gap-1.5 h-9 md:h-8 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                  globalDevice === 'desktop'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Monitor className="h-3.5 w-3.5 shrink-0" />
                <span>คอมพิวเตอร์</span>
              </button>
              <button
                type="button"
                onClick={() => handleGlobalDeviceChange('mobile')}
                className={cn(
                  'inline-flex items-center gap-1.5 h-9 md:h-8 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                  globalDevice === 'mobile'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>มือถือ</span>
              </button>
            </div>
          </div>
        </div>

        {/* Search & 4-Group Filter Row */}
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหาหัวข้อ เช่น โอนแชต, LINE, บรอดแคสต์, ปิดเสียง, FAQ, CSV, เวลาทำการ..."
              className="pl-9 pr-9 h-10 md:h-9 text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="ล้างคำค้นหา"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 h-6 w-6 rounded-md inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-secondary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="max-w-full overflow-x-auto self-start md:self-auto">
            <div
              className="inline-flex items-center rounded-lg border border-border bg-secondary/40 p-0.5"
              role="group"
              aria-label="กรองบทเรียนตามกลุ่มการใช้งาน"
            >
              {(
                [
                  { id: 'all', label: 'ทั้งหมด' },
                  { id: 'admin', label: 'แอดมินทั่วไป' },
                  { id: 'line', label: 'LINE OA' },
                  { id: 'superadmin', label: 'Superadmin & ตั้งค่า' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRoleFilter(opt.id)}
                  className={cn(
                    'h-9 md:h-8 px-2.5 sm:px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                    roleFilter === opt.id
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Mobile / Tablet Horizontal Chapter Strip */}
      {filteredChapters.length > 0 && (
        <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
          {filteredChapters.map((chapter) => {
            const isSelected = activeChapter?.id === chapter.id;
            return (
              <button
                key={chapter.id}
                type="button"
                onClick={() => handleSelectChapter(chapter.id)}
                className={cn(
                  'shrink-0 inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                  isSelected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground hover:bg-secondary/60'
                )}
              >
                <span className="font-mono tabular-nums opacity-80">{chapter.number}</span>
                <span>{chapter.shortTitle}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main Two-Column Guide Workspace */}
      {filteredChapters.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center space-y-3">
          <div className="text-sm font-medium text-foreground">
            ไม่พบบทเรียนที่ตรงกับคำค้นหา &quot;{searchQuery}&quot;
          </div>
          <p className="text-xs text-muted-foreground">
            ลองค้นหาด้วยคำสั้นลง เช่น แชต, LINE, บรอดแคสต์, เสียง, FAQ, สถิติ, CSV หรือล้างตัวกรองกลุ่ม
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setSearchQuery('');
              setRoleFilter('all');
            }}
          >
            แสดงบทเรียนทั้งหมด
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)] gap-4 items-start">
          {/* Desktop Sticky Grouped Chapter Index */}
          <aside className="hidden lg:block sticky top-0 max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-xl border border-border bg-card p-2.5 space-y-3">
            <div className="px-2.5 pt-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>สารบัญบทเรียน</span>
              <span className="font-mono tabular-nums">{filteredChapters.length} บท</span>
            </div>

            <nav aria-label="สารบัญคู่มือการใช้งาน" className="space-y-3">
              {groupedChapters.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="px-2.5 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground/85">
                    {group.label}
                  </div>
                  <div className="space-y-0.5">
                    {group.chapters.map((chapter) => {
                      const isSelected = activeChapter?.id === chapter.id;
                      return (
                        <button
                          key={chapter.id}
                          type="button"
                          onClick={() => handleSelectChapter(chapter.id)}
                          className={cn(
                            'w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer',
                            isSelected
                              ? 'bg-accent text-accent-foreground'
                              : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                          )}
                        >
                          <span
                            className={cn(
                              'font-mono tabular-nums text-xs font-semibold shrink-0 mt-0.5',
                              isSelected ? 'text-primary' : 'text-muted-foreground'
                            )}
                          >
                            {chapter.number}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div
                              className={cn(
                                'text-xs font-medium leading-snug truncate',
                                isSelected ? 'text-foreground font-semibold' : 'text-foreground/85'
                              )}
                            >
                              {chapter.shortTitle}
                            </div>
                            <div className="text-[10.5px] text-muted-foreground truncate mt-0.5">
                              {chapter.audienceLabel}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          </aside>

          {/* Active Chapter Detail & Step-Synced Real Screenshot Gallery */}
          {activeChapter && (
            <article className="rounded-xl border border-border bg-card overflow-hidden min-w-0">
              {/* Chapter Header */}
              <div className="p-4 md:p-6 border-b border-border flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-mono tabular-nums font-semibold text-primary">
                      บทที่ {activeChapter.number}
                    </span>
                    <span aria-hidden="true" className="text-muted-foreground">·</span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary/70 text-foreground/85 text-[11px] font-medium">
                      <ShieldCheck className="h-3 w-3 text-primary shrink-0" />
                      {activeChapter.audienceLabel}
                    </span>
                    {!canAccessTargetTab(activeChapter) && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/12 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium">
                        อ่านศึกษาได้ (บัญชีปัจจุบันไม่มีสิทธิ์เปิดหน้านี้)
                      </span>
                    )}
                  </div>
                  <h2 className="text-base md:text-lg font-semibold tracking-tight text-foreground leading-snug">
                    {activeChapter.title}
                  </h2>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                    {activeChapter.summary}
                  </p>
                </div>

                {canAccessTargetTab(activeChapter) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onNavigateTab(activeChapter.targetTab, activeChapter.targetSettingsSubTab)}
                    className="shrink-0 h-9 gap-1.5 self-start whitespace-nowrap"
                  >
                    <span>{activeChapter.targetButtonLabel}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>

              {/* Step-Synced Real Screenshot Gallery Stage */}
              <div className="p-4 md:p-6 bg-secondary/20 border-b border-border space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div
                      className="inline-flex items-center rounded-lg border border-border bg-card p-0.5"
                      role="group"
                      aria-label="สลับภาพประกอบคอมพิวเตอร์หรือมือถือสำหรับบทนี้"
                    >
                      <button
                        type="button"
                        onClick={() => handleChapterDeviceChange(activeChapter.id, 'desktop')}
                        className={cn(
                          'inline-flex items-center gap-1.5 h-9 md:h-8 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                          effectiveDevice === 'desktop'
                            ? 'bg-primary text-primary-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <Monitor className="h-3.5 w-3.5 shrink-0" />
                        <span>คอมพิวเตอร์</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleChapterDeviceChange(activeChapter.id, 'mobile')}
                        className={cn(
                          'inline-flex items-center gap-1.5 h-9 md:h-8 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                          effectiveDevice === 'mobile'
                            ? 'bg-primary text-primary-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <Smartphone className="h-3.5 w-3.5 shrink-0" />
                        <span>มือถือ</span>
                      </button>
                    </div>

                    <span className="text-xs text-muted-foreground hidden sm:inline">
                      {effectiveDevice === 'desktop'
                        ? 'ภาพหน้าจอจริง (คอมพิวเตอร์)'
                        : 'ภาพหน้าจอจริง (มือถือ)'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowHighlight((v) => !v)}
                      className="h-9 md:h-8 gap-1.5 text-xs bg-card whitespace-nowrap"
                      title={showHighlight ? 'ซ่อนกรอบไฮไลต์เพื่อดูรูปเต็ม' : 'แสดงกรอบไฮไลต์ตำแหน่งปุ่ม'}
                    >
                      {showHighlight ? <Eye className="h-3.5 w-3.5 text-primary" /> : <EyeOff className="h-3.5 w-3.5" />}
                      <span className="hidden sm:inline">{showHighlight ? 'ไฮไลต์จุดสำคัญ' : 'ซ่อนไฮไลต์'}</span>
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setLightboxOpen(true)}
                      className="h-9 md:h-8 gap-1.5 text-xs bg-card whitespace-nowrap"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      <span>ขยายเต็มจอ</span>
                    </Button>
                  </div>
                </div>

                {/* Real Screenshot with Pixel-Accurate Bounding-Box Highlight + Mobile Touch Swipe */}
                <GuideIllustration
                  chapterId={activeChapter.id}
                  deviceMode={effectiveDevice}
                  activePin={activePin}
                  stepTitle={activeStepObj?.title}
                  showHighlight={showHighlight}
                  onOpenLightbox={() => setLightboxOpen(true)}
                  onPrevStep={() => setActivePin((p) => Math.max(1, p - 1))}
                  onNextStep={() => setActivePin((p) => Math.min(totalSteps, p + 1))}
                />

                {/* Step-Synced Gallery Controls (Prev / Step Pills 1-4 / Next) */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={activePin <= 1}
                    onClick={() => setActivePin((p) => Math.max(1, p - 1))}
                    className="h-8 px-2.5 text-xs bg-card gap-1"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">ขั้นก่อนหน้า</span>
                  </Button>

                  <div className="flex items-center gap-1.5" role="group" aria-label="เลือกดูภาพตามขั้นตอน">
                    {activeChapter.steps.map((s) => {
                      const active = s.pin === activePin;
                      return (
                        <button
                          key={s.pin}
                          type="button"
                          onClick={() => setActivePin(s.pin)}
                          className={cn(
                            'h-8 min-w-8 px-2.5 rounded-lg border font-mono tabular-nums text-xs font-semibold transition-colors cursor-pointer',
                            active
                              ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                              : 'border-border bg-card text-muted-foreground hover:text-foreground hover:bg-secondary/60'
                          )}
                          title={`ขั้นตอนที่ ${s.pin}: ${s.title}`}
                        >
                          {s.pin}
                        </button>
                      );
                    })}
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={activePin >= totalSteps}
                    onClick={() => setActivePin((p) => Math.min(totalSteps, p + 1))}
                    className="h-8 px-2.5 text-xs bg-card gap-1"
                  >
                    <span className="hidden sm:inline">ขั้นถัดไป</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <p className="text-[11.5px] text-muted-foreground text-center">
                  ปัดซ้าย/ขวาบนภาพ กดเลขขั้นตอน 1–{totalSteps} หรือเลือกขั้นตอนด้านล่างเพื่อเปลี่ยนภาพหน้าจอจริง · แตะที่ภาพเพื่อขยายเต็มจอ
                </p>
              </div>

              {/* Key Facts & Synchronized Step-by-Step Instructions */}
              <div className="p-4 md:p-6 space-y-5">
                {/* Quick Summary: Key Facts Card */}
                {activeChapter.keyFacts.length > 0 && (
                  <div className="rounded-xl border border-border bg-secondary/20 p-3.5 md:p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>สิ่งที่ต้องรู้ในบทนี้</span>
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        สิทธิ์ที่ต้องใช้: <strong className="font-medium text-foreground/90">{activeChapter.requiredPermissionLabel}</strong>
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {activeChapter.keyFacts.map((fact, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-border/80 bg-card px-3 py-2 space-y-0.5"
                        >
                          <div className="text-[11px] font-medium text-muted-foreground">{fact.label}</div>
                          <div className="text-xs font-semibold text-foreground leading-snug">{fact.value}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Step-by-Step Instructions */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      ขั้นตอนการใช้งาน (<span className="font-mono tabular-nums">{activeChapter.steps.length}</span> ขั้นตอน)
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      คำแนะนำสำหรับ: {effectiveDevice === 'desktop' ? 'คอมพิวเตอร์ (Desktop)' : 'มือถือ (Mobile)'}
                    </span>
                  </div>

                  <div className="divide-y divide-border/80 rounded-xl border border-border overflow-hidden">
                    {activeChapter.steps.map((step) => {
                      const isSelected = activePin === step.pin;
                      const deviceHint =
                        effectiveDevice === 'desktop' ? step.desktopHint : step.mobileHint;
                      return (
                        <button
                          key={step.pin}
                          type="button"
                          onClick={() => setActivePin(step.pin)}
                          className={cn(
                            'w-full text-left p-3.5 md:p-4 flex items-start gap-3 transition-colors cursor-pointer',
                            isSelected ? 'bg-accent/45' : 'bg-card hover:bg-secondary/35'
                          )}
                        >
                          <span
                            className={cn(
                              'h-6 w-6 rounded-full font-mono tabular-nums text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5 transition-colors',
                              isSelected
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-secondary text-foreground border border-border'
                            )}
                          >
                            {step.pin}
                          </span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="text-sm font-semibold text-foreground leading-snug">
                                {step.title}
                              </div>
                              {isSelected && (
                                <span className="hidden sm:inline-flex text-[10.5px] font-medium text-primary shrink-0">
                                  กำลังแสดงภาพนี้
                                </span>
                              )}
                            </div>
                            <p className="text-xs sm:text-[13px] text-muted-foreground leading-relaxed">
                              {step.description}
                            </p>
                            <div className="pt-1 flex items-start gap-1.5 text-xs text-foreground/85">
                              {effectiveDevice === 'desktop' ? (
                                <Monitor className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                              ) : (
                                <Smartphone className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                              )}
                              <span className="leading-relaxed">
                                <span className="font-medium">
                                  {effectiveDevice === 'desktop' ? 'บนคอมพิวเตอร์: ' : 'บนมือถือ: '}
                                </span>
                                {deviceHint}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Structured Reference Table/Cards */}
                {activeChapter.reference && activeChapter.reference.items.length > 0 && (
                  <div className="rounded-xl border border-border bg-secondary/20 p-3.5 md:p-4 space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <ListChecks className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>{activeChapter.reference.title}</span>
                      </div>
                      {activeChapter.reference.subtitle && (
                        <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                          {activeChapter.reference.subtitle}
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {activeChapter.reference.items.map((item, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-border/80 bg-card px-3 py-2 space-y-0.5"
                        >
                          <div className="text-xs font-semibold text-foreground leading-snug">
                            {item.label}
                          </div>
                          <div className="text-[11.5px] text-muted-foreground leading-relaxed">
                            {item.detail}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Tips Section */}
                {activeChapter.tips.length > 0 && (
                  <div className="rounded-xl border border-border bg-secondary/25 p-3.5 md:p-4 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Lightbulb className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>ข้อควรรู้เพิ่มเติม</span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-muted-foreground list-disc pl-4 leading-relaxed">
                      {activeChapter.tips.map((tip, idx) => (
                        <li key={idx}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* Previous / Next Chapter Footer */}
              <div className="px-4 md:px-6 py-3.5 border-t border-border bg-card flex items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={activeIndex <= 0}
                  onClick={() => {
                    if (activeIndex > 0) {
                      handleSelectChapter(filteredChapters[activeIndex - 1].id);
                    }
                  }}
                  className="h-9 gap-1 whitespace-nowrap"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>บทก่อนหน้า</span>
                </Button>

                <span className="text-xs text-muted-foreground font-mono tabular-nums">
                  {activeIndex + 1} / {filteredChapters.length}
                </span>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={activeIndex < 0 || activeIndex >= filteredChapters.length - 1}
                  onClick={() => {
                    if (activeIndex >= 0 && activeIndex < filteredChapters.length - 1) {
                      handleSelectChapter(filteredChapters[activeIndex + 1].id);
                    }
                  }}
                  className="h-9 gap-1 whitespace-nowrap"
                >
                  <span>บทถัดไป</span>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </article>
          )}
        </div>
      )}

      {/* Full-Screen Lightbox Overlay */}
      {lightboxOpen && activeChapter && (
        <div
          className="fixed inset-0 z-50 bg-background/90 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`ภาพหน้าจอขนาดเต็ม: ${activeChapter.title}`}
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="w-full max-w-6xl max-h-[94dvh] rounded-2xl border border-border bg-card shadow-xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Lightbox Header */}
            <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-mono tabular-nums text-primary font-semibold">
                  บทที่ {activeChapter.number} · ขั้นตอนที่ {activePin}/{totalSteps}
                </div>
                <div className="text-sm font-semibold text-foreground truncate">
                  {activeStepObj?.title || activeChapter.title}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowHighlight((v) => !v)}
                  className="h-8 gap-1.5 text-xs"
                >
                  {showHighlight ? <Eye className="h-3.5 w-3.5 text-primary" /> : <EyeOff className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{showHighlight ? 'ไฮไลต์' : 'ซ่อนไฮไลต์'}</span>
                </Button>

                <div
                  className="inline-flex items-center rounded-lg border border-border bg-secondary/40 p-0.5"
                  role="group"
                  aria-label="สลับมุมมองคอมพิวเตอร์หรือมือถือ"
                >
                  <button
                    type="button"
                    onClick={() => handleChapterDeviceChange(activeChapter.id, 'desktop')}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                      effectiveDevice === 'desktop'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    <span>คอมพิวเตอร์</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleChapterDeviceChange(activeChapter.id, 'mobile')}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                      effectiveDevice === 'mobile'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>มือถือ</span>
                  </button>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 md:h-8 md:w-8"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="ปิดหน้าต่างขยายภาพ"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Lightbox Real Screenshot Body (supports mobile swipe left/right) */}
            <div className="flex-1 overflow-auto p-3 sm:p-5 bg-secondary/20 flex items-center justify-center">
              <div className={cn('w-full mx-auto', effectiveDevice === 'desktop' ? 'max-w-5xl' : 'max-w-[340px]')}>
                <GuideIllustration
                  chapterId={activeChapter.id}
                  deviceMode={effectiveDevice}
                  activePin={activePin}
                  stepTitle={activeStepObj?.title}
                  showHighlight={showHighlight}
                  onPrevStep={() => setActivePin((p) => Math.max(1, p - 1))}
                  onNextStep={() => setActivePin((p) => Math.min(totalSteps, p + 1))}
                />
              </div>
            </div>

            {/* Synchronized Active Step Caption + Prev/Next Controls */}
            {activeStepObj && (
              <div className="px-4 py-3 border-t border-border bg-card flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground font-mono tabular-nums text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                    {activeStepObj.pin}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs sm:text-sm font-semibold text-foreground">
                      {activeStepObj.title}
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {activeStepObj.description} —{' '}
                      <span className="text-foreground/85">
                        {effectiveDevice === 'desktop'
                          ? activeStepObj.desktopHint
                          : activeStepObj.mobileHint}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    disabled={activePin <= 1}
                    onClick={() => setActivePin((p) => Math.max(1, p - 1))}
                    aria-label="ขั้นตอนก่อนหน้า"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    disabled={activePin >= totalSteps}
                    onClick={() => setActivePin((p) => Math.min(totalSteps, p + 1))}
                    aria-label="ขั้นตอนถัดไป"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
