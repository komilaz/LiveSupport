import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const TH_TIME_FMT = new Intl.DateTimeFormat('th-TH', {
  hour: '2-digit',
  minute: '2-digit',
});

const TH_DATE_FMT = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  year: '2-digit',
});

export function formatTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  return TH_TIME_FMT.format(ts);
}

export function formatDate(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  return TH_DATE_FMT.format(ts);
}

export function formatDateTime(ts: number): string {
  return `${formatDate(ts)} ${formatTime(ts)}`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 วิ';
  if (seconds < 60) return `${Math.round(seconds)} วิ`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) {
    return secs > 0 ? `${mins} น. ${secs} วิ` : `${mins} นาที`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs} ชม. ${remMins} น.`;
}

export function formatElapsedTimer(fromTs: number, nowTs: number): string {
  const diffSec = Math.max(0, Math.floor((nowTs - fromTs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}:${String(mins % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
