/** Sign-up codes: each browser has its own, and an address gets a limited number a day (security/sign-up-codes.ts). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import worker from '../index';
import { D1UserService } from '../services/d1-user-service';
import { authStorage } from '../storage/auth-storage';
import {
	CODES_PER_DAY,
	CODES_PER_NETWORK,
	CODES_PER_SITE,
	LATE_CODES_PER_NETWORK,
	MOST_CODES_PER_DAY,
	networkOf,
	SIGN_UP_DAY_SECONDS,
	signUpIn,
	takeSignUpCode,
} from '../security/sign-up-codes';
import { TOO_MANY_CODES_TODAY } from '../ui/copy';
import { sinkKey } from '../utils/e2e-sink';
import { backgroundContext } from './helpers/background';
import { PROFILE, registerTestClients } from './helpers/clients';

const ORIGIN = 'http://localhost';
const PASSWORD = 'Some-pass-123';
const { ctx, settle } = backgroundContext();
const db = () => env.AUTH_DB;
const newEmail = () => `codes-${crypto.randomUUID().slice(0, 8)}@e2e.alummahnow.net`;
const sent = async (email: string, ip: string) => (await takeSignUpCode(db(), email, ip)) !== null;

beforeAll(async () => {
	await registerTestClients();
});
afterEach(async () => {
	await settle();
	vi.restoreAllMocks();
});

const testEnv = (extra: Record<string, unknown> = {}) =>
	({
		...(env as unknown as Env),
		ENVIRONMENT: 'development',
		OPENAUTH_ISSUER: ORIGIN,
		E2E_CODE_SINK_SECRET: 'test-sink-secret',
		RESEND_API_KEY: 're_test_unused',
		PASSWORD_IP_LIMITER: undefined,
		PASSWORD_EMAIL_LIMITER: undefined,
		SEND_CODE_LIMITER: undefined,
		...extra,
	}) as unknown as Env;

/** One browser on the sign-up page. */
async function browser(ip: string, lang: 'en' | 'ar' = 'en') {
	const jar = new Map<string, string>();
	const call = async (path: string, fields?: Record<string, string>, as = testEnv()) => {
		const headers = new Headers({ cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), Host: 'localhost', Accept: 'text/html', 'CF-Connecting-IP': ip });
		if (fields) headers.set('content-type', 'application/x-www-form-urlencoded');
		const res = await worker.fetch(new Request(new URL(path, ORIGIN), { method: fields ? 'POST' : 'GET', headers, redirect: 'manual', body: fields && new URLSearchParams(fields).toString() }), as, ctx());
		for (const c of res.headers.getSetCookie()) {
			const pair = c.split(';')[0];
			jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
		}
		return { status: res.status, headers: res.headers, html: await res.text() };
	};
	const start = await call(`/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password`);
	const path = `/password/register${new URL(start.headers.get('location')!, ORIGIN).search}${lang === 'ar' ? '&lang=ar' : ''}`;
	await call(path);
	return {
		signUp: (email: string, as?: Env) => call(path, { action: 'register', email, password: PASSWORD, repeat: PASSWORD }, as),
		resend: (as?: Env) => call(path, { action: 'register' }, as),
		verify: (code: string) => call(path, { action: 'verify', code }),
	};
}
const codeOf = async (email: string) => {
	await settle();
	return (JSON.parse((await env.AUTH_STORAGE.get(sinkKey(email)))!) as { code: string }).code;
};

describe('each browser has its own code', () => {
	it('another browser asks for codes and tries wrong ones: the first code still works', async () => {
		const email = newEmail();
		const mine = await browser('203.0.113.1');
		await mine.signUp(email);
		const code = await codeOf(email);

		const other = await browser('203.0.113.2');
		await other.signUp(email);
		await other.resend();
		const wrong = code === '000000' ? '000001' : '000000';
		for (let i = 0; i < 6; i++) await other.verify(wrong);
		// A code is only right where it was asked for
		expect((await other.verify(code)).status).not.toBe(302);

		expect((await mine.verify(code)).status).toBe(302);
	});

	it('a new code cannot be sent: the one before it still works, with the tries it had', async () => {
		const email = newEmail();
		const mine = await browser('203.0.113.9');
		const noSecret = testEnv({ E2E_CODE_SINK_SECRET: { get: async () => { throw new Error('no secret'); } } });
		await mine.signUp(email);
		const code = await codeOf(email);
		const wrong = code === '000000' ? '000001' : '000000';
		for (let i = 0; i < 3; i++) await mine.verify(wrong);
		const refused = await mine.resend(noSecret);
		expect(refused.html).toContain('send the code');
		const row = await db().prepare("SELECT attempts FROM password_codes WHERE email >= 'sign_up:' || ?1 AND email < 'sign_up:' || ?1 || ';'").bind(email).first<{ attempts: number }>();
		expect(row?.attempts).toBe(3);
		expect((await mine.verify(code)).status).toBe(302);
	});

	it('five wrong tries in one browser end its own code', async () => {
		const email = newEmail();
		const mine = await browser('203.0.113.1');
		await mine.signUp(email);
		const code = await codeOf(email);
		for (let i = 0; i < 5; i++) await mine.verify(code === '000000' ? '000001' : '000000');
		expect((await mine.verify(code)).html).toContain('This code has expired');
	});

	it('the row does not hold the cookie', async () => {
		const purpose = await signUpIn(new Request(ORIGIN, { headers: { cookie: 'a=1; oa_flow_bind=secret-value; b=2' } }));
		expect(purpose).toMatch(/^sign_up:[0-9a-f]{32}$/);
		expect(purpose).toBe(await signUpIn(new Request(ORIGIN, { headers: { cookie: 'oa_flow_bind=secret-value' } })));
		expect(purpose).not.toBe(await signUpIn(new Request(ORIGIN, { headers: { cookie: 'oa_flow_bind=another' } })));
	});
});

