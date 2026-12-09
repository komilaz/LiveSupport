// Standalone Shadow DOM Embeddable Widget Script served at GET /widget.js
// Zero external dependencies, safe textContent bindings (XSS-safe), supports Light & Dark mode,
// Pre-chat form (First Name, Last Name, Phone, Category), automatic returning-customer history continuity,
// live Queue position, real-time WebSocket chat, typing indicator, and direct image uploads.

export function buildWidgetScript(): string {
  return `(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var scriptEl = document.currentScript;
  var scriptSrc = (scriptEl && scriptEl.src) ? scriptEl.src : window.location.origin + '/widget.js';
  var originUrl = new URL(scriptSrc, window.location.origin).origin;
  var isSameOrigin = originUrl === window.location.origin;
  var apiBase = isSameOrigin ? '' : originUrl;
  var fetchCreds = isSameOrigin ? 'same-origin' : 'omit';
  var wsProtocol = originUrl.startsWith('https') ? 'wss:' : 'ws:';
  var wsOrigin = wsProtocol + '//' + new URL(originUrl).host;

  var initialThemeAttr = (scriptEl && scriptEl.getAttribute('data-theme')) || 'light';
  var explicitTitleAttr = (scriptEl && scriptEl.getAttribute('data-title')) || '';
  var brandTitle = explicitTitleAttr || 'ZZChat Support';
  var mountSelector = (scriptEl && scriptEl.getAttribute('data-mount')) || null;
  var isDemoMode = !!(scriptEl && scriptEl.getAttribute('data-demo') === 'true');

  // Destroy any prior instance if re-mounted
  if (window.ZZChatWidget && typeof window.ZZChatWidget.destroy === 'function') {
    window.ZZChatWidget.destroy();
  } else if (window.EdgeDeskWidget && typeof window.EdgeDeskWidget.destroy === 'function') {
    window.EdgeDeskWidget.destroy();
  }

  // Store only opaque signed sessionToken (never raw customer PII)
  var STORAGE_KEY = 'zzchat_widget_token_v2';
  var SETTINGS_CACHE_KEY = 'zzchat_widget_settings_v1:' + originUrl;
  var SETTINGS_CACHE_TTL_MS = 10 * 60 * 1000;
  try { localStorage.removeItem('edgedesk_widget_session_v1'); } catch (e) {}

  var rawBoot = window.__ZZCHAT_BOOTSTRAP__ || window.__EDGEDESK_BOOTSTRAP__;
  var boot = (rawBoot && typeof rawBoot === 'object') ? rawBoot : null;

  function readCachedSiteSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.ts === 'number' && Date.now() - parsed.ts < SETTINGS_CACHE_TTL_MS && parsed.data && parsed.data.siteName) {
        return parsed.data;
      }
    } catch (e) {}
    return null;
  }

  function writeCachedSiteSettings(data) {
    if (!data || typeof data !== 'object' || !data.siteName) return;
    try {
      localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: data }));
    } catch (e) {}
  }

  var hasBootSettings = !!(boot && boot.siteSettings);
  var hasBootCategories = !!(boot && Array.isArray(boot.categories) && boot.categories.length > 0);
  var hasBootFaqs = !!(boot && Array.isArray(boot.faqs));
  var cachedSiteSettings = hasBootSettings ? null : readCachedSiteSettings();
  var initialSiteSettings = hasBootSettings
    ? boot.siteSettings
    : (cachedSiteSettings || {
        siteName: 'ZZChat',
        logoUrl: null,
        primaryColor: '#4F46E5',
        secondaryColor: '#4F46E5',
      });
  if (!explicitTitleAttr && initialSiteSettings && initialSiteSettings.siteName) {
    brandTitle = initialSiteSettings.siteName + ' Support';
  }

  var mountedEl = mountSelector ? document.querySelector(mountSelector) : null;
  var isMounted = !!mountedEl;

  var isDestroyed = false;
  var reconnectAttempt = 0;
  var pingInterval = null;
  var pongTimeout = null;
  var categoriesLoaded = hasBootCategories;
  var categoriesLoading = false;
  var faqsLoaded = hasBootFaqs;
  var faqsLoading = false;

  var state = {
    open: isMounted,
    theme: initialThemeAttr === 'dark' ? 'dark' : 'light',
    categories: hasBootCategories ? boot.categories : [],
    faqs: hasBootFaqs ? boot.faqs : [],
    siteSettings: initialSiteSettings,
    formDraft: {
      firstName: '',
      lastName: '',
      phone: '',
      categoryId: '',
    },
    customer: null,
    sessionToken: '',
    isReturning: false,
    room: null,
    messages: [],
    localFaqItems: [],
    faqDrawerOpen: false,
    preChatTab: 'form',
    expandedFaqId: null,
    confirmEndOpen: false,
    endingChat: false,
    leftNotice: '',
    unreadCount: 0,
    ws: null,
    wsConnected: false,
    reconnectTimer: null,
    uploading: false,
    lightboxUrl: null,
    errorText: '',
    chatDraft: '',
    submitting: false,
    hasMoreMessages: false,
    loadingOlderMessages: false,
  };

  var host = document.createElement('div');
  host.id = 'zzchat-widget-host';
  host.style.all = 'initial';
  function applyHostContainerStyles(mounted) {
    if (mounted) {
      host.style.display = 'block';
      host.style.position = 'relative';
      host.style.width = '100%';
      host.style.height = '100%';
      host.style.minHeight = '460px';
      host.style.zIndex = '';
      host.style.bottom = '';
      host.style.right = '';
    } else {
      host.style.display = 'block';
      host.style.position = 'fixed';
      host.style.zIndex = '2147483000';
      host.style.bottom = '20px';
      host.style.right = '20px';
    }
  }
  applyHostContainerStyles(isMounted);

  function appendHostWhenReady() {
    var targetContainer = mountedEl || (!mountSelector ? document.body : null);
    if (targetContainer) {
      if (!host.parentNode) targetContainer.appendChild(host);
      return;
    }
    var mountNow = function () {
      if (isDestroyed) return;
      if (mountSelector && !mountedEl) {
        mountedEl = document.querySelector(mountSelector);
        if (mountedEl) {
          isMounted = true;
          state.open = true;
          applyHostContainerStyles(true);
          if (typeof root !== 'undefined' && root) root.setAttribute('data-mounted', 'true');
          if (typeof ensurePanelDataLoaded === 'function') ensurePanelDataLoaded();
          if (typeof syncShellState === 'function') syncShellState();
        }
      }
      var container = mountedEl || document.body;
      if (container && !host.parentNode) {
        container.appendChild(host);
      }
    };
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function onDomReady() {
          document.removeEventListener('DOMContentLoaded', onDomReady);
          mountNow();
        });
      } else {
        mountNow();
      }
    }
  }
  appendHostWhenReady();

  var shadow = host.attachShadow({ mode: 'open' });

  var styleEl = document.createElement('style');
  styleEl.textContent = \`
    :host {
      --ed-bg: #ffffff;
      --ed-surface: #f8fafc;
      --ed-border: #e2e8f0;
      --ed-fg: #0f172a;
      --ed-muted: #64748b;
      --ed-primary: #4f46e5;
      --ed-primary-hover: #4338ca;
      --ed-primary-fg: #ffffff;
      --ed-bubble-in: #f1f5f9;
      --ed-bubble-in-fg: #0f172a;
      --ed-shadow: 0 20px 50px -12px rgba(15, 23, 42, 0.24), 0 0 0 1px rgba(15, 23, 42, 0.06);
      font-family: "Plus Jakarta Sans", "IBM Plex Sans Thai", -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Thai", "Leelawadee UI", "Tahoma", sans-serif;
    }

    .ed-root[data-theme="dark"] {
      color-scheme: dark;
      --ed-bg: #111622;
      --ed-surface: #0b0f17;
      --ed-border: #1f2937;
      --ed-fg: #f8fafc;
      --ed-muted: #94a3b8;
      --ed-primary: #6366f1;
      --ed-primary-hover: #4f46e5;
      --ed-primary-fg: #ffffff;
      --ed-bubble-in: #1a2234;
      --ed-bubble-in-fg: #f1f5f9;
      --ed-shadow: 0 24px 60px -12px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.08);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    .ed-root {
      position: relative;
      font-family: inherit;
      color: var(--ed-fg);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .ed-root[data-mounted="true"] {
      width: 100%;
      height: 100%;
    }

    .ed-launcher {
      width: 56px;
      height: 56px;
      border-radius: 16px;
      border: none;
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 12px 28px -6px var(--ed-primary-glow, rgba(79, 70, 229, 0.4));
      transition: transform 180ms cubic-bezier(0.16, 1, 0.3, 1), background-color 150ms ease;
      position: relative;
    }
    .ed-launcher:hover {
      background: var(--ed-primary-hover);
      transform: translateY(-2px);
    }
    .ed-launcher:active { transform: scale(0.96); }
    .ed-root[data-mounted="true"] .ed-launcher { display: none; }

    .ed-badge {
      position: absolute;
      top: -5px;
      right: -5px;
      min-width: 20px;
      height: 20px;
      padding: 0 6px;
      border-radius: 9999px;
      background: #dc2626;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      font-family: "JetBrains Mono", monospace;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 2px solid var(--ed-bg);
    }

    .ed-panel {
      position: absolute;
      bottom: 70px;
      right: 0;
      width: min(392px, calc(100vw - 32px));
      height: min(600px, calc(100vh - 104px));
      height: min(600px, calc(100dvh - 104px));
      min-height: min(360px, calc(100dvh - 104px));
      max-height: calc(100dvh - 96px);
      background: var(--ed-bg);
      border-radius: 16px;
      box-shadow: var(--ed-shadow);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      opacity: 0;
      visibility: hidden;
      transform: translateY(10px) scale(0.98);
      pointer-events: none;
      transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1), transform 180ms cubic-bezier(0.16, 1, 0.3, 1), visibility 180ms;
    }
    .ed-panel.open {
      opacity: 1;
      visibility: visible;
      transform: translateY(0) scale(1);
      pointer-events: auto;
    }
    .ed-root[data-mounted="true"] .ed-panel {
      position: relative;
      inset: auto;
      bottom: auto;
      right: auto;
      width: 100%;
      height: 100%;
      min-height: 460px;
      max-height: none;
      opacity: 1;
      visibility: visible;
      transform: none;
      pointer-events: auto;
    }
    /* Short desktop/laptop viewports: keep floating popover width, only tighten height safely */
    @media (min-width: 641px) and (max-height: 640px) {
      .ed-root[data-mounted="false"] .ed-panel {
        bottom: 64px;
        width: min(384px, calc(100vw - 32px));
        min-height: min(280px, calc(100dvh - 84px));
        height: min(560px, calc(100vh - 88px));
        height: min(560px, calc(100dvh - 88px));
        max-height: calc(100dvh - 84px);
      }
    }
    /* Mobile portrait & coarse-pointer landscape phones: full-screen chat sheet */
    @media (max-width: 640px), (max-height: 480px) and (pointer: coarse) {
      .ed-root[data-mounted="false"] .ed-panel {
        position: fixed;
        inset: 0;
        bottom: 0;
        right: 0;
        width: 100%;
        height: 100vh;
        height: 100dvh;
        min-height: 0;
        max-height: none;
        border-radius: 0;
        z-index: 2147483001;
      }
      .ed-root[data-mounted="false"] .ed-header {
        padding-top: calc(14px + env(safe-area-inset-top, 0px));
      }
      .ed-root[data-mounted="false"] .ed-composer,
      .ed-root[data-mounted="false"] .ed-resolved-bar {
        padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
      }
      .ed-input,
      .ed-select,
      .ed-textarea {
        font-size: 16px;
      }
    }
    @media (max-width: 360px) {
      .ed-row-2 {
        grid-template-columns: 1fr;
      }
    }

    .ed-header {
      padding: 14px 16px;
      background: var(--ed-bg);
      border-bottom: 1px solid var(--ed-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-shrink: 0;
    }
    .ed-header-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .ed-header-logo {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      object-fit: contain;
      flex-shrink: 0;
      border: 1px solid var(--ed-border);
    }
    .ed-header-info { min-width: 0; }
    .ed-header-title {
      font-size: 14px;
      font-weight: 700;
      color: var(--ed-fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ed-header-sub {
      font-size: 12px;
      color: var(--ed-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ed-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .ed-icon-btn {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      border: none;
      background: transparent;
      color: var(--ed-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background-color 140ms ease, color 140ms ease;
    }
    .ed-icon-btn:hover {
      background: var(--ed-surface);
      color: var(--ed-fg);
    }

    .ed-body {
      flex: 1;
      overflow-y: auto;
      background: var(--ed-surface);
      display: flex;
      flex-direction: column;
    }

    .ed-form-wrap {
      padding: 20px 18px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .ed-form-intro {
      font-size: 13px;
      color: var(--ed-muted);
      line-height: 1.55;
    }
    .ed-row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .ed-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .ed-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--ed-fg);
    }
    .ed-input, .ed-select {
      width: 100%;
      height: 38px;
      padding: 0 11px;
      border-radius: 8px;
      border: 1px solid var(--ed-border);
      background: var(--ed-bg);
      color: var(--ed-fg);
      font-size: 13px;
      font-family: inherit;
      outline: none;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }
    .ed-input:focus, .ed-select:focus {
      border-color: var(--ed-primary);
      box-shadow: 0 0 0 3px var(--ed-primary-ring, rgba(79, 70, 229, 0.16));
    }
    .ed-error {
      font-size: 12px;
      color: #dc2626;
      background: rgba(220, 38, 38, 0.08);
      padding: 8px 10px;
      border-radius: 8px;
    }
    .ed-submit {
      width: 100%;
      height: 40px;
      border-radius: 9px;
      border: none;
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      font-size: 13px;
      font-weight: 600;
      font-family: inherit;
      cursor: pointer;
      transition: background-color 140ms ease;
    }
    .ed-submit:hover { background: var(--ed-primary-hover); }
    .ed-submit:disabled { opacity: 0.6; cursor: not-allowed; }
    .ed-hint {
      font-size: 11.5px;
      color: var(--ed-muted);
      border-top: 1px solid var(--ed-border);
      padding-top: 12px;
    }

    .ed-status-bar {
      padding: 9px 14px;
      background: var(--ed-bg);
      border-bottom: 1px solid var(--ed-border);
      font-size: 12px;
      color: var(--ed-muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }
    .ed-status-strong {
      color: var(--ed-fg);
      font-weight: 600;
    }
    .ed-mono {
      font-family: "JetBrains Mono", monospace;
      font-variant-numeric: tabular-nums;
    }

    .ed-messages {
      flex: 1;
      overflow-y: auto;
      padding: 14px 14px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .ed-divider {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 6px 0;
      font-size: 11px;
      color: var(--ed-muted);
    }
    .ed-divider::before, .ed-divider::after {
      content: '';
      flex: 1;
      height: 1px;
      background: var(--ed-border);
    }
    .ed-sys-msg {
      align-self: center;
      font-size: 11.5px;
      color: var(--ed-muted);
      text-align: center;
      padding: 4px 10px;
      max-width: 90%;
    }
    .ed-msg-row {
      display: flex;
      flex-direction: column;
      max-width: 82%;
      gap: 3px;
    }
    .ed-msg-row.out { align-self: flex-end; align-items: flex-end; }
    .ed-msg-row.in { align-self: flex-start; align-items: flex-start; }
    .ed-msg-meta {
      font-size: 11px;
      color: var(--ed-muted);
      padding: 0 2px;
    }
    .ed-bubble {
      padding: 9px 12px;
      border-radius: 12px;
      font-size: 13.5px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .ed-msg-row.out .ed-bubble {
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      border-bottom-right-radius: 4px;
    }
    .ed-msg-row.in .ed-bubble {
      background: var(--ed-bubble-in);
      color: var(--ed-bubble-in-fg);
      border-bottom-left-radius: 4px;
    }
    .ed-img {
      max-width: 220px;
      max-height: 220px;
      border-radius: 10px;
      border: 1px solid var(--ed-border);
      cursor: zoom-in;
      display: block;
      margin-top: 4px;
      object-fit: cover;
    }

    .ed-composer {
      padding: 10px 12px;
      background: var(--ed-bg);
      border-top: 1px solid var(--ed-border);
      display: flex;
      align-items: flex-end;
      gap: 8px;
      flex-shrink: 0;
    }
    .ed-textarea {
      flex: 1;
      min-height: 36px;
      max-height: 112px;
      resize: none;
      overflow-y: auto;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid var(--ed-border);
      background: var(--ed-surface);
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.4;
      outline: none;
    }
    .ed-textarea:focus { border-color: var(--ed-primary); }
    .ed-send-btn {
      height: 36px;
      padding: 0 13px;
      border-radius: 9px;
      border: none;
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      font-size: 12.5px;
      font-weight: 600;
      font-family: inherit;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .ed-send-btn:hover { background: var(--ed-primary-hover); }
    .ed-send-btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .ed-resolved-bar {
      padding: 12px 14px;
      background: var(--ed-bg);
      border-top: 1px solid var(--ed-border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ed-resolved-text {
      font-size: 12px;
      color: var(--ed-muted);
      text-align: center;
    }

    .ed-video {
      max-width: 100%;
      width: 240px;
      max-height: 220px;
      border-radius: 10px;
      border: 1px solid var(--ed-border);
      background: #000;
      display: block;
    }

    .ed-lightbox {
      position: fixed;
      inset: 0;
      background: rgba(9, 12, 18, 0.88);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 2147483647;
      cursor: zoom-out;
    }
    .ed-lightbox img {
      max-width: min(94vw, 960px);
      max-height: 90vh;
      border-radius: 10px;
      object-fit: contain;
    }
    .ed-lightbox-close {
      position: fixed;
      top: 16px;
      right: 16px;
      width: 36px;
      height: 36px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      background: rgba(15, 23, 42, 0.78);
      color: #ffffff;
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .ed-lightbox-close:hover {
      background: rgba(15, 23, 42, 0.95);
    }

    .ed-faq-card {
      width: 100%;
      max-width: 92%;
      align-self: flex-start;
      border-radius: 12px;
      border: 1px solid var(--ed-border);
      background: var(--ed-bg);
      overflow: hidden;
      margin-top: 2px;
    }
    .ed-faq-head {
      padding: 9px 12px;
      border-bottom: 1px solid var(--ed-border);
      background: var(--ed-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ed-fg);
    }
    .ed-faq-head-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .ed-faq-sub {
      font-size: 11px;
      font-weight: 400;
      color: var(--ed-muted);
    }
    .ed-faq-item {
      width: 100%;
      padding: 10px 12px;
      min-height: 42px;
      border: none;
      border-bottom: 1px solid var(--ed-border);
      background: transparent;
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      transition: background-color 140ms ease;
    }
    .ed-faq-item:last-child { border-bottom: none; }
    .ed-faq-item:hover { background: var(--ed-surface); }

    .ed-faq-drawer {
      border-top: 1px solid var(--ed-border);
      background: var(--ed-bg);
      max-height: 210px;
      overflow-y: auto;
      flex-shrink: 0;
    }
    .ed-faq-drawer-head {
      position: sticky;
      top: 0;
      padding: 8px 12px;
      border-bottom: 1px solid var(--ed-border);
      background: var(--ed-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ed-fg);
    }
    .ed-faq-trigger {
      height: 36px;
      padding: 0 9px;
      border-radius: 9px;
      border: 1px solid var(--ed-border);
      background: var(--ed-surface);
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    .ed-faq-trigger.active {
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      border-color: transparent;
    }

    .ed-away-banner {
      padding: 8px 12px;
      background: rgba(217, 119, 6, 0.12);
      border-bottom: 1px solid rgba(217, 119, 6, 0.25);
      color: #b45309;
      font-size: 11.5px;
      line-height: 1.4;
      flex-shrink: 0;
    }
    .ed-root[data-theme="dark"] .ed-away-banner {
      background: rgba(217, 119, 6, 0.18);
      color: #fde68a;
    }

    .ed-file-card {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--ed-border);
      background: var(--ed-bg);
      color: var(--ed-fg);
      text-decoration: none;
      font-size: 12px;
      margin-top: 4px;
      max-width: 100%;
    }
    .ed-file-card:hover { background: var(--ed-surface); }
    .ed-file-name {
      font-weight: 600;
      max-width: 160px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ed-file-size {
      font-size: 10.5px;
      color: var(--ed-muted);
      font-family: "JetBrains Mono", monospace;
    }
    .ed-audio {
      width: 225px;
      max-width: 100%;
      min-height: 36px;
      height: auto;
      margin-top: 4px;
    }
    .ed-audio-dl {
      display: inline-block;
      margin-top: 3px;
      font-size: 11px;
      color: var(--ed-primary);
      text-decoration: none;
    }
    .ed-audio-dl:hover { text-decoration: underline; }
    .ed-resolved-note {
      font-size: 12px;
      text-align: center;
      color: var(--ed-muted);
      padding: 4px 0 2px;
    }
    .ed-resolved-actions {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .ed-resolved-actions .ed-submit {
      flex: 1;
    }
    .ed-leave-btn {
      height: 40px;
      padding: 0 12px;
      border-radius: 10px;
      border: 1px solid var(--ed-border);
      background: var(--ed-surface);
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .ed-leave-btn:hover { background: var(--ed-border); }
    .ed-exit-btn {
      height: 30px;
      padding: 0 9px;
      border-radius: 8px;
      border: 1px solid rgba(220, 38, 38, 0.28);
      background: rgba(220, 38, 38, 0.08);
      color: #dc2626;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    .ed-exit-btn:hover { background: rgba(220, 38, 38, 0.16); }
    .ed-root[data-theme="dark"] .ed-exit-btn {
      border-color: rgba(248, 113, 113, 0.35);
      background: rgba(239, 68, 68, 0.16);
      color: #fca5a5;
    }
    .ed-root[data-theme="dark"] .ed-exit-btn:hover {
      background: rgba(239, 68, 68, 0.25);
    }
    .ed-confirm-bar {
      padding: 12px 14px;
      background: var(--ed-bg);
      border-top: 1px solid var(--ed-border);
      display: flex;
      flex-direction: column;
      gap: 8px;
      box-shadow: 0 -8px 20px -12px rgba(15, 23, 42, 0.25);
    }
    .ed-confirm-title {
      font-size: 13px;
      font-weight: 700;
      color: var(--ed-fg);
    }
    .ed-confirm-desc {
      font-size: 11.5px;
      color: var(--ed-muted);
      line-height: 1.45;
    }
    .ed-confirm-actions {
      display: flex;
      gap: 8px;
      justify-content: flex-end;
      margin-top: 2px;
    }
    .ed-confirm-cancel {
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--ed-border);
      background: var(--ed-surface);
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .ed-confirm-cancel:hover { background: var(--ed-border); }
    .ed-confirm-ok {
      padding: 7px 12px;
      border-radius: 8px;
      border: none;
      background: #dc2626;
      color: #ffffff;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .ed-confirm-ok:hover { background: #b91c1c; }
    .ed-confirm-ok:disabled, .ed-confirm-cancel:disabled { opacity: 0.55; cursor: not-allowed; }
    .ed-left-notice {
      padding: 9px 11px;
      border-radius: 10px;
      border: 1px solid rgba(5, 150, 105, 0.28);
      background: rgba(5, 150, 105, 0.1);
      color: #047857;
      font-size: 12px;
      line-height: 1.45;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ed-root[data-theme="dark"] .ed-left-notice {
      background: rgba(16, 185, 129, 0.15);
      border-color: rgba(52, 211, 153, 0.32);
      color: #6ee7b7;
    }
    .ed-pre-tabs {
      display: flex;
      gap: 6px;
      padding: 8px 12px;
      background: var(--ed-bg);
      border-bottom: 1px solid var(--ed-border);
      flex-shrink: 0;
    }
    .ed-pre-tab {
      flex: 1;
      padding: 7px 10px;
      border-radius: 9px;
      border: 1px solid var(--ed-border);
      background: var(--ed-surface);
      color: var(--ed-muted);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .ed-pre-tab:hover { color: var(--ed-fg); }
    .ed-pre-tab.active {
      background: var(--ed-primary);
      color: var(--ed-primary-fg);
      border-color: transparent;
    }
    .ed-pre-faq-wrap {
      padding: 14px 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
      height: 100%;
    }
    .ed-pre-faq-intro {
      font-size: 12px;
      color: var(--ed-muted);
      line-height: 1.45;
    }
    .ed-pre-faq-card {
      border: 1px solid var(--ed-border);
      border-radius: 11px;
      background: var(--ed-bg);
      overflow: hidden;
    }
    .ed-pre-faq-q {
      width: 100%;
      padding: 10px 12px;
      border: none;
      background: transparent;
      color: var(--ed-fg);
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      text-align: left;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      line-height: 1.4;
    }
    .ed-pre-faq-q:hover { background: var(--ed-surface); }
    .ed-pre-faq-a {
      padding: 0 12px 12px;
      border-top: 1px solid var(--ed-border);
      padding-top: 10px;
      font-size: 12.5px;
      color: var(--ed-fg);
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ed-pre-faq-imgs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ed-pre-faq-imgs .ed-img {
      margin-top: 0;
      max-width: 100%;
      max-height: 170px;
    }
    .ed-pre-faq-cta {
      margin-top: 4px;
      padding: 10px 12px;
      border-radius: 11px;
      border: 1px dashed var(--ed-border);
      background: var(--ed-surface);
      display: flex;
      flex-direction: column;
      gap: 8px;
      text-align: center;
    }
    .ed-pre-faq-cta-txt {
      font-size: 12px;
      color: var(--ed-muted);
    }
  \`;
  shadow.appendChild(styleEl);

  var root = document.createElement('div');
  root.className = 'ed-root';
  root.setAttribute('data-theme', state.theme);
  root.setAttribute('data-mounted', isMounted ? 'true' : 'false');
  shadow.appendChild(root);

  // Persistent shell elements so CSS transitions, <input type="file">, media playback & focus are never destroyed
  var panelEl = document.createElement('div');
  panelEl.className = 'ed-panel' + (state.open ? ' open' : '');
  panelEl.setAttribute('role', 'dialog');
  panelEl.setAttribute('aria-label', 'หน้าต่างแชตซัพพอร์ต');
  panelEl.inert = !state.open;

  var headerSlot = document.createElement('div');
  var statusSlot = document.createElement('div');
  var bodySlot = document.createElement('div');
  bodySlot.className = 'ed-body';
  var overlaySlot = document.createElement('div');
  var errorSlot = document.createElement('div');
  var footerSlot = document.createElement('div');
  var lightboxSlot = document.createElement('div');

  panelEl.appendChild(headerSlot);
  panelEl.appendChild(statusSlot);
  panelEl.appendChild(bodySlot);
  panelEl.appendChild(overlaySlot);
  panelEl.appendChild(errorSlot);
  panelEl.appendChild(footerSlot);
  root.appendChild(panelEl);
  // Keep lightboxSlot outside panelEl so panelEl's CSS transform never traps position:fixed fullscreen lightbox
  root.appendChild(lightboxSlot);

  // Persistent hidden file input outside panel content so OS file picker is never broken by re-renders
  var persistentFileInput = document.createElement('input');
  persistentFileInput.type = 'file';
  persistentFileInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
  persistentFileInput.style.display = 'none';
  persistentFileInput.onchange = function () {
    if (persistentFileInput.files && persistentFileInput.files[0]) {
      uploadFile(persistentFileInput.files[0]);
      persistentFileInput.value = '';
    }
  };
  root.appendChild(persistentFileInput);

  // Persistent Floating Launcher Button
  var launcherEl = document.createElement('button');
  launcherEl.type = 'button';
  launcherEl.className = 'ed-launcher';
  launcherEl.setAttribute('aria-label', 'เปิดแชตซัพพอร์ต');
  launcherEl.onclick = function () {
    state.open = !state.open;
    if (state.open) {
      state.unreadCount = 0;
      ensurePanelDataLoaded();
    }
    syncShellState();
    if (state.open) scrollMessagesToBottom();
  };
  root.appendChild(launcherEl);

  function handleWindowKeyDown(e) {
    if (isDestroyed || e.key !== 'Escape') return;
    if (state.lightboxUrl) {
      state.lightboxUrl = null;
      renderLightboxSlot();
      return;
    }
    if (state.confirmEndOpen && !state.endingChat) {
      state.confirmEndOpen = false;
      renderOverlaySlot();
      return;
    }
    if (!isMounted && state.open) {
      state.open = false;
      syncShellState();
      try { launcherEl.focus(); } catch (err) {}
    }
  }
  window.addEventListener('keydown', handleWindowKeyDown);

  function formatTime(ts) {
    var d = new Date(ts);
    return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  }
  function formatDate(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
  }
  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function isWithinBusinessHoursNow() {
    var bh = state.siteSettings && state.siteSettings.businessHours;
    if (!bh || !bh.enabled) return true;
    try {
      var offsetMin = typeof bh.timezoneOffsetMinutes === 'number' && isFinite(bh.timezoneOffsetMinutes) ? bh.timezoneOffsetMinutes : 420;
      var shifted = new Date(Date.now() + offsetMin * 60000);
      var day = shifted.getUTCDay();
      var minutesNow = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
      var parseM = function (str, fb) {
        var m = /^(\\d{1,2}):(\\d{2})$/.exec(String(str || ''));
        return m ? (parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0) : fb;
      };
      var rule = Array.isArray(bh.schedule) ? bh.schedule.find(function (d) { return d && d.day === day; }) : null;
      if (rule && rule.enabled) {
        var startM = parseM(rule.start, 540);
        var endM = parseM(rule.end, 1080);
        if (endM === startM) {
          return true;
        } else if (endM < startM) {
          if (minutesNow >= startM) return true;
        } else if (minutesNow >= startM && minutesNow < endM) {
          return true;
        }
      }
      var prevDay = (day + 6) % 7;
      var prevRule = Array.isArray(bh.schedule) ? bh.schedule.find(function (d) { return d && d.day === prevDay; }) : null;
      if (prevRule && prevRule.enabled) {
        var prevStartM = parseM(prevRule.start, 540);
        var prevEndM = parseM(prevRule.end, 1080);
        if (prevEndM < prevStartM && minutesNow < prevEndM) {
          return true;
        }
      }
      return false;
    } catch (e) {
      return true;
    }
  }

  function svgEl(pathD, size) {
    var s = size || 18;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(s));
    svg.setAttribute('height', String(s));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    var paths = Array.isArray(pathD) ? pathD : [pathD];
    paths.forEach(function (d) {
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function isHexColor(c) {
    return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
  }

  function relativeLuminance(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255;
    var g = parseInt(hex.slice(3, 5), 16) / 255;
    var b = parseInt(hex.slice(5, 7), 16) / 255;
    r = r <= 0.03928 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
    g = g <= 0.03928 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
    b = b <= 0.03928 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrastRatio(hexA, hexB) {
    var l1 = relativeLuminance(hexA);
    var l2 = relativeLuminance(hexB);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function mixHex(hexA, hexB, weightA) {
    var r1 = parseInt(hexA.slice(1, 3), 16), g1 = parseInt(hexA.slice(3, 5), 16), b1 = parseInt(hexA.slice(5, 7), 16);
    var r2 = parseInt(hexB.slice(1, 3), 16), g2 = parseInt(hexB.slice(3, 5), 16), b2 = parseInt(hexB.slice(5, 7), 16);
    var w = Math.max(0, Math.min(1, weightA));
    var toH = function (n) { return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'); };
    return '#' + toH(r1 * w + r2 * (1 - w)) + toH(g1 * w + g2 * (1 - w)) + toH(b1 * w + b2 * (1 - w));
  }

  function contrastFgForHex(hex) {
    if (!isHexColor(hex)) return '#ffffff';
    return contrastRatio(hex, '#ffffff') >= contrastRatio(hex, '#0f172a') ? '#ffffff' : '#0f172a';
  }

  function darkenHex(hex, amount) {
    if (!isHexColor(hex)) return '#4338CA';
    var r = Math.max(0, Math.round(parseInt(hex.slice(1, 3), 16) * (1 - amount)));
    var g = Math.max(0, Math.round(parseInt(hex.slice(3, 5), 16) * (1 - amount)));
    var b = Math.max(0, Math.round(parseInt(hex.slice(5, 7), 16) * (1 - amount)));
    return '#' + [r, g, b].map(function (n) { return n.toString(16).padStart(2, '0'); }).join('');
  }

  function applyBrandingVars() {
    var s = state.siteSettings || {};
    var rawPrimary = isHexColor(s.primaryColor) ? s.primaryColor : '#4F46E5';
    var primary = (state.theme === 'dark' && relativeLuminance(rawPrimary) < 0.14)
      ? mixHex(rawPrimary, '#ffffff', 0.74)
      : rawPrimary;
    root.style.setProperty('--ed-primary', primary);
    root.style.setProperty('--ed-primary-hover', darkenHex(primary, 0.12));
    root.style.setProperty('--ed-primary-fg', contrastFgForHex(primary));
    if (isHexColor(primary)) {
      var pr = parseInt(primary.slice(1, 3), 16);
      var pg = parseInt(primary.slice(3, 5), 16);
      var pb = parseInt(primary.slice(5, 7), 16);
      root.style.setProperty('--ed-primary-glow', 'rgba(' + pr + ', ' + pg + ', ' + pb + ', 0.38)');
      root.style.setProperty('--ed-primary-ring', 'rgba(' + pr + ', ' + pg + ', ' + pb + ', 0.18)');
    }
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var opts = Object.assign({ credentials: fetchCreds }, options || {});
    if (typeof AbortController !== 'undefined') {
      var controller = new AbortController();
      opts.signal = controller.signal;
      var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 12000);
      return fetch(url, opts).finally(function () { clearTimeout(timer); });
    }
    return fetch(url, opts);
  }

  function fetchPublicSettings() {
    return fetchWithTimeout(apiBase + '/api/settings/public', {}, 8000)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (isDestroyed) return;
        if (data && typeof data === 'object' && data.siteName) {
          state.siteSettings = data;
          writeCachedSiteSettings(data);
          if (!explicitTitleAttr && data.siteName) {
            brandTitle = data.siteName + ' Support';
          }
          applyBrandingVars();
          renderHeaderSlot();
        }
      })
      .catch(function () {});
  }

  function applyBootstrapCategories(data) {
    if (!Array.isArray(data) || data.length === 0) return;
    categoriesLoaded = true;
    state.categories = data;
    if (!state.formDraft.categoryId) {
      state.formDraft.categoryId = data[0].id;
    }
    var sel = bodySlot.querySelector('.ed-select');
    if (sel && !state.room) {
      sel.innerHTML = '';
      data.forEach(function (c) {
        var opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.name;
        sel.appendChild(opt);
      });
      sel.value = state.formDraft.categoryId || data[0].id;
    }
  }

  function applyBootstrapFaqs(data) {
    if (!Array.isArray(data)) return;
    faqsLoaded = true;
    state.faqs = data;
    if (!state.submitting) {
      if (state.room) {
        renderFooterSlot();
        renderOverlaySlot();
      } else {
        renderStatusSlot();
        if (state.preChatTab === 'faq') {
          renderBodySlot(false);
        }
      }
    }
  }

  // Lazy-load categories & FAQs in ONE unified /api/widget/bootstrap request when visitor opens the chat panel
  var bootstrapLoading = false;
  function ensurePanelDataLoaded() {
    if (categoriesLoaded && faqsLoaded) return;
    if (bootstrapLoading) return;
    bootstrapLoading = true;
    categoriesLoading = true;
    faqsLoading = true;
    fetchWithTimeout(apiBase + '/api/widget/bootstrap', {}, 8000)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (isDestroyed || !data || typeof data !== 'object') return;
        if (data.siteSettings && data.siteSettings.siteName) {
          state.siteSettings = data.siteSettings;
          writeCachedSiteSettings(data.siteSettings);
          if (!explicitTitleAttr) {
            brandTitle = data.siteSettings.siteName + ' Support';
          }
          applyBrandingVars();
          renderHeaderSlot();
        }
        if (Array.isArray(data.categories)) applyBootstrapCategories(data.categories);
        if (Array.isArray(data.faqs)) applyBootstrapFaqs(data.faqs);
      })
      .catch(function () {})
      .finally(function () {
        bootstrapLoading = false;
        categoriesLoading = false;
        faqsLoading = false;
      });
  }

  function persistSavedSession(sessionToken, roomStatus) {
    if (!sessionToken) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        sessionToken: sessionToken,
        roomStatus: roomStatus || 'queued'
      }));
    } catch (e) {}
  }

  function loadLocalFaqItems(roomId) {
    if (!roomId) return [];
    try {
      var raw = sessionStorage.getItem('zzchat_local_faq_' + roomId) || sessionStorage.getItem('edgedesk_local_faq_' + roomId);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveLocalFaqItems(roomId, items) {
    if (!roomId) return;
    try {
      sessionStorage.setItem('zzchat_local_faq_' + roomId, JSON.stringify(items));
    } catch (e) {}
  }

  function resolveSafeMediaUrl(url) {
    if (typeof url !== 'string') return null;
    var trimmed = url.trim();
    if (!trimmed || trimmed.indexOf('//') === 0 || trimmed.indexOf('..') !== -1) return null;
    if (/^\\/uploads\\/(?:(?:chat|line|branding)\\/)?[a-zA-Z0-9._-]+$/.test(trimmed)) {
      return originUrl + trimmed;
    }
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch (e) {}
    return null;
  }

  function isSafeMediaUrl(url) {
    return resolveSafeMediaUrl(url) !== null;
  }

  function clearWsHeartbeat() {
    if (pingInterval) { clearInterval(pingInterval); pingInterval = null; }
    if (pongTimeout) { clearTimeout(pongTimeout); pongTimeout = null; }
  }

  var pendingWsMsgAcks = {};
  function clearPendingWsAcks() {
    Object.keys(pendingWsMsgAcks).forEach(function (reqId) {
      clearTimeout(pendingWsMsgAcks[reqId].timer);
      delete pendingWsMsgAcks[reqId];
    });
  }

  function closeWsSafely() {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    clearWsHeartbeat();
    clearPendingWsAcks();
    var old = state.ws;
    state.ws = null;
    state.wsConnected = false;
    if (old) {
      try { old.close(); } catch (e) {}
    }
  }

  function connectWs() {
    if (isDestroyed || !state.room || !state.customer || !state.sessionToken) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearTimeout(state.reconnectTimer);
    clearWsHeartbeat();
    try {
      var ws = new WebSocket(wsOrigin + '/ws/widget?roomId=' + encodeURIComponent(state.room.id));
      state.ws = ws;
      ws.onopen = function () {
        if (isDestroyed || state.ws !== ws || !state.room || !state.customer) return;
        ws.send(JSON.stringify({
          type: 'customer:subscribe',
          roomId: state.room.id,
          customerId: state.customer.id,
          sessionToken: state.sessionToken
        }));
      };
      ws.onmessage = function (evt) {
        if (isDestroyed || state.ws !== ws) return;
        try {
          var data = JSON.parse(evt.data);
          handleWsEvent(data, ws);
        } catch (e) {}
      };
      ws.onclose = function (ev) {
        if (state.ws !== ws) return;
        clearWsHeartbeat();
        state.ws = null;
        state.wsConnected = false;
        if (!isDestroyed && state.room && state.room.status !== 'resolved' && state.sessionToken && ev.code !== 4001) {
          var delay = Math.min(20000, 1500 * Math.pow(2, Math.min(reconnectAttempt, 4)));
          reconnectAttempt += 1;
          state.reconnectTimer = setTimeout(connectWs, delay);
        }
      };
    } catch (e) {}
  }

  function upsertMessage(msg) {
    if (!msg || !msg.id) return false;
    for (var i = 0; i < state.messages.length; i++) {
      if (state.messages[i].id === msg.id) return false;
    }
    state.messages.push(msg);
    return true;
  }

  function handleWsEvent(event, ws) {
    if (event.type === 'pong') {
      if (pongTimeout) { clearTimeout(pongTimeout); pongTimeout = null; }
      return;
    }
    if (event.type === 'action:ack' && event.requestId && pendingWsMsgAcks[event.requestId]) {
      var ackPending = pendingWsMsgAcks[event.requestId];
      clearTimeout(ackPending.timer);
      delete pendingWsMsgAcks[event.requestId];
      if (!event.ok) {
        ackPending.onFail(event.error || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่');
      } else if (event.message) {
        if (upsertMessage(event.message)) renderBodySlot(true);
      }
      return;
    }
    if (event.type === 'init:customer') {
      state.wsConnected = true;
      reconnectAttempt = 0;
      clearWsHeartbeat();
      pingInterval = setInterval(function () {
        if (isDestroyed || state.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        try {
          ws.send('{"type":"ping"}');
          if (pongTimeout) clearTimeout(pongTimeout);
          pongTimeout = setTimeout(function () {
            if (state.ws === ws && !(typeof document !== 'undefined' && document.hidden)) {
              try { ws.close(4000, 'Heartbeat timeout'); } catch (e) {}
            }
          }, 15000);
        } catch (e) {}
      }, 50000);

      state.room = event.room;
      state.messages = Array.isArray(event.messages) ? event.messages : [];
      state.hasMoreMessages = !!event.hasMoreMessages;
      state.localFaqItems = loadLocalFaqItems(event.room && event.room.id);
      if (state.sessionToken && event.room && event.room.status) {
        persistSavedSession(state.sessionToken, event.room.status);
      }
      if (event.siteSettings) {
        state.siteSettings = event.siteSettings;
        writeCachedSiteSettings(event.siteSettings);
        if (!explicitTitleAttr && event.siteSettings.siteName) {
          brandTitle = event.siteSettings.siteName + ' Support';
        }
      }
      if (Array.isArray(event.faqs)) {
        faqsLoaded = true;
        state.faqs = event.faqs;
      }
      if (state.room && state.room.status === 'resolved') {
        closeWsSafely();
      }
      render(true);
    } else if (event.type === 'settings:updated') {
      if (event.siteSettings) {
        state.siteSettings = event.siteSettings;
        writeCachedSiteSettings(event.siteSettings);
        if (!explicitTitleAttr && event.siteSettings.siteName) {
          brandTitle = event.siteSettings.siteName + ' Support';
        }
        applyBrandingVars();
        renderHeaderSlot();
      }
    } else if (event.type === 'faqs:updated') {
      if (Array.isArray(event.faqs)) {
        state.faqs = event.faqs;
        renderOverlaySlot();
        renderFooterSlot();
      }
    } else if (event.type === 'queue:position') {
      if (state.room && event.roomId === state.room.id && state.room.status === 'queued') {
        state.room.queuePosition = event.queuePosition;
        renderHeaderSlot();
        renderStatusSlot();
      }
    } else if (event.type === 'room:updated') {
      if (state.room && event.room && event.room.id === state.room.id) {
        var prevStatus = state.room.status;
        state.room = event.room;
        if (event.room.status === 'resolved') {
          state.confirmEndOpen = false;
          closeWsSafely();
        }
        if (state.sessionToken && event.room.status) {
          persistSavedSession(state.sessionToken, event.room.status);
        }
        renderHeaderSlot();
        renderStatusSlot();
        if (prevStatus !== event.room.status) {
          renderOverlaySlot();
          renderFooterSlot();
        }
      }
    } else if (event.type === 'message:created') {
      if (state.customer && event.message && event.message.customerId === state.customer.id && !event.message.isInternal) {
        upsertMessage(event.message);
        var prevMsgRoomStatus = state.room ? state.room.status : null;
        if (event.room && state.room && state.room.id === event.room.id) {
          state.room = event.room;
          if (event.room.status === 'resolved') {
            state.confirmEndOpen = false;
            closeWsSafely();
          }
          if (state.sessionToken && event.room.status) {
            persistSavedSession(state.sessionToken, event.room.status);
          }
        }
        if (!state.open && event.message.senderType === 'admin') {
          state.unreadCount += 1;
          syncShellState();
        }
        renderHeaderSlot();
        renderStatusSlot();
        renderBodySlot(true);
        if (state.room && prevMsgRoomStatus !== state.room.status) {
          renderOverlaySlot();
          renderFooterSlot();
        }
      }
    } else if (event.type === 'room:handoff_notice') {
      if (state.room && event.roomId === state.room.id) {
        state.room = event.room;
        upsertMessage(event.systemMessage);
        renderHeaderSlot();
        renderStatusSlot();
        renderBodySlot(true);
      }
    } else if (event.type === 'error') {
      state.errorText = event.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ';
      if (event.code === 'AUTH_EXPIRED') {
        state.sessionToken = '';
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      }
      renderErrorSlot();
    }
  }

  function selectFaq(faq) {
    if (!state.room || !faq) return;
    var now = Date.now();
    var uid = Math.random().toString(36).slice(2, 7);
    var siteName = (state.siteSettings && state.siteSettings.siteName) ? state.siteSettings.siteName : 'ZZChat';
    var safeImgs = Array.isArray(faq.imageUrls) ? faq.imageUrls.filter(isSafeMediaUrl) : [];
    state.localFaqItems.push(
      {
        id: 'local_faq_q_' + now + '_' + uid,
        roomId: state.room.id,
        senderType: 'customer',
        senderName: 'คุณ',
        content: String(faq.question || ''),
        imageUrls: [],
        createdAt: now,
        isLocalFaq: true
      },
      {
        id: 'local_faq_a_' + (now + 1) + '_' + uid,
        roomId: state.room.id,
        senderType: 'admin',
        senderName: siteName + ' · ตอบกลับอัตโนมัติ',
        content: String(faq.answer || ''),
        imageUrls: safeImgs,
        createdAt: now + 1,
        isLocalFaq: true
      }
    );
    saveLocalFaqItems(state.room.id, state.localFaqItems);
    state.faqDrawerOpen = false;
    renderOverlaySlot();
    renderBodySlot(true);
    renderFooterSlot();
  }

  function scrollMessagesToBottom() {
    var msgList = bodySlot.querySelector('.ed-messages');
    if (msgList) {
      requestAnimationFrame(function () {
        msgList.scrollTop = msgList.scrollHeight;
      });
    }
  }

  function clearLocalChatRoom(noticeText) {
    closeWsSafely();
    state.room = null;
    state.customer = null;
    state.sessionToken = '';
    state.messages = [];
    state.localFaqItems = [];
    state.faqDrawerOpen = false;
    state.confirmEndOpen = false;
    state.endingChat = false;
    state.isReturning = false;
    state.chatDraft = '';
    state.errorText = '';
    state.preChatTab = 'form';
    state.leftNotice = noticeText || '';
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    ensurePanelDataLoaded();
    render(false);
  }

  function endAndLeaveChat() {
    if (!state.room) {
      clearLocalChatRoom('');
      return;
    }
    if (state.room.status === 'resolved') {
      clearLocalChatRoom('ออกจากห้องแชตเรียบร้อยแล้ว');
      return;
    }
    if (state.endingChat) return;
    state.endingChat = true;
    state.errorText = '';
    renderOverlaySlot();
    renderErrorSlot();

    var roomId = state.room.id;
    var headers = { 'Content-Type': 'application/json' };
    if (state.sessionToken) headers['X-Customer-Token'] = state.sessionToken;

    fetchWithTimeout(apiBase + '/api/widget/rooms/' + encodeURIComponent(roomId) + '/end', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ sessionToken: state.sessionToken })
    }, 10000)
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
      })
      .then(function (res) {
        if (isDestroyed) return;
        if (!res.ok) {
          state.endingChat = false;
          state.errorText = (res.data && res.data.error) || 'ไม่สามารถออกจากห้องแชตได้ กรุณาลองใหม่';
          renderOverlaySlot();
          renderErrorSlot();
          return;
        }
        clearLocalChatRoom('คุณออกจากห้องแชตและจบการสนทนาเรียบร้อยแล้ว');
      })
      .catch(function () {
        if (isDestroyed) return;
        state.endingChat = false;
        state.errorText = 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาลองใหม่';
        renderOverlaySlot();
        renderErrorSlot();
      });
  }

  function startSession(firstName, lastName, phone, categoryId, forceNewRoom, resumeToken, resumeOnly) {
    if (!resumeToken) {
      state.leftNotice = '';
      state.preChatTab = 'form';
      state.formDraft = {
        firstName: firstName || '',
        lastName: lastName || '',
        phone: phone || '',
        categoryId: categoryId || 'cat_general'
      };
    }
    state.submitting = true;
    state.errorText = '';
    if (!resumeToken) render(false);

    var tokenToSend = resumeToken || (forceNewRoom ? state.sessionToken : '');
    var headers = { 'Content-Type': 'application/json' };
    if (tokenToSend) headers['X-Customer-Token'] = tokenToSend;

    var reqBody = {
      categoryId: categoryId || state.formDraft.categoryId || 'cat_general',
      forceNewRoom: !!forceNewRoom
    };
    if (resumeOnly) reqBody.resumeOnly = true;
    if (tokenToSend) reqBody.sessionToken = tokenToSend;
    if (!resumeToken) {
      reqBody.firstName = firstName;
      reqBody.lastName = lastName;
      reqBody.phone = phone;
    }

    fetchWithTimeout(apiBase + '/api/widget/session', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(reqBody)
    }, 12000)
      .then(function (r) {
        return r.text().then(function (text) {
          var parsed = null;
          try { parsed = text ? JSON.parse(text) : null; } catch (e) {}
          if (!r.ok) {
            throw new Error((parsed && parsed.error) || ('ไม่สามารถเริ่มแชตได้ (รหัส ' + r.status + ')'));
          }
          if (parsed && parsed.hasActiveRoom === false) {
            return parsed;
          }
          if (!parsed || !parsed.room || !parsed.customer) {
            throw new Error('ข้อมูลห้องแชตจากเซิร์ฟเวอร์ไม่สมบูรณ์ กรุณาลองใหม่');
          }
          return parsed;
        });
      })
      .then(function (data) {
        if (isDestroyed) return;
        state.submitting = false;
        // P0-1 Ghost Room Prevention: if auto-resume found no open queued/active room, stay idle & never open WS
        if (data && data.hasActiveRoom === false) {
          if (tokenToSend) {
            persistSavedSession(tokenToSend, 'resolved');
          } else {
            try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
          }
          return;
        }
        state.customer = data.customer;
        state.sessionToken = typeof data.sessionToken === 'string' ? data.sessionToken : (tokenToSend || '');
        state.isReturning = !!data.isReturning;
        state.room = data.room;
        state.messages = Array.isArray(data.messages) ? data.messages : [];
        state.hasMoreMessages = !!data.hasMoreMessages;
        state.localFaqItems = loadLocalFaqItems(data.room && data.room.id);
        state.faqDrawerOpen = false;
        if (state.sessionToken) {
          persistSavedSession(state.sessionToken, data.room && data.room.status ? data.room.status : 'queued');
        }
        closeWsSafely();
        if (!data.room || data.room.status !== 'resolved') {
          connectWs();
        }
        render(true);
      })
      .catch(function (err) {
        if (isDestroyed) return;
        state.submitting = false;
        if (resumeToken) {
          // Silent cleanup of expired/invalid saved session token
          try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
          return;
        }
        state.errorText = (err && err.name === 'AbortError')
          ? 'การเชื่อมต่อหมดเวลา กรุณากดเริ่มการสนทนาอีกครั้ง'
          : ((err && err.message) || 'เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่');
        render(false);
      });
  }

  function loadOlderCustomerMessages() {
    if (!state.room || !state.sessionToken || state.loadingOlderMessages || !state.hasMoreMessages) return;
    var oldestMsg = state.messages.length > 0 ? state.messages[0] : null;
    var oldestTs = oldestMsg ? oldestMsg.createdAt : 0;
    var oldestId = oldestMsg && oldestMsg.id ? oldestMsg.id : '';
    if (!oldestTs) return;
    state.loadingOlderMessages = true;
    var btn = bodySlot.querySelector('.ed-load-older-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'กำลังโหลด...';
    }
    var headers = {};
    if (state.sessionToken) headers['X-Customer-Token'] = state.sessionToken;
    fetchWithTimeout(
      apiBase + '/api/widget/rooms/' + encodeURIComponent(state.room.id) + '/messages?before=' + encodeURIComponent(String(oldestTs)) + (oldestId ? '&beforeId=' + encodeURIComponent(oldestId) : '') + '&limit=50',
      { method: 'GET', headers: headers },
      10000
    )
      .then(function (r) {
        if (!r.ok) throw new Error('โหลดข้อความก่อนหน้าไม่สำเร็จ');
        return r.json();
      })
      .then(function (data) {
        if (isDestroyed || !data || !Array.isArray(data.messages)) {
          throw new Error('ข้อมูลไม่ถูกต้อง');
        }
        var seen = {};
        state.messages.forEach(function (m) { if (m && m.id) seen[m.id] = true; });
        var prepended = data.messages.filter(function (m) { return m && m.id && !seen[m.id]; });
        state.messages = prepended.concat(state.messages);
        state.hasMoreMessages = !!data.hasMoreMessages;
        state.loadingOlderMessages = false;
        // Force full redraw when prepending older messages while preserving scroll anchor
        var existingList = bodySlot.querySelector('.ed-messages');
        if (existingList) existingList.removeAttribute('data-room-id');
        state._preserveScrollOnPrepend = true;
        renderBodySlot(false);
        state._preserveScrollOnPrepend = false;
      })
      .catch(function () {
        if (isDestroyed) return;
        var b = bodySlot.querySelector('.ed-load-older-btn');
        if (b) {
          b.disabled = false;
          b.textContent = 'โหลดข้อความก่อนหน้า';
        }
        state.errorText = 'ไม่สามารถโหลดข้อความก่อนหน้าได้ กรุณาลองใหม่';
        renderErrorSlot();
      })
      .finally(function () {
        state.loadingOlderMessages = false;
        state._preserveScrollOnPrepend = false;
      });
  }

  function sendTextMessage(text, imageUrl, attachment) {
    if (!state.room || !state.customer) return;
    var trimmed = (text || '').trim();
    if (!trimmed && !imageUrl && !attachment) return;
    state.errorText = '';
    renderErrorSlot();
    var clientId = 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    var payload = {
      senderType: 'customer',
      senderId: state.customer.id,
      senderName: state.customer.fullName,
      content: trimmed,
      imageUrl: imageUrl || null,
      attachmentUrl: attachment ? attachment.attachmentUrl : null,
      attachmentName: attachment ? attachment.attachmentName : null,
      attachmentMime: attachment ? attachment.attachmentMime : null,
      attachmentSize: attachment ? attachment.attachmentSize : null,
      clientMessageId: clientId,
      sessionToken: state.sessionToken
    };
    var sendViaRest = function () {
      var headers = { 'Content-Type': 'application/json' };
      if (state.sessionToken) headers['X-Customer-Token'] = state.sessionToken;
      fetchWithTimeout(apiBase + '/api/widget/rooms/' + encodeURIComponent(state.room.id) + '/messages', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(payload)
      }, 12000)
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
        })
        .then(function (res) {
          if (isDestroyed) return;
          if (!res.ok) {
            if (trimmed && !state.chatDraft) {
              state.chatDraft = trimmed;
              var ta = footerSlot.querySelector('.ed-textarea');
              if (ta && !ta.value) {
                ta.value = trimmed;
                ta.style.height = 'auto';
                ta.style.height = Math.min(112, ta.scrollHeight) + 'px';
              }
            }
            state.errorText = (res.data && res.data.error) || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่';
            renderErrorSlot();
            return;
          }
          if (res.data && res.data.message) {
            upsertMessage(res.data.message);
            renderBodySlot(true);
          }
        })
        .catch(function () {
          if (isDestroyed) return;
          if (trimmed && !state.chatDraft) {
            state.chatDraft = trimmed;
            var ta = footerSlot.querySelector('.ed-textarea');
            if (ta && !ta.value) {
              ta.value = trimmed;
              ta.style.height = 'auto';
              ta.style.height = Math.min(112, ta.scrollHeight) + 'px';
            }
          }
          state.errorText = 'ไม่สามารถส่งข้อความได้ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต';
          renderErrorSlot();
        });
    };

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      var reqId = 'wreq_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      pendingWsMsgAcks[reqId] = {
        timer: setTimeout(function () {
          delete pendingWsMsgAcks[reqId];
          sendViaRest();
        }, 5000),
        onFail: function (errMsg) {
          if (trimmed && !state.chatDraft) {
            state.chatDraft = trimmed;
            var ta = footerSlot.querySelector('.ed-textarea');
            if (ta && !ta.value) ta.value = trimmed;
          }
          state.errorText = errMsg || 'ส่งข้อความไม่สำเร็จ กรุณาลองใหม่';
          renderErrorSlot();
        }
      };
      try {
        state.ws.send(JSON.stringify(Object.assign({
          type: 'message:send',
          roomId: state.room.id,
          customerId: state.customer.id,
          requestId: reqId
        }, payload)));
      } catch (e) {
        clearTimeout(pendingWsMsgAcks[reqId].timer);
        delete pendingWsMsgAcks[reqId];
        sendViaRest();
      }
    } else {
      sendViaRest();
    }
  }

  function uploadFile(file) {
    if (!file || !state.sessionToken) return;
    var allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowedTypes.indexOf((file.type || '').toLowerCase()) === -1) {
      state.errorText = 'อนุญาตเฉพาะไฟล์รูปภาพ JPG, PNG, WebP หรือ GIF เท่านั้น';
      renderErrorSlot();
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      state.errorText = 'ขนาดรูปภาพเกินกำหนด (สูงสุด 5MB)';
      renderErrorSlot();
      return;
    }
    state.uploading = true;
    state.errorText = '';
    renderErrorSlot();
    renderFooterSlot();
    var fd = new FormData();
    fd.append('file', file);
    fd.append('customerToken', state.sessionToken);
    fetchWithTimeout(apiBase + '/api/uploads', {
      method: 'POST',
      headers: { 'X-Customer-Token': state.sessionToken },
      body: fd
    }, 25000)
      .then(function (r) {
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            throw new Error((d && d.error) || 'อัปโหลดรูปภาพไม่สำเร็จ');
          });
        }
        return r.json();
      })
      .then(function (data) {
        if (isDestroyed) return;
        state.uploading = false;
        renderFooterSlot();
        if (data && data.url) {
          sendTextMessage('', data.url, null);
        }
      })
      .catch(function (err) {
        if (isDestroyed) return;
        state.uploading = false;
        state.errorText = (err && err.message) || 'อัปโหลดรูปภาพไม่สำเร็จ';
        renderErrorSlot();
        renderFooterSlot();
      });
  }

  function syncShellState() {
    root.setAttribute('data-theme', state.theme);
    applyBrandingVars();
    var isVisible = isMounted || state.open;
    panelEl.classList.toggle('open', isVisible);
    panelEl.inert = !isVisible;
    launcherEl.innerHTML = '';
    launcherEl.setAttribute('aria-expanded', isVisible ? 'true' : 'false');
    launcherEl.setAttribute('aria-label', isVisible ? 'พับหน้าต่างแชตซัพพอร์ต' : 'เปิดแชตซัพพอร์ต');
    launcherEl.appendChild(
      isVisible
        ? svgEl(['M18 6 6 18', 'M6 6l12 12'], 22)
        : svgEl('M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z', 22)
    );
    if (!isVisible && state.unreadCount > 0) {
      var badge = document.createElement('span');
      badge.className = 'ed-badge';
      badge.textContent = String(state.unreadCount);
      launcherEl.appendChild(badge);
    }
  }

  function renderHeaderSlot() {
    headerSlot.innerHTML = '';
    var header = document.createElement('div');
    header.className = 'ed-header';

    var brandWrap = document.createElement('div');
    brandWrap.className = 'ed-header-brand';

    var safeLogoUrl = state.siteSettings ? resolveSafeMediaUrl(state.siteSettings.logoUrl) : null;
    if (safeLogoUrl) {
      var logoImg = document.createElement('img');
      logoImg.className = 'ed-header-logo';
      logoImg.src = safeLogoUrl;
      logoImg.alt = state.siteSettings.siteName || 'Logo';
      brandWrap.appendChild(logoImg);
    }

    var info = document.createElement('div');
    info.className = 'ed-header-info';
    var titleEl = document.createElement('div');
    titleEl.className = 'ed-header-title';
    titleEl.textContent = explicitTitleAttr || ((state.siteSettings && state.siteSettings.siteName) ? (state.siteSettings.siteName + ' Support') : brandTitle);
    var subEl = document.createElement('div');
    subEl.className = 'ed-header-sub';
    if (!state.room) {
      subEl.textContent = 'ทีมซัพพอร์ตพร้อมดูแลแบบ Real-time';
    } else if (state.room.status === 'queued') {
      subEl.textContent = 'กำลังรอเจ้าหน้าที่รับแชต · คิวที่ #' + (state.room.queuePosition || 1);
    } else if (state.room.status === 'active') {
      var adminAlias = state.room.assignedAdmin ? (state.room.assignedAdmin.displayName || state.room.assignedAdmin.name) : null;
      subEl.textContent = adminAlias ? ('ดูแลโดย ' + adminAlias) : 'กำลังสนทนากับเจ้าหน้าที่';
    } else {
      subEl.textContent = 'การสนทนาสิ้นสุดแล้ว';
    }
    info.appendChild(titleEl);
    info.appendChild(subEl);
    brandWrap.appendChild(info);

    var actions = document.createElement('div');
    actions.className = 'ed-header-actions';

    if (state.room) {
      var exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.className = 'ed-exit-btn';
      exitBtn.title = state.room.status === 'resolved' ? 'ออกจากห้องแชต' : 'จบการสนทนา / ออกจากห้องแชต';
      exitBtn.setAttribute('aria-label', exitBtn.title);
      exitBtn.appendChild(svgEl(['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'], 14));
      var exitTxt = document.createElement('span');
      exitTxt.textContent = 'ออก';
      exitBtn.appendChild(exitTxt);
      exitBtn.onclick = function () {
        if (state.room && state.room.status !== 'resolved') {
          state.confirmEndOpen = !state.confirmEndOpen;
          state.faqDrawerOpen = false;
          renderOverlaySlot();
          renderFooterSlot();
          return;
        }
        clearLocalChatRoom('ออกจากห้องแชตเรียบร้อยแล้ว');
      };
      actions.appendChild(exitBtn);
    }

    var themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'ed-icon-btn';
    themeBtn.title = state.theme === 'dark' ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.appendChild(
      state.theme === 'dark'
        ? svgEl(['M12 3v1', 'M12 20v1', 'M4.93 4.93l.7.7', 'M18.36 18.36l.7.7', 'M3 12h1', 'M20 12h1', 'M4.93 19.07l.7-.7', 'M18.36 5.64l.7-.7', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'], 15)
        : svgEl('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z', 15)
    );
    themeBtn.onclick = function () {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      syncShellState();
      renderHeaderSlot();
    };
    actions.appendChild(themeBtn);

    if (!isMounted) {
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ed-icon-btn';
      closeBtn.title = 'พับหน้าต่างแชต';
      closeBtn.setAttribute('aria-label', 'พับหน้าต่างแชต');
      closeBtn.appendChild(svgEl(['M18 6 6 18', 'M6 6l12 12'], 16));
      closeBtn.onclick = function () {
        state.open = false;
        syncShellState();
      };
      actions.appendChild(closeBtn);
    }

    header.appendChild(brandWrap);
    header.appendChild(actions);
    headerSlot.appendChild(header);
  }

  function renderStatusSlot() {
    statusSlot.innerHTML = '';
    var activeFaqs = (state.faqs || []).filter(function (f) { return f && f.isActive !== false; });
    if (!state.room) {
      if (!isWithinBusinessHoursNow()) {
        var awayPre = document.createElement('div');
        awayPre.className = 'ed-away-banner';
        awayPre.textContent = 'ขณะนี้อยู่นอกเวลาทำการ คุณสามารถฝากข้อความและเบอร์ติดต่อกลับไว้ได้ทันที';
        statusSlot.appendChild(awayPre);
      }
      if (activeFaqs.length > 0) {
        var preTabs = document.createElement('div');
        preTabs.className = 'ed-pre-tabs';
        preTabs.setAttribute('role', 'tablist');
        preTabs.setAttribute('aria-label', 'เลือกรูปแบบการช่วยเหลือ');

        var formTab = document.createElement('button');
        formTab.type = 'button';
        formTab.className = 'ed-pre-tab' + (state.preChatTab !== 'faq' ? ' active' : '');
        formTab.setAttribute('role', 'tab');
        formTab.setAttribute('aria-selected', state.preChatTab !== 'faq' ? 'true' : 'false');
        formTab.textContent = 'เริ่มแชตกับเจ้าหน้าที่';
        formTab.onclick = function () {
          if (state.preChatTab === 'form') return;
          state.preChatTab = 'form';
          renderStatusSlot();
          renderBodySlot(false);
        };

        var faqTab = document.createElement('button');
        faqTab.type = 'button';
        faqTab.className = 'ed-pre-tab' + (state.preChatTab === 'faq' ? ' active' : '');
        faqTab.setAttribute('role', 'tab');
        faqTab.setAttribute('aria-selected', state.preChatTab === 'faq' ? 'true' : 'false');
        faqTab.appendChild(svgEl(['M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'], 13));
        var faqTabTxt = document.createElement('span');
        faqTabTxt.textContent = 'คำถามที่พบบ่อย (' + activeFaqs.length + ')';
        faqTab.appendChild(faqTabTxt);
        faqTab.onclick = function () {
          if (state.preChatTab === 'faq') return;
          state.preChatTab = 'faq';
          renderStatusSlot();
          renderBodySlot(false);
        };

        preTabs.appendChild(formTab);
        preTabs.appendChild(faqTab);
        statusSlot.appendChild(preTabs);
      }
      return;
    }

    var statusBar = document.createElement('div');
    statusBar.className = 'ed-status-bar';
    var leftStatus = document.createElement('span');
    var catName = (state.room.category && state.room.category.name) ? state.room.category.name : 'ทั่วไป';
    if (state.isReturning) {
      leftStatus.textContent = state.customer.fullName + ' · ' + catName + ' · เชื่อมประวัติเดิมแล้ว';
    } else {
      leftStatus.textContent = state.customer.fullName + ' · ' + catName;
    }
    statusBar.appendChild(leftStatus);

    if (state.room.status === 'queued') {
      var qSpan = document.createElement('span');
      qSpan.className = 'ed-status-strong ed-mono';
      qSpan.textContent = 'คิว #' + (state.room.queuePosition || 1);
      statusBar.appendChild(qSpan);
    }
    statusSlot.appendChild(statusBar);

    if (!isWithinBusinessHoursNow()) {
      var awayBar = document.createElement('div');
      awayBar.className = 'ed-away-banner';
      awayBar.textContent = 'อยู่นอกเวลาทำการ · ฝากข้อความไว้ได้ทันที ทีมงานจะรีบติดต่อกลับ';
      statusSlot.appendChild(awayBar);
    }
  }

  function renderErrorSlot() {
    errorSlot.innerHTML = '';
    if (!state.room || !state.errorText) return;
    var chatErr = document.createElement('div');
    chatErr.className = 'ed-error';
    chatErr.style.margin = '6px 12px 0';
    chatErr.style.display = 'flex';
    chatErr.style.alignItems = 'center';
    chatErr.style.justifyContent = 'space-between';
    chatErr.style.gap = '8px';
    var chatErrTxt = document.createElement('span');
    chatErrTxt.textContent = state.errorText;
    var chatErrClose = document.createElement('button');
    chatErrClose.type = 'button';
    chatErrClose.textContent = '×';
    chatErrClose.setAttribute('aria-label', 'ปิดข้อความแจ้งเตือน');
    chatErrClose.style.border = 'none';
    chatErrClose.style.background = 'transparent';
    chatErrClose.style.color = 'inherit';
    chatErrClose.style.fontSize = '15px';
    chatErrClose.style.cursor = 'pointer';
    chatErrClose.onclick = function () {
      state.errorText = '';
      renderErrorSlot();
    };
    chatErr.appendChild(chatErrTxt);
    chatErr.appendChild(chatErrClose);
    errorSlot.appendChild(chatErr);
  }

  function renderOverlaySlot() {
    overlaySlot.innerHTML = '';
    if (state.room && state.confirmEndOpen && state.room.status !== 'resolved') {
      var confirmBar = document.createElement('div');
      confirmBar.className = 'ed-confirm-bar';
      confirmBar.setAttribute('role', 'alertdialog');
      confirmBar.setAttribute('aria-label', 'ยืนยันการจบการสนทนา');

      var cTitle = document.createElement('div');
      cTitle.className = 'ed-confirm-title';
      cTitle.textContent = 'ต้องการจบการสนทนาและออกจากห้องแชตหรือไม่?';
      var cDesc = document.createElement('div');
      cDesc.className = 'ed-confirm-desc';
      cDesc.textContent = 'ระบบจะปิดห้องแชตและแจ้งเจ้าหน้าที่ว่าคุณจบการสนทนาแล้ว คุณสามารถเปิดแชตใหม่ได้ทุกเมื่อ';

      var cActions = document.createElement('div');
      cActions.className = 'ed-confirm-actions';
      var cCancel = document.createElement('button');
      cCancel.type = 'button';
      cCancel.className = 'ed-confirm-cancel';
      cCancel.disabled = state.endingChat;
      cCancel.textContent = 'ยกเลิก';
      cCancel.onclick = function () {
        state.confirmEndOpen = false;
        renderOverlaySlot();
      };
      var cOk = document.createElement('button');
      cOk.type = 'button';
      cOk.className = 'ed-confirm-ok';
      cOk.disabled = state.endingChat;
      cOk.textContent = state.endingChat ? 'กำลังออก...' : 'ยืนยันออกจากห้องแชต';
      cOk.onclick = function () { endAndLeaveChat(); };
      cActions.appendChild(cCancel);
      cActions.appendChild(cOk);

      confirmBar.appendChild(cTitle);
      confirmBar.appendChild(cDesc);
      confirmBar.appendChild(cActions);
      overlaySlot.appendChild(confirmBar);
      return;
    }

    var activeFaqs = (state.faqs || []).filter(function (f) { return f && f.isActive !== false; });
    if (!state.room || !state.faqDrawerOpen || activeFaqs.length === 0) return;

    var drawer = document.createElement('div');
    drawer.className = 'ed-faq-drawer';
    var dHead = document.createElement('div');
    dHead.className = 'ed-faq-drawer-head';
    var dTitle = document.createElement('span');
    dTitle.textContent = 'คำถามที่พบบ่อย (เลือกเพื่อรับคำตอบทันที)';
    var dClose = document.createElement('button');
    dClose.type = 'button';
    dClose.className = 'ed-icon-btn';
    dClose.title = 'ปิด';
    dClose.setAttribute('aria-label', 'ปิดเมนูคำถามที่พบบ่อย');
    dClose.appendChild(svgEl(['M18 6 6 18', 'M6 6l12 12'], 14));
    dClose.onclick = function () {
      state.faqDrawerOpen = false;
      renderOverlaySlot();
      renderFooterSlot();
    };
    dHead.appendChild(dTitle);
    dHead.appendChild(dClose);
    drawer.appendChild(dHead);

    activeFaqs.forEach(function (faq) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ed-faq-item';
      var label = document.createElement('span');
      label.textContent = faq.question;
      var arrow = svgEl('M9 18l6-6-6-6', 14);
      arrow.style.color = 'var(--ed-primary)';
      arrow.style.flexShrink = '0';
      btn.appendChild(label);
      btn.appendChild(arrow);
      btn.onclick = function () { selectFaq(faq); };
      drawer.appendChild(btn);
    });
    overlaySlot.appendChild(drawer);
  }

  function renderLightboxSlot() {
    lightboxSlot.innerHTML = '';
    if (!state.lightboxUrl) return;
    var lb = document.createElement('div');
    lb.className = 'ed-lightbox';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.setAttribute('aria-label', 'ภาพขยาย');
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ed-lightbox-close';
    closeBtn.setAttribute('aria-label', 'ปิดภาพขยาย');
    closeBtn.textContent = '×';
    closeBtn.onclick = function (e) {
      e.stopPropagation();
      state.lightboxUrl = null;
      renderLightboxSlot();
    };
    var lbImg = document.createElement('img');
    lbImg.src = state.lightboxUrl;
    lbImg.alt = 'ภาพขยาย';
    lbImg.onclick = function (e) { e.stopPropagation(); };
    lb.appendChild(closeBtn);
    lb.appendChild(lbImg);
    lb.onclick = function () {
      state.lightboxUrl = null;
      renderLightboxSlot();
    };
    lightboxSlot.appendChild(lb);
  }

  function renderBodySlot(scrollToBottom) {
    var prevMsgList = bodySlot.querySelector('.ed-messages');
    var prevScrollTop = prevMsgList ? prevMsgList.scrollTop : null;
    var prevScrollHeight = prevMsgList ? prevMsgList.scrollHeight : null;

    if (!state.room) {
      bodySlot.innerHTML = '';
      var preActiveFaqs = (state.faqs || []).filter(function (f) { return f && f.isActive !== false; });
      if (state.preChatTab === 'faq' && preActiveFaqs.length > 0) {
        var faqWrap = document.createElement('div');
        faqWrap.className = 'ed-pre-faq-wrap';

        var fIntro = document.createElement('div');
        fIntro.className = 'ed-pre-faq-intro';
        fIntro.textContent = 'เลือกหัวข้อด้านล่างเพื่อดูคำตอบและรูปภาพประกอบได้ทันที โดยยังไม่ต้องเปิดห้องแชต';
        faqWrap.appendChild(fIntro);

        preActiveFaqs.forEach(function (faq) {
          var isOpen = state.expandedFaqId === faq.id;
          var card = document.createElement('div');
          card.className = 'ed-pre-faq-card';

          var qBtn = document.createElement('button');
          qBtn.type = 'button';
          qBtn.className = 'ed-pre-faq-q';
          qBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
          var qTxt = document.createElement('span');
          qTxt.textContent = faq.question;
          var chev = svgEl(isOpen ? 'M18 15l-6-6-6 6' : 'M6 9l6 6 6-6', 15);
          chev.style.color = 'var(--ed-primary)';
          chev.style.flexShrink = '0';
          qBtn.appendChild(qTxt);
          qBtn.appendChild(chev);
          qBtn.onclick = function () {
            state.expandedFaqId = isOpen ? null : faq.id;
            renderBodySlot(false);
          };
          card.appendChild(qBtn);

          if (isOpen) {
            var aBox = document.createElement('div');
            aBox.className = 'ed-pre-faq-a';
            if (faq.answer) {
              var aTxt = document.createElement('div');
              aTxt.textContent = String(faq.answer);
              aBox.appendChild(aTxt);
            }
            var rawImgs = Array.isArray(faq.imageUrls) ? faq.imageUrls : (faq.imageUrl ? [faq.imageUrl] : []);
            var safeImgs = [];
            rawImgs.forEach(function (u) {
              var safe = resolveSafeMediaUrl(u);
              if (safe) safeImgs.push(safe);
            });
            if (safeImgs.length > 0) {
              var imgWrap = document.createElement('div');
              imgWrap.className = 'ed-pre-faq-imgs';
              safeImgs.forEach(function (safeU) {
                var fImg = document.createElement('img');
                fImg.className = 'ed-img';
                fImg.src = safeU;
                fImg.alt = faq.question || 'รูปภาพคำตอบ FAQ';
                fImg.loading = 'lazy';
                fImg.onclick = function () {
                  state.lightboxUrl = safeU;
                  renderLightboxSlot();
                };
                imgWrap.appendChild(fImg);
              });
              aBox.appendChild(imgWrap);
            }
            card.appendChild(aBox);
          }

          faqWrap.appendChild(card);
        });

        var cta = document.createElement('div');
        cta.className = 'ed-pre-faq-cta';
        var ctaTxt = document.createElement('div');
        ctaTxt.className = 'ed-pre-faq-cta-txt';
        ctaTxt.textContent = 'ยังไม่พบคำตอบที่ต้องการใช่ไหม?';
        var ctaBtn = document.createElement('button');
        ctaBtn.type = 'button';
        ctaBtn.className = 'ed-submit';
        ctaBtn.textContent = 'กรอกข้อมูลเพื่อแชตกับเจ้าหน้าที่';
        ctaBtn.onclick = function () {
          state.preChatTab = 'form';
          renderStatusSlot();
          renderBodySlot(false);
        };
        cta.appendChild(ctaTxt);
        cta.appendChild(ctaBtn);
        faqWrap.appendChild(cta);

        bodySlot.appendChild(faqWrap);
        return;
      }

      // Pre-chat Form
      var form = document.createElement('form');
      form.className = 'ed-form-wrap';

      if (state.leftNotice) {
        var noticeBox = document.createElement('div');
        noticeBox.className = 'ed-left-notice';
        var noticeTxt = document.createElement('span');
        noticeTxt.textContent = state.leftNotice;
        var noticeClose = document.createElement('button');
        noticeClose.type = 'button';
        noticeClose.textContent = '×';
        noticeClose.setAttribute('aria-label', 'ปิดข้อความแจ้งเตือน');
        noticeClose.style.border = 'none';
        noticeClose.style.background = 'transparent';
        noticeClose.style.color = 'inherit';
        noticeClose.style.fontSize = '15px';
        noticeClose.style.cursor = 'pointer';
        noticeClose.onclick = function () {
          state.leftNotice = '';
          renderBodySlot(false);
        };
        noticeBox.appendChild(noticeTxt);
        noticeBox.appendChild(noticeClose);
        form.appendChild(noticeBox);
      }

      var intro = document.createElement('p');
      intro.className = 'ed-form-intro';
      intro.textContent = 'กรอกข้อมูลด้านล่างเพื่อเริ่มแชตกับเจ้าหน้าที่ ทีมงานพร้อมช่วยเหลือทันที';
      form.appendChild(intro);

      if (state.errorText) {
        var errBox = document.createElement('div');
        errBox.className = 'ed-error';
        errBox.textContent = state.errorText;
        form.appendChild(errBox);
      }

      var nameRow = document.createElement('div');
      nameRow.className = 'ed-row-2';

      var fnField = document.createElement('div');
      fnField.className = 'ed-field';
      var fnLabel = document.createElement('label');
      fnLabel.className = 'ed-label';
      fnLabel.setAttribute('for', 'ed-fn');
      fnLabel.textContent = 'ชื่อ *';
      var fnInput = document.createElement('input');
      fnInput.id = 'ed-fn';
      fnInput.className = 'ed-input';
      fnInput.required = true;
      fnInput.placeholder = 'กรอกชื่อ';
      fnInput.value = state.formDraft.firstName || '';
      fnInput.oninput = function () { state.formDraft.firstName = fnInput.value; };
      fnField.appendChild(fnLabel);
      fnField.appendChild(fnInput);

      var lnField = document.createElement('div');
      lnField.className = 'ed-field';
      var lnLabel = document.createElement('label');
      lnLabel.className = 'ed-label';
      lnLabel.setAttribute('for', 'ed-ln');
      lnLabel.textContent = 'นามสกุล *';
      var lnInput = document.createElement('input');
      lnInput.id = 'ed-ln';
      lnInput.className = 'ed-input';
      lnInput.required = true;
      lnInput.placeholder = 'กรอกนามสกุล';
      lnInput.value = state.formDraft.lastName || '';
      lnInput.oninput = function () { state.formDraft.lastName = lnInput.value; };
      lnField.appendChild(lnLabel);
      lnField.appendChild(lnInput);

      nameRow.appendChild(fnField);
      nameRow.appendChild(lnField);
      form.appendChild(nameRow);

      var phoneField = document.createElement('div');
      phoneField.className = 'ed-field';
      var phoneLabel = document.createElement('label');
      phoneLabel.className = 'ed-label';
      phoneLabel.setAttribute('for', 'ed-phone');
      phoneLabel.textContent = 'เบอร์โทรศัพท์ *';
      var phoneInput = document.createElement('input');
      phoneInput.id = 'ed-phone';
      phoneInput.className = 'ed-input';
      phoneInput.type = 'tel';
      phoneInput.required = true;
      phoneInput.placeholder = 'กรอกเบอร์โทรศัพท์ติดต่อกลับ';
      phoneInput.value = state.formDraft.phone || '';
      phoneInput.oninput = function () { state.formDraft.phone = phoneInput.value; };
      phoneField.appendChild(phoneLabel);
      phoneField.appendChild(phoneInput);
      form.appendChild(phoneField);

      var catField = document.createElement('div');
      catField.className = 'ed-field';
      var catLabel = document.createElement('label');
      catLabel.className = 'ed-label';
      catLabel.setAttribute('for', 'ed-cat');
      catLabel.textContent = 'หมวดหมู่ที่ต้องการติดต่อ *';
      var catSelect = document.createElement('select');
      catSelect.id = 'ed-cat';
      catSelect.className = 'ed-select';
      var catOptions = state.categories.length ? state.categories : [{ id: 'cat_general', name: 'สอบถามทั่วไป' }];
      catOptions.forEach(function (c) {
        var opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.name;
        catSelect.appendChild(opt);
      });
      if (state.formDraft.categoryId && catOptions.some(function (c) { return c.id === state.formDraft.categoryId; })) {
        catSelect.value = state.formDraft.categoryId;
      }
      catSelect.onchange = function () { state.formDraft.categoryId = catSelect.value; };
      catField.appendChild(catLabel);
      catField.appendChild(catSelect);
      form.appendChild(catField);

      var submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'ed-submit';
      submitBtn.disabled = state.submitting;
      submitBtn.textContent = state.submitting ? 'กำลังเชื่อมต่อห้องแชต...' : 'เริ่มการสนทนา';
      form.appendChild(submitBtn);

      if (isDemoMode) {
        var hint = document.createElement('div');
        hint.className = 'ed-hint';
        hint.textContent = 'โหมดทดสอบ: กรอกข้อมูลจำลองเพื่อเริ่มแชต ระบบจะจดจำเซสชันในเบราว์เซอร์นี้อัตโนมัติ';
        form.appendChild(hint);
      }

      form.onsubmit = function (e) {
        e.preventDefault();
        if (state.submitting) return;
        if (!fnInput.value.trim() || !lnInput.value.trim() || !phoneInput.value.trim()) {
          state.errorText = 'กรุณากรอกชื่อ นามสกุล และเบอร์โทรศัพท์ให้ครบถ้วน';
          renderBodySlot(false);
          return;
        }
        startSession(fnInput.value.trim(), lnInput.value.trim(), phoneInput.value.trim(), catSelect.value, false);
      };

      bodySlot.appendChild(form);
      return;
    }

    var catName = (state.room.category && state.room.category.name) ? state.room.category.name : 'ทั่วไป';
    var activeFaqs = (state.faqs || []).filter(function (f) { return f && f.isActive !== false; });

    function buildFaqCardNode() {
      if (!activeFaqs.length) return null;
      var card = document.createElement('div');
      card.className = 'ed-faq-card';
      var head = document.createElement('div');
      head.className = 'ed-faq-head';
      var headLeft = document.createElement('span');
      headLeft.className = 'ed-faq-head-left';
      var qIcon = svgEl(['M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'], 14);
      qIcon.style.color = 'var(--ed-primary)';
      headLeft.appendChild(qIcon);
      var headTitle = document.createElement('span');
      headTitle.textContent = 'คำถามที่พบบ่อย';
      headLeft.appendChild(headTitle);
      var headSub = document.createElement('span');
      headSub.className = 'ed-faq-sub';
      headSub.textContent = 'กดดูคำตอบอัตโนมัติได้หลายข้อ';
      head.appendChild(headLeft);
      head.appendChild(headSub);
      card.appendChild(head);

      activeFaqs.forEach(function (faq) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ed-faq-item';
        var label = document.createElement('span');
        label.textContent = faq.question;
        var arrow = svgEl('M9 18l6-6-6-6', 14);
        arrow.style.color = 'var(--ed-primary)';
        arrow.style.flexShrink = '0';
        btn.appendChild(label);
        btn.appendChild(arrow);
        btn.onclick = function () { selectFaq(faq); };
        card.appendChild(btn);
      });
      return card;
    }

    var merged = [];
    (state.messages || []).forEach(function (m) { merged.push({ kind: 'server', id: 's:' + m.id, msg: m, ts: m.createdAt || 0 }); });
    (state.localFaqItems || []).forEach(function (item) { merged.push({ kind: 'local', id: 'l:' + item.id, item: item, ts: item.createdAt || 0 }); });
    merged.sort(function (a, b) { return a.ts - b.ts; });

    var lastWelcomeIdx = -1;
    var firstSystemIdx = -1;
    var firstRoomIdx = -1;
    merged.forEach(function (entry, idx) {
      if (entry.kind !== 'server' || !state.room || entry.msg.roomId !== state.room.id) return;
      if (firstRoomIdx === -1) firstRoomIdx = idx;
      if (typeof entry.msg.id === 'string' && entry.msg.id.indexOf('msg_welcome_') === 0) lastWelcomeIdx = idx;
      if (firstSystemIdx === -1 && entry.msg.senderType === 'system') firstSystemIdx = idx;
    });
    var faqAnchorIdx = lastWelcomeIdx !== -1 ? lastWelcomeIdx : (firstSystemIdx !== -1 ? firstSystemIdx : firstRoomIdx);

    function appendEntryToList(targetList, entry, idx, roomTracker) {
      var entryRoomId = entry.kind === 'server' ? entry.msg.roomId : entry.item.roomId;
      if (entryRoomId !== roomTracker.lastRoomId) {
        roomTracker.lastRoomId = entryRoomId;
        var divider = document.createElement('div');
        divider.className = 'ed-divider';
        var dCreated = entry.kind === 'server' ? (entry.msg.roomCreatedAt || entry.msg.createdAt) : (state.room.createdAt || entry.item.createdAt);
        var dCat = entry.kind === 'server' ? (entry.msg.roomCategoryName || 'สนทนา') : catName;
        var labelText = formatDate(dCreated) + ' · ' + dCat;
        if (entryRoomId !== state.room.id) {
          labelText = 'ประวัติเดิม · ' + labelText;
        }
        divider.textContent = labelText;
        targetList.appendChild(divider);
      }

      if (entry.kind === 'server') {
        var m = entry.msg;
        if (m.senderType === 'system') {
          var sys = document.createElement('div');
          sys.className = 'ed-sys-msg';
          sys.textContent = m.content;
          targetList.appendChild(sys);
        } else {
          var row = document.createElement('div');
          row.className = 'ed-msg-row ' + (m.senderType === 'customer' ? 'out' : 'in');

          var meta = document.createElement('div');
          meta.className = 'ed-msg-meta';
          meta.textContent = (m.senderType === 'customer' ? 'คุณ' : m.senderName) + ' · ' + formatTime(m.createdAt);
          row.appendChild(meta);

          if (m.content) {
            var bubble = document.createElement('div');
            bubble.className = 'ed-bubble';
            bubble.textContent = m.content;
            row.appendChild(bubble);
          }

          var resolvedImg = resolveSafeMediaUrl(m.imageUrl);
          if (resolvedImg) {
            var img = document.createElement('img');
            img.className = 'ed-img';
            img.src = resolvedImg;
            img.alt = 'รูปภาพที่แนบ';
            img.loading = 'lazy';
            img.onclick = function () {
              state.lightboxUrl = resolvedImg;
              renderLightboxSlot();
            };
            row.appendChild(img);
          }

          var attUrl = resolveSafeMediaUrl(m.attachmentUrl);
          if (attUrl) {
            var attMime = String(m.attachmentMime || '');
            if (attMime.indexOf('audio/') === 0) {
              var aud = document.createElement('audio');
              aud.className = 'ed-audio';
              aud.controls = true;
              aud.preload = 'metadata';
              aud.src = attUrl;
              row.appendChild(aud);
              var audDl = document.createElement('a');
              audDl.className = 'ed-audio-dl';
              audDl.href = attUrl;
              audDl.target = '_blank';
              audDl.rel = 'noopener noreferrer';
              audDl.download = m.attachmentName || 'voice-note';
              audDl.textContent = 'ดาวน์โหลดไฟล์เสียง';
              row.appendChild(audDl);
            } else if (attMime.indexOf('video/') === 0) {
              var vid = document.createElement('video');
              vid.className = 'ed-video';
              vid.controls = true;
              vid.playsInline = true;
              vid.setAttribute('playsinline', '');
              vid.preload = 'metadata';
              vid.src = attUrl;
              row.appendChild(vid);
            } else {
              var fileLink = document.createElement('a');
              fileLink.className = 'ed-file-card';
              fileLink.href = attUrl;
              fileLink.target = '_blank';
              fileLink.rel = 'noopener noreferrer';
              if (m.attachmentName) fileLink.download = m.attachmentName;
              var fIcon = svgEl(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6'], 15);
              fIcon.style.color = 'var(--ed-primary)';
              fIcon.style.flexShrink = '0';
              var fInfo = document.createElement('div');
              var fName = document.createElement('div');
              fName.className = 'ed-file-name';
              fName.textContent = m.attachmentName || 'ไฟล์แนบ';
              fInfo.appendChild(fName);
              if (m.attachmentSize) {
                var fSize = document.createElement('div');
                fSize.className = 'ed-file-size';
                fSize.textContent = formatFileSize(m.attachmentSize);
                fInfo.appendChild(fSize);
              }
              fileLink.appendChild(fIcon);
              fileLink.appendChild(fInfo);
              row.appendChild(fileLink);
            }
          }

          targetList.appendChild(row);
        }
      } else {
        var loc = entry.item;
        var lRow = document.createElement('div');
        lRow.className = 'ed-msg-row ' + (loc.senderType === 'customer' ? 'out' : 'in');

        var lMeta = document.createElement('div');
        lMeta.className = 'ed-msg-meta';
        lMeta.textContent = loc.senderName + ' · ' + formatTime(loc.createdAt);
        lRow.appendChild(lMeta);

        if (loc.content) {
          var lBubble = document.createElement('div');
          lBubble.className = 'ed-bubble';
          lBubble.textContent = loc.content;
          lRow.appendChild(lBubble);
        }

        (loc.imageUrls || []).forEach(function (u) {
          var safeU = resolveSafeMediaUrl(u);
          if (!safeU) return;
          var lImg = document.createElement('img');
          lImg.className = 'ed-img';
          lImg.src = safeU;
          lImg.alt = 'รูปภาพคำตอบอัตโนมัติ';
          lImg.loading = 'lazy';
          lImg.onclick = function () {
            state.lightboxUrl = safeU;
            renderLightboxSlot();
          };
          lRow.appendChild(lImg);
        });

        targetList.appendChild(lRow);
      }

      if (idx === faqAnchorIdx) {
        var cardAfter = buildFaqCardNode();
        if (cardAfter) targetList.appendChild(cardAfter);
      }
    }

    // Incremental DOM append when staying in the same room & new entries only append at the tail (avoids image flicker)
    if (
      prevMsgList &&
      prevMsgList.getAttribute('data-room-id') === state.room.id &&
      Array.isArray(prevMsgList.__zzRenderedIds) &&
      prevMsgList.__zzFaqCount === activeFaqs.length &&
      prevMsgList.__zzHasMore === !!state.hasMoreMessages &&
      prevMsgList.__zzFaqAnchorIdx === faqAnchorIdx &&
      merged.length >= prevMsgList.__zzRenderedIds.length
    ) {
      var prevIds = prevMsgList.__zzRenderedIds;
      var isPrefix = true;
      for (var p = 0; p < prevIds.length; p++) {
        if (merged[p].id !== prevIds[p]) {
          isPrefix = false;
          break;
        }
      }
      if (isPrefix) {
        if (merged.length > prevIds.length) {
          var incTracker = { lastRoomId: prevMsgList.__zzLastRoomId || null };
          for (var n = prevIds.length; n < merged.length; n++) {
            appendEntryToList(prevMsgList, merged[n], n, incTracker);
            prevIds.push(merged[n].id);
          }
          prevMsgList.__zzLastRoomId = incTracker.lastRoomId;
        }
        if (scrollToBottom) {
          requestAnimationFrame(function () {
            prevMsgList.scrollTop = prevMsgList.scrollHeight;
          });
        }
        return;
      }
    }

    bodySlot.innerHTML = '';
    var msgList = document.createElement('div');
    msgList.className = 'ed-messages';
    msgList.setAttribute('data-room-id', state.room.id);

    if (state.hasMoreMessages) {
      var olderWrap = document.createElement('div');
      olderWrap.style.textAlign = 'center';
      olderWrap.style.padding = '4px 0 8px';
      var olderBtn = document.createElement('button');
      olderBtn.type = 'button';
      olderBtn.className = 'ed-load-older-btn';
      olderBtn.textContent = state.loadingOlderMessages ? 'กำลังโหลด...' : 'โหลดข้อความก่อนหน้า';
      olderBtn.style.cssText = 'font-size:12px;padding:5px 12px;border-radius:999px;border:1px solid var(--ed-border);background:var(--ed-surface);color:var(--ed-muted);cursor:pointer;font-family:inherit;';
      olderBtn.disabled = state.loadingOlderMessages;
      olderBtn.onclick = loadOlderCustomerMessages;
      olderWrap.appendChild(olderBtn);
      msgList.appendChild(olderWrap);
    }

    var roomTracker = { lastRoomId: null };
    merged.forEach(function (entry, idx) {
      appendEntryToList(msgList, entry, idx, roomTracker);
    });

    if (faqAnchorIdx === -1) {
      var fallbackCard = buildFaqCardNode();
      if (fallbackCard) msgList.appendChild(fallbackCard);
    }

    msgList.__zzRenderedIds = merged.map(function (e) { return e.id; });
    msgList.__zzLastRoomId = roomTracker.lastRoomId;
    msgList.__zzFaqCount = activeFaqs.length;
    msgList.__zzHasMore = !!state.hasMoreMessages;
    msgList.__zzFaqAnchorIdx = faqAnchorIdx;

    bodySlot.appendChild(msgList);

    if (scrollToBottom) {
      requestAnimationFrame(function () {
        msgList.scrollTop = msgList.scrollHeight;
      });
    } else if (state._preserveScrollOnPrepend && prevScrollHeight !== null) {
      msgList.scrollTop = Math.max(0, msgList.scrollHeight - prevScrollHeight + (prevScrollTop || 0));
    } else if (prevScrollTop !== null) {
      msgList.scrollTop = prevScrollTop;
    }
  }

  function renderFooterSlot() {
    var prevActive = shadow.activeElement;
    var prevClass = prevActive && prevActive.className ? String(prevActive.className) : '';
    var prevSelStart = (prevActive && typeof prevActive.selectionStart === 'number') ? prevActive.selectionStart : null;
    var prevSelEnd = (prevActive && typeof prevActive.selectionEnd === 'number') ? prevActive.selectionEnd : null;

    footerSlot.innerHTML = '';
    if (!state.room) return;

    var activeFaqs = (state.faqs || []).filter(function (f) { return f && f.isActive !== false; });

    if (state.room.status === 'resolved') {
      var resBar = document.createElement('div');
      resBar.className = 'ed-resolved-bar';

      var resNote = document.createElement('div');
      resNote.className = 'ed-resolved-note';
      resNote.textContent = 'การสนทนารอบนี้เสร็จสิ้นแล้ว หากมีคำถามเพิ่มเติมสามารถเริ่มแชตใหม่ได้ทันที';
      resBar.appendChild(resNote);

      var resActions = document.createElement('div');
      resActions.className = 'ed-resolved-actions';

      var reopenBtn = document.createElement('button');
      reopenBtn.type = 'button';
      reopenBtn.className = 'ed-submit';
      reopenBtn.textContent = 'เริ่มการสนทนารอบใหม่';
      reopenBtn.onclick = function () {
        state.chatDraft = '';
        state.errorText = '';
        startSession(state.customer.firstName, state.customer.lastName, state.customer.phone, state.room.categoryId, true);
      };

      var leaveBtn = document.createElement('button');
      leaveBtn.type = 'button';
      leaveBtn.className = 'ed-leave-btn';
      leaveBtn.textContent = 'ออกจากห้องแชต';
      leaveBtn.onclick = function () {
        clearLocalChatRoom('ออกจากห้องแชตเรียบร้อยแล้ว');
      };

      if (activeFaqs.length > 0) {
        var resFaqBtn = document.createElement('button');
        resFaqBtn.type = 'button';
        resFaqBtn.className = 'ed-faq-trigger' + (state.faqDrawerOpen ? ' active' : '');
        resFaqBtn.style.justifyContent = 'center';
        resFaqBtn.textContent = 'ดูคำถามที่พบบ่อย (FAQ)';
        resFaqBtn.onclick = function () {
          state.faqDrawerOpen = !state.faqDrawerOpen;
          renderOverlaySlot();
          renderFooterSlot();
        };
        resBar.appendChild(resFaqBtn);
      }
      resActions.appendChild(reopenBtn);
      resActions.appendChild(leaveBtn);
      resBar.appendChild(resActions);
      footerSlot.appendChild(resBar);
    } else {
      var composer = document.createElement('div');
      composer.className = 'ed-composer';

      if (activeFaqs.length > 0) {
        var faqBtn = document.createElement('button');
        faqBtn.type = 'button';
        faqBtn.className = 'ed-faq-trigger' + (state.faqDrawerOpen ? ' active' : '');
        faqBtn.title = 'เปิดดูคำถามที่พบบ่อย (FAQ)';
        faqBtn.appendChild(svgEl(['M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'], 14));
        var faqBtnTxt = document.createElement('span');
        faqBtnTxt.textContent = 'FAQ';
        faqBtn.appendChild(faqBtnTxt);
        faqBtn.onclick = function () {
          state.faqDrawerOpen = !state.faqDrawerOpen;
          renderOverlaySlot();
          renderFooterSlot();
        };
        composer.appendChild(faqBtn);
      }

      var imgBtn = document.createElement('button');
      imgBtn.type = 'button';
      imgBtn.className = 'ed-icon-btn';
      imgBtn.title = 'แนบรูปภาพ (JPG, PNG, WebP, GIF สูงสุด 5MB)';
      imgBtn.setAttribute('aria-label', 'แนบรูปภาพ');
      imgBtn.disabled = state.uploading;
      imgBtn.appendChild(svgEl('M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48', 16));
      imgBtn.onclick = function () { persistentFileInput.click(); };

      var textarea = document.createElement('textarea');
      textarea.className = 'ed-textarea';
      textarea.rows = 1;
      textarea.placeholder = state.uploading ? 'กำลังอัปโหลดรูปภาพ...' : 'พิมพ์ข้อความ...';
      textarea.value = state.chatDraft || '';
      var autoResizeTextarea = function () {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(112, Math.max(36, textarea.scrollHeight)) + 'px';
      };
      textarea.oninput = function () {
        state.chatDraft = textarea.value;
        autoResizeTextarea();
      };
      requestAnimationFrame(autoResizeTextarea);
      textarea.onkeydown = function (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          var val = textarea.value;
          if (val.trim()) {
            textarea.value = '';
            state.chatDraft = '';
            autoResizeTextarea();
            sendTextMessage(val, null);
          }
        }
      };

      var sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'ed-send-btn';
      sendBtn.textContent = 'ส่ง';
      sendBtn.onclick = function () {
        var val = textarea.value;
        if (val.trim()) {
          textarea.value = '';
          state.chatDraft = '';
          autoResizeTextarea();
          sendTextMessage(val, null);
        }
      };

      composer.appendChild(imgBtn);
      composer.appendChild(textarea);
      composer.appendChild(sendBtn);
      footerSlot.appendChild(composer);
    }

    if (prevClass.indexOf('ed-textarea') !== -1) {
      var restoredTextarea = footerSlot.querySelector('.ed-textarea');
      if (restoredTextarea) {
        restoredTextarea.focus();
        if (prevSelStart !== null && prevSelEnd !== null) {
          try { restoredTextarea.setSelectionRange(prevSelStart, prevSelEnd); } catch (e) {}
        }
      }
    }
  }

  function render(scrollToBottom) {
    if (isDestroyed) return;
    syncShellState();
    renderHeaderSlot();
    renderStatusSlot();
    renderBodySlot(!!scrollToBottom);
    renderOverlaySlot();
    renderErrorSlot();
    renderFooterSlot();
    renderLightboxSlot();
  }

  function tryResumeSavedSession() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.sessionToken === 'string' && parsed.sessionToken.length > 20) {
        // P0-1 Ghost Room Prevention: never ping server on passive page load if last room was already resolved
        if (parsed.roomStatus === 'resolved') return;
        startSession('', '', '', '', false, parsed.sessionToken, true);
      }
    } catch (e) {}
  }

  // Public API for host page & Live Demo control
  var publicApi = {
    open: function () {
      state.open = true;
      state.unreadCount = 0;
      ensurePanelDataLoaded();
      syncShellState();
      scrollMessagesToBottom();
    },
    close: function () {
      if (isMounted) return;
      state.open = false;
      syncShellState();
    },
    setTheme: function (theme) {
      state.theme = theme === 'dark' ? 'dark' : 'light';
      syncShellState();
      renderHeaderSlot();
    },
    resetSession: function () {
      closeWsSafely();
      state.room = null;
      state.customer = null;
      state.sessionToken = '';
      state.messages = [];
      state.localFaqItems = [];
      state.faqDrawerOpen = false;
      state.isReturning = false;
      state.chatDraft = '';
      state.errorText = '';
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      if (state.open) ensurePanelDataLoaded();
      render(false);
    },
    destroy: function () {
      isDestroyed = true;
      window.removeEventListener('keydown', handleWindowKeyDown);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWidgetWakeup);
      }
      window.removeEventListener('online', handleWidgetWakeup);
      closeWsSafely();
      if (host && host.parentNode) host.parentNode.removeChild(host);
    }
  };
  function handleWidgetWakeup() {
    if (isDestroyed) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!state.room || state.room.status === 'resolved' || !state.customer || !state.sessionToken) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      connectWs();
    } else {
      try { state.ws.send('{"type":"ping"}'); } catch (e) { connectWs(); }
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleWidgetWakeup);
  }
  window.addEventListener('online', handleWidgetWakeup);
  window.ZZChatWidget = publicApi;
  window.EdgeDeskWidget = publicApi;

  render(false);
  if (state.open) {
    ensurePanelDataLoaded();
  } else if (!hasBootSettings && !cachedSiteSettings) {
    fetchPublicSettings();
  }
  tryResumeSavedSession();
})();
`;
}
