# เอกสารการพัฒนาและสถาปัตยกรรมเทคโนโลยี (EdgeDesk Live Support)

เอกสารฉบับนี้สรุปรายละเอียดเทคโนโลยี สถาปัตยกรรมระบบ โครงสร้างฐานข้อมูล API, WebSocket, ระบบความปลอดภัย โครงสร้างซอร์สโค้ด และแนวทางการรัน/ปรับใช้ของระบบ **EdgeDesk Live Support**

---

## 1. ภาพรวมระบบ (System Overview)

**EdgeDesk Live Support** เป็นแพลตฟอร์มระบบแชทบริการลูกค้าแบบเรียลไทม์ (Real-time Customer Live Support) แบบ Full-Stack ที่รวมทั้ง:
1. **ระบบหลังบ้านสำหรับทีมแอดมิน (Admin Dashboard SPA)** รองรับการรับคิวแชท แชทหลายห้องแบบ LINE OA โอนสายแชท (Chat Handoff) ติดแท็กลูกค้า ปักหมุด/ปิดเสียงแจ้งเตือนแยกตามแอดมิน ประวัติลูกค้าพร้อมส่งออก CSV/Excel สถิติซัพพอร์ต จัดการแบรนด์/สีธีม/ข้อความและรูปภาพต้อนรับ และจัดการคำถามที่พบบ่อย (FAQ)
2. **หน้าต่างแชทลูกค้าแบบฝังเว็บไซต์ (Standalone Embeddable Widget)** ทำงานแยกสไตล์ด้วย **Shadow DOM** ไม่รบกวน CSS ของเว็บต้นทาง รองรับทั้ง Light/Dark mode, โหลดประวัติแชทลูกค้าเดิมอัตโนมัติจากชื่อ-นามสกุลหรือเบอร์โทร, แสดงข้อความต้อนรับ + รูปโปรโมชั่นตามลำดับ, และระบบ **FAQ ตอบกลับอัตโนมัติ** เฉพาะฝั่งลูกค้า

---

## 2. เทคโนโลยีที่ใช้ทั้งหมด (Technology Stack)

### 2.1 Frontend (Admin Dashboard)
| หมวดหมู่ | เทคโนโลยี / แพ็กเกจ | เวอร์ชัน | บทบาทหน้าที่ |
| :--- | :--- | :--- | :--- |
| **UI Library** | React / React DOM | `19.0.1` | สร้าง Component-based SPA และจัดการสถานะ UI |
| **ภาษาหลัก** | TypeScript | `7.0.2` | ตรวจสอบ Type ความปลอดภัยของโค้ดทั้ง Frontend และ Backend |
| **Build Tool / Dev Server** | Vite + `@vitejs/plugin-react` | `8.3.0` / `6.1.1` | บันเดิล Frontend และรัน Middleware ในโหมดพัฒนา |
| **Styling** | Tailwind CSS v4 (`@tailwindcss/vite`) | `4.3.3` | จัดการเลย์เอาต์, Dark/Light UI (`@custom-variant dark`), CSS Custom Properties |
| **Utility Styling** | `clsx`, `tailwind-merge`, `class-variance-authority` | `2.1.1` / `3.7.3` / `0.7.1` | ประกอบคลาสและ Variant ของ UI Component |
| **Icons** | `lucide-react` | `0.546.0` | ชุดไอคอนเวกเตอร์สำหรับปุ่มและแถบนำทาง |
| **Charts** | `recharts` | `3.11.3` | แสดงกราฟปริมาณแชทรายชั่วโมงและสถิติภาระงานในหน้า Analytics |
| **Animation** | `motion` | `12.23.24` | แอนิเมชันการเปลี่ยนผ่านหน้าต่างและองค์ประกอบ UI |
| **Notifications** | `sonner` | `2.0.8` | แจ้งเตือนแบบ Toast ในหน้าหลังบ้าน |
| **Web Audio API** | Browser Native (`AudioContext`) | Built-in | สังเคราะห์เสียงแจ้งเตือนแยกประเภท (เข้าคิวใหม่ / ข้อความใหม่ / รับโอนสาย) ไม่ต้องโหลดไฟล์ MP3 |

