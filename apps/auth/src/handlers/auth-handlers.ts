/**
 * @fileoverview Authentication handlers for OpenAuth callbacks
 *
 * Contains the onSuccess callback and related authentication logic
 * that is called after successful password verification.
 */

import { currentTenantId } from '../../../../packages/tenancy/src/index.ts';
import { logger } from '../logger';
import { getClientIP, RATE_LIMIT_PERIOD_SECONDS } from '../rate-limit';
import { getAuditEmitter } from '../audit-emitter';
import { createLoginSuccessEvent, createLoginFailedEvent } from '../audit-events';
import { trackEvent } from '../utils/analytics';
import { sinkDecision, sinkKey, storeSinkCode, markRunUser, type RunUsersEnv } from '../utils/e2e-sink';
import { CODE_TTL_SECONDS, replaceCode, reserveCode } from '../security/password-attempts';
import { MOST_CODES_PER_DAY, signUpIn, takeResetCode, takeSignUpCode } from '../security/sign-up-codes';
import type { RBACServiceImpl } from '@al-ummah-now/openauth/rbac/index';
import { Storage, type StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import type { PasswordSendCodeError } from '@al-ummah-now/openauth/provider/password';
import { getLocaleFromRequest } from '@al-ummah-now/openauth/ui/i18n';
import { accountStateOf, isRefusedAccountState, readAccountState, type AccountState } from '../security/account-status';
import { recordRateLimitDenial, type PasswordSignInFailure } from '../security/bounded-audit';
import { endBrowserSignIns } from '../revocation/lifecycle';
import { renderAccountSuspendedPage } from '../ui/account-suspended-page';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { claimInvitedAccount } from '../invites/service';
import { AuditEventSeverity, AuditEventType } from '../audit-events';
import type { RequestTimer } from '../utils/request-timing';
import { passkeyDeadline } from '../passkeys/policy';
import { afterSignInCard } from '../passkeys/card';
import { flagSystemAccountAttempt, isSystemUser, type SystemAccountEnv } from '../security/system-accounts';
import { bootstrapSuperAdmin, type BootstrapAdminEnv } from '../security/bootstrap-admin';
import { isPlatformAccountId, type PlatformDesk } from '../platform/desk';
import { BRAND } from '../../../../packages/ui/src/brand/index.ts';
import { deliveryFailureOf, type DeliveryFailureReason } from '../email/delivery-failure';
import { reportAuthError, reportNeedsAction, type ErrorReportEnv } from '../errors/report';

/** Times `fn` as a stage of the request when there is a timer (#804). */
function staged<T>(timer: RequestTimer | undefined, name: string, fn: () => Promise<T>): Promise<T> {
	return timer ? timer.stage(name, fn) : fn();
}

/**
 * Returned from sendCode when the code could not be delivered. The password
 * provider re-renders the same form with a localized "couldn't send the code"
 * message instead of the error escaping to the issuer (server_error redirect).
 */
const CODE_SEND_FAILED: PasswordSendCodeError = { type: 'code_send_failed' };

/**
 * Context passed to auth handlers from the main request
 */
export interface AuthHandlerContext {
	request: Request;
	env: Partial<RunUsersEnv> & {
		AUTH_ANALYTICS?: AnalyticsEngineDataset;
	};
	ctx: ExecutionContext;
	requestId: string;
	/**
	 * AUTH_DB: account status (#662) is re-read here when the user service
	 * returned no status, and a refused user's browser sign-ins are ended.
	 */
	db?: D1Database;
	/** Where the "account suspended" page links back to. */
	homeUrl?: string;
	/** This request's sign-in theme: the "account suspended" page matches the sign-in pages. */
	theme?: Theme;
	/** This request's timings (Server-Timing, auth.timing log) */
	timer?: RequestTimer;
	/** Whether Auth can send email (utils/email-availability.ts); the passkey card needs it for staff */
	emailAvailable?: boolean;
	onPasswordSignInFailure?: (outcome: PasswordSignInFailure) => void;
	/** Platform admins' accounts in this tenant (platform/desk.ts) */
	platform?: Pick<PlatformDesk, 'accountAllowed'>;
}

/**
 * User service interface for looking up users
 */
export interface UserServiceLike {
	/** D1-first (D1UserService); `status`/`deleted_at` come from the D1 row. */
	getUserByEmail(
		tenantId: string,
		email: string
	): Promise<{ id: string; email: string; status?: string; deleted_at?: number | null; metadata?: unknown } | null>;
	createUser(
		tenantId: string,
		data: { email: string; name?: string | null },
		options?: { signedUp?: boolean }
	): Promise<{ id: string; email: string }>;
	/** Also finds an account D1 does not have yet */
	getUser?(
		tenantId: string,
		userId: string
	): Promise<{ id: string; email: string; status?: string; deleted_at?: number | null; metadata?: unknown } | null>;
	updateLastLogin(
		tenantId: string,
		userId: string
	): Promise<void>;
}

/**
 * Auth context passed by OpenAuth to onSuccess callback
 */
export interface OpenAuthContext {
	subject: (
		type: string,
		properties: { id: string; email: string; roles: string[]; passkey_deadline?: number }
	) => Promise<Response>;
}

/**
 * Tenant info from OpenAuth
 */
export interface TenantInfo {
	id?: string;
}

/**
 * Value passed from enterprise issuer after authentication
 * Matches OpenAuth's EnterpriseAuthResult
 */
export interface EnterpriseAuthResult {
	provider: string;
	userID?: string;
	/** RFC 8176 methods of this sign-in (pwd, passkey, ...) */
	amr?: string[];
	type?: string;
	properties?: Record<string, unknown>;
	refresh?: string;
	tenantId: string;
	roles: string[];
	// Legacy: some flows might pass email directly
	email?: unknown;
}

/**
 * Create the onSuccess handler for OpenAuth enterprise issuer
 *
 * This handler is called after successful password verification.
 * It looks up the user, fetches their roles, and creates the subject response.
 *
 * @param userService - Service for looking up users
 * @param rbacService - Service for fetching user roles
 * @param handlerCtx - Context from the main request handler
 * @returns The onSuccess callback function
 */
export function createOnSuccessHandler(
	userService: UserServiceLike,
	rbacService: RBACServiceImpl,
	handlerCtx: AuthHandlerContext
) {
	const { request, env, ctx, requestId, db, homeUrl, theme, timer, onPasswordSignInFailure, platform } = handlerCtx;

	/** D1 state of an existing account: the user service's row, else a direct D1 read. */
	async function stateOf(user: { id: string; status?: string; deleted_at?: number | null; metadata?: unknown }): Promise<AccountState> {
		// System accounts never sign in (security/system-accounts.ts)
		if (isSystemUser(user)) return 'system';
		if (typeof user.status === 'string') return accountStateOf({ status: user.status, deleted_at: user.deleted_at ?? null });
		return db ? readAccountState(db, user.id) : 'missing';
	}

	/**
	 * A suspended or deleted account gets no tokens (#662). Silent sign-on with
	 * prompt=none answers the app with login_required (OIDC), so the app shows
	 * its sign-in button; everything else gets the en/ar "account suspended" page.
	 */
	async function refuse(email: string, userId: string, state: 'suspended' | 'deleted' | 'system', provider: string): Promise<Response> {
		logger.warn('[auth] Refused sign-in of a suspended or deleted account', { userId, state, provider });
		// A system account: audit event + needs-action item on the admin Errors page
		if (state === 'system') {
			flagSystemAccountAttempt(env as SystemAccountEnv, ctx, { userId, attempt: 'sign_in', detail: provider || undefined, request, requestId });
		}
		if (provider === 'password' && onPasswordSignInFailure) {
			onPasswordSignInFailure(`account_${state}`);
		} else {
			recordLoginFailure(email, `account_${state}`, `account_${state}`, userId);
		}
		// A browser session left over (suspended outside the admin API) must not keep trying silent sign-on
		if (db) {
			try {
				await endBrowserSignIns(db, userId);
			} catch (error) {
				logger.error('[auth] Could not end the refused account\'s browser sign-ins', {
					userId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		const url = new URL(request.url);
		const redirectUri = url.searchParams.get('redirect_uri');
		if (provider === 'session' && url.searchParams.get('prompt') === 'none' && redirectUri) {
			// The issuer validated this redirect_uri before running silent sign-on
			const location = new URL(redirectUri);
			location.searchParams.set('error', 'login_required');
			location.searchParams.set('error_description', 'The account cannot sign in');
			location.searchParams.set('state', url.searchParams.get('state') || '');
			return new Response(null, { status: 302, headers: { Location: location.toString(), 'Cache-Control': 'no-store' } });
		}
		return renderAccountSuspendedPage(getLocaleFromRequest(request), homeUrl || '/', theme);
	}

	function recordLoginFailure(email: string, reason: string, errorCode: string, userId?: string): void {
		const ipAddress = getClientIP(request);
		const userAgent = request.headers.get('User-Agent') ?? undefined;
		ctx.waitUntil(getAuditEmitter().emit(createLoginFailedEvent(email, reason, { ipAddress, userAgent, requestId })));
		trackEvent(env, { event: 'login_failed', userId, email, ipAddress, userAgent, errorCode, success: false });
	}

	return async (
		authCtx: OpenAuthContext,
		value: EnterpriseAuthResult,
		_tenant: TenantInfo | undefined
	): Promise<Response> => {
		// Enterprise issuer: email can be in properties (from password provider) or directly on value
		let email = String(value.properties?.email || value.email || '');
		// Passkey sign-in: the account is the credential's owner, never an email typed on the page.
		// Silent sign-on: the account the browser is signed in to (below).
		let knownUser: Awaited<ReturnType<UserServiceLike['getUserByEmail']>> = null;
		if (value.provider === 'passkey') {
			const passkeyUserId = String(value.userID ?? '');
			const row = db && passkeyUserId
				? await db.prepare('SELECT id, email, status, deleted_at, metadata FROM users WHERE id = ?1 AND tenant_id = ?2 AND deleted_at IS NULL').bind(passkeyUserId, _tenant?.id || currentTenantId()).first<{ id: string; email: string; status: string; deleted_at: null; metadata: string | null }>()
				: null;
			if (isSystemUser({ id: passkeyUserId, metadata: row?.metadata })) return await refuse('', passkeyUserId, 'system', 'passkey');
			if (!row) return await refuse('', passkeyUserId, 'deleted', 'passkey');
			email = row.email;
			knownUser = row;
		}
		logger.info('Authentication successful', { provider: value.provider });

		try {
			// Look up user via OpenAuth's UserService
			const tenantId = _tenant?.id || currentTenantId();
			// The passkey's or the browser sign-in's own account, also when another one has the same address
			if (value.provider === 'session') {
				const sessionUserId = String(value.properties?.id ?? (value as { id?: unknown }).id ?? '');
				if (sessionUserId) {
					knownUser = await staged(timer, 'onsuccess.user', async () =>
						(await db?.prepare('SELECT id, email, status, deleted_at, metadata FROM users WHERE id = ?1 AND tenant_id = ?2 AND deleted_at IS NULL').bind(sessionUserId, tenantId).first<NonNullable<typeof knownUser>>())
							?? (await userService.getUser?.(tenantId, sessionUserId)) ?? null
					);
				}
				// Never found by its address instead: that can be another account's by now (#662: nor created again)
				if (!knownUser) {
					const state = sessionUserId && db ? await staged(timer, 'onsuccess.state', () => readAccountState(db, sessionUserId)) : 'deleted';
					return await refuse(email, sessionUserId, isRefusedAccountState(state) ? state : 'deleted', 'session');
				}
				if (knownUser.email.toLowerCase() !== email.toLowerCase()) email = knownUser.email;
			}
			let existingUser = knownUser ?? (await staged(timer, 'onsuccess.user', () => userService.getUserByEmail(tenantId, email)));

			if (!existingUser) {
				// User doesn't exist - this is a registration, create them
				logger.info('Creating new user during registration', { tenantId });
				existingUser = await staged(timer, 'onsuccess.create', () => userService.createUser(tenantId, { email }, { signedUp: true }));
				logger.info('User created successfully', { userId: existingUser.id });
				// E2E run accounts (QA/stage only): the marker the run teardown requires
				const created = existingUser;
				await staged(timer, 'onsuccess.runmarker', () => markRunUser(env as unknown as RunUsersEnv, db, created));

				// Assign default "member" role to new users
				try {
					await rbacService.assignRoleToUser({
						userId: existingUser.id,
						roleId: 'role_member', // Seeded role ID from OpenAuth
						tenantId,
						assignedBy: 'user_system',
					});
					logger.info('Assigned default member role', {
						userId: existingUser.id,
						roleId: 'role_member',
					});
				} catch (roleError) {
					// Don't fail registration if role assignment fails
					logger.error('Failed to assign default role', {
						userId: existingUser.id,
						error: roleError instanceof Error ? roleError.message : String(roleError),
					});
				}
			} else {
				// An invited account (docs/USER_INVITES.md): this sign-in proved the address
				// (every way in is an emailed code or a password set with one), so it claims
				// the pre-provisioned account: same id, roles, plan and channels; now active
				// with the email verified. Never a second account for the same email.
				if (existingUser.status === 'invited' && db) {
					const invitedId = existingUser.id;
					const claimed = await staged(timer, 'onsuccess.invite', () => claimInvitedAccount(db, tenantId, invitedId));
					if (claimed) {
						logger.info('[auth] Invited account claimed at first sign-in', { userId: existingUser.id, provider: value.provider });
						ctx.waitUntil(
							getAuditEmitter().emit({
								timestamp: new Date().toISOString(),
								eventType: AuditEventType.USER_INVITE_ACCEPTED,
								severity: AuditEventSeverity.INFO,
								userId: existingUser.id,
								ipAddress: getClientIP(request),
								userAgent: request.headers.get('User-Agent') ?? null,
								requestId,
								success: true,
								errorMessage: null,
								metadata: { provider: value.provider },
							})
						);
					}
					// Re-read: a concurrent sign-in may have claimed it, or an admin revoked it
					existingUser = { ...existingUser, status: undefined };
				}
				// Suspended or deleted (D1): refused before anything is issued (#662)
				const known = existingUser;
				const state = await staged(timer, 'onsuccess.state', () => stateOf(known));
				if (isRefusedAccountState(state)) {
					return await refuse(email, existingUser.id, state, String(value.provider ?? ''));
				}
				// A platform admin's account here: only through the session /platform/enter started, and only while they are one
				if (isPlatformAccountId(known.id) && (value.provider !== 'session' || !(await platform?.accountAllowed(known.id)))) {
					return await refuse(email, known.id, 'suspended', String(value.provider ?? ''));
				}
				// A paused tenant: nobody else (platform/paused.ts)
				if (!isPlatformAccountId(known.id) && platform && !(await platform.accountAllowed(known.id))) {
					return await refuse(email, known.id, 'suspended', String(value.provider ?? ''));
				}
				// User exists - update last login timestamp. Informational only, so it
				// finishes after the redirect instead of delaying it (#804)
				ctx.waitUntil(
					userService.updateLastLogin(tenantId, known.id).catch((error: unknown) => {
						logger.error('[auth] Could not update last login', {
							userId: known.id,
							error: error instanceof Error ? error.message : String(error),
						});
					})
				);
			}

			// Get roles from RBAC
			const userId = existingUser.id;
			// The environment's first Super Admin (docs/BOOTSTRAP_ADMIN.md). The password provider only:
			// its passwords are set with a code emailed to this address. A passkey or a session proves the account, not the address.
			if (db && value.provider === 'password') {
				await staged(timer, 'onsuccess.bootstrap', () => bootstrapSuperAdmin(db, env as BootstrapAdminEnv, { tenantId, userId, verifiedEmail: email, requestId }));
			}
			const rbacResult = await staged(timer, 'onsuccess.roles', () => rbacService.getUserRoles(userId, tenantId));
			const roles = rbacResult.map((r) => r.name);

			logger.info('User roles from RBAC', {
				userId: existingUser.id,
				roles,
				rolesCount: roles.length,
			});

			const user = { id: existingUser.id, roles };
			// Staff passkey policy (AUTH-PASSKEYS): the deadline consumers enforce
			const deadline = db ? await staged(timer, 'onsuccess.passkey', () => passkeyDeadline(db, user.id, roles, env)) : undefined;

			// Emit login success audit event (use outer ctx for waitUntil)
			const clientIP = getClientIP(request);
			const loginEvent = createLoginSuccessEvent(email, user.id, {
				ipAddress: clientIP,
				userAgent: request.headers.get('User-Agent') ?? undefined,
				requestId,
			});
			ctx.waitUntil(getAuditEmitter().emit(loginEvent));

			// Track login success in analytics
			trackEvent(env, {
				event: 'login_success',
				userId: user.id,
				email,
				ipAddress: clientIP,
				userAgent: request.headers.get('User-Agent') ?? undefined,
				success: true,
			});

			const subjectResponse = await staged(timer, 'onsuccess.subject', () =>
				authCtx.subject('user', {
					id: user.id,
					email,
					roles: user.roles,
					...(deadline !== undefined ? { passkey_deadline: deadline } : {}),
				})
			);

			// The issuer always answers with a Response; anything else is a bug
			if (!(subjectResponse instanceof Response)) {
				const unknownResponse = subjectResponse as unknown;
				logger.error('[auth] authCtx.subject did not return a Response', {
					type: typeof unknownResponse,
					constructorName: (unknownResponse as { constructor?: { name?: string } })
						?.constructor?.name,
				});
				return new Response(
					JSON.stringify({ error: 'subject_not_response' }),
					{
						status: 500,
						headers: { 'Content-Type': 'application/json' },
					}
				);
			}

			const isRedirect = subjectResponse.status >= 300 && subjectResponse.status < 400;
			if (!isRedirect) {
				// Status and type only: the body can hold the user's details
				logger.error('[auth] authCtx.subject did not redirect', {
					status: subjectResponse.status,
					contentType: subjectResponse.headers.get('Content-Type'),
				});
			}

			// After an interactive sign-in: offer to add a passkey (PK1) before going on to the app
			if (db && isRedirect) {
				const card = await staged(timer, 'onsuccess.card', () =>
					afterSignInCard({
						db,
						env: env as { PASSKEY_PROMPT?: string; SESSION_SECRET?: string },
						provider: String(value.provider ?? ''),
						userId: user.id,
						email,
						roles: user.roles,
						deadline,
						locale: getLocaleFromRequest(request) === 'ar' ? 'ar' : 'en',
						theme,
						redirect: subjectResponse,
						emailAvailable: handlerCtx.emailAvailable ?? true,
					})
				).catch((error: unknown) => {
					logger.error('[passkeys] Could not build the after-sign-in card', { error: error instanceof Error ? error.message : String(error) });
					return null;
				});
				if (card) return card;
			}

			return subjectResponse;
		} catch (error) {
			if (value.provider === 'password' && onPasswordSignInFailure) {
				onPasswordSignInFailure('sign_in_error');
			} else {
				recordLoginFailure(email, error instanceof Error ? error.message : String(error), error instanceof Error ? error.message : 'unknown');
			}
			throw error;
		}
	};
}

/**
 * Environment for sendCode handler
 */
export interface SendCodeEnv extends ErrorReportEnv {
	AUTH_STORAGE: KVNamespace;
	/** password_codes: attempt counter and expiry of each sent code (AU-2) */
	AUTH_DB: D1Database;
	/** Verification emails per client IP (AU-1); absent in local dev and unit tests */
	SEND_CODE_LIMITER?: RateLimit;
	RESEND_API_KEY?: string | SecretBinding;
	ENVIRONMENT?: string;
	OPENAUTH_ISSUER?: string;
	/** QA/stage only (never bound in prod): enables the E2E code sink, see utils/e2e-sink.ts */
	E2E_CODE_SINK_SECRET?: string | SecretBinding;
	AUTH_ANALYTICS?: AnalyticsEngineDataset;
}

// SecretBinding type from Cloudflare Workers (simplified for compatibility)
type SecretBinding = string | { get: () => Promise<string> };

/**
 * Context for sendCode handler
 */
export interface SendCodeContext {
	request: Request;
	env: SendCodeEnv;
	ctx: ExecutionContext;
	requestId: string;
	url: URL;
	/** The sign-in's theme `email` section (colours, header image) */
	emailTheme?: import('../email-templates').EmailTheme;
	onRateLimit?: (retryAfterSeconds: number) => void;
	/** Too many sign-up codes went to this address today (security/sign-up-codes.ts) */
	onDailyLimit?: () => void;
	/**
	 * The code was not sent for a reason on our side (revoked or missing RESEND_API_KEY,
	 * Resend failing or unreachable): the page must not ask the user to check the address (#226)
	 */
	onServiceUnavailable?: () => void;
	/** This request's timings (Server-Timing, auth.timing log) */
	timer?: RequestTimer;
	/** Resolves when this request's answer is ready: a reset code is looked up and sent after it. */
	answered?: Promise<void>;
}

/** What an admin sees for each failure on our side (needs-action item title). */
const DELIVERY_FAILURE_TITLES: Record<Exclude<DeliveryFailureReason, 'address'>, string> = {
	'missing-key': 'RESEND_API_KEY is not bound',
	'key-rejected': 'Resend rejects RESEND_API_KEY (invalid, revoked, inactive or suspended)',
	sender: 'Resend refuses our sender (from domain not verified, or the account can only send test emails)',
	'rate-limited': 'Resend is rate-limiting our account (rate limit or sending quota)',
	'provider-error': 'Resend is failing (5xx)',
	network: 'Resend does not answer (timeout or network)',
	other: 'the send request failed on our side (Resend found it malformed, or the email could not be built)',
};

/**
 * Create the sendCode handler for password provider
 *
 * This handler sends verification codes to users and performs rate limiting.
 *
 * OpenAuth's password provider only calls sendCode from two flows:
 * - registration (`/password/register`): the account does not exist yet, so no
 *   existence check is done.
 * - password change / "Forgot password?" (`/password/change`): within the rate limit
 *   the answer is always the "enter code" screen. Looking up the account, sending the
 *   code and reporting a failure all happen after the answer (`answered`, waitUntil);
 *   an email without an account gets nothing. The page says what to do when no
 *   email comes (addResetCodeNote).
 *
 * On registration, delivery problems (rate limit, missing RESEND_API_KEY, invalid address, Resend
 * rejecting or failing the send) return `{ type: "code_send_failed" }` instead of
 * throwing, so the user stays on the same form, sees a localized error and can
 * fix the address. Only a rejected address keeps that message: a failure on our side
 * (onServiceUnavailable) says so instead and raises a needs-action item on the admin
 * Errors page (#226). Forgot password raises the same item; its page stays the same.
 *
 * @param userService - Service for looking up users
 * @param handlerCtx - Context from the main request handler
 * @param passwordStorage - OpenAuth storage holding password credentials at
 *   ["email", email, "password"]. Lets accounts with a password but no
 *   UserService record still receive a reset code.
 * @returns The sendCode callback function
 */
export function createSendCodeHandler(
	userService: UserServiceLike,
	handlerCtx: SendCodeContext,
	passwordStorage?: StorageAdapter
) {
	const { request, env, ctx, requestId, url, timer } = handlerCtx;

	// Import dependencies at handler creation time
	const withinRateLimitPromise = import('../rate-limit').then((m) => m.withinRateLimit);
	const sendEmailPromise = import('../email').then((m) => m.default);
	const emailTemplatesPromise = import('../email-templates');
	const requireSecretPromise = import('../utils/secrets').then((m) => m.requireSecret);

	/** The live D1 account of this address (idx_users_email_lower), if any. */
	async function d1Account(email: string): Promise<{ id: string; metadata: string | null } | null> {
		return env.AUTH_DB.prepare(
			'SELECT id, metadata FROM users WHERE lower(email) = lower(?) AND deleted_at IS NULL LIMIT 1'
		)
			.bind(email)
			.first<{ id: string; metadata: string | null }>();
	}

	async function hasAccount(email: string, d1User: { id: string } | null): Promise<boolean> {
		// D1 first: it is consistent. Both KV lookups below can still answer "missing"
		// for up to a minute after sign-up, because sign-up read those keys (to check
		// the email was free) before writing them, and that miss is cached at the edge.
		// A forgot-password right after signing up would then silently send nothing.
		if (d1User) return true;
		if (await userService.getUserByEmail(currentTenantId(), email)) return true;
		if (!passwordStorage) return false;
		const passwordRecord = await Storage.get(passwordStorage, ['email', email, 'password']);
		return passwordRecord !== undefined && passwordRecord !== null;
	}

	return async (email: string, code: string): Promise<void | PasswordSendCodeError> => {
		// Resolve all imports
		const [
			withinRateLimit,
			SendEmail,
			emailTemplates,
			requireSecret,
		] = await Promise.all([
			withinRateLimitPromise,
			sendEmailPromise,
			emailTemplatesPromise,
			requireSecretPromise,
		]);

		logger.info('Sending login code', { codeLength: code.length });

		// Rate limiting (AU-1): Workers Rate Limiting, SEND_CODE_LIMITER (limit per env
		// in wrangler config). QA/stage E2E addresses (sink active, never in prod) are
		// limited per address instead of per IP: a CI runner signs up dozens of users
		// from one IP, and each test uses its own address, so the per-address limit
		// still applies.
		const clientIP = getClientIP(request);
		const sink = await sinkDecision(env, email);
		const sinkThisCode = sink === 'sink';
		const rateLimitKey = sinkThisCode ? `e2e:${email.toLowerCase()}` : `ip:${clientIP}`;
		const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';

		if (!(await withinRateLimit(env.SEND_CODE_LIMITER, rateLimitKey))) {
			logger.warn('Rate limit exceeded for login attempt', {
				clientIP,
				retryAfter: RATE_LIMIT_PERIOD_SECONDS,
			});
			recordRateLimitDenial(handlerCtx, '/sendCode', `send-code:${rateLimitKey}`, email);
			handlerCtx.onRateLimit?.(RATE_LIMIT_PERIOD_SECONDS);
			return CODE_SEND_FAILED;
		}

		const isRegistration = url.pathname.includes('/register');
		if (isRegistration) return deliver();
		// Forgot password: everything that depends on the address happens after the answer
		ctx.waitUntil(
			(handlerCtx.answered ?? Promise.resolve()).then(deliver).then(
				() => undefined,
				(error: unknown) => {
					logger.error('Failed to process a reset code request', { error: error instanceof Error ? error.message : String(error) });
					reportAuthError(env, ctx, error, { route: url.pathname, method: request.method, requestId });
				},
			),
		);
		return;

		async function deliver(): Promise<void | PasswordSendCodeError> {
			// Forgot password: counted before anything is looked up, whatever the address. One too many: no
			// email, and the code sent before goes on working. The page has answered already, the same as ever
			if (!isRegistration) {
				const asked = await takeResetCode(env.AUTH_DB, email, clientIP);
				if (!asked) {
					logger.warn('Too many reset codes for one address today');
					recordRateLimitDenial(handlerCtx, '/sendCode', `reset-day:${email.toLowerCase()}`, email);
					return;
				}
				if (asked.last) {
					reportNeedsAction(env, ctx, {
						key: 'auth-reset-codes-day',
						source: 'other',
						title: 'Forgot password: one address reached the most codes a day',
						message: `Forgot password was used ${MOST_CODES_PER_DAY} times in a day for one email address, from many networks. The address gets no more codes until the day is over; its last code, its password and its passkeys go on working.`,
						route: url.pathname,
						method: request.method,
						requestId,
					});
				}
			}
			// A reset code's row is there before anything is looked up, whatever the address
			const reserved = isRegistration ? null : await reserveCode(env.AUTH_DB, 'reset', email);
			const d1User = await d1Account(email);
			// A system account never gets a code: no sign-in, registration or password reset
			// with it. Silent like an unknown email (no code
			// matches its row); audited and flagged on the admin Errors page.
			if (d1User && isSystemUser(d1User)) {
				flagSystemAccountAttempt(env as unknown as SystemAccountEnv, ctx, {
					userId: d1User.id,
					attempt: 'sign_in',
					detail: isRegistration ? 'register' : 'email_code',
					request,
					requestId,
				});
				return;
			}
			// Registration: the account doesn't exist yet, so skip the existence check
			if (!isRegistration) {
				const accountExists = await hasAccount(email, d1User);
				if (!accountExists) {
					logger.warn('Password reset code requested for unknown email; not sending', {
						pathname: url.pathname,
					});
					return;
				}
			}

			// The code's attempt counter and expiry (AU-2); the provider's checkCode
			// hook rejects any code without a live row here
			let counted: Awaited<ReturnType<typeof takeSignUpCode>> = null;
			let recorded: Awaited<ReturnType<typeof replaceCode>> | null = null;
			// The new code did not go out: it does not count, and the one before it still works
			const notSent = () => Promise.allSettled([counted?.giveBack(), recorded?.putBack()]);
			if (!reserved) {
				counted = await takeSignUpCode(env.AUTH_DB, email, clientIP);
				if (!counted) {
					logger.warn('Too many sign-up codes for one address today');
					recordRateLimitDenial(handlerCtx, '/sendCode', `sign-up-day:${email.toLowerCase()}`, email);
					handlerCtx.onDailyLimit?.();
					return CODE_SEND_FAILED;
				}
				try {
					recorded = await replaceCode(env.AUTH_DB, await signUpIn(request), email, code);
				} catch (error) {
					await notSent();
					throw error;
				}
			} else if (!(await reserved.fill(code))) {
				logger.info('A newer reset code was asked for; not sending this one');
				return;
			}

			// Track login attempt in analytics
			trackEvent(env, {
				event: 'login_attempt',
				email,
				ipAddress: clientIP,
				userAgent: request.headers.get('User-Agent') ?? undefined,
			});

			try {
				const apiKey = await requireSecret(
					env.RESEND_API_KEY,
					'RESEND_API_KEY',
					env as unknown as Record<string, unknown>
				);

				logger.debug('Using RESEND_API_KEY from environment');

				// QA/stage E2E addresses: store the code for the test instead of emailing it.
				// Runs after RESEND_API_KEY resolves, so a missing secret still fails here.
				// The sink secret did not resolve (warned in sinkDecision): fail closed, never
				// mail an E2E address, so the test reads "code not sent" instead of an empty sink.
				if (sink === 'unavailable') {
					await notSent();
					return CODE_SEND_FAILED;
				}
				if (sinkThisCode) {
					await storeSinkCode(env, email, code);
					logger.info('Verification code stored in E2E sink');
					return;
				}

				// Generate email content from professional template
				// One language: the page the user asked from (?lang=ar, else English;
				// the form posts to its own URL, so the query is still here). Never Accept-Language.
				const emailData = {
					code,
					email,
					expiryMinutes: CODE_TTL_SECONDS / 60, // enforced by recordCode/checkCode
					locale: url.searchParams.get('lang') === 'ar' ? ('ar' as const) : ('en' as const),
					purpose: emailTemplates.codePurposeOf(url.pathname),
				};
				const { html: htmlContent, text: textContent, subject } = emailTemplates.renderVerificationCodeEmail(emailData, handlerCtx.emailTheme);

				const emailResult = await staged(timer, 'sendcode.email', () => SendEmail({
					apiKey,
					from: BRAND.email.from,
					to: email,
					subject,
					html: htmlContent,
					text: textContent,
				}));
				logger.info('Login code sent successfully', { emailId: emailResult.emailId });

				// For E2E tests, store the email ID in KV so tests can retrieve it
				if (isLocalhost && emailResult.emailId) {
					await env.AUTH_STORAGE.put(
						sinkKey(email),
						JSON.stringify({
							emailId: emailResult.emailId,
							code,
							timestamp: Date.now(),
						}),
						{ expirationTtl: 300 }
					); // 5 minute TTL
					logger.debug('Stored email ID for E2E test', {
						emailId: emailResult.emailId,
					});
				}
			} catch (error) {
				await notSent();
				// Reason, Resend's status and error name only: never the address or the key
				const failure = deliveryFailureOf(error);
				logger.error('Failed to send login code', {
					...failure,
					error: error instanceof Error ? error.message : String(error),
				});
				if (failure.reason !== 'address') {
					handlerCtx.onServiceUnavailable?.();
					// One admin item per reason; repeats within 10 s are counted into it (errors/report.ts)
					reportNeedsAction(env, ctx, {
						key: `auth-email-delivery:${failure.reason}`,
						source: 'email',
						title: `Verification codes are not sent: ${DELIVERY_FAILURE_TITLES[failure.reason]}`,
						message: `Failed to send login code (${failure.reason}${failure.status ? `, HTTP ${failure.status}` : ''}${failure.providerError ? `, ${failure.providerError}` : ''})`,
						route: url.pathname,
						method: request.method,
						requestId,
						extra: { reason: failure.reason, status: failure.status, providerError: failure.providerError },
					});
				}
				return CODE_SEND_FAILED;
			}
		}
	};
}
