/**
 * "Sign out of Al Ummah Now?" (logout CSRF guard, SSO audit 2026-11-10).
 *
 * Single sign-out is a GET so every app can start it with a link and the
 * front-channel hops can redirect through it. A request that did not come from
 * one of our apps (another site's link, image, script or frame) is not trusted
 * to sign the browser out: it gets this page, and only its same-origin form
 * POST signs out. Rendered in openauth's sign-in Layout, in the page's
 * language (en/ar from `?lang=` only). Never a browser prompt.
 */
import { html } from 'hono/html';
import { brandedLayout, type PageTheme } from './branded-layout';
import { BRAND, perBrand } from '../../../../packages/ui/src/brand/index.ts';

type Locale = 'en' | 'ar';

const COPY: Record<Locale, { title: string; message: string; signOut: string; stay: string }> = perBrand(() => ({
	en: {
		title: `Sign out of ${BRAND.name.en}?`,
		message: `You will be signed out of every ${BRAND.name.en} app on this browser.`,
		signOut: 'Sign out',
		stay: 'Stay signed in',
	},
	ar: {
		title: `تسجيل الخروج من ${BRAND.name.ar}؟`,
		message: `سيتم تسجيل خروجك من كل تطبيقات ${BRAND.name.ar} على هذا المتصفح.`,
		signOut: 'تسجيل الخروج',
		stay: 'البقاء مسجلاً',
	},
}));

/** A native app's sign-out (#310): the POST validates the app URI against this client again. */
export interface SignOutNativeReturn {
	clientId: string | null;
	state: string | null;
}

export async function renderSignOutConfirmPage(locale: string, returnTo: string, theme: PageTheme, native?: SignOutNativeReturn): Promise<Response> {
	const lang: Locale = locale === 'ar' ? 'ar' : 'en';
	const t = COPY[lang];
	// hono/html escapes every interpolated value (returnTo included)
	const body = html`<form data-component="form" data-page="sign-out-confirm" method="post" action="/logout?lang=${lang}">
		<h1 data-component="title">${t.title}</h1>
		<p data-component="description">${t.message}</p>
		<input type="hidden" name="return" value="${returnTo}" />
		${native?.clientId ? html`<input type="hidden" name="client_id" value="${native.clientId}" />` : ''}
		${native?.clientId && native.state ? html`<input type="hidden" name="state" value="${native.state}" />` : ''}
		<button data-component="button" type="submit" data-action="sign-out">${t.signOut}</button>
		<a data-component="link" href="${returnTo}" data-action="stay">${t.stay}</a>
	</form>`;
	const page = brandedLayout({ theme, locale: lang, children: body });
	return new Response(`<!DOCTYPE html>${await page.toString()}`, {
		status: 200,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'Content-Language': lang,
			'Cache-Control': 'no-store',
		},
	});
}
