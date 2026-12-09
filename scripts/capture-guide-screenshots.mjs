#!/usr/bin/env node
/**
 * ZZChat Automated User Guide Screenshot & Bounding-Box Capture Script
 *
 * Captures real Light-Mode screenshots (Desktop 1280x800 + Mobile 390x844) of all 11 chapters
 * (44 steps) directly from the live local Wrangler dev server using Playwright Chromium,
 * measures pixel-accurate % bounding boxes for interactive step highlights, encodes crisp WebP
 * assets into `public/guide/`, and writes `src/components/guide/guideScreenshots.generated.ts`.
 *
 * Usage:
 *   npm run guide:screenshots
 *
 * Safe for Local only (--local D1). Cleans up temporary demo LINE OA / broadcast rows on exit.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');

const ROOT = process.cwd();
const WRANGLER_BIN = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const OUT_DIR = path.join(ROOT, 'public', 'guide');
const MANIFEST_PATH = path.join(ROOT, 'src', 'components', 'guide', 'guideScreenshots.generated.ts');
const BASE_URL = process.env.GUIDE_BASE_URL || 'http://127.0.0.1:8787';

const DESKTOP_VP = { width: 1280, height: 800 };
const MOBILE_VP = { width: 390, height: 844 };

const DEMO_CH1 = 'line_ch_guide_shop';
const DEMO_CH2 = 'line_ch_guide_sales';
const DEMO_CUST = 'cust_guide_line_somchai';
const DEMO_ROOM = 'room_guide_line_live';

function runWranglerD1Local(sql) {
  const tmpFile = path.join(os.tmpdir(), `zzchat-guide-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    return execFileSync(
      process.execPath,
      [WRANGLER_BIN, 'd1', 'execute', 'DB', '--local', '--file', tmpFile, '--json'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  }
}

function getLocalWidgetSigningSecret() {
  const readSecret = () => {
    try {
      const raw = runWranglerD1Local("SELECT value FROM app_meta WHERE key = 'widget_hmac_secret' LIMIT 1;");
      const parsed = JSON.parse(raw);
      const val = parsed?.[0]?.results?.[0]?.value;
      if (typeof val === 'string' && val.length >= 16) return val;
    } catch {
      // ignore
    }
    return '';
  };

  let secret = readSecret();
  if (!secret) {
    const generated = crypto.randomBytes(32).toString('hex');
    runWranglerD1Local(
      `INSERT OR IGNORE INTO app_meta (key, value) VALUES ('widget_hmac_secret', '${generated}');`
    );
    secret = readSecret() || generated;
  }
  return secret;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signLineFormTokenNode(masterSecret, { customerId, roomId, channelId }) {
  const now = Date.now();
  const payload = {
    cid: customerId,
    rid: roomId,
    chid: channelId,
    iat: now,
    exp: now + 24 * 60 * 60 * 1000,
  };
  const payloadB64 = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = crypto
    .createHmac('sha256', Buffer.from(`line-form:${masterSecret}`, 'utf8'))
    .update(payloadB64, 'utf8')
    .digest();
  return `${payloadB64}.${b64url(sig)}`;
}

async function isServerReady(url) {
  try {
    const res = await fetch(`${url}/api/settings/public`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureLocalServer() {
  if (await isServerReady(BASE_URL)) {
    console.log(`[guide] Reusing existing local server at ${BASE_URL}`);
    return null;
  }
  console.log('[guide] Starting local wrangler dev server...');
  const child = spawn(process.execPath, [WRANGLER_BIN, 'dev', '--local', '--port', '8787'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    if (await isServerReady(BASE_URL)) {
      console.log(`[guide] Local server ready at ${BASE_URL}`);
      return child;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  child.kill('SIGKILL');
  throw new Error('Local wrangler dev server did not start in time');
}

function seedLocalGuideDemoData() {
  const now = Date.now();
  const ym = new Date().toISOString().slice(0, 7);
  const replyExp = now + 48 * 1000;
  const sql = `
    INSERT OR REPLACE INTO line_channels (
      id, name, badge_color, enabled, auth_mode, channel_id,
      channel_secret_enc, channel_secret_hint, access_token_enc, access_token_hint,
      webhook_key, public_origin, default_category_id, welcome_on_follow, send_offline_auto_reply,
      bot_user_id, bot_basic_id, bot_display_name, bot_picture_url, bot_chat_mode, bot_mark_as_read_mode,
      account_type, webhook_active, webhook_endpoint_verified, webhook_endpoint_url,
      last_verified_at, last_webhook_at, last_error,
      quota_type, quota_limit, quota_used, quota_updated_at,
      monthly_reply_saved_count, monthly_reply_saved_ym, updated_by_admin_id, created_at, updated_at
    ) VALUES
    (
      '${DEMO_CH1}', 'ร้านหลัก', '#058B3E', 1, 'stateless', '2006543210',
      'enc_demo', '••••9a2f', '', '',
      'whk_guide_shop_demo', 'https://chat.example.com', 'cat_general', 1, 1,
      'Ubot_guide_shop', '@zzshop', 'ZZChat Official', '', 'bot', 'manual',
      'unverified', 1, 1, 'https://chat.example.com/api/webhooks/line/whk_guide_shop_demo',
      ${now - 60000}, ${now - 30000}, '',
      'limited', 1000, 140, ${now - 60000},
      386, '${ym}', 'adm_pim', ${now - 86400000}, ${now - 60000}
    ),
    (
      '${DEMO_CH2}', 'ฝ่ายขาย', '#0284C7', 1, 'stateless', '2006543211',
      'enc_demo', '••••4c1e', '', '',
      'whk_guide_sales_demo', 'https://chat.example.com', 'cat_order', 0, 1,
      'Ubot_guide_sales', '@zzsales', 'ZZChat Sales', '', 'chat', 'manual',
      'verified', 0, 1, 'https://chat.example.com/api/webhooks/line/whk_guide_sales_demo',
      ${now - 120000}, NULL, '',
      'limited', 5000, 820, ${now - 120000},
      192, '${ym}', 'adm_pim', ${now - 43200000}, ${now - 120000}
    );

    INSERT OR REPLACE INTO customers (
      id, first_name, last_name, phone, normalized_phone, normalized_full_name,
      channel_type, line_channel_id, line_user_id, line_display_name, avatar_url,
      line_follow_status, line_followed_at, profile_name_verified, notes, created_at, last_seen_at
    ) VALUES (
      '${DEMO_CUST}', 'Somchai', '', '', '', 'somchai',
      'line', '${DEMO_CH1}', 'U_guide_somchai_01', 'Somchai (LINE)', NULL,
      'following', ${now - 3600000}, 0, 'ลูกค้าสนใจแพ็กเกจรายปี', ${now - 3600000}, ${now - 15000}
    );

    INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES
      ('${DEMO_CUST}', 'tag_vip', ${now});

    INSERT OR REPLACE INTO rooms (
      id, customer_id, category_id, assigned_admin_id, status,
      channel_type, line_channel_id, line_reply_token, line_reply_token_expires_at, line_reply_token_used,
      created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin
    ) VALUES (
      '${DEMO_ROOM}', '${DEMO_CUST}', 'cat_order', 'adm_pim', 'active',
      'line', '${DEMO_CH1}', 'demo_reply_token_active', ${replyExp}, 0,
      ${now - 240000}, ${now - 180000}, NULL, ${now - 15000},
      'สวัสดีครับ ชื่อ สมชาย ใจดี เบอร์ 081-234-5678 สนใจสั่งซื้อแพ็กเกจครับ', 0
    );

    INSERT OR REPLACE INTO messages (
      id, room_id, customer_id, sender_type, sender_id, sender_name,
      content, channel_type, line_delivery_method, created_at
    ) VALUES
    (
      'msg_guide_l1', '${DEMO_ROOM}', '${DEMO_CUST}', 'customer', '${DEMO_CUST}', 'Somchai (LINE)',
      'สวัสดีครับ สอบถามแพ็กเกจร้านค้าหน่อยครับ', 'line', NULL, ${now - 200000}
    ),
    (
      'msg_guide_l2', '${DEMO_ROOM}', '${DEMO_CUST}', 'admin', 'adm_pim', 'แอดมินพิม',
      'สวัสดีครับ ยินดีให้บริการครับ รบกวนแจ้งชื่อและเบอร์ติดต่อกลับเพื่อให้ทีมงานบันทึกประวัติลูกค้าให้ครับ',
      'line', 'reply', ${now - 120000}
    ),
    (
      'msg_guide_l3', '${DEMO_ROOM}', '${DEMO_CUST}', 'customer', '${DEMO_CUST}', 'Somchai (LINE)',
      'สวัสดีครับ ชื่อ สมชาย ใจดี เบอร์ 081-234-5678 สนใจสั่งซื้อแพ็กเกจครับ', 'line', NULL, ${now - 15000}
    ),
    (
      'msg_guide_note1', 'room_wichai_active', 'cust_wichai', 'internal', 'adm_pim', 'แอดมินพิม',
      '@แอดมินกานต์ ฝากเช็กเรื่อง CSP header ให้ลูกค้าท่านนี้ด้วยนะครับ', 'web', NULL, ${now - 100000}
    );

    INSERT OR REPLACE INTO line_broadcasts (
      id, line_channel_id, mode, target_tag_ids_json, messages_json,
      estimated_recipients, sent_recipients, failed_chunks, total_chunks, completed_chunks, status, retry_key,
      error_message, created_by_admin_id, created_at, completed_at
    ) VALUES
    (
      'bc_guide_1', '${DEMO_CH1}', 'multicast', '["tag_vip"]',
      '[{"id":"b1","type":"text","content":"โปรโมชั่นพิเศษลูกค้า VIP ลด 20% วันนี้วันเดียว!"}]',
      320, 320, 0, 1, 1, 'completed', 'rk_guide_1', '', 'adm_pim', ${now - 7200000}, ${now - 7195000}
    ),
    (
      'bc_guide_2', '${DEMO_CH1}', 'broadcast', '[]',
      '[{"id":"b2","type":"text","content":"แจ้งอัปเดตเวลาทำการใหม่ เปิดบริการทุกวัน 09:00-20:00 น."}]',
      850, 850, 0, 1, 1, 'completed', 'rk_guide_2', '', 'adm_pim', ${now - 86400000}, ${now - 86390000}
    );
  `;
  runWranglerD1Local(sql);
}

function cleanupLocalGuideDemoData() {
  const sql = `
    DELETE FROM line_broadcasts WHERE id IN ('bc_guide_1', 'bc_guide_2');
    DELETE FROM messages WHERE id IN ('msg_guide_l1', 'msg_guide_l2', 'msg_guide_l3', 'msg_guide_note1') OR customer_id IN (SELECT id FROM customers WHERE normalized_phone = '0891112222');
    DELETE FROM rooms WHERE id = '${DEMO_ROOM}' OR customer_id IN (SELECT id FROM customers WHERE normalized_phone = '0891112222');
    DELETE FROM customer_tags WHERE customer_id = '${DEMO_CUST}' OR customer_id IN (SELECT id FROM customers WHERE normalized_phone = '0891112222');
    DELETE FROM customers WHERE id = '${DEMO_CUST}' OR normalized_phone = '0891112222';
    DELETE FROM line_channels WHERE id IN ('${DEMO_CH1}', '${DEMO_CH2}');
  `;
  try {
    runWranglerD1Local(sql);
  } catch (err) {
    console.warn('[guide] Cleanup warning:', err.message);
  }
}

async function createWebpEncoder(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent('<html><body></body></html>');
  return {
    async encode(pngBuffer, quality = 0.86) {
      const b64 = pngBuffer.toString('base64');
      const webpDataUrl = await page.evaluate(
        async ({ src, q }) => {
          const img = new Image();
          img.src = `data:image/png;base64,${src}`;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx2d = canvas.getContext('2d');
          ctx2d.drawImage(img, 0, 0);
          return canvas.toDataURL('image/webp', q);
        },
        { src: b64, q: quality }
      );
      const base64Part = webpDataUrl.split(',')[1];
      return Buffer.from(base64Part, 'base64');
    },
    async close() {
      await ctx.close();
    },
  };
}

async function measureBox(page, locator, vp, padPx = 4) {
  try {
    const box = await locator.first().boundingBox({ timeout: 3000 });
    if (!box || box.width <= 0 || box.height <= 0) return null;
    const x1 = Math.max(0, box.x - padPx);
    const y1 = Math.max(0, box.y - padPx);
    const x2 = Math.min(vp.width, box.x + box.width + padPx);
    const y2 = Math.min(vp.height, box.y + box.height + padPx);
    if (x2 <= x1 || y2 <= y1) return null;
    return {
      x: Number(((x1 / vp.width) * 100).toFixed(2)),
      y: Number(((y1 / vp.height) * 100).toFixed(2)),
      w: Number((((x2 - x1) / vp.width) * 100).toFixed(2)),
      h: Number((((y2 - y1) / vp.height) * 100).toFixed(2)),
    };
  } catch {
    return null;
  }
}

async function unionBoxes(page, locators, vp, padPx = 4) {
  const boxes = [];
  for (const loc of locators) {
    const b = await measureBox(page, loc, vp, 0);
    if (b) boxes.push(b);
  }
  if (boxes.length === 0) return null;
  const minX = Math.max(0, Math.min(...boxes.map((b) => b.x)) - (padPx / vp.width) * 100);
  const minY = Math.max(0, Math.min(...boxes.map((b) => b.y)) - (padPx / vp.height) * 100);
  const maxX = Math.min(100, Math.max(...boxes.map((b) => b.x + b.w)) + (padPx / vp.width) * 100);
  const maxY = Math.min(100, Math.max(...boxes.map((b) => b.y + b.h)) + (padPx / vp.height) * 100);
  return {
    x: Number(minX.toFixed(2)),
    y: Number(minY.toFixed(2)),
    w: Number((maxX - minX).toFixed(2)),
    h: Number((maxY - minY).toFixed(2)),
  };
}

async function loginLightMode(page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('zzchat_theme', 'light');
    } catch {}
  });
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.locator('input[type="text"], input[name="username"]').first().fill('superadmin');
  await page.locator('input[type="password"]').fill('123456');
  await page.locator('button[type="submit"]').click();
  await page.waitForSelector('header', { timeout: 15000 });
  await page.waitForTimeout(700);
}

async function goNav(page, device, desktopLabel, mobileLabel) {
  if (device === 'desktop') {
    await page.locator('aside nav button', { hasText: desktopLabel }).first().click();
  } else {
    await page.locator('nav[aria-label="เมนูหลักมือถือ"] button', { hasText: mobileLabel }).first().click();
  }
  await page.waitForTimeout(450);
}

async function captureDevice(browser, encoder, device, hashToFile, manifest, lineFormUrl) {
  const vp = device === 'desktop' ? DESKTOP_VP : MOBILE_VP;
  const ctx = await browser.newContext({
    viewport: vp,
    colorScheme: 'light',
    deviceScaleFactor: device === 'desktop' ? 1 : 2,
  });
  const page = await ctx.newPage();

  const record = async (chapterId, pin, highlightBox) => {
    await page.waitForTimeout(220);
    const png = await page.screenshot({ type: 'png' });
    const webp = await encoder.encode(png, 0.85);
    const hash = crypto.createHash('sha1').update(webp).digest('hex').slice(0, 10);
    let relPath = hashToFile.get(hash);
    if (!relPath) {
      const fileName = `${chapterId}-${pin}-${device}.webp`;
      fs.writeFileSync(path.join(OUT_DIR, fileName), webp);
      relPath = `/guide/${fileName}`;
      hashToFile.set(hash, relPath);
    }
    if (!manifest[chapterId]) manifest[chapterId] = {};
    if (!manifest[chapterId][pin]) manifest[chapterId][pin] = {};
    manifest[chapterId][pin][device] = {
      src: relPath,
      width: vp.width,
      height: vp.height,
      ...(highlightBox ? { highlight: highlightBox } : {}),
    };
    console.log(`  [${device}] ${chapterId} #${pin} -> ${relPath}${highlightBox ? ` (${highlightBox.x}%,${highlightBox.y}%)` : ''}`);
  };

  try {
    // -----------------------------------------------------------------------
    // CHAPTER 01: login-profile
    // -----------------------------------------------------------------------
    await page.addInitScript(() => {
      try {
        localStorage.setItem('zzchat_theme', 'light');
      } catch {}
    });
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.locator('input[type="text"], input[name="username"]').first().fill('superadmin');
    await page.locator('input[type="password"]').fill('••••••');
    await record('login-profile', 1, await measureBox(page, page.locator('form'), vp, 10));

    // Actually login
    await page.locator('input[type="password"]').fill('123456');
    await page.locator('button[type="submit"]').click();
    await page.waitForSelector('header', { timeout: 15000 });
    await page.waitForTimeout(900);

    // Pin 2: Top Bar & Navigation
    await record(
      'login-profile',
      2,
      device === 'desktop'
        ? await measureBox(page, page.locator('header'), vp, 2)
        : await measureBox(page, page.locator('nav[aria-label="เมนูหลักมือถือ"]'), vp, 2)
    );

    // Pin 3: Profile Modal (ข้อมูล & ชื่อนามแฝง)
    await page.locator('header button[title="จัดการชื่อนามแฝงและบัญชี"]').click();
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await page.waitForTimeout(250);
    await record('login-profile', 3, await measureBox(page, page.locator('#profile-display-name'), vp, 8));

    // Pin 4: Profile Modal (เปลี่ยนรหัสผ่าน)
    await page.locator('[role="dialog"] button', { hasText: 'เปลี่ยนรหัสผ่าน' }).click();
    await page.waitForTimeout(200);
    await record('login-profile', 4, await measureBox(page, page.locator('[role="dialog"] form'), vp, 8));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // -----------------------------------------------------------------------
    // CHAPTER 02: inbox-handoff
    // -----------------------------------------------------------------------
    await page.locator('button', { hasText: 'รอรับแชต' }).first().click();
    await page.waitForTimeout(300);
    await record(
      'inbox-handoff',
      1,
      device === 'desktop'
        ? await measureBox(page, page.locator('main aside').first(), vp, 2)
        : await measureBox(page, page.locator('main aside').first(), vp, 2)
    );

    // Pin 2: Queued room (สุดา รัตนโชติ)
    await page.locator('main aside button', { hasText: 'สุดา รัตนโชติ' }).first().click();
    await page.waitForTimeout(350);
    await record(
      'inbox-handoff',
      2,
      await measureBox(page, page.getByRole('button', { name: /รับแชตเข้ากล่องของฉัน|รับแชตลูกค้า|รับแชต/ }).last(), vp, 8)
    );

    // Back on mobile to select active room วิชัย เจริญกิจ
    if (device === 'mobile') {
      await page.locator('button[aria-label="กลับไปยังรายการแชท"]').click();
      await page.waitForTimeout(200);
    }
    await page.locator('main aside button', { hasText: 'ของฉัน' }).first().click();
    await page.waitForTimeout(300);
    await page.locator('main aside button', { hasText: 'วิชัย เจริญกิจ' }).first().click();
    await page.waitForTimeout(450);

    // Pin 3: 2-Tier Composer + Canned Responses (/) popover open
    const composerArea = page.locator('textarea').first();
    await composerArea.click();
    await composerArea.fill('/hello');
    await page.waitForTimeout(250);
    await record(
      'inbox-handoff',
      3,
      await unionBoxes(
        page,
        [
          page.locator('button', { hasText: 'ตอบลูกค้า' }).first(),
          page.locator('button', { hasText: 'แนบรูปภาพ' }).first(),
          page.locator('button', { hasText: 'ส่ง' }).last(),
        ],
        vp,
        8
      )
    );
    await composerArea.fill('');
    await page.waitForTimeout(150);

    // Pin 4: Handoff & Resolve
    if (device === 'desktop') {
      await record(
        'inbox-handoff',
        4,
        await unionBoxes(
          page,
          [
            page.locator('button[title="โอนแชต"]').first(),
            page.locator('button[title="ปิดเคส"]').first(),
            page.locator('button[aria-label="ข้อมูลลูกค้าและเครื่องมือ"]').first(),
          ],
          vp,
          6
        )
      );
    } else {
      await page.locator('button[aria-label="ข้อมูลลูกค้าและเครื่องมือ"]').click();
      await page.waitForSelector('text=ข้อมูลลูกค้าและเครื่องมือแชท', { timeout: 5000 });
      await page.waitForTimeout(250);
      await record('inbox-handoff', 4, await measureBox(page, page.locator('text=ข้อมูลลูกค้าและเครื่องมือแชท').locator('..').locator('..'), vp, 2));
      await page.locator('button[aria-label="ปิดหน้าต่างข้อมูลลูกค้า"]').click();
      await page.waitForTimeout(200);
    }

    // -----------------------------------------------------------------------
    // CHAPTER 03: sound-mute-pin
    // -----------------------------------------------------------------------
    if (device === 'mobile') {
      await page.locator('button[aria-label="กลับไปยังรายการแชท"]').click();
      await page.waitForTimeout(250);
    }
    await page.locator('button[aria-label="ตั้งค่าเสียงแจ้งเตือน"]').click();
    await page.waitForTimeout(250);
    await record('sound-mute-pin', 1, await measureBox(page, page.locator('text=เสียงแจ้งเตือนเบราว์เซอร์').locator('..').locator('..'), vp, 6));
    await record(
      'sound-mute-pin',
      2,
      await unionBoxes(
        page,
        [
          page.locator('button', { hasText: 'เสียงกริ่ง' }).first(),
          page.locator('button', { hasText: 'เสียงบริ๊ง' }).first(),
        ],
        vp,
        6
      )
    );
    // Close sound menu
    await page.locator('button[aria-label="ตั้งค่าเสียงแจ้งเตือน"]').click();
    await page.waitForTimeout(200);

    if (device === 'mobile') {
      await page.locator('main aside button', { hasText: 'วิชัย เจริญกิจ' }).first().click();
      await page.waitForTimeout(350);
    }
    // Pin 3: Per-room mute bell button in Thread Header
    await record(
      'sound-mute-pin',
      3,
      await measureBox(page, page.locator('button[aria-label*="ปิดเสียงแจ้งเตือนแชตนี้"], button[aria-label*="เปิดเสียงแจ้งเตือนแชตนี้"]').first(), vp, 8)
    );

    // Pin 4: Pin button inside Info Drawer (works cleanly on both 1280px & 390px!)
    await page.locator('button[aria-label="ข้อมูลลูกค้าและเครื่องมือ"]').click();
    await page.waitForSelector('text=ข้อมูลลูกค้าและเครื่องมือแชท', { timeout: 5000 });
    await page.waitForTimeout(250);
    await record('sound-mute-pin', 4, await measureBox(page, page.locator('button[aria-label*="ปักหมุด"]:visible').first(), vp, 8));
    await page.locator('button[aria-label="ปิดหน้าต่างข้อมูลลูกค้า"]').click();
    await page.waitForTimeout(200);

    // -----------------------------------------------------------------------
    // CHAPTER 04: line-inbox (refresh Smart Reply expiry to ~47s right before opening!)
    // -----------------------------------------------------------------------
    runWranglerD1Local(`UPDATE rooms SET line_reply_token_expires_at = ${Date.now() + 47000}, line_reply_token_used = 0 WHERE id = '${DEMO_ROOM}';`);
    if (device === 'mobile') {
      await page.locator('button[aria-label="กลับไปยังรายการแชท"]').click();
      await page.waitForTimeout(250);
    }
    // Pin 1: Channel Filter + LINE OA room row
    await record(
      'line-inbox',
      1,
      await unionBoxes(
        page,
        [
          page.locator('select[aria-label="กรองตามช่องทางติดต่อ"]').first(),
          page.locator('main aside button', { hasText: 'Somchai' }).first(),
        ],
        vp,
        6
      )
    );

      // Open LINE room (Somchai) — reload room detail so refreshed ~47s countdown displays
      await page.locator('main aside button', { hasText: 'Somchai' }).first().click();
      await page.waitForTimeout(550);

    // Pin 2: Smart Reply countdown strip
    await record(
      'line-inbox',
      2,
      await measureBox(page, page.locator('text=/ตอบฟรี \\(Reply API\\)|Push API/').first(), vp, 8)
    );

    // Pin 3: Send LINE Contact Form button (Desktop header / Mobile Row 2 bar)
    await record(
      'line-inbox',
      3,
      await measureBox(page, page.locator('button:visible', { hasText: /ส่งฟอร์มขอชื่อ-เบอร์|ส่งฟอร์มอีกครั้ง/ }).first(), vp, 8)
    );

    // Pin 4: Auto-Detect Contact Banner + 1-Click Bubble Tag buttons
    await record(
      'line-inbox',
      4,
      await measureBox(page, page.locator('text=พบข้อมูลในแชต:').locator('..').locator('..'), vp, 6)
    );

    // Exit mobile chat thread before switching main nav tabs
    if (device === 'mobile') {
      await page.locator('button[aria-label="กลับไปยังรายการแชท"]').click();
      await page.waitForTimeout(250);
    }

    // -----------------------------------------------------------------------
    // CHAPTER 05: line-broadcast
    // -----------------------------------------------------------------------
    await goNav(page, device, 'บรอดแคสต์ LINE', 'บรอดแคสต์');
    await page.waitForTimeout(450);

    // Select Multicast & VIP tag so audience preview + composer look realistic
    await page.locator('button:visible', { hasText: 'Multicast — ส่งเจาะจงตามแท็กลูกค้า' }).click();
    await page.waitForTimeout(250);
    const vipTagBtn = page.locator('button:visible', { hasText: 'VIP' }).first();
    if (await vipTagBtn.isVisible().catch(() => false)) {
      await vipTagBtn.click();
      await page.waitForTimeout(250);
    }
    const bcTextarea = page.locator('textarea:visible').first();
    await bcTextarea.fill('โปรโมชั่นพิเศษลูกค้า VIP ลด 20% สำหรับสมาชิกทุกท่านวันนี้ครับ!');
    await page.waitForTimeout(250);

    // Pin 1: Top of Broadcast page (OA selector + mode)
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await record(
      'line-broadcast',
      1,
      await measureBox(page, page.locator('h2:visible', { hasText: '1. เลือกบัญชี LINE OA' }).locator('..').locator('..'), vp, 6)
    );

    // Pin 2: 5-Block Composer + Live LINE Mobile Preview
    await page.locator('h2:visible', { hasText: '3. สร้างเนื้อหาบรอดแคสต์' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record(
      'line-broadcast',
      2,
      await measureBox(page, page.locator('h2:visible', { hasText: '3. สร้างเนื้อหาบรอดแคสต์' }).locator('..').locator('..').locator('..'), vp, 6)
    );

    // Pin 3: Send Test & Send Multicast/Broadcast action buttons
    const testSendBtn = page.locator('button:visible', { hasText: 'ส่งทดสอบเข้า LINE ตัวเอง' }).first();
    await testSendBtn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await record(
      'line-broadcast',
      3,
      await unionBoxes(
        page,
        [
          testSendBtn,
          page.locator('button:visible', { hasText: /ส่ง Broadcast|ส่ง Multicast/ }).first(),
        ],
        vp,
        8
      )
    );

    // Pin 4: Broadcast History
    const histHeading = page.locator('h2:visible', { hasText: 'ประวัติการส่งบรอดแคสต์' }).first();
    await histHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('line-broadcast', 4, await measureBox(page, histHeading.locator('..').locator('..').locator('..'), vp, 4));

    // -----------------------------------------------------------------------
    // CHAPTER 06: line-settings
    // -----------------------------------------------------------------------
    await goNav(page, device, 'ตั้งค่าระบบ & FAQ', 'ตั้งค่า');
    await page.locator('button:visible', { hasText: 'เชื่อมต่อ LINE OA' }).first().click();
    await page.waitForTimeout(500);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);

    // Pin 1: Add LINE OA button & 4-step guide
    await record(
      'line-settings',
      1,
      await measureBox(page, page.locator('button:visible', { hasText: /เพิ่มการเชื่อมต่อ LINE OA|เริ่มเชื่อมต่อ LINE OA/ }).first(), vp, 8)
    );

    // Pin 2: Webhook URL & Auto-Sync column
    const webhookHeading = page.locator('text=Webhook URL ประจำบัญชีนี้ >> visible=true').first();
    await webhookHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('line-settings', 2, await measureBox(page, webhookHeading.locator('..').locator('..'), vp, 6));

    // Pin 3: 4-Point Health Checklist & Monthly Quota
    const quotaHeading = page.locator('text=โควต้าข้อความเดือนนี้ >> visible=true').first();
    await quotaHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('line-settings', 3, await measureBox(page, quotaHeading.locator('..').locator('..'), vp, 6));

    // Pin 4: Card Header Action buttons (ทดสอบการเชื่อมต่อ / Power / Pencil / Trash)
    const verifyBtn = page.locator('button:visible', { hasText: 'ทดสอบการเชื่อมต่อ' }).first();
    await verifyBtn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('line-settings', 4, await measureBox(page, verifyBtn.locator('..'), vp, 6));

    // -----------------------------------------------------------------------
    // CHAPTER 07: customers-export
    // -----------------------------------------------------------------------
    await goNav(page, device, 'รายชื่อลูกค้า', 'ลูกค้า');
    await page.waitForTimeout(500);

    // Pin 1: Search & 3 Filters
    await record(
      'customers-export',
      1,
      await measureBox(page, page.locator('input[placeholder*="ค้นหาชื่อ-สกุล"]:visible').locator('..').locator('..'), vp, 6)
    );

    // Open customer detail (สมชาย ใจดี)
    if (device === 'desktop') {
      await page.locator('table:visible tbody tr', { hasText: 'สมชาย ใจดี' }).first().click();
    } else {
      await page.locator('main button:visible', { hasText: 'สมชาย ใจดี' }).first().click();
    }
    await page.waitForTimeout(500);

    // Pin 2: Customer History Timeline
    await record('customers-export', 2, await measureBox(page, page.locator('main .overflow-y-auto:visible').last(), vp, 4));

    // Pin 3: Edit Customer + Tags + Open in Inbox
    await record(
      'customers-export',
      3,
      await unionBoxes(
        page,
        [
          page.locator('button:visible', { hasText: 'แก้ไขข้อมูล' }).first(),
          page.locator('button:visible', { hasText: 'เปิดใน Inbox' }).first(),
        ],
        vp,
        8
      )
    );

    // Close detail on mobile/laptop to click Export CSV button
    const backBtnCust = page.locator('button[aria-label="กลับไปหน้ารายชื่อลูกค้า"]:visible');
    if (await backBtnCust.isVisible().catch(() => false)) {
      await backBtnCust.click();
      await page.waitForTimeout(250);
    }
    await page.locator('button:visible', { hasText: 'ส่งออก CSV' }).first().click();
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await page.waitForTimeout(250);
    await record('customers-export', 4, await measureBox(page, page.locator('[role="dialog"] > div').first(), vp, 4));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // -----------------------------------------------------------------------
    // CHAPTER 08: analytics-report
    // -----------------------------------------------------------------------
    await goNav(page, device, 'สถิติซัพพอร์ต', 'สถิติ');
    await page.waitForTimeout(600);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);

    // Pin 1: Date Range Filter & Export CSV
    await record(
      'analytics-report',
      1,
      await unionBoxes(
        page,
        [
          page.locator('button:visible', { hasText: '7 วันล่าสุด' }).first(),
          page.locator('button:visible', { hasText: 'ส่งออก CSV' }).first(),
        ],
        vp,
        8
      )
    );

    // Pin 2: 4 KPI Cards & Hourly Chart
    await record(
      'analytics-report',
      2,
      await unionBoxes(
        page,
        [
          page.locator('text=แชตทั้งหมดในช่วงนี้ >> visible=true').locator('..'),
          page.locator('h2:visible', { hasText: /ปริมาณแชตตาม/ }).locator('..').locator('..').locator('..'),
        ],
        vp,
        6
      )
    );

    // Pin 3: Channel Breakdown & Category Breakdown
    const chHeading = page.locator('h2:visible', { hasText: 'แยกตามช่องทางติดต่อ' }).first();
    await chHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('analytics-report', 3, await measureBox(page, chHeading.locator('..').locator('..'), vp, 6));

    // Pin 4: Agent Workload Table
    const agentHeading = page.locator('h2:visible', { hasText: 'ภาระงานและผลงานเจ้าหน้าที่ซัพพอร์ต' }).first();
    await agentHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await record('analytics-report', 4, await measureBox(page, agentHeading.locator('..').locator('..'), vp, 4));

    // -----------------------------------------------------------------------
    // CHAPTER 09: faq-canned-organize
    // -----------------------------------------------------------------------
    await goNav(page, device, 'ตั้งค่าระบบ & FAQ', 'ตั้งค่า');
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);

    // Pin 1: FAQ tab
    await page.locator('button:visible', { hasText: 'คำถามที่พบบ่อย (FAQ)' }).first().click();
    await page.waitForTimeout(350);
    await record('faq-canned-organize', 1, await measureBox(page, page.locator('button:visible', { hasText: /เพิ่มคำถามที่พบบ่อย/ }).first(), vp, 8));

    // Pin 2: Canned Responses tab
    await page.locator('button:visible', { hasText: 'ข้อความด่วน' }).first().click();
    await page.waitForTimeout(350);
    await record('faq-canned-organize', 2, await measureBox(page, page.locator('button:visible', { hasText: 'เพิ่มข้อความด่วน' }).first().locator('..').locator('..'), vp, 6));

    // Pin 3: Categories tab
    await page.locator('button:visible', { hasText: 'หมวดหมู่แชต' }).first().click();
    await page.waitForTimeout(350);
    await record('faq-canned-organize', 3, await measureBox(page, page.locator('h2:visible', { hasText: 'หมวดหมู่สำหรับคัดแยกคิวลูกค้า' }).locator('..').locator('..'), vp, 6));

    // Pin 4: Customer Tags tab
    await page.locator('button:visible', { hasText: 'แท็กลูกค้า' }).first().click();
    await page.waitForTimeout(350);
    await record('faq-canned-organize', 4, await measureBox(page, page.locator('button:visible', { hasText: /เพิ่มแท็ก/ }).first().locator('..').locator('..'), vp, 6));

    // -----------------------------------------------------------------------
    // CHAPTER 10: superadmin-branding
    // -----------------------------------------------------------------------
    // Pin 1: Branding & Welcome tab
    await page.locator('button:visible', { hasText: 'แบรนด์ & ต้อนรับ' }).first().click();
    await page.waitForTimeout(400);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await record('superadmin-branding', 1, await measureBox(page, page.locator('main form:visible').first(), vp, 4));

    // Pin 2: Business Hours tab
    await page.locator('button:visible', { hasText: 'เวลาทำการ' }).first().click();
    await page.waitForTimeout(350);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await record('superadmin-branding', 2, await measureBox(page, page.locator('h2:visible', { hasText: 'เวลาทำการ & ข้อความนอกเวลาทำการ' }).locator('..').locator('..').locator('..'), vp, 4));

    // Pin 3: Widget Embed tab
    await page.locator('button:visible', { hasText: 'โค้ดฝัง Widget' }).first().click();
    await page.waitForTimeout(350);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await record('superadmin-branding', 3, await measureBox(page, page.locator('text=โค้ดฝังแชต Widget บนเว็บไซต์ภายนอก >> visible=true').locator('..').locator('..').locator('..'), vp, 4));

    // Pin 4: Admins & 11 Permissions tab
    await page.locator('button:visible', { hasText: 'ทีมแอดมิน & สิทธิ์' }).first().click();
    await page.waitForTimeout(350);
    await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await record('superadmin-branding', 4, await measureBox(page, page.locator('button:visible', { hasText: 'เพิ่มบัญชีแอดมิน' }).first().locator('..').locator('..'), vp, 4));

    // -----------------------------------------------------------------------
    // CHAPTER 11: customer-experience (Real Web Widget on /demo + Real /line-form/:token)
    // -----------------------------------------------------------------------
    const custCtx = await browser.newContext({
      viewport: vp,
      colorScheme: 'light',
      deviceScaleFactor: device === 'desktop' ? 1 : 2,
    });
    const custPage = await custCtx.newPage();

    const recordCust = async (pin, highlightBox) => {
      await custPage.waitForTimeout(250);
      const png = await custPage.screenshot({ type: 'png' });
      const webp = await encoder.encode(png, 0.85);
      const hash = crypto.createHash('sha1').update(webp).digest('hex').slice(0, 10);
      let relPath = hashToFile.get(hash);
      if (!relPath) {
        const fileName = `customer-experience-${pin}-${device}.webp`;
        fs.writeFileSync(path.join(OUT_DIR, fileName), webp);
        relPath = `/guide/${fileName}`;
        hashToFile.set(hash, relPath);
      }
      if (!manifest['customer-experience']) manifest['customer-experience'] = {};
      if (!manifest['customer-experience'][pin]) manifest['customer-experience'][pin] = {};
      manifest['customer-experience'][pin][device] = {
        src: relPath,
        width: vp.width,
        height: vp.height,
        ...(highlightBox ? { highlight: highlightBox } : {}),
      };
      console.log(`  [${device}] customer-experience #${pin} -> ${relPath}${highlightBox ? ` (${highlightBox.x}%,${highlightBox.y}%)` : ''}`);
    };

    try {
      await custPage.goto(`${BASE_URL}/demo`, { waitUntil: 'networkidle' });
      await custPage.waitForTimeout(600);

      // Click floating widget launcher inside Shadow DOM
      const launcher = custPage.locator('.ed-launcher').first();
      await launcher.click();
      await custPage.waitForSelector('.ed-panel.open', { timeout: 5000 });
      await custPage.waitForTimeout(350);

      // Fill pre-chat fields cleanly so Pin 1 shows a filled pre-chat form
      const preInputs = custPage.locator('.ed-panel.open input');
      if ((await preInputs.count()) >= 3) {
        await preInputs.nth(0).fill('นภัสสร');
        await preInputs.nth(1).fill('สุขใจ');
        await preInputs.nth(2).fill('089-111-2222');
      }
      await recordCust(1, await measureBox(custPage, custPage.locator('.ed-panel.open').first(), vp, 4));

      // Submit pre-chat form to enter chat -> shows Welcome message + FAQ cards!
      await custPage.locator('.ed-panel.open button[type="submit"]').first().click();
      await custPage.waitForTimeout(900);
      await recordCust(2, await measureBox(custPage, custPage.locator('.ed-faq-card').first(), vp, 6));

      // Click first FAQ item + send a customer message so Pin 3 shows active conversation + attachment UI
      const faqBtn = custPage.locator('.ed-faq-item').first();
      if (await faqBtn.isVisible().catch(() => false)) {
        await faqBtn.click();
        await custPage.waitForTimeout(300);
      }
      const chatInput = custPage.locator('.ed-panel.open textarea, .ed-panel.open .ed-input').first();
      if (await chatInput.isVisible().catch(() => false)) {
        await chatInput.fill('สอบถามโปรโมชั่นแพ็กเกจรายปีเพิ่มเติมค่ะ');
        const sendBtn = custPage.locator('.ed-send-btn').first();
        if (await sendBtn.isVisible().catch(() => false)) {
          await sendBtn.click();
          await custPage.waitForTimeout(600);
        }
      }
      await recordCust(3, await measureBox(custPage, custPage.locator('.ed-panel.open').first(), vp, 4));

      // Pin 4: Real /line-form/:token page!
      if (!lineFormUrl) {
        throw new Error('Missing lineFormUrl for customer-experience #4');
      }
      await custPage.goto(lineFormUrl, { waitUntil: 'networkidle' });
      await custPage.waitForTimeout(350);
      await custPage.locator('#firstName').fill('สมชาย');
      await custPage.locator('#lastName').fill('ใจดี');
      await custPage.locator('#phone').fill('081-234-5678');
      await recordCust(4, await measureBox(custPage, custPage.locator('#contact-form').first(), vp, 10));
    } finally {
      await custCtx.close();
    }
  } finally {
    await ctx.close();
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Remove previous generated webp files
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (f.endsWith('.webp')) fs.unlinkSync(path.join(OUT_DIR, f));
  }

  let serverProc = null;
  let browser = null;
  let encoder = null;
  try {
    seedLocalGuideDemoData();
    const masterSecret = getLocalWidgetSigningSecret();
    serverProc = await ensureLocalServer();

    const lineFormUrl = masterSecret
      ? `${BASE_URL}/line-form/${signLineFormTokenNode(masterSecret, {
          customerId: DEMO_CUST,
          roomId: DEMO_ROOM,
          channelId: DEMO_CH1,
        })}`
      : '';

    browser = await chromium.launch();
    encoder = await createWebpEncoder(browser);

    const hashToFile = new Map();
    const manifest = {};

    console.log('\n[guide] Capturing Desktop (1280x800) screenshots...');
    await captureDevice(browser, encoder, 'desktop', hashToFile, manifest, lineFormUrl);

    console.log('\n[guide] Capturing Mobile (390x844) screenshots...');
    await captureDevice(browser, encoder, 'mobile', hashToFile, manifest, lineFormUrl);

    // Write TypeScript manifest
    const tsContent = `// Auto-generated by scripts/capture-guide-screenshots.mjs — DO NOT EDIT MANUALLY
import type { GuideChapterId, GuideDeviceMode } from './guideData.ts';

export interface GuideHighlightBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GuideScreenshotEntry {
  src: string;
  width: number;
  height: number;
  highlight?: GuideHighlightBox;
}

export const GUIDE_SCREENSHOTS: Record<
  GuideChapterId,
  Record<number, Record<GuideDeviceMode, GuideScreenshotEntry>>
> = ${JSON.stringify(manifest, null, 2)};
`;
    fs.writeFileSync(MANIFEST_PATH, tsContent, 'utf8');

    const files = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.webp'));
    const totalBytes = files.reduce((s, f) => s + fs.statSync(path.join(OUT_DIR, f)).size, 0);
    console.log(
      `\n[OK] Generated ${files.length} WebP screenshots (${(totalBytes / 1024 / 1024).toFixed(2)} MB total) + ${path.relative(ROOT, MANIFEST_PATH)}`
    );
  } finally {
    if (encoder) await encoder.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    cleanupLocalGuideDemoData();
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM');
    }
  }
}

main().catch((err) => {
  console.error('[guide] Capture failed:', err);
  process.exit(1);
});
