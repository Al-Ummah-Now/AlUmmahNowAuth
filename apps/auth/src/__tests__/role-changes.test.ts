/**
 * Who may change roles and the accounts that hold them (security/role-changes.ts), through the worker:
 * every admin route that gives or takes a role, or changes an account, with each kind of admin.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { hashClientSecret } from '@al-ummah-now/openauth';
import { highestRank, mayChange, mayGive, rankOfNames, roleRank } from '../../../../packages/ui/src/role-rank.ts';
import schema from '../../schema.snapshot.sql?raw';
import worker from '../index';
import { createActionRunner } from '../moderation/actions';
import { sqlStatements } from '../test-setup';
import { isLastSuperAdmin } from '../security/role-changes';
import { runInTenant } from '../../../../packages/tenancy/src/index.ts';
import { TEST_TENANT } from '../../../../packages/tenancy/src/testing.ts';

const ISSUER = 'https://auth.qa.alummahnow.net';
const SECRET = 'machine-secret-for-tests';
const queued: unknown[] = [];
const E = {
	...(env as object),
	ENVIRONMENT: 'qa',
	OPENAUTH_ISSUER: ISSUER,
	SESSION_SECRET: 'ab'.repeat(32),
	MODERATION_QUEUE: { send: async (m: unknown) => void queued.push(m) },
} as unknown as Env;
const db = E.AUTH_DB;
const now = Date.now();
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();

const SUPER = 'usr_super';
const SUPER_2 = 'usr_super2';
const ADMIN = 'usr_admin';
const ADMIN_2 = 'usr_admin2';
const MODERATOR = 'usr_moderator';
const MEMBER = 'usr_member';
const PEOPLE: Record<string, string> = { [SUPER]: 'role_super_admin', [SUPER_2]: 'role_super_admin', [ADMIN]: 'role_admin', [ADMIN_2]: 'role_admin', [MODERATOR]: 'role_moderator', [MEMBER]: 'role_member' };
const CUSTOM = 'role_custom';

async function call(path: string, init: RequestInit = {}): Promise<Response> {
	const ctx = createExecutionContext();
	const headers = new Headers(init.headers);
	headers.set('host', new URL(ISSUER).host);
	const res = await worker.fetch!(new Request(ISSUER + path, { ...init, headers, redirect: 'manual' }) as never, E, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

let machine: string;
async function as(actor: string, method: string, path: string, body?: object) {
	const res = await call(`/admin${path}`, {
		method,
		headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': actor, 'content-type': 'application/json' },
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	const answer = (await res.json().catch(() => ({}))) as { error?: string };
	return { status: res.status, error: answer.error };
}
const REFUSED = { status: 403, error: 'role_not_allowed' };
const LAST = { status: 409, error: 'last_super_admin' };
const holds = async (user: string, role: string) => !!(await db.prepare('SELECT 1 FROM rbac_user_roles WHERE user_id = ? AND role_id = ?').bind(user, role).first());
const statusOf = async (user: string) => (await db.prepare('SELECT status FROM users WHERE id = ?').bind(user).first<{ status: string }>())?.status;

beforeAll(async () => {
	// The whole schema as deployed, in place of the part test-setup makes
	const { results } = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'`).all<{ name: string }>();
	// A table goes after the ones that refer to it
	let left = results.map(({ name }) => name);
	for (let before = 0; left.length && left.length !== before; ) {
		before = left.length;
		const kept: string[] = [];
		for (const name of left) await db.prepare(`DROP TABLE "${name}"`).run().catch(() => kept.push(name));
		left = kept;
	}
	expect(left).toEqual([]);
	for (const statement of sqlStatements(schema)) await db.prepare(statement).run();
	await run(`INSERT OR IGNORE INTO tenants (id, name, status, created_at, updated_at) VALUES ('default', 'Default', 'active', 1, 1)`);
	for (const [id, name, system] of [['role_super_admin', 'Super Admin', 1], ['role_admin', 'Admin', 1], ['role_member', 'Member', 1], ['role_moderator', 'Moderator', 1]] as const) {
		await run(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, is_system_role, created_at, updated_at) VALUES (?, ?, 'default', ?, ?, ?)`, id, name, system, now, now);
	}
	await run(
		`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
		 VALUES ('machine', 'default', 'machine', ?, '["client_credentials"]', '["admin:users","admin:roles","invite:users"]', '[]', '{}', 1, ?, ?)`,
		await hashClientSecret(SECRET), now, now
	);
	await run(`INSERT OR IGNORE INTO rbac_permissions (id, name, client_id, resource, action, created_at) VALUES ('perm_moderation', 'moderation_requests:manage', 'machine', 'moderation_requests', 'manage', 1)`);
	for (const role of ['role_admin', 'role_super_admin']) {
		await run(
			`INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_id, granted_at, granted_by)
			 SELECT ?, id, 1, 'test' FROM rbac_permissions WHERE name = 'moderation_requests:manage' LIMIT 1`, role
		);
	}
	const res = await call('/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'machine', client_secret: SECRET, scope: 'admin:users admin:roles' }).toString(),
	});
	machine = ((await res.json()) as { access_token: string }).access_token;
	expect(machine).toBeTruthy();
});

beforeEach(async () => {
	queued.length = 0;
	await run('DELETE FROM rbac_user_roles');
	await run('DELETE FROM admin_deletions');
	await run(`INSERT OR REPLACE INTO rbac_roles (id, name, tenant_id, is_system_role, created_at, updated_at) VALUES (?, 'Custom', 'default', 0, ?, ?)`, CUSTOM, now, now);
	for (const [id, role] of Object.entries(PEOPLE)) {
		await run(`INSERT OR REPLACE INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?, 'default', ?, 'active', ?, ?)`, id, `${id}@example.com`, now, now);
		await grant(id, role);
	}
});
const grant = (user: string, role: string, expires: number | null = null) =>
	run(`INSERT OR REPLACE INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by, expires_at) VALUES (?, ?, 'default', ?, 'test', ?)`, user, role, now, expires);

describe('the rule', () => {
	it('ranks a role by its name and its ID', () => {
		for (const name of ['Super Admin', 'super_admin', ' SUPER-ADMIN ']) expect(roleRank({ name })).toBe(2);
		expect(roleRank({ id: 'role_super_admin', name: 'Renamed' })).toBe(2);
		expect(roleRank({ id: 'role_admin_default' })).toBe(1);
		for (const name of ['Moderator', 'Billing Admin', 'Administrator', '']) expect(roleRank({ name }), name).toBe(0);
		expect(rankOfNames(['Member', 'Admin'])).toBe(1);
		expect(highestRank([])).toBe(0);
	});
	it('gives only below your own role, and everything to a Super Admin', () => {
		expect([mayGive(2, 2), mayGive(2, 1), mayGive(1, 0)]).toEqual([true, true, true]);
		expect([mayGive(1, 1), mayGive(1, 2), mayGive(0, 0)]).toEqual([false, false, false]);
		expect([mayChange(1, 1), mayChange(1, 2), mayChange(2, 2), mayChange(0, 0)]).toEqual([true, false, true, false]);
	});
});

describe('the acting account', () => {
	it.each([ADMIN, SUPER])('%s works while active, on reads and changes', async (actor) => {
		expect((await as(actor, 'GET', '/users')).status).toBe(200);
		expect((await as(actor, 'POST', `/users/${MEMBER}/roles`, { roleId: 'role_moderator' })).status).toBe(200);
	});
	it.each(['suspended', 'deleted', 'banned', 'invited'])('needs to be active, not %s', async (status) => {
		await run('UPDATE users SET status = ? WHERE id = ?', status, ADMIN);
		for (const path of ['/users', '/roles', '/deletions', '/audit-logs', '/stats', `/users/${MEMBER}/passkeys`, '/settings/staff-passkeys']) {
			expect((await as(ADMIN, 'GET', path)).status, path).toBe(403);
		}
		expect((await as(ADMIN, 'POST', `/users/${MEMBER}/roles`, { roleId: 'role_moderator' })).status).toBe(403);
		expect(await holds(MEMBER, 'role_moderator')).toBe(false);
	});
	it('needs to not be deleted', async () => {
		await run(`UPDATE users SET deleted_at = ? WHERE id = ?`, now, ADMIN);
		expect((await as(ADMIN, 'GET', '/users')).status).toBe(403);
	});
});

describe('giving and taking roles', () => {
	it.each(['role_admin', 'role_super_admin'])('%s is given by a Super Admin only', async (role) => {
		for (const who of [MEMBER, ADMIN]) expect(await as(ADMIN, 'POST', `/users/${who}/roles`, { roleId: role })).toMatchObject(REFUSED);
		expect(await holds(MEMBER, role)).toBe(false);
		expect((await as(SUPER, 'POST', `/users/${MEMBER}/roles`, { roleId: role })).status).toBe(200);
	});
	it.each([[ADMIN_2, 'role_admin'], [SUPER_2, 'role_super_admin']])("%s's %s is taken by a Super Admin only", async (who, role) => {
		expect(await as(ADMIN, 'DELETE', `/users/${who}/roles/${role}`)).toMatchObject(REFUSED);
		expect(await holds(who, role)).toBe(true);
		expect((await as(SUPER, 'DELETE', `/users/${who}/roles/${role}`)).status).toBe(200);
	});
	it('an Admin still gives and takes every other role', async () => {
		expect((await as(ADMIN, 'POST', `/users/${MEMBER}/roles`, { roleId: CUSTOM })).status).toBe(200);
		expect((await as(ADMIN, 'DELETE', `/users/${MEMBER}/roles/${CUSTOM}`)).status).toBe(200);
		expect((await as(ADMIN, 'DELETE', `/users/${MODERATOR}/roles/role_moderator`)).status).toBe(200);
	});
	it('a role that has ended gives nothing', async () => {
		await grant(ADMIN, 'role_super_admin', now - 1000);
		expect(await as(ADMIN, 'POST', `/users/${MEMBER}/roles`, { roleId: 'role_admin' })).toMatchObject(REFUSED);
	});
	it('both names of the role field are checked', async () => {
		expect(await as(ADMIN, 'POST', `/users/${MEMBER}/roles`, { roleId: 'role_member', role_id: 'role_admin' })).toMatchObject(REFUSED);
	});
});

describe('the last Super Admin', () => {
	beforeEach(() => run('DELETE FROM rbac_user_roles WHERE user_id = ?', SUPER_2));
	it('keeps the role, the account and the sign-in', async () => {
		expect(await as(SUPER, 'DELETE', `/users/${SUPER}/roles/role_super_admin`)).toMatchObject(LAST);
		expect((await as(SUPER, 'POST', `/users/${SUPER}/suspend`)).status).toBe(409);
		expect((await as(SUPER, 'DELETE', `/users/${SUPER}`)).status).toBe(409);
		expect(await holds(SUPER, 'role_super_admin')).toBe(true);
		expect(await statusOf(SUPER)).toBe('active');
	});
	it.each([
		['suspended', () => run(`UPDATE users SET status = 'suspended' WHERE id = ?`, SUPER_2).then(() => grant(SUPER_2, 'role_super_admin'))],
		['only for a while', () => grant(SUPER_2, 'role_super_admin', now + 864e5)],
	])('is the last one when the other is %s', async (_, other) => {
		await other();
		expect(await as(SUPER, 'DELETE', `/users/${SUPER}/roles/role_super_admin`)).toMatchObject(LAST);
	});
	it('two at once leave one', async () => {
		await grant(SUPER_2, 'role_super_admin');
		const answers = await Promise.all([as(SUPER, 'DELETE', `/users/${SUPER_2}/roles/role_super_admin`), as(SUPER_2, 'DELETE', `/users/${SUPER}/roles/role_super_admin`)]);
		expect(answers.filter((a) => a.status === 200).length).toBe(1);
	});
	it('also from a moderation request that waited', async () => {
		const act = createActionRunner(E);
		for (const action of ['suspend_account', 'delete_account'] as const) expect(await act(action, SUPER, 'default')).toMatchObject({ ok: false, permanent: true });
		expect(await statusOf(SUPER)).toBe('active');
		expect(await act('suspend_account', MEMBER, 'default')).toMatchObject({ ok: true });
	});
});

describe('the roles themselves', () => {
	it('no second role takes the name of Admin or Super Admin', async () => {
		for (const name of ['admin', 'super-admin', 'SUPER_ADMIN']) {
			expect(await as(ADMIN, 'POST', '/roles', { name }), name).toMatchObject(REFUSED);
			expect(await as(ADMIN, 'PATCH', `/roles/${CUSTOM}`, { name }), name).toMatchObject(REFUSED);
			expect(await as(ADMIN, 'PUT', `/roles/${CUSTOM}`, { name }), name).toMatchObject(REFUSED);
		}
	});
	it('Admin and Super Admin keep their name, and only a Super Admin changes their permissions', async () => {
		for (const role of ['role_admin', 'role_super_admin']) {
			expect((await as(SUPER, 'PATCH', `/roles/${role}`, { name: 'Other' })).status).toBe(403);
			expect((await as(SUPER, 'DELETE', `/roles/${role}`)).status).toBe(403);
			expect(await as(ADMIN, 'POST', `/roles/${role}/permissions`, { permissionId: 'perm_moderation' })).toMatchObject(REFUSED);
			expect(await as(ADMIN, 'DELETE', `/roles/${role}/permissions/perm_moderation`)).toMatchObject(REFUSED);
		}
	});
	it('an Admin still makes, renames, deletes and restores other roles', async () => {
		expect((await as(ADMIN, 'POST', '/roles', { name: `editor-${now}` })).status).toBe(201);
		expect((await as(ADMIN, 'PATCH', `/roles/${CUSTOM}`, { name: 'Helper' })).status).toBe(200);
		expect((await as(ADMIN, 'DELETE', `/roles/${CUSTOM}`)).status).toBe(200);
		expect((await as(ADMIN, 'POST', `/deletions/role/${CUSTOM}/restore`)).status).toBe(200);
	});
});

describe('accounts that hold a role', () => {
	/** Every route that changes an account. `ends`: it gives or takes the account's roles. */
	const ROUTES: [string, string, (id: string) => string, ((id: string) => object) | undefined, boolean][] = [
		['delete', 'DELETE', (id) => `/users/${id}`, undefined, true],
		['suspend', 'POST', (id) => `/users/${id}/suspend`, undefined, true],
		['unsuspend', 'POST', (id) => `/users/${id}/unsuspend`, undefined, true],
		['restore', 'POST', (id) => `/deletions/user/${id}/restore`, undefined, true],
		['delete permanently', 'POST', (id) => `/deletions/user/${id}/purge`, (id) => ({ confirm: `${id}@example.com` }), true],
		['change the email', 'PATCH', (id) => `/users/${id}`, () => ({ email: 'new@example.com' }), false],
		['change the email (PUT)', 'PUT', (id) => `/users/${id}`, () => ({ email: 'new@example.com' }), false],
		['ask for a new password', 'POST', (id) => `/users/${id}/force-password-reset`, undefined, false],
		['clear that', 'POST', (id) => `/users/${id}/clear-password-reset`, undefined, false],
		['end all sessions', 'DELETE', (id) => `/users/${id}/sessions`, undefined, false],
		['end one session', 'DELETE', (id) => `/users/${id}/sessions/s1`, undefined, false],
		['revoke tokens', 'DELETE', (id) => `/users/${id}/tokens`, undefined, false],
		['sign out everywhere', 'POST', (id) => `/users/${id}/force-logout`, undefined, false],
		['revoke tokens by body', 'POST', () => '/users/tokens/revoke', (id) => ({ user_id: id }), false],
		['revoke sessions by body', 'POST', () => '/sessions/revoke-user', (id) => ({ tenantId: 'default', userId: id }), false],
		['send a passkey link', 'POST', (id) => `/users/${id}/passkeys/setup-link`, undefined, false],
		['remove a passkey', 'DELETE', (id) => `/users/${id}/passkeys/cred1`, undefined, false],
	];
	it.each(ROUTES)('%s', async (_, method, path, body, ends) => {
		const ask = (actor: string, target: string) => as(actor, method, path(target), body?.(target));
		expect(await ask(ADMIN, SUPER)).toMatchObject(REFUSED);
		const peer = await ask(ADMIN, ADMIN_2);
		if (ends) expect(peer).toMatchObject(REFUSED);
		else expect(peer.error).not.toBe('role_not_allowed');
		for (const [actor, target] of [[ADMIN, MEMBER], [SUPER, ADMIN_2], [SUPER, SUPER_2]]) expect((await ask(actor!, target!)).error, `${actor} ${target}`).not.toBe('role_not_allowed');
	});

	it('one browser session with several accounts', async () => {
		await run(`INSERT OR REPLACE INTO browser_sessions (id, tenant_id, created_at, last_activity) VALUES ('b1', 'default', ?, ?)`, now, now);
		for (const id of [MEMBER, SUPER]) {
			await run(`INSERT OR REPLACE INTO account_sessions (id, browser_session_id, user_id, authenticated_at, expires_at, subject_type, refresh_token, client_id) VALUES (?, 'b1', ?, ?, ?, 'user', 'r', 'machine')`, `a_${id}`, id, now, now + 1e6);
		}
		expect(await as(ADMIN, 'POST', '/sessions/revoke', { sessionId: 'b1', tenantId: 'default' })).toMatchObject(REFUSED);
		expect((await as(SUPER, 'POST', '/sessions/revoke', { sessionId: 'b1', tenantId: 'default' })).error).not.toBe('role_not_allowed');
	});

	it('an encoded path names the same account', async () => {
		expect(await as(ADMIN, 'DELETE', '/users/usr%5Fsuper')).toMatchObject(REFUSED);
		expect((await as(ADMIN, 'DELETE', '/users/%E0%A4%A')).status).toBe(400);
		expect(await statusOf(SUPER)).toBe('active');
	});

	it('only a path under /admin/users is an account', async () => {
		expect((await as(SUPER, 'DELETE', `/users${MEMBER}`)).status).toBe(404);
		expect(await statusOf(MEMBER)).toBe('active');
	});
});

