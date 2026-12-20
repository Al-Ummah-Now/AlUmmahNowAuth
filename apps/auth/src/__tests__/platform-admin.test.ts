/**
 * Platform admins (platform/): the one role that opens every tenant. It lives on the default tenant, a
 * ticket works once, in one browser, for one tenant, and losing the role closes every tenant opened with it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodeJwt } from 'jose';
import { getTenant } from '../../../../packages/tenancy/src/index.ts';
import { clearPolicyCache, writeStaffPasskeySetting } from '../passkeys/policy';
import { PLATFORM_ADMIN_ROLE_ID } from '../platform/desk';
import { ownPath } from '../platform/routes';
import { addUser, AUN, Browser, call, dbOf, E, grant, machineToken, SECOND, setupTwoTenants, storageOf, token, userId, APP, MACHINE, PASSWORD } from './helpers/two-tenants';
import schema from '../../schema.snapshot.sql?raw';
import { createActionRunner } from '../moderation/actions';
import { sqlStatements } from '../test-setup';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';

const OWNER = 'owner@example.com';
let remove: () => void;

beforeAll(async () => {
	remove = await setupTwoTenants();
	await addUser(AUN, 'owner', OWNER, 'role_admin', PLATFORM_ADMIN_ROLE_ID);
	await Storage.set(storageOf(AUN), ['email', OWNER, 'password'], await ScryptHasher().hash(PASSWORD[AUN]));
});
afterAll(() => remove());

const revokeRole = () => E.AUTH_DB.prepare('DELETE FROM rbac_user_roles WHERE user_id = ? AND role_id = ?').bind(userId(AUN, 'owner'), PLATFORM_ADMIN_ROLE_ID).run();
const staffId = `pa_${userId(AUN, 'owner')}`;

/** A signed-in browser follows the redirects of "open this tenant"; the last answer that was no redirect between the two. */
async function open(browser: Browser, back = '/authorize?x=1') {
	const asked = await browser.fetch(`${SECOND}/platform/open?return=${encodeURIComponent(back)}`);
	expect(asked.status).toBe(302);
	const ticket = await browser.fetch(asked.headers.get('location')!);
	if (ticket.status !== 302) return { ticket, entered: null };
	return { ticket, entered: await browser.fetch(ticket.headers.get('location')!) };
}

async function ownerBrowser() {
	const browser = new Browser();
	await browser.signIn(AUN, OWNER);
	return browser;
}

async function appToken(browser: Browser) {
	const { location, verifier } = await browser.authorize(SECOND);
	const code = new URL(location, SECOND).searchParams.get('code');
	expect(code).toBeTruthy();
	const res = await token(SECOND, { grant_type: 'authorization_code', code: code!, redirect_uri: APP.redirect, code_verifier: verifier });
	return (await res.json()) as { access_token: string; refresh_token: string };
}