### 2.2 Backend & Realtime Server
| หมวดหมู่ | เทคโนโลยี / แพ็กเกจ | เวอร์ชัน | บทบาทหน้าที่ |
| :--- | :--- | :--- | :--- |
| **Runtime** | Node.js + `tsx` | `4.21.0` | รันไฟล์เซิร์ฟเวอร์ TypeScript (`server.ts`) |
| **HTTP Framework** | Express | `4.21.2` | จัดการ REST API, CORS สำหรับ Widget, ให้บริการไฟล์อัปโหลด, หน้า `/demo` และ `/widget.js` |
| **WebSocket Server** | `ws` | `8.23.1` | สื่อสารสองทางแบบเรียลไทม์ (`/ws`) ระหว่างลูกค้าและแอดมิน |
| **Database Engine** | SQLite (`better-sqlite3`) | `13.2.0` | ฐานข้อมูลเชิงสัมพันธ์แบบ Embedded เปิดโหมด WAL และ Foreign Keys (สกีมารองรับการย้ายสู่ Cloudflare D1) |
| **File Upload** | `multer` | `2.5.0` | รับอัปโหลดรูปภาพ PNG, JPG, WebP, GIF ขนาดไม่เกิน 5 MB เก็บลง `data/uploads/` |
| **Excel Export** | `exceljs` (Lazy-loaded) | `4.4.0` | สร้างไฟล์ `.xlsx` สำหรับส่งออกรายชื่อลูกค้า พร้อมป้องกัน Formula Injection |
| **Security & Crypto** | Node.js `node:crypto` | Built-in | แฮชรหัสผ่านด้วย `scrypt` (Random Salt + `timingSafeEqual`) และสร้าง Bearer Session Token (SHA-256 Hash) |

### 2.3 Standalone Embeddable Widget
- **Vanilla JavaScript (ES5/ES6 Compatible)** สร้างและเสิร์ฟแบบไดนามิกที่ `GET /widget.js` โดยไม่มี External Dependency
- **Shadow DOM (`attachShadow({ mode: 'open' })`)** แยกสไตล์ CSS ออกจากการออกแบบของเว็บไซต์ที่นำไปฝังอย่างสมบูรณ์
- **Zero-HTML Injection** แสดงข้อความทั้งหมดผ่าน `textContent` และตรวจสอบความปลอดภัยของ URL รูปภาพทุกครั้ง
- **Bootstrap Hydration** หน้า `/demo` ฝังข้อมูล `window.__EDGEDESK_BOOTSTRAP__` (ค่าแบรนด์, หมวดหมู่, FAQ) เพื่อให้แสดงผลได้ทันทีตั้งแต่เฟรมแรก

---

## 3. สถาปัตยกรรมระบบ (System Architecture)

