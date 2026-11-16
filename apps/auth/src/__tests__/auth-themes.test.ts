/**
 * Auth theme packages (format v1 + x-auth): built-ins, validation, compiler,
 * page decoration, fallback order, SVG sanitizing, zip round trip, email.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import vendoredSchema from '../../../../packages/ui/src/theme-packages/theme-package.v1.schema.json?raw';
import { BUILTIN_IDS, blobBytes, builtinBlob, builtinPackage, builtinStaticPath, compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { compileTheme, openauthThemeFor, siteTitle } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { carryThemeOnLocation, decorateHtml, forceScheme, pageKind } from '../../../../packages/ui/src/auth-theme/decorate.ts';
import { BUILTIN_DEFAULT_THEME, chooseTheme } from '../../../../packages/ui/src/auth-theme/resolve.ts';
import { sanitizeSvg } from '../../../../packages/ui/src/auth-theme/svg.ts';
import type { AuthThemeJson, StoredPackage } from '../../../../packages/ui/src/auth-theme/types.ts';
import { referencedAssets, validateTheme } from '../../../../packages/ui/src/auth-theme/validate.ts';
import { SCHEMA } from '../../../../packages/ui/src/theme-packages/schema.generated.ts';
import { packageToZip, zipToPackage } from '../../../../packages/ui/src/theme-packages/zip.ts';
import { STREET_CSS_PATH, STREET_JS_PATH, STREET_START_JS, streetAsset, streetHeadTags, streetOn, streetResponse, streetVariantAttr } from '../../../../packages/ui/src/fanous-street/index.ts';
import { STREET_CSS, STREET_JS } from '../../../../packages/ui/src/fanous-street/street.generated.ts';
import { getVerificationCodeTemplate } from '../email-templates';

const BASE = 'https://auth.example';
const fawanees = () => structuredClone(builtinPackage('fawanees')!) as StoredPackage;
/** A built-in file's bytes: bundled, or (the street tiles) the auth Worker's static files. */
async function builtinBytes(hash: string): Promise<Uint8Array> {
	const blob = builtinBlob(hash);
	if (blob) return blobBytes(blob);
	const res = await (env as unknown as Env).ASSETS!.fetch(`https://assets.invalid${builtinStaticPath(hash)!}`);
	expect(res.status).toBe(200);
	return new Uint8Array(await res.arrayBuffer());
}
const files = async (pkg: StoredPackage) =>
	Object.fromEntries(await Promise.all(Object.entries(pkg.assets).map(async ([p, a]) => [p, await builtinBytes(a.hash)] as const)));

describe('built-in packages', () => {
	it('are the five Auth looks, Fawanees by default', () => {
		expect(BUILTIN_IDS.sort()).toEqual(['classic', 'fawanees', 'lantern', 'nahas', 'zujaj']);
		expect(BUILTIN_DEFAULT_THEME).toBe('fawanees');
	});

	it.each(['classic', 'fawanees', 'lantern', 'nahas', 'zujaj'])('%s is a valid format v1 package with its files', async (id) => {
		const pkg = builtinPackage(id)!;
		expect(pkg.theme.format).toBe('alummahnow.theme-package');
		expect(pkg.theme.formatVersion).toBe(1);
		const v = validateTheme(pkg.theme, { files: await files(pkg), builtIn: true });
		expect(v.errors).toEqual([]);
		expect(v.contrast).toEqual([]);
	});

	it('uses the platform schema unchanged', () => {
		expect(JSON.parse(vendoredSchema)).toEqual(SCHEMA);
	});
});

