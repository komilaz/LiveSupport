// Optional Worker environment vars and secrets (kept separate from generated worker-configuration.d.ts)
interface Env {
  PUBLIC_CHAT_ORIGIN?: string;
  DEMO_HOST?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_HOSTNAMES?: string;
  TURNSTILE_SECRET_KEY?: string;
  SUPERADMIN_USERNAME?: string;
  SUPERADMIN_PASSWORD?: string;
  WIDGET_SIGNING_SECRET?: string;
  LINE_ENCRYPTION_KEY?: string;
  LINE_ENCRYPTION_KEY_PREV?: string;
}
