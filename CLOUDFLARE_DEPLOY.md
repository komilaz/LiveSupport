# คู่มือการรัน Local, Staging และ Deploy ZZChat (`chat1` – `chat6`) บน Cloudflare Workers

เอกสารนี้สรุปขั้นตอนตั้งแต่การรันทดสอบบนเครื่อง Local (`wrangler dev`), การตั้งค่า **Staging** (`staging.yourdomain.com` + `demo-staging.yourdomain.com`), การขึ้น **Production (`chat1`)**, การตั้งค่าความปลอดภัย/ควบคุมงบใน **\$5/เดือน**, และการขยายเป็น **`chat1` – `chat6`** พร้อมสั่งอัปเดตพร้อมกันอย่างปลอดภัยด้วยคำสั่งเดียว

---

## 1. การรันและทดสอบบนเครื่อง Local (`wrangler dev`)

### 1.1 ติดตั้ง Dependency และสร้าง Binding Types
```bash
npm install
npm run cf:types
```

### 1.2 บิลด์ Frontend และเตรียมฐานข้อมูล D1 Local
```bash
npm run build
npm run db:migrate:local
npm run db:seed:local
```

> **หมายเหตุเกี่ยวกับ Migrations:**
> - `migrations/0001_initial.sql`: สร้างโครงสร้างฐานข้อมูลทั้ง 15 ตาราง
> - `migrations/0002_defaults_and_indexes.sql`: ใส่ค่าเริ่มต้นที่ปลอดภัยสำหรับ Production (`cat_general` และ `site_settings`) พร้อมสร้าง Composite Indexes 8 ตัวเพื่อความเร็วของ D1
> - `scripts/seed.sql`: ใช้สำหรับ **Local Development / Testing เท่านั้น** (มีบัญชีทดสอบและลูกค้าตัวอย่าง) **ห้ามรันบน Production หรือ Staging จริง**

> **บัญชีทดสอบเริ่มต้นหลัง Seed (Local เท่านั้น):**
> - **Superadmin:** `superadmin` / `123456`
> - **Admin:** `admin` / `123456`
> - **ตัวอย่างลูกค้าทดสอบ:** `สมชาย ใจดี` / เบอร์ `081-234-5678`

### 1.3 รัน Local Cloudflare Worker (D1 + R2 + Durable Objects + Static Assets)
```bash
npm run dev:cf
```
- หน้า Admin Dashboard: `http://127.0.0.1:8787/`
- หน้าจำลองลูกค้าฝัง Widget: `http://127.0.0.1:8787/demo` (รองรับ `/demo/` เช่นกัน)
- สคริปต์ Widget: `http://127.0.0.1:8787/widget.js`

*(หากต้องการล้างข้อมูล Local แล้วเริ่มใหม่ตั้งแต่ศูนย์ ให้ลบโฟลเดอร์ `.wrangler/state` แล้วรัน `npm run db:migrate:local && npm run db:seed:local` ใหม่)*

---

## 2. การจัดการ Config แบบปกปิดข้อมูลบัญชี/UUID (`wrangler.local.jsonc`)

เพื่อไม่ให้ `account_id`, `database_id` จริง, หรือข้อมูลเฉพาะโดเมนหลุดเข้า Git:
- `wrangler.jsonc` และ `wrangler.example.jsonc` (อยู่ใน Git) ใช้เฉพาะ Placeholder UUID และโดเมนตัวอย่าง
- คัดลอก `wrangler.example.jsonc` → **`wrangler.local.jsonc`** (ไฟล์นี้อยู่ใน `.gitignore` แล้ว) เพื่อใส่ `database_id` จริงและ Custom Domain จริงเฉพาะ environment ที่เปิดใช้งาน (ระยะแรกใส่ `staging` และ `chat1`)
- เก็บ `CLOUDFLARE_ACCOUNT_ID` และ `CLOUDFLARE_API_TOKEN` ไว้ใน `.env.local` เท่านั้น (อยู่ใน `.gitignore` แล้ว)

