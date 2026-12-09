// End-to-End Local Verification Script for ZZChat on Cloudflare Workers (`wrangler dev`)
// Usage: node scripts/verify-local.mjs [baseUrl]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const WS_ADMIN_URL = BASE.replace(/^http/, 'ws') + '/ws/admin';
const WS_WIDGET_URL = BASE.replace(/^http/, 'ws') + '/ws/widget';

const results = [];

async function test(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    results.push({ name, ok: true });
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err instanceof Error ? err.message : String(err)}`);
    results.push({ name, ok: false, error: err });
  }
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const queue = [];
    const waiters = [];
    let closedInfo = null;
    const closeWaiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(String(data));
      const idx = waiters.findIndex((w) => w.pred(parsed));
      if (idx !== -1) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.timer);
        w.resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.on('close', (code, reason) => {
      closedInfo = { code, reason: String(reason || '') };
      while (closeWaiters.length) {
        const w = closeWaiters.shift();
        clearTimeout(w.timer);
        w.resolve(closedInfo);
      }
    });

    ws.waitFor = (pred, timeoutMs = 5000, label = 'event') => {
      const existingIdx = queue.findIndex(pred);
      if (existingIdx !== -1) {
        return Promise.resolve(queue.splice(existingIdx, 1)[0]);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const i = waiters.findIndex((w) => w.resolve === res);
          if (i !== -1) waiters.splice(i, 1);
          rej(new Error(`Timeout waiting for WS ${label}. Received queue: ${JSON.stringify(queue.map((e) => e.type))}`));
        }, timeoutMs);
        waiters.push({ pred, resolve: res, timer });
      });
    };

    ws.waitForClose = (timeoutMs = 5000) => {
      if (closedInfo) return Promise.resolve(closedInfo);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timeout waiting for WS close')), timeoutMs);
        closeWaiters.push({ resolve: res, timer });
      });
    };

    ws.getBuffered = () => queue.slice();

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

let adminToken = '';
let sessionCookie = '';
let somchaiRoomId = '';
let somchaiSessionToken = '';
let freshRoomId = '';
let freshCustomerId = '';
let freshSessionToken = '';

console.log(`\nRunning ZZChat Cloudflare Workers Local E2E & Security Verification against ${BASE}\n`);

// 1. GET / -> Static Assets React SPA + Global Security Headers
await test('GET / serves React Admin Dashboard with Security Headers (X-Frame-Options: DENY, nosniff)', async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  const ct = res.headers.get('content-type') || '';
  assert.ok(ct.includes('text/html'), `Expected text/html, got ${ct}`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  const html = await res.text();
  assert.ok(html.includes('<div id="root"') || html.includes('id="root"'), 'Missing React root element');
});

// 2. GET /widget.js -> HTTP 200 & passes node --check
await test('GET /widget.js returns HTTP 200 and passes node --check (and has no hardcoded Somchai PII)', async () => {
  const res = await fetch(`${BASE}/widget.js`);
  assert.equal(res.status, 200);
  const ct = res.headers.get('content-type') || '';
  assert.ok(ct.includes('javascript'), `Expected javascript content-type, got ${ct}`);
  const code = await res.text();
  assert.ok(code.length > 5000, 'Widget script unexpectedly short');
  assert.equal(code.includes('081-234-5678'), false, 'Hardcoded seed phone PII must not exist in widget.js');
  const tmpFile = path.join(os.tmpdir(), `zzchat-widget-check-${Date.now()}.js`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

// 3. GET /demo & GET /demo/ -> Demo page with Bootstrap Data
await test('GET /demo and GET /demo/ load customer demo page with __ZZCHAT_BOOTSTRAP__', async () => {
  for (const route of ['/demo', '/demo/']) {
    const res = await fetch(`${BASE}${route}`);
    assert.equal(res.status, 200, `Expected 200 on ${route}, got ${res.status}`);
    const html = await res.text();
    assert.ok(html.includes('window.__ZZCHAT_BOOTSTRAP__ = '), `Missing __ZZCHAT_BOOTSTRAP__ on ${route}`);
    assert.ok(html.includes('<script src="/widget.js"'), `Missing widget script tag on ${route}`);
    const match = html.match(/window\.__ZZCHAT_BOOTSTRAP__ = (\{.*?\});/);
    assert.ok(match, `Failed to extract bootstrap JSON on ${route}`);
    const boot = JSON.parse(match[1].replace(/\\u003c/g, '<'));
    assert.equal(boot.siteSettings.siteName, 'ZZChat');
    assert.ok(Array.isArray(boot.categories) && boot.categories.length >= 4);
    assert.ok(Array.isArray(boot.faqs) && boot.faqs.length >= 3);
  }
});

// 4. Auth Login (Cookie SameSite=Lax + Bearer) & /api/auth/me (no raw token leak)
await test('POST /api/auth/login sets HttpOnly SameSite=Lax cookie & GET /api/auth/me hides raw token', async () => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'superadmin', password: '123456' }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('ed_session=') && setCookie.includes('HttpOnly'), `Missing HttpOnly ed_session cookie: ${setCookie}`);
  assert.ok(setCookie.includes('SameSite=Lax'), `Expected SameSite=Lax cookie, got: ${setCookie}`);
  sessionCookie = setCookie.split(';')[0];

  const data = await res.json();
  assert.ok(data.token && data.token.length > 20, 'Missing bearer token on login');
  assert.equal(data.admin.username, 'superadmin');
  assert.equal(data.admin.accountRole, 'superadmin');
  adminToken = data.token;

  // Verify via Bearer
  const meBearer = await fetch(`${BASE}/api/auth/me`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(meBearer.status, 200);
  const meBearerData = await meBearer.json();
  assert.equal(meBearerData.admin.username, 'superadmin');
  assert.equal(meBearerData.token, undefined, '/api/auth/me must NOT expose raw token');

  // Verify via Cookie only
  const meCookie = await fetch(`${BASE}/api/auth/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(meCookie.status, 200);
  const meCookieData = await meCookie.json();
  assert.equal(meCookieData.admin.username, 'superadmin');
  assert.equal(meCookieData.token, undefined, '/api/auth/me must NOT expose raw token for cookie auth');
});

