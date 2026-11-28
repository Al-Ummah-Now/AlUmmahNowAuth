import { describe, expect, it } from 'vitest';
import { invalidAuthorizeInput, tokenInputError, withTrustedIssuerUrl } from '../security/issuer-input';
import { normalizePasswordForm } from '../security/password-input';

describe('issuer request validation', () => {
	it('accepts native redirects and opaque state alongside OAuth extensions', () => {
		expect(invalidAuthorizeInput(new URLSearchParams({
			client_id: 'studio', redirect_uri: 'com.example.app:/oauth', provider: 'passkey',
			state: 'opaque-加', scope: 'openid profile:read', extension: 'future',
		}))).toBe(false);
	});

	it.each([
		['provider', 'unregistered'],
		['redirect_uri', 'data:text/plain,example'],
		['state', 'first\nsecond'],
		['max_age', '30seconds'],
		['scope', 'openid\tprofile'],
	])('rejects an invalid %s', (name, value) => {
		expect(invalidAuthorizeInput(new URLSearchParams({ [name]: value }))).toBe(true);
	});

	it('rejects duplicate consumed fields', () => {
		expect(invalidAuthorizeInput(new URLSearchParams('client_id=first&client_id=second'))).toBe(true);
	});

	it('keeps the trusted request URL through the issuer', async () => {
		const req = new Request('https://auth.example/password/authorize', {
			method: 'POST',
			body: 'email=person%40example.com',
			headers: { 'X-Forwarded-Host': 'proxy.example', 'X-Forwarded-Proto': 'http', 'X-Forwarded-Port': '80', Cookie: 'session=example' },
		});
		const forwarded = withTrustedIssuerUrl(req);
		expect(forwarded.url).toBe(req.url);
		expect(forwarded.headers.get('cookie')).toBe('session=example');
		expect([...forwarded.headers.keys()].filter((key) => key.startsWith('x-forwarded-'))).toEqual([]);
		expect(await forwarded.text()).toBe('email=person%40example.com');
	});

	it('checks the token form before storage or signing', async () => {
		const token = (body: URLSearchParams | FormData) => tokenInputError(new Request('https://auth.example/token', { method: 'POST', body }));
		expect(await token(new URLSearchParams({ grant_type: 'authorization_code', code: 'test-code' }))).toBeUndefined();
		expect(await token(new URLSearchParams({ grant_type: 'client_credentials', scope: 'admin\tread' }))).toBe('invalid_scope');
		expect(await token(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'name::token' }))).toBe('invalid_request');
		const file = new FormData();
		file.append('code', new Blob(['code']), 'code.txt');
		expect(await token(file)).toBe('invalid_request');
	});

	it('normalizes password form emails and drops fields the provider does not consume', () => {
		const form = new FormData();
		form.set('email', ' Person@EXAMPLE.COM ');
		form.set('password', ' unchanged ');
		form.set('extra', 'ignored');
		expect(normalizePasswordForm(form, 'cf-turnstile-response')).toBe(true);
		expect(Object.fromEntries(form)).toEqual({ email: 'person@example.com', password: ' unchanged ' });
		form.append('email', 'different@example.com');
		expect(normalizePasswordForm(form, 'cf-turnstile-response')).toBe(true);
		expect(form.get('email')).toBe('');
	});
});
