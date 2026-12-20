/**
 * 0066_role_grants_default_tenant: roles are read in the request's tenant, so a default account's grants
 * that carry another tenant's ID move to 'default' first, and nobody loses a role.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import migration from '../../migrations/0066_role_grants_default_tenant.sql?raw';
import qaMigration from '../../migrations-qa/0067_role_grants_default_tenant.sql?raw';
import { rolesOf } from '../security/role-changes';
import { setupDatabase, sqlStatements } from '../test-setup';

const db = env.AUTH_DB;
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
const migrate = async () => {
	for (const statement of sqlStatements(migration)) await db.prepare(statement).run();
};
const grant = (user: string, role: string, tenant: string, expires: number | null = null) =>
	run(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by, expires_at) VALUES (?, ?, ?, 1, 'test', ?)`, user, role, tenant, expires);
const rows = async () =>
	(await db.prepare('SELECT user_id, role_id, tenant_id, expires_at FROM rbac_user_roles ORDER BY user_id, role_id, tenant_id').all()).results;

const LATER = Date.now() + 864e5;
const SOONER = Date.now() + 3600e3;

beforeEach(async () => {
	await setupDatabase();
	await run('DELETE FROM rbac_user_roles');
	for (const id of ['default', 'legacy', 'other']) {
		await run(`INSERT OR IGNORE INTO tenants (id, name, status, created_at, updated_at) VALUES (?, ?, 'active', 1, 1)`, id, id);
	}
	for (const [id, role] of [['role_super_admin', 'Super Admin'], ['role_admin', 'Admin'], ['role_moderator', 'Moderator']]) {
		await run(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, created_at, updated_at) VALUES (?, ?, 'default', 1, 1)`, id, role);
	}
	for (const [id, tenant] of [['usr_a', 'default'], ['usr_b', 'default'], ['usr_c', 'default'], ['usr_d', 'default'], ['usr_x', 'legacy']]) {
		await run(`INSERT OR REPLACE INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, 1)`, id, tenant, `${id}@example.com`);
	}
});

describe('0066 role grants', () => {
	it('is the same in QA', () => {
		expect(qaMigration.replace('0067_', '0066_')).toBe(migration);
	});

	it("moves a default account's grants to 'default', keeping the later end", async () => {
		await grant('usr_a', 'role_super_admin', 'legacy');
		await grant('usr_b', 'role_admin', 'default', SOONER);
		await grant('usr_b', 'role_admin', 'legacy', LATER);
		await grant('usr_c', 'role_admin', 'default', SOONER);
		await grant('usr_c', 'role_admin', 'legacy', null);
		await grant('usr_c', 'role_admin', 'other', LATER);
		await grant('usr_d', 'role_moderator', 'legacy', SOONER);
		await grant('usr_d', 'role_moderator', 'other', LATER);
		await grant('usr_x', 'role_admin', 'legacy');
		const before = await Promise.all(['usr_a', 'usr_b', 'usr_c', 'usr_d'].map(async (id) => (await rolesOf(db, id)).length));
		expect(before).toEqual([0, 1, 1, 0]);

		await migrate();
		expect(await rows()).toEqual([
			{ user_id: 'usr_a', role_id: 'role_super_admin', tenant_id: 'default', expires_at: null },
			{ user_id: 'usr_b', role_id: 'role_admin', tenant_id: 'default', expires_at: LATER },
			{ user_id: 'usr_c', role_id: 'role_admin', tenant_id: 'default', expires_at: null },
			{ user_id: 'usr_d', role_id: 'role_moderator', tenant_id: 'default', expires_at: LATER },
			// Another tenant's account is left as it is
			{ user_id: 'usr_x', role_id: 'role_admin', tenant_id: 'legacy', expires_at: null },
		]);
		expect((await rolesOf(db, 'usr_a')).map((r) => r.id)).toEqual(['role_super_admin']);

		const again = await rows();
		await migrate();
		expect(await rows()).toEqual(again);
	});

	it("changes nothing when every grant is already 'default'", async () => {
		await grant('usr_a', 'role_super_admin', 'default');
		await grant('usr_b', 'role_admin', 'default', SOONER);
		const before = await rows();
		await migrate();
		expect(await rows()).toEqual(before);
	});
});