describe('invites', () => {
	const INVITE = `inv_${'a'.repeat(32)}`;
	const INVITED = `usr_${'b'.repeat(32)}`;
	beforeEach(async () => {
		await run(`INSERT OR REPLACE INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?, 'default', 'invited@example.com', 'invited', ?, ?)`, INVITED, now, now);
		await run(
			`INSERT OR REPLACE INTO user_invites (id, tenant_id, user_id, email, client_id, invited_by, created_at, updated_at, expires_at) VALUES (?, 'default', ?, 'invited@example.com', 'machine', 'test', ?, ?, ?)`,
			INVITE, INVITED, now, now, now + 864e5
		);
	});
	const app = (method: string, path: string, body: object) =>
		call(`/provisioning/invites${path}`, { method, headers: { authorization: `Basic ${btoa(`machine:${SECRET}`)}`, 'content-type': 'application/json' }, body: JSON.stringify({ actor: { userId: ADMIN, email: 'a@example.com' }, ...body }) });

	it('an invite of an account with a higher role is withdrawn by a Super Admin only', async () => {
		await grant(INVITED, 'role_admin');
		expect(await as(ADMIN, 'POST', `/invites/${INVITE}/revoke`)).toMatchObject(REFUSED);
		expect((await as(SUPER, 'POST', `/invites/${INVITE}/revoke`)).status).toBe(200);
	});
	it('any other invite by an Admin, as before', async () => {
		expect((await as(ADMIN, 'POST', `/invites/${INVITE}/revoke`)).status).toBe(200);
	});
	it.each(['link', 'revoke', 'restore', 'purge'])("an app's %s leaves such an account alone", async (action) => {
		const { INVITE_CLIENT_SCOPE } = await import('../../../../packages/auth-contract/client-scopes');
		await run(`UPDATE oauth_clients SET scopes = ? WHERE id = 'machine'`, JSON.stringify(['admin:users', 'admin:roles', INVITE_CLIENT_SCOPE]));
		const body = { tokenHash: 'c'.repeat(64), confirm: 'invited@example.com' };
		await grant(INVITED, 'role_admin');
		expect((await app('POST', `/${INVITE}/${action}`, body)).status).toBe(403);
		await run('DELETE FROM rbac_user_roles WHERE user_id = ?', INVITED);
		expect((await app('POST', `/${INVITE}/${action}`, body)).status).not.toBe(403);
	});
	it.each(['Admin', 'Super Admin', 'Moderator'])('an app never invites someone as %s', async (role) => {
		const { INVITE_CLIENT_SCOPE } = await import('../../../../packages/auth-contract/client-scopes');
		await run(`UPDATE oauth_clients SET scopes = ? WHERE id = 'machine'`, JSON.stringify(['admin:users', 'admin:roles', INVITE_CLIENT_SCOPE]));
		const res = await app('POST', '', { inviteId: `inv_${'d'.repeat(32)}`, userId: `usr_${'d'.repeat(32)}`, email: 'fresh@example.com', roles: [role], sendEmail: false });
		expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([403, 'role_not_grantable']);
	});
});

