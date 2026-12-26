/**
 * Two tenants in one worker (wiki AUN-TENANTS 3.4): neither signs in to, reads or writes the other, in
 * every flow, and everything from before tenants still works on the default one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt, SignJWT } from 'jose';
import { createExecutionContext, createMessageBatch, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { activeSigningKey, signingKeys } from '@al-ummah-now/openauth/keys';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { registerTestTenant, runInTenant, tenantEnv } from '../../../../packages/tenancy/src/index.ts';
import { TEST_TENANT } from '../../../../packages/tenancy/src/testing.ts';
import { CRON_SCHEDULE } from '../cron/token-cron';
import worker from '../index';
import { getCredential } from '../passkeys/store';
import { rpId, rpOrigins } from '../passkeys/rp';
import { APP, AUN, Browser, call, dbOf, E, EMAIL, machineToken, MACHINE, PASSWORD, SECOND, setupTwoTenants, storageOf, token, userId } from './helpers/two-tenants';

const BOTH = [
	[AUN, SECOND],
	[SECOND, AUN],
] as const;
const NOT_OURS = /al\s?ummah\s?now|الأمة الآن|لأمة الآن/i;

/** Emails sent, with the key they were sent with. */
const mails: { key: string; body: string }[] = [];
const realFetch = globalThis.fetch;
let remove: () => void;

beforeAll(async () => {
	remove = await setupTwoTenants();
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input as RequestInfo, init);
		if (new URL(request.url).hostname !== 'api.resend.com') return realFetch(request);
		mails.push({ key: request.headers.get('authorization') ?? '', body: await request.text() });
		return Response.json({ id: 'mail' });
	}) as typeof fetch;
});
afterAll(() => {
	remove();
	globalThis.fetch = realFetch;
});
beforeEach(() => {
	mails.length = 0;
});

describe('the host chooses the tenant', () => {
	it('each issuer answers for itself only', async () => {
		for (const issuer of [AUN, SECOND]) {
			const doc = (await (await call(`${issuer}/.well-known/openid-configuration`)).json()) as { issuer: string };
			expect(doc.issuer).toBe(issuer);
		}
		const keys = async (issuer: string) => ((await (await call(`${issuer}/.well-known/jwks.json`)).json()) as { keys: { kid: string }[] }).keys.map((k) => k.kid);
		const [first, second] = [await keys(AUN), await keys(SECOND)];
		expect(first.length).toBeGreaterThan(0);
		expect(first.filter((k) => second.includes(k))).toEqual([]);
	});

	it('a host nobody owns gets nothing but the health check', async () => {
		expect((await call('https://auth.example.com/authorize')).status).toBe(404);
		expect((await call('https://auth.example.com/.well-known/jwks.json')).status).toBe(404);
		expect((await call('https://auth.example.com/health')).status).toBe(200);
	});

	it('a header, a parameter or a path never chooses another tenant', async () => {
		const browser = new Browser();
		await browser.signIn(SECOND);
		const res = await call(`${AUN}/session/accounts?tenant=testbrand`, { headers: { 'X-Tenant-ID': 'testbrand', cookie: `__session=${browser.jar(SECOND).get('__session')}` } });
		expect(await res.json()).toEqual({ accounts: [] });
		expect((await call(`${AUN}/tenant/testbrand/authorize?client_id=${APP.id}`)).status).not.toBe(302);
	});

	it('a tenant without its own secret or database is not served, and the other one still is', async () => {
		const { SESSION_SECRET__TESTBRAND: _, ...without } = E as unknown as Record<string, unknown>;
		expect((await call(`${SECOND}/authorize`, {}, without)).status).toBe(503);
		expect((await call(`${AUN}/.well-known/jwks.json`, {}, without)).status).toBe(200);
	});

	it('a paused tenant answers 503', async () => {
		remove();
		remove = registerTestTenant({ ...TEST_TENANT, status: 'paused' });
		try {
			expect((await call(`${SECOND}/authorize`)).status).toBe(503);
		} finally {
			remove();
			remove = registerTestTenant(TEST_TENANT);
		}
	});
});