```text
┌───────────────────────────────────────────────────────────────────────────┐
│                         Client Applications                               │
│  ┌────────────────────────────────┐   ┌────────────────────────────────┐  │
│  │   Admin Dashboard (React SPA)  │   │  External Site / Demo Page     │  │
│  │   • Inbox / Queue / Handoff    │   │  • <script src="/widget.js">   │  │
│  │   • Customer Directory/Export  │   │  • Shadow DOM Isolated UI      │  │
│  │   • Analytics (Recharts)       │   │  • Welcome -> Promo -> FAQ     │  │
│  │   • Settings / Branding / FAQ  │   │  • Client-only FAQ Auto-Reply  │  │
│  └───────────────┬────────────────┘   └───────────────┬────────────────┘  │
└──────────────────┼────────────────────────────────────┼───────────────────┘
                   │ REST (Bearer Token) + WebSocket    │ Public REST + WS
                   ▼                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                 Unified Node.js Server (server.ts :3000)                  │
│  ┌──────────────────────────────┐   ┌──────────────────────────────────┐  │
│  │   Express HTTP & REST API    │   │     RealtimeHub (ws on /ws)      │  │
│  │   • Auth & RBAC Middleware   │   │  • Admin & Customer Socket Map   │  │
│  │   • Widget CORS & /widget.js │   │  • Filtered Queue/Room Broadcast │  │
│  │   • Multer Upload (/uploads) │   │  • Live Typing, Settings & FAQs  │  │
│  │   • Vite Middleware (Dev)    │   └────────────────┬─────────────────┘  │
│  └──────────────┬───────────────┘                    │                    │
└─────────────────┼────────────────────────────────────┼────────────────────┘
                  │ Parameterized Prepared Statements  │
                  ▼                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                SQLite Database (data/edgedesk.sqlite, WAL)                │
│  admins · sessions · categories · customers · tags · customer_tags        │
│  rooms · room_pins · room_mutes · messages · handoff_logs                 │
│  canned_responses · site_settings · faqs · app_meta                       │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## 4. โครงสร้างโฟลเดอร์และโมดูลหลัก (Project Structure)

```text
/
├── server.ts                          # จุดเริ่มต้นเซิร์ฟเวอร์ Express + WebSocket + Vite Middleware
├── server/
│   ├── auth.ts                        # แฮชรหัสผ่าน scrypt, แฮช Token, ตรวจสิทธิ์ RBAC, ป้องกัน CSV Injection
│   ├── db.ts                          # สกีมา SQLite, Migration, Seed Data และฟังก์ชัน Query ทั้งหมด
│   ├── realtime.ts                    # ศูนย์กลาง WebSocket (RealtimeHub) สำหรับ Admin และ Customer
│   └── widgetBundle.ts                # ตัวสร้างสคริปต์ /widget.js แบบ Shadow DOM
├── src/
│   ├── App.tsx                        # โครงสร้างหลักของ Admin Workspace, Navigation, Top Bar, Theme & Sound
│   ├── index.css                      # Tailwind CSS v4 + CSS Variables (Light/Dark + Dynamic Brand Color)
│   ├── shared/
│   │   └── types.ts                   # TypeScript Interfaces ร่วมกันระหว่าง Frontend และ Backend
│   ├── hooks/
│   │   └── useLiveDesk.ts             # Custom Hook จัดการสถานะเรียลไทม์, Auth Fetch, WebSocket และเสียงแจ้งเตือน
│   ├── lib/
│   │   ├── branding.ts                # ระบบปรับสีธีมเดียวทั้ง Light/Dark, คำนวณ Contrast, อัปเดต Favicon & Title
│   │   ├── sound.ts                   # Web Audio API สังเคราะห์เสียงกริ่งแยกประเภท (Queue / Message / Handoff)
│   │   └── utils.ts                   # ยูทิลิตี้จัดรูปแบบเวลา/วันที่ และรวมคลาส CSS
│   └── components/
│       ├── AuthGate.tsx               # หน้าล็อกอินด้วย Username/Password
│       ├── ProfileAliasModal.tsx      # โมดอลแก้ไขชื่อนามแฝง, สถานะออนไลน์ และเปลี่ยนรหัสผ่านส่วนตัว
│       ├── ui/
│       │   ├── ColorPicker.tsx        # ตัวเลือกสีแบบสมัยใหม่ (HSV Spectrum Pad + Hue Slider + Swatches + HEX)
│       │   ├── WelcomeImagesManager.tsx # ตัวจัดการรูปภาพหลายรูป (Drag & Drop อัปโหลดและจัดเรียงลำดับ)
│       │   ├── button.tsx / dialog.tsx / input.tsx
│       └── views/
│           ├── InboxView.tsx          # ห้องแชทหลักแบบ LINE OA, คิวลูกค้า, โอนสาย, ปักหมุด, ปิดเสียงรายห้อง
│           ├── CustomersView.tsx      # รายชื่อประวัติลูกค้า ค้นหา ดูแชทย้อนหลัง และส่งออก CSV/Excel
│           ├── AnalyticsView.tsx      # แดชบอร์ดสถิติซัพพอร์ต (เวลารอเฉลี่ย, ปริมาณแชทรายชั่วโมง, ภาระงานทีม)
│           ├── EmbedDemoView.tsx      # หน้าทดสอบแชทลูกค้าแบบ Native พร้อมโค้ดฝัง Widget และโหมดทดสอบคู่ขนาน
│           ├── SettingsView.tsx       # หน้าตั้งค่าระบบ (แอดมิน & สิทธิ์, แบรนด์ & ต้อนรับ, FAQ, หมวดหมู่, แท็ก, ข้อความด่วน)
│           └── FaqManagerSection.tsx  # ส่วนจัดการคำถามที่พบบ่อย (FAQ) พร้อม Drag & Drop และตัวอย่างเรียลไทม์
└── data/
    ├── edgedesk.sqlite                # ฐานข้อมูล SQLite (สร้างอัตโนมัติ)
    └── uploads/                       # โฟลเดอร์เก็บไฟล์รูปภาพที่อัปโหลด
