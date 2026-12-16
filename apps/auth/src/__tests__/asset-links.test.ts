import { describe, expect, it } from 'vitest';
import { assetLinks, serveAssetLinks } from '../passkeys/asset-links';

const FP = '63:C1:67:17:E0:CE:E2:F6:CD:26:CC:58:FB:5A:82:15:4F:02:EF:79:84:29:EC:E4:AB:34:B6:34:AA:CF:BA:60';

describe('Auth host assetlinks.json', () => {
	it('lists each Android app with get_login_creds and normalised fingerprints', () => {
		const env = { ANDROID_APP_CERTS: JSON.stringify({ 'net.alummahnow.studio': [FP.toLowerCase().replace(/:/g, ''), FP, 'bad'] }) };
		expect(assetLinks(env)).toEqual([
			{
				relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
				target: { namespace: 'android_app', package_name: 'net.alummahnow.studio', sha256_cert_fingerprints: [FP] },
			},
		]);
	});

	it('stays a valid empty list when unset, invalid, or without valid entries', () => {
		expect(assetLinks({})).toEqual([]);
		expect(assetLinks({ ANDROID_APP_CERTS: 'not json' })).toEqual([]);
		expect(assetLinks({ ANDROID_APP_CERTS: JSON.stringify({ 'net.alummahnow.studio': ['bad'], '1bad': [FP] }) })).toEqual([]);
	});

	it('answers GET and HEAD on the well-known path only', async () => {
		const env = { ANDROID_APP_CERTS: JSON.stringify({ 'net.alummahnow.studio': [FP] }) };
		const res = serveAssetLinks('/.well-known/assetlinks.json', 'GET', env)!;
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toBe('application/json');
		expect((await res.json())[0].target.package_name).toBe('net.alummahnow.studio');
		const head = serveAssetLinks('/.well-known/assetlinks.json', 'HEAD', env)!;
		expect(head.status).toBe(200);
		expect(await head.text()).toBe('');
		expect(serveAssetLinks('/.well-known/assetlinks.json', 'POST', env)).toBeUndefined();
		expect(serveAssetLinks('/.well-known/other.json', 'GET', env)).toBeUndefined();
	});
});

describe('Auth worker serves assetlinks.json', () => {
	it('answers on the issuer host before any issuer work', async () => {
		const { env, createExecutionContext, waitOnExecutionContext } = await import('cloudflare:test');
		const { default: worker } = await import('../index');
		const testEnv = { ...env, ANDROID_APP_CERTS: JSON.stringify({ 'net.alummahnow.studio': [FP] }) };
		const ctx = createExecutionContext();
		const res = await worker.fetch(new Request('https://auth.qa.alummahnow.net/.well-known/assetlinks.json'), testEnv as never, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{ target: { package_name: string; sha256_cert_fingerprints: string[] } }>;
		expect(body).toEqual([expect.objectContaining({ target: expect.objectContaining({ package_name: 'net.alummahnow.studio', sha256_cert_fingerprints: [FP] }) })]);
	});
});
