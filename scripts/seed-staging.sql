-- ZZChat Staging Safe Sample Seed Data
-- Safe to run on Staging even after `superadmin` has already logged in or test rooms exist.
-- NEVER run this script on Production (chat1 – chat6).

-- Categories
INSERT OR IGNORE INTO categories (id, name, description, color, sort_order, created_at) VALUES
  ('cat_general', 'สอบถามทั่วไป', 'ข้อมูลบริการ ราคา และคำถามทั่วไป', '#4F46E5', 1, (strftime('%s','now') - 259200) * 1000),
  ('cat_billing', 'ปัญหาการชำระเงิน', 'ใบเสร็จ โอนเงิน ตัดบัตร และขอคืนเงิน', '#D97706', 2, (strftime('%s','now') - 259200) * 1000),
  ('cat_tech', 'แจ้งปัญหาทางเทคนิค', 'บั๊ก ระบบล่ม การตั้งค่าและการเชื่อมต่อ', '#0284C7', 3, (strftime('%s','now') - 259200) * 1000),
  ('cat_order', 'ติดตามคำสั่งซื้อ', 'สถานะจัดส่ง เปลี่ยนที่อยู่ และเคลมสินค้า', '#16A34A', 4, (strftime('%s','now') - 259200) * 1000);

-- Sample Admins (skip superadmin if one already exists on Staging; default password for sample accounts: 123456)
INSERT INTO admins (
  id, username, name, display_name, role, account_role, email, password_hash, status,
  category_ids_json, permissions_json, initials, avatar_color, created_at
)
SELECT
  'adm_pim', 'superadmin', 'พิม', 'แอดมินพิม', 'หัวหน้าทีมซัพพอร์ต', 'superadmin', '',
  'pbkdf2$100000$7a7a636861745f736565645f32303236$9f3e100dadaccbfd26c907cf341be1039b6999ab5c43382e4d248b1572adf367',
  'online',
  '["cat_general","cat_billing","cat_tech","cat_order"]',
  '{"canViewAllCategories":true,"canTransferChat":true,"canManageTags":true,"canManageCanned":true,"canViewCustomers":true,"canExportCustomers":true,"canViewAnalytics":true,"canAccessEmbedDemo":true,"canManageCategories":true}',
  'พ', '#4F46E5', (strftime('%s','now') - 259200) * 1000
WHERE NOT EXISTS (SELECT 1 FROM admins WHERE LOWER(username) = 'superadmin');

INSERT INTO admins (
  id, username, name, display_name, role, account_role, email, password_hash, status,
  category_ids_json, permissions_json, initials, avatar_color, created_at
)
SELECT
  'adm_natt', 'admin', 'ณัฐ', 'แอดมินณัฐ', 'เจ้าหน้าที่ซัพพอร์ต', 'admin', '',
  'pbkdf2$100000$7a7a636861745f736565645f32303236$9f3e100dadaccbfd26c907cf341be1039b6999ab5c43382e4d248b1572adf367',
  'online',
  '["cat_billing","cat_order","cat_general"]',
  '{"canViewAllCategories":false,"canTransferChat":true,"canManageTags":true,"canManageCanned":true,"canViewCustomers":true,"canExportCustomers":false,"canViewAnalytics":true,"canAccessEmbedDemo":false,"canManageCategories":false}',
  'ณ', '#D97706', (strftime('%s','now') - 259200) * 1000
WHERE NOT EXISTS (SELECT 1 FROM admins WHERE LOWER(username) = 'admin');

INSERT INTO admins (
  id, username, name, display_name, role, account_role, email, password_hash, status,
  category_ids_json, permissions_json, initials, avatar_color, created_at
)
SELECT
  'adm_kan', 'kan', 'กานต์', 'แอดมินกานต์', 'วิศวกรซัพพอร์ตเทคนิค', 'admin', '',
  'pbkdf2$100000$7a7a636861745f736565645f32303236$9f3e100dadaccbfd26c907cf341be1039b6999ab5c43382e4d248b1572adf367',
  'online',
  '["cat_tech","cat_general"]',
  '{"canViewAllCategories":false,"canTransferChat":true,"canManageTags":true,"canManageCanned":true,"canViewCustomers":true,"canExportCustomers":false,"canViewAnalytics":false,"canAccessEmbedDemo":true,"canManageCategories":false}',
  'ก', '#0284C7', (strftime('%s','now') - 259200) * 1000
