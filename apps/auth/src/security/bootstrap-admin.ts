/**
 * The first Super Admin of an environment (docs/BOOTSTRAP_ADMIN.md, issue #195).
 *
 * BOOTSTRAP_ADMIN_EMAILS (an optional Worker secret) lists who may become it. The first of them to sign in
 * while the tenant has no real Super Admin gets Super Admin and Admin; everyone after that is given a role
 * by an admin as usual.
 *
 * It happens once: `auth_settings['bootstrap_super_admin']` is written in the same transaction as the roles,
 * or as soon as a listed person signs in where a real Super Admin already exists. From then on the list does
 * nothing, so a role someone took away never comes back, even if the list stays set. A Super Admin role
 * taken away before that (the audit log says so) isn't given back either.
 *
 * The caller has proved the address (auth-handlers.ts). Addresses are never logged.
 */
import { emitAuditEvent } from '../audit-emitter';
import { AuditEventType, createRoleManagementEvent } from '../audit-events';
import { logger } from '../logger';
import { markAdminCountsStale } from '../services/admin-counts';
import { getSecret } from '../utils/secrets';
import { realPersonSql, realSuperAdminCountSql } from '../../../../packages/ui/src/super-admins.ts';
import { SYSTEM_USER_ID } from './system-accounts';

export const BOOTSTRAP_SETTING = 'bootstrap_super_admin';

export interface BootstrapAdminEnv {
	BOOTSTRAP_ADMIN_EMAILS?: unknown;
	AUTH_STORAGE?: KVNamespace;
}

export interface BootstrapInput {
	tenantId: string;
	userId: string;
	/** The address this sign-in proved, not merely the one on the account */
	verifiedEmail: string;
	requestId?: string;
}

const normalize = (email: string): string => email.trim().toLowerCase();

/** The listed addresses: separated by commas, semicolons or white space. Anything that isn't one address is ignored. */
export function parseBootstrapEmails(value: string): Set<string> {
	return new Set(value.split(/[\s,;]+/).map(normalize).filter((email) => /^[^@]+@[^@]+$/.test(email)));
}

/**
 * Gives the roles if this person may be the first Super Admin. True when it gave them.
 * Never throws: a sign-in doesn't depend on it.
 */
export async function bootstrapSuperAdmin(db: D1Database, env: BootstrapAdminEnv, input: BootstrapInput): Promise<boolean> {
	const { tenantId, userId, requestId } = input;
	try {
		const listed = parseBootstrapEmails(await getSecret(env.BOOTSTRAP_ADMIN_EMAILS, 'BOOTSTRAP_ADMIN_EMAILS'));
		const email = normalize(input.verifiedEmail);
		if (!listed.has(email)) return false;

		const now = Date.now();
		// Names this attempt, so of two sign-ins at once only the one that wrote the setting gives roles
		const attempt = crypto.randomUUID();
		const [claim, grant] = await db.batch<{ role_id: string; name: string }>([
			db
				.prepare(
					`INSERT OR IGNORE INTO auth_settings (key, value, updated_at, updated_by)
					 SELECT ?1, CASE WHEN found.count > 0
						THEN json_object('outcome', 'already_had_one')
						ELSE json_object('outcome', 'granted', 'user_id', ?2, 'attempt', ?3) END, ?4, ?5
					 FROM (SELECT ${realSuperAdminCountSql(tenantId)} AS count) found
					 WHERE found.count > 0 OR (
						EXISTS (SELECT 1 FROM users u WHERE u.id = ?2 AND u.tenant_id = ?6 AND lower(u.email) = ?7 AND ${realPersonSql()})
						AND EXISTS (SELECT 1 FROM rbac_roles WHERE id = 'role_super_admin' AND tenant_id = ?6)
						AND NOT EXISTS (
							SELECT 1 FROM audit_events WHERE event_type = ?8
								AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.userId') = ?2 AND json_extract(metadata, '$.roleId') = 'role_super_admin' END))`
				)
				.bind(BOOTSTRAP_SETTING, userId, attempt, now, SYSTEM_USER_ID, tenantId, email, AuditEventType.ROLE_REMOVED),
			db
				.prepare(
					`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by, expires_at)
					 SELECT ?1, r.id, ?2, ?3, ?4, NULL FROM rbac_roles r
					 WHERE r.id IN ('role_super_admin', 'role_admin') AND r.tenant_id = ?2
						AND EXISTS (SELECT 1 FROM auth_settings WHERE key = ?5 AND json_extract(value, '$.attempt') = ?6)
					 ON CONFLICT (user_id, role_id, tenant_id) DO UPDATE SET
						assigned_at = excluded.assigned_at, assigned_by = excluded.assigned_by, expires_at = NULL
					 RETURNING role_id, (SELECT name FROM rbac_roles WHERE id = role_id) AS name`
				)
				.bind(userId, tenantId, now, SYSTEM_USER_ID, BOOTSTRAP_SETTING, attempt),
		]);
		const roles = grant.results ?? [];
		if (!roles.length) {
			if (claim.meta.changes) logger.info('[bootstrap-admin] Closed: a Super Admin already exists', { requestId });
			return false;
		}

		logger.warn('[bootstrap-admin] Gave the first Super Admin role', { userId, requestId });
		for (const role of roles) {
			await emitAuditEvent({
				...createRoleManagementEvent(AuditEventType.ROLE_ASSIGNED, role.role_id, role.name, SYSTEM_USER_ID, { userId, source: 'bootstrap' }),
				requestId: requestId ?? null,
			});
		}
		await env.AUTH_STORAGE?.delete(`permissions:${userId}`);
		await markAdminCountsStale(db);
		return true;
	} catch (error) {
		logger.error('[bootstrap-admin] Failed; the sign-in goes on', { userId, requestId, error: error instanceof Error ? error.message : String(error) });
		return false;
	}
}
