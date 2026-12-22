/**
 * Admin live preview: the real Auth pages, rendered by the same OpenAuth page
 * renderers and the same decoration as sign-in, for a theme that may be an
 * unsaved draft. Forms are inert (the admin shows them in a sandboxed frame).
 */
import { BRAND } from '../../../../packages/ui/src/brand/index.ts';
import { PasswordUI } from '@al-ummah-now/openauth/ui/password';
import { DevicePage } from '@al-ummah-now/openauth/ui/device';
import { decorateHtml, forceScheme, type AuthPage } from '../../../../packages/ui/src/auth-theme/decorate.ts';
import { openauthThemeFor } from '../../../../packages/ui/src/auth-theme/compile.ts';
import type { CompiledTheme, Scheme } from '../../../../packages/ui/src/auth-theme/types.ts';
import { renderHomePage } from '../../../profile/src/page';
import { appsForUser } from '../../../profile/src/apps';
import { renderAccountSelector } from '../ui/select-account';
import { PASSWORD_COPY } from '../ui/copy';
import { addCodeResend } from '../ui/password-pages';

export const PREVIEW_PAGES = ['sign-in', 'register', 'code', 'reset', 'consent', 'account-switcher', 'profile'] as const;
export type PreviewPage = (typeof PREVIEW_PAGES)[number];

export interface PreviewOptions {
	page: PreviewPage;
	lang: 'en' | 'ar';
	scheme: Scheme;
	issuer: string;
	profileUrl: string;
}

const SAMPLE_EMAIL = 'amina@example.com';

export async function renderPreview(compiled: CompiledTheme, opts: PreviewOptions): Promise<string> {
	const { lang, scheme, page } = opts;
	const direction = lang === 'ar' ? 'rtl' : 'ltr';
	// The first photo, so the preview doesn't change on every keystroke
	const theme = openauthThemeFor(compiled, () => 0);
	const render = { theme, locale: lang, direction } as const;
	const req = new Request(`${opts.issuer}/password/authorize?lang=${lang}&auth_flow=preview`);
	// The live pages' header (AlUmmahNow docs/design/NAV.md "Header")
	const header = { lang, url: new URL(req.url), home: opts.profileUrl };

	if (page === 'profile') {
		const html = renderHomePage({
			locale: lang,
			apps: appsForUser(['user', 'admin'], 'production', lang),
			user: { id: 'usr_preview', email: SAMPLE_EMAIL, roles: ['user'] },
			authServerUrl: opts.issuer,
			appUrl: opts.profileUrl,
			clientId: 'preview',
			theme: { id: compiled.id, css: compiled.tokensCss },
		});
		return inert(forceScheme(html, scheme));
	}

	if (page === 'account-switcher') {
		const html = renderAccountSelector({
			accounts: [
				{ userId: 'usr_1', email: SAMPLE_EMAIL, name: 'Amina', lastUsed: new Date().toISOString(), isActive: true },
				{ userId: 'usr_2', email: 'yusuf@example.com', name: 'Yusuf', lastUsed: new Date().toISOString(), isActive: false },
			] as never,
			clientId: 'preview',
			clientName: BRAND.name.en,
			redirectUri: `${opts.profileUrl}/callback`,
			allowAddAccount: true,
			locale: lang,
		});
		return inert(decorateHtml(html, compiled, { page: 'account-switcher', forceScheme: scheme, header }));
	}

	let response: Response;
	let kind: AuthPage;
	const ui = PasswordUI({ sendCode: async () => {}, copy: { ...PASSWORD_COPY[lang] } });
	switch (page) {
		case 'register':
			response = await ui.register(req, { type: 'start' }, undefined, undefined, render);
			kind = 'register';
			break;
		case 'code':
			response = await ui.register(req, { type: 'code', code: '000000', email: SAMPLE_EMAIL, password: 'x' } as never, undefined, undefined, render);
			response = addCodeResend(response, { lang, url: req.url, sent: false });
			kind = 'code';
			break;
		case 'reset':
			response = await ui.change(req, { type: 'start', redirect: '/password/authorize' }, undefined, undefined, render);
			kind = 'reset';
			break;
		case 'consent':
			response = DevicePage(lang, { page: 'confirm', userCode: 'ABCDEFGH', appName: `${BRAND.name.en} TV`, csrf: 'preview' }, { theme });
			kind = 'consent';
			break;
		default:
			response = await ui.login(req, undefined, undefined, render);
			kind = 'sign-in';
	}
	return inert(decorateHtml(await response.text(), compiled, { page: kind, forceScheme: scheme, header }));
}

/**
 * No scripts, no form posts: the frame shows the page only. Script elements are removed with their
 * contents. They used to become <template>s, but a template's contents are parsed as HTML: the
 * shared header's PAGE_MODE_SCRIPT (`i<rules.length`…) then swallowed the rest of the document,
 * and since 2026-11-14 the builder preview showed no sign-in form (Auth QA themes.spec.ts:72).
 */
export function inert(html: string): string {
	// Scan, not regex removal: drop each <script …>…</script …> element; an unclosed one drops the
	// rest of the page, as a browser would have treated it as script. Then any "<" that still starts
	// a script tag is escaped. The frame is also sandbox="" with a CSP that allows no script at all.
	const lower = html.toLowerCase();
	let out = '';
	let at = 0;
	for (;;) {
		const open = lower.indexOf('<script', at);
		if (open < 0) {
			out += html.slice(at);
			break;
		}
		out += html.slice(at, open);
		const close = lower.indexOf('</script', open);
		if (close < 0) break;
		const end = lower.indexOf('>', close);
		at = end < 0 ? html.length : end + 1;
	}
	return out.replace(/<(?=\/?script)/gi, '&lt;');
}
