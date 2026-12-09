import React, { useRef, useState } from 'react';
import { cn } from '../../lib/utils.ts';
import type { GuideChapterId, GuideDeviceMode } from './guideData.ts';
import { GUIDE_SCREENSHOTS } from './guideScreenshots.generated.ts';

interface GuideIllustrationProps {
  chapterId: GuideChapterId;
  deviceMode: GuideDeviceMode;
  activePin: number | null;
  stepTitle?: string;
  showHighlight?: boolean;
  onOpenLightbox?: () => void;
  onPrevStep?: () => void;
  onNextStep?: () => void;
}

const SWIPE_THRESHOLD_PX = 44;

export function GuideIllustration({
  chapterId,
  deviceMode,
  activePin,
  stepTitle,
  showHighlight = true,
  onOpenLightbox,
  onPrevStep,
  onNextStep,
}: GuideIllustrationProps) {
  const pin = activePin ?? 1;
  const chapterShots = GUIDE_SCREENSHOTS[chapterId];
  const entry = chapterShots?.[pin]?.[deviceMode] ?? chapterShots?.[1]?.[deviceMode];

  const touchStartRef = useRef<{ x: number; y: number; lockedAxis: 'x' | 'y' | null } | null>(null);
  const didSwipeRef = useRef(false);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  if (!entry) {
    return (
      <div className="w-full rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
        ไม่พบภาพหน้าจอประกอบสำหรับขั้นตอนนี้
      </div>
    );
  }

  const hl = entry.highlight;
  const isFullFrame = Boolean(hl && hl.w >= 97 && hl.h >= 94);
  const badgeInsideTop = Boolean(hl && hl.y < 6);
  const badgeInsideLeft = Boolean(hl && hl.x < 4);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      setDragOffsetX(0);
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY, lockedAxis: null };
    didSwipeRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (!start.lockedAxis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      start.lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
    }

    if (start.lockedAxis === 'x') {
      didSwipeRef.current = true;
      const clamped = Math.max(-36, Math.min(36, dx * 0.4));
      setDragOffsetX(clamped);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    setDragOffsetX(0);
    if (!start || start.lockedAxis !== 'x') return;

    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 1.2) {
      didSwipeRef.current = true;
      if (dx < 0) {
        onNextStep?.();
      } else {
        onPrevStep?.();
      }
    }
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
    setDragOffsetX(0);
  };

  const handleStageClick = () => {
    if (didSwipeRef.current) {
      didSwipeRef.current = false;
      return;
    }
    onOpenLightbox?.();
  };

  const imageStage = (
    <div
      className={cn(
        'relative w-full overflow-hidden bg-white select-none touch-pan-y',
        onOpenLightbox && 'cursor-zoom-in group'
      )}
      style={{ aspectRatio: `${entry.width} / ${entry.height}` }}
      onClick={handleStageClick}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      title={onOpenLightbox ? 'คลิกเพื่อขยายภาพเต็มจอ' : undefined}
    >
      <div
        className="relative w-full h-full"
        style={{
          transform: dragOffsetX !== 0 ? `translateX(${dragOffsetX}px)` : undefined,
          transition: dragOffsetX === 0 ? 'transform 180ms ease-out' : 'none',
        }}
      >
        <img
          key={entry.src}
          src={entry.src}
          alt={stepTitle ? `ภาพหน้าจอจริง: ขั้นตอนที่ ${pin} — ${stepTitle}` : `ภาพหน้าจอจริง ขั้นตอนที่ ${pin}`}
          width={entry.width}
          height={entry.height}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="w-full h-full object-contain block"
        />

        {/* Exact Playwright Bounding-Box Highlight + Step Number Badge */}
        {showHighlight && hl && !isFullFrame && (
          <div
            aria-hidden="true"
            className="absolute pointer-events-none rounded-lg border-2 border-primary bg-primary/[0.07] shadow-[0_0_0_3px_rgba(79,70,229,0.22)] transition-all duration-200"
            style={{
              left: `${hl.x}%`,
              top: `${hl.y}%`,
              width: `${hl.w}%`,
              height: `${hl.h}%`,
            }}
          >
            <span
              className={cn(
                'absolute h-6 min-w-6 px-1.5 rounded-full bg-primary text-primary-foreground font-mono tabular-nums text-[11px] font-bold inline-flex items-center justify-center shadow-md border-2 border-white',
                badgeInsideTop ? 'top-1.5' : '-top-3',
                badgeInsideLeft ? 'left-1.5' : '-left-3'
              )}
            >
              {pin}
            </span>
          </div>
        )}

        {/* Subtle corner badge when the highlight covers the whole screen */}
        {showHighlight && (!hl || isFullFrame) && (
          <span
            aria-hidden="true"
            className="absolute top-2.5 right-2.5 pointer-events-none h-6 min-w-6 px-2 rounded-full bg-primary text-primary-foreground font-mono tabular-nums text-[11px] font-bold inline-flex items-center justify-center shadow-md border-2 border-white"
          >
            ขั้นที่ {pin}
          </span>
        )}
      </div>
    </div>
  );

  if (deviceMode === 'mobile') {
    return (
      <div className="mx-auto w-full max-w-[310px] rounded-[30px] border-[6px] border-slate-800/90 dark:border-slate-700 bg-slate-900 shadow-lg overflow-hidden">
        <div className="h-4 bg-slate-800/90 dark:bg-slate-700 flex items-center justify-center">
          <span className="h-1.5 w-14 rounded-full bg-slate-600/80" />
        </div>
        {imageStage}
      </div>
    );
  }

  return (
    <div className="w-full rounded-xl border border-border bg-card shadow-sm overflow-hidden">
      <div className="h-7 px-3 border-b border-border bg-secondary/50 flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-400/75" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400/75" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/75" />
        </div>
        <span className="text-[10.5px] text-muted-foreground truncate">
          ภาพหน้าจอจริง · ขั้นตอนที่ {pin}{stepTitle ? ` — ${stepTitle}` : ''}
        </span>
        <span className="text-[10px] font-mono text-muted-foreground shrink-0">Desktop</span>
      </div>
      {imageStage}
    </div>
  );
}
