/**
 * Forgot password for an account without a password, through the real Worker: the new password is
 * saved and signs in, the sign-in page says so once, and an account that cannot sign in gets nothing.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import worker from '../index';
import { D1UserService } from '../services/d1-user-service';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { purgeDeleted } from '../deletions/purge';
import { requestPurge, softDelete } from '../deletions/service';
import { authStorage } from '../storage/auth-storage';
import { D1AtomicStorage } from '../storage/d1-atomic';
import { tracesOf } from './helpers/address-traces';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { RESET_RESULT } from '../ui/copy';
import { handleDeferredRevocationMessages } from '../revocation/deferred-queue';
import { revokeOnPasswordChange } from '../revocation/lifecycle';
import { passwordReset } from '../security/password-reset';
import { MAX_LOGIN_FAILURES } from '../security/password-attempts';
import { SYSTEM_USER_ID } from '../security/system-accounts';
import { sinkKey } from '../utils/e2e-sink';
import { backgroundContext } from './helpers/background';
import { PROFILE, registerTestClients } from './helpers/clients';

const { audit } = vi.hoisted(() => ({ audit: [] as { eventType: string; userId?: string | null; metadata?: Record<string, unknown> | null }[] }));
vi.mock('../audit-emitter', async (importOriginal) => ({
	...(await importOriginal<typeof import('../audit-emitter')>()),
	getAuditEmitter: () => ({ emit: async (event: never) => void audit.push(event) }),
}));

const ORIGIN = 'http://localhost';
const NEW = 'First-pass-456';
const { ctx, settle } = backgroundContext();
/** KV as at the edge: a key read once keeps its answer, whatever is written after. */
const slowKv = () => {
	const held = new Map<string, unknown>();
	return new Proxy(env.AUTH_STORAGE, {
		get(target, key) {
			const value = Reflect.get(target, key);
			if (key === 'get') return async (name: string, type: 'json') => {
				if (!name.endsWith('password')) return target.get(name, type);
				if (!held.has(name)) held.set(name, await target.get(name, type));
				return held.get(name);
			};
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
};
let kv: KVNamespace;
let extra: Record<string, unknown> = {};
const E = () =>
	({
		...(env as unknown as Env),
		AUTH_STORAGE: kv,
		ENVIRONMENT: 'development',
		OPENAUTH_ISSUER: ORIGIN,
		E2E_CODE_SINK_SECRET: 'test-sink-secret',
		RESEND_API_KEY: 're_test_unused',
		PASSWORD_IP_LIMITER: undefined,
		PASSWORD_EMAIL_LIMITER: undefined,
		SEND_CODE_LIMITER: undefined,
		...extra,
	}) as unknown as Env;
const storage = () => CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE });
const stored = (email: string) => Storage.get<never>(storage(), ['email', email, 'password']);
const statusOf = (id: string) => env.AUTH_DB.prepare('SELECT status FROM users WHERE id = ?').bind(id).first<string>('status');

beforeAll(async () => {
	await registerTestClients();
});
beforeEach(async () => {
	await env.AUTH_DB.prepare('DELETE FROM password_codes').run();
	audit.length = 0;
	kv = env.AUTH_STORAGE;
	extra = {};
});
afterEach(async () => {
	await settle();
	vi.restoreAllMocks();
});

async function account(status: string) {
	const id = `usr_fp_${crypto.randomUUID().slice(0, 8)}`;
	const email = `${id.replaceAll('_', '-')}@e2e.alummahnow.net`;
	await env.AUTH_DB.prepare("INSERT INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?1, 'default', ?2, ?3, ?4, ?4)")
		.bind(id, email, status, Date.now()).run();
	return { id, email };
}

/** One browser, on Forgot password, with a code emailed. */
async function asked(email: string, lang: 'en' | 'ar' = 'en') {
	const jar = new Map<string, string>();
	// Its own IP address: failed sign-ins from one address are audited once
	const ip = `2001:db8::${crypto.randomUUID().slice(0, 4)}`;
	const call = async (path: string, fields?: Record<string, string>, cookies = jar) => {
		const headers = new Headers({ cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), Host: 'localhost', Accept: 'text/html', 'CF-Connecting-IP': ip });
		if (fields) headers.set('content-type', 'application/x-www-form-urlencoded');
		const res = await worker.fetch(new Request(new URL(path, ORIGIN), { method: fields ? 'POST' : 'GET', headers, redirect: 'manual', body: fields && new URLSearchParams(fields).toString() }), E(), ctx());
		for (const c of res.headers.getSetCookie()) {
			const pair = c.split(';')[0];
			const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
			if (/max-age=0/i.test(c)) cookies.delete(name);
			else cookies.set(name, value);
		}
		return res;
	};
	const start = await call(`/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`);
	const path = `/password/change${new URL(start.headers.get('location')!, ORIGIN).search}${lang === 'ar' ? '&lang=ar' : ''}`;
	await (await call(path)).text();
	await call(path, { action: 'code', email });
	await settle();
	const { code } = JSON.parse((await env.AUTH_STORAGE.get(sinkKey(email)))!);
	return {
		call,
		changePath: path,
		jar,
		verify: async () => (await call(path, { action: 'verify', code })).text(),
		save: (password = NEW, cookies = jar) => call(path, { action: 'update', password, repeat: password }, cookies),
	};
}
/** The same, with the code confirmed. */
async function confirmed(email: string, lang: 'en' | 'ar' = 'en') {
	const browser = await asked(email, lang);
	expect(await browser.verify()).toContain('name="repeat"');
	return browser;
}

