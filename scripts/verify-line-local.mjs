// End-to-End Local Verification Script for ZZChat Multi-LINE OA Integration (Phase 2.1 - 2.4)
// Usage: node scripts/verify-line-local.mjs [baseUrl]

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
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

function signLineBody(secret, rawBody) {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64');
}

async function api(path, options = {}) {
  const headers = { 'X-Requested-With': 'ZZChat', ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data, text, headers: res.headers };
}

async function waitForCondition(fn, timeoutMs = 4000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = null;
  while (Date.now() < deadline) {
    lastResult = await fn();
    if (lastResult) return lastResult;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastResult;
}

let superToken = '';
let staffAdminId = '';
let staffToken = '';
let oa1 = null;
let oa2 = null;
const OA1_SECRET = 'mock_line_secret_oa1_1111';
const OA2_SECRET = 'mock_line_secret_oa2_2222';
let oa1RoomId = '';
let oa1CustomerId = '';
let oa2CustomerId = '';
let testTagId = '';

console.log(`\n=== ZZChat Multi-LINE OA Local E2E Verification (${BASE}) ===\n`);

await test('1. Superadmin login succeeds', async () => {
  const res = await api('/api/auth/login', {
    method: 'POST',
    json: { username: 'superadmin', password: '123456' },
  });
  assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
  assert.ok(res.data?.token, 'Expected bearer token');
  superToken = res.data.token;
});

await test('2. RBAC: regular admin blocked from LINE setup & broadcast until Superadmin grants permissions', async () => {
  const uniq = `linestaff_${Date.now().toString(36)}`;
  const created = await api('/api/admins', {
    method: 'POST',
    token: superToken,
    json: {
      username: uniq,
      name: 'LINE Operator',
      displayName: 'แอดมินไลน์',
      role: 'เจ้าหน้าที่ LINE',
      accountRole: 'admin',
      password: 'staffPassword123',
      permissions: { canManageLineChannel: false, canSendLineBroadcast: false },
    },
  });
  assert.equal(created.status, 201, `Create admin failed: ${JSON.stringify(created.data)}`);
  staffAdminId = created.data.id;

  const login = await api('/api/auth/login', {
    method: 'POST',
    json: { username: uniq, password: 'staffPassword123' },
  });
  assert.equal(login.status, 200);
  staffToken = login.data.token;

  const blockedCreate = await api('/api/line/channels', {
    method: 'POST',
    token: staffToken,
    json: { name: 'Blocked OA', channelId: '100', channelSecret: 'sec1234', skipVerify: true },
  });
  assert.equal(blockedCreate.status, 403, 'Expected 403 without canManageLineChannel');

  const blockedBroadcast = await api('/api/line/broadcasts', { token: staffToken });
  assert.equal(blockedBroadcast.status, 403, 'Expected 403 without canSendLineBroadcast');

  // Non-manager admin calling GET /api/line/channels must receive redacted webhookKey/channelId
  const nonMgrChannels = await api('/api/line/channels', { token: staffToken });
  assert.equal(nonMgrChannels.status, 200);
  for (const ch of nonMgrChannels.data || []) {
    assert.equal(ch.webhookKey, '', 'Non-manager admin MUST NOT receive webhookKey');
    assert.equal(ch.webhookUrl, '', 'Non-manager admin MUST NOT receive webhookUrl');
    assert.equal(ch.channelId, '', 'Non-manager admin MUST NOT receive channelId');
  }

  // Superadmin grants ONLY canManageLineChannel first
  const grant1 = await api(`/api/admins/${staffAdminId}`, {
    method: 'PATCH',
    token: superToken,
    json: { permissions: { canManageLineChannel: true, canSendLineBroadcast: false } },
  });
  assert.equal(grant1.status, 200);

  // Re-login because privilege change revokes old sessions
  const login2 = await api('/api/auth/login', {
    method: 'POST',
    json: { username: uniq, password: 'staffPassword123' },
  });
  assert.equal(login2.status, 200);
  staffToken = login2.data.token;

  // Still cannot access broadcast
  const stillBlockedBc = await api('/api/line/broadcasts', { token: staffToken });
  assert.equal(stillBlockedBc.status, 403);
});

await test('3. Delegated admin creates 2 separate LINE OA channels with AES-GCM encryption & zero secret leakage', async () => {
  const res1 = await api('/api/line/channels', {
    method: 'POST',
    token: staffToken,
    json: {
      name: 'OA ร้านหลัก',
      badgeColor: '#06C755',
      authMode: 'stateless',
      channelId: '2000000001',
      channelSecret: OA1_SECRET,
      skipVerify: true,
    },
  });
  assert.equal(res1.status, 201, `OA1 create failed: ${JSON.stringify(res1.data)}`);
  oa1 = res1.data.channel;
  assert.ok(oa1?.id && oa1?.webhookKey);
  assert.equal(oa1.channelSecretHint, '••••1111');
  assert.ok(!JSON.stringify(res1.data).includes(OA1_SECRET), 'CRITICAL: Plaintext secret leaked in response!');

  const res2 = await api('/api/line/channels', {
    method: 'POST',
    token: staffToken,
    json: {
      name: 'OA ฝ่ายขาย',
      badgeColor: '#0284C7',
      authMode: 'long_lived',
      channelSecret: OA2_SECRET,
      accessToken: 'mock_long_lived_token_9999',
      skipVerify: true,
    },
  });
  assert.equal(res2.status, 201, `OA2 create failed: ${JSON.stringify(res2.data)}`);
  oa2 = res2.data.channel;
  assert.equal(oa2.channelSecretHint, '••••2222');
  assert.equal(oa2.accessTokenHint, '••••9999');
  assert.notEqual(oa1.webhookKey, oa2.webhookKey);
  assert.ok(!JSON.stringify(res2.data).includes(OA2_SECRET), 'CRITICAL: OA2 secret leaked!');
  assert.ok(!JSON.stringify(res2.data).includes('mock_long_lived_token_9999'), 'CRITICAL: Access token leaked!');

  const list = await api('/api/line/channels', { token: superToken });
  assert.equal(list.status, 200);
  assert.ok(list.data.some((c) => c.id === oa1.id));
  assert.ok(list.data.some((c) => c.id === oa2.id));
});

await test('4. Webhook security: invalid signature -> 401, unknown key -> 404, valid verify ping -> 200', async () => {
  const unknown = await api('/api/webhooks/line/nonexistent_key_1234567890', {
    method: 'POST',
    body: JSON.stringify({ events: [] }),
  });
  assert.equal(unknown.status, 404);

  const rawBody = JSON.stringify({ destination: 'Ubot1', events: [] });
  const badSig = await api(`/api/webhooks/line/${oa1.webhookKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody('wrong_secret', rawBody) },
    body: rawBody,
  });
  assert.equal(badSig.status, 401, `Expected 401 on forged signature, got ${badSig.status}`);

  const goodSig = await api(`/api/webhooks/line/${oa1.webhookKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA1_SECRET, rawBody) },
    body: rawBody,
  });
  assert.equal(goodSig.status, 200);
});

