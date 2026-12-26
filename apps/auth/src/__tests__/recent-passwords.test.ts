/** A saved password in KV and D1 (storage/auth-storage.ts): both end with the same one, also when a write fails or two overlap. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import '../test-setup';
import { D1AtomicStorage } from '../storage/d1-atomic';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { withRecentPasswords } from '../storage/auth-storage';
import type { AtomicStorageAdapter, StorageAdapter } from '@al-ummah-now/openauth/storage/storage';

afterEach(() => {
	vi.restoreAllMocks();
});

const newKey = () => ['email', `rp-${crypto.randomUUID().slice(0, 8)}@mail.alummahnow.net`, 'password'];
const kv = () => CloudflarePatchedStorage({ namespace: env.AUTH_STORAGE });
const d1 = () => D1AtomicStorage(env.AUTH_DB);
const store = (kvPart: Partial<StorageAdapter> = {}, d1Part: Partial<AtomicStorageAdapter> = {}) =>
	withRecentPasswords({ ...kv(), ...kvPart, atomic: { ...d1(), ...d1Part } });
const inKv = (key: string[]) => kv().get(key);
const inD1 = (key: string[]) => d1().get(['recent_password', key[1]!]);
const down = async () => {
	throw new Error('down');
};

describe('a write that fails', () => {
	it('D1: the old password stays the only one', async () => {
		const key = newKey();
		await kv().set(key, { hash: 'old' });
		await expect(store({}, { set: down }).set(key, { hash: 'new' })).rejects.toThrow('down');
		expect(await inKv(key)).toEqual({ hash: 'old' });
		expect(await store().get(key)).toEqual({ hash: 'old' });
	});

	it.each(['long ago', 'just now'])('KV: the old password (saved %s) stays the only one', async (when) => {
		const key = newKey();
		await (when === 'just now' ? store() : kv()).set(key, { hash: 'old' });
		const put = vi.fn(down);
		await expect(store({ set: put }).set(key, { hash: 'new' })).rejects.toThrow('down');
		expect(put).toHaveBeenCalledTimes(3);
		expect(await store().get(key)).toEqual({ hash: 'old' });
		expect(await inD1(key)).toEqual({ hash: 'old' });
		// The lock is free again
		await store().set(key, { hash: 'next' });
		expect(await store().get(key)).toEqual({ hash: 'next' });
	}, 15_000);

	it('KV, and there was no password: there is none after it', async () => {
		const key = newKey();
		await expect(store({ set: down }).set(key, { hash: 'new' })).rejects.toThrow('down');
		expect(await store().get(key)).toBeUndefined();
		expect(await inD1(key)).toBeUndefined();
	}, 15_000);

	it('KV, and a newer password is there by then: it stays', async () => {
		const key = newKey();
		let calls = 0;
		const put = async () => {
			// As after the end of this change's lock
			if (++calls === 3) await d1().set(['recent_password', key[1]!], { hash: 'newer' }, new Date(Date.now() + 60_000));
			throw new Error('down');
		};
		await expect(store({ set: put }).set(key, { hash: 'new' })).rejects.toThrow('down');
		expect(await inD1(key)).toEqual({ hash: 'newer' });
	}, 15_000);

	it('KV once, and a newer password is there by then: it is not tried again', async () => {
		const key = newKey();
		const put = vi.fn(async () => {
			await d1().set(['recent_password', key[1]!], { hash: 'newer' }, new Date(Date.now() + 60_000));
			throw new Error('down');
		});
		await store({ set: put }).set(key, { hash: 'new' });
		expect(put).toHaveBeenCalledTimes(1);
		expect(await inD1(key)).toEqual({ hash: 'newer' });
	}, 15_000);

	it('KV refuses once (one write a second for a key): it is tried again', async () => {
		const key = newKey();
		let calls = 0;
		await store({ set: async (...args) => (++calls === 1 ? await down() : kv().set(...args)) }).set(key, { hash: 'new' });
		expect(await inKv(key)).toEqual({ hash: 'new' });
		expect(await inD1(key)).toEqual({ hash: 'new' });
	});
});

it.each([
	['KV', [400, 50, 0], [0, 0, 0]],
	['D1', [0, 100, 200], [500, 250, 0]],
] as const)('changes at the same time end with the same password in both, with slow writes to %s', async (_slow, kvMs, d1Ms) => {
	const key = newKey();
	const slow = (n: number) => store(
		{ set: async (...args) => (await scheduler.wait(kvMs[n]!), kv().set(...args)) },
		{ set: async (...args) => (await scheduler.wait(d1Ms[n]!), d1().set(...args)) },
	);
	await Promise.all(['a', 'b', 'c'].map((hash, n) => slow(n).set(key, { hash })));
	const saved = await inKv(key);
	expect(saved).toBeDefined();
	expect(await inD1(key)).toEqual(saved);
}, 15_000);

it('a failed change next to one that works leaves the one that works in both', async () => {
	const key = newKey();
	await kv().set(key, { hash: 'old' });
	const works = store({ set: async (...args) => (await scheduler.wait(200), kv().set(...args)) });
	const results = await Promise.allSettled([works.set(key, { hash: 'works' }), store({ set: down }).set(key, { hash: 'fails' })]);
	expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
	expect(await inKv(key)).toEqual({ hash: 'works' });
	expect(await store().get(key)).toEqual({ hash: 'works' });
}, 15_000);

describe('a KV write that does not end in time', () => {
	/** Its first `n` writes hang; `land` lets them through, late. */
	const hanging = (n: number, after: StorageAdapter['set'] = (...args) => kv().set(...args)) => {
		const work: Promise<unknown>[] = [];
		const held: (() => void)[] = [];
		const writes: Promise<void>[] = [];
		let calls = 0;
		const set: StorageAdapter['set'] = async (...args) => {
			if (++calls > n) return after(...args);
			const landed = new Promise<void>((resolve) => void held.push(resolve)).then(() => kv().set(...args));
			writes.push(landed);
			await landed;
		};
		const s = withRecentPasswords({ ...kv(), set, atomic: d1() }, (p) => void work.push(p));
		return { s, calls: () => calls, land: async () => {
			held.forEach((go) => go());
			await Promise.all(writes);
			await Promise.all(work);
		} };
	};

	it('is tried again', async () => {
		const key = newKey();
		const { s, calls, land } = hanging(1);
		await s.set(key, { hash: 'new' });
		expect(calls()).toBe(2);
		expect(await inKv(key)).toEqual({ hash: 'new' });
		await land();
		expect(await inKv(key)).toEqual({ hash: 'new' });
	}, 15_000);

	it('and lands after a newer change: the newer password stays', async () => {
		const key = newKey();
		const { s, land } = hanging(1);
		await s.set(key, { hash: 'new' });
		await store().set(key, { hash: 'newer' });
		await land();
		expect(await inKv(key)).toEqual({ hash: 'newer' });
		expect(await inD1(key)).toEqual({ hash: 'newer' });
	}, 15_000);

	it('and lands after the password was removed: it stays removed', async () => {
		const key = newKey();
		const { s, land } = hanging(1);
		await s.set(key, { hash: 'new' });
		await store().remove(key);
		await land();
		expect(await store().get(key)).toBeUndefined();
	}, 15_000);

	it.each([{ hash: 'old' }, undefined])('and lands after the change failed: the password is as before (%o)', async (old) => {
		const key = newKey();
		if (old) await kv().set(key, old);
		let failed = false;
		const { s, land } = hanging(1, async (...args) => (failed ? kv().set(...args) : await down()));
		await expect(s.set(key, { hash: 'new' })).rejects.toThrow('down');
		failed = true;
		await land();
		expect(await inKv(key)).toEqual(old);
		expect(await store().get(key)).toEqual(old);
	}, 20_000);
});

it('other records do not touch D1', async () => {
	const spy = vi.fn(down);
	const s = store({}, { get: spy, set: spy, add: spy });
	await s.set(['email', 'x@mail.alummahnow.net', 'subject'], 'sub');
	expect(await s.get(['email', 'x@mail.alummahnow.net', 'subject'])).toBe('sub');
	expect(spy).not.toHaveBeenCalled();
});

describe('a deleted password', () => {
	it('is gone at once, also where KV still answers with it, until a new one is saved', async () => {
		const key = newKey();
		await kv().set(key, { hash: 'old' });
		const late = () => store({ get: async () => ({ hash: 'old' }) });
		await late().remove(key);
		expect(await late().get(key)).toBeUndefined();
		expect(await inKv(key)).toBeUndefined();
		await late().set(key, { hash: 'new' });
		expect(await late().get(key)).toEqual({ hash: 'new' });
	});

	it('KV fails: it is still the password', async () => {
		const key = newKey();
		await store().set(key, { hash: 'old' });
		await expect(store({ remove: down }).remove(key)).rejects.toThrow('down');
		expect(await store().get(key)).toEqual({ hash: 'old' });
	}, 15_000);
});
