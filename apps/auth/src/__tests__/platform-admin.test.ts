/**
 * Platform admins (platform/): the one role that opens every tenant. It lives on the default tenant, a
 * ticket works once, in one browser, for one tenant, and losing the role closes every tenant opened with it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeJwt } from 'jose';
import { clearPolicyCache, writeStaffPasskeySetting } from '../passkeys/policy';
import { PLATFORM_ADMIN_ROLE_ID } from '../platform/desk';
import { ownPath } from '../platform/routes';
import { addUser, AUN, Browser, call, dbOf, E, grant, machineToken, SECOND, setupTwoTenants, storageOf, token, userId, APP, PASSWORD } from './helpers/two-tenants';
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

describe('only a platform admin makes or changes one', () => {
	const ask = async (issuer: string, actor: string, method: string, path: string, body?: object) =>
		call(`${issuer}/admin${path}`, {
			method,
			headers: { authorization: `Bearer ${await machineToken(issuer)}`, 'X-Acting-User-Id': actor, 'content-type': 'application/json' },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
	const admin = (issuer: string) => userId(issuer, 'admin');
	const owner = userId(AUN, 'owner');
	const role = { roleId: PLATFORM_ADMIN_ROLE_ID };

	it('a super admin can\'t give it, take it, or touch a platform admin\'s account', async () => {
		expect((await ask(AUN, admin(AUN), 'POST', `/users/${admin(AUN)}/roles`, role)).status).toBe(403);
		expect((await ask(AUN, admin(AUN), 'DELETE', `/users/${owner}/roles/${PLATFORM_ADMIN_ROLE_ID}`)).status).toBe(403);
		expect((await ask(AUN, admin(AUN), 'PATCH', `/users/${owner}`, { email: 'me@example.com' })).status).toBe(403);
		// Everyone else is still theirs to manage
		expect((await ask(AUN, admin(AUN), 'POST', `/users/${userId(AUN)}/roles`, { roleId: 'role_moderator' })).status).toBe(200);
	});

	it('a platform admin can', async () => {
		expect((await ask(AUN, owner, 'POST', `/users/${admin(AUN)}/roles`, role)).status).toBe(200);
		expect((await ask(AUN, owner, 'DELETE', `/users/${admin(AUN)}/roles/${PLATFORM_ADMIN_ROLE_ID}`)).status).toBe(200);
	});

	it('the role can\'t be changed, copied or made in another tenant', async () => {
		expect((await ask(AUN, owner, 'PATCH', `/roles/${PLATFORM_ADMIN_ROLE_ID}`, { name: 'Anything' })).status).toBe(403);
		expect((await ask(AUN, owner, 'DELETE', `/roles/${PLATFORM_ADMIN_ROLE_ID}`)).status).toBe(403);
		for (const issuer of [AUN, SECOND]) expect((await ask(issuer, admin(issuer), 'POST', '/roles', { name: 'platform-admin' })).status).toBe(403);
		expect((await ask(SECOND, admin(SECOND), 'POST', `/users/${admin(SECOND)}/roles`, role)).status).toBe(403);
	});

	it('the other tenant\'s admins can\'t take over the staff account', async () => {
		await open(await ownerBrowser());
		expect((await ask(SECOND, admin(SECOND), 'PATCH', `/users/${staffId}`, { email: 'me@example.com' })).status).toBe(403);
	});
});
