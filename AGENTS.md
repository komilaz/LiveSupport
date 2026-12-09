# Agent Instructions (ZZChat — Cloudflare Operations Policy)

เอกสารนี้กำหนดกฎข้อบังคับสำหรับ AI Agent ทุกตัวที่ทำงานในโปรเจกต์นี้ โดยเฉพาะการดำเนินการใดๆ ที่เกี่ยวข้องกับ **Cloudflare**

---

## 1. กฎเหล็กสำหรับการใช้งาน Cloudflare (บังคับทุกครั้งสำหรับงานสร้าง/แก้ไข/ลบ/Deploy)

### 1.1 การอ่านหรือดูข้อมูลบน Cloudflare (Read-only — ทำได้เลย ไม่ต้องขออนุมัติ)

หากเป็นการ **อ่านหรือดูข้อมูลเท่านั้น** (ไม่สร้าง ไม่แก้ไข ไม่ลบ และไม่เปลี่ยนแปลงสถานะทรัพยากรใดๆ บน Cloudflare) Agent **สามารถดำเนินการได้ทันทีโดยไม่ต้องขออนุมัติก่อน** เช่น:
- ตรวจสอบบัญชีและสิทธิ์ (`wrangler whoami`)
- ดูรายชื่อหรือรายละเอียดทรัพยากร (`list`, `info`, `status`, `migrations list`, ตรวจสอบ Logs)
- เรียก Cloudflare REST API แบบ `GET` เท่านั้น (เช่น ดูสถานะ Zone/Domain, Nameservers, DNS records, Workers, D1, R2, Routes)
- **ข้อยกเว้นความปลอดภัย:** แม้เป็นงาน Read-only ห้ามดึง/แสดงค่า Secret, Token, หรือรหัสผ่านจริงออกมาในแชทหรือ Log

### 1.2 การกระทำที่เปลี่ยนแปลงทรัพยากรบน Cloudflare (Write / Mutating — ห้ามทำโดยไม่ได้รับอนุมัติโดยเด็ดขาด)

**ห้ามดำเนินการใดๆ ที่สร้าง แก้ไข ลบ หรือ Deploy บน Cloudflare โดยไม่ได้รับการอนุมัติจากผู้ใช้ก่อนโดยเด็ดขาด**

ครอบคลุมทุกคำสั่งหรือ API (`POST`, `PUT`, `PATCH`, `DELETE`, `wrangler`, `cf`) ที่ก่อให้เกิดการเปลี่ยนแปลงต่อทรัพยากรจริงบน Cloudflare (Remote) เช่น:
- **Deploy / Rollback:** `wrangler deploy`, `npm run deploy:*`, `wrangler rollback`, `wrangler versions deploy`
- **สร้างทรัพยากร (Create):** สร้าง Worker, D1 Database, R2 Bucket, DNS Record, Custom Domain, Route, WAF/Rate Limit Rule, Cloudflare Access App
- **แก้ไข / อัปเดต (Update):** แก้ไข Route/Domain/DNS/Settings/Lifecycle Rule, รัน D1 Migration (`--remote`), รันคำสั่ง SQL ที่แก้ไขข้อมูลบน D1 (`--remote`), อัปโหลด/เขียนทับไฟล์ใน R2 (`--remote`), ตั้งค่า/เปลี่ยน Secret (`wrangler secret put`)
- **ลบทรัพยากร (Delete):** ลบ Worker, D1, R2, ไฟล์, Secret, DNS, Route หรือ Rule ใดๆ

ก่อนทำรายการข้างต้น **ต้องปฏิบัติดังนี้ทุกครั้ง**:

