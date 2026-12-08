/**
 * `aun auth login --device` (AlUmmahNowAuth#583): the command line signs in with the device
 * authorization grant (RFC 8628) and names the resource it wants (RFC 8707, openauth 1.5).
 *
 *   - the aun-cli client row comes from the real migrations (0058 + 0063), so the device grant
 *     is what the deployed registry will hold;
 *   - the issuer gets this worker's own agent options (resources, consent screen), so the
 *     sign-in sees the consent page and the tokens' `aud` is the resource asked for, also after
 *     a refresh;
 *   - through the worker: aun-cli must name a known resource while agent access is on, is
 *     refused any resource while it is off, and a blocked aun-cli gets no device code.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { issuer } from '@al-ummah-now/openauth';
import { MemoryStorage } from '@al-ummah-now/openauth/storage/memory';
import { createSubjects } from '@al-ummah-now/openauth/subject';
import * as v from 'valibot';
import aunCliSql from '../../migrations/0058_aun_cli_client.sql?raw';
import aunCliDeviceSql from '../../migrations/0063_aun_cli_device_grant.sql?raw';
import aunCliDeviceQaSql from '../../migrations-qa/0064_aun_cli_device_grant.sql?raw';
import consentsSql from '../../migrations/0057_agent_consents.sql?raw';
import worker from '../index';
import { setupDatabase, sqlStatements } from '../test-setup';
import { agentIssuerOptions } from '../agents/issuer-options';
import { CONSENTS_TABLE, storeConsent } from '../agents/consent';
import { denyClientKey } from '../agents/denylist';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const CLI = 'aun-cli';
const ISSUER = 'https://auth.qa.alummahnow.net';
const MCP = 'https://mcp.qa.alummahnow.net/mcp';
const VIDEOS = 'https://videos.api.qa.alummahnow.net';
const SECRET = 'cd'.repeat(32);
const USER = 'u-aun-cli-device';

const db = () => (env as unknown as Env).AUTH_DB;

async function exec(sql: string) {
	for (const statement of sqlStatements(sql)) await db().prepare(statement).run();
}

async function grantTypes(): Promise<string[]> {
	const row = await db().prepare('SELECT grant_types FROM oauth_clients WHERE id = ?1').bind(CLI).first<{ grant_types: string }>();
	return JSON.parse(row!.grant_types);
}

function memoryKv(initial: Record<string, unknown> = {}) {
	const data = new Map<string, string>(Object.entries(initial).map(([k, val]) => [k, JSON.stringify(val)]));
	return {
		async get(key: string, options?: unknown) {
			const raw = data.get(key);
			if (raw === undefined) return null;
			const type = typeof options === 'string' ? options : (options as { type?: string } | undefined)?.type;
			return type === 'json' ? JSON.parse(raw) : raw;
		},
		async put(key: string, value: string) {
			data.set(key, value);
		},
	} as unknown as KVNamespace;
}

/** The payload of a JWT (no signature check: the issuer just minted it). */
function claims(jwt: string): Record<string, any> {
	const part = jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
	return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
}

beforeAll(async () => {
	await setupDatabase();
	for (const statement of sqlStatements(consentsSql)) await db().prepare(statement).run().catch(() => undefined);
	await exec(aunCliSql);
	await exec(aunCliDeviceSql);
});

describe('aun-cli device grant migration', () => {
	it('adds the device grant and keeps the existing grants', async () => {
		expect(await grantTypes()).toEqual(['authorization_code', 'refresh_token', DEVICE_GRANT]);
	});

	it('is idempotent, and the QA copy is the same change', async () => {
		await exec(aunCliDeviceSql);
		await exec(aunCliDeviceQaSql);
		expect(await grantTypes()).toEqual(['authorization_code', 'refresh_token', DEVICE_GRANT]);
		const body = (sql: string) => sql.split('\n').filter((line) => !line.startsWith('-- Migration:')).join('\n');
		expect(body(aunCliDeviceQaSql)).toBe(body(aunCliDeviceSql));
	});

	it('leaves other clients alone', async () => {
		await db()
			.prepare(
				`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)
				 VALUES ('other-native', 'default', 'Other', NULL, '["authorization_code","refresh_token"]', '[]', '[]', '{"type":"native"}', 1, 0, 0)`,
			)
			.run();
		await exec(aunCliDeviceSql);
		const row = await db().prepare("SELECT grant_types FROM oauth_clients WHERE id = 'other-native'").first<{ grant_types: string }>();
		expect(JSON.parse(row!.grant_types)).toEqual(['authorization_code', 'refresh_token']);
	});
});

// ---------- the whole device sign-in, through openauth with this worker's agent options ----------

const subjects = createSubjects({ user: v.object({ id: v.string(), email: v.string() }) });

const signedInProvider = {
	type: 'dummy',
	init(route: any, ctx: any) {
		route.get('/authorize', async (c: any) => ctx.success(c, { email: 'cli@example.com' }));
	},
};

