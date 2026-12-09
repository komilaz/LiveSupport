// Cryptographic helpers for LINE OA integration:
// - AES-256-GCM encryption at rest for LINE Channel Secret / Access Token stored in D1
// - HMAC-SHA256 Base64 verification for X-Line-Signature webhook header (constant-time)
// - Signed HMAC tokens for customer contact-capture web forms (/line-form/:token)

import { getWidgetSigningSecret, timingSafeEqualBytes } from './auth.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LINE_FORM_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array | null {
  if (!b64 || typeof b64 !== 'string') return null;
  try {
    const binary = atob(b64.trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array | null {
  if (!b64u || !/^[A-Za-z0-9_-]+$/.test(b64u)) return null;
  const padLen = (4 - (b64u.length % 4)) % 4;
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return base64ToBytes(b64);
}

export async function getLineMasterSecret(db: D1Database, env: Env): Promise<string> {
  const e = env as unknown as Record<string, string | undefined>;
  const explicitKey = (e.LINE_ENCRYPTION_KEY || '').trim();
  if (explicitKey.length >= 16) return explicitKey;
  return getWidgetSigningSecret(db, e.WIDGET_SIGNING_SECRET);
}

export async function getLineMasterSecrets(
  db: D1Database,
  env: Env
): Promise<{ primary: string; fallbacks: string[] }> {
  const e = env as unknown as Record<string, string | undefined>;
  const primary = await getLineMasterSecret(db, env);
  const fallbacks: string[] = [];
  const prevKey = (e.LINE_ENCRYPTION_KEY_PREV || '').trim();
  if (prevKey.length >= 16 && prevKey !== primary) {
    fallbacks.push(prevKey);
  }
  const widgetKey = (e.WIDGET_SIGNING_SECRET || '').trim();
  if (widgetKey.length >= 16 && widgetKey !== primary && !fallbacks.includes(widgetKey)) {
    fallbacks.push(widgetKey);
  }
  return { primary, fallbacks };
}

export async function decryptLineSecretWithFallbacks(
  primary: string,
  fallbacks: string[],
  encoded: string
): Promise<string | null> {
  const first = await decryptLineSecret(primary, encoded);
  if (first !== null) return first;
  for (const key of fallbacks) {
    const res = await decryptLineSecret(key, encoded);
    if (res !== null) return res;
  }
  return null;
}

export async function verifyLineFormTokenWithFallbacks(
  primary: string,
  fallbacks: string[],
  token: string | null | undefined
): Promise<LineContactFormPayload | null> {
  const first = await verifyLineFormToken(primary, token);
  if (first) return first;
  for (const key of fallbacks) {
    const res = await verifyLineFormToken(key, token);
    if (res) return res;
  }
  return null;
}

export async function hashLineFormToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token.trim()));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function deriveAesGcmKey(masterSecret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(masterSecret),
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('zzchat-line-aes-gcm-salt-v1'),
      info: encoder.encode('zzchat-line-channel-credentials'),
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptLineSecret(masterSecret: string, plaintext: string): Promise<string> {
  const trimmed = plaintext.trim();
  if (!trimmed) return '';
  const key = await deriveAesGcmKey(masterSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    encoder.encode(trimmed)
  );
  return `v1$${bytesToBase64Url(iv)}$${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptLineSecret(masterSecret: string, encoded: string): Promise<string | null> {
  if (!encoded || !encoded.startsWith('v1$')) return null;
  const parts = encoded.split('$');
  if (parts.length !== 3) return null;
  const iv = base64UrlToBytes(parts[1]);
  const cipherBytes = base64UrlToBytes(parts[2]);
  if (!iv || iv.length !== 12 || !cipherBytes || cipherBytes.length === 0) return null;
  try {
    const key = await deriveAesGcmKey(masterSecret);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipherBytes as BufferSource
    );
    return decoder.decode(plainBuf);
  } catch {
    return null;
  }
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

export function generateWebhookKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Verify LINE X-Line-Signature (HMAC-SHA256 Base64 of raw request body)
export async function verifyLineSignature(
  channelSecret: string,
  rawBody: string,
  headerSignature: string
): Promise<boolean> {
  const sig = (headerSignature || '').trim();
  const secret = (channelSecret || '').trim();
  if (!sig || !secret) return false;
  const providedBytes = base64ToBytes(sig);
  if (!providedBytes || providedBytes.length !== 32) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const expectedBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  return timingSafeEqualBytes(providedBytes, new Uint8Array(expectedBuf));
}

// Signed customer contact form token (/line-form/:token)
export interface LineContactFormPayload {
  cid: string;
  rid: string;
  chid: string;
  iat: number;
  exp: number;
}

async function importFormHmacKey(masterSecret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(`line-form:${masterSecret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function signLineFormToken(
  masterSecret: string,
  input: { customerId: string; roomId: string; channelId: string },
  ttlMs = LINE_FORM_TTL_MS
): Promise<string> {
  const now = Date.now();
  const payload: LineContactFormPayload = {
    cid: input.customerId,
    rid: input.roomId,
    chid: input.channelId,
    iat: now,
    exp: now + ttlMs,
  };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importFormHmacKey(masterSecret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
}

export async function verifyLineFormToken(
  masterSecret: string,
  token: string | null | undefined
): Promise<LineContactFormPayload | null> {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  const dot = trimmed.indexOf('.');
  if (dot <= 0 || dot !== trimmed.lastIndexOf('.')) return null;
  const payloadB64 = trimmed.slice(0, dot);
  const sigB64 = trimmed.slice(dot + 1);
  const sigBytes = base64UrlToBytes(sigB64);
  if (!sigBytes || sigBytes.length !== 32) return null;

  const key = await importFormHmacKey(masterSecret);
  const expectedBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const valid = await timingSafeEqualBytes(sigBytes, new Uint8Array(expectedBuf));
  if (!valid) return null;

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<LineContactFormPayload>;
    if (
      typeof parsed.cid !== 'string' ||
      !parsed.cid ||
      typeof parsed.rid !== 'string' ||
      !parsed.rid ||
      typeof parsed.chid !== 'string' ||
      !parsed.chid ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return {
      cid: parsed.cid,
      rid: parsed.rid,
      chid: parsed.chid,
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
