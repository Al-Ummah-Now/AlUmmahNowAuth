/**
 * The tenant of the work in progress: the request, queue message or scheduled run. Server only.
 * Outside of one (module load, a unit test that calls a function directly) it is the default tenant.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { setBrandResolver } from '../../ui/src/brand/index.ts';
import { DEFAULT_TENANT_ID, getTenant, type Tenant, type TenantId } from './registry.ts';

const running = new AsyncLocalStorage<Tenant>();

export const runInTenant = <T>(tenant: Tenant, work: () => T): T => running.run(tenant, work);

export const currentTenant = (): Tenant => running.getStore() ?? getTenant(DEFAULT_TENANT_ID);

export const currentTenantId = (): TenantId => currentTenant().id;

// BRAND reads as the current tenant's brand
setBrandResolver(() => currentTenant().brand);

/**
 * State a module keeps between requests, one per tenant: an isolate serves them all, so a plain
 * module variable would hand one tenant's value to another.
 */
export function perTenant<T>(init: () => T): (() => T) & { clear(): void } {
	const states = new Map<TenantId, T>();
	const read = (): T => {
		const id = currentTenantId();
		if (!states.has(id)) states.set(id, init());
		return states.get(id)!;
	};
	return Object.assign(read, { clear: () => states.clear() });
}

/**
 * The tenant a verified token (or a stored code or sign-in) belongs to. Tokens issued before tenants say nothing (M2M tokens carry
 * `tenant_id`, sign-in tokens `properties.tenantId`): they are the default tenant's. A token that says
 * two different things belongs to nobody.
 */
export function tokenTenant(payload: object): TenantId | null {
	const { tenant_id: own, properties } = payload as { tenant_id?: unknown; properties?: { tenantId?: unknown } | null };
	const said = [own, properties?.tenantId].filter((t) => t !== undefined && t !== null && t !== '');
	if (said.some((t) => typeof t !== 'string')) return null;
	if (said.length === 2 && said[0] !== said[1]) return null;
	return (said[0] as string | undefined) ?? DEFAULT_TENANT_ID;
}

/** Whether a verified token may be used where this work runs: only a token of the same tenant. */
export const isOwnToken = (payload: object): boolean => tokenTenant(payload) === currentTenantId();

/** The same for an access token whose signature is already verified (openauth's client hands back only the subject). */
export function isOwnAccessToken(token: string): boolean {
	try {
		const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
		const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0)))) as object;
		return isOwnToken(claims);
	} catch {
		return false;
	}
}

/** Throws for another tenant's token. The message never says which tenant it was. */
export function assertOwnToken(payload: object): void {
	if (!isOwnToken(payload)) throw new Error('Invalid token: not issued for this site');
}
