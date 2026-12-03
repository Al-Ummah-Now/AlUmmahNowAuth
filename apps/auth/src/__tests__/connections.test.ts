/**
 * Account Hub: connected apps and agents, with Revoke access (wiki AUN-AGENTS §8.3).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import consentsSql from '../../migrations/0057_agent_consents.sql?raw';
import lastUsedSql from '../../migrations/0060_agent_consents_last_used.sql?raw';
import { sqlStatements } from '../test-setup';
import { storeConsent } from '../agents/consent';
import {
	LAST_USED_EVERY_MS,
	listConnections,
	markAgentRefresh,
	markConnectionUsed,
	resetConnectionUseMemo,
	routeConnections,
} from '../agents/connections';
import { withAgentUse } from '../handlers/refresh-check';
import type { VerifiedUser } from '../routes/account-routes';
import { clientScopeKey } from '../revocation/revocation-list';

const CLIENT = 'https://agent.example.com/oauth/client.json';
const ISSUER = 'https://auth.qa.alummahnow.net';
const MCP = 'https://mcp.qa.alummahnow.net/mcp';
const VIDEOS = 'https://videos.api.qa.alummahnow.net';
const USER = 'usr_conn_1';

function memoryKv() {
	const data = new Map<string, string>();
	return {
		data,
		async get(key: string, options?: unknown) {
			const raw = data.get(key);
			if (raw === undefined) return null;
			const type = typeof options === 'string' ? options : (options as { type?: string } | undefined)?.type;
			return type === 'json' ? JSON.parse(raw) : raw;
		},
		async put(key: string, value: string) {
			data.set(key, value);
		},
	};
}

const ctx = () => {
	const pending: Promise<unknown>[] = [];
	return { pending, waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => undefined } as unknown as ExecutionContext & { pending: Promise<unknown>[] };
};

const on = () => ({ AGENT_ACCESS: 'on', OPENAUTH_ISSUER: ISSUER, AGENT_CLIENT_IDS: 'aun-cli', AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv() as unknown as KVNamespace });

const hubUser = (over: Partial<VerifiedUser> = {}): VerifiedUser => ({ userId: USER, clientId: 'profile-app', ...over });

async function call(path: string, init: RequestInit = {}, opts: { env?: ReturnType<typeof on> | Record<string, unknown>; user?: VerifiedUser | Response } = {}) {
	const c = ctx();
	const res = await routeConnections({
		request: new Request(`${ISSUER}${path}`, init),
		env: (opts.env ?? on()) as never,
		ctx: c,
		requestId: 'req-1',
		verify: async () => opts.user ?? hubUser(),
	});
	await Promise.all(c.pending);
	return res;
}

beforeAll(async () => {
	for (const statement of sqlStatements(consentsSql)) await env.AUTH_DB.prepare(statement).run();
	for (const statement of sqlStatements(lastUsedSql)) await env.AUTH_DB.prepare(statement).run().catch(() => undefined);
	await env.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS scoped_revocations (scope_key TEXT PRIMARY KEY, revoked_before INTEGER NOT NULL, reason TEXT NOT NULL, updated_at INTEGER NOT NULL)').run();
});

beforeEach(async () => {
	resetConnectionUseMemo();
	await env.AUTH_DB.prepare('DELETE FROM alummahnow_agent_consents').run();
	await env.AUTH_DB.prepare('DELETE FROM scoped_revocations').run();
	await storeConsent(env.AUTH_DB, { userId: USER, clientId: CLIENT, clientName: 'Example Agent', resource: MCP, scope: 'openid offline_access videos:read' }, 1_000);
	await storeConsent(env.AUTH_DB, { userId: USER, clientId: CLIENT, clientName: 'Example Agent', resource: VIDEOS, scope: 'videos:write' }, 2_000);
	await storeConsent(env.AUTH_DB, { userId: USER, clientId: 'aun-cli', clientName: 'Al Ummah Now CLI', resource: VIDEOS, scope: 'videos:read captions:write' }, 3_000);
	await storeConsent(env.AUTH_DB, { userId: 'usr_someone_else', clientId: CLIENT, clientName: 'Example Agent', resource: MCP, scope: 'videos:read' }, 1_000);
});

describe('connected apps list', () => {
	it('one entry per app: domain or registered, merged scopes without identity ones, first grant, newest first', async () => {
		const apps = await listConnections(env.AUTH_DB, USER, 'en');
		expect(apps.map((a) => a.clientId)).toEqual(['aun-cli', CLIENT]);
		const agent = apps.find((a) => a.clientId === CLIENT)!;
		expect(agent).toMatchObject({ name: 'Example Agent', domain: 'agent.example.com', grantedAt: 1_000, lastUsedAt: null });
		expect(agent.scopes.map((s) => s.scope)).toEqual(['videos:read', 'videos:write']);
		expect(agent.scopes[0]!.label).toBe('See your videos, Shorts, schedules and upload status');
		expect(apps.find((a) => a.clientId === 'aun-cli')!.domain).toBeNull();
	});

	it('Arabic labels with ?lang=ar', async () => {
		const res = await call('/account/connections?lang=ar');
		expect(res!.status).toBe(200);
		const body = (await res!.json()) as { apps: Array<{ clientId: string; scopes: Array<{ label: string }> }> };
		expect(body.apps.find((a) => a.clientId === CLIENT)!.scopes[0]!.label).toBe('عرض مرئياتك ومقاطعك القصيرة وجداول النشر وحالة الرفع');
	});

	it('nothing connected: an empty list', async () => {
		const res = await call('/account/connections', {}, { user: hubUser({ userId: 'usr_nobody' }) });
		expect(await res!.json()).toEqual({ apps: [] });
	});

	it('off: the quiet 404, so the hub shows no section', async () => {
		const res = await call('/account/connections', {}, { env: { ...on(), AGENT_ACCESS: 'off' } });
		expect(res!.status).toBe(404);
	});

	it('an agent token (resource audience, a metadata client or a listed agent) cannot list or revoke', async () => {
		for (const clientId of [MCP, VIDEOS, CLIENT, 'aun-cli', undefined]) {
			expect((await call('/account/connections', {}, { user: hubUser({ clientId }) }))!.status, String(clientId)).toBe(403);
			expect((await call(`/account/connections/${encodeURIComponent(CLIENT)}`, { method: 'DELETE' }, { user: hubUser({ clientId }) }))!.status).toBe(403);
		}
	});

	it('no token: the verifier\'s 401', async () => {
		const res = await call('/account/connections', {}, { user: new Response(null, { status: 401 }) });
		expect(res!.status).toBe(401);
	});

	it('leaves other paths alone', async () => {
		expect(await call('/account/connectionsx')).toBeNull();
	});
});

describe('Revoke access', () => {
	it('ends that app\'s access (c: scope, KV mirror) and forgets its consents; others stay', async () => {
		const e = on();
		const res = await call(`/account/connections/${encodeURIComponent(CLIENT)}`, { method: 'DELETE' }, { env: e });
		expect(res!.status).toBe(204);
		const key = clientScopeKey(USER, CLIENT);
		const row = await env.AUTH_DB.prepare('SELECT reason FROM scoped_revocations WHERE scope_key = ?').bind(key).first<{ reason: string }>();
		expect(row?.reason).toBe('client_signed_out');
		expect(JSON.parse((e.TOKEN_REVOCATIONS as unknown as ReturnType<typeof memoryKv>).data.get(key)!).reason).toBe('client_signed_out');
		expect((await listConnections(env.AUTH_DB, USER, 'en')).map((a) => a.clientId)).toEqual(['aun-cli']);
		// Another person's consent for the same app is untouched
		expect((await listConnections(env.AUTH_DB, 'usr_someone_else', 'en')).map((a) => a.clientId)).toEqual([CLIENT]);
	});

	it('an app the person never allowed: 404, nothing revoked', async () => {
		const res = await call(`/account/connections/${encodeURIComponent('https://other.example/client.json')}`, { method: 'DELETE' });
		expect(res!.status).toBe(404);
		expect(await env.AUTH_DB.prepare('SELECT COUNT(*) AS n FROM scoped_revocations').first<{ n: number }>()).toEqual({ n: 0 });
	});

	it('only GET on the list and DELETE on an app', async () => {
		expect((await call('/account/connections', { method: 'POST' }))!.status).toBe(405);
		expect((await call('/account/connections/aun-cli'))!.status).toBe(405);
	});
});

describe('last used', () => {
	it('a use is written at most once an hour per person and app', async () => {
		await markConnectionUsed(env.AUTH_DB, USER, CLIENT, 10_000_000);
		await markConnectionUsed(env.AUTH_DB, USER, CLIENT, 10_000_000 + 60_000);
		let agent = (await listConnections(env.AUTH_DB, USER, 'en')).find((a) => a.clientId === CLIENT)!;
		expect(agent.lastUsedAt).toBe(10_000_000);
		resetConnectionUseMemo();
		await markConnectionUsed(env.AUTH_DB, USER, CLIENT, 10_000_000 + 120_000);
		agent = (await listConnections(env.AUTH_DB, USER, 'en')).find((a) => a.clientId === CLIENT)!;
		expect(agent.lastUsedAt, 'the stored time also throttles another isolate').toBe(10_000_000);
		resetConnectionUseMemo();
		await markConnectionUsed(env.AUTH_DB, USER, CLIENT, 10_000_000 + LAST_USED_EVERY_MS);
		agent = (await listConnections(env.AUTH_DB, USER, 'en')).find((a) => a.clientId === CLIENT)!;
		expect(agent.lastUsedAt).toBe(10_000_000 + LAST_USED_EVERY_MS);
	});

	it('a refresh by an agent app is a use; a first-party app or a refused refresh is not', async () => {
		const c = ctx();
		markAgentRefresh(on(), c, USER, 'videos-web');
		expect(c.pending).toHaveLength(0);
		markAgentRefresh({ ...on(), AGENT_ACCESS: 'off' }, c, USER, 'aun-cli');
		expect(c.pending).toHaveLength(0);

		const used: string[] = [];
		const refused = withAgentUse(async () => ({ revoke: true as const, reason: 'user_deleted' }), (_u, client) => used.push(client));
		await refused({ userId: USER, clientID: 'aun-cli' });
		expect(used).toEqual([]);
		const allowed = withAgentUse(async () => undefined, (u, client) => markAgentRefresh(on(), c, u, client));
		await allowed({ userId: USER, clientID: 'aun-cli' });
		await Promise.all(c.pending);
		expect((await listConnections(env.AUTH_DB, USER, 'en')).find((a) => a.clientId === 'aun-cli')!.lastUsedAt).not.toBeNull();
	});

	it('never throws when D1 fails', async () => {
		const broken = { prepare: () => { throw new Error('d1 down'); } } as unknown as D1Database;
		await expect(markConnectionUsed(broken, USER, CLIENT)).resolves.toBeUndefined();
	});
});