await test('5. Multi-OA isolation: same line_user_id on OA1 and OA2 creates separate customers & rooms + redelivery idempotency', async () => {
  const sharedLineUser = `U_TEST_${Date.now()}`;
  const msgId1 = `line_msg_${Date.now()}_1`;
  const msgId2 = `line_msg_${Date.now()}_2`;

  const payload1 = JSON.stringify({
    events: [
      {
        type: 'message',
        timestamp: Date.now(),
        replyToken: 'mock_reply_token_oa1',
        source: { type: 'user', userId: sharedLineUser },
        message: { id: msgId1, type: 'text', text: 'สวัสดีครับ ชื่อ สมชาย ใจดี โทร 081-234-5678' },
      },
    ],
  });
  const wh1 = await api(`/api/webhooks/line/${oa1.webhookKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA1_SECRET, payload1) },
    body: payload1,
  });
  assert.equal(wh1.status, 200);

  // Concurrent redelivery of exact same message (tests waitUntil + Migration 0005 unique constraint idempotency)
  const [wh1DupA, wh1DupB] = await Promise.all([
    api(`/api/webhooks/line/${oa1.webhookKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA1_SECRET, payload1) },
      body: payload1,
    }),
    api(`/api/webhooks/line/${oa1.webhookKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA1_SECRET, payload1) },
      body: payload1,
    }),
  ]);
  assert.equal(wh1DupA.status, 200);
  assert.equal(wh1DupB.status, 200);

  // Same user sends message to OA2
  const payload2 = JSON.stringify({
    events: [
      {
        type: 'message',
        timestamp: Date.now(),
        replyToken: 'mock_reply_token_oa2',
        source: { type: 'user', userId: sharedLineUser },
        message: { id: msgId2, type: 'text', text: 'สอบถามฝ่ายขายครับ' },
      },
    ],
  });
  const wh2 = await api(`/api/webhooks/line/${oa2.webhookKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA2_SECRET, payload2) },
    body: payload2,
  });
  assert.equal(wh2.status, 200);

  // Poll briefly for async waitUntil webhook processing to finish committing to D1
  const foundRooms = await waitForCondition(async () => {
    const roomsRes = await api('/api/rooms', { token: superToken });
    if (roomsRes.status !== 200 || !Array.isArray(roomsRes.data)) return null;
    const r1 = roomsRes.data.find((r) => r.channelType === 'line' && r.lineChannelId === oa1.id);
    const r2 = roomsRes.data.find((r) => r.channelType === 'line' && r.lineChannelId === oa2.id);
    return r1 && r2 ? { r1, r2 } : null;
  });
  assert.ok(foundRooms?.r1, 'Expected LINE room for OA1');
  assert.ok(foundRooms?.r2, 'Expected LINE room for OA2');
  const { r1, r2 } = foundRooms;
  assert.notEqual(r1.id, r2.id);
  assert.notEqual(r1.customerId, r2.customerId, 'Same lineUserId across 2 OAs must be isolated per OA!');
  assert.equal(r1.lineChannelName, 'OA ร้านหลัก');
  assert.equal(r2.lineChannelName, 'OA ฝ่ายขาย');
  assert.equal(r1.lineReplyTokenAvailable, true);
  assert.ok(!('lineReplyToken' in r1), 'Raw replyToken must never be exposed to client!');

  oa1RoomId = r1.id;
  oa1CustomerId = r1.customerId;
  oa2CustomerId = r2.customerId;

  // Verify idempotency: only 1 customer text message in OA1 room
  const detail = await api(`/api/rooms/${oa1RoomId}`, { token: superToken });
  const custMsgs = detail.data.messages.filter((m) => m.senderType === 'customer');
  assert.equal(custMsgs.length, 1, `Expected 1 deduplicated customer message, got ${custMsgs.length}`);
});