describe('moderation requests', () => {
	const file = (id: string, subject: string, action: string) =>
		run(
			`INSERT OR REPLACE INTO moderation_requests (id, client_id, subject_user_id, action, reason_category, reason, requested_by_id, requested_by_name, idempotency_key, payload_hash, status, created_at, updated_at)
			 VALUES (?, 'machine', ?, ?, 'spam', 'r', 'v', 'V', ?, 'h', 'pending', ?, ?)`,
			id, subject, action, id, now, now
		);
	it.each(['suspend_account', 'delete_account', 'require_password_reset', 'revoke_sessions'])('%s follows the same rule', async (action) => {
		await file('m1', SUPER, action);
		expect(await as(ADMIN, 'POST', '/moderation-requests/m1/approve', { note: 'ok' })).toMatchObject(REFUSED);
		expect(await as(ADMIN, 'POST', '/moderation-requests/m1/execute', {})).toMatchObject(REFUSED);
		expect(queued).toEqual([]);
		expect((await as(ADMIN, 'POST', '/moderation-requests/m1/reject', { note: 'no' })).status).toBe(200);
		await file('m2', MEMBER, action);
		expect((await as(ADMIN, 'POST', '/moderation-requests/m2/approve', { note: 'ok' })).status).toBe(202);
	});
});

