import { Lock, Moon, Sun } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { Admin, SiteSettings } from '../shared/types.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          theme?: 'light' | 'dark' | 'auto';
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-api-script';

function ensureTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('โหลดระบบยืนยันตัวตนไม่สำเร็จ')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('โหลดระบบยืนยันตัวตนไม่สำเร็จ'));
    document.head.appendChild(script);
  });
}

interface AuthGateProps {
  theme: 'light' | 'dark';
  siteSettings: SiteSettings;
  onToggleTheme: () => void;
  onAuthenticated: (session: { token: string; admin: Admin }) => void;
}

export function AuthGate({ theme, siteSettings, onToggleTheme, onAuthenticated }: AuthGateProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReady, setTurnstileReady] = useState(false);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const brandName = siteSettings.siteName || 'ZZChat';
  const turnstileEnabled = Boolean(turnstileSiteKey);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.turnstileEnabled && typeof data.turnstileSiteKey === 'string' && data.turnstileSiteKey.trim()) {
          setTurnstileSiteKey(data.turnstileSiteKey.trim());
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!turnstileSiteKey || !turnstileContainerRef.current) return;
    let cancelled = false;
    setTurnstileToken('');
    setTurnstileReady(false);

    ensureTurnstileScript()
      .then(() => {
        if (cancelled || !window.turnstile || !turnstileContainerRef.current) return;
        if (turnstileWidgetIdRef.current) {
          try {
            window.turnstile.remove(turnstileWidgetIdRef.current);
          } catch {
            // ignore
          }
          turnstileWidgetIdRef.current = null;
        }
        turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
          sitekey: turnstileSiteKey,
          action: 'admin_login',
          theme: theme === 'dark' ? 'dark' : 'light',
          callback: (token: string) => {
            if (!cancelled) setTurnstileToken(token);
          },
          'expired-callback': () => {
            if (!cancelled) setTurnstileToken('');
          },
          'error-callback': () => {
            if (!cancelled) {
              setTurnstileToken('');
              setError('ไม่สามารถยืนยันตัวตนป้องกันบอตได้ กรุณารีเฟรชหน้าแล้วลองใหม่');
            }
          },
        });
        setTurnstileReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setError('ไม่สามารถโหลดระบบยืนยันตัวตนป้องกันบอตได้ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต');
        }
      });

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [turnstileSiteKey, theme]);

  const resetTurnstileWidget = () => {
    setTurnstileToken('');
    if (turnstileWidgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {
        // ignore
      }
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (turnstileEnabled && !turnstileToken) {
      setError('กรุณายืนยันตัวตนผ่านระบบป้องกันบอตก่อนเข้าสู่ระบบ');
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, string> = { username, password };
      if (turnstileEnabled) {
        payload.turnstileToken = turnstileToken;
      }
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
      onAuthenticated({ token: typeof data.token === 'string' ? data.token : '', admin: data.admin });
    } catch (err: any) {
      setError(err.message || 'เข้าสู่ระบบไม่สำเร็จ');
      if (turnstileEnabled) {
        resetTurnstileWidget();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const fillDemoAccount = (u: string, p: string) => {
    setUsername(u);
    setPassword(p);
    setError('');
  };

  return (
    <div className="min-h-[100dvh] w-full bg-background text-foreground flex flex-col justify-between px-4 py-6 sm:px-6">
      {/* Top Bar */}
      <div className="w-full max-w-md mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          {siteSettings.logoUrl && (
            <img
              src={siteSettings.logoUrl}
              alt={brandName}
              className="h-7 w-7 rounded-lg object-contain bg-secondary/40 p-0.5 border border-border shrink-0"
            />
          )}
          <span className="text-base font-bold tracking-tight text-foreground truncate">{brandName}</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0"
          onClick={onToggleTheme}
          aria-label="สลับโหมดสี"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </div>

      {/* Center Login Card */}
      <div className="w-full max-w-md mx-auto my-8">
        <div className="rounded-2xl border border-border bg-card p-6 sm:p-7 space-y-5">
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-primary">
                <Lock className="h-4 w-4" />
                <span>ระบบหลังบ้านทีมซัพพอร์ต</span>
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-foreground">เข้าสู่ระบบ {brandName}</h1>
              <p className="text-xs text-muted-foreground">
                กรอกชื่อผู้ใช้ (Username) และรหัสผ่านสำหรับบัญชี Superadmin หรือ Admin
              </p>
            </div>

            {error && (
              <div className="rounded-lg bg-destructive/10 px-3 py-2.5 text-xs text-destructive font-medium">{error}</div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-username" className="text-xs font-medium text-foreground">
                ชื่อผู้ใช้ (Username)
              </label>
              <Input
                id="auth-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="username"
                className="h-11 sm:h-10"
                placeholder="กรอกชื่อผู้ใช้"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="text-xs font-medium text-foreground">
                รหัสผ่าน (Password)
              </label>
              <Input
                id="auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                className="h-11 sm:h-10"
                placeholder="••••••"
              />
            </div>

            {turnstileEnabled && (
              <div className="pt-1 flex flex-col items-center gap-1.5">
                <div ref={turnstileContainerRef} className="min-h-[65px] flex items-center justify-center" />
                {!turnstileReady && (
                  <p className="text-[11px] text-muted-foreground">กำลังโหลดระบบยืนยันตัวตนป้องกันบอต...</p>
                )}
              </div>
            )}

            <Button type="submit" disabled={submitting || (turnstileEnabled && !turnstileToken)} className="w-full h-11 text-sm">
              {submitting ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบ'}
            </Button>
          </form>

          {/* Ready-to-test accounts (DEV mode only — never exposed in production builds) */}
          {import.meta.env.DEV && (
            <div className="pt-4 border-t border-border space-y-2">
              <div className="text-[11px] font-medium text-muted-foreground">บัญชีสำหรับทดสอบระบบ (เฉพาะโหมดพัฒนา)</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => fillDemoAccount('superadmin', '123456')}
                  className="rounded-lg border border-border bg-secondary/40 hover:bg-secondary/80 px-3 py-2 text-left transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-foreground">Superadmin</div>
                  <div className="text-[11px] font-mono text-muted-foreground mt-0.5">superadmin / 123456</div>
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('admin', '123456')}
                  className="rounded-lg border border-border bg-secondary/40 hover:bg-secondary/80 px-3 py-2 text-left transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-foreground">Admin ทั่วไป</div>
                  <div className="text-[11px] font-mono text-muted-foreground mt-0.5">admin / 123456</div>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <p className="text-center text-xs text-muted-foreground">
        {brandName} Live Support · รองรับการใช้งานทั้งมือถือ แท็บเล็ต และคอมพิวเตอร์
      </p>
    </div>
  );
}