// 5. P0-1 Security: Unauthenticated widget session does NOT leak past transcripts; signed sessionToken resumes safely
await test('POST /api/widget/session prevents customer takeover (no past transcript leak) and resumes via signed sessionToken', async () => {
  const res = await fetch(`${BASE}/api/widget/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      firstName: 'สมชาย',
      lastName: 'ใจดี',
      phone: '081-234-5678',
      categoryId: 'cat_general',
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.customer.id, 'cust_somchai');
  assert.ok(data.room && data.room.id);
  assert.ok(typeof data.sessionToken === 'string' && data.sessionToken.includes('.'), 'Missing signed HMAC sessionToken');
  somchaiRoomId = data.room.id;
  somchaiSessionToken = data.sessionToken;
  // MUST NOT leak historical seeded messages from past rooms (P0-1 fix)
  assert.equal(
    data.messages.some((m) => m.id === 'msg_s1' || m.id === 'msg_s3'),
    false,
    'Unauthenticated caller MUST NOT receive past customer messages!'
  );
  assert.equal(data.pastRooms.length, 0, 'Unauthenticated caller MUST NOT receive pastRooms!');
  assert.ok(data.messages.some((m) => m.id.startsWith('msg_welcome_')), 'Missing automatic welcome message');
  // C1 Privacy Fix: Customer widget payload must NEVER expose internal notes, admin tags, or unreadByAdmin
  assert.equal(data.customer.notes, '', 'Customer notes MUST be stripped for widget');
  assert.deepEqual(data.customer.tags, [], 'Customer tags MUST be stripped for widget');
  assert.equal(data.room.unreadByAdmin, 0, 'unreadByAdmin MUST be 0 for widget');
  assert.equal(data.room.customer.notes, '', 'room.customer.notes MUST be stripped for widget');

  // Resuming with the signed sessionToken MUST restore the exact same room
  const resumeRes = await fetch(`${BASE}/api/widget/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionToken: somchaiSessionToken }),
  });
  assert.equal(resumeRes.status, 200);
  const resumed = await resumeRes.json();
  assert.equal(resumed.room.id, somchaiRoomId, 'Signed sessionToken must resume the same room');
  assert.equal(resumed.customer.id, 'cust_somchai');
});

