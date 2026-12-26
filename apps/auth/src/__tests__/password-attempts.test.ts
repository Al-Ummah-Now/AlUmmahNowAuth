/**
 * AU-2: attempt counters for email codes and password sign-in, against the real
 * (miniflare) D1 with the real migration. The concurrency tests fire hundreds of
 * attempts at once and assert that no more than the limit get through.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import {
	checkCode,
	recordCode,
	replaceCode,
	reserveCode,
	reserveLoginAttempt,
	releaseLoginAttempt,
	purgeExpiredAttempts,
	MAX_CODE_ATTEMPTS,
	MAX_CODE_ATTEMPTS_PER_HOUR,
	MAX_LOGIN_FAILURES,
	CODE_TTL_SECONDS,
	LOGIN_WINDOW_SECONDS,
} from '../security/password-attempts';
import { forgetAddresses } from '../security/address-records';

const db = () => env.AUTH_DB;
const RIGHT = '314159';
const WRONG = '000000';

beforeEach(async () => {
	await db().prepare('DELETE FROM password_codes').run();
	await db().prepare('DELETE FROM password_login_attempts').run();
});

describe('email codes', () => {
	it('accepts the right code once (single use)', async () => {
		await recordCode(db(), 'sign_up:b1', 'a@example.com', RIGHT);
		expect(await checkCode(db(), 'sign_up:b1', 'a@example.com', RIGHT)).toBe('ok');
		expect(await checkCode(db(), 'sign_up:b1', 'a@example.com', RIGHT)).toBe('locked');
	});

	it('is case-insensitive on the email', async () => {
		await recordCode(db(), 'sign_up:b1', 'Mixed@Example.com', RIGHT);
		expect(await checkCode(db(), 'sign_up:b1', 'mixed@example.com', RIGHT)).toBe('ok');
	});

	it(`locks after ${MAX_CODE_ATTEMPTS} wrong guesses, even for the right code`, async () => {
		await recordCode(db(), 'sign_up:b1', 'b@example.com', RIGHT);
		for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) expect(await checkCode(db(), 'sign_up:b1', 'b@example.com', WRONG)).toBe('wrong');
		expect(await checkCode(db(), 'sign_up:b1', 'b@example.com', RIGHT)).toBe('locked');
	});

	it('expires after 15 minutes', async () => {
		const t = 1_800_000_000;
		await recordCode(db(), 'sign_up:b1', 'c@example.com', RIGHT, t);
		expect(CODE_TTL_SECONDS).toBe(900);
		expect(await checkCode(db(), 'sign_up:b1', 'c@example.com', RIGHT, t + CODE_TTL_SECONDS)).toBe('locked');
	});

	it('rejects a code that was never sent, without telling unknown emails apart', async () => {
		// 'wrong' (not 'locked'): an unknown account answers like a known one with a wrong guess
		expect(await checkCode(db(), 'sign_up:b1', 'never@example.com', RIGHT)).toBe('wrong');
	});

	it('a new code resets the per-code attempts but not the hourly cap', async () => {
		const t = 1_800_000_000;
		let guesses = 0;
		for (let round = 0; round < 10; round++) {
			await recordCode(db(), 'sign_up:b1', 'd@example.com', RIGHT, t + round);
			for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
				if ((await checkCode(db(), 'sign_up:b1', 'd@example.com', WRONG, t + round)) !== 'locked') guesses++;
			}
		}
		expect(guesses).toBe(MAX_CODE_ATTEMPTS_PER_HOUR);
		// An hour later the cap is open again
		await recordCode(db(), 'sign_up:b1', 'd@example.com', RIGHT, t + 3601);
		expect(await checkCode(db(), 'sign_up:b1', 'd@example.com', RIGHT, t + 3601)).toBe('ok');
	});

	it(`500 parallel wrong guesses: exactly ${MAX_CODE_ATTEMPTS} are counted, the rest locked, and the code dies`, async () => {
		await recordCode(db(), 'sign_up:b1', 'e@example.com', RIGHT);
		const results = await Promise.all(Array.from({ length: 500 }, () => checkCode(db(), 'sign_up:b1', 'e@example.com', WRONG)));
		expect(results.filter((r) => r === 'wrong').length).toBe(MAX_CODE_ATTEMPTS);
		expect(results.filter((r) => r === 'locked').length).toBe(500 - MAX_CODE_ATTEMPTS);
		expect(await checkCode(db(), 'sign_up:b1', 'e@example.com', RIGHT)).toBe('locked');
	});

	it('500 parallel guesses that include the right code many times: at most one ok, at most 5 checked', async () => {
		await recordCode(db(), 'sign_up:b1', 'f@example.com', RIGHT);
		const guesses = Array.from({ length: 500 }, (_, i) => (i % 7 === 0 ? RIGHT : WRONG));
		const results = await Promise.all(guesses.map((g) => checkCode(db(), 'sign_up:b1', 'f@example.com', g)));
		expect(results.filter((r) => r === 'ok').length).toBeLessThanOrEqual(1);
		expect(results.filter((r) => r !== 'locked').length).toBeLessThanOrEqual(MAX_CODE_ATTEMPTS);
	});
});

describe('codes for different purposes', () => {
	const purposes = ['sign_up:b1', 'sign_up:b2', 'reset', 'passkey'] as const;

	it.each(purposes)('asking for one and using up its tries leaves the others alone (%s)', async (busy) => {
		const others = purposes.filter((p) => p !== busy);
		for (const p of others) await recordCode(db(), p, 'p@example.com', RIGHT);
		for (let round = 0; round < 4; round++) {
			await recordCode(db(), busy, 'p@example.com', '777777');
			await Promise.all(Array.from({ length: MAX_CODE_ATTEMPTS }, () => checkCode(db(), busy, 'p@example.com', WRONG)));
		}
		expect(await checkCode(db(), busy, 'p@example.com', '777777')).toBe('locked');
		for (const p of others) expect(await checkCode(db(), p, 'p@example.com', RIGHT)).toBe('ok');
	});

	it('a code is only right for its own purpose', async () => {
		await recordCode(db(), 'sign_up:b1', 'q@example.com', RIGHT);
		await recordCode(db(), 'reset', 'q@example.com', '777777');
		expect(await checkCode(db(), 'reset', 'q@example.com', RIGHT)).toBe('wrong');
		expect(await checkCode(db(), 'sign_up:b1', 'q@example.com', RIGHT)).toBe('ok');
	});
});

describe('reserveCode', () => {
	it('counts tries before the code is there, and keeps them', async () => {
		const row = await reserveCode(db(), 'reset', 'r@example.com');
		for (let i = 1; i < MAX_CODE_ATTEMPTS; i++) expect(await checkCode(db(), 'reset', 'r@example.com', WRONG)).toBe('wrong');
		expect(await row.fill(RIGHT)).toBe(true);
		expect(await checkCode(db(), 'reset', 'r@example.com', WRONG)).toBe('wrong');
		expect(await checkCode(db(), 'reset', 'r@example.com', RIGHT)).toBe('locked');
	});

	it('the newest request keeps the row', async () => {
		const first = await reserveCode(db(), 'reset', 's@example.com');
		const second = await reserveCode(db(), 'reset', 's@example.com');
		expect(await first.fill('111111')).toBe(false);
		expect(await second.fill(RIGHT)).toBe(true);
		expect(await checkCode(db(), 'reset', 's@example.com', RIGHT)).toBe('ok');
	});
});

describe('password sign-in slots', () => {
	it(`300 parallel sign-ins for one email: exactly ${MAX_LOGIN_FAILURES} get a slot`, async () => {
		const results = await Promise.all(Array.from({ length: 300 }, () => reserveLoginAttempt(db(), 'g@example.com')));
		expect(results.filter(Boolean).length).toBe(MAX_LOGIN_FAILURES);
	});

	it('a successful sign-in gives its slot back; failures stay counted', async () => {
		for (let i = 0; i < MAX_LOGIN_FAILURES - 1; i++) expect(await reserveLoginAttempt(db(), 'h@example.com')).toBe(true);
		expect(await reserveLoginAttempt(db(), 'h@example.com')).toBe(true);
		await releaseLoginAttempt(db(), 'h@example.com');
		expect(await reserveLoginAttempt(db(), 'h@example.com')).toBe(true);
		expect(await reserveLoginAttempt(db(), 'h@example.com')).toBe(false);
	});

	it('the window reopens after 15 minutes', async () => {
		const t = 1_800_000_000;
		for (let i = 0; i < MAX_LOGIN_FAILURES; i++) await reserveLoginAttempt(db(), 'i@example.com', t);
		expect(await reserveLoginAttempt(db(), 'i@example.com', t + 1)).toBe(false);
		expect(await reserveLoginAttempt(db(), 'i@example.com', t + LOGIN_WINDOW_SECONDS)).toBe(true);
	});

	it('emails are limited independently', async () => {
		for (let i = 0; i < MAX_LOGIN_FAILURES; i++) await reserveLoginAttempt(db(), 'j@example.com');
		expect(await reserveLoginAttempt(db(), 'j@example.com')).toBe(false);
		expect(await reserveLoginAttempt(db(), 'k@example.com')).toBe(true);
	});
});

describe('purge', () => {
	it('drops rows that no longer limit anything and keeps live ones', async () => {
		const t = 1_800_000_000;
		await recordCode(db(), 'sign_up:b1', 'old@example.com', RIGHT, t - 7200);
		await checkCode(db(), 'sign_up:b1', 'old@example.com', WRONG, t - 7200);
		await recordCode(db(), 'sign_up:b1', 'live@example.com', RIGHT, t);
		await reserveLoginAttempt(db(), 'old@example.com', t - 3600);
		await reserveLoginAttempt(db(), 'live@example.com', t);
		await purgeExpiredAttempts(db(), t);
		const codes = await db().prepare('SELECT email FROM password_codes ORDER BY email').all();
		const logins = await db().prepare('SELECT email FROM password_login_attempts ORDER BY email').all();
		expect(codes.results.map((r) => r.email)).toEqual(['sign_up:live@example.com:b1']);
		expect(logins.results.map((r) => r.email)).toEqual(['live@example.com']);
	});
});

describe('a new code that was not sent', () => {
	const NEXT = '777777';
	const t = 1_800_000_000;
	const check = (email: string, code: string, at = t + 600) => checkCode(db(), 'sign_up:b1', email, code, at);
	/** RIGHT was sent at `t`, NEXT is being sent ten minutes later. */
	async function sending(email: string) {
		await recordCode(db(), 'sign_up:b1', email, RIGHT, t);
		return replaceCode(db(), 'sign_up:b1', email, NEXT, t + 600);
	}

	it('the codes of the address ended during the send: the earlier one stays ended', async () => {
		const { putBack } = await sending('ended@example.com');
		await forgetAddresses(db(), { remove: async () => {} }, 'ended@example.com');
		await putBack();
		expect(await check('ended@example.com', RIGHT)).toBe('locked');
	});

	it('the new one was used during the send: the earlier one does not come back', async () => {
		const { putBack } = await sending('used@example.com');
		expect(await check('used@example.com', NEXT)).toBe('ok');
		await putBack();
		expect(await check('used@example.com', RIGHT)).toBe('locked');
	});

	it('the earlier one ends when it would have', async () => {
		for (const [email, at, answer] of [['in-time@example.com', t + CODE_TTL_SECONDS - 1, 'ok'], ['late@example.com', t + CODE_TTL_SECONDS + 1, 'locked']] as const) {
			await (await sending(email)).putBack();
			expect(await check(email, RIGHT, at)).toBe(answer);
		}
	});

	it('a newer one asked for meanwhile stays', async () => {
		const { putBack } = await sending('newer@example.com');
		await recordCode(db(), 'sign_up:b1', 'newer@example.com', '888888', t + 600);
		await putBack();
		expect(await check('newer@example.com', RIGHT)).toBe('wrong');
		expect(await check('newer@example.com', '888888')).toBe('ok');
	});
});
