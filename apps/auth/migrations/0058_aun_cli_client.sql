-- Migration: 0058_aun_cli_client
-- `aun`, the Al Ummah Now command line (wiki AUN-AGENTS §6): a public PKCE client (metadata.type
-- "native", PKCE S256 required), no secret. `aun auth login` opens sign-in in the system browser and
-- receives the code on a loopback listener, http://127.0.0.1:{any port}/callback (RFC 8252 7.3).
-- It is an agent client (AGENT_CLIENT_IDS): every authorization names a resource (the videos API
-- or the MCP gateway), so its tokens never carry the client id as their audience, and it sees the
-- consent screen like any agent. The id is the same in every environment. INSERT OR IGNORE keeps
-- it idempotent.

INSERT OR IGNORE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
VALUES ('aun-cli', 'default', 'aun (command line)', NULL, '["authorization_code","refresh_token"]', '[]', '["http://127.0.0.1/callback"]', '{"type":"native","pkce":"required","agent":true,"platforms":["windows","macos","linux"]}', 1, unixepoch() * 1000, unixepoch() * 1000);