---

## 3. การขึ้นระบบ Staging (`staging` + `demo-staging`)

### 3.1 สร้างทรัพยากรแยกสำหรับ Staging (โซน APAC)
```bash
npx wrangler d1 create zzchat-staging-db --location=apac
npx wrangler r2 bucket create zzchat-staging-uploads
```
นำ `database_id` ที่ได้ไปใส่ในบล็อก `env.staging` ของไฟล์ `wrangler.local.jsonc` พร้อมตั้ง:
- `routes`: `staging.yourdomain.com` และ `demo-staging.yourdomain.com` (`custom_domain: true`)
- `vars`: `DEMO_HOST = "demo-staging.yourdomain.com"`, `PUBLIC_CHAT_ORIGIN = "https://staging.yourdomain.com"`

### 3.2 ตั้งค่า Secrets แยกสำหรับ Staging
```bash
npx wrangler secret put SUPERADMIN_USERNAME --env staging -c wrangler.local.jsonc
npx wrangler secret put SUPERADMIN_PASSWORD --env staging -c wrangler.local.jsonc
npx wrangler secret put WIDGET_SIGNING_SECRET --env staging -c wrangler.local.jsonc
# (ทางเลือก) หากเปิดใช้ Cloudflare Turnstile หน้าล็อกอินแอดมิน:
npx wrangler secret put TURNSTILE_SECRET_KEY --env staging -c wrangler.local.jsonc
```

### 3.3 ตรวจ Isolation และ Deploy Staging
```bash
# 1) ตรวจความแยกขาดของทรัพยากรแบบ Dry-run ก่อนเสมอ
npm run release:staging:dry

# 2) รัน lint + build + D1 remote migration + deploy ขึ้น Staging
npm run release:staging
```

---

## 4. การขึ้น Production (`chat1`) และสั่งอัปเดตพร้อมกัน `chat1` – `chat6`

### 4.1 ระยะที่ 1: เริ่มต้น Production ที่ `chat1` ตัวเดียว
1. สร้าง D1 + R2 แยกสำหรับ `chat1` (โซน APAC):
   ```bash
   npx wrangler d1 create zzchat-chat1-db --location=apac
   npx wrangler r2 bucket create zzchat-chat1-uploads
   ```
2. ใส่บล็อก `env.chat1` ใน `wrangler.local.jsonc` (ใช้ `chat1.yourdomain.com` + `demo1.yourdomain.com` และ `database_id` ของ `zzchat-chat1-db`)
3. ตั้ง Secrets แยกสำหรับ `chat1`:
   ```bash
   npx wrangler secret put SUPERADMIN_USERNAME --env chat1 -c wrangler.local.jsonc
   npx wrangler secret put SUPERADMIN_PASSWORD --env chat1 -c wrangler.local.jsonc
   npx wrangler secret put WIDGET_SIGNING_SECRET --env chat1 -c wrangler.local.jsonc
   # (ทางเลือก) Turnstile:
   npx wrangler secret put TURNSTILE_SECRET_KEY --env chat1 -c wrangler.local.jsonc
   ```
4. ตรวจ Isolation และปล่อยเวอร์ชัน Production:
   ```bash
   npm run release:prod:dry
   npm run release:prod
   ```

### 4.2 ระยะขยาย: เพิ่ม `chat2` – `chat6` และอัปเดตทีเดียวทุกเว็บ
1. สร้าง D1 + R2 แยกสำหรับเว็บใหม่ เช่น `chat2`:
   ```bash
   npx wrangler d1 create zzchat-chat2-db --location=apac
   npx wrangler r2 bucket create zzchat-chat2-uploads
   ```
