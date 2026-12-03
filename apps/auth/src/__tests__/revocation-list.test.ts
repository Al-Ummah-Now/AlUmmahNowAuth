/**
 * #437: the token revocation list, the refresh-token gate in front of the
 * issuer, POST /token/revoke and POST /account/sign-out-all.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { generateKeyPair, exportSPKI, SignJWT } from 'jose';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { Hono } from 'hono';
import worker from '../index';
import { setupDatabase } from '../test-setup';
import { clearJWKSCache, SIGNING_KEY_KV_KEY } from '../utils/jwks-cache';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { authStorage } from '../storage/auth-storage';
import { loadRefreshToken } from '@al-ummah-now/openauth/refresh-token';
import { sessionTokenId } from '@al-ummah-now/openauth/session/token-id';
import {
	MaintenanceFreezeError,
	REVOCATION_TTL_SECONDS,
	clientScopeKey,
	installScopeKey,
	isRevoked,
	readRefreshRevocations,
	readRevocation,
	readRevocationForRefresh,
	revocationKey,
	revokeScope,
	mirroredToResourceServers,
	sessionScopeKey,
	revokeUser,
	type RevocationEntry,
} from '../revocation/revocation-list';
import { DEFAULT_REFRESH_TOKEN_TTL, MAX_REFRESH_TOKEN_TTL, guardIssuerStorage, parseAccessTtl, parseRefreshTtl } from '../revocation/token-gate';
import { adminUserActionReason, endAllSessions, endBrowserSignIns, endOneSession, revokeOnAdminUserAction, revokeOnPasswordChange } from '../revocation/lifecycle';
import { handleDeferredRevocationMessages } from '../revocation/deferred-queue';
import { resetErrorReporter } from '../errors/report';

const ISSUER = 'http://localhost:3301';
const E = env as unknown as Env;
const KV = () => E.TOKEN_REVOCATIONS!;
const nowS = () => Math.floor(Date.now() / 1000);

/** One browser signed in to `userId` (browser_sessions + an active account_sessions row). */
async function signInBrowser(browserId: string, userId: string) {
	const ts = Date.now();
	await E.AUTH_DB.prepare(
		`INSERT OR REPLACE INTO browser_sessions (id, tenant_id, created_at, last_activity, active_user_id) VALUES (?, 'default', ?, ?, ?)`,
	)
		.bind(browserId, ts, ts, userId)
		.run();
	await E.AUTH_DB.prepare(
		`INSERT OR REPLACE INTO account_sessions (id, browser_session_id, user_id, is_active, authenticated_at, expires_at, subject_type, refresh_token, client_id) VALUES (?, ?, ?, 1, ?, ?, 'user', 'rt', 'web')`,
	)
		.bind(`as_${browserId}`, browserId, userId, ts, ts + 86_400_000)
		.run();
}
const accountSessions = async (userId: string) =>
	(await E.AUTH_DB.prepare('SELECT COUNT(*) AS n FROM account_sessions WHERE user_id = ?').bind(userId).first<{ n: number }>())!.n;
const activeUser = async (browserId: string) =>
	(await E.AUTH_DB.prepare('SELECT active_user_id AS u FROM browser_sessions WHERE id = ?').bind(browserId).first<{ u: string | null }>())?.u ?? null;

/** In-memory KV that records put options. */
function memoryKv() {
	const data = new Map<string, string>();
	const puts: Array<{ key: string; ttl?: number }> = [];
	return {
		data,
		puts,
		kv: {
			async get(key: string, type?: string) {
				const v = data.get(key);
				return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
			},
			async put(key: string, value: string, opts?: { expirationTtl?: number }) {
				data.set(key, value);
				puts.push({ key, ttl: opts?.expirationTtl });
			},
		} as unknown as KVNamespace,
	};
}

describe('revocation list', () => {
	it('revokeUser covers this second, keeps the later of two revocations and outlives refresh tokens', async () => {
		const { kv, puts } = memoryKv();
		const t = Date.UTC(2026, 10, 8, 12, 0, 0);
		const first = await revokeUser({ kv }, 'usr_a', 'sign_out_all', t);
		expect(first!.before).toBe(t / 1000 + 1);
		expect(puts[0]).toEqual({ key: 'u:usr_a', ttl: REVOCATION_TTL_SECONDS });
		expect(REVOCATION_TTL_SECONDS).toBeGreaterThan(365 * 86400);
		// A clock behind the first write never moves `before` back
		const second = await revokeUser({ kv }, 'usr_a', 'password_changed', t - 60_000);
		expect(second!.before).toBe(first!.before);
		expect(second!.reason).toBe('password_changed');
	});

	it('isRevoked: sign-in time decides, iat stands in', () => {
		const entry: RevocationEntry = { v: 1, before: 1000, updatedAt: 0 };
		expect(isRevoked(null, { iat: 1 })).toBe(false);
		expect(isRevoked(entry, { authTime: 999, iat: 2000 })).toBe(true); // refreshed after, signed in before
		expect(isRevoked(entry, { authTime: 1000, iat: 1000 })).toBe(false);
		expect(isRevoked(entry, { iat: 999 })).toBe(true);
		expect(isRevoked(entry, { iat: 1001 })).toBe(false);
		expect(isRevoked(entry, {})).toBe(true);
	});

	it('does nothing without any revocation store', async () => {
		expect(await revokeUser({}, 'usr_a', 'sign_out_all')).toBeNull();
		expect(await readRevocation(undefined, 'usr_a')).toBeNull();
	});

	it('parseAccessTtl accepts whole seconds >= 60 only', () => {
		expect(parseAccessTtl('900')).toBe(900);
		expect(parseAccessTtl(900)).toBe(900);
		for (const bad of [undefined, '', 'abc', '30', '90.5', '-900']) expect(parseAccessTtl(bad)).toBeUndefined();
	});

	it('#419: parseRefreshTtl is 30 days unless REFRESH_TOKEN_TTL is whole seconds from 1 hour to 365 days', () => {
		expect(DEFAULT_REFRESH_TOKEN_TTL).toBe(2_592_000);
		expect(parseRefreshTtl(undefined)).toBe(DEFAULT_REFRESH_TOKEN_TTL);
		expect(parseRefreshTtl('604800')).toBe(604_800);
		expect(parseRefreshTtl(String(MAX_REFRESH_TOKEN_TTL))).toBe(31_536_000);
		for (const bad of ['', 'abc', '60', '1.5', '-604800', String(MAX_REFRESH_TOKEN_TTL + 1)]) {
			expect(parseRefreshTtl(bad)).toBe(DEFAULT_REFRESH_TOKEN_TTL);
		}
	});

	it('maps admin user actions to revocations (paths as the admin user app sees them, and full paths)', () => {
		expect(adminUserActionReason('POST', '/usr_x/suspend')).toEqual({ userId: 'usr_x', reason: 'admin_suspended' });
		expect(adminUserActionReason('DELETE', '/usr_x')).toEqual({ userId: 'usr_x', reason: 'admin_deleted' });
		expect(adminUserActionReason('POST', '/admin/users/usr_x/suspend')).toEqual({ userId: 'usr_x', reason: 'admin_suspended' });
		expect(adminUserActionReason('DELETE', '/admin/users/usr_x')).toEqual({ userId: 'usr_x', reason: 'admin_deleted' });
		expect(adminUserActionReason('POST', '/admin/users/usr_x/force-password-reset')).toMatchObject({ reason: 'admin_password_reset' });
		expect(adminUserActionReason('POST', '/admin/users/usr_x/unsuspend')).toBeNull();
		expect(adminUserActionReason('GET', '/admin/users/usr_x')).toBeNull();
		expect(adminUserActionReason('PATCH', '/admin/users/usr_x')).toBeNull();
	});

	it('the admin middleware revokes after a successful action under the production mount (router strips /admin/users)', async () => {
		const { kv, data } = memoryKv();
		const app = new Hono();
		app.use('*', revokeOnAdminUserAction(kv));
		app.post('/:id/suspend', (c) => c.json({ ok: true }));
		app.delete('/:id', (c) => (c.req.param('id') === 'usr_missing' ? c.json({}, 404) : c.json({ ok: true })));
		expect((await app.request('http://auth/usr_s/suspend', { method: 'POST' })).status).toBe(200);
		expect(JSON.parse(data.get('u:usr_s')!).reason).toBe('admin_suspended');
		await app.request('http://auth/usr_d', { method: 'DELETE' });
		expect(JSON.parse(data.get('u:usr_d')!).reason).toBe('admin_deleted');
		await app.request('http://auth/usr_missing', { method: 'DELETE' });
		expect(data.has('u:usr_missing')).toBe(false);
	});
});

