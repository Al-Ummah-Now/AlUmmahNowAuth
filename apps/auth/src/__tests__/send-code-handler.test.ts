/**
 * Tests for the password provider's sendCode callback (createSendCodeHandler).
 *
 * "Forgot password?" (/password/change): the answer is always "sent"; the look-up and the
 * email come after it (reset-code.test.ts has the pages).
 *
 * Registration: delivery failures (Resend error, invalid address, missing secret, rate limit)
 * must return { type: 'code_send_failed' } instead of throwing, so the provider
 * re-renders the same form with a localized error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import '../test-setup';
import { sendCodeRateLimitMessage } from '../ui/copy';
import { backgroundContext } from './helpers/background';
import { fakeLimiter } from './helpers/fake-limiter';
import { MemoryStorage } from '@al-ummah-now/openauth/storage/memory';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { initializeAuditEmitter } from '../audit-emitter';
import { AuditEventType } from '../audit-events';

const sendEmailMock = vi.fn();
vi.mock('../email', () => ({
	default: (...args: unknown[]) => sendEmailMock(...args),
}));

import { reserveCode } from '../security/password-attempts';
import { createSendCodeHandler, type UserServiceLike } from '../handlers/auth-handlers';

const KNOWN_USER_EMAIL = 'known-user@example.com';
const PASSWORD_ONLY_EMAIL = 'password-only@example.com';
const UNKNOWN_EMAIL = 'nobody@example.com';

function makeUserService(): UserServiceLike {
	return {
		getUserByEmail: vi.fn(async (_tenantId: string, email: string) =>
			email === KNOWN_USER_EMAIL ? { id: 'user-1', email } : null
		),
		createUser: vi.fn(),
		updateLastLogin: vi.fn(),
	};
}

let ipCounter = 0;

function makeHandler(
	pathname: string,
	userService: UserServiceLike,
	storage?: ReturnType<typeof MemoryStorage>,
	options: {
		resendApiKey?: string;
		ip?: string;
		limiter?: RateLimit;
		ctx?: ExecutionContext;
		analytics?: AnalyticsEngineDataset;
	} = { resendApiKey: 'test-resend-key' }
) {
	// Unique IP per handler, so a limiter shared between handlers never carries over
	ipCounter += 1;
	const url = new URL(`https://auth.example.com${pathname}`);
	const request = new Request(url, {
		method: 'POST',
		headers: { 'CF-Connecting-IP': options.ip ?? `203.0.113.${ipCounter}` },
	});
	const background = backgroundContext();
	const ctx = options.ctx ?? background.ctx();
	const sendCode = createSendCodeHandler(
		userService,
		{
			request,
			env: {
				AUTH_STORAGE: env.AUTH_STORAGE,
				AUTH_DB: env.AUTH_DB,
				AUTH_ANALYTICS: options.analytics,
				SEND_CODE_LIMITER: options.limiter,
				RESEND_API_KEY: options.resendApiKey,
				ENVIRONMENT: 'test',
			},
			ctx,
			requestId: 'test-request',
			url,
		},
		storage
	);
	// With what runs after the answer
	return async (email: string, code: string) => {
		const result = await sendCode(email, code);
		await background.settle();
		return result;
	};
}

describe('createSendCodeHandler', () => {
	let storage: ReturnType<typeof MemoryStorage>;

	beforeEach(async () => {
		sendEmailMock.mockReset();
		sendEmailMock.mockResolvedValue({ success: true, emailId: 'email-123' });
		storage = MemoryStorage();
		await Storage.set(storage, ['email', PASSWORD_ONLY_EMAIL, 'password'], {
			hash: 'h',
			salt: 's',
			iterations: 1,
		});
	});
	afterEach(() => vi.restoreAllMocks());

	describe('the email language', () => {
		it('follows the page: ?lang=ar gives an Arabic reset email, never Accept-Language', async () => {
			await makeHandler('/password/change?lang=ar', makeUserService(), storage)(KNOWN_USER_EMAIL, '123456');
			const ar = sendEmailMock.mock.calls[0][0];
			expect(ar.subject).toBe('رمزك لإعادة تعيين كلمة المرور في الأمة الآن');
			expect(ar.html).toContain('<html lang="ar" dir="rtl"');
			expect(ar.text).toContain('123456');
		});

		it('is English without ?lang, and says it is for creating an account on /password/register', async () => {
			await makeHandler('/password/register', makeUserService(), storage)('new-person@example.com', '654321');
			const en = sendEmailMock.mock.calls[0][0];
			expect(en.subject).toBe('Your Al Ummah Now code to create your account');
			expect(en.html).toContain('<html lang="en" dir="ltr"');
		});
	});

	describe('password change flow (/password/change)', () => {
		it('does not throw and sends no email for an unknown email', async () => {
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await expect(sendCode(UNKNOWN_EMAIL, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).not.toHaveBeenCalled();
		});

		it('does not send a code when a newer one was asked for meanwhile', async () => {
			const users = makeUserService();
			const lookUp = users.getUserByEmail;
			users.getUserByEmail = async (...args) => (await reserveCode(env.AUTH_DB, 'reset', KNOWN_USER_EMAIL), lookUp(...args));
			await expect(makeHandler('/password/change', users, storage)(KNOWN_USER_EMAIL, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).not.toHaveBeenCalled();
		});

		it('sends a code to a user that exists in UserService', async () => {
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await sendCode(KNOWN_USER_EMAIL, '123456');

			expect(sendEmailMock).toHaveBeenCalledTimes(1);
			expect(sendEmailMock.mock.calls[0][0]).toMatchObject({ to: KNOWN_USER_EMAIL });
		});

		it('sends a code to an account that only has a password record', async () => {
			const userService = makeUserService();
			const sendCode = makeHandler('/password/change', userService, storage);

			await sendCode(PASSWORD_ONLY_EMAIL, '123456');

			expect(userService.getUserByEmail).toHaveBeenCalledWith('default', PASSWORD_ONLY_EMAIL);
			expect(sendEmailMock).toHaveBeenCalledTimes(1);
			expect(sendEmailMock.mock.calls[0][0]).toMatchObject({ to: PASSWORD_ONLY_EMAIL });
		});

		it('sends a code to a user D1 has even while both KV lookups still say "no account"', async () => {
			// Right after sign-up, KV can still answer with the "missing" result cached when
			// the sign-up checked the email was free (up to 60s); the D1 users row is already
			// there. CI hit this as "Failed to capture password reset verification code".
			const email = `fresh-signup-${crypto.randomUUID().slice(0, 8)}@example.com`;
			const ts = Date.now();
			await env.AUTH_DB.prepare(
				`INSERT INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?, 'default', ?, 'active', ?, ?)`
			)
				.bind(`usr_${crypto.randomUUID().replace(/-/g, '')}`, email, ts, ts)
				.run();
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await sendCode(email.toUpperCase(), '123456');

			expect(sendEmailMock).toHaveBeenCalledTimes(1);
			expect(sendEmailMock.mock.calls[0][0]).toMatchObject({ to: email.toUpperCase() });
		});

		it('does not send to a deleted D1 user', async () => {
			const email = `deleted-${crypto.randomUUID().slice(0, 8)}@example.com`;
			const ts = Date.now();
			await env.AUTH_DB.prepare(
				`INSERT INTO users (id, tenant_id, email, status, created_at, updated_at, deleted_at) VALUES (?, 'default', ?, 'deleted', ?, ?, ?)`
			)
				.bind(`usr_${crypto.randomUUID().replace(/-/g, '')}`, email, ts, ts, ts)
				.run();
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await expect(sendCode(email, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).not.toHaveBeenCalled();
		});

		it('still treats an unknown email as a no-op when no password storage is passed', async () => {
			const sendCode = makeHandler('/password/change', makeUserService());

			await expect(sendCode(UNKNOWN_EMAIL, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).not.toHaveBeenCalled();
		});

		it('answers "sent" when delivery fails', async () => {
			sendEmailMock.mockRejectedValueOnce(new Error('Resend down'));
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await expect(sendCode(KNOWN_USER_EMAIL, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).toHaveBeenCalledTimes(1);
		});

		it('keeps an unknown email a silent no-op even when delivery would fail', async () => {
			sendEmailMock.mockRejectedValue(new Error('Resend down'));
			const sendCode = makeHandler('/password/change', makeUserService(), storage);

			await expect(sendCode(UNKNOWN_EMAIL, '123456')).resolves.toBeUndefined();
			expect(sendEmailMock).not.toHaveBeenCalled();
		});
	});

	describe('registration flow (/password/register)', () => {
		it('sends a code to a brand new email without any existence check', async () => {
			const userService = makeUserService();
			const sendCode = makeHandler('/password/register', userService, storage);

			await sendCode(UNKNOWN_EMAIL, '123456');

			expect(userService.getUserByEmail).not.toHaveBeenCalled();
			expect(sendEmailMock).toHaveBeenCalledTimes(1);
			expect(sendEmailMock.mock.calls[0][0]).toMatchObject({ to: UNKNOWN_EMAIL });
		});

		it('returns code_send_failed when Resend rejects the address', async () => {
			sendEmailMock.mockRejectedValueOnce(
				new Error('Unable to send email after 3 attempts. Please try again later.')
			);
			const sendCode = makeHandler('/password/register', makeUserService(), storage);

			await expect(sendCode('x@example.com', '123456')).resolves.toEqual({
				type: 'code_send_failed',
			});
		});

		it('returns code_send_failed when RESEND_API_KEY is missing', async () => {
			const sendCode = makeHandler('/password/register', makeUserService(), storage, {
				resendApiKey: undefined,
			});

			await expect(sendCode(UNKNOWN_EMAIL, '123456')).resolves.toEqual({
				type: 'code_send_failed',
			});
			expect(sendEmailMock).not.toHaveBeenCalled();
		});

		it('returns code_send_failed and counts every denial while auditing once per IP and minute', async () => {
			const ip = '198.51.100.77';
			const limiter = fakeLimiter(5);
			const ctx = createExecutionContext();
			const writeDataPoint = vi.fn<AnalyticsEngineDataset['writeDataPoint']>();
			const analytics = { writeDataPoint };
			const sendCode = makeHandler('/password/register', makeUserService(), storage, {
				resendApiKey: 'test-resend-key',
				ip,
				limiter: limiter as unknown as RateLimit,
				ctx,
				analytics,
			});
			initializeAuditEmitter({ db: env.AUTH_DB, enableStdout: false });
			let now = Date.now();
			vi.spyOn(Date, 'now').mockImplementation(() => now);

			// SEND_CODE_LIMITER (Workers Rate Limiting), keyed by client IP
			for (let i = 0; i < 5; i++) {
				await expect(sendCode(`user${i}@example.com`, '123456')).resolves.toBeUndefined();
			}
			const denial = { type: 'code_send_failed' };
			const outcomes = await Promise.all(Array.from({ length: 24 }, (_, i) =>
				sendCode(`denied${i}@example.com`, '654321'),
			));
			expect(outcomes).toEqual(Array(24).fill(denial));
			expect(sendEmailMock).toHaveBeenCalledTimes(5);
			expect([...limiter.counts.keys()]).toEqual([`ip:${ip}`]);

			await waitOnExecutionContext(ctx);
			const auditRows = () => env.AUTH_DB.prepare(
				'SELECT * FROM audit_events WHERE event_type = ? AND ip_address = ?',
			).bind(AuditEventType.RATE_LIMIT_EXCEEDED, ip).all().then(result => result.results);
			const rows = await auditRows();
			expect(rows).toHaveLength(1);
			expect(JSON.stringify(rows)).toContain('/sendCode');
			expect(JSON.stringify(rows)).not.toMatch(/@example\.com|654321/);

			now += 60_000;
			const nextContext = createExecutionContext();
			const resetCode = makeHandler('/password/change', makeUserService(), storage, {
				ip, limiter: limiter as unknown as RateLimit, ctx: nextContext, analytics,
			});
			await expect(resetCode(KNOWN_USER_EMAIL, '654321')).resolves.toEqual(denial);
			await waitOnExecutionContext(nextContext);
			expect(await auditRows()).toHaveLength(2);
			expect(writeDataPoint.mock.calls.filter(([point]) => point.indexes?.[0] === 'rate_limit_hit')).toHaveLength(25);
		});
	});
});

describe('createSendCodeHandler: code attempt record (AU-2)', () => {
	it('records the sent code so checkCode accepts it, and says 15 minutes in the email', async () => {
		const { checkCode } = await import('../security/password-attempts');
		const { signUpIn } = await import('../security/sign-up-codes');
		sendEmailMock.mockReset();
		sendEmailMock.mockResolvedValue({ success: true, emailId: 'email-123' });
		const sendCode = makeHandler('/password/register', makeUserService());
		await sendCode('record-me@example.com', '424242');
		expect(sendEmailMock.mock.calls[0][0].text).toContain('15');
		expect(await checkCode(env.AUTH_DB, await signUpIn(new Request('https://auth.example.com')), 'record-me@example.com', '111111')).toBe('wrong');
		expect(await checkCode(env.AUTH_DB, await signUpIn(new Request('https://auth.example.com')), 'record-me@example.com', '424242')).toBe('ok');
		expect(await checkCode(env.AUTH_DB, await signUpIn(new Request('https://auth.example.com')), 'record-me@example.com', '424242')).toBe('locked');
	});

	it('without an account on password change, no code is right and the tries are counted', async () => {
		const { checkCode, MAX_CODE_ATTEMPTS } = await import('../security/password-attempts');
		const sendCode = makeHandler('/password/change', makeUserService(), MemoryStorage());
		await sendCode('nobody-here@example.com', '424242');
		for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) expect(await checkCode(env.AUTH_DB, 'reset', 'nobody-here@example.com', '424242')).toBe('wrong');
		expect(await checkCode(env.AUTH_DB, 'reset', 'nobody-here@example.com', '424242')).toBe('locked');
	});
});

describe('send code retry copy', () => {
	it.each([
		[0, '1 minute', 'دقيقة واحدة'],
		[61, '2 minutes', 'دقيقتين'],
		[121, '3 minutes', '٣ دقائق'],
		[600, '10 minutes', '١٠ دقائق'],
		[601, '11 minutes', '١١ دقيقة'],
	] as const)('formats a retry of %i seconds in both locales', (seconds, en, ar) => {
		expect(sendCodeRateLimitMessage('en', seconds)).toBe(`Too many codes requested. Try again in ${en}.`);
		expect(sendCodeRateLimitMessage('ar', seconds)).toBe(`طُلبت رموز كثيرة جدًا. يُرجى الانتظار ${ar} ثم المحاولة مرة أخرى.`);
	});
});

describe('createSendCodeHandler: failures on our side are not the address (#226)', () => {
	const INGEST = 'https://ingest.test/internal/errors';
	let ingested: { events: { kind: string; message: string; extra?: Record<string, unknown>; action?: { key: string; source: string; title: string } }[] }[];
	let previousFetch: typeof fetch;

	beforeEach(async () => {
		const { resetErrorReporter } = await import('../errors/report');
		resetErrorReporter();
		sendEmailMock.mockReset();
		ingested = [];
		previousFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === INGEST) {
				ingested.push(JSON.parse(String(init?.body)));
				return new Response(null, { status: 202 });
			}
			return previousFetch(input as RequestInfo, init);
		}) as typeof fetch;
	});
	afterEach(() => {
		globalThis.fetch = previousFetch;
	});

	function handler(resendApiKey: string | undefined = 'test-resend-key') {
		const url = new URL('https://auth.example.com/password/register');
		const onServiceUnavailable = vi.fn();
		const ctx = createExecutionContext();
		const sendCode = createSendCodeHandler(makeUserService(), {
			request: new Request(url, { method: 'POST', headers: { 'CF-Connecting-IP': `192.0.2.${++ipCounter % 250}` } }),
			env: {
				AUTH_STORAGE: env.AUTH_STORAGE,
				AUTH_DB: env.AUTH_DB,
				RESEND_API_KEY: resendApiKey,
				ENVIRONMENT: 'production',
				ERRORS_INGEST_URL: INGEST,
				INTERNAL_API_KEY: 'internal-key',
			},
			ctx,
			requestId: 'req-226',
			url,
			onServiceUnavailable,
		});
		return { sendCode, onServiceUnavailable, ctx };
	}

	const resendFailure = (statusCode: number | null, name: string, message: string) =>
		new Error('Unable to send email after 1 attempt. Please try again later.', { cause: { statusCode, name, message } });

	for (const [label, error] of [
		['a revoked key (401)', resendFailure(401, 'validation_error', 'API key is invalid')],
		['a Resend outage (503)', resendFailure(503, 'internal_server_error', 'Internal server error')],
		['a network failure', new Error('Unable to send email', { cause: new TypeError('fetch failed') })],
		['a sender Resend refuses (403, testing-only account)', resendFailure(403, 'validation_error', 'You can only send testing emails to your own email address.')],
		['a request Resend finds malformed (422 missing_required_field)', resendFailure(422, 'missing_required_field', 'The request body is missing one or more required fields.')],
	] as const) {
		it(`${label}: says the service is unavailable and raises an admin item without the address`, async () => {
			sendEmailMock.mockRejectedValueOnce(error);
			const { sendCode, onServiceUnavailable, ctx } = handler();
			await expect(sendCode('someone-226@example.com', '123456')).resolves.toEqual({ type: 'code_send_failed' });
			await waitOnExecutionContext(ctx);
			expect(onServiceUnavailable).toHaveBeenCalledTimes(1);
			expect(ingested).toHaveLength(1);
			const [event] = ingested[0].events;
			expect(event.kind).toBe('action');
			expect(event.action).toMatchObject({ source: 'email', key: expect.stringMatching(/^auth-email-delivery:/) });
			expect(JSON.stringify(ingested)).not.toMatch(/someone-226|123456|test-resend-key/);
		});
	}

	it('names the cause in the admin item: sender, rate limit', async () => {
		sendEmailMock.mockRejectedValueOnce(resendFailure(403, 'validation_error', 'The `example.org` domain is not verified.'));
		let h = handler();
		await h.sendCode('sender-226@example.com', '123456');
		await waitOnExecutionContext(h.ctx);
		sendEmailMock.mockRejectedValueOnce(resendFailure(429, 'rate_limit_exceeded', 'Too many requests.'));
		h = handler();
		await h.sendCode('quota-226@example.com', '123456');
		await waitOnExecutionContext(h.ctx);
		expect(ingested.map((body) => [body.events[0].action?.key, body.events[0].action?.title])).toEqual([
			['auth-email-delivery:sender', expect.stringMatching(/refuses our sender/)],
			['auth-email-delivery:rate-limited', expect.stringMatching(/rate-limiting our account/)],
		]);
		expect(JSON.stringify(ingested)).not.toMatch(/key-rejected|RESEND_API_KEY/);
	});

	it('a missing RESEND_API_KEY is ours too', async () => {
		const { sendCode, onServiceUnavailable, ctx } = handler('');
		await expect(sendCode('someone-226@example.com', '123456')).resolves.toEqual({ type: 'code_send_failed' });
		await waitOnExecutionContext(ctx);
		expect(onServiceUnavailable).toHaveBeenCalledTimes(1);
		expect(ingested[0].events[0].action?.key).toBe('auth-email-delivery:missing-key');
	});

	it('repeated failures fold into one admin item with a count', async () => {
		sendEmailMock.mockRejectedValue(resendFailure(401, 'validation_error', 'API key is invalid'));
		for (let i = 0; i < 3; i++) {
			const { sendCode, ctx } = handler();
			await sendCode(`repeat-${i}@example.com`, '123456');
			await waitOnExecutionContext(ctx);
		}
		expect(ingested).toHaveLength(1);
		expect(ingested[0].events[0]).toMatchObject({ action: { key: 'auth-email-delivery:key-rejected' }, extra: { reason: 'key-rejected', status: 401 } });
	});

	it('an address Resend refuses (422) keeps "check the address" and raises nothing', async () => {
		sendEmailMock.mockRejectedValueOnce(resendFailure(422, 'validation_error', 'Invalid `to` field.'));
		const { sendCode, onServiceUnavailable, ctx } = handler();
		await expect(sendCode('bad-226@example.com', '123456')).resolves.toEqual({ type: 'code_send_failed' });
		await waitOnExecutionContext(ctx);
		expect(onServiceUnavailable).not.toHaveBeenCalled();
		expect(ingested).toHaveLength(0);
	});
});