function agentEnv() {
	return {
		AGENT_ACCESS: 'on',
		OPENAUTH_ISSUER: ISSUER,
		AGENT_CLIENT_IDS: CLI,
		AUTH_DB: db(),
		SESSION_SECRET: SECRET,
		TOKEN_REVOCATIONS: memoryKv(),
	};
}

let auth: ReturnType<typeof issuer>;

function makeIssuer() {
	auth = issuer({
		storage: MemoryStorage(),
		subjects,
		allow: async () => true,
		clientDb: db(),
		device: {},
		...agentIssuerOptions(agentEnv() as never, { lang: () => 'en' }),
		providers: { dummy: signedInProvider as any },
		success: async (ctx: any) => ctx.subject('user', { id: USER, email: 'cli@example.com' }),
	} as any);
}

const send = (path: string, init: RequestInit = {}) => {
	const headers = new Headers(init.headers);
	headers.set('cf-connecting-ip', '203.0.113.7');
	return auth.request(path.startsWith('http') ? path : `${ISSUER}${path}`, { ...init, headers, redirect: 'manual' });
};

const post = (path: string, body: [string, string][], headers: Record<string, string> = {}) =>
	send(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });

const cookieNamed = (res: Response, name: string) =>
	(res.headers.get('set-cookie') ?? '')
		.split(/,\s*(?=[^;=]+=)/)
		.map((c) => c.split(';')[0]!)
		.find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1);

async function deviceAuthorization(params: [string, string][]) {
	const res = await post('/device_authorization', [['client_id', CLI], ...params]);
	return { status: res.status, body: (await res.json()) as any };
}

/** Approves the code on /activate and follows the sign-in until it leaves openauth's own pages. */
async function approve(userCode: string): Promise<{ authorizeUrl: URL; last: Response; handleCookie: string }> {
	const page = await send(`/activate?user_code=${encodeURIComponent(userCode)}`);
	expect(page.status).toBe(200);
	const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())![1]!;
	const cookie = page.headers.get('set-cookie')!.split(';')[0]!;
	const res = await post('/activate', [['user_code', userCode], ['csrf', csrf], ['action', 'approve']], { cookie });
	expect(res.status).toBe(302);
	const authorizeUrl = new URL(res.headers.get('location')!);
	const handleCookie = cookieNamed(res, '__device_handle')!;
	let r = await send(authorizeUrl.toString());
	const cookies = r.headers.get('set-cookie') ?? '';
	while (r.status === 302 && !r.headers.get('location')!.includes('/activate/callback')) r = await send(r.headers.get('location')!, { headers: { cookie: cookies } });
	return { authorizeUrl, last: r, handleCookie };
}

async function poll(deviceCode: string, extra: [string, string][] = []) {
	const res = await post('/token', [['grant_type', DEVICE_GRANT], ['device_code', deviceCode], ['client_id', CLI], ...extra]);
	return { status: res.status, body: (await res.json()) as any };
}

async function refresh(refreshToken: string) {
	const res = await post('/token', [['grant_type', 'refresh_token'], ['refresh_token', refreshToken], ['client_id', CLI]]);
	return { status: res.status, body: (await res.json()) as any };
}

/** A device sign-in for a resource the person already allowed aun to use. */
async function deviceSignIn(resource: string, scope: string) {
	await storeConsent(db(), { userId: USER, clientId: CLI, clientName: 'aun (command line)', resource, scope });
	const device = await deviceAuthorization([['resource', resource], ['scope', scope]]);
	expect(device.status).toBe(200);
	const { authorizeUrl, last, handleCookie } = await approve(device.body.user_code);
	// /activate sends the resource on to the sign-in (and so to the consent check)
	expect(authorizeUrl.searchParams.get('resource')).toBe(resource);
	expect(authorizeUrl.searchParams.get('client_id')).toBe(CLI);
	const done = await send(last.headers.get('location')!, { headers: { cookie: handleCookie } });
	expect(await done.text()).toContain('data-page="device-done"');
	const tokens = await poll(device.body.device_code);
	expect(tokens.status).toBe(200);
	return tokens.body;
}