2. เพิ่มบล็อก `env.chat2` (ถึง `env.chat6`) ลงใน `wrangler.local.jsonc` พร้อมใส่ `database_id`, `bucket_name`, `routes` (`chat2.*`, `demo2.*`) และ `vars` (`DEMO_HOST`, `PUBLIC_CHAT_ORIGIN`) ของเว็บนั้นๆ
3. ตั้ง Secrets แยกสำหรับเว็บใหม่ (`--env chat2`)
4. **การปล่อยอัปเดตครั้งถัดไปหลังทดสอบ Staging ผ่านแล้ว:**
   - รัน **`npm run release:prod:dry`** เพื่อตรวจรายชื่อทุกเว็บ (`chat1` – `chat6`)
   - รัน **`npm run release:prod`** เพียงคำสั่งเดียว สคริปต์ `scripts/deploy-sites.mjs` จะ:
     1. ตรวจสอบ **Pre-flight Isolation Guardrail** ยืนยันว่า Worker, D1 UUID, R2 Bucket และ Custom Domain ของทุก env **ไม่ซ้ำกันเลยแม้แต่ตัวเดียว** และทุก env ตั้ง `workers_dev: false` / `preview_urls: false` (หากพบซ้ำหรือ placeholder จะหยุดทันทีก่อนแตะ Cloudflare)
     2. รัน `npm run lint` และ `npm run build` เพียงครั้งเดียว
     3. วนรัน `wrangler d1 migrations apply DB --remote --env chatN` (Additive schema migration เท่านั้น ไม่ลบข้อมูลเดิม และไม่รัน `seed.sql`) ตามด้วย `wrangler deploy --env chatN` ทีละเว็บแบบ **Fail-Fast** (หยุดทันทีหากเว็บใดเกิด error)
5. ฝัง Widget บนเว็บลูกค้า:
   ```html
   <script src="https://chat1.yourdomain.com/widget.js" data-theme="light"></script>
   ```

---

## 5. ชุดป้องกันความปลอดภัย (ฟรี \$0) และการคุมงบใน \$5/เดือน

### 5.1 ปิด `workers.dev`, `preview_urls` และ `r2.dev` Public URL
- ทุก environment ตั้งค่า `"workers_dev": false` และ `"preview_urls": false` เพื่อเข้าถึงผ่าน Custom Domain เท่านั้น
- ใน **Cloudflare Dashboard → R2 → เลือก Bucket → Settings**: ตรวจให้ **R2.dev subdomain = Disabled** เสมอ ไฟล์ทั้งหมดจะถูกเสิร์ฟผ่าน Worker `/uploads/:filename` พร้อมตรวจ Magic Bytes, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, และบังคับ `Content-Disposition: attachment` สำหรับเอกสาร/PDF

### 5.2 Cloudflare Turnstile หน้าล็อกอินแอดมิน (Optional — ฟรี ไม่จำกัดจำนวนแอดมิน)
- ไม่ต้องใช้ Zero Trust Access (จึงไม่ติดลิมิต 50 users และไม่ต้องล็อกอิน 2 รอบ)
- ใน **Cloudflare Dashboard → Turnstile → Add Widget**:
  - เลือกโหมด **Managed** และเพิ่ม Hostname ของหลังบ้านทั้งหมด (`staging.yourdomain.com`, `chat1.yourdomain.com` – `chat6.yourdomain.com`)
  - ใส่ `TURNSTILE_SITE_KEY` และ `TURNSTILE_HOSTNAMES` ในบล็อก `vars` ของแต่ละ env ใน `wrangler.local.jsonc`
  - ตั้ง Secret `TURNSTILE_SECRET_KEY` ผ่าน `wrangler secret put`
  - ระบบจะแสดง Turnstile บนหน้าล็อกอินแอดมินและตรวจสอบ `siteverify` (เช็กทั้ง `success`, `action: "admin_login"`, และ `hostname`) อัตโนมัติ (ใน Local ที่ไม่ได้ตั้งค่าไว้ ระบบจะข้าม Turnstile ให้ทดสอบได้สะดวก)

