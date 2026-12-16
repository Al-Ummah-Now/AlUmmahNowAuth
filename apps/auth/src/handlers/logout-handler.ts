/**
 * @fileoverview Single sign-out.
 *
 * One sign-in covers every app (web, profile, admin) through the shared
 * browser session (`__session`, D1 browser_sessions). Signing out of any app
 * therefore has to end that session, and also the local session each app
 * keeps (their access tokens live up to 30 days):
 *
 *   app /logout  -> clears its own session -> auth /logout?return=<app>/
 *   auth /logout -> revokes the D1 browser session, clears __session and the
 *                   legacy auth_session, then walks FRONTCHANNEL_LOGOUT_URLS:
 *                   <url>?next=<auth>/logout?step=i+1&return=...  (each app
 *                   clears its session and follows `next` back here)
 *                -> finally redirects to `return` when its origin is one of
 *                   our apps, otherwise to SIGN_IN_FALLBACK_URL.
 *
 * Logout CSRF: a request that did not come from one of our apps (another
 * site's link, image, script or frame: Sec-Fetch-Site cross-site, or a
 * Sec-Fetch-Dest other than document) gets the "Sign out?" page instead, and
 * only that page's same-origin POST signs out.
 *
 * Native apps (#310): `client_id` + `post_logout_redirect_uri` (or `return`)
 * naming one of that native client's registered app URIs
 * (security/native-logout-return.ts) ends the chain back in the app, with
 * `state` echoed. client_id and state ride along every front-channel hop and the
 * app URI is validated again on each one. A navigation the app itself opened in
 * the system browser (Sec-Fetch-Site none or absent, or an Android Custom Tab's
 * `Referer: android-app://...`, which no website can send) signs out at once; a
 * cross-site navigation from a website still gets the "Sign out?" page, which
 * then returns to the app.
 */

import { BRAND, type Brand } from '../../../../packages/ui/src/brand/index.ts';
import { logger } from '../logger';
import { getUserSession, deleteSession, clearSessionCookie } from '../session';
import { getClientIP } from '../rate-limit';
import { getAuditEmitter } from '../audit-emitter';
import { createLogoutEvent } from '../audit-events';
import { trackEvent } from '../utils/analytics';
import { addSecurityHeaders } from '../utils/security-headers';
import { sessionCookieKey } from '../utils/session-secret';
import { signInFallbackUrl } from '../utils/sign-in-restart';
import { D1SessionAdapter } from '../adapters/session-adapter';
import { parseCookie, decryptSessionCookie } from '@al-ummah-now/openauth/session/cookie';
import { clearSessionCookieHeader } from '@al-ummah-now/openauth/session/middleware';
import { getLocaleFromRequest } from '@al-ummah-now/openauth/ui/i18n';
import { openauthThemeFor } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { signInFavicon } from '../themes/favicon';
import { requestedTheme } from '../themes/pages';
import { assetBaseOf, resolveRequestTheme } from '../themes/runtime';
import { ThemeStore } from '../themes/store';
import { renderSignOutConfirmPage } from '../ui/sign-out-confirm-page';
import { isSiteReturnUrl, type SiteRedirectEnv } from '../utils/site-redirects';
import { MAX_LOGOUT_STATE, nativeLogoutReturn, withLogoutState } from '../security/native-logout-return';

const SESSION_COOKIE = '__session';
const MAX_STEPS = 10;

interface LogoutEnv extends SiteRedirectEnv {
	AUTH_STORAGE: KVNamespace;
	AUTH_DB?: D1Database;
	AUTH_ANALYTICS?: AnalyticsEngineDataset;
	SESSION_SECRET?: string;
	FRONTCHANNEL_LOGOUT_URLS?: string;
	SIGN_IN_FALLBACK_URL?: string;
	PROFILE_APP_URL?: string;
}

interface LogoutContext {
	waitUntil: (promise: Promise<unknown>) => void;
}

function httpUrl(value: string): URL | null {
	try {
		const clean = value.trim();
		if (clean.length > 4096 || /[\s\\]/u.test(clean)) return null;
		const url = new URL(clean);
		return !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:') ? url : null;
	} catch {
		return null;
	}
}

/** Each app's front-channel logout endpoint, in order. Empty when the brand disables front-channel logout. */
export function frontChannelLogoutUrls(env: Pick<LogoutEnv, 'FRONTCHANNEL_LOGOUT_URLS'>, brand: Brand = BRAND): URL[] {
	if (!brand.services.frontChannelLogout) return [];
	return (env.FRONTCHANNEL_LOGOUT_URLS ?? '')
		.split(',')
		.map((s) => (s.trim() ? httpUrl(s) : null))
		.filter((u): u is URL => u !== null)
		.slice(0, MAX_STEPS);
}

