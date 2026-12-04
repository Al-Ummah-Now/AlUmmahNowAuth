/**
 * Auth theme packages: bundles the built-in packages and writes the x-auth schema.
 *   node --experimental-strip-types scripts/themes/build.ts          (write)
 *   node --experimental-strip-types scripts/themes/build.ts --check  (exit 1 when stale or invalid)
 * Built-in packages live in packages/ui/src/auth-theme/themes/<id>/ (theme.json + assets/), in the
 * platform's theme package format v1 (packages/ui/src/theme-packages).
 *
 * Every file is bundled into the workers (BUILTIN_BLOBS) except the lantern street's tiles: those
 * are large WebP images (4 variants per mode, up to 300 KB each), so the auth Worker serves them as
 * static files at /fanous/street/<file> (apps/auth/public, written here) like every other app, and
 * BUILTIN_STATIC maps their hashes to those paths.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA } from '../../packages/ui/src/theme-packages/schema.generated.ts';
import { AUTH_EXTENSION_SCHEMA, assetTypeFor, formatIssues, validateTheme } from '../../packages/ui/src/auth-theme/validate.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = join(root, 'packages/ui/src/auth-theme');
const TEXT = /\.svg$/;
/** Where the auth Worker serves the built-in street tiles from (its static assets directory). */
export const STATIC_DIR = join(root, 'apps/auth/public/fanous/street');
export const STATIC_PATH = '/fanous/street';
/** The street tiles' size limit, as in the platform (packages/theme-packages scripts/street-tile.mjs). */
export const MAX_TILE_BYTES = 300 * 1024;

const pick = (names: string[]) => Object.fromEntries(names.map((n) => [n, (SCHEMA as { $defs: Record<string, unknown> }).$defs[n]]));

function walk(d: string, prefix = ''): string[] {
	return readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${prefix}${n}/`) : [`${prefix}${n}`]));
}

export interface BuildThemesOptions {
	/** Directories of `<id>/theme.json` theme packages to bundle. Defaults to `packages/ui/src/auth-theme/themes`. */
	themesDirs?: readonly string[];
}

export function build(options: BuildThemesOptions = {}): { files: Record<string, string>; staticFiles: Record<string, Buffer>; problems: string[]; themeIds: string[] } {
	const problems: string[] = [];
	const vendored = JSON.parse(readFileSync(join(root, 'packages/ui/src/theme-packages/theme-package.v1.schema.json'), 'utf8'));
	if (JSON.stringify(vendored) !== JSON.stringify(SCHEMA)) problems.push('theme-packages: schema.generated.ts and theme-package.v1.schema.json disagree');

	const themesDirs = options.themesDirs?.length ? [...options.themesDirs] : [join(dir, 'themes')];
	const entries: { id: string; themeDir: string }[] = [];
	for (const themesDir of themesDirs) {
		if (!existsSync(themesDir)) {
			problems.push(`themes directory not found: ${themesDir}`);
			continue;
		}
		for (const id of readdirSync(themesDir).filter((n) => existsSync(join(themesDir, n, 'theme.json'))).sort()) {
			entries.push({ id, themeDir: join(themesDir, id) });
		}
	}
	entries.sort((a, b) => a.id.localeCompare(b.id));
	const packages: Record<string, unknown> = {};
	const blobs: Record<string, unknown> = {};
	const statics: Record<string, string> = {};
	const staticFiles: Record<string, Buffer> = {};
	const themeIds: string[] = [];
	for (const { id, themeDir } of entries) {
		if (id in packages) {
			problems.push(`duplicate theme id: ${id}`);
			continue;
		}
		themeIds.push(id);
		const theme = JSON.parse(readFileSync(join(themeDir, 'theme.json'), 'utf8'));
		delete theme.$schema;
		const tiles = new Set<string>([...(theme.street?.tile?.light ?? []), ...(theme.street?.tile?.dark ?? [])]);
		const assetsDir = join(themeDir, 'assets');
		const assets: Record<string, unknown> = {};
		const bytes: Record<string, Uint8Array> = {};
		for (const rel of existsSync(assetsDir) ? walk(assetsDir).sort() : []) {
			const data = readFileSync(join(assetsDir, rel));
			const path = `assets/${rel}`;
			const type = assetTypeFor(path);
			if (!type) problems.push(`${id}: ${path} is not an allowed asset`);
			const hash = createHash('sha256').update(data).digest('hex');
			bytes[path] = new Uint8Array(data);
			assets[path] = { hash, type, size: data.length };
			if (tiles.has(path)) {
				const file = join(STATIC_DIR, basename(path));
				if (type !== 'image/webp') problems.push(`${id}: ${path} must be WebP (street tile)`);
				if (data.length > MAX_TILE_BYTES) problems.push(`${id}: ${path} is ${data.length} bytes; a street tile is at most ${MAX_TILE_BYTES}`);
				if (staticFiles[file] && !staticFiles[file].equals(data)) problems.push(`${id}: ${path} has the same file name as another theme's street tile`);
				staticFiles[file] = data;
				statics[hash] = `${STATIC_PATH}/${basename(path)}`;
				continue;
			}
			blobs[hash] = { type, ...(TEXT.test(rel) ? { text: data.toString('utf8') } : { base64: data.toString('base64') }) };
		}
		const v = validateTheme(theme, { files: bytes, builtIn: true });
		if (theme.id !== id) problems.push(`${id}: theme.json id is ${theme.id}`);
		if (v.errors.length || v.contrast.length) problems.push(`${id}: ${formatIssues([...v.errors, ...v.contrast])}`);
		if (v.warnings.length) problems.push(`${id}: ${formatIssues(v.warnings)}`);
		packages[id] = { theme, assets };
	}
	const generated =
		`// Generated by scripts/themes/build.ts from packages/ui/src/auth-theme/themes/. Do not edit.\n` +
		`import type { BuiltinBlob, BuiltinPackage } from './builtin.ts';\n` +
		`export const BUILTIN_PACKAGES: Record<string, BuiltinPackage> = ${JSON.stringify(packages)};\n` +
		`export const BUILTIN_BLOBS: Record<string, BuiltinBlob> = ${JSON.stringify(blobs)};\n` +
		`/** Built-in files the auth Worker serves as static files (street tiles): content hash -> path. */\n` +
		`export const BUILTIN_STATIC: Record<string, string> = ${JSON.stringify(statics)};\n`;
	return {
		files: {
			[join(dir, 'builtin.generated.ts')]: generated,
			[join(dir, 'x-auth.schema.json')]: `${JSON.stringify({ ...AUTH_EXTENSION_SCHEMA, $defs: pick(['localized', 'cssValue', 'imageAsset']) }, null, 2)}\n`,
		},
		staticFiles,
		problems,
		themeIds,
	};
}

