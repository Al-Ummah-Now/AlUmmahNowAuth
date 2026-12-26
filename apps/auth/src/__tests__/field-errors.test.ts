/**
 * An address or an emailed code that cannot be sent (ui/field-errors.ts): the page says so at the
 * box, in the page's language, tied to it for screen readers and with the focus there. The server's
 * page works without JavaScript; the page's script checks the same rule before sending.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import worker from '../index';
import { registerTestClients, PROFILE } from './helpers/clients';
import { renderInviteState } from '../invites/page';
import { signInLinkCopy } from '../sign-in-link/routes';
import { EMAIL_RULE, passwordEmail } from '../security/password-input';
import { FIELD_ERRORS } from '../ui/copy';

const ORIGIN = 'http://localhost';
const PASSWORD = 'Some-pass-123';
const ctx = () => ({ waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException: () => {} }) as unknown as ExecutionContext;
const testEnv = (extra: Record<string, unknown> = {}) =>
	({ ...(env as unknown as Env), ENVIRONMENT: 'development', OPENAUTH_ISSUER: ORIGIN, RESEND_API_KEY: 're_test_unused', PASSWORD_IP_LIMITER: undefined, PASSWORD_EMAIL_LIMITER: undefined, SEND_CODE_LIMITER: undefined, ...extra }) as unknown as Env;

async function open(page: string, lang: 'en' | 'ar') {
	const jar = new Map<string, string>();
	const call = async (path: string, init: RequestInit = {}, e = testEnv()) => {
		const headers = new Headers(init.headers);
		headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
		headers.set('Host', 'localhost');
		headers.set('Accept', 'text/html');
		const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: 'manual' }), e, ctx());
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
		}
		return res;
	};
	const start = await call(`/authorize?client_id=${PROFILE.id}&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&response_type=code&provider=password`);
	const path = `/password/${page}${new URL(start.headers.get('location')!, ORIGIN).search}${lang === 'ar' ? '&lang=ar' : ''}`;
	const html = await (await call(path)).text();
	const post = async (fields: Record<string, string>, e?: Env) => {
		const res = await call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }, e);
		return { status: res.status, html: await res.text() };
	};
	return { html, post };
}

const FIELDS: Record<string, (email: string) => Record<string, string>> = {
	authorize: (email) => ({ email, password: PASSWORD }),
	register: (email) => ({ action: 'register', email, password: PASSWORD, repeat: PASSWORD }),
	change: (email) => ({ action: 'code', email }),
};
const emailTag = (html: string) => /<input\b(?=[^>]*type="email")(?=[^>]*name="email")[^>]*>/.exec(html)![0];
const errorAt = (html: string) => /<input\b[^>]*type="email"[^>]*>\s*<p id="aun-email-error" data-aun-field-error role="alert">([^<]*)<\/p>/.exec(html)?.[1];
/** The message OpenAuth puts above the fields. */
const ABOVE = '<div data-component="form-alert"';

beforeAll(async () => {
	await registerTestClients();
});

for (const page of ['authorize', 'register', 'change']) for (const lang of ['en', 'ar'] as const) {
	describe(`/password/${page} (${lang})`, () => {
		it('starts without an error; its script has this language\'s messages', async () => {
			const { html } = await open(page, lang);
			expect(errorAt(html)).toBeUndefined();
			expect(emailTag(html)).not.toContain('aria-invalid');
			expect(emailTag(html)).toContain('dir="ltr"');
			// The browser's own check stays for a browser without JavaScript; the script turns it off
			expect(html).not.toMatch(/<form\b[^>]*novalidate/i);
			expect(html).toContain('f.noValidate=true');
			expect(html).toContain(FIELD_ERRORS[lang].emailInvalid);
			expect(html).not.toContain(FIELD_ERRORS[lang === 'en' ? 'ar' : 'en'].emailInvalid);
		});

		it.each(['bad@', 'bad@x', 'plain'])('the server refuses "%s" at the email box', async (typed) => {
			const { post } = await open(page, lang);
			const { html } = await post(FIELDS[page](typed));
			expect(errorAt(html)).toBe(FIELD_ERRORS[lang].emailInvalid);
			const tag = emailTag(html);
			expect(tag).toContain('aria-invalid="true"');
			expect(tag).toContain('aria-describedby="aun-email-error"');
			expect(tag).toContain('autofocus');
			expect(tag).toContain(`value="${typed}"`);
			expect(html.match(/<input\b[^>]*autofocus/g)).toHaveLength(1);
			// Said once, not also above the form
			expect(html).not.toContain(ABOVE);
		});

		it('an empty email asks for one', async () => {
			const { post } = await open(page, lang);
			expect(errorAt((await post(FIELDS[page]('  '))).html)).toBe(FIELD_ERRORS[lang].emailMissing);
		});

		it('"too many attempts" is never hidden behind the email message', async () => {
			const { post } = await open(page, lang);
			const { status, html } = await post(FIELDS[page]('bad@'), testEnv({ PASSWORD_IP_LIMITER: { limit: async () => ({ success: false }) } }));
			expect(status).toBe(429);
			expect(errorAt(html)).toBeUndefined();
			expect(html).toContain(ABOVE);
		});
	});
}

