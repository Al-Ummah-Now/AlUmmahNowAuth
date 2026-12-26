/**
 * The rule for a new password (security/password-input.ts), through the real Worker on every page
 * that sets one: sign-up, "Add a password" and Forgot password. A refused password is explained at
 * the box and costs nothing: the step, the confirmed code and the sign-in count stay as they were.
 * Signing in never checks the rule.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import worker from '../index';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, newPasswordProblem, type NewPasswordProblem } from '../security/password-input';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { FIELD_ERRORS, PASSWORD_HINT } from '../ui/copy';
import { backgroundContext } from './helpers/background';
import { PROFILE, registerTestClients } from './helpers/clients';

const ORIGIN = 'http://localhost';
const { ctx, settle } = backgroundContext();
const testEnv = () =>
	({
		...(env as unknown as Env),
		ENVIRONMENT: 'development',
		OPENAUTH_ISSUER: ORIGIN,
		RESEND_API_KEY: 're_test_unused',
		PASSWORD_IP_LIMITER: undefined,
		PASSWORD_EMAIL_LIMITER: undefined,
		SEND_CODE_LIMITER: undefined,
	}) as unknown as Env;

let sent: { to: string; code: string }[];
beforeAll(async () => {
	await registerTestClients();
});
beforeEach(() => {
	sent = [];
	const real = globalThis.fetch;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input as RequestInfo, init as RequestInit);
		if (new URL(request.url).hostname !== 'api.resend.com') return real(input as RequestInfo, init as RequestInit);
		const body = (await request.json()) as { to: string | string[]; text: string };
		sent.push({ to: String(body.to), code: /\b\d{6}\b/.exec(body.text)![0] });
		return Response.json({ id: 'email-1' });
	});
});
afterEach(async () => {
	await settle();
	vi.restoreAllMocks();
});

const storage = () => CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE });
const saved = (email: string) => Storage.get<never>(storage(), ['email', email, 'password']);
const signInFailures = async (email: string) => (await env.AUTH_DB.prepare('SELECT failures FROM password_login_attempts WHERE email = ?').bind(email).first<number>('failures')) ?? 0;
const codeRow = (email: string) => env.AUTH_DB.prepare('SELECT * FROM password_codes WHERE email = ?').bind(email).first();
const newEmail = () => `rule-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`;
async function withPassword(password: string) {
	const email = newEmail();
	await Storage.set(storage(), ['email', email, 'password'], await ScryptHasher().hash(password));
	return email;
}
async function withoutPassword() {
	const email = newEmail();
	await env.AUTH_DB.prepare("INSERT INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?1, 'default', ?2, 'active', ?3, ?3)").bind(`usr_${crypto.randomUUID()}`, email, Date.now()).run();
	return email;
}

async function open(page: string, lang: 'en' | 'ar', extra = '') {
	const jar = new Map<string, string>();
	const call = async (path: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
		headers.set('Host', 'localhost');
		headers.set('Accept', 'text/html');
		const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: 'manual' }), testEnv(), ctx());
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
		}
		return { status: res.status, html: await res.text() };
	};
	const start = await worker.fetch(new Request(`${ORIGIN}/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password`, { headers: { Host: 'localhost' }, redirect: 'manual' }), testEnv(), ctx());
	for (const c of start.headers.getSetCookie()) jar.set(c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1).split(';')[0]);
	const path = `/password/${page}${new URL(start.headers.get('location')!, ORIGIN).search}${lang === 'ar' ? '&lang=ar' : ''}${extra}`;
	const { html } = await call(path);
	return { html, post: (fields: Record<string, string>) => call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }) };
}

const tag = (html: string) => /<input\b[^>]*name="password"[^>]*>/.exec(html)![0];
const hinted = (html: string, lang: 'en' | 'ar') => html.includes(`<p id="aun-password-hint" data-aun-field-hint>${PASSWORD_HINT[lang]}</p>`);
const errorAt = (html: string) => /<input\b[^>]*name="password"[^>]*>\s*<\/span>\s*<p id="aun-password-error" data-aun-field-error role="alert">([^<]*)<\/p>/.exec(html)?.[1];
const ABOVE = '<div data-component="form-alert"';

type Browser = Awaited<ReturnType<typeof open>>;
interface NewPasswordPage {
	/** How OpenAuth answers a form it shows again: 200 on sign-up, 400 on Forgot password. */
	again: number;
	/** The page with the box for a new password, for a fresh address. */
	start: (lang: 'en' | 'ar') => Promise<{ html: string; email: string; send: (password: string, repeat?: string) => ReturnType<Browser['post']>; finish: () => Promise<unknown> }>;
}
const signUp = (extra: string, address: () => Promise<string>): NewPasswordPage => ({
	again: 200,
	start: async (lang) => {
		const email = await address();
		const { html, post } = await open('register', lang, extra);
		return {
			html,
			email,
			send: (password, repeat = password) => post({ action: 'register', email, password, repeat }),
			finish: () => post({ action: 'verify', code: sent.find((s) => s.to === email)!.code }),
		};
	},
});
const forgot = (address: () => Promise<string>): NewPasswordPage => ({
	again: 400,
	start: async (lang) => {
		const email = await address();
		const { post } = await open('change', lang);
		await post({ action: 'code', email });
		await settle();
		const { html } = await post({ action: 'verify', code: sent.find((s) => s.to === email)!.code });
		return { html, email, send: (password, repeat = password) => post({ action: 'update', password, repeat }), finish: async () => {} };
	},
});
const PAGES: Record<string, NewPasswordPage> = {
	'sign-up': signUp('', async () => newEmail()),
	'Add a password': signUp('&setup=1', withoutPassword),
	'Forgot password': forgot(() => withPassword('Original-pass-123')),
	'Forgot password, no password yet': forgot(withoutPassword),
};
const REFUSED: [string, string, NewPasswordProblem][] = [
	['7 characters', 'abcdefg', 'passwordShort'],
	['only spaces', ' '.repeat(12), 'passwordBlank'],
	['more than can be read', 'a'.repeat(MAX_PASSWORD_LENGTH + 1), 'passwordLong'],
];

