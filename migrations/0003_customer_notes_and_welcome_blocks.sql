-- ZZChat D1 Migration 0003: Customer Notes & Ordered Welcome Blocks (max 5 mixed text/image items)
-- Strictly additive migration: safe for existing Local, Staging, and Production D1 databases.

ALTER TABLE customers ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE site_settings ADD COLUMN welcome_blocks_json TEXT NOT NULL DEFAULT '[]';
