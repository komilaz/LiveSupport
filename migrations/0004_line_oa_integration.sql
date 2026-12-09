-- ZZChat D1 Migration 0004: Multi-LINE OA Omnichannel Integration, Smart Reply & Broadcast
-- Strictly additive migration: safe for existing Local, Staging, and Production D1 databases.

CREATE TABLE IF NOT EXISTS line_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  badge_color TEXT NOT NULL DEFAULT '#06C755',
  enabled INTEGER NOT NULL DEFAULT 1,
  auth_mode TEXT NOT NULL DEFAULT 'stateless',
  channel_id TEXT NOT NULL DEFAULT '',
  channel_secret_enc TEXT NOT NULL DEFAULT '',
  channel_secret_hint TEXT NOT NULL DEFAULT '',
  access_token_enc TEXT NOT NULL DEFAULT '',
  access_token_hint TEXT NOT NULL DEFAULT '',
  webhook_key TEXT NOT NULL UNIQUE,
  public_origin TEXT NOT NULL DEFAULT '',
  default_category_id TEXT NOT NULL DEFAULT 'cat_general',
  welcome_on_follow INTEGER NOT NULL DEFAULT 0,
  send_offline_auto_reply INTEGER NOT NULL DEFAULT 1,
  bot_user_id TEXT NOT NULL DEFAULT '',
  bot_basic_id TEXT NOT NULL DEFAULT '',
  bot_display_name TEXT NOT NULL DEFAULT '',
  bot_picture_url TEXT NOT NULL DEFAULT '',
  bot_chat_mode TEXT NOT NULL DEFAULT '',
  bot_mark_as_read_mode TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT 'unknown',
  webhook_active INTEGER NOT NULL DEFAULT 0,
  webhook_endpoint_verified INTEGER NOT NULL DEFAULT 0,
  webhook_endpoint_url TEXT NOT NULL DEFAULT '',
  last_verified_at INTEGER,
  last_webhook_at INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  quota_type TEXT NOT NULL DEFAULT '',
  quota_limit INTEGER,
  quota_used INTEGER,
  quota_updated_at INTEGER,
  monthly_reply_saved_count INTEGER NOT NULL DEFAULT 0,
  monthly_reply_saved_ym TEXT NOT NULL DEFAULT '',
  updated_by_admin_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_line_channels_created ON line_channels(created_at);

CREATE TABLE IF NOT EXISTS line_broadcasts (
  id TEXT PRIMARY KEY,
  line_channel_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  target_tag_ids_json TEXT NOT NULL DEFAULT '[]',
  messages_json TEXT NOT NULL DEFAULT '[]',
  estimated_recipients INTEGER NOT NULL DEFAULT 0,
  sent_recipients INTEGER NOT NULL DEFAULT 0,
  failed_chunks INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  retry_key TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_by_admin_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  FOREIGN KEY (line_channel_id) REFERENCES line_channels(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_line_broadcasts_channel ON line_broadcasts(line_channel_id, created_at DESC);

ALTER TABLE customers ADD COLUMN channel_type TEXT NOT NULL DEFAULT 'web';
ALTER TABLE customers ADD COLUMN line_channel_id TEXT;
ALTER TABLE customers ADD COLUMN line_user_id TEXT;
ALTER TABLE customers ADD COLUMN line_display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN avatar_url TEXT;
ALTER TABLE customers ADD COLUMN line_follow_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE customers ADD COLUMN line_followed_at INTEGER;
ALTER TABLE customers ADD COLUMN line_unfollowed_at INTEGER;
ALTER TABLE customers ADD COLUMN profile_name_verified INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_line_channel_user
  ON customers(line_channel_id, line_user_id)
  WHERE line_channel_id IS NOT NULL AND line_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customers_channel
  ON customers(channel_type, line_channel_id, last_seen_at);

ALTER TABLE rooms ADD COLUMN channel_type TEXT NOT NULL DEFAULT 'web';
ALTER TABLE rooms ADD COLUMN line_channel_id TEXT;
ALTER TABLE rooms ADD COLUMN line_reply_token TEXT;
ALTER TABLE rooms ADD COLUMN line_reply_token_expires_at INTEGER;
ALTER TABLE rooms ADD COLUMN line_reply_token_used INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_rooms_channel
  ON rooms(channel_type, line_channel_id, last_message_at);

ALTER TABLE messages ADD COLUMN channel_type TEXT NOT NULL DEFAULT 'web';
ALTER TABLE messages ADD COLUMN external_message_id TEXT;
ALTER TABLE messages ADD COLUMN line_delivery_method TEXT;
ALTER TABLE messages ADD COLUMN line_delivery_error TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_room_ext
  ON messages(room_id, external_message_id)
  WHERE external_message_id IS NOT NULL;