### 5.3 WAF Rate Limiting (ฟรี 1 Rule ต่อโดเมน)
เข้า **Cloudflare Dashboard → เลือกโดเมน → Security → WAF → Rate limiting rules**:
- รวมเส้นทางสำคัญไว้ใน 1 กฎ:
  - **Expression:**
    `(http.request.method eq "POST" and (http.request.uri.path eq "/api/auth/login" or http.request.uri.path eq "/api/widget/session" or http.request.uri.path eq "/api/uploads"))`
  - **Limit:** สูงสุด `15 requests / 10 seconds` ต่อ IP → **Action:** `Block`

### 5.4 Bot Fight Mode + DDoS Protection + SSL/TLS
- **Security → Bots:** เปิด **Bot Fight Mode** (ฟรี)
- **SSL/TLS → Overview:** ตั้งเป็น **Full (Strict)**
- **SSL/TLS → Edge Certificates:** เปิด **Always Use HTTPS** และ **HTTP Strict Transport Security (HSTS)**
- **DDoS Protection:** เปิดใช้งานอัตโนมัติในแผน Cloudflare ฟรี

### 5.5 R2 Lifecycle Rule (คุมพื้นที่รวมไม่ให้เกินฟรี 10 GB)
1. เข้า **Cloudflare Dashboard → R2 → เลือกแต่ละ Bucket → Settings → Object lifecycle rules**
2. กด **Add rule**:
   - **Rule name:** `expire-old-chat-uploads`
   - **Action:** Delete uploaded objects after **90–180 days** (ตามนโยบายเก็บไฟล์ของแต่ละเว็บ)
3. ช่วยคุมพื้นที่รวมทั้ง 6 เว็บให้อยู่ในโควต้าฟรี **10 GB/เดือน** ของ R2

### 5.6 คุมงบประมาณไม่ให้เกิน \$5/เดือน (Workers Paid + Notifications)
- **Durable Objects WebSocket Hibernation:** `workers/chatHub.ts` ใช้ `ctx.acceptWebSocket()`, `ws.serializeAttachment()`, และ `setWebSocketAutoResponse` สำหรับ `ping`/`pong` จึงไม่กินโควต้า Duration GB-s ตอน idle
- **Static Assets:** ไฟล์ JS/CSS/ฟอนต์ใต้ `/assets/*` เสิร์ฟฟรี 100% ไม่นับเป็น Worker request
- **Cron Cleanup:** รัน `"0 3 * * *"` ล้าง session หมดอายุออกจาก D1 อัตโนมัติทุกวัน
- **Usage & Billing Alerts:** เข้า **Cloudflare Dashboard → Notifications → Add → Billing / Usage Based Billing** ตั้งแจ้งเตือนเมื่อการใช้งาน Workers / D1 / R2 / Durable Objects เข้าใกล้ขีดจำกัดโควต้า (เช่น 75% และ 90%) เพื่อให้คุมค่าใช้จ่ายอยู่ในแพ็กเกจ **\$5/เดือน** เสมอ

### 5.7 ประสิทธิภาพฐานข้อมูลและสื่อ (D1 Read Replication & R2 Tiered Cache)
- **D1 Read Replication:** สำหรับ Production ที่เริ่มมีผู้ใช้งานหลายภูมิภาค เปิดใช้งาน **Read Replication (`auto`)** ที่ **Cloudflare Dashboard → D1 → เลือกฐานข้อมูล → Settings → Read replication** (โค้ดหลังบ้านรองรับผ่าน `getReadDb(c.env.DB)` สำหรับหน้า Analytics, Customer History และ Broadcast History แล้ว)
- **R2 Smart Tiered Cache:** เมื่อผูก Custom Domain ของ R2 (เช่น `media.yourdomain.com`) แนะนำเปิด **Caching → Tiered Cache → Smart Tiered Caching Topology** บน Zone เพื่อให้ไฟล์รูปภาพที่มี `Cache-Control: public, max-age=31536000, immutable` ถูกแคชใกล้ผู้ใช้ทั่วประเทศโดยไม่กิน R2 Class B Operations
