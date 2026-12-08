/**
 * AUN-AGENTS: metadata-document clients (CIMD), the admin denylist, the consent store and form
 * token, the token-exchange revocation check and the request gate in front of the issuer.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import consentsSql from '../../migrations/0057_agent_consents.sql?raw';
import { sqlStatements } from '../test-setup';
import { compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { openauthThemeFor } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { BUILTIN_DEFAULT_THEME } from '../../../../packages/ui/src/auth-theme/resolve.ts';
import {
	fetchMetadataClient,
	isIpLiteral,
	isPrivateAddress,
	resolveMetadataClient,
	validateMetadataDocument,
	type MetadataCache,
} from '../agents/cimd';
import { agentAccessOn, agentResources, isAgentClient, isGatewayClient, isMetadataClientId, resourceIndicatorOptions } from '../agents/config';
import { clientDomain, denyClientKey, denyDomainKey, domainsOf, isClientDenied } from '../agents/denylist';
import { metadataClientRow, withMetadataClient } from '../agents/client-db';
import {
	consentHook,
	handleConsentPost,
	resumeQuery,
	signConsentToken,
	storeConsent,
	storedConsentCovers,
	verifyConsentToken,
} from '../agents/consent';
import { agentIssuerOptions, exchangeSubjectRevoked, prepareAgentRequest } from '../agents/issuer-options';
import { clientScopeKey, revocationKey, sessionScopeKey } from '../revocation/revocation-list';

const CLIENT = 'https://agent.example.com/oauth/client.json';
const ISSUER = 'https://auth.qa.alummahnow.net';
const MCP = 'https://mcp.qa.alummahnow.net/mcp';
const VIDEOS = 'https://videos.api.qa.alummahnow.net';
const SECRET = 'ab'.repeat(32);

const doc = (over: Record<string, unknown> = {}) => ({
	client_id: CLIENT,
	client_name: 'Example Agent',
	redirect_uris: ['https://agent.example.com/callback', 'http://127.0.0.1/callback'],
	token_endpoint_auth_method: 'none',
	grant_types: ['authorization_code', 'refresh_token'],
	...over,
});

function memoryKv(initial: Record<string, unknown> = {}) {
	const data = new Map<string, string>(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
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

function jsonResponse(body: unknown, init: ResponseInit = {}) {
	return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
}

const publicDns = async () => ['93.184.216.34'];

describe('agent access config', () => {
	it('is off unless AGENT_ACCESS is on', () => {
		expect(agentAccessOn({})).toBe(false);
		expect(agentAccessOn({ AGENT_ACCESS: 'off' })).toBe(false);
		expect(agentAccessOn({ AGENT_ACCESS: 'on' })).toBe(true);
		expect(resourceIndicatorOptions({ OPENAUTH_ISSUER: ISSUER })).toBeUndefined();
	});

	it('derives the resources from the issuer host per environment', () => {
		expect(agentResources({ OPENAUTH_ISSUER: ISSUER })).toEqual({ mcp: MCP, videosApi: VIDEOS });
		expect(agentResources({ OPENAUTH_ISSUER: 'https://auth.alummahnow.net' })).toEqual({
			mcp: 'https://mcp.alummahnow.net/mcp',
			videosApi: 'https://videos.api.alummahnow.net',
		});
		expect(agentResources({ OPENAUTH_ISSUER: 'https://auth.example.com' })).toBeUndefined();
		expect(agentResources({ AGENT_RESOURCES: 'http://localhost:8787/mcp http://localhost:8788' })).toEqual({
			mcp: 'http://localhost:8787/mcp',
			videosApi: 'http://localhost:8788',
		});
		// Resources with a query are not canonical
		expect(agentResources({ AGENT_RESOURCES: 'https://a.example/mcp?x=1 https://b.example', OPENAUTH_ISSUER: 'https://x.example' })).toBeUndefined();
	});

	it('treats metadata URLs, listed clients and the gateway as agent clients', () => {
		const e = { AGENT_CLIENT_IDS: 'aun-cli, claude', AGENT_MCP_CLIENT_ID: 'aun-mcp' };
		expect(isAgentClient(e, CLIENT)).toBe(true);
		expect(isAgentClient(e, 'aun-cli')).toBe(true);
		expect(isAgentClient(e, 'claude')).toBe(true);
		expect(isAgentClient(e, 'aun-mcp')).toBe(true);
		expect(isAgentClient(e, 'web')).toBe(false);
		expect(isMetadataClientId('https://agent.example.com/')).toBe(false);
		expect(isMetadataClientId('http://agent.example.com/c.json')).toBe(false);
		expect(isMetadataClientId('https://u:p@agent.example.com/c.json')).toBe(false);
	});

	it('requires a resource from agent clients only', () => {
		const options = resourceIndicatorOptions({ AGENT_ACCESS: 'on', OPENAUTH_ISSUER: ISSUER, AGENT_CLIENT_IDS: 'aun-cli' })!;
		expect(options.uris).toEqual([MCP, VIDEOS]);
		expect(options.required!(CLIENT)).toBe(true);
		expect(options.required!('aun-cli')).toBe(true);
		expect(options.required!('web')).toBe(false);
	});

	it("the gateway's own /connect sign-in names no resource (AlUmmahNow#2273)", () => {
		const options = resourceIndicatorOptions({ AGENT_ACCESS: 'on', OPENAUTH_ISSUER: ISSUER, AGENT_MCP_CLIENT_ID: 'aun-mcp-gateway' })!;
		expect(options.required!('aun-mcp-gateway')).toBe(false);
		expect(isGatewayClient({ AGENT_MCP_CLIENT_ID: 'aun-mcp-gateway' }, 'aun-mcp-gateway')).toBe(true);
		expect(isGatewayClient({ AGENT_MCP_CLIENT_ID: 'aun-mcp-gateway' }, 'aun-cli')).toBe(false);
		expect(isGatewayClient({}, undefined)).toBe(false);
	});
});

describe('metadata documents (CIMD)', () => {
	it('accepts a valid public client document', () => {
		const result = validateMetadataDocument(CLIENT, doc({ logo_uri: 'https://agent.example.com/logo.png' }));
		expect(result).toEqual({
			ok: true,
			client: {
				clientId: CLIENT,
				name: 'Example Agent',
				domain: 'agent.example.com',
				redirectUris: ['https://agent.example.com/callback', 'http://127.0.0.1/callback'],
				logoUri: 'https://agent.example.com/logo.png',
			},
		});
	});

	it.each([
		['another client_id', doc({ client_id: 'https://evil.example.com/c.json' }), 'client_id_mismatch'],
		['no redirect_uris', doc({ redirect_uris: [] }), 'invalid_redirect_uris'],
		['plain http redirect', doc({ redirect_uris: ['http://agent.example.com/cb'] }), 'invalid_redirect_uris'],
		['javascript redirect', doc({ redirect_uris: ['javascript:alert(1)'] }), 'invalid_redirect_uris'],
		['redirect with fragment', doc({ redirect_uris: ['https://agent.example.com/cb#x'] }), 'invalid_redirect_uris'],
		['a secret', doc({ token_endpoint_auth_method: 'client_secret_basic' }), 'not_public'],
		['a jwks', doc({ jwks: { keys: [] } }), 'not_public'],
		['client_credentials', doc({ grant_types: ['client_credentials'] }), 'invalid_grants'],
		['implicit', doc({ response_types: ['token'] }), 'invalid_grants'],
		['a long name', doc({ client_name: 'x'.repeat(101) }), 'invalid_name'],
		['a bidi override in the name', doc({ client_name: 'Good‮ppA' }), 'invalid_name'],
		['an array', [], 'not_json'],
	])('refuses %s', (_label, body, reason) => {
		expect(validateMetadataDocument(CLIENT, body)).toEqual({ ok: false, reason });
	});

	it('names the client after its domain when the document has no client_name', () => {
		const result = validateMetadataDocument(CLIENT, doc({ client_name: undefined }));
		expect(result.ok && result.client.name).toBe('agent.example.com');
	});

	it('knows private and special addresses', () => {
		for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) {
			expect(isPrivateAddress(ip), ip).toBe(true);
		}
		for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
		expect(isIpLiteral('10.0.0.1')).toBe(true);
		expect(isIpLiteral('[::1]')).toBe(true);
		expect(isIpLiteral('agent.example.com')).toBe(false);
	});

	it('fetches without following redirects and validates the document', async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const result = await fetchMetadataClient(CLIENT, {
			resolve: publicDns,
			fetch: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				return jsonResponse(doc());
			}) as typeof fetch,
		});
		expect(result.ok).toBe(true);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.init?.redirect).toBe('manual');
	});

	it('refuses hosts that resolve to private addresses, IP literals and ports', async () => {
		const fetchNever = (async () => {
			throw new Error('must not fetch');
		}) as unknown as typeof fetch;
		expect(await fetchMetadataClient(CLIENT, { resolve: async () => ['10.1.2.3'], fetch: fetchNever })).toEqual({ ok: false, reason: 'blocked_address' });
		expect(await fetchMetadataClient(CLIENT, { resolve: async () => ['93.184.216.34', '127.0.0.1'], fetch: fetchNever })).toEqual({ ok: false, reason: 'blocked_address' });
		expect(await fetchMetadataClient('https://10.0.0.1/c.json', { resolve: publicDns, fetch: fetchNever })).toEqual({ ok: false, reason: 'blocked_address' });
		expect(await fetchMetadataClient('https://agent.example.com:8443/c.json', { resolve: publicDns, fetch: fetchNever })).toEqual({ ok: false, reason: 'blocked_address' });
		expect(await fetchMetadataClient('https://agent.example.com/', { resolve: publicDns, fetch: fetchNever })).toEqual({ ok: false, reason: 'invalid_client_id' });
	});

	it('refuses redirects, large and non-JSON documents', async () => {
		const respond = (res: Response) => ({ resolve: publicDns, fetch: (async () => res) as unknown as typeof fetch });
		expect(await fetchMetadataClient(CLIENT, respond(new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } })))).toEqual({ ok: false, reason: 'unreachable' });
		expect(await fetchMetadataClient(CLIENT, respond(new Response('x'.repeat(40_000))))).toEqual({ ok: false, reason: 'too_large' });
		expect(await fetchMetadataClient(CLIENT, respond(new Response('<html>')))).toEqual({ ok: false, reason: 'not_json' });
	});

	it('caches results and checks a cached client against its id', async () => {
		const cache = memoryKv() as unknown as MetadataCache;
		let fetches = 0;
		const deps = {
			cache,
			resolve: publicDns,
			fetch: (async () => {
				fetches++;
				return jsonResponse(doc());
			}) as unknown as typeof fetch,
		};
		expect((await resolveMetadataClient(CLIENT, deps)).ok).toBe(true);
		expect((await resolveMetadataClient(CLIENT, deps)).ok).toBe(true);
		expect(fetches).toBe(1);
	});
});

describe('denylist', () => {
	it('lists a host and its parent domains', () => {
		expect(domainsOf('a.b.example.com')).toEqual(['a.b.example.com', 'b.example.com', 'example.com']);
		expect(clientDomain(CLIENT)).toBe('agent.example.com');
		expect(clientDomain('claude', 'https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai');
		expect(clientDomain('aun-cli', 'http://127.0.0.1/cb')).toBeUndefined();
	});

	it('blocks a client by id or by any of its domains', async () => {
		expect(await isClientDenied(memoryKv(), CLIENT)).toBe(false);
		expect(await isClientDenied(memoryKv({ [denyClientKey(CLIENT)]: { by: 'admin' } }), CLIENT)).toBe(true);
		expect(await isClientDenied(memoryKv({ [denyDomainKey('example.com')]: { by: 'admin' } }), CLIENT)).toBe(true);
		expect(await isClientDenied(memoryKv({ [denyDomainKey('other.com')]: { by: 'admin' } }), CLIENT)).toBe(false);
	});

	it('throws when the list cannot be read', async () => {
		await expect(isClientDenied({ get: async () => { throw new Error('kv down'); } }, CLIENT)).rejects.toThrow();
	});
});

describe('metadata client registry', () => {
	const client = { clientId: CLIENT, name: 'Example Agent', domain: 'agent.example.com', redirectUris: ['https://agent.example.com/callback'] };

	it('reads the metadata client as a public code client and leaves other clients to D1', async () => {
		const db = withMetadataClient(env.AUTH_DB, client);
		const row = await db.prepare('SELECT * FROM oauth_clients WHERE id = ?').bind(CLIENT).first<Record<string, unknown>>();
		expect(row).toEqual(metadataClientRow(client));
		expect(row!.client_secret_hash).toBeNull();
		expect(JSON.parse(row!.redirect_uris as string)).toEqual(client.redirectUris);
		const other = await db.prepare('SELECT * FROM oauth_clients WHERE id = ?').bind('nobody-registered').first();
		expect(other).toBeNull();
	});
});

describe('consent store and form token', () => {
	beforeAll(async () => {
		for (const statement of sqlStatements(consentsSql)) await env.AUTH_DB.prepare(statement).run();
	});
	beforeEach(async () => {
		await env.AUTH_DB.prepare('DELETE FROM alummahnow_agent_consents').run();
	});

	it('covers the same or fewer scopes for the same client and resource', async () => {
		await storeConsent(env.AUTH_DB, { userId: 'u1', clientId: CLIENT, clientName: 'Example', resource: MCP, scope: 'videos:read channels:read' });
		expect(await storedConsentCovers(env.AUTH_DB, 'u1', CLIENT, MCP, 'videos:read')).toBe(true);
		expect(await storedConsentCovers(env.AUTH_DB, 'u1', CLIENT, MCP, 'videos:read videos:write')).toBe(false);
		expect(await storedConsentCovers(env.AUTH_DB, 'u1', CLIENT, VIDEOS, 'videos:read')).toBe(false);
		expect(await storedConsentCovers(env.AUTH_DB, 'u2', CLIENT, MCP, 'videos:read')).toBe(false);
		// A later grant adds to the stored scopes
		await storeConsent(env.AUTH_DB, { userId: 'u1', clientId: CLIENT, clientName: 'Example', resource: MCP, scope: 'videos:write' });
		expect(await storedConsentCovers(env.AUTH_DB, 'u1', CLIENT, MCP, 'videos:read videos:write')).toBe(true);
	});

	it('signs form tokens that expire and cannot be altered', async () => {
		const e = { AUTH_DB: env.AUTH_DB, SESSION_SECRET: SECRET };
		const body = { u: 'u1', c: CLIENT, n: 'Example', r: MCP, s: 'videos:read', q: 'client_id=x', d: 'https://agent.example.com/callback', st: 's', x: Date.now() + 60_000 };
		const token = await signConsentToken(e, body);
		expect(await verifyConsentToken(e, token)).toEqual(body);
		expect(await verifyConsentToken(e, token, body.x + 1)).toBeNull();
		const [payload, mac] = token.split('.');
		const forged = `${btoa(JSON.stringify({ ...body, u: 'u2' })).replace(/=+$/, '')}.${mac}`;
		expect(forged).not.toBe(`${payload}.${mac}`);
		expect(await verifyConsentToken(e, forged)).toBeNull();
		expect(await verifyConsentToken({ ...e, SESSION_SECRET: 'cd'.repeat(32) }, token)).toBeNull();
	});

	it('resumes /authorize without prompt=consent', () => {
		const q = new URLSearchParams(
			resumeQuery({ client_id: CLIENT, redirect_uri: 'https://agent.example.com/callback', response_type: 'code', state: 's1', scope: 'videos:read', resource: MCP, pkce: { challenge: 'c', method: 'S256' } }, 'ar'),
		);
		expect(Object.fromEntries(q)).toEqual({
			client_id: CLIENT,
			redirect_uri: 'https://agent.example.com/callback',
			response_type: 'code',
			state: 's1',
			scope: 'videos:read',
			resource: MCP,
			code_challenge: 'c',
			code_challenge_method: 'S256',
			lang: 'ar',
		});
	});

	it('shows the consent page to agents without a stored consent, and skips first-party apps', async () => {
		const hook = consentHook({
			env: { AUTH_DB: env.AUTH_DB, SESSION_SECRET: SECRET },
			lang: () => 'en',
			describeClient: async () => ({ name: 'Example <Agent>', domain: 'agent.example.com', registered: false }),
		});
		const authorization = { client_id: CLIENT, redirect_uri: 'http://127.0.0.1:5555/cb', response_type: 'code', state: 's', scope: 'videos:read', resource: MCP };
		const input = { clientID: CLIENT, redirectURI: authorization.redirect_uri, scope: 'videos:read', resource: MCP, properties: { id: 'u1', email: 'u1@example.com' }, authorization };
		const page = await hook(input, new Request(`${ISSUER}/authorize`));
		expect(page?.status).toBe(200);
		expect(page?.headers.get('x-frame-options')).toBe('DENY');
		const text = await page!.text();
		expect(text).toContain('Example &lt;Agent&gt;');
		expect(text).toContain('data-warning="unknown-client"');
		expect(text).toContain('data-warning="loopback"');
		expect(text).toContain('data-scope="videos:read"');

		await storeConsent(env.AUTH_DB, { userId: 'u1', clientId: CLIENT, clientName: 'Example', resource: MCP, scope: 'videos:read' });
		expect(await hook(input, new Request(`${ISSUER}/authorize`))).toBeUndefined();
		// prompt=consent asks again
		expect((await hook({ ...input, authorization: { ...authorization, prompt: 'consent' } }, new Request(`${ISSUER}/authorize`)))?.status).toBe(200);
		// A first-party app without a resource: no consent page
		expect(await hook({ ...input, clientID: 'web', resource: undefined }, new Request(`${ISSUER}/authorize`))).toBeUndefined();
		// An agent without a resource never gets a code
		expect((await hook({ ...input, resource: undefined }, new Request(`${ISSUER}/authorize`)))?.status).toBe(403);

		// The gateway's /connect check: who is signed in, no consent page; never with a resource
		const gatewayHook = consentHook({
			env: { AUTH_DB: env.AUTH_DB, SESSION_SECRET: SECRET, AGENT_MCP_CLIENT_ID: 'aun-mcp-gateway' },
			lang: () => 'en',
			describeClient: async () => ({ name: 'Agent connector', registered: true }),
		});
		const gateway = { ...input, clientID: 'aun-mcp-gateway', redirectURI: 'https://mcp.qa.alummahnow.net/connect/callback', scope: 'openid', resource: undefined };
		expect(await gatewayHook(gateway, new Request(`${ISSUER}/authorize`))).toBeUndefined();
		expect((await gatewayHook({ ...gateway, resource: MCP }, new Request(`${ISSUER}/authorize`)))?.status).toBe(403);
	});

	it('answers an unusable Allow or Cancel with a page in the form’s language, never a code', async () => {
		const e = { AUTH_DB: env.AUTH_DB, SESSION_SECRET: SECRET };
		const post = (fields: Record<string, string>) => new Request(`${ISSUER}/agents/consent`, { method: 'POST', body: new URLSearchParams(fields) });
		const theme = openauthThemeFor(compileBuiltin(BUILTIN_DEFAULT_THEME, ISSUER)!);
		const expired = await handleConsentPost(post({ consent: 'not-a-token', decision: 'allow', lang: 'ar' }), e, ISSUER, { theme });
		expect(expired.status).toBe(400);
		expect(expired.headers.get('content-type')).toContain('text/html');
		expect(expired.headers.get('location')).toBeNull();
		const arabic = await expired.text();
		expect(arabic).toContain('انتهت صلاحية هذا الطلب');
		expect(arabic).toMatch(/<html[^>]*lang="ar"/);
		// The site's theme, never openauth's own brand
		expect(arabic).not.toContain('OpenAuth');
		// A valid form token, but this browser isn't signed in as its person
		const token = await signConsentToken(e, { u: 'u1', c: CLIENT, n: 'Example', r: MCP, s: 'videos:read', q: 'client_id=x', d: 'https://agent.example.com/callback', st: 's', x: Date.now() + 60_000 });
		const signedOut = await handleConsentPost(post({ consent: token, decision: 'allow' }), e, ISSUER);
		expect(signedOut.status).toBe(403);
		expect(await signedOut.text()).toContain('This request has expired.');
		expect(await storedConsentCovers(env.AUTH_DB, 'u1', CLIENT, MCP, 'videos:read')).toBe(false);
	});
});

describe('token exchange revocation check', () => {
	const now = Math.floor(Date.now() / 1000);
	const subject = { sub: 'user:abc', iat: now - 60, auth_time: now - 120, sid: 'sid1', client_id: CLIENT, properties: { id: 'u1' } };
	const entry = (before: number) => ({ v: 1, before, reason: 'test', updatedAt: Date.now() });

	it('passes a live sign-in', async () => {
		expect(await exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv() as never }, subject)).toBe(false);
	});

	it.each([
		['the account', revocationKey('u1')],
		['the browser sign-in', sessionScopeKey('sid1')],
		['the app', clientScopeKey('u1', CLIENT)],
	])('refuses when %s was signed out after the sign-in', async (_label, key) => {
		expect(await exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv({ [key]: entry(now) }) as never }, subject)).toBe(true);
		// A revocation before this sign-in doesn't touch it
		expect(await exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv({ [key]: entry(now - 600) }) as never }, subject)).toBe(false);
	});

	it('refuses blocked apps, subjects without a user id, and fails closed without KV', async () => {
		expect(await exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv({ [denyDomainKey('example.com')]: {} }) as never }, subject)).toBe(true);
		expect(await exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv() as never }, { ...subject, properties: {} })).toBe(true);
		await expect(exchangeSubjectRevoked({ AUTH_DB: env.AUTH_DB }, subject)).rejects.toThrow();
	});
});

describe('issuer options and request gate', () => {
	const on = { AGENT_ACCESS: 'on', OPENAUTH_ISSUER: ISSUER, AGENT_MCP_CLIENT_ID: 'aun-mcp', AUTH_DB: undefined as unknown as D1Database, SESSION_SECRET: SECRET };

	it('adds nothing while agent access is off', async () => {
		expect(agentIssuerOptions({ OPENAUTH_ISSUER: ISSUER, AUTH_DB: env.AUTH_DB }, { lang: () => 'en' })).toEqual({});
		const request = new Request(`${ISSUER}/authorize?client_id=${encodeURIComponent(CLIENT)}`);
		const result = await prepareAgentRequest({ OPENAUTH_ISSUER: ISSUER, AUTH_DB: env.AUTH_DB }, request, new URL(request.url), '/authorize', env.AUTH_DB);
		expect(result).toEqual({ ok: true, db: env.AUTH_DB });
	});

	it('allows the exchange only for the gateway, from the MCP audience to the videos API', () => {
		const options = agentIssuerOptions({ ...on, AUTH_DB: env.AUTH_DB }, { lang: () => 'en' }) as { tokenExchange: { policy(i: object): boolean; actor(i: object): object } };
		const policy = options.tokenExchange.policy;
		expect(policy({ clientID: 'aun-mcp', subjectAudience: MCP, resource: VIDEOS })).toBe(true);
		expect(policy({ clientID: 'other', subjectAudience: MCP, resource: VIDEOS })).toBe(false);
		expect(policy({ clientID: 'aun-mcp', subjectAudience: VIDEOS, resource: VIDEOS })).toBe(false);
		expect(policy({ clientID: 'aun-mcp', subjectAudience: MCP, resource: MCP })).toBe(false);
		expect(options.tokenExchange.actor({ clientID: 'aun-mcp' })).toEqual({ sub: MCP, client_id: 'aun-mcp' });
	});

	it('has no token exchange without a gateway client', () => {
		const options = agentIssuerOptions({ ...on, AGENT_MCP_CLIENT_ID: undefined, AUTH_DB: env.AUTH_DB }, { lang: () => 'en' });
		expect('tokenExchange' in options).toBe(false);
		expect('resources' in options).toBe(true);
	});

	it('refuses blocked agents at /authorize and /token, and fails closed', async () => {
		const blocked = { ...on, AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv({ [denyClientKey(CLIENT)]: {} }) as never };
		const authorize = new Request(`${ISSUER}/authorize?client_id=${encodeURIComponent(CLIENT)}&redirect_uri=x`);
		const a = await prepareAgentRequest(blocked, authorize, new URL(authorize.url), '/authorize', env.AUTH_DB);
		expect(a.ok).toBe(false);
		expect(!a.ok && a.response.status).toBe(403);
		const token = new Request(`${ISSUER}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: CLIENT, refresh_token: 'r' }) });
		const t = await prepareAgentRequest(blocked, token, new URL(token.url), '/token', env.AUTH_DB);
		expect(!t.ok && (await t.response.json())).toMatchObject({ error: 'invalid_client' });
		// The body is still there for the issuer
		expect((await token.formData()).get('client_id')).toBe(CLIENT);

		const broken = { ...on, AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: { get: async () => { throw new Error('down'); } } as never };
		const f = await prepareAgentRequest(broken, authorize, new URL(authorize.url), '/authorize', env.AUTH_DB);
		expect(!f.ok && f.response.status).toBe(503);
		// First-party clients never read the denylist
		const web = new Request(`${ISSUER}/authorize?client_id=web`);
		expect(await prepareAgentRequest(broken, web, new URL(web.url), '/authorize', env.AUTH_DB)).toEqual({ ok: true, db: env.AUTH_DB });
	});

	it('refuses the gateway client by Basic auth when it is blocked', async () => {
		const blocked = { ...on, AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv({ [denyClientKey('aun-mcp')]: {} }) as never };
		const token = new Request(`${ISSUER}/token`, {
			method: 'POST',
			headers: { Authorization: `Basic ${btoa('aun-mcp:secret')}` },
			body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange' }),
		});
		const t = await prepareAgentRequest(blocked, token, new URL(token.url), '/token', env.AUTH_DB);
		expect(t.ok).toBe(false);
	});

	it('refuses a blocked aun at /device_authorization (AlUmmahNowAuth#583), and only there on POST', async () => {
		const cli = { ...on, AGENT_CLIENT_IDS: 'aun-cli', AUTH_DB: env.AUTH_DB };
		const device = () =>
			new Request(`${ISSUER}/device_authorization`, { method: 'POST', body: new URLSearchParams({ client_id: 'aun-cli', resource: VIDEOS }) });
		const blocked = { ...cli, TOKEN_REVOCATIONS: memoryKv({ [denyClientKey('aun-cli')]: {} }) as never };
		const request = device();
		const d = await prepareAgentRequest(blocked, request, new URL(request.url), '/device_authorization', env.AUTH_DB);
		expect(!d.ok && d.response.status).toBe(400);
		expect(!d.ok && (await d.response.json())).toMatchObject({ error: 'invalid_client' });
		// The body is still there for the issuer
		expect((await request.formData()).get('client_id')).toBe('aun-cli');
		// Not blocked: through to the issuer
		const open = device();
		expect(await prepareAgentRequest({ ...cli, TOKEN_REVOCATIONS: memoryKv() as never }, open, new URL(open.url), '/device_authorization', env.AUTH_DB)).toEqual({ ok: true, db: env.AUTH_DB });
		// The denylist down: fail closed
		const broken = { ...cli, TOKEN_REVOCATIONS: { get: async () => { throw new Error('down'); } } as never };
		const down = device();
		const f = await prepareAgentRequest(broken, down, new URL(down.url), '/device_authorization', env.AUTH_DB);
		expect(!f.ok && f.response.status).toBe(503);
		// A GET is not the device endpoint (the issuer answers it)
		const get = new Request(`${ISSUER}/device_authorization?client_id=aun-cli`);
		expect(await prepareAgentRequest(broken, get, new URL(get.url), '/device_authorization', env.AUTH_DB)).toEqual({ ok: true, db: env.AUTH_DB });
	});

	it('explains an unusable metadata document', async () => {
		const e = { ...on, AUTH_DB: env.AUTH_DB, TOKEN_REVOCATIONS: memoryKv() as never };
		const request = new Request(`${ISSUER}/authorize?client_id=${encodeURIComponent('https://10.0.0.1/c.json')}`);
		const result = await prepareAgentRequest(e, request, new URL(request.url), '/authorize', env.AUTH_DB);
		expect(!result.ok && (await result.response.json())).toMatchObject({ error: 'invalid_request' });
	});
});