describe('validateTheme', () => {
	it('needs English and Arabic for the name, description and site title (no fallback)', () => {
		const t = fawanees().theme;
		const paths = (theme: unknown) => validateTheme(theme).errors.map((e) => e.path);
		expect(paths({ ...t, description: { en: 'Lanterns', ar: '' } })).toContain('description.ar');
		expect(paths({ ...t, 'x-auth': { ...t['x-auth'], title: { en: '', ar: 'الأمة الآن' } } })).toContain('x-auth.title.en');
		// Optional texts may be left out entirely
		const { description: _d, ...noDescription } = t;
		expect(paths(JSON.parse(JSON.stringify({ ...noDescription, 'x-auth': { ...t['x-auth'], title: undefined } })))).toEqual([]);
	});

	it('rejects unknown keys, but keeps x- extension keys', () => {
		const t = fawanees().theme as Record<string, unknown>;
		expect(validateTheme({ ...t, extends: 'classic' }).errors.map((e) => `${e.path}: ${e.message}`).join()).toMatch(/extends: is not a known field/);
		expect(validateTheme({ ...t, 'x-videos': { anything: 1 } }).errors).toEqual([]);
	});

	it('refuses another format version', () => {
		expect(validateTheme({ ...fawanees().theme, formatVersion: 2 }).errors.length).toBeGreaterThan(0);
	});

	it('checks x-auth: section slots, font hosts, CSS values', () => {
		const bad = (ext: unknown) => validateTheme({ ...fawanees().theme, 'x-auth': ext }).errors;
		expect(bad({ sections: { base: { 'card.padding': '2rem' } } })).toEqual([]);
		expect(bad({ sections: { base: { 'card.wobble': '2rem' } } })).not.toEqual([]);
		// Kept in the platform field signIn.card.background, not in x-auth
		expect(bad({ sections: { base: { 'card.background': '#000000' } } })).not.toEqual([]);
		expect(bad({ sections: { signIn: { 'card.background': '#000000' } } })).toEqual([]);
		expect(bad({ fontImports: ['https://evil.example/font.css'] })).not.toEqual([]);
		expect(bad({ sections: { base: { 'page.background': 'url(https://evil.example/x.png)' } } })).not.toEqual([]);
		expect(bad({ sections: { register: { 'card.background': 'red;}</style><script>' } } })).not.toEqual([]);
		expect(bad({ sections: { register: { 'card.background': '{color.nope}' } } })).not.toEqual([]);
		expect(bad({ sections: { register: { 'card.background': { light: '{color.surface}', dark: '{component.form.sectionBg}' } } } })).toEqual([]);
	});

	it('needs every named file in the package', () => {
		const pkg = fawanees();
		const theme = { ...pkg.theme, imagery: { ...pkg.theme.imagery, favicon: 'assets/missing.ico' } };
		expect(validateTheme(theme, { stored: pkg.assets }).errors.map((e) => e.message).join()).toMatch(/missing\.ico/);
		expect(referencedAssets(pkg.theme)).toContain('assets/auth-header.svg');
	});

	it('reports contrast apart from errors (drafts may save, publishing may not)', () => {
		const theme = fawanees().theme;
		theme.tokens.color.light.textMuted = '#fff1c4';
		const v = validateTheme(theme, { stored: fawanees().assets });
		expect(v.errors).toEqual([]);
		expect(v.contrast.map((i) => i.path)).toContain('tokens.color.light.textMuted');
	});
});

