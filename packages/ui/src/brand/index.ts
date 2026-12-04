/**
 * The deployment's brand. Every app imports it from here; a white-label deployment swaps
 * this module for its own brand at build time, and the default is Al Ummah Now.
 */
import { ACTIVE_BRAND } from './active.ts';
import { ALUMMAHNOW_BRAND } from './default/brand.ts';
import type { Brand, BrandEnv } from './types.ts';

export type { Brand, BrandApps, BrandClients, BrandEnv, BrandHosts, BrandRoles, BrandServices, LocalizedText, PerEnv } from './types.ts';

export const BRAND: Brand = ACTIVE_BRAND;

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
