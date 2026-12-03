-- Migration: 0061_mcp_gateway_connect_check
-- The MCP gateway's /connect relay (wiki AUN-AGENTS §5.4, URL-mode phishing protection) checks
-- that the browser opening a relay link is signed in as the person who asked for it, before it
-- sends the browser on to Google or a social network. For that the gateway's confidential client
-- (0059) also gets the authorization-code grant, only the openid scope and one redirect URI:
-- https://mcp.alummahnow.net/connect/callback. It names no resource, so it sees no consent screen
-- and its token's audience is its own id: no token exchange and no Account Hub route takes it.
-- Its codes are redeemed only with PKCE and its client secret (pkce-clients.ts, confidential-clients.ts).
-- Stage replays this file and scripts/stage/seed.ts rewrites the host to mcp.stage.alummahnow.net.

UPDATE oauth_clients
SET grant_types = '["urn:ietf:params:oauth:grant-type:token-exchange","authorization_code"]',
    scopes = '["openid"]',
    redirect_uris = '["https://mcp.alummahnow.net/connect/callback"]',
    updated_at = unixepoch() * 1000
WHERE id = 'aun-mcp-gateway';
