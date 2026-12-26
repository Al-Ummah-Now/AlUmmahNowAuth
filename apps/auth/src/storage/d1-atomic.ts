/**
 * The OpenAuth issuer's atomic store on D1 (`StorageAdapter.atomic`).
 *
 * KV has no compare-and-set and edge-caches reads for about 60 s, so it cannot
 * hold single-use or rotating credentials: two isolates or PoPs both see an
 * authorization code before either deletes it. D1 has one strongly
 * consistent writer, and every operation here is a single conditional
 * statement, so each one is atomic:
 *
 * - add:     INSERT … ON CONFLICT DO UPDATE … WHERE <existing row expired>
 * - replace: UPDATE … WHERE key = ? AND value = <expected JSON> AND live
 * - take:    DELETE … WHERE key = ? AND live RETURNING value
 * - increment: INSERT … ON CONFLICT DO UPDATE SET value = value + ? RETURNING value
 * - removePrefix: DELETE … WHERE key in [prefix, prefix + U+FFFF)
 *
 * The records of a password or address change (BY_ADDRESS) have a hash of the email address in the key, never the
 * address: they outlive a deleted account by some minutes, and one of them must (it refuses codes
 * confirmed before the deletion).
 *
 * Table: openauth_atomic (migrations/0021_openauth_atomic.sql). Expired rows
 * are invisible to every operation and deleted by the token-cleanup cron.
 */
import { joinKey, type AtomicStorageAdapter } from '@al-ummah-now/openauth/storage/storage';

const TABLE = 'openauth_atomic';
const LIVE = '(expires_at IS NULL OR expires_at > ?)';

/**
 * Key families that end with an email address, and how many parts their keys have: password:changed for up
 * to 30 minutes, the others 2 at most. address_claim has the tenant before the address.
 */
const BY_ADDRESS = new Map([['password:changed', 2], ['recent_password', 2], ['password_lock', 2], ['address_claim', 3]]);

/** The row's key. */
export async function atomicKey(key: string[]): Promise<string> {
	if (BY_ADDRESS.get(key[0]!) !== key.length) return joinKey(key);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key.join('\n')));
	return joinKey([key[0]!, Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')]);
}

const ms = (expiry?: Date) => (expiry ? expiry.getTime() : null);

export function D1AtomicStorage(db: D1Database): AtomicStorageAdapter {
	return {
		async get(key) {
			const row = await db
				.prepare(`SELECT value FROM ${TABLE} WHERE key = ? AND ${LIVE}`)
				.bind(await atomicKey(key), Date.now())
				.first<{ value: string }>();
			return row ? JSON.parse(row.value) : undefined;
		},

		async set(key, value, expiry) {
			await db
				.prepare(
					`INSERT INTO ${TABLE} (key, value, expires_at) VALUES (?, ?, ?)
					 ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
				)
				.bind(await atomicKey(key), JSON.stringify(value), ms(expiry))
				.run();
		},

		async add(key, value, expiry) {
			// Inserts, or takes over a row that has expired; a live row wins
			const result = await db
				.prepare(
					`INSERT INTO ${TABLE} (key, value, expires_at) VALUES (?, ?, ?)
					 ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
					 WHERE ${TABLE}.expires_at IS NOT NULL AND ${TABLE}.expires_at <= ?`,
				)
				.bind(await atomicKey(key), JSON.stringify(value), ms(expiry), Date.now())
				.run();
			return (result.meta?.changes ?? 0) === 1;
		},

		async replace(key, expected, value, expiry) {
			const result = await db
				.prepare(`UPDATE ${TABLE} SET value = ?, expires_at = ? WHERE key = ? AND value = ? AND ${LIVE}`)
				.bind(JSON.stringify(value), ms(expiry), await atomicKey(key), JSON.stringify(expected), Date.now())
				.run();
			return (result.meta?.changes ?? 0) === 1;
		},

		async take(key) {
			const row = await db
				.prepare(`DELETE FROM ${TABLE} WHERE key = ? AND ${LIVE} RETURNING value`)
				.bind(await atomicKey(key), Date.now())
				.first<{ value: string }>();
			return row ? JSON.parse(row.value) : undefined;
		},

		async remove(key) {
			await db.prepare(`DELETE FROM ${TABLE} WHERE key = ?`).bind(await atomicKey(key)).run();
		},

		async removePrefix(prefix) {
			// Keys under the prefix sort between it and it + U+FFFF (range scan on the primary key)
			const from = joinKey([...prefix, '']);
			const result = await db
				.prepare(`DELETE FROM ${TABLE} WHERE key >= ? AND key < ?`)
				.bind(from, `${from}\uffff`)
				.run();
			return result.meta?.changes ?? 0;
		},

		async increment(key, by, expiry) {
			// An expired row restarts from `by` with the new expiry
			const now = Date.now();
			const row = await db
				.prepare(
					`INSERT INTO ${TABLE} (key, value, expires_at) VALUES (?, ?, ?)
					 ON CONFLICT(key) DO UPDATE SET
					   value = CASE WHEN ${TABLE}.expires_at IS NOT NULL AND ${TABLE}.expires_at <= ? THEN excluded.value
					                ELSE CAST(CAST(${TABLE}.value AS INTEGER) + ? AS TEXT) END,
					   expires_at = CASE WHEN ${TABLE}.expires_at IS NOT NULL AND ${TABLE}.expires_at <= ? THEN excluded.expires_at
					                     ELSE ${TABLE}.expires_at END
					 RETURNING value`,
				)
				.bind(await atomicKey(key), JSON.stringify(by), ms(expiry), now, by, now)
				.first<{ value: string }>();
			return Number(row?.value ?? by);
		},
	};
}
