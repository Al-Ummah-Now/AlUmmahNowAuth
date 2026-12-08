-- Migration: 0064_aun_cli_device_grant
-- `aun auth login --device` (AlUmmahNowAuth#583): the command line signs in with the device
-- authorization grant (RFC 8628) where no browser can reach its loopback listener (SSH, a
-- container, a remote shell). It asks /device_authorization for a code with the resource it
-- wants (RFC 8707, the videos API or the MCP gateway; openauth 1.5), the person approves on
-- /activate, sees the agent consent screen, and the tokens' audience is that resource.
-- Adds the device_code grant to aun-cli (0058), keeping its other grants. Running it again
-- changes nothing (the grant is added only when missing).

UPDATE oauth_clients
SET grant_types = json_insert(grant_types, '$[#]', 'urn:ietf:params:oauth:grant-type:device_code'),
    updated_at = unixepoch() * 1000
WHERE id = 'aun-cli'
  AND json_valid(grant_types)
  AND NOT EXISTS (SELECT 1 FROM json_each(oauth_clients.grant_types) WHERE value = 'urn:ietf:params:oauth:grant-type:device_code');
