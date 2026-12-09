-- ZZChat D1 Migration 0005: Composite Indexes, Unique Constraints, LINE Profile Cache & Form Replay Guard
-- Strictly additive migration: safe for existing Local, Staging, and Production D1 databases.

-- 1. Unique constraints to prevent race-condition duplicates
CREATE UNIQUE INDEX IF NOT EXISTS idx_admins_username_unique
  ON admins(LOWER(username))
  WHERE username != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_line_open_unique
  ON rooms(customer_id, line_channel_id)
  WHERE channel_type = 'line' AND line_channel_id IS NOT NULL AND status IN ('queued', 'active');

-- 2. Composite indexes for Cloudflare D1 read efficiency (quota optimization)
CREATE INDEX IF NOT EXISTS idx_customers_line_follow
  ON customers(channel_type, line_channel_id, line_follow_status);

CREATE INDEX IF NOT EXISTS idx_customers_line_profile_sync
  ON customers(line_channel_id, line_follow_status, line_display_name);

CREATE INDEX IF NOT EXISTS idx_rooms_line_channel_status
  ON rooms(line_channel_id, status, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_rooms_last_msg
  ON rooms(last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_rooms_csat_created
  ON rooms(created_at, csat_rating)
  WHERE csat_rating IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_room_sender_created
  ON messages(room_id, sender_type, created_at);

CREATE INDEX IF NOT EXISTS idx_messages_customer_internal
  ON messages(customer_id, is_internal, created_at);

-- 3. LINE profile freshness timestamp (avoid calling LINE getUserProfile on every inbound message)
ALTER TABLE customers ADD COLUMN line_profile_synced_at INTEGER;

-- 4. One-time / replay-protected tracking for signed LINE contact form tokens
CREATE TABLE IF NOT EXISTS line_form_submissions (
  token_hash TEXT PRIMARY KEY,
  submitted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_line_form_submissions_at
  ON line_form_submissions(submitted_at);
