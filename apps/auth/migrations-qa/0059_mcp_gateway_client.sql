-- Migration: 0059_mcp_gateway_client
-- The MCP gateway (AlUmmahNow apps/mcp, mcp[.qa|.stage].alummahnow.net/mcp; wiki AUN-AGENTS §3.2,
-- AGT-D9): a confidential machine client whose only grant is the RFC 8693 token exchange. It
-- trades a person's MCP-audience token for a short-lived videos API token naming the gateway in
-- `act`; the exchange policy (AGENT_MCP_CLIENT_ID, src/agents/issuer-options.ts) allows nothing
-- else. It never signs anyone in: no redirect URIs, no scopes of its own.
-- No secret here: AlUmmahNowAuth scripts/release/rotate-client-secret.ts sets the hash and hands the
-- value to the gateway Worker (AGENT_MCP_CLIENT_SECRET). Until then every exchange is
-- invalid_client. The id is the same in every environment. INSERT OR IGNORE keeps it idempotent.

INSERT OR IGNORE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
VALUES ('aun-mcp-gateway', 'default', 'Agent connector (MCP gateway)', NULL, '["urn:ietf:params:oauth:grant-type:token-exchange"]', '[]', '[]', '{"type":"m2m","app":"mcp-gateway"}', 1, unixepoch() * 1000, unixepoch() * 1000);
