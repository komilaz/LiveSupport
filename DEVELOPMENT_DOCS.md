# เอกสารการพัฒนาและสถาปัตยกรรมเทคโนโลยี (ZZChat)

เอกสารฉบับนี้สรุปรายละเอียดเทคโนโลยี สถาปัตยกรรมระบบ โครงสร้างฐานข้อมูล API, WebSocket, ระบบความปลอดภัย โครงสร้างซอร์สโค้ด และแนวทางการรัน/ปรับใช้ของระบบ **ZZChat** บน **Cloudflare Workers (D1 + R2 + Durable Objects + Static Assets)**

---

## 1. ภาพรวมระบบ (System Overview)

**ZZChat** เป็นแพลตฟอร์มระบบแชตบริการลูกค้าแบบเรียลไทม์ (Real-time Customer Live Support) แบบ Full-Stack ที่รองรับการ Deploy แบบ Multi-Site (`chat1` – `chat6`) จากโค้ดชุดเดียวกัน ประกอบด้วย:
1. **ระบบหลังบ้านสำหรับทีมแอดมิน (Admin Dashboard SPA)** รองรับการรับคิวแชต แชตหลายห้องแบบ LINE OA โน้ตภายในทีมพร้อม `@mention` แจกแชตอัตโนมัติ (Auto-Assign) แจ้งเตือน SLA เวลาทำการ (Business Hours + Auto Away) โอนสายแชต (Chat Handoff) แนบไฟล์หลายประเภทสูงสุด 10 MB + ส่งข้อความเสียง (Voice Note) ประเมินความพึงพอใจ CSAT 1–5 ดาว ปักหมุด/ปิดเสียงแยกตามแอดมิน แจ้งเตือน Desktop ประวัติลูกค้าพร้อมส่งออก CSV/Excel แบบเลือกคอลัมน์ แดชบอร์ดสถิติซัพพอร์ตพร้อมเลือกช่วงวันที่และส่งออก จัดการแบรนด์/สีธีม/ข้อความและรูปโปรโมชั่นต้อนรับ จัดการคำถามที่พบบ่อย (FAQ) และคู่มือการใช้งานแบบโต้ตอบในตัว
2. **หน้าต่างแชตลูกค้าแบบฝังเว็บไซต์ (Standalone Embeddable Widget)** ทำงานแยกสไตล์ด้วย **Shadow DOM** ไม่รบกวน CSS ของเว็บต้นทาง รองรับทั้งโหมดปุ่มลอยและโหมดฝังในคอนเทนเนอร์ (`data-mount`), Light/Dark mode, ระบบกู้คืนเซสชันอัตโนมัติผ่าน Signed Session Token (HMAC-SHA256), แสดงข้อความต้อนรับ + รูปโปรโมชั่นตามลำดับ, ประเมิน CSAT หลังปิดเคส, และระบบ **FAQ ตอบกลับอัตโนมัติ** เฉพาะฝั่งลูกค้า

---

## 2. เทคโนโลยีที่ใช้ทั้งหมด (Technology Stack)

### 2.1 Frontend (Admin Dashboard SPA)
| หมวดหมู่ | เทคโนโลยี / แพ็กเกจ | เวอร์ชัน | บทบาทหน้าที่ |
| :--- | :--- | :--- | :--- |
| **UI Library** | React / React DOM | `^19.0.1` | สร้าง Component-based SPA พร้อม Code Splitting (`React.lazy` + `Suspense`) และ Error Boundary |
| **ภาษาหลัก** | TypeScript | `^7.0.2` | ตรวจสอบ Type ความปลอดภัยของโค้ดทั้ง Frontend (`tsconfig.json`) และ Workers (`tsconfig.worker.json`) |
| **Build Tool** | Vite + `@vitejs/plugin-react` | `^8.3.0` / `^6.1.1` | บันเดิล Frontend ลง `dist/` พร้อม `manualChunks` แยก `vendor-react`, `vendor-charts`, `vendor-icons`, `vendor-misc` |
| **Styling** | Tailwind CSS v4 (`@tailwindcss/vite`) | `^4.3.3` | จัดการ Responsive Layout, Dark/Light UI (`@custom-variant dark` + `color-scheme: dark` + anti-FOUC script), CSS Custom Properties |
| **Utility Styling** | `clsx`, `tailwind-merge`, `class-variance-authority` | `^2.1.1` / `^3.7.3` / `^0.7.1` | ประกอบคลาสและ Variant ของ UI Component |
| **Icons** | `lucide-react` | `^0.546.0` | ชุดไอคอนเวกเตอร์สำหรับปุ่มและแถบนำทาง |
| **Charts** | `recharts` (Lazy-loaded เฉพาะหน้า Analytics) | `^3.11.3` | แสดงกราฟปริมาณแชตรายชั่วโมง, คะแนน CSAT และสถิติภาระงานทีม |
| **Notifications** | `sonner` + Browser Notification API | `^2.0.8` / Built-in | แจ้งเตือนแบบ Toast และ Desktop Notification |
| **Audio & Voice** | Web Audio API + `MediaRecorder` API | Built-in | สังเคราะห์เสียงแจ้งเตือนแยก 3 ประเภท (เข้าคิวใหม่ / ข้อความใหม่ / รับโอนสาย) และอัดเสียงส่งในแชต (รองรับ Safari `audio/mp4` + Chrome/Firefox `audio/webm`) |

