/**
 * Passkeys end to end through the real worker (AUTH-PASSKEYS): the
 * after-sign-in card, adding a passkey, signing in with it (amr passkey),
 * the account hub API, staff rules (first passkey needs an emailed code, last
 * passkey can't be removed), the enforcement deadline, setup links, CSRF.
 *
 * A software ES256 authenticator stands in for the browser and device.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { mockResend } from './helpers/mock-resend';
import { decodeJwt } from 'jose';
import worker from '../index';
import { AUTO_CONTINUE_MS } from '../passkeys/pages';
import { setupDatabase } from '../test-setup';
import { PROFILE, registerTestClients } from './helpers/clients';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { clearPolicyCache, deadlineFor, isStaff, passkeyBlocked, passkeyDeadline, writeStaffPasskeySetting } from '../passkeys/policy';
import { createSetupTicket, peekSetupTicket, useSetupTicket, defaultPasskeyName, cleanPasskeyName } from '../passkeys/store';
import { cardEnabledFor } from '../passkeys/card';
import { markRunUser, RUN_USERS_FLAG } from '../utils/e2e-sink';
import { PASSKEY_CODES_PER_HOUR } from '../security/passkey-codes';
import { safeReturnTo, signRegistration, readRegistration, staffWithoutPasskey, STAFF_OF_ROLE_SQL } from '../passkeys/routes';

const ISSUER = 'http://localhost:3301';
const RP_ID = 'localhost';
const PASSWORD = 'Passkeys-Test-123!';
// A Resend key that resolves, so emailed-code features are on (email-unconfigured.test.ts
// covers them without one). Resend itself is a mock: nothing leaves the test.
const E = { ...(env as object), RESEND_API_KEY: 're_test_unused', FRONTCHANNEL_LOGOUT_URLS: 'http://localhost:3000/logout' } as unknown as Env;
const QA = {
	...E,
	ENVIRONMENT: 'qa',
	OPENAUTH_ISSUER: 'https://auth.qa.alummahnow.net',
	SESSION_SECRET: 'ab'.repeat(32),
	E2E_RUN_USERS: RUN_USERS_FLAG,
	E2E_CODE_SINK_SECRET: 'e2e-secret-for-tests',
	TEST_PROMOTE_SECRET: 'promote-secret-for-tests',
};

// ---------- minimal CBOR (maps, ints, byte and text strings) ----------
function cborHead(major: number, n: number): number[] {
	if (n < 24) return [(major << 5) | n];
	if (n < 256) return [(major << 5) | 24, n];
	if (n < 65536) return [(major << 5) | 25, n >> 8, n & 255];
	return [(major << 5) | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function cbor(v: unknown): number[] {
	if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
	if (typeof v === 'string') {
		const b = [...new TextEncoder().encode(v)];
		return [...cborHead(3, b.length), ...b];
	}
	if (v instanceof Uint8Array) return [...cborHead(2, v.length), ...v];
	if (v instanceof Map) {
		const out = cborHead(5, v.size);
		for (const [k, val] of v) out.push(...cbor(k), ...cbor(val));
		return out;
	}
	throw new Error('cbor: unsupported');
}
const b64url = (b: Uint8Array | ArrayBuffer) =>
	btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

function der(raw: Uint8Array) {
	const int = (x: Uint8Array) => {
		let i = 0;
		while (i < x.length - 1 && x[i] === 0) i++;
		let v = [...x.slice(i)];
		if (v[0] & 0x80) v = [0, ...v];
		return [0x02, v.length, ...v];
	};
	const r = int(raw.slice(0, 32));
	const s = int(raw.slice(32));
	return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}

class SoftAuthenticator {
	id = crypto.getRandomValues(new Uint8Array(16));
	counter = 0;
	keys!: CryptoKeyPair;
	async init() {
		this.keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
		return this;
	}
	get credentialId() {
		return b64url(this.id);
	}
	async create(options: any, origin = ISSUER) {
		const jwk = (await crypto.subtle.exportKey('jwk', this.keys.publicKey)) as JsonWebKey;
		const cose = new Map<number, unknown>([
			[1, 2],
			[3, -7],
			[-1, 1],
			[-2, fromB64url(jwk.x!)],
			[-3, fromB64url(jwk.y!)],
		]);
		const rpHash = await sha256(new TextEncoder().encode(options.rp.id));
		const authData = new Uint8Array([
			...rpHash,
			0x45, // UP + UV + AT
			0, 0, 0, 0,
			...new Uint8Array(16), // aaguid
			0, this.id.length,
			...this.id,
			...cbor(cose),
		]);
		const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin }));
		const attestationObject = new Uint8Array(cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])));
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: 'public-key',
			clientExtensionResults: {},
			response: { clientDataJSON: b64url(clientDataJSON), attestationObject: b64url(attestationObject), transports: ['internal'] },
		};
	}
	async get(options: any, origin = ISSUER) {
		this.counter++;
		const rpHash = await sha256(new TextEncoder().encode(options.rpId));
		const authData = new Uint8Array(37);
		authData.set(rpHash);
		authData[32] = 0x05;
		new DataView(authData.buffer).setUint32(33, this.counter);
		const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin }));
		const signed = new Uint8Array([...authData, ...(await sha256(clientDataJSON))]);
		const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.keys.privateKey, signed));
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: 'public-key',
			clientExtensionResults: {},
			response: { clientDataJSON: b64url(clientDataJSON), authenticatorData: b64url(authData), signature: b64url(der(raw)) },
		};
	}
}

// ---------- a browser against the worker ----------
class Browser {
	jar = new Map<string, string>();
	constructor(private readonly bindings: Env = E, private readonly issuer = ISSUER) {}
	async fetch(path: string, init: RequestInit = {}) {
		const headers = new Headers(init.headers);
		headers.set('host', new URL(this.issuer).host);
		headers.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '));
		const ctx = createExecutionContext();
		const res = await worker.fetch(new Request(new URL(path, this.issuer), { ...init, headers, redirect: 'manual' }), this.bindings, ctx);
		await waitOnExecutionContext(ctx);
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			const i = pair.indexOf('=');
			const value = pair.slice(i + 1);
			if (!value || /max-age=0/i.test(c)) this.jar.delete(pair.slice(0, i));
			else this.jar.set(pair.slice(0, i), value);
		}
		return res;
	}
	api(path: string, body: unknown = {}, origin: string | null = ISSUER) {
		return this.fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
			body: JSON.stringify(body),
		});
	}
	form(path: string, body: Record<string, string>) {
		return this.fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(body).toString(),
		});
	}
	verifier = '';
	async startSignIn() {
		this.verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
		const challenge = b64url(await sha256(new TextEncoder().encode(this.verifier)));
		const start = await this.fetch(
			`/authorize?client_id=${PROFILE.id}&response_type=code&state=s&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&code_challenge=${challenge}&code_challenge_method=S256&prompt=login`
		);
		const login = start.headers.get('location')!;
		expect(login).toContain('/password/authorize');
		return login;
	}
	async exchange(location: string) {
		const code = new URL(location).searchParams.get('code')!;
		const res = await this.fetch('/token', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: PROFILE.redirect, client_id: PROFILE.id, code_verifier: this.verifier }).toString(),
		});
		expect(res.status).toBe(200);
		return (await res.json()) as { access_token: string; refresh_token: string };
	}
	/** Password sign-in; returns the response (card page or redirect). */
	async passwordSignIn(email: string) {
		const login = await this.startSignIn();
		return this.form(login, { email, password: PASSWORD });
	}
	async passkeySignIn(a: SoftAuthenticator) {
		const login = await this.startSignIn();
		const search = new URL(login, ISSUER).search;
		const opts = await this.fetch(`/passkey/options${search}`, { method: 'POST' });
		expect(opts.status).toBe(200);
		const assertion = await a.get(await opts.json());
		return this.form(`/passkey/verify${search}`, { credential: JSON.stringify(assertion) });
	}
	async addPasskey(a: SoftAuthenticator, body: Record<string, unknown> = {}) {
		const res = await this.api('/passkeys/register/options', body);
		const j = (await res.json()) as any;
		if (!j.options) return j;
		const cred = await a.create(j.options);
		return (await (await this.api('/passkeys/register/verify', { credential: cred, token: j.token })).json()) as any;
	}
}