describe('issuer storage guard', () => {
	const refreshKey = (token: string) => ['oauth:refresh', 'user:abc', token];
	const record = (authTimeS: number, access = 2_592_000) => ({
		type: 'user',
		properties: { id: 'usr_guard' },
		subject: 'user:abc',
		clientID: 'web',
		authTime: authTimeS * 1000,
		ttl: { access, refresh: 31_536_000 },
	});

	it('refuses and deletes refresh tokens of a revoked sign-in, keeps newer ones', async () => {
		const raw = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
		const { kv } = memoryKv();
		const guarded = guardIssuerStorage(raw, { revocations: kv });
		await Storage.set(raw, refreshKey('old'), record(nowS() - 3600), 3600);
		await revokeUser({ kv }, 'usr_guard', 'sign_out_all');
		await Storage.set(raw, refreshKey('new'), record(nowS() + 5), 3600);

		expect(await Storage.get(guarded, refreshKey('old'))).toBeUndefined();
		expect(await Storage.get(raw, refreshKey('old'))).toBeUndefined();
		expect(await Storage.get(guarded, refreshKey('new'))).toMatchObject({ clientID: 'web' });
	});

	it('caps the access lifetime carried by old refresh tokens and codes, leaves other keys alone', async () => {
		const raw = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
		const guarded = guardIssuerStorage(raw, { accessTtl: 900 });
		await Storage.set(raw, refreshKey('legacy'), record(nowS()), 3600);
		await Storage.set(raw, ['oauth:code', 'c1'], record(nowS()), 600);
		await Storage.set(raw, ['other', 'k'], { ttl: { access: 2_592_000 } }, 600);
		expect(((await Storage.get(guarded, refreshKey('legacy'))) as any).ttl).toEqual({ access: 900, refresh: 31_536_000 });
		expect(((await Storage.get(guarded, ['oauth:code', 'c1'])) as any).ttl.access).toBe(900);
		expect(((await Storage.get(guarded, ['other', 'k'])) as any).ttl.access).toBe(2_592_000);
		// Shorter lifetimes are never raised
		await Storage.set(raw, refreshKey('short'), record(nowS(), 300), 3600);
		expect(((await Storage.get(guarded, refreshKey('short'))) as any).ttl.access).toBe(300);
	});

	it('guards refresh tokens and codes in the D1 atomic store the same way (openauth OA-1/OA-2)', async () => {
		await E.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS openauth_atomic (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)').run();
		const raw = authStorage(E);
		const { kv } = memoryKv();
		const guarded = guardIssuerStorage(raw, { revocations: kv, accessTtl: 900 });
		const atomic = Storage.atomic(guarded);
		await Storage.atomic(raw).set(refreshKey('d1-old'), record(nowS() - 3600));
		await Storage.atomic(raw).set(['oauth:code', 'd1c'], record(nowS()));
		await revokeUser({ kv }, 'usr_guard', 'sign_out_all');
		await Storage.atomic(raw).set(refreshKey('d1-new'), record(nowS() + 5));

		// A revoked sign-in reads as missing and is deleted from D1
		expect(await atomic.get(refreshKey('d1-old'))).toBeUndefined();
		expect(await Storage.atomic(raw).get(refreshKey('d1-old'))).toBeUndefined();
		// The TTL cap applies, and a compare-and-set against the capped copy still succeeds
		const seen = await atomic.get(refreshKey('d1-new'));
		expect(seen.ttl.access).toBe(900);
		expect(await atomic.replace(refreshKey('d1-new'), seen, { ...seen, timeUsed: 1 })).toBe(true);
		expect((await atomic.get(['oauth:code', 'd1c'])).ttl.access).toBe(900);
	});

	it.each([900, 2_592_000])('uses the original D1 compare value without rereading a refresh token (TTL %i)', async (access) => {
		const raw = authStorage(E);
		const db = Storage.atomic(raw);
		const get = vi.spyOn(raw.atomic!, 'get');
		const key = refreshKey('compare-original');
		const guarded = Storage.atomic(guardIssuerStorage(raw, { accessTtl: 900 }));
		await db.set(key, record(nowS(), access));
		const seen = await guarded.get(key);
		expect(seen.ttl.access).toBe(900);
		expect(await guarded.replace(key, seen, { ...seen, timeUsed: 1 })).toBe(true);
		expect(get).toHaveBeenCalledTimes(1);

		// Another isolate can win the D1 CAS. A stale original must still lose.
		expect(await guarded.replace(key, seen, { ...seen, timeUsed: 2 })).toBe(false);
		expect(get).toHaveBeenCalledTimes(1);
		expect(await db.get(key)).toMatchObject({ timeUsed: 1 });
	});

	it('AU-4: a revocation only in D1 refuses a refresh token read from the atomic store', async () => {
		await E.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS openauth_atomic (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)').run();
		await E.AUTH_DB.prepare('DELETE FROM user_revocations').run();
		const raw = authStorage(E);
		const { kv } = memoryKv(); // a location whose KV has not seen the revocation
		const guarded = guardIssuerStorage(raw, { revocations: kv, revocationsDb: E.AUTH_DB, accessTtl: 900 });
		await Storage.atomic(raw).set(refreshKey('au4-old'), record(nowS() - 3600));
		await revokeUser({ db: E.AUTH_DB }, 'usr_guard', 'sign_out_all');
		await Storage.atomic(raw).set(refreshKey('au4-new'), record(nowS() + 5));
		expect(await Storage.atomic(guarded).get(refreshKey('au4-old'))).toBeUndefined();
		expect(await Storage.atomic(raw).get(refreshKey('au4-old'))).toBeUndefined();
		expect(await Storage.atomic(guarded).get(refreshKey('au4-new'))).toMatchObject({ clientID: 'web' });
	});

	it('#419: caps the one-year refresh lifetime of old tokens, so their next rotation lives 30 days', async () => {
		await E.AUTH_DB.prepare('CREATE TABLE IF NOT EXISTS openauth_atomic (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)').run();
		const raw = authStorage(E);
		const guarded = guardIssuerStorage(raw, { refreshTtl: DEFAULT_REFRESH_TOKEN_TTL, db: E.AUTH_DB });
		const atomic = Storage.atomic(guarded);
		const year = 31_536_000 * 1000;
		const day = 86_400_000;
		// Written (last used) 2 days ago with a one-year lifetime: kept, capped to 30 days
		await Storage.atomic(raw).set(refreshKey('ttl-recent'), record(nowS()), new Date(Date.now() - 2 * day + year));
		const seen = await atomic.get(refreshKey('ttl-recent'));
		expect(seen.ttl).toEqual({ access: 2_592_000, refresh: DEFAULT_REFRESH_TOKEN_TTL });
		// The issuer's compare-and-set against the capped copy still succeeds
		expect(await atomic.replace(refreshKey('ttl-recent'), seen, { ...seen, timeUsed: 1 })).toBe(true);
		// Unused for 31 days: refused and deleted
		await Storage.atomic(raw).set(refreshKey('ttl-idle'), record(nowS()), new Date(Date.now() - 31 * day + year));
		expect(await atomic.get(refreshKey('ttl-idle'))).toBeUndefined();
		expect(await Storage.atomic(raw).get(refreshKey('ttl-idle'))).toBeUndefined();
		// Tokens already within the lifetime are untouched
		const current = { ...record(nowS()), ttl: { access: 900, refresh: 604_800 } };
		await Storage.atomic(raw).set(refreshKey('ttl-short'), current, new Date(Date.now() + 604_800_000));
		expect((await atomic.get(refreshKey('ttl-short'))).ttl).toEqual({ access: 900, refresh: 604_800 });
	});

	it('is the plain storage when nothing is configured', () => {
		const raw = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
		expect(guardIssuerStorage(raw, {})).toBe(raw);
	});
});

