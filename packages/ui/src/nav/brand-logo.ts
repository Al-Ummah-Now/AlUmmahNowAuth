/**
 * Header brand mark and favicon overrides for white-label builds.
 *
 * The default brand keeps its locked NAV_ICONS (/brand/logo-64.webp) and app-icons sets byte-identical.
 * A white-label brand bundled via `scripts/brand/apply.ts --brand ... --themes ...` resolves its
 * header logo and tab icon from its default theme package's bundled imagery without mutating
 * nav.lock.json or aun-nav-icons.generated.ts.
 */
import type { IconSet } from '../app-icons/serve.ts';
import { builtinBlob, builtinPackage, type BuiltinBlob } from '../auth-theme/builtin.ts';
import type { StoredPackage } from '../auth-theme/types.ts';
import { ACTIVE_BRAND } from '../brand/active.ts';
import { BRAND, isDefaultBrand, type Brand } from '../brand/index.ts';
import { letterMark } from './letter-mark.ts';
import { LOGO_SRC } from './page-header.ts';

function blobAsIcon(pkg: StoredPackage, assetPath: string | undefined, getBlob: (hash: string) => BuiltinBlob | undefined): { type: string; body: string } | undefined {
	if (!assetPath) return undefined;
	const asset = pkg.assets[assetPath];
	if (!asset) return undefined;
	const blob = getBlob(asset.hash);
	if (!blob) return undefined;
	if (blob.base64) return { type: blob.type, body: blob.base64 };
	if (blob.text !== undefined) {
		const bytes = new TextEncoder().encode(blob.text);
		let bin = '';
		for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
		return { type: blob.type, body: btoa(bin) };
	}
	return undefined;
}

function pickPath(slot: string | { light?: string; dark?: string } | undefined): string | undefined {
	if (typeof slot === 'string') return slot;
	return slot?.dark ?? slot?.light;
}

/**
 * The icons a Worker serves for the current brand. `art` is the deployment brand's own set;
 * another tenant of the same deployment gets its theme's art or its letter mark, and never those.
 */
export function brandIcons(brand: Brand, art: IconSet, neutral: IconSet): IconSet {
	if (brand === ACTIVE_BRAND) return { ...art, ...neutral, ...brandIconOverrides(brand) };
	const mark = letterMark(brand);
	return { ...neutral, [LOGO_SRC]: mark, '/icon-192.png': mark, '/apple-touch-icon.png': mark, '/favicon.ico': mark, ...brandIconOverrides(brand) };
}

export function brandIconOverrides(
	brand: Brand = BRAND,
	getPkg: (id: string) => StoredPackage | undefined = builtinPackage,
	getBlob: (hash: string) => BuiltinBlob | undefined = builtinBlob,
): IconSet {
	if (isDefaultBrand(brand)) return {};
	const pkg = getPkg(brand.theme.defaultThemeId);
	if (!pkg) return {};

	const out: IconSet = {};
	const imagery = pkg.theme.imagery;
	const logo =
		blobAsIcon(pkg, pickPath(imagery?.icon192), getBlob) ??
		blobAsIcon(pkg, pickPath(imagery?.logo), getBlob);
	if (logo) {
		out[LOGO_SRC] = logo;
		out['/icon-192.png'] = logo;
		out['/apple-touch-icon.png'] = logo;
	}
	const favicon = blobAsIcon(pkg, pickPath(imagery?.favicon), getBlob);
	if (favicon) {
		out['/favicon.ico'] = favicon;
	}
	return out;
}
