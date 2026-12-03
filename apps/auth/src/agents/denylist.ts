/**
 * The agent kill switch (AGT-D3): admins block an agent client id or a whole domain in the
 * Videos admin (Operations → Agents). The admin API writes each block to the TOKEN_REVOCATIONS
 * KV namespace that Auth and every resource server already read:
 *
 *   deny:client:<client_id>   one client (a CIMD URL or a registered id)
 *   deny:domain:<host>        a domain and all its subdomains
 *
 * Auth refuses a blocked client at /authorize and /token (codes, refreshes and token exchanges),
 * and the MCP gateway refuses its tokens. Auth never queries the videos API for this.
 * A KV error fails closed for agent clients: a kill switch that can be skipped is no switch.
 */
import { isMetadataClientId } from './config';

export interface DenylistKv {
	get(key: string, options?: { type: 'json'; cacheTtl?: number } | 'json'): Promise<unknown>;
}

export const denyClientKey = (clientId: string) => `deny:client:${clientId}`;
export const denyDomainKey = (host: string) => `deny:domain:${host.toLowerCase()}`;

/** The host and each parent domain with at least two labels: a.b.example.com → [a.b.example.com, b.example.com, example.com]. */
export function domainsOf(host: string): string[] {
	const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
	const out: string[] = [];
	for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
	return out;
}

/** The domain an agent client is known by: its metadata URL's host, else its redirect URI's host. */
export function clientDomain(clientId: string, redirectUri?: string | null): string | undefined {
	try {
		if (isMetadataClientId(clientId)) return new URL(clientId).hostname;
		if (redirectUri) {
			const url = new URL(redirectUri);
			if (url.protocol === 'https:') return url.hostname;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

/**
 * Whether the client (or its domain) is blocked. Throws when the list can't be read, so callers
 * fail closed.
 */
export async function isClientDenied(kv: DenylistKv | undefined, clientId: string, redirectUri?: string | null): Promise<boolean> {
	if (!kv) return false;
	const domain = clientDomain(clientId, redirectUri);
	const keys = [denyClientKey(clientId), ...(domain ? domainsOf(domain).map(denyDomainKey) : [])];
	const hits = await Promise.all(keys.map((key) => kv.get(key, { type: 'json', cacheTtl: 30 })));
	return hits.some((hit) => hit !== null && hit !== undefined);
}
