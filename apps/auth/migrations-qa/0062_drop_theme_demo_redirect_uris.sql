-- Migration: 0062_drop_theme_demo_redirect_uris
-- QA only (docs/account-hub/PLAN.md T1). The theme demo sites that 0014 registered
-- (theme-demo-<theme>.mahmoud-s-darwish.workers.dev) are torn down: no "Theme demos"
-- workflow remains, no theme-demo worker exists on the current Cloudflare account, and
-- the workers.dev subdomain they used belongs to the old account. Remove exactly those
-- callback URIs from the QA videos web client, keeping every other URI in order.
-- Re-running is a no-op.
UPDATE oauth_clients
SET redirect_uris = (
      SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(oauth_clients.redirect_uris)
        WHERE value NOT LIKE 'https://theme-demo-%.mahmoud-s-darwish.workers.dev/%'
        ORDER BY key
      )
    ),
    updated_at = unixepoch() * 1000
WHERE id = 'e0de3c30-0304-4ac4-86d6-1e185dec0439'
  AND EXISTS (
    SELECT 1 FROM json_each(oauth_clients.redirect_uris)
    WHERE value LIKE 'https://theme-demo-%.mahmoud-s-darwish.workers.dev/%'
  );
