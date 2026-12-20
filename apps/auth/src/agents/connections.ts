/**
 * Connected apps and agents (wiki AUN-AGENTS §8.3, AUTH-ACCOUNT-HUB B4): the apps a person allowed
 * on the agent consent screen (consent.ts), for the Account Hub, with "Revoke access".
 *
 * Account Hub (the person's own bearer token from a first-party app, never an agent's token):
 *   GET    /account/connections?lang=ar     { apps: [...] }; 404 while agent access is off
 *   DELETE /account/connections/:clientId   ends that app's access and forgets the consent; 204
 *
 * Revoking writes the same client scope Auth admin uses (`c:<user>:<client>`, reason
 * client_signed_out): every refresh token and every access token issued to that app for this
 * person up to now is refused, the MCP gateway's exchange included. The stored consents go too, so
 * the next sign-in from that app asks again. Every query uses the consents' primary key.
 */
import { perTenant } from '../../../../packages/tenancy/src/index.ts';
import { getAuditEmitter } from '../audit-emitter';
import { AuditEventSeverity, AuditEventType, createAuditEvent } from '../audit-events';
import { getClientIP } from '../rate-limit';
import { logger } from '../logger';
import { clientScopeKey, MaintenanceFreezeError, revokeScope } from '../revocation/revocation-list';
import { verifyUserAccessToken, type VerifiedUser } from '../routes/account-routes';
import { agentAccessOn, isAgentClient, isMetadataClientId, type AgentEnv } from './config';
import { scopeLabel, type Lang } from './consent-copy';
import { CONSENTS_TABLE } from './consent';

export const CONNECTIONS_PATH = '/account/connections';

/** At most one last-used write per person and app per hour. */
export const LAST_USED_EVERY_MS = 60 * 60 * 1000;

export interface ConnectionsEnv extends AgentEnv {
	AUTH_DB: D1Database;
	TOKEN_REVOCATIONS?: KVNamespace;
	APP_CONFIG?: KVNamespace;
	MODERATION_QUEUE?: Queue<unknown>;
}

export interface ConnectedApp {
	clientId: string;
	name: string;
	/** The verified domain of a metadata-document app; null for a registered app (the aun CLI). */
	domain: string | null;
	scopes: Array<{ scope: string; label: string }>;
	grantedAt: number;
	lastUsedAt: number | null;
}