/** Writes the built theme files and reconciles static street tiles; returns the number of changed files. */
export function writeThemes(built: ReturnType<typeof build>): number {
	let changed = 0;
	for (const file of staleStatic(built.staticFiles)) {
		changed++;
		if (file in built.staticFiles) {
			mkdirSync(STATIC_DIR, { recursive: true });
			writeFileSync(file, built.staticFiles[file]!);
		} else rmSync(file);
	}
	for (const [file, content] of Object.entries(built.files)) {
		const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
		if (current === content) continue;
		changed++;
		writeFileSync(file, content);
	}
	return changed;
}

/** Files in the static directory that differ from what the build writes (stale or extra). */
export function staleStatic(staticFiles: Record<string, Buffer>): string[] {
	const stale = Object.entries(staticFiles).filter(([file, data]) => !existsSync(file) || !readFileSync(file).equals(data)).map(([file]) => file);
	const extra = existsSync(STATIC_DIR) ? readdirSync(STATIC_DIR).map((n) => join(STATIC_DIR, n)).filter((f) => !(f in staticFiles)) : [];
	return [...stale, ...extra];
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const { files, staticFiles, problems } = build();
	const check = process.argv.includes('--check');
	let stale = 0;
	for (const file of staleStatic(staticFiles)) {
		stale++;
		if (check) process.stderr.write(`stale: ${file} (run pnpm themes:build)\n`);
		else if (file in staticFiles) {
			mkdirSync(STATIC_DIR, { recursive: true });
			writeFileSync(file, staticFiles[file]!);
		} else rmSync(file);
	}
	for (const [file, content] of Object.entries(files)) {
		const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
		if (current === content) continue;
		stale++;
		if (check) process.stderr.write(`stale: ${file} (run pnpm themes:build)\n`);
		else writeFileSync(file, content);
	}
	for (const p of problems) process.stderr.write(`invalid: ${p}\n`);
	if (problems.length || (check && stale)) process.exit(1);
	process.stdout.write(check ? 'Theme files are up to date.\n' : `Wrote ${stale} theme file(s).\n`);
}
