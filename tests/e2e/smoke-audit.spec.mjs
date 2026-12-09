import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';

const LOCAL_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const STAGING_URL = process.env.E2E_STAGING_URL || 'https://staging.zzchat.xyz';
const DEMO_STAGING_URL = process.env.E2E_DEMO_STAGING_URL || 'https://demo-staging.zzchat.xyz';

test.describe('Local Admin Dashboard & All 7 Tabs Audit', () => {
  test('logs in, connects WS, checks all 7 tabs, Light/Dark mode, and responsive viewports without console/page errors', async ({
    page,
  }) => {
    const consoleErrors = [];
    const pageErrors = [];
    const failedResponses = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // Login screen check (before collecting post-login console errors; pre-login /api/auth/me 401 is expected)
    await page.goto(LOCAL_URL, { waitUntil: 'networkidle' });
    await expect(page.locator('input[type="password"]')).toBeVisible();
    await page.locator('input[type="text"], input[name="username"]').first().fill('superadmin');
    await page.locator('input[type="password"]').fill('123456');
    await page.locator('button[type="submit"]').click();

    // Wait for authenticated workspace & WebSocket connected state
    await expect(page.getByText('เชื่อมต่อแล้ว')).toBeVisible({ timeout: 15_000 });
    consoleErrors.length = 0;

    // Verify all 5 primary sidebar tabs + Settings Widget Embed sub-tab + top-right Guide button render cleanly
    const tabLabels = [
      'กล่องแชต & คิว',
      'รายชื่อลูกค้า',
      'บรอดแคสต์ LINE',
      'สถิติซัพพอร์ต',
      'ตั้งค่าระบบ & FAQ',
    ];

    for (const label of tabLabels) {
      const btn = page.locator('aside nav button', { hasText: label }).first();
      await expect(btn).toBeVisible();
      await btn.click();
      await page.waitForTimeout(250);
    }

    // Verify Widget Embed snippet sub-tab inside Settings
    await page.getByRole('button', { name: 'โค้ดฝัง Widget' }).click();
    await expect(page.getByText('โค้ดฝังแชต Widget บนเว็บไซต์ภายนอก')).toBeVisible();

    // Verify Guide opens via top-right button, shows 11 chapters, 4-group filter, Key Facts, Desktop/Mobile toggle & Lightbox
    const guideBtn = page.getByRole('button', { name: 'เปิดคู่มือการใช้งานระบบหลังบ้าน' });
    await expect(guideBtn).toContainText('คู่มือ');
    await guideBtn.click();
    await expect(page.getByRole('heading', { name: 'คู่มือการใช้งานระบบหลังบ้าน' })).toBeVisible();
    await expect(page.getByText('11 บท', { exact: true })).toBeVisible();
    await expect(page.getByText('สิ่งที่ต้องรู้ในบทนี้')).toBeVisible();

    // Verify 4-group filter & walk through representative chapters (LINE Inbox, Broadcast, Analytics, Customer View)
    await page.locator('[aria-label="กรองบทเรียนตามกลุ่มการใช้งาน"] button', { hasText: 'LINE OA' }).click();
    await expect(page.getByText('4 บท', { exact: true })).toBeVisible();
    await page.locator('[aria-label="กรองบทเรียนตามกลุ่มการใช้งาน"] button', { hasText: 'ทั้งหมด' }).click();
    await expect(page.getByText('11 บท', { exact: true })).toBeVisible();

    for (const num of ['04', '05', '07', '08', '10', '11']) {
      await page.locator('nav[aria-label="สารบัญคู่มือการใช้งาน"] button', { hasText: num }).first().click();
      await expect(page.getByText(`บทที่ ${num}`)).toBeVisible();
      await expect(page.getByText('สิ่งที่ต้องรู้ในบทนี้')).toBeVisible();
      const shotImg = page.locator('article img[src^="/guide/"]').first();
      await expect(shotImg).toBeVisible();
      await expect.poll(() => shotImg.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
    }
    await page.locator('nav[aria-label="สารบัญคู่มือการใช้งาน"] button', { hasText: '04' }).first().click();
    await expect(page.getByText('ประเภทข้อความที่ลูกค้าส่งเข้ามาทาง LINE OA และวิธีแสดงผลใน Inbox')).toBeVisible();
    await page.locator('nav[aria-label="สารบัญคู่มือการใช้งาน"] button', { hasText: '07' }).first().click();
    await expect(page.getByText('คอลัมน์ที่เลือกส่งออกได้ในไฟล์ CSV รายชื่อลูกค้า (13 คอลัมน์)')).toBeVisible();
    await page.locator('nav[aria-label="สารบัญคู่มือการใช้งาน"] button', { hasText: '10' }).first().click();
    await expect(page.getByText('รายละเอียดสิทธิ์ทีมแอดมินทั้ง 11 รายการ (Granular RBAC Permissions)')).toBeVisible();
    await page.locator('nav[aria-label="สารบัญคู่มือการใช้งาน"] button', { hasText: '11' }).first().click();

    // Step-Synced Gallery navigation (Step 1 -> Step 4) + Mobile view + Lightbox
    await page.locator('[aria-label="เลือกดูภาพตามขั้นตอน"] button', { hasText: '4' }).click();
    await page.locator('[aria-label="สลับภาพประกอบคอมพิวเตอร์หรือมือถือสำหรับบทนี้"] button', { hasText: 'มือถือ' }).click();
    const mobileShot = page.locator('article img[src^="/guide/"]').first();
    await expect.poll(() => mobileShot.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'ขยายเต็มจอ' }).click();
    await expect(page.locator('[role="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // Return to Inbox and toggle Dark/Light theme
    await page.locator('aside nav button', { hasText: 'กล่องแชต & คิว' }).first().click();
    const themeBtn = page.getByRole('button', { name: 'สลับธีม Light/Dark' });
    await expect(themeBtn).toBeVisible();

    const initialDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    await themeBtn.click();
    const toggledDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    expect(toggledDark).toBe(!initialDark);

    // Check 1280px laptop viewport & 390px mobile viewport for horizontal overflow (5 tabs fit cleanly without overflow)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(200);
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(desktopOverflow).toBe(false);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(mobileOverflow).toBe(false);

    await page.locator('nav[aria-label="เมนูหลักมือถือ"] button', { hasText: 'ตั้งค่า' }).click();
    await expect(page.getByText('ตั้งค่าระบบ สิทธิ์ และทีมงาน')).toBeVisible();

    expect(pageErrors, `Page errors: ${pageErrors.join('\n')}`).toEqual([]);
    expect(failedResponses, `HTTP 5xx errors: ${failedResponses.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  });

  test('verifies Inbox 2-tier Thai composer, real-time LINE webhook sync, LINE header form button & zero typing:update WS frames', async ({
    page,
    request,
  }) => {
    const wsSentPayloads = [];
    page.on('websocket', (ws) => {
      ws.on('framesent', (frame) => {
        if (typeof frame.payload === 'string') wsSentPayloads.push(frame.payload);
      });
    });

    // 1. Login via UI
    await page.goto(LOCAL_URL, { waitUntil: 'networkidle' });
    await page.locator('input[type="text"], input[name="username"]').first().fill('superadmin');
    await page.locator('input[type="password"]').fill('123456');
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText('เชื่อมต่อแล้ว')).toBeVisible({ timeout: 15_000 });

    // 2. Create temporary LINE OA channel via API and send signed webhook message
    const loginRes = await request.post(`${LOCAL_URL}/api/auth/login`, {
      data: { username: 'superadmin', password: '123456' },
    });
    const { token } = await loginRes.json();
    const secret = 'pw_e2e_line_secret_8888';
    const chRes = await request.post(`${LOCAL_URL}/api/line/channels`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
      data: {
        name: 'OA ทดสอบ Playwright',
        badgeColor: '#058B3E',
        authMode: 'stateless',
        channelId: '2009998881',
        channelSecret: secret,
        skipVerify: true,
      },
    });
    expect(chRes.status()).toBe(201);
    const { channel } = await chRes.json();

    try {
      const uniqueText = `ข้อความเรียลไทม์ LINE ${Date.now()}`;
      const rawBody = JSON.stringify({
        events: [
          {
            type: 'message',
            timestamp: Date.now(),
            replyToken: 'pw_reply_tok_1',
            source: { type: 'user', userId: `U_PW_${Date.now()}` },
            message: { id: `pw_msg_${Date.now()}`, type: 'text', text: uniqueText },
          },
        ],
      });
      const sig = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64');
      const whRes = await request.post(`${LOCAL_URL}/api/webhooks/line/${channel.webhookKey}`, {
        headers: { 'Content-Type': 'application/json', 'X-Line-Signature': sig },
        data: rawBody,
      });
      expect(whRes.status()).toBe(200);

      // 3. Switch to "รอรับแชต" tab and verify the LINE room & message appear in real time without page reload!
      await page.getByRole('button', { name: /รอรับแชต/ }).first().click();
      await expect(page.getByText(uniqueText).first()).toBeVisible({ timeout: 15_000 });
      await page.getByText(uniqueText).first().click();

      // 4. Verify LINE Contact Form button is prominently placed in Thread Header
      await expect(page.getByRole('button', { name: /ส่งฟอร์ม/ }).first()).toBeVisible({ timeout: 10_000 });

      // 5. Accept room & verify 2-tier Thai labeled composer buttons exist & typing emits 0 typing:update frames
      const acceptBtn = page.getByRole('button', { name: /รับแชตเข้ากล่องของฉัน|รับแชตลูกค้า/ }).first();
      await expect(acceptBtn).toBeVisible({ timeout: 10_000 });
      await acceptBtn.click();

      await expect(page.getByRole('button', { name: /แนบรูปภาพ/ }).first()).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('button', { name: /ตอบด่วน/ }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^ส่ง$/ }).first()).toBeVisible();

      // Verify single-row composer toolbar & clean 2-row LINE header on narrow 360px mobile viewport
      await page.setViewportSize({ width: 360, height: 800 });
      await page.waitForTimeout(200);
      const attachBox = await page.getByRole('button', { name: /แนบรูปภาพ/ }).first().boundingBox();
      const sendBox = await page.getByRole('button', { name: /^ส่ง$/ }).first().boundingBox();
      expect(attachBox && sendBox).toBeTruthy();
      expect(Math.abs(sendBox.y - attachBox.y)).toBeLessThanOrEqual(2);
      const mobileChatOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      expect(mobileChatOverflow).toBe(false);
      await page.setViewportSize({ width: 1440, height: 900 });

      const composer = page.locator('textarea').first();
      await composer.click();
      await composer.type('/hello', { delay: 30 });
      await page.keyboard.press('Escape');
      await composer.fill('');

      // Confirm ZERO typing:update WebSocket frames were ever sent
      const typingFrames = wsSentPayloads.filter((p) => p.includes('typing:update'));
      expect(typingFrames).toEqual([]);
    } finally {
      await request.delete(`${LOCAL_URL}/api/line/channels/${channel.id}`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
      });
    }
  });

  test('local /demo mounts widget launcher cleanly and external widget lazy-loads categories/FAQs only on open', async ({
    page,
  }) => {
    const pageErrors = [];
    const consoleErrors = [];
    const demoApiCalls = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        url.includes('/api/settings/public') ||
        url.includes('/api/categories') ||
        url.includes('/api/faqs/public') ||
        url.includes('/api/widget/bootstrap')
      ) {
        demoApiCalls.push(url);
      }
    });

    // 1. /demo injects __ZZCHAT_BOOTSTRAP__, so it should make 0 redundant public API calls on initial load
    await page.goto(`${LOCAL_URL}/demo`, { waitUntil: 'networkidle' });
    const widgetHost = page.locator('#zzchat-widget-host, button').first();
    await expect(widgetHost).toBeVisible({ timeout: 15_000 });
    expect(demoApiCalls, 'Bootstrapped /demo should not re-fetch public APIs at boot').toEqual([]);

    // 2. Embedded host page (without bootstrap): closed launcher must NOT fetch /api/widget/bootstrap, /api/categories or /api/faqs/public
    const passiveApiCalls = [];
    const listener = (req) => {
      const url = req.url();
      if (
        url.includes('/api/settings/public') ||
        url.includes('/api/categories') ||
        url.includes('/api/faqs/public') ||
        url.includes('/api/widget/bootstrap')
      ) {
        passiveApiCalls.push(new URL(url).pathname);
      }
    };
    const embedUrl = `${LOCAL_URL}/__e2e_embed_host__`;
    await page.route(embedUrl, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><script src="${LOCAL_URL}/widget.js"></script></head><body><h1>Embed Host Head Test</h1></body></html>`,
      })
    );
    page.on('request', listener);
    try {
      // First pageview: only /api/settings/public (0 bootstrap/categories/faqs, 0 Google Fonts)
      await page.goto(embedUrl, { waitUntil: 'networkidle' });
      const launcher = page.locator('#zzchat-widget-host button.ed-launcher');
      await expect(launcher).toBeVisible({ timeout: 10_000 });
      expect(passiveApiCalls.filter((p) => p !== '/api/settings/public')).toEqual([]);
      expect(passiveApiCalls.filter((p) => p === '/api/settings/public').length).toBe(1);
      const injectedGoogleFonts = await page.locator('#zzchat-widget-fonts').count();
      expect(injectedGoogleFonts).toBe(0);

      // Second pageview within 10 min: localStorage cache hits -> 0 public API requests at all!
      passiveApiCalls.length = 0;
      await page.goto(embedUrl, { waitUntil: 'networkidle' });
      await expect(launcher).toBeVisible({ timeout: 10_000 });
      expect(passiveApiCalls).toEqual([]);

      // Clicking the floating launcher triggers 1 single unified /api/widget/bootstrap call (instead of 2)
      await launcher.click();
      await expect.poll(() => passiveApiCalls.includes('/api/widget/bootstrap')).toBe(true);
      expect(passiveApiCalls.filter((p) => p === '/api/categories' || p === '/api/faqs/public')).toEqual([]);

      // 3. Pre-chat FAQ tab: customer can open & read FAQ answers BEFORE entering a chat room
      const faqTab = page.locator('#zzchat-widget-host button.ed-pre-tab', { hasText: 'คำถามที่พบบ่อย' });
      await expect(faqTab).toBeVisible({ timeout: 10_000 });
      await faqTab.click();
      const firstFaqBtn = page.locator('#zzchat-widget-host button.ed-pre-faq-q').first();
      await expect(firstFaqBtn).toBeVisible({ timeout: 10_000 });
      await firstFaqBtn.click();
      await expect(page.locator('#zzchat-widget-host .ed-pre-faq-a').first()).toBeVisible();
    } finally {
      page.off('request', listener);
      await page.unroute(embedUrl);
    }

    // 4. Real /demo host page (same local network space -> real WS): start chat, end & leave chat, verify Admin sees resolved status
    await page.goto(`${LOCAL_URL}/demo`, { waitUntil: 'networkidle' });
    const demoLauncher = page.locator('#zzchat-widget-host button.ed-launcher');
    await expect(demoLauncher).toBeVisible({ timeout: 10_000 });
    await demoLauncher.click();

    const uniqueFirst = `ลูกค้าทดสอบ${Date.now().toString().slice(-4)}`;
    await page.locator('#zzchat-widget-host #ed-fn').fill(uniqueFirst);
    await page.locator('#zzchat-widget-host #ed-ln').fill('จบแชต');
    await page.locator('#zzchat-widget-host #ed-phone').fill('0899998888');
    await page.locator('#zzchat-widget-host button.ed-submit').click();

    const exitBtn = page.locator('#zzchat-widget-host button.ed-exit-btn', { hasText: 'ออก' });
    await expect(exitBtn).toBeVisible({ timeout: 10_000 });
    await exitBtn.click();
    const confirmOk = page.locator('#zzchat-widget-host button.ed-confirm-ok', { hasText: 'ยืนยันออกจากห้องแชต' });
    await expect(confirmOk).toBeVisible();
    await confirmOk.click();

    // Widget leaves cleanly back to pre-chat screen with confirmation banner
    await expect(page.locator('#zzchat-widget-host .ed-left-notice')).toContainText('คุณออกจากห้องแชตและจบการสนทนาเรียบร้อยแล้ว', {
      timeout: 10_000,
    });

    // Verify Admin API sees the room resolved with the customer-left system message
    const loginRes = await page.request.post(`${LOCAL_URL}/api/auth/login`, {
      data: { username: 'superadmin', password: '123456' },
    });
    const { token } = await loginRes.json();
    const roomsRes = await page.request.get(`${LOCAL_URL}/api/rooms`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
    });
    const roomsList = await roomsRes.json();
    const endedRoom = roomsList.find((r) => r.customer?.firstName === uniqueFirst);
    expect(endedRoom, 'Expected ended room in Admin room list').toBeTruthy();
    expect(endedRoom.status).toBe('resolved');
    expect(endedRoom.lastMessagePreview).toContain('ออกจากห้องแชต จบการสนทนาแล้ว');

    // 5. P0-1 Ghost Room Prevention: start chat -> admin resolves room -> visitor reloads page -> 0 new queued rooms & 0 WS!
    const ghostFirst = `กันห้องผี${Date.now().toString().slice(-4)}`;
    await page.goto(`${LOCAL_URL}/demo`, { waitUntil: 'networkidle' });
    await page.locator('#zzchat-widget-host button.ed-launcher').click();
    await page.locator('#zzchat-widget-host #ed-fn').fill(ghostFirst);
    await page.locator('#zzchat-widget-host #ed-ln').fill('ทดสอบ');
    await page.locator('#zzchat-widget-host #ed-phone').fill('0812345678');
    await page.locator('#zzchat-widget-host button.ed-submit').click();
    await expect(page.locator('#zzchat-widget-host button.ed-exit-btn')).toBeVisible({ timeout: 10_000 });

    const beforeRooms = await (
      await page.request.get(`${LOCAL_URL}/api/rooms`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
      })
    ).json();
    const ghostRoom = beforeRooms.find((r) => r.customer?.firstName === ghostFirst);
    expect(ghostRoom).toBeTruthy();

    // Admin resolves the room while customer still holds token in localStorage
    const resResolve = await page.request.post(`${LOCAL_URL}/api/rooms/${ghostRoom.id}/resolve`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
    });
    expect(resResolve.status()).toBe(200);

    // Track WS connections on reload — after admin resolved, reloading page must NOT open WS or create a ghost room!
    let wsOpenedAfterResolve = 0;
    const onWs = () => {
      wsOpenedAfterResolve++;
    };
    page.on('websocket', onWs);
    try {
      await page.goto(`${LOCAL_URL}/demo`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
    } finally {
      page.off('websocket', onWs);
    }
    expect(wsOpenedAfterResolve).toBe(0);

    const afterRooms = await (
      await page.request.get(`${LOCAL_URL}/api/rooms`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ZZChat' },
      })
    ).json();
    const ghostRoomsAfter = afterRooms.filter((r) => r.customer?.firstName === ghostFirst);
    expect(ghostRoomsAfter.length).toBe(1);
    expect(ghostRoomsAfter[0].status).toBe('resolved');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('Staging Public Surface Audit (Non-intrusive, No Turnstile Bypass)', () => {
  test.skip(process.env.RUN_STAGING_E2E !== '1', 'Set RUN_STAGING_E2E=1 to audit live staging URLs after deployment');
  test('staging.zzchat.xyz login page renders cleanly in Light & Dark modes with zero console errors', async ({
    page,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(STAGING_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: 15_000 });

    const themeBtn = page.getByRole('button', { name: /สลับธีม/i }).first();
    if (await themeBtn.isVisible().catch(() => false)) {
      await themeBtn.click();
      await page.waitForTimeout(200);
    }
    expect(pageErrors).toEqual([]);
  });

  test('demo-staging.zzchat.xyz loads cross-origin widget launcher & opens pre-chat UI cleanly', async ({
    page,
  }) => {
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(DEMO_STAGING_URL, { waitUntil: 'networkidle' });

    // Confirm cross-origin widget script mounted its launcher button
    const widgetHost = page.locator('#zzchat-widget-root, [data-zzchat-widget], button').first();
    await expect(widgetHost).toBeVisible({ timeout: 15_000 });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
