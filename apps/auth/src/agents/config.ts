/**
 * Agent access (wiki AUN-AGENTS): AI assistants and the `aun` CLI sign in with
 * OAuth 2.1 and get tokens for one resource (RFC 8707):
 *
 *   - the MCP gateway  BRAND.hosts.agentMcp, e.g. https://mcp[.qa|.stage].<zone>/mcp
 *   - the videos API   BRAND.hosts.videosApi, e.g. https://videos.api[.qa|.stage].<zone>
 *
 * A brand without either service has no agent resources: agent access stays off in effect.
 *
 * Off unless AGENT_ACCESS = "on". Off, the issuer is exactly as before: no resource indicators,
 * no URL (CIMD) client ids, no consent screen, no token exchange. It is turned on per environment
 * once the resource servers refuse third-party tokens outside their scope checks
 * (AlUmmahNow token-audience.ts `isUrlAudience`).
 */
import { AGENT_SCOPES, AGENT_DEFAULT_SCOPES } from '../../../../packages/auth-contract/client-scopes';
import { BRAND, issuerEnvironment, type Brand } from '../../../../packages/ui/src/brand/index.ts';

export interface AgentEnv {
	AGENT_ACCESS?: string;
	OPENAUTH_ISSUER?: string;
	/** Space-separated resource URIs; overrides the ones derived from the issuer (local stacks). */
	AGENT_RESOURCES?: string;
	/** The MCP gateway's confidential client (RFC 8693 token exchange). */
	AGENT_MCP_CLIENT_ID?: string;
	/** Pre-registered agent clients (aun-cli, Claude, ChatGPT), comma-separated: they must name a resource. */
	AGENT_CLIENT_IDS?: string;
}

export interface AgentResources {
	mcp: string;
	videosApi: string;
}

export function agentAccessOn(env: AgentEnv): boolean {
	return (env.AGENT_ACCESS ?? '').trim().toLowerCase() === 'on';
}

/**
 * The two resources of this environment, from the issuer host (one of the brand's issuers), or
 * AGENT_RESOURCES ("<mcp> <videos api>") for a local stack. Undefined when neither applies.
 */
export function agentResources(env: AgentEnv, brand: Brand = BRAND): AgentResources | undefined {
	const listed = (env.AGENT_RESOURCES ?? '').split(/\s+/).filter(Boolean);
	if (listed.length === 2 && listed.every(isCanonicalResource)) return { mcp: listed[0]!, videosApi: listed[1]! };
	let host: string;
	try {
		host = new URL(env.OPENAUTH_ISSUER ?? '').hostname;
	} catch {
		return undefined;
	}
	const environment = issuerEnvironment(host, brand);
	const mcp = environment && brand.hosts.agentMcp?.[environment];
	const videosApi = environment && brand.hosts.videosApi?.[environment];
	return mcp && videosApi ? { mcp, videosApi } : undefined;
}

/** An absolute URL without query or fragment (RFC 8707 §2). */
export function isCanonicalResource(uri: string): boolean {
	try {
		const url = new URL(uri);
		return (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))) && !url.search && !url.hash && !url.username && !url.password;
	} catch {
		return false;
	}
}

export function isLoopbackHost(hostname: string): boolean {
	return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** An OAuth Client ID Metadata Document client: its id is the https URL of its metadata. */
export function isMetadataClientId(clientId: string | null | undefined): clientId is string {
	if (!clientId || clientId.length > 2048 || !clientId.startsWith('https://')) return false;
	try {
		const url = new URL(clientId);
		return url.protocol === 'https:' && !!url.pathname && url.pathname !== '/' && !url.hash && !url.username && !url.password;
	} catch {
		return false;
	}
}

export function listedAgentClients(env: AgentEnv): string[] {
	return (env.AGENT_CLIENT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Clients that only ever get resource tokens (never a token whose `aud` is their own id). */
export function isAgentClient(env: AgentEnv, clientId: string | null | undefined): boolean {
	if (!clientId) return false;
	return isMetadataClientId(clientId) || listedAgentClients(env).includes(clientId) || clientId === env.AGENT_MCP_CLIENT_ID;
}

/**
 * The MCP gateway's own sign-in (wiki AUN-AGENTS §5.4): its /connect relay signs the browser in only
 * to learn who it is, so it names no resource and sees no consent screen. Its token's audience is
 * the gateway's id: the token exchange wants an MCP-audience token, and the account routes refuse it.
 */
export function isGatewayClient(env: AgentEnv, clientId: string | null | undefined): boolean {
	const gateway = env.AGENT_MCP_CLIENT_ID?.trim();
	return !!gateway && clientId === gateway;
}

/** openauth `resources` option (RFC 8707), or undefined while agent access is off. */
export function resourceIndicatorOptions(env: AgentEnv) {
	if (!agentAccessOn(env)) return undefined;
	const resources = agentResources(env);
	if (!resources) return undefined;
	return {
		uris: [resources.mcp, resources.videosApi],
		scopes: () => AGENT_SCOPES,
		defaultScopes: () => AGENT_DEFAULT_SCOPES,
		required: (clientID: string) => isAgentClient(env, clientID) && !isGatewayClient(env, clientID),
	};
}

export { AGENT_SCOPES, AGENT_DEFAULT_SCOPES };