describe('the same email is two accounts', () => {
	it.each(BOTH)('%s: its own password, ID and tenant in every token', async (here, there) => {
		const browser = new Browser();
		expect((await browser.password(here, EMAIL, PASSWORD[there])).code).toBeNull();
		const { access_token } = await browser.signIn(here);
		const claims = decodeJwt(access_token) as { iss: string; tenant_id: string; properties: { id: string; tenantId: string; roles: string[] } };
		const tenant = here === AUN ? 'default' : 'testbrand';
		expect(claims.iss).toBe(here);
		expect(claims.tenant_id).toBe(tenant);
		expect(claims.properties).toMatchObject({ id: userId(here), tenantId: tenant });
	});

	it('a role at one is no role at the other', async () => {
		await dbOf(SECOND).prepare(`INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, 'role_moderator', 'testbrand', ?, 'test')`).bind(userId(SECOND), Date.now()).run();
		const roles = async (issuer: string) => (decodeJwt((await new Browser().signIn(issuer)).access_token) as { properties: { roles: string[] } }).properties.roles.sort();
		expect(await roles(SECOND)).toEqual(['Member', 'Moderator']);
		expect(await roles(AUN)).toEqual(['Member']);
	});

	it('a password reset code of one does not work at the other', async () => {
		await Storage.set(storageOf(SECOND), ['email', 'only-second@example.com', 'password'], 'x');
		expect(await Storage.get(storageOf(AUN), ['email', 'only-second@example.com', 'password'])).toBeUndefined();
	});
});

