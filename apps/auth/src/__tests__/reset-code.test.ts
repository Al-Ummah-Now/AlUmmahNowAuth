/**
 * Forgot password, through the real Worker: every address gets the same answer. The code is looked
 * up and sent after the answer, a failed send is reported to the admin Errors page, and the page
 * says what to do when no email comes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import worker from '../index';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { resetErrorReporter } from '../errors/report';
import { createSendCodeHandler, type UserServiceLike } from '../handlers/auth-handlers';
import { MAX_CODE_ATTEMPTS } from '../security/password-attempts';
import { CODES_PER_DAY, CODES_PER_NETWORK, LATE_CODES_PER_NETWORK, MOST_CODES_PER_DAY, takeResetCode, takeSignUpCode } from '../security/sign-up-codes';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { FIELD_ERRORS, RESET_CODE_NOTE } from '../ui/copy';
import { backgroundContext } from './helpers/background';
import { PROFILE, registerTestClients } from './helpers/clients';
import { fakeLimiter } from './helpers/fake-limiter';

const ORIGIN = 'http://localhost';
const INGEST = 'https://ingest.test/internal/errors';
const { ctx, settle } = backgroundContext();
const testEnv = (extra: Record<string, unknown> = {}) =>
	({
		...(env as unknown as Env),
		ENVIRONMENT: 'development',
		OPENAUTH_ISSUER: ORIGIN,
		RESEND_API_KEY: 're_test_unused',
		ERRORS_INGEST_URL: INGEST,
		INTERNAL_API_KEY: 'internal-key',
		PASSWORD_IP_LIMITER: undefined,
		PASSWORD_EMAIL_LIMITER: undefined,
		SEND_CODE_LIMITER: undefined,
		...extra,
	}) as unknown as Env;

/** What Resend answers; the codes it was asked to send, and what the Errors page was told. */
let resend: () => Response | Promise<Response>;
let sent: { to: string; code: string }[];
let reports: string[];
const accepted = () => Response.json({ id: 'email-1' });
const failures = {
	'an outage': () => Response.json({ statusCode: 500, name: 'internal_server_error', message: 'Internal server error' }, { status: 500 }),
	'a refused key': () => Response.json({ statusCode: 401, name: 'validation_error', message: 'API key is invalid' }, { status: 401 }),
	'a refused address': () => Response.json({ statusCode: 422, name: 'validation_error', message: 'Invalid `to` field.' }, { status: 422 }),
};

beforeAll(async () => {
	await registerTestClients();
});
beforeEach(async () => {
	await env.AUTH_DB.prepare('DELETE FROM password_codes').run();
	resetErrorReporter();
	resend = accepted;
	sent = [];
	reports = [];
	const real = globalThis.fetch;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input as RequestInfo, init as RequestInit);
		if (request.url === INGEST) {
			reports.push(await request.text());
			return new Response(null, { status: 202 });
		}
		if (new URL(request.url).hostname !== 'api.resend.com') return real(input as RequestInfo, init as RequestInit);
		const body = (await request.json()) as { to: string | string[]; text: string };
		sent.push({ to: String(body.to), code: /\b\d{6}\b/.exec(body.text)![0] });
		return resend();
	});
});
afterEach(async () => {
	await settle();
	vi.restoreAllMocks();
});

const newEmail = (kind: string) => `${kind}-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`;
async function withAccount() {
	const email = newEmail('a');
	await Storage.set(CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE }), ['email', email, 'password'], await ScryptHasher().hash('Original-pass-123'));
	return email;
}
const withoutAccount = async () => newEmail('b');

async function open(lang: 'en' | 'ar' = 'en', page: 'change' | 'register' = 'change', ip?: string) {
	const jar = new Map<string, string>();
	const call = async (path: string, init: RequestInit = {}, e = testEnv()) => {
		const headers = new Headers(init.headers);
		headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
		headers.set('Host', 'localhost');
		headers.set('Accept', 'text/html');
		if (ip) headers.set('CF-Connecting-IP', ip);
		const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: 'manual' }), e, ctx());
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
		}
		return res;
	};
	const start = await call(`/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password`);
	const path = `/password/${page}${new URL(start.headers.get('location')!, ORIGIN).search}${lang === 'ar' ? '&lang=ar' : ''}`;
	await (await call(path)).text();
	return (fields: Record<string, string>, e?: Env) =>
		call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }, e);
}