describe('the old tenant list', () => {
	it('is read-only, for everyone', async () => {
		expect(await as(SUPER, 'POST', '/tenants/default/admins', { userId: MEMBER, role: 'owner' })).toMatchObject({ status: 403, error: 'read_only' });
		expect(await as(ADMIN, 'DELETE', `/tenants/default/admins/${MEMBER}`)).toMatchObject({ status: 403, error: 'read_only' });
	});
});

describe('apps and the staff passkey setting', () => {
	it('only a Super Admin makes, changes, rotates, deletes, restores or purges an app', async () => {
		const made = await call('/admin/clients', {
			method: 'POST',
			headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': SUPER, 'content-type': 'application/json' },
			body: JSON.stringify({ name: `app-${now}`, grant_types: ['authorization_code'], redirect_uris: ['https://app.example/callback'], metadata: { name_ar: 'تطبيق' } }),
		});
		expect(made.status).toBe(201);
		const id = ((await made.json()) as { id: string }).id;
		const steps: [string, string, object?][] = [
			['PATCH', `/clients/${id}`, { redirect_uris: ['https://elsewhere.example/callback'] }],
			['POST', `/clients/${id}/rotate`, {}],
			['DELETE', `/clients/${id}`],
			['POST', `/deletions/client/${id}/restore`],
		];
		expect(await as(ADMIN, 'POST', '/clients', { name: 'x', redirect_uris: ['https://elsewhere.example/callback'] })).toMatchObject(REFUSED);
		for (const [method, path, body] of steps) {
			expect(await as(ADMIN, method, path, body), `${method} ${path}`).toMatchObject(REFUSED);
			expect((await as(SUPER, method, path, body)).status, `${method} ${path}`).toBeLessThan(300);
		}
		const client = await db.prepare('SELECT redirect_uris FROM oauth_clients WHERE id = ?').bind(id).first<{ redirect_uris: string }>();
		expect(JSON.parse(client!.redirect_uris)).toEqual(['https://elsewhere.example/callback']);
		expect((await as(SUPER, 'DELETE', `/clients/${id}`)).status).toBe(200);
		expect(await as(ADMIN, 'POST', `/deletions/client/${id}/purge`, { confirm: `app-${now}` })).toMatchObject(REFUSED);
		// Reading stays open to every Admin
		expect((await as(ADMIN, 'GET', '/clients')).status).toBe(200);
	});
	it('only a Super Admin turns the staff passkey rule on or off', async () => {
		expect(await as(ADMIN, 'PUT', '/settings/staff-passkeys', { enforced: false })).toMatchObject(REFUSED);
		expect((await as(SUPER, 'PUT', '/settings/staff-passkeys', { enforced: false })).status).toBe(200);
		expect((await as(ADMIN, 'GET', '/settings/staff-passkeys')).status).toBe(200);
	});
});

