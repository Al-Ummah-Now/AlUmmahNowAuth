/** An account gets another email address (PATCH /admin/users/:id), or an address gets another account, through the worker. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { hashClientSecret } from '@al-ummah-now/openauth';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import schema from '../../schema.snapshot.sql?raw';
import worker from '../index';
import { sqlStatements } from '../test-setup';
import { authStorage } from '../storage/auth-storage';
import { atomicKey } from '../storage/d1-atomic';
import { revokeUser } from '../revocation/revocation-list';
import { D1UserService } from '../services/d1-user-service';
import { InviteService } from '../invites/service';
import { INVITE_CLIENT_SCOPE } from '../../../../packages/auth-contract/client-scopes';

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
const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
const ADMIN = 'usr_admin';
const OMAR = 'usr_omar';
const SARA = 'usr_sara';

async function call(path: string, init: RequestInit = {}, E2: Env = E): Promise<Response> {
	const ctx = createExecutionContext();
	const headers = new Headers(init.headers);
	headers.set('host', new URL(ISSUER).host);
	const res = await worker.fetch!(new Request(ISSUER + path, { ...init, headers, redirect: 'manual' }) as never, E2, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}
let machine: string;
const admin = (method: string, path: string, body?: object, E2?: Env) =>
	call(`/admin/users${path}`, {
		method,
		headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': ADMIN, 'content-type': 'application/json' },
		...(body ? { body: JSON.stringify(body) } : {}),
	}, E2);
const move = (id: string, email: string, E2?: Env) => admin('PATCH', `/${id}`, { email }, E2);

const store = () => authStorage(E);
const person = (id: string, email: string, status = 'active', deletedAt: number | null = null) =>
	run(`INSERT INTO users (id, tenant_id, email, status, created_at, updated_at, deleted_at) VALUES (?, 'default', ?, ?, 1, 1, ?)`, id, email, status, deletedAt);
async function password(email: string, hash: string) {
	await Storage.set(store(), ['email', email, 'password'], { hash });
	await Storage.set(store(), ['email', email, 'subject'], `user:${hash}`);
}
/** What sign-in reads for an address. */
const recordsOf = async (email: string) => [
	(await Storage.get<{ hash: string }>(store(), ['email', email, 'password']))?.hash,
	await Storage.get(store(), ['email', email, 'subject']),
];
const NONE = [undefined, undefined];
const emailOf = async (id: string) => (await db.prepare('SELECT email FROM users WHERE id = ?').bind(id).first<{ email: string }>())?.email;
const mail = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`;

/** The KV namespace, with `before` called for each delete. */
const kvWith = (before: (key: string) => Promise<void>) =>
	new Proxy(E.AUTH_STORAGE, {
		get(kv, name) {
			if (name === 'delete') return async (key: string) => { await before(key); await kv.delete(key); };
			const value = Reflect.get(kv, name);
			return typeof value === 'function' ? value.bind(kv) : value;
		},
	});
/** `work` runs once, just before the change of address is written. */
const during = (work: () => Promise<unknown>) => {
	let state: 'waiting' | 'ready' | 'done' = 'waiting';
	const AUTH_DB = new Proxy(db, {
		get(target, name) {
			if (name === 'prepare') return (sql: string) => {
				if (state === 'waiting' && /^\s*UPDATE users SET\s+email/.test(sql)) state = 'ready';
				return target.prepare(sql);
			};
			if (name === 'batch') return async (statements: D1PreparedStatement[]) => {
				if (state === 'ready') { state = 'done'; await work(); }
				return target.batch(statements);
			};
			const value = Reflect.get(target, name);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	return { ...E, AUTH_DB } as Env;
};

async function signedIn(id: string) {
	await run(`INSERT INTO browser_sessions (id, tenant_id, created_at, last_activity, user_agent, ip_address, version, active_user_id) VALUES (?, 'default', 1, 1, 'test', '192.0.2.1', 1, ?)`, `bs_${id}`, id);
	await run(
		`INSERT INTO account_sessions (id, browser_session_id, user_id, is_active, authenticated_at, expires_at, subject_type, subject_properties, refresh_token, client_id)
		 VALUES (?, ?, ?, 1, 1, 9999999999999, 'user', '{}', ?, 'web')`, `as_${id}`, `bs_${id}`, id, `rt_${id}`
	);
}
const signIns = async (id: string) => (await db.prepare('SELECT COUNT(*) AS n FROM account_sessions WHERE user_id = ?').bind(id).first<{ n: number }>())!.n;
const revoked = async (id: string) => !!(await db.prepare('SELECT 1 FROM user_revocations WHERE user_id = ?').bind(id).first());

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
	await run(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, is_system_role, created_at, updated_at) VALUES ('role_super_admin', 'Super Admin', 'default', 1, 1, 1)`);
	await run(
		`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
		 VALUES ('machine', 'default', 'machine', ?, '["client_credentials"]', ?, '[]', '{}', 1, 1, 1)`, await hashClientSecret(SECRET), JSON.stringify(['admin:users', INVITE_CLIENT_SCOPE])
	);
	const res = await call('/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'machine', client_secret: SECRET, scope: 'admin:users' }).toString(),
	});
	machine = ((await res.json()) as { access_token: string }).access_token;
	expect(machine).toBeTruthy();
});

