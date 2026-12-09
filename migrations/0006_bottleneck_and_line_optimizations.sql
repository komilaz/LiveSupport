-- Migration 0006: Bottleneck & Quota Optimizations + LINE Messaging API Enhancements
-- Strictly additive/safe: drops unused CSAT & Follower-Sync indexes, adds LINE markAsReadToken,
-- webhookEventId deduplication table, and descending message pagination index.

DROP INDEX IF EXISTS idx_rooms_csat_created;
DROP INDEX IF EXISTS idx_customers_line_profile_sync;

ALTER TABLE rooms ADD COLUMN line_mark_as_read_token TEXT;

CREATE TABLE IF NOT EXISTS line_webhook_events (
  event_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_line_webhook_events_created_at
  ON line_webhook_events(created_at);

CREATE INDEX IF NOT EXISTS idx_messages_customer_created_desc
  ON messages(customer_id, created_at DESC);
