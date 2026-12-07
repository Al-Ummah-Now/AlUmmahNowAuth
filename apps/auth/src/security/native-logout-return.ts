/**
 * Where /logout may send the browser back into a native app (AlUmmahNowAuth#310).
 *
 * Native apps sign out by revoking their refresh token and then opening
 * `{issuer}/logout` in the system browser (Custom Tab, ASWebAuthenticationSession)
 * so the shared browser session ends too. To come back to the app afterwards they
 * name themselves and the app URI to return to:
 *
 *   /logout?client_id=<native client>&post_logout_redirect_uri=<app URI>[&state=...]
 *
 * (`return=` is accepted in place of `post_logout_redirect_uri`, as for web apps.)
 *
 * The app URI is honoured only when ALL of these hold, otherwise /logout falls back
 * to its web rules (our own apps, else SIGN_IN_FALLBACK_URL):
 * - `client_id` names an enabled client registered as native
 *   (metadata.type = "native") with no client secret;
 * - the URI uses a private-use scheme (never http/https or a browser-internal
 *   scheme such as javascript:, data:, intent:); and
 * - it is EXACTLY one of that client's URIs: a registered private-use-scheme
 *   redirect_uri, its sibling `<scheme>://.../logout` for a `.../callback` one
 *   (alummahnow-studio://auth/callback -> alummahnow-studio://auth/logout), or an
 *   entry of metadata.post_logout_redirect_uris (OIDC RP-Initiated Logout).
 *
 * Only the app that owns the scheme on the device receives such a URI, so it never
 * leaves the browser for a website. This validates the destination only; whether
 * the request may sign out without the "Sign out?" page is decided by the logout
 * handler (Fetch Metadata), and a cross-site web request still gets that page.
 */

/** Schemes that a browser, the OS or a website handles: never a native app's return. */
const NOT_NATIVE_SCHEMES = new Set([
	'http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:', 'data:', 'blob:', 'about:', 'javascript:', 'vbscript:',
	'filesystem:', 'view-source:', 'chrome:', 'chrome-extension:', 'intent:', 'android-app:', 'content:',
	'mailto:', 'tel:', 'sms:', 'market:',
]);

const MAX_URI = 2048;
const MAX_CLIENT_ID = 256;
export const MAX_LOGOUT_STATE = 512;

/** A private-use-scheme URI given as a plain, single-line string (`<scheme>:` + something). */
export function isPrivateUseSchemeUri(value: string): boolean {
	if (!value || value.length > MAX_URI || /[\s\\#]/u.test(value)) return false;
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		if (c < 0x20 || c === 0x7f) return false;
	}
	const scheme = /^([a-z][a-z0-9+.-]*:)/.exec(value)?.[1];
	if (!scheme || NOT_NATIVE_SCHEMES.has(scheme)) return false;
	try {
		const url = new URL(value);
		return url.protocol === scheme && !url.username && !url.password && url.href.length > scheme.length;
	} catch {
		return false;
	}
}

function stringList(raw: unknown): string[] {
	if (Array.isArray(raw)) return raw.filter((u): u is string => typeof u === 'string');
	if (typeof raw !== 'string' || !raw.trim()) return [];
	if (raw.trim().startsWith('[')) {
		try {
			return stringList(JSON.parse(raw));
		} catch {
			return [];
		}
	}
	return raw.split(',').map((u) => u.trim()).filter(Boolean);
}

function metadataOf(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/** The app URIs a native client's sign-out may return to (see the file comment). */
export function nativeLogoutReturnUris(redirectUris: string | null | undefined, metadata: Record<string, unknown>): Set<string> {
	const allowed = new Set<string>();
	for (const uri of stringList(redirectUris)) {
		if (!isPrivateUseSchemeUri(uri)) continue;
		allowed.add(uri);
		if (uri.endsWith('/callback')) allowed.add(`${uri.slice(0, -'callback'.length)}logout`);
	}
	for (const uri of stringList(metadata.post_logout_redirect_uris)) {
		if (isPrivateUseSchemeUri(uri)) allowed.add(uri);
	}
	return allowed;
}

/**
 * `requested` when it is a registered native return of the native client `clientId`
 * (exact match), else null. Never throws.
 */
export async function nativeLogoutReturn(
	db: D1Database | undefined,
	clientId: string | null,
	requested: string | null,
): Promise<string | null> {
	if (!db || !clientId || !requested || clientId.length > MAX_CLIENT_ID || !isPrivateUseSchemeUri(requested)) return null;
	try {
		const row = await db
			.prepare('SELECT redirect_uris, metadata, client_secret_hash FROM oauth_clients WHERE id = ? AND enabled = 1')
			.bind(clientId)
			.first<{ redirect_uris: string | null; metadata: string | null; client_secret_hash: string | null }>();
		if (!row || row.client_secret_hash) return null;
		const metadata = metadataOf(row.metadata);
		if (metadata.type !== 'native') return null;
		return nativeLogoutReturnUris(row.redirect_uris, metadata).has(requested) ? requested : null;
	} catch {
		return null;
	}
}

/** The final app URI: `uri` with the client's opaque `state` echoed back (OIDC RP-Initiated Logout §3). */
export function withLogoutState(uri: string, state: string | null): string {
	if (!state) return uri;
	const url = new URL(uri);
	url.searchParams.set('state', state);
	return url.toString();
}