describe('the password of an account that signs up', () => {
	const passwordAt = (email: string) => Storage.get(authStorage(testEnv()), ['email', email, 'password']);

	it('stays when the account is made', async () => {
		const email = newEmail();
		const mine = await browser('203.0.113.3');
		await mine.signUp(email);
		expect((await mine.verify(await codeOf(email))).status).toBe(302);
		expect(await db().prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()).not.toBeNull();
		expect(await passwordAt(email)).toBeDefined();
	});

	it('an admin made an account there first: the code sent before is refused', async () => {
		const email = newEmail();
		const mine = await browser('203.0.113.4');
		await mine.signUp(email);
		const code = await codeOf(email);
		await new D1UserService({ db: db(), adapter: {} as never, legacy: authStorage(testEnv()) }).createUser('default', { email });
		expect((await mine.verify(code)).status).not.toBe(302);
		expect(await passwordAt(email)).toBeUndefined();
	});

	it('an admin makes it while another code is being sent, and that fails: the earlier code stays ended', async () => {
		const email = `real-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`;
		const real = globalThis.fetch;
		let sends = 0;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			if (new URL(new Request(input as RequestInfo).url).hostname !== 'api.resend.com') return real(input as RequestInfo, init as RequestInit);
			if (++sends === 1) return Response.json({ id: 'sent' });
			await new D1UserService({ db: db(), adapter: {} as never, legacy: authStorage(testEnv()) }).createUser('default', { email });
			return Response.json({ statusCode: 403, name: 'invalid_api_key', message: 'x' }, { status: 403 });
		});
		const mine = await browser('203.0.113.5');
		await mine.signUp(email);
		const code = await codeOf(email);
		await mine.resend();
		expect(await db().prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()).not.toBeNull();
		expect((await mine.verify(code)).status).not.toBe(302);
		expect(await passwordAt(email)).toBeUndefined();
	});
});

