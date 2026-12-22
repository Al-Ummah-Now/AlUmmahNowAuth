/**
 * "Sessions and devices" (/settings/sessions) on the real worker: a person sees their own
 * sign-ins, and signing one out ends its refresh tokens, not only its row.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { decodeJwt } from 'jose';
import { isRefreshFamilyRevoked } from '@al-ummah-now/openauth/authorization-code';
import { ScryptHasher } from '@al-ummah-now/openauth/provider/password';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import worker from '../index';
import { setupDatabase } from '../test-setup';
import { authStorage } from '../storage/auth-storage';
import { CloudflarePatchedStorage } from '../storage/cloudflare-patched';
import { endDevice, listDevices } from '../revocation/devices';
import { MaintenanceFreezeError, clientScopeKey, revokeScope } from '../revocation/revocation-list';
import { getAuditEmitter } from '../audit-emitter';
import { deviceName } from '../ui/sessions-page';
import { PROFILE, registerTestClients } from './helpers/clients';

const ISSUER = 'http://localhost:3301';
const PASSWORD = 'Sessions-Page-123!';
const HOME = 'https://profile.auth.test';
const E = { ...(env as object), PROFILE_APP_URL: HOME, ACCESS_TOKEN_TTL: '900' } as unknown as Env;
const PATH = '/settings/sessions';
const AGENTS = {
	windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
	iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
	android: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
};

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class Browser {
	jar = new Map<string, string>();
	constructor(readonly email: string, readonly agent: string = AGENTS.windows) {}
	async fetch(path: string, init: RequestInit = {}) {
		const headers = new Headers(init.headers);
		headers.set('host', new URL(ISSUER).host);
		headers.set('user-agent', this.agent);
		headers.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '));
		const ctx = createExecutionContext();
		const res = await worker.fetch(new Request(new URL(path, ISSUER), { ...init, headers, redirect: 'manual' }), E, ctx);
		await waitOnExecutionContext(ctx);
		for (const c of res.headers.getSetCookie()) {
			const [pair] = c.split(';');
			const i = pair!.indexOf('=');
			const value = pair!.slice(i + 1);
			if (!value || /max-age=0/i.test(c)) this.jar.delete(pair!.slice(0, i));
			else this.jar.set(pair!.slice(0, i), value);
		}
		return res;
	}
	post(path: string, form: Record<string, string>, headers: Record<string, string> = { origin: ISSUER }) {
		return this.fetch(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(form).toString() });
	}
	async signIn() {
		const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
		const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
		const start = await this.fetch(
			`/authorize?client_id=${PROFILE.id}&response_type=code&provider=password&state=s&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&code_challenge=${challenge}&code_challenge_method=S256`
		);
		const signedIn = await this.post(start.headers.get('location')!, { email: this.email, password: PASSWORD }, {});
		const code = new URL(signedIn.headers.get('location')!).searchParams.get('code')!;
		const res = await this.post('/token', { grant_type: 'authorization_code', code, redirect_uri: PROFILE.redirect, client_id: PROFILE.id, code_verifier: verifier }, {});
		expect(res.status).toBe(200);
		const tokens = (await res.json()) as { access_token: string; refresh_token: string };
		return { refresh: tokens.refresh_token, sid: (decodeJwt(tokens.access_token) as { sid: string }).sid };
	}
	async refreshStatus(token: string) {
		return (await this.post('/token', { grant_type: 'refresh_token', refresh_token: token, client_id: PROFILE.id }, {})).status;
	}
	async page(query = '') {
		const res = await this.fetch(`${PATH}${query}`);
		expect(res.status).toBe(200);
		return res.text();
	}
}

const ids = (html: string) => [...html.matchAll(/name="device" value="([^"]+)"/g)].map((m) => m[1]!);
const rows = (html: string) => html.split('data-testid="device"').slice(1);
const h1s = (html: string) => html.match(/<h1\b/g)?.length ?? 0;
const userId = async (email: string) => (await E.AUTH_DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>())!.id;

/** A sign-in without a browser session, as a TV approved with a code has: only a token family. */
async function familyToken(user: string, family: string) {
	const key = ['oauth:refresh', `user:${user}`, `token-${family}`];
	await Storage.atomic(authStorage(E)).set(
		key,
		{ type: 'user', properties: { id: user, tenantId: 'default' }, clientID: PROFILE.id, subject: `user:${user}`, ttl: { access: 900, refresh: 3600 }, nextToken: 'n', family, authTime: Date.now() },
		new Date(Date.now() + 3600_000)
	);
	return key;
}

