/**
 * Codes emailed for a first passkey: an account gets CODES_PER_HOUR, counted exactly (openauth_atomic),
 * from the first one on. A code that was not sent does not count.
 */
import { atomicKey, D1AtomicStorage } from '../storage/d1-atomic';

export const PASSKEY_CODES_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

/** Counts a code about to be sent, or says how long to wait. `giveBack` when it was not sent. */
export async function takePasskeyCode(db: D1Database, userId: string): Promise<{ giveBack(): Promise<void> } | { waitSeconds: number }> {
	const store = D1AtomicStorage(db);
	const key = ['passkey_codes', userId];
	const until = new Date(Date.now() + HOUR_MS);
	const giveBack = async () => {
		await store.increment!(key, -1, until);
	};
	if ((await store.increment!(key, 1, until)) <= PASSKEY_CODES_PER_HOUR) return { giveBack };
	await giveBack();
	const row = await db.prepare('SELECT expires_at FROM openauth_atomic WHERE key = ?').bind(await atomicKey(key)).first<{ expires_at: number }>();
	return { waitSeconds: Math.max(1, Math.ceil(((row?.expires_at ?? until.getTime()) - Date.now()) / 1000)) };
}
