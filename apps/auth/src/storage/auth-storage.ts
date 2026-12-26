/**
 * The storage the OpenAuth issuer and the account routes share: KV for
 * ordinary state, D1 (openauth_atomic) for everything that must be atomic or
 * strongly consistent (codes, refresh tokens, device flow, keys, counters).
 * `scope` lets the issuer cache imported keys across requests in an isolate.
 */
import { currentTenantId, DEFAULT_TENANT_ID } from '../../../../packages/tenancy/src/index.ts';
import type { AtomicStorageAdapter, StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { CloudflarePatchedStorage } from './cloudflare-patched';
import { D1AtomicStorage } from './d1-atomic';
import { logger } from '../logger';
import { kvMayHoldRefreshTokens } from './legacy-refresh';

export function authStorage(
	env: { AUTH_STORAGE: KVNamespace; AUTH_DB: D1Database },
	options: { waitUntil?: (promise: Promise<unknown>) => void } = {}
): StorageAdapter {
	return withRecentPasswords(CloudflarePatchedStorage({
		namespace: env.AUTH_STORAGE,
		atomic: D1AtomicStorage(env.AUTH_DB),
		// The issuer keeps imported signing keys for a scope: each tenant has its own keys, so its own scope
		scope: currentTenantId() === DEFAULT_TENANT_ID ? 'AUTH_STORAGE' : `AUTH_STORAGE:${currentTenantId()}`,
		...(options.waitUntil ? { waitUntil: options.waitUntil, deferWrite: isSubjectRecord } : {}),
		// The subject of an email never changes: skip the KV write when it is already there
		skipUnchanged: isSubjectRecord,
		kvMayHoldRefreshTokens: () => kvMayHoldRefreshTokens(env.AUTH_DB),
	}), options.waitUntil);
}

/**
 * ["email", <email>, "subject"]: the password provider writes it on EVERY password
 * sign-in, before the redirect (a KV write, ~250 ms), and reads it only on a
 * password change to revoke that subject's refresh tokens. The write can finish
 * after the response (#804); auth's own revokeOnPasswordChange revokes by user.
 */
export function isSubjectRecord(key: string[]): boolean {
	return key.length === 3 && key[0] === 'email' && key[2] === 'subject';
}

/** ["email", <email>, "password"]: the password's hash. */
const isPasswordRecord = (key: string[]) => key.length === 3 && key[0] === 'email' && key[2] === 'password';
/** Longer than KV keeps answering with what it held before a write (about a minute). */
const RECENT_PASSWORD_MS = 2 * 60_000;
/** A write holds the lock at most this long; the tries below take less. */
const LOCK_MS = 30_000;
const LOCK_WAIT_MS = 20_000;
/** KV takes one write a second for a key: a second save right after the first is tried again. */
const KV_TRIES = 3;
const KV_RETRY_MS = 1100;
const KV_TIMEOUT_MS = 5000;
/** In D1 for a password that was deleted, while KV can still answer with it. */
const DELETED = { deleted: true };
const isDeleted = (saved: unknown) => JSON.stringify(saved) === JSON.stringify(DELETED);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One change of an email's password at a time, so both stores end with the same one. */
async function withPasswordLock<T>(store: AtomicStorageAdapter, email: string, work: () => Promise<T>): Promise<T> {
	const key = ['password_lock', email];
	const owner = crypto.randomUUID();
	const until = Date.now() + LOCK_WAIT_MS;
	while (!(await store.add(key, owner, new Date(Date.now() + LOCK_MS)))) {
		if (Date.now() >= until) throw new Error('Another change of this password has not finished');
		await sleep(100);
	}
	try {
		return await work();
	} finally {
		// Only our own lock; if this fails it ends by itself
		await store.replace(key, owner, owner, new Date(0)).catch(() => false);
	}
}

/** `late` gets a write that did not end in time: it can still land. `superseded`: no need to try again. */
async function putWithRetry(put: () => Promise<void>, late?: (write: Promise<void>) => void, superseded?: () => Promise<boolean>): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		const write = put();
		let timedOut = false;
		try {
			return await Promise.race([
				write,
				sleep(KV_TIMEOUT_MS).then(() => {
					timedOut = true;
					throw new Error('KV did not answer in time');
				}),
			]);
		} catch (error) {
			if (timedOut) late?.(write);
			if (attempt >= KV_TRIES) throw error;
			await sleep(KV_RETRY_MS);
			if (await superseded?.()) return;
		}
	}
}

