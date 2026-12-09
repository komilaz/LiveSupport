# ZZChat — Project Handoff

> **สำหรับ Agent ตัวถัดไป:** กรุณาอ่าน [AGENTS.md](file:///d:/zzchat/AGENTS.md) และเอกสารนี้ก่อนเริ่มงานทุกครั้ง
> **ข้อห้ามความปลอดภัย:** ไฟล์นี้ **ห้าม** เก็บ Token, Account ID, รหัสผ่านจริง, ค่า Secret จริง, หรือ D1 `database_id` จริง (ค่า D1 UUID จริงอยู่ใน `wrangler.local.jsonc` ซึ่งอยู่ใน `.gitignore` และ Token อยู่ใน `.env.local`)

---

## 1. สถานะล่าสุด (Current Snapshot)

- **อัปเดตล่าสุด:** 2026-12-09 10:46 (+07:00)
- **สภาพแวดล้อมที่ออนไลน์อยู่:**
  - **Staging:** ออนไลน์เต็มรูปแบบแล้วบนเวอร์ชัน **Full Bottleneck & Quota Audit Remediation Phase A–C (Handoff #11)** (`5b9aaba4-e536-40f5-8bd9-cbec70e6b982`, Startup **9 ms**, ปิด `traces`, `logs: 0.5`, Static `/widget.js` 0 Worker Reqs, R2 Lifecycle `chat/` & `line/` **90 วัน**) และผ่านตรวจ Live Staging ครบ 100%
    - Admin Dashboard + Widget/API + LINE Webhook/Form: `https://staging.zzchat.xyz`
    - Public Demo (Cross-Origin Widget): `https://demo-staging.zzchat.xyz`
  - **Production (`chat1` – `chat6`):** **ยังไม่สร้าง/ยังไม่ Deploy** (ใช้โดเมนเฉพาะ `chat1.zzchat.xyz`–`chat6.zzchat.xyz` ไม่มี `demo1`–`demo6` สาธารณะแล้ว; คง `demo-staging.zzchat.xyz` ไว้สำหรับ Staging เท่านั้น)
- **D1 Migration ล่าสุด:** `0006_bottleneck_and_line_optimizations.sql` (**Local ✅ 7 คำสั่งผ่านแล้ว** / **Staging Remote ✅ 7 คำสั่งใน 1.85 ms**)
- **สถานะงานล่าสุด:** ดำเนินการปรับปรุงสถาปัตยกรรมและปลดคอขวดตามเอกสาร **`System Bottleneck And Quota Audit Report` ครบทั้ง Phase A, Phase B และ Phase C** และ **Deploy ขึ้น Staging (`zzchat-staging`, `5b9aaba4-e536-40f5-8bd9-cbec70e6b982`, Startup 9 ms) สำเร็จแล้ว** ผ่านตรวจ Local และ Live Staging ครบ 100%

---

## 2. งานที่ทำเสร็จแล้วในรอบล่าสุด (Handoff #11 — Full System Bottleneck & Quota Audit Remediation: Phase A + B + C)

### 2.1 Phase A — Quick Wins & ปิดบั๊กวิกฤต (P0–P1 + Dead Code)
- **P0-1 ปิดบั๊ก Ghost Queued Room ใน Web Widget Auto-Resume:**
  - [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts), [workers/db.ts](file:///d:/zzchat/workers/db.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts): ส่ง `resumeOnly: true` ตอน Auto-Resume, เก็บ `roomStatus` ใน `localStorage` (ถ้าห้องถูกปิดเคส `resolved` แล้ว ข้ามการยิง `/api/widget/session` ตอนโหลดหน้าเว็บทันที = 0 reqs / 0 WS), และเมื่อ `resumeOnly: true` ไม่เจอห้องเปิดจะคืน `{ hasActiveRoom: false }` โดยไม่สร้างห้องคิวผี
- **P0-2 ลดภาระ `ChatHub` DO GB-s & ตัด Broadcast 150 ห้อง:**
  - [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts) & [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts): ลบ `getRoomPinMuteAdminIds()` ออกจาก Broadcast ทุกข้อความ, ยกเลิกการส่ง `queue:updated` 150–200 ห้อง เปลี่ยนเป็นส่ง Delta `room:updated` เฉพาะห้องที่เปลี่ยน 1 ห้อง (`~1–2 KB` + `isNewQueued`), ให้ Frontend คำนวณ `queuePosition` เองแบบไดนามิก และแจ้ง `room:updated` เฉพาะลูกค้าที่ยัง `queued` เท่านั้น, ปรับ `getAuthedAdmin(ws)` เช็กสิทธิ์จาก DO Cache ใน RAM/SQLite (0 D1 queries/WS frame)
- **P0-4 ตรงสเปก LINE Messaging API 2026 & ป้องกัน OOM:**
  - [workers/lineApi.ts](file:///d:/zzchat/workers/lineApi.ts) & [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts): รองรับ `HTTP 409 Conflict` เมื่อส่ง `X-Line-Retry-Key` เป็น `ok: true` (`duplicate: true`), ตรวจ `ev.mode === 'standby'` และ `ev.deliveryContext.isRedelivery`, ตรวจ `contentProvider.type === 'external'`, เปลี่ยนดาวน์โหลดสื่อเป็น **Streaming ตรงเข้า R2 (`FixedLengthStream`)** คุมเพดาน **5 MB** (วิดีโอ & รูปเกิน 5 MB ใช้ `/content/preview` แทนเพื่อถนอม R2 10 GB), Dedup `webhookEventId` ทุกประเภท event ผ่านตาราง `line_webhook_events`, ลด `touchLineChannelWebhook` write เหลือทุก 10 นาที (>95% write reduction), และส่งรูป Canned/FAQ/Welcome ผ่าน `prepareImageForLine` ([SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx), [WelcomeImagesManager.tsx](file:///d:/zzchat/src/components/ui/WelcomeImagesManager.tsx))
- **P1-1 & P1-3 แก้ `visibilitychange` storm + Cursor Pagination `LIMIT 50` + Frontend/Widget:**
  - [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts): เปลี่ยน `handleWakeUp` เป็นส่ง 0-cost `{"type":"ping"}` (timeout 4 วิ) ไม่ล้าง cache และไม่ยิง 13 SQL ซ้ำทุกครั้งที่สลับแท็บ
  - [workers/db.ts](file:///d:/zzchat/workers/db.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts), [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx), [InboxPanes.tsx](file:///d:/zzchat/src/components/views/inbox/InboxPanes.tsx), [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx): เพิ่ม Cursor Pagination **`LIMIT 50` + ปุ่ม "โหลดข้อความก่อนหน้า"** บน Inbox, CustomersView และ Web Widget (`GET /api/rooms/:id/messages`, `/api/customers/:id/messages`, `/api/widget/rooms/:id/messages`); ปรับ `CustomersView` โหลดทีละ **50 คน + ปุ่ม "โหลดลูกค้าเพิ่มเติม"** และเคารพ Cache TTL 60 วิ ไม่ล้างเมื่อสลับแท็บ
  - [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts): ตัดการฉีด Google Fonts ลง `<head>` เว็บลูกค้า และทำ **Incremental DOM Append** (ไม่ล้าง `bodySlot.innerHTML` และไม่ทำให้รูปกระพริบเมื่อมีข้อความใหม่)
  - [workers/index.ts](file:///d:/zzchat/workers/index.ts): เพิ่ม Isolate Session Cache 20 วิ (`authSessionCache`, ล้างทันทีเมื่อ Logout/เปลี่ยนรหัส/แก้แอดมิน) ลด D1 Auth Query ลง 80–90%
- **Dead Code & Config Cleanup + Migration `0006`:**
  - [0006_bottleneck_and_line_optimizations.sql](file:///d:/zzchat/migrations/0006_bottleneck_and_line_optimizations.sql): ลบ Index ค้าง (`idx_rooms_csat_created`, `idx_customers_line_profile_sync`), เพิ่มคอลัมน์ `rooms.line_mark_as_read_token`, ตาราง `line_webhook_events`, และ Index `idx_messages_customer_created_desc`
  - [workers/auth.ts](file:///d:/zzchat/workers/auth.ts), [wrangler.jsonc](file:///d:/zzchat/wrangler.jsonc), [wrangler.example.jsonc](file:///d:/zzchat/wrangler.example.jsonc), `wrangler.local.jsonc`: ตัด `node:crypto`/`nodejs_compat`, ปิด `traces: false` + `logs: 0.1` ครบทุก env `chat1`–`chat6`, ยกเลิก `placement.mode: "smart"` (ใช้ Edge-first + DO `apac-se` + D1 `apac`), ลบ Dead Code (CSAT, Auto-Assign, Follower Sync) และยุบ Room Scans ใน `getAnalyticsSummary`

### 2.2 Phase B — ปลดคอขวดความเรียลไทม์ & ประหยัดโควต้าขั้นสูง
- **ยุบ D1 Round-trips ต่อข้อความ LINE เหลือ 2–3 รอบ:** `saveMessage` Fast-Path ใช้ `preloadedRoom` + `skipAdminLookup` + `skipCustomerLastSeenUpdate`, `deliverAdminMessageToLine` ไม่ re-query `getRoomById` ซ้ำ, `findOrOpenLineRoom` โหลด `siteSettings` เฉพาะตอนเปิดห้องใหม่, `upsertLineCustomer` ใช้ `existingRow` เดียว
- **2-Phase LINE Webhook + ฟีเจอร์ฟรี LINE API (0 โควต้า):** บันทึกข้อความและ Push ขึ้นจอแอดมินทันที (< 150 ms) แล้วโหลดสื่อแบบ **Parallel Streaming** ตามหลัง + เพิ่ม **Mark as Read API** (`POST /v2/bot/chat/markAsRead` เมื่อแอดมินอ่านห้อง LINE) และ **Loading Animation API** (`POST /v2/bot/chat/loading/start` 15 วิ เมื่อแอดมินกดรับแชต LINE)
- **Static Asset `dist/widget.js` + Unified `/api/widget/bootstrap` + `run_worker_first`:**
  - [vite.config.ts](file:///d:/zzchat/vite.config.ts) & [public/_headers](file:///d:/zzchat/public/_headers): Build ไฟล์ `dist/widget.js` แบบ Minified (~77 KB raw) เสิร์ฟตรงผ่าน Cloudflare Static Assets (**0 Worker Reqs**), ลบ `"/widget.js"` (ทุก env) และ `"/"` (Production `chat1`–`chat6`) ออกจาก `run_worker_first`, เพิ่ม `GET /api/widget/bootstrap` รวม `siteSettings + categories + faqs` เป็น 1 Call เดียว
- **WebSocket 20:1 Billing (`requestId` + `action:ack`):** [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts), [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts), [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx) — ย้าย `room:accept`, `room:resolve`, `room:handoff`, และ Web/Internal `message:send` มาใช้ WS ตรงพร้อม `action:ack` (0 Worker Reqs + 0.05 DO req — ถูกกว่า 20 เท่า!) พร้อม REST Fallback อัตโนมัติ และคง REST ไว้เฉพาะขาออก LINE

### 2.3 Phase C — สถาปัตยกรรมขั้นสูง (พร้อมในโค้ดครบ 100%, เปิดใช้ Remote เพิ่มได้ตามต้องการ)
- **DO SQLite Hot Read Cache (`this.ctx.storage.sql`):** [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts) & [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts) — เก็บ `admins`, `site_settings`, `public_faqs`, และ Shared LINE Stateless v3 Tokens ใน DO SQLite (`kv_cache`) อ่าน 0 ms ข้าม Hibernation และแชร์ Token ข้าม Isolate
- **R2 Custom Domain Support (`PUBLIC_MEDIA_ORIGIN`):** [workers/env.d.ts](file:///d:/zzchat/workers/env.d.ts), [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts) — เมื่อตั้งค่า `PUBLIC_MEDIA_ORIGIN` รูป `branding/` และสื่อ `line/` จะเสิร์ฟตรงผ่าน R2 Custom Domain (**0 Worker Reqs**) และ Fallback เป็น `/uploads/...` อัตโนมัติเมื่อยังไม่ได้ตั้งค่า
- **Cloudflare Queues Support (`LINE_QUEUE` + `queue()` Handler):** [workers/index.ts](file:///d:/zzchat/workers/index.ts) & [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts) — รองรับ `line_media_sync` และ `line_multicast_chunk` (ไม่จำกัดจำนวนผู้รับ + Retry + Timeout 15 นาที) เมื่อผูก Binding `LINE_QUEUE` และ Fallback เป็น 2-Phase Parallel Stream อัตโนมัติบน Local/Env ที่ยังไม่ได้ผูก Queue
- **D1 Read Replication (`db.withSession('first-unconstrained')`):** [workers/db.ts](file:///d:/zzchat/workers/db.ts) & [workers/index.ts](file:///d:/zzchat/workers/index.ts) — ใช้ `getReadDb(c.env.DB)` กับ Endpoint อ่านหนัก (`CustomersView`, `AnalyticsView`, Public APIs, Room/Message pagination)

- **ผลการทดสอบ & Deploy Staging ครบ 100%:** `npm run lint` (0 errors), `npm run build` (1.40s + `dist/widget.js` 77.3 KB), Local D1 Migration `0006` (7 คำสั่ง ✅), `verify-local.mjs` (**13/13**), `verify-line-local.mjs` (**9/9**), Playwright Local ([smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) รวมเทสต์ P0-1 Ghost Room, `/api/widget/bootstrap`, 0 Google Fonts, WS 20:1, 0 `typing:update` — **3/3**), Audit Targeted Checks (**6/6**), **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`0006_bottleneck_and_line_optimizations.sql` บน `zzchat-staging-db` **7 คำสั่งใน 1.85 ms**, Worker เวอร์ชัน `5b9aaba4-e536-40f5-8bd9-cbec70e6b982`, Startup **9 ms**, Static `/widget.js` อัปโหลดตรง), Live Staging HTTPS Checks (**4/4**), และ Playwright Live Staging (**2/2**) ผ่านครบ 100%

---

## 2A. งานรอบก่อนหน้า (Handoff #10 — Widget Customer Leave/End Chat + Admin Real-time Sync + Pre-chat FAQ Reader)

- **ลูกค้าจบการสนทนาและออกจากห้องแชตได้จริง + แจ้งฝั่งแอดมินแบบ Real-time:**
  - [workers/db.ts](file:///d:/zzchat/workers/db.ts): เพิ่ม `resolveRoomByCustomer(db, roomId, customerId)` อัปเดตสถานะห้องเป็น `resolved` แบบ Atomic และบันทึกข้อความระบบ `"<ชื่อลูกค้า> ออกจากห้องแชต จบการสนทนาแล้ว"` ลง D1 (รองรับ Idempotent กรณีห้องปิดไปก่อนแล้ว)
  - [workers/index.ts](file:///d:/zzchat/workers/index.ts): เพิ่ม `POST /api/widget/rooms/:id/end` (พร้อม `widgetCors` + ตรวจ Signed `X-Customer-Token`) แล้วยิง Composite DO RPC `notifyRoomAction(systemMessage, room)` เพียง 1 ครั้งเพื่อกระจายสถานะ `resolved` + ข้อความระบบให้แอดมินทุกคนทันที
  - [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts): แสดง Toast แจ้งเตือนและ Desktop Notification ทันทีฝั่งแอดมินเมื่อได้รับข้อความระบบลูกค้าออกจากห้องแชต
  - [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts):
    - ระหว่างคุย (`queued`/`active`): เปลี่ยนปุ่มวงกลมหมุนบน Header เป็นปุ่มสีแดงอ่อน **`[ไอคอนลูกศรออกประตู] ออก`** (`.ed-exit-btn`) ที่ชัดเจนและไม่เบียดแถบสถานะลูกค้าบนมือถือ เมื่อกดจะเปิดแถบยืนยันแบบ Inline (`ยืนยันออกจากห้องแชต` / `ยกเลิก`, ไม่ใช้ `window.confirm`) เมื่อยืนยันจะยิง `/api/widget/rooms/:id/end`, ปิด WS, ล้าง `localStorage` และกลับหน้าเริ่มต้นพร้อมแบนเนอร์ `"คุณออกจากห้องแชตและจบการสนทนาเรียบร้อยแล้ว"`
    - หลังห้องปิดเคสแล้ว (`resolved`): เพิ่มปุ่ม **`ออกจากห้องแชต`** คู่กับปุ่ม `เริ่มการสนทนารอบใหม่` เพื่อให้ลูกค้ากดออกจากห้องได้ทันที
- **เปิดอ่านคำถามที่พบบ่อย (FAQ) ได้ตั้งแต่ก่อนเข้าห้องแชต:**
  - [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts): เพิ่มแถบสลับ 2 แท็บหน้า Pre-chat (`เริ่มแชตกับเจ้าหน้าที่` | `คำถามที่พบบ่อย (N)`) เมื่อมี FAQ ที่เปิดใช้งาน, ลูกค้ากดอ่านคำตอบแบบ Accordion + ดูรูปภาพประกอบขยายเต็มจอใน Lightbox ได้ทันทีโดยยังไม่ต้องกรอกข้อมูลเปิดห้องแชต พร้อมปุ่ม `กรอกข้อมูลเพื่อแชตกับเจ้าหน้าที่` กลับหน้าฟอร์ม (คงค่าที่กรอกค้างไว้ไม่หาย)
- **การทดสอบ & Deploy Staging ผ่าน 100%:** `npm run lint` (0 errors), `npm run build` (1.48s), `verify-local.mjs` (**13/13**), `verify-line-local.mjs` (**9/9**), Playwright Local ([smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) ทดสอบ Pre-chat FAQ Accordion + เปิดแชต → กดปุ่ม `[ไอคอนออกประตู] ออก` → `ยืนยันออกจากห้องแชต` → ตรวจแบนเนอร์ออกเรียบร้อย + Admin API เห็นสถานะ `resolved` & `ออกจากห้องแชต จบการสนทนาแล้ว` — **3/3**), **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`1c4d936b-2a2a-43cf-a56b-b2207a3ca570`, Startup 14 ms), ยืนยัน Live `/widget.js` (`ETag: W/"zzw-c1a1354c45ccef27"`) และ Playwright Live Staging **2/2** ผ่านครบ 100%

---

## 2A. งานรอบก่อนหน้า (Handoff #9 — ปลดคอขวดโควต้า Paid \$5/เดือน: ลด LINE OA DO RPCs & Widget Lazy-Load/Cache)

- **ลด Durable Objects Requests ฝั่ง LINE OA (~25.5 → ~14 DO Reqs/เคส, ลดลง ~45% — ขยายเพดานแชต LINE ล้วนจาก ~37k → ~68k เคส/เดือน):**
  - [workers/index.ts](file:///d:/zzchat/workers/index.ts):
    - `POST /api/rooms/:id/messages` (ขาออก LINE): ส่งผ่าน `deliverAdminMessageToLine` บน Stateless Worker ก่อน แล้วค่อยยิง **1 DO RPC** (`notifyMessageCreated`) พร้อมสถานะส่งสุดท้าย (`reply`/`push`/`failed`) ตัด `notifyMessageUpdated` และ `notifyLineChannelsUpdated` ซ้ำซ้อนออก (ลดจาก 2–3 RPC → **1 RPC/ข้อความ** และตัด race condition ระหว่าง created/updated ขาด 100%)
    - `POST /api/line/rooms/:id/send-form`: ตัด `notifyLineChannelsUpdated` ซ้ำซ้อนออก เหลือ 1 RPC
    - `POST /api/webhooks/line/:webhookKey` & [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts): รวม RPC ตอนเปิดห้อง LINE ใหม่เป็น Composite RPC ตัวเดียว (`hub.notifyRoomAction(message, room, newQueuedRoomId)`) และไม่ยิง `notifyLineChannelsUpdated` ทุกครั้งที่มีลูกค้าใหม่หรือ auto-reply นอกเวลา
  - [LineSettingsSection.tsx](file:///d:/zzchat/src/components/views/LineSettingsSection.tsx): เพิ่ม `useEffect` เรียก `desk.refreshLineChannels()` เมื่อเปิดแท็บตั้งค่า LINE OA เพื่อให้ยอดประหยัด Smart Reply และจำนวนผู้ติดตามอัปเดตสดจาก D1 เสมอโดยไม่ต้องยิง DO broadcast ทุกข้อความ
- **ลด Workers Requests จาก Passive Widget Pageviews (~3.5–4 → ~0.5 Worker Reqs/pageview, รับ Pageviews เพิ่มขึ้น ~6 เท่า เป็น >15M/เดือน):**
  - [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts):
    - ทำ **Lazy-load** `/api/categories` และ `/api/faqs/public` เฉพาะเมื่อลูกค้ากดเปิดกล่องแชต (`launcherEl.onclick` / `publicApi.open()` / `switchBtn` / `isMounted`) — หน้าเว็บที่ปุ่มแชตพับอยู่ยิง 0 request สำหรับ 2 เส้นนี้
    - เพิ่ม **`sessionStorage` Cache (TTL 5 นาที)** สำหรับ `siteSettings` (`zzchat_widget_settings_v1:<origin>`) และข้ามการยิงซ้ำทั้ง 3 เส้นเมื่อหน้าเว็บมี `window.__ZZCHAT_BOOTSTRAP__` (เช่น `/demo`)
  - [workers/index.ts](file:///d:/zzchat/workers/index.ts) & [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts):
    - เปลี่ยน `Cache-Control` ของ `/api/settings/public`, `/api/categories`, `/api/faqs/public` เป็น `public, max-age=60, stale-while-revalidate=300` (อาศัย Zone `Browser Cache TTL = 0`, Edge Auto-Purge และ WS push) และเพิ่ม `max-age=900` (15 นาที) บน `/widget.js`
    - ใส่ `{ cache: 'no-cache' }` ใน `refreshCategories()` และ `refreshSiteSettings()` ของฝั่ง Admin Dashboard เพื่อให้กดรีเฟรชหลังบ้านได้ข้อมูลสดทันทีเสมอ
- **การทดสอบ & Deploy Staging ผ่าน 100%:** `npm run lint` (0 errors), `npm run build` (1.44s), `verify-local.mjs` (**13/13**), `verify-line-local.mjs` (**9/9**), Playwright Local ([smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) ตรวจยืนยัน 0 redundant API calls บน `/demo`, 0 `categories`/`faqs` ก่อนกดเปิด launcher, 0 API calls รอบที่ 2 จาก `sessionStorage` cache, และ lazy-load ทันทีเมื่อคลิกเปิด — **3/3**), **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`27e1a5d6-c246-49d7-af61-9b763adaa57c`, Startup 14 ms), ยืนยัน Live HTTPS `Cache-Control` ครบ 5/5 (`widget.js` `max-age=900`, Public APIs `max-age=60, stale-while-revalidate=300`) และ Playwright Live Staging **2/2** ผ่านครบ 100%

---

## 2A. งานรอบก่อนหน้า (Handoff #8 — คู่มือภาพหน้าจอจริง Real Screenshots ครบ 11 บท / 88 ขั้นตอน + Step-Synced Gallery)

- **สคริปต์แคปภาพหน้าจอจริงอัตโนมัติ** ([capture-guide-screenshots.mjs](file:///d:/zzchat/scripts/capture-guide-screenshots.mjs), `npm run guide:screenshots` ใน [package.json](file:///d:/zzchat/package.json)):
  - แคปภาพหน้าจอจริงโหมดสว่าง (Light Mode) จากระบบจริงทั้ง **Desktop (`1280×800`)** และ **Mobile (`390×844` Retina 2×)** ครบทั้ง **11 บท × 4 ขั้นตอน (88 มุมมอง)** รวมหน้าล็อกอิน, โมดอลโปรไฟล์/รหัสผ่าน, Inbox 2-Tier Composer + เมนู `/`, ป๊อปโอเวอร์เสียง, แผงข้อมูลลูกค้า, แชต LINE OA + Smart Reply + แถบตรวจจับอัตโนมัติ + ปุ่มส่งฟอร์ม, บรอดแคสต์ LINE พร้อมพรีวิวมือถือ, ตั้งค่า LINE OA 2 บัญชี, รายชื่อลูกค้า + Modal Export CSV, Analytics, FAQ/ข้อความด่วน/หมวด/แท็ก, Superadmin Branding/เวลาทำการ/Widget/11 สิทธิ์, กล่องแชต Web Widget (`/demo`) และหน้าฟอร์ม LINE (`/line-form/:token`)
  - วัดพิกัด **Bounding Box จริง (`%`)** ของปุ่ม/พื้นที่เป้าหมายในแต่ละขั้นตอนอัตโนมัติ บันทึกเป็นไฟล์ [guideScreenshots.generated.ts](file:///d:/zzchat/src/components/guide/guideScreenshots.generated.ts) และบีบอัดเป็น **70 ไฟล์ WebP** (รวม 3.99 MB, Deduplicate อัตโนมัติ, โหลดแบบ Lazy) ใน `public/guide/` พร้อม Cache Header ใน [public/_headers](file:///d:/zzchat/public/_headers)
  - ใช้ข้อมูลตัวอย่างภาษาไทยสะอาดบน Local และลบข้อมูลทดสอบชั่วคราวกลับอัตโนมัติหลังแคปเสร็จ
- **อัปเกรดหน้าแสดงคู่มือเป็น Step-Synced Gallery** ([GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx), [GuideView.tsx](file:///d:/zzchat/src/components/views/GuideView.tsx)):
  - กล่องแสดงภาพหน้าจอจริงด้านบน 1 กล่องที่สลับภาพตามขั้นตอนที่ `1–4` ทันที (รองรับ **ปัดซ้าย/ขวา Touch Swipe บนมือถือ** พร้อมแรงเลื่อนตอบสนอง `touch-pan-y` ไม่ชนสกอร์ลแนวตั้งและไม่เผลอเปิด Lightbox, กดปุ่มเลข `1–4`, ปุ่มขั้นก่อนหน้า/ถัดไป, คลิกขั้นตอนด้านล่าง, หรือกด `←`/`→`/`Esc` ใน Lightbox ขยายเต็มจอ) พร้อมปุ่มสลับ **`คอมพิวเตอร์` / `มือถือ`** และปุ่ม **`ไฮไลต์จุดสำคัญ` / `ซ่อนไฮไลต์`**
  - ลดขนาด JS chunk ของ `GuideView` ลงจาก `194.78 kB` → `126.80 kB` (`24.16 kB` gzip)
- **แก้บั๊กเสริมที่พบระหว่างแคปภาพ** ใน [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx): แก้ปุ่มย้อนกลับจาก `xl:hidden` เป็น `2xl:hidden` ให้ตรงกับเลย์เอาต์ Master-Detail บนจอโน้ตบุ๊ก 1280px–1535px
- **การทดสอบ:** `npm run lint`, `npm run build` ผ่าน 0 errors, และ Playwright E2E Local ([smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) เพิ่มตรวจ `naturalWidth > 0` ของภาพจริง WebP ทั้ง Desktop/Mobile) ผ่านครบ **3/3**

---

## 2A. งานรอบก่อนหน้า (Handoff #7 — อัปเกรดคู่มือการใช้งานฉบับสมบูรณ์ 11 บท + ภาพประกอบคอม/มือถือ)

- **ปรับโครงสร้างคู่มือเป็น 11 บทแบ่ง 4 กลุ่มชัดเจนในสารบัญ** ใน [guideData.ts](file:///d:/zzchat/src/components/guide/guideData.ts):
  - **กลุ่ม 1 เริ่มต้น & งานแชตประจำวัน:** บทที่ 01 เข้าสู่ระบบ โปรไฟล์ นามแฝง & เมนูนำทาง / บทที่ 02 รับคิว ตอบแชต ข้อความด่วน (`/`) โน้ตภายใน (`@`) โอนแชต & ปิดเคส / บทที่ 03 เสียงแจ้งเตือน แจ้งเตือนนอกเบราว์เซอร์ ปิดเสียงรายห้อง & ปักหมุด
  - **กลุ่ม 2 LINE OA & บรอดแคสต์:** บทที่ 04 แชต LINE ใน Inbox (Smart Reply 50 วิ, ปุ่มส่งฟอร์มบนหัวห้อง/แถบ LINE มือถือ, 1-Click Tag & Auto-Detect) / บทที่ 05 บรอดแคสต์ LINE (Broadcast ทุกคน & Multicast ตามแท็ก 500 คน/รอบ, 5 บล็อก, ส่งทดสอบ & โควต้า) / บทที่ 06 ตั้งค่าเชื่อมต่อหลาย LINE OA (2 ช่อง Channel ID+Secret, Webhook อัตโนมัติ, 5 สถานะ)
  - **กลุ่ม 3 ลูกค้า รายงาน & ตั้งค่าระบบ:** บทที่ 07 รายชื่อลูกค้า ประวัติแชต แก้ไขข้อมูลแม้ปิดเคส ติดแท็กด่วน & ส่งออก CSV เลือกคอลัมน์ / บทที่ 08 สถิติซัพพอร์ต (Analytics 4 KPI, กราฟรายชั่วโมง, แยก Web vs LINE, หมวดหมู่ & ผลงานทีม) / บทที่ 09 FAQ อัตโนมัติ (6 รูป/ข้อ), ข้อความด่วน (`/` + 5 ตัวแปร + รูปแนบ), หมวดหมู่ & แท็ก / บทที่ 10 แบรนด์ โลโก้ 256×256 Favicon, สีธีม WCAG, 5 บล็อกต้อนรับ, เวลาทำการ UTC+7, โค้ดฝัง Widget & ทีมแอดมิน 11 สิทธิ์
  - **กลุ่ม 4 มุมมองฝั่งลูกค้า:** บทที่ 11 กล่องแชต Web Widget & หน้าฟอร์มกรอกชื่อ-เบอร์ LINE
  - **ล้างข้อมูลเก่าที่ไม่ตรง Lean Mode ออก 100%:** ลบข้อมูล Auto-Assign, ตั้งค่า SLA, ปุ่ม Excel แยก, อัดเสียงสด, Follower Sync, ดาว CSAT และแถบล่างมือถือแบบเก่า
- **อัปเกรดภาพจำลอง UI แบบ Interactive ครบ 22 มุมมอง (11 บท × คอมพิวเตอร์/มือถือ)** ใน [GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx):
  - ตรวจเทียบโค้ด UI/UX จริงทุกไฟล์ (Sidebar 5 แท็บ + Top Bar มีปุ่ม `คู่มือ`, Mobile Bottom Nav 5 แท็บตรงๆ `แชต/ลูกค้า/บรอดแคสต์/สถิติ/ตั้งค่า`, `ChannelBadge` สีทึบ `LINE · ชื่อ OA` และ `Web`, ป้ายสถานะส่งเหนือบับเบิ้ล, `LineBroadcastView` หัวกรมท่า `#243447` + พื้นฟ้า `#8CABD9`, การ์ด LINE OA 3 คอลัมน์, แถบกรองลูกค้า 4 ช่อง, ฟอร์ม LINE 3 ช่อง, ลิมิตอัปโหลด 5 MB ทั้งระบบ) และตรวจด้วยภาพแคป Playwright จริงทั้ง Desktop/Mobile พร้อมแก้บั๊กคอนทราสต์ `ringSolid` บนแถบสีหลักแล้ว
  - ปรับตามชื่อเว็บ โลโก้ สีธีม และโหมดสว่าง/มืดของแต่ละเว็บอัตโนมัติ พร้อมไฮไลต์กรอบสีตรงตามหมุดเลขที่เลือก
- **อัปเกรดหน้าอ่านคู่มือ & ทางเข้า** ใน [GuideView.tsx](file:///d:/zzchat/src/components/views/GuideView.tsx) และ [App.tsx](file:///d:/zzchat/src/App.tsx):
  - เพิ่มการ์ดสรุปเร็ว **"สิ่งที่ต้องรู้ในบทนี้"** + สิทธิ์ที่ต้องใช้ในทุกบท, สารบัญแบ่งกลุ่ม 4 หมวด, ตัวกรอง 4 กลุ่ม (`ทั้งหมด / แอดมินทั่วไป / LINE OA / Superadmin & ตั้งค่า`), รองรับ Deep-link ไป `broadcast` และ `analytics` (ซ่อนอัตโนมัติหากบัญชีไม่มีสิทธิ์), คงปุ่มสลับ `คอมพิวเตอร์ / มือถือ` และ Lightbox ขยายเต็มจอ
  - เพิ่มคำว่า **`คู่มือ`** ข้างไอคอนหนังสือบน Top Bar ของคอมพิวเตอร์ (มือถือคงไอคอนหนังสือเหมือนเดิม)
- **ขยาย Playwright E2E** ใน [smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) และยืนยันผ่านครบ (`npm run lint`, `npm run build`, Playwright Local **3/3**)

---

## 2A. งานรอบก่อนหน้า (Handoff #5 — Full Audit Remediation ครบ Phase 1–4)

### 2.1 Phase 1: แก้แชต LINE Real-time (4 ชั้น) + ปิดช่องโหว่ความปลอดภัย (C1/C2/C3/C4/H1/H2/H5) + CSP
- **แก้บั๊กข้อความ LINE ไม่อัปเดตในห้องแชทจนต้องสลับแท็บ (4 ชั้นครบ):**
  - [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts): เพิ่ม `wsInitSeq` (bump ทุกครั้งที่ได้รับ `init:admin` หรือ `visibilitychange`/`online` พร้อม Reconnect ทันที + random jitter), Upsert `message:updated` กรณีข้อความมาไม่ทัน `message:created`, 401 single-fire guard, และสรุป SLA initial-login แบบ batch
  - [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx): เพิ่ม Auto-Reconciliation เทียบ `selectedRoom.lastMessageAt` กับข้อความล่าสุดในห้อง (พร้อม `lastReconciledRef` ป้องกันยิงซ้ำ), บังคับ reload เมื่อ `wsInitSeq` เปลี่ยน, และใส่ `{ force: true }` บน REST fallback
  - [workers/index.ts](file:///d:/zzchat/workers/index.ts) & [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts): `POST /api/webhooks/line/:webhookKey` ตอบ `200 OK` ทันทีหลังตรวจ HMAC แล้วประมวลผลใน `waitUntilSafe`, ย้ายขาออก LINE (`POST /api/rooms/:id/messages`) ไปรันบน Stateless Worker + รอ `notifyMessageCreated` จบก่อน `notifyMessageUpdated`
  - [workers/db.ts](file:///d:/zzchat/workers/db.ts) & [0005_indexes_and_constraints.sql](file:///d:/zzchat/migrations/0005_indexes_and_constraints.sql): ทำ `upsertLineCustomer`, `findOrOpenLineRoom`, และ `saveMessage` ให้ทน Concurrent `UNIQUE` race, แก้ `startOrResumeWidgetSession` ให้กรอง `COALESCE(channel_type, 'web') = 'web'` ป้องกันลูกค้า Web จับคู่ชนลูกค้า LINE OA
- **ความปลอดภัย (C1–C4, H1–H2, H5) & CSP:**
  - ปิด C1: เพิ่ม `sanitizeCustomerForWidget()` ใน [workers/db.ts](file:///d:/zzchat/workers/db.ts) ลบ `notes`, `tags`, `totalRooms`, `unreadByAdmin` ออกจากการตอบฝั่งลูกค้า
  - ปิด C2: ตรวจ `Content-Length` (>12 MB → `413`) และ Header Auth (`Authorization`/`ed_session`/`X-Customer-Token`) ก่อน `formData()` บน `POST /api/uploads` และปฏิเสธอัปโหลดเข้าห้องที่ปิดแล้ว (`400`)
  - ปิด Legacy `/ws` ช่องโหว่: บล็อก Cross-Origin (`403`) และปฏิเสธ `admin:subscribe` (`4001`) ใน [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts), บังคับเช็ก `expiresAt` ของ Admin Socket ทุกครั้ง
  - RBAC & Privacy: Redact `webhookKey`/`webhookUrl`/`channelId` สำหรับแอดมินที่ไม่มีสิทธิ์ `canManageLineChannel` (`sanitizeLineChannelForAdmin`), เช็ก `canAdminAccessCustomer` บน `PUT /api/customers/:id/tags`, เพิ่ม Replay Guard (`line_form_submissions`) + `LINE_FORM_CSP` + `Cache-Control: no-store` + `Referrer-Policy: no-referrer` บน `/line-form/:token` และ `/api/line/form/:token`
  - แก้ `saveMessage` ไม่ล้าง `unread_by_admin` เมื่อเป็นข้อความระบบ/auto-reply (`preserveUnread`, `preservePreview`), แก้ `updateAdmin` เทียบสิทธิ์ 9-vs-11 และ `categoryIds` แบบ sort เพื่อไม่เด้งหลุดเมื่อเปลี่ยนสถานะ/สี Avatar, เพิ่ม Key Rotation Fallback (`LINE_ENCRYPTION_KEY_PREV`) ใน [workers/lineCrypto.ts](file:///d:/zzchat/workers/lineCrypto.ts)
  - แก้ CSP ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts) และ [public/_headers](file:///d:/zzchat/public/_headers) อนุญาต `https://static.cloudflareinsights.com` (`script-src`) และ `https://cloudflareinsights.com` (`connect-src`)

### 2.2 Phase 2: โทนสี Option A ("Soft Slate & Elevated Graphite") + WCAG AA + Inbox LINE UX & Mobile Nav
- [index.css](file:///d:/zzchat/src/index.css), [branding.ts](file:///d:/zzchat/src/lib/branding.ts), [input.tsx](file:///d:/zzchat/src/components/ui/input.tsx): ใช้โทนสี Option A ทั้ง Light/Dark พร้อม `--input-bg` และสี LINE ที่ผ่าน WCAG AA (`--line-solid`, `--line-tint`, `--line-text`, `--line-border`), เพิ่ม `getAccessibleSolidColor()` คุมคอนทราสต์ทั้งโหมดสว่างและโหมดมืด
- [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx) & [InboxPanes.tsx](file:///d:/zzchat/src/components/views/inbox/InboxPanes.tsx): ย้ายปุ่ม **`ส่งฟอร์มขอชื่อ-เบอร์ LINE`** ขึ้นไปไว้ใน Thread Header หลังชื่อลูกค้าและป้าย `LINE`, ออกแบบ **Composer 2 ชั้น** พร้อมป้ายภาษาไทย (`แนบรูป/ไฟล์`, `อัดเสียง`, `ตอบด่วน (/)`), เพิ่มคีย์บอร์ดนำทาง (`↑`/`↓`/`Enter`/`Tab`/`Esc`) สำหรับ `/` และ `@mention`, กั้นสิทธิ์แก้ไขข้อมูลลูกค้าด้วย `canViewCustomers`, แยก `SmartReplyStatusStrip` ให้หยุด clock เมื่อ token หมดอายุ
- [App.tsx](file:///d:/zzchat/src/App.tsx): ปรับ Mobile Bottom Nav เป็น 4 ปุ่มหลัก + ปุ่ม **`เพิ่มเติม`** เปิด Overflow Sheet เมื่อมีแท็บ >5 รายการ และรองรับ Deep-link จากคู่มือไปแท็บย่อยของ Settings

### 2.3 Phase 3: ตัด `typing` ออกทั้งระบบ + Migration `0005` + คุมโควต้า Paid \$5/เดือน + เสถียรภาพ LINE OA
- **ตัด `typing:update` / `typing:state` ออกทั้งระบบ** ([types.ts](file:///d:/zzchat/src/shared/types.ts), [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts), [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts), [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts), [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx), [InboxPanes.tsx](file:///d:/zzchat/src/components/views/inbox/InboxPanes.tsx), [EmbedDemoView.tsx](file:///d:/zzchat/src/components/views/EmbedDemoView.tsx))
- **Migration `0005`:** [0005_indexes_and_constraints.sql](file:///d:/zzchat/migrations/0005_indexes_and_constraints.sql) เพิ่ม Unique Index (`idx_admins_username_unique`, `idx_rooms_line_open_unique`), 7 Composite Indexes, คอลัมน์ `customers.line_profile_synced_at` และตาราง `line_form_submissions`
- **คุมโควต้า Cloudflare:** Cache `admins` 30 วิ ใน `ChatHub`, O(1) customer socket lookup, รวม RPC (`notifyRoomAction`, `notifyCustomerRoomsUpdated`, `notifyTagsUpdated`), ลดการสแกนซ้ำใน `notifyQueueUpdated`, จำกัด `listRooms` (open ทั้งหมด + resolved สูงสุด 150), Cache LINE Profile 12 ชม., ตรวจ `hasExternalMessageInRoom` ก่อนโหลดสื่อเข้า R2, แยก R2 Prefix (`chat/`, `line/`, `branding/`), เพิ่ม HTTP `Range` (`206 Partial Content`) บน `/uploads/*`, Edge Cache 60 วิ บน `/demo`, Cache 30 วิ บน `/api/analytics`, เปิด `upload_source_maps: true` และลด `head_sampling_rate: 0.2` สำหรับ Production
- **เสถียรภาพ LINE OA:** Token cache fingerprint + 401 auto-refresh, retry Contact Form Flex Card + deterministic `X-Line-Retry-Key`, แสดงบับเบิลที่ส่งฟอร์มล้มเหลวเพื่อให้กดลองใหม่ได้, ป้องกัน Follower Sync ค้างที่ผู้ใช้ที่บล็อก OA, ป้องกัน Broadcast ค้างสถานะ `'sending'` + cap 40 multicast chunks/request, ปฏิเสธ WebP/GIF ก่อนยิง LINE API
- **ล้างโค้ด Legacy:** ย้าย `server/widgetBundle.ts` → [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts), ลบ `server.ts`, `server/`, และ Dependencies Express/SQLite ที่ไม่ได้ใช้ใน [package.json](file:///d:/zzchat/package.json), อัปเกรด [scripts/deploy-sites.mjs](file:///d:/zzchat/scripts/deploy-sites.mjs)

### 2.4 Phase 4: แก้บั๊กทุกแท็บ (7 แท็บ) + คู่มือ + ขยายการทดสอบ E2E & Playwright
- แก้ [dialog.tsx](file:///d:/zzchat/src/components/ui/dialog.tsx) (drag-close), [sound.ts](file:///d:/zzchat/src/lib/sound.ts) (ปลดล็อกเสียงครั้งแรก), [lineImagePrep.ts](file:///d:/zzchat/src/lib/lineImagePrep.ts) (adaptive 3-step resize <1 MB), [WelcomeBlocksManager.tsx](file:///d:/zzchat/src/components/ui/WelcomeBlocksManager.tsx) & [WelcomeImagesManager.tsx](file:///d:/zzchat/src/components/ui/WelcomeImagesManager.tsx) (`authFetch` + `purpose=branding` + `ref` กัน stale closure)
- แก้บั๊กครบทุกหน้า: [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx), [LineBroadcastView.tsx](file:///d:/zzchat/src/components/views/LineBroadcastView.tsx), [AnalyticsView.tsx](file:///d:/zzchat/src/components/views/AnalyticsView.tsx), [EmbedDemoView.tsx](file:///d:/zzchat/src/components/views/EmbedDemoView.tsx), [SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx), [LineSettingsSection.tsx](file:///d:/zzchat/src/components/views/LineSettingsSection.tsx), [FaqManagerSection.tsx](file:///d:/zzchat/src/components/views/FaqManagerSection.tsx)
- อัปเดตคู่มือ [guideData.ts](file:///d:/zzchat/src/components/guide/guideData.ts), [GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx), [GuideView.tsx](file:///d:/zzchat/src/components/views/GuideView.tsx): แก้ตัวแปรเป็น `{{ชื่อลูกค้า}}` / `{{ชื่อแอดมิน}}`, อัปเดต 11 สิทธิ์และบล็อกต้อนรับ 5 รายการ, ลบชื่อเก่า `EdgeDesk`, อัปเดตตำแหน่งปุ่มส่งฟอร์ม LINE + Composer 2 ชั้น, เช็กสิทธิ์ก่อนแสดงปุ่ม Deep-link ไป Settings และเลื่อนขึ้นบนสุดเมื่อเปลี่ยนบท
- ขยายและรันชุดทดสอบผ่าน 100%: [scripts/verify-local.mjs](file:///d:/zzchat/scripts/verify-local.mjs) (**13/13**), [scripts/verify-line-local.mjs](file:///d:/zzchat/scripts/verify-line-local.mjs) (**9/9**), และ [tests/e2e/smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) (**3/3 local passed**; เพิ่ม `RUN_STAGING_E2E=1` สำหรับตรวจ live staging หลัง deploy)

---

## 2A. งานรอบก่อนหน้า (Handoff #4 — Post-LINE OA Full Audit + Playwright Setup)

1. **Full Audit เต็มระบบ (Backend, Frontend 7 แท็บ, ความปลอดภัย, โควต้า Cloudflare Paid \$5/เดือน, Local + Live Staging):**
   - จัดทำรายงานฉบับสมบูรณ์ที่สรุปข้อตกลงทั้งหมดแล้วไว้ที่: [full_audit_post_line_oa.md](file:///C:/Users/Komilaz/.gemini/antigravity/brain/4327b966-9d7a-4022-a43d-5a46944a1ec7/full_audit_post_line_oa.md)
   - จัดทำตัวอย่างออกแบบ UI/Theme แบบ Interactive ไว้ที่: [ui_theme_and_inbox_redesign_preview.html](file:///C:/Users/Komilaz/.gemini/antigravity/brain/4327b966-9d7a-4022-a43d-5a46944a1ec7/ui_theme_and_inbox_redesign_preview.html)
   - ยืนยันบั๊กหลัก **ข้อความ LINE ขึ้นฝั่งซ้าย ("กล่องของฉัน") แต่ไม่ขึ้นหน้าห้องแชทจนต้องสลับแท็บไปมา**: เกิดจาก `init:admin` หลัง WS Reconnect อัปเดต `rooms` แต่ไม่โหลด `messagesByCustomer` ของห้องที่เปิดค้างอยู่ (`InboxView` ผูก `useEffect` แค่ `[selectedRoomId, isActive]`), บวก REST fallback ขาด `{ force: true }`, RPC race `message:created`/`message:updated`, และ Concurrent LINE Webhook non-atomic `SELECT -> INSERT`
   - ยืนยันช่องโหว่จริงบน Local & Live Staging: C1 (`sanitizeRoomForCustomer` & `/api/line/form/:token` รั่ว `customer.notes`/`tags`/`unreadByAdmin`), C2 (`POST /api/uploads` เรียก `formData()` ก่อน Auth), Legacy `/ws` เปิดรับข้าม Origin `101`, `/line-form/:token` ขาด CSP + `Cache-Control: no-store`, และ Playwright จับ CSP บน `demo-staging.zzchat.xyz` บล็อก `https://static.cloudflareinsights.com/beacon.min.js`
2. **ติดตั้ง Playwright พร้อมชุด Smoke Audit:**
   - เพิ่ม `@playwright/test` ใน [package.json](file:///d:/zzchat/package.json) พร้อมสคริปต์ `npm run test:e2e` และ `npm run test:e2e:ui` และดาวน์โหลด Chromium แล้ว
   - สร้าง [playwright.config.mjs](file:///d:/zzchat/playwright.config.mjs) และ [tests/e2e/smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) และเพิ่มโฟลเดอร์ผลเทสต์ใน [.gitignore](file:///d:/zzchat/.gitignore)
   - ทดสอบ `npm run lint` (0 errors) และ `npx playwright test -g "Local Admin Dashboard"` ผ่าน 100% (7.3s)

---

## 2A. งานรอบก่อนหน้า (Handoff #3 — Phase 2: Multi-LINE OA Omnichannel Integration ครบ Phase 2.1–2.4)

พัฒนาฟีเจอร์เชื่อมต่อ **หลายบัญชี LINE Official Account (Multi-LINE OA)** เข้าสู่ระบบ ZZChat ครบทุกส่วนและแยกสถานะ/ข้อมูลชัดเจนต่อบัญชี OA:

### 2.1 ฐานข้อมูล ความปลอดภัย และ Backend Engine
- **Migration ใหม่ (Strictly Additive):** [0004_line_oa_integration.sql](file:///d:/zzchat/migrations/0004_line_oa_integration.sql) — เพิ่มตาราง `line_channels`, `line_broadcasts` และคอลัมน์ช่องทาง/Smart Reply/Delivery Status ใน `customers`, `rooms`, `messages` พร้อม Unique Index แยก `(line_channel_id, line_user_id)` ต่อบัญชี OA และ Idempotency Index `(room_id, external_message_id)`
- **ความปลอดภัยและการเข้ารหัส:** [workers/lineCrypto.ts](file:///d:/zzchat/workers/lineCrypto.ts) — เข้ารหัส `Channel Secret` และ `Access Token` ใน D1 ด้วย **AES-256-GCM** (HKDF จาก Worker Secret แยกจาก D1), Masking ใน API Response (ห้ามคืน Secret จริง), ตรวจ Webhook 2 ชั้น (`webhookKey` + HMAC-SHA256 `X-Line-Signature` แบบ constant-time), และ Signed HMAC Token สำหรับหน้าฟอร์มกรอกชื่อ-เบอร์ `/line-form/:token`
- **LINE Messaging API Client & Service:** [workers/lineApi.ts](file:///d:/zzchat/workers/lineApi.ts) และ [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts)
  - รองรับ 2 โหมดเชื่อมต่อ: **โหมดด่วน 2 ช่อง (Channel ID + Channel Secret)** ออก Stateless Access Token v3 อัตโนมัติ (Cache 12 นาที) และ **โหมด Long-lived Access Token**
  - ตั้งค่า Webhook URL อัตโนมัติ (`PUT /v2/bot/channel/webhook/endpoint`), ทดสอบ Webhook (`POST /v2/bot/channel/webhook/test`), ดึงข้อมูล OA (`bot/info`) และโควต้ารายเดือน (`quota` + `consumption`)
  - รับ Webhook Events (`message` text/image/video/audio/file/sticker/location พร้อมดึงไฟล์เก็บลง R2, `follow` พร้อมตัวเลือกส่งข้อความต้อนรับฟรี, `unfollow` คัดออกจาก Multicast อัตโนมัติ)
  - **Smart Reply Engine:** Atomic `claimRoomReplyToken` ใน D1 → ส่ง Reply API (ฟรี 0 โควต้า, นับยอดประหยัดรายเดือน) → สลับ Push API อัตโนมัติพร้อม `X-Line-Retry-Key` เมื่อหมดเวลา/ใช้แล้ว + ปุ่มลองส่งใหม่หากล้มเหลว
  - **Follower Sync (Verified OA):** ดึงรายชื่อผู้ติดตามแบบ Chunked Pagination (แจ้งชัดเจนอัตโนมัติหากเป็นบัญชีโล่เทา)
  - **Broadcast & Multicast Engine:** ส่ง Broadcast ถึงทุกคนใน OA หรือ Multicast ตามแท็ก (แบ่งรอบยิงอัตโนมัติครั้งละ 500 คน + `X-Line-Retry-Key`)
- **Integration ใน Backend:** อัปเดต [workers/db.ts](file:///d:/zzchat/workers/db.ts), [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts), [wrangler.jsonc](file:///d:/zzchat/wrangler.jsonc), [wrangler.example.jsonc](file:///d:/zzchat/wrangler.example.jsonc), และ `wrangler.local.jsonc` (เพิ่ม `"/line-form/*"` ใน `run_worker_first`)

### 2.2 สิทธิ์แอดมิน หน้าตั้งค่า LINE OA, บรอดแคสต์, Inbox, Customers, Analytics & คู่มือ
- **RBAC สิทธิ์ใหม่ 2 รายการ** ใน [types.ts](file:///d:/zzchat/src/shared/types.ts) และ [SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx): `canManageLineChannel` (Superadmin เปิดสิทธิ์ให้แอดมินรายบุคคลมาตั้งค่า LINE OA ได้) และ `canSendLineBroadcast`
- **หน้าตั้งค่า Multi-LINE OA & สถานะเชื่อมต่อ:** [LineSettingsSection.tsx](file:///d:/zzchat/src/components/views/LineSettingsSection.tsx) — คู่มือ 4 ขั้นตอนวิธีเชื่อมและเอา API Token ในหน้าเดียวกัน, การ์ดสถานะเรียลไทม์แยกแต่ละ OA (เช็กลิสต์ 4 จุด, โควต้าเดือนนี้, ยอดประหยัดตอบฟรี, ปุ่มคัดลอก/ตั้ง Webhook อัตโนมัติ/ทดสอบ/ซิงก์ผู้ติดตาม/เปิด-ปิด/ลบ)
- **หน้าบรอดแคสต์ LINE:** [LineBroadcastView.tsx](file:///d:/zzchat/src/components/views/LineBroadcastView.tsx) (Lazy-loaded ใน [App.tsx](file:///d:/zzchat/src/App.tsx)) — เลือก OA ต้นทาง, โหมด Broadcast / Multicast ตามแท็ก, ตัวสร้างสูงสุด 5 บล็อก, พรีวิวหน้าจอมือถือ LINE, ปุ่มส่งทดสอบเข้า LINE ตัวเอง, Modal ยืนยันพร้อมโควต้า และประวัติการส่งแยกตาม OA
- **อัปเกรด Inbox & การเก็บชื่อ-เบอร์:** [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx), [InboxPanes.tsx](file:///d:/zzchat/src/components/views/inbox/InboxPanes.tsx), [contactExtractor.ts](file:///d:/zzchat/src/lib/contactExtractor.ts), [lineImagePrep.ts](file:///d:/zzchat/src/lib/lineImagePrep.ts) — ป้ายสีแยกแต่ละ OA, Avatar, ตัวกรองช่องทาง, แถบนับถอยหลังตอบฟรี Smart Reply, ป้ายสถานะส่ง+ปุ่มลองใหม่, 1-Click Bubble Tagging (ชื่อ/เบอร์/โน้ต), Auto-Detect Banner แบบไม่ทับข้อมูลเอง, ปุ่มส่งการ์ดฟอร์มขอชื่อ-เบอร์ (`/line-form/:token`), และแปลงรูปเป็น JPEG/PNG อัตโนมัติสำหรับห้อง LINE
- **อัปเกรด CustomersView, AnalyticsView & Guide:** [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx) (กรองตาม OA, อนุญาตแก้ไขชื่อ/โน้ตลูกค้า LINE แม้ยังไม่มีเบอร์, Export คอลัมน์ช่องทาง & ชื่อ LINE), [AnalyticsView.tsx](file:///d:/zzchat/src/components/views/AnalyticsView.tsx) (ตารางสรุปแยกช่องทาง Web vs แต่ละ LINE OA + Export), [guideData.ts](file:///d:/zzchat/src/components/guide/guideData.ts) & [GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx) (เพิ่มบทที่ 07 LINE OA)
- **ชุดทดสอบ Local E2E ใหม่:** [scripts/verify-line-local.mjs](file:///d:/zzchat/scripts/verify-line-local.mjs) (9/9 passed)

---

## 2A. สรุปงานรอบก่อนหน้า (Handoff #2 — Performance Optimization + Smart Placement)

ปรับปรุงประสิทธิภาพเต็มระบบทั้ง Frontend, Backend D1/Durable Object, และ Cloudflare Staging ตามรายงาน Performance Audit (`staging_performance_audit.md`) ครบ Phase 1 + Phase 2 + Phase 3 (Smart Placement & Bounded SQL):

### 2.1 Frontend & Instant Tab/Page Switching
- **แก้บั๊ก Vite 8/Rolldown `manualChunks`** ใน [vite.config.ts](file:///d:/zzchat/vite.config.ts): Normalize พาธ Windows (`/`), แยก `vendor-react` และ `vendor-icons` ชัดเจน ปล่อยให้ `recharts` + `d3-*` + `@reduxjs/toolkit` + `immer` (462.7 KB) อยู่ใน Async Chunk ของ `AnalyticsView` เท่านั้น — ตัด **-423 KB raw (-54%)** ออกจาก Boot Critical Path (`dist/index.html` ไม่มี `modulepreload` ของกราฟอีกต่อไป)
- **Non-blocking Google Fonts & Cached `Intl.DateTimeFormat`**: ปรับ [index.html](file:///d:/zzchat/index.html) ให้โหลดฟอนต์แบบไม่บล็อก First Paint และ Cache `Intl.DateTimeFormat` ระดับ Module ใน [utils.ts](file:///d:/zzchat/src/lib/utils.ts)
- **Visited-Tab Keep-Alive + `startTransition` + Hover/Idle Prefetch** ใน [App.tsx](file:///d:/zzchat/src/App.tsx): คง DOM/State ของแท็บที่เคยเปิดไว้ (ซ่อนด้วย CSS `hidden` ไม่ Unmount ทิ้ง), Preload `InboxView` ขนานกับ `GET /api/auth/me` ตอนบูต, Idle-prefetch แท็บเบา และ Hover/Focus Prefetch ปุ่มเมนูทุกตัว
- **ปรับ `CustomersView` ให้เปิดและคลิกทันที** ใน [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx): ตัดหน่วงเทียม `180 ms` ออกจากการเปิดหน้าและเปลี่ยน Dropdown (คง Debounce เฉพาะช่องค้นหา), เพิ่ม SWR Cache (รายชื่อ + ประวัติลูกค้า LRU 30 ราย) + `AbortController`, ทำ Optimistic Tag Toggle (ไม่ต้องยิงโหลด `/history` + `/customers` ซ้ำ), และเพิ่ม `loading="lazy" decoding="async"`
- **ปรับ `InboxView` ให้สลับห้องทันทีและพิมพ์ลื่นไม่กระตุก**:
  - แยกส่วนประกอบหลัก (`RoomListRow`, `MessageTimeline`, `CustomerContextPane`) ด้วย `React.memo` และยุบ Timer คิวทั้งหมดเป็น **1 shared 1-second clock (`useSyncExternalStore`)** ใน [InboxPanes.tsx](file:///d:/zzchat/src/components/views/inbox/InboxPanes.tsx) และ [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx)
  - กั้นการส่ง WS `room:mark_read` เฉพาะเมื่อ `selectedRoom.unreadByAdmin > 0`, เพิ่ม `AbortController` + TTL Cache 30 วิ สำหรับ `loadRoomDetail` + `pastRoomsByCustomer` ใน [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts), และใช้ `scrollIntoView({ behavior: 'auto' })` ตอนสลับห้อง
- **ปรับ `AnalyticsView`, `EmbedDemoView`, `SettingsView`, `FaqManagerSection`**:
  - [AnalyticsView.tsx](file:///d:/zzchat/src/components/views/AnalyticsView.tsx): เพิ่ม Cache แยกตาม Range + `AbortController`, คงข้อมูลเดิมแบบจางระหว่างโหลด Range ใหม่, และปิด Animation กราฟ (`isAnimationActive={false}`)
  - [EmbedDemoView.tsx](file:///d:/zzchat/src/components/views/EmbedDemoView.tsx): ใช้ `matchMedia('(min-width: 1536px)')` + `isActive` เพื่อไม่ Mount `<InboxView compactMode />` ซ้ำบนจอ `< 2xl`
  - [SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx) และ [FaqManagerSection.tsx](file:///d:/zzchat/src/components/views/FaqManagerSection.tsx): ลดการยิง `refresh*()` ซ้ำเมื่อ WebSocket เชื่อมต่ออยู่

### 2.2 Backend D1 Batching, ChatHub, Edge Cache & Smart Placement
- **รวมคำสั่ง D1 เป็น `db.batch()` + Bounded SQL** ใน [workers/db.ts](file:///d:/zzchat/workers/db.ts):
  - `getRoomById` และ `getRoomDetailBundle` (`GET /api/rooms/:id`): ยุบจาก 4 รอบเรียงต่อกัน → **1 D1 batch**
  - `hydrateRooms`: โหลดเฉพาะ `customer_id IN (...)` แบบแบ่ง Chunk (ไม่สแกนตาราง `customers` ทั้งตาราง) + รองรับ Preloaded data
  - `getAdminInitBundle`: รวม 9 คำสั่งตอน `admin:subscribe` (รวม `cannedResponses`) ใน 1 D1 batch + ไม่ยิง 4 ตารางซ้ำ
  - `listCustomerDirectory`: ทำ SQL Filtering (`INSTR(LOWER(...), ?) > 0` ปลอดภัยกับภาษาไทย >50 ไบต์) + `LIMIT/OFFSET` ใน D1 แล้วค่อย Hydrate เฉพาะลูกค้าที่ตรงเงื่อนไข
  - `getAnalyticsSummary` + `getCustomerDetailHistory`: ยุบเป็น 1 D1 batch และไม่ยิง `site_settings` ซ้ำ 2 รอบใน `GET /api/analytics`
- **ปรับ `ChatHub` & Public API Edge Cache** ใน [workers/chatHub.ts](file:///d:/zzchat/workers/chatHub.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts), [types.ts](file:///d:/zzchat/src/shared/types.ts):
  - ส่ง `cannedResponses` มากับ `init:admin` และเพิ่ม WS `canned:updated`
  - `room:mark_read` เช็ก `unreadByAdmin > 0` + `WHERE id = ? AND unread_by_admin > 0` และ Broadcast ตรงโดยไม่ยิง `getRoomById` ซ้ำ
  - เพิ่ม Edge Cache (`caches.default` 60 วิ) + Auto-Purge เมื่อแก้ไข + `ETag` / `304 Not Modified` + `Cache-Control: no-cache` (ป้องกัน Cloudflare Zone Browser Cache TTL 4 ชม. ทับข้อมูล JSON) ให้ `/api/settings/public`, `/api/categories`, `/api/faqs/public`
- **เปิด Smart Placement (`"placement": { "mode": "smart" }`)** ใน [wrangler.jsonc](file:///d:/zzchat/wrangler.jsonc), [wrangler.example.jsonc](file:///d:/zzchat/wrangler.example.jsonc), และ `wrangler.local.jsonc` และ Deploy ขึ้น `zzchat-staging` เรียบร้อยแล้ว

---

## 2B. สรุปงานรอบก่อนหน้า (Handoff #1)

### 2.1 Full Audit & Verification (ครบ 8 หมวด) + ปรับปรุงสถาปัตยกรรม
- ตรวจโค้ดจริงทุกไฟล์ (Workers + Static Assets, D1 15 ตาราง + 100% Parameterized SQL + `db.batch()`, Durable Object WebSocket Hibernation API, R2 Magic Bytes + Private Serve, Security/RBAC/CSRF/Non-leakage) และทดสอบจริงบน Local `wrangler dev` ผ่านครบ 100%
- แก้ไขคำภาษาไทยใน UI ไม่ให้มีคำเทคนิค `SLA` / `CSAT` หรือคำว่า `โอนสาย` ใน [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx) และ [guideData.ts](file:///d:/zzchat/src/components/guide/guideData.ts)
- เพิ่ม **Cloudflare Edge CDN Cache (`caches.default`) + `ETag` + `304 Not Modified`** สำหรับ `/widget.js` (`s-maxage=3600`, auto-versioned ETag) และ `/uploads/:filename` (`immutable` 1 ปี) ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts) และ `/assets/*` ใน [public/_headers](file:///d:/zzchat/public/_headers)
- เพิ่ม **Host-aware Demo Routing** (`DEMO_HOST` + `PUBLIC_CHAT_ORIGIN`) ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts) ให้โดเมน Demo (`demo-staging.*`, `demo1`–`demo6.*`) แสดงเฉพาะหน้า Demo ที่ฝัง Widget ข้ามโดเมนจริง และบล็อก Admin SPA/API ทั้งหมดเป็น HTTP 404
- เพิ่ม **Cloudflare Turnstile แบบ Optional ที่หน้าล็อกอินแอดมิน** (ตรวจ `siteverify` ทั้ง `success`, `action: "admin_login"`, และ `hostname`) ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts), [AuthGate.tsx](file:///d:/zzchat/src/components/AuthGate.tsx), และ CSP ใน [public/_headers](file:///d:/zzchat/public/_headers) (บน Local ปิดอัตโนมัติเมื่อไม่ได้ตั้งค่า)
- สร้างระบบ **Multi-Site One-Command Release** พร้อม **Pre-flight Isolation Validator** ใน [scripts/deploy-sites.mjs](file:///d:/zzchat/scripts/deploy-sites.mjs), อัปเดต [wrangler.example.jsonc](file:///d:/zzchat/wrangler.example.jsonc), [package.json](file:///d:/zzchat/package.json), และ [CLOUDFLARE_DEPLOY.md](file:///d:/zzchat/CLOUDFLARE_DEPLOY.md)

### 2.2 ฟีเจอร์ใหม่ตามคำขอจากผลทดสอบ Staging
1. **แก้ไขข้อมูลลูกค้า & ติดแท็กได้แม้ปิดเคสแล้ว:**
   - เพิ่มคอลัมน์ `customers.notes` ใน [0003_customer_notes_and_welcome_blocks.sql](file:///d:/zzchat/migrations/0003_customer_notes_and_welcome_blocks.sql)
   - เพิ่ม API `PATCH /api/customers/:id` ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts) และ `updateCustomerProfile` ใน [workers/db.ts](file:///d:/zzchat/workers/db.ts) + รองรับค้นหา/Export คอลัมน์ `notes`
   - อัปเกรด [CustomersView.tsx](file:///d:/zzchat/src/components/views/CustomersView.tsx) เพิ่มปุ่ม **"แก้ไขข้อมูล"** (ชื่อ, นามสกุล, เบอร์โทร, รายละเอียดลูกค้า), แสดงแถบติดแท็กตลอดแม้เคสปิดแล้ว และเพิ่มปุ่ม **"+ สร้างแท็ก"** ในหน้าเดียวกัน
2. **ข้อความต้อนรับ & รูปโปรโมชั่น (ผสมได้สูงสุด 5 รายการ + Drag & Drop):**
   - เพิ่มคอลัมน์ `site_settings.welcome_blocks_json` และรองรับ `welcomeBlocks` (สูงสุด 5 รายการ ผสมข้อความ+รูปภาพเรียงตามลำดับ) ใน [types.ts](file:///d:/zzchat/src/shared/types.ts), [workers/db.ts](file:///d:/zzchat/workers/db.ts), [workers/index.ts](file:///d:/zzchat/workers/index.ts)
   - สร้าง [WelcomeBlocksManager.tsx](file:///d:/zzchat/src/components/ui/WelcomeBlocksManager.tsx) และผูกเข้า [SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx) พร้อมตัวอย่างลำดับฝั่งลูกค้าแบบเรียลไทม์
3. **โลโก้เว็บ PNG + ย่อขนาดอัตโนมัติ:**
   - เพิ่มระบบย่อขนาดโลโก้อัตโนมัติฝั่ง Client เป็น PNG สูงสุด **256×256 px** (คงพื้นหลังโปร่งใสและอัตราส่วน) ใน [SettingsView.tsx](file:///d:/zzchat/src/components/views/SettingsView.tsx) และเปลี่ยนการแสดงผลโลโก้ใน [App.tsx](file:///d:/zzchat/src/App.tsx) / [AuthGate.tsx](file:///d:/zzchat/src/components/AuthGate.tsx) เป็น `object-contain`
4. **นำข้อมูลตัวอย่างขึ้น Staging:**
   - สร้าง [scripts/seed-staging.sql](file:///d:/zzchat/scripts/seed-staging.sql) (แบบปลอดภัย ไม่ทับบัญชี `superadmin` หรือข้อมูลเดิม) และรันนำเข้า `zzchat-staging-db` เรียบร้อยแล้ว

---

## 3. สถานะทรัพยากร Cloudflare ปัจจุบัน

- **บัญชี & แพ็กเกจ:** เปิดใช้งาน **Workers Paid (\$5/เดือน)**, **R2 Paid** (ฟรีเทียร์ 10 GB), และ **Observability** เรียบร้อยแล้ว; โดเมน `zzchat.xyz` สถานะ **`active`**
- **การตั้งค่าระดับโซน `zzchat.xyz` (เปิดใช้งานแล้ว — ฟรี \$0):**
  - Performance & Cache: `HTTP/2`, `HTTP/3`, `Brotli`, `WebSockets`, `Early Hints: on`, `0-RTT: on`, `Smart Tiered Cache: on`, `Browser Cache TTL: 0 (Respect Existing Headers)`, `Rocket Loader: off`, `Email Obfuscation: off`
  - SSL/TLS & WAF: `SSL: Full (Strict)`, `Always Use HTTPS: on`, `Min TLS Version: 1.2`, `TLS 1.3: on`, `HSTS: enabled (6 เดือน, includeSubDomains, nosniff, preload=false)`, `Free Bot Fight Mode: off` *(กันชน LINE Webhook)*, **WAF Rate Limiting (1 กฎฟรี — `ZZChat Free Rate Limit`)**: จำกัด `POST /api/auth/login`, `/api/widget/session`, `/api/uploads` ≤ 20 req / 10s / IP (ไม่กระทบ `/api/webhooks/line/*`)
- **Staging (`env.staging` ใน `wrangler.local.jsonc` — ออนไลน์แล้ว):**
  - **Worker:** `zzchat-staging` (`workers_dev: false`, `preview_urls: false`, `placement.mode: "smart"`, `upload_source_maps: true`, Cron `"0 3 * * *"`)
  - **D1 Database:** `zzchat-staging-db` (โซน `APAC`, Migration `0001`–`0005` + `seed-staging.sql`)
  - **R2 Bucket:** `zzchat-staging-uploads` (`r2.dev` ปิดอยู่, **Lifecycle Rules เปิดแล้ว:** คง `Default Multipart Abort Rule` + ลบอัตโนมัติเฉพาะ `chat/` และ `line/` ที่อายุเกิน **90 วัน**, ไม่ลบ `branding/`)
  - **Durable Object:** `CHAT_HUB` / `ChatHub`
  - **Custom Domains:** `staging.zzchat.xyz` และ `demo-staging.zzchat.xyz`
  - **Secrets ที่ตั้งแล้ว (เฉพาะชื่อคีย์):** `SUPERADMIN_USERNAME`, `SUPERADMIN_PASSWORD`, `WIDGET_SIGNING_SECRET`, `LINE_ENCRYPTION_KEY`, `TURNSTILE_SECRET_KEY`
- **Turnstile Widget (ใช้ร่วมกันเฉพาะหน้าล็อกอินแอดมิน):**
  - **ชื่อ:** `zzchat-admin-login` (โหมด Managed)
  - **Public Sitekey:** `0x4AAAAAAGlqbMF93Qs1UGQc`
  - **Hostnames ที่ลงทะเบียนแล้ว:** `staging.zzchat.xyz`, `chat1.zzchat.xyz` – `chat6.zzchat.xyz`
- **Production (`chat1` – `chat6`):** ยังไม่ได้สร้างทรัพยากรใดๆ

---

## 4. ข้อตกลงและนโยบายของผู้ใช้ (User Decisions & Conventions)

1. **โดเมน & โครงสร้างแยกทรัพยากร 100% ("แชตใครแชตมัน"):**
   - Staging: `staging.zzchat.xyz` + `demo-staging.zzchat.xyz`
   - Production: `chat1.zzchat.xyz` (เริ่ม Production ระยะแรกที่ **`chat1` ตัวเดียว** แล้วขยายเป็น `chat2`–`chat6` โดยไม่มี `demo1`–`demo6` แยกบน Production เพื่อลด Attack Surface และประหยัดโควต้า)
2. **ชุดป้องกัน Cloudflare ที่ตกลงใช้ (ฟรี \$0 — อัปเดตหลังเชื่อม LINE OA):**
   - ✅ ใช้: (1) **Turnstile** เฉพาะหน้าล็อกอินแอดมิน, (3) **WAF Rate Limiting (1 กฎฟรี)**, (5) **DDoS + SSL Full (Strict) + Always HTTPS + HSTS**, (6) **App-Level Security ใน Worker** + **HMAC-SHA256 2 ชั้นสำหรับ LINE Webhook**
   - ❌ **ไม่ใช้:** Zero Trust / Cloudflare Access (ติดลิมิต 50 users), **ไม่ใช้** Geo-filter WAF Custom Rules, และ **คง Free Bot Fight Mode เป็น OFF** *(เพราะ Free Plan ไม่มี Skip Rule และเสี่ยงบล็อกเซิร์ฟเวอร์ LINE Webhook `LineBotWebhook/2.0`)*
   - ❌ **ห้ามใส่ Turnstile ในกล่องแชต `/widget.js`** ที่ลูกค้าเอาไปฝังบนเว็บภายนอก
   - ℹ️ ควรขออนุมัติปิด `email_obfuscation` บนโซน `zzchat.xyz` เพื่อไม่ให้ชน CSP
3. **บัญชี Superadmin เริ่มต้น (Staging & `chat1`–`chat6`):**
   - ใช้บัญชีเริ่มต้นเดียวกับ Local เพื่อให้แอดมินแต่ละเว็บเข้าไปเปลี่ยนรหัสผ่านเองครั้งแรก (ระบบ `loginAdmin` ยึดรหัสใหม่ใน D1 เป็นหลักและยกเลิกรหัสเริ่มต้นทันทีหลังเปลี่ยน)
4. **ข้อตกลงจากการทำ Full Audit รอบล่าสุด (ล็อกสเปกพร้อมเริ่มแก้ในแชทใหม่):**
   - **ตัด `typing:update` / `typing:state` ออกทั้งระบบ** (Client, Widget, EmbedDemo, `useLiveDesk`, `ChatHub`, `types.ts`) — ไม่แสดงสถานะกำลังพิมพ์เพื่อประหยัดโควต้า DO GB-s, DO Requests และ D1 สูงสุด
   - **โทนสี Dark UI & Light UI ใหม่ — เลือกตัวเลือก A ("Soft Slate & Elevated Graphite"):**
     - **Light:** `--background: #EEF2F7`, `--card: #F9FAFC`, `--popover: #FFFFFF`, `--secondary: #E4EBF3`, `--muted: #E8EEF5`, `--foreground: #172030`, `--muted-foreground: #526075`, `--border: #D6DFEA`, `--input: #C0CDDC` (พื้นช่อง `#FFFFFF`)
     - **Dark:** `--background: #141923`, `--card: #1B2230`, `--popover: #222B3C`, `--secondary: #252F42`, `--muted: #1E2636`, `--foreground: #E6EDF7`, `--muted-foreground: #94A3B8`, `--border: #2B364A`, `--input: #3C4B66` (พื้นช่อง `#161C27`)
     - ปรับสี LINE Badge/Button ให้ผ่าน WCAG AA (`#058B3E`/`#059642` + Soft Emerald Tint แทน `#06C755` ขาวบนเขียว 2.2:1) และอัปเกรด `branding.ts` ให้คุม Contrast ทั้งโหมดสว่างและโหมดมืด
   - **เลย์เอาต์ห้องแชท LINE OA ใหม่:** ย้ายปุ่ม **`ส่งฟอร์มขอชื่อ-เบอร์ LINE`** จากแถบล่างขึ้นไปไว้ใน **Thread Header ด้านบนหลังชื่อลูกค้าและป้าย `LINE`**, และปรับแถบเครื่องมือพิมพ์ข้อความด้านล่างเป็น **Composer 2 ชั้น** พร้อมป้ายข้อความภาษาไทยชัดเจน (`แนบรูป/ไฟล์`, `อัดเสียง`, `ตอบด่วน (/)`)
5. **ความปลอดภัย Cloudflare & นโยบาย Git:**
   - ปฏิบัติตาม [AGENTS.md](file:///d:/zzchat/AGENTS.md) ทุกข้อ — ทุกคำสั่ง Write/Mutating บน Cloudflare Remote ต้องแจ้งรายชื่อทรัพยากรและรอผู้ใช้ยืนยันอนุมัติก่อนเสมอ
   - **กฎ Git Commit/Push ([AGENTS.md](file:///d:/zzchat/AGENTS.md) ข้อ 5):** หลังมีการปรับปรุงแก้ไขงานหรือ Deploy ขึ้น Staging / Production **ต้องถามผู้ใช้ทุกครั้ง** ว่าจะให้ `git commit` & `git push` ขึ้น GitHub หรือไม่ (ห้าม commit/push เองโดยอัตโนมัติ และต้องตรวจสแกน Secret/UUID ก่อนเสมอ)

---

## 5. งานถัดไปที่รอทำ (Next Steps)

1. **ทดสอบใช้งานจริงบน Staging (`https://staging.zzchat.xyz` & `https://demo-staging.zzchat.xyz`):**
   - ให้ผู้ใช้ลองทักข้อความเข้า LINE OA (`Lineทดสอบ`) เพื่อยืนยันข้อความขึ้นห้องแชตแบบ Real-time ทันทีโดยไม่ต้องสลับแท็บ, ตรวจโทนสี Option A ทั้ง Light/Dark, ปุ่มส่งฟอร์ม LINE บนหัวห้อง, Composer 2 ชั้นภาษาไทย และเมนูมือถือ `เพิ่มเติม`
2. **เมื่อ Staging ผ่านการทดสอบแล้ว — ขึ้น Production ระยะที่ 1 (`chat1`)** *(ต้องขออนุมัติแยกตาม `AGENTS.md`)*:
   - สร้าง `zzchat-chat1-db` (`--location=apac`) และ `zzchat-chat1-uploads` (ปิด `r2.dev`)
   - เพิ่มบล็อก `env.chat1` ใน `wrangler.local.jsonc` (`chat1.zzchat.xyz` + `demo1.zzchat.xyz` + `TURNSTILE_SITE_KEY` + `TURNSTILE_HOSTNAMES: "chat1.zzchat.xyz"`)
   - รัน `npm run release:prod:dry` → `npm run release:prod` (**ห้ามรัน `seed.sql` หรือ `seed-staging.sql` บน Production เด็ดขาด**)
   - ตั้ง Secrets ของ `zzchat-chat1` (`SUPERADMIN_USERNAME`, `SUPERADMIN_PASSWORD`, `WIDGET_SIGNING_SECRET`, `LINE_ENCRYPTION_KEY`, `TURNSTILE_SECRET_KEY`)
3. **ตั้งค่าความปลอดภัย & คุมงบระดับบัญชี/โซน `zzchat.xyz`:**
   - ✅ ปิด `email_obfuscation`, คง Free Bot Fight Mode = **OFF**, ตั้ง **WAF Rate Limiting** (1 กฎฟรี), ตั้ง **R2 Lifecycle Rule** (`chat/` & `line/` **90 วัน**) บน `zzchat-staging-uploads`, และตั้ง Secret `LINE_ENCRYPTION_KEY` บน `zzchat-staging` เรียบร้อยแล้ว
   - ⏳ เมื่อสร้าง Production `chat1`: อย่าลืมตั้ง R2 Lifecycle Rule (`chat/` & `line/` **90 วัน**) บน `zzchat-chat1-uploads` และตั้ง **Usage/Billing Notifications** ใน Cloudflare Dashboard คุมงบ \$5/เดือน
4. **ระยะขยายอนาคต:** เพิ่ม `chat2`–`chat6` ใน `wrangler.local.jsonc` แล้วสั่งอัปเดตพร้อมกันด้วย `npm run release:prod`

---

## 6. คำสั่งสำคัญ (Quick Commands)

```powershell
# ตรวจโค้ด & บิลด์ (Local)
npm run lint
npm run build

# รันทดสอบ Local (wrangler dev)
npx wrangler d1 migrations apply DB --local -y
npm run db:seed:local
npm run dev:cf
node scripts/verify-local.mjs http://127.0.0.1:8787

# ทดสอบ Playwright UI E2E (Local + Staging public surface)
npm run test:e2e

# ปล่อยเวอร์ชันขึ้น Staging / Production (ต้องได้รับอนุมัติก่อนรันจริงเสมอ)
npm run release:staging:dry
npm run release:staging
npm run release:prod:dry
npm run release:prod
```

---

## 7. ประวัติรอบงาน (Handoff Log)

- **2026-12-09 (Handoff #11 — Full System Bottleneck & Quota Audit Remediation ครบ Phase A + B + C + Deploy Staging สำเร็จ):** ปิดบั๊ก P0-1 Ghost Room Auto-Resume (`resumeOnly: true` + `roomStatus` cache), ลบ `getRoomPinMuteAdminIds()` + เปลี่ยน `queue:updated` 150 ห้องเป็น Delta `room:updated` + คำนวณคิวฝั่ง Client + Auth ใน RAM/DO SQLite (`workers/chatHub.ts`), ปรับ LINE API ตรงสเปก 2026 (`HTTP 409` = ok, `ev.mode === 'standby'`, `contentProvider.type === 'external'`, `webhookEventId` dedup, Streaming 0-copy `FixedLengthStream` 5 MB + `/content/preview`, Throttle `touchLineChannelWebhook` 10 นาที, รูป Canned/FAQ ผ่าน `prepareImageForLine`), แก้ `visibilitychange` ไม่ล้าง Cache + เพิ่ม Cursor Pagination `LIMIT 50` (Inbox/Customers/Widget) + `CustomersView` โหลดทีละ 50 คน + Widget Incremental DOM + ตัด Google Fonts + Isolate Session Cache 20 วิ, ล้าง Dead Code + ตัด `node:crypto`/`nodejs_compat` + ปิด `traces` ทุก env + Migration `0006`, ยุบ D1 Round-trips ต่อข้อความ LINE เหลือ 2–3 รอบ + 2-Phase Webhook Parallel Stream + ฟีเจอร์ฟรี **LINE Mark as Read** & **Loading Animation**, ย้าย `/widget.js` เป็น Static Asset (`dist/widget.js` 0 Worker Reqs) + `/api/widget/bootstrap`, ย้าย Web Chat & Room Actions ไป **WS 20:1 Billing (`requestId` + `action:ack`)**, และวางโครงสร้าง Phase C ครบ (**DO SQLite Hot Read Cache**, **`PUBLIC_MEDIA_ORIGIN` R2 Custom Domain**, **Cloudflare Queues `LINE_QUEUE` + `queue()` Handler**, **D1 Read Replication `withSession`**); ผ่านทดสอบ Local ครบ 100% (`verify-local.mjs` **13/13**, `verify-line-local.mjs` **9/9**, Playwright Local **3/3**, Audit Targeted Checks **6/6**) และ **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`0006` 7 คำสั่งใน 1.85 ms, เวอร์ชัน `5b9aaba4-e536-40f5-8bd9-cbec70e6b982`, Startup **9 ms**) พร้อมตรวจ Live Staging HTTPS (**4/4**) และ Playwright Live Staging (**2/2**) ผ่านครบ 100%
- **2026-12-09 (Handoff #10 — Widget Customer Leave/End Chat + Admin Real-time Sync + Pre-chat FAQ Reader + Deploy Staging สำเร็จ):** เพิ่ม `resolveRoomByCustomer` ([workers/db.ts](file:///d:/zzchat/workers/db.ts)) และ `POST /api/widget/rooms/:id/end` ([workers/index.ts](file:///d:/zzchat/workers/index.ts)) ยิง Composite DO RPC `notifyRoomAction` ให้ฝั่งแอดมินเห็นสถานะปิดเคส + ข้อความระบบ `"<ชื่อลูกค้า> ออกจากห้องแชต จบการสนทนาแล้ว"` + Toast/Desktop Notification ([useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts)) แบบ Real-time; อัปเกรด [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts) เปลี่ยนปุ่มบน Header เป็นปุ่ม **`[ไอคอนลูกศรออกประตู] ออก`** พร้อมแถบยืนยัน Inline (ระหว่างคุย), ปุ่ม `ออกจากห้องแชต` (หลังปิดเคส), และแท็บ `คำถามที่พบบ่อย (FAQ)` แบบ Accordion + รูป Lightbox ให้อ่านได้ตั้งแต่ก่อนเข้าห้องแชต; ผ่าน Local ครบ 100% (`verify-local.mjs` 13/13, `verify-line-local.mjs` 9/9, Playwright Local **3/3**) และ **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`1c4d936b-2a2a-43cf-a56b-b2207a3ca570`, Startup 14 ms) พร้อมตรวจ Live Staging `/widget.js` และ Playwright Live Staging **2/2** ผ่านครบ 100%
- **2026-12-09 (Handoff #9 — ปลดคอขวดโควต้า Cloudflare Paid \$5/เดือน ข้อ 2–3: ลด LINE OA DO RPCs -45% & Widget Lazy-Load/Cache -85% + Deploy Staging สำเร็จ):** รวม DO RPC ฝั่ง LINE ขาออกเหลือ 1 RPC หลังส่ง LINE เสร็จ + ตัด `notifyLineChannelsUpdated` ซ้ำซ้อนทุกข้อความ (ให้ [LineSettingsSection.tsx](file:///d:/zzchat/src/components/views/LineSettingsSection.tsx) รีเฟรชเมื่อเปิดแท็บ) + ใช้ `notifyRoomAction` รวม RPC ตอนเปิดห้อง LINE ใหม่ใน [workers/index.ts](file:///d:/zzchat/workers/index.ts) และ [workers/lineService.ts](file:///d:/zzchat/workers/lineService.ts); อัปเกรด [workers/widgetBundle.ts](file:///d:/zzchat/workers/widgetBundle.ts) ให้ Lazy-load `/api/categories` และ `/api/faqs/public` เฉพาะตอนเปิดกล่องแชต + `sessionStorage` cache 5 นาทีสำหรับ `siteSettings` + ข้ามการยิงซ้ำเมื่อมี `__ZZCHAT_BOOTSTRAP__`; เปลี่ยน `Cache-Control` ของ Public JSON APIs เป็น `public, max-age=60, stale-while-revalidate=300` และ `/widget.js` เป็น `max-age=900` (พร้อม `{ cache: 'no-cache' }` ฝั่งแอดมินใน [useLiveDesk.ts](file:///d:/zzchat/src/hooks/useLiveDesk.ts)); ผ่านทดสอบ Local ครบ 100% (`verify-local.mjs` 13/13, `verify-line-local.mjs` 9/9, Playwright Local **3/3**) และ **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`27e1a5d6-c246-49d7-af61-9b763adaa57c`, Startup 14 ms) พร้อมตรวจ Live Staging Cache Headers 5/5 และ Playwright Live Staging **2/2** ผ่านครบ 100%
- **2026-12-09 (Handoff #8 — คู่มือภาพหน้าจอจริง Real Screenshots ครบ 11 บท / 88 ขั้นตอน + Step-Synced Gallery + Mobile Swipe + Deploy Staging สำเร็จ):** เปลี่ยนภาพจำลองในคู่มือเป็นภาพหน้าจอจริง `.webp` (70 ไฟล์ Deduplicated, 3.99 MB, Lazy-loaded) แคปอัตโนมัติจากระบบจริงทั้ง Desktop `1280×800` และ Mobile `390×844` ด้วย [capture-guide-screenshots.mjs](file:///d:/zzchat/scripts/capture-guide-screenshots.mjs) (`npm run guide:screenshots`) พร้อมพิกัด Bounding Box ไฮไลต์ปุ่มจริงใน [guideScreenshots.generated.ts](file:///d:/zzchat/src/components/guide/guideScreenshots.generated.ts), อัปเกรด [GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx) & [GuideView.tsx](file:///d:/zzchat/src/components/views/GuideView.tsx) เป็น Step-Synced Gallery + ปัดซ้าย/ขวาบนมือถือ (Touch Swipe + `touch-pan-y`) + ปุ่มเปิด/ปิดไฮไลต์ + คีย์บอร์ด `←`/`→`/`Esc` ใน Lightbox, เพิ่ม Cache Header `/guide/*` ใน [public/_headers](file:///d:/zzchat/public/_headers), และแก้บั๊กปุ่มย้อนกลับ `CustomersView.tsx` (`xl:hidden` → `2xl:hidden`); ผ่าน Local และ **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`8ab5f922-af75-490f-a698-a34f5538d61c`) ครบ 100%
- **2026-12-08 (Handoff #7 — อัปเกรดคู่มือการใช้งานฉบับสมบูรณ์ 11 บท + ภาพ Interactive คอม/มือถือ + Deploy Staging สำเร็จ):** ยกเครื่อง [guideData.ts](file:///d:/zzchat/src/components/guide/guideData.ts), [GuideIllustration.tsx](file:///d:/zzchat/src/components/guide/GuideIllustration.tsx), [GuideView.tsx](file:///d:/zzchat/src/components/views/GuideView.tsx), [App.tsx](file:///d:/zzchat/src/App.tsx) และ [smoke-audit.spec.mjs](file:///d:/zzchat/tests/e2e/smoke-audit.spec.mjs) เป็น 11 บทครบทั้งหลังบ้าน 10 บท + บทที่ 11 มุมมองฝั่งลูกค้า (Web Widget & ฟอร์ม LINE), ภาพจำลอง UI Interactive 22 มุมมองตรงหน้าจอจริง Lean Mode 100% (ตรวจด้วยภาพแคปจริง Desktop/Mobile + แก้คอนทราสต์ `ringSolid`), การ์ด "สิ่งที่ต้องรู้ในบทนี้", ตัวกรอง 4 กลุ่ม, สารบัญแบ่ง 4 หมวด และป้าย `"คู่มือ"` บน Top Bar คอมพิวเตอร์; ผ่าน Local (`npm run lint`, `npm run build`, Playwright Local **3/3**) และ **Deploy ขึ้น `zzchat-staging` สำเร็จ** (`51d77485-a455-4b3b-a73a-1f022be900d5`, Startup 14 ms) พร้อมผ่าน Playwright Live Staging **2/2** ครบ 100%
- **2026-12-08 (Handoff #6 — Lean Mode: ตัดฟีเจอร์เกินความจำเป็น + ประหยัดโควต้า Cloudflare \$5/เดือน สูงสุด):**
  - **ชุดที่ 1 (5 ข้อประหยัดโควต้าทันที):** ปิด `observability.traces` บน Prod/Staging + ลด `logs` sampling (`0.1` Prod / `0.5` Staging), ตัดการอัปโหลดวิดีโอและลดลิมิตไฟล์เป็น **5 MB** (`workers/index.ts`, `InboxView.tsx`, `widgetBundle.ts`), ตัดโดเมน `demo1`–`demo6` ออกจาก `wrangler.example.jsonc` และปิด `/demo` บน Prod เมื่อไม่ตั้ง `DEMO_HOST`, ปรับ WS Heartbeat เป็น **50 วิ** + ไม่ตัด `4000` ขณะพับแท็บ (`useLiveDesk.ts`, `widgetBundle.ts`), และลบ Legacy `/ws` endpoint ถาวร (`workers/index.ts`, `workers/chatHub.ts`) พร้อมแก้ `resolveSafeMediaUrl` ใน `widgetBundle.ts` ให้รองรับ R2 prefix ใหม่ (`chat/`/`line/`/`branding/`)
  - **ชุดที่ 2 (Lean Mode ตัดฟีเจอร์เกินความจำเป็น + ลบระบบดาว CSAT):** ยุบแท็บ `ฝัง Widget & ทดสอบ` (`EmbedDemoView.tsx`) เหลือการ์ด **"โค้ดฝัง Widget"** ใน `SettingsView.tsx`, ตัดปุ่มอัดเสียงฝั่งแอดมิน (`MediaRecorder`) ใน `InboxView.tsx` (คงการเล่นเสียงที่ลูกค้า LINE ส่งมา), ตัด `Follower Sync` (`LineSettingsSection.tsx`, `lineService.ts`, `workers/index.ts`), เขียน `AnalyticsView.tsx` ใหม่ไร้ `recharts` (ลดขนาด chunk จาก **466 KB → 18.5 KB / -96%**) และตัดระบบดาว **CSAT (1–5 ดาว)** ออกทั้ง Widget/API/Inbox/Analytics, ตัด `Auto-Assign` query + `SLA` polling popup (คงเวลาทำการ & ข้อความนอกเวลาไว้ครบ), ตัด Export `.xlsx` (`workers/xlsx.ts`, `exceljs`) ใช้ CSV UTF-8 BOM ล้วน, ย้าย `คู่มือ` ไปอยู่ที่ปุ่ม `?` มุมขวาบน (Sidebar & Mobile เหลือ 5 แท็บหลักพอดีเป๊ะ) และอัปเดตคู่มือให้ตรง 100%; ผ่านทดสอบ Local ครบ (`npm run lint`, `npm run build`, `release:staging:dry`, `verify-local.mjs` 13/13, `verify-line-local.mjs` 9/9, Playwright Local 3/3)
  - **Deploy Staging สำเร็จ:** Deploy `zzchat-staging` (`340c9a03-2c84-4d42-99fc-171f097c08ad`, 16 ms startup) + ปรับ R2 Lifecycle บน `zzchat-staging-uploads` เป็น **90 วัน** (`expire-chat-uploads-90d`, `expire-line-uploads-90d`) + ผ่าน Live Staging Playwright 2/2 และ HTTPS Lean checks
- **2026-12-08 (Handoff #5C — Cloudflare Zone/WAF/R2/Secret Hardening สำเร็จ):** ดำเนินการครบ 4 รายการหลังได้รับอนุมัติ: ปิด `email_obfuscation` บน `zzchat.xyz`, สร้าง WAF Rate Limiting (1 กฎฟรี) ป้องกัน `POST /api/auth/login` `/api/widget/session` `/api/uploads` (ไม่กระทบ `/api/webhooks/line/*`), ตั้ง R2 Lifecycle Rules (`expire-chat-uploads-180d` & `expire-line-uploads-180d`) บน `zzchat-staging-uploads` (คง `branding/` ถาวร), และตั้ง Secret `LINE_ENCRYPTION_KEY` แยกบน `zzchat-staging` พร้อมยืนยัน Live Staging Playwright ผ่าน 2/2
- **2026-12-08 (Handoff #5B — Inbox Mobile Header & Single-Row Composer Polish + Audit Cross-Check):** ตรวจงานครบเทียบ [full_audit_post_line_oa.md](file:///C:/Users/Komilaz/.gemini/antigravity/brain/4327b966-9d7a-4022-a43d-5a46944a1ec7/full_audit_post_line_oa.md) พร้อมเก็บตก [InboxView.tsx](file:///d:/zzchat/src/components/views/InboxView.tsx): จัด Thread Header ใหม่ (แถวบนชื่อ+เบอร์/หมวด+ปุ่มขวา, แถวล่างมือถือแยกแถบ `LINE · OA` ซ้าย + ปุ่มส่งฟอร์มขวาไม่ซ้อน 4 ชั้น), ย่อปุ่มส่งเหลือ **`ส่ง`** (`บันทึก` ในโหมดโน้ตบนมือถือ) และปรับระยะแถวเครื่องมือด้านล่างให้อยู่ **แถวเดียวกันไม่ล้นตกบรรทัด** (ยืนยันด้วย Playwright bounding-box บนจอ 360px), เปลี่ยน `handleAccept`/`handleResolve`/`handleConfirmHandoff` ให้รอผลจาก REST ก่อนขึ้น Toast สำเร็จ และ auto-sync แท็บ/ฟิลเตอร์เมื่อเปิดห้องจาก `CustomersView`
- **2026-12-08 (Handoff #5 — Full Audit Remediation ครบ Phase 1–4 + Deploy Staging สำเร็จ):** ลงมือแก้ไขครบทั้ง 4 เฟสตามรายงาน Full Audit: แก้บั๊กข้อความ LINE Real-time 4 ชั้น + ป้องกัน Web/LINE customer collision, ปิดช่องโหว่ C1/C2/Legacy `/ws`/RBAC/Replay Guard/CSP (`cloudflareinsights.com`), นำโทนสี Option A ("Soft Slate & Elevated Graphite") + WCAG AA + ปุ่มส่งฟอร์ม LINE บนหัวห้อง + Composer 2 ชั้นภาษาไทย + Mobile Overflow Sheet มาใช้งาน, ตัด `typing:update`/`typing:state` ออกทั้งระบบ, เพิ่ม Migration `0005_indexes_and_constraints.sql` + คุมโควต้า Paid \$5/เดือน + HTTP Range 206 + R2 Prefixes (`chat/`/`line/`/`branding/`) + ล้างโค้ด Node/Express เก่า, แก้บั๊กครบ 7 แท็บและอัปเดตคู่มือทั้งหมด; ทดสอบ Local ผ่าน 100% (`verify-local.mjs` 13/13, `verify-line-local.mjs` 9/9, Playwright Local 3/3) และ Deploy ขึ้น Staging สำเร็จ (`0005_indexes_and_constraints.sql` บน `zzchat-staging-db` 13 คำสั่งใน 6.42 ms, `zzchat-staging` เวอร์ชัน `26116031-a3d8-4f73-a3c4-ee14af30d25c`) พร้อมผ่านตรวจ Live Staging (Playwright 2/2 ไร้ CSP/Console error + HTTPS Security Checks 7/7)
- **2026-12-08 (Handoff #4 — Post-LINE OA Full Audit + Playwright Setup):** ทำ Full Audit เต็มระบบทั้ง Backend, Frontend 7 แท็บ, ความปลอดภัย, โควต้า Cloudflare Paid (\$5/เดือน), Local และ Live Staging Read-only; ยืนยัน Root Cause บั๊กข้อความ LINE ไม่ขึ้นในห้องแชทจนต้องสลับแท็บ, ช่องโหว่ C1/C2/Legacy `/ws`, และจุดคุมงบสำคัญ; ติดตั้ง Playwright (`@playwright/test` + Chromium + `playwright.config.mjs` + `tests/e2e/smoke-audit.spec.mjs`) และจับบั๊ก CSP `static.cloudflareinsights.com` บน `demo-staging.zzchat.xyz` ได้เพิ่ม; ล็อกสเปกกับผู้ใช้แล้ว (**ตัด `typing:update` ออกทั้งระบบ**, **เลือกโทนสี Option A: Soft Slate & Elevated Graphite**, **ย้ายปุ่มส่งฟอร์ม LINE ขึ้น Header หลังป้าย `LINE` + Composer 2 ชั้นมีป้ายข้อความไทย**, **คง Free Bot Fight Mode = OFF**) พร้อมส่งต่อเริ่มทำ Phase 1–4 ในแชทใหม่
- **2026-12-08 (Handoff #3 — Hotfix):** แก้บั๊กโฟกัสใน [dialog.tsx](file:///d:/zzchat/src/components/ui/dialog.tsx) ที่ดึงโฟกัสไปปุ่มปิด `X` ทุกครั้งที่พิมพ์ 1 ตัวอักษร (ย้าย `onClose` เข้า `useRef` และโฟกัสกรอบ Dialog เฉพาะตอนเปิดครั้งแรก) และ Deploy ขึ้น `zzchat-staging` เรียบร้อยแล้ว
- **2026-12-08 (Handoff #3):** พัฒนาและ Deploy Phase 2: Multi-LINE OA Omnichannel Integration ครบ Phase 2.1 – 2.4 ขึ้น Staging (`https://staging.zzchat.xyz`) เรียบร้อยแล้ว (รัน Migration `0004_line_oa_integration.sql` บน `zzchat-staging-db` 27 คำสั่งสำเร็จ, Deploy `zzchat-staging` สำเร็จ, ตรวจ Live HTTPS Staging ผ่าน **11/11**, Local `verify-local.mjs` **13/13** และ `verify-line-local.mjs` **9/9** — ครอบคลุม Multi-LINE OA, เข้ารหัส AES-256-GCM, 2-Layer Webhook Verification, โหมดเชื่อมต่อด่วน 2 ช่อง Stateless Token v3 + โหมด Long-lived Token, ตั้ง Webhook อัตโนมัติ, การ์ดสถานะเชื่อมต่อและโควต้าแยกตาม OA, คู่มือ 4 ขั้นตอน, สิทธิ์แอดมินใหม่ `canManageLineChannel` & `canSendLineBroadcast`, Smart Reply, 1-Click Bubble Tagging + Auto-Detect Banner + การ์ดฟอร์ม `/line-form/:token`, Follower Sync, หน้าบรอดแคสต์ Broadcast/Multicast Auto-Chunk 500 คน, ช่องทางแยกใน CustomersView/Export/AnalyticsView/GuideView)
- **2026-12-08 (Handoff #2):** ปรับปรุงประสิทธิภาพครบตามรายงาน Performance Audit (แก้ Vite `manualChunks` ลด Boot JS -54% ตัด Recharts ออกจากหน้าแรก, ทำ Visited-Tab Keep-Alive + `startTransition` + Hover/Idle Prefetch, ลบหน่วงเทียม 180 ms + SWR Cache + Optimistic Tag ใน `CustomersView`, แยก `React.memo` panes + 1 shared queue timer + กั้น `room:mark_read` ใน `InboxView`, Cache ราย Range + ปิด Animation ใน `AnalyticsView`, กั้น Mount ซ้ำใน `EmbedDemoView`, ยุบคำสั่ง D1 เป็น `db.batch()` + SQL Filtering/Pagination + รวม `cannedResponses` ใน `init:admin`, เพิ่ม Edge Cache + ETag/304 + Auto-Purge ให้ Public APIs, เปิด Smart Placement และ Deploy ขึ้น Staging `zzchat-staging` พร้อมเปิดปรับจูนโซน `zzchat.xyz` ครบ 8 รายการ: Early Hints, 0-RTT, Smart Tiered Cache, Browser Cache TTL=0, Always Use HTTPS, SSL Full Strict, Min TLS 1.2, HSTS และทดสอบ Live HTTPS ผ่าน 100%)
- **2026-12-08 (Handoff #1):** ทำ Full Audit 8 หมวดผ่าน 100%, เพิ่ม Edge CDN Cache (`/widget.js` + `/uploads/*`), เพิ่ม Host-aware Demo Routing, เพิ่ม Turnstile หน้าล็อกอินแอดมิน, สร้าง Multi-Site Release Orchestrator (`scripts/deploy-sites.mjs`), สร้างและขึ้นระบบ Staging (`staging.zzchat.xyz` + `demo-staging.zzchat.xyz`), เพิ่มฟีเจอร์แก้ไข/ติดแท็กลูกค้าแม้ปิดเคสแล้ว, ข้อความ+รูปต้อนรับ 5 รายการแบบ Drag & Drop, ย่อขนาดโลโก้ PNG อัตโนมัติ, รัน Migration `0003` และนำข้อมูลตัวอย่าง (`scripts/seed-staging.sql`) ขึ้น Staging สำเร็จ
