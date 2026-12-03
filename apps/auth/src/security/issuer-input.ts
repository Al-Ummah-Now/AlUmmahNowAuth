const AUTHORIZE_LIMITS = {
	client_id: 2048, redirect_uri: 4096, response_type: 16, provider: 32, state: 2048,
	audience: 512, code_challenge: 128, code_challenge_method: 32, prompt: 32,
	login_hint: 254, account_hint: 256, max_age: 10, nonce: 1024, scope: 2048,
	lang: 16, theme: 128, resource: 2048,
} as const;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+(?: +[\x21\x23-\x5b\x5d-\x7e]+)*$/;
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'filesystem:', 'view-source:']);

/** Syntax check before the exact client-registry check. Native client schemes remain supported. */
export function isOAuthRedirect(raw: string): boolean {
	if (raw.length > AUTHORIZE_LIMITS.redirect_uri || /[\s\\]/u.test(raw) || CONTROL.test(raw) || raw.includes('#')) return false;
	try {
		const url = new URL(raw);
		return !BLOCKED_SCHEMES.has(url.protocol) && !url.username && !url.password;
	} catch {
		return false;
	}
}

/** Ignore OAuth extension parameters and reject ambiguous or malformed fields we consume. */
export function invalidAuthorizeInput(params: URLSearchParams): boolean {
	for (const [key, length] of Object.entries(AUTHORIZE_LIMITS)) {
		const values = params.getAll(key);
		if (values.length > 1 || values.some((value) => value.length > length || CONTROL.test(value))) return true;
	}
	const redirect = params.get('redirect_uri');
	const provider = params.get('provider');
	const scope = params.get('scope');
	const maxAge = params.get('max_age');
	return !!(
		(redirect && !isOAuthRedirect(redirect)) ||
		(provider && provider !== 'password' && provider !== 'passkey') ||
		(scope && !SCOPE.test(scope)) ||
		(maxAge && !/^\d+$/.test(maxAge))
	);
}

/** Cloudflare already supplies the public URL on the Request. Never let the issuer use client-supplied proxy metadata. */
export function withTrustedIssuerUrl(request: Request): Request {
	const headers = new Headers(request.headers);
	const keys = ['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port'];
	if (!keys.some((key) => headers.has(key))) return request;
	for (const key of keys) headers.delete(key);
	return new Request(request, { headers });
}

const TOKEN_LIMITS: Readonly<Record<string, number>> = {
	grant_type: 128, client_id: 2048, client_secret: 512, redirect_uri: 4096, code: 512,
	code_verifier: 128, refresh_token: 4096, token: 16384, token_type_hint: 64, scope: 2048,
	provider: 32, install_id: 256, device_code: 512,
	// Resource indicators (RFC 8707) and token exchange (RFC 8693), AUN-AGENTS
	resource: 2048, subject_token: 16384, subject_token_type: 128, requested_token_type: 128,
	actor_token: 16384, actor_token_type: 128, audience: 2048,
};
const TOKEN_KEY_FIELDS = new Set(['code', 'refresh_token', 'token', 'device_code', 'subject_token']);

export async function tokenInputError(request: Request): Promise<'invalid_request' | 'invalid_scope' | undefined> {
	const auth = request.headers.get('Authorization');
	if (auth && auth.length > 2048) return 'invalid_request';
	const form = await request.clone().formData().catch(() => null);
	if (!form) return 'invalid_request';
	for (const [key, length] of Object.entries(TOKEN_LIMITS)) {
		const values = form.getAll(key);
		if (values.length > 1 || values.some((value) => typeof value !== 'string' || value.length > length || (key !== 'scope' && CONTROL.test(value)) ||
			(TOKEN_KEY_FIELDS.has(key) && value.includes('::')))) return 'invalid_request';
	}
	const scope = form.get('scope');
	if (typeof scope === 'string' && scope && !SCOPE.test(scope)) return 'invalid_scope';
}
