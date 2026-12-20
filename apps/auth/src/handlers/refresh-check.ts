/**
 * The user check of every refresh grant (openauth `onRefresh`).
 *
 * A refreshed access token is re-issued with the user's CURRENT roles (the
 * enterprise issuer recomputes them from RBAC after this check). Before that,
 * a user who was deleted or suspended may no longer refresh at all: the issuer
 * then revokes the refresh token's family and answers invalid_grant, as for a
 * revoked sign-in.
 *
 * A failure to read the user propagates: the issuer answers a retryable
 * 503 temporarily_unavailable and keeps the refresh token unspent, so a D1
 * blip neither signs anyone out nor serves stale (possibly elevated) roles.
 */
import { currentTenantId } from '../../../../packages/tenancy/src/index.ts';
import { logger } from '../logger';
import { isSystemMetadata, isSystemUserId } from '../security/system-accounts';
import { isStaff } from '../passkeys/policy';

/**
 * Staff-only clients (the native Admin apps, AlUmmahNowAuth#363): a refresh there
 * needs a staff role NOW, read from RBAC, not the roles frozen in the token.
 */
export interface StaffOnlyClients {
	clientIds: ReadonlySet<string>;
	currentRoles(tenantId: string, userId: string): Promise<string[]>;
}

export interface RefreshUserLookup {
	getUser(tenantId: string, userId: string): Promise<{ status: string; deleted_at: number | null; metadata?: unknown } | null>;
}

/**
 * Staff passkey policy (AUTH-PASSKEYS): the token's `passkey_deadline`, or
 * undefined to remove it. Called with the roles the token carries.
 */
export type PasskeyDeadlineLookup = (userId: string, roles: string[]) => Promise<number | undefined>;

/** Called when a system account's refresh token is refused (audit + admin Errors page). */
export type SystemAccountRefreshHook = (userId: string, clientId: string) => void;

export function createRefreshCheck(
	users: RefreshUserLookup,
	passkeyDeadline?: PasskeyDeadlineLookup,
	onSystemAccount?: SystemAccountRefreshHook,
	staffOnly?: StaffOnlyClients,
	/** Whether a platform admin's account in this tenant may still be used (platform/desk.ts); always true for anyone else */
	accountAllowed: (userId: string) => Promise<boolean> = async () => true
) {
	return async (input: {
		tenantId: string;
		userId?: string;
		clientID: string;
		properties?: Record<string, unknown>;
	}): Promise<void | { revoke: true; reason: string } | { properties: Record<string, unknown> }> => {
		// Not a user (no id in the token): nothing to check
		if (!input.userId) return;
		// A sign-in of another tenant never continues here
		if (input.tenantId !== currentTenantId()) {
			logger.warn('[refresh] Refused: a sign-in of another tenant', { clientId: input.clientID });
			return { revoke: true, reason: 'other_tenant' };
		}
		// A system account never gets tokens (security/system-accounts.ts)
		if (isSystemUserId(input.userId)) {
			logger.warn('[refresh] Refused: a system account', { userId: input.userId, clientId: input.clientID });
			onSystemAccount?.(input.userId, input.clientID);
			return { revoke: true, reason: 'system_account' };
		}
		const user = await users.getUser(input.tenantId, input.userId);
		if (!user || user.deleted_at !== null || user.status === 'deleted') {
			logger.info('[refresh] Refused: the user no longer exists', { userId: input.userId, clientId: input.clientID });
			return { revoke: true, reason: 'user_deleted' };
		}
		if (isSystemMetadata(user.metadata)) {
			logger.warn('[refresh] Refused: a system account', { userId: input.userId, clientId: input.clientID });
			onSystemAccount?.(input.userId, input.clientID);
			return { revoke: true, reason: 'system_account' };
		}
		if (user.status !== 'active') {
			logger.info('[refresh] Refused: the user is not active', { userId: input.userId, status: user.status, clientId: input.clientID });
			return { revoke: true, reason: `user_${user.status}` };
		}
		// A platform admin who no longer is one loses the tenants they opened
		if (!(await accountAllowed(input.userId))) {
			logger.info('[refresh] Refused: no longer a platform admin', { userId: input.userId, clientId: input.clientID });
			return { revoke: true, reason: 'platform_role_removed' };
		}
		// Lost the staff role: no more refreshes at the Admin apps (every install signs out)
		if (staffOnly?.clientIds.has(input.clientID) && !isStaff(await staffOnly.currentRoles(input.tenantId, input.userId))) {
			logger.info('[refresh] Refused: no staff role for an Admin app', { userId: input.userId, clientId: input.clientID });
			return { revoke: true, reason: 'staff_role_removed' };
		}
		// The staff passkey deadline follows the setting on every refresh (undefined removes it)
		if (passkeyDeadline) {
			const roles = Array.isArray(input.properties?.roles) ? (input.properties!.roles as string[]) : [];
			return { properties: { passkey_deadline: await passkeyDeadline(input.userId, roles) } };
		}
	};
}

/**
 * Runs `onUsed` after a refresh the check let through (agent apps note their last use, wiki
 * AUN-AGENTS §8.3). A refused refresh is not a use.
 */
export function withAgentUse<I extends { userId?: string; clientID: string }, R>(
	check: (input: I) => Promise<R>,
	onUsed: (userId: string | undefined, clientId: string) => void,
): (input: I) => Promise<R> {
	return async (input) => {
		const result = await check(input);
		if (!(result && typeof result === 'object' && 'revoke' in result)) onUsed(input.userId, input.clientID);
		return result;
	};
}
