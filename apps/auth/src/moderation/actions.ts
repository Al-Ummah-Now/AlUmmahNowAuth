/**
 * The account actions an approved moderation request runs (from the queue,
 * moderation/queue.ts). Each is the same code as the admin's own action:
 *   suspend_account         userService.suspendUser + sign-out everywhere   (POST /admin/users/:id/suspend)
 *   delete_account          soft delete (deletions/) + sign-out everywhere  (DELETE /admin/users/:id)
 *   require_password_reset  userService.forcePasswordReset + sign-out       (POST /admin/users/:id/force-password-reset)
 *   revoke_sessions         endAllSessions                                  (DELETE /admin/users/:id/sessions)
 * The admin routes sign the user out in revokeOnAdminUserAction; here the same
 * revokeUser + endBrowserSignIns pair runs directly.
 */
import { D1UserAdapter } from '@al-ummah-now/openauth';
import { authStorage } from '../storage/auth-storage';
import { D1UserService } from '../services/d1-user-service';
import { revokeUser, type RevocationReason } from '../revocation/revocation-list';
import { endAllSessions, endBrowserSignIns } from '../revocation/lifecycle';
import { DeletionError, softDelete } from '../deletions/service';
import { highestRank } from '../../../../packages/ui/src/role-rank.ts';
import { isPlatformAccountId } from '../platform/desk';
import { isLastSuperAdmin, LAST_SUPER_ADMIN, rolesOf } from '../security/role-changes';
import type { ModerationAction } from './model';

export type AutomaticAction = Exclude<ModerationAction, 'other'>;

/** ok, or failed: permanent failures are not retried (the request is flagged at once). */
export type ActionOutcome = { ok: true; result: unknown } | { ok: false; permanent: boolean; error: string };

export type ActionRunner = (action: AutomaticAction, userId: string, tenantId: string) => Promise<ActionOutcome>;

const REASON: Record<Exclude<AutomaticAction, 'revoke_sessions'>, RevocationReason> = {
	suspend_account: 'admin_suspended',
	delete_account: 'admin_deleted',
	require_password_reset: 'admin_password_reset',
};

/** Errors that will not go away by retrying. */
function classify(action: AutomaticAction, error: unknown): ActionOutcome {
	const code = (error as { code?: string } | null)?.code;
	const message = error instanceof Error ? error.message : String(error);
	// Deleting an account that is already gone is done, not failed (a retry after a timeout)
	if (action === 'delete_account' && (code === 'user_not_found' || code === 'user_deleted')) return { ok: true, result: { alreadyDeleted: true } };
	if (code === 'user_not_found' || code === 'user_deleted' || (error as Error)?.name === 'UserValidationError') {
		return { ok: false, permanent: true, error: `${code ?? 'invalid'}: ${message}` };
	}
	return { ok: false, permanent: false, error: message };
}

export function createActionRunner(env: Env): ActionRunner {
	// The same user service as the admin routes (index.ts): D1 is the source of truth (AU-3).
	// OpenAuth's createUserService reads users from KV only, so it missed accounts that
	// exist only in D1 and a delete "succeeded" as already deleted.
	const userService = new D1UserService({
		db: env.AUTH_DB,
		adapter: new D1UserAdapter({ db: env.AUTH_DB, usersTable: 'users' }),
		legacy: authStorage(env),
	});
	return async (action, userId, tenantId) => {
		try {
			// A platform admin's account is changed by platform admins only (security/role-changes.ts), and
			// the role may have come after the approval
			if (isPlatformAccountId(userId) || highestRank(await rolesOf(env.AUTH_DB, userId)) === 3) {
				return { ok: false, permanent: true, error: 'platform_admin_only: A platform admin\'s account is managed by platform admins' };
			}
			if (action === 'revoke_sessions') {
				return { ok: true, result: await endAllSessions(env.AUTH_DB, env.TOKEN_REVOCATIONS, userId, env.APP_CONFIG, Date.now(), env.MODERATION_QUEUE) };
			}
			// The request may have waited since it was approved
			if (action !== 'require_password_reset' && (await isLastSuperAdmin(env.AUTH_DB, userId))) {
				return { ok: false, permanent: true, error: `${LAST_SUPER_ADMIN.error}: ${LAST_SUPER_ADMIN.message}` };
			}
			let result: unknown;
			if (action === 'suspend_account') result = await userService.suspendUser(tenantId, userId);
			else if (action === 'delete_account') {
				// Restorable for 30 days from Recently deleted, like an admin's own delete
				try {
					await softDelete(env, 'user', userId, { userId: 'moderation' }, { tenantId, reason: 'Approved moderation request' });
				} catch (error) {
					if (error instanceof DeletionError && error.status === 404) return { ok: true, result: { alreadyDeleted: true } };
					throw error;
				}
				result = { deleted: true };
			}
			else result = { passwordResetRequired: !!(await userService.forcePasswordReset(tenantId, userId)) };
			await revokeUser({ kv: env.TOKEN_REVOCATIONS, db: env.AUTH_DB, appConfig: env.APP_CONFIG, queue: env.MODERATION_QUEUE }, userId, REASON[action]);
			await endBrowserSignIns(env.AUTH_DB, userId);
			return { ok: true, result };
		} catch (error) {
			return classify(action, error);
		}
	};
}

export { classify as classifyActionError };