describe('aun-cli device sign-in for a resource (agent access on)', () => {
	beforeEach(async () => {
		await db().prepare(`DELETE FROM ${CONSENTS_TABLE} WHERE user_id = ?1`).bind(USER).run();
		makeIssuer();
	});

	it.each([
		['the videos API', VIDEOS, 'videos:read videos:write offline_access'],
		['the MCP gateway', MCP, 'videos:read channels:read offline_access'],
	])('%s: aud is the resource, the scope is granted, refresh keeps both', async (_name, resource, scope) => {
		const body = await deviceSignIn(resource, scope);
		expect(body.scope).toBe(scope);
		const access = claims(body.access_token);
		expect(access.aud).toBe(resource);
		expect(access.scope).toBe(scope);
		expect(access.client_id).toBe(CLI);
		expect(body.refresh_token).toBeTruthy();

		const first = await refresh(body.refresh_token);
		expect(first.status).toBe(200);
		expect(claims(first.body.access_token).aud).toBe(resource);
		expect(claims(first.body.access_token).scope).toBe(scope);
		// and again from the rotated refresh token
		const second = await refresh(first.body.refresh_token);
		expect(second.status).toBe(200);
		expect(claims(second.body.access_token).aud).toBe(resource);
	});

	it('the first device sign-in shows the consent screen before any code', async () => {
		const device = await deviceAuthorization([['resource', VIDEOS], ['scope', 'videos:read']]);
		expect(device.status).toBe(200);
		const { last } = await approve(device.body.user_code);
		expect(last.status).toBe(200);
		const html = await last.text();
		expect(html).toContain('data-page="agent-consent"');
		expect(html).toContain('aun (command line)');
		expect(html).toContain('data-scope="videos:read"');
		expect((await poll(device.body.device_code)).body.error).toBe('authorization_pending');
	});

	it('the token request may repeat the resource, never another one', async () => {
		await storeConsent(db(), { userId: USER, clientId: CLI, clientName: 'aun', resource: MCP, scope: 'videos:read' });
		const device = await deviceAuthorization([['resource', MCP], ['scope', 'videos:read']]);
		const { last, handleCookie } = await approve(device.body.user_code);
		await send(last.headers.get('location')!, { headers: { cookie: handleCookie } });
		const other = await poll(device.body.device_code, [['resource', VIDEOS]]);
		expect(other.status).toBe(400);
		expect(other.body.error).toBe('invalid_target');
	});

	it('refuses a device code without a resource', async () => {
		const res = await deviceAuthorization([['scope', 'videos:read']]);
		expect(res.status).toBe(400);
		expect(res.body.error).toBe('invalid_target');
	});

	it('refuses an unknown resource', async () => {
		const res = await deviceAuthorization([['resource', 'https://evil.example.com/api'], ['scope', 'videos:read']]);
		expect(res.status).toBe(400);
		expect(res.body.error).toBe('invalid_target');
	});

	it('refuses scopes the resource does not offer', async () => {
		const res = await deviceAuthorization([['resource', VIDEOS], ['scope', 'admin:everything']]);
		expect(res.status).toBe(400);
		expect(res.body.error).toBe('invalid_scope');
	});
});

// ---------- the worker in front of the issuer ----------

const ORIGIN = 'http://localhost:3301';
const LOCAL_MCP = 'http://localhost:8787/mcp';
const LOCAL_VIDEOS = 'http://localhost:8788';

async function workerDevice(overrides: Record<string, unknown>, params: [string, string][]) {
	const ctx = createExecutionContext();
	const request = new Request(`${ORIGIN}/device_authorization`, {
		method: 'POST',
		headers: { host: 'localhost:3301', 'cf-connecting-ip': '203.0.113.8', 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams([['client_id', CLI], ...params]).toString(),
	});
	const res = await worker.fetch(request, { ...(env as unknown as Env), ...overrides } as Env, ctx);
	await waitOnExecutionContext(ctx);
	return { status: res.status, body: (await res.json()) as any };
}

describe('aun-cli on /device_authorization through the worker', () => {
	const on = { AGENT_ACCESS: 'on', AGENT_CLIENT_IDS: CLI, AGENT_RESOURCES: `${LOCAL_MCP} ${LOCAL_VIDEOS}` };

	it.each([LOCAL_VIDEOS, LOCAL_MCP])('agent access on: a code for %s', async (resource) => {
		const res = await workerDevice(on, [['resource', resource], ['scope', 'videos:read offline_access']]);
		expect(res.status).toBe(200);
		expect(res.body.device_code).toBeTruthy();
		expect(res.body.verification_uri).toBe(`${ORIGIN}/activate`);
	});

	it('agent access on: no resource, or an unknown one, is invalid_target', async () => {
		expect((await workerDevice(on, [['scope', 'videos:read']])).body.error).toBe('invalid_target');
		expect((await workerDevice(on, [['resource', 'https://evil.example.com/api']])).body.error).toBe('invalid_target');
	});

	it('agent access off: no resource token for anyone', async () => {
		const res = await workerDevice({ AGENT_ACCESS: 'off', AGENT_CLIENT_IDS: CLI, AGENT_RESOURCES: `${LOCAL_MCP} ${LOCAL_VIDEOS}` }, [['resource', LOCAL_VIDEOS]]);
		expect(res.status).toBe(400);
		expect(res.body.error).toBe('invalid_target');
	});

	it('a blocked aun gets no device code (admin denylist)', async () => {
		const res = await workerDevice({ ...on, TOKEN_REVOCATIONS: memoryKv({ [denyClientKey(CLI)]: { reason: 'test', at: 1 } }) }, [['resource', LOCAL_VIDEOS]]);
		expect(res.status).toBe(400);
		expect(res.body.error).toBe('invalid_client');
	});
});
