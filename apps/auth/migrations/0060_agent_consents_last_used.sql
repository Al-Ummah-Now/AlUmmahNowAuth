-- Migration: 0060_agent_consents_last_used
-- Description: Account Hub "Connected apps and agents" (wiki AUN-AGENTS §8.3, AUTH-ACCOUNT-HUB B4)
-- shows when each app last used its access. Set on an agent client's refresh and on the MCP
-- gateway's token exchange, at most once an hour per person and app, by primary key only.
ALTER TABLE alummahnow_agent_consents ADD COLUMN last_used_at INTEGER;