```

---

## 5. โครงสร้างฐานข้อมูล (Database Schema)

ฐานข้อมูลใช้ SQLite โหมด `WAL` เปิด `PRAGMA foreign_keys = ON` ประกอบด้วย **15 ตารางหลัก**:

1. **`admins`**: บัญชีผู้ดูแลระบบ (`id`, `username`, `name`, `display_name` นามแฝงที่ลูกค้าเห็น, `role`, `account_role` [`superadmin` | `admin`], `password_hash`, `status`, `category_ids_json`, `permissions_json`)
2. **`sessions`**: เก็บ Hash ของ Bearer Token (`token_hash`, `admin_id`, `created_at`, `expires_at` อายุ 7 วัน)
3. **`categories`**: หมวดหมู่การติดต่อสำหรับคัดแยกคิว (`id`, `name`, `description`, `color`, `sort_order`)
4. **`customers`**: ข้อมูลลูกค้า (`id`, `first_name`, `last_name`, `phone`, `normalized_phone`, `normalized_full_name` สำหรับจับคู่ลูกค้าเก่าอัตโนมัติ)
5. **`tags`** และ **`customer_tags`**: แท็กสถานะลูกค้าแบบ LINE OA (ความสัมพันธ์ Many-to-Many)
6. **`rooms`**: ห้องแชทแต่ละรอบ (`id`, `customer_id`, `category_id`, `assigned_admin_id`, `status` [`queued` | `active` | `resolved`], `accepted_at`, `resolved_at`, `unread_by_admin`)
7. **`room_pins`**: การปักหมุดแชทสำคัญแยกเฉพาะแอดมินแต่ละคน (`admin_id`, `room_id`)
8. **`room_mutes`**: การปิดเสียงแจ้งเตือนรายห้องแยกเฉพาะแอดมินแต่ละคน (`admin_id`, `room_id`)
9. **`messages`**: ประวัติข้อความแชทและรูปภาพ (`id`, `room_id`, `customer_id`, `sender_type`, `sender_id`, `sender_name`, `content`, `image_url`, `created_at`)
10. **`handoff_logs`**: บันทึกประวัติการโอนสายแชทระหว่างแอดมินหรือหมวดหมู่พร้อมโน้ตส่งต่อ
11. **`canned_responses`**: ข้อความตอบกลับด่วนที่ใช้คีย์ลัด `/` ในห้องแชท
12. **`site_settings`**: การตั้งค่าแบรนด์และระบบต้อนรับ (`site_name`, `logo_url`, `primary_color`, `secondary_color`, `welcome_enabled`, `welcome_message`, `welcome_image_url`, `welcome_images_json`)
13. **`faqs`**: รายการคำถามที่พบบ่อย (`id`, `question`, `answer`, `images_json`, `is_active`, `sort_order`, `created_at`, `updated_at`)
14. **`app_meta`**: ข้อมูลเมตาภายในระบบ เช่น สถานะการ Seed ข้อมูลเริ่มต้นครั้งเดียว (`faqs_seeded`)

---

## 6. รายการ REST API และ WebSocket Events

### 6.1 Public Endpoints (สำหรับ Customer Widget & หน้าล็อกอิน)
- `GET /widget.js` — ส่งสคริปต์ Standalone Shadow DOM Widget
- `GET /demo` — หน้าเว็บจำลองลูกค้าพร้อม Bootstrap Data
- `GET /uploads/:filename` — ดึงไฟล์รูปภาพที่อัปโหลด (ตรวจสอบ Path Confinement)
- `POST /api/uploads` — อัปโหลดรูปภาพ (PNG/JPG/WebP/GIF สูงสุด 5MB)
- `POST /api/widget/session` — เริ่มแชทใหม่หรือกู้คืนห้องแชท + ประวัติลูกค้าเดิม พร้อมส่งข้อความต้อนรับและรูปโปรโมชั่นตามลำดับ
- `GET /api/categories` — ดึงรายชื่อหมวดหมู่ติดต่อ
- `GET /api/settings/public` — ดึงชื่อเว็บ โลโก้ สีธีม และค่าต้อนรับ
- `GET /api/faqs/public` — ดึงรายการ FAQ ที่เปิดใช้งานอยู่เรียงตามลำดับ
- `POST /api/rooms/:id/messages` — ส่งข้อความแชท (Fallback กรณี WebSocket หลุด)

### 6.2 Authentication & Profile Endpoints
- `GET /api/auth/status` — ตรวจสอบสถานะระบบล็อกอิน
- `POST /api/auth/login` — ล็อกอินด้วย `username` และ `password` คืนค่า Bearer Token
- `GET /api/auth/me` — ดึงข้อมูลบัญชีปัจจุบัน
- `PATCH /api/auth/profile` — แก้ไขชื่อ นามแฝงที่ลูกค้าเห็น และสถานะ (`online` / `busy` / `offline`)
- `POST /api/auth/change-password` — เปลี่ยนรหัสผ่านส่วนตัว (พร้อมหมุนเวียน Session Token ใหม่)
- `POST /api/auth/logout` — ยกเลิก Session Token ปัจจุบัน

### 6.3 Admin & Superadmin Protected Endpoints (ต้องแนบ `Authorization: Bearer <token>`)
- **แบรนด์และข้อความต้อนรับ (Superadmin)**: `PATCH /api/settings/site`
- **จัดการทีมแอดมิน & สิทธิ์ (Superadmin)**: `GET /api/admins`, `POST /api/admins`, `PATCH /api/admins/:id`, `DELETE /api/admins/:id`
- **คำถามที่พบบ่อย FAQ (Admin & Superadmin)**: `GET /api/faqs`, `POST /api/faqs`, `PUT /api/faqs/reorder`, `PATCH /api/faqs/:id`, `DELETE /api/faqs/:id`
- **หมวดหมู่แชท**: `POST /api/categories`, `PATCH /api/categories/:id`, `DELETE /api/categories/:id`
- **แท็กลูกค้า**: `GET /api/tags`, `POST /api/tags`, `DELETE /api/tags/:id`, `PUT /api/customers/:id/tags`
- **รายชื่อลูกค้าและส่งออก**: `GET /api/customers`, `GET /api/customers/:id/history`, `GET /api/customers/export?format=csv|xlsx`
- **ข้อความด่วน (Canned)**: `GET /api/canned-responses`, `POST /api/canned-responses`, `PATCH /api/canned-responses/:id`, `DELETE /api/canned-responses/:id`
- **ห้องแชท คิว ปักหมุด และปิดเสียง**: `GET /api/rooms`, `GET /api/rooms/:id`, `POST /api/rooms/:id/accept`, `POST /api/rooms/:id/handoff`, `POST /api/rooms/:id/resolve`, `POST /api/rooms/:id/read`, `GET /api/pins`, `POST /api/rooms/:id/pin`, `GET /api/mutes`, `POST /api/rooms/:id/mute`
- **สถิติซัพพอร์ต**: `GET /api/analytics`

### 6.4 WebSocket Protocol (`/ws`)
- **Client → Server**: `admin:subscribe`, `customer:subscribe`, `message:send`, `typing:update`, `room:accept`, `room:handoff`, `room:resolve`, `room:mark_read`, `ping`
- **Server → Client**: `init:admin`, `init:customer`, `queue:updated`, `room:updated`, `message:created`, `typing:state`, `room:handoff_notice`, `admins:updated`, `categories:updated`, `tags:updated`, `pins:updated`, `mutes:updated`, `settings:updated`, `faqs:updated`, `pong`, `error`

---

## 7. ฟีเจอร์หลักและกลไกการทำงานสำคัญ (Core Features)

1. **ระบบสิทธิ์แบบละเอียด (RBAC & Alias Privacy)**:
   - แยกบทบาท `superadmin` และ `admin` พร้อมสิทธิ์ละเอียด 9 รายการ (เช่น ดูทุกหมวดหมู่, โอนสาย, จัดการแท็ก, ส่งออกข้อมูลลูกค้า, ดูสถิติ ฯลฯ)
   - แอดมินแต่ละคนมี **ชื่อนามแฝง (`displayName`)** ที่ลูกค้าเห็นในหน้าแชท เพื่อปกป้องชื่อจริงหลังบ้าน
2. **การเชื่อมต่อประวัติลูกค้าเดิมอัตโนมัติ**:
   - จับคู่จากเบอร์โทรหรือชื่อ-นามสกุลที่ผ่านการ Normalize แสดงประวัติการสนทนาทุกห้องก่อนหน้าต่อเนื่องกันในไทม์ไลน์เดียว
3. **ระบบเสียงแจ้งเตือนแยกประเภทและการปิดเสียงรายบุคคล**:
   - ใช้ Web Audio API สร้างเสียงแยก 3 แบบ: คิวใหม่เข้า (เสียงกริ่ง), ข้อความใหม่จากลูกค้า (เสียงบริ๊ง), และรับโอนสาย
   - แอดมินแต่ละคนกดปิดเสียง (Mute) เฉพาะบางห้องได้อิสระโดยไม่กระทบแอดมินคนอื่น
4. **การปรับแต่งแบรนด์แบบ Dynamic (Single Brand Color)**:
   - เปลี่ยนชื่อเว็บ โลโก้ (อัปเดต Favicon บนแท็บเบราว์เซอร์อัตโนมัติ) และเลือกสีธีมหลักสีเดียวผ่าน Custom HSV Color Picker ซึ่งปรับโทนสีและคอนทราสต์อัตโนมัติทั้ง Light/Dark UI และหน้าแชทลูกค้า
5. **ข้อความต้อนรับ + รูปโปรโมชั่นหลายรูป + FAQ ตอบกลับอัตโนมัติ**:
   - ส่งข้อความต้อนรับและชุดรูปโปรโมชั่นเรียงตามลำดับที่ลากจัดวางไว้ทันทีเมื่อเริ่มแชท
   - แสดงการ์ด **คำถามที่พบบ่อย (FAQ)** ต่อท้ายทันที กดเลือกได้หลายข้อซ้ำจากกล่องเดิมและมีปุ่มลัด **FAQ** เปิดดูได้ตลอด
   - คำถาม-ตอบอัตโนมัติ (ข้อความ + รูปภาพหลายรูปพร้อม Lightbox) เก็บและแสดงผล **เฉพาะหน้าจอลูกค้า (`sessionStorage`)** ไม่ส่งรบกวนประวัติแชทและเสียงแจ้งเตือนหลังบ้าน

---

## 8. มาตรการความปลอดภัย (Security Controls)

- **การยืนยันตัวตนและรหัสผ่าน**: แฮชรหัสผ่านด้วย `crypto.scryptSync` + Random Salt เปรียบเทียบด้วย `timingSafeEqual` และเก็บ Session Token แบบแฮช SHA-256 พร้อมตรวจสอบทุก Protected Route และ WebSocket Event
- **ป้องกัน SQL Injection**: ทุกคำสั่ง SQL ใช้ Parameterized Prepared Statements ทั้งหมด
- **ป้องกัน XSS และลิงก์อันตราย**: ใช้ React JSX Binding และ `textContent` ใน Standalone Widget พร้อมตรวจสอบ URL รูปภาพให้รองรับเฉพาะ `/uploads/...` หรือ `http(s)://` เท่านั้น และ Escape `<` ใน JSON Bootstrap ของหน้า `/demo`
- **ป้องกัน Path Traversal**: ตรวจสอบเส้นทางไฟล์อัปโหลดด้วย `path.basename` + `path.resolve` ให้อยู่ภายใต้ `data/uploads/` เท่านั้น
- **ป้องกัน Spreadsheet Formula Injection**: Neutralize เซลล์ที่ขึ้นต้นด้วย `=`, `+`, `-`, `@` ก่อนส่งออกเป็น CSV และ Excel (`.xlsx`)

