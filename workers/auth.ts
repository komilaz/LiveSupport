import nodeCrypto from 'node:crypto';
import type { Admin, AdminPermissions } from '../src/shared/types.ts';
import { ALL_PERMISSIONS } from '../src/shared/types.ts';

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_BITS = 256;
const SCRYPT_KEYLEN = 64;
const MAX_PASSWORD_LENGTH = 128;
const CUSTOMER_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array | null {
  if (!b64u || !/^[A-Za-z0-9_-]+$/.test(b64u)) return null;
  const padLen = (4 - (b64u.length % 4)) % 4;
  const base64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function derivePbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    PBKDF2_KEY_BITS
  );
  return new Uint8Array(bits);
}

export async function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  if (a.length !== b.length) return false;
  const subtleWithTse = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean;
  };
  if (typeof subtleWithTse.timingSafeEqual === 'function') {
    return subtleWithTse.timingSafeEqual(a as BufferSource, b as BufferSource);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function constantTimeEqualString(provided: string, expected: string): Promise<boolean> {
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(aHash), new Uint8Array(bHash));
}

export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error('ความยาวรหัสผ่านไม่ถูกต้อง');
  }
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !password || password.length > MAX_PASSWORD_LENGTH) return false;

  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 100_000) return false;
    const salt = hexToBytes(parts[2]);
    const expected = hexToBytes(parts[3]);
    if (!salt || !expected) return false;
    const derived = await derivePbkdf2(password, salt, iterations);
    return timingSafeEqualBytes(derived, expected);
  }

  // Legacy Node.js scrypt format (`saltHex:derivedHex`)
  if (storedHash.includes(':')) {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return false;
    const expected = hexToBytes(keyHex);
    if (!expected) return false;
    try {
      const derived = nodeCrypto.scryptSync(password, salt, SCRYPT_KEYLEN);
      return timingSafeEqualBytes(new Uint8Array(derived), expected);
    } catch {
      return false;
    }
  }

  return false;
}

export function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return bytesToHex(new Uint8Array(digest));
}

// --- Customer Widget HMAC-SHA256 Session Tokens ---
export interface CustomerSessionPayload {
  cid: string;
  rid: string;
  since: number;
  iat: number;
  exp: number;
}

const cachedSecretByDb = new WeakMap<D1Database, string>();

export async function getWidgetSigningSecret(db: D1Database, envSecret?: string): Promise<string> {
  const trimmedEnv = (envSecret || '').trim();
  if (trimmedEnv.length >= 16) return trimmedEnv;

  const cached = cachedSecretByDb.get(db);
  if (cached) return cached;

  const existing = await db
    .prepare("SELECT value FROM app_meta WHERE key = 'widget_hmac_secret'")
    .first<{ value: string }>();
  if (existing?.value && existing.value.length >= 32) {
    cachedSecretByDb.set(db, existing.value);
    return existing.value;
  }

  const generated = generateSessionToken() + generateSessionToken();
  await db
    .prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('widget_hmac_secret', ?)")
    .bind(generated)
    .run();
  const row = await db
    .prepare("SELECT value FROM app_meta WHERE key = 'widget_hmac_secret'")
    .first<{ value: string }>();
  const finalSecret = row?.value || generated;
  cachedSecretByDb.set(db, finalSecret);
  return finalSecret;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signCustomerSessionToken(
  secret: string,
  customerId: string,
  roomId: string,
  sinceTs: number,
  ttlMs = CUSTOMER_TOKEN_TTL_MS
): Promise<string> {
  const now = Date.now();
  const payload: CustomerSessionPayload = {
    cid: customerId,
    rid: roomId,
    since: sinceTs,
    iat: now,
    exp: now + ttlMs,
  };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyCustomerSessionToken(
  secret: string,
  token: string | null | undefined
): Promise<CustomerSessionPayload | null> {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  const dot = trimmed.indexOf('.');
  if (dot <= 0 || dot !== trimmed.lastIndexOf('.')) return null;
  const payloadB64 = trimmed.slice(0, dot);
  const sigB64 = trimmed.slice(dot + 1);
  const sigBytes = base64UrlToBytes(sigB64);
  if (!sigBytes || sigBytes.length !== 32) return null;

  const key = await importHmacKey(secret);
  const expectedBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const valid = await timingSafeEqualBytes(sigBytes, new Uint8Array(expectedBuf));
  if (!valid) return null;

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<CustomerSessionPayload>;
    if (
      typeof parsed.cid !== 'string' ||
      !parsed.cid ||
      typeof parsed.rid !== 'string' ||
      !parsed.rid ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return {
      cid: parsed.cid,
      rid: parsed.rid,
      since: typeof parsed.since === 'number' && Number.isFinite(parsed.since) ? parsed.since : Date.now(),
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function hasPermission(admin: Admin, key: keyof AdminPermissions): boolean {
  if (admin.accountRole === 'superadmin') return true;
  return Boolean(admin.permissions?.[key]);
}

export function effectivePermissions(admin: Admin): AdminPermissions {
  if (admin.accountRole === 'superadmin') return { ...ALL_PERMISSIONS };
  return { ...admin.permissions };
}

export function getCustomerVisibleAdminName(admin: { displayName?: string; name: string } | null | undefined): string {
  if (!admin) return 'เจ้าหน้าที่';
  const alias = (admin.displayName || '').trim();
  if (alias) return alias;
  const first = admin.name.trim().split(/\s+/)[0];
  return first || 'เจ้าหน้าที่';
}

// Neutralize CSV / Excel spreadsheet formula injection (=, +, -, @, tab, CR)
export function neutralizeSpreadsheetCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}