let n = 0;
let email = '';

beforeAll(async () => {
	await setupDatabase();
	await registerTestClients();
	const now = Date.now();
	await E.AUTH_DB.prepare(`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, created_at, updated_at) VALUES ('role_member', 'Member', 'default', ?, ?)`).bind(now, now).run();
});

async function newAccount() {
	const address = `sessions-page-${++n}@example.com`;
	await Storage.set(CloudflarePatchedStorage({ namespace: E.AUTH_STORAGE }), ['email', address, 'password'], await ScryptHasher().hash(PASSWORD));
	return address;
}

beforeEach(async () => {
	email = await newAccount();
});

describe('the page', () => {
	it("lists the account's devices, this one first and without a sign-out", async () => {
		const laptop = new Browser(email);
		const phone = new Browser(email, AGENTS.iphone);
		await laptop.signIn();
		await phone.signIn();
		const stranger = new Browser(await newAccount(), AGENTS.android);
		await stranger.signIn();

		const html = await laptop.page();
		const [first, second, ...rest] = rows(html);
		expect(rest).toHaveLength(0);
		expect(first).toContain('Chrome on Windows');
		expect(first).toContain('This device');
		expect(first).toContain('Active now');
		expect(first).toContain('Signed in ');
		expect(second).toContain('Safari on iPhone');
		expect(second).toContain('Last used ');
		expect(html).not.toContain('Android');
		expect(ids(html)).toHaveLength(1);
		expect(html).toContain('up to 15 minutes');
		expect(h1s(html)).toBe(1);
		expect(html).toContain('<title>Sessions and devices</title>');
		expect(html).toContain('class="aun-header');
	});

	it('shows no network address', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		await E.AUTH_DB.prepare(`UPDATE browser_sessions SET ip_address = '203.0.113.77'`).run();
		expect(await laptop.page()).not.toContain('203.0.113.77');
	});

	it('says so when this is the only device', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const html = await laptop.page();
		expect(html).toContain('You are signed in on this device only.');
		expect(html).not.toContain('Sign out all other devices');
	});

	it('is Arabic, right to left, with Arabic digits for ?lang=ar', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		await new Browser(email, AGENTS.android).signIn();
		const res = await laptop.fetch(`${PATH}?lang=ar`);
		expect(res.headers.get('Content-Language')).toBe('ar');
		const html = await res.text();
		expect(html).toMatch(/<html\b[^>]*\blang="ar"/);
		expect(html).toMatch(/dir="rtl"/);
		expect(h1s(html)).toBe(1);
		expect(html).toContain('الجلسات والأجهزة');
		expect(html).toContain('كروم على أندرويد');
		expect(html).toContain('١٥ دقيقة');
		// Every sentence of a device is in Arabic, dates included
		for (const row of rows(html)) for (const [, text] of row.split('</li>')[0]!.matchAll(/>([^<>]+)</g)) expect(text).not.toMatch(/[A-Za-z0-9]/);
		expect(html).toContain('action="/settings/sessions?lang=ar"');
	});
});

