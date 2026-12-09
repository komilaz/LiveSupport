-- ZZChat D1 Migration 0007: Accurate Multicast Queue Chunk Progress Tracking
-- Additive migration: safe for existing Local, Staging, and Production D1 databases.

ALTER TABLE line_broadcasts ADD COLUMN total_chunks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE line_broadcasts ADD COLUMN completed_chunks INTEGER NOT NULL DEFAULT 0;
