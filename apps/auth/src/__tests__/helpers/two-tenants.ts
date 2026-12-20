/**
 * Al Ummah Now and a made-up second tenant in one worker: real databases and storage, each with the same
 * app, the same person's email (with another password) and an admin. Nothing here exists outside the tests.
 */
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { hashClientSecret } from '@al-ummah-now/openauth';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { generatePKCE } from '@al-ummah-now/openauth/pkce';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { getTenant, registerTestTenant, tenantEnv, type Tenant } from '../../../../../packages/tenancy/src/index.ts';
import { TEST_TENANT } from '../../../../../packages/tenancy/src/testing.ts';
import schema from '../../../schema.snapshot.sql?raw';
import worker from '../../index';
import { authStorage } from '../../storage/auth-storage';
import { setupDatabase, sqlStatements } from '../../test-setup';

export const AUN = 'https://auth.qa.alummahnow.net';
export const SECOND = 'https://auth.qa.testbrand.test';
export const EMAIL = 'amina@example.com';
export const PASSWORD = { [AUN]: 'First-Password-1!', [SECOND]: 'Second-Password-2!' };
/** The same client ID at both tenants: only the tenant can tell their codes and tokens apart. */
export const APP = { id: 'shared-app', redirect: 'https://app.example.com/callback' };
export const MACHINE = { id: 'shared-machine', secret: 'machine-secret-for-tests' };

export const E = {
	...(env as object),
	ENVIRONMENT: 'qa',
	OPENAUTH_ISSUER: AUN,
	PROFILE_APP_URL: 'https://profile.auth.qa.alummahnow.net/',
	SESSION_SECRET: 'ab'.repeat(32),
	SESSION_SECRET__TESTBRAND: 'cd'.repeat(32),
	RESEND_API_KEY: 're_test_first',
	RESEND_API_KEY__TESTBRAND: 're_test_second',
} as unknown as Env & { AUTH_DB__TESTBRAND: D1Database };

export const dbOf = (issuer: string): D1Database => (issuer === AUN ? E.AUTH_DB : E.AUTH_DB__TESTBRAND);
export const tenantOf = (issuer: string): Tenant => (issuer === AUN ? getTenant('default') : TEST_TENANT);
export const userId = (issuer: string, who = 'amina') => `usr_${who}_${tenantOf(issuer).id}`;

async function seed(issuer: string) {
	const db = dbOf(issuer);
	const tenant = tenantOf(issuer).id;
	const now = Date.now();
	const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
	await run(`INSERT OR IGNORE INTO tenants (id, domain, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`, tenant, new URL(issuer).host, tenant, now, now);
	for (const [id, name] of [['role_super_admin', 'Super Admin'], ['role_admin', 'Admin'], ['role_member', 'Member'], ['role_moderator', 'Moderator']]) {
		await run(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`, id, name, tenant, now, now);
	}
	for (const [id, hash, grants, scopes, redirects] of [
		[APP.id, null, '["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"]', '["openid"]', JSON.stringify([APP.redirect])],
		[MACHINE.id, await hashClientSecret(MACHINE.secret), '["client_credentials"]', '["admin:users","admin:roles"]', '[]'],
	] as const) {
		await run(
			`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, '{"name_ar":"تطبيق"}', 1, ?, ?)`,
			id, tenant, id, hash, grants, scopes, redirects, now, now
		);
	}
	if (issuer === AUN) {
		await run(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, is_system_role, created_at, updated_at) VALUES ('role_platform_admin', 'Platform Admin', 'default', 1, ?, ?)`, now, now);
	}
	for (const [who, email, role] of [['amina', EMAIL, 'role_member'], ['admin', 'admin@example.com', 'role_super_admin']]) {
		await addUser(issuer, who, email, role);
		await Storage.set(storageOf(issuer), ['email', email, 'password'], await ScryptHasher().hash(PASSWORD[issuer]));
	}
}

