/**
 * OAuth Client ID Metadata Documents (CIMD, AGT-D3): any app may connect by publishing its
 * details at an https URL and using that URL as its client_id. There is no approval list; what
 * keeps it safe is strict validation here, the consent screen (verified domain, unknown-app and
 * loopback warnings), the admin denylist (denylist.ts), tier gates in the videos API and per-user
 * revocation.
 *
 * Validation (wiki AUN-AGENTS §4.2.5):
 *   - https only, no credentials/fragment, a path (not the bare origin), <= 2048 chars;
 *   - the host is a name, never an IP literal, and resolves (DNS over HTTPS) only to public
 *     addresses: no private, loopback, link-local, CGNAT or metadata ranges;
 *   - fetched without following redirects, <= 3 s, <= 32 KB, JSON;
 *   - `client_id` equals the URL exactly; `redirect_uris` is a non-empty list of https URLs or
 *     loopback http URLs (port-agnostic per RFC 8252, matched by openauth);
 *   - a public client: `token_endpoint_auth_method` "none" (or absent), grants within
 *     authorization_code + refresh_token, response types within code;
 *   - `client_name` <= 100 chars, no control characters.
 *
 * Valid documents are cached (APP_CONFIG KV, `cimd:` keys) for 1 hour; failures for 5 minutes,
 * so a broken document can't be used to make Auth fetch in a loop.
 */

export interface MetadataClient {
	clientId: string;
	name: string;
	/** The host of the client_id URL: the domain shown on the consent screen. */
	domain: string;
	redirectUris: string[];
	logoUri?: string;
}

export type MetadataResult = { ok: true; client: MetadataClient } | { ok: false; reason: MetadataProblem };

export type MetadataProblem =
	| 'invalid_client_id'
	| 'blocked_address'
	| 'unreachable'
	| 'timeout'
	| 'too_large'
	| 'not_json'
	| 'client_id_mismatch'
	| 'invalid_redirect_uris'
	| 'not_public'
	| 'invalid_grants'
	| 'invalid_name';

export interface MetadataCache {
	get(key: string, type: 'json'): Promise<unknown>;
	put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface ResolveDeps {
	fetch?: typeof fetch;
	/** Resolved addresses of a host (A and AAAA); default: DNS over HTTPS. */
	resolve?: (host: string) => Promise<string[]>;
	cache?: MetadataCache;
	now?: number;
}

export const CIMD_TIMEOUT_MS = 3_000;
export const CIMD_MAX_BYTES = 32 * 1024;
const CACHE_OK_S = 3600;
const CACHE_FAIL_S = 300;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** Literal IPv4/IPv6 host (`URL.hostname` keeps IPv6 brackets). */
export function isIpLiteral(host: string): boolean {
	return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || /^[0-9a-f:]+$/i.test(host) && host.includes(':');
}

function ipv4Private(ip: string): boolean {
	const p = ip.split('.').map(Number);
	if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
	const [a, b] = p as [number, number, number, number];
	return (
		a === 0 || a === 10 || a === 127 || a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) || // CGNAT
		(a === 169 && b === 254) || // link-local, cloud metadata
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0) || // IETF protocol assignments
		(a === 198 && (b === 18 || b === 19)) // benchmarking
	);
}

/** True for any address a server-side fetch must never reach. */
export function isPrivateAddress(ip: string): boolean {
	const v = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return ipv4Private(v);
	if (!v.includes(':')) return true;
	const mapped = /^::ffff:(\d{1,3}(\.\d{1,3}){3})$/.exec(v);
	if (mapped) return ipv4Private(mapped[1]!);
	return (
		v === '::' || v === '::1' ||
		v.startsWith('fc') || v.startsWith('fd') || // unique local
		/^fe[89ab]/.test(v) || // link-local
		v.startsWith('ff') || // multicast
		v.startsWith('64:ff9b:') || // NAT64
		v.startsWith('2001:db8:') || // documentation
		v.startsWith('::ffff:')
	);
}

/** DNS over HTTPS (Cloudflare): every A and AAAA answer of `host`. */
export async function resolveHost(host: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
	const answers: string[] = [];
	for (const type of ['A', 'AAAA'] as const) {
		const res = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
			headers: { accept: 'application/dns-json' },
			signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
		});
		if (!res.ok) throw new Error('dns_failed');
		const body = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
		for (const a of body.Answer ?? []) if (a.type === 1 || a.type === 28) answers.push(a.data);
	}
	return answers;
}

function validRedirect(uri: unknown): uri is string {
	if (typeof uri !== 'string' || uri.length > 2048 || CONTROL.test(uri)) return false;
	try {
		const url = new URL(uri);
		if (url.hash || url.username || url.password) return false;
		if (url.protocol === 'https:') return !isIpLiteral(url.hostname) || url.hostname === '127.0.0.1';
		return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
	} catch {
		return false;
	}
}

