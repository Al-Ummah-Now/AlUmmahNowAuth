/**
 * Account lifecycle events that end every sign-in of a user (#437).
 */
import type { MiddlewareHandler } from 'hono';
import { logger } from '../logger';
import { sessionTokenId } from '@al-ummah-now/openauth/session/token-id';
import { MaintenanceFreezeError, revokeScope, revokeUser, sessionScopeKey, type RevocationReason, type ScopedRevocationReason } from './revocation-list';
import { revokeUserTokens } from '../custom/token-revocation';
import { writeFreezeActive, type FreezeConfig } from '../write-freeze';
import { enqueueDeferredRevocation } from './deferred-messages';

/**
 * Admin user API actions that must sign the user out everywhere. The router
 * strips `/admin/users` before the admin user app sees the request, so the
 * app's paths are `/:id/suspend`; the full path is accepted too.
 */
const ADMIN_USER_ACTIONS: Array<{ method: string; pattern: RegExp; reason: RevocationReason }> = [
	{ method: 'POST', pattern: /^(?:\/admin\/users)?\/([^/]+)\/suspend$/, reason: 'admin_suspended' },
	{ method: 'POST', pattern: /^(?:\/admin\/users)?\/([^/]+)\/force-password-reset$/, reason: 'admin_password_reset' },
	{ method: 'DELETE', pattern: /^(?:\/admin\/users)?\/([^/]+)$/, reason: 'admin_deleted' },
];

export function adminUserActionReason(method: string, pathname: string): { userId: string; reason: RevocationReason } | null {
	for (const action of ADMIN_USER_ACTIONS) {
		if (action.method !== method) continue;
		const match = action.pattern.exec(pathname);
		if (match?.[1] && match[1] !== 'tokens' && match[1] !== 'admin') return { userId: decodeURIComponent(match[1]), reason: action.reason };
	}
	return null;
}

/** After a successful admin suspend/delete/session wipe/forced reset: revoke the user's sign-ins. */
export function revokeOnAdminUserAction(
	kv: KVNamespace | undefined,
	db?: D1Database,
	appConfig?: FreezeConfig,
	queue?: Pick<Queue<unknown>, 'send'>,
): MiddlewareHandler {
	return async (c, next) => {
		await next();
		if (c.res.status >= 300) return;
		const action = adminUserActionReason(c.req.method, new URL(c.req.url).pathname);
		if (!action) return;
		await revokeUser({ kv, db, appConfig, queue }, action.userId, action.reason);
		await endBrowserSignIns(db, action.userId);
	};
}

/**
 * Ends the user's sign-in in every browser. The revocation entry only stops tokens
 * issued before it; an auth browser session (account_sessions) would let /authorize
 * sign the user in again silently (prompt=none) with fresh tokens. Returns the number
 * of account sessions removed. With `signedInBy` (ms) later sign-ins stay.
 */
export async function endBrowserSignIns(db: D1Database | undefined, userId: string, signedInBy?: number): Promise<number> {
	if (!db || !userId) return 0;
	if (signedInBy !== undefined) {
		// Older rows have seconds, which is less than any time in ms
		const [old] = await db.batch([
			db.prepare('DELETE FROM account_sessions WHERE user_id = ?1 AND authenticated_at <= ?2').bind(userId, signedInBy),
			db.prepare(
				`UPDATE browser_sessions SET active_user_id = NULL WHERE active_user_id = ?1
				 AND NOT EXISTS (SELECT 1 FROM account_sessions a WHERE a.browser_session_id = browser_sessions.id AND a.user_id = ?1)`,
			).bind(userId),
		]);
		return old!.meta?.changes ?? 0;
	}
	const removed = await db.prepare('DELETE FROM account_sessions WHERE user_id = ?').bind(userId).run();
	await db.prepare('UPDATE browser_sessions SET active_user_id = NULL WHERE active_user_id = ?').bind(userId).run();
	return removed.meta?.changes ?? 0;
}

/** A sign-out that failed is tried again this soon. */
const SIGN_OUT_RETRY_SECONDS = 5;

/** Signs accounts out everywhere after their password changed or, with their email address, ended. What fails goes to the queue; without one it throws, after the others. */
export async function signOutAccounts(
	{ db, kv, appConfig, queue }: { db: D1Database; kv?: KVNamespace; appConfig?: FreezeConfig; queue?: Pick<Queue<unknown>, 'send'> },
	ids: string[],
	reason: 'password_changed' | 'email_changed' = 'password_changed',
): Promise<void> {
	const failures: unknown[] = [];
	for (const id of ids) {
		try {
			await revokeUser({ kv, db, appConfig, queue }, id, reason);
			await endBrowserSignIns(db, id);
		} catch (error) {
			logger.error('[revocation] Sign-out failed', { userId: id, reason, queued: !!queue, error: error instanceof Error ? error.message : String(error) });
			// In a write freeze revokeUser has queued it already
			if (queue && error instanceof MaintenanceFreezeError) continue;
			try {
				if (!queue) throw error;
				await enqueueDeferredRevocation(queue, { type: 'revocation.user', userId: id, reason, now: Date.now(), pinned: true }, SIGN_OUT_RETRY_SECONDS);
			} catch (notQueued) {
				failures.push(notQueued);
			}
		}
	}
	if (failures.length) throw failures[0];
}