export async function addUser(issuer: string, who: string, email: string, ...roles: string[]) {
	const now = Date.now();
	const tenant = tenantOf(issuer).id;
	await dbOf(issuer).prepare(`INSERT OR REPLACE INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`).bind(userId(issuer, who), tenant, email, now, now).run();
	for (const role of roles) await grant(issuer, who, role);
}

export const grant = (issuer: string, who: string, role: string) =>
	dbOf(issuer).prepare(`INSERT OR REPLACE INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, ?, ?, ?, 'test')`).bind(userId(issuer, who), role, tenantOf(issuer).id, Date.now()).run();

export const storageOf = (issuer: string) => authStorage(tenantEnv(E, tenantOf(issuer)) as never);

/** Both databases with their schema and people. Returns the removal of the second tenant. */
export async function setupTwoTenants(): Promise<() => void> {
	const remove = registerTestTenant(TEST_TENANT);
	await setupDatabase();
	for (const statement of sqlStatements(schema)) await E.AUTH_DB__TESTBRAND.prepare(statement).run();
	await seed(AUN);
	await seed(SECOND);
	return remove;
}

export async function call(url: string, init: RequestInit = {}, bindings: object = E): Promise<Response> {
	const ctx = createExecutionContext();
	const headers = new Headers(init.headers);
	headers.set('host', new URL(url).host);
	const res = await worker.fetch(new Request(url, { ...init, headers, redirect: 'manual' }) as never, bindings as Env, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

const form = (fields: Record<string, string>) => ({
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	body: new URLSearchParams(fields).toString(),
});

export const token = (issuer: string, fields: Record<string, string>) => call(`${issuer}/token`, form({ client_id: APP.id, ...fields }));

export async function machineToken(issuer: string): Promise<string> {
	const res = await token(issuer, { grant_type: 'client_credentials', client_id: MACHINE.id, client_secret: MACHINE.secret, scope: 'admin:users admin:roles' });
	return ((await res.json()) as { access_token: string }).access_token;
}

/** One browser: cookies are kept per host, as a real one does. */
export class Browser {
	jars = new Map<string, Map<string, string>>();
	jar(issuer: string) {
		const host = new URL(issuer).host;
		if (!this.jars.has(host)) this.jars.set(host, new Map());
		return this.jars.get(host)!;
	}
	async fetch(url: string, init: RequestInit = {}): Promise<Response> {
		const jar = this.jar(url);
		const headers = new Headers(init.headers);
		headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
		const res = await call(url, { ...init, headers });
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			const i = pair.indexOf('=');
			if (!pair.slice(i + 1) || /max-age=0/i.test(c)) jar.delete(pair.slice(0, i));
			else jar.set(pair.slice(0, i), pair.slice(i + 1));
		}
		return res;
	}
	async authorize(issuer: string, extra: Record<string, string> = {}) {
		const pkce = await generatePKCE();
		const url = new URL('/authorize', issuer);
		for (const [k, v] of Object.entries({ client_id: APP.id, response_type: 'code', provider: 'password', state: 's', redirect_uri: APP.redirect, code_challenge: pkce.challenge, code_challenge_method: 'S256', ...extra })) url.searchParams.set(k, v);
		const res = await this.fetch(url.href);
		return { res, verifier: pkce.verifier, location: res.headers.get('location') ?? '' };
	}
	/** The password form: the code, or null when it was refused. */
	async password(issuer: string, email = EMAIL, password = PASSWORD[issuer]) {
		const { location, verifier } = await this.authorize(issuer);
		const res = await this.fetch(new URL(location, issuer).href, form({ email, password }));
		const code = new URL(res.headers.get('location') ?? 'x:', issuer).searchParams.get('code');
		return { res, code, verifier };
	}
	async signIn(issuer: string, email = EMAIL) {
		const { code, verifier, res } = await this.password(issuer, email);
		if (!code) throw new Error(`No code from ${issuer}: ${res.status}`);
		const answer = await token(issuer, { grant_type: 'authorization_code', code, redirect_uri: APP.redirect, code_verifier: verifier });
		if (!answer.ok) throw new Error(`No token from ${issuer}: ${await answer.text()}`);
		return (await answer.json()) as { access_token: string; refresh_token: string };
	}
}