describe('AU-4: the refresh path reads revocations from D1', () => {
	const refreshKey = (token: string) => ['oauth:refresh', 'user:au4', token];
	const record = (authTimeS: number) => ({
		type: 'user',
		properties: { id: 'usr_au4' },
		subject: 'user:au4',
		clientID: 'web',
		authTime: authTimeS * 1000,
		ttl: { access: 900, refresh: 31_536_000 },
	});

	beforeEach(async () => {
		await E.AUTH_DB.prepare('DELETE FROM user_revocations').run();
	});

	it("a location whose KV has not seen the revocation yet still refuses the refresh", async () => {
		const raw = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
		const here = memoryKv();
		const elsewhere = memoryKv(); // KV in another location: no entry yet (or a cached miss)
		await Storage.set(raw, refreshKey('stolen'), record(nowS() - 60), 3600);
		await revokeUser({ kv: here.kv, db: E.AUTH_DB }, 'usr_au4', 'password_changed');
		const guardedElsewhere = guardIssuerStorage(raw, { revocations: elsewhere.kv, revocationsDb: E.AUTH_DB });
		expect(await Storage.get(guardedElsewhere, refreshKey('stolen'))).toBeUndefined();
		expect(elsewhere.data.size).toBe(0);
		// The KV contract for the resource servers is still written
		expect(JSON.parse(here.data.get('u:usr_au4')!).reason).toBe('password_changed');
	});

	it('100 concurrent revocations with skewed clocks keep the latest time (one upsert, MAX)', async () => {
		const t = Date.UTC(2026, 10, 9, 12, 0, 0);
		await Promise.all(Array.from({ length: 100 }, (_, i) => revokeUser({ db: E.AUTH_DB }, 'usr_au4', 'sign_out_all', t - i * 1000)));
		const row = await E.AUTH_DB.prepare('SELECT revoked_before FROM user_revocations WHERE user_id = ?').bind('usr_au4').first<{ revoked_before: number }>();
		expect(row!.revoked_before).toBe(t / 1000 + 1);
		// A later write with an earlier clock never shortens it
		await revokeUser({ db: E.AUTH_DB }, 'usr_au4', 'sign_out_all', t - 3_600_000);
		expect((await readRevocationForRefresh({ db: E.AUTH_DB }, 'usr_au4'))!.before).toBe(t / 1000 + 1);
	});

	it('reads the newest legacy global revocation and the maximum matching scope in one D1 query', async () => {
		const { kv } = memoryKv();
		const userId = 'usr_au4';
		const t = Date.UTC(2026, 10, 9, 12, 0, 0);
		const sid = sessionScopeKey('worker-refresh-fixture');
		const client = clientScopeKey(userId, 'web');
		await revokeUser({ db: E.AUTH_DB }, userId, 'sign_out_all', t);
		await revokeUser({ kv }, userId, 'password_changed', t + 60_000);
		await revokeScope({ db: E.AUTH_DB }, sid, 'device_signed_out', t + 10_000);
		await revokeScope({ db: E.AUTH_DB }, client, 'client_signed_out', t + 20_000);

		const prepare = vi.fn((sql: string) => E.AUTH_DB.prepare(sql));
		const db = { prepare } as unknown as D1Database;
		expect(await readRefreshRevocations({ db, kv }, userId, [sid, client, client])).toMatchObject({
			global: { before: t / 1000 + 61, reason: 'password_changed' },
			scoped: t / 1000 + 21,
		});
		expect(prepare).toHaveBeenCalledTimes(1);
	});

	it('mirrors session and client revocations to KV for the resource servers, never install ones', async () => {
		const { kv, data } = memoryKv();
		const t = Date.UTC(2026, 11, 2, 12, 0, 0);
		const client = clientScopeKey('usr_agents1', 'https://agent.example.com/client.json');
		await revokeScope({ db: E.AUTH_DB, kv }, client, 'client_signed_out', t);
		await revokeScope({ db: E.AUTH_DB, kv }, sessionScopeKey('sid_agents1'), 'device_signed_out', t);
		await revokeScope({ db: E.AUTH_DB, kv }, installScopeKey('usr_agents1', 'inst_1'), 'install_signed_out', t);
		expect(JSON.parse(data.get(client)!)).toMatchObject({ v: 1, before: t / 1000 + 1, reason: 'client_signed_out' });
		expect(data.has('s:sid_agents1')).toBe(true);
		expect(data.has('i:usr_agents1:inst_1')).toBe(false);
		expect(mirroredToResourceServers('c:u:x')).toBe(true);
		expect(mirroredToResourceServers('i:u:x')).toBe(false);
	});

	it('revocations written to KV before D1 had them still count, and the later of the two wins', async () => {
		const { kv } = memoryKv();
		const t = Date.UTC(2026, 10, 9, 12, 0, 0);
		await revokeUser({ kv }, 'usr_au4', 'sign_out_all', t); // old code path: KV only
		expect((await readRevocationForRefresh({ kv, db: E.AUTH_DB }, 'usr_au4'))!.before).toBe(t / 1000 + 1);
		await revokeUser({ db: E.AUTH_DB }, 'usr_au4', 'password_changed', t + 60_000);
		expect(await readRevocationForRefresh({ kv, db: E.AUTH_DB }, 'usr_au4')).toMatchObject({ before: t / 1000 + 61, reason: 'password_changed' });
		expect(await readRevocationForRefresh({ db: E.AUTH_DB }, 'usr_nobody')).toBeNull();
	});
});

