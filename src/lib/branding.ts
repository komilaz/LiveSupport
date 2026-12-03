import { DEFAULT_SITE_SETTINGS, type SiteSettings } from '../shared/types.ts';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeHexColor(value: string | undefined | null, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (HEX_RE.test(trimmed)) return trimmed.toUpperCase();
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [Number.isNaN(r) ? 79 : r, Number.isNaN(g) ? 70 : g, Number.isNaN(b) ? 229 : b];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHex(hexA: string, hexB: string, weightA: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightA));
  return rgbToHex(r1 * w + r2 * (1 - w), g1 * w + g2 * (1 - w), b1 * w + b2 * (1 - w));
}

export function getContrastForeground(hex: string): '#ffffff' | '#0f172a' {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? '#0f172a' : '#ffffff';
}

function isSafeLogoHref(url: string | null | undefined): url is string {
  if (!url) return false;
  return url.startsWith('/uploads/') || url.startsWith('https://') || url.startsWith('http://');
}

function buildFallbackSvgFavicon(siteName: string, primaryColor: string): string {
  const initial = (siteName.trim().charAt(0) || 'E').toUpperCase();
  const fg = getContrastForeground(primaryColor);
  const safeInitial = initial.replace(/[<>&"']/g, 'E');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${primaryColor}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="${fg}" font-family="system-ui,sans-serif" font-weight="700" font-size="34">${safeInitial}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function setDocumentFavicon(href: string): void {
  if (typeof document === 'undefined') return;
  const rels = ['icon', 'shortcut icon', 'apple-touch-icon'];
  for (const rel of rels) {
    let link = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
    if (!link) {
      link = document.createElement('link');
      link.rel = rel;
      document.head.appendChild(link);
    }
    link.href = href;
  }
}

export function applySiteBranding(settings: SiteSettings, theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;

  // Single unified brand color powering both Light and Dark UI
  const primary = normalizeHexColor(settings.primaryColor, DEFAULT_SITE_SETTINGS.primaryColor);
  const siteName = (settings.siteName || DEFAULT_SITE_SETTINGS.siteName).trim() || DEFAULT_SITE_SETTINGS.siteName;

  const root = document.documentElement;
  const activeForeground = getContrastForeground(primary);

  const accentBg = theme === 'dark' ? mixHex(primary, '#111622', 0.22) : mixHex(primary, '#ffffff', 0.11);
  const accentFg = theme === 'dark' ? mixHex(primary, '#ffffff', 0.45) : mixHex(primary, '#0f172a', 0.72);

  root.style.setProperty('--primary', primary);
  root.style.setProperty('--primary-foreground', activeForeground);
  root.style.setProperty('--ring', primary);
  root.style.setProperty('--accent', accentBg);
  root.style.setProperty('--accent-foreground', accentFg);
  root.style.setProperty('--brand-primary', primary);
  root.style.setProperty('--brand-secondary', primary);

  document.title = `${siteName} — Live Support`;

  if (isSafeLogoHref(settings.logoUrl)) {
    const sep = settings.logoUrl.includes('?') ? '&' : '?';
    setDocumentFavicon(`${settings.logoUrl}${sep}v=${settings.updatedAt || 1}`);
  } else {
    setDocumentFavicon(buildFallbackSvgFavicon(siteName, primary));
  }
}
