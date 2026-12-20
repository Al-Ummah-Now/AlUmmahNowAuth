import { currentTenantId, normalizeHost } from '../../../../packages/tenancy/src/index.ts';

/**
 * Host → tenant map for the multi-tenant issuer: the hosts of this request, for the tenant the entry
 * point already chose from the request's URL (packages/tenancy). The issuer reads the Host header, which
 * a test or a proxy may set apart from the URL: either way it is this request's tenant.
 */
export function tenantCustomDomains(request: Request): Map<string, string> {
	const hosts = [new URL(request.url).hostname, request.headers.get('Host') ?? ''];
	return new Map(hosts.filter(Boolean).map((host) => [normalizeHost(host), currentTenantId()]));
}