describe('the address gets another account while a code is out', () => {
	const service = () => new D1UserService({ db: env.AUTH_DB, adapter: {} as never, legacy: authStorage(E()) });
	async function reassign(first: { id: string; email: string }) {
		await service().updateUser('default', first.id, { email: `moved-${first.email}` });
		const second = await account('active');
		await service().updateUser('default', second.id, { email: first.email });
	}

	it('a code confirmed before sets no password on it', async () => {
		const first = await account('active');
		const { save } = await confirmed(first.email);
		await reassign(first);
		await save();
		await settle();
		expect(await Storage.get(authStorage(E()), ['email', first.email, 'password'])).toBeUndefined();
	});

	it('a code confirmed after is refused', async () => {
		const first = await account('active');
		const { verify, save } = await asked(first.email);
		await reassign(first);
		expect(await verify()).not.toContain('name="repeat"');
		await save();
		await settle();
		expect(await Storage.get(authStorage(E()), ['email', first.email, 'password'])).toBeUndefined();
	});
});

describe('a deleted account', () => {
	const ADMIN = { userId: 'usr_admin', email: 'admin@mail.alummahnow.net' };
	async function erased(id: string, email: string) {
		await softDelete(E(), 'user', id, ADMIN);
		await requestPurge(E(), 'user', id, ADMIN, email);
		expect(await purgeDeleted(E())).toMatchObject({ purged: { user: 1 }, failed: { user: 0 } });
		expect(await statusOf(id)).toBeNull();
		// The emailed code itself, kept for the test
		await env.AUTH_STORAGE.delete(sinkKey(email));
	}

	it('leaves its address nowhere in the storage, after a reset, sign-ins and a code that is still out', async () => {
		const { id, email } = await account('active');
		const first = await confirmed(email);
		const signIn = (await first.save()).headers.get('location')!;
		await first.call(signIn, { email, password: 'wrong-pass-1' });
		await first.call(signIn, { email, password: NEW });
		await confirmed(email);
		await settle();
		expect(await tracesOf(env, email)).not.toEqual([]);

		await erased(id, email);
		expect(await tracesOf(env, email)).toEqual([]);
		// The mark that refuses earlier codes is there without the address, and ends
		const { results } = await env.AUTH_DB.prepare("SELECT key, expires_at FROM openauth_atomic WHERE key >= 'password:changed::' AND key < 'password:changed:;'").all<{ key: string; expires_at: number }>();
		expect(results.length).toBeGreaterThan(0);
		for (const row of results) {
			expect(row.key).toMatch(/^password:changed::[0-9a-f]{64}$/);
			expect(row.expires_at).toBeLessThan(Date.now() + 31 * 60_000);
		}
	});

	it('an account that never had a password leaves nothing either', async () => {
		const { id, email } = await account('invited');
		await erased(id, email);
		expect(await tracesOf(env, email)).toEqual([]);
	});

	it('a code confirmed before sets no password on the next account at the address', async () => {
		const { id, email } = await account('active');
		const { save } = await confirmed(email);
		await erased(id, email);
		await env.AUTH_DB.prepare("INSERT INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?1, 'default', ?2, 'active', 1, 1)").bind(`${id}_next`, email).run();
		await save();
		await settle();
		expect(await Storage.get(authStorage(E()), ['email', email, 'password'])).toBeUndefined();
	});
});

