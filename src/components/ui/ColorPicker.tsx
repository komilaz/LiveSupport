import { Check, RotateCcw } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { getContrastForeground, normalizeHexColor } from '../../lib/branding.ts';
import { cn } from '../../lib/utils.ts';
import { DEFAULT_SITE_SETTINGS } from '../../shared/types.ts';
import { Button } from './button.tsx';
import { Input } from './input.tsx';

const MODERN_SWATCHES = [
  { hex: '#4F46E5', label: 'Indigo' },
  { hex: '#2563EB', label: 'Royal Blue' },
  { hex: '#0284C7', label: 'Sky' },
  { hex: '#0D9488', label: 'Teal' },
  { hex: '#10B981', label: 'Emerald' },
  { hex: '#16A34A', label: 'Green' },
  { hex: '#D97706', label: 'Amber' },
  { hex: '#EA580C', label: 'Orange' },
  { hex: '#E11D48', label: 'Rose' },
  { hex: '#DB2777', label: 'Pink' },
  { hex: '#7C3AED', label: 'Violet' },
  { hex: '#334155', label: 'Slate' },
];

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h, s, v };
}

function hsvToHex(h: number, s: number, v: number): string {
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const vn = Math.max(0, Math.min(100, v)) / 100;
  const hn = ((h % 360) + 360) % 360;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

interface ColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  defaultHex?: string;
}

