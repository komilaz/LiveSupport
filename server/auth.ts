import crypto from 'node:crypto';
import type { Admin, AdminPermissions } from '../src/shared/types.ts';
import { ALL_PERMISSIONS } from '../src/shared/types.ts';

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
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