describe('revocation through the worker', () => {
	let privateKey: CryptoKey;
	let previousKey: string | null;

	async function call(path: string, init: RequestInit = {}) {
		const ctx = createExecutionContext();
		const res = await worker.fetch(
			new Request(`${ISSUER}${path}`, { ...init, headers: { host: 'localhost:3301', ...(init.headers as Record<string, string>) } }),
			E,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return res;
	}

	const userToken = (id: string, claims: Record<string, unknown> = {}) =>
		new SignJWT({ mode: 'access', type: 'user', aud: 'web', properties: { id, email: `${id}@example.com` }, jti: crypto.randomUUID(), auth_time: nowS() - 60, ...claims })
			.setProtectedHeader({ alg: 'ES256', kid: 'rev-kid' })
			.setIssuer(ISSUER)
			.setSubject('user:abc')
			.setIssuedAt()
			.setExpirationTime('15m')
			.sign(privateKey);

	const form = (fields: Record<string, string>) => ({
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields).toString(),
	});

	beforeAll(async () => {
		await setupDatabase();
		const pair = await generateKeyPair('ES256', { extractable: true });
		privateKey = pair.privateKey as CryptoKey;
		previousKey = await E.AUTH_STORAGE.get(SIGNING_KEY_KV_KEY);
		await E.AUTH_STORAGE.put(
			SIGNING_KEY_KV_KEY,
			JSON.stringify({ id: 'rev-kid', alg: 'ES256', publicKey: await exportSPKI(pair.publicKey), privateKey: '', created: Date.now() }),
		);
		clearJWKSCache();
	});

	afterAll(async () => {
		if (previousKey) await E.AUTH_STORAGE.put(SIGNING_KEY_KV_KEY, previousKey);
		else await E.AUTH_STORAGE.delete(SIGNING_KEY_KV_KEY);
		clearJWKSCache();
	});

	beforeEach(async () => {
		for (const id of ['usr_rev', 'usr_other']) await KV().delete(revocationKey(id));
	});

	it('a refresh grant of a revoked sign-in gets invalid_grant and the token is gone', async () => {
		const raw = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
		const key = ['oauth:refresh', 'user:rev1', 'tok1'];
		await Storage.set(raw, key, { type: 'user', subject: 'user:rev1', clientID: 'web', properties: { id: 'usr_rev' }, authTime: Date.now() - 3600_000, ttl: { access: 900, refresh: 3600 } }, 3600);
		await revokeUser({ kv: KV(), db: E.AUTH_DB }, 'usr_rev', 'sign_out_all');
		const res = await call('/token', form({ grant_type: 'refresh_token', refresh_token: 'user:rev1:tok1', client_id: 'web' }));
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error).toBe('invalid_grant');
		expect(await Storage.get(raw, key)).toBeUndefined();
	});

	it('POST /account/sign-out-all revokes every sign-in of the caller only', async () => {
		const t = await userToken('usr_rev');
		const res = await call('/account/sign-out-all', { method: 'POST', headers: { Authorization: `Bearer ${t}` } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.signedOut).toBe(true);
		const entry = await readRevocation(KV(), 'usr_rev');
		expect(entry).toMatchObject({ reason: 'sign_out_all', before: body.revokedBefore });
		expect(isRevoked(entry, { authTime: nowS() - 60 })).toBe(true);
		expect(await readRevocation(KV(), 'usr_other')).toBeNull();
		expect((await call('/account/sign-out-all', { method: 'POST' })).status).toBe(401);
		expect((await call('/account/sign-out-all', { method: 'GET', headers: { Authorization: `Bearer ${t}` } })).status).toBe(405);
	});

	it('POST /token/revoke accepts an access token (200) without listing it: it expires within ACCESS_TOKEN_TTL', async () => {
		const t = await userToken('usr_rev');
		expect((await call('/token/revoke', form({ token: t }))).status).toBe(200);
		expect(await readRevocation(KV(), 'usr_rev')).toBeNull();
	});

	it('POST /token/revoke deletes a refresh token, but only for the client it was issued to', async () => {
		// Refresh tokens live in D1 (openauth OA-2); one stored in KV by an older
		// version is moved to D1 when first read, and revocable the same way
		const storage = authStorage(E);
		const record = { subject: 'user:rev2', clientID: 'web', properties: { id: 'usr_rev' }, ttl: { access: 900, refresh: 3600 } };
		const d1Key = ['oauth:refresh', 'user:rev2', 'tok2'];
		const kvKey = ['oauth:refresh', 'user:rev2', 'legacy'];
		await Storage.atomic(storage).set(d1Key, record);
		await Storage.set(CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE }), kvKey, record, 3600);
		for (const [token, key] of [['user:rev2:tok2', d1Key], ['user:rev2:legacy', kvKey]] as const) {
			expect((await call('/token/revoke', form({ token, client_id: 'other' }))).status).toBe(200);
			expect(await loadRefreshToken(storage, [...key])).toBeDefined();
			expect((await call('/token/revoke', form({ token, client_id: 'web' }))).status).toBe(200);
			expect(await loadRefreshToken(storage, [...key])).toBeUndefined();
			expect(await Storage.get(storage, [...key])).toBeUndefined();
		}
		expect((await call('/token/revoke', form({ token: 'user:nope:nope' }))).status).toBe(200);
		expect((await call('/token/revoke', form({}))).status).toBe(400);
	});

	it('a password change revokes every account with that email', async () => {
		const ts = Date.now();
		await E.AUTH_DB.prepare(
			`INSERT OR REPLACE INTO users (id, tenant_id, email, name, status, created_at, updated_at) VALUES ('usr_rev', 'default', 'Rev@Example.com', 'r', 'active', ?, ?)`,
		)
			.bind(ts, ts)
			.run();
		await signInBrowser('bs_rev', 'usr_rev');
		await signInBrowser('bs_other', 'usr_keep');
		expect(await revokeOnPasswordChange(E.AUTH_DB, KV(), 'rev@example.com')).toBe(1);
		expect((await readRevocation(KV(), 'usr_rev'))!.reason).toBe('password_changed');
		// No browser can sign the account in again silently; other users keep theirs
		expect(await accountSessions('usr_rev')).toBe(0);
		expect(await activeUser('bs_rev')).toBeNull();
		expect(await accountSessions('usr_keep')).toBe(1);
		expect(await activeUser('bs_other')).toBe('usr_keep');
		expect(await revokeOnPasswordChange(E.AUTH_DB, KV(), 'nobody@example.com')).toBe(0);
	});

	it('an admin suspend, delete or forced reset also ends the browser sign-ins', async () => {
		await signInBrowser('bs_adm', 'usr_adm');
		const { kv, data } = memoryKv();
		const app = new Hono();
		app.use('*', revokeOnAdminUserAction(kv, E.AUTH_DB));
		app.post('/:id/force-password-reset', (c) => c.json({ ok: true }));
		expect((await app.request('http://auth/usr_adm/force-password-reset', { method: 'POST' })).status).toBe(200);
		expect(JSON.parse(data.get('u:usr_adm')!).reason).toBe('admin_password_reset');
		expect(await accountSessions('usr_adm')).toBe(0);
		expect(await activeUser('bs_adm')).toBeNull();
		expect(await endBrowserSignIns(undefined, 'usr_adm')).toBe(0);
	});

	it('refuses revocation writes and defers queue/scheduled work while maintenance is active', async () => {
		const { kv, data } = memoryKv();
		const frozen = { get: async () => 'on' };
		await expect(revokeUser({ kv, db: E.AUTH_DB, appConfig: frozen }, 'usr_frozen', 'sign_out_all')).rejects.toThrow(MaintenanceFreezeError);
		await expect(revokeScope({ kv, db: E.AUTH_DB, appConfig: { get: async () => 'sealed' } }, 's:sid_frozen', 'device_signed_out')).rejects.toThrow(MaintenanceFreezeError);
		expect(data.size).toBe(0);
		expect(await E.AUTH_DB.prepare('SELECT 1 FROM user_revocations WHERE user_id = ?').bind('usr_frozen').first()).toBeNull();
		expect(await E.AUTH_DB.prepare('SELECT 1 FROM scoped_revocations WHERE scope_key = ?').bind('s:sid_frozen').first()).toBeNull();

		// Queue batch is retried (not acked or executed) under maintenance so no revocation is lost.
		const retried: Array<{ delaySeconds?: number } | undefined> = [];
		let acked = 0;
		const batch = {
			queue: 'moderation-actions-qa',
			messages: [{
				id: 'msg-1',
				timestamp: new Date(),
				attempts: 1,
				body: { type: 'moderation.execute', requestId: 'req_missing', adminId: 'adm_1' },
				ack() { acked++; },
				retry(opts?: { delaySeconds?: number }) { retried.push(opts); },
			}],
			ackAll() {},
			retryAll() {},
		};
		const ctx = createExecutionContext();
		await worker.queue!(batch as never, { ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: undefined }, ctx);
		await waitOnExecutionContext(ctx);
		expect(acked).toBe(0);
		expect(retried).toEqual([{ delaySeconds: 120 }]);

		// Scheduled cron skips cleanly under maintenance.
		const cronCtx = createExecutionContext();
		await worker.scheduled!({ cron: '0 * * * *', scheduledTime: Date.now(), noRetry() {} } as ScheduledEvent, { ...E, APP_CONFIG: frozen as unknown as KVNamespace }, cronCtx);
		await waitOnExecutionContext(cronCtx);
	});

	it('durably queues refused revocations, moderation (>6 deferrals), and deferred sign-outs for target replay after cutover', async () => {
		const queued: Array<{ body: unknown; options?: { delaySeconds?: number; contentType?: string } }> = [];
		const queue = {
			async send(body: unknown, options?: { delaySeconds?: number; contentType?: string }) {
				queued.push({ body, options });
			},
		};
		const frozen = { get: async () => 'on' };
		const thawed = { get: async () => 'off' };
		const { kv, data } = memoryKv();

		// Prepare browser session + refresh token for endAllSessions / endOneSession / sign_out replay
		await E.AUTH_DB.prepare(
			`INSERT OR REPLACE INTO users (id, tenant_id, email, name, status, created_at, updated_at) VALUES (?, 'default', ?, ?, 'active', 1, 1)`,
		)
			.bind('usr_def', 'def@example.com', 'Def User')
			.run();
		await E.AUTH_DB.prepare(
			`INSERT OR REPLACE INTO users (id, tenant_id, email, name, status, created_at, updated_at) VALUES (?, 'default', ?, ?, 'active', 1, 1)`,
		)
			.bind('usr_def_one', 'defone@example.com', 'Def One')
			.run();
		await signInBrowser('bs_def_all', 'usr_def');
		await signInBrowser('bs_def_one', 'usr_def_one');
		const oneRow = await E.AUTH_DB.prepare('SELECT id FROM account_sessions WHERE user_id = ?').bind('usr_def_one').first<{ id: string }>();

		const t = Date.now();
		await expect(revokeUser({ kv, db: E.AUTH_DB, appConfig: frozen, queue }, 'usr_q_u', 'sign_out_all', t)).rejects.toThrow(MaintenanceFreezeError);
		await expect(revokeScope({ kv, db: E.AUTH_DB, appConfig: frozen, queue }, 's:sid_q_s', 'device_signed_out', t)).rejects.toThrow(MaintenanceFreezeError);
		await expect(endAllSessions(E.AUTH_DB, kv, 'usr_def', frozen, t, queue)).rejects.toThrow(MaintenanceFreezeError);
		await expect(endOneSession(E.AUTH_DB, kv, 'usr_def_one', oneRow!.id, 'admin_session_terminated', frozen, t, queue)).rejects.toThrow(MaintenanceFreezeError);
		expect(data.size).toBe(0);
		expect(queued).toHaveLength(4);
		expect(queued.every((q) => q.options?.delaySeconds === 900)).toBe(true);

		// POST /token/revoke/defer verifies signed JWTs, drops forged ones, and queues during freeze
		const { privateKey, publicKey } = await generateKeyPair('ES256');
		await clearJWKSCache();
		await E.AUTH_STORAGE.put(SIGNING_KEY_KV_KEY, JSON.stringify({ id: 'kid-defer', publicKey: await exportSPKI(publicKey) }));
		const nowUnix = nowS();
		const validJwt = await new SignJWT({ mode: 'access', type: 'user', properties: { id: 'usr_so' }, sid: 'sid_deferred', auth_time: nowUnix - 10 })
			.setProtectedHeader({ alg: 'ES256', kid: 'kid-defer' })
			.setIssuer(ISSUER)
			.setSubject('usr_so')
			.setExpirationTime(nowUnix + 600)
			.sign(privateKey);
		const forgedJwt = 'hdr.eyJtb2RlIjoiYWNjZXNzIiwidHlwZSI6InVzZXIiLCJwcm9wZXJ0aWVzIjp7ImlkIjoidXNyX3NvIn0sInNpZCI6InNpZF9mb3JnZWQifQ.bad';
		const rtSecret = 'def-rt-secret';
		const storage = authStorage(E);
		await Storage.set(storage, ['oauth:refresh', 'sub_so', rtSecret], { properties: { id: 'usr_so' }, clientID: 'web-client', authTime: Date.now() });

		const deferReq = new Request('http://localhost/token/revoke/defer', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ refresh_tokens: [`sub_so:${rtSecret}`], access_tokens: [validJwt, forgedJwt], client_id: 'web-client' }),
		});
		const deferCtx = createExecutionContext();
		const deferRes = await worker.fetch!(deferReq, { ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: queue as unknown as Queue }, deferCtx);
		await waitOnExecutionContext(deferCtx);
		expect(deferRes.status).toBe(202);
		expect(queued).toHaveLength(5);

		// Fail closed if MODERATION_QUEUE is absent during freeze
		const missingQRes = await worker.fetch!(
			new Request('http://localhost/token/revoke/defer', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ refresh_tokens: [`sub_so:${rtSecret}`], client_id: 'web-client' }),
			}),
			{ ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: undefined },
			createExecutionContext(),
		);
		expect(missingQRes.status).toBe(503);
		expect(missingQRes.headers.get('X-Error-Expected')).toBe('maintenance');

		// Moderation deferral acks and re-sends > max_retries (8 times) without dead-lettering
		for (let delivery = 1; delivery <= 8; delivery++) {
			let acks = 0;
			let retries = 0;
			const ctx = createExecutionContext();
			await worker.queue!(
				{
					queue: 'moderation-actions-qa',
					messages: [{
						id: `mod-${delivery}`,
						timestamp: new Date(),
						attempts: 1,
						body: { type: 'moderation.execute', requestId: 'req_missing', adminId: 'adm_1' },
						ack() { acks++; },
						retry() { retries++; },
					}],
					ackAll() {},
					retryAll() {},
				} as never,
				{ ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: queue as unknown as Queue },
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(acks).toBe(1);
			expect(retries).toBe(0);
		}
		expect(queued).toHaveLength(13);

		// On an APP_CONFIG read error, queue() does not treat the worker as frozen or defer via freeze path
		let errAcks = 0;
		let errRetries = 0;
		const kvBroken = { get: async () => { throw new Error('kv down'); } };
		const errQueue: Array<{ body: unknown }> = [];
		await worker.queue!(
			{
				queue: 'moderation-actions-qa',
				messages: [{
					id: 'mod-kv-err',
					timestamp: new Date(),
					attempts: 1,
					body: {
						type: 'revocation.sign_out',
						refreshTokens: [],
						kvEntries: [{ key: 's:sid_kv_err', before: nowUnix + 1, reason: 'single_sign_out', updatedAt: t, expirationTtl: 3600 }],
					},
					ack() { errAcks++; },
					retry() { errRetries++; },
				}],
				ackAll() {},
				retryAll() {},
			} as never,
			{
				...E,
				APP_CONFIG: kvBroken as unknown as KVNamespace,
				MODERATION_QUEUE: { async send(body: unknown) { errQueue.push({ body }); } } as unknown as Queue,
			},
			createExecutionContext(),
		);
		expect(errQueue).toHaveLength(0);
		expect(errAcks).toBe(1);
		expect(errRetries).toBe(0);
		expect(await E.TOKEN_REVOCATIONS.get('s:sid_kv_err', 'json')).toMatchObject({ v: 1, reason: 'single_sign_out' });

		// Once freeze lifts (target after bridge-source-queues), replaying all 5 deferred revocations writes D1 + KV and drops refresh token
		const replayMessages = queued.slice(0, 5).map((item, idx) => ({
			id: `replay-${idx}`,
			timestamp: new Date(),
			attempts: 1,
			body: item.body,
			ack: vi.fn(),
			retry: vi.fn(),
		}));
		const replayCtx = createExecutionContext();
		await worker.queue!(
			{ queue: 'moderation-actions-qa', messages: replayMessages, ackAll() {}, retryAll() {} } as never,
			{ ...E, APP_CONFIG: thawed as unknown as KVNamespace },
			replayCtx,
		);
		await waitOnExecutionContext(replayCtx);
		for (const m of replayMessages) {
			expect(m.ack).toHaveBeenCalledTimes(1);
			expect(m.retry).not.toHaveBeenCalled();
		}
		expect(await readRevocation(E.TOKEN_REVOCATIONS, 'usr_q_u')).toMatchObject({ v: 1, reason: 'sign_out_all' });
		expect(await E.TOKEN_REVOCATIONS.get('s:sid_q_s', 'json')).toMatchObject({ v: 1, reason: 'device_signed_out' });
		expect(await E.TOKEN_REVOCATIONS.get('u:usr_def', 'json')).toMatchObject({ v: 1, reason: 'admin_sessions_revoked' });
		expect(await accountSessions('usr_def')).toBe(0);
		expect(await E.AUTH_DB.prepare('SELECT 1 FROM scoped_revocations WHERE reason = ?').bind('admin_session_terminated').first()).not.toBeNull();
		expect(await accountSessions('usr_def_one')).toBe(0);
		expect(await E.TOKEN_REVOCATIONS.get('s:sid_deferred', 'json')).toMatchObject({ v: 1, reason: 'single_sign_out' });
		expect(await E.TOKEN_REVOCATIONS.get('s:sid_forged', 'json')).toBeNull();
		expect(await loadRefreshToken(storage, ['oauth:refresh', 'sub_so', rtSecret])).toBeUndefined();
	});

	it('enforces 64 KB body limit (413), tokenBuckets rate limit (429), 15m clockTolerance, DLQ re-queue+report, replay timestamps, and single re-freeze enqueue', async () => {
		const queued: Array<{ body: unknown; options?: { delaySeconds?: number; contentType?: string } }> = [];
		const queue = {
			async send(body: unknown, options?: { delaySeconds?: number; contentType?: string }) {
				queued.push({ body, options });
			},
		};
		const frozen = { get: async () => 'on' };

		// 1. 413 payload limit before JSON parsing (Content-Length & streamed without Content-Length)
		const bigBody = JSON.stringify({ access_tokens: ['a'.repeat(70_000)] });
		const bigRes = await worker.fetch!(
			new Request('http://localhost/token/revoke/defer', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: bigBody,
			}),
			{ ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: queue as unknown as Queue },
			createExecutionContext(),
		);
		expect(bigRes.status).toBe(413);

		const chunk = new TextEncoder().encode('x'.repeat(35_000));
		const streamedReq = new Request('http://localhost/token/revoke/defer', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: new ReadableStream({
				start(controller) {
					controller.enqueue(chunk);
					controller.enqueue(chunk);
					controller.close();
				},
			}),
			duplex: 'half',
		} as RequestInit);
		const streamedRes = await worker.fetch!(
			streamedReq,
			{ ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: queue as unknown as Queue },
			createExecutionContext(),
		);
		expect(streamedRes.status).toBe(413);

		// 2. tokenBuckets rate limit on POST /token/revoke/defer (both IP and first-party client buckets)
		const counts = new Map<string, number>();
		const fakeLimiter = (max: number): RateLimit => ({
			async limit({ key }) {
				const next = (counts.get(key) ?? 0) + 1;
				counts.set(key, next);
				return { success: next <= max };
			},
		});
		const rlEnv = {
			...E,
			APP_CONFIG: frozen as unknown as KVNamespace,
			MODERATION_QUEUE: queue as unknown as Queue,
			TOKEN_LIMITER: fakeLimiter(1),
			TOKEN_CLIENT_LIMITER: fakeLimiter(1),
		};
		const ipReq = () =>
			new Request('http://localhost/token/revoke/defer', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
				body: JSON.stringify({ refresh_tokens: [] }),
			});
		expect((await worker.fetch!(ipReq(), rlEnv, createExecutionContext())).status).toBe(200);
		expect((await worker.fetch!(ipReq(), rlEnv, createExecutionContext())).status).toBe(429);
		expect(counts.get('/token/revoke/defer:ip:198.51.100.77')).toBe(2);

		const workerReq = () =>
			new Request('http://localhost/token/revoke/defer', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'CF-Connecting-IP': '2a06:98c0:3600::1',
					'CF-Worker': 'alummahnow.net',
				},
				body: JSON.stringify({ refresh_tokens: [], client_id: 'web' }),
			});
		expect((await worker.fetch!(workerReq(), rlEnv, createExecutionContext())).status).toBe(200);
		expect((await worker.fetch!(workerReq(), rlEnv, createExecutionContext())).status).toBe(429);
		expect(counts.get('/token/revoke/defer:client:web')).toBe(2);

		// 3. 15-minute clockTolerance rejects tokens expired >15m ago and accepts tokens expired <15m ago
		const { privateKey, publicKey } = await generateKeyPair('ES256');
		await clearJWKSCache();
		await E.AUTH_STORAGE.put(SIGNING_KEY_KV_KEY, JSON.stringify({ id: 'kid-tol', publicKey: await exportSPKI(publicKey) }));
		const unixNow = nowS();
		const expired20m = await new SignJWT({ mode: 'access', type: 'user', properties: { id: 'usr_tol' }, sid: 'sid_tol_20', auth_time: unixNow - 1800 })
			.setProtectedHeader({ alg: 'ES256', kid: 'kid-tol' })
			.setIssuer(ISSUER)
			.setSubject('usr_tol')
			.setExpirationTime(unixNow - 20 * 60)
			.sign(privateKey);
		const expired10m = await new SignJWT({ mode: 'access', type: 'user', properties: { id: 'usr_tol' }, sid: 'sid_tol_10', auth_time: unixNow - 1200 })
			.setProtectedHeader({ alg: 'ES256', kid: 'kid-tol' })
			.setIssuer(ISSUER)
			.setSubject('usr_tol')
			.setExpirationTime(unixNow - 10 * 60)
			.sign(privateKey);
		const tolRes = await worker.fetch!(
			new Request('http://localhost/token/revoke/defer', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ access_tokens: [expired20m, expired10m] }),
			}),
			{ ...E, APP_CONFIG: frozen as unknown as KVNamespace, MODERATION_QUEUE: queue as unknown as Queue },
			createExecutionContext(),
		);
		expect(tolRes.status).toBe(202);
		expect(await tolRes.json()).toMatchObject({ ok: true, deferred: true, queued: 1 });
		const tolQueued = queued[queued.length - 1]!.body as { kvEntries: Array<{ key: string }> };
		expect(tolQueued.kvEntries.map((e) => e.key)).toEqual(['s:sid_tol_10']);

		// 4. DLQ bounds replays, uses exponential backoff capped at 6h, and reports via reportNeedsAction
		resetErrorReporter();
		const fetchCalls: Array<{ url: string; body: string }> = [];
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			fetchCalls.push({ url, body: typeof init?.body === 'string' ? init.body : '' });
			return new Response(null, { status: 202 });
		});
		try {
			const dlqQueued: Array<{ body: unknown; options?: { delaySeconds?: number } }> = [];
			const dlqAck = vi.fn();
			const dlqRetry = vi.fn();
			const dlqCtx = createExecutionContext();
			await worker.queue!(
				{
					queue: 'moderation-actions-qa-dlq',
					messages: [{
						id: 'dlq-rev-1',
						timestamp: new Date(),
						attempts: 5,
						body: { type: 'revocation.user', userId: 'usr_dlq', reason: 'sign_out_all', now: Date.now() - 60_000 },
						ack: dlqAck,
						retry: dlqRetry,
					}],
					ackAll() {},
					retryAll() {},
				} as never,
				{
					...E,
					APP_CONFIG: { get: async () => 'off' } as unknown as KVNamespace,
					MODERATION_QUEUE: { async send(body: unknown, options?: { delaySeconds?: number }) { dlqQueued.push({ body, options }); } } as unknown as Queue,
					ERRORS_INGEST_URL: 'https://errors.example.test/ingest',
					INTERNAL_API_KEY: 'test-internal-key',
				},
				dlqCtx,
			);
			await waitOnExecutionContext(dlqCtx);
			expect(dlqAck).toHaveBeenCalledTimes(1);
			expect(dlqRetry).not.toHaveBeenCalled();
			expect(dlqQueued).toHaveLength(1);
			expect(dlqQueued[0]!.options).toMatchObject({ delaySeconds: 900 });
			expect(dlqQueued[0]!.body).toMatchObject({ type: 'revocation.user', replays: 1 });
			const needsActionCall = fetchCalls.find((c) => c.url === 'https://errors.example.test/ingest');
			expect(needsActionCall).toBeDefined();
			expect(JSON.parse(needsActionCall!.body)).toMatchObject({
				events: [{
					kind: 'action',
					action: { key: 'deferred-revocation:moderation-actions-qa-dlq:revocation.user', source: 'dlq', itemId: 'moderation-actions-qa-dlq' },
				}],
			});

			// Exponential backoff capped at 6h (replays=5 -> 21600s), and stops at MAX_DLQ_REPLAYS (6)
			const capAck = vi.fn();
			const maxAck = vi.fn();
			await handleDeferredRevocationMessages(
				{
					queue: 'moderation-actions-qa-dlq',
					messages: [
						{ id: 'dlq-cap', timestamp: new Date(), attempts: 1, body: { type: 'revocation.user', userId: 'usr_dlq', reason: 'sign_out_all', now: Date.now(), replays: 5 }, ack: capAck, retry: vi.fn() },
						{ id: 'dlq-max', timestamp: new Date(), attempts: 1, body: { type: 'revocation.user', userId: 'usr_dlq', reason: 'sign_out_all', now: Date.now(), replays: 6 }, ack: maxAck, retry: vi.fn() },
					],
					ackAll() {},
					retryAll() {},
				} as never,
				{
					...E,
					MODERATION_QUEUE: { async send(body: unknown, options?: { delaySeconds?: number }) { dlqQueued.push({ body, options }); } } as unknown as Queue,
				},
			);
			expect(capAck).toHaveBeenCalledTimes(1);
			expect(maxAck).toHaveBeenCalledTimes(1);
			expect(dlqQueued).toHaveLength(2);
			expect(dlqQueued[1]!.options).toMatchObject({ delaySeconds: 6 * 3600 });
			expect(dlqQueued[1]!.body).toMatchObject({ replays: 6 });

			const noQueueAck = vi.fn();
			const noQueueRetry = vi.fn();
			await handleDeferredRevocationMessages(
				{
					queue: 'moderation-actions-qa-dlq',
					messages: [{
						id: 'dlq-rev-2',
						timestamp: new Date(),
						attempts: 5,
						body: { type: 'revocation.scope', scopeKey: 's:sid_dlq', reason: 'device_signed_out', now: Date.now() },
						ack: noQueueAck,
						retry: noQueueRetry,
					}],
					ackAll() {},
					retryAll() {},
				} as never,
				{ ...E, MODERATION_QUEUE: undefined },
			);
			expect(noQueueAck).not.toHaveBeenCalled();
			expect(noQueueRetry).toHaveBeenCalledWith({ delaySeconds: 120 });
		} finally {
			fetchSpy.mockRestore();
			resetErrorReporter();
		}

		// 5. Re-freeze during replay enqueues only once per message (including revocation.sign_out without mutating KV/D1)
		const refreezeQueued: unknown[] = [];
		const refreezeSignOutRt = 'rf-so-secret';
		const refreezeStorage = authStorage(E);
		await Storage.set(refreezeStorage, ['oauth:refresh', 'sub_rf', refreezeSignOutRt], { properties: { id: 'usr_rf' }, clientID: 'web-client', authTime: Date.now() });
		const refreezeMsgs = [
			{ id: 'rf-1', timestamp: new Date(), attempts: 1, body: { type: 'revocation.user', userId: 'usr_rf', reason: 'sign_out_all', now: 1_700_000_000_000 }, ack: vi.fn(), retry: vi.fn() },
			{ id: 'rf-2', timestamp: new Date(), attempts: 1, body: { type: 'revocation.scope', scopeKey: 's:rf', reason: 'device_signed_out', now: 1_700_000_000_000 }, ack: vi.fn(), retry: vi.fn() },
			{ id: 'rf-3', timestamp: new Date(), attempts: 1, body: { type: 'revocation.end_all_sessions', userId: 'usr_rf', now: 1_700_000_000_000 }, ack: vi.fn(), retry: vi.fn() },
			{ id: 'rf-4', timestamp: new Date(), attempts: 1, body: { type: 'revocation.end_one_session', userId: 'usr_rf', accountSessionId: 'as_rf', reason: 'admin_session_terminated', now: 1_700_000_000_000 }, ack: vi.fn(), retry: vi.fn() },
			{
				id: 'rf-5',
				timestamp: new Date(),
				attempts: 1,
				body: {
					type: 'revocation.sign_out',
					refreshTokens: [{ token: `sub_rf:${refreezeSignOutRt}`, clientId: 'web-client' }],
					kvEntries: [{ key: 's:rf_sign_out', before: nowS() + 1, reason: 'single_sign_out', updatedAt: Date.now(), expirationTtl: 3600 }],
				},
				ack: vi.fn(),
				retry: vi.fn(),
			},
		];
		await handleDeferredRevocationMessages(
			{ queue: 'moderation-actions-qa', messages: refreezeMsgs, ackAll() {}, retryAll() {} } as never,
			{
				...E,
				APP_CONFIG: frozen as unknown as KVNamespace,
				MODERATION_QUEUE: { async send(body: unknown) { refreezeQueued.push(body); } } as unknown as Queue,
			},
		);
		expect(refreezeQueued).toHaveLength(5);
		for (const m of refreezeMsgs) expect(m.ack).toHaveBeenCalledTimes(1);
		expect(await E.TOKEN_REVOCATIONS.get('s:rf_sign_out', 'json')).toBeNull();
		expect(await loadRefreshToken(refreezeStorage, ['oauth:refresh', 'sub_rf', refreezeSignOutRt])).toBeDefined();

		// 6. Replay uses Math.max(body.now, Date.now()) for user/end_all_sessions and preserves body.now for scoped
		const oldNowMs = Date.now() - 3_600_000;
		const oldBeforeS = Math.floor(oldNowMs / 1000);
		await E.AUTH_DB.prepare(
			`INSERT OR REPLACE INTO users (id, tenant_id, email, name, status, created_at, updated_at) VALUES (?, 'default', ?, ?, 'active', 1, 1)`,
		)
			.bind('usr_gap_all', 'gapall@example.com', 'Gap All')
			.run();
		await E.AUTH_DB.prepare(
			`INSERT OR REPLACE INTO users (id, tenant_id, email, name, status, created_at, updated_at) VALUES (?, 'default', ?, ?, 'active', 1, 1)`,
		)
			.bind('usr_gap_one', 'gapone@example.com', 'Gap One')
			.run();
		await signInBrowser('bs_gap_all', 'usr_gap_all');
		await signInBrowser('bs_gap_one', 'usr_gap_one');
		const gapOneRow = await E.AUTH_DB.prepare('SELECT id FROM account_sessions WHERE user_id = ?').bind('usr_gap_one').first<{ id: string }>();
		const replayStartS = nowS();
		await handleDeferredRevocationMessages(
			{
				queue: 'moderation-actions-qa',
				messages: [
					{ id: 'ts-1', timestamp: new Date(), attempts: 1, body: { type: 'revocation.user', userId: 'usr_gap_u', reason: 'sign_out_all', now: oldNowMs }, ack: vi.fn(), retry: vi.fn() },
					{ id: 'ts-2', timestamp: new Date(), attempts: 1, body: { type: 'revocation.end_all_sessions', userId: 'usr_gap_all', now: oldNowMs }, ack: vi.fn(), retry: vi.fn() },
					{ id: 'ts-3', timestamp: new Date(), attempts: 1, body: { type: 'revocation.scope', scopeKey: 's:sid_gap_s', reason: 'device_signed_out', now: oldNowMs }, ack: vi.fn(), retry: vi.fn() },
					{ id: 'ts-4', timestamp: new Date(), attempts: 1, body: { type: 'revocation.end_one_session', userId: 'usr_gap_one', accountSessionId: gapOneRow!.id, reason: 'admin_session_terminated', now: oldNowMs }, ack: vi.fn(), retry: vi.fn() },
				],
				ackAll() {},
				retryAll() {},
			} as never,
			{ ...E, APP_CONFIG: { get: async () => 'off' } as unknown as KVNamespace },
		);
		const gapUserEntry = await readRevocation(E.TOKEN_REVOCATIONS, 'usr_gap_u');
		const gapAllEntry = await E.TOKEN_REVOCATIONS.get<{ before: number }>('u:usr_gap_all', 'json');
		const gapScopeEntry = await E.TOKEN_REVOCATIONS.get<{ before: number }>('s:sid_gap_s', 'json');
		const gapOneScopeKey = sessionScopeKey(await sessionTokenId('bs_gap_one', 'usr_gap_one'));
		const gapOneEntry = await E.TOKEN_REVOCATIONS.get<{ before: number }>(gapOneScopeKey, 'json');
		expect(gapUserEntry!.before).toBeGreaterThanOrEqual(replayStartS);
		expect(gapAllEntry!.before).toBeGreaterThanOrEqual(replayStartS);
		expect(gapScopeEntry!.before).toBe(oldBeforeS + 1);
		expect(gapOneEntry!.before).toBe(oldBeforeS + 1);
		expect(gapScopeEntry!.before).toBeLessThan(replayStartS);
		expect(gapOneEntry!.before).toBeLessThan(replayStartS);
	});
});