interface ConsentRow {
	client_id: string;
	resource: string;
	scope: string;
	client_name: string;
	granted_at: number;
	last_used_at: number | null;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const notFound = () => json({ error: 'not_found' }, 404);

/** Identity scopes every sign-in has: not worth a line on the card. */
const IDENTITY = new Set(['openid', 'profile', 'email', 'offline_access']);

function domainOf(clientId: string): string | null {
	if (!isMetadataClientId(clientId)) return null;
	try {
		return new URL(clientId).hostname;
	} catch {
		return null;
	}
}

/** The person's connected apps, one entry per app (its resources' scopes merged), newest use first. */
export async function listConnections(db: D1Database, userId: string, lang: Lang): Promise<ConnectedApp[]> {
	const { results } = await db
		.prepare(`SELECT client_id, resource, scope, client_name, granted_at, last_used_at FROM ${CONSENTS_TABLE} WHERE user_id = ?1`)
		.bind(userId)
		.all<ConsentRow>();
	const byClient = new Map<string, { row: ConsentRow; scopes: Set<string>; grantedAt: number; lastUsedAt: number | null }>();
	for (const row of results ?? []) {
		const entry = byClient.get(row.client_id) ?? { row, scopes: new Set<string>(), grantedAt: row.granted_at, lastUsedAt: null };
		for (const s of row.scope.split(' ')) if (s && !IDENTITY.has(s)) entry.scopes.add(s);
		entry.grantedAt = Math.min(entry.grantedAt, row.granted_at);
		if (row.last_used_at !== null && (entry.lastUsedAt === null || row.last_used_at > entry.lastUsedAt)) entry.lastUsedAt = row.last_used_at;
		byClient.set(row.client_id, entry);
	}
	return [...byClient.entries()]
		.map(([clientId, e]) => ({
			clientId,
			name: e.row.client_name,
			domain: domainOf(clientId),
			scopes: [...e.scopes].sort().map((scope) => ({ scope, label: scopeLabel(scope, lang) })),
			grantedAt: e.grantedAt,
			lastUsedAt: e.lastUsedAt,
		}))
		.sort((a, b) => (b.lastUsedAt ?? b.grantedAt) - (a.lastUsedAt ?? a.grantedAt));
}

/** Forgets every consent the person gave one app. Returns how many there were. */
export async function forgetConsents(db: D1Database, userId: string, clientId: string): Promise<number> {
	const done = await db.prepare(`DELETE FROM ${CONSENTS_TABLE} WHERE user_id = ?1 AND client_id = ?2`).bind(userId, clientId).run();
	return done.meta?.changes ?? 0;
}

/** This isolate's last writes, so a busy agent doesn't touch D1 on every call. */
const marked = perTenant(() => new Map<string, number>());

/**
 * Notes that an app used the person's access (a refresh, or the MCP gateway's exchange). Writes at
 * most once an hour per person and app; an app without a stored consent is left alone. Never throws.
 */
export async function markConnectionUsed(db: D1Database | undefined, userId: string | undefined, clientId: string | undefined, now = Date.now()): Promise<void> {
	if (!db || !userId || !clientId) return;
	const recentlyMarked = marked();
	const key = `${userId}\u0000${clientId}`;
	const last = recentlyMarked.get(key);
	if (last !== undefined && now - last < LAST_USED_EVERY_MS) return;
	recentlyMarked.set(key, now);
	if (recentlyMarked.size > 1000) recentlyMarked.delete(recentlyMarked.keys().next().value as string);
	try {
		await db
			.prepare(
				`UPDATE ${CONSENTS_TABLE} SET last_used_at = ?3
				 WHERE user_id = ?1 AND client_id = ?2 AND (last_used_at IS NULL OR last_used_at <= ?3 - ?4)`,
			)
			.bind(userId, clientId, now, LAST_USED_EVERY_MS)
			.run();
	} catch (error) {
		recentlyMarked.delete(key);
		logger.warn('[agents] Could not record an app use', { clientId, error: String(error) });
	}
}

/** Only for tests: forget this isolate's write memo. */
export function resetConnectionUseMemo(): void {
	marked.clear();
}

/** Marks a refresh by an agent client as a use; other clients have no consents to update. */
export function markAgentRefresh(env: ConnectionsEnv, ctx: Pick<ExecutionContext, 'waitUntil'>, userId: string | undefined, clientId: string): void {
	if (!agentAccessOn(env) || !isAgentClient(env, clientId)) return;
	ctx.waitUntil(markConnectionUsed(env.AUTH_DB, userId, clientId));
}

/**
 * The hub's token: a person's token for a first-party app. An agent's token (its audience is a
 * resource URL) can't list or revoke the person's apps.
 */
function fromFirstPartyApp(env: ConnectionsEnv, user: VerifiedUser): boolean {
	const app = user.clientId;
	if (!app) return false;
	if (/^https?:\/\//i.test(app) || isMetadataClientId(app) || isAgentClient(env, app)) return false;
	return true;
}

export interface ConnectionsRouteContext {
	request: Request;
	env: ConnectionsEnv;
	ctx: ExecutionContext;
	requestId: string;
	/** For tests: the bearer check (the real one verifies the token's signature). */
	verify?: (request: Request) => Promise<VerifiedUser | Response>;
}

export async function routeConnections(rctx: ConnectionsRouteContext): Promise<Response | null> {
	const { request, env } = rctx;
	const url = new URL(request.url);
	if (url.pathname !== CONNECTIONS_PATH && !url.pathname.startsWith(`${CONNECTIONS_PATH}/`)) return null;
	// Off: the same quiet 404 as an unknown path, so the hub shows no section
	if (!agentAccessOn(env)) return notFound();

	const user = await (rctx.verify ?? ((r: Request) => verifyUserAccessToken(r, env as never)))(request);
	if (user instanceof Response) return user;
	if (!fromFirstPartyApp(env, user)) return json({ error: 'forbidden', error_description: 'Use the Account Hub to manage connected apps' }, 403);

	if (url.pathname === CONNECTIONS_PATH) {
		if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
		const lang: Lang = url.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
		return json({ apps: await listConnections(env.AUTH_DB, user.userId, lang) });
	}

	if (request.method !== 'DELETE') return new Response(null, { status: 405, headers: { Allow: 'DELETE' } });
	let clientId: string;
	try {
		clientId = decodeURIComponent(url.pathname.slice(CONNECTIONS_PATH.length + 1));
	} catch {
		return notFound();
	}
	if (!clientId || clientId.length > 512) return notFound();
	const exists = await env.AUTH_DB
		.prepare(`SELECT client_name FROM ${CONSENTS_TABLE} WHERE user_id = ?1 AND client_id = ?2 LIMIT 1`)
		.bind(user.userId, clientId)
		.first<{ client_name: string }>();
	if (!exists) return notFound();

	let before: number;
	try {
		before = await revokeScope(
			{ db: env.AUTH_DB, kv: env.TOKEN_REVOCATIONS, appConfig: env.APP_CONFIG, queue: env.MODERATION_QUEUE },
			clientScopeKey(user.userId, clientId),
			'client_signed_out',
		);
	} catch (error) {
		if (error instanceof MaintenanceFreezeError) return json({ error: 'temporarily_unavailable' }, 503);
		throw error;
	}
	await forgetConsents(env.AUTH_DB, user.userId, clientId);
	rctx.ctx.waitUntil(
		getAuditEmitter()
			.emit(
				createAuditEvent(AuditEventType.USER_TOKENS_REVOKED, {
					severity: AuditEventSeverity.WARNING,
					userId: user.userId,
					ipAddress: getClientIP(request),
					userAgent: request.headers.get('User-Agent'),
					requestId: rctx.requestId,
					metadata: { action: 'account.revoke_connected_app', clientId, revokedBefore: before },
				}),
			)
			.catch(() => undefined),
	);
	logger.info('[agents] Connected app revoked by its owner', { userId: user.userId, clientId });
	return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
