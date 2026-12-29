-- Migration: 0068_agent_consents_last_used
-- Description: QA's copy of migrations/0060_agent_consents_last_used.sql, which was only in migrations/:
-- when each connected app last used its access.
ALTER TABLE alummahnow_agent_consents ADD COLUMN last_used_at INTEGER;
