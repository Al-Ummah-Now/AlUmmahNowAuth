/**
 * The admin dashboard's figures (services/admin-counts.ts, AlUmmahNowAuth#610).
 *
 * - The admin count and a role's user list read only the grants of those roles, through
 *   idx_rbac_user_roles_role_tenant_assigned (EXPLAIN QUERY PLAN with the production indexes present).
 * - Users per role and live users come from one snapshot per tenant shared by every isolate: computed
 *   once, served until it is older than the TTL or an admin change marks it stale, and recomputed by
 *   one request at a time while the others serve the previous value.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import { ADMIN_COUNT_QUERIES, SNAPSHOT_TTL_MS, countLiveUsers, countRoles, markAdminCountsStale } from '../services/admin-counts';
import { ROLE_USERS_SQL } from '../custom/role-admin-routes';

const T = 'default';
const OTHER = 'tenant_counts_other';
const db = () => env.AUTH_DB;
const now = Date.now();
const run = (sql: string, ...binds: unknown[]) => db().prepare(sql).bind(...binds).run();
const user = (id: string, tenantId = T, deletedAt: number | null = null) =>
	run(`INSERT INTO users (id, tenant_id, email, name, status, created_at, updated_at, deleted_at) VALUES (?, ?, ?, NULL, 'active', ?, ?, ?)`, id, tenantId, `${id}@example.com`, now, now, deletedAt);
const grant = (userId: string, roleId: string, expiresAt: number | null = null, tenantId = T) =>
	run(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, expires_at, assigned_by) VALUES (?, ?, ?, ?, ?, 'test')`, userId, roleId, tenantId, now, expiresAt);

beforeEach(async () => {
	for (const id of [T, OTHER]) {
		await run(`INSERT OR IGNORE INTO tenants (id, name, status, created_at, updated_at) VALUES (?, ?, 'active', 0, 0)`, id, id).catch(() => undefined);
	}
	await run(`DELETE FROM rbac_user_roles`);
	await run(`DELETE FROM users WHERE tenant_id IN (?, ?)`, T, OTHER);
	for (const [id, name] of [['ac_admin', 'Admin'], ['ac_super', 'super-admin'], ['ac_member', 'Member'], ['ac_editor', 'Editor']]) {
		await run(`INSERT OR REPLACE INTO rbac_roles (id, name, tenant_id, is_system_role, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)`, id, name, T);
	}
});

describe('admin counts', () => {
	it('count live users, users per role and distinct admins, leaving out deleted users and ended grants', async () => {
		for (let i = 0; i < 5; i++) {
			await user(`ac_u${i}`);
			await grant(`ac_u${i}`, 'ac_member');
		}
		await user('ac_gone', T, now);
		await grant('ac_gone', 'ac_admin');
		await grant('ac_u0', 'ac_admin');
		await grant('ac_u1', 'ac_admin');
		await grant('ac_u1', 'ac_super');
		await grant('ac_u2', 'ac_editor', now + 3_600_000);
		await grant('ac_u3', 'ac_editor', now - 60_000);
		await user('ac_o1', OTHER);
		await grant('ac_o1', 'ac_admin', null, OTHER);

		expect(await countLiveUsers(db(), T)).toBe(5);
		expect(await countRoles(db(), T)).toEqual({
			roles: [
				{ id: 'ac_member', name: 'Member', user_count: 5 },
				{ id: 'ac_admin', name: 'Admin', user_count: 2 },
				{ id: 'ac_editor', name: 'Editor', user_count: 1 },
				{ id: 'ac_super', name: 'super-admin', user_count: 1 },
			],
			admin_users: 2,
		});
		expect(await countLiveUsers(db(), OTHER)).toBe(1);
		expect((await countRoles(db(), OTHER)).admin_users).toBe(1);
	});

	it('serve one shared snapshot until an admin change marks it stale; admins stay exact', async () => {
		await user('ac_a');
		await grant('ac_a', 'ac_member');
		expect(await countLiveUsers(db(), T)).toBe(1);
		expect((await countRoles(db(), T)).roles).toEqual([{ id: 'ac_member', name: 'Member', user_count: 1 }]);

		// A sign-up and a grant: the snapshot (shared by every isolate) still serves; the admin count does not wait
		await user('ac_b');
		await grant('ac_b', 'ac_member');
		await grant('ac_b', 'ac_admin');
		expect(await countLiveUsers(db(), T)).toBe(1);
		const served = await countRoles(db(), T);
		expect(served.roles).toEqual([{ id: 'ac_member', name: 'Member', user_count: 1 }]);
		expect(served.admin_users).toBe(1);

		await markAdminCountsStale(db());
		expect(await countLiveUsers(db(), T)).toBe(2);
		expect((await countRoles(db(), T)).roles).toEqual([
			{ id: 'ac_member', name: 'Member', user_count: 2 },
			{ id: 'ac_admin', name: 'Admin', user_count: 1 },
		]);
	});

	it('recompute after the TTL', async () => {
		await user('ac_a');
		expect(await countLiveUsers(db(), T)).toBe(1);
		await user('ac_b');
		const clock = vi.spyOn(Date, 'now');
		try {
			clock.mockReturnValue(Date.now() + SNAPSHOT_TTL_MS - 5_000);
			expect(await countLiveUsers(db(), T)).toBe(1);
			clock.mockReturnValue(Date.now() + 10_000);
			expect(await countLiveUsers(db(), T)).toBe(2);
		} finally {
			clock.mockRestore();
		}
	});

	it('one request recomputes a stale snapshot; one that loses the claim serves the previous value', async () => {
		await user('ac_a');
		expect(await countLiveUsers(db(), T)).toBe(1);
		await user('ac_b');
		await markAdminCountsStale(db());
		// Another request claimed it a moment ago (computed_at moved on from 0)
		await run(`UPDATE admin_count_snapshots SET computed_at = ? WHERE tenant_id = ? AND name = 'live_users'`, Date.now(), T);
		expect(await countLiveUsers(db(), T)).toBe(1);
		await markAdminCountsStale(db());
		expect(await countLiveUsers(db(), T)).toBe(2);
	});
});

describe('admin count query plans', () => {
	beforeAll(async () => {
		// The production indexes on these tables (openauth's): the planner must still pick the new one
		for (const sql of [
			'CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_expires ON rbac_user_roles(expires_at)',
			'CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_role ON rbac_user_roles(role_id)',
			'CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_tenant ON rbac_user_roles(tenant_id)',
			'CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_user ON rbac_user_roles(user_id, tenant_id)',
			'CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id)',
		]) {
			await run(sql);
		}
	});

	async function plan(sql: string, ...binds: unknown[]): Promise<string> {
		const res = await db().prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
		return (res.results ?? []).map((r) => r.detail).join('\n');
	}
	// A full read of either big table: "SCAN ur", "SCAN u USING INDEX ..." (an index walk is still every row)
	const FULL_SCAN = /^SCAN (ur|u|users|rbac_user_roles)\b/m;

	it("admins: only the admin roles' grants of the tenant", async () => {
		const text = await plan(ADMIN_COUNT_QUERIES.adminUsers, T);
		expect(text).not.toMatch(FULL_SCAN);
		expect(text).toMatch(/SEARCH ur USING INDEX idx_rbac_user_roles_role_tenant_assigned \(role_id=\? AND tenant_id=\?\)/);
		expect(text).toMatch(/SEARCH u USING INDEX sqlite_autoindex_users_1 \(id=\?\)/);
	});

	it("a role's users: one index range in grant order, no sort, stops at the limit", async () => {
		const text = await plan(ROLE_USERS_SQL, 'role_x', T);
		expect(text).not.toMatch(FULL_SCAN);
		expect(text).toMatch(/SEARCH ur USING INDEX idx_rbac_user_roles_role_tenant_assigned \(role_id=\? AND tenant_id=\?\)/);
		expect(text).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/);
	});

	it('a snapshot read is one primary-key row', async () => {
		const text = await plan(ADMIN_COUNT_QUERIES.snapshotRead, T, 'live_users');
		expect(text).toMatch(/SEARCH admin_count_snapshots USING INDEX sqlite_autoindex_admin_count_snapshots_1 \(tenant_id=\? AND name=\?\)/);
	});
});