WHERE NOT EXISTS (SELECT 1 FROM admins WHERE LOWER(username) = 'kan');

INSERT INTO admins (
  id, username, name, display_name, role, account_role, email, password_hash, status,
  category_ids_json, permissions_json, initials, avatar_color, created_at
)
SELECT
  'adm_ton', 'ton', 'ต้น', 'แอดมินต้น', 'เจ้าหน้าที่บริการลูกค้า', 'admin', '',
  'pbkdf2$100000$7a7a636861745f736565645f32303236$9f3e100dadaccbfd26c907cf341be1039b6999ab5c43382e4d248b1572adf367',
  'busy',
  '["cat_general","cat_order"]',
  '{"canViewAllCategories":false,"canTransferChat":true,"canManageTags":true,"canManageCanned":true,"canViewCustomers":true,"canExportCustomers":false,"canViewAnalytics":false,"canAccessEmbedDemo":false,"canManageCategories":false}',
  'ต', '#16A34A', (strftime('%s','now') - 259200) * 1000
WHERE NOT EXISTS (SELECT 1 FROM admins WHERE LOWER(username) = 'ton');

-- Ensure existing superadmin has access to all seeded categories
UPDATE admins
SET category_ids_json = '["cat_general","cat_billing","cat_tech","cat_order"]'
WHERE LOWER(username) = 'superadmin';

-- Tags
INSERT OR IGNORE INTO tags (id, name, color, created_at) VALUES
  ('tag_vip', 'VIP', '#7C3AED', strftime('%s','now') * 1000),
  ('tag_pending_pay', 'รอโอนเงิน', '#D97706', strftime('%s','now') * 1000),
  ('tag_followup', 'ติดตามผล', '#0284C7', strftime('%s','now') * 1000),
  ('tag_urgent', 'เคสด่วน', '#DC2626', strftime('%s','now') * 1000),
  ('tag_regular', 'ลูกค้าประจำ', '#16A34A', strftime('%s','now') * 1000);

-- Sample Customers
INSERT OR IGNORE INTO customers (id, first_name, last_name, phone, normalized_phone, normalized_full_name, notes, created_at, last_seen_at) VALUES
  ('cust_somchai', 'สมชาย', 'ใจดี', '081-234-5678', '0812345678', 'สมชาย ใจดี', 'ลูกค้าองค์กร ขอใบกำกับภาษีทุกคำสั่งซื้อ', (strftime('%s','now') - 93600) * 1000, (strftime('%s','now') - 18000) * 1000),
  ('cust_suda', 'สุดา', 'รัตนโชติ', '089-456-1122', '0894561122', 'สุดา รัตนโชติ', 'สมัครแพ็กเกจรายปี รอตรวจยอดโอน', (strftime('%s','now') - 14400) * 1000, (strftime('%s','now') - 120) * 1000),
  ('cust_wichai', 'วิชัย', 'เจริญกิจ', '092-789-3344', '0927893344', 'วิชัย เจริญกิจ', 'ใช้งานบน WordPress โทนสี Dark', (strftime('%s','now') - 64800) * 1000, (strftime('%s','now') - 720) * 1000),
  ('cust_nipa', 'นิภา', 'สุวรรณภูมิ', '086-555-9080', '0865559080', 'นิภา สุวรรณภูมิ', 'ที่อยู่จัดส่งหลัก กทม.', (strftime('%s','now') - 129600) * 1000, (strftime('%s','now') - 50400) * 1000);

INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at) VALUES
  ('cust_somchai', 'tag_vip', strftime('%s','now') * 1000),
  ('cust_somchai', 'tag_regular', strftime('%s','now') * 1000),
  ('cust_suda', 'tag_pending_pay', strftime('%s','now') * 1000),
  ('cust_wichai', 'tag_followup', strftime('%s','now') * 1000);

