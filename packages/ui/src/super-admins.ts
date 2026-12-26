/**
 * The last Super Admin, in SQL, for every app that reads the Auth database (Auth, Profile): a brand always keeps
 * one Super Admin on a live account (each brand its own), so the last one can't lose the role or delete their own account.
 */
import { SYSTEM_USER_IDS } from '@al-ummah-now/openauth/user/system';
import { BRAND } from './brand/index.ts';

const SYSTEM_IDS_SQL = SYSTEM_USER_IDS.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');

/** An account's roles in force in one tenant: bind the account ID, the tenant ID, then the time now in milliseconds. */
export const ROLES_IN_FORCE_SQL = `SELECT ur.role_id AS id, r.name AS name FROM rbac_user_roles ur LEFT JOIN rbac_roles r ON r.id = ur.role_id
	WHERE ur.user_id = ? AND ur.tenant_id = ? AND (ur.expires_at IS NULL OR ur.expires_at > ?)`;

const sqlText = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** The Super Admin role of `r` (rbac_roles), by ID or by name. */
const SUPER_ADMIN_ROLE_SQL = `(r.id = 'role_super_admin' OR lower(replace(replace(trim(r.name), ' ', '_'), '-', '_')) = 'super_admin')`;

/**
 * An admin gave `u` (users) another email address, and nobody has signed in there since: the address can be a
 * mistyped one. The change is the account's last sign-out (user_revocations, in seconds; last_login_at is in ms).
 */
const UNPROVEN_ADDRESS_SQL = `EXISTS (SELECT 1 FROM user_revocations v
	WHERE v.user_id = u.id AND v.reason = 'email_changed' AND COALESCE(u.last_login_at, 0) < v.revoked_before * 1000)`;

/** True while someone other than the account in `userSql` is a Super Admin of the tenant for good, on a live account they can sign in to. */
export const anotherSuperAdminSql = (userSql: string, tenantId: string): string => `EXISTS (
	SELECT 1 FROM rbac_user_roles o JOIN rbac_roles r ON r.id = o.role_id JOIN users u ON u.id = o.user_id
	WHERE ${SUPER_ADMIN_ROLE_SQL}
	  AND o.user_id <> ${userSql} AND o.tenant_id = ${sqlText(tenantId)} AND o.expires_at IS NULL
	  AND u.status = 'active' AND u.deleted_at IS NULL AND u.id NOT IN (${SYSTEM_IDS_SQL}) AND NOT ${UNPROVEN_ADDRESS_SQL})`;

/** Seeded by apps/auth/scripts/seed-openauth-roles.sql on QA and stage: a Super Admin nobody can sign in as. */
const PLACEHOLDER_IDS_SQL = `${SYSTEM_IDS_SQL}, 'system_admin_user'`;

/**
 * True when `u` (users) is a live account a person can use: not a system account or a seeded placeholder, and not an
 * address no person receives mail at (reserved domains, the E2E domain).
 */
export const realPersonSql = (): string => {
	const domain = `lower(substr(u.email, instr(u.email, '@') + 1))`;
	const reserved = ['local', 'localhost', 'invalid', 'test', 'example'].map((tld) => `${domain} NOT LIKE '%.${tld}'`).join(' AND ');
	const e2e = BRAND.hosts.e2eEmailDomain;
	return `(u.status = 'active' AND u.deleted_at IS NULL AND u.id NOT IN (${PLACEHOLDER_IDS_SQL})
	  AND (u.metadata IS NULL OR NOT json_valid(u.metadata) OR json_extract(u.metadata, '$.type') IS NOT 'system')
	  AND ${domain} NOT IN ('example.com', 'example.net', 'example.org', 'localhost'${e2e ? `, ${sqlText(e2e.toLowerCase())}` : ''})
	  AND ${reserved})`;
};

/** How many real people are Super Admins of the tenant for good: what sign-in (bootstrap-admin.ts) and the release check both ask. */
export const realSuperAdminCountSql = (tenantId: string): string => `(
	SELECT COUNT(DISTINCT u.id) FROM rbac_user_roles o JOIN rbac_roles r ON r.id = o.role_id JOIN users u ON u.id = o.user_id
	WHERE ${SUPER_ADMIN_ROLE_SQL} AND o.tenant_id = ${sqlText(tenantId)} AND o.expires_at IS NULL AND ${realPersonSql()})`;

export const LAST_SUPER_ADMIN = { error: 'last_super_admin', message: 'This is the last Super Admin who can sign in. Make someone else a Super Admin first. If another one just got a new email address, they have to sign in with it first' } as const;
