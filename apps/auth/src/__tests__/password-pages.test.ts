/**
 * The password pages as people use them (ui/password-pages.ts), through the real Worker: the typed
 * email stays after an error, every password box gets a show/hide button, and the sign-up code page
 * can send a new code within the existing limits.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import worker from '../index';
import { backgroundContext } from './helpers/background';
import { registerTestClients, PROFILE } from './helpers/clients';
import { sinkKey } from '../utils/e2e-sink';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { TEST_SECRETS, TEST_SITE_KEYS } from '../security/turnstile';
import { keepTypedEmail, MAX_TYPED_EMAIL, typedEmail } from '../ui/password-pages';
import { CODE_RESENT, PASSWORD_TOGGLE } from '../ui/copy';
import { PREVIEW_PAGES, renderPreview } from '../themes/preview';
import { BUILTIN_IDS, builtinPackage, compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { compileTheme } from '../../../../packages/ui/src/auth-theme/compile.ts';

const ORIGIN = 'http://localhost';
const SINK_SECRET = 'test-sink-secret';
type Jar = Map<string, string>;
type Page = 'authorize' | 'register' | 'change';

function testEnv(extra: Record<string, unknown> = {}): Env {
	return {
		...(env as unknown as Env),
		ENVIRONMENT: 'development',
		OPENAUTH_ISSUER: ORIGIN,
		E2E_CODE_SINK_SECRET: SINK_SECRET,
		RESEND_API_KEY: 're_test_unused',
		PASSWORD_IP_LIMITER: undefined,
		PASSWORD_EMAIL_LIMITER: undefined,
		SEND_CODE_LIMITER: undefined,
		...extra,
	} as unknown as Env;
}
const turnstile = { TURNSTILE_MODE: 'enforce', TURNSTILE_SITE_KEY: TEST_SITE_KEYS.pass, TURNSTILE_SECRET: TEST_SECRETS.pass };
const refuse = { limit: async () => ({ success: false }) };
const { ctx, settle } = backgroundContext();

async function call(e: Env, path: string, jar: Jar, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
	headers.set('CF-Connecting-IP', '198.51.100.7');
	headers.set('Host', 'localhost');
	headers.set('Accept', 'text/html');
	const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: 'manual' }), e, ctx());
	for (const c of res.headers.getSetCookie()) {
		const [pair] = c.split(';');
		const i = pair.indexOf('=');
		jar.set(pair.slice(0, i), pair.slice(i + 1));
	}
	return res;
}

async function open(e: Env, page: Page, lang?: 'ar') {
	const jar: Jar = new Map();
	const authorize = await call(e, `/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password`, jar);
	const query = new URL(authorize.headers.get('location')!, ORIGIN).search + (lang ? `&lang=${lang}` : '');
	const path = `/password/${page}${query}`;
	const first = await call(e, path, jar);
	const html = await first.text();
	const post = async (fields: Record<string, string> | [string, string][], as = e) => {
		const res = await call(as, path, jar, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(fields).toString(),
		});
		return { res, html: await res.text() };
	};
	return { html, post, jar, path };
}

const decode = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** The email box's value, decoded as a browser does. */
function emailBox(html: string): string | null {
	const tag = /<input\b(?=[^>]*type="email")(?=[^>]*name="email")[^>]*>/.exec(html)?.[0];
	const value = tag && /\svalue="([^"]*)"/.exec(tag)?.[1];
	return value === undefined || value === '' ? null : decode(value);
}

async function createAccount(email: string, password: string) {
	await Storage.set(CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE }), ['email', email, 'password'], await ScryptHasher().hash(password));
}
const sinkCode = async (email: string) => {
	await settle();
	const raw = await env.AUTH_STORAGE.get(sinkKey(email));
	return raw ? (JSON.parse(raw) as { code: string }).code : null;
};
const newEmail = () => `form-${crypto.randomUUID().slice(0, 8)}@e2e.alummahnow.net`;
const PASSWORD = 'Some-pass-123';
const signUp = (email: string) => ({ action: 'register', email, password: PASSWORD, repeat: PASSWORD });

beforeAll(async () => {
	await registerTestClients();
});
beforeEach(async () => {
	await env.AUTH_DB.prepare('DELETE FROM password_codes').run();
	await env.AUTH_DB.prepare('DELETE FROM password_login_attempts').run();
});