describe('signing out one device', () => {
	it("ends that device's refresh token and keeps the others", async () => {
		const laptop = new Browser(email);
		const phone = new Browser(email, AGENTS.iphone);
		const tablet = new Browser(email, AGENTS.android);
		const mine = await laptop.signIn();
		const lost = await phone.signIn();
		const kept = await tablet.signIn();
		const id = `s.${lost.sid}`;
		expect(ids(await laptop.page())).toContain(id);

		const emit = vi.spyOn(getAuditEmitter(), 'emit');
		const res = await laptop.post(PATH, { action: 'device', device: id });
		const events = emit.mock.calls.map(([event]) => event);
		emit.mockRestore();
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe(`${PATH}?done=device`);

		expect(await phone.refreshStatus(lost.refresh)).toBe(400);
		expect(await tablet.refreshStatus(kept.refresh)).toBe(200);
		expect(await laptop.refreshStatus(mine.refresh)).toBe(200);
		// The browser itself is signed out, and the resource servers can see it
		expect((await phone.fetch(PATH)).status).toBe(302);
		expect(await E.TOKEN_REVOCATIONS.get(`s:${lost.sid}`)).not.toBeNull();

		const html = await laptop.page('?done=device');
		expect(ids(html)).toEqual([`s.${kept.sid}`]);
		expect(html).toContain('The device is signed out.');
		const revoked = events.filter((e) => e.metadata?.action === 'account.sign_out_device');
		expect(revoked).toHaveLength(1);
		expect(revoked[0]).toMatchObject({ userId: await userId(email), metadata: { device: id, browser: 'Safari', os: 'iOS' } });
	});

	it("does nothing to another account's device", async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const stranger = new Browser(await newAccount());
		const theirs = await stranger.signIn();
		const res = await laptop.post(PATH, { action: 'device', device: `s.${theirs.sid}` });
		expect(res.headers.get('Location')).toBe(`${PATH}?done=gone`);
		expect(await stranger.refreshStatus(theirs.refresh)).toBe(200);
		expect((await stranger.fetch(PATH)).status).toBe(200);
		expect(await E.TOKEN_REVOCATIONS.get(`s:${theirs.sid}`)).toBeNull();
	});

	it('never signs out the device it is sent from', async () => {
		const laptop = new Browser(email);
		const mine = await laptop.signIn();
		const res = await laptop.post(PATH, { action: 'device', device: `s.${mine.sid}` });
		expect(res.headers.get('Location')).toBe(`${PATH}?done=gone`);
		expect(await laptop.refreshStatus(mine.refresh)).toBe(200);
	});

	it('still lists and ends a device whose browser row was cleaned up', async () => {
		const laptop = new Browser(email);
		const phone = new Browser(email, AGENTS.iphone);
		await laptop.signIn();
		const old = await phone.signIn();
		await E.AUTH_DB.prepare('DELETE FROM account_sessions WHERE browser_session_id IN (SELECT id FROM browser_sessions WHERE user_agent = ?) AND user_id = ?').bind(AGENTS.iphone, await userId(email)).run();
		const html = await laptop.page();
		expect(ids(html)).toEqual([`s.${old.sid}`]);
		expect(html).toContain('Web browser');
		await laptop.post(PATH, { action: 'device', device: `s.${old.sid}` });
		expect(await phone.refreshStatus(old.refresh)).toBe(400);
		expect(ids(await laptop.page())).toEqual([]);
	});

	it('ends a sign-in without a browser session through its token family', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const key = await familyToken(await userId(email), 'tv-family');
		const html = await laptop.page();
		const [id] = ids(html);
		expect(id).toMatch(/^f\.[0-9a-f]{32}$/);
		expect(html).not.toContain('tv-family');
		await laptop.post(PATH, { action: 'device', device: id! });
		expect(await isRefreshFamilyRevoked(authStorage(E), 'tv-family')).toBe(true);
		expect(await Storage.atomic(authStorage(E)).get(key)).toBeUndefined();
		// A token that was being renewed at that moment is not listed again
		await familyToken(await userId(email), 'tv-family');
		expect(ids(await laptop.page())).toEqual([]);
	});
});