### 2.2 Backend & Edge Runtime (Cloudflare Workers Production Stack)
| หมวดหมู่ | เทคโนโลยี / แพ็กเกจ | เวอร์ชัน | บทบาทหน้าที่ |
| :--- | :--- | :--- | :--- |
| **Edge Runtime** | Cloudflare Workers + Wrangler CLI | `^4.0.0` | รัน HTTP API, WebSocket, Static Assets (`ASSETS`), Cron Triggers (`0 3 * * *`) และรองรับ Multi-Site `chat1`–`chat6` |
| **HTTP Framework** | Hono | `^4.7.0` | จัดการ REST API, CORS แยกตามเส้นทาง, Auth & RBAC Middleware, Global Security Headers, หน้า `/demo` (`/demo/`) และ `/widget.js` |
| **Realtime Hub** | Cloudflare Durable Objects (`ChatHub`) | WebSocket Hibernation API | ศูนย์กลาง WebSocket (`/ws/admin`, `/ws/widget`, `/ws`) พร้อม `locationHint: 'apac-se'`, WebSocket Tagging, 25s Auto-Response Heartbeat (`ping`/`pong`) และ Broadcast แบบ Non-blocking (`ctx.waitUntil`) |
| **Database Engine** | Cloudflare D1 (SQLite-compatible) | Managed | ฐานข้อมูลเชิงสัมพันธ์ 15 ตาราง พร้อม Migration อัตโนมัติ (`0001_initial.sql`, `0002_defaults_and_indexes.sql`) และ Composite Indexes |
| **Object Storage** | Cloudflare R2 (`UPLOADS`) | Managed | เก็บไฟล์อัปโหลดหลากหลายประเภทขนาดสูงสุด **10 MB** เสิร์ฟผ่าน Worker `/uploads/:filename` (ปิด `r2.dev` Public URL) พร้อมตรวจ Magic Bytes |
| **Excel Export** | Pure-TS OOXML Builder (`workers/xlsx.ts`) | Built-in | สร้างไฟล์ `.xlsx` บน Workers โดยไม่ต้องพึ่ง Node.js `fs` พร้อมป้องกัน Formula Injection และตัดเซลล์เกิน 32,767 ตัวอักษร |
| **Security & Crypto** | Web Crypto API (`crypto.subtle`) | Built-in | แฮชรหัสผ่านด้วย **PBKDF2-SHA256 (100,000 iterations)** (+ ตรวจ legacy `scrypt`), ออก Signed `customerSessionToken` (HMAC-SHA256), แฮช Admin Session Token ด้วย SHA-256 และเก็บใน `HttpOnly; SameSite=Lax` Cookie (`ed_session`) |

> **หมายเหตุ (Legacy Local Dev Mode):** โค้ดเซิร์ฟเวอร์ Node.js เดิม (`server.ts`, `server/db.ts`, `server/auth.ts`, `server/realtime.ts` ที่ใช้ Express + `ws` + `better-sqlite3` + `multer` + `exceljs`) ยังคงอยู่ในรีโพซิทอรีสำหรับรันทดสอบแบบดั้งเดิมผ่าน `npm run dev` แต่ระบบหลักสำหรับ Production และการพัฒนาใหม่ทั้งหมดใช้ **Cloudflare Workers (`workers/*`)** ผ่าน `npm run dev:cf`

### 2.3 Standalone Embeddable Widget
- **Vanilla JavaScript (ES5/ES6 Compatible)** สร้างและเสิร์ฟแบบไดนามิกที่ `GET /widget.js` ไม่มี External Dependency
- **Shadow DOM (`attachShadow({ mode: 'open' })`)** แยกสไตล์ CSS จากเว็บไซต์ต้นทาง รองรับทั้ง Floating Mode และ Inline Mount Mode (`data-mount="#selector"`) รวมถึง Landscape Phone & iOS Safari (`playsInline`, `100dvh`)
- **Persistent Shell & File Input**: แยกโครงสร้าง Shell และ `<input type="file">` ออกจากส่วนที่ Re-render เพื่อไม่ให้การอัปเดตเรียลไทม์ทำลายการเลือกไฟล์, โฟกัสช่องพิมพ์ หรือการเล่นสื่อ `<audio>`/`<video>`
- **Zero-HTML Injection & URL Sanitization**: แสดงข้อความทั้งหมดผ่าน `textContent` และคัดกรองทุก URL สื่อและโลโก้ผ่าน `resolveSafeMediaUrl()` (ยอมรับเฉพาะ `/uploads/[a-zA-Z0-9._-]+` หรือ `http(s)://`)
- **Bootstrap Hydration**: หน้า `/demo` (และ `/demo/`) ฝังข้อมูล `window.__ZZCHAT_BOOTSTRAP__` (ค่าแบรนด์, หมวดหมู่, FAQ) พร้อม Escape `<` เพื่อแสดงผลได้ทันทีตั้งแต่เฟรมแรก

---

