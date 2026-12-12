-- Temporary teams are group channels that can be archived.
ALTER TABLE channels ADD COLUMN archived_at TEXT;
