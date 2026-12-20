/**
 * The tenants this deployment serves (wiki AUN-TENANTS). A tenant is one brand with its own people,
 * databases, secrets and settings. `default` is the deployment's own brand (Al Ummah Now) and the ID
 * every row and token already has for it.
 *
 * It is code because a new tenant needs new bindings, and so a release, anyway.
 */
import { ACTIVE_BRAND } from '../../ui/src/brand/active.ts';
import { urlHostname, type Brand, type BrandEnv } from '../../ui/src/brand/index.ts';

export type TenantId = string;

export interface Tenant {
	id: TenantId;
	/** `paused`: no scheduled work runs for it and its public hosts answer 503. */
	status: 'active' | 'paused';
	/** Its bindings are `<NAME>__<SUFFIX>` (AUTH_DB__VIDEOHAT). `default` has none: its bindings are the plain names. */
	bindingSuffix: string;
	/** Domains that are this tenant's alone: every host under one is its own. */
	zones: readonly string[];
	brand: Brand;
}

export const DEFAULT_TENANT_ID: TenantId = 'default';

const DEFAULT_TENANT: Tenant = {
	id: DEFAULT_TENANT_ID,
	status: 'active',
	bindingSuffix: '',
	zones: [ACTIVE_BRAND.hosts.zone, ...ACTIVE_BRAND.hosts.platformDomains, ...ACTIVE_BRAND.hosts.shortLinkDomains, ...ACTIVE_BRAND.hosts.siteZoneDomains],
	brand: ACTIVE_BRAND,
};

const tenants = new Map<TenantId, Tenant>([[DEFAULT_TENANT.id, DEFAULT_TENANT]]);

const ID = /^[a-z][a-z0-9-]{1,30}$/;
const SUFFIX = /^[A-Z][A-Z0-9_]{1,30}$/;

const under = (host: string, zone: string): boolean => host === zone || host.endsWith(`.${zone}`);

const ENVS: readonly BrandEnv[] = ['production', 'stage', 'qa'];

/** The hosts of a tenant's sign-in, account hub and accounts admin, in every environment. */
export function authHosts(tenant: Tenant): string[] {
	const { issuer, profile, admin } = tenant.brand.hosts.auth;
	return [issuer, profile, admin].flatMap((urls) => ENVS.map((env) => urlHostname(urls[env]))).filter((h): h is string => !!h);
}

/** Why an entry can't join the registry, or null. Two tenants never share an ID, a suffix or a host. */
export function tenantProblem(tenant: Tenant, others: readonly Tenant[] = listTenants()): string | null {
	if (!ID.test(tenant.id)) return `tenant id "${tenant.id}" must be lower-case letters, digits and dashes`;
	if (tenant.id !== DEFAULT_TENANT_ID && !SUFFIX.test(tenant.bindingSuffix)) return `tenant "${tenant.id}" needs a binding suffix in capitals`;
	if (tenant.bindingSuffix.includes('__')) return `tenant "${tenant.id}" can't have "__" in its binding suffix`;
	for (const other of others) {
		if (other.id === tenant.id) return `tenant "${tenant.id}" is registered twice`;
		if (other.bindingSuffix === tenant.bindingSuffix) return `tenants "${other.id}" and "${tenant.id}" have the same binding suffix`;
		const claims = (t: Tenant) => [...t.zones, ...authHosts(t)];
		const both = claims(tenant).find((a) => claims(other).some((b) => under(a, b) || under(b, a)));
		if (both) return `tenants "${other.id}" and "${tenant.id}" both claim ${both}`;
	}
	return null;
}

export const listTenants = (): Tenant[] => [...tenants.values()];

export const activeTenants = (): Tenant[] => listTenants().filter((t) => t.status === 'active');

export const findTenant = (id: string): Tenant | null => tenants.get(id) ?? null;

/** The tenant, or an error naming the unknown ID. It never falls back to the default one. */
export function getTenant(id: TenantId): Tenant {
	const tenant = tenants.get(id);
	if (!tenant) throw new Error(`Unknown tenant "${id}"`);
	return tenant;
}

/** Adds a made-up tenant (tests and the local stack only) and returns its removal. A real tenant is an entry in this file. */
export function registerTestTenant(tenant: Tenant): () => void {
	const problem = tenantProblem(tenant);
	if (problem) throw new Error(problem);
	tenants.set(tenant.id, tenant);
	return () => {
		tenants.delete(tenant.id);
	};
}