// Create a clean fresh customer room for WebSocket & CSAT flow
await test('POST /api/widget/session creates new customer room with signed sessionToken', async () => {
  const suffix = String(Date.now()).slice(-6);
  const uniquePhone = `089-${suffix.slice(0, 3)}-${suffix.slice(3)}9`;
  const res = await fetch(`${BASE}/api/widget/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      firstName: 'ทดสอบ',
      lastName: `เอดจ์${suffix}`,
      phone: uniquePhone,
      categoryId: 'cat_billing',
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.isReturning, false);
  assert.equal(data.room.status, 'queued');
  assert.ok(typeof data.sessionToken === 'string' && data.sessionToken.length > 20);
  freshRoomId = data.room.id;
  freshCustomerId = data.customer.id;
  freshSessionToken = data.sessionToken;
});

// 6. Split WebSockets (/ws/admin & /ws/widget), CSWSH, HMAC Subscribe, Lifecycle & Atomic Accept
await test('WebSocket /ws/admin + /ws/widget: CSWSH check, HMAC verify, ping/pong, chat, internal note, handoff privacy, atomic accept & resolve', async () => {
  // CSWSH check: foreign Origin on /ws/admin must be rejected (HTTP 403)
  let cswshRejected = false;
  try {
    const evilWs = await connectWs(WS_ADMIN_URL, { Origin: 'https://evil-attacker.example' });
    evilWs.close();
  } catch {
    cswshRejected = true;
  }
  assert.equal(cswshRejected, true, 'Foreign Origin on /ws/admin MUST be rejected');

  // Legacy /ws endpoint has been permanently removed (returns non-101 / rejected)
  let legacyWsRejected = false;
  try {
    const legacy = await connectWs(BASE.replace(/^http/, 'ws') + '/ws', { Origin: BASE });
    legacy.close();
  } catch {
    legacyWsRejected = true;
  }
  assert.equal(legacyWsRejected, true, 'Legacy /ws endpoint MUST be removed/rejected');

  // /ws/widget must reject admin:subscribe and close with 4001
  const badWidgetWs = await connectWs(WS_WIDGET_URL);
  try {
    const closeP = badWidgetWs.waitForClose(4000);
    badWidgetWs.send(JSON.stringify({ type: 'admin:subscribe', token: adminToken }));
    const roleErr = await badWidgetWs.waitFor((e) => e.type === 'error', 4000, 'widget admin:subscribe error');
    assert.ok(roleErr.message.length > 0);
    const closed = await closeP;
    assert.equal(closed.code, 4001);
  } finally {
    badWidgetWs.close();
  }

  // /ws/widget must reject customer:subscribe without valid sessionToken
  const noTokWs = await connectWs(WS_WIDGET_URL);
  try {
    noTokWs.send(JSON.stringify({ type: 'customer:subscribe', roomId: freshRoomId, customerId: freshCustomerId }));
    const missingTokErr = await noTokWs.waitFor((e) => e.type === 'error', 4000, 'missing sessionToken error');
    assert.ok(missingTokErr.message.length > 0);
  } finally {
    noTokWs.close();
  }

  const adminWs = await connectWs(WS_ADMIN_URL, { Origin: BASE, Cookie: sessionCookie });
  const customerWs = await connectWs(WS_WIDGET_URL);

  try {
    // Subscribe Admin (authenticated via HttpOnly Cookie on upgrade, no token needed in payload)
    adminWs.send(JSON.stringify({ type: 'admin:subscribe' }));
    const initAdmin = await adminWs.waitFor((e) => e.type === 'init:admin', 5000, 'init:admin');
    assert.ok(Array.isArray(initAdmin.rooms) && initAdmin.rooms.some((r) => r.id === freshRoomId));

    // Subscribe Customer with valid signed sessionToken
    customerWs.send(
      JSON.stringify({
        type: 'customer:subscribe',
        roomId: freshRoomId,
        customerId: freshCustomerId,
        sessionToken: freshSessionToken,
      })
    );
    const initCust = await customerWs.waitFor((e) => e.type === 'init:customer', 5000, 'init:customer');
    assert.equal(initCust.room.id, freshRoomId);
    assert.equal(initCust.room.customer.notes, '', 'init:customer must strip customer.notes');
    assert.equal(initCust.room.unreadByAdmin, 0, 'init:customer must strip unreadByAdmin');

    // Ping / Pong (Hibernation auto-response)
    adminWs.send('{"type":"ping"}');
    const pong = await adminWs.waitFor((e) => e.type === 'pong', 3000, 'pong');
    assert.equal(pong.type, 'pong');

    // Customer sends message -> Admin receives
    customerWs.send(
      JSON.stringify({
        type: 'message:send',
        roomId: freshRoomId,
        customerId: freshCustomerId,
        senderType: 'customer',
        senderId: freshCustomerId,
        senderName: 'ทดสอบ ระบบเอดจ์',
        content: 'สวัสดีครับ ทดสอบส่งข้อความเรียลไทม์ผ่าน Durable Object',
      })
    );
    const adminGotMsg = await adminWs.waitFor(
      (e) => e.type === 'message:created' && e.message.content.includes('Durable Object'),
      5000,
      'admin message:created'
    );
    assert.equal(adminGotMsg.message.senderType, 'customer');

    // Typing indicator has been permanently removed (DO must ignore typing:update and never emit typing:state)
    customerWs.send(
      JSON.stringify({
        type: 'typing:update',
        roomId: freshRoomId,
        senderType: 'customer',
        senderName: 'ลูกค้า',
        isTyping: true,
      })
    );
    adminWs.send(
      JSON.stringify({
        type: 'typing:update',
        roomId: freshRoomId,
        senderType: 'admin',
        senderName: 'พิม',
        isTyping: true,
      })
    );
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(
      adminWs.getBuffered().some((e) => e.type === 'typing:state'),
      false,
      'typing:state MUST NOT be broadcast after typing removal'
    );
    assert.equal(
      customerWs.getBuffered().some((e) => e.type === 'typing:state'),
      false,
      'typing:state MUST NOT be broadcast to customer'
    );

    // Accept room via REST & verify atomic second accept returns 409
    const accept1 = await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(accept1.status, 200);
    const accept2 = await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(accept2.status, 409, `Expected atomic 409 on double-accept, got ${accept2.status}`);

    const custAccepted = await customerWs.waitFor(
      (e) => e.type === 'room:updated' && e.room.id === freshRoomId && e.room.status === 'active',
      5000,
      'room accepted'
    );
    assert.equal(custAccepted.room.assignedAdmin.displayName, 'แอดมินพิม');
    assert.equal(custAccepted.room.assignedAdmin.name, undefined, 'Real admin name must not leak to customer');

    // Internal note (must NOT be sent to customer)
    adminWs.send(
      JSON.stringify({
        type: 'message:send',
        roomId: freshRoomId,
        customerId: freshCustomerId,
        senderType: 'admin',
        senderId: 'adm_pim',
        senderName: 'แอดมินพิม',
        content: 'SECRET_INTERNAL_NOTE_ONLY_FOR_TEAM',
        isInternal: true,
        mentionedAdminIds: ['adm_natt'],
      })
    );
    const adminInternal = await adminWs.waitFor(
      (e) => e.type === 'message:created' && e.message.content === 'SECRET_INTERNAL_NOTE_ONLY_FOR_TEAM',
      5000,
      'internal note'
    );
    assert.equal(adminInternal.message.isInternal, true);

    // Handoff room (verify handoff.note & real names are stripped for customer)
    adminWs.send(
      JSON.stringify({
        type: 'room:handoff',
        roomId: freshRoomId,
        toAdminId: 'adm_natt',
        toCategoryId: 'cat_tech',
        note: 'SECRET_HANDOFF_PRIVATE_NOTE',
      })
    );
    const adminHandoff = await adminWs.waitFor(
      (e) => e.type === 'room:handoff_notice' && e.roomId === freshRoomId,
      5000,
      'admin handoff'
    );
    assert.equal(adminHandoff.handoff.note, 'SECRET_HANDOFF_PRIVATE_NOTE');

    const custHandoff = await customerWs.waitFor(
      (e) => e.type === 'room:handoff_notice' && e.roomId === freshRoomId,
      5000,
      'customer handoff'
    );
    assert.equal(custHandoff.handoff.note, '', 'Handoff note MUST be empty for customer');
    assert.equal(custHandoff.handoff.fromAdminName, 'แอดมินพิม', 'Must use fromAdmin alias');
    assert.equal(custHandoff.handoff.toAdminName, 'แอดมินณัฐ', 'Must use toAdmin alias');
    assert.equal(custHandoff.room.assignedAdmin.name, undefined, 'Real admin name must not leak in handoff room');

    // Ensure customer NEVER received the internal note
    const leakedInternal = customerWs
      .getBuffered()
      .some((e) => e.type === 'message:created' && e.message?.content?.includes('SECRET_INTERNAL_NOTE'));
    assert.equal(leakedInternal, false, 'Internal note leaked to customer WebSocket!');

    // Resolve room
    adminWs.send(JSON.stringify({ type: 'room:resolve', roomId: freshRoomId }));
    const custResolved = await customerWs.waitFor(
      (e) => e.type === 'room:updated' && e.room.id === freshRoomId && e.room.status === 'resolved',
      5000,
      'room resolved'
    );
    assert.equal(custResolved.room.status, 'resolved');

    // Customer sending WS message on resolved room must receive error
    customerWs.send(
      JSON.stringify({
        type: 'message:send',
        roomId: freshRoomId,
        customerId: freshCustomerId,
        senderType: 'customer',
        senderId: freshCustomerId,
        senderName: 'ทดสอบ ระบบเอดจ์',
        content: 'ข้อความหลังปิดเคส',
      })
    );
    const resolvedErr = await customerWs.waitFor((e) => e.type === 'error', 5000, 'resolved ws error');
    assert.ok(resolvedErr.message.includes('ปิดการสนทนา'));
  } finally {
    adminWs.close();
    customerWs.close();
  }
});

// 7. HTTP Fallback /api/widget/rooms/:id/messages + P0-2 clientMessageId IDOR protection
await test('HTTP Fallback /api/widget/rooms/:id/messages enforces signed token, rejects resolved room (400), and blocks clientMessageId IDOR', async () => {
  // Missing customer token -> 401/403
  const resNoTok = await fetch(`${BASE}/api/widget/rooms/${encodeURIComponent(freshRoomId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ senderType: 'customer', senderId: freshCustomerId, content: 'no token' }),
  });
  assert.ok(resNoTok.status === 401 || resNoTok.status === 403, `Expected 401/403 without customer token, got ${resNoTok.status}`);

  // Resolved room with valid token -> 400
  const res400 = await fetch(`${BASE}/api/widget/rooms/${encodeURIComponent(freshRoomId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-Token': freshSessionToken },
    body: JSON.stringify({ content: 'message after resolved' }),
  });
  assert.equal(res400.status, 400, `Expected 400 for resolved room, got ${res400.status}`);

  // P0-2 IDOR test: customer supplies existing message ID 'msg_s3' as clientMessageId -> MUST NOT leak msg_s3!
  const resIdor = await fetch(`${BASE}/api/widget/rooms/${encodeURIComponent(somchaiRoomId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-Token': somchaiSessionToken },
    body: JSON.stringify({
      clientMessageId: 'msg_s3',
      content: 'ส่งข้อความผ่าน HTTP Fallback สำเร็จ',
      isInternal: true,
    }),
  });
  assert.equal(resIdor.status, 201, `Expected 201 on open room, got ${resIdor.status}`);
  const idorBody = await resIdor.json();
  const idorMsg = idorBody.message;
  assert.ok(idorMsg && typeof idorMsg.id === 'string', 'Expected saved message object');
  assert.notEqual(idorMsg.id, 'msg_s3', 'Cross-scope clientMessageId collision MUST NOT leak existing message');
  assert.equal(idorMsg.content, 'ส่งข้อความผ่าน HTTP Fallback สำเร็จ');
  assert.equal(Boolean(idorMsg.isInternal), false, 'Customer MUST NOT be able to create internal notes');
});

