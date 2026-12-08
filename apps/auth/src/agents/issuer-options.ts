/**
 * Agent access, wired into the issuer (wiki AUN-AGENTS §4.2). Everything here is inert while
 * AGENT_ACCESS is off: `agentIssuerOptions` returns {} and `prepareAgentRequest` passes every
 * request through, so the issuer behaves exactly as before.
 *
 * On:
 *   - resource indicators (RFC 8707) for the MCP gateway and the videos API; agent clients must
 *     name one, so their tokens never carry their own client id as `aud`;
 *   - URL client ids (CIMD): the document is fetched and validated (cimd.ts) before the issuer
 *     reads the client, and the issuer sees it as a public PKCE client (client-db.ts);
 *   - the admin denylist (denylist.ts) at /authorize, /token and /device_authorization, failing closed;
 *   - the consent screen before a code goes to an agent (consent.ts);
 *   - token exchange (RFC 8693) for the MCP gateway's confidential client only: an MCP-audience
 *     token becomes a videos API token with `act` naming the gateway (AGT-D9).
 */
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { AGENT_SCOPES, IDENTITY_SCOPES } from '../../../../packages/auth-contract/client-scopes';
import { BRAND } from '../../../../packages/ui/src/brand/index.ts';
import { clientScopeKey, isRevoked, revocationKey, sessionScopeKey, type RevocationEntry } from '../revocation/revocation-list';
import { withMetadataClient } from './client-db';
import { resolveMetadataClient, type MetadataClient, type MetadataProblem } from './cimd';
import { agentAccessOn, agentResources, isAgentClient, isMetadataClientId, resourceIndicatorOptions, type AgentEnv } from './config';
import { markConnectionUsed } from './connections';
import { consentHook, defaultClientDescription, type ConsentEnv } from './consent';
import { isClientDenied } from './denylist';
import type { Lang } from './consent-copy';

export interface AgentIssuerEnv extends ConsentEnv, AgentEnv {
	TOKEN_REVOCATIONS?: KVNamespace;
	APP_CONFIG?: KVNamespace;
}

/** Fields of the subject token the revocation check reads. */
interface ExchangeSubject {
	sub: string;
	iat?: number;
	auth_time?: number;
	sid?: string;
	client_id?: string;
	properties: unknown;
}

const idOf = (properties: unknown) =>
	properties && typeof (properties as { id?: unknown }).id === 'string' ? (properties as { id: string }).id : undefined;

async function readEntry(kv: KVNamespace, key: string): Promise<RevocationEntry | null> {
	return (await kv.get<RevocationEntry>(key, { type: 'json', cacheTtl: 30 })) ?? null;
}

/**
 * Whether the person's access behind a subject token has ended since it was issued: the account
 * (u:), the browser sign-in (s:), the app they granted (c:), or an admin block of that app. Throws
 * when KV can't be read; openauth then refuses the exchange (fail closed).
 */
export async function exchangeSubjectRevoked(env: AgentIssuerEnv, subject: ExchangeSubject): Promise<boolean> {
	const kv = env.TOKEN_REVOCATIONS;
	if (!kv) throw new Error('TOKEN_REVOCATIONS is not bound');
	const userId = idOf(subject.properties);
	if (!userId) return true;
	const times = { authTime: subject.auth_time, iat: subject.iat };
	const keys = [revocationKey(userId)];
	if (subject.sid) keys.push(sessionScopeKey(subject.sid));
	if (subject.client_id) keys.push(clientScopeKey(userId, subject.client_id));
	const entries = await Promise.all(keys.map((key) => readEntry(kv, key)));
	if (entries.some((entry) => isRevoked(entry, times))) return true;
	return subject.client_id ? isClientDenied(kv, subject.client_id) : false;
}

export interface AgentIssuerDeps {
	lang(req: Request): Lang;
	theme?: Theme;
	/** The metadata client resolved for this request (prepareAgentRequest), for the consent page. */
	metadataClient?: MetadataClient;
}

/** The issuer options for agent access; {} while it is off. */
export function agentIssuerOptions(env: AgentIssuerEnv, deps: AgentIssuerDeps) {
	const resources = resourceIndicatorOptions(env);
	const targets = agentResources(env);
	if (!resources || !targets) return {};
	const mcpClientId = env.AGENT_MCP_CLIENT_ID?.trim();
	return {
		resources,
		clientIdMetadataDocuments: true,
		scopesSupported: [...IDENTITY_SCOPES, ...AGENT_SCOPES],
		consent: consentHook({
			env,
			lang: deps.lang,
			theme: deps.theme,
			describeClient: async (clientId: string) => {
				const metadata = deps.metadataClient?.clientId === clientId ? deps.metadataClient : undefined;
				if (isMetadataClientId(clientId)) return defaultClientDescription(clientId, metadata);
				const row = await env.AUTH_DB.prepare('SELECT name FROM oauth_clients WHERE id = ?1').bind(clientId).first<{ name: string }>();
				return defaultClientDescription(clientId, undefined, row?.name);
			},
		}),
		...(mcpClientId
			? {
					tokenExchange: {
						// Only the gateway, only from its own audience, only to the videos API
						policy: ({ clientID, subjectAudience, resource }: { clientID: string; subjectAudience: string; resource: string }) =>
							clientID === mcpClientId && subjectAudience === targets.mcp && resource === targets.videosApi,
						actor: ({ clientID }: { clientID: string }) => ({ sub: targets.mcp, client_id: clientID }),
						isRevoked: async (subject: ExchangeSubject) => {
							const revoked = await exchangeSubjectRevoked(env, subject);
							// Every tool call exchanges: the Account Hub's "last used" for the person's app
							if (!revoked) await markConnectionUsed(env.AUTH_DB, idOf(subject.properties), subject.client_id);
							return revoked;
						},
						ttl: 900,
					},
				}
			: {}),
	};
}