describe('the typed email stays after an error', () => {
	const fields: Record<Page, (email: string) => Record<string, string>> = {
		authorize: (email) => ({ email, password: PASSWORD }),
		register: signUp,
		change: (email) => ({ action: 'code', email }),
	};

	for (const page of ['authorize', 'register', 'change'] as const) {
		for (const lang of [undefined, 'ar'] as const) {
			it(`${page} (${lang ?? 'en'}): an invalid email, a throttled post`, async () => {
				const e = testEnv();
				const { post } = await open(e, page, lang);
				const invalid = await post(fields[page]('abc@x'));
				expect(invalid.html).toContain(`lang="${lang ?? 'en'}"`);
				expect(emailBox(invalid.html)).toBe('abc@x');

				const throttled = await post(fields[page]('Person@Example.com'), testEnv({ PASSWORD_IP_LIMITER: refuse }));
				expect(throttled.res.status).toBe(429);
				expect(emailBox(throttled.html)).toBe('Person@Example.com');
			});
		}
	}

	it('a wrong password, and an email that is taken', async () => {
		const email = newEmail();
		await createAccount(email, PASSWORD);
		const signIn = await open(testEnv(), 'authorize');
		const wrong = await signIn.post({ email, password: 'not-this-secret' });
		expect(wrong.res.status).toBe(401);
		expect(emailBox(wrong.html)).toBe(email);
		expect(wrong.html).not.toContain('not-this-secret');
		const register = await open(testEnv(), 'register');
		expect(emailBox((await register.post(signUp(email))).html)).toBe(email);
	});

	it('a failed human check', async () => {
		for (const page of ['register', 'change'] as const) {
			const { post } = await open(testEnv(turnstile), page);
			const { res, html } = await post(fields[page]('person@example.com'));
			expect(res.status).toBe(400);
			expect(emailBox(html)).toBe('person@example.com');
		}
	});

	it.each([
		`"><script>alert(1)</script>@x`,
		`a"b'<i>&amp;@x`,
		`</form><img src=x onerror=alert(1)>@x`,
		`</body></head><input name="code">`,
	])('text that looks like markup stays text, with every later page step on: %s', async (typed) => {
		for (const page of ['authorize', 'register', 'change'] as const) {
			const { post } = await open(testEnv(turnstile), page);
			const { html } = await post(fields[page](typed));
			expect(emailBox(html)).toBe(typed);
			expect(html).not.toContain('<script>alert(1)');
			expect(html).not.toContain('<img src=x');
			expect(html).not.toContain('<input name="code">');
		}
	});

	it('over-long text is cut to what an address can be', async () => {
		const { post } = await open(testEnv(), 'authorize');
		const { html } = await post({ email: `${'a'.repeat(5000)}@example.com`, password: PASSWORD });
		expect(emailBox(html)).toBe('a'.repeat(MAX_TYPED_EMAIL));
		const form = new FormData();
		form.set('email', `${'a'.repeat(MAX_TYPED_EMAIL - 1)}😀`);
		expect(typedEmail(form)!.isWellFormed()).toBe(true);
	});

	it('repeated email fields are ambiguous: none is shown', async () => {
		const { post } = await open(testEnv(), 'authorize');
		const { html } = await post([['email', 'one@example.com'], ['email', 'two@example.com'], ['password', PASSWORD]]);
		expect(emailBox(html)).toBeNull();
	});

	it('leaves redirects, other content and the reset page\'s own hidden email alone', async () => {
		const redirect = new Response(null, { status: 302, headers: { Location: '/x', 'Content-Type': 'text/html' } });
		expect(keepTypedEmail(redirect, 'a@x')).toBe(redirect);
		const json = Response.json({});
		expect(keepTypedEmail(json, 'a@x')).toBe(json);
		const hidden = '<input type="hidden" name="email" value="real@example.com"/>';
		expect(await keepTypedEmail(new Response(hidden, { headers: { 'Content-Type': 'text/html' } }), 'a@x').text()).toBe(hidden);
	});
});

