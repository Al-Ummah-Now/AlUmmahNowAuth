/**
 * /.well-known/assetlinks.json on the Auth host (auth.<apex>).
 *
 * The passkey RP id is the apex, whose file the www Worker serves. Password
 * managers such as 1Password also save the page a passkey was created on (auth.<apex>) as the
 * item's website, and check that host's Digital Asset Links before offering the passkey to an
 * Android app. Without this file they refuse with "The associated URL for this passkey does not
 * match the selected app". Same statements as the apex: get_login_creds per Android app in
 * ANDROID_APP_CERTS (the value Auth already uses for android:apk-key-hash: origins).
 */
import { logger } from '../logger';

export const ASSET_LINKS_PATH = '/.well-known/assetlinks.json';

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export interface AssetStatement {
	relation: string[];
	target: { namespace: 'android_app'; package_name: string; sha256_cert_fingerprints: string[] };
}

/** "aa:bb…" or plain hex → "AA:BB:…", or null. */
function normaliseFingerprint(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const hex = value.replace(/[:\s]/g, '').toUpperCase();
	if (!/^[0-9A-F]{64}$/.test(hex)) return null;
	return hex.match(/../g)!.join(':');
}

/** One statement per Android app (handle_all_urls + get_login_creds: password managers such as 1Password and Bitwarden check handle_all_urls before offering a passkey to an app; no app claims links on this host, so it opens no links) with at least one valid fingerprint. */
export function assetLinks(env: { ANDROID_APP_CERTS?: string }): AssetStatement[] {
	if (!env.ANDROID_APP_CERTS) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(env.ANDROID_APP_CERTS);
	} catch {
		logger.error('[passkeys] ANDROID_APP_CERTS is not JSON');
		return [];
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
	const statements: AssetStatement[] = [];
	for (const [pkg, list] of Object.entries(parsed as Record<string, unknown>)) {
		if (!PACKAGE.test(pkg) || !Array.isArray(list)) continue;
		const fingerprints = [...new Set(list.map(normaliseFingerprint).filter((f): f is string => f !== null))];
		if (fingerprints.length === 0) continue;
		statements.push({
			relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
			target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fingerprints },
		});
	}
	return statements;
}

/** The response for GET/HEAD /.well-known/assetlinks.json, or undefined for any other request. */
export function serveAssetLinks(pathname: string, method: string, env: { ANDROID_APP_CERTS?: string }): Response | undefined {
	if (pathname !== ASSET_LINKS_PATH || (method !== 'GET' && method !== 'HEAD')) return undefined;
	const body = JSON.stringify(assetLinks(env));
	return new Response(method === 'HEAD' ? null : body, {
		status: 200,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'public, max-age=300',
			'X-Content-Type-Options': 'nosniff',
		},
	});
}