describe('an account without a password', () => {
	it.each(['en', 'ar'] as const)('its new password is saved, the sign-in page says so once, and it signs in (%s)', async (lang) => {
		const { id, email } = await account('active');
		const { call, save } = await confirmed(email, lang);
		const done = await save();
		expect(done.status).toBe(302);
		const signIn = done.headers.get('location')!;
		expect(new URL(signIn, ORIGIN).pathname).toBe('/password/authorize');
		expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);

		const page = await (await call(signIn)).text();
		expect(page).toContain(RESET_RESULT[lang].saved);
		expect(page).toContain('data-color="success"');
		expect(await (await call(signIn)).text()).not.toContain(RESET_RESULT[lang].saved);

		await call(signIn, { email, password: NEW });
		await settle();
		expect(audit.map((e) => e.eventType)).toEqual(['auth.password.reset_completed', 'auth.login.success']);
		expect(audit[0]).toMatchObject({ userId: id, metadata: { first_password: true } });
		expect(JSON.stringify(audit[0])).not.toContain(email);
	});

	it('an invited account is claimed when it signs in, not before', async () => {
		const { id, email } = await account('invited');
		const { call, save } = await confirmed(email);
		const signIn = (await save()).headers.get('location')!;
		expect(await statusOf(id)).toBe('invited');
		await call(signIn, { email, password: NEW });
		await settle();
		expect(await statusOf(id)).toBe('active');
		expect(audit.map((e) => e.eventType)).toEqual(['auth.password.reset_completed', 'user.invite.accepted', 'auth.login.success']);
	});

	it('Save pressed twice still goes on to sign-in', async () => {
		const { email } = await account('active');
		const { save } = await confirmed(email);
		await save();
		expect((await save()).status).toBe(302);
		// Another password was not saved, so the page does not say so
		const other = await save('Other-pass-789');
		expect(other.status).toBe(400);
		expect(await other.text()).toContain('This code has expired');
		expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);
		await settle();
		expect(audit.map((e) => [e.eventType, e.metadata?.failureReason])).toEqual([['auth.password.reset_completed', undefined], ['auth.login.failed', 'invalid_credentials']]);
	});

	it('sent again with wrong passwords: they count as failed sign-ins, together with those on the sign-in page', async () => {
		const { email } = await account('active');
		const { call, jar, save } = await confirmed(email);
		const signIn = (await save()).headers.get('location')!;
		// The right one leaves no failure behind
		expect((await save()).status).toBe(302);
		const failures = () => env.AUTH_DB.prepare('SELECT failures FROM password_login_attempts WHERE email = ?').bind(email).first<number>('failures');
		expect(await failures()).toBe(0);

		const at = new Map(jar);
		const answers = await Promise.all(Array.from({ length: MAX_LOGIN_FAILURES + 5 }, (_, i) => save(`Wrong-pass-${i}`, new Map(at))));
		expect(answers.map((r) => r.status)).not.toContain(302);
		expect(await failures()).toBe(MAX_LOGIN_FAILURES);
		await settle();
		expect(audit.filter((e) => e.eventType === 'auth.login.failed').map((e) => e.metadata?.failureReason)).toContain('locked_out');
		// So the sign-in page is closed for now too
		expect((await call(signIn, { email, password: NEW })).status).toBe(429);
	});
});

it('locked out: only a saved password ends that, not a code asked for or confirmed', async () => {
	const { email } = await account('active');
	const failures = () => env.AUTH_DB.prepare('SELECT failures FROM password_login_attempts WHERE email = ?').bind(email).first<number>('failures');
	await env.AUTH_DB.prepare('INSERT INTO password_login_attempts (email, window_start, failures) VALUES (?, ?, ?)').bind(email, Math.floor(Date.now() / 1000), MAX_LOGIN_FAILURES).run();
	const { call, changePath, jar, verify, save } = await asked(email);
	expect(await failures()).toBe(MAX_LOGIN_FAILURES);
	expect(await verify()).toContain('name="repeat"');
	expect(await failures()).toBe(MAX_LOGIN_FAILURES);
	// Not saved: typed differently the second time
	await call(changePath, { action: 'update', password: NEW, repeat: `${NEW}x` });
	expect(await failures()).toBe(MAX_LOGIN_FAILURES);

	// Save pressed twice: both say saved
	const again = new Map(jar);
	const answers = await Promise.all([save(), save(NEW, again)]);
	expect(answers.map((r) => r.status)).toEqual([302, 302]);
	expect(await failures()).toBeFalsy();
	expect((await call(answers[0]!.headers.get('location')!, { email, password: NEW })).status).toBe(302);
});