describe('show/hide password', () => {
	it('every password box is wrapped, in both languages; the button exists only in the script', async () => {
		for (const [page, boxes] of [['authorize', 1], ['register', 2]] as const) {
			for (const lang of [undefined, 'ar'] as const) {
				const { html } = await open(testEnv(), page, lang);
				expect(html.match(/<span data-aun-password><input\b[^>]*type="password"[^>]*><\/span>/g)).toHaveLength(boxes);
				expect(html).toContain(PASSWORD_TOGGLE[lang ?? 'en'].password.show);
				expect(html).toContain(PASSWORD_TOGGLE[lang ?? 'en'].repeat.hide);
				const outsideScripts = html.split('<script').map((part, i) => (i ? part.slice(part.indexOf('</script>')) : part)).join('');
				expect(outsideScripts).not.toContain(PASSWORD_TOGGLE[lang ?? 'en'].password.show);
			}
		}
	});

	it('both boxes of the new-password page; none on a page without a password', async () => {
		const email = newEmail();
		await createAccount(email, PASSWORD);
		const { html, post } = await open(testEnv(), 'change');
		expect(html).not.toContain('data-aun-password');
		const code = await post({ action: 'code', email });
		expect(code.html).not.toContain('data-aun-password');
		const update = await post({ action: 'verify', code: (await sinkCode(email))! });
		expect(update.html.match(/<span data-aun-password>/g)).toHaveLength(2);
	});
});

describe('Resend code on the sign-up code page', () => {
	it.each([undefined, 'ar'] as const)('sends a new code, says so, and only the new code works (%s)', async (lang) => {
		const email = newEmail();
		const { post } = await open(testEnv(), 'register', lang);
		const first = await post(signUp(email));
		expect(first.html).toContain('data-aun-resend');
		expect(first.html).not.toContain(CODE_RESENT[lang ?? 'en']);
		const oldCode = (await sinkCode(email))!;

		const again = await post({ action: 'register' });
		expect(again.res.status).toBe(200);
		expect(again.html).toContain(CODE_RESENT[lang ?? 'en']);
		expect(again.html).toContain('data-color="success"');
		expect(again.html).toContain('data-aun-resend');
		const code = (await sinkCode(email))!;
		expect(code).not.toBe(oldCode);

		const wrong = await post({ action: 'verify', code: oldCode });
		expect(wrong.html).toContain('name="code"');
		expect(wrong.html).not.toContain(CODE_RESENT[lang ?? 'en']);
		expect((await post({ action: 'verify', code })).res.status).toBe(302);
	});

	it.each([
		['per IP', { PASSWORD_IP_LIMITER: refuse }, 429],
		['per email, which the form does not name', { PASSWORD_EMAIL_LIMITER: refuse }, 429],
		['code sends', { SEND_CODE_LIMITER: refuse }, 429],
		['the human check', turnstile, 400],
	] as const)('limit: %s. Nothing is sent, the code page stays and the last code still works', async (_name, limits, status) => {
		const email = newEmail();
		const { post } = await open(testEnv(), 'register');
		await post(signUp(email));
		const code = (await sinkCode(email))!;
		// Naming another address changes nothing: the limit counts the one the code goes to
		const byEmail = 'PASSWORD_EMAIL_LIMITER' in limits
			? { PASSWORD_EMAIL_LIMITER: { limit: async ({ key }: { key: string }) => ({ success: key !== `email:${email}` }) } }
			: limits;
		for (const fields of [{ action: 'register' }, { action: 'register', email: 'other@example.com' }]) {
			const refused = await post(fields, testEnv({ ...byEmail }));
			expect(refused.res.status).toBe(status);
			expect(refused.html).toContain('name="code"');
			expect(refused.html).not.toContain(CODE_RESENT.en);
			expect(await sinkCode(email)).toBe(code);
		}
		expect((await post({ action: 'verify', code })).res.status).toBe(302);
	});
});

describe('theme preview', () => {
	// A tenant's own package, as stored: a per-page section on top of a built-in look
	const pkg = structuredClone(builtinPackage('fawanees')!);
	pkg.theme.id = 'tenant-look';
	pkg.theme['x-auth']!.sections!.code = { 'button.radius': '2px' };
	const themes = [...BUILTIN_IDS.map((id) => compileBuiltin(id, ORIGIN)!), compileTheme(pkg, { assetUrl: (_p, hash) => `${ORIGIN}/themes/assets/${hash}` })];

	it.each(themes.map((t) => [t.id, t] as const))('%s renders every page, light and dark, en and ar', async (id, theme) => {
		for (const page of PREVIEW_PAGES) for (const lang of ['en', 'ar'] as const) for (const scheme of ['light', 'dark'] as const) {
			const html = await renderPreview(theme, { page, lang, scheme, issuer: ORIGIN, profileUrl: 'http://localhost:3303' });
			expect(html, `${id} ${page}`).toContain('</html>');
			expect(html).not.toMatch(/<script/i);
			expect(html.includes('data-aun-resend')).toBe(page === 'code');
		}
	});
});