describe('permissions of a role', () => {
	const NOT_HELD = { status: 403, error: 'permission_not_held' };
	const has = async (role: string, permission: string) =>
		!!(await db.prepare('SELECT 1 FROM rbac_role_permissions WHERE role_id = ? AND permission_id = ?').bind(role, permission).first());
	beforeEach(async () => {
		await run(`INSERT OR IGNORE INTO rbac_permissions (id, name, client_id, resource, action, created_at) VALUES ('perm_other', 'billing:manage', 'machine', 'billing', 'manage', 1)`);
		await run('DELETE FROM rbac_role_permissions WHERE role_id = ?', CUSTOM);
	});
	it('an Admin gives a role only the permissions they hold', async () => {
		expect((await as(ADMIN, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_moderation' })).status).toBe(201);
		expect(await as(ADMIN, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_other' })).toMatchObject(NOT_HELD);
		expect(await has(CUSTOM, 'perm_other')).toBe(false);
		// A role of theirs that has ended gives nothing
		await run(`INSERT OR IGNORE INTO rbac_role_permissions (role_id, permission_id, granted_at, granted_by) VALUES ('role_moderator', 'perm_other', 1, 'test')`);
		await grant(ADMIN, 'role_moderator', now - 1000);
		expect(await as(ADMIN, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_other' })).toMatchObject(NOT_HELD);
		await grant(ADMIN, 'role_moderator');
		expect((await as(ADMIN, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_other' })).status).toBe(201);
		await run(`DELETE FROM rbac_role_permissions WHERE role_id = 'role_moderator' AND permission_id = 'perm_other'`);
	});
	it('a Super Admin gives any permission', async () => {
		expect((await as(SUPER, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_other' })).status).toBe(201);
		expect(await has(CUSTOM, 'perm_other')).toBe(true);
	});
	it('a restored role brings its permissions back only for someone who holds them', async () => {
		expect((await as(SUPER, 'POST', `/roles/${CUSTOM}/permissions`, { permissionId: 'perm_other' })).status).toBe(201);
		expect((await as(SUPER, 'DELETE', `/roles/${CUSTOM}`)).status).toBe(200);
		expect(await as(ADMIN, 'POST', `/deletions/role/${CUSTOM}/restore`)).toMatchObject(NOT_HELD);
		expect((await as(SUPER, 'POST', `/deletions/role/${CUSTOM}/restore`)).status).toBe(200);
		expect(await has(CUSTOM, 'perm_other')).toBe(true);
	});
});

describe('per brand', () => {
	it("the last Super Admin counts only the request's brand", async () => {
		await run(`INSERT OR IGNORE INTO tenants (id, name, status, created_at, updated_at) VALUES ('testbrand', 'Test brand', 'active', 1, 1)`);
		await run(`DELETE FROM rbac_user_roles WHERE user_id = ?`, SUPER_2);
		// A second Super Admin, of another brand only
		await run(`INSERT OR REPLACE INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, 'role_super_admin', 'testbrand', ?, 'test')`, SUPER_2, now);
		expect(await isLastSuperAdmin(db, SUPER)).toBe(true);
		// There SUPER holds nothing, so is no Super Admin at all
		expect(await runInTenant(TEST_TENANT, () => isLastSuperAdmin(db, SUPER))).toBe(false);
		expect(await runInTenant(TEST_TENANT, () => isLastSuperAdmin(db, SUPER_2))).toBe(true);
	});
});

describe('signing keys and account events', () => {
	it('only a Super Admin rotates the signing key or sends an account event again', async () => {
		const resend = { action: 'resend', jti: '0f6f4f0e-5b0b-4d1c-9a51-000000000001' };
		expect(await as(ADMIN, 'POST', '/settings/signing-keys', { action: 'rotate' })).toMatchObject(REFUSED);
		expect(await as(ADMIN, 'POST', '/settings/account-events', resend)).toMatchObject(REFUSED);
		// A Super Admin gets past this check, to the route itself
		expect((await as(SUPER, 'POST', '/settings/signing-keys', { action: 'rotate' })).error).not.toBe('role_not_allowed');
		expect((await as(SUPER, 'POST', '/settings/account-events', resend)).error).not.toBe('role_not_allowed');
		// Reading stays open to every Admin
		for (const path of ['/settings/signing-keys', '/settings/account-events']) expect((await as(ADMIN, 'GET', path)).error, path).not.toBe('role_not_allowed');
	});
});