beforeEach(async () => {
	queued.length = 0;
	for (const table of ['account_sessions', 'browser_sessions', 'user_invite_superseded_tokens', 'user_invites', 'rbac_user_roles', 'user_revocations', 'users']) await run(`DELETE FROM ${table}`);
	await person(ADMIN, 'admin@mail.alummahnow.net');
	await run(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, 'role_super_admin', 'default', 1, 'test')`, ADMIN);
});

describe('an account gets another address', () => {
	it('both addresses start without a password, and the person signs in again', async () => {
		const [old, next] = [mail('old'), mail('next')];
		await person(OMAR, old);
		await password(old, 'omar');
		await password(next, 'earlier');
		await signedIn(OMAR);
		const res = await move(OMAR, next.toUpperCase());
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ id: OMAR, email: next });
		expect(await recordsOf(old)).toEqual(NONE);
		expect(await recordsOf(next)).toEqual(NONE);
		expect(await signIns(OMAR)).toBe(0);
		expect(await revoked(OMAR)).toBe(true);
	});

	it('the old address then belongs to someone else: only their own password counts there', async () => {
		const old = mail('shared');
		await person(OMAR, old);
		await person(SARA, mail('sara'));
		await password(old, 'omar');
		expect((await move(OMAR, mail('omar'))).status).toBe(200);
		expect((await move(SARA, old)).status).toBe(200);
		expect(await recordsOf(old)).toEqual(NONE);
		await password(old, 'sara');
		expect((await recordsOf(old))[0]).toBe('sara');
	});

	it('an old account with capitals in its address', async () => {
		const old = mail('Old.Capitals').replace('mail', 'Mail');
		await person(OMAR, old);
		await password(old, 'as-written');
		await password(old.toLowerCase(), 'small');
		expect((await move(OMAR, mail('new'))).status).toBe(200);
		expect(await recordsOf(old)).toEqual(NONE);
		expect(await recordsOf(old.toLowerCase())).toEqual(NONE);
	});

	it('the same address, the name or other capitals: nothing ends', async () => {
		const email = mail('Same');
		await person(OMAR, email);
		await password(email.toLowerCase(), 'omar');
		await signedIn(OMAR);
		for (const body of [{ email }, { email: email.toLowerCase() }, { name: 'Omar' }]) expect((await admin('PATCH', `/${OMAR}`, body)).status).toBe(200);
		expect((await recordsOf(email.toLowerCase()))[0]).toBe('omar');
		expect(await signIns(OMAR)).toBe(1);
		expect(await revoked(OMAR)).toBe(false);
	});

	it('another live account has the old address too: its password stays', async () => {
		const email = mail('pair');
		await person(OMAR, email.toUpperCase());
		await person(SARA, email);
		await password(email, 'sara');
		expect((await move(OMAR, mail('omar'))).status).toBe(200);
		expect((await recordsOf(email))[0]).toBe('sara');
	});

	it('the new address is taken: refused, and everybody keeps their password', async () => {
		const [omar, sara] = [mail('omar'), mail('sara')];
		await person(OMAR, omar);
		await person(SARA, sara);
		await password(omar, 'omar');
		await password(sara, 'sara');
		await signedIn(OMAR);
		expect((await move(OMAR, sara)).status).toBe(409);
		expect([(await recordsOf(omar))[0], (await recordsOf(sara))[0]]).toEqual(['omar', 'sara']);
		expect(await signIns(OMAR)).toBe(1);
	});

	it('the new address was a deleted account\'s: its password does not come along', async () => {
		const email = mail('deleted');
		await person(SARA, email, 'deleted', 2);
		await person(OMAR, mail('omar'));
		await password(email, 'sara');
		expect((await move(OMAR, email)).status).toBe(200);
		expect(await recordsOf(email)).toEqual(NONE);
	});

	it('the password cannot be deleted: the address does not change', async () => {
		const old = mail('kv-down');
		await person(OMAR, old);
		await password(old, 'omar');
		const AUTH_STORAGE = new Proxy(E.AUTH_STORAGE, {
			get(kv, name) {
				if (name === 'delete') return async () => { throw new Error('down'); };
				const value = Reflect.get(kv, name);
				return typeof value === 'function' ? value.bind(kv) : value;
			},
		});
		expect((await move(OMAR, mail('next'), { ...E, AUTH_STORAGE } as Env)).status).toBeGreaterThanOrEqual(500);
		expect(await emailOf(OMAR)).toBe(old);
	}, 15_000);

	it('several changes at once: one address at the end, and no password at any of them', async () => {
		const [old, ...next] = [mail('old'), mail('a'), mail('b'), mail('c')];
		await person(OMAR, old);
		for (const email of [old, ...next]) await password(email, 'earlier');
		const statuses = await Promise.all(next.map(async (email) => (await move(OMAR, email)).status));
		expect(statuses).toEqual([200, 200, 200]);
		expect(next).toContain(await emailOf(OMAR));
		for (const email of [old, ...next]) expect(await recordsOf(email)).toEqual(NONE);
	});

	it('its invite goes to the new address, and links sent before stop working', async () => {
		const [old, next] = [mail('invited'), mail('right')];
		await person(OMAR, old, 'invited');
		await run(
			`INSERT INTO user_invites (id, tenant_id, user_id, email, client_id, invited_by, created_at, updated_at, expires_at, token_hash, last_sent_at)
			 VALUES ('inv_1', 'default', ?, ?, 'machine', 'usr_admin', 1, 1, 9999999999999, 'hash', ?)`, OMAR, old, Date.now()
		);
		await run(`INSERT INTO user_invite_superseded_tokens (token_hash, invite_id, user_id, tenant_id, reason, superseded_at) VALUES ('older', 'inv_1', ?, 'default', 'email', 1)`, OMAR);
		expect((await move(OMAR, next)).status).toBe(200);
		const invites = new InviteService(db);
		expect(await invites.openByEmail(old)).toBeNull();
		expect(await invites.openByEmail(next)).toMatchObject({ id: 'inv_1', token_hash: null, last_sent_at: null });
		expect(await db.prepare('SELECT 1 FROM user_invite_superseded_tokens').first()).toBeNull();

		// A link that went to the old address while it changed is never saved, nor is the one before it
		const late = { token: 'late', hash: 'late-hash' };
		await expect(invites.rotateToken('inv_1', { sent: true, emailed: old, preset: late })).rejects.toMatchObject({ code: 'email_changed' });
		expect(await invites.openByEmail(next)).toMatchObject({ token_hash: null, last_sent_at: null });
		await invites.rotateToken('inv_1', { sent: true, emailed: next, preset: late });
		expect(await invites.openByEmail(next)).toMatchObject({ token_hash: 'late-hash' });
	});

	it('KV takes one delete a second for a key: the change still answers with success', async () => {
		const old = mail('kv-limit');
		await person(OMAR, old);
		await password(old, 'omar');
		const deleted = new Map<string, number>();
		const AUTH_STORAGE = kvWith(async (key) => {
			if (Date.now() - (deleted.get(key) ?? 0) < 1000) throw new Error('KV DELETE failed: 429 Too Many Requests');
			deleted.set(key, Date.now());
		});
		expect((await move(OMAR, mail('next'), { ...E, AUTH_STORAGE } as Env)).status).toBe(200);
		expect(await recordsOf(old)).toEqual(NONE);
	});

	it('a password saved for the old address during the change is deleted too', async () => {
		const old = mail('late');
		await person(OMAR, old);
		await password(old, 'omar');
		expect((await move(OMAR, mail('next'), during(() => password(old, 'late')))).status).toBe(200);
		expect(await recordsOf(old)).toEqual(NONE);
	}, 15_000);

	it('that fails: the admin still gets success, and the person is signed out', async () => {
		const old = mail('late-kv');
		await person(OMAR, old);
		await signedIn(OMAR);
		let down = false;
		const AUTH_STORAGE = kvWith(async () => {
			if (down) throw new Error('down');
		});
		const res = await move(OMAR, mail('next'), { ...during(async () => { await password(old, 'late'); down = true; }), AUTH_STORAGE } as Env);
		expect(res.status).toBe(200);
		expect(await signIns(OMAR)).toBe(0);
		expect(await revoked(OMAR)).toBe(true);
	}, 25_000);

	it('another change of the same account comes first: the address between ends too', async () => {
		const [old, between, next] = [mail('old'), mail('between'), mail('next')];
		await person(OMAR, old);
		const E2 = during(async () => {
			await run('UPDATE users SET email = ? WHERE id = ?', between, OMAR);
			await password(between, 'between');
		});
		expect((await move(OMAR, next, E2)).status).toBe(200);
		expect(await emailOf(OMAR)).toBe(next);
		expect(await recordsOf(between)).toEqual(NONE);
	});

	it('two accounts to one address at once: the one refused keeps its password', async () => {
		const [sara, next] = [mail('sara'), mail('wanted')];
		await person(OMAR, mail('omar'));
		await person(SARA, sara);
		await password(sara, 'sara');
		await signedIn(SARA);
		let second = 0;
		expect((await move(OMAR, next, during(async () => { second = (await move(SARA, next)).status; }))).status).toBe(200);
		expect(second).toBe(409);
		expect((await recordsOf(sara))[0]).toBe('sara');
		expect(await signIns(SARA)).toBe(1);
		// Free again for the next change
		await move(OMAR, mail('away'));
		expect((await move(SARA, next)).status).toBe(200);
	});

	it('while an account gets an address, no key has it in clear', async () => {
		const key = await atomicKey(['address_claim', 'default', 'new@mail.alummahnow.net']);
		expect(key).toMatch(/^address_claim::[0-9a-f]{64}$/);
		expect(await atomicKey(['address_claim', 'other', 'new@mail.alummahnow.net'])).not.toBe(key);
	});

	it('the last Super Admin: refused, and nothing ends', async () => {
		const email = (await emailOf(ADMIN))!;
		await password(email, 'admin');
		await signedIn(ADMIN);
		const res = await move(ADMIN, mail('mistyped'));
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ error: 'last_super_admin', error_description: expect.stringContaining('Make someone else a Super Admin first') });
		expect(await emailOf(ADMIN)).toBe(email);
		expect((await recordsOf(email))[0]).toBe('admin');
		expect(await signIns(ADMIN)).toBe(1);
		// Same address, or another name: no reason to refuse
		expect((await admin('PATCH', `/${ADMIN}`, { email: email.toUpperCase(), name: 'Admin' })).status).toBe(200);
		await person(SARA, mail('second'));
		await run(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, 'role_super_admin', 'default', 1, 'test')`, SARA);
		expect((await move(ADMIN, mail('moved'))).status).toBe(200);
	});

	it('two Super Admins: the second keeps their address until the first has signed in with their new one', async () => {
		await person(SARA, mail('second'));
		await run(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, 'role_super_admin', 'default', 1, 'test')`, SARA);
		const signsIn = (id: string) => new Promise((resolve) => setTimeout(resolve, 1100)).then(() => new D1UserService({ db, adapter: {} as never }).updateLastLogin('default', id));
		await signsIn(SARA);
		const mistyped = mail('mistyped');
		expect((await move(SARA, mistyped)).status).toBe(200);
		const before = await emailOf(ADMIN);
		const refused = await move(ADMIN, mail('also-mistyped'));
		expect([refused.status, await refused.json()]).toMatchObject([409, { error: 'last_super_admin' }]);
		expect(await emailOf(ADMIN)).toBe(before);
		// Signed out by an admin meanwhile: still nobody has signed in there
		await revokeUser({ db }, SARA, 'admin_force_logout');
		expect((await move(ADMIN, mail('also-mistyped'))).status).toBe(409);
		// Their own second change corrects the first
		expect((await move(SARA, mail('correct'))).status).toBe(200);
		await signsIn(SARA);
		// They have signed in: a later sign-out no longer counts
		await revokeUser({ db }, SARA, 'admin_force_logout');
		expect((await move(ADMIN, mail('moved'))).status).toBe(200);
	});

	it('a later sign-out moves the time on, an older one sent late changes nothing', async () => {
		await person(OMAR, mail('omar'));
		const entry = () => db.prepare('SELECT revoked_before AS before, reason FROM user_revocations WHERE user_id = ?').bind(OMAR).first();
		const at = (seconds: number, reason: 'email_changed' | 'admin_force_logout') => revokeUser({ db }, OMAR, reason, seconds * 1000);
		await at(100, 'admin_force_logout');
		await at(50, 'admin_force_logout');
		expect(await entry()).toEqual({ before: 101, reason: 'admin_force_logout' });
		// Nobody has signed in at the new address: the reason stays, the time still moves on
		await at(200, 'email_changed');
		await at(300, 'admin_force_logout');
		expect(await entry()).toEqual({ before: 301, reason: 'email_changed' });
		await at(250, 'admin_force_logout');
		expect(await entry()).toEqual({ before: 301, reason: 'email_changed' });
		// Signed in, and signed out again; then the address change comes a second time, late
		await run('UPDATE users SET last_login_at = 400000 WHERE id = ?', OMAR);
		await at(500, 'admin_force_logout');
		await at(200, 'email_changed');
		expect(await entry()).toEqual({ before: 501, reason: 'admin_force_logout' });
	});

	it('the worker stops right after the change: refresh and browsers are signed out already', async () => {
		await person(OMAR, mail('omar'));
		await signedIn(OMAR);
		const service = new D1UserService({ db, adapter: {} as never, onAddressChanged: () => Promise.reject(new Error('stopped')) });
		await expect(service.updateUser('default', OMAR, { email: mail('next') })).rejects.toThrow('stopped');
		expect(await signIns(OMAR)).toBe(0);
		const entry = await db.prepare('SELECT revoked_before, reason FROM user_revocations WHERE user_id = ?').bind(OMAR).first<{ revoked_before: number; reason: string }>();
		expect(entry?.reason).toBe('email_changed');
		expect(Math.abs(entry!.revoked_before * 1000 - Date.now())).toBeLessThan(30_000);
	});
});

describe('a deleted account comes back', () => {
	const back = (id: string) => call(`/admin/deletions/user/${id}/restore`, { method: 'POST', headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': ADMIN } });

	it('another account had its address since: it starts without a password', async () => {
		const email = mail('returns');
		await person(OMAR, email);
		expect((await admin('DELETE', `/${OMAR}`)).status).toBeLessThan(300);
		await person(SARA, email, 'deleted', 2);
		await password(email, 'sara');
		expect((await back(OMAR)).status).toBe(200);
		expect(await recordsOf(email)).toEqual(NONE);
	});

	it('the same for a withdrawn invite', async () => {
		const email = mail('invite-returns');
		await person(OMAR, email, 'deleted', 2);
		await run(
			`INSERT INTO user_invites (id, tenant_id, user_id, email, client_id, invited_by, created_at, updated_at, expires_at, deleted_at)
			 VALUES ('inv_2', 'default', ?, ?, 'machine', 'usr_admin', 1, 1, 9999999999999, 2)`, OMAR, email
		);
		await person(SARA, email, 'deleted', 3);
		await password(email, 'sara');
		const res = await call('/provisioning/invites/inv_2/restore', { method: 'POST', headers: { authorization: `Basic ${btoa(`machine:${SECRET}`)}`, 'content-type': 'application/json' }, body: '{}' });
		expect(res.status).toBe(200);
		expect(await recordsOf(email)).toEqual(NONE);
	});

	it('nobody else had it: its own password still works', async () => {
		const email = mail('returns-alone');
		await person(OMAR, email);
		await password(email, 'omar');
		expect((await admin('DELETE', `/${OMAR}`)).status).toBeLessThan(300);
		expect((await back(OMAR)).status).toBe(200);
		expect((await recordsOf(email))[0]).toBe('omar');
	});
});

describe('a new account at an address used before', () => {
	it('made by an admin: starts without a password', async () => {
		const email = mail('again');
		await password(email, 'earlier');
		expect((await admin('POST', '', { email })).status).toBe(201);
		expect(await recordsOf(email)).toEqual(NONE);
	});

	it('invited: starts without a password', async () => {
		const email = mail('invite-again');
		await password(email, 'earlier');
		const hex = () => crypto.randomUUID().replace(/-/g, '');
		const res = await call('/provisioning/invites', {
			method: 'POST',
			headers: { authorization: `Basic ${btoa(`machine:${SECRET}`)}`, 'content-type': 'application/json' },
			body: JSON.stringify({ inviteId: `inv_${hex()}`, userId: `usr_${hex()}`, email, sendEmail: false }),
		});
		expect(res.status).toBe(201);
		expect(await recordsOf(email)).toEqual(NONE);
	});
});