export function ColorPicker({
  value,
  onChange,
  defaultHex = DEFAULT_SITE_SETTINGS.primaryColor,
}: ColorPickerProps) {
  const safeHex = normalizeHexColor(value, defaultHex);
  const [hsv, setHsv] = useState(() => hexToHsv(safeHex));
  const [hexDraft, setHexDraft] = useState(safeHex);

  const svAreaRef = useRef<HTMLDivElement | null>(null);
  const hueBarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const normalized = normalizeHexColor(value, defaultHex);
    setHexDraft(normalized);
    setHsv((prev) => {
      // Avoid jumping hue when saturation or value is 0
      const currentFromHsv = hsvToHex(prev.h, prev.s, prev.v);
      if (currentFromHsv === normalized) return prev;
      const next = hexToHsv(normalized);
      return next.s === 0 || next.v === 0 ? { ...next, h: prev.h } : next;
    });
  }, [value, defaultHex]);

  const updateFromSvPointer = (clientX: number, clientY: number) => {
    const el = svAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const v = Math.max(0, Math.min(100, (1 - (clientY - rect.top) / rect.height) * 100));
    const nextHex = hsvToHex(hsv.h, s, v);
    setHsv((prev) => ({ ...prev, s, v }));
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const updateFromHuePointer = (clientX: number) => {
    const el = hueBarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const h = Math.round(ratio * 359);
    const nextHex = hsvToHex(h, hsv.s, hsv.v);
    setHsv((prev) => ({ ...prev, h }));
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const handleSvPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromSvPointer(e.clientX, e.clientY);
  };

  const handleSvPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1 && e.pointerType === 'mouse') return;
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFromSvPointer(e.clientX, e.clientY);
  };

  const handleHuePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromHuePointer(e.clientX);
  };

  const handleHuePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1 && e.pointerType === 'mouse') return;
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFromHuePointer(e.clientX);
  };

  const handleSvKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 3;
    let nextS = hsv.s;
    let nextV = hsv.v;
    if (e.key === 'ArrowRight') nextS = Math.min(100, hsv.s + step);
    else if (e.key === 'ArrowLeft') nextS = Math.max(0, hsv.s - step);
    else if (e.key === 'ArrowUp') nextV = Math.min(100, hsv.v + step);
    else if (e.key === 'ArrowDown') nextV = Math.max(0, hsv.v - step);
    else return;
    e.preventDefault();
    const nextHex = hsvToHex(hsv.h, nextS, nextV);
    setHsv((prev) => ({ ...prev, s: nextS, v: nextV }));
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const handleHueKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 15 : 5;
    let nextH = hsv.h;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextH = (hsv.h + step) % 360;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextH = (hsv.h - step + 360) % 360;
    else return;
    e.preventDefault();
    const nextHex = hsvToHex(nextH, hsv.s, hsv.v);
    setHsv((prev) => ({ ...prev, h: nextH }));
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const handleHexInput = (raw: string) => {
    const cleaned = raw.startsWith('#') ? raw.toUpperCase() : `#${raw.toUpperCase()}`;
    setHexDraft(cleaned);
    if (/^#[0-9A-F]{6}$/.test(cleaned)) {
      const nextHsv = hexToHsv(cleaned);
      setHsv(nextHsv);
      onChange(cleaned);
    }
  };

  const huePureHex = hsvToHex(hsv.h, 100, 100);
  const fgColor = getContrastForeground(safeHex);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-[1.15fr_1fr] gap-5 items-start">
        {/* Left: Interactive 2D Saturation/Brightness Spectrum + Hue Slider */}
        <div className="space-y-3">
          <div
            ref={svAreaRef}
            role="slider"
            tabIndex={0}
            aria-label="เลือกความเข้มและความสว่างของสี"
            aria-valuetext={safeHex}
            onPointerDown={handleSvPointerDown}
            onPointerMove={handleSvPointerMove}
            onKeyDown={handleSvKeyDown}
            className="relative h-44 sm:h-48 w-full rounded-xl overflow-hidden border border-border cursor-crosshair select-none touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{ backgroundColor: huePureHex }}
          >
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: 'linear-gradient(to right, #ffffff, transparent)' }}
            />
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: 'linear-gradient(to top, #000000, transparent)' }}
            />
            <div
              className="absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(15,23,42,0.55)] pointer-events-none"
              style={{
                left: `${hsv.s}%`,
                top: `${100 - hsv.v}%`,
                backgroundColor: safeHex,
              }}
            />
          </div>

          {/* Rainbow Hue Slider */}
          <div
            ref={hueBarRef}
            role="slider"
            tabIndex={0}
            aria-label="เลือกเฉดสี (Hue)"
            aria-valuemin={0}
            aria-valuemax={360}
            aria-valuenow={hsv.h}
            onPointerDown={handleHuePointerDown}
            onPointerMove={handleHuePointerMove}
            onKeyDown={handleHueKeyDown}
            className="relative h-6 w-full rounded-full cursor-pointer select-none touch-none border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{
              background:
                'linear-gradient(to right, #FF0000 0%, #FFFF00 17%, #00FF00 33%, #00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)',
            }}
          >
            <div
              className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(15,23,42,0.45)] pointer-events-none"
              style={{
                left: `${(hsv.h / 359) * 100}%`,
                backgroundColor: huePureHex,
              }}
            />
          </div>
        </div>

        {/* Right: Curated Modern Swatches + HEX Input + Light/Dark Dual Preview */}
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">ชุดสีสำเร็จรูปสมัยใหม่</div>
            <div className="grid grid-cols-6 gap-2">
              {MODERN_SWATCHES.map((swatch) => {
                const isSelected = safeHex === swatch.hex;
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    aria-label={`${swatch.label} (${swatch.hex})`}
                    aria-pressed={isSelected}
                    title={`${swatch.label} (${swatch.hex})`}
                    onClick={() => {
                      setHsv(hexToHsv(swatch.hex));
                      setHexDraft(swatch.hex);
                      onChange(swatch.hex);
                    }}
                    className={cn(
                      'h-9 w-full rounded-lg flex items-center justify-center cursor-pointer transition-transform active:scale-95',
                      isSelected ? 'ring-2 ring-offset-2 ring-foreground ring-offset-card scale-105' : 'hover:scale-105'
                    )}
                    style={{ backgroundColor: swatch.hex }}
                  >
                    {isSelected && (
                      <Check
                        className="h-4 w-4"
                        style={{ color: getContrastForeground(swatch.hex) }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="color-picker-hex" className="text-xs font-medium text-foreground">
              รหัสสี HEX
            </label>
            <div className="flex items-center gap-2">
              <span
                className="h-10 w-10 rounded-lg border border-border shrink-0"
                style={{ backgroundColor: safeHex }}
                aria-hidden="true"
              />
              <Input
                id="color-picker-hex"
                value={hexDraft}
                onChange={(e) => handleHexInput(e.target.value)}
                onBlur={() => setHexDraft(safeHex)}
                maxLength={7}
                placeholder="#4F46E5"
                className="font-mono uppercase h-10"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-10 px-3 shrink-0"
                onClick={() => {
                  setHsv(hexToHsv(defaultHex));
                  setHexDraft(defaultHex);
                  onChange(defaultHex);
                }}
                title="รีเซ็ตกลับสีเริ่มต้น"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">รีเซ็ต</span>
              </Button>
            </div>
          </div>

          {/* Live Light & Dark Mode Preview with the single brand color */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
              <div className="text-[11px] font-medium text-slate-500">ตัวอย่างโหมดสว่าง</div>
              <div
                className="h-8 rounded-md flex items-center justify-center text-xs font-semibold px-2 truncate"
                style={{ backgroundColor: safeHex, color: fgColor }}
              >
                เริ่มการสนทนา
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#111622] p-2.5 space-y-2">
              <div className="text-[11px] font-medium text-slate-400">ตัวอย่างโหมดมืด</div>
              <div
                className="h-8 rounded-md flex items-center justify-center text-xs font-semibold px-2 truncate"
                style={{ backgroundColor: safeHex, color: fgColor }}
              >
                เริ่มการสนทนา
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