describe('codes a day', () => {
	it('one network gets five, and that ends nothing for another one', async () => {
		const email = newEmail();
		for (let i = 0; i < CODES_PER_NETWORK; i++) expect(await sent(email, '198.51.100.1')).toBe(true);
		for (let i = 0; i < 40; i++) expect(await sent(email, '198.51.100.1')).toBe(false);
		expect(await sent(email, '198.51.100.2')).toBe(true);
		expect(await sent(newEmail(), '198.51.100.1')).toBe(true);
	});

	it('an IPv6 /48 gets ten in all its networks, and that ends nothing for another one', async () => {
		const email = newEmail();
		let got = 0;
		for (let network = 0; network < 30; network++) if (await sent(email, `2001:db8:1:${network.toString(16)}::1`)) got++;
		expect(got).toBe(CODES_PER_SITE);
		expect(await sent(email, '2001:db8:2::1')).toBe(true);
		expect(await sent(email, '198.51.100.3')).toBe(true);
		// What was refused is not counted for its network, and one not sent is free again for the /48
		const other = newEmail();
		const first = (await takeSignUpCode(db(), other, '2001:db8:1:ff::1'))!;
		for (let network = 1; network < CODES_PER_SITE; network++) await sent(other, `2001:db8:1:${network}::1`);
		expect(await sent(other, '2001:db8:1:aa::1')).toBe(false);
		await first.giveBack();
		expect(await sent(other, '2001:db8:1:aa::1')).toBe(true);
	});

	it('after twenty in all, a network still gets two, up to the maximum', async () => {
		const email = newEmail();
		for (let i = 0; i < CODES_PER_DAY; i++) expect(await sent(email, `198.51.100.${Math.floor(i / CODES_PER_NETWORK)}`)).toBe(true);
		let more = 0;
		for (let network = 0; network < 60; network++) {
			for (let i = 0; i < LATE_CODES_PER_NETWORK + 1; i++) if (await sent(email, `203.0.113.${network}`)) more++;
			if (network === 0) expect(more).toBe(LATE_CODES_PER_NETWORK);
		}
		expect(CODES_PER_DAY + more).toBe(MOST_CODES_PER_DAY);
	});

	it('asked for at the same time: not one more', async () => {
		const email = newEmail();
		const results = await Promise.all(Array.from({ length: 30 }, () => sent(email, '198.51.100.7')));
		expect(results.filter(Boolean)).toHaveLength(CODES_PER_NETWORK);
	});

	it('one that was not sent does not count, and the next day starts again', async () => {
		const email = newEmail();
		for (let i = 0; i < 12; i++) await (await takeSignUpCode(db(), email, '198.51.100.8'))!.giveBack();
		for (let i = 0; i < CODES_PER_NETWORK; i++) expect(await sent(email, '198.51.100.8')).toBe(true);
		expect(await sent(email, '198.51.100.8')).toBe(false);
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + SIGN_UP_DAY_SECONDS * 1000 + 1000);
		expect(await sent(email, '198.51.100.8')).toBe(true);
	});

	it('one that was refused does not count either', async () => {
		const email = newEmail();
		const first = (await takeSignUpCode(db(), email, '198.51.100.10'))!;
		for (let i = 1; i < CODES_PER_NETWORK; i++) await sent(email, '198.51.100.10');
		for (let i = 0; i < 3; i++) expect(await sent(email, '198.51.100.10')).toBe(false);
		await first.giveBack();
		expect(await sent(email, '198.51.100.10')).toBe(true);
	});

	it('no address is stored, only the email it was for', async () => {
		const email = newEmail();
		await sent(email, '198.51.100.9');
		const { results } = await db().prepare('SELECT key, value FROM openauth_atomic WHERE key >= ?1 AND key < ?1 || \'~\'').bind(`sign_up_codes::${email}::`).all();
		expect(results).toHaveLength(2);
		expect(JSON.stringify(results)).not.toContain('198.51');
	});

	it.each(['en', 'ar'] as const)('the page says so, and the last code still works (%s)', async (lang) => {
		const email = newEmail();
		const mine = await browser('198.51.100.20', lang);
		await mine.signUp(email);
		for (let i = 1; i < CODES_PER_NETWORK; i++) expect((await mine.resend()).html).not.toContain(TOO_MANY_CODES_TODAY[lang]);
		const code = await codeOf(email);
		const refused = await mine.resend();
		expect(refused.status).toBe(429);
		expect(refused.html).toContain(TOO_MANY_CODES_TODAY[lang]);
		expect(await codeOf(email)).toBe(code);
		expect((await mine.verify(code)).status).toBe(302);

		const again = await browser('198.51.100.20', lang);
		expect((await again.signUp(email.replace('codes-', 'codes2-'))).status).toBe(200);
	});

	it('a test code that could not be stored does not count', async () => {
		const email = newEmail();
		const mine = await browser('198.51.100.31');
		const noSecret = testEnv({ E2E_CODE_SINK_SECRET: { get: async () => { throw new Error('no secret'); } } });
		for (let i = 0; i < 2; i++) expect((await mine.signUp(email, noSecret)).html).toContain('send the code');
		for (let i = 0; i < CODES_PER_NETWORK; i++) expect(await sent(email, '198.51.100.31')).toBe(true);
	});

	it('a send that fails does not count', async () => {
		const email = `real-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`;
		const real = globalThis.fetch;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
			new URL(new Request(input as RequestInfo).url).hostname === 'api.resend.com'
				? Response.json({ statusCode: 403, name: 'invalid_api_key', message: 'x' }, { status: 403 })
				: real(input as RequestInfo, init as RequestInit));
		const mine = await browser('198.51.100.30');
		for (let i = 0; i < 2; i++) expect((await mine.signUp(email)).html).not.toContain(TOO_MANY_CODES_TODAY.en);
		for (let i = 0; i < CODES_PER_NETWORK; i++) expect(await sent(email, '198.51.100.30')).toBe(true);
		expect(await sent(email, '198.51.100.30')).toBe(false);
	});
});

it.each([
	['203.0.113.7', '203.0.113.7'],
	['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
	['2001:0DB8:0001:0002::9', '2001:db8:1:2'],
	['2001:db8::9', '2001:db8:0:0'],
	['::1', '0:0:0:0'],
	['unknown', 'unknown'],
])('the network of %s', (ip, network) => {
	expect(networkOf(ip)).toBe(network);
});
