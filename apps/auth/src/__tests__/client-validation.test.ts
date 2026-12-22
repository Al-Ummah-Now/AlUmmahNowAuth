/**
 * Clients are looked up in oauth_clients by its id (the table has no client_id column), and each
 * page language names the app in that language.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { setupDatabase } from '../test-setup';
import { clientNameAr, getClient, validateClient } from '../middleware/client-validation';
import { renderAccountSelector } from '../ui/select-account';

const DB = () => (env as unknown as Env).AUTH_DB;
const CLIENT = { id: 'client-validation-test-client', redirect: 'https://app.example.test/callback' };

beforeAll(async () => {
	await setupDatabase();
	const now = Date.now();
	await DB().prepare(`INSERT OR IGNORE INTO tenants (id, name, created_at, updated_at) VALUES ('default', 'Default', ?, ?)`).bind(now, now).run();
	await DB()
		.prepare(`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, redirect_uris, enabled, created_at, updated_at) VALUES (?, 'default', 'Picker Test', ?, 1, ?, ?)`)
		.bind(CLIENT.id, JSON.stringify([CLIENT.redirect]), now, now)
		.run();
	await DB()
		.prepare(`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, redirect_uris, enabled, created_at, updated_at) VALUES ('disabled-client', 'default', 'Off', ?, 0, ?, ?)`)
		.bind(JSON.stringify([CLIENT.redirect]), now, now)
		.run();
});

describe('validateClient', () => {
	it('finds a client by id and checks the exact redirect URI', async () => {
		expect(await validateClient(DB(), CLIENT.id, CLIENT.redirect)).toEqual({ valid: true, client: { id: CLIENT.id, name: 'Picker Test', redirectUris: [CLIENT.redirect] } });
		expect((await validateClient(DB(), CLIENT.id, 'https://evil.example/callback')).valid).toBe(false);
		expect((await validateClient(DB(), 'disabled-client', CLIENT.redirect)).valid).toBe(false);
		expect(await validateClient(DB(), 'nope', CLIENT.redirect)).toEqual({ valid: false, error: 'Invalid client_id' });
		expect((await getClient(DB(), CLIENT.id))?.name).toBe('Picker Test');
	});
});

describe('client display names (English + Arabic)', () => {
	const AR_CLIENT = 'client-validation-ar-client';
	beforeAll(async () => {
		const now = Date.now();
		await DB()
			.prepare(`INSERT OR REPLACE INTO oauth_clients (id, tenant_id, name, redirect_uris, metadata, enabled, created_at, updated_at) VALUES (?, 'default', 'Videos', ?, ?, 1, ?, ?)`)
			.bind(AR_CLIENT, JSON.stringify([CLIENT.redirect]), JSON.stringify({ name_ar: 'المرئيات' }), now, now)
			.run();
	});

	it('reads the Arabic name from metadata.name_ar; a legacy client has none', async () => {
		expect((await validateClient(DB(), AR_CLIENT, CLIENT.redirect)).client?.nameAr).toBe('المرئيات');
		expect((await validateClient(DB(), CLIENT.id, CLIENT.redirect)).client?.nameAr).toBeUndefined();
		expect((await getClient(DB(), AR_CLIENT))?.nameAr).toBe('المرئيات');
	});

	it('an Arabic name copied from the English one counts as missing', () => {
		expect(clientNameAr(JSON.stringify({ name_ar: 'Videos' }))).toBeUndefined();
		expect(clientNameAr('not json')).toBeUndefined();
		expect(clientNameAr({ name_ar: ' المرئيات ' })).toBe('المرئيات');
	});

	const page = (locale: 'en' | 'ar', clientNameAr?: string) =>
		renderAccountSelector({ accounts: [], clientId: 'c', clientName: 'Videos', clientNameAr, redirectUri: CLIENT.redirect, allowAddAccount: true, locale });

	it('each page language names the app in that language', () => {
		expect(page('en', 'المرئيات')).toContain('<p>to continue to Videos</p>');
		expect(page('ar', 'المرئيات')).toContain('<p>للمتابعة إلى المرئيات</p>');
	});

	it('without an Arabic name the Arabic page names no app, never the English name', () => {
		const html = page('ar');
		expect(html).toContain('<p>للمتابعة</p>');
		expect(html).not.toContain('Videos</p>');
	});
});
