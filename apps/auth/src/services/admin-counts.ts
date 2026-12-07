/**
 * The admin dashboard's figures: live users, users per role and admins (AlUmmahNowAuth#610).
 *
 * - Admins and a role's user list read only the admin roles' (or that role's) grants through
 *   idx_rbac_user_roles_role_tenant_assigned (migrations/0062): exact on every request.
 * - Users per role and live users must read every grant or every user of the tenant. They are kept
 *   in admin_count_snapshots, shared by every isolate (the old cache was per isolate and missed
 *   most requests). One request recomputes a stale snapshot while the others keep serving the
 *   previous value; an admin's role or user change marks the snapshots stale
 *   (markAdminCountsStale), so the admin sees their own change on the next read. Sign-ups and
 *   other background changes show within SNAPSHOT_TTL_MS.
 *
 * Not triggers on users / rbac_user_roles: D1 counts trigger writes in meta.changes, and many
 * writes to those tables check meta.changes === 1.
 */
import { SYSTEM_USER_IDS_SQL } from '../security/system-accounts';

/** How many live users hold each role, and how many hold admin or super_admin (the dashboard). */
export interface RoleCounts {
	roles: Array<{ id: string; name: string; user_count: number }>;
	admin_users: number;
}

/** How long a snapshot serves before one request recomputes it. */
export const SNAPSHOT_TTL_MS = 10 * 60_000;

// The live, unexpired grants of live people: deleted users and system accounts left out, like the list
const LIVE_GRANTS_SQL = `
	FROM rbac_user_roles ur
	JOIN rbac_roles r ON r.id = ur.role_id
	JOIN users u ON u.id = ur.user_id AND u.tenant_id = ur.tenant_id
	WHERE ur.tenant_id = ?1 AND u.deleted_at IS NULL AND u.id NOT IN (${SYSTEM_USER_IDS_SQL})
		AND (ur.expires_at IS NULL OR ur.expires_at > unixepoch() * 1000)`;

// Role names normalised as isSuperAdmin does ("Super Admin", "super-admin", "super_admin")
const ADMIN_ROLE_NAME_SQL = `lower(replace(replace(trim(name), ' ', '_'), '-', '_')) IN ('admin', 'super_admin')`;

export const ADMIN_COUNT_QUERIES = {
	/** Live users of a tenant, system accounts left out (a full count: served from a snapshot). */
	liveUsers: `
		SELECT
			(SELECT COUNT(*) FROM users WHERE tenant_id = ?1 AND deleted_at IS NULL)
			- (SELECT COUNT(*) FROM users WHERE id IN (${SYSTEM_USER_IDS_SQL}) AND tenant_id = ?1 AND deleted_at IS NULL)
			AS count`,
	/** Users per role (reads every live grant: served from a snapshot). */
	usersByRole: `SELECT r.id AS id, r.name AS name, COUNT(*) AS user_count ${LIVE_GRANTS_SQL} GROUP BY r.id, r.name ORDER BY user_count DESC, r.name`,
	/** Distinct live users holding admin or super_admin: only those roles' grants of the tenant are read. */
	adminUsers: `
		SELECT COUNT(DISTINCT ur.user_id) AS count ${LIVE_GRANTS_SQL}
			AND ur.role_id IN (SELECT id FROM rbac_roles WHERE ${ADMIN_ROLE_NAME_SQL})`,
	snapshotRead: `SELECT value, computed_at FROM admin_count_snapshots WHERE tenant_id = ?1 AND name = ?2`,
	/** Claim a stale snapshot: exactly one request sees changes = 1 and recomputes. */
	snapshotClaim: `UPDATE admin_count_snapshots SET computed_at = ?3 WHERE tenant_id = ?1 AND name = ?2 AND computed_at = ?4`,
	snapshotWrite: `INSERT INTO admin_count_snapshots (tenant_id, name, value, computed_at) VALUES (?1, ?2, ?3, ?4)
		ON CONFLICT(tenant_id, name) DO UPDATE SET value = excluded.value, computed_at = excluded.computed_at`,
} as const;

async function snapshot<T>(db: D1Database, tenantId: string, name: string, load: () => Promise<T>): Promise<T> {
	const now = Date.now();
	const row = await db.prepare(ADMIN_COUNT_QUERIES.snapshotRead).bind(tenantId, name).first<{ value: string; computed_at: number }>();
	if (row && now - row.computed_at < SNAPSHOT_TTL_MS) return JSON.parse(row.value) as T;
	if (row) {
		// Someone else is already recomputing it: serve the previous value meanwhile
		const claim = await db.prepare(ADMIN_COUNT_QUERIES.snapshotClaim).bind(tenantId, name, now, row.computed_at).run();
		if (claim.meta.changes !== 1) return JSON.parse(row.value) as T;
	}
	let value: T;
	try {
		value = await load();
	} catch (error) {
		// Let the next request try again rather than serve the old value for a whole TTL
		if (row) await db.prepare(ADMIN_COUNT_QUERIES.snapshotClaim).bind(tenantId, name, 0, now).run().catch(() => undefined);
		throw error;
	}
	await db.prepare(ADMIN_COUNT_QUERIES.snapshotWrite).bind(tenantId, name, JSON.stringify(value), Date.now()).run();
	return value;
}

/**
 * After an admin changes roles or users: the next read of every tenant's snapshots recomputes
 * them (a handful of rows). Best effort: a failure here only delays the figures by the TTL.
 */
export async function markAdminCountsStale(db: D1Database): Promise<void> {
	try {
		await db.prepare(`UPDATE admin_count_snapshots SET computed_at = 0 WHERE computed_at > 0`).run();
	} catch (error) {
		console.warn('Failed to mark admin counts stale:', error instanceof Error ? error.message : String(error));
	}
}

export function countLiveUsers(db: D1Database, tenantId: string): Promise<number> {
	return snapshot(db, tenantId, 'live_users', async () => {
		const row = await db.prepare(ADMIN_COUNT_QUERIES.liveUsers).bind(tenantId).first<{ count: number }>();
		return Math.max(0, row?.count ?? 0);
	});
}

export async function countRoles(db: D1Database, tenantId: string): Promise<RoleCounts> {
	const [roles, admins] = await Promise.all([
		snapshot(db, tenantId, 'users_by_role', async () => {
			const res = await db.prepare(ADMIN_COUNT_QUERIES.usersByRole).bind(tenantId).all<{ id: string; name: string; user_count: number }>();
			return res.results ?? [];
		}),
		db.prepare(ADMIN_COUNT_QUERIES.adminUsers).bind(tenantId).first<{ count: number }>(),
	]);
	return { roles, admin_users: admins?.count ?? 0 };
}
