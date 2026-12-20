/**
 * The last Super Admin, in SQL, for every app that reads the Auth database (Auth, Profile): a brand always keeps
 * one Super Admin on a live account (each brand its own), so the last one can't lose the role or delete their own account.
 */
import { SYSTEM_USER_IDS } from '@al-ummah-now/openauth/user/system';

const SYSTEM_IDS_SQL = SYSTEM_USER_IDS.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');

/** An account's roles in force in one tenant: bind the account ID, the tenant ID, then the time now in milliseconds. */
export const ROLES_IN_FORCE_SQL = `SELECT ur.role_id AS id, r.name AS name FROM rbac_user_roles ur LEFT JOIN rbac_roles r ON r.id = ur.role_id
	WHERE ur.user_id = ? AND ur.tenant_id = ? AND (ur.expires_at IS NULL OR ur.expires_at > ?)`;

const sqlText = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** True while someone other than the account in `userSql` is a Super Admin of the tenant for good, on a live account. */
export const anotherSuperAdminSql = (userSql: string, tenantId: string): string => `EXISTS (
	SELECT 1 FROM rbac_user_roles o JOIN rbac_roles r ON r.id = o.role_id JOIN users u ON u.id = o.user_id
	WHERE (r.id = 'role_super_admin' OR lower(replace(replace(trim(r.name), ' ', '_'), '-', '_')) = 'super_admin')
	  AND o.user_id <> ${userSql} AND o.tenant_id = ${sqlText(tenantId)} AND o.expires_at IS NULL
	  AND u.status = 'active' AND u.deleted_at IS NULL AND u.id NOT IN (${SYSTEM_IDS_SQL}))`;

export const LAST_SUPER_ADMIN = { error: 'last_super_admin', message: 'This is the last Super Admin. Make someone else a Super Admin first' } as const;
