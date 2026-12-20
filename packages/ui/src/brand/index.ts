/**
 * The brand of the work in progress. Every app imports it from here. A white-label deployment swaps
 * the active brand at build time (the default is Al Ummah Now); a deployment that serves several
 * tenants reads the one the request belongs to (packages/tenancy).
 */
import { ACTIVE_BRAND } from './active.ts';
import { ALUMMAHNOW_BRAND } from './default/brand.ts';
import type { Brand, BrandEnv } from './types.ts';

export type { Brand, BrandApps, BrandClients, BrandEnv, BrandHosts, BrandRoles, BrandServices, LocalizedText, PerEnv } from './types.ts';

let currentBrand: () => Brand = () => ACTIVE_BRAND;

/** Which brand `BRAND` reads as: the server sets the current tenant's, a browser page its own. */
export function setBrandResolver(resolve: () => Brand): void {
	currentBrand = resolve;
}

/** The brand itself, as a plain value (to pass on, to serialise). */
export const brandNow = (): Brand => currentBrand();

/**
 * The current tenant's brand. Read it when the work runs, never while a module loads: a value kept
 * from load time is the default tenant's for everyone. Copy and lists made from it go through
 * `perBrand`. scripts/__tests__/brand-load-time.test.ts checks every module for this.
 */
export const BRAND: Brand = lazy(() => currentBrand(), {});


/** A list, set or copy object made from `BRAND`: built once for each brand, read as the current one's. */
export function perBrand<T extends object>(build: () => T, shape: 'object' | 'array' | 'set' = 'object'): T {
	const built = new WeakMap<Brand, T>();
	return lazy(
		() => {
			const brand = currentBrand();
			let value = built.get(brand);
			if (!value) built.set(brand, (value = build()));
			return value;
		},
		shape === 'array' ? [] : shape === 'set' ? new Set() : {},
	) as T;
}

/** An object that stands for whatever `read` returns at the moment of use. */
function lazy<T extends object>(read: () => T, target: object): T {
	return new Proxy(target, {
		get(_t, prop) {
			const value = read();
			const found = Reflect.get(value, prop, value) as unknown;
			// Set and Map methods need the real object as `this`
			return typeof found === 'function' && value instanceof Set ? (found as (...a: unknown[]) => unknown).bind(value) : found;
		},
		has: (_t, prop) => Reflect.has(read(), prop),
		ownKeys: () => Reflect.ownKeys(read()),
		getOwnPropertyDescriptor(t, prop) {
			const d = Reflect.getOwnPropertyDescriptor(read(), prop);
			// Only the target's own fixed properties (an array's length) may read as fixed
			return d && { ...d, configurable: Reflect.getOwnPropertyDescriptor(t, prop)?.configurable ?? true };
		},
		set() {
			throw new TypeError('The brand is read-only');
		},
	}) as T;
}

/** True when running with the default bundled brand rather than a swapped white-label brand. */
export const isDefaultBrand = (brand: Brand = BRAND): boolean => brand.id === ALUMMAHNOW_BRAND.id;

/** "an Al Ummah Now admin" at the start of a sentence: "An Al Ummah Now admin". */
export const sentenceStart = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** `host` is one of `domains` or a subdomain of one ("a.b.example.com" is under "example.com"). */
export function hostUnder(host: string, domains: readonly string[]): boolean {
	return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** The host name of a URL, or undefined when it is not one. */
export function urlHostname(url: string | undefined): string | undefined {
	try {
		return new URL(url ?? '').hostname;
	} catch {
		return undefined;
	}
}

const ENVS: readonly BrandEnv[] = ['production', 'stage', 'qa'];

/** Which of the brand's environments this issuer host belongs to (exact host match), or undefined. */
export function issuerEnvironment(host: string, brand: Brand = BRAND): BrandEnv | undefined {
	return ENVS.find((env) => urlHostname(brand.hosts.auth.issuer[env]) === host);
}
