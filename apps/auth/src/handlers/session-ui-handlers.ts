/**
 * @fileoverview Session UI handlers
 *
 * Handles session management UI pages:
 * - /settings/sessions - User's session management page
 * - /admin/sessions/dashboard - Admin sessions dashboard
 */

import { logger } from '../logger';
import { getUserSession } from '../session';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { BRAND } from '../../../../packages/ui/src/brand/index.ts';
import { getAuditEmitter } from '../audit-emitter';
import { AuditEventSeverity, AuditEventType, createAuditEvent } from '../audit-events';
import { coarseAgent } from '../passkeys/agent';
import { signedInAccount, type SignedInAccount } from '../passkeys/session';
import { getClientIP } from '../rate-limit';
import { endDevice, listDevices, type DevicesEnv } from '../revocation/devices';
import { parseAccessTtl } from '../revocation/token-gate';
import { renderAdminSessionsDashboard } from '../ui/admin-sessions';
import { renderSessionsPage, SESSIONS_RESULTS, sessionsPath, type SessionsResult } from '../ui/sessions-page';
import { addSecurityHeaders } from '../utils/security-headers';
import { uiLocale, type UiLocale } from '../ui/confirm-dialog';

interface SessionUIEnv extends DevicesEnv {
	PROFILE_APP_URL?: string;
	SESSION_SECRET?: string;
	ACCESS_TOKEN_TTL?: string;
}

export interface SettingsSessionsContext {
	request: Request;
	env: SessionUIEnv;
	ctx: ExecutionContext;
	requestId: string;
	theme?: Theme;
}

/** The profile app's sign-in, which comes back here (its /settings/sessions leads to this page). */
function signInUrl(env: SessionUIEnv, locale: UiLocale): string {
	return `${profileUrl(env)}/login?return=${encodeURIComponent(sessionsPath(locale))}`;
}

const profileUrl = (env: SessionUIEnv) => (env.PROFILE_APP_URL || BRAND.hosts.auth.profile.production).replace(/\/$/, '');

const redirect = (status: 302 | 303, location: string) => new Response(null, { status, headers: { Location: location, 'Cache-Control': 'no-store' } });

/**
 * /settings/sessions - "Sessions and devices", the signed-in person's own sign-ins.
 *
 * GET  the page. POST (from the page only) `action=device&device=<id>` signs one device out,
 * `action=others` every device but this one; both answer 303 to the page, which says what happened.
 */
export async function handleSettingsSessions(rctx: SettingsSessionsContext): Promise<Response> {
	const { request, env } = rctx;
	const locale = uiLocale(request);
	const url = new URL(request.url);
	if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
		return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
	}
	// Only our own page may sign devices out (CSRF), as for /logout
	if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
		return new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });
	}
	const account = await signedInAccount(request, env);
	if (!account) {
		// The POST goes through the page: a form's redirects stay on this host
		return request.method === 'POST' ? redirect(303, sessionsPath(locale)) : redirect(302, signInUrl(env, locale));
	}
	if (request.method === 'POST') return redirect(303, sessionsPath(locale, await signOutDevices(rctx, account)));

	const done = SESSIONS_RESULTS.find((r) => r === url.searchParams.get('done'));
	return renderSessionsPage({
		devices: await listDevices(env, account.userId, account.browserSessionId),
		locale,
		theme: rctx.theme,
		accountUrl: `${profileUrl(env)}/${locale === 'ar' ? '?lang=ar' : ''}`,
		accessTtlSeconds: parseAccessTtl(env.ACCESS_TOKEN_TTL),
		timeZone: (request.cf as { timezone?: string } | undefined)?.timezone,
		done,
	});
}

/** Ends the devices the form names, looked up in the signed-in person's own list: nobody else's can be reached. */
async function signOutDevices(rctx: SettingsSessionsContext, account: SignedInAccount): Promise<SessionsResult> {
	const { request, env } = rctx;
	const form = await request.formData().catch(() => new FormData());
	const action = form.get('action');
	const wanted = form.get('device');
	const others = (await listDevices(env, account.userId, account.browserSessionId)).filter((d) => !d.current);
	const targets = action === 'others' ? others : action === 'device' ? others.filter((d) => d.id === wanted) : [];
	if (action !== 'others' && !targets.length) return 'gone';

	let failed = false;
	for (const device of targets) {
		try {
			await endDevice(env, account.userId, device);
		} catch (error) {
			failed = true;
			logger.error('[sessions] A device could not be signed out', { userId: account.userId, error: error instanceof Error ? error.message : String(error) });
			continue;
		}
		const agent = coarseAgent(device.userAgent);
		rctx.ctx.waitUntil(
			getAuditEmitter()
				.emit(
					createAuditEvent(AuditEventType.USER_TOKENS_REVOKED, {
						severity: AuditEventSeverity.WARNING,
						userId: account.userId,
						ipAddress: getClientIP(request),
						userAgent: request.headers.get('User-Agent'),
						requestId: rctx.requestId,
						metadata: {
							action: action === 'others' ? 'account.sign_out_other_devices' : 'account.sign_out_device',
							device: device.id,
							browser: agent.browser,
							os: agent.os,
						},
					})
				)
				.catch(() => undefined)
		);
	}
	if (failed) return 'failed';
	return action === 'others' ? 'others' : 'device';
}

/**
 * Handle /admin/sessions/dashboard - Admin sessions dashboard
 *
 * @param request - The incoming request
 * @param env - Environment bindings
 * @param isProduction - Whether running in production
 * @returns HTML response with admin dashboard
 */
export async function handleAdminSessionsDashboard(
	request: Request,
	env: SessionUIEnv,
	isProduction: boolean
): Promise<Response> {
	const url = new URL(request.url);

	// Verify admin access
	const session = await getUserSession(request, env.AUTH_STORAGE);
	if (!session?.user) {
		return Response.redirect(`${url.origin}/`, 302);
	}

	// TODO: Check admin role properly
	// For now, render the dashboard with empty data (API endpoint populates real data)
	const html = renderAdminSessionsDashboard({
		stats: {
			totalSessions: 0,
			activeSessions: 0,
			loginsLast24h: 0,
			deviceBreakdown: { desktop: 0, mobile: 0, tablet: 0, unknown: 0 },
		},
		suspicious: { multipleIPsInShortTime: [], failedThenSuccessfulLogins: [] },
		sessions: [],
		filters: {},
		userBaseUrl: '/admin/users',
		actionBaseUrl: '/admin/sessions',
	});

	return addSecurityHeaders(
		new Response(html, {
			headers: { 'Content-Type': 'text/html; charset=utf-8' },
		}),
		isProduction
	);
}