1. **ต้องแจ้งชื่อทรัพยากรที่จะกระทำทุกครั้งอย่างชัดเจน** ก่อนรันคำสั่งหรือยิง API โดยระบุรายละเอียดต่อไปนี้ให้ครบถ้วน:
   - **การกระทำ (Action):** จะทำอะไร (เช่น Deploy Worker, สร้าง D1 Database, รัน D1 Migration `--remote`, สร้าง R2 Bucket, ตั้งค่า Secret, แก้ไข Route/DNS ฯลฯ)
   - **ประเภทและชื่อทรัพยากร Cloudflare (Resource Type & Name):**
     - Worker Name (เช่น `zzchat-chat1`) และ Environment (`--env` ถ้ามี)
     - D1 Database Name (เช่น `zzchat-chat1-db` — ดู UUID จริงจาก `wrangler.local.jsonc` และห้ามนำ UUID จริงลงไฟล์ที่ Commit เข้า Git)
     - R2 Bucket Name (เช่น `zzchat-chat1-uploads`)
     - Cloudflare Queue Name (เช่น `zzchat-chat1-line-queue`) *(ถ้าเกี่ยวข้อง)*
     - Durable Object Binding / Class Name (เช่น `CHAT_HUB` / `ChatHub`)
     - Turnstile Widget Name (เช่น `zzchat-chat1-login`) *(ถ้าเกี่ยวข้อง)*
     - Secret Key Name (เช่น `SUPERADMIN_USERNAME`, `WIDGET_SIGNING_SECRET`, `LINE_ENCRYPTION_KEY`, `TURNSTILE_SECRET_KEY` — **ห้ามแสดงค่าของ Secret**)
     - Custom Domain / Route / Zone / Access / WAF Rule (เช่น `chat1.zzchat.xyz`, `demo1.zzchat.xyz`, `media-chat1.zzchat.xyz`) *(ถ้าเกี่ยวข้อง)*
   - **คำสั่งจริงที่จะรัน (Command / API Endpoint):** แสดงคำสั่งหรือปลายทางให้ผู้ใช้ตรวจสอบก่อน
   - **ผลกระทบ (Impact):** ระบุผลกระทบต่อระบบ Production หรือข้อมูล (เช่น อัปเดตโค้ดขึ้น Production, เปลี่ยนแปลง Schema ของฐานข้อมูลจริง, ลบทรัพยากร)
2. **ต้องขอยืนยันอนุมัติจากผู้ใช้ทุกครั้ง** และ **หยุดรอคำตอบยืนยันอย่างชัดเจน** (เช่น "อนุมัติ", "ยืนยัน", "ทำได้เลย") ก่อนลงมือทำ
3. **อนุมัติ 1 ครั้ง ใช้ได้เฉพาะรายการที่แจ้งเท่านั้น:** ห้ามถือว่าคำอนุมัติก่อนหน้าครอบคลุมคำสั่ง Cloudflare ถัดไป หากต้องทำหลายขั้นตอนบน Cloudflare ให้แจ้งรายชื่อทรัพยากรทั้งหมดและขออนุมัติใหม่ทุกครั้งก่อนทำขั้นตอนถัดไป
4. **ตรวจสอบ `wrangler.local.jsonc` (และ `wrangler.jsonc`) ทุกครั้งก่อนขออนุมัติ:** โปรเจกต์นี้รองรับหลายเว็บ (`staging` และ `chat1` – `chat6`) จึงต้องตรวจชื่อ Worker, D1, R2, Queue, Turnstile, Domains และ `--env` จาก `wrangler.local.jsonc` ให้ตรงกับเป้าหมายที่ผู้ใช้ต้องการเสมอ เพื่อป้องกันการกระทำผิดเว็บ/ผิดทรัพยากร

### 1.3 กฎการเลือกเป้าหมาย Production (`chat1` – `chat6`) และการยืนยันทรัพยากรปลายทางซ้ำ (Mandatory Target Selection & Double Confirmation)

หลังจากมีการปรับปรุงแก้ไขระบบและทดสอบบน **Staging (`zzchat-staging`)** เรียบร้อยพร้อมขึ้น **Production** หรือเมื่อมีการปรับแก้ทรัพยากรเฉพาะจุดบน Production Agent **ต้องปฏิบัติตามขั้นตอน 2 จังหวะต่อไปนี้ทุกครั้ง**:

