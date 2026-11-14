/**
 * Design audit of Auth #426 / issue #427: the sign-in card's "or" divider and ghost (secondary)
 * buttons follow the theme's tokens (OpenAuth derived them from the page background: white on a
 * light card, navy on a navy card), the passkey block is inset like the form, and the staff
 * passkey card isolates the email address in Arabic.
 */
import { describe, expect, it } from 'vitest';
import { BUILTIN_IDS, builtinPackage, compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { compileTheme, OPENAUTH_FIXED_CSS } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { contrastRatio } from '../../../../packages/ui/src/theme-packages/contrast.ts';
import { renderAddPasskeyPage, type AddPasskeyPage } from '../passkeys/pages';

const BASE = 'https://auth.example';
const PRIMARY_TEXT_RULE = ':root [data-component="button"]:not([data-color="ghost"]){color:var(--fanous-c-button-primary-text,var(--fanous-color-on-primary))}';

function schemeVars(tokensCss: string, mode: 'light' | 'dark'): Record<string, string> {
	const block = tokensCss.match(new RegExp(`prefers-color-scheme:${mode}\\)\\{:root\\{([^}]+)\\}`))?.[1] ?? '';
	return Object.fromEntries([...block.matchAll(/(--fanous-[a-z-]+):\s*([^;]+)/g)].map((m) => [m[1], m[2].trim()]));
}

async function renderMemberCard(locale: AddPasskeyPage['locale'], theme: AddPasskeyPage['theme']) {
	return (await renderAddPasskeyPage({
		locale,
		lang: locale,
		theme,
		mode: 'card',
		staff: false,
		needsCode: false,
		autoContinue: true,
		email: 'maryam.siddiqui@example.com',
		continueUrl: 'https://profile.example/callback',
	})).text();
}

describe('sign-in card contrast', () => {
	it.each(BUILTIN_IDS)('%s: divider, filled and ghost buttons use the theme tokens', (id) => {
		const { openauth, tokensCss } = compileBuiltin(id, BASE)!;
		const css = openauth.css;
		expect(css).toContain(OPENAUTH_FIXED_CSS);
		expect(OPENAUTH_FIXED_CSS).toContain('[data-component="divider"]{color:var(--fanous-color-text-secondary');
		expect(OPENAUTH_FIXED_CSS).toContain('border-top-color:var(--fanous-color-outline');
		expect(OPENAUTH_FIXED_CSS).toContain(PRIMARY_TEXT_RULE);
		expect(OPENAUTH_FIXED_CSS).toMatch(/:root \[data-component="button"\]\[data-color="ghost"\]\{background:var\(--fanous-c-button-secondary-bg/);

		for (const mode of ['light', 'dark'] as const) {
			const vars = schemeVars(tokensCss, mode);
			const label = vars['--fanous-c-button-primary-text'] || vars['--fanous-color-on-primary'];
			expect(contrastRatio(label, vars['--fanous-color-primary']), `${id} ${mode} primary`).toBeGreaterThanOrEqual(4.5);
			expect(contrastRatio(label, vars['--fanous-color-primary-hover']), `${id} ${mode} primary hover`).toBeGreaterThanOrEqual(4.5);
		}
	});

	it.each([
		['fawanees', 'en'],
		['fawanees', 'ar'],
		['classic', 'en'],
	] as const)('passkey offer + continue card (%s, %s): both filled buttons share the same text-only rule', async (themeId, locale) => {
		const theme = compileBuiltin(themeId, BASE)!.openauth;
		const html = await renderMemberCard(locale, theme);
		expect(html).toMatch(/<button type="button" data-component="button" data-action="add"[\s>]/);
		expect(html).toMatch(/<button type="button" data-component="button" data-action="done" hidden>/);
		expect(html).not.toMatch(/data-action="add"[^>]*data-color="ghost"/);
		expect(html).not.toMatch(/data-action="done"[^>]*data-color="ghost"/);
		expect(html).toContain(PRIMARY_TEXT_RULE);
	});

	it('stored theme package without x-auth button section rules still gets readable filled button labels', async () => {
		const pkg = structuredClone(builtinPackage('fawanees')!);
		const base = pkg.theme['x-auth']?.sections?.base;
		if (base) {
			delete base['button.background'];
			delete base['button.text'];
			delete base['button.hover'];
			delete base['button.radius'];
		}
		const compiled = compileTheme(pkg, { assetUrl: (_p, hash) => `${BASE}/themes/assets/${hash}` });
		const html = await renderMemberCard('en', compiled.openauth);
		const oklchIdx = html.indexOf('oklch(');
		const pinnedIdx = html.indexOf(PRIMARY_TEXT_RULE);
		expect(oklchIdx).toBeGreaterThan(-1);
		expect(pinnedIdx).toBeGreaterThan(oklchIdx);
	});

	it('the passkey block is inset like the form (card content padding)', () => {
		const css = compileBuiltin('fawanees', BASE)!.openauth.css;
		const rule = css.split('\n').find((line) => line.includes('padding-inline') && line.includes('[data-component="form-footer"]'));
		expect(rule).toContain('[data-passkey]');
	});

	it('the links under a form: flush inside the sign-in form, never split, stacked when they don\'t fit', () => {
		const css = compileBuiltin('fawanees', BASE)!.openauth.css;
		// after the slot rules, so the nested footer's own inset is really dropped
		expect(css.indexOf('[data-component="form"] [data-component="form-footer"]{padding-inline:0}')).toBeGreaterThan(css.indexOf('[data-component="form-footer"], [data-passkey]'));
		expect(OPENAUTH_FIXED_CSS).toContain('[data-component="form-footer"]{flex-wrap:wrap;row-gap:.5rem}');
		expect(OPENAUTH_FIXED_CSS).toContain('[data-component="form-footer"] [data-component="link"]{white-space:nowrap}');
	});
});

describe('staff passkey card: the code step', () => {
	const page = (locale: 'en' | 'ar') =>
		renderAddPasskeyPage({ locale, mode: 'card', staff: true, needsCode: true, email: 'yusuf.rahman@alummahnow.net', continueUrl: 'https://profile.example/callback', autoContinue: true, lang: locale }).then((r) => r.text());

	it.each(['en', 'ar'] as const)('isolates the email address left to right (%s)', async (locale) => {
		const html = await page(locale);
		expect(html).toContain('<bdi dir="ltr">yusuf.rahman@alummahnow.net</bdi>');
	});

	it('the Arabic sentence keeps its words around the address and ends with its full stop', async () => {
		const html = await page('ar');
		expect(html).toContain('سنرسل رمزًا من ٦ أرقام إلى <bdi dir="ltr">yusuf.rahman@alummahnow.net</bdi>.');
	});

	it('the code step has its own spacing and the title reads as a heading', async () => {
		const html = await page('en');
		expect(html).toContain('[data-page="passkey"] [data-slot="step-body"] { grid-column:2; display:flex; flex-direction:column; gap:.75rem;');
		expect(html).toContain('[data-page="passkey"] [data-component="title"] { margin:0; font-size:1.25rem; font-weight:600;');
	});
});