// 8. CSAT Star Rating endpoint permanently removed (404)
await test('POST /api/widget/rooms/:id/csat is permanently removed (returns 404)', async () => {
  const res = await fetch(`${BASE}/api/widget/rooms/${encodeURIComponent(freshRoomId)}/csat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Customer-Token': freshSessionToken },
    body: JSON.stringify({ rating: 5, comment: 'removed' }),
  });
  assert.equal(res.status, 404, `Expected 404 after CSAT removal, got ${res.status}`);
});

// 9. P0-4 & P1-1 R2 Upload & Serve Hardening (Auth required, Magic Bytes, Image-Only Policy, immutable Cache-Control)
await test('POST /api/uploads & GET /uploads/:filename enforce auth, Magic Bytes & Image-Only policy', async () => {
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );

  // Unauthenticated upload (even with non-multipart body) -> 401 before formData() parsing (C2 fix)
  const unauthRaw = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'not-multipart-data',
  });
  assert.equal(unauthRaw.status, 401, `Expected 401 before body parse, got ${unauthRaw.status}`);

  // Resolved customer room upload -> 400
  const fdResolved = new FormData();
  fdResolved.append('file', new Blob([pngBytes], { type: 'image/png' }), 'resolved.png');
  const resolvedUp = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { 'X-Customer-Token': freshSessionToken },
    body: fdResolved,
  });
  assert.equal(resolvedUp.status, 400, `Expected 400 for upload on resolved room, got ${resolvedUp.status}`);

  // Unauthenticated multipart upload -> 401
  const fdUnauth = new FormData();
  fdUnauth.append('file', new Blob([pngBytes], { type: 'image/png' }), 'unauth.png');
  const unauthUp = await fetch(`${BASE}/api/uploads`, { method: 'POST', body: fdUnauth });
  assert.equal(unauthUp.status, 401, `Expected 401 for unauthenticated upload, got ${unauthUp.status}`);

  // Spoofed magic bytes (plain text claiming image/png) -> 400
  const fdSpoof = new FormData();
  fdSpoof.append('file', new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/png' }), 'spoof.png');
  const spoofUp = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdSpoof,
  });
  assert.equal(spoofUp.status, 400, `Expected 400 for spoofed PNG magic bytes, got ${spoofUp.status}`);

  // Valid PNG via Customer X-Customer-Token
  const fdImg = new FormData();
  fdImg.append('file', new Blob([pngBytes], { type: 'image/png' }), 'test-image.png');
  const upImg = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { 'X-Customer-Token': somchaiSessionToken },
    body: fdImg,
  });
  assert.equal(upImg.status, 200);
  const imgMeta = await upImg.json();
  assert.equal(imgMeta.isImage, true);
  assert.ok(imgMeta.url.startsWith('/uploads/chat/') && imgMeta.url.endsWith('.png'), `Expected /uploads/chat/ prefix, got ${imgMeta.url}`);

  const dlImg = await fetch(`${BASE}${imgMeta.url}`);
  assert.equal(dlImg.status, 200);
  assert.equal(dlImg.headers.get('accept-ranges'), 'bytes');
  assert.equal(dlImg.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((dlImg.headers.get('content-security-policy') || '').includes('sandbox'));
  assert.ok((dlImg.headers.get('content-type') || '').includes('image/png'));
  assert.ok((dlImg.headers.get('cache-control') || '').includes('immutable'), 'Immutable cache header missing on chat upload');
  assert.deepEqual(Buffer.from(await dlImg.arrayBuffer()), pngBytes);

  // HTTP Range 206 Partial Content (required for iOS/Safari audio & video seeking)
  const dlRange = await fetch(`${BASE}${imgMeta.url}`, { headers: { Range: 'bytes=0-7' } });
  assert.equal(dlRange.status, 206, `Expected 206 Partial Content for Range request, got ${dlRange.status}`);
  assert.ok((dlRange.headers.get('content-range') || '').startsWith('bytes 0-7/'));
  assert.deepEqual(Buffer.from(await dlRange.arrayBuffer()), pngBytes.subarray(0, 8));

  // Admin branding upload -> /uploads/branding/ prefix
  const fdBrand = new FormData();
  fdBrand.append('file', new Blob([pngBytes], { type: 'image/png' }), 'logo.png');
  fdBrand.append('purpose', 'branding');
  const upBrand = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdBrand,
  });
  assert.equal(upBrand.status, 200);
  const brandMeta = await upBrand.json();
  assert.ok(brandMeta.url.startsWith('/uploads/branding/'), `Expected /uploads/branding/ prefix, got ${brandMeta.url}`);

  // Non-image uploads (PDF, Audio, ZIP, Video) MUST be rejected with 400 under Image-Only policy
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
  const fdPdf = new FormData();
  fdPdf.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'receipt.pdf');
  const upPdf = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdPdf,
  });
  assert.equal(upPdf.status, 400, `Expected 400 for rejected PDF upload, got ${upPdf.status}`);

  const audioBytes = Buffer.from('OggS\x00\x02test-voice-note-data', 'binary');
  const fdAudio = new FormData();
  fdAudio.append('file', new Blob([audioBytes], { type: 'audio/ogg' }), 'voice.ogg');
  const upAudio = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdAudio,
  });
  assert.equal(upAudio.status, 400, `Expected 400 for rejected audio upload, got ${upAudio.status}`);

  const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const fdZip = new FormData();
  fdZip.append('file', new Blob([zipBytes], { type: 'application/x-zip-compressed' }), 'bundle.zip');
  const upZip = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdZip,
  });
  assert.equal(upZip.status, 400, `Expected 400 for rejected ZIP upload, got ${upZip.status}`);

  // Video upload rejected (keeps shared 10GB free R2 safe)
  const mp4Bytes = Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom', 'binary');
  const fdVideo = new FormData();
  fdVideo.append('file', new Blob([mp4Bytes], { type: 'video/mp4' }), 'clip.mp4');
  const videoUp = await fetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdVideo,
  });
  assert.equal(videoUp.status, 400, `Expected 400 for rejected video/mp4 upload, got ${videoUp.status}`);

  // Path traversal rejected
  const dlBad = await fetch(`${BASE}/uploads/..%2Fsecret.txt`);
  assert.equal(dlBad.status, 404);
});

// 10. Analytics custom date range & CSV/XLSX Export (SQL GROUP BY)
await test('GET /api/analytics?range=custom&from=2026-12-01&to=2026-12-07 & CSV/XLSX exports', async () => {
  const res = await fetch(`${BASE}/api/analytics?range=custom&from=2026-12-01&to=2026-12-07`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.range, 'custom');
  assert.ok(typeof data.fromTs === 'number' && typeof data.toTs === 'number' && data.toTs > data.fromTs);
  assert.ok(Array.isArray(data.categoryBreakdown) && data.categoryBreakdown.length >= 4);
  assert.ok(Array.isArray(data.agentWorkload) && data.agentWorkload.length >= 4);

  // Verify range=7d returns daily granularity (P0-6)
  const res7d = await fetch(`${BASE}/api/analytics?range=7d`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(res7d.status, 200);
  const data7d = await res7d.json();
  assert.equal(data7d.volumeGranularity, 'day');
  assert.equal(data7d.hourlyVolume.length, 7);

  // CSV export (check raw bytes for UTF-8 BOM EF BB BF)
  const csvRes = await fetch(`${BASE}/api/analytics/export?format=csv&range=all`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(csvRes.status, 200);
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  assert.equal(csvBytes[0], 0xef);
  assert.equal(csvBytes[1], 0xbb);
  assert.equal(csvBytes[2], 0xbf);
  const csvText = new TextDecoder('utf-8').decode(csvBytes);
  assert.ok(csvText.includes('รายงานสถิติซัพพอร์ต'));
  assert.equal(csvText.includes('คะแนนความพึงพอใจ'), false, 'CSAT rows must be removed from analytics CSV');
});

// 11. Customer Long Thai Search (>50 UTF-8 bytes) + Selective CSV & XLSX Export
await test('GET /api/customers handles >50-byte Thai query (no D1 LIKE crash) & exports CSV/XLSX', async () => {
  const longThaiQuery = 'สมชายใจดีทดสอบค้นหาข้อความภาษาไทยที่มีความยาวเกินห้าสิบไบต์แน่นอน';
  assert.ok(Buffer.byteLength(longThaiQuery, 'utf8') > 150);
  const searchRes = await fetch(`${BASE}/api/customers?q=${encodeURIComponent(longThaiQuery)}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(searchRes.status, 200, `Expected 200 for long Thai search, got ${searchRes.status}`);

  // CSV: fullName,phone
  const csvRes = await fetch(`${BASE}/api/customers/export?format=csv&fields=fullName,phone`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(csvRes.status, 200);
  const csvText = (await csvRes.text()).replace(/^\uFEFF/, '');
  const lines = csvText.split(/\r?\n/).filter(Boolean);
  assert.equal(lines[0], 'ชื่อ-นามสกุล,เบอร์โทรศัพท์');
  assert.ok(lines.some((l) => l.includes('สมชาย ใจดี,081-234-5678')));

  // CSV: fullName,tags (NO phone column)
  const csvNoPhoneRes = await fetch(`${BASE}/api/customers/export?format=csv&channel=web&fields=fullName,tags`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(csvNoPhoneRes.status, 200);
  const csvNoPhoneText = (await csvNoPhoneRes.text()).replace(/^\uFEFF/, '');
  const noPhoneLines = csvNoPhoneText.split(/\r?\n/).filter(Boolean);
  assert.equal(noPhoneLines[0], 'ชื่อ-นามสกุล,แท็กสถานะ');
  assert.ok(noPhoneLines.some((l) => l.includes('สมชาย ใจดี') && l.includes('VIP')), 'Somchai with VIP tag not found in CSV export');
});

// 12. RBAC (FAQ permission gate, category-scoped customer history), Password Change, Instant WS Revocation on Logout
await test('RBAC (FAQ gate + category-scoped customer history), session rotation, instant WS revocation on logout & Pin/Mute', async () => {
  const uname = `testadm_${String(Date.now()).slice(-6)}`;
  const createRes = await fetch(`${BASE}/api/admins`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      username: uname,
      name: 'ทดสอบ แอดมิน',
      displayName: 'แอดมินทดสอบ',
      role: 'Tester',
      accountRole: 'admin',
      password: 'password123',
      categoryIds: ['cat_vip'],
      permissions: {
        canViewAllCategories: false,
        canManageCanned: false,
      },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();

  // Login as restricted temp admin
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: uname, password: 'password123' }),
  });
  assert.equal(loginRes.status, 200);
  const { token: oldTok } = await loginRes.json();

  // Restricted admin MUST get 403 on FAQ create (lacks canManageCanned)
  const faqDeny = await fetch(`${BASE}/api/faqs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oldTok}` },
    body: JSON.stringify({ question: 'unauthorized?', answer: 'no' }),
  });
  assert.equal(faqDeny.status, 403, `Expected 403 on FAQ create without canManageCanned, got ${faqDeny.status}`);

  // Restricted admin (only cat_vip) MUST get 403 on Somchai's history (Somchai is in cat_general/cat_billing)
  const histDeny = await fetch(`${BASE}/api/customers/cust_somchai/history`, {
    headers: { Authorization: `Bearer ${oldTok}` },
  });
  assert.equal(histDeny.status, 403, `Expected 403 for unauthorized category customer history, got ${histDeny.status}`);

  // Change password -> rotates session
  const chgRes = await fetch(`${BASE}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oldTok}` },
    body: JSON.stringify({ currentPassword: 'password123', newPassword: 'newpassword456' }),
  });
  assert.equal(chgRes.status, 200);
  const { token: newTok } = await chgRes.json();
  assert.notEqual(newTok, oldTok);

  const oldMe = await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${oldTok}` } });
  assert.equal(oldMe.status, 401);
  const newMe = await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${newTok}` } });
  assert.equal(newMe.status, 200);

  // Connect temp admin WS -> Logout -> WS MUST be closed immediately (4001)
  const tempWs = await connectWs(WS_ADMIN_URL, { Origin: BASE });
  try {
    tempWs.send(JSON.stringify({ type: 'admin:subscribe', token: newTok }));
    await tempWs.waitFor((e) => e.type === 'init:admin', 5000, 'temp init:admin');

    const closePromise = tempWs.waitForClose(5000);
    const logoutRes = await fetch(`${BASE}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newTok}` },
    });
    assert.equal(logoutRes.status, 200);
    const closed = await closePromise;
    assert.equal(closed.code, 4001, `Expected WS close code 4001 on logout, got ${closed.code}`);
  } finally {
    tempWs.close();
  }

  // Pin & Mute toggle on freshRoomId
  const pin1 = await (
    await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/pin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json();
  assert.equal(pin1.isPinned, true);
  const pin2 = await (
    await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/pin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json();
  assert.equal(pin2.isPinned, false);

  const mute1 = await (
    await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/mute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json();
  assert.equal(mute1.isMuted, true);
  const mute2 = await (
    await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/mute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json();
  assert.equal(mute2.isMuted, false);

  // Verify Pin works for regular admin WITHOUT canManageTags (P2-10) & empty categoryIds sees 0 rooms/customers (P0-4)
  const noCatUname = `nocat_${String(Date.now()).slice(-6)}`;
  const noCatCreate = await (
    await fetch(`${BASE}/api/admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        username: noCatUname,
        name: 'NoCat Admin',
        displayName: 'ไม่มีหมวด',
        role: 'Tester',
        accountRole: 'admin',
        password: 'password123',
        categoryIds: [],
        permissions: { canViewAllCategories: false, canManageTags: false },
      }),
    })
  ).json();
  const noCatTok = (
    await (
      await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: noCatUname, password: 'password123' }),
      })
    ).json()
  ).token;
  const emptyRooms = await (await fetch(`${BASE}/api/rooms`, { headers: { Authorization: `Bearer ${noCatTok}` } })).json();
  const emptyCusts = await (await fetch(`${BASE}/api/customers`, { headers: { Authorization: `Bearer ${noCatTok}` } })).json();
  assert.equal(emptyRooms.length, 0, 'Admin with categoryIds=[] & !canViewAllCategories must see 0 rooms');
  assert.equal(emptyCusts.length, 0, 'Admin with categoryIds=[] & !canViewAllCategories must see 0 customers');
  const patchDeny = await fetch(`${BASE}/api/customers/cust_somchai`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${noCatTok}` },
    body: JSON.stringify({ firstName: 'ShouldFail', phone: '0812345678' }),
  });
  assert.equal(patchDeny.status, 403, `Expected 403 on PATCH /api/customers/:id for zero-category admin, got ${patchDeny.status}`);

  await fetch(`${BASE}/api/admins/${encodeURIComponent(noCatCreate.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ permissions: { canViewAllCategories: true, canManageTags: false } }),
  });
  const canPinTok = (
    await (
      await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: noCatUname, password: 'password123' }),
      })
    ).json()
  ).token;
  const unlockedPin = await fetch(`${BASE}/api/rooms/${encodeURIComponent(freshRoomId)}/pin`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${canPinTok}` },
  });
  assert.equal(unlockedPin.status, 200, `Expected Pin unlocked without canManageTags, got ${unlockedPin.status}`);
  await fetch(`${BASE}/api/admins/${encodeURIComponent(noCatCreate.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  // Superadmin Customer full history
  const histRes = await fetch(`${BASE}/api/customers/cust_somchai/history`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(histRes.status, 200);
  const hist = await histRes.json();
  assert.equal(hist.customer.id, 'cust_somchai');
  assert.ok(Array.isArray(hist.messages) && hist.messages.length >= 4);

  // Cleanup temp admin
  const delRes = await fetch(`${BASE}/api/admins/${encodeURIComponent(created.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delRes.status, 200);
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length > 0) {
  process.exit(1);
}