1. **จังหวะที่ 1 — ถามขอบเขตเป้าหมาย Production ก่อนเสมอ:**
   - เมื่อ Staging ทดสอบพร้อมแล้ว **ห้ามเดาขอบเขตเองว่าจะขึ้นกี่ระบบ** Agent ต้องแจ้งสรุปงานที่พร้อมปล่อยและถามผู้ใช้ให้ชัดเจนก่อนว่าต้องการนำขึ้น:
     - **ทั้ง 6 ระบบพร้อมกัน** (`chat1` – `chat6`) หรือ
     - **เฉพาะบางระบบ** โดยให้ผู้ใช้ระบุเป็นรหัส **`chatN`** (เช่น `chat2` หรือ `chat1,chat4`)
   - กติกาการตีความคำสั่งจากผู้ใช้:
     - หากผู้ใช้ระบุเป็น **`chatN`** (เช่น *"ปรับปรุง Queue ของ `chat2`"*, *"ขึ้นเฉพาะ `chat3`"*) → ให้ดำเนินการ **เฉพาะทรัพยากรของระบบนั้นเท่านั้น** (เช่นใช้ `node scripts/deploy-sites.mjs --sites chat2` หรือ `--env chat2`) **ห้ามแตะต้องระบบอื่นโดยเด็ดขาด**
     - หากผู้ใช้ระบุว่า **"ทุกระบบ" / "ทั้ง 6 ระบบ" / "ทั้งหมด"** → ให้หมายถึงครบทั้ง 6 ระบบ (`chat1`, `chat2`, `chat3`, `chat4`, `chat5`, `chat6`) เช่นใช้ `npm run release:prod`
2. **จังหวะที่ 2 — ทวนและยืนยันชื่อทรัพยากรปลายทางจริงซ้ำอีกครั้งก่อนลงมือทำ:**
   - เมื่อผู้ใช้แจ้งเป้าหมายแล้ว (ไม่ว่าจะเป็น `chatN` ระบบเดียว หลายระบบ หรือทั้ง 6 ระบบ) Agent **ต้องตรวจสอบชื่อทรัพยากรปลายทางจริงจาก `wrangler.local.jsonc`** แล้วส่งข้อความขออนุมัติตาม Approval Template (ข้อ 1.2) โดยระบุชื่อทรัพยากรจริงให้ครบถ้วนเพื่อให้ผู้ใช้ตรวจสอบความถูกต้องอีกครั้งก่อนรันจริงเสมอ
   - **ตัวอย่าง:** หากผู้ใช้สั่ง *"ปรับปรุง Queue ของ chat2"* → Agent ต้องทวนชื่อทรัพยากรปลายทางให้ชัดเจนก่อน เช่น:
     - **Target Site:** `chat2` (`--env chat2`)
     - **Queue:** `zzchat-chat2-line-queue`
     - **Worker:** `zzchat-chat2` (`chat2.zzchat.xyz`, `demo2.zzchat.xyz`)
     - พร้อมแสดงคำสั่งจริงและผลกระทบ แล้ว **รอผู้ใช้ยืนยันอนุมัติอีกครั้ง** ก่อนลงมือทำ

### รูปแบบข้อความขออนุมัติ (Approval Template)

ก่อนดำเนินการใดๆ บน Cloudflare ให้ Agent แสดงสรุปในรูปแบบนี้แล้วรอผู้ใช้ยืนยัน:

```markdown
### ขอยืนยันการดำเนินการบน Cloudflare

- **การกระทำ (Action):** <ระบุสิ่งที่กำลังจะทำ>
- **ขอบเขตเป้าหมาย (Target Scope):** `<staging / chatN (ระบุเว็บ) / ทั้ง 6 ระบบ (chat1 – chat6)>`
- **ทรัพยากรเป้าหมาย (Target Resources):**
  - **Worker:** `<worker-name>` (env: `<ชื่อ env>`)
  - **D1 Database:** `<database-name>` *(ถ้าเกี่ยวข้อง)*
  - **R2 Bucket:** `<bucket-name>` *(ถ้าเกี่ยวข้อง)*
  - **Queue:** `<queue-name>` *(ถ้าเกี่ยวข้อง)*
  - **อื่นๆ (Secrets / Custom Domain / Turnstile / DNS / DO):** `<ชื่อทรัพยากร>` *(ถ้าเกี่ยวข้อง)*
- **คำสั่งที่จะรัน:** `<command>`
- **ผลกระทบ:** <อธิบายสั้นๆ ว่ากระทบอะไรบ้าง และยืนยันว่าไม่กระทบระบบอื่นนอกขอบเขต>

กรุณายืนยันอนุมัติเพื่อให้ดำเนินการต่อครับ
```

---

## 2. การใช้งาน Cloudflare Credentials (`.env.local`)