/** The continue URL inside a card page. */
async function cardContinue(res: Response) {
	expect(res.status).toBe(200);
	const html = await res.text();
	const m = html.match(/"continueUrl":"([^"]+)"/);
	expect(m).toBeTruthy();
	return { html, location: JSON.parse(`"${m![1]}"`) as string };
}

async function makeUser(email: string) {
	const storage = CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE });
	await Storage.set(storage, ['email', email, 'password'], await ScryptHasher().hash(PASSWORD));
}
async function userIdOf(email: string) {
	return (await E.AUTH_DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>())!.id;
}
async function grant(user: string, roleId: string, assignedAt = Date.now()) {
	await E.AUTH_DB.prepare(`INSERT OR REPLACE INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by) VALUES (?, ?, 'default', ?, 'test')`)
		.bind(user, roleId, assignedAt)
		.run();
}
const unique = () => crypto.randomUUID().slice(0, 8);

const resend = mockResend();
beforeAll(() => resend.install());
afterAll(() => resend.restore());

describe('passkeys (worker)', () => {
	beforeAll(async () => {
		await setupDatabase();
		await registerTestClients();
		const now = Date.now();
		for (const [id, name] of [
			['role_member', 'Member'],
			['role_admin', 'Admin'],
			['role_super_admin', 'Super Admin'],
		]) {
			await E.AUTH_DB.prepare(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, created_at, updated_at) VALUES (?, ?, 'default', ?, ?)`)
				.bind(id, name, now, now)
				.run();
		}
	});
	beforeEach(async () => {
		await E.AUTH_DB.prepare(`DELETE FROM auth_settings`).run();
		clearPolicyCache();
	});

	it('card after sign-in, add a passkey, then sign in with it (amr passkey, no card)', async () => {
		const email = `pk-user-${unique()}@example.com`;
		await makeUser(email);
		const browser = new Browser();
		const card = await cardContinue(await browser.passwordSignIn(email));
		expect(card.html).toContain('Sign in faster next time');
		expect(card.location.startsWith(PROFILE.redirect)).toBe(true);
		// The code behind the card is still redeemable, with amr pwd
		const first = await browser.exchange(card.location);
		expect(decodeJwt(first.access_token).amr).toEqual(['pwd']);

		const a = await new SoftAuthenticator().init();
		const added = await browser.addPasskey(a);
		expect(added.ok).toBe(true);
		const row = await E.AUTH_DB.prepare('SELECT user_id, device_type, name FROM webauthn_credentials WHERE id = ?').bind(a.credentialId).first<any>();
		expect(row.user_id).toBe(await userIdOf(email));

		const fresh = new Browser();
		const res = await fresh.passkeySignIn(a);
		expect(res.status).toBe(302);
		const tokens = await fresh.exchange(res.headers.get('location')!);
		const claims = decodeJwt(tokens.access_token) as any;
		expect(claims.amr).toEqual(['passkey']);
		expect(claims.properties.email).toBe(email);
		expect(typeof claims.auth_time).toBe('number');
	});

	it('the sign-in page offers the passkey button; an unknown passkey goes back with an error', async () => {
		const browser = new Browser();
		const login = await browser.startSignIn();
		const page = await (await browser.fetch(login)).text();
		expect(page).toContain('Sign in with a passkey');
		const stranger = await new SoftAuthenticator().init();
		const res = await browser.passkeySignIn(stranger);
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toContain('passkey_error=1');
	});

	it('"Not now" hides the card for 30 days', async () => {
		const email = `pk-later-${unique()}@example.com`;
		await makeUser(email);
		const browser = new Browser();
		await cardContinue(await browser.passwordSignIn(email));
		expect((await browser.api('/passkeys/prompt/dismiss')).status).toBe(204);
		const again = await new Browser().passwordSignIn(email);
		expect(again.status).toBe(302);
	});

	it('account hub: list, rename, remove and undo', async () => {
		const email = `pk-hub-${unique()}@example.com`;
		await makeUser(email);
		const browser = new Browser();
		const card = await cardContinue(await browser.passwordSignIn(email));
		const { access_token } = await browser.exchange(card.location);
		const a = await new SoftAuthenticator().init();
		expect((await browser.addPasskey(a)).ok).toBe(true);
		const auth = { authorization: `Bearer ${access_token}` };

		const list = (await (await browser.fetch('/account/passkeys', { headers: auth })).json()) as any;
		expect(list.passkeys).toHaveLength(1);
		expect(list.canAdd).toBe(true);
		expect(list.passkeys[0].id).toBe(a.credentialId);
		expect(list.passkeys[0]).not.toHaveProperty('publicKey');

		const renamed = await browser.fetch(`/account/passkeys/${a.credentialId}`, { method: 'PATCH', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ name: '  Work laptop  ' }) });
		expect(((await renamed.json()) as any).name).toBe('Work laptop');

		expect((await browser.fetch(`/account/passkeys/${a.credentialId}`, { method: 'DELETE', headers: auth })).status).toBe(200);
		expect(((await (await browser.fetch('/account/passkeys', { headers: auth })).json()) as any).passkeys).toHaveLength(0);
		// A removed passkey can't sign in
		expect((await new Browser().passkeySignIn(a)).status).toBe(303);
		// Undo
		expect((await browser.fetch(`/account/passkeys/${a.credentialId}/restore`, { method: 'POST', headers: auth })).status).toBe(200);
		expect((await new Browser().passkeySignIn(a)).status).toBe(302);
	});

	it('staff: the first passkey needs the emailed code; the last one cannot be removed', async () => {
		const email = `pk-staff-${unique()}@example.com`;
		await makeUser(email);
		// First sign-in creates the account; then make them an admin
		const first = new Browser();
		await first.exchange((await cardContinue(await first.passwordSignIn(email))).location);
		await grant(await userIdOf(email), 'role_admin');

		const browser = new Browser();
		const card = await cardContinue(await browser.passwordSignIn(email));
		expect(card.html).toContain('Your role needs a passkey');
		// Three steps, the first current; enforcement off: the skip says the password keeps working
		expect(card.html).toMatch(/<li data-step="1" data-state="current" aria-current="step">/);
		expect(card.html).toContain('data-action="send-code"');
		expect(card.html).toContain('>Not now, keep using my password</button>');
		const { access_token } = await browser.exchange(card.location);
		// The account hub's "Add a passkey": offered while Auth can send the code, hidden without email
		const hub = async () => (await (await browser.fetch('/account/passkeys', { headers: { authorization: `Bearer ${access_token}` } })).json()) as any;
		expect(await hub()).toMatchObject({ staff: true, canAdd: true });
		(E as unknown as Record<string, unknown>).RESEND_API_KEY = '';
		try {
			expect(await hub()).toMatchObject({ staff: true, canAdd: false });
		} finally {
			(E as unknown as Record<string, unknown>).RESEND_API_KEY = 're_test_unused';
		}
		const a = await new SoftAuthenticator().init();
		expect((await browser.addPasskey(a)).error).toBe('wrong_code');
		expect((await browser.addPasskey(a, { code: '000000' })).error).toBe('wrong_code');

		// The code (development: logged, not emailed): set a known one the way the route does
		const { recordCode } = await import('../security/password-attempts');
		await recordCode(E.AUTH_DB, 'passkey', email, '424242');
		expect((await browser.addPasskey(a, { code: '424242' })).ok).toBe(true);

		const auth = { authorization: `Bearer ${access_token}` };
		const del = await browser.fetch(`/account/passkeys/${a.credentialId}`, { method: 'DELETE', headers: auth });
		expect(del.status).toBe(409);
		expect(((await del.json()) as any).error).toBe('last_staff_passkey');
	});

	it('emailed codes: five an hour for an account, also at the same time; one too many says how long to wait and leaves the last code working', async () => {
		const staff = async () => {
			const email = `pk-codes-${unique()}@example.com`;
			await makeUser(email);
			const first = new Browser();
			await first.exchange((await cardContinue(await first.passwordSignIn(email))).location);
			await grant(await userIdOf(email), 'role_admin');
			const browser = new Browser();
			await cardContinue(await browser.passwordSignIn(email));
			const ask = async (lang = 'en') => {
				const res = await browser.api(`/passkeys/email-code?lang=${lang}`);
				return { status: res.status, body: (await res.json()) as { sent: boolean; error?: string; message?: string } };
			};
			const row = () => E.AUTH_DB.prepare('SELECT code_hash, attempts, expires_at FROM password_codes WHERE email = ?').bind(`passkey:${email}`).first();
			return { email, ask, row };
		};
		const one = await staff();
		expect(await one.ask()).toEqual({ status: 200, body: { sent: true } });
		const code = await one.row();
		// An email that does not go out does not count, and leaves the code before it as it was
		const down = mockResend(() => new Response(JSON.stringify({ statusCode: 500, name: 'internal_server_error', message: 'x' }), { status: 500 }));
		down.install();
		try {
			for (let i = 0; i < 6; i++) expect(await one.ask()).toEqual({ status: 502, body: { sent: false, error: 'code_failed' } });
		} finally {
			down.restore();
		}
		expect(await one.row()).toEqual(code);

		const before = resend.sends.length;
		const together = await Promise.all(Array.from({ length: 10 }, () => one.ask()));
		expect(together.filter((r) => r.body.sent)).toHaveLength(PASSKEY_CODES_PER_HOUR - 1);
		expect(resend.sends.length - before).toBe(PASSKEY_CODES_PER_HOUR - 1);

		const last = await one.row();
		expect(await one.ask()).toEqual({ status: 429, body: { sent: false, error: 'code_limit', message: 'Too many codes requested. Try again in 60 minutes.' } });
		expect((await one.ask('ar')).body.message).toBe('طُلبت رموز كثيرة جدًا. يُرجى الانتظار ٦٠ دقيقة ثم المحاولة مرة أخرى.');
		expect(await one.row()).toEqual(last);
		// Another account has its own five
		expect((await (await staff()).ask()).body.sent).toBe(true);
		// The next hour starts again
		await E.AUTH_DB.prepare('UPDATE openauth_atomic SET expires_at = ? WHERE key = ?').bind(Date.now() - 1, `passkey_codes::${await userIdOf(one.email)}`).run();
		expect((await one.ask()).body.sent).toBe(true);
	}, 60_000);

	it('enforcement: staff tokens carry passkey_deadline; existing staff get 7 days', async () => {
		const email = `pk-deadline-${unique()}@example.com`;
		await makeUser(email);
		const b0 = new Browser();
		await b0.exchange((await cardContinue(await b0.passwordSignIn(email))).location);
		const id = await userIdOf(email);
		const enforcedAt = Date.now();
		await grant(id, 'role_admin', enforcedAt - 86_400_000);
		await writeStaffPasskeySetting(E.AUTH_DB, { enforced: true, enforcedAt, graceDays: 7 }, 'test');

		const browser = new Browser();
		const card = await cardContinue(await browser.passwordSignIn(email));
		// In the grace period the skip button names the last day of password sign-in
		const lastDay = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(enforcedAt + 7 * 86_400_000));
		expect(card.html).toContain(`>Not now, use my password until ${lastDay}</button>`);
		const tokens = await browser.exchange(card.location);
		const claims = decodeJwt(tokens.access_token) as any;
		expect(claims.properties.passkey_deadline).toBe(Math.floor((enforcedAt + 7 * 86_400_000) / 1000));
		expect(passkeyBlocked(claims)).toBe(false); // grace
		expect(passkeyBlocked(claims, claims.properties.passkey_deadline)).toBe(true);

		// Switched off: the next refresh drops the deadline
		await writeStaffPasskeySetting(E.AUTH_DB, { enforced: false, enforcedAt: null, graceDays: 7 }, 'test');
		const refreshed = await browser.fetch('/token', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: PROFILE.id }).toString(),
		});
		expect(refreshed.status).toBe(200);
		const r = decodeJwt(((await refreshed.json()) as any).access_token) as any;
		expect(r.properties.passkey_deadline).toBeUndefined();
		expect(r.amr).toEqual(['pwd']);
	});

	it('QA run fixtures can sign in and refresh after promotion with enforcement on', async () => {
		const email = `e2e+12345-1-admin-${unique()}@e2e.alummahnow.net`;
		const enforcedAt = Date.now() - 1000;
		await writeStaffPasskeySetting(E.AUTH_DB, { enforced: true, enforcedAt, graceDays: 7 }, 'test');
		await makeUser(email);

		const fixture = new Browser(QA, QA.OPENAUTH_ISSUER);
		const registered = await fixture.passwordSignIn(email);
		expect(registered.status).toBe(302);
		const promoted = await fixture.fetch(`/test/promote/${encodeURIComponent(email)}`, {
			method: 'POST',
			headers: { 'X-Test-Secret': QA.TEST_PROMOTE_SECRET, 'X-E2E-Secret': QA.E2E_CODE_SINK_SECRET },
		});
		expect(promoted.status).toBe(200);

		const browser = new Browser(QA, QA.OPENAUTH_ISSUER);
		const signedIn = await browser.passwordSignIn(email);
		expect(signedIn.status).toBe(302);
		const tokens = await browser.exchange(signedIn.headers.get('location')!);
		const refreshed = await browser.form('/token', {
			grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: PROFILE.id,
		});
		expect(refreshed.status).toBe(200);

		const { access_token: refreshedToken } = (await refreshed.json()) as { access_token: string };
		for (const token of [tokens.access_token, refreshedToken]) {
			const claims = decodeJwt(token) as Parameters<typeof passkeyBlocked>[0];
			expect(claims.amr).toEqual(['pwd']);
			expect(claims.properties?.roles).toContain('Admin');
			expect(claims.properties?.passkey_deadline).toBeUndefined();
			expect(passkeyBlocked(claims)).toBe(false);
		}
	});

	it('exempts only provisioned run addresses in enabled QA/stage deployments', async () => {
		const db = E.AUTH_DB;
		const enforcedAt = Date.now() - 1000;
		await writeStaffPasskeySetting(db, { enforced: true, enforcedAt, graceDays: 7 }, 'test');
		const expected = Math.floor(enforcedAt / 1000);
		const id = `pk-run-policy-${unique()}`;

		const addStaff = async (suffix: string, email: string, metadata: string | null = null) => {
			const userId = `${id}-${suffix}`;
			await db.prepare(
				`INSERT INTO users (id, tenant_id, email, status, created_at, updated_at, metadata)
				 VALUES (?, 'default', ?, 'active', ?, ?, ?)`
			).bind(userId, email, enforcedAt + 1, enforcedAt + 1, metadata).run();
			await grant(userId, 'role_admin', enforcedAt + 1);
			return userId;
		};
		const runEmail = (suffix: string) => `e2e+12345-1-${id}-${suffix}@e2e.alummahnow.net`;
		const staff = await addStaff('real', `${id}@example.com`);
		const unmarked = await addStaff('unmarked', runEmail('unmarked'));
		const malformed = await addStaff('malformed', runEmail('malformed'), '{"e2eRun":');
		const invalidMarker = await addStaff('invalid', runEmail('invalid'), '{"e2eRun":true}');
		const fixture = await addStaff('marked', runEmail('marked'));
		expect(await markRunUser(QA, db, { id: fixture, email: runEmail('marked') })).toBe(true);

		for (const userId of [staff, unmarked, malformed, invalidMarker]) {
			const deadline = await passkeyDeadline(db, userId, ['Admin'], QA);
			expect(deadline).toBe(expected);
			expect(passkeyBlocked({ amr: ['pwd'], properties: { roles: ['Admin'], passkey_deadline: deadline } })).toBe(true);
		}

		const stage = { ...QA, ENVIRONMENT: 'stage', OPENAUTH_ISSUER: 'https://auth.stage.alummahnow.net' };
		for (const deployment of [QA, stage]) {
			expect(await passkeyDeadline(db, fixture, ['Admin'], deployment)).toBeUndefined();
		}
		for (const deployment of [
			{ ...QA, ENVIRONMENT: 'production', OPENAUTH_ISSUER: 'https://auth.alummahnow.net' },
			{ ...QA, ENVIRONMENT: 'production' },
			{ ...QA, ENVIRONMENT: 'development' },
			{ ...QA, OPENAUTH_ISSUER: 'https://auth.alummahnow.net' },
			{ ...QA, E2E_RUN_USERS: undefined },
			{ ...QA, E2E_CODE_SINK_SECRET: undefined },
			{ ...QA, TEST_PROMOTE_SECRET: undefined },
		]) {
			expect(await passkeyDeadline(db, fixture, ['Admin'], deployment)).toBe(expected);
		}

		// A retained marker alone does not exempt an account with a different address.
		await db.prepare('UPDATE users SET email = ? WHERE id = ?').bind(`${id}-renamed@example.com`, fixture).run();
		expect(await passkeyDeadline(db, fixture, ['Admin'], QA)).toBe(expected);
	});

	it('staff without a passkey: the right accounts, in one batch however many staff there are', async () => {
		const id = `pk-staff-${unique()}`;
		const now = Date.now();
		const ids = { none: `${id}-none`, has: `${id}-has`, removed: `${id}-removed`, gone: `${id}-gone`, member: `${id}-member` };
		const db = E.AUTH_DB;
		const credential = (user: string, deletedAt: number | null) =>
			db
				.prepare(`INSERT INTO webauthn_credentials (id, user_id, public_key, device_type, name, created_at, deleted_at) VALUES (?1, ?2, 'k', 'singleDevice', 'n', ?3, ?4)`)
				.bind(`${user}-cred`, user, now, deletedAt);
		await db.batch([
			...Object.values(ids).map((u) =>
				db.prepare(`INSERT INTO users (id, tenant_id, email, status, created_at, updated_at) VALUES (?1, 'default', ?2, 'active', ?3, ?3)`).bind(u, `${u}@example.com`, now)
			),
			db.prepare(`UPDATE users SET deleted_at = ?2 WHERE id = ?1`).bind(ids.gone, now),
			credential(ids.has, null),
			credential(ids.removed, now),
		]);
		for (const u of [ids.none, ids.has, ids.removed, ids.gone]) await grant(u, 'role_admin', now);
		try {
			let queries = 0;
			let batches = 0;
			const counted = {
				prepare: (sql: string) => (queries++, db.prepare(sql)),
				batch: (statements: D1PreparedStatement[]) => (batches++, db.batch(statements)),
			} as unknown as D1Database;
			const before = await staffWithoutPasskey(counted);
			const listed = before.withoutPasskey.map((s) => s.id).filter((s) => s.startsWith(id));
			expect(listed.sort()).toEqual([ids.none, ids.removed].sort());
			expect(before.withoutPasskey.find((s) => s.id === ids.none)?.email).toBe(`${ids.none}@example.com`);
			// One role query plus one statement per staff role, sent together
			const perRole = queries;
			expect(batches).toBe(1);
			queries = 0;
			await grant(ids.member, 'role_admin', now);
			const after = await staffWithoutPasskey(counted);
			expect(after.staff).toBe(before.staff + 1);
			expect(queries).toBe(perRole);

			// openauth's own migrations create it (schema.snapshot.sql); the test schema is hand-made
			await db.prepare(`CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_role ON rbac_user_roles(role_id)`).run();
			const { results: plan } = await db.prepare(`EXPLAIN QUERY PLAN ${STAFF_OF_ROLE_SQL}`).bind('role_admin', 501).all<{ detail: string }>();
			expect(plan.filter((p) => /\bSCAN (?!CONSTANT)/.test(p.detail))).toEqual([]);
		} finally {
			const list = Object.values(ids);
			const marks = list.map((_, i) => `?${i + 1}`).join(',');
			await db.batch([
				db.prepare(`DELETE FROM webauthn_credentials WHERE user_id IN (${marks})`).bind(...list),
				db.prepare(`DELETE FROM rbac_user_roles WHERE user_id IN (${marks})`).bind(...list),
				db.prepare(`DELETE FROM users WHERE id IN (${marks})`).bind(...list),
			]);
		}
	});

	it('ceremonies refuse other origins (CSRF) and signed-out browsers', async () => {
		const browser = new Browser();
		expect((await browser.api('/passkeys/register/options', {}, 'https://evil.example')).status).toBe(403);
		expect((await browser.api('/passkeys/register/options', {}, null)).status).toBe(403);
		const signedOut = await browser.api('/passkeys/register/options');
		expect(signedOut.status).toBe(401);
		const page = await browser.fetch('/passkeys/setup');
		expect(await page.text()).toContain('Sign in first');
	});

	it('after a passkey is added the card and setup with a return target go on by themselves; setup without one stays', async () => {
		const autoContinue = (html: string) => JSON.parse(html.match(/"autoContinue":(true|false)/)![1]);
		const email = `pk-auto-${unique()}@example.com`;
		await makeUser(email);
		const browser = new Browser();
		const card = await cardContinue(await browser.passwordSignIn(email));
		expect(autoContinue(card.html)).toBe(true);
		expect(card.html).toContain(`"delay":${AUTO_CONTINUE_MS}`);
		expect(AUTO_CONTINUE_MS).toBe(1500);
		await browser.exchange(card.location);

		const withTarget = await (await browser.fetch(`/passkeys/setup?return_to=${encodeURIComponent('http://localhost:3000/#passkeys')}`)).text();
		expect(withTarget).toContain('data-page="passkey"');
		expect(autoContinue(withTarget)).toBe(true);
		expect(withTarget).toContain('Taking you back');
		const ar = await (await browser.fetch(`/passkeys/setup?lang=ar&return_to=${encodeURIComponent('http://localhost:3000/')}`)).text();
		expect(ar).toContain('جارٍ إعادتك');

		const noTarget = await (await browser.fetch('/passkeys/setup')).text();
		expect(noTarget).toContain('data-page="passkey"');
		expect(autoContinue(noTarget)).toBe(false);
		// Continue stays on every page as the way to go at once
		for (const html of [card.html, withTarget, noTarget]) expect(html).toContain('data-action="done"');
	});

	it('setup links are single use and per user', async () => {
		const { token } = await createSetupTicket(E.AUTH_DB, 'usr_a', 'usr_admin');
		expect(await peekSetupTicket(E.AUTH_DB, token)).toBe('usr_a');
		expect(await useSetupTicket(E.AUTH_DB, token, 'usr_b')).toBe(false);
		expect(await useSetupTicket(E.AUTH_DB, token, 'usr_a')).toBe(true);
		expect(await useSetupTicket(E.AUTH_DB, token, 'usr_a')).toBe(false);
		expect(await peekSetupTicket(E.AUTH_DB, token)).toBeNull();
	});

	it('registration tokens are signed and expire', async () => {
		const tok = await signRegistration(E as never, { u: 'u', s: 's', c: 'c', e: Date.now() + 1000 });
		expect((await readRegistration(E as never, tok))?.u).toBe('u');
		// Tamper the first signature character: the last one carries base64url padding bits a decoder ignores
		const [body, sig] = tok.split('.');
		expect(await readRegistration(E as never, `${body}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`)).toBeNull();
		expect(await readRegistration(E as never, tok, Date.now() + 5000)).toBeNull();
	});
});

describe('passkey policy and helpers', () => {
	it('staff roles', () => {
		expect(isStaff(['Super Admin'])).toBe(true);
		expect(isStaff(['Content Reviewer'])).toBe(true);
		expect(isStaff(['Billing Admin'])).toBe(true);
		expect(isStaff(['billing_viewer'])).toBe(true);
		expect(isStaff(['content_editor'])).toBe(true);
		expect(isStaff(['writer'])).toBe(true);
		expect(isStaff(['Member', 'Scholar'])).toBe(false);
	});
	it('deadlines: off, new staff (none), existing staff (grace)', () => {
		const at = 1_800_000_000_000;
		expect(deadlineFor({ enforced: false, enforcedAt: at, graceDays: 7 }, 0, ['Admin'])).toBeUndefined();
		expect(deadlineFor({ enforced: true, enforcedAt: at, graceDays: 7 }, at + 1, ['Admin'])).toBe(at / 1000);
		expect(deadlineFor({ enforced: true, enforcedAt: at, graceDays: 7 }, at - 1, ['Admin'])).toBe(at / 1000 + 7 * 86400);
		expect(deadlineFor({ enforced: true, enforcedAt: at, graceDays: 7 }, at - 1, ['Member'])).toBeUndefined();
	});
	it('consumer rule', () => {
		const props = { roles: ['Admin'], passkey_deadline: 100 };
		expect(passkeyBlocked({ amr: ['pwd'], properties: props }, 100)).toBe(true);
		expect(passkeyBlocked({ amr: ['pwd'], properties: props }, 99)).toBe(false);
		expect(passkeyBlocked({ amr: ['passkey'], properties: props }, 200)).toBe(false);
		expect(passkeyBlocked({ properties: props }, 200)).toBe(true);
		expect(passkeyBlocked({ amr: ['pwd'], properties: { roles: ['Admin'] } }, 200)).toBe(false);
	});
	it('card: off locally unless the address opts in; never for test domains', () => {
		expect(cardEnabledFor({ PASSKEY_PROMPT: 'off' }, 'a@gmail.com')).toBe(false);
		expect(cardEnabledFor({ PASSKEY_PROMPT: 'on' }, 'a@gmail.com')).toBe(true);
		expect(cardEnabledFor({ PASSKEY_PROMPT: 'on' }, 'e2e+1-1-x@e2e.alummahnow.net')).toBe(false);
		expect(cardEnabledFor({ PASSKEY_PROMPT: 'on' }, 'qa-admin@delivered.resend.dev')).toBe(false);
		expect(cardEnabledFor({ PASSKEY_PROMPT: 'off' }, 'e2e+1-1-pk-x@e2e.alummahnow.net')).toBe(true);
	});
	it('names and return targets', () => {
		expect(defaultPasskeyName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', true)).toBe('Passkey on iPhone or iPad');
		expect(cleanPasskeyName('  a\u0000b  ')).toBe('ab');
		expect(cleanPasskeyName('   ')).toBeNull();
		const env = { PROFILE_APP_URL: 'https://profile.auth.alummahnow.net/', FRONTCHANNEL_LOGOUT_URLS: 'https://admin.alummahnow.net/logout' } as never;
		expect(safeReturnTo('https://admin.alummahnow.net/x', env)).toBe('https://admin.alummahnow.net/x');
		expect(safeReturnTo('https://unlisted.alummahnow.net/x', env)).toBe('https://profile.auth.alummahnow.net/#passkeys');
		expect(safeReturnTo('https://evil.example/x', env)).toBe('https://profile.auth.alummahnow.net/#passkeys');
		expect(safeReturnTo('javascript:alert(1)', env)).toBe('https://profile.auth.alummahnow.net/#passkeys');
	});
});