const codeTag = (html: string) => /<input\b(?=[^>]*name="code")[^>]*>/.exec(html)![0];
const codeErrorAt = (html: string) => /<input\b[^>]*name="code"[^>]*>\s*<p id="aun-code-error" data-aun-field-error role="alert">([^<]*)<\/p>/.exec(html)?.[1];

for (const page of ['register', 'change']) for (const lang of ['en', 'ar'] as const) {
	describe(`the emailed code on /password/${page} (${lang})`, () => {
		const codePage = async () => {
			const { post } = await open(page, lang);
			// Sign-up sends before it answers: the sink keeps the code
			const e = testEnv({ E2E_CODE_SINK_SECRET: 'test-sink-secret' });
			return { post, html: (await post(FIELDS[page](`code-${crypto.randomUUID().slice(0, 8)}@e2e.alummahnow.net`), e)).html };
		};

		it('starts without an error; its script has this language\'s messages', async () => {
			const { html } = await codePage();
			expect(codeTag(html)).not.toContain('aria-invalid');
			expect(html).not.toMatch(/<form\b[^>]*novalidate/i);
			expect(html).toContain('f.noValidate=true');
			expect(html).toContain(FIELD_ERRORS[lang].codeIncomplete);
			expect(html).not.toContain(FIELD_ERRORS[lang === 'en' ? 'ar' : 'en'].codeIncomplete);
		});

		it.each([['', 'codeMissing'], ['  ', 'codeMissing'], ['123', 'codeIncomplete'], ['١٢٣', 'codeIncomplete'], ['12345a', 'codeIncomplete']] as const)('the server explains "%s" at the code box', async (typed, message) => {
			const { post } = await codePage();
			const { html } = await post({ action: 'verify', code: typed });
			expect(codeErrorAt(html)).toBe(FIELD_ERRORS[lang][message]);
			expect(codeTag(html)).toContain('aria-invalid="true"');
			expect(codeTag(html)).toContain('aria-describedby="aun-code-error"');
			expect(html.match(/<input\b[^>]*autofocus/g)).toHaveLength(1);
			expect(html).not.toContain(ABOVE);
		});

		it('a whole code that is wrong keeps the normal error', async () => {
			const { post } = await codePage();
			const { html } = await post({ action: 'verify', code: '٠٠٠٠٠٠' });
			expect(codeErrorAt(html)).toBeUndefined();
			expect(html).toContain(ABOVE);
		});

		it('"too many attempts" is never hidden behind the code message', async () => {
			const { post } = await codePage();
			const { status, html } = await post({ action: 'verify', code: '12' }, testEnv({ PASSWORD_IP_LIMITER: { limit: async () => ({ success: false }) } }));
			expect(status).toBe(429);
			expect(codeErrorAt(html)).toBeUndefined();
			expect(html).toContain(ABOVE);
		});
	});
}

describe('a valid address', () => {
	it('with a wrong password keeps the normal error', async () => {
		const { post } = await open('authorize', 'en');
		const { html } = await post(FIELDS.authorize('maryam@e2e.alummahnow.net'));
		expect(errorAt(html)).toBeUndefined();
	});
});

describe('invite and sign-in link pages', () => {
	it.each(['en', 'ar'] as const)('say the same words (%s)', async (lang) => {
		const res = await renderInviteState(lang, { kind: 'unknown', signInUrl: '/', action: '/invite/x/request', csrf: 'c', invalidEmail: true, email: 'bad@' }, { status: 400 });
		const html = await res.text();
		const tag = emailTag(html);
		expect(tag).toMatch(/autofocus aria-invalid="true" aria-describedby="invite-email-error"/);
		expect(html).toContain(`<p id="invite-email-error" data-slot="error" role="alert">${FIELD_ERRORS[lang].emailInvalid}</p>`);
		expect(signInLinkCopy(lang).invalid).toBe(FIELD_ERRORS[lang].emailInvalid);
	});
});

describe('one rule', () => {
	it('the script\'s rule is the server\'s', () => {
		const inPage = new RegExp(EMAIL_RULE.source, EMAIL_RULE.flags);
		for (const typed of ['bad@', 'bad@x', 'a b@x.com', '@x.com', 'maryam@mail.alummahnow.net', 'First.Last+tag@x-y.org']) {
			expect(inPage.test(typed), typed).toBe(passwordEmail(typed) !== undefined);
		}
	});
});
