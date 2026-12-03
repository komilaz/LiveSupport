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
  var brandTitle = explicitTitleAttr || 'EdgeDesk Support';
  var mountSelector = (scriptEl && scriptEl.getAttribute('data-mount')) || null;

  // Destroy any prior instance if re-mounted
  if (window.EdgeDeskWidget && typeof window.EdgeDeskWidget.destroy === 'function') {
    window.EdgeDeskWidget.destroy();
  }

  var STORAGE_KEY = 'edgedesk_widget_session_v1';
  var boot = (window.__EDGEDESK_BOOTSTRAP__ && typeof window.__EDGEDESK_BOOTSTRAP__ === 'object')
    ? window.__EDGEDESK_BOOTSTRAP__
    : null;

  var state = {
    open: false,
    theme: initialThemeAttr === 'dark' ? 'dark' : 'light',
    categories: (boot && Array.isArray(boot.categories)) ? boot.categories : [],
    faqs: (boot && Array.isArray(boot.faqs)) ? boot.faqs : [],
    siteSettings: (boot && boot.siteSettings) ? boot.siteSettings : {
      siteName: 'EdgeDesk',
      logoUrl: null,
      primaryColor: '#4F46E5',
      secondaryColor: '#4F46E5',
    },
    formDraft: {
      firstName: '',
      lastName: '',
      phone: '',
      categoryId: '',
    },
    customer: null,
    isReturning: false,
    room: null,
    messages: [],
    localFaqItems: [],
    faqDrawerOpen: false,
    unreadCount: 0,
    typingText: '',
    ws: null,
    wsConnected: false,
    reconnectTimer: null,
    uploading: false,
    lightboxUrl: null,
    errorText: '',
    submitting: false,
  };

  var host = document.createElement('div');
  host.id = 'edgedesk-widget-host';
  host.style.all = 'initial';
  host.style.position = mountSelector ? 'relative' : 'fixed';
  host.style.zIndex = '2147483000';
  if (!mountSelector) {
    host.style.bottom = '20px';
    host.style.right = '20px';
  }

  var targetContainer = mountSelector ? document.querySelector(mountSelector) : document.body;
  if (!targetContainer) targetContainer = document.body;
  targetContainer.appendChild(host);

  var shadow = host.attachShadow({ mode: 'open' });

  var styleEl = document.createElement('style');
  styleEl.textContent = \`
    @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Thai:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap');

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
      font-family: "Plus Jakarta Sans", "IBM Plex Sans Thai", -apple-system, BlinkMacSystemFont, sans-serif;
    }

    .ed-root[data-theme="dark"] {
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
      font-family: "Plus Jakarta Sans", "IBM Plex Sans Thai", -apple-system, sans-serif;
      color: var(--ed-fg);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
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
      box-shadow: 0 12px 28px -6px rgba(79, 70, 229, 0.45);
      transition: transform 180ms cubic-bezier(0.16, 1, 0.3, 1), background-color 150ms ease;
      position: relative;
    }
    .ed-launcher:hover {
      background: var(--ed-primary-hover);
      transform: translateY(-2px);
    }
    .ed-launcher:active { transform: scale(0.96); }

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
      width: min(392px, calc(100vw - 28px));
      height: min(600px, calc(100vh - 104px));
      background: var(--ed-bg);
      border-radius: 16px;
      box-shadow: var(--ed-shadow);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      opacity: 0;
      transform: translateY(10px) scale(0.98);
      pointer-events: none;
      transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1), transform 180ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    .ed-panel.open {
      opacity: 1;
      transform: translateY(0) scale(1);
      pointer-events: auto;
    }
    @media (max-width: 520px), (max-height: 600px) {
      .ed-panel {
        position: fixed;
        inset: 8px;
        bottom: 8px;
        right: 8px;
        width: auto;
        height: auto;
        border-radius: 14px;
        z-index: 2147483001;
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
      object-fit: cover;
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
      box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.16);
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
    .ed-typing {
      font-size: 12px;
      color: var(--ed-muted);
      padding: 0 14px 8px;
      min-height: 22px;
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
      max-height: 96px;
      resize: none;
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

    .ed-lightbox {
      position: absolute;
      inset: 0;
      background: rgba(9, 12, 18, 0.85);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 20;
      cursor: zoom-out;
    }
    .ed-lightbox img {
      max-width: 100%;
      max-height: 100%;
      border-radius: 10px;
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
  \`;
  shadow.appendChild(styleEl);

  var root = document.createElement('div');
  root.className = 'ed-root';
  root.setAttribute('data-theme', state.theme);
  shadow.appendChild(root);

  function formatTime(ts) {
    var d = new Date(ts);
    return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  }
  function formatDate(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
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

  function contrastFgForHex(hex) {
    if (!isHexColor(hex)) return '#ffffff';
    var r = parseInt(hex.slice(1, 3), 16) / 255;
    var g = parseInt(hex.slice(3, 5), 16) / 255;
    var b = parseInt(hex.slice(5, 7), 16) / 255;
    var lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.62 ? '#0f172a' : '#ffffff';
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
    var primary = isHexColor(s.primaryColor) ? s.primaryColor : '#4F46E5';
    root.style.setProperty('--ed-primary', primary);
    root.style.setProperty('--ed-primary-hover', darkenHex(primary, 0.12));
    root.style.setProperty('--ed-primary-fg', contrastFgForHex(primary));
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
        if (data && typeof data === 'object' && data.siteName) {
          state.siteSettings = data;
          if (!explicitTitleAttr && data.siteName) {
            brandTitle = data.siteName + ' Support';
          }
          applyBrandingVars();
          if (!state.submitting) render(false);
        }
      })
      .catch(function () {});
  }

  function fetchCategories() {
    return fetchWithTimeout(apiBase + '/api/categories', {}, 8000)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (Array.isArray(data) && data.length > 0) {
          state.categories = data;
          if (!state.formDraft.categoryId) {
            state.formDraft.categoryId = data[0].id;
          }
          if (!state.submitting && !state.room) render(false);
        }
      })
      .catch(function () {});
  }

  function fetchPublicFaqs() {
    return fetchWithTimeout(apiBase + '/api/faqs/public', {}, 8000)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (Array.isArray(data)) {
          state.faqs = data;
          if (!state.submitting && state.room) render(false);
        }
      })
      .catch(function () {});
  }

  function loadLocalFaqItems(roomId) {
    if (!roomId) return [];
    try {
      var raw = sessionStorage.getItem('edgedesk_local_faq_' + roomId);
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
      sessionStorage.setItem('edgedesk_local_faq_' + roomId, JSON.stringify(items));
    } catch (e) {}
  }

  function isSafeMediaUrl(url) {
    if (typeof url !== 'string') return false;
    var trimmed = url.trim();
    if (trimmed.indexOf('/uploads/') === 0) return true;
    try {
      var parsed = new URL(trimmed, originUrl);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (e) {
      return false;
    }
  }

  function selectFaq(faq) {
    if (!state.room || !faq) return;
    var now = Date.now();
    var uid = Math.random().toString(36).slice(2, 7);
    var siteName = (state.siteSettings && state.siteSettings.siteName) ? state.siteSettings.siteName : 'EdgeDesk';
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
    render(true);
  }

  function connectWs() {
    if (!state.room || !state.customer) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearTimeout(state.reconnectTimer);
    try {
      var ws = new WebSocket(wsOrigin + '/ws');
      state.ws = ws;
      ws.onopen = function () {
        state.wsConnected = true;
        ws.send(JSON.stringify({
          type: 'customer:subscribe',
          roomId: state.room.id,
          customerId: state.customer.id
        }));
      };
      ws.onmessage = function (evt) {
        try {
          var data = JSON.parse(evt.data);
          handleWsEvent(data);
        } catch (e) {}
      };
      ws.onclose = function () {
        state.wsConnected = false;
        if (state.room) {
          state.reconnectTimer = setTimeout(connectWs, 2200);
        }
      };
    } catch (e) {}
  }

  function upsertMessage(msg) {
    if (!msg || !msg.id) return;
    for (var i = 0; i < state.messages.length; i++) {
      if (state.messages[i].id === msg.id) return;
    }
    state.messages.push(msg);
  }

  function handleWsEvent(event) {
    if (event.type === 'init:customer') {
      state.room = event.room;
      state.messages = Array.isArray(event.messages) ? event.messages : [];
      state.localFaqItems = loadLocalFaqItems(event.room && event.room.id);
      if (event.siteSettings) {
        state.siteSettings = event.siteSettings;
        if (!explicitTitleAttr && event.siteSettings.siteName) {
          brandTitle = event.siteSettings.siteName + ' Support';
        }
      }
      if (Array.isArray(event.faqs)) {
        state.faqs = event.faqs;
      }
      render(true);
    } else if (event.type === 'settings:updated') {
      if (event.siteSettings) {
        state.siteSettings = event.siteSettings;
        if (!explicitTitleAttr && event.siteSettings.siteName) {
          brandTitle = event.siteSettings.siteName + ' Support';
        }
        render(false);
      }
    } else if (event.type === 'faqs:updated') {
      if (Array.isArray(event.faqs)) {
        state.faqs = event.faqs;
        render(false);
      }
    } else if (event.type === 'room:updated') {
      if (state.room && event.room && event.room.id === state.room.id) {
        state.room = event.room;
        render(false);
      }
    } else if (event.type === 'message:created') {
      if (state.customer && event.message && event.message.customerId === state.customer.id) {
        upsertMessage(event.message);
        if (event.room && state.room && event.room.id === event.room.id) {
          state.room = event.room;
        }
        if (!state.open && event.message.senderType === 'admin') {
          state.unreadCount += 1;
        }
        render(true);
      }
    } else if (event.type === 'room:handoff_notice') {
      if (state.room && event.roomId === state.room.id) {
        state.room = event.room;
        upsertMessage(event.systemMessage);
        render(true);
      }
    } else if (event.type === 'typing:state') {
      if (state.room && event.roomId === state.room.id && event.senderType === 'admin') {
        state.typingText = event.isTyping ? (event.senderName + ' กำลังพิมพ์...') : '';
        updateTypingNode();
      }
    }
  }

  function updateTypingNode() {
    var node = shadow.querySelector('.ed-typing');
    if (node) node.textContent = state.typingText;
  }

  function startSession(firstName, lastName, phone, categoryId, forceNewRoom) {
    state.formDraft = {
      firstName: firstName,
      lastName: lastName,
      phone: phone,
      categoryId: categoryId || 'cat_general'
    };
    state.submitting = true;
    state.errorText = '';
    render();
    fetchWithTimeout(apiBase + '/api/widget/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: firstName,
        lastName: lastName,
        phone: phone,
        categoryId: categoryId || 'cat_general',
        forceNewRoom: !!forceNewRoom
      })
    }, 12000)
      .then(function (r) {
        return r.text().then(function (text) {
          var parsed = null;
          try { parsed = text ? JSON.parse(text) : null; } catch (e) {}
          if (!r.ok) {
            throw new Error((parsed && parsed.error) || ('ไม่สามารถเริ่มแชทได้ (รหัส ' + r.status + ')'));
          }
          if (!parsed || !parsed.room || !parsed.customer) {
            throw new Error('ข้อมูลห้องแชทจากเซิร์ฟเวอร์ไม่สมบูรณ์ กรุณาลองใหม่');
          }
          return parsed;
        });
      })
      .then(function (data) {
        state.submitting = false;
        state.customer = data.customer;
        state.isReturning = !!data.isReturning;
        state.room = data.room;
        state.messages = Array.isArray(data.messages) ? data.messages : [];
        state.localFaqItems = loadLocalFaqItems(data.room && data.room.id);
        state.faqDrawerOpen = false;
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({
            firstName: data.customer.firstName,
            lastName: data.customer.lastName,
            phone: data.customer.phone,
            categoryId: data.room.categoryId
          }));
        } catch (e) {}
        if (state.ws) {
          try { state.ws.close(); } catch (e) {}
          state.ws = null;
        }
        connectWs();
        render(true);
      })
      .catch(function (err) {
        state.submitting = false;
        state.errorText = (err && err.name === 'AbortError')
          ? 'การเชื่อมต่อหมดเวลา กรุณากดเริ่มการสนทนาอีกครั้ง'
          : ((err && err.message) || 'เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่');
        render();
      });
  }

  function sendTextMessage(text, imageUrl) {
    if (!state.room || !state.customer) return;
    var trimmed = (text || '').trim();
    if (!trimmed && !imageUrl) return;
    var clientId = 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({
        type: 'message:send',
        roomId: state.room.id,
        customerId: state.customer.id,
        senderType: 'customer',
        senderId: state.customer.id,
        senderName: state.customer.fullName,
        content: trimmed,
        imageUrl: imageUrl || null,
        clientMessageId: clientId
      }));
    } else {
      fetchWithTimeout(apiBase + '/api/rooms/' + encodeURIComponent(state.room.id) + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderType: 'customer',
          senderId: state.customer.id,
          senderName: state.customer.fullName,
          content: trimmed,
          imageUrl: imageUrl || null,
          clientMessageId: clientId
        })
      }, 12000).then(function (r) { return r.json(); }).then(function (res) {
        if (res && res.message) {
          upsertMessage(res.message);
          render(true);
        }
      }).catch(function () {});
    }
  }

  function uploadImageFile(file) {
    if (!file) return;
    state.uploading = true;
    render();
    var fd = new FormData();
    fd.append('file', file);
    fetchWithTimeout(apiBase + '/api/uploads', { method: 'POST', body: fd }, 20000)
      .then(function (r) {
        if (!r.ok) return r.json().then(function (d) { throw new Error(d.error || 'อัปโหลดรูปไม่สำเร็จ'); });
        return r.json();
      })
      .then(function (data) {
        state.uploading = false;
        if (data && data.url) {
          var fullUrl = data.url.startsWith('http') ? data.url : (originUrl + data.url);
          sendTextMessage('', fullUrl);
        }
        render(true);
      })
      .catch(function (err) {
        state.uploading = false;
        state.errorText = (err && err.message) || 'อัปโหลดรูปไม่สำเร็จ';
        render();
      });
  }

  function render(scrollToBottom) {
    root.setAttribute('data-theme', state.theme);
    applyBrandingVars();
    root.innerHTML = '';

    // Chat Panel
    var panel = document.createElement('div');
    panel.className = 'ed-panel' + (state.open ? ' open' : '');

    // Header
    var header = document.createElement('div');
    header.className = 'ed-header';

    var brandWrap = document.createElement('div');
    brandWrap.className = 'ed-header-brand';

    if (state.siteSettings && state.siteSettings.logoUrl) {
      var logoImg = document.createElement('img');
      logoImg.className = 'ed-header-logo';
      var lUrl = state.siteSettings.logoUrl;
      logoImg.src = lUrl.startsWith('http') ? lUrl : (originUrl + lUrl);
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
      subEl.textContent = 'กำลังรอเจ้าหน้าที่รับสาย · คิวที่ #' + (state.room.queuePosition || 1);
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
      var switchBtn = document.createElement('button');
      switchBtn.className = 'ed-icon-btn';
      switchBtn.title = 'เปลี่ยนผู้ใช้งาน / กรอกฟอร์มใหม่';
      switchBtn.appendChild(svgEl(['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'], 15));
      switchBtn.onclick = function () {
        if (state.ws) { try { state.ws.close(); } catch (e) {} state.ws = null; }
        state.room = null;
        state.customer = null;
        state.messages = [];
        state.localFaqItems = [];
        state.faqDrawerOpen = false;
        state.isReturning = false;
        state.errorText = '';
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
        render();
      };
      actions.appendChild(switchBtn);
    }

    var themeBtn = document.createElement('button');
    themeBtn.className = 'ed-icon-btn';
    themeBtn.title = state.theme === 'dark' ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด';
    themeBtn.appendChild(
      state.theme === 'dark'
        ? svgEl(['M12 3v1', 'M12 20v1', 'M4.93 4.93l.7.7', 'M18.36 18.36l.7.7', 'M3 12h1', 'M20 12h1', 'M4.93 19.07l.7-.7', 'M18.36 5.64l.7-.7', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'], 15)
        : svgEl('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z', 15)
    );
    themeBtn.onclick = function () {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      render(false);
    };
    actions.appendChild(themeBtn);

    var closeBtn = document.createElement('button');
    closeBtn.className = 'ed-icon-btn';
    closeBtn.title = 'พับหน้าต่างแชท';
    closeBtn.appendChild(svgEl(['M18 6 6 18', 'M6 6l12 12'], 16));
    closeBtn.onclick = function () {
      state.open = false;
      render();
    };
    actions.appendChild(closeBtn);

    header.appendChild(brandWrap);
    header.appendChild(actions);
    panel.appendChild(header);

    // Body
    var body = document.createElement('div');
    body.className = 'ed-body';

    if (!state.room) {
      // Pre-chat Form
      var form = document.createElement('form');
      form.className = 'ed-form-wrap';

      var intro = document.createElement('p');
      intro.className = 'ed-form-intro';
      intro.textContent = 'กรอกข้อมูลด้านล่างเพื่อเริ่มแชทกับเจ้าหน้าที่ หากเคยติดต่อมาก่อนระบบจะโหลดประวัติแชทเดิมให้อัตโนมัติ';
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
      fnLabel.textContent = 'ชื่อ *';
      var fnInput = document.createElement('input');
      fnInput.className = 'ed-input';
      fnInput.required = true;
      fnInput.placeholder = 'เช่น สมชาย';
      fnInput.value = state.formDraft.firstName || '';
      fnInput.oninput = function () { state.formDraft.firstName = fnInput.value; };
      fnField.appendChild(fnLabel);
      fnField.appendChild(fnInput);

      var lnField = document.createElement('div');
      lnField.className = 'ed-field';
      var lnLabel = document.createElement('label');
      lnLabel.className = 'ed-label';
      lnLabel.textContent = 'นามสกุล *';
      var lnInput = document.createElement('input');
      lnInput.className = 'ed-input';
      lnInput.required = true;
      lnInput.placeholder = 'เช่น ใจดี';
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
      phoneLabel.textContent = 'เบอร์โทรศัพท์ *';
      var phoneInput = document.createElement('input');
      phoneInput.className = 'ed-input';
      phoneInput.type = 'tel';
      phoneInput.required = true;
      phoneInput.placeholder = 'เช่น 081-234-5678';
      phoneInput.value = state.formDraft.phone || '';
      phoneInput.oninput = function () { state.formDraft.phone = phoneInput.value; };
      phoneField.appendChild(phoneLabel);
      phoneField.appendChild(phoneInput);
      form.appendChild(phoneField);

      var catField = document.createElement('div');
      catField.className = 'ed-field';
      var catLabel = document.createElement('label');
      catLabel.className = 'ed-label';
      catLabel.textContent = 'หมวดหมู่ที่ต้องการติดต่อ *';
      var catSelect = document.createElement('select');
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
      submitBtn.textContent = state.submitting ? 'กำลังเชื่อมต่อห้องแชท...' : 'เริ่มการสนทนา';
      form.appendChild(submitBtn);

      var hint = document.createElement('div');
      hint.className = 'ed-hint';
      hint.textContent = 'ทดสอบดูประวัติแชทเดิมได้ทันที: ลองกรอกชื่อ "สมชาย ใจดี" หรือเบอร์ "081-234-5678"';
      form.appendChild(hint);

      form.onsubmit = function (e) {
        e.preventDefault();
        if (state.submitting) return;
        if (!fnInput.value.trim() || !lnInput.value.trim() || !phoneInput.value.trim()) {
          state.errorText = 'กรุณากรอกชื่อ นามสกุล และเบอร์โทรศัพท์ให้ครบถ้วน';
          render();
          return;
        }
        startSession(fnInput.value.trim(), lnInput.value.trim(), phoneInput.value.trim(), catSelect.value, false);
      };

      body.appendChild(form);
    } else {
      // Active / Queued / Resolved Room View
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
      panel.appendChild(statusBar);

      var msgList = document.createElement('div');
      msgList.className = 'ed-messages';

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
      (state.messages || []).forEach(function (m) { merged.push({ kind: 'server', msg: m, ts: m.createdAt || 0 }); });
      (state.localFaqItems || []).forEach(function (item) { merged.push({ kind: 'local', item: item, ts: item.createdAt || 0 }); });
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

      var lastRoomId = null;
      merged.forEach(function (entry, idx) {
        var entryRoomId = entry.kind === 'server' ? entry.msg.roomId : entry.item.roomId;
        if (entryRoomId !== lastRoomId) {
          lastRoomId = entryRoomId;
          var divider = document.createElement('div');
          divider.className = 'ed-divider';
          var dCreated = entry.kind === 'server' ? (entry.msg.roomCreatedAt || entry.msg.createdAt) : (state.room.createdAt || entry.item.createdAt);
          var dCat = entry.kind === 'server' ? (entry.msg.roomCategoryName || 'สนทนา') : catName;
          var labelText = formatDate(dCreated) + ' · ' + dCat;
          if (entryRoomId !== state.room.id) {
            labelText = 'ประวัติเดิม · ' + labelText;
          }
          divider.textContent = labelText;
          msgList.appendChild(divider);
        }

        if (entry.kind === 'server') {
          var m = entry.msg;
          if (m.senderType === 'system') {
            var sys = document.createElement('div');
            sys.className = 'ed-sys-msg';
            sys.textContent = m.content;
            msgList.appendChild(sys);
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

            if (m.imageUrl && isSafeMediaUrl(m.imageUrl)) {
              var img = document.createElement('img');
              img.className = 'ed-img';
              img.src = m.imageUrl.startsWith('http') ? m.imageUrl : (originUrl + m.imageUrl);
              img.alt = 'รูปภาพที่แนบ';
              img.onclick = function () {
                state.lightboxUrl = img.src;
                render(false);
              };
              row.appendChild(img);
            }

            msgList.appendChild(row);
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
            if (!isSafeMediaUrl(u)) return;
            var lImg = document.createElement('img');
            lImg.className = 'ed-img';
            lImg.src = u.startsWith('http') ? u : (originUrl + u);
            lImg.alt = 'รูปภาพคำตอบอัตโนมัติ';
            lImg.onclick = function () {
              state.lightboxUrl = lImg.src;
              render(false);
            };
            lRow.appendChild(lImg);
          });

          msgList.appendChild(lRow);
        }

        if (idx === faqAnchorIdx) {
          var cardAfter = buildFaqCardNode();
          if (cardAfter) msgList.appendChild(cardAfter);
        }
      });

      if (faqAnchorIdx === -1) {
        var fallbackCard = buildFaqCardNode();
        if (fallbackCard) msgList.appendChild(fallbackCard);
      }

      body.appendChild(msgList);

      var typingDiv = document.createElement('div');
      typingDiv.className = 'ed-typing';
      typingDiv.textContent = state.typingText;
      body.appendChild(typingDiv);

      panel.appendChild(body);

      if (state.faqDrawerOpen && activeFaqs.length > 0) {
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
        dClose.appendChild(svgEl(['M18 6 6 18', 'M6 6l12 12'], 14));
        dClose.onclick = function () {
          state.faqDrawerOpen = false;
          render(false);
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
        panel.appendChild(drawer);
      }

      if (state.room.status === 'resolved') {
        var resBar = document.createElement('div');
        resBar.className = 'ed-resolved-bar';
        var resText = document.createElement('div');
        resText.className = 'ed-resolved-text';
        resText.textContent = 'เคสนี้ปิดการสนทนาแล้ว คุณสามารถเปิดเคสใหม่พร้อมเก็บประวัติเดิมไว้ได้';
        var reopenBtn = document.createElement('button');
        reopenBtn.className = 'ed-submit';
        reopenBtn.textContent = 'เริ่มการสนทนารอบใหม่';
        reopenBtn.onclick = function () {
          startSession(state.customer.firstName, state.customer.lastName, state.customer.phone, state.room.categoryId, true);
        };
        resBar.appendChild(resText);
        if (activeFaqs.length > 0) {
          var resFaqBtn = document.createElement('button');
          resFaqBtn.type = 'button';
          resFaqBtn.className = 'ed-faq-trigger' + (state.faqDrawerOpen ? ' active' : '');
          resFaqBtn.style.justifyContent = 'center';
          resFaqBtn.textContent = 'ดูคำถามที่พบบ่อย (FAQ)';
          resFaqBtn.onclick = function () {
            state.faqDrawerOpen = !state.faqDrawerOpen;
            render(false);
          };
          resBar.appendChild(resFaqBtn);
        }
        resBar.appendChild(reopenBtn);
        panel.appendChild(resBar);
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
            render(false);
          };
          composer.appendChild(faqBtn);
        }

        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
        fileInput.style.display = 'none';
        fileInput.onchange = function () {
          if (fileInput.files && fileInput.files[0]) {
            uploadImageFile(fileInput.files[0]);
            fileInput.value = '';
          }
        };

        var imgBtn = document.createElement('button');
        imgBtn.type = 'button';
        imgBtn.className = 'ed-icon-btn';
        imgBtn.title = 'แนบรูปภาพ';
        imgBtn.disabled = state.uploading;
        imgBtn.appendChild(svgEl(['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M17 8l-5-5-5 5', 'M12 3v12'], 16));
        imgBtn.onclick = function () { fileInput.click(); };

        var textarea = document.createElement('textarea');
        textarea.className = 'ed-textarea';
        textarea.rows = 1;
        textarea.placeholder = state.uploading ? 'กำลังอัปโหลดรูป...' : 'พิมพ์ข้อความ...';
        var typingTimeout = null;
        textarea.oninput = function () {
          if (state.ws && state.ws.readyState === WebSocket.OPEN && state.room && state.customer) {
            state.ws.send(JSON.stringify({
              type: 'typing:update',
              roomId: state.room.id,
              senderType: 'customer',
              senderName: state.customer.fullName,
              isTyping: textarea.value.trim().length > 0
            }));
            clearTimeout(typingTimeout);
            typingTimeout = setTimeout(function () {
              if (state.ws && state.ws.readyState === WebSocket.OPEN && state.room && state.customer) {
                state.ws.send(JSON.stringify({
                  type: 'typing:update',
                  roomId: state.room.id,
                  senderType: 'customer',
                  senderName: state.customer.fullName,
                  isTyping: false
                }));
              }
            }, 1800);
          }
        };
        textarea.onkeydown = function (e) {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            var val = textarea.value;
            if (val.trim()) {
              textarea.value = '';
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
            sendTextMessage(val, null);
          }
        };

        composer.appendChild(fileInput);
        composer.appendChild(imgBtn);
        composer.appendChild(textarea);
        composer.appendChild(sendBtn);
        panel.appendChild(composer);
      }

      if (scrollToBottom) {
        requestAnimationFrame(function () {
          msgList.scrollTop = msgList.scrollHeight;
        });
      }
    }

    if (!state.room) {
      panel.appendChild(body);
    }

    if (state.lightboxUrl) {
      var lb = document.createElement('div');
      lb.className = 'ed-lightbox';
      var lbImg = document.createElement('img');
      lbImg.src = state.lightboxUrl;
      lbImg.alt = 'ภาพขยาย';
      lb.appendChild(lbImg);
      lb.onclick = function () {
        state.lightboxUrl = null;
        render(false);
      };
      panel.appendChild(lb);
    }

    root.appendChild(panel);

    // Floating Launcher Button
    var launcher = document.createElement('button');
    launcher.className = 'ed-launcher';
    launcher.setAttribute('aria-label', 'เปิดแชทซัพพอร์ต');
    launcher.appendChild(
      state.open
        ? svgEl(['M18 6 6 18', 'M6 6l12 12'], 22)
        : svgEl('M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z', 22)
    );
    if (!state.open && state.unreadCount > 0) {
      var badge = document.createElement('span');
      badge.className = 'ed-badge';
      badge.textContent = String(state.unreadCount);
      launcher.appendChild(badge);
    }
    launcher.onclick = function () {
      state.open = !state.open;
      if (state.open) state.unreadCount = 0;
      render(true);
    };
    root.appendChild(launcher);
  }

  // Public API for host page & Live Demo control
  window.EdgeDeskWidget = {
    open: function () { state.open = true; state.unreadCount = 0; render(true); },
    close: function () { state.open = false; render(false); },
    setTheme: function (theme) { state.theme = theme === 'dark' ? 'dark' : 'light'; render(false); },
    resetSession: function () {
      if (state.ws) { try { state.ws.close(); } catch (e) {} state.ws = null; }
      state.room = null;
      state.customer = null;
      state.messages = [];
      state.localFaqItems = [];
      state.faqDrawerOpen = false;
      state.isReturning = false;
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      render(false);
    },
    destroy: function () {
      clearTimeout(state.reconnectTimer);
      if (state.ws) { try { state.ws.close(); } catch (e) {} }
      if (host && host.parentNode) host.parentNode.removeChild(host);
    }
  };

  fetchPublicSettings();
  fetchCategories();
  fetchPublicFaqs();
  render();
})();
`;
}