/** Where sign-out ends: `return` if it is one of our apps, else the fallback. */
export function logoutReturnUrl(env: LogoutEnv, requested: string | null, authOrigin: string): string {
	const fallback = signInFallbackUrl(env);
	const target = requested ? httpUrl(requested) : null;
	if (!target) return fallback;
	const allowed = new Set<string>([authOrigin]);
	for (const u of frontChannelLogoutUrls(env)) allowed.add(u.origin);
	for (const v of [env.SIGN_IN_FALLBACK_URL, env.PROFILE_APP_URL]) {
		const u = v ? httpUrl(v) : null;
		if (u) allowed.add(u.origin);
	}
	return allowed.has(target.origin) ? target.toString() : fallback;
}

/** logoutReturnUrl, plus the pages of live scholar sites (their sign-out ends here). */
export async function logoutReturnUrlWithSites(env: LogoutEnv, requested: string | null, authOrigin: string, fetcher?: (u: string, i: RequestInit) => Promise<Response>): Promise<string> {
	const plain = logoutReturnUrl(env, requested, authOrigin);
	const target = requested ? httpUrl(requested) : null;
	if (!target || plain === target.toString()) return plain;
	return (await isSiteReturnUrl(env, target, fetcher)) ? target.toString() : plain;
}

/**
 * Whether a GET /logout must be confirmed on the page first: it was not a
 * top-level navigation started from our own sites. Browsers without
 * Fetch Metadata (no headers) are let through, as before.
 */
export function needsSignOutConfirmation(request: Request): boolean {
	const dest = request.headers.get('Sec-Fetch-Dest');
	if (dest && dest !== 'document') return true;
	return request.headers.get('Sec-Fetch-Site') === 'cross-site';
}

/**
 * A top-level navigation an Android app opened in a Custom Tab: Chrome sends the app
 * as `Referer: android-app://<package>/`. Pages cannot set Referer, so no website can
 * send this. Only consulted for a validated native client's sign-out.
 */
export function isAndroidAppNavigation(request: Request): boolean {
	const dest = request.headers.get('Sec-Fetch-Dest');
	if (dest && dest !== 'document') return false;
	const mode = request.headers.get('Sec-Fetch-Mode');
	if (mode && mode !== 'navigate') return false;
	return /^android-app:\/\/[a-z][a-z0-9_]*(\.[a-z0-9_]+)+\/?$/iu.test(request.headers.get('Referer') ?? '');
}

/** Where this sign-out ends: a validated native app URI, or the web rules. */
interface LogoutTarget {
	/** Where the chain ends, before `state` */
	returnTo: string;
	/** The native client the app URI was validated against (null on the web rules) */
	clientId: string | null;
	state: string | null;
}

/** One value of a parameter given at most once (a repeated one is ignored). */
function single(params: { getAll(name: string): (string | File)[] }, name: string): string | null {
	const all = params.getAll(name);
	return all.length === 1 && typeof all[0] === 'string' ? all[0] : null;
}

async function logoutTarget(
	env: LogoutEnv,
	params: { getAll(name: string): (string | File)[] },
	authOrigin: string,
): Promise<LogoutTarget> {
	const requested = single(params, 'post_logout_redirect_uri') ?? single(params, 'return');
	const clientId = single(params, 'client_id');
	const native = await nativeLogoutReturn(env.AUTH_DB, clientId, requested);
	if (native) {
		const state = single(params, 'state');
		return { returnTo: native, clientId, state: state && state.length <= MAX_LOGOUT_STATE ? state : null };
	}
	return { returnTo: await logoutReturnUrlWithSites(env, requested, authOrigin), clientId: null, state: null };
}

/** The shared browser session (`__session`) this request carries, if any. */
export async function browserSessionRef(
	request: Request,
	env: Pick<LogoutEnv, 'SESSION_SECRET'>
): Promise<{ sid: string; tid: string } | null> {
	const cookie = parseCookie(request.headers.get('Cookie'), SESSION_COOKIE);
	if (!cookie) return null;
	const payload = await decryptSessionCookie(cookie, sessionCookieKey(env));
	return payload ? { sid: payload.sid, tid: payload.tid } : null;
}

/** Ends the shared browser session (all accounts in it) in D1. */
async function revokeBrowserSession(request: Request, env: LogoutEnv): Promise<boolean> {
	if (!env.AUTH_DB) return false;
	const ref = await browserSessionRef(request, env);
	if (!ref) return false;
	return new D1SessionAdapter(env.AUTH_DB).revokeSpecificSession(ref.sid, ref.tid);
}

