import { BRAND, urlHostname, type Brand } from '../../../../packages/ui/src/brand/index.ts';

/**
 * Host → tenant map for the multi-tenant issuer.
 *
 * The deployment's own issuer host (OPENAUTH_ISSUER) always resolves to the
 * default tenant, so a new environment (e.g. the brand's stage issuer) works
 * without a code change. The fixed entries keep local dev and the brand's
 * production and QA issuer hosts.
 */
export function tenantCustomDomains(issuer: string | undefined, brand: Brand = BRAND): Map<string, string> {
	const domains = new Map<string, string>([
		['localhost', 'default'],
		['127.0.0.1', 'default'],
	]);
	for (const url of [brand.hosts.auth.issuer.production, brand.hosts.auth.issuer.qa]) {
		const host = urlHostname(url);
		if (host) domains.set(host, 'default');
	}
	if (issuer) {
		try {
			domains.set(new URL(issuer).hostname, 'default');
		} catch {
			// A malformed issuer is reported by /health?deep=1 (config check); keep the fixed map.
		}
	}
	return domains;
}