-- Sample Rooms (remap superadmin rooms cleanly to existing superadmin id)
INSERT OR IGNORE INTO rooms (id, customer_id, category_id, assigned_admin_id, status, created_at, accepted_at, resolved_at, last_message_at, last_message_preview, unread_by_admin) VALUES
  ('room_somchai_1', 'cust_somchai', 'cat_billing', 'adm_natt', 'resolved', (strftime('%s','now') - 90000) * 1000, (strftime('%s','now') - 89962) * 1000, (strftime('%s','now') - 86400) * 1000, (strftime('%s','now') - 86400) * 1000, 'ขอบคุณมากครับ ได้รับใบกำกับภาษีเรียบร้อยแล้วครับ', 0),
  ('room_suda_live', 'cust_suda', 'cat_billing', NULL, 'queued', (strftime('%s','now') - 120) * 1000, NULL, NULL, (strftime('%s','now') - 112) * 1000, 'โอนเงินชำระแพ็กเกจรายปีไปแล้วแต่สถานะยังไม่ปรับเป็น Pro ค่ะ', 1),
  ('room_wichai_old', 'cust_wichai', 'cat_general', (SELECT id FROM admins WHERE LOWER(username) = 'superadmin' LIMIT 1), 'resolved', (strftime('%s','now') - 64800) * 1000, (strftime('%s','now') - 64755) * 1000, (strftime('%s','now') - 61200) * 1000, (strftime('%s','now') - 61200) * 1000, 'เข้าใจขั้นตอนแล้วครับ เดี๋ยวลองนำไปติดตั้งดูครับ', 0),
  ('room_wichai_active', 'cust_wichai', 'cat_tech', (SELECT id FROM admins WHERE LOWER(username) = 'superadmin' LIMIT 1), 'active', (strftime('%s','now') - 900) * 1000, (strftime('%s','now') - 840) * 1000, NULL, (strftime('%s','now') - 180) * 1000, 'ติดตั้งสคริปต์แล้วครับ อยากให้ตั้งค่าเริ่มต้นเป็นโหมดมืดต้องเพิ่ม attribute อะไรครับ', 1),
  ('room_nipa_1', 'cust_nipa', 'cat_order', 'adm_ton', 'resolved', (strftime('%s','now') - 54000) * 1000, (strftime('%s','now') - 53948) * 1000, (strftime('%s','now') - 50400) * 1000, (strftime('%s','now') - 50400) * 1000, 'ได้รับเลขพัสดุแล้วค่ะ ขอบคุณมากค่ะ', 0);

