/** The built-in theme packages, bundled into every app that renders Auth pages. */
import { ACTIVE_BRAND } from '../brand/active.ts';
import { brandNow, type Brand } from '../brand/index.ts';
import { BUILTIN_BLOBS, BUILTIN_PACKAGES, BUILTIN_STATIC } from './builtin.generated.ts';
import { compileTheme } from './compile.ts';
import type { AuthThemeJson, CompiledTheme, StoredAsset, StoredPackage } from './types.ts';

export interface BuiltinBlob {
	type: string;
	text?: string;
	base64?: string;
}
export interface BuiltinPackage {
	theme: AuthThemeJson;
	assets: Record<string, StoredAsset>;
}

export const BUILTIN_IDS = Object.keys(BUILTIN_PACKAGES);

/** The built-in themes the current brand may use: all of them for the deployment's own brand. */
export function builtinIds(): string[] {
	const brand = brandNow();
	if (brand === ACTIVE_BRAND) return BUILTIN_IDS;
	const own = [brand.theme.defaultThemeId, ...(brand.theme.ownThemeIds ?? [])];
	return BUILTIN_IDS.filter((id) => own.includes(id));
}

const plain = new Map<string, StoredPackage>();

/**
 * A package made for another brand, without what belongs to that brand: its colours, type and shapes
 * stay; its logo, photos, graphics and street go, and the title is this brand's name.
 */
function withoutArt(id: string, pkg: StoredPackage, brand: Brand): StoredPackage {
	const key = `${brand.id}:${id}`;
	let made = plain.get(key);
	if (!made) {
		const { street: _street, signIn, ...theme } = pkg.theme as unknown as Record<string, unknown>;
		const { graphic: _graphic, graphicVars: _vars, ...card } = (signIn ?? {}) as Record<string, unknown>;
		const { photos: _photos, ...look } = (theme['x-auth'] ?? {}) as Record<string, unknown>;
		made = { ...pkg, theme: { ...theme, author: brand.name.en, imagery: {}, signIn: card, 'x-auth': { ...look, title: brand.name } } as unknown as StoredPackage['theme'] };
		plain.set(key, made);
	}
	return made;
}

export function builtinPackage(id: string): StoredPackage | undefined {
	if (!builtinIds().includes(id)) return undefined;
	const pkg = BUILTIN_PACKAGES[id] as StoredPackage;
	const brand = brandNow();
	return brand === ACTIVE_BRAND || brand.theme.ownThemeIds?.includes(id) ? pkg : withoutArt(id, pkg, brand);
}

/** A built-in file by content hash (served at /themes/assets/<hash>). */
export function builtinBlob(hash: string): BuiltinBlob | undefined {
	return Object.prototype.hasOwnProperty.call(BUILTIN_BLOBS, hash) ? BUILTIN_BLOBS[hash] : undefined;
}

/**
 * The path the auth Worker serves a built-in static file at (the street tiles, /fanous/street/<file>),
 * or undefined. These are not in BUILTIN_BLOBS: they are too large to bundle into every worker.
 */
export function builtinStaticPath(hash: string): string | undefined {
	return Object.prototype.hasOwnProperty.call(BUILTIN_STATIC, hash) ? BUILTIN_STATIC[hash] : undefined;
}

/** Whether a content hash is one of the built-in themes' files (bundled or static). */
export function isBuiltinFile(hash: string): boolean {
	return !!builtinBlob(hash) || !!builtinStaticPath(hash);
}

export function blobBytes(b: BuiltinBlob): Uint8Array {
	if (b.text !== undefined) return new TextEncoder().encode(b.text);
	const bin = atob(b.base64 ?? '');
	return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Text of a package's SVG files that are built in, by path. */
export function builtinSvgTexts(pkg: StoredPackage): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [path, a] of Object.entries(pkg.assets)) {
		const b = builtinBlob(a.hash);
		if (b?.text !== undefined && a.type === 'image/svg+xml') out[path] = b.text;
	}
	return out;
}

const cache = new Map<string, CompiledTheme>();

/**
 * A built-in theme compiled (cached per isolate); asset URLs are relative to `assetBase` (the auth
 * origin): /themes/assets/<hash>, or the street tiles' static path.
 */
export function compileBuiltin(id: string, assetBase: string): CompiledTheme | undefined {
	const pkg = builtinPackage(id);
	if (!pkg) return undefined;
	const key = `${brandNow().id}:${id}@${assetBase}`;
	const hit = cache.get(key);
	if (hit) return hit;
	const compiled = compileTheme(pkg, { assetUrl: (_p, hash) => `${assetBase}${builtinStaticPath(hash) ?? `/themes/assets/${hash}`}`, svgText: builtinSvgTexts(pkg) });
	cache.set(key, compiled);
	return compiled;
}