/** The whole answer: status, headers (cookies by name and length) and page, without this request's own ids. */
async function answer(res: Response, email: string) {
	const headers = [...res.headers].filter(([k]) => !['set-cookie', 'server-timing', 'x-request-id'].includes(k)).map(([k, v]) => `${k}: ${v}`);
	const cookies = res.headers.getSetCookie().map((c) => `${c.slice(0, c.indexOf('='))} ${c.length}`);
	const page = (await res.text())
		.replaceAll(email, 'EMAIL')
		.replace(/auth_flow=[^"&]+/g, 'auth_flow=F')
		.replace(/data-fanous-street-variant="[^"]*"/g, '')
		.replace(/nonce="[^"]*"/g, '');
	const timings = (res.headers.get('server-timing') ?? '').replace(/;dur=[\d.]+/g, '').replace(/;desc="[^"]*"/g, '');
	return { status: res.status, headers, cookies, page, timings };
}

/** One person's whole visit: ask, ask again, then one try more than a code allows. */
async function visit(email: string, lang: 'en' | 'ar') {
	const post = await open(lang);
	const answers = [await answer(await post({ action: 'code', email }), email)];
	await settle();
	answers.push(await answer(await post({ action: 'code', email, resend: '1' }), email));
	await settle();
	// Never the code of this visit
	const used = sent.filter((s) => s.to === email).map((s) => s.code);
	const wrong = ['000000', '000001', '000002'].find((c) => !used.includes(c))!;
	for (let i = 0; i <= MAX_CODE_ATTEMPTS; i++) answers.push(await answer(await post({ action: 'verify', code: wrong }), email));
	return answers;
}

/** The database, telling `seen` each statement first. */
function watchSql(seen: (sql: string) => void) {
	return new Proxy(env.AUTH_DB, {
		get(target, key) {
			const value = Reflect.get(target, key);
			if (key === 'prepare') return (sql: string) => (seen(sql), target.prepare(sql));
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

type Answer = Awaited<ReturnType<typeof answer>>;
/** Line by line, so a difference is readable. */
function expectSame(got: Answer[], want: Answer[]) {
	const lines = (all: Answer[]) => all.map((a) => ({ ...a, page: a.page.split(/(?=<)/) }));
	expect(lines(got)).toEqual(lines(want));
}

describe('every address gets the same answers', () => {
	it.each(['en', 'ar'] as const)('with an account, without one, and when sending fails (%s)', async (lang) => {
		const known = await visit(await withAccount(), lang);
		expect(sent).toHaveLength(2);
		expect(known[0].status).toBe(200);
		expect(known[0].page).toContain('name="code"');
		expect(known[0].page).toContain(RESET_CODE_NOTE[lang].help);

		expectSame(await visit(await withoutAccount(), lang), known);
		expect(sent).toHaveLength(2);

		for (const failure of Object.values(failures)) {
			resend = failure;
			expectSame(await visit(await withAccount(), lang), known);
		}
	}, 60_000);

	it('the limit on codes answers the same', async () => {
		const [known, unknown] = await Promise.all(
			[await withAccount(), await withoutAccount()].map(async (email) => {
				const post = await open();
				return answer(await post({ action: 'code', email }, testEnv({ SEND_CODE_LIMITER: fakeLimiter(0) })), email);
			}),
		);
		expect(known.status).toBe(429);
		expectSame([unknown], [known]);
		await settle();
		expect(sent).toEqual([]);
	});

	it.each([['with', withAccount], ['without', withoutAccount]] as const)('nothing about the address is looked up before the answer is ready (%s an account)', async (_name, address) => {
		const email = await address();
		const asked: string[] = [];
		const db = watchSql((sql) => void asked.push(sql));
		const answered = Promise.withResolvers<void>();
		const url = new URL(`${ORIGIN}/password/change`);
		const sendCode = createSendCodeHandler(
			{ getUserByEmail: async () => null, createUser: vi.fn(), updateLastLogin: vi.fn() } as unknown as UserServiceLike,
			{ request: new Request(url, { method: 'POST' }), env: testEnv({ AUTH_DB: db }), ctx: ctx(), requestId: 'reset', url, answered: answered.promise },
			CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE }),
		);
		await expect(sendCode(email, '123456')).resolves.toBeUndefined();
		await scheduler.wait(20);
		expect(asked).toEqual([]);
		expect(sent).toEqual([]);
		answered.resolve();
		await settle();
		expect(asked.length).toBeGreaterThan(1);
		expect(sent).toHaveLength(address === withAccount ? 1 : 0);
	});

	it('the page does not wait for a slow send', async () => {
		const slow = Promise.withResolvers<Response>();
		resend = () => slow.promise;
		const email = await withAccount();
		const res = await (await open())({ action: 'code', email });
		expect(await res.text()).toContain('name="code"');
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		slow.resolve(accepted());
	});
});

it.each([['with', withAccount], ['without', withoutAccount]] as const)('the code\'s row is written before anything about the address is read (%s an account)', async (_name, address) => {
	const email = await address();
	const asked: string[] = [];
	await (await open())({ action: 'code', email }, testEnv({ AUTH_DB: watchSql((sql) => void (/password_codes|FROM users/.test(sql) && asked.push(sql.trim().slice(0, 26)))) }));
	await settle();
	expect(asked[0]).toBe('INSERT INTO password_codes');
	expect(asked.length).toBeGreaterThan(1);
});

it('Forgot password for an address in the middle of signing up leaves that code working', async () => {
	const email = await withoutAccount();
	const signUp = await open('en', 'register');
	await signUp({ action: 'register', email, password: 'Sign-up-pass-1', repeat: 'Sign-up-pass-1' });
	const { code } = sent.find((s) => s.to === email)!;
	for (let round = 0; round < 4; round++) {
		const reset = await open();
		await reset({ action: 'code', email });
		await settle();
		for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) await reset({ action: 'verify', code: code === '000000' ? '000001' : '000000' });
	}
	const done = await signUp({ action: 'verify', code });
	expect(await done.text()).not.toContain('name="code"');
	expect(await Storage.get(CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE }), ['email', email, 'password'])).toBeDefined();
}, 60_000);

describe('a code that could not be sent', () => {
	it.each(['an outage', 'a refused key'] as const)('%s is one item on the Errors page, without the address', async (name) => {
		resend = failures[name];
		const email = await withAccount();
		await (await open())({ action: 'code', email });
		await settle();
		expect(reports).toHaveLength(1);
		expect(reports[0]).toContain('auth-email-delivery:');
		expect(reports[0]).not.toContain(email);
	});

	it('a failed look-up is reported too', async () => {
		const db = watchSql((sql) => {
			if (/FROM users WHERE lower\(email\)/.test(sql)) throw new Error('D1 is down');
		});
		const email = await withAccount();
		const res = await (await open())({ action: 'code', email }, testEnv({ AUTH_DB: db }));
		expect(res.status).toBe(200);
		await settle();
		expect(reports).toHaveLength(1);
		expect(reports[0]).toContain('D1 is down');
		expect(reports[0]).not.toContain(email);
	});
});

describe('the code page', () => {
	it.each(['en', 'ar'] as const)('names the address, says what to do, and "Resend code" says a new one is on its way (%s)', async (lang) => {
		const email = await withAccount();
		const post = await open(lang);
		const note = (html: string) => /<div data-aun-code-note><p>(.*?)<\/p><p>(.*?)<\/p><\/div>/s.exec(html)?.slice(1);
		const address = `<bdi dir="ltr"><strong>${email}</strong></bdi>`;
		const t = RESET_CODE_NOTE[lang];
		const first = await (await post({ action: 'code', email })).text();
		expect(note(first)).toEqual([t.sent(address), t.help]);
		expect(first).toContain('<input type="hidden" name="resend" value="1"/>');
		await settle();
		expect(note(await (await post({ action: 'code', email, resend: '1' })).text())).toEqual([t.resent(address), t.help]);
		await settle();
		// The newest code opens the new-password step; the first one does not
		expect(await (await post({ action: 'verify', code: sent[0].code })).text()).toContain('name="code"');
		const next = await (await post({ action: 'verify', code: sent[1].code })).text();
		expect(next).toContain('name="repeat"');
		expect(next).not.toContain('data-aun-code-note');
	});

	it('an empty or incomplete code does not use up a try', async () => {
		const email = await withAccount();
		const post = await open();
		await post({ action: 'code', email });
		await settle();
		for (let i = 0; i <= MAX_CODE_ATTEMPTS; i++) expect(await (await post({ action: 'verify', code: '123' })).text()).toContain(FIELD_ERRORS.en.codeIncomplete);
		expect(await (await post({ action: 'verify', code: sent[0].code })).text()).toContain('name="repeat"');
	});
});

describe('codes a day', () => {
	const HERE = '198.51.100.1';
	const ask = async (email: string, ip = HERE) => {
		await (await (await open('en', 'change', ip))({ action: 'code', email })).text();
		await settle();
	};
	const uses = async (email: string, times: number, network: string) => {
		let got = 0;
		for (let i = 0; i < times; i++) if (await takeResetCode(env.AUTH_DB, email, network)) got++;
		return got;
	};

	it.each(['en', 'ar'] as const)('after the last one: no email, the same answers with and without an account, and the code sent before still works (%s)', async (lang) => {
		const visits = [];
		for (const email of [await withAccount(), await withoutAccount()]) {
			const post = await open(lang, 'change', HERE);
			const answers = [];
			for (let i = 0; i < CODES_PER_NETWORK + 3; i++) {
				answers.push(await answer(await post({ action: 'code', email, ...(i && { resend: '1' }) }), email));
				await settle();
			}
			const codes = sent.filter((s) => s.to === email).map((s) => s.code);
			const wrong = ['000000', '000001', '000002', '000003', '000004', '000005'].find((c) => !codes.includes(c))!;
			answers.push(await answer(await post({ action: 'verify', code: wrong }), email));
			visits.push({ post, answers, codes });
		}
		const [known, unknown] = visits;
		expectSame(unknown.answers, known.answers);
		expect(known.codes).toHaveLength(CODES_PER_NETWORK);
		expect(unknown.codes).toEqual([]);
		// Asking again is answered as before (the flow's cookie grows with each code, for every address)
		expectSame([{ ...known.answers.at(-2)!, cookies: [] }], [{ ...known.answers[1], cookies: [] }]);
		expect(await (await known.post({ action: 'verify', code: known.codes.at(-1)! })).text()).toContain('name="repeat"');
	}, 60_000);

	it('asked for at the same time: not one more', async () => {
		const email = await withAccount();
		const got = await Promise.all(Array.from({ length: 30 }, () => takeResetCode(env.AUTH_DB, email, HERE)));
		expect(got.filter(Boolean)).toHaveLength(CODES_PER_NETWORK);
	});

	it('somebody else asks again and again: whoever has the address still gets a code', async () => {
		const email = await withAccount();
		expect(await uses(email, 40, '203.0.113.1')).toBe(CODES_PER_NETWORK);
		await ask(email);
		expect(sent).toHaveLength(1);
		// Also when they come from many networks
		for (let network = 2; network < 20; network++) await uses(email, 6, `203.0.113.${network}`);
		for (let i = 0; i < LATE_CODES_PER_NETWORK; i++) await ask(email, '198.51.100.2');
		expect(sent).toHaveLength(1 + LATE_CODES_PER_NETWORK);
	});

	it('sign-up codes and reset codes do not use up each other', async () => {
		const email = await withAccount();
		await uses(email, 6, HERE);
		expect(await takeSignUpCode(env.AUTH_DB, email, HERE)).not.toBeNull();
		const other = await withAccount();
		for (let i = 0; i < 6; i++) await takeSignUpCode(env.AUTH_DB, other, HERE);
		expect(await takeResetCode(env.AUTH_DB, other, HERE)).not.toBeNull();
	});

	it.each([['with', withAccount], ['without', withoutAccount]] as const)('the most a day is one item on the Errors page, without the address (%s an account)', async (_name, address) => {
		const email = await address();
		let total = 0;
		for (let network = 0; total < MOST_CODES_PER_DAY - 1; network++) {
			total += await uses(email, total < CODES_PER_DAY ? CODES_PER_NETWORK : Math.min(LATE_CODES_PER_NETWORK, MOST_CODES_PER_DAY - 1 - total), `203.0.113.${network}`);
		}
		expect(reports).toEqual([]);
		await ask(email);
		const last = sent.length;
		expect(last).toBe(address === withAccount ? 1 : 0);
		expect(reports).toHaveLength(1);
		expect(reports[0]).toContain('auth-reset-codes-day');
		expect(reports[0]).not.toContain(email);
		resetErrorReporter();
		await ask(email, '198.51.100.9');
		expect(sent).toHaveLength(last);
		expect(reports).toHaveLength(1);
	});
});