await test('6. LINE customer profile edit allows empty phone, channel filter & CSV export work per OA', async () => {
  // Save real name while phone is still empty
  const patch1 = await api(`/api/customers/${oa1CustomerId}`, {
    method: 'PATCH',
    token: superToken,
    json: { firstName: 'สมชาย', lastName: 'ใจดี', phone: '', notes: 'ลูกค้าจาก LINE OA หลัก' },
  });
  assert.equal(patch1.status, 200, `Expected 200 with empty phone for LINE customer: ${JSON.stringify(patch1.data)}`);
  assert.equal(patch1.data.customer.profileNameVerified, true);

  // Now add phone
  const patch2 = await api(`/api/customers/${oa1CustomerId}`, {
    method: 'PATCH',
    token: superToken,
    json: { firstName: 'สมชาย', lastName: 'ใจดี', phone: '081-234-5678' },
  });
  assert.equal(patch2.status, 200);

  // Filter strictly by OA1
  const listOa1 = await api(`/api/customers?channel=line:${encodeURIComponent(oa1.id)}`, { token: superToken });
  assert.equal(listOa1.status, 200);
  assert.equal(listOa1.data.length, 1);
  assert.equal(listOa1.data[0].id, oa1CustomerId);

  // Filter strictly by Web
  const listWeb = await api('/api/customers?channel=web', { token: superToken });
  assert.equal(listWeb.status, 200);
  assert.ok(listWeb.data.every((c) => (c.channelType || 'web') === 'web'));

  // Export CSV with channelType
  const csvRes = await api(
    `/api/customers/export?format=csv&channel=line:${encodeURIComponent(oa1.id)}&fields=fullName,phone,channelType`,
    { token: superToken }
  );
  assert.equal(csvRes.status, 200);
  assert.ok(csvRes.text.includes('สมชาย ใจดี'));
  assert.ok(csvRes.text.includes('LINE (OA ร้านหลัก)'));
});

