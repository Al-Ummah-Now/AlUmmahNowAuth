/** Tenants (packages/tenancy): who owns a host, what a tenant may read, and whose a token is. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	activeTenants, assertOwnToken, currentTenantId, DEFAULT_TENANT_ID, getTenant, isOwnAccessToken, isOwnToken, listTenants, perTenant, registerTestTenant, runInTenant,
	splitBatch, tenantEnv, tenantForHost, tenantForRequest, tenantProblem, tokenTenant, unwrapMessage, wrapMessage,
} from '../../packages/tenancy/src/index.ts';
import { TEST_TENANT } from '../../packages/tenancy/src/testing.ts';
import { ACTIVE_BRAND } from '../../packages/ui/src/brand/active.ts';
import { BRAND, perBrand } from '../../packages/ui/src/brand/index.ts';

let remove = () => {};
const withSecond = () => (remove = registerTestTenant(TEST_TENANT));
afterEach(() => {
	remove();
	remove = () => {};
});

describe('the registry', () => {
	it('ships with the default tenant only', () => {
		expect(listTenants().map((t) => t.id)).toEqual([DEFAULT_TENANT_ID]);
		expect(tenantProblem(getTenant('default'), [])).toBeNull();
	});

	it('refuses a tenant that takes another one\'s ID, suffix or host', () => {
		withSecond();
		const other = { ...TEST_TENANT, id: 'third', bindingSuffix: 'THIRD', zones: ['third.test'], brand: { ...TEST_TENANT.brand, hosts: { ...TEST_TENANT.brand.hosts, auth: { issuer: { production: 'https://auth.third.test' }, profile: { production: 'https://me.third.test' }, admin: { production: 'https://admin.third.test' } } } } };
		expect(tenantProblem(other)).toBeNull();
		expect(tenantProblem({ ...other, id: 'testbrand' })).toContain('twice');
		expect(tenantProblem({ ...other, bindingSuffix: 'TESTBRAND' })).toContain('suffix');
		expect(tenantProblem({ ...other, bindingSuffix: 'A__B' })).toContain('__');
		expect(tenantProblem({ ...other, zones: ['sub.testbrand.test'] })).toContain('both claim');
		expect(tenantProblem({ ...other, zones: [ACTIVE_BRAND.hosts.zone] })).toContain('both claim');
		expect(() => getTenant('nobody')).toThrow('Unknown tenant');
	});
});

describe('hosts', () => {
	it('each host has one tenant, and an unknown one has none', () => {
		withSecond();
		expect(tenantForHost(new URL(ACTIVE_BRAND.hosts.auth.issuer.production).host)?.id).toBe('default');
		expect(tenantForHost('AUTH.testbrand.test.:443')?.id).toBe('testbrand');
		expect(tenantForHost('localhost:3301')?.id).toBe('default');
		for (const host of ['testbrand.test.evil.com', 'nottestbrand.test', 'example.com', '', null]) expect(tenantForHost(host), String(host)).toBeNull();
	});

	it('nothing in the request but its host chooses the tenant', () => {
		withSecond();
		const own = new URL(ACTIVE_BRAND.hosts.auth.issuer.production).origin;
		const ask = (url: string, headers: Record<string, string> = {}) => tenantForRequest(new Request(url, { headers }), own)?.id;
		expect(ask(`${own}/tenant/testbrand/authorize?tenant=testbrand`, { 'X-Tenant-ID': 'testbrand', 'X-Forwarded-Host': 'auth.testbrand.test' })).toBe('default');
		expect(ask('https://auth.testbrand.test/authorize?tenant=default', { 'X-Tenant-ID': 'default' })).toBe('testbrand');
		expect(ask('https://auth.example.com/')).toBeUndefined();
	});
});

describe('the tenant of the work in progress', () => {
	it('is the default one outside of any, and never leaks between two running at once', async () => {
		const second = TEST_TENANT;
		expect(currentTenantId()).toBe('default');
		const wait = () => new Promise((r) => setTimeout(r, 1));
		const [a, b] = await Promise.all([
			runInTenant(second, async () => (await wait(), `${currentTenantId()} ${BRAND.name.en}`)),
			runInTenant(getTenant('default'), async () => (await wait(), `${currentTenantId()} ${BRAND.name.en}`)),
		]);
		expect(a).toBe('testbrand Test Brand');
		expect(b).toBe(`default ${ACTIVE_BRAND.name.en}`);
	});

	it('kept state and copy are one per tenant', () => {
		const counter = perTenant(() => ({ n: 0 }));
		const copy = perBrand(() => ({ hello: `Hello from ${BRAND.name.en}` }));
		counter().n = 5;
		expect(runInTenant(TEST_TENANT, () => counter().n)).toBe(0);
		expect(runInTenant(TEST_TENANT, () => copy.hello)).toBe('Hello from Test Brand');
		expect(copy.hello).toBe(`Hello from ${ACTIVE_BRAND.name.en}`);
	});
});

describe('tokens', () => {
	it('a token says its tenant in either place, an old one says none, and two answers are nobody\'s', () => {
		expect(tokenTenant({})).toBe('default');
		expect(tokenTenant({ properties: { id: 'u1' } } as object)).toBe('default');
		expect(tokenTenant({ tenant_id: 'testbrand' })).toBe('testbrand');
		expect(tokenTenant({ properties: { tenantId: 'testbrand' } })).toBe('testbrand');
		expect(tokenTenant({ tenant_id: 'default', properties: { tenantId: 'testbrand' } })).toBeNull();
		expect(tokenTenant({ tenant_id: 7 })).toBeNull();
	});

	it('is refused anywhere but at its own tenant', () => {
		const second = { tenant_id: 'testbrand', properties: { tenantId: 'testbrand' } };
		expect(isOwnToken({})).toBe(true);
		expect(isOwnToken(second)).toBe(false);
		expect(() => assertOwnToken(second)).toThrow('not issued for this site');
		runInTenant(TEST_TENANT, () => {
			expect(isOwnToken(second)).toBe(true);
			// An old token is the default tenant's, never the second one's
			expect(isOwnToken({})).toBe(false);
		});
		const jwt = `h.${btoa(JSON.stringify(second)).replace(/=+$/, '')}.s`;
		expect(isOwnAccessToken(jwt)).toBe(false);
		expect(runInTenant(TEST_TENANT, () => isOwnAccessToken(jwt))).toBe(true);
		expect(isOwnAccessToken('not-a-token')).toBe(false);
	});
});

describe('bindings', () => {
	const kv = () => {
		const data = new Map<string, string>();
		return {
			data,
			get: vi.fn(async (k: string | string[]) => (Array.isArray(k) ? new Map(k.map((x) => [x, data.get(x) ?? null])) : (data.get(k) ?? null))),
			getWithMetadata: vi.fn(async (k: string) => ({ value: data.get(k) ?? null, metadata: null })),
			put: vi.fn(async (k: string, v: string) => void data.set(k, v)),
			delete: vi.fn(async (k: string) => void data.delete(k)),
			list: vi.fn(async ({ prefix = '' }: { prefix?: string }) => ({ keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true })),
		};
	};
	const make = (extra: object = {}) =>
		({ ENVIRONMENT: 'qa', AUTH_DB: 'default-db', AUTH_DB__TESTBRAND: 'second-db', SESSION_SECRET: 'default-secret', RESEND_API_KEY: 'default-mail', OPENAUTH_ISSUER: ACTIVE_BRAND.hosts.auth.issuer.qa, APP_URL: 'https://default.example', ...extra }) as Record<string, unknown>;

	it('the default tenant reads the bindings as they are', () => {
		const env = make();
		expect(tenantEnv(env, getTenant('default'))).toBe(env);
	});

	it('another tenant reads its own, throws for one it lacks, and never sees the default one\'s', () => {
		const view = tenantEnv(make(), TEST_TENANT);
		expect(view.AUTH_DB).toBe('second-db');
		expect(() => view.SESSION_SECRET).toThrow('has no SESSION_SECRET__TESTBRAND');
		expect(view.RESEND_API_KEY).toBeUndefined();
		expect(view.OPENAUTH_ISSUER).toBe('https://auth.qa.testbrand.test');
		expect(view.AUTH_DB__TESTBRAND).toBeUndefined();
		expect(Object.keys(view)).not.toContain('AUTH_DB__TESTBRAND');
		expect(() => tenantEnv(make({ NEW_THING: 1 }), TEST_TENANT).NEW_THING).toThrow('no tenant rule');
		expect(() => ((view as { AUTH_DB: unknown }).AUTH_DB = 'x')).toThrow();
		expect(tenantEnv(make(), TEST_TENANT, 'profile').APP_URL).toBe('https://account.qa.testbrand.test');
		expect(tenantEnv(make(), TEST_TENANT, 'admin').APP_URL).toBe('https://accounts-admin.qa.testbrand.test');
	});

	it('shared storage: the tenant is in every key, and it reads and lists only its own', async () => {
		const store = kv();
		store.data.set('a', 'default value');
		const own = tenantEnv(make({ AUTH_STORAGE: store }), TEST_TENANT).AUTH_STORAGE as ReturnType<typeof kv>;
		expect(await own.get('a')).toBeNull();
		await own.put('a', 'second value');
		expect(store.data.get('t:testbrand:a')).toBe('second value');
		expect(store.data.get('a')).toBe('default value');
		expect([...((await own.get(['a', 'b'])) as Map<string, string | null>)]).toEqual([['a', 'second value'], ['b', null]]);
		expect((await own.list({})).keys.map((k) => k.name)).toEqual(['a']);
		await own.delete('a');
		expect(store.data.get('a')).toBe('default value');
	});

	it('shared limiters count each tenant on its own', async () => {
		const limit = vi.fn(async () => ({ success: true }));
		await (tenantEnv(make({ TOKEN_LIMITER: { limit } }), TEST_TENANT).TOKEN_LIMITER as RateLimit).limit({ key: 'ip:1' });
		expect(limit).toHaveBeenCalledWith({ key: 't:testbrand:ip:1' });
	});
});

describe('queues', () => {
	it('a message names its tenant; one without a name is the default tenant\'s', async () => {
		expect(wrapMessage('default', { a: 1 })).toEqual({ a: 1 });
		expect(unwrapMessage({ a: 1 })).toEqual({ tenant: 'default', body: { a: 1 } });
		const send = vi.fn(async () => {});
		await (tenantEnv({ AUDIT_QUEUE: { send } } as Record<string, unknown>, TEST_TENANT).AUDIT_QUEUE as unknown as Queue).send({ a: 1 });
		const [[sent]] = send.mock.calls as unknown as [[unknown]];
		expect(unwrapMessage(sent)).toEqual({ tenant: 'testbrand', body: { a: 1 } });
	});

	it('a mixed batch is split, and each message is still acknowledged on its own', () => {
		const message = (body: unknown) => ({ id: 'm', timestamp: new Date(), attempts: 1, body, ack: vi.fn(), retry: vi.fn() });
		const [old, second] = [message({ n: 1 }), message(wrapMessage('testbrand', { n: 2 }))];
		const parts = splitBatch({ queue: 'q', messages: [old, second], ackAll() {}, retryAll() {} } as never);
		expect(parts.map((p) => [p.tenant, p.batch.messages.map((m) => m.body)])).toEqual([['default', [{ n: 1 }]], ['testbrand', [{ n: 2 }]]]);
		parts[1]!.batch.retryAll();
		expect(second.retry).toHaveBeenCalledOnce();
		expect(old.retry).not.toHaveBeenCalled();
	});

	it('scheduled work runs for active tenants only', () => {
		remove = registerTestTenant({ ...TEST_TENANT, status: 'paused' });
		expect(activeTenants().map((t) => t.id)).toEqual(['default']);
	});
});