describe('opening another tenant', () => {
	it('gives that tenant\'s own staff account, session and tokens', async () => {
		const browser = await ownerBrowser();
		const { entered } = await open(browser);
		expect(entered!.status).toBe(302);
		expect(entered!.headers.get('location')).toBe('/authorize?x=1');
		const tokens = await appToken(browser);
		const claims = decodeJwt(tokens.access_token) as { iss: string; tenant_id: string; properties: { id: string; roles: string[] } };
		expect(claims).toMatchObject({ iss: SECOND, tenant_id: 'testbrand', properties: { id: staffId } });
		expect(claims.properties.roles.sort()).toEqual(['Admin', 'Super Admin']);
		// Not valid where they came from, and the account exists only there
		expect((await call(`${AUN}/account/export`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401);
		expect(await E.AUTH_DB.prepare('SELECT id FROM users WHERE id = ?').bind(staffId).first()).toBeNull();
		const events = await dbOf(SECOND).prepare(`SELECT user_id FROM audit_events WHERE event_type = 'platform.tenant_opened'`).all<{ user_id: string }>();
		const ours = await E.AUTH_DB.prepare(`SELECT user_id FROM audit_events WHERE event_type = 'platform.tenant_opened'`).all<{ user_id: string }>();
		// With a queue bound the events go through it; with none they are in each tenant's own table
		for (const e of events.results) expect(e.user_id).toBe(staffId);
		for (const e of ours.results) expect(e.user_id).toBe(userId(AUN, 'owner'));
	});

	it('is refused to everyone else: signed out, a member, a super admin', async () => {
		const out = await open(new Browser());
		expect(out.ticket.status).toBe(401);
		expect(await out.ticket.text()).toContain('Sign in first');
		for (const email of ['amina@example.com', 'admin@example.com']) {
			const browser = new Browser();
			await browser.signIn(AUN, email);
			const { ticket } = await open(browser);
			expect(ticket.status, email).toBe(403);
		}
	});

	it('a ticket works once, only in the browser that asked', async () => {
		const browser = await ownerBrowser();
		const asked = await browser.fetch(`${SECOND}/platform/open`);
		const enter = (await browser.fetch(asked.headers.get('location')!)).headers.get('location')!;
		expect(enter.startsWith(`${SECOND}/platform/enter?ticket=`)).toBe(true);
		const thief = new Browser();
		await thief.fetch(`${SECOND}/platform/open`);
		expect((await thief.fetch(enter)).status).toBe(403);
		// The attempt spent it
		expect((await browser.fetch(enter)).status).toBe(403);
	});

	it('only goes the right way round, and only to a path of the tenant', async () => {
		const browser = await ownerBrowser();
		expect((await browser.fetch(`${AUN}/platform/open`)).status).toBe(404);
		expect((await browser.fetch(`${AUN}/platform/enter?ticket=${'a'.repeat(64)}`)).status).toBe(404);
		expect((await browser.fetch(`${SECOND}/platform/ticket?tenant=testbrand&nonce=${'a'.repeat(64)}`)).status).toBe(404);
		for (const tenant of ['default', 'nobody', '']) expect((await browser.fetch(`${AUN}/platform/ticket?tenant=${tenant}&nonce=${'a'.repeat(64)}`)).status).toBe(404);
		for (const bad of ['https://evil.example/x', '//evil.example/x', '/\\evil.example', 'javascript:alert(1)', '', null]) expect(ownPath(bad, SECOND), String(bad)).toBe('/');
		expect(ownPath('/authorize?a=1', SECOND)).toBe('/authorize?a=1');
	});

	it('needs a passkey sign-in while the passkey rule is on', async () => {
		await writeStaffPasskeySetting(E.AUTH_DB, { enforced: true, enforcedAt: Date.now() - 30 * 864e5, graceDays: 0 }, 'test');
		clearPolicyCache();
		try {
			const { ticket } = await open(await ownerBrowser());
			expect(ticket.status).toBe(403);
			expect(await ticket.text()).toContain('Sign in with your passkey');
		} finally {
			await writeStaffPasskeySetting(E.AUTH_DB, { enforced: false, enforcedAt: null, graceDays: 7 }, 'test');
			clearPolicyCache();
		}
	});
});

describe('losing the role', () => {
	it('closes the tenants it opened: no refresh, no silent sign-in, no new ticket', async () => {
		const browser = await ownerBrowser();
		await open(browser);
		const tokens = await appToken(browser);
		const refreshed = await token(SECOND, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
		expect(refreshed.status).toBe(200);
		const { refresh_token } = (await refreshed.json()) as { refresh_token: string };
		await revokeRole();
		try {
			expect((await token(SECOND, { grant_type: 'refresh_token', refresh_token })).status).toBe(400);
			expect((await browser.authorize(SECOND)).location).not.toContain('code=');
			expect((await open(browser)).ticket.status).toBe(403);
		} finally {
			await grant(AUN, 'owner', PLATFORM_ADMIN_ROLE_ID);
		}
	});

	it('also when the account is suspended', async () => {
		const browser = await ownerBrowser();
		await open(browser);
		const { refresh_token } = await appToken(browser);
		await E.AUTH_DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = ?`).bind(userId(AUN, 'owner')).run();
		try {
			expect((await token(SECOND, { grant_type: 'refresh_token', refresh_token })).status).toBe(400);
		} finally {
			await E.AUTH_DB.prepare(`UPDATE users SET status = 'active' WHERE id = ?`).bind(userId(AUN, 'owner')).run();
		}
	});

	it('the staff account has no way in of its own', async () => {
		const email = `${userId(AUN, 'owner')}@platform-admin.invalid`.toLowerCase();
		await Storage.set(storageOf(SECOND), ['email', email, 'password'], await ScryptHasher().hash(PASSWORD[SECOND]));
		expect((await new Browser().password(SECOND, email)).code).toBeNull();
	});
});

describe('a paused brand', () => {
	const pause = (status: 'active' | 'paused') => {
		(getTenant('testbrand') as { status: string }).status = status;
	};
	afterAll(() => pause('active'));

	it('lets a platform admin in, to sign in to its admin and renew the tokens', async () => {
		const before = await appToken(await ownerBrowser().then(async (b) => (await open(b), b)));
		pause('paused');
		try {
			const browser = await ownerBrowser();
			const { entered } = await open(browser);
			expect(entered!.status).toBe(302);
			const tokens = await appToken(browser);
			expect((decodeJwt(tokens.access_token) as { tenant_id: string }).tenant_id).toBe('testbrand');
			expect((await token(SECOND, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).status).toBe(200);
			expect((await token(SECOND, { grant_type: 'refresh_token', refresh_token: before.refresh_token })).status).toBe(200);
			// Apps of the brand still read its keys to check those tokens
			expect((await call(`${SECOND}/.well-known/jwks.json`)).status).toBe(200);
		} finally {
			pause('active');
		}
	});

	it('answers 503 to everyone else, and refuses the sign-ins they had', async () => {
		const member = new Browser();
		const { refresh_token } = await member.signIn(SECOND);
		pause('paused');
		try {
			for (const path of ['/', '/password/authorize', '/admin/users', '/account/export', '/sign-in/method', `/platform/ticket?tenant=testbrand&nonce=${'a'.repeat(64)}`]) {
				expect((await call(`${SECOND}${path}`)).status, path).toBe(503);
			}
			// A sign-in started while paused gets no further than /authorize
			expect((await member.authorize(SECOND)).res.status).toBe(503);
			expect((await new Browser().authorize(SECOND)).res.status).toBe(503);
			// Their refresh token no longer works, and no machine token is issued
			expect((await token(SECOND, { grant_type: 'refresh_token', refresh_token })).status).toBe(400);
			const machine = await token(SECOND, { grant_type: 'client_credentials', client_id: MACHINE.id, client_secret: MACHINE.secret, scope: 'admin:users' });
			expect(machine.status).toBe(503);
			// Al Ummah Now is not paused
			expect((await new Browser().password(AUN)).code).toBeTruthy();
		} finally {
			pause('active');
		}
		// Open again: the brand's people sign in as before
		expect((await new Browser().password(SECOND)).code).toBeTruthy();
	});
});

describe('only a platform admin makes or changes one', () => {
	const ask = async (issuer: string, actor: string, method: string, path: string, body?: object) => {
		const res = await call(`${issuer}/admin${path}`, {
			method,
			headers: { authorization: `Bearer ${await machineToken(issuer)}`, 'X-Acting-User-Id': actor, 'content-type': 'application/json' },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error };
	};
	const PLATFORM_ONLY = { status: 403, error: 'platform_admin_only' };
	const admin = (issuer: string) => userId(issuer, 'admin');
	const owner = userId(AUN, 'owner');
	const role = { roleId: PLATFORM_ADMIN_ROLE_ID };
	const now = Date.now();

	beforeAll(async () => {
		// The rest of the schema on the default database (test-setup makes only part of it)
		for (const statement of sqlStatements(schema)) await E.AUTH_DB.prepare(statement).run().catch(() => undefined);
		await open(await ownerBrowser());
		for (const [issuer, target] of [[AUN, owner], [SECOND, staffId]] as const) {
			const db = dbOf(issuer);
			const tenant = issuer === AUN ? 'default' : 'testbrand';
			await db
				.prepare(`INSERT OR REPLACE INTO user_invites (id, tenant_id, user_id, email, client_id, invited_by, created_at, updated_at, expires_at) VALUES (?, ?, ?, 'target@example.com', ?, 'test', ?, ?, ?)`)
				.bind(INVITE, tenant, target, MACHINE.id, now, now, now + 864e5).run();
			for (const action of ACTIONS) {
				await db
					.prepare(
						`INSERT OR REPLACE INTO moderation_requests (id, client_id, subject_user_id, action, reason_category, reason, requested_by_id, requested_by_name, idempotency_key, payload_hash, status, created_at, updated_at)
						 VALUES (?, ?, ?, ?, 'spam', 'r', 'v', 'V', ?, 'h', 'pending', ?, ?)`
					)
					.bind(`mod_${action}`, MACHINE.id, target, action, `mod_${action}`, now, now).run();
			}
		}
	});

	// A route that the platform admin may use ends the session: it is there again for the next
	beforeEach(async () => {
		for (const [issuer, target] of [[AUN, owner], [SECOND, staffId]] as const) {
			const db = dbOf(issuer);
			await db.prepare(`INSERT OR REPLACE INTO browser_sessions (id, tenant_id, created_at, last_activity) VALUES ('bs_target', ?, ?, ?)`).bind(issuer === AUN ? 'default' : 'testbrand', now, now).run();
			await db
				.prepare(`INSERT OR REPLACE INTO account_sessions (id, browser_session_id, user_id, authenticated_at, expires_at, subject_type, refresh_token, client_id) VALUES ('as_target', 'bs_target', ?, ?, ?, 'user', 'r', ?)`)
				.bind(target, now, now + 1e6, MACHINE.id).run();
		}
	});

	const INVITE = `inv_${'e'.repeat(32)}`;
	const ACTIONS = ['suspend_account', 'delete_account', 'require_password_reset', 'revoke_sessions'] as const;
	/** Every admin route that changes an account, with the account in the path or the body. */
	const ROUTES: [string, string, (id: string) => string, ((id: string) => object)?][] = [
		['give a role', 'POST', (id) => `/users/${id}/roles`, () => ({ roleId: 'role_moderator' })],
		['take a role', 'DELETE', (id) => `/users/${id}/roles/role_admin`],
		['change the email', 'PATCH', (id) => `/users/${id}`, () => ({ email: 'me@example.com' })],
		['change the email (PUT)', 'PUT', (id) => `/users/${id}`, () => ({ email: 'me@example.com' })],
		['delete', 'DELETE', (id) => `/users/${id}`],
		['suspend', 'POST', (id) => `/users/${id}/suspend`],
		['unsuspend', 'POST', (id) => `/users/${id}/unsuspend`],
		['restore', 'POST', (id) => `/deletions/user/${id}/restore`],
		['delete permanently', 'POST', (id) => `/deletions/user/${id}/purge`, (id) => ({ confirm: id })],
		['ask for a new password', 'POST', (id) => `/users/${id}/force-password-reset`],
		['clear that', 'POST', (id) => `/users/${id}/clear-password-reset`],
		['send a passkey link', 'POST', (id) => `/users/${id}/passkeys/setup-link`],
		['remove a passkey', 'DELETE', (id) => `/users/${id}/passkeys/cred1`],
		['end all sessions', 'DELETE', (id) => `/users/${id}/sessions`],
		['end one session', 'DELETE', (id) => `/users/${id}/sessions/as_target`],
		['sign out everywhere', 'POST', (id) => `/users/${id}/force-logout`],
		['revoke tokens', 'DELETE', (id) => `/users/${id}/tokens`],
		['revoke tokens by body', 'POST', () => '/users/tokens/revoke', (id) => ({ user_id: id })],
		['end sessions by body', 'POST', () => '/sessions/revoke-user', (id) => ({ tenantId: 'default', userId: id })],
		['end a browser session by its ID', 'POST', () => '/sessions/revoke', () => ({ sessionId: 'bs_target', tenantId: 'default' })],
		['end an account session by its ID', 'POST', () => '/sessions/revoke', () => ({ sessionId: 'as_target', tenantId: 'default' })],
		['withdraw an invite', 'POST', () => `/invites/${INVITE}/revoke`],
		...ACTIONS.flatMap((action) => [
			[`approve ${action} from the queue`, 'POST', () => `/moderation-requests/mod_${action}/approve`, () => ({ note: 'ok' })],
			[`run ${action} from the queue`, 'POST', () => `/moderation-requests/mod_${action}/execute`, () => ({})],
		] as [string, string, (id: string) => string, (id: string) => object][]),
	];

	it.each(ROUTES)("%s: a super admin can't, on a platform admin's account", async (_, method, path, body) => {
		expect(await ask(AUN, admin(AUN), method, path(owner), body?.(owner))).toMatchObject(PLATFORM_ONLY);
		// A platform admin can, and the super admin still can on everyone else
		expect((await ask(AUN, owner, method, path(admin(AUN)), body?.(admin(AUN)))).error).not.toBe('platform_admin_only');
	});

	it.each(ROUTES)("%s: nobody can, on a platform admin's staff account in another tenant", async (_, method, path, body) => {
		expect(await ask(SECOND, admin(SECOND), method, path(staffId), body?.(staffId))).toMatchObject(PLATFORM_ONLY);
	});

	it.each(['link', 'revoke', 'restore', 'purge'])("an app's invite %s leaves a platform admin's account alone", async (action) => {
		const { INVITE_CLIENT_SCOPE } = await import('../../../../packages/auth-contract/client-scopes');
		await E.AUTH_DB.prepare(`UPDATE oauth_clients SET scopes = ? WHERE id = ?`).bind(JSON.stringify(['admin:users', 'admin:roles', INVITE_CLIENT_SCOPE]), MACHINE.id).run();
		const res = await call(`${AUN}/provisioning/invites/${INVITE}/${action}`, {
			method: 'POST',
			headers: { authorization: `Basic ${btoa(`${MACHINE.id}:${MACHINE.secret}`)}`, 'content-type': 'application/json' },
			body: JSON.stringify({ actor: { userId: admin(AUN), email: 'admin@example.com' }, tokenHash: 'c'.repeat(64), confirm: 'target@example.com' }),
		});
		expect(res.status).toBe(403);
	});

	it('a queued action stops when its account has become a platform admin', async () => {
		for (const action of ACTIONS) expect(await createActionRunner(E)(action, owner, 'default'), action).toMatchObject({ ok: false, permanent: true });
		expect(await createActionRunner(E)('require_password_reset', staffId, 'testbrand')).toMatchObject({ ok: false, permanent: true });
		expect(await E.AUTH_DB.prepare('SELECT status FROM users WHERE id = ?').bind(owner).first()).toEqual({ status: 'active' });
	});

	it("a super admin can't give it, take it, or touch a platform admin's account", async () => {
		expect(await ask(AUN, admin(AUN), 'POST', `/users/${admin(AUN)}/roles`, role)).toMatchObject(PLATFORM_ONLY);
		expect(await ask(AUN, admin(AUN), 'DELETE', `/users/${owner}/roles/${PLATFORM_ADMIN_ROLE_ID}`)).toMatchObject(PLATFORM_ONLY);
		// Everyone else is still theirs to manage
		expect((await ask(AUN, admin(AUN), 'POST', `/users/${userId(AUN)}/roles`, { roleId: 'role_moderator' })).status).toBe(200);
	});

	it('a platform admin can', async () => {
		expect((await ask(AUN, owner, 'POST', `/users/${admin(AUN)}/roles`, role)).status).toBe(200);
		expect((await ask(AUN, owner, 'DELETE', `/users/${admin(AUN)}/roles/${PLATFORM_ADMIN_ROLE_ID}`)).status).toBe(200);
	});

	it("the role can't be changed, copied or made in another tenant", async () => {
		expect((await ask(AUN, owner, 'PATCH', `/roles/${PLATFORM_ADMIN_ROLE_ID}`, { name: 'Anything' })).status).toBe(403);
		expect((await ask(AUN, owner, 'DELETE', `/roles/${PLATFORM_ADMIN_ROLE_ID}`)).status).toBe(403);
		expect((await ask(AUN, owner, 'POST', `/roles/${PLATFORM_ADMIN_ROLE_ID}/permissions`, { permissionId: 'p' })).status).toBe(403);
		expect((await ask(AUN, owner, 'POST', `/deletions/role/${PLATFORM_ADMIN_ROLE_ID}/restore`)).status).toBe(403);
		for (const issuer of [AUN, SECOND]) {
			expect((await ask(issuer, admin(issuer), 'POST', '/roles', { name: 'platform-admin' })).status).toBe(403);
			expect((await ask(issuer, admin(issuer), 'PATCH', '/roles/role_moderator', { name: 'Platform Admin' })).status).toBe(403);
		}
		expect((await ask(AUN, owner, 'POST', '/roles', { name: 'Platform_Admin' })).status).toBe(403);
		expect((await ask(SECOND, admin(SECOND), 'POST', `/users/${admin(SECOND)}/roles`, role)).status).toBe(403);
	});

	it('the old tenant list is read-only', async () => {
		for (const [method, path, body] of [
			['POST', '/tenants', { id: 'x', name: 'X' }],
			['PUT', '/tenants/default', { name: 'X' }],
			['DELETE', '/tenants/default'],
			['POST', '/tenants/default/admins', { userId: owner, role: 'owner' }],
			['DELETE', `/tenants/default/admins/${owner}`],
		] as [string, string, object?][]) {
			expect(await ask(AUN, owner, method, path, body), `${method} ${path}`).toMatchObject({ status: 403, error: 'read_only' });
		}
		expect((await ask(AUN, owner, 'GET', '/tenants')).error).not.toBe('read_only');
	});
});