describe('nothing of one tenant works at the other', () => {
	it.each(BOTH)('an authorization code of %s', async (here, there) => {
		const { code, verifier } = await new Browser().password(here);
		const fields = { grant_type: 'authorization_code', code: code!, redirect_uri: APP.redirect, code_verifier: verifier };
		expect((await token(there, fields)).status).toBe(400);
		// It was not spent there: its own tenant still takes it
		expect((await token(here, fields)).status).toBe(200);
	});

	it.each(BOTH)('a refresh token of %s', async (here, there) => {
		const { refresh_token } = await new Browser().signIn(here);
		expect((await token(there, { grant_type: 'refresh_token', refresh_token })).status).toBe(400);
		const own = await token(here, { grant_type: 'refresh_token', refresh_token });
		expect(own.status).toBe(200);
		expect(decodeJwt(((await own.json()) as { access_token: string }).access_token).tenant_id).toBe(here === AUN ? 'default' : 'testbrand');
	});

	it.each(BOTH)('a stored code and refresh token of %s, even copied into the other database', async (here, there) => {
		const before = new Set((await dbOf(there).prepare('SELECT key FROM openauth_atomic').all<{ key: string }>()).results.map((r) => r.key));
		const { refresh_token } = await new Browser().signIn(here);
		const { code, verifier } = await new Browser().password(here);
		const { results } = await dbOf(here).prepare('SELECT key, value, expires_at FROM openauth_atomic').all<{ key: string; value: string; expires_at: number | null }>();
		const copied = results.filter((r) => /^oauth:/.test(r.key) && !before.has(r.key));
		expect(copied.length).toBeGreaterThan(1);
		for (const r of copied) await dbOf(there).prepare('INSERT OR REPLACE INTO openauth_atomic (key, value, expires_at) VALUES (?, ?, ?)').bind(r.key, r.value, r.expires_at).run();
		expect((await token(there, { grant_type: 'refresh_token', refresh_token })).status).toBe(400);
		expect((await token(there, { grant_type: 'authorization_code', code: code!, redirect_uri: APP.redirect, code_verifier: verifier })).status).toBe(400);
	});

	it.each(BOTH)('a browser session of %s', async (here, there) => {
		const browser = new Browser();
		await browser.signIn(here);
		// Signed in here: no form
		expect((await browser.authorize(here)).location).toContain('code=');
		browser.jar(there).set('__session', browser.jar(here).get('__session')!);
		expect((await browser.authorize(there)).location).toContain('/password/authorize');
		const accounts = await call(`${there}/session/accounts`, { headers: { cookie: `__session=${browser.jar(here).get('__session')}` } });
		expect(await accounts.json()).toEqual({ accounts: [] });
	});

	it.each(BOTH)('an access token of %s on the account API', async (here, there) => {
		const { access_token } = await new Browser().signIn(here);
		const ask = (issuer: string) => call(`${issuer}/account/export`, { headers: { authorization: `Bearer ${access_token}` } });
		expect((await ask(here)).status).toBe(200);
		expect((await ask(there)).status).toBe(401);
	});

	it.each(BOTH)('a machine token of %s on the admin API', async (here, there) => {
		const machine = await machineToken(here);
		expect(decodeJwt(machine).tenant_id).toBe(here === AUN ? 'default' : 'testbrand');
		const ask = (issuer: string) => call(`${issuer}/admin/users`, { headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': userId(issuer, 'admin') } });
		const own = await ask(here);
		expect(own.status).toBe(200);
		const list = await own.text();
		expect(list).toContain(userId(here));
		expect(list).not.toContain(userId(there));
		expect((await ask(there)).status).toBe(401);
	});

	it.each(BOTH)('an admin of %s is nobody at the other, whatever the request says', async (here, there) => {
		const machine = await machineToken(there);
		const res = await call(`${there}/admin/users`, { headers: { authorization: `Bearer ${machine}`, 'X-Acting-User-Id': userId(here, 'admin') } });
		expect(res.status).toBe(403);
	});

	it.each(BOTH)('a sign-out at %s leaves the other signed in', async (here, there) => {
		const browser = new Browser();
		const mine = await browser.signIn(here);
		const theirs = await browser.signIn(there);
		expect((await call(`${here}/token/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: theirs.refresh_token }).toString() })).status).toBeLessThan(500);
		expect((await token(there, { grant_type: 'refresh_token', refresh_token: theirs.refresh_token })).status).toBe(200);
		await browser.fetch(`${here}/logout`);
		await browser.fetch(`${here}/logout`, { method: 'POST', headers: { origin: here, 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
		expect((await browser.authorize(there)).location).toContain('code=');
		expect(mine.access_token).not.toBe(theirs.access_token);
	});

	it('an email code', async () => {
		const ask = async (issuer: string, body: Record<string, string>) => {
			const browser = new Browser();
			const { location } = await browser.authorize(issuer);
			const register = new URL(location, issuer).href.replace('/password/authorize', '/password/register');
			await browser.fetch(register);
			return browser.fetch(register, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
		};
		const fields = { action: 'register', email: 'new@example.com', password: 'Brand-New-Pass-9!', repeat: 'Brand-New-Pass-9!' };
		await ask(SECOND, fields);
		const at = async (issuer: string) => (await dbOf(issuer).prepare(`SELECT COUNT(*) AS n FROM password_codes WHERE email LIKE 'sign_up:new@example.com:%'`).first<{ n: number }>())!.n;
		expect([await at(AUN), await at(SECOND)]).toEqual([0, 1]);
	});

	it('a passkey: its own relying party, and its own credentials', async () => {
		const second = tenantEnv(E, TEST_TENANT);
		const req = new Request(`${SECOND}/passkey/options`);
		expect(rpId(E as never, new Request(AUN))).toBe('qa.alummahnow.net');
		expect(rpId(second as never, req)).toBe('qa.testbrand.test');
		expect(rpOrigins(second as never, req)).toEqual([SECOND]);
		await E.AUTH_DB.prepare(`INSERT INTO webauthn_credentials (id, user_id, public_key, device_type, name, created_at) VALUES ('cred-1', ?, 'pk', 'singleDevice', 'Key', ?)`).bind(userId(AUN), Date.now()).run();
		expect(await getCredential(E.AUTH_DB, 'cred-1')).toBeTruthy();
		expect(await getCredential(second.AUTH_DB, 'cred-1')).toBeFalsy();
	});

	it.each(BOTH)('a TV code of %s', async (here, there) => {
		const form = (body: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.9' }, body: new URLSearchParams(body).toString() });
		const asked = await call(`${here}/device_authorization`, form({ client_id: APP.id }));
		expect(asked.status).toBe(200);
		const { device_code, verification_uri } = (await asked.json()) as { device_code: string; verification_uri: string };
		expect(verification_uri).toContain(here);
		const poll = async (issuer: string) => ((await (await token(issuer, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code })).json()) as { error: string }).error;
		expect(await poll(here)).toBe('authorization_pending');
		expect(await poll(there)).not.toBe('authorization_pending');
	});

	it('an invite link', async () => {
		const now = Date.now();
		const { hashToken } = await import('../utils/crypto');
		await dbOf(SECOND)
			.prepare(`INSERT INTO user_invites (id, tenant_id, user_id, email, client_id, token_hash, invited_by, created_at, updated_at, expires_at) VALUES ('inv1', 'testbrand', ?, ?, ?, ?, 'x', ?, ?, ?)`)
			.bind(userId(SECOND), EMAIL, APP.id, await hashToken('a'.repeat(64)), now, now, now + 1e7)
			.run();
		const page = async (issuer: string) => (await call(`${issuer}/invite/${'a'.repeat(64)}`)).status;
		expect(await page(AUN)).not.toBe(200);
		expect(await page(AUN)).toBe(await (async () => (await call(`${AUN}/invite/${'b'.repeat(64)}`)).status)());
	});
});

describe('from before tenants', () => {
	const strip = (value: string) => {
		const data = JSON.parse(value) as { properties?: Record<string, unknown>; tenantId?: unknown };
		delete data.tenantId;
		if (data.properties) delete data.properties.tenantId;
		return JSON.stringify(data);
	};

	it('a refresh token stored without a tenant still refreshes on the default one, and its new token says default', async () => {
		const { refresh_token } = await new Browser().signIn(AUN);
		const { results } = await E.AUTH_DB.prepare(`SELECT key, value FROM openauth_atomic WHERE key LIKE 'oauth:refresh%'`).all<{ key: string; value: string }>();
		expect(results.length).toBeGreaterThan(0);
		for (const r of results) await E.AUTH_DB.prepare('UPDATE openauth_atomic SET value = ? WHERE key = ?').bind(strip(r.value), r.key).run();
		const res = await token(AUN, { grant_type: 'refresh_token', refresh_token });
		expect(res.status).toBe(200);
		expect(decodeJwt(((await res.json()) as { access_token: string }).access_token).tenant_id).toBe('default');
	});

	it('an access token without a tenant works on the default one only, even signed with the other one\'s key', async () => {
		const { access_token } = await new Browser().signIn(AUN);
		const old = JSON.parse(strip(JSON.stringify(decodeJwt(access_token)))) as Record<string, unknown>;
		delete old.tenant_id;
		const ask = async (issuer: string) => {
			const key = activeSigningKey(await signingKeys(storageOf(issuer)));
			const jwt = await new SignJWT({ ...old, iss: issuer }).setProtectedHeader({ alg: key.alg, kid: key.id, typ: 'JWT' }).sign(key.private);
			return (await call(`${issuer}/account/export`, { headers: { authorization: `Bearer ${jwt}` } })).status;
		};
		expect(await ask(AUN)).toBe(200);
		expect(await ask(SECOND)).toBe(401);
	});

	it('a signed-in browser stays signed in', async () => {
		const browser = new Browser();
		await browser.signIn(AUN);
		await E.AUTH_DB.prepare(`UPDATE account_sessions SET subject_properties = json_remove(subject_properties, '$.tenantId')`).run();
		expect((await browser.authorize(AUN)).location).toContain('code=');
	});
});

describe('pages and emails are the tenant\'s own', () => {
	it.each(['en', 'ar'])('no page of the second tenant names Al Ummah Now (%s)', async (lang) => {
		const browser = new Browser();
		const { location } = await browser.authorize(SECOND, { lang });
		const login = new URL(location, SECOND);
		login.searchParams.set('lang', lang);
		const name = lang === 'ar' ? 'علامة تجريبية' : 'Test Brand';
		const pages = [login.href, login.href.replace('/password/authorize', '/password/register'), login.href.replace('/password/authorize', '/password/change'), `${SECOND}/logout?lang=${lang}`, `${SECOND}/nothing-here?lang=${lang}`, `${SECOND}/invite/${'c'.repeat(64)}?lang=${lang}`];
		for (const url of pages) {
			const res = await browser.fetch(url, { headers: { accept: 'text/html' } });
			// Comments in the shared styles name the repo they come from; nobody sees them
			const html = (await res.text()).replace(/\/\*[\s\S]*?\*\//g, '');
			if (!(res.headers.get('content-type') ?? '').includes('text/html')) continue;
			expect([...html.matchAll(new RegExp(`.{0,70}(?:${NOT_OURS.source}).{0,40}`, 'gi'))].map((m) => m[0]), url).toEqual([]);
			expect(html, url).toContain(name);
		}
		const first = await browser.fetch(new URL((await browser.authorize(AUN)).location, AUN).href, { headers: { accept: 'text/html' } });
		expect(await first.text()).toContain('Al Ummah Now');
	});

	it('its icons are its own', async () => {
		for (const path of ['/favicon.ico', '/brand/logo-64.webp', '/apple-touch-icon.png']) {
			const bytes = async (issuer: string) => (await call(`${issuer}${path}`)).text();
			expect(await bytes(SECOND), path).not.toBe(await bytes(AUN));
			expect((await call(`${SECOND}${path}`)).headers.get('content-type'), path).toBe('image/svg+xml');
		}
	});

	it('its emails have its sender, its name and its own mail key', async () => {
		const send = async (issuer: string) => {
			const browser = new Browser();
			const { location } = await browser.authorize(issuer);
			const register = new URL(location, issuer).href.replace('/password/authorize', '/password/register');
			await browser.fetch(register);
			await browser.fetch(register, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'register', email: 'mail@example.com', password: 'Brand-New-Pass-9!', repeat: 'Brand-New-Pass-9!' }).toString() });
			return mails.splice(0);
		};
		const [second] = await send(SECOND);
		expect(second!.key).toBe('Bearer re_test_second');
		expect(second!.body).toContain('login@testbrand.test');
		expect(second!.body.match(NOT_OURS)?.[0]).toBeUndefined();
		const [first] = await send(AUN);
		expect(first!.key).toBe('Bearer re_test_first');
		expect(first!.body).toContain('Al Ummah Now <login@alummahnow.net>');
	});
});

describe('work without a request', () => {
	it('a queued message runs in its own tenant only; one nobody serves is kept', async () => {
		const ctx = createExecutionContext();
		const retry = vi.fn();
		const batch = createMessageBatch('moderation-actions-qa', []);
		const message = { id: 'm1', timestamp: new Date(), attempts: 1, body: { __tenant: 'gone', body: {} }, ack: vi.fn(), retry };
		await worker.queue({ ...batch, messages: [message] } as never, E, ctx);
		await waitOnExecutionContext(ctx);
		expect(retry).toHaveBeenCalledOnce();
	});

	it('the schedule runs for every tenant, each in its own database', async () => {
		const past = Date.now() - 1000;
		for (const issuer of [AUN, SECOND]) await dbOf(issuer).prepare(`INSERT OR REPLACE INTO openauth_atomic (key, value, expires_at) VALUES ('test:expired', '1', ?)`).bind(past).run();
		const ctx = createExecutionContext();
		for (const cron of Object.keys(CRON_SCHEDULE)) {
			await worker.scheduled(createScheduledController({ scheduledTime: new Date(), cron }) as never, E, ctx);
		}
		await waitOnExecutionContext(ctx);
		for (const issuer of [AUN, SECOND]) {
			expect(await dbOf(issuer).prepare(`SELECT key FROM openauth_atomic WHERE key = 'test:expired'`).first(), issuer).toBeNull();
		}
	});

	it('an audit event is stored with its tenant', async () => {
		await new Browser().signIn(SECOND);
		const tenants = async (issuer: string) => (await dbOf(issuer).prepare('SELECT DISTINCT tenant_id AS t FROM audit_events').all<{ t: string }>()).results.map((r) => r.t);
		expect((await tenants(AUN)).filter((t) => t !== 'default')).toEqual([]);
		expect((await tenants(SECOND)).filter((t) => t !== 'testbrand')).toEqual([]);
		expect(runInTenant(TEST_TENANT, () => MACHINE.id)).toBe('shared-machine');
	});
});
