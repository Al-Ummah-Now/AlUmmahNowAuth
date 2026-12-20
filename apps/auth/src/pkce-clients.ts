import { BRAND, perBrand } from '../../../packages/ui/src/brand/index.ts';

/**
 * Clients whose authorization codes are only redeemed with PKCE (or client
 * authentication) at /token: openauth `pkce.requireForCodeExchange` (OA-1).
 * A code leaked through a log, a Referer or a proxy is useless without the
 * code_verifier that only the browser that started the sign-in holds.
 *
 * Values live in BRAND.clients.pkceRequired.
 */
export const PKCE_REQUIRED_CLIENTS: readonly string[] = perBrand(() => BRAND.clients.pkceRequired, 'array');
