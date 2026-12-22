/** The first Super Admin of an environment (security/bootstrap-admin.ts, docs/BOOTSTRAP_ADMIN.md), on the real schema and through real sign-ins. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt } from 'jose';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { realSuperAdminCountSql } from '../../../../packages/ui/src/super-admins.ts';
import { getAuditEmitter } from '../audit-emitter';
import type { AuditEvent } from '../audit-events';
import { createOnSuccessHandler, type UserServiceLike } from '../handlers/auth-handlers';
import { bootstrapSuperAdmin, BOOTSTRAP_SETTING, parseBootstrapEmails } from '../security/bootstrap-admin';
import { addUser, AUN, Browser, dbOf, E, grant, PASSWORD, SECOND, setupTwoTenants, storageOf, userId } from './helpers/two-tenants';

const OWNER = 'owner@mail.alummahnow.net';
const OTHER = 'other@mail.alummahnow.net';
const bindings = E as unknown as { BOOTSTRAP_ADMIN_EMAILS?: unknown };
const db = dbOf(AUN);
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
const rolesOf = async (who: string, issuer = AUN) =>
	(await dbOf(issuer).prepare('SELECT role_id FROM rbac_user_roles WHERE user_id = ? ORDER BY role_id').bind(userId(issuer, who)).all<{ role_id: string }>()).results.map((r) => r.role_id);
const setting = async (): Promise<{ outcome: string; user_id?: string } | null> => {
	const row = await db.prepare('SELECT value FROM auth_settings WHERE key = ?').bind(BOOTSTRAP_SETTING).first<{ value: string }>();
	return row && JSON.parse(row.value);
};
const realCount = async () => (await db.prepare(`SELECT ${realSuperAdminCountSql('default')} AS n`).first<{ n: number }>())!.n;
const attempt = (who: string, email: string, list: unknown = OWNER, database = db) =>
	bootstrapSuperAdmin(database, { BOOTSTRAP_ADMIN_EMAILS: list, AUTH_STORAGE: E.AUTH_STORAGE }, { tenantId: 'default', userId: userId(AUN, who), verifiedEmail: email });
const signedInRoles = async (email: string, issuer = AUN) =>
	(decodeJwt((await new Browser().signIn(issuer, email)).access_token) as { properties: { roles: string[] } }).properties.roles.sort();

const ALL = ['role_admin', 'role_member', 'role_super_admin'];
const MEMBER = ['role_member'];
let audited: AuditEvent[];
let remove: () => void;

beforeAll(async () => {
	remove = await setupTwoTenants();
	for (const issuer of [AUN, SECOND]) {
		for (const email of [OWNER, OTHER]) await Storage.set(storageOf(issuer), ['email', email, 'password'], await ScryptHasher().hash(PASSWORD[issuer]));
	}
}, 60_000);
afterAll(() => remove());

beforeEach(async () => {
	await run('DELETE FROM auth_settings WHERE key = ?', BOOTSTRAP_SETTING);
	await run('DELETE FROM rbac_user_roles');
	await run(`DELETE FROM audit_events WHERE event_type = 'rbac.role.removed'`);
	await grant(AUN, 'admin', 'role_super_admin'); // admin@example.com: a test account, so not a real one
	await addUser(AUN, 'owner', OWNER, 'role_member');
	await addUser(AUN, 'other', OTHER, 'role_member');
	audited = [];
	const emitter = getAuditEmitter();
	const emit = emitter.emit.bind(emitter);
	vi.spyOn(emitter, 'emit').mockImplementation(async (event) => {
		audited.push(event);
		await emit(event);
	});
});
afterEach(() => {
	delete bindings.BOOTSTRAP_ADMIN_EMAILS;
	vi.restoreAllMocks();
});

describe('signing in', () => {
	it('gives the listed person both roles, already in this sign-in\'s token', async () => {
		bindings.BOOTSTRAP_ADMIN_EMAILS = `someone@else.org, ${OWNER.toUpperCase()}`;
		expect(await signedInRoles(OWNER)).toEqual(['Admin', 'Member', 'Super Admin']);
		expect(await rolesOf('owner')).toEqual(ALL);
		expect(await setting()).toMatchObject({ outcome: 'granted', user_id: userId(AUN, 'owner') });
	});

	it.each([[undefined], [''], [' ,; '], [OTHER]])('without the address in the setting (%j) it works and gives nothing', async (list) => {
		bindings.BOOTSTRAP_ADMIN_EMAILS = list;
		expect(await signedInRoles(OWNER)).toEqual(['Member']);
		expect(await setting()).toBeNull();
	});

	it('still works when the setting or the database fails', async () => {
		bindings.BOOTSTRAP_ADMIN_EMAILS = { get: async () => { throw new Error('store down'); } };
		expect(await signedInRoles(OWNER)).toEqual(['Member']);
		const broken = { batch: async () => { throw new Error('D1 down'); }, prepare: () => ({ bind: () => null }) } as unknown as D1Database;
		expect(await attempt('owner', OWNER, OWNER, broken)).toBe(false);
	});

	it('one tenant\'s list gives nothing at another', async () => {
		await addUser(SECOND, 'owner', OWNER, 'role_member');
		bindings.BOOTSTRAP_ADMIN_EMAILS = OWNER;
		expect(await signedInRoles(OWNER, SECOND)).toEqual(['Member']);
	});

	// These prove the account, not that its address belongs to this person
	it.each(['passkey', 'session', 'device'])('by %s gives nothing', async (provider) => {
		const service = { getUserByEmail: async () => ({ id: userId(AUN, 'owner'), email: OWNER, status: 'active' }), updateLastLogin: async () => undefined } as unknown as UserServiceLike;
		const handler = createOnSuccessHandler(service, { getUserRoles: async () => [] } as never, {
			request: new Request(`${AUN}/authorize`), env: { BOOTSTRAP_ADMIN_EMAILS: OWNER } as never, ctx: { waitUntil: () => undefined } as never, requestId: 'r', db,
		});
		const done = async () => new Response(null, { status: 302, headers: { Location: 'https://app.example.com' } });
		const value = { provider, userID: userId(AUN, 'owner'), properties: { email: OWNER, id: userId(AUN, 'owner') }, tenantId: 'default', roles: [] };
		expect((await handler({ subject: done }, value, { id: 'default' })).status).toBe(302);
		expect(await rolesOf('owner')).toEqual(MEMBER);
		expect((await handler({ subject: done }, { ...value, provider: 'password' }, { id: 'default' })).status).toBe(302);
		expect(await rolesOf('owner')).toEqual(ALL);
	});
});

describe('once', () => {
	it('two sign-ins at once and later ones give the roles and the audit events a single time', async () => {
		expect((await Promise.all([attempt('owner', OWNER), attempt('owner', OWNER)])).sort()).toEqual([false, true]);
		expect(await attempt('owner', OWNER)).toBe(false);
		expect(audited.map((e) => [e.eventType, e.metadata?.roleId, e.metadata?.userId, e.metadata?.source]).sort()).toEqual([
			['rbac.role.assigned', 'role_admin', userId(AUN, 'owner'), 'bootstrap'],
			['rbac.role.assigned', 'role_super_admin', userId(AUN, 'owner'), 'bootstrap'],
		]);
		expect(JSON.stringify(audited)).not.toContain(OWNER);
	});

	it('of two listed people only the first gets the roles', async () => {
		const list = `${OWNER};${OTHER}`;
		expect((await Promise.all([attempt('owner', OWNER, list), attempt('other', OTHER, list)])).filter(Boolean)).toHaveLength(1);
		expect(await realCount()).toBe(1);
	});

	it('a role taken away never comes back, whoever is left', async () => {
		await attempt('owner', OWNER);
		await run('DELETE FROM rbac_user_roles');
		expect(await attempt('owner', OWNER)).toBe(false);
		expect(await attempt('other', OTHER, OTHER)).toBe(false);
		expect(await rolesOf('owner')).toEqual([]);
	});

	it('a role taken away before the setting existed does not come back either', async () => {
		await run(
			`INSERT INTO audit_events (id, timestamp, event_type, severity, success, metadata) VALUES ('removed-1', '2026-12-01T00:00:00Z', 'rbac.role.removed', 'info', 1, ?)`,
			JSON.stringify({ roleId: 'role_super_admin', userId: userId(AUN, 'owner') })
		);
		expect(await attempt('owner', OWNER)).toBe(false);
		expect(await setting()).toBeNull();
		expect(await attempt('other', OTHER, OTHER)).toBe(true);
	});

	it('where a real Super Admin exists it gives nothing and closes for good', async () => {
		await grant(AUN, 'other', 'role_super_admin');
		expect(await attempt('owner', OWNER)).toBe(false);
		expect(await setting()).toEqual({ outcome: 'already_had_one' });
		await run('DELETE FROM rbac_user_roles');
		expect(await attempt('owner', OWNER)).toBe(false);
		expect(await rolesOf('owner')).toEqual([]);
	});
});

describe('who can be given it', () => {
	it.each(['suspended', 'deleted', 'invited'])('not a %s account', async (status) => {
		await run('UPDATE users SET status = ? WHERE id = ?', status, userId(AUN, 'owner'));
		expect(await attempt('owner', OWNER)).toBe(false);
	});
	it('not an account whose address is another one', async () => {
		expect(await attempt('other', OWNER)).toBe(false);
	});
	it('not a test address, even when listed', async () => {
		await addUser(AUN, 'e2e', 'qa@e2e.alummahnow.net');
		expect(await attempt('e2e', 'qa@e2e.alummahnow.net', 'qa@e2e.alummahnow.net')).toBe(false);
	});
	it('reads the list however it is separated, exact addresses only', () => {
		expect([...parseBootstrapEmails(' A@b.org,c@d.org;\n e@f.org  @x.org no-at a@b@c *')]).toEqual(['a@b.org', 'c@d.org', 'e@f.org']);
	});
});

describe('a real Super Admin', () => {
	const superAdmin = async (email: string, sql?: string) => {
		await addUser(AUN, 'counted', email, 'role_super_admin');
		if (sql) await run(sql, userId(AUN, 'counted'));
		return realCount();
	};
	it('is a live person with a lasting role', async () => {
		expect(await realCount()).toBe(0);
		expect(await superAdmin('someone@gmail.com')).toBe(1);
	});
	it.each(['system-admin@internal.local', 'x@example.com', 'x@a.test', 'qa-superadmin@e2e.alummahnow.net', 'X@E2E.alummahnow.net'])('is not %s', async (email) => {
		expect(await superAdmin(email)).toBe(0);
	});
	it.each([
		['suspended', `UPDATE users SET status = 'suspended' WHERE id = ?`],
		['deleted', `UPDATE users SET deleted_at = 1 WHERE id = ?`],
		['expiring', `UPDATE rbac_user_roles SET expires_at = 9999999999999 WHERE user_id = ?`],
		['a system account', `UPDATE users SET metadata = '{"type":"system"}' WHERE id = ?`],
	])('is not %s', async (_, sql) => {
		expect(await superAdmin('someone@gmail.com', sql)).toBe(0);
	});
	it('is not lost to unreadable metadata', async () => {
		expect(await superAdmin('someone@gmail.com', `UPDATE users SET metadata = 'not json' WHERE id = ?`)).toBe(1);
	});
});