describe.each(Object.entries(PAGES))('%s', (_, page) => {
	it.each(['en', 'ar'] as const)('says the rule before typing and explains a refused password at the box (%s)', async (lang) => {
		const { html, email, send, finish } = await page.start(lang);
		expect(hinted(html, lang)).toBe(true);
		expect(tag(html)).toContain('aria-describedby="aun-password-hint"');
		expect(errorAt(html)).toBeUndefined();
		const before = { password: await saved(email), code: await codeRow(email), emails: sent.length };

		for (const [name, password, problem] of REFUSED) {
			const res = await send(password);
			expect(res.status, name).toBe(page.again);
			expect(errorAt(res.html), name).toBe(FIELD_ERRORS[lang][problem]);
			expect(tag(res.html), name).toMatch(/aria-invalid="true"/);
			expect(tag(res.html), name).toMatch(/aria-describedby="aun-password-error"/);
			expect(tag(res.html), name).toMatch(/\sautofocus/);
			expect(res.html.match(/\sautofocus/g), name).toHaveLength(1);
			expect(hinted(res.html, lang), name).toBe(true);
			expect(res.html, name).not.toContain(ABOVE);
			expect(res.html, name).not.toContain('aaaaaaaa');
		}
		// Nothing was saved, sent, used up or counted
		await settle();
		expect({ password: await saved(email), code: await codeRow(email), emails: sent.length }).toEqual(before);
		expect(await signInFailures(email)).toBe(0);

		// The same step goes on with a password that fits: exactly the least, spaces allowed
		await send('ab cd ef');
		await finish();
		expect(await ScryptHasher().verify('ab cd ef', (await saved(email))!)).toBe(true);
	});
});

