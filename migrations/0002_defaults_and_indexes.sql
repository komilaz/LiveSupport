-- ZZChat D1 Migration 0002: Production Default Seed + Composite Indexes
-- Ensures fresh production D1 deployments have a valid default category & site_settings
-- so customer widget sessions never fail with FOREIGN KEY constraint failed,
-- and adds composite indexes to eliminate full-table scans on D1.

-- 1. Minimal Production Defaults (idempotent)
INSERT OR IGNORE INTO categories (id, name, description, color, sort_order, created_at)
VALUES (
  'cat_general',
  'สอบถามทั่วไป',
  'ข้อมูลบริการ ราคา และคำถามทั่วไป',
  '#4F46E5',
  1,
  strftime('%s', 'now') * 1000
);

INSERT OR IGNORE INTO site_settings (
  id, site_name, logo_url, primary_color, secondary_color,
  welcome_enabled, welcome_message, welcome_image_url, welcome_images_json,
  business_hours_json, sla_warning_minutes, sla_breach_minutes, auto_assign_enabled, updated_at
) VALUES (
  'default',
  'ZZChat',
  NULL,
  '#4F46E5',
  '#4F46E5',
  1,
  'สวัสดีครับ ยินดีต้อนรับสู่ทีมซัพพอร์ต สามารถพิมพ์คำถามหรือส่งรูปภาพเข้ามาได้เลยครับ เจ้าหน้าที่จะรีบดูแลให้ทันที',
  NULL,
  '[]',
  '{"enabled":false,"timezoneOffsetMinutes":420,"offlineMessage":"ขณะนี้อยู่นอกเวลาทำการของทีมซัพพอร์ตครับ คุณสามารถฝากข้อความหรือเบอร์ติดต่อกลับไว้ในแชตนี้ได้เลย เจ้าหน้าที่จะรีบติดต่อกลับทันทีเมื่อเปิดทำการครับ","schedule":[{"day":0,"enabled":false,"start":"09:00","end":"18:00"},{"day":1,"enabled":true,"start":"09:00","end":"18:00"},{"day":2,"enabled":true,"start":"09:00","end":"18:00"},{"day":3,"enabled":true,"start":"09:00","end":"18:00"},{"day":4,"enabled":true,"start":"09:00","end":"18:00"},{"day":5,"enabled":true,"start":"09:00","end":"18:00"},{"day":6,"enabled":true,"start":"10:00","end":"16:00"}]}',
  2,
  5,
  0,
  strftime('%s', 'now') * 1000
);

-- 2. Composite & Lookup Indexes for Cloudflare D1 Scale
CREATE INDEX IF NOT EXISTS idx_rooms_category ON rooms(category_id);
CREATE INDEX IF NOT EXISTS idx_rooms_assigned_status ON rooms(assigned_admin_id, status);
CREATE INDEX IF NOT EXISTS idx_rooms_status_last_msg ON rooms(status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_rooms_customer_status_created ON rooms(customer_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_last_seen ON customers(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_tags_tag ON customer_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_room_pins_room ON room_pins(room_id);
CREATE INDEX IF NOT EXISTS idx_room_mutes_room ON room_mutes(room_id);
