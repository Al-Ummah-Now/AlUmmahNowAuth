// OAuth client scopes supported by Auth. Custom service scopes are shared
// with the handlers that check them and the Admin client editor.
export const ACCOUNT_EVENTS_RECEIVE_SCOPE = "account-events:receive";
export const ACCOUNT_EXPORTS_WRITE_SCOPE = "account-exports:write";
export const MODERATION_CLIENT_SCOPE = "moderation:request";
export const INVITE_CLIENT_SCOPE = "invites:provision";
export const TOKEN_REVOKE_SCOPE = "tokens:revoke";

/**
 * Agent access (wiki AUN-AGENTS §4.3): the scopes of the videos API and the MCP gateway. A token for
 * either resource carries a subset of these; the resource servers check them with the user's live
 * channel role on every request.
 */
export const AGENT_SCOPES = [
  "videos:read",
  "videos:write",
  "videos:publish",
  "videos:delete",
  "captions:write",
  "playlists:write",
  "live:write",
  "comments:moderate",
  "analytics:read",
  "channels:read",
  "channels:write",
  "social:write",
  "sites:write",
  "import:write",
] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number];

/** Granted when an agent names a resource but none of its scopes: read only. */
export const AGENT_DEFAULT_SCOPES: readonly AgentScope[] = ["videos:read", "channels:read"];

/** The identity scopes (OpenID + refresh) an agent may ask for alongside them. */
export const IDENTITY_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

export const CLIENT_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "admin",
  "admin:users",
  "admin:roles",
  "admin:clients",
  "admin:audit",
  ACCOUNT_EVENTS_RECEIVE_SCOPE,
  ACCOUNT_EXPORTS_WRITE_SCOPE,
  MODERATION_CLIENT_SCOPE,
  INVITE_CLIENT_SCOPE,
  TOKEN_REVOKE_SCOPE,
  ...AGENT_SCOPES,
] as const;

export type ClientScope = (typeof CLIENT_SCOPES)[number];
