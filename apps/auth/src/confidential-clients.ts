import { BRAND, perBrand } from '../../../packages/ui/src/brand/index.ts';

/**
 * Confidential clients that must authenticate with their client secret on the
 * authorization_code and refresh_token grants, PKCE or not: openauth
 * `requireClientAuthentication` (#211). A leaked code or refresh token of
 * these clients is useless without the secret.
 *
 * A client is listed once every consumer of it sends its secret on the code
 * exchange and on refresh. Public clients (browsers, apps) hold no secret
 * and are never listed: PKCE protects their codes (pkce-clients.ts).
 *
 * Values live in BRAND.clients.confidential. The Auth admin sends ADMIN_CLIENT_SECRET since #394; the MCP
 * gateway (aun-mcp-gateway) sends AGENT_MCP_CLIENT_SECRET on its token exchange and its /connect sign-in check.
 */
export const CONFIDENTIAL_CLIENTS: readonly string[] = perBrand(() => BRAND.clients.confidential, 'array');