/**
 * A password works as soon as it is saved. KV can answer with the old record, or "none", for about a
 * minute after the write, and a reset reads the record just before it writes it. So the hash of a
 * saved password is also in the atomic store (D1), where it counts for two minutes; the 10-minute
 * sweep then deletes it (services/token-cleanup.ts). Both are read at once, whatever the address.
 *
 * A deleted password is the same: D1 says so for those two minutes, whatever KV answers.
 *
 * D1 is written first: when it fails, nothing changed. When KV fails, D1 gets the old password back,
 * unless a newer change is there by then. So for two minutes D1 has the right one, and a KV write that
 * lands after its time is put right from it (`waitUntil`). KV has no conditional write, so one that
 * lands after this Worker has ended cannot be.
 */
export function withRecentPasswords(storage: StorageAdapter, waitUntil?: (promise: Promise<unknown>) => void): StorageAdapter {
	const recent = storage.atomic;
	if (!recent) return storage;
	const recentKey = (key: string[]) => ['recent_password', key[1]!];
	const soon = () => new Date(Date.now() + RECENT_PASSWORD_MS);

	/** After a KV write that landed late: KV gets what D1 has, if that is something else. */
	async function putRight(key: string[], written: unknown, since: number, write: Promise<void>): Promise<void> {
		await write.catch(() => undefined);
		await withPasswordLock(recent!, key[1]!, async () => {
			// Later D1 may have no row because its time is over, not because there is no password
			if (Date.now() - since > RECENT_PASSWORD_MS / 2) return;
			const right = await recent!.get(recentKey(key));
			if (JSON.stringify(right) === JSON.stringify(written)) return;
			await putWithRetry(() => (right && !isDeleted(right) ? storage.set(key, right) : storage.remove(key)));
		});
	}

	/** One change of a password in both stores: `value` is the new hash or DELETED, `put` its KV write. */
	async function write(key: string[], value: unknown, put: () => Promise<void>): Promise<void> {
		await withPasswordLock(recent!, key[1]!, async () => {
			const before = (await recent!.get(recentKey(key))) ?? (await storage.get(key));
			const since = Date.now();
			await recent!.set(recentKey(key), value, soon());
			try {
				await putWithRetry(
					put,
					(late) => {
						const done = putRight(key, value, since, late).catch((error: unknown) => {
							logger.error('A late password write could not be put right', { error: error instanceof Error ? error.message : String(error) });
						});
						waitUntil?.(done);
					},
					async () => JSON.stringify(await recent!.get(recentKey(key))) !== JSON.stringify(value),
				);
			} catch (error) {
				// Only our own row: a newer change keeps its password. Without an old one the row ends now.
				await recent!.replace(recentKey(key), value, before ?? value, before ? soon() : new Date(0));
				throw error;
			}
		});
	}

	return {
		...storage,
		async get(key) {
			if (!isPasswordRecord(key)) return storage.get(key);
			const [saved, held] = await Promise.all([recent.get(recentKey(key)), storage.get(key)]);
			return isDeleted(saved) ? undefined : (saved as Record<string, unknown> | undefined) ?? held;
		},
		set: (key, value, expiry) => (isPasswordRecord(key) ? write(key, value, () => storage.set(key, value, expiry)) : storage.set(key, value, expiry)),
		remove: (key) => (isPasswordRecord(key) ? write(key, DELETED, () => storage.remove(key)) : isSubjectRecord(key) ? putWithRetry(() => storage.remove(key)) : storage.remove(key)),
	};
}