export async function handleLogout(
	request: Request,
	env: LogoutEnv & Pick<Env, 'AUTH_DB' | 'AUTH_THEMES' | 'OPENAUTH_ISSUER' | 'ENVIRONMENT'>,
	ctx: LogoutContext,
	requestId: string,
	isProduction: boolean
): Promise<Response> {
	const url = new URL(request.url);
	let step = Math.min(Math.max(parseInt(url.searchParams.get('step') ?? '0', 10) || 0, 0), MAX_STEPS);
	let target: LogoutTarget;

	if (request.method === 'POST') {
		// Only the confirmation page's own form (same origin) may sign out with a POST
		if (request.headers.get('Origin') !== url.origin) {
			ctx.waitUntil(logger.finalizeRequest());
			return addSecurityHeaders(new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } }), isProduction);
		}
		const form = await request.formData().catch(() => null);
		target = await logoutTarget(env, form ?? new URLSearchParams(), url.origin);
		step = 0;
	} else if (request.method !== 'GET' && request.method !== 'HEAD') {
		ctx.waitUntil(logger.finalizeRequest());
		return addSecurityHeaders(new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } }), isProduction);
	} else {
		target = await logoutTarget(env, url.searchParams, url.origin);
		if (needsSignOutConfirmation(request) && !(target.clientId && isAndroidAppNavigation(request))) {
			logger.info('Sign-out not started by our apps: asking on the page', {
				site: request.headers.get('Sec-Fetch-Site'),
				dest: request.headers.get('Sec-Fetch-Dest'),
				nativeClient: target.clientId !== null,
			});
			ctx.waitUntil(logger.finalizeRequest());
			const { compiled } = await resolveRequestTheme(new ThemeStore(env.AUTH_DB, env.AUTH_THEMES), {
				requested: requestedTheme(url),
				clientId: target.clientId,
				assetBase: assetBaseOf(env, url),
			});
			const theme = { ...openauthThemeFor(compiled), favicon: signInFavicon(compiled, env.ENVIRONMENT) };
			const page = await renderSignOutConfirmPage(getLocaleFromRequest(request), target.returnTo, theme, {
				clientId: target.clientId,
				state: target.state,
			});
			return addSecurityHeaders(page, isProduction);
		}
	}
	const { returnTo } = target;

	const headers = new Headers();
	if (step === 0) {
		// Legacy auth_session (KV) + audit
		const session = await getUserSession(request, env.AUTH_STORAGE);
		const userId = session?.user?.id;
		await deleteSession(request, env.AUTH_STORAGE);

		let revoked = false;
		try {
			revoked = await revokeBrowserSession(request, env);
		} catch (error) {
			logger.error('Could not revoke the browser session on logout', { error: String(error) });
		}
		logger.info('User logged out', { browserSessionRevoked: revoked });

		if (userId) {
			const clientIP = getClientIP(request);
			ctx.waitUntil(
				getAuditEmitter().emit(
					createLogoutEvent(userId, {
						ipAddress: clientIP,
						userAgent: request.headers.get('User-Agent') ?? undefined,
						requestId,
					})
				)
			);
			trackEvent(env, {
				event: 'logout',
				userId,
				ipAddress: clientIP,
				userAgent: request.headers.get('User-Agent') ?? undefined,
				success: true,
			});
		}
	}
	// Clear the cookies on every step (cheap, and covers a cookie re-set mid-chain)
	const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
	// Not Secure on localhost, matching how the issuer set it there (WebKit ignores Secure cookies over http)
	headers.append('Set-Cookie', clearSessionCookieHeader(SESSION_COOKIE, undefined, !isLocalhost));
	headers.append('Set-Cookie', clearSessionCookie(isLocalhost));
	headers.set('Cache-Control', 'no-store');

	// Front-channel: let the next app clear its own session, then come back
	const apps = frontChannelLogoutUrls(env);
	let location = withLogoutState(returnTo, target.state);
	if (step < apps.length) {
		const next = new URL('/logout', url.origin);
		next.searchParams.set('step', String(step + 1));
		next.searchParams.set('return', returnTo);
		// The next hop validates the app URI against this client again
		if (target.clientId) next.searchParams.set('client_id', target.clientId);
		if (target.state) next.searchParams.set('state', target.state);
		const app = new URL(apps[step]);
		app.searchParams.set('next', next.toString());
		location = app.toString();
	}
	headers.set('Location', location);

	ctx.waitUntil(logger.finalizeRequest());
	return addSecurityHeaders(new Response(null, { status: 302, headers }), isProduction);
}