/** Reads at most `max` bytes; undefined when the body is larger. */
async function readLimited(res: Response, max: number): Promise<string | undefined> {
	const declared = Number(res.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > max) return undefined;
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	const all = new Uint8Array(size);
	let offset = 0;
	for (const c of chunks) {
		all.set(c, offset);
		offset += c.byteLength;
	}
	return new TextDecoder().decode(all);
}

/** Validates a fetched document against its URL. */
export function validateMetadataDocument(clientId: string, doc: unknown): MetadataResult {
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, reason: 'not_json' };
	const d = doc as Record<string, unknown>;
	if (d.client_id !== clientId) return { ok: false, reason: 'client_id_mismatch' };
	const uris = d.redirect_uris;
	if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20 || !uris.every(validRedirect)) {
		return { ok: false, reason: 'invalid_redirect_uris' };
	}
	const auth = d.token_endpoint_auth_method;
	if (auth !== undefined && auth !== 'none') return { ok: false, reason: 'not_public' };
	if (d.client_secret !== undefined || d.jwks !== undefined || d.jwks_uri !== undefined) return { ok: false, reason: 'not_public' };
	const grants = d.grant_types ?? ['authorization_code'];
	if (!Array.isArray(grants) || !grants.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
		return { ok: false, reason: 'invalid_grants' };
	}
	const responseTypes = d.response_types ?? ['code'];
	if (!Array.isArray(responseTypes) || !responseTypes.every((r) => r === 'code')) return { ok: false, reason: 'invalid_grants' };
	const domain = new URL(clientId).hostname;
	const rawName = d.client_name ?? domain;
	if (typeof rawName !== 'string' || !rawName.trim() || rawName.length > 100 || CONTROL.test(rawName)) {
		return { ok: false, reason: 'invalid_name' };
	}
	const logo = typeof d.logo_uri === 'string' && d.logo_uri.startsWith('https://') && d.logo_uri.length <= 2048 && !CONTROL.test(d.logo_uri) ? d.logo_uri : undefined;
	return {
		ok: true,
		client: { clientId, name: rawName.trim(), domain, redirectUris: uris as string[], ...(logo ? { logoUri: logo } : {}) },
	};
}

async function cacheKey(clientId: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientId));
	return `cimd:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Fetch and validate (no cache). */
export async function fetchMetadataClient(clientId: string, deps: ResolveDeps = {}): Promise<MetadataResult> {
	let url: URL;
	try {
		url = new URL(clientId);
	} catch {
		return { ok: false, reason: 'invalid_client_id' };
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.pathname === '/' || clientId.length > 2048) {
		return { ok: false, reason: 'invalid_client_id' };
	}
	if (isIpLiteral(url.hostname) || !url.hostname.includes('.') || url.port) return { ok: false, reason: 'blocked_address' };
	const fetchImpl = deps.fetch ?? fetch;
	try {
		const addresses = await (deps.resolve ?? ((h) => resolveHost(h, fetchImpl)))(url.hostname);
		if (!addresses.length || addresses.some(isPrivateAddress)) return { ok: false, reason: 'blocked_address' };
	} catch {
		return { ok: false, reason: 'unreachable' };
	}
	let res: Response;
	try {
		res = await fetchImpl(clientId, {
			redirect: 'manual',
			headers: { accept: 'application/json' },
			signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
		});
	} catch (error) {
		return { ok: false, reason: (error as Error)?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
	}
	if (res.status !== 200) return { ok: false, reason: 'unreachable' };
	let text: string | undefined;
	try {
		text = await readLimited(res, CIMD_MAX_BYTES);
	} catch (error) {
		return { ok: false, reason: (error as Error)?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
	}
	if (text === undefined) return { ok: false, reason: 'too_large' };
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return { ok: false, reason: 'not_json' };
	}
	return validateMetadataDocument(clientId, doc);
}

/** Cached resolution: the document's client, or why it can't be used. */
export async function resolveMetadataClient(clientId: string, deps: ResolveDeps = {}): Promise<MetadataResult> {
	const key = deps.cache ? await cacheKey(clientId) : '';
	if (deps.cache) {
		try {
			const hit = (await deps.cache.get(key, 'json')) as MetadataResult | null;
			if (hit && typeof hit === 'object' && 'ok' in hit) {
				// A cached client still has to match the id it was cached for
				if (!hit.ok || hit.client.clientId === clientId) return hit;
			}
		} catch {
			// Cache unavailable: fetch
		}
	}
	const result = await fetchMetadataClient(clientId, deps);
	if (deps.cache) {
		try {
			await deps.cache.put(key, JSON.stringify(result), { expirationTtl: result.ok ? CACHE_OK_S : CACHE_FAIL_S });
		} catch {
			// Best effort
		}
	}
	return result;
}
