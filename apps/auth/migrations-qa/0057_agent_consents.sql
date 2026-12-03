-- Migration: 0057_agent_consents
-- Description: Agent access (wiki AUN-AGENTS §4.2.1). What each person allowed an agent
-- client (an assistant or the aun CLI) to do on one resource. A later sign-in from the same
-- client asking for the same or fewer scopes skips the consent screen. Read and written by
-- primary key only.
CREATE TABLE IF NOT EXISTS alummahnow_agent_consents (
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  scope TEXT NOT NULL,
  client_name TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_id, resource)
) WITHOUT ROWID;