---

## 9. คำสั่งพัฒนาและบัญชีทดสอบ (Development & Testing)

### คำสั่งหลัก (`package.json`)
| คำสั่ง | คำอธิบาย |
| :--- | :--- |
| `npm run dev` | รันเซิร์ฟเวอร์พัฒนา (`tsx server.ts`) บนพอร์ต `3000` พร้อม Vite Middleware |
| `npm run lint` | ตรวจสอบ TypeScript ทั้งโปรเจกต์ (`tsc --noEmit`) |
| `npm run build` | บิลด์ Frontend เป็น Static Assets ลงโฟลเดอร์ `dist/` |
| `npm start` | รันระบบโหมด Production (`node server.ts`) |

### บัญชีทดสอบเริ่มต้น
- **Superadmin**: `username: superadmin` / `password: 123456`
- **Admin**: `username: admin` / `password: 123456`
- **ตัวอย่างลูกค้าเดิมสำหรับทดสอบประวัติต่อเนื่อง**: ชื่อ `สมชาย` นามสกุล `ใจดี` เบอร์ `081-234-5678`

### ตัวอย่างโค้ดฝัง Widget บนเว็บภายนอก
```html
<script
  src="https://your-domain.com/widget.js"
  data-theme="light"
  data-title="EdgeDesk Support"
></script>
```