describe('signing out all other devices', () => {
	it('ends every other device and keeps this one', async () => {
		const laptop = new Browser(email);
		const phone = new Browser(email, AGENTS.iphone);
		const tablet = new Browser(email, AGENTS.android);
		const mine = await laptop.signIn();
		const a = await phone.signIn();
		const b = await tablet.signIn();
		await familyToken(await userId(email), 'tv-others');

		const res = await laptop.post(`${PATH}?lang=ar`, { action: 'others' });
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe(`${PATH}?done=others&lang=ar`);
		expect(await phone.refreshStatus(a.refresh)).toBe(400);
		expect(await tablet.refreshStatus(b.refresh)).toBe(400);
		expect(await isRefreshFamilyRevoked(authStorage(E), 'tv-others')).toBe(true);
		expect(await laptop.refreshStatus(mine.refresh)).toBe(200);
		expect(rows(await laptop.page())).toHaveLength(1);
	});
});

describe('who may ask', () => {
	it('refuses a POST that was not sent from the page', async () => {
		const laptop = new Browser(email);
		const phone = new Browser(email, AGENTS.iphone);
		await laptop.signIn();
		const other = await phone.signIn();
		for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }, {}] as Record<string, string>[]) {
			for (const form of [{ action: 'others' }, { action: 'device', device: `s.${other.sid}` }] as Record<string, string>[]) {
				expect((await laptop.post(PATH, form, headers)).status).toBe(403);
			}
		}
		expect(await phone.refreshStatus(other.refresh)).toBe(200);
	});

	it('sends a signed-out person to sign in and back to the page', async () => {
		const nobody = new Browser(email);
		for (const [query, back] of [['', PATH], ['?lang=ar', `${PATH}?lang=ar`]] as const) {
			const res = await nobody.fetch(`${PATH}${query}`);
			expect(res.status).toBe(302);
			expect(res.headers.get('Location')).toBe(`${HOME}/login?return=${encodeURIComponent(back)}`);
		}
		const posted = await nobody.post(PATH, { action: 'others' });
		expect(posted.status).toBe(303);
		expect(posted.headers.get('Location')).toBe(PATH);
	});

	it('answers 405 to other methods', async () => {
		expect((await new Browser(email).fetch(PATH, { method: 'DELETE' })).status).toBe(405);
	});
});

describe('a device without a known browser', () => {
	it.each([
		['Viewer (TV)', 'TV', 'تلفاز'],
		['aun (command line)', 'Command line', 'سطر الأوامر'],
		['Viewer (iOS / Android)', 'Phone or tablet', 'هاتف أو جهاز لوحي'],
		['Something else', 'Something else', 'جهاز غير معروف'],
	])('%s is named in both languages', (app, en, ar) => {
		const device = { userAgent: null, apps: [{ name: app }] };
		expect(deviceName(device, 'en').name).toBe(en);
		expect(deviceName(device, 'ar').name).toBe(ar);
	});
});

describe('the list', () => {
	it('leaves out sign-ins that were already ended', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const user = await userId(email);
		await familyToken(user, 'client-ended');
		expect((await listDevices(E, user, 'none')).some((d) => d.family === 'client-ended')).toBe(true);
		await revokeScope({ db: E.AUTH_DB, kv: E.TOKEN_REVOCATIONS }, clientScopeKey(user, PROFILE.id), 'client_signed_out');
		expect((await listDevices(E, user, 'none')).some((d) => d.family === 'client-ended')).toBe(false);
	});

	it('takes more devices than one statement can bind', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const user = await userId(email);
		for (let i = 0; i < 120; i++) await familyToken(user, `many-${i}`);
		expect(ids(await laptop.page())).toHaveLength(120);
		await laptop.post(PATH, { action: 'others' });
		expect(ids(await laptop.page())).toHaveLength(0);
	});

	it('changes nothing while writes are frozen', async () => {
		const laptop = new Browser(email);
		await laptop.signIn();
		const user = await userId(email);
		const key = await familyToken(user, 'frozen');
		const device = (await listDevices(E, user, 'none')).find((d) => d.family === 'frozen')!;
		const frozen = { ...E, APP_CONFIG: { get: async () => 'on' } as unknown as KVNamespace };
		await expect(endDevice(frozen, user, device)).rejects.toBeInstanceOf(MaintenanceFreezeError);
		expect(await Storage.atomic(authStorage(E)).get(key)).toBeDefined();
	});
});