it('Save pressed twice while KV is slow: both answers say saved, and the save is not left half done', async () => {
	const { email } = await account('active');
	const { call, jar, save } = await confirmed(email);
	const before = new Map(jar);
	let started = () => {};
	const saving = new Promise<void>((resolve) => (started = resolve));
	kv = new Proxy(env.AUTH_STORAGE, {
		get(target, key) {
			const value = Reflect.get(target, key);
			if (key === 'put') return async (name: string, ...rest: [string]) => {
				if (name.endsWith('password')) {
					started();
					await scheduler.wait(4000);
				}
				return target.put(name, ...rest);
			};
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	const first = save();
	await saving;
	jar.clear();
	for (const [k, v] of before) jar.set(k, v);
	const second = save();
	// The browser drops the first answer; its work goes on by itself
	await settle();
	expect(audit.map((e) => e.eventType)).toEqual(['auth.password.reset_completed']);
	expect((await first).status).toBe(302);
	const res = await second;
	expect(res.headers.getSetCookie().join()).toContain('password_reset_result=saved');
	expect(await (await call(res.headers.get('location')!)).text()).toContain(RESET_RESULT.en.saved);
	expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);
}, 20_000);

it('an old account with capitals in its email: saved, and it signs in to that account', async () => {
	const { id, email } = await account('active');
	await env.AUTH_DB.prepare('UPDATE users SET email = ?2 WHERE id = ?1').bind(id, email.replace('usr', 'Usr')).run();
	const { call, save } = await confirmed(email);
	const signIn = (await save()).headers.get('location')!;
	expect(await (await call(signIn)).text()).toContain(RESET_RESULT.en.saved);
	await call(signIn, { email, password: NEW });
	await settle();
	expect(audit.map((e) => [e.eventType, e.userId])).toEqual([['auth.password.reset_completed', id], ['auth.login.success', id]]);
	expect(await env.AUTH_DB.prepare('SELECT count(*) n FROM users WHERE lower(email) = ?').bind(email).first('n')).toBe(1);
});

describe('who may get the new password', () => {
	const ask = async (user: { id: string; metadata?: unknown }, accountAllowed = true) => {
		const reset = passwordReset({
			request: new Request(`${ORIGIN}/password/change`), env: E() as never, ctx: ctx(), requestId: 'r', homeUrl: ORIGIN,
			userService: { getUserByEmail: async () => ({ email: 'a@mail.alummahnow.net', status: 'active', ...user }) },
			accountAllowed: async () => accountAllowed,
			signOut: async () => {},
		});
		const allowed = await reset.allowed('a@mail.alummahnow.net', { first: false });
		return [allowed, (await reset.finish(new Response(null, { status: 302, headers: { Location: `${ORIGIN}/password/authorize` } }))).status];
	};
	it('a usual account', async () => expect(await ask({ id: 'usr_x' })).toEqual([true, 302]));
	it('not a system account', async () => {
		expect(await ask({ id: SYSTEM_USER_ID })).toEqual([false, 403]);
		expect(await ask({ id: 'usr_x', metadata: { type: 'system' } })).toEqual([false, 403]);
	});
	it("not a platform admin's account", async () => expect(await ask({ id: 'pa_usr_x' })).toEqual([false, 403]));
	it('nobody in a paused tenant', async () => expect(await ask({ id: 'usr_x' }, false)).toEqual([false, 403]));
});

describe('a sign-out tried again by the queue', () => {
	const sessionsOf = async (id: string) => (await env.AUTH_DB.prepare('SELECT browser_session_id b FROM account_sessions WHERE user_id = ? ORDER BY b').bind(id).all<{ b: string }>()).results.map((r) => r.b);
	const signedIn = (browser: string, id: string, at: number) => env.AUTH_DB.batch([
		env.AUTH_DB.prepare("INSERT INTO browser_sessions (id, tenant_id, created_at, last_activity, active_user_id) VALUES (?1, 'default', ?2, ?2, ?3)").bind(browser, at, id),
		env.AUTH_DB.prepare("INSERT INTO account_sessions (id, browser_session_id, user_id, is_active, authenticated_at, expires_at, subject_type, refresh_token, client_id) VALUES (?1, ?1, ?2, 1, ?3, ?4, 'user', 'rt', 'web')").bind(browser, id, at, Date.now() + 86_400_000),
	]);
	const deliver = async (body: unknown) => {
		const ack = vi.fn();
		await handleDeferredRevocationMessages({ queue: 'moderation', messages: [{ body, ack, retry: vi.fn() }] } as never, E(), ctx());
		expect(ack).toHaveBeenCalled();
	};

	it('late and twice: only sign-ins from before the change end', async () => {
		const { id } = await account('active');
		const now = Date.now() - 3 * 3600_000;
		await signedIn(`${id}-a-old`, id, now - 1000);
		await signedIn(`${id}-b-new`, id, now + 60_000);
		const body = { type: 'revocation.user', userId: id, reason: 'password_changed', now, pinned: true };
		for (let i = 0; i < 2; i++) {
			await deliver(body);
			expect(await sessionsOf(id)).toEqual([`${id}-b-new`]);
			expect(await env.AUTH_DB.prepare('SELECT revoked_before FROM user_revocations WHERE user_id = ?').bind(id).first('revoked_before')).toBe(Math.floor(now / 1000) + 1);
		}
		const active = await env.AUTH_DB.prepare('SELECT id, active_user_id a FROM browser_sessions WHERE id LIKE ? ORDER BY id').bind(`${id}-%`).all();
		expect(active.results).toEqual([{ id: `${id}-a-old`, a: null }, { id: `${id}-b-new`, a: id }]);
	});

	it('one put off by a write freeze still ends everything', async () => {
		const { id } = await account('active');
		const now = Date.now() - 3 * 3600_000;
		await signedIn(`${id}-new`, id, now + 60_000);
		await deliver({ type: 'revocation.user', userId: id, reason: 'password_changed', now });
		expect(await sessionsOf(id)).toEqual([]);
	});

	it('the look-up by email fails: the account of the reset is signed out', async () => {
		const { id, email } = await account('active');
		await signedIn(`${id}-s`, id, Date.now() - 1000);
		const db = new Proxy(env.AUTH_DB, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (key === 'prepare') return (sql: string) => {
					if (/^SELECT id FROM users/.test(sql)) throw new Error('D1 is down');
					return target.prepare(sql);
				};
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
		await expect(revokeOnPasswordChange(db, env.TOKEN_REVOCATIONS, email)).rejects.toThrow('D1 is down');
		expect(await revokeOnPasswordChange(db, env.TOKEN_REVOCATIONS, email, undefined, undefined, id)).toBe(1);
		expect(await sessionsOf(id)).toEqual([]);
	});
});

describe('nothing is saved', () => {
	it('the account cannot be read: an error, not a page about the account', async () => {
		const { email } = await account('active');
		const { save } = await confirmed(email);
		extra = {
			AUTH_DB: new Proxy(env.AUTH_DB, {
				get(target, key) {
					const value = Reflect.get(target, key);
					if (key === 'prepare') return (sql: string) => {
						if (/FROM users WHERE lower\(email\) = \?2/.test(sql)) throw new Error('D1 is down');
						return target.prepare(sql);
					};
					return typeof value === 'function' ? value.bind(target) : value;
				},
			}),
		};
		const res = await save();
		expect(res.headers.get('location')).toContain('error=server_error');
		expect(res.headers.get('set-cookie') ?? '').not.toContain('password_reset_result');
		expect(await stored(email)).toBeUndefined();
	});

	it.each(['suspended', 'banned'])('a %s account gets the page sign-in shows', async (status) => {
		const { email } = await account(status);
		const { save } = await confirmed(email);
		const res = await save();
		expect(res.status).toBe(403);
		expect(await res.text()).toContain('data-page="account-suspended"');
		expect(await stored(email)).toBeUndefined();
		expect(audit).toEqual([]);
	});

	it('suspended or deleted after the code was confirmed', async () => {
		const suspended = await account('active');
		const one = await confirmed(suspended.email);
		await env.AUTH_DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(suspended.id).run();
		expect((await one.save()).status).toBe(403);
		expect(await stored(suspended.email)).toBeUndefined();

		const deleted = await account('active');
		const two = await confirmed(deleted.email);
		await env.AUTH_DB.prepare("UPDATE users SET status = 'deleted', deleted_at = 1 WHERE id = ?").bind(deleted.id).run();
		const res = await two.save();
		expect(res.status).toBe(302);
		expect(await stored(deleted.email)).toBeUndefined();
		const page = await (await two.call(res.headers.get('location')!)).text();
		expect(page).toContain(RESET_RESULT.en.notSaved);
		expect(page).toContain('data-color="danger"');
		expect(await env.AUTH_DB.prepare('SELECT count(*) n FROM users WHERE email = ?').bind(deleted.email).first('n')).toBe(1);
	});

	it.each(['en', 'ar'] as const)('a code confirmed more than 15 minutes ago: ask for a new one (%s)', async (lang) => {
		const { email } = await account('active');
		const { save } = await confirmed(email, lang);
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000);
		const page = await (await save()).text();
		expect(page).toContain(lang === 'ar' ? 'انتهت صلاحية هذا الرمز' : 'This code has expired');
		expect(page).toContain('type="email"');
		expect(await stored(email)).toBeUndefined();
	});
});

describe('an account with a password', () => {
	const OLD = 'Original-pass-123';
	const withPassword = async (status: string) => {
		const a = await account(status);
		await Storage.set(storage(), ['email', a.email, 'password'], await ScryptHasher().hash(OLD));
		return a;
	};
	const works = async (email: string, password: string) => ScryptHasher().verify(password, (await stored(email))!);

	it('suspended: it stays as it is, with the page sign-in shows', async () => {
		const { email } = await withPassword('suspended');
		const { save } = await confirmed(email);
		const res = await save();
		expect(res.status).toBe(403);
		expect(await res.text()).toContain('data-page="account-suspended"');
		expect(await works(email, OLD)).toBe(true);
		expect(audit).toEqual([]);
	});

	it('deleted after the code was confirmed: it stays as it is', async () => {
		const { id, email } = await withPassword('active');
		const { call, save } = await confirmed(email);
		await env.AUTH_DB.prepare("UPDATE users SET status = 'deleted', deleted_at = 1 WHERE id = ?").bind(id).run();
		const res = await save();
		expect(await works(email, OLD)).toBe(true);
		expect(await (await call(res.headers.get('location')!)).text()).toContain(RESET_RESULT.en.notSaved);
	});

	it('from before accounts were in D1: it is changed', async () => {
		const email = `old-${crypto.randomUUID().slice(0, 8)}@e2e.alummahnow.net`;
		await Storage.set(storage(), ['email', email, 'password'], await ScryptHasher().hash(OLD));
		const { save } = await confirmed(email);
		expect((await save()).status).toBe(302);
		expect(await works(email, NEW)).toBe(true);
	});

	it('the sign-out fails: the change is audited, and the queue signs the account out', async () => {
		const { id, email } = await withPassword('active');
		const { call, save } = await confirmed(email);
		const queued: { body: unknown; delay?: number }[] = [];
		const session = `bs-${id}`;
		await env.AUTH_DB.batch([
			env.AUTH_DB.prepare("INSERT INTO browser_sessions (id, tenant_id, created_at, last_activity, active_user_id) VALUES (?1, 'default', ?2, ?2, ?3)").bind(session, Date.now(), id),
		]);
		extra = {
			AUTH_DB: new Proxy(env.AUTH_DB, {
				get(target, key) {
					const value = Reflect.get(target, key);
					if (key === 'prepare') return (sql: string) => {
						if (/INSERT INTO user_revocations/.test(sql)) throw new Error('D1 is down');
						return target.prepare(sql);
					};
					return typeof value === 'function' ? value.bind(target) : value;
				},
			}),
			MODERATION_QUEUE: { send: async (body: unknown, options?: { delaySeconds?: number }) => void queued.push({ body, delay: options?.delaySeconds }) },
		};
		const res = await save();
		expect(res.status).toBe(302);
		await settle();
		expect(audit.map((e) => [e.eventType, e.userId])).toEqual([['auth.password.reset_completed', id]]);
		expect(await (await call(res.headers.get('location')!)).text()).toContain(RESET_RESULT.en.saved);
		expect(queued).toMatchObject([{ body: { type: 'revocation.user', userId: id, reason: 'password_changed', pinned: true }, delay: 5 }]);

		extra = {};
		const ack = vi.fn();
		await handleDeferredRevocationMessages({ queue: 'moderation', messages: [{ body: queued[0]!.body, ack, retry: vi.fn() }] } as never, E(), ctx());
		expect(ack).toHaveBeenCalled();
		expect(await env.AUTH_DB.prepare('SELECT reason FROM user_revocations WHERE user_id = ?').bind(id).first('reason')).toBe('password_changed');
		expect(await env.AUTH_DB.prepare('SELECT active_user_id FROM browser_sessions WHERE id = ?').bind(session).first('active_user_id')).toBeNull();
	});

	it('the sign-out fails and there is no queue: an error, and still audited', async () => {
		const { email } = await withPassword('active');
		const { save } = await confirmed(email);
		extra = { MODERATION_QUEUE: undefined, TOKEN_REVOCATIONS: { get: async () => null, put: async () => { throw new Error('KV is down'); } } };
		const res = await save();
		await settle();
		expect(res.headers.get('location')).toContain('error=server_error');
		expect(audit.map((e) => e.eventType)).toEqual(['auth.password.reset_completed']);
	});
});

it('one confirmed code sets one password, also from an older copy of the page', async () => {
	const { email } = await account('active');
	const { jar, save } = await confirmed(email);
	const older = new Map(jar);
	await save();
	jar.clear();
	for (const [k, v] of older) jar.set(k, v);
	await save('Other-pass-789');
	expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);
	jar.clear();
	for (const [k, v] of older) jar.set(k, v);
	await Promise.all(['Other-pass-1', 'Other-pass-2'].map((p) => save(p)));
	expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);
	await settle();
	expect(audit.map((e) => e.eventType)).toEqual(['auth.password.reset_completed', 'auth.login.failed']);
});