ข้อมูลยืนยันตัวตนสำหรับเชื่อมต่อ Cloudflare ของโปรเจกต์นี้ถูกเก็บไว้ในไฟล์ **`.env.local`** ที่ Root ของโปรเจกต์ โดยมีตัวแปรดังนี้:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`

### แนวทางปฏิบัติและข้อห้ามด้านความปลอดภัย

1. **โหลดค่าจาก `.env.local` เข้าสู่ Environment ของ Session ก่อนรันคำสั่ง `wrangler` / `cf` / API** (สำหรับงาน Write/Mutating ต้องได้รับอนุมัติจากผู้ใช้ก่อนเท่านั้น ส่วนงาน Read-only สามารถรันได้ทันที) โดยไม่ให้แสดงค่าออกหน้าจอ เช่นใน PowerShell:
   ```powershell
   Get-Content .env.local | ForEach-Object {
     if ($_ -match '^\s*([^#][^=]+)=(.*)$') {
       [System.Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim().Trim('"').Trim("'"), 'Process')
     }
   }
   ```
2. **ห้ามแสดงค่า Token หรือ Account Secret ออกมาในแชท, Log, หรือ Terminal Output** (ห้าม `cat .env.local`, `echo $env:CLOUDFLARE_API_TOKEN` หรือพิมพ์ค่าจริงลงในไฟล์ใดๆ)
3. **ห้าม Commit `.env.local`** หรือใส่ค่า `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` ลงใน `wrangler.jsonc`, ซอร์สโค้ด, หรือเอกสาร
4. **ใช้ข้อมูลจาก `.env.local` เป็นหลัก** ไม่จำเป็นต้องรัน `wrangler login` ซ้ำหาก Token ใน `.env.local` ใช้งานได้

---

## 3. ขอบเขตงาน Local vs Read-only vs Write/Mutating บน Cloudflare

- **งาน Local (ไม่ต้องขออนุมัติ):** การแก้ไขโค้ด, รัน `npm run build`, `npm run lint`, `npm run cf:types`, `npm run dev:cf`, `npm run db:migrate:local`, `npm run db:seed:local` (คำสั่งที่มี `--local` เท่านั้น)
- **งานดู/อ่านข้อมูลบน Cloudflare แบบ Read-only (ไม่ต้องขออนุมัติ — ทำได้เลย):** เช่น `wrangler whoami`, คำสั่ง `list` / `info` / `status`, หรือ Cloudflare REST API แบบ `GET` เท่านั้น (ต้องไม่แสดงค่า Token/Secret)
- **งานสร้าง/แก้ไข/ลบ/Deploy บน Cloudflare Remote (ต้องแจ้งชื่อทรัพยากรและขออนุมัติทุกครั้ง):** ทุกคำสั่งหรือ API ที่เปลี่ยนแปลงทรัพยากรจริง เช่น `wrangler deploy`, `npm run deploy:*`, `wrangler d1 migrations apply ... --remote`, `wrangler d1 create/delete`, `wrangler d1 execute ... --remote` (ที่มีการเขียน/แก้ไขข้อมูล), `wrangler r2 ...` (สร้าง/ลบ/อัปโหลด), `wrangler secret put/delete`, `wrangler delete`, `wrangler rollback`, `cf ...` ที่แก้ไขทรัพยากร, หรือ Cloudflare REST API แบบ `POST` / `PUT` / `PATCH` / `DELETE`
- **ข้อควรระวังเฉพาะโปรเจกต์:**
  - ห้ามรัน `scripts/seed.sql` หรือ `scripts/seed-staging.sql` กับฐานข้อมูล D1 Production (`chat1` – `chat6`, `--remote`) เด็ดขาด (`seed.sql` ใช้สำหรับ Local และ `seed-staging.sql` ใช้สำหรับ Staging เท่านั้น)
  - คงค่า `"workers_dev": false` และ `"preview_urls": false` และห้ามเปิด Public `r2.dev` URL โดยไม่ได้รับอนุญาต
  - เก็บ D1 `database_id` จริงและ Custom Domain จริงไว้ใน `wrangler.local.jsonc` (อยู่ใน `.gitignore`) เท่านั้น ห้ามใส่ลงใน `wrangler.jsonc`, `wrangler.example.jsonc`, หรือเอกสารที่ Commit เข้า Git

---

## 4. กฎการเขียน Handoff ทุกครั้งที่จบงาน (Mandatory Handoff Policy)

เพื่อให้ Agent ตัวถัดไปหรือการเปิดแชทใหม่สามารถรับช่วงต่องานได้ทันทีโดยไม่ตกหล่นบริบท **ทุกครั้งที่ทำงานสำคัญเสร็จสิ้น** (เช่น จบการเพิ่มฟีเจอร์, แก้ไขบั๊ก, เปลี่ยนแปลง Schema/Migration, หรือ Deploy ขึ้น Staging/Production) Agent **ต้องอัปเดตไฟล์ `HANDOFF.md`** ที่ Root ของโปรเจกต์ก่อนจบงานเสมอ

### แนวทางปฏิบัติและโครงสร้างของ `HANDOFF.md`

1. **อ่าน `HANDOFF.md` เป็นอันดับแรกเมื่อเริ่มเซสชันใหม่** เพื่อรับทราบสถานะล่าสุด ข้อตกลงของผู้ใช้ และงานที่ค้างอยู่
2. **อัปเดต `HANDOFF.md` ทุกครั้งหลังจบงาน** โดยจัดโครงสร้างให้ครอบคลุมครบทั้ง 6 หัวข้อต่อไปนี้:
   - **สถานะล่าสุด (Current Snapshot):** วันที่/เวลา และภาพรวมว่าสภาพแวดล้อมใดเปิดใช้งานอยู่บ้าง (`local`, `staging`, `chat1` – `chat6`)
   - **งานที่ทำเสร็จแล้วในรอบล่าสุด (Completed in Latest Round):** รายการฟีเจอร์/การแก้ไข, Migration ล่าสุด, และไฟล์สำคัญที่เปลี่ยนแปลง
   - **สถานะทรัพยากร Cloudflare (Cloudflare Resources Overview):** ชื่อ Worker, D1, R2, Custom Domains, Turnstile, Secrets (ระบุเฉพาะ **ชื่อคีย์/ชื่อทรัพยากร** เท่านั้น)
   - **ข้อตกลงและนโยบายของผู้ใช้ (User Decisions & Conventions):** เช่น ชุดป้องกันที่เลือกใช้, กฎการตั้งรหัสผ่านเริ่มต้น, โดเมน, และโครงสร้างที่ตกลงไว้
   - **งานถัดไปที่รอทำ (Next Steps / Pending):** รายการงานที่ยังไม่เริ่มหรือรอการทดสอบ/อนุมัติจากผู้ใช้
   - **ประวัติรอบงาน (Handoff Log):** บันทึกสรุปสั้นๆ เรียงจากรอบล่าสุดไว้ด้านบน
3. **ข้อห้ามด้านความปลอดภัยใน `HANDOFF.md`:**
   - **ห้าม** เขียน `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, ค่า Secret จริง, รหัสผ่านจริง, หรือ `database_id` จริง (UUID ของ D1) ลงใน `HANDOFF.md` เด็ดขาด (ดู UUID จริงจาก `wrangler.local.jsonc` ซึ่งเป็นไฟล์ git-ignored แทน)