await test('7. Multicast tag targeting per OA & unfollow automatic exclusion', async () => {
  const tagRes = await api('/api/tags', {
    method: 'POST',
    token: superToken,
    json: { name: `VIP_LINE_${Date.now().toString(36)}`, color: '#16A34A' },
  });
  assert.equal(tagRes.status, 201);
  testTagId = tagRes.data.id;

  const setTag = await api(`/api/customers/${oa1CustomerId}/tags`, {
    method: 'PUT',
    token: superToken,
    json: { tagIds: [testTagId] },
  });
  assert.equal(setTag.status, 200);

  // Preview multicast on OA1 -> 1 recipient
  const prev1 = await api('/api/line/broadcast/preview', {
    method: 'POST',
    token: superToken,
    json: { lineChannelId: oa1.id, mode: 'multicast', targetTagIds: [testTagId] },
  });
  assert.equal(prev1.status, 200);
  assert.equal(prev1.data.recipientsCount, 1);

  // Preview multicast on OA2 with same tag -> 0 recipients (strict OA isolation!)
  const prev2 = await api('/api/line/broadcast/preview', {
    method: 'POST',
    token: superToken,
    json: { lineChannelId: oa2.id, mode: 'multicast', targetTagIds: [testTagId] },
  });
  assert.equal(prev2.status, 200);
  assert.equal(prev2.data.recipientsCount, 0);

  // Simulate unfollow on OA1 -> recipient excluded from multicast automatically!
  const oa1Cust = (await api(`/api/customers/${oa1CustomerId}/history`, { token: superToken })).data.customer;
  const unfollowBody = JSON.stringify({
    events: [{ type: 'unfollow', timestamp: Date.now(), source: { type: 'user', userId: oa1Cust.lineUserId } }],
  });
  const ufRes = await api(`/api/webhooks/line/${oa1.webhookKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signLineBody(OA1_SECRET, unfollowBody) },
    body: unfollowBody,
  });
  assert.equal(ufRes.status, 200);

  const excludedAfterUnfollow = await waitForCondition(async () => {
    const prevAfterUnfollow = await api('/api/line/broadcast/preview', {
      method: 'POST',
      token: superToken,
      json: { lineChannelId: oa1.id, mode: 'multicast', targetTagIds: [testTagId] },
    });
    return prevAfterUnfollow.status === 200 && prevAfterUnfollow.data.recipientsCount === 0;
  });
  assert.equal(excludedAfterUnfollow, true, 'Unfollowed user must be excluded from multicast');
});

await test('8. Analytics channel breakdown separates Web, OA1, and OA2 cleanly', async () => {
  const res = await api('/api/analytics?range=all', { token: superToken });
  assert.equal(res.status, 200);
  const breakdown = res.data.channelBreakdown || [];
  assert.ok(breakdown.some((b) => b.channelType === 'line' && b.lineChannelId === oa1.id && b.total >= 1));
  assert.ok(breakdown.some((b) => b.channelType === 'line' && b.lineChannelId === oa2.id && b.total >= 1));
});

await test('9. Cleanup test LINE channels, tag & delegated admin', async () => {
  const del1 = await api(`/api/line/channels/${oa1.id}`, { method: 'DELETE', token: superToken });
  const del2 = await api(`/api/line/channels/${oa2.id}`, { method: 'DELETE', token: superToken });
  assert.equal(del1.status, 200);
  assert.equal(del2.status, 200);
  if (testTagId) await api(`/api/tags/${testTagId}`, { method: 'DELETE', token: superToken });
  if (staffAdminId) await api(`/api/admins/${staffAdminId}`, { method: 'DELETE', token: superToken });

  // Verify customer history is preserved even after disconnecting LINE OA
  const hist = await api(`/api/customers/${oa1CustomerId}/history`, { token: superToken });
  assert.equal(hist.status, 200);
  assert.equal(hist.data.customer.fullName, 'สมชาย ใจดี');
});

const failed = results.filter((r) => !r.ok);
console.log(`\n=== Result: ${results.length - failed.length}/${results.length} passed ===\n`);
if (failed.length > 0) process.exit(1);
