/** Which tenant a public host belongs to. An unknown host has none: it never falls back to the default tenant. */
import { urlHostname } from '../../ui/src/brand/index.ts';
import { authHosts, DEFAULT_TENANT_ID, getTenant, listTenants, type Tenant } from './registry.ts';

/** `Auth.Example.com.:443` → `auth.example.com` */
export function normalizeHost(host: string): string {
	return host.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** Local development and tests: Cloudflare never routes these. */
const isLocalHost = (host: string): boolean => ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(host) || host.endsWith('.localhost');

/** The account's own preview addresses (version URLs, PR previews): only this platform's Workers answer on them. */
const isPreviewHost = (host: string): boolean => host.endsWith('.workers.dev');

export function tenantForHost(rawHost: string | null | undefined): Tenant | null {
	const host = normalizeHost(rawHost ?? '');
	if (!host) return null;
	for (const tenant of listTenants()) {
		if (authHosts(tenant).includes(host) || tenant.zones.some((zone) => host === zone || host.endsWith(`.${zone}`))) return tenant;
	}
	return isLocalHost(host) || isPreviewHost(host) ? getTenant(DEFAULT_TENANT_ID) : null;
}

/**
 * The tenant of a request: by its host only, never by a header, a parameter or a path. `ownUrl` is this
 * deployment's configured address for the default tenant, so a new environment works without a code change.
 */
export function tenantForRequest(request: Request, ownUrl?: string): Tenant | null {
	const host = new URL(request.url).hostname;
	return tenantForHost(host) ?? (ownUrl && urlHostname(ownUrl) === host ? getTenant(DEFAULT_TENANT_ID) : null);
}

/** The answer on a host no tenant owns. */
export const unknownHostResponse = (): Response => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' } });

/** The answer on a paused tenant's hosts. */
export const pausedTenantResponse = (): Response => new Response('Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' } });