describe('compileTheme', () => {
	it('never shows one language\'s site title in the other\'s place', () => {
		expect(siteTitle({ en: 'Eid', ar: 'العيد' })).toEqual({ en: 'Eid', ar: 'العيد' });
		// The old editor copied the English title into an empty Arabic one
		expect(siteTitle({ en: 'Eid', ar: 'Eid' })).toEqual({ en: 'Eid', ar: 'الأمة الآن' });
		expect(siteTitle({ en: '', ar: 'العيد' })).toEqual({ en: 'Al Ummah Now', ar: 'العيد' });
	});

	it('gives OpenAuth the colours, title, logo and font', () => {
		const c = compileBuiltin('fawanees', BASE)!;
		expect(c.openauth.primary).toEqual({ light: '#f4ae3a', dark: '#f4ae3a' });
		expect(c.openauth.title).toEqual({ en: 'Al Ummah Now', ar: 'الأمة الآن' });
		expect(c.openauth.logo!.light).toMatch(/^https:\/\/auth\.example\/themes\/assets\/[0-9a-f]{64}$/);
		expect(c.openauth.font!.family).toBe("'Cairo', sans-serif");
	});

	it('emits tokens per colour scheme, then the sign-in rules', () => {
		const css = compileBuiltin('fawanees', BASE)!.openauth.css;
		expect(css.indexOf('@import')).toBe(0);
		expect(css).toMatch(/@media\(prefers-color-scheme:light\)\{:root\{--fanous-color-background: #/);
		expect(css).toContain('--fanous-c-form-section-bg:');
		expect(css).toContain('--m-primary:');
		expect(css).toContain('[data-component="center"] { width: min(400px, calc(100vw - 32px))');
		expect(css).toContain('background: var(--fanous-c-form-section-bg)');
		expect(css).toContain('box-shadow: 0 18px 40px rgb(0 0 0 / 0.28)');
		expect(css).not.toMatch(/\{(?:color|component)\./);
	});

	it('scopes per-page sections and turns per-scheme values into variables', () => {
		const pkg = fawanees();
		pkg.theme['x-auth']!.sections!.register = { 'card.background': { light: '#ffffff', dark: '#000000' }, 'button.radius': '2px' };
		const css = compileTheme(pkg, { assetUrl: (_p, h) => `${BASE}/themes/assets/${h}` }).openauth.css;
		expect(css).toContain('html[data-auth-page="register"] [data-component="center"] { background: var(--auth-register-card-background)');
		expect(css).toContain('--auth-register-card-background: #ffffff');
		expect(css).toContain('--auth-register-card-background: #000000');
		expect(css).toContain('html[data-auth-page="register"] [data-component="button"] { border-radius: 2px');
	});

	it('classic picks one of its photos per page', () => {
		const c = compileBuiltin('classic', BASE)!;
		expect(c.backgrounds).toHaveLength(2);
		expect(openauthThemeFor(c, () => 0).css).toContain(`url('${c.backgrounds[0]}')`);
		expect(openauthThemeFor(c, () => 0.99).css).toContain(`url('${c.backgrounds[1]}')`);
	});

	it('inlines the header graphic, sanitized', () => {
		const c = compileBuiltin('lantern', BASE)!;
		expect(c.graphic!.light).toMatch(/^<svg/);
		expect(c.graphic!.light).not.toMatch(/<script/i);
	});
});

describe('the lantern street (Fawanees 1.3.0)', () => {
	/** The declarations of one colour scheme's :root block. */
	const scheme = (css: string, s: 'light' | 'dark') => {
		const m = new RegExp(`@media\\(prefers-color-scheme:${s}\\)\\{:root\\{([^}]*)\\}\\}`).exec(css);
		expect(m, `${s} block`).not.toBeNull();
		return m![1].split(';').map((d) => d.trim());
	};

	it('Fawanees switches the street on in both schemes, with each scheme\'s colours and lights', () => {
		const pkg = builtinPackage('fawanees')!;
		expect(pkg.theme.version).toBe('1.3.0');
		const css = compileBuiltin('fawanees', BASE)!.tokensCss;
		const light = scheme(css, 'light');
		const dark = scheme(css, 'dark');
		const url = (path: string) => `url("${BASE}/themes/assets/${pkg.assets[path]!.hash}")`;
		expect(light).toEqual(expect.arrayContaining(['--fanous-street-on: 1', '--fanous-street-line: #d8cebdff', '--fanous-street-window: #f4ae3a29', '--fanous-street-glow: 0.34', `--fanous-street-lights: ${url('assets/street-lights.svg')}`]));
		expect(dark).toEqual(expect.arrayContaining(['--fanous-street-on: 1', '--fanous-street-line: #f5cf9242', '--fanous-street-window: #fbc661b8', '--fanous-street-glow: 0.6', `--fanous-street-lights: ${url('assets/street-lights-dark.svg')}`]));
		expect(streetOn(css)).toBe(true);
	});

	it('Fawanees has four street tiles per scheme, served by the auth Worker as static files, and its faint opacity', () => {
		const pkg = builtinPackage('fawanees')!;
		const css = compileBuiltin('fawanees', BASE)!.tokensCss;
		for (const [s, prefix, faint, lights] of [['light', 'street-tile-', '1', '1'], ['dark', 'street-tile-dark-', '0.35', '0.85']] as const) {
			const decls = scheme(css, s);
			const tile = (n: number) => `image-set(url("${BASE}/fanous/street/${prefix}${n}.webp") 2x)`;
			expect(decls).toEqual(expect.arrayContaining([
				`--fanous-street-tile: ${tile(1)}`,
				...[1, 2, 3, 4].map((n) => `--fanous-street-tile-${n}: ${tile(n)}`),
				`--fanous-street-faint: ${faint}`,
				`--fanous-street-lights-opacity: ${lights}`,
			]));
			for (const n of [1, 2, 3, 4]) expect(builtinStaticPath(pkg.assets[`assets/${prefix}${n}.webp`]!.hash)).toBe(`/fanous/street/${prefix}${n}.webp`);
		}
		// the tiles are not bundled into the workers
		for (const [path, a] of Object.entries(pkg.assets)) if (path.endsWith('.webp')) expect(builtinBlob(a.hash)).toBeUndefined();
	});

	it('Fawanees light is the approved palette', () => {
		const light = scheme(compileBuiltin('fawanees', BASE)!.tokensCss, 'light');
		expect(light).toEqual(expect.arrayContaining(['--fanous-color-background: #f3eee5', '--fanous-color-surface: #fffdf9', '--fanous-color-surface-raised: #ffffff', '--fanous-color-text-primary: #16232b', '--fanous-color-link: #7a4300', '--fanous-color-primary: #f4ae3a', '--fanous-color-outline: #7a7468', '--fanous-color-divider: #e4ded3']));
	});

	it.each(['classic', 'lantern', 'nahas', 'zujaj'])('%s has no street (switched off explicitly in both schemes)', (id) => {
		const c = compileBuiltin(id, BASE)!;
		expect(scheme(c.tokensCss, 'light')).toContain('--fanous-street-on: 0');
		expect(scheme(c.tokensCss, 'dark')).toContain('--fanous-street-on: 0');
		expect(c.tokensCss).not.toContain('--fanous-street-lights');
		expect(streetOn(c.tokensCss)).toBe(false);
		expect(c.openauth.css).not.toContain('fanous-street [data-component');
	});

	it('a disabled street stays off', () => {
		const pkg = fawanees();
		pkg.theme.street!.enabled = false;
		const c = compileTheme(pkg, { assetUrl: (_p, h) => `${BASE}/themes/assets/${h}` });
		expect(scheme(c.tokensCss, 'light')).toContain('--fanous-street-on: 0');
		expect(streetOn(c.tokensCss)).toBe(false);
		expect(c.openauth.css).not.toContain('fanous-street [data-component');
	});

	it('light-only component styles override the shared ones in the light scheme only', () => {
		const css = compileBuiltin('fawanees', BASE)!.tokensCss;
		const shared = /^:root\{([^}]*)\}/.exec(css.slice(css.indexOf(':root{')))![1];
		// shared (dark) primary button: the sheen gradient; light: flat primary
		expect(shared).toMatch(/--m-primary: linear-gradient\(180deg/);
		expect(scheme(css, 'light')).toContain('--m-primary: linear-gradient(var(--fanous-color-primary),var(--fanous-color-primary))');
		expect(scheme(css, 'dark').some((d) => d.startsWith('--m-primary:'))).toBe(false);
		// only components with a lightStyle: lantern gets none
		expect(scheme(compileBuiltin('lantern', BASE)!.tokensCss, 'light').some((d) => d.startsWith('--m-'))).toBe(false);
	});

	it('the body paints the flat page colour and the sign-in root wrapper lets the street through', () => {
		const css = compileBuiltin('fawanees', BASE)!.openauth.css;
		expect(css).toContain('html.fanous-street body { background: var(--fanous-color-background); margin: 0; }');
		// In the flow (openauth's root is absolute, which left the body, and so the street, 0px tall)
		expect(css).toContain('html.fanous-street [data-component="root"] { background: transparent !important; position: relative; min-height: 100dvh; }');
		// Fawanees' page is flat in both modes
		expect(builtinPackage('fawanees')!.theme.components.page).toEqual({ style: { background: '{color.background}' } });
	});

	it('pages load the street module same-origin when the theme has one, never in the preview', () => {
		const html = '<html lang="en"><head><style>x</style></head><body><div data-component="center"></div></body></html>';
		const live = decorateHtml(html, compileBuiltin('fawanees', BASE)!, { page: 'sign-in', street: true });
		expect(live).toContain(`${streetHeadTags()}</head>`);
		expect(live.indexOf('<style>x</style>')).toBeLessThan(live.indexOf(STREET_CSS_PATH));
		expect(streetHeadTags()).toBe(`<link rel="stylesheet" href="${STREET_CSS_PATH}" data-fanous-street><script type="module" src="${STREET_JS_PATH}" data-fanous-street></script>`);
		expect(decorateHtml(html, compileBuiltin('lantern', BASE)!, { page: 'sign-in', street: true })).not.toContain('fanous-street');
		expect(decorateHtml(html, compileBuiltin('fawanees', BASE)!, { page: 'sign-in' })).not.toContain(STREET_JS_PATH);
	});

	it('the server picks the street variant per response and puts it on <html>; a cookie pins it', () => {
		const html = '<html lang="en" data-fanous-street-variant="9"><head></head><body></body></html>';
		const fawaneesTheme = compileBuiltin('fawanees', BASE)!;
		const pinned = decorateHtml(html, fawaneesTheme, { page: 'sign-in', street: true, streetVariant: streetVariantAttr('a=1; aun_street_variant=3') });
		expect(pinned).toMatch(/^<html lang="en" data-theme="fawanees" data-auth-page="sign-in" data-fanous-street-variant="3">/);
		expect(streetVariantAttr(null, () => 0)).toBe(' data-fanous-street-variant="1"');
		expect(streetVariantAttr(null, () => 0.99)).toBe(' data-fanous-street-variant="4"');
		expect(streetVariantAttr('aun_street_variant=7', () => 0.3)).toBe(' data-fanous-street-variant="2"');
		// no street, no variant (and a stale one is dropped)
		expect(decorateHtml(html, compileBuiltin('lantern', BASE)!, { page: 'sign-in', street: true, streetVariant: streetVariantAttr(null) })).not.toContain('data-fanous-street-variant');
		expect(decorateHtml(html, fawaneesTheme, { page: 'sign-in', streetVariant: streetVariantAttr(null) })).not.toContain('data-fanous-street-variant');
	});

	it('serves the module and its start call under hashed, immutable paths', async () => {
		expect(STREET_CSS_PATH).toMatch(/^\/fanous-street\/street\.[0-9a-f]{12}\.css$/);
		expect(STREET_JS_PATH).toMatch(/^\/fanous-street\/start\.[0-9a-f]{12}\.js$/);
		expect(STREET_START_JS.startsWith(STREET_JS)).toBe(true);
		expect(STREET_START_JS.trimEnd().endsWith('startStreet();')).toBe(true);
		expect(STREET_JS).toContain('export function startStreet(');
		expect(STREET_CSS).toContain('html.fanous-street');
		expect(streetAsset(STREET_CSS_PATH)!.type).toBe('text/css; charset=utf-8');
		expect(streetAsset('/fanous-street/start.000000000000.js')).toBeUndefined();
		const res = streetResponse(STREET_JS_PATH)!;
		expect(res.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
		expect(res.headers.get('Cache-Control')).toContain('immutable');
		expect(await res.text()).toBe(STREET_START_JS);
	});
});

describe('page decoration', () => {
	const html = '<html lang="en"><head></head><body><div data-component="center"><a href="/password/register?auth_flow=abc">r</a></div></body></html>';

	it('names the theme and page, adds the graphic and carries the theme in links', () => {
		const out = decorateHtml(html, compileBuiltin('lantern', BASE)!, { page: 'register', carryTheme: 'my-theme' });
		expect(out).toContain('data-theme="lantern" data-auth-page="register"');
		expect(out).toContain('<div class="demo-gfx"');
		expect(out).toContain('auth_flow=abc&amp;theme=my-theme');
	});

	it('tells pages apart', () => {
		expect(pageKind('/password/authorize', '')).toBe('sign-in');
		expect(pageKind('/password/register', '<input name="code">')).toBe('code');
		expect(pageKind('/password/change', '')).toBe('reset');
		expect(pageKind('/activate', '')).toBe('consent');
	});

	it('forces a colour scheme for previews', () => {
		expect(forceScheme('@media (prefers-color-scheme: dark){a{}}', 'dark')).toBe('@media (min-width: 0px){a{}}');
		expect(forceScheme('@media (prefers-color-scheme: dark){a{}}', 'light')).toBe('@media (max-width: 0px){a{}}');
	});

	it('keeps the theme on same-origin redirects only', () => {
		expect(carryThemeOnLocation('/password/authorize?x=1', BASE, 'nahas')).toBe('/password/authorize?x=1&theme=nahas');
		expect(carryThemeOnLocation('https://app.example/cb?code=1', BASE, 'nahas')).toBe('https://app.example/cb?code=1');
	});
});

describe('theme fallback order', () => {
	const published = (ids: string[]) => (id: string) => ids.includes(id);
	it('requested, then the client default, then the Auth default, then Fawanees', () => {
		const all = published(['a', 'b', 'c']);
		expect(chooseTheme({ requested: 'a', clientDefault: 'b', authDefault: 'c' }, all)).toEqual({ id: 'a', source: 'requested' });
		expect(chooseTheme({ requested: 'zz', clientDefault: 'b', authDefault: 'c' }, all)).toEqual({ id: 'b', source: 'client' });
		expect(chooseTheme({ requested: null, clientDefault: 'gone', authDefault: 'c' }, all)).toEqual({ id: 'c', source: 'auth' });
		expect(chooseTheme({ requested: 'zz', clientDefault: null, authDefault: 'gone' }, all)).toEqual({ id: 'fawanees', source: 'builtin' });
	});
});

describe('sanitizeSvg', () => {
	it('drops scripts, handlers and outside links', () => {
		const out = sanitizeSvg(
			'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><a href="https://evil.example"><rect width="1" height="1"/></a><use href="#x"/><image href="https://evil.example/a.png"/></svg>'
		)!;
		expect(out).not.toMatch(/onload|<script|evil\.example|<image/i);
		expect(out).toContain('<use href="#x"');
	});

	it('leaves no comment openers or script schemes after nested tricks', () => {
		const out = sanitizeSvg(
			'<svg><!<!-- x -->-- <script>alert(1)</script --><style>a{b:java<!-- -->script:x;c:vbscript:y;d:data:z;e:expres<!-- -->sion(1)}</style><rect/></svg>'
		)!;
		expect(out).not.toMatch(/<!--|<script|javascript:|vbscript:|data:|expression\(/i);
		expect(out).toContain('<rect');
	});

	it('keeps CDATA styles and drops comments, doctype and processing instructions', () => {
		const out = sanitizeSvg(
			'<?xml version="1.0"?><!DOCTYPE svg><svg><style><![CDATA[ .a > .b { fill: red } ]]></style><!-- <script>alert(1)</script> --><?pi x?><g class="a"><rect class="b"/></g></svg>'
		)!;
		expect(out).toBe('<svg><style> .a > .b { fill: red } </style><g class="a"><rect class="b"/></g></svg>');
	});
});

describe('zip', () => {
	it('round-trips a package as <id>/theme.json + assets/', async () => {
		const pkg = fawanees();
		const zip = packageToZip({ theme: pkg.theme as AuthThemeJson, assets: await files(pkg) });
		const back = await zipToPackage(zip);
		expect(back.theme).toEqual(pkg.theme);
		expect(Object.keys(back.assets).sort()).toEqual(Object.keys(pkg.assets).sort());
	});
});

describe('email theme', () => {
	it('leaves the email unchanged without a theme and keeps only safe values', () => {
		const data = { code: '123456', email: 'a@example.com' } as never;
		expect(getVerificationCodeTemplate(data, {})).toBe(getVerificationCodeTemplate(data));
		const themed = getVerificationCodeTemplate(data, { background: '#ffffff', text: 'red;}body{x', buttonBackground: '#123456' });
		expect(themed).toContain('background:#ffffff');
		expect(themed).not.toContain('red;}body{x');
	});
});
