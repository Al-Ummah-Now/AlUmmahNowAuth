/** The header logo of the current brand, for code that also runs in the browser (no theme files here). */
import { ACTIVE_BRAND } from '../brand/active.ts';
import { brandNow, type Brand } from '../brand/index.ts';
import { LOGO_SRC } from './page-header.ts';

/** A brand with no art of its own: its initial on its own colours, never another brand's logo. */
export function letterMark(brand: Brand): { type: string; body: string } {
	const letter = ([...brand.name.en.trim()][0] ?? '').toUpperCase().replace(/[<>&"']/g, '');
	const { header, light } = brand.theme.email;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${header}"/><text x="32" y="44" font-family="system-ui,sans-serif" font-size="36" font-weight="700" text-anchor="middle" fill="${light.card}">${letter}</text></svg>`;
	return { type: 'image/svg+xml', body: btoa(String.fromCharCode(...new TextEncoder().encode(svg))) };
}

/**
 * Where a page finds the logo when its static files are the deployment brand's (the accounts admin):
 * that brand's file, or the other tenant's own logo, or its letter mark.
 */
export function headerLogoSrc(brand: Brand = brandNow()): string {
	if (brand === ACTIVE_BRAND) return LOGO_SRC;
	const mark = letterMark(brand);
	return brand.site.logoUrl ?? `data:${mark.type};base64,${mark.body}`;
}
