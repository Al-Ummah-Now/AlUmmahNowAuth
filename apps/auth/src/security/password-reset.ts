/**
 * The end of Forgot password: the new password is saved, and the sign-in page says so.
 *
 * - `allowed`: only an account that could sign in with it gets the new password: otherwise nothing is
 *   saved, and a suspended one gets the page sign-in would show. An account without a password gets
 *   its first one here, as from "Add a password" (docs/USER_INVITES.md).
 * - `changed`: the audit entry comes before the sign-out, so it is there when that fails. Failed sign-ins
 *   from before no longer count: someone locked out can sign in with the new password.
 * - The person then signs in as usual, so an invited account is claimed, and every refusal and audit
 *   entry of a sign-in applies, in one place (handlers/auth-handlers.ts onSuccess).
 * - The sign-in page may be some redirects away (the reset can return to an app), so what it says
 *   travels in a short-lived cookie, shown once.
 */
import { html } from 'hono/html';
import { FormAlert } from '@al-ummah-now/openauth/ui/form';
import { getLocaleFromRequest } from '@al-ummah-now/openauth/ui/i18n';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { currentTenantId } from '../../../../packages/tenancy/src/index.ts';
import { getAuditEmitter } from '../audit-emitter';
import { AuditEventSeverity, AuditEventType, createAuditEvent } from '../audit-events';
import type { UserServiceLike } from '../handlers/auth-handlers';
import { logger } from '../logger';
import { isPlatformAccountId } from '../platform/desk';
import { renderAccountSuspendedPage } from '../ui/account-suspended-page';
import { RESET_RESULT } from '../ui/copy';
import { accountStateOf, isRefusedAccountState, readAccountState } from './account-status';
import { clearLoginFailures } from './password-attempts';
import { flagSystemAccountAttempt, isSystemUser, type SystemAccountEnv } from './system-accounts';

const COOKIE = 'password_reset_result';
/** Long enough for the redirects to the sign-in page. */
const COOKIE_SECONDS = 5 * 60;

export type ResetResult = keyof (typeof RESET_RESULT)['en'];

export interface PasswordResetContext {
	request: Request;
	env: SystemAccountEnv & { AUTH_DB: D1Database };
	ctx: ExecutionContext;
	requestId: string;
	userService: Pick<UserServiceLike, 'getUserByEmail'>;
	accountAllowed: (userId: string) => Promise<boolean>;
	signOut: (email: string, userId?: string) => Promise<unknown>;
	homeUrl: string;
	theme?: Theme;
}

/** One request's reset. A failed read throws, so nothing is saved on an error. */
export function passwordReset(reset: PasswordResetContext) {
	const { request, env, ctx, requestId } = reset;
	let firstPassword = false;
	let userId: string | undefined;
	let result: ResetResult | 'refused' | undefined;
	let accepted = false;

	async function check(email: string, first: boolean): Promise<'ok' | 'notSaved' | 'refused'> {
		const user = await reset.userService.getUserByEmail(currentTenantId(), email);
		if (!user) {
			// A password without an account row dates from before accounts were in D1; not one of a deleted account
			const deleted = first || (await env.AUTH_DB.prepare('SELECT 1 FROM users WHERE lower(email) = lower(?) LIMIT 1').bind(email).first());
			return deleted ? 'notSaved' : 'ok';
		}
		if (isSystemUser(user)) {
			flagSystemAccountAttempt(env, ctx, { userId: user.id, attempt: 'sign_in', detail: 'password_reset', request, requestId });
			return 'refused';
		}
		// An invited account becomes active when it signs in
		if (user.status !== 'invited') {
			const state = typeof user.status === 'string'
				? accountStateOf({ status: user.status, deleted_at: user.deleted_at ?? null })
				: await readAccountState(env.AUTH_DB, user.id);
			if (isRefusedAccountState(state)) return 'refused';
		}
		// Platform admins' accounts have no password; a paused tenant signs nobody in
		if (isPlatformAccountId(user.id) || !(await reset.accountAllowed(user.id))) return 'refused';
		userId = user.id;
		return 'ok';
	}

	return {
		/** PasswordProvider `allowPasswordChange`: may this email get the new password? */
		async allowed(email: string, { first }: { first: boolean }): Promise<boolean> {
			const answer = await check(email, first);
			firstPassword = first;
			accepted = answer === 'ok';
			if (!accepted) result = answer as Exclude<typeof answer, 'ok'>;
			return accepted;
		},

		/** PasswordProvider `onPasswordChanged`: the password is saved. Signs the account out everywhere (#437). */
		async changed(email: string): Promise<void> {
			result = 'saved';
			ctx.waitUntil(getAuditEmitter().emit(createAuditEvent(AuditEventType.PASSWORD_RESET_COMPLETED, {
				severity: AuditEventSeverity.INFO,
				userId: userId ?? null,
				ipAddress: request.headers.get('CF-Connecting-IP'),
				userAgent: request.headers.get('User-Agent'),
				requestId,
				metadata: { first_password: firstPassword },
			})));
			await clearLoginFailures(env.AUTH_DB, email).catch((error: unknown) => {
				logger.error('Failed sign-ins could not be cleared after a password reset', { userId, error: error instanceof Error ? error.message : String(error) });
			});
			await reset.signOut(email, userId);
		},

		/** The provider's redirect at the end, with what the sign-in page says; or the refusal's page. */
		async finish(response: Response): Promise<Response> {
			if (response.status !== 302) return response;
			// Save pressed twice: the other request saved it, and the browser shows only this answer
			if (!result && accepted && !new URL(response.headers.get('Location') ?? '', request.url).searchParams.has('error')) result = 'saved';
			if (!result) return response;
			if (result === 'refused') return renderAccountSuspendedPage(getLocaleFromRequest(request), reset.homeUrl, reset.theme);
			return withCookie(response, request, result, COOKIE_SECONDS);
		},
	};
}

function withCookie(response: Response, request: Request, value: string, maxAge: number): Response {
	const out = new Response(response.body, response);
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
	out.headers.append('Set-Cookie', `${COOKIE}=${value}; Path=/password/authorize; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`);
	return out;
}

/** The sign-in page says how the reset before it ended, once. */
export function showResetResult(response: Response, request: Request, lang: 'en' | 'ar'): Response {
	const value = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\w+)`).exec(request.headers.get('Cookie') ?? '')?.[1];
	if (!value || !(response.headers.get('Content-Type') ?? '').includes('text/html')) return response;
	const page = withCookie(response, request, '', 0);
	if (!Object.hasOwn(RESET_RESULT[lang], value) || request.method !== 'GET') return page;
	const result = value as ResetResult;
	const alert = String(html`<div role="status">${FormAlert({ message: RESET_RESULT[lang][result], color: result === 'saved' ? 'success' : 'danger' })}</div>`);
	return new HTMLRewriter()
		.on('form[data-component="form"]', {
			element(el) {
				el.prepend(alert, { html: true });
			},
		})
		.transform(page);
}