-- Sample Messages
INSERT OR IGNORE INTO messages (id, room_id, customer_id, sender_type, sender_id, sender_name, content, image_url, created_at) VALUES
  ('msg_s1', 'room_somchai_1', 'cust_somchai', 'customer', 'cust_somchai', 'สมชาย ใจดี', 'สวัสดีครับ ขอใบกำกับภาษีสำหรับคำสั่งซื้อ #ED-9402 หน่อยครับ', NULL, (strftime('%s','now') - 89995) * 1000),
  ('msg_s2', 'room_somchai_1', 'cust_somchai', 'system', NULL, 'ระบบ', 'แอดมินณัฐ เข้าร่วมการสนทนาแล้ว', NULL, (strftime('%s','now') - 89962) * 1000),
  ('msg_s3', 'room_somchai_1', 'cust_somchai', 'admin', 'adm_natt', 'แอดมินณัฐ', 'สวัสดีครับคุณสมชาย ตรวจสอบออเดอร์ #ED-9402 เรียบร้อยแล้วครับ ส่งไฟล์ใบกำกับภาษีเข้าอีเมลให้เรียบร้อยแล้วนะครับ', NULL, (strftime('%s','now') - 88200) * 1000),
  ('msg_s4', 'room_somchai_1', 'cust_somchai', 'customer', 'cust_somchai', 'สมชาย ใจดี', 'ขอบคุณมากครับ ได้รับใบกำกับภาษีเรียบร้อยแล้วครับ', NULL, (strftime('%s','now') - 86400) * 1000),
  ('msg_su1', 'room_suda_live', 'cust_suda', 'customer', 'cust_suda', 'สุดา รัตนโชติ', 'สวัสดีค่ะ โอนเงินชำระแพ็กเกจรายปีไปแล้วเมื่อ 10 นาทีก่อน แต่สถานะยังไม่ปรับเป็น Pro ค่ะ ช่วยตรวจสอบให้หน่อยนะคะ', NULL, (strftime('%s','now') - 112) * 1000),
  ('msg_w0', 'room_wichai_old', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'สอบถามครับ ตัว Widget แชทสามารถนำไปแปะบนเว็บ WordPress ได้ไหมครับ', NULL, (strftime('%s','now') - 64796) * 1000),
  ('msg_w0b', 'room_wichai_old', 'cust_wichai', 'admin', (SELECT id FROM admins WHERE LOWER(username) = 'superadmin' LIMIT 1), 'แอดมินหลัก', 'ได้เลยครับ นำสคริปต์ <script> ไปวางก่อนปิดแท็ก </body> ได้ทันที สไตล์แยกด้วย Shadow DOM ไม่ตีกับธีม WordPress ครับ', NULL, (strftime('%s','now') - 63000) * 1000),
  ('msg_w0c', 'room_wichai_old', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'เข้าใจขั้นตอนแล้วครับ เดี๋ยวลองนำไปติดตั้งดูครับ', NULL, (strftime('%s','now') - 61200) * 1000),
  ('msg_w1', 'room_wichai_active', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'ติดตั้งสคริปต์แล้วครับ อยากให้ตั้งค่าเริ่มต้นเป็นโหมดมืดต้องเพิ่ม attribute อะไรครับ', NULL, (strftime('%s','now') - 900) * 1000),
  ('msg_w2', 'room_wichai_active', 'cust_wichai', 'system', NULL, 'ระบบ', 'แอดมินหลัก เข้าร่วมการสนทนาแล้ว', NULL, (strftime('%s','now') - 840) * 1000),
  ('msg_w3', 'room_wichai_active', 'cust_wichai', 'admin', (SELECT id FROM admins WHERE LOWER(username) = 'superadmin' LIMIT 1), 'แอดมินหลัก', 'ยินดีต้อนรับกลับครับคุณวิชัย สามารถเพิ่ม data-theme="dark" ในแท็ก script ได้เลยครับ หรือถ้าอยากให้ทีมเทคนิคช่วยเช็กเพิ่ม เดี๋ยวโอนแชตให้แอดมินกานต์ช่วยตรวจได้นะครับ', NULL, (strftime('%s','now') - 720) * 1000),
  ('msg_w4', 'room_wichai_active', 'cust_wichai', 'customer', 'cust_wichai', 'วิชัย เจริญกิจ', 'ขอบคุณครับ ลองใส่แล้วขึ้นธีมมืดสวยมากครับ ช่วยโอนแชตให้ทีมเทคนิคเช็กเรื่อง CSP header นิดนึงได้ไหมครับ', NULL, (strftime('%s','now') - 180) * 1000),
  ('msg_n1', 'room_nipa_1', 'cust_nipa', 'customer', 'cust_nipa', 'นิภา สุวรรณภูมิ', 'ขอเช็กเลขพัสดุของออเดอร์เมื่อวานหน่อยค่ะ', NULL, (strftime('%s','now') - 53994) * 1000),
  ('msg_n2', 'room_nipa_1', 'cust_nipa', 'admin', 'adm_ton', 'แอดมินต้น', 'เลขพัสดุของคุณนิภาคือ TH2026881920 ครับ ตอนนี้กำลังนำจ่ายโดยขนส่งครับ', NULL, (strftime('%s','now') - 52200) * 1000),
  ('msg_n3', 'room_nipa_1', 'cust_nipa', 'customer', 'cust_nipa', 'นิภา สุวรรณภูมิ', 'ได้รับเลขพัสดุแล้วค่ะ ขอบคุณมากค่ะ', NULL, (strftime('%s','now') - 50400) * 1000);