it('a code confirmed before the password changed no longer sets one', async () => {
	const { email } = await account('active');
	const early = await confirmed(email);
	const owner = await confirmed(email);
	await owner.save();
	const page = await (await early.save('Other-pass-789')).text();
	expect(page).toContain('This code has expired');
	expect(await ScryptHasher().verify(NEW, (await stored(email))!)).toBe(true);
});

it('an account with a password gets the same message, and its audit entry says it was not the first', async () => {
	const { email } = await account('active');
	await Storage.set(storage(), ['email', email, 'password'], await ScryptHasher().hash('Original-pass-123'));
	const { call, save } = await confirmed(email);
	expect(await (await call((await save()).headers.get('location')!)).text()).toContain(RESET_RESULT.en.saved);
	await settle();
	expect(audit[0]).toMatchObject({ eventType: 'auth.password.reset_completed', metadata: { first_password: false } });
});

it.each(['no password', 'an old password'])('the new password works at once, also while KV still answers with %s', async (before) => {
	kv = slowKv();
	const { email } = await account('active');
	if (before === 'an old password') await Storage.set(storage(), ['email', email, 'password'], await ScryptHasher().hash('Original-pass-123'));
	const { call, save } = await confirmed(email);
	const signIn = (await save()).headers.get('location')!;
	await settle();
	expect((await call(signIn, { email, password: 'Original-pass-123' })).status).toBe(401);
	audit.length = 0;
	expect((await call(signIn, { email, password: NEW })).status).not.toBe(401);
	await settle();
	expect(audit.map((e) => e.eventType)).toContain('auth.login.success');
});

it('removing a password removes the recent one too', async () => {
	const s = authStorage(env as never);
	const key = ['email', 'gone@mail.alummahnow.net', 'password'];
	await Storage.set(s, key, { hash: 'h' });
	expect(await Storage.get(s, key)).toEqual({ hash: 'h' });
	await Storage.remove(s, key);
	expect(await Storage.get(s, key)).toBeUndefined();
	// Only the mark that it was deleted stays, for as long as KV can still answer with it
	expect(await D1AtomicStorage(env.AUTH_DB).get(['recent_password', key[1]!])).toEqual({ deleted: true });
});

it('a made-up result cookie shows nothing', async () => {
	const res = await worker.fetch(new Request(`${ORIGIN}/password/authorize`, { headers: { cookie: 'password_reset_result=constructor', Host: 'localhost', Accept: 'text/html' } }), E(), ctx());
	expect(await res.text()).not.toContain('role="status"');
});