it('two different passwords keep the normal message, and the rule stays under the box', async () => {
	const { send } = await PAGES['sign-up'].start('en');
	const { html } = await send('long enough 1', 'long enough 2');
	expect(html).toContain(ABOVE);
	expect(errorAt(html)).toBeUndefined();
	expect(hinted(html, 'en')).toBe(true);
});

it('an address with an account and a short password gets the answer every address gets', async () => {
	const answer = async (email: string) => {
		const { post } = await open('register', 'en');
		const { status, html } = await post({ action: 'register', email, password: 'short', repeat: 'short' });
		return { status, error: errorAt(html), size: html.replaceAll(email, '').replace(/auth_flow=[^"&]+/g, '').replace(/nonce="[^"]*"/g, '').length };
	};
	const known = await answer(await withPassword('Original-pass-123'));
	const unknown = await answer(newEmail());
	expect(known.error).toBe(FIELD_ERRORS.en.passwordShort);
	expect({ ...known, size: 0 }).toEqual({ ...unknown, size: 0 });
});

describe('signing in', () => {
	it('works with an older password shorter than the rule', async () => {
		const email = await withPassword('abc');
		const { html, post } = await open('authorize', 'en');
		expect(hinted(html, 'en')).toBe(false);
		const { status, html: after } = await post({ email, password: 'abc' });
		expect(status === 302 || (status === 200 && !after.includes('name="password"'))).toBe(true);
		expect(await signInFailures(email)).toBe(0);
	});

	it('a wrong short password keeps the normal answer', async () => {
		const { post } = await open('authorize', 'en');
		const { status, html } = await post({ email: await withPassword('Original-pass-123'), password: 'abc' });
		expect(status).toBe(401);
		expect(html).toContain(ABOVE);
		expect(errorAt(html)).toBeUndefined();
	});
});

describe('the rule counts characters as people see them', () => {
	it.each<[string, string, NewPasswordProblem | undefined]>([
		['7 letters', 'abcdefg', 'passwordShort'],
		['8 letters', 'abcdefgh', undefined],
		['no capitals, digits or symbols needed', 'aaaaaaaa', undefined],
		['spaces inside and around count', ' ab cd  ', undefined],
		['one letter among spaces', '       a', undefined],
		['7 Arabic letters with vowel marks', 'مَرْحَبًاكَم', 'passwordShort'],
		['8 Arabic letters with vowel marks', 'سَلَامٌعَلَيْك', undefined],
		['7 letters written with a separate accent', 'e\u0301'.repeat(7), 'passwordShort'],
		['8 letters written with a separate accent', 'e\u0301'.repeat(8), undefined],
		['7 family emoji (77 UTF-16 units)', '👨‍👩‍👧‍👦'.repeat(7), 'passwordShort'],
		['8 emoji', '🌙'.repeat(8), undefined],
		['marks nobody sees do not count', 'abc' + '\u200b\u200f'.repeat(5), 'passwordShort'],
		['only spaces', '        ', 'passwordBlank'],
		['only other spaces', '\u00a0\u2003\u3000\t'.repeat(3), 'passwordBlank'],
		['only marks nobody sees', '\u200b'.repeat(9), 'passwordBlank'],
		['the longest', 'a'.repeat(MAX_PASSWORD_LENGTH), undefined],
		['one more', 'a'.repeat(MAX_PASSWORD_LENGTH + 1), 'passwordLong'],
	])('%s', (_, password, expected) => {
		expect(newPasswordProblem(password)).toBe(expected);
	});

	it('the pages name the same number', () => {
		expect(MIN_PASSWORD_LENGTH).toBe(8);
		expect(PASSWORD_HINT).toEqual({ en: 'At least 8 characters', ar: '٨ أحرف على الأقل' });
		expect(FIELD_ERRORS.en.passwordShort).toContain('at least 8 characters');
		expect(FIELD_ERRORS.ar.passwordShort).toContain('٨ أحرف');
	});
});