## 3. สถาปัตยกรรมระบบ (System Architecture)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                           Client Applications                                │
│  ┌─────────────────────────────────┐   ┌──────────────────────────────────┐  │
│  │   Admin Dashboard (React SPA)   │   │  External Site / Demo Page       │  │
│  │   • Code-split Lazy Views       │   │  • <script src="/widget.js">     │  │
│  │   • Inbox / Queue / SLA / Notes │   │  • Shadow DOM (Floating / Mount) │  │
│  │   • Customers / Custom Export   │   │  • Signed HMAC Session Resume    │  │
│  │   • Analytics (Recharts Lazy)   │   │  • Welcome -> Promo -> FAQ       │  │
│  │   • Settings / Ops / GuideView  │   │  • Client-only FAQ + CSAT Rating │  │
│  └────────────────┬────────────────┘   └─────────────────┬────────────────┘  │
└───────────────────┼──────────────────────────────────────┼───────────────────┘
                    │ Same-Origin Cookie (ed_session)      │ Signed X-Customer-Token
                    │ + CSRF Header + /ws/admin            │ + Public REST + /ws/widget
                    ▼                                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│            Cloudflare Workers Edge (workers/index.ts · Hono)                 │
│  ┌──────────────────────────────────┐   ┌─────────────────────────────────┐  │
│  │  Hono HTTP API & Static Assets   │   │  Durable Object: ChatHub        │  │
│  │  • PBKDF2 Auth, Cookie & CSRF    │   │  (locationHint: 'apac-se')      │  │
│  │  • Category & Permission RBAC    │   │  • WebSocket Hibernation API    │  │
│  │  • Widget CORS & /widget.js      │   │  • Socket Tagging (admin/room)  │  │
│  │  • Magic-Byte Upload -> R2       │   │  • 25s Auto-Response Ping/Pong  │  │
│  │  • Pure-TS XLSX Export           │   │  • Instant Session/Admin Revoke │  │
│  │  • Cron: Daily Session Cleanup   │   │  • Non-blocking waitUntil Push  │  │
│  └───────────┬──────────────┬───────┘   └────────────────┬────────────────┘  │
└──────────────┼──────────────┼────────────────────────────┼───────────────────┘
               │              │                            │
               ▼              ▼                            ▼
