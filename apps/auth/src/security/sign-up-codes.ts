/**
 * Sign-up codes: each browser has its own, and an address gets a limited number a day.
 *
 * - `signUpIn`: the code's row (password-attempts.ts) belongs to the browser that asked for it, so
 *   asking again or wrong tries in another browser change nothing for it. The browser is known by the
 *   issuer's flow cookie, which every sign-in sets; only its hash is stored.
 * - `takeSignUpCode`: codes sent to an address in a day. One network gets CODES_PER_NETWORK,
 *   and an IPv6 /48 (what one customer can have) CODES_PER_SITE in all its networks. After CODES_PER_DAY in all, a network still gets LATE_CODES_PER_NETWORK, up to MOST_CODES_PER_DAY: so
 *   one person who asks for many codes does not end sign-up for whoever has the address. With 5 tries
 *   a code, that maximum also limits the guesses for an address, whatever number of browsers.
 *
 * The counts are in openauth_atomic for a day from the first code; a code that was not sent does not count.
 *
 * - `takeResetCode`: the same limits for Forgot password, with counts of their own: asking for one kind
 *   of code uses up nothing of the other.
 */
import { FLOW_BIND_COOKIE } from '@al-ummah-now/openauth/flow';
import { D1AtomicStorage } from '../storage/d1-atomic';
import type { SignUpPurpose } from './password-attempts';

export const CODES_PER_NETWORK = 5;
export const CODES_PER_SITE = 10;
export const CODES_PER_DAY = 20;
export const LATE_CODES_PER_NETWORK = 2;
export const MOST_CODES_PER_DAY = 100;
export const SIGN_UP_DAY_SECONDS = 24 * 60 * 60;

async function shortHash(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The purpose of a sign-up code asked for, or typed, in this request's browser. */
export async function signUpIn(request: Request): Promise<SignUpPurpose> {
	const cookie = new RegExp(`(?:^|;\\s*)${FLOW_BIND_COOKIE}=([^;]+)`).exec(request.headers.get('Cookie') ?? '')?.[1] ?? '';
	return `sign_up:${await shortHash(cookie)}`;
}

/** An IPv4 address, or the first groups of an IPv6 one: 4 are its /64 (a home or a phone has that many addresses), 3 its /48. */
export function networkOf(ip: string, groups = 4): string {
	if (!ip.includes(':')) return ip;
	const [head = '', tail] = ip.toLowerCase().split('::');
	const start = head ? head.split(':') : [];
	const end = tail ? tail.split(':') : [];
	const all = tail === undefined ? start : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end];
	return all.slice(0, groups).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

const countsOf = (email: string) => ['sign_up_codes', email.toLowerCase()];

/** Counts a code about to be sent; null when there are too many today. `giveBack` when it was not sent. */
export async function takeSignUpCode(db: D1Database, email: string, ip: string): Promise<{ giveBack(): Promise<void> } | null> {
	return takeCode(db, email, ip, '');
}

/**
 * Counts a Forgot password request; null when there are too many today. `last`: the address has no more
 * today, from any network. Nothing is given back when no email goes out: an address without an account
 * never gets one, and the two must look the same from outside.
 */
export async function takeResetCode(db: D1Database, email: string, ip: string): Promise<{ last: boolean } | null> {
	const taken = await takeCode(db, email, ip, 'reset:');
	return taken && { last: taken.total === MOST_CODES_PER_DAY };
}

async function takeCode(db: D1Database, email: string, ip: string, kind: '' | 'reset:'): Promise<{ total: number; giveBack(): Promise<void> } | null> {
	const store = D1AtomicStorage(db);
	const until = new Date(Date.now() + SIGN_UP_DAY_SECONDS * 1000);
	const counter = async (name: string) => [...countsOf(email), await shortHash(`${email.toLowerCase()}\n${kind}${name}`)];
	const taken: string[][] = [];
	const take = (key: string[]) => {
		taken.push(key);
		return store.increment!(key, 1, until);
	};
	const giveBack = async () => {
		for (const key of taken) await store.increment!(key, -1, until);
	};
	const refuse = async () => {
		await giveBack();
		return null;
	};

	const here = await take(await counter(networkOf(ip)));
	if (here > CODES_PER_NETWORK) return refuse();
	if (ip.includes(':') && (await take(await counter(`${networkOf(ip, 3)}/48`))) > CODES_PER_SITE) return refuse();
	const total = await take([...countsOf(email), `${kind}all`]);
	if (total <= CODES_PER_DAY || (here <= LATE_CODES_PER_NETWORK && total <= MOST_CODES_PER_DAY)) return { total, giveBack };
	return refuse();
}