---

## 5. กฎการถามยืนยันก่อน Git Commit & Push (Mandatory Git Prompt Policy)

1. **ต้องถามผู้ใช้ทุกครั้งหลังจบงานสำคัญหรือ Deploy:** หลังจากมีการปรับปรุง/แก้ไขโค้ดเสร็จสิ้น หรือหลัง Deploy ขึ้น **Staging** หรือ **Production** แล้ว Agent **ต้องถามผู้ใช้ทุกครั้ง** ว่าต้องการให้ทำการ `git commit` และ `git push` ขึ้น GitHub ด้วยหรือไม่ โดยปล่อยให้ผู้ใช้เป็นผู้ตัดสินใจเองเสมอ
2. **ห้าม `git commit` หรือ `git push` โดยอัตโนมัติโดยไม่ได้รับคำสั่งจากผู้ใช้**
3. **ตรวจความปลอดภัยก่อน Commit ทุกครั้ง:** เมื่อผู้ใช้สั่งให้ Commit/Push ต้องตรวจ `git status` และสแกนไฟล์ที่จะ Commit ทุกครั้ง เพื่อยืนยันว่าไม่มี `.env.local`, `wrangler.local.jsonc`, Token, Secret, รหัสผ่านจริง หรือ D1 `database_id` จริงหลุดเข้า Git เด็ดขาด