/**
 * Password reset/change (PasswordProvider onPasswordChanged): every account with that email. The
 * password is saved by now, so a sign-out that fails goes to the queue, which tries until it is done;
 * without a queue it throws. `knownUserId` is signed out even when the look-up fails.
 */
export async function revokeOnPasswordChange(
	db: D1Database,
	kv: KVNamespace | undefined,
	email: string,
	appConfig?: FreezeConfig,
	queue?: Pick<Queue<unknown>, 'send'>,
	knownUserId?: string,
): Promise<number> {
	let ids: string[];
	try {
		const { results } = await db
			.prepare('SELECT id FROM users WHERE lower(email) = lower(?)')
			.bind(email)
			.all<{ id: string }>();
		ids = (results ?? []).map(({ id }) => id);
	} catch (error) {
		if (!knownUserId) throw error;
		ids = [knownUserId];
	}
	await signOutAccounts({ db, kv, appConfig, queue }, ids);
	if (!ids.length) logger.warn('[revocation] Password changed for an email with no D1 user');
	return ids.length;
}

/**
 * Signs a user out everywhere: their refresh tokens, every access token issued so
 * far (revocation list) and every browser sign-in. Used by the admin "terminate all
 * sessions" route and by approved moderation requests (moderation/actions.ts).
 */
export async function endAllSessions(
	db: D1Database,
	kv: KVNamespace | undefined,
	userId: string,
	appConfig?: FreezeConfig,
	now = Date.now(),
	queue?: Pick<Queue<unknown>, 'send'>,
): Promise<{ sessionsTerminated: number; tokensRevoked: number }> {
	if (appConfig && (await writeFreezeActive(appConfig))) {
		if (queue) {
			await enqueueDeferredRevocation(queue, { type: 'revocation.end_all_sessions', userId, now });
		}
		throw new MaintenanceFreezeError();
	}
	const countResult = await db
		.prepare('SELECT COUNT(*) as count FROM account_sessions WHERE user_id = ? AND is_active = 1')
		.bind(userId)
		.first<{ count: number }>();
	// refresh_tokens has no session link (no session_id column): revoke by user
	const { revoked } = await revokeUserTokens(userId, db);
	await revokeUser({ kv, db, appConfig, queue }, userId, 'admin_sessions_revoked', now);
	// Or /authorize (prompt=none) would sign the user straight back in from the SSO session
	await endBrowserSignIns(db, userId);
	return { sessionsTerminated: countResult?.count ?? 0, tokensRevoked: revoked };
}

/**
 * Signs a user out of ONE browser (#277, AlUmmahNow#442): that browser's account
 * session goes (so /authorize can't sign them back in silently there), and the
 * sign-in's tokens die: its refresh tokens at the next refresh, its access tokens at
 * the resource servers that read the `s:<sid>` entry. The user's other devices keep
 * working. Returns false when the session is not the user's.
 */
export async function endOneSession(
	db: D1Database,
	kv: KVNamespace | undefined,
	userId: string,
	accountSessionId: string,
	reason: ScopedRevocationReason,
	appConfig?: FreezeConfig,
	now = Date.now(),
	queue?: Pick<Queue<unknown>, 'send'>,
): Promise<{ ended: false } | { ended: true; browserSessionId: string; userAgent: string | null }> {
	if (appConfig && (await writeFreezeActive(appConfig))) {
		if (queue) {
			await enqueueDeferredRevocation(queue, { type: 'revocation.end_one_session', userId, accountSessionId, reason, now });
		}
		throw new MaintenanceFreezeError();
	}
	const row = await db
		.prepare(
			`SELECT a.browser_session_id, b.user_agent FROM account_sessions a
			 LEFT JOIN browser_sessions b ON b.id = a.browser_session_id
			 WHERE a.id = ? AND a.user_id = ?`
		)
		.bind(accountSessionId, userId)
		.first<{ browser_session_id: string; user_agent: string | null }>();
	if (!row) return { ended: false };
	await revokeScope({ db, kv, appConfig, queue }, sessionScopeKey(await sessionTokenId(row.browser_session_id, userId)), reason, now);
	await db.prepare('DELETE FROM account_sessions WHERE id = ? AND user_id = ?').bind(accountSessionId, userId).run();
	await db
		.prepare('UPDATE browser_sessions SET active_user_id = NULL WHERE id = ? AND active_user_id = ?')
		.bind(row.browser_session_id, userId)
		.run();
	return { ended: true, browserSessionId: row.browser_session_id, userAgent: row.user_agent };
}
