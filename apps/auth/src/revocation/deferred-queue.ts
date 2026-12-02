import { decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { logger } from '../logger';
import { authStorage } from '../storage/auth-storage';
import { issuerKeySet } from '../utils/jwks-cache';
import { maintenanceResponse, writeFreezeActive } from '../write-freeze';
import {
	enqueueDeferredRevocation,
	isDeferredRevocationMessage,
	type DeferredKvEntry,
	type DeferredRevocationMessage,
} from './deferred-messages';
import { endAllSessions, endBrowserSignIns, endOneSession } from './lifecycle';
import {
	MaintenanceFreezeError,
	REVOCATION_ENTRY_VERSION,
	REVOCATION_TTL_SECONDS,
	revokeScope,
	revokeUser,
	type RevocationEntry,
	type RevocationReason,
	type ScopedRevocationReason,
} from './revocation-list';
import { revokeRefreshToken } from './token-gate';

const SINGLE_SIGN_OUT_MAX_TTL_S = 30 * 60;
const MIN_KV_TTL_S = 60;
const MAX_DEFER_TOKENS = 50;

export interface AccessTokenClaims extends JWTPayload {
	mode?: string;
	type?: string;
	client_id?: string;
	auth_time?: number;
	sid?: string;
	properties?: { id?: string };
}

async function tokenHashKey(rawToken: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawToken));
	let binary = '';
	for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
	return `t:${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

async function defaultVerifyAccessToken(token: string, env: Env): Promise<AccessTokenClaims | null> {
	try {
		decodeProtectedHeader(token);
		const { payload } = await jwtVerify<AccessTokenClaims>(token, issuerKeySet(env), {
			issuer: env.OPENAUTH_ISSUER || 'http://localhost:3301',
			// Keep session-scoped s:<sid> revocations working even if the short access token expired minutes ago.
			clockTolerance: REVOCATION_TTL_SECONDS,
		});
		if (payload.mode !== 'access' || payload.type !== 'user' || payload.client_id || !payload.properties?.id) {
			return null;
		}
		return payload;
	} catch {
		return null;
	}
}

async function kvEntryFromClaims(token: string, claims: AccessTokenClaims, now: number): Promise<DeferredKvEntry | null> {
	const nowS = Math.floor(now / 1000);
	const sid = typeof claims.sid === 'string' && claims.sid ? claims.sid : undefined;
	const exp = typeof claims.exp === 'number' && Number.isFinite(claims.exp) ? claims.exp : undefined;
	if (!sid && exp !== undefined && exp <= nowS) return null;

	const iat = typeof claims.iat === 'number' && Number.isFinite(claims.iat) ? claims.iat : undefined;
	const authTime = typeof claims.auth_time === 'number' && Number.isFinite(claims.auth_time) ? claims.auth_time : undefined;
	const signedInAt = authTime ?? iat ?? nowS;
	const remainingS = exp !== undefined ? exp - nowS : 15 * 60;
	const expirationTtl = sid
		? REVOCATION_TTL_SECONDS
		: Math.max(MIN_KV_TTL_S, Math.min(SINGLE_SIGN_OUT_MAX_TTL_S, remainingS + 60));
	const before = sid ? Math.max(signedInAt + 1, nowS) : Math.max(signedInAt + 1, nowS + 1);
	return {
		key: sid ? `s:${sid}` : await tokenHashKey(token),
		before,
		reason: 'single_sign_out',
		updatedAt: now,
		expirationTtl,
		signedInAt,
	};
}

async function writeDeferredKvEntry(kv: KVNamespace | undefined, entry: DeferredKvEntry, now = Date.now()): Promise<void> {
	if (!kv) return;
	const signedInAt = entry.signedInAt ?? Math.floor(entry.updatedAt / 1000);
	const existing = await kv.get<RevocationEntry>(entry.key, 'json');
	if (
		existing?.before !== undefined
		&& (existing.before >= entry.before
			|| (entry.key.startsWith('s:') && (existing.reason as string | undefined) !== 'single_sign_out' && signedInAt < existing.before))
	) {
		return;
	}
	let expirationTtl = entry.expirationTtl;
	if (!entry.key.startsWith('s:')) {
		const expiresAtMs = entry.updatedAt + entry.expirationTtl * 1000;
		if (expiresAtMs <= now) return;
		expirationTtl = Math.max(MIN_KV_TTL_S, Math.ceil((expiresAtMs - now) / 1000));
	}
	const stored: RevocationEntry = {
		v: REVOCATION_ENTRY_VERSION,
		before: entry.before,
		reason: entry.reason as RevocationReason,
		updatedAt: entry.updatedAt,
	};
	await kv.put(entry.key, JSON.stringify(stored), { expirationTtl });
}

export async function applySignOutRevocation(
	env: Env,
	storage: StorageAdapter,
	message: Extract<DeferredRevocationMessage, { type: 'revocation.sign_out' }>,
	now = Date.now(),
): Promise<void> {
	for (const { token, clientId } of message.refreshTokens) {
		await revokeRefreshToken(storage, token, clientId ? [clientId] : []);
	}
	for (const entry of message.kvEntries) {
		await writeDeferredKvEntry(env.TOKEN_REVOCATIONS, entry, now);
	}
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim()))].slice(0, MAX_DEFER_TOKENS);
}

/**
 * POST /token/revoke/defer: accepts front-channel / sign-out revocations during write-freeze,
 * verifies access token JWTs without mutating KV or D1, and enqueues them onto MODERATION_QUEUE
 * so cutover bridge-source-queues delivers them to the target account.
 */
export async function handleTokenRevokeDefer(
	request: Request,
	env: Env,
	storage: StorageAdapter,
	verifyAccessToken: (token: string, env: Env) => Promise<AccessTokenClaims | null> = defaultVerifyAccessToken,
	now = Date.now(),
): Promise<Response> {
	let refreshInputs: string[] = [];
	let accessInputs: string[] = [];
	let clientId: string | undefined;

	const contentType = request.headers.get('Content-Type') ?? '';
	if (contentType.includes('application/x-www-form-urlencoded')) {
		let form: FormData;
		try {
			form = await request.formData();
		} catch {
			return Response.json({ error: 'invalid_request', error_description: 'Form body required' }, { status: 400 });
		}
		const token = form.get('token')?.toString().trim();
		const id = form.get('client_id')?.toString().trim();
		if (id) clientId = id;
		if (token) {
			if (token.split('.').length === 3) accessInputs = [token];
			else refreshInputs = [token];
		}
	} else {
		let body: Record<string, unknown>;
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			return Response.json({ error: 'invalid_request', error_description: 'JSON body required' }, { status: 400 });
		}
		if (!body || typeof body !== 'object') {
			return Response.json({ error: 'invalid_request', error_description: 'JSON object required' }, { status: 400 });
		}
		refreshInputs = stringList(body.refresh_tokens);
		accessInputs = stringList(body.access_tokens);
		if (typeof body.client_id === 'string' && body.client_id.trim()) clientId = body.client_id.trim();
	}

	const refreshTokens = refreshInputs
		.filter((token) => token.includes(':'))
		.map((token) => ({ token, ...(clientId ? { clientId } : {}) }));

	const kvEntries: DeferredKvEntry[] = [];
	for (const token of accessInputs) {
		const claims = await verifyAccessToken(token, env);
		if (!claims) {
			logger.warn('[revocation] Ignored unverified access token on deferred revoke');
			continue;
		}
		const entry = await kvEntryFromClaims(token, claims, now);
		if (entry) kvEntries.push(entry);
	}

	if (refreshTokens.length === 0 && kvEntries.length === 0) {
		return Response.json({ ok: true, deferred: false, queued: 0 }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
	}

	const message: Extract<DeferredRevocationMessage, { type: 'revocation.sign_out' }> = {
		type: 'revocation.sign_out',
		refreshTokens,
		kvEntries,
	};

	if (await writeFreezeActive(env.APP_CONFIG)) {
		if (!env.MODERATION_QUEUE) return maintenanceResponse(request);
		await enqueueDeferredRevocation(env.MODERATION_QUEUE, message);
		logger.info('[revocation] Deferred sign-out revocation queued during freeze', {
			refreshCount: refreshTokens.length,
			kvCount: kvEntries.length,
		});
		return Response.json(
			{ ok: true, deferred: true, queued: refreshTokens.length + kvEntries.length },
			{ status: 202, headers: { 'Cache-Control': 'no-store' } },
		);
	}

	await applySignOutRevocation(env, storage, message, now);
	return Response.json(
		{ ok: true, deferred: false, queued: 0 },
		{ status: 200, headers: { 'Cache-Control': 'no-store' } },
	);
}

/** Queue handler for deferred revocations once write-freeze is off (e.g. target after bridge-source-queues). */
export async function handleDeferredRevocationMessages(batch: MessageBatch<unknown>, env: Env): Promise<void> {
	const dlq = batch.queue.endsWith('-dlq');
	const storage = authStorage(env);
	for (const msg of batch.messages) {
		if (!isDeferredRevocationMessage(msg.body)) continue;
		const body = msg.body;
		try {
			if (dlq) {
				logger.error('[revocation] Deferred revocation reached DLQ', { type: body.type });
				msg.ack();
				continue;
			}
			if (body.type === 'revocation.user') {
				await revokeUser(
					{ kv: env.TOKEN_REVOCATIONS, db: env.AUTH_DB, appConfig: env.APP_CONFIG, queue: env.MODERATION_QUEUE },
					body.userId,
					body.reason as RevocationReason,
					body.now,
				);
				await endBrowserSignIns(env.AUTH_DB, body.userId);
			} else if (body.type === 'revocation.scope') {
				await revokeScope(
					{ kv: env.TOKEN_REVOCATIONS, db: env.AUTH_DB, appConfig: env.APP_CONFIG, queue: env.MODERATION_QUEUE },
					body.scopeKey,
					body.reason as ScopedRevocationReason,
					body.now,
				);
			} else if (body.type === 'revocation.end_all_sessions') {
				await endAllSessions(env.AUTH_DB, env.TOKEN_REVOCATIONS, body.userId, env.APP_CONFIG, body.now, env.MODERATION_QUEUE);
			} else if (body.type === 'revocation.end_one_session') {
				await endOneSession(
					env.AUTH_DB,
					env.TOKEN_REVOCATIONS,
					body.userId,
					body.accountSessionId,
					body.reason as ScopedRevocationReason,
					env.APP_CONFIG,
					body.now,
					env.MODERATION_QUEUE,
				);
			} else if (body.type === 'revocation.sign_out') {
				await applySignOutRevocation(env, storage, body);
			}
			msg.ack();
		} catch (error) {
			if (error instanceof MaintenanceFreezeError) {
				// Freeze turned back on mid-batch; keep retrying or re-enqueue without spending attempts.
				if (env.MODERATION_QUEUE) {
					try {
						await enqueueDeferredRevocation(env.MODERATION_QUEUE, body);
						msg.ack();
						continue;
					} catch {
						// Fall back to retry below if re-enqueue fails
					}
				}
				msg.retry({ delaySeconds: 120 });
				continue;
			}
			logger.error('[revocation] Failed to apply deferred revocation', {
				type: body.type,
				error: error instanceof Error ? error.message : String(error),
			});
			msg.retry({ delaySeconds: 60 });
		}
	}
}