-- Canned Responses
INSERT OR IGNORE INTO canned_responses (id, shortcut, title, content, category_id, image_url, created_at) VALUES
  ('can_hello', '/hello', 'ทักทายลูกค้า', 'สวัสดีครับ/ค่ะ ยินดีให้บริการครับ ไม่ทราบว่ามีเรื่องใดให้ทีมงานช่วยดูแลเพิ่มเติมไหมครับ', NULL, NULL, (strftime('%s','now') - 252000) * 1000),
  ('can_slip', '/slip', 'ขอสลิปการโอนเงิน', 'รบกวนส่งภาพสลิปการโอนเงินหรือหมายเลขคำสั่งซื้อเข้ามาในแชทนี้ได้เลยนะครับ เดี๋ยวเจ้าหน้าที่ตรวจสอบยอดให้ทันทีครับ', 'cat_billing', NULL, (strftime('%s','now') - 252000) * 1000),
  ('can_check', '/check', 'กำลังตรวจสอบข้อมูล', 'ได้รับข้อมูลเรียบร้อยแล้วครับ ขอเวลาตรวจสอบในระบบสักครู่ (ประมาณ 1-2 นาที) แล้วจะรีบแจ้งผลทันทีนะครับ', NULL, NULL, (strftime('%s','now') - 252000) * 1000),
  ('can_transfer', '/transfer', 'แจ้งโอนแชตให้เจ้าหน้าที่เฉพาะทาง', 'เพื่อความรวดเร็วและแม่นยำ ขออนุญาตโอนแชตนี้ให้เจ้าหน้าที่เฉพาะทางดูแลต่อนะครับ ประวัติแชททั้งหมดจะถูกส่งต่อไปด้วยโดยไม่ต้องเล่าซ้ำครับ', NULL, NULL, (strftime('%s','now') - 252000) * 1000),
  ('can_track', '/track', 'แจ้งอัปเดตพัสดุ', 'ตรวจสอบสถานะพัสดุล่าสุดเรียบร้อยแล้วครับ สินค้าอยู่ระหว่างนำจ่ายโดยขนส่ง และจะได้รับภายในวันนี้ครับ', 'cat_order', NULL, (strftime('%s','now') - 252000) * 1000),
  ('can_close', '/close', 'ขอบคุณและปิดการสนทนา', 'ขอบคุณที่ติดต่อเข้ามานะครับ หากมีข้อสงสัยเพิ่มเติมสามารถทักแชทกลับมาได้ตลอดเวลาเลยครับ ประวัติการคุยจะยังอยู่ครบถ้วนครับ', NULL, NULL, (strftime('%s','now') - 252000) * 1000);

-- Default FAQs
INSERT OR IGNORE INTO faqs (id, question, answer, images_json, is_active, sort_order, created_at, updated_at) VALUES
  ('faq_hours', 'เวลาทำการและช่องทางติดต่อเจ้าหน้าที่', 'ทีมงานพร้อมให้บริการและตอบแชททุกวัน เวลา 09:00 – 22:00 น.' || char(10) || 'หากติดต่อนอกเวลาทำการ สามารถทิ้งข้อความไว้ได้เลย เจ้าหน้าที่จะรีบติดต่อกลับในเช้าวันถัดไปครับ', '[]', 1, 0, (strftime('%s','now') - 3) * 1000, (strftime('%s','now') - 3) * 1000),
  ('faq_payment', 'วิธีชำระเงินและแจ้งโอนเงิน', 'สามารถชำระเงินผ่านการโอนเข้าบัญชีธนาคาร หรือสแกน PromptPay ได้ทันที' || char(10) || 'หลังจากโอนเรียบร้อยแล้ว รบกวนส่งภาพสลิปพร้อมชื่อ-เบอร์โทรเข้ามาในช่องแชทนี้ เพื่อให้เจ้าหน้าที่ยืนยันยอดภายใน 5 นาทีครับ', '[]', 1, 1, (strftime('%s','now') - 2) * 1000, (strftime('%s','now') - 2) * 1000),
  ('faq_shipping', 'ระยะเวลาจัดส่งและวิธีเช็กเลขพัสดุ', 'ตัดรอบจัดส่งสินค้าเวลา 14:00 น. ของทุกวัน' || char(10) || '• กรุงเทพฯ และปริมณฑล ได้รับภายใน 1–2 วันทำการ' || char(10) || '• ต่างจังหวัด ได้รับภายใน 2–3 วันทำการ' || char(10) || 'สามารถพิมพ์หมายเลขคำสั่งซื้อในแชทนี้เพื่อให้เจ้าหน้าที่เช็กสถานะล่าสุดได้ทันทีครับ', '[]', 1, 2, (strftime('%s','now') - 1) * 1000, (strftime('%s','now') - 1) * 1000);

INSERT OR REPLACE INTO app_meta (key, value) VALUES ('faqs_seeded', '1');