export type AgentRequestResult =
	| { ok: true; db: D1Database; metadataClient?: MetadataClient }
	| { ok: false; response: Response };

/** Why a metadata document can't be used, for the app (no internals: the reason codes are public). */
const PROBLEM_TEXT: Record<MetadataProblem, string> = {
	invalid_client_id: 'The client_id is not a valid metadata document URL',
	blocked_address: 'The client metadata document is not on a public host',
	unreachable: 'The client metadata document could not be fetched',
	timeout: 'The client metadata document took too long to fetch',
	too_large: 'The client metadata document is too large',
	not_json: 'The client metadata document is not a JSON object',
	client_id_mismatch: 'The client metadata document names another client_id',
	invalid_redirect_uris: 'The client metadata document has invalid redirect_uris',
	not_public: 'Metadata document clients must be public clients',
	invalid_grants: 'The client metadata document asks for unsupported grants',
	invalid_name: 'The client metadata document has an invalid client_name',
};

/** The issuer endpoints an agent client is checked at: /device_authorization is a token-style form POST (RFC 8628 §3.1). */
type AgentEndpoint = 'authorize' | 'token' | 'device';

function agentEndpoint(request: Request, requestPath: string): AgentEndpoint | undefined {
	const path = requestPath.replace(/\/+$/, '');
	if (path === '/authorize') return 'authorize';
	if (request.method !== 'POST') return undefined;
	if (path === '/token') return 'token';
	if (path === '/device_authorization') return 'device';
	return undefined;
}

function errorResponse(status: number, error: string, description: string): Response {
	return Response.json({ error, error_description: description }, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** client_id of an /authorize, /token or /device_authorization request (form body or Basic auth), without consuming the body. */
async function requestClientId(request: Request, url: URL, endpoint: AgentEndpoint): Promise<{ clientId?: string; redirectUri?: string }> {
	if (endpoint === 'authorize') {
		return { clientId: url.searchParams.get('client_id') ?? undefined, redirectUri: url.searchParams.get('redirect_uri') ?? undefined };
	}
	const form = await request.clone().formData().catch(() => null);
	const fromForm = form?.get('client_id');
	if (typeof fromForm === 'string' && fromForm) return { clientId: fromForm };
	const auth = request.headers.get('Authorization');
	if (auth?.startsWith('Basic ')) {
		try {
			const decoded = atob(auth.slice(6));
			const id = decoded.slice(0, decoded.indexOf(':'));
			return { clientId: decodeURIComponent(id) };
		} catch {
			return {};
		}
	}
	return {};
}

/**
 * Before the issuer runs an /authorize, /token or /device_authorization request: resolve a URL
 * client id's metadata document and refuse blocked agent clients (a blocked `aun` gets no device code). Returns the client registry the issuer must use.
 */
export async function prepareAgentRequest(
	env: AgentIssuerEnv,
	request: Request,
	url: URL,
	path: string,
	db: D1Database,
): Promise<AgentRequestResult> {
	if (!agentAccessOn(env)) return { ok: true, db };
	const endpoint = agentEndpoint(request, path);
	if (!endpoint) return { ok: true, db };
	const { clientId, redirectUri } = await requestClientId(request, url, endpoint);
	if (!clientId || !isAgentClient(env, clientId)) return { ok: true, db };

	let denied: boolean;
	try {
		denied = await isClientDenied(env.TOKEN_REVOCATIONS, clientId, redirectUri);
	} catch {
		// A kill switch that can be skipped is no switch
		return { ok: false, response: errorResponse(503, 'temporarily_unavailable', 'Try again in a moment') };
	}
	if (denied) {
		const form = endpoint !== 'authorize';
		return { ok: false, response: errorResponse(form ? 400 : 403, form ? 'invalid_client' : 'unauthorized_client', `This app has been blocked by ${BRAND.name.en}`) };
	}

	if (!isMetadataClientId(clientId)) return { ok: true, db };
	const resolved = await resolveMetadataClient(clientId, { cache: env.APP_CONFIG });
	if ('reason' in resolved) {
		return { ok: false, response: errorResponse(400, endpoint === 'authorize' ? 'invalid_request' : 'invalid_client', PROBLEM_TEXT[resolved.reason]) };
	}
	return { ok: true, db: withMetadataClient(db, resolved.client), metadataClient: resolved.client };
}
