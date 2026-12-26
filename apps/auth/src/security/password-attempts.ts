/**
 * Attempt limits for the password provider (AU-2).
 *
 * The 6-digit email code (register, forgot password) and the password sign-in
 * had no attempt limit, so parallel guesses across isolates and PoPs could find
 * a reset code in under an hour (account takeover). Counters live in D1 because
 * they must be strongly consistent: every check is ONE conditional statement
 * (`... WHERE attempts < N RETURNING`), so no number of concurrent requests can
 * get more than N attempts through.
 *
 * - Codes: each purpose (CodePurpose) has its own row per email, so asking for one kind of code or
 *   guessing it changes nothing for another. Sign-up codes also have one per browser. `recordCode` stores the hash of the code `sendCode` just sent; the
 *   provider's `checkCode` hook calls `checkCode` for every submitted code. A
 *   code allows MAX_CODE_ATTEMPTS guesses, expires after CODE_TTL_SECONDS and is
 *   single-use. All guesses for one email are also capped per hour across
 *   resends (MAX_CODE_ATTEMPTS_PER_HOUR).
 * - Password sign-in: `reserveLoginAttempt` takes a slot before the password is
 *   checked (MAX_LOGIN_FAILURES per LOGIN_WINDOW_SECONDS per email) and
 *   `releaseLoginAttempt` gives it back when the sign-in succeeded, so the
 *   counter is "failed + in flight" and parallel guesses cannot overshoot.
 */

export const MAX_CODE_ATTEMPTS = 5;
export const CODE_TTL_SECONDS = 15 * 60;
export const MAX_CODE_ATTEMPTS_PER_HOUR = 20;
const CODE_WINDOW_SECONDS = 60 * 60;

export const MAX_LOGIN_FAILURES = 10;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Sign-up (also "Add a password") in one browser: `signUpIn` (sign-up-codes.ts) names it. */
export type SignUpPurpose = `sign_up:${string}`;
/** What a code is for: sign-up, Forgot password, or adding a passkey. */
export type CodePurpose = SignUpPurpose | 'reset' | 'passkey';
/** The row's key: `reset:<email>`, `passkey:<email>`, `sign_up:<email>:<browser>`. No email address has a colon. */
function codeKey(purpose: CodePurpose, email: string): string {
	const [kind, browser] = purpose.split(':');
	return [kind, email.toLowerCase(), ...(browser === undefined ? [] : [browser])].join(':');
}
/** SQL for the key ranges of all codes of an email (an SQL expression); ';' comes right after ':'. */
export const codesOf = (column: string, email: string): string =>
	`(${column} IN (${email}, 'reset:' || ${email}, 'passkey:' || ${email}) OR (${column} >= 'sign_up:' || ${email} || ':' AND ${column} < 'sign_up:' || ${email} || ';'))`;

async function codeHash(key: string, code: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${key}\n${code}`));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function codeRow(db: D1Database, key: string, hash: string, now: number): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO password_codes (email, code_hash, expires_at, attempts, window_start, window_attempts, created_at)
			 VALUES (?1, ?2, ?3, 0, 0, 0, ?4)
			 ON CONFLICT(email) DO UPDATE SET
			   code_hash = excluded.code_hash,
			   expires_at = excluded.expires_at,
			   attempts = 0,
			   created_at = excluded.created_at`
		)
		.bind(key, hash, now + CODE_TTL_SECONDS, now);
}

/** Stores the code just sent to `email`; replaces any earlier code for the same purpose (and its attempt count). */
export async function recordCode(db: D1Database, purpose: CodePurpose, email: string, code: string, now = nowSeconds()): Promise<void> {
	const key = codeKey(purpose, email);
	await codeRow(db, key, await codeHash(key, code), now).run();
}

/**
 * The same for a code about to be sent. `putBack` when it was not: the earlier code counts again, with
 * the tries it had and those made since, unless a newer one is there by now. A row that ended meanwhile
 * (security/address-records.ts, or the new code was used) stays ended.
 */
export async function replaceCode(db: D1Database, purpose: CodePurpose, email: string, code: string, now = nowSeconds()): Promise<{ putBack(): Promise<void> }> {
	const key = codeKey(purpose, email);
	const hash = await codeHash(key, code);
	const [earlier] = await db.batch<{ code_hash: string; expires_at: number; attempts: number; created_at: number }>([
		db.prepare('SELECT code_hash, expires_at, attempts, created_at FROM password_codes WHERE email = ?1').bind(key),
		codeRow(db, key, hash, now),
	]);
	return {
		async putBack() {
			const row = earlier?.results[0];
			if (!row) return;
			await db
				.prepare('UPDATE password_codes SET code_hash = ?3, expires_at = MIN(expires_at, ?4), attempts = attempts + ?5, created_at = ?6 WHERE email = ?1 AND code_hash = ?2')
				.bind(key, hash, row.code_hash, row.expires_at, row.attempts, row.created_at)
				.run();
		},
	};
}

