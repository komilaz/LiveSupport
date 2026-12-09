// Pure client-side Thai customer contact extractor & cleaner (0ms latency, zero external dependencies)
// Used for 1-Click Bubble Tagging and non-destructive Auto-Detect Banner in InboxView.

import type { ChatMessage, Customer } from '../shared/types.ts';

const TRAILING_PARTICLES =
  /(?:\s*(?:ครับผม|นะครับ|นะคะ|นะค่ะ|นะคับ|ครับ|คับ|ค่ะ|คะ|ค่า|จ้า|จ้ะ|จ๊ะ|ขอบคุณครับ|ขอบคุณค่ะ|ขอบคุณ))+$/gi;

const LEADING_PREFIXES =
  /^(?:(?:สวัสดี(?:ครับ|ค่ะ|คะ)?|ชื่อ[\s-]*นามสกุล|ชื่อ[\s-]*สกุล|ชื่อจริง|ชื่อ|ผมชื่อ|ดิฉันชื่อ|หนูชื่อ|เราชื่อ|คุณ|นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.)[\s:：.-]*)+/i;

const PHONE_REGEX = /(?:\+?66[\s-]?|0)(?:[689]\d[\s-]?\d{3}[\s-]?\d{4}|[23457]\d?[\s-]?\d{3}[\s-]?\d{3,4})/g;

const EXPLICIT_NAME_REGEX =
  /(?:ชื่อ[\s-]*นามสกุล|ชื่อ[\s-]*สกุล|ชื่อจริง|ชื่อ|ผมชื่อ|ดิฉันชื่อ|หนูชื่อ|คุณ|นาย|นางสาว|นาง|น\.ส\.)[\s:：.-]+([ก-๙a-zA-Z]{2,40}(?:\s+[ก-๙a-zA-Z]{2,40})?)/;

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('66') && (digits.length === 11 || digits.length === 10)) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

export function formatThaiPhone(raw: string): string {
  const digits = normalizePhoneDigits(raw);
  if (digits.length === 10 && digits.startsWith('0')) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 9 && digits.startsWith('02')) {
    return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`;
  }
  return digits || raw.trim();
}

export function extractPhoneFromText(text: string): string | null {
  if (!text) return null;
  const matches = text.match(PHONE_REGEX);
  if (!matches) return null;
  for (const m of matches) {
    const digits = normalizePhoneDigits(m);
    if ((digits.length === 10 && /^0[689]/.test(digits)) || (digits.length === 9 && /^0[23457]/.test(digits))) {
      return formatThaiPhone(digits);
    }
  }
  return null;
}

function stripTrailingNoise(raw: string): string {
  let cleaned = raw
    .replace(PHONE_REGEX, ' ')
    .replace(/(?:เบอร์(?:โทร(?:ศัพท์)?)?|โทร(?:ศัพท์)?|tel|phone|line\s*id)[\s:：.-]*.*$/i, '')
    .replace(/[,/|()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = cleaned.replace(TRAILING_PARTICLES, '').trim();
  // Remove standalone trailing polite words in multi-word strings
  const parts = cleaned.split(/\s+/).filter(Boolean);
  while (parts.length > 1 && /^(ครับ|คับ|ค่ะ|คะ|ค่า|นะครับ|นะคะ|จ้า|จ้ะ|จ๊ะ|ขอบคุณ)$/i.test(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts.join(' ').trim();
}

export function splitFullName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export function extractNameFromText(text: string): { firstName: string; lastName: string; fullName: string } | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const m = EXPLICIT_NAME_REGEX.exec(line);
    if (!m || !m[1]) continue;
    const candidate = stripTrailingNoise(m[1]);
    if (!candidate || candidate.length < 2) continue;
    // Skip common Thai phrases that aren't names (e.g. "คุณแอดมิน", "คุณเจ้าหน้าที่", "ชื่อสินค้า")
    if (/^(แอดมิน|เจ้าหน้าที่|พนักงาน|สินค้า|บริการ|ร้าน|เพจ|ระบบ|อะไร|ไหม|ครับ|ค่ะ)/i.test(candidate)) {
      continue;
    }
    const { firstName, lastName } = splitFullName(candidate);
    if (firstName.length >= 2) {
      return { firstName, lastName, fullName: `${firstName} ${lastName}`.trim() };
    }
  }
  return null;
}

export function cleanManualNameSelection(text: string): { firstName: string; lastName: string } {
  const firstLine = (text || '').split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const withoutPrefix = firstLine.trim().replace(LEADING_PREFIXES, '').trim();
  const cleaned = stripTrailingNoise(withoutPrefix || firstLine);
  return splitFullName(cleaned);
}

export interface ContactDetectionSuggestion {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  phone?: string;
  sourceMessageId: string;
}

export function detectContactSuggestion(
  messages: ChatMessage[],
  customer: Customer | undefined
): ContactDetectionSuggestion | null {
  if (!customer || messages.length === 0) return null;

  const recentCustomerMsgs = messages
    .filter((m) => m.senderType === 'customer' && m.content && !m.isInternal)
    .slice(-6)
    .reverse();

  const currentPhoneDigits = (customer.phone || '').replace(/\D/g, '');
  const needName = customer.channelType === 'line' ? !customer.profileNameVerified : false;

  let detectedPhone: string | undefined;
  let detectedName: { firstName: string; lastName: string; fullName: string } | undefined;
  let sourceMessageId = '';

  for (const m of recentCustomerMsgs) {
    if (!detectedPhone) {
      const p = extractPhoneFromText(m.content);
      if (p) {
        const pDigits = p.replace(/\D/g, '');
        if (!currentPhoneDigits || pDigits !== currentPhoneDigits) {
          detectedPhone = p;
          if (!sourceMessageId) sourceMessageId = m.id;
        }
      }
    }
    if (!detectedName && needName) {
      const n = extractNameFromText(m.content);
      if (n && n.fullName.toLowerCase() !== (customer.fullName || '').trim().toLowerCase()) {
        detectedName = n;
        if (!sourceMessageId) sourceMessageId = m.id;
      }
    }
    if (detectedPhone && (detectedName || !needName)) break;
  }

  if (!detectedPhone && !detectedName) return null;

  return {
    firstName: detectedName?.firstName,
    lastName: detectedName?.lastName,
    fullName: detectedName?.fullName,
    phone: detectedPhone,
    sourceMessageId,
  };
}