┌─────────────────────────┐  ┌─────────────────────────────────────────────────┐
│ Cloudflare R2 (UPLOADS) │  │             Cloudflare D1 (DB)                  │
│ • Max 10 MB Multi-file  │  │  15 Tables + Composite Indexes (0001 & 0002)    │
│ • Private Bucket Only   │  │  admins · sessions · categories · customers     │
│ • Served via /uploads/* │  │  tags · customer_tags · rooms · room_pins       │
│ • PDF Forced Attachment │  │  room_mutes · messages · handoff_logs           │
│ • Sandbox CSP Header    │  │  canned_responses · site_settings · faqs        │
└─────────────────────────┘  │  app_meta                                       │
                             └─────────────────────────────────────────────────┘
```

---

## 4. โครงสร้างโฟลเดอร์และโมดูลหลัก (Project Structure)

```text
/
├── wrangler.jsonc                     # คอนฟิก Cloudflare Workers (D1, R2, DO, Assets, Cron, Observability)
├── wrangler.example.jsonc             # ต้นแบบ Multi-Site สำหรับขยายเว็บ chat1 – chat6
├── tsconfig.json                      # TypeScript Config สำหรับ Frontend & Shared
├── tsconfig.worker.json               # TypeScript Config สำหรับ Cloudflare Workers (workers/*)
├── worker-configuration.d.ts          # Binding Types ที่ generate จาก wrangler types
├── CLOUDFLARE_DEPLOY.md               # คู่มือรัน Local, Deploy จริง, Zero Trust Access และขยาย chat2 – chat6
├── DEVELOPMENT_DOCS.md                # เอกสารสถาปัตยกรรมและเทคโนโลยีฉบับนี้
├── migrations/
│   ├── 0001_initial.sql               # สกีมาฐานข้อมูล D1 ทั้ง 15 ตาราง (รวม CSAT, Attachments, Internal Notes, Ops)
│   └── 0002_defaults_and_indexes.sql  # ข้อมูลเริ่มต้นปลอดภัยสำหรับ Production (cat_general, site_settings) + 8 Composite Indexes
├── scripts/
│   ├── seed.sql                       # ข้อมูลตัวอย่างสำหรับพัฒนา/ทดสอบ Local (superadmin, admin, สมชาย ใจดี)
│   └── verify-local.mjs               # สคริปต์ทดสอบ E2E + Security Regression กับ wrangler dev
├── workers/
│   ├── index.ts                       # จุดเริ่มต้น Cloudflare Worker (Hono App, Routes, CORS, Uploads, Cron, Demo)
│   ├── db.ts                          # ฟังก์ชัน D1 Query/Transaction ทั้งหมด (Atomic Accept, SQL Analytics, INSTR Search)
│   ├── chatHub.ts                     # Durable Object ChatHub (WebSocket Hibernation, Tags, CSWSH Check, Revocation)
│   ├── auth.ts                        # PBKDF2-SHA256, Legacy Scrypt Verify, HMAC Customer Token, RBAC, CSV Guard
│   ├── xlsx.ts                        # Pure-TypeScript .xlsx Generator (OOXML + ZIP) สำหรับ Cloudflare Workers
│   └── types.ts                       # Worker Env Bindings & Context Types
├── server/
│   ├── widgetBundle.ts                # ตัวสร้างสคริปต์ /widget.js แบบ Shadow DOM (ใช้ร่วมกันทั้ง Workers และ Node)
│   ├── auth.ts / db.ts / realtime.ts  # โมดูล Legacy Node.js Local Mode
├── server.ts                          # จุดเริ่มต้น Legacy Node.js Server (Express + ws)
└── src/
    ├── main.tsx                       # React Entry + StrictMode + RootErrorBoundary
    ├── App.tsx                        # โครงสร้าง Admin Workspace, Lazy Views, Navigation, Theme & Sound Popover
    ├── index.css                      # Tailwind CSS v4 + CSS Variables + color-scheme: dark
    ├── shared/
    │   └── types.ts                   # TypeScript Interfaces ร่วมกันระหว่าง Frontend และ Backend
    ├── hooks/
    │   └── useLiveDesk.ts             # Custom Hook จัดการสถานะเรียลไทม์, Cookie/Bearer Fetch, WS Heartbeat & Backoff
    ├── lib/
    │   ├── branding.ts                # คำนวณ WCAG 2.1 Contrast Ratio, Dark-mode Primary Lift, Favicon & Title
    │   ├── sound.ts                   # Web Audio API สังเคราะห์เสียงแจ้งเตือนแยกประเภท + Throttling
    │   └── utils.ts                   # ยูทิลิตี้จัดรูปแบบเวลา/วันที่ และรวมคลาส CSS
    └── components/
        ├── AuthGate.tsx               # หน้าล็อกอิน Username/Password (ปุ่ม Demo แสดงเฉพาะ DEV เท่านั้น)
        ├── ProfileAliasModal.tsx      # โมดอลแก้ไขชื่อนามแฝง, สถานะออนไลน์ และเปลี่ยนรหัสผ่านส่วนตัว
        ├── guide/
        │   ├── guideData.ts           # เนื้อหาคู่มือการใช้งานแต่ละบทและคำแนะนำ Desktop/Mobile
        │   └── GuideIllustration.tsx  # ภาพจำลอง UI แบบโต้ตอบพร้อม Callout Pins
        ├── ui/
        │   ├── ColorPicker.tsx        # HSV Color Picker รองรับคีย์บอร์ด (onKeyDown) + Swatches + HEX
        │   ├── WelcomeImagesManager.tsx # ตัวจัดการรูปภาพหลายรูป (สูงสุด 10 MB, Drag & Drop จัดเรียง)
        │   └── button.tsx / dialog.tsx / input.tsx # UI Primitives (Focus Trap, 100dvh, No iOS Zoom)
        └── views/
            ├── InboxView.tsx          # ห้องแชตหลัก (ของฉัน/รอรับแชต/ทีม/ปิดแล้ว), Notes, Voice, SLA, CSAT, Handoff
            ├── CustomersView.tsx      # รายชื่อลูกค้า, ประวัติย้อนหลัง, ติดแท็ก และส่งออก CSV/Excel แบบเลือกคอลัมน์
            ├── AnalyticsView.tsx      # แดชบอร์ดสถิติซัพพอร์ต (เลือกช่วงวันที่, CSAT, SLA, ส่งออกรายงาน)
            ├── EmbedDemoView.tsx      # หน้าทดสอบแชตลูกค้าแบบ Native + โค้ดฝัง Widget + โหมดทดสอบคู่ขนาน
            ├── SettingsView.tsx       # ตั้งค่าระบบ (แอดมิน & สิทธิ์, แบรนด์ & ต้อนรับ, การปฏิบัติงาน, FAQ, หมวดหมู่, แท็ก, ข้อความด่วน)
            ├── FaqManagerSection.tsx  # จัดการคำถามที่พบบ่อย (FAQ) พร้อม Drag & Drop, Preview และ Confirm Delete
            └── GuideView.tsx          # หน้าคู่มือการใช้งานแบบโต้ตอบ ค้นหาได้ สลับมุมมอง Desktop/Mobile
```

---

## 5. โครงสร้างฐานข้อมูล (Database Schema — 15 ตารางหลัก)

ฐานข้อมูล Cloudflare D1 (SQLite) กำหนดผ่าน `migrations/0001_initial.sql` และ `migrations/0002_defaults_and_indexes.sql` ประกอบด้วย **15 ตารางหลัก** และ **Composite Indexes 8 รายการ** เพื่อความเร็วระดับมิลลิวินาที:

1. **`admins`**: บัญชีผู้ดูแลระบบ (`id`, `username`, `name`, `display_name` นามแฝงที่ลูกค้าเห็น, `role`, `account_role` [`superadmin` | `admin`], `password_hash`, `status`, `category_ids_json`, `permissions_json`, `created_at`)
2. **`sessions`**: เก็บ Hash ของ Admin Session Token (`token_hash`, `admin_id`, `created_at`, `expires_at` อายุ 7 วัน; ล้างรายการหมดอายุอัตโนมัติทุกวันผ่าน Cron Trigger)
3. **`categories`**: หมวดหมู่การติดต่อสำหรับคัดแยกคิว (`id`, `name`, `description`, `color`, `sort_order`; มี `cat_general` เป็นค่าเริ่มต้นจาก Migration `0002`)
4. **`customers`**: ข้อมูลลูกค้า (`id`, `first_name`, `last_name`, `phone`, `normalized_phone`, `normalized_full_name`, `created_at`)
5. **`tags`** และ **`customer_tags`**: แท็กสถานะลูกค้าแบบ LINE OA (ความสัมพันธ์ Many-to-Many)
6. **`rooms`**: ห้องแชตแต่ละรอบ (`id`, `customer_id`, `category_id`, `assigned_admin_id`, `status` [`queued` | `active` | `resolved`], `created_at`, `accepted_at`, `resolved_at`, `last_message_at`, `last_message_preview`, `unread_by_admin`, **`csat_rating`**, **`csat_comment`**, **`csat_at`**)
7. **`room_pins`**: การปักหมุดแชตสำคัญแยกเฉพาะแอดมินแต่ละคน (`admin_id`, `room_id`)
8. **`room_mutes`**: การปิดเสียงแจ้งเตือนรายห้องแยกเฉพาะแอดมินแต่ละคน (`admin_id`, `room_id`)
9. **`messages`**: ประวัติข้อความ สื่อ และโน้ตภายใน (`id`, `room_id`, `customer_id`, `sender_type`, `sender_id`, `sender_name`, `content`, `image_url`, **`attachment_url`**, **`attachment_name`**, **`attachment_mime`**, **`attachment_size`**, **`is_internal`**, **`mentioned_admin_ids_json`**, `created_at`)
10. **`handoff_logs`**: บันทึกประวัติการโอนสายแชตระหว่างแอดมินหรือหมวดหมู่พร้อมโน้ตส่งต่อ
11. **`canned_responses`**: ข้อความตอบกลับด่วนที่ใช้คีย์ลัด `/` ในห้องแชต (`id`, `shortcut`, `title`, `content`, `category_id`, **`image_url`**, `created_at`)
12. **`site_settings`**: การตั้งค่าแบรนด์ ต้อนรับ และการปฏิบัติงาน (`site_name`, `logo_url`, `primary_color`, `secondary_color`, `welcome_enabled`, `welcome_message`, `welcome_image_url`, `welcome_images_json`, **`business_hours_json`**, **`sla_warning_minutes`**, **`sla_critical_minutes`**, **`auto_assign_enabled`**, `updated_at`)
13. **`faqs`**: รายการคำถามที่พบบ่อย (`id`, `question`, `answer`, `images_json`, `is_active`, `sort_order`, `created_at`, `updated_at`)
14. **`app_meta`**: ข้อมูลเมตาภายในระบบ เช่น `widget_signing_secret` (หากไม่ได้ตั้งผ่าน Wrangler Secret) และสถานะ Seed

---

## 6. รายการ REST API และ WebSocket Protocol

### 6.1 Public & Customer Widget Endpoints
- `GET /widget.js` — ส่งสคริปต์ Standalone Shadow DOM Widget
- `GET /demo` และ `GET /demo/` — หน้าเว็บจำลองลูกค้าพร้อม Bootstrap Data
- `GET /uploads/:filename` — ดึงไฟล์จาก R2 (Validate key, `X-Content-Type-Options: nosniff`, `CSP: default-src 'none'; sandbox`, บังคับ `Content-Disposition: attachment` สำหรับ PDF และเอกสารทั้งหมด)
- `POST /api/uploads` — อัปโหลดไฟล์เข้า R2 สูงสุด **10 MB** (ต้องยืนยันตัวตนด้วย Admin Auth **หรือ** `X-Customer-Token` ที่ถูกต้อง; ตรวจ Magic Bytes 32 ไบต์แรก; รองรับ Image, PDF, DOC/DOCX, XLS/XLSX, TXT, CSV, ZIP, Audio/Voice, Video MP4/WebM)
- `POST /api/widget/session` — เริ่มแชตใหม่หรือกู้คืนเซสชันด้วย Signed `sessionToken` พร้อมส่งข้อความต้อนรับ รูปโปรโมชั่น และคืนค่า `sessionToken` ที่ลงลายเซ็น HMAC-SHA256
- `POST /api/widget/rooms/:id/messages` — ส่งข้อความฝั่งลูกค้าผ่าน HTTP Fallback (ต้องแนบ `X-Customer-Token` หรือ `sessionToken` ใน body)
- `POST /api/widget/rooms/:id/csat` — บันทึกคะแนนความพึงพอใจ CSAT 1–5 ดาว + ความคิดเห็นหลังปิดเคส (ต้องแนบ `X-Customer-Token` หรือ `sessionToken`)
- `GET /api/categories` — ดึงรายชื่อหมวดหมู่ติดต่อ (Widget Read-only CORS เฉพาะ `GET`/`OPTIONS`)
- `GET /api/settings/public` — ดึงชื่อเว็บ โลโก้ สีธีม ค่าต้อนรับ เวลาทำการ (Business Hours) และสถานะออนไลน์ปัจจุบัน
- `GET /api/faqs/public` — ดึงรายการ FAQ ที่เปิดใช้งานอยู่เรียงตามลำดับ

### 6.2 Authentication & Profile Endpoints
- `GET /api/auth/status` — ตรวจสอบสถานะระบบล็อกอิน
- `POST /api/auth/login` — ล็อกอินด้วย `username` และ `password` ตั้งค่า `HttpOnly; SameSite=Lax` Cookie (`ed_session`) และคืนข้อมูลแอดมิน
- `GET /api/auth/me` — ตรวจสอบเซสชันปัจจุบันและคืนเฉพาะ `{ admin }` (ไม่ส่ง raw token กลับไปยัง JavaScript)
- `PATCH /api/auth/profile` — แก้ไขชื่อ นามแฝงที่ลูกค้าเห็น และสถานะ (`online` / `busy` / `offline`)
- `POST /api/auth/change-password` — เปลี่ยนรหัสผ่านส่วนตัว หมุนเวียน Session Token ใหม่ และตัด WebSocket เซสชันเก่าทันที
- `POST /api/auth/logout` — ยกเลิก Session Token ปัจจุบัน ล้าง Cookie และตัด WebSocket ของเซสชันนั้นทันที (ป้องกัน CSRF)

### 6.3 Admin & Superadmin Protected Endpoints (Cookie `ed_session` หรือ `Authorization: Bearer <token>`)
- **แบรนด์ ต้อนรับ และการปฏิบัติงาน (Superadmin)**: `PATCH /api/settings/site`
- **จัดการทีมแอดมิน & สิทธิ์ (Superadmin)**: `GET /api/admins`, `POST /api/admins`, `PATCH /api/admins/:id` (Whitelist ฟิลด์ + ยกเลิกเซสชันและ WS เมื่อเปลี่ยนรหัส/บทบาท/สิทธิ์/หมวดหมู่), `DELETE /api/admins/:id` (คืนห้อง Active กลับเข้าคิวและตัด WS ทันที)
- **คำถามที่พบบ่อย FAQ (ต้องมีสิทธิ์ `canManageCanned` หรือ Superadmin)**: `GET /api/faqs`, `POST /api/faqs`, `PUT /api/faqs/reorder`, `PATCH /api/faqs/:id`, `DELETE /api/faqs/:id`
- **หมวดหมู่แชต**: `POST /api/categories`, `PATCH /api/categories/:id`, `DELETE /api/categories/:id`
- **แท็กลูกค้า**: `GET /api/tags`, `POST /api/tags`, `DELETE /api/tags/:id`, `PUT /api/customers/:id/tags`
- **รายชื่อลูกค้าและส่งออก (กรองตามสิทธิ์หมวดหมู่ของแอดมิน)**: `GET /api/customers?q=&tagId=&limit=&offset=`, `GET /api/customers/:id/history`, `GET /api/customers/export?format=csv|xlsx&q=&tagId=&fields=...`
- **ข้อความด่วน (Canned)**: `GET /api/canned-responses`, `POST /api/canned-responses`, `PATCH /api/canned-responses/:id`, `DELETE /api/canned-responses/:id`
- **ห้องแชต คิว โน้ตภายใน ปักหมุด และปิดเสียง**: `GET /api/rooms`, `GET /api/rooms/:id`, `POST /api/rooms/:id/messages`, `POST /api/rooms/:id/accept` (Atomic `WHERE status = 'queued'` ป้องกันรับซ้ำ คืน HTTP 409), `POST /api/rooms/:id/handoff`, `POST /api/rooms/:id/resolve`, `POST /api/rooms/:id/read`, `GET /api/pins`, `POST /api/rooms/:id/pin`, `GET /api/mutes`, `POST /api/rooms/:id/mute`
- **สถิติซัพพอร์ตและส่งออกรายงาน**: `GET /api/analytics?range=today|7d|30d|all|custom&from=&to=`, `GET /api/analytics/export?format=csv|xlsx&range=&from=&to=`

### 6.4 WebSocket Protocol (`/ws/admin`, `/ws/widget`, `/ws`)
- **แยกเส้นทางเชื่อมต่อเพื่อความปลอดภัยและ Cloudflare Access**:
  - `/ws/admin`: เฉพาะแอดมิน (ตรวจสอบ Same-Origin CSWSH + Cookie/Bearer Token)
  - `/ws/widget`: เฉพาะลูกค้า Widget (ตรวจสอบ Signed `sessionToken` ใน `customer:subscribe`, บล็อก `admin:subscribe`)
  - `/ws`: เส้นทางเดิมเพื่อความเข้ากันได้ย้อนหลัง (จำกัด Origin สำหรับ Admin)
- **Client → Server**: `admin:subscribe`, `customer:subscribe` (พร้อม `sessionToken`), `message:send`, `typing:update`, `room:accept`, `room:handoff`, `room:resolve`, `room:mark_read`, `ping` (ทุก 25 วินาทีพร้อม Auto-Response ไม่ปลุก DO)
- **Server → Client**: `init:admin`, `init:customer`, `queue:updated`, `room:updated`, `message:created`, `typing:state`, `room:handoff_notice`, `admin:mentioned`, `room:csat_submitted`, `admins:updated`, `categories:updated`, `tags:updated`, `pins:updated`, `mutes:updated`, `settings:updated`, `faqs:updated`, `pong`, `error` (รวม `code: 'AUTH_EXPIRED'` + close `4001`)

---

## 7. ฟีเจอร์หลักและกลไกการทำงานสำคัญ (Core Features)

1. **ระบบสิทธิ์แบบละเอียด (RBAC & Alias Privacy)**: แยก `superadmin` / `admin` พร้อมสิทธิ์ละเอียด 9 รายการ, กรองสิทธิ์หมวดหมู่ครอบคลุมทั้งห้องแชต รายชื่อลูกค้า ประวัติ และไฟล์ส่งออก, และใช้ **ชื่อนามแฝง (`displayName`)** ปกป้องชื่อจริงหลังบ้าน
2. **โน้ตภายในทีม & `@mention` (Internal Notes)**: แอดมินสามารถส่งข้อความสีเหลืองที่เห็นเฉพาะทีมงานและแท็กเพื่อนร่วมทีมด้วย `@` พร้อมแจ้งเตือนเรียลไทม์ (`admin:mentioned`) โดยข้อความภายในจะไม่ถูกส่งไปยังลูกค้าเด็ดขาด
3. **ระบบประเมินความพึงพอใจ (CSAT 1–5 ดาว)**: เมื่อปิดเคส ลูกค้าสามารถให้คะแนน 1–5 ดาวพร้อมความคิดเห็นได้ทันทีใน Widget และแสดงผลในห้องแชตกับหน้า Analytics
4. **เวลาทำการ (Business Hours + Auto Away), SLA Monitoring & Auto-Assign**: ตั้งตารางวัน-เวลาทำการพร้อมข้อความตอบกลับอัตโนมัตินอกเวลา, แจ้งเตือนสีเหลือง/แดงเมื่อลูกค้ารอเกินเกณฑ์ SLA, และเปิดแจกแชตอัตโนมัติให้แอดมินที่ออนไลน์และมีภาระงานน้อยที่สุด
5. **แนบไฟล์หลากหลายประเภทสูงสุด 10 MB & ข้อความเสียง (Voice Notes)**: รองรับรูปภาพ เอกสาร PDF/Office/ZIP วิดีโอ และอัดเสียงส่งตรงจากเบราว์เซอร์ (รองรับทั้ง Safari `audio/mp4` และ Chrome/Firefox `audio/webm`)
6. **ข้อความด่วน (Canned Responses) พร้อมตัวแปรและรูปภาพ**: พิมพ์ `/` เพื่อแทรกข้อความด่วนพร้อมตัวแปรอัตโนมัติ (`{{customer_name}}`, `{{admin_name}}`) และแนบภาพประกอบได้ทันที
7. **เสียงแจ้งเตือน 3 แบบ, ปักหมุด/ปิดเสียงรายห้อง และ Desktop Notification**: ใช้ Web Audio API สร้างเสียงแยก คิวใหม่ / ข้อความเข้า / รับโอนสาย พร้อมแจ้งเตือนบนเดสก์ท็อปและตั้งค่า Pin/Mute แยกอิสระต่อแอดมิน
8. **ประวัติลูกค้า & ส่งออกข้อมูลแบบเลือกคอลัมน์ (Custom-Column Export)**: ค้นหาลูกค้าได้ไม่จำกัดความยาวภาษาไทย (ใช้ `INSTR` แทน `LIKE`), ดูแชตย้อนหลังทุกห้อง และส่งออก CSV/Excel `.xlsx` โดยเลือกคอลัมน์ที่ต้องการได้
9. **แดชบอร์ดสถิติซัพพอร์ต (Analytics + Date Range + Export)**: ดู KPI ภาพรวม, กราฟรายชั่วโมง, คะแนน CSAT เฉลี่ย, ภาระงานทีม ตามช่วงเวลา `วันนี้` / `7 วัน` / `30 วัน` / `ทั้งหมด` / `กำหนดเอง` และส่งออก CSV/Excel ได้
10. **การปรับแต่งแบรนด์แบบ Dynamic (WCAG 2.1 Contrast)**: เปลี่ยนชื่อเว็บ โลโก้/Favicon และสีธีมหลักสีเดียว คำนวณคอนทราสต์ตามมาตรฐาน WCAG 2.1 อัตโนมัติทั้ง Light/Dark UI และ Widget
11. **ข้อความต้อนรับ + รูปโปรโมชั่นหลายรูป + FAQ ตอบกลับอัตโนมัติ**: ส่งข้อความต้อนรับและรูปโปรโมชั่นสูงสุด 10 รูปตามลำดับ ต่อท้ายด้วยการ์ด FAQ ที่ตอบกลับเฉพาะหน้าจอลูกค้า (`sessionStorage`) ไม่รบกวน Inbox หลังบ้าน
12. **คู่มือการใช้งานแบบโต้ตอบ (`GuideView`)**: คู่มือในตัวพร้อมภาพจำลอง Desktop/Mobile และ Callout Pins ช่วยออนบอร์ดทีมงานใหม่

---

## 8. มาตรการความปลอดภัย (Security Controls)

- **การยืนยันตัวตนแอดมินและเซสชัน**: แฮชรหัสผ่านด้วย Web Crypto **PBKDF2-SHA256 (100,000 รอบ)** พร้อม Random Salt + Constant-Time Compare (รองรับตรวจรหัส `scrypt` เดิม), จำกัดความยาวรหัสผ่านสูงสุด 128 อักขระ, เก็บ Admin Token แบบ SHA-256 Hash ในตาราง `sessions`, ใช้ `HttpOnly; SameSite=Lax` Cookie (`ed_session`), ไม่คืน raw token ใน `/api/auth/me`, ป้องกัน CSRF ด้วยการตรวจ `Origin`/`Referer`/`X-Requested-With`, และยกเลิกทั้ง DB Session + WebSocket ทันทีเมื่อ Logout / เปลี่ยนรหัสผ่าน / ปรับสิทธิ์ / ลบแอดมิน
- **ป้องกัน Customer Account Takeover & IDOR**: ออก `customerSessionToken` ที่ลงลายเซ็น HMAC-SHA256 พร้อมเวลาเริ่มต้นเซสชัน (`since`) ป้องกันผู้ไม่หวังดีที่กรอกชื่อ+เบอร์ของลูกค้าคนอื่นไม่ให้ดูแชตเก่าหรือยึดห้องแชตเดิม; บังคับตรวจ Token ทุก endpoint ของลูกค้าและ WebSocket `customer:subscribe`; ล็อกขอบเขต `clientMessageId` ตาม `(room_id, customer_id, sender_type)` และห้ามลูกค้าสร้างหรืออ่าน `is_internal`
- **ป้องกัน CSWSH (Cross-Site WebSocket Hijacking)**: แยก `/ws/admin` จาก `/ws/widget`, ตรวจสอบ `Origin` กับ `Host` บน `/ws/admin` และจำกัดขนาดเฟรม WebSocket สูงสุด 64 KiB
- **ป้องกัน SQL Injection & D1 Query Crashes**: ทุกคำสั่ง SQL ใช้ Parameterized Prepared Statements และใช้ `INSTR(LOWER(...), ?) > 0` สำหรับการค้นหาข้อความภาษาไทยยาวๆ เพื่อเลี่ยงขีดจำกัด `LIKE` 50 ไบต์ของ Cloudflare D1
- **ความปลอดภัยไฟล์อัปโหลด (R2 Hardening)**: บังคับยืนยันตัวตนก่อนอัปโหลด, ตรวจสอบ Magic Bytes จาก 32 ไบต์แรกของไฟล์, สตรีมไฟล์ตรงเข้า R2, เสิร์ฟผ่าน `/uploads/:filename` พร้อม `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` และบังคับ `Content-Disposition: attachment` สำหรับไฟล์ PDF และเอกสารทั้งหมด
- **ป้องกัน XSS, Clickjacking & Formula Injection**: ใช้ Global Security Headers (`X-Frame-Options: DENY`, CSP บน Admin SPA และ `/demo`), ตรวจสอบ URL สื่อและโลโก้ทุกจุดทั้งฝั่ง Server และ Widget, และ Neutralize เซลล์ที่ขึ้นต้นด้วย `=`, `+`, `-`, `@`, `\t`, `\r` ก่อนส่งออก CSV/Excel

---

## 9. คำสั่งพัฒนาและบัญชีทดสอบ (Development & Testing)

### คำสั่งหลักทั้งหมดใน `package.json`
| คำสั่ง | คำอธิบาย |
| :--- | :--- |
| `npm run dev:cf` | **(แนะนำ)** รัน Cloudflare Workers Local (`wrangler dev`) ครบทั้ง D1, R2, Durable Objects และ Static Assets บนพอร์ต `8787` |
| `npm run build` | บิลด์ Frontend ด้วย Vite (พร้อม Code Splitting) ลงโฟลเดอร์ `dist/` |
| `npm run lint` | ตรวจสอบ TypeScript ทั้งฝั่ง Frontend และ Workers (`tsc --noEmit && tsc -p tsconfig.worker.json --noEmit`) |
| `npm run cf:types` | สร้างไฟล์ `worker-configuration.d.ts` ให้ตรงกับ Bindings ใน `wrangler.jsonc` |
| `npm run db:migrate:local` | รัน D1 Migrations (`0001_initial.sql`, `0002_defaults_and_indexes.sql`) บนฐานข้อมูล Local |
| `npm run db:seed:local` | ใส่ข้อมูลตัวอย่างทดสอบ (`scripts/seed.sql`) ลงฐานข้อมูล Local |
| `npm run deploy:chat1` | บิลด์ Frontend และ Deploy ขึ้น Cloudflare Workers (`npm run build && wrangler deploy`) |
| `npm run preview` | พรีวิวไฟล์ Static ที่บิลด์แล้วใน `dist/` (`vite preview`) |
| `npm run clean` | ลบโฟลเดอร์ `dist/` และไฟล์บิลด์ชั่วคราว |
| `npm run dev` | *(Legacy)* รันเซิร์ฟเวอร์ Node.js Express (`tsx server.ts`) บนพอร์ต `3000` |
| `npm start` | *(Legacy)* รันเซิร์ฟเวอร์ Node.js Production (`node server.ts`) |

### บัญชีทดสอบเริ่มต้น (เฉพาะหลังรัน `npm run db:seed:local` บน Local)
- **Superadmin**: `username: superadmin` / `password: 123456`
- **Admin**: `username: admin` / `password: 123456`
- **ตัวอย่างลูกค้าทดสอบ**: ชื่อ `สมชาย` นามสกุล `ใจดี` เบอร์ `081-234-5678`

### ตัวอย่างโค้ดฝัง Widget บนเว็บภายนอก
```html
<!-- โหมดปุ่มลอยมุมขวาล่าง -->
<script
  src="https://chat1.yourdomain.com/widget.js"
  data-theme="light"
  data-title="ZZChat Support"
></script>

<!-- หรือโหมดฝังลงใน Container ที่กำหนด -->
<div id="my-support-chat" style="height: 600px;"></div>
<script
  src="https://chat1.yourdomain.com/widget.js"
  data-mount="#my-support-chat"
  data-theme="light"
></script>
```