/**
 * The row of a code that may be sent: like any other, so the tries are counted and answered the same
 * way, but no code matches it until `fill`. That is false when a newer request took the row over; its
 * code is the one to send.
 */
export async function reserveCode(db: D1Database, purpose: CodePurpose, email: string, now = nowSeconds()): Promise<{ fill(code: string): Promise<boolean> }> {
	const key = codeKey(purpose, email);
	const nobody = crypto.randomUUID();
	await recordCode(db, purpose, email, nobody, now);
	return {
		async fill(code) {
			const row = await db
				.prepare(`UPDATE password_codes SET code_hash = ?3 WHERE email = ?1 AND code_hash = ?2 RETURNING email`)
				.bind(key, await codeHash(key, nobody), await codeHash(key, code))
				.first();
			return row !== null;
		},
	};
}

export type CodeCheck = 'ok' | 'wrong' | 'locked';

/**
 * Counts one guess for `email` and says whether `code` is its current code.
 * 'locked': a code was sent but has no attempt left, expired or was used; the
 * user has to request a new code. An address no code was asked for reads 'wrong'.
 */
export async function checkCode(db: D1Database, purpose: CodePurpose, email: string, code: string, now = nowSeconds()): Promise<CodeCheck> {
	const key = codeKey(purpose, email);
	const windowExpired = now - CODE_WINDOW_SECONDS;
	const row = await db
		.prepare(
			`UPDATE password_codes SET
			   attempts = attempts + 1,
			   window_attempts = CASE WHEN window_start <= ?3 THEN 1 ELSE window_attempts + 1 END,
			   window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
			 WHERE email = ?1
			   AND attempts < ?4
			   AND expires_at > ?2
			   AND (window_start <= ?3 OR window_attempts < ?5)
			 RETURNING code_hash`
		)
		.bind(key, now, windowExpired, MAX_CODE_ATTEMPTS, MAX_CODE_ATTEMPTS_PER_HOUR)
		.first<{ code_hash: string }>();
	if (!row) {
		const exists = await db.prepare(`SELECT 1 AS x FROM password_codes WHERE email = ?1`).bind(key).first();
		return exists ? 'locked' : 'wrong';
	}
	const hash = await codeHash(key, code);
	if (!timingSafeEqualHex(hash, row.code_hash)) return 'wrong';
	// Single use: only the request that flips it gets 'ok'
	const used = await db
		.prepare(`UPDATE password_codes SET expires_at = 0 WHERE email = ?1 AND code_hash = ?2 AND expires_at > ?3 RETURNING email`)
		.bind(key, hash, now)
		.first();
	return used ? 'ok' : 'locked';
}

/** Takes a sign-in slot for `email`; false when the window's failures are used up. */
export async function reserveLoginAttempt(db: D1Database, email: string, now = nowSeconds()): Promise<boolean> {
	return (await reserveLoginSlot(db, email, now)) !== null;
}

/**
 * Takes a sign-in slot for `email` and returns the window's count including this
 * attempt ("failed + in flight"); null when the failures are used up.
 */
export async function reserveLoginSlot(db: D1Database, email: string, now = nowSeconds()): Promise<number | null> {
	const windowExpired = now - LOGIN_WINDOW_SECONDS;
	const row = await db
		.prepare(
			`INSERT INTO password_login_attempts (email, window_start, failures) VALUES (?1, ?2, 1)
			 ON CONFLICT(email) DO UPDATE SET
			   failures = CASE WHEN window_start <= ?3 THEN 1 ELSE failures + 1 END,
			   window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
			 WHERE window_start <= ?3 OR failures < ?4
			 RETURNING failures`
		)
		.bind(email.toLowerCase(), now, windowExpired, MAX_LOGIN_FAILURES)
		.first<{ failures: number }>();
	return row ? row.failures : null;
}

/** Gives back the slot of a sign-in that succeeded. */
export async function releaseLoginAttempt(db: D1Database, email: string): Promise<void> {
	await db
		.prepare(`UPDATE password_login_attempts SET failures = MAX(failures - 1, 0) WHERE email = ?1`)
		.bind(email.toLowerCase())
		.run();
}

/** Ends a lock-out of `email`: a reset saved a new password, and its emailed code proved the address. */
export async function clearLoginFailures(db: D1Database, email: string): Promise<void> {
	await db.prepare('DELETE FROM password_login_attempts WHERE email = ?1').bind(email.toLowerCase()).run();
}

/** Hourly cron: drop rows that no longer limit anything. */
export async function purgeExpiredAttempts(db: D1Database, now = nowSeconds()): Promise<void> {
	await db.batch([
		db
			.prepare(`DELETE FROM password_codes WHERE expires_at <= ?1 AND window_start <= ?2`)
			.bind(now, now - CODE_WINDOW_SECONDS),
		db.prepare(`DELETE FROM password_login_attempts WHERE window_start <= ?1`).bind(now - LOGIN_WINDOW_SECONDS),
	]);
}

function timingSafeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}
