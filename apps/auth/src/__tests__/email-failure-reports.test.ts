/**
 * An email that could not be sent reaches the admin Errors page: one item per kind, repeats counted into
 * it, never the address or a link (email/send.ts). Sign-up and reset codes keep their own item per reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import { resetErrorReporter } from '../errors/report';
import { sendPasskeyEmail, type PasskeyEmail } from '../passkeys/email';
import { deliverInvite } from '../invites/routes';
import { createSendCodeHandler, type UserServiceLike } from '../handlers/auth-handlers';

const INGEST = 'https://videos.admin.api.qa.alummahnow.net/internal/errors';
const TO = 'maryam@example.com';
const LINK = 'https://auth.qa.alummahnow.net/invite/3f1c0a9e5b7d42688ce01f2a4b6d8e90';
const hubUrl = 'https://profile.auth.qa.alummahnow.net/';
const base = {
	AUTH_STORAGE: env.AUTH_STORAGE,
	AUTH_DB: env.AUTH_DB,
	RESEND_API_KEY: 're_test_key',
	ENVIRONMENT: 'qa',
	OPENAUTH_ISSUER: 'https://auth.qa.alummahnow.net',
	E2E_CODE_SINK_SECRET: { get: async () => 'e2e-secret-for-tests' },
	ERRORS_INGEST_URL: INGEST,
	INTERNAL_API_KEY: 'internal-test-key',
};
type Env = typeof base;

let waiting: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
const settled = async () => {
	while (waiting.length) await waiting.shift();
};

const passkey = (email: PasskeyEmail) => (e: Env, to: string) => sendPasskeyEmail(e as never, ctx, to, email, 'en');
const invite = (purpose: 'invite' | 'sign-in') => async (e: Env, to: string) =>
	(await deliverInvite(e as never, ctx, { id: 'inv_1', email: to, name: 'Maryam', locale: 'en', expiresAt: Date.now() + 86_400_000, note: null, details: {} } as never, LINK, { purpose })).sent;

const KINDS: Array<[kind: string, title: string, send: (e: Env, to: string) => Promise<boolean>]> = [
	['invite', 'Invites', invite('invite')],
	['sign-in-link', 'Sign-in links', invite('sign-in')],
	['passkey-code', 'Passkey codes', passkey({ kind: 'code', code: '246800' })],
	['passkey-added', '"Passkey added" notices', passkey({ kind: 'added', name: 'Maryam phone', hubUrl })],
	['passkey-removed', '"Passkey removed" notices', passkey({ kind: 'removed', name: 'Maryam phone', byAdmin: true, hubUrl })],
	['passkey-setup-link', 'Passkey setup links', passkey({ kind: 'setup-link', link: LINK, expiresAt: Date.now() + 86_400_000 })],
];

interface Report {
	kind: string;
	message: string;
	count: number;
	extra: Record<string, unknown>;
	action: { key: string; source: string; title: string };
}
let reports: Report[];
let bodies: string[];
let mail: () => Response;
const previous = globalThis.fetch;

const refused = (status: number, name: string, message: string) => () => Response.json({ statusCode: status, name, message }, { status });
const KEY_REFUSED = refused(401, 'validation_error', 'API key is invalid');

beforeEach(() => {
	resetErrorReporter();
	reports = [];
	bodies = [];
	waiting = [];
	mail = KEY_REFUSED;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (new URL(url).hostname === 'api.resend.com') return mail();
		if (url !== INGEST) throw new Error(`Unexpected request: ${url}`);
		bodies.push(String(init?.body));
		reports.push(...(JSON.parse(String(init?.body)) as { events: Report[] }).events);
		return new Response(null, { status: 202 });
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = previous;
	vi.useRealTimers();
});

describe.each(KINDS)('%s', (kind, title, send) => {
	it('one item, with the reason and without the address, a link or a code', async () => {
		expect(await send(base, TO)).toBe(false);
		await settled();
		expect(reports).toHaveLength(1);
		expect(reports[0]).toMatchObject({
			kind: 'action',
			count: 1,
			message: `${title} are not sent (key-rejected, HTTP 401, validation_error)`,
			extra: { kind, reason: 'key-rejected', status: 401, providerError: 'validation_error' },
			action: { key: `auth-email-failed:${kind}`, source: 'email', title: expect.stringContaining(`${title} are not sent: Resend rejects`) },
		});
		for (const secret of [TO, 'maryam', 'Maryam', LINK, 'https://', '246800', 'API key is invalid']) expect(bodies.join()).not.toContain(secret);
	});

	it('a missing key and a refused address are items too', async () => {
		await send({ ...base, RESEND_API_KEY: undefined as never }, TO);
		await settled();
		resetErrorReporter();
		mail = refused(422, 'validation_error', `Invalid \`to\` field: ${TO}`);
		await send(base, TO);
		await settled();
		expect(reports.map((r) => [r.action.key, r.extra.reason])).toEqual([[`auth-email-failed:${kind}`, 'missing-key'], [`auth-email-failed:${kind}`, 'address']]);
		expect(bodies.join()).not.toContain(TO);
	});

	it('nothing for an email that was sent, or kept back for a test address', async () => {
		mail = () => Response.json({ id: 'mail-1' });
		expect(await send(base, TO)).toBe(true);
		mail = KEY_REFUSED;
		expect(await send(base, 'someone@e2e.alummahnow.net')).toBe(true);
		await settled();
		expect(reports).toEqual([]);
	});
});

it('repeats are counted into the kind’s item; another kind has its own', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	const [, , sendInvite] = KINDS[0];
	const [, , sendAdded] = KINDS[3];
	for (let i = 0; i < 3; i++) await sendInvite(base, TO);
	await sendAdded(base, TO);
	vi.setSystemTime(Date.now() + 11_000);
	await sendInvite(base, TO);
	await settled();
	expect(reports.map((r) => [r.action.key, r.count])).toEqual([['auth-email-failed:invite', 1], ['auth-email-failed:passkey-added', 1], ['auth-email-failed:invite', 3]]);
});

it.each(['register', 'change'] as const)('a %s code that fails keeps its one item, no second', async (page) => {
	const url = new URL(`https://auth.qa.alummahnow.net/password/${page}`);
	const users: UserServiceLike = { getUserByEmail: vi.fn(async () => (page === 'change' ? { id: 'usr_1' } : null)) as never, createUser: vi.fn(), updateLastLogin: vi.fn() };
	const send = createSendCodeHandler(users, {
		request: new Request(url, { method: 'POST', headers: { 'CF-Connecting-IP': page === 'change' ? '198.51.100.71' : '198.51.100.72' } }),
		env: base as never,
		ctx,
		requestId: 'failure-report',
		url,
	});
	await send(`${page}-${TO}`, '135790');
	await settled();
	expect(reports.map((r) => r.action.key)).toEqual(['auth-email-delivery:key-rejected']);
	expect(bodies.join()).not.toContain('135790');
});
