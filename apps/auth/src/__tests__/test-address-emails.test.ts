/**
 * Test addresses get no real email, whatever the kind (email/send.ts): codes, invites, sign-in links,
 * passkey notices and setup links. Real addresses, and production, are sent to as always.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import { mockResend } from './helpers/mock-resend';
import { sinkKey } from '../utils/e2e-sink';
import { sendPasskeyEmail, type PasskeyEmail } from '../passkeys/email';
import { deliverInvite } from '../invites/routes';
import { createSendCodeHandler, type UserServiceLike } from '../handlers/auth-handlers';

const QA = { ENVIRONMENT: 'qa', OPENAUTH_ISSUER: 'https://auth.qa.alummahnow.net', E2E_CODE_SINK_SECRET: { get: async () => 'e2e-secret-for-tests' } as unknown };
const PRODUCTION = { ...QA, ENVIRONMENT: 'production', OPENAUTH_ISSUER: 'https://auth.alummahnow.net' };
const SINK_DOWN = { ...QA, E2E_CODE_SINK_SECRET: { get: async () => { throw new Error('Secrets Store unavailable'); } } };
type Where = typeof QA;

const environment = (where: Where) => ({ AUTH_STORAGE: env.AUTH_STORAGE, AUTH_DB: env.AUTH_DB, RESEND_API_KEY: 're_test_key', ...where });
const LINK = 'https://auth.qa.alummahnow.net/invite/abc';
const hubUrl = 'https://profile.qa.alummahnow.net/';

const passkey = (email: PasskeyEmail) => (where: Where, to: string) => sendPasskeyEmail(environment(where) as never, undefined, to, email, 'en');
const invite = (purpose: 'invite' | 'sign-in') => async (where: Where, to: string) =>
	(await deliverInvite(environment(where) as never, undefined, { id: 'inv_1', email: to, name: 'Maryam', locale: 'en', expiresAt: Date.now() + 86_400_000, note: null, details: {} } as never, LINK, { purpose })).sent;
let ip = 0;
const code = (page: 'register' | 'change') => async (where: Where, to: string) => {
	const url = new URL(`https://auth.qa.alummahnow.net/password/${page}`);
	const users: UserServiceLike = { getUserByEmail: vi.fn(async () => (page === 'change' ? { id: 'usr_1' } : null)) as never, createUser: vi.fn(), updateLastLogin: vi.fn() };
	const later: Promise<unknown>[] = [];
	const send = createSendCodeHandler(users, {
		request: new Request(url, { method: 'POST', headers: { 'CF-Connecting-IP': `198.51.100.${++ip}` } }),
		env: environment(where) as never,
		ctx: { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException: vi.fn() } as unknown as ExecutionContext,
		requestId: 'test-address',
		url,
	});
	const answer = await send(to, '135790');
	while (later.length) await later.shift();
	return answer === undefined;
};

/** Every kind of email Auth sends; `kept`: what a test reads back instead; `silent`: the page never says it was not sent. */
const KINDS: Array<{ kind: string; send: (where: Where, to: string) => Promise<boolean>; kept?: [(to: string) => string, Record<string, unknown>]; silent?: true }> = [
	{ kind: 'sign-up code', send: code('register'), kept: [sinkKey, { code: '135790' }] },
	{ kind: 'reset code', send: code('change'), kept: [sinkKey, { code: '135790' }], silent: true },
	{ kind: 'passkey code', send: passkey({ kind: 'code', code: '246800' }), kept: [sinkKey, { code: '246800' }] },
	{ kind: 'passkey added', send: passkey({ kind: 'added', name: 'Phone', hubUrl }) },
	{ kind: 'passkey removed', send: passkey({ kind: 'removed', name: 'Phone', byAdmin: false, hubUrl }) },
	{ kind: 'passkey setup link', send: passkey({ kind: 'setup-link', link: LINK, expiresAt: Date.now() + 86_400_000 }) },
	{ kind: 'invite', send: invite('invite'), kept: [(to) => `test:invite:${to}`, { link: LINK, purpose: 'invite' }] },
	{ kind: 'sign-in link', send: invite('sign-in'), kept: [(to) => `test:invite:${to}`, { link: LINK, purpose: 'sign-in' }] },
];

describe.each(KINDS)('$kind', ({ kind, send, kept, silent }) => {
	const resend = mockResend();
	beforeAll(() => resend.install());
	afterAll(() => resend.restore());
	beforeEach(() => void (resend.sends.length = 0));
	const local = kind.replace(/ /g, '-');
	const stored = async (to: string) => [await env.AUTH_STORAGE.get(sinkKey(to)), await env.AUTH_STORAGE.get(`test:invite:${to}`)].filter(Boolean);

	it('a test address on QA gets no real email', async () => {
		const to = `${local}@e2e.alummahnow.net`;
		expect(await send(QA, to)).toBe(true);
		expect(resend.sends).toEqual([]);
		if (!kept) return expect(await stored(to)).toEqual([]);
		expect(JSON.parse((await env.AUTH_STORAGE.get(kept[0](to)))!)).toEqual({ ...kept[1], at: expect.any(Number) });
	});

	it('nor when the sink is unavailable', async () => {
		const to = `${local}-down@e2e.alummahnow.net`;
		expect(await send(SINK_DOWN, to), 'says it was sent').toBe(!!silent);
		expect(resend.sends).toEqual([]);
		expect(await stored(to)).toEqual([]);
	});

	it('any other address on QA, and every address in production, is sent to', async () => {
		for (const [where, to] of [[QA, `${local}@example.com`], [PRODUCTION, `${local}@example.com`], [PRODUCTION, `${local}-prod@e2e.alummahnow.net`]] as const) {
			resend.sends.length = 0;
			expect(await send(where, to), to).toBe(true);
			expect(resend.sends, `${where.ENVIRONMENT} ${to}`).toHaveLength(1);
			expect(await stored(to)).toEqual([]);
		}
	});
});

it('only email/send.ts hands email to the email service', () => {
	const sources = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../__tests__/**'], { query: '?raw', import: 'default', eager: true });
	expect(Object.keys(sources).length).toBeGreaterThan(50);
	// Imports of ../email itself (not ./email in a folder, not types) or of the service's SDK
	const imports = (path: string, text: string) => [...text.matchAll(/^(?!\s*import type).*?(?:from\s+|import\()['"]([^'"]+)['"]/gm)].map((m) => (m[1].startsWith('.') ? new URL(m[1], `file:///src/__tests__/${path}`).pathname : m[1]));
	const senders = Object.entries(sources).filter(([path, text]) => imports(path, text).some((name) => name === '/src/email' || name === 'resend'));
	expect(senders.map(([path]) => path).sort()).toEqual(['../email.ts', '../email/send.ts']);
});
