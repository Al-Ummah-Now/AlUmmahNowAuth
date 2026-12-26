/**
 * What belongs to an email address, not to an account: its password and subject (["email", <address>, …]
 * in the issuer's storage), its pending codes, and codes confirmed on Forgot password that have not set
 * a password yet. An address that gets another account starts without them, so they end when an account
 * is deleted, when its address changes (the old and the new one) and when an admin or an invite makes
 * an account. They never move along: a password says its owner had a code sent to that address (the first
 * Super Admin relies on it), which says nothing about the new one.
 */
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { D1AtomicStorage } from '../storage/d1-atomic';
import { CODE_TTL_SECONDS, codesOf } from './password-attempts';

/** A code checked just before its row ended is noted as confirmed a moment later. */
const CONFIRMING_MS = 1000;

/** Ends them all, for each address as written and in small letters. A failure throws. */
export async function forgetAddresses(db: D1Database, storage: Pick<StorageAdapter, 'remove'>, ...addresses: string[]): Promise<void> {
	const spellings = [...new Set(addresses.flatMap((address) => [address.trim(), address.trim().toLowerCase()]))];
	if (!spellings.length) return;
	// The codes first: from here on nobody can set a password with one that was sent before
	await db.batch(spellings.map((email) => db.prepare(`UPDATE password_codes SET expires_at = 0 WHERE ${codesOf('email', '?1')}`).bind(email)));
	const at = Date.now() + CONFIRMING_MS;
	// The provider's own record of a password change: it refuses codes confirmed before it. Its key has a
	// hash of the address (storage/d1-atomic.ts), and it ends when no such code can be used any more
	const changes = D1AtomicStorage(db);
	await Promise.all(spellings.map((email) => changes.set(['password:changed', email], { at, by: crypto.randomUUID() }, new Date(at + CODE_TTL_SECONDS * 1000))));
	await Promise.all(
		spellings.flatMap((email) => [
			Storage.remove(storage as StorageAdapter, ['email', email, 'password']),
			Storage.remove(storage as StorageAdapter, ['email', email, 'subject']),
		])
	);
}

/** For an account that comes back: another one (deleted by now too) had the address, so the password there is not surely its own. */
export async function forgetSharedAddress(db: D1Database, storage: Pick<StorageAdapter, 'remove'>, account: { id: string; tenantId: string; email: string }): Promise<void> {
	const shared = await db
		.prepare('SELECT 1 FROM users WHERE +tenant_id = ? AND lower(email) = lower(?) AND id != ? LIMIT 1')
		.bind(account.tenantId, account.email, account.id)
		.first();
	if (shared) await forgetAddresses(db, storage, account.email);
}
