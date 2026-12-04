-- Migration: 0060_hamza_labs_link_client
-- QA only. "Continue with Al Ummah Now" on Hamza Labs Auth (auth.qa.hamzalabs.dev): a separate,
-- white-label deployment of this code with its own users (owner decision 2026-12-03, Lawh page
-- al-ummah-now/hamza-labs-auth). It signs people in here as an OpenID Connect client and links
-- the Al Ummah Now account to theirs, with consent; only the consented claims (id, email, name) cross.
--
-- Registered DISABLED: Auth has no consent screen for third-party clients yet, and this client must
-- never sign anyone in without one. A later migration enables it once the consent screen ships.
-- No secret here: scripts/release/rotate-client-secret.ts sets the hash and hands the value to Hamza
-- Labs Auth (AUN_LINK_CLIENT_SECRET). Production registration waits for QA. INSERT OR IGNORE keeps
-- it idempotent.

INSERT OR IGNORE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
VALUES (
  'hamza-labs-auth-link',
  'default',
  'Hamza Labs (account link)',
  NULL,
  '["authorization_code","refresh_token"]',
  '["openid","profile","email"]',
  '["https://auth.qa.hamzalabs.dev/alummahnow/callback"]',
  '{"type":"web","app":"hamza-labs-auth","thirdParty":true,"consent":"required","claims":["sub","email","name"]}',
  0,
  unixepoch() * 1000,
  unixepoch() * 1000
);
