import { isOwnToken } from '../../../../packages/tenancy/src/index.ts';
import { decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { reportNeedsAction } from '../errors/report';
import { logger } from '../logger';
import { authStorage } from '../storage/auth-storage';
import { issuerKeySet } from '../utils/jwks-cache';
import type { TokenRequestFields } from '../utils/token-rate-limit-subject';
import { maintenanceResponse, writeFreezeActive } from '../write-freeze';
import {
	DEFERRED_REVOCATION_DELAY_SECONDS,
	MAX_DLQ_DELAY_SECONDS,
	MAX_DLQ_REPLAYS,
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
export const MAX_DEFER_BODY_BYTES = 65_536;
const DEFER_CLOCK_TOLERANCE_S = 15 * 60;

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
			// Allow brief clock skew and recently expired access tokens during sign-out without widening to REVOCATION_TTL_SECONDS.
			clockTolerance: DEFER_CLOCK_TOLERANCE_S,
		});
		// A user's access token (M2M tokens are mode "m2m"; user tokens carry client_id since openauth 1.3)
		if (!isOwnToken(payload) || payload.mode !== 'access' || payload.type !== 'user' || !payload.properties?.id) {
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

/** Reads the request body up to `maxBytes` before any JSON parsing so oversized payloads fail with 413 cheaply. */
export async function readBoundedBodyText(
	request: Request,
	maxBytes = MAX_DEFER_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; status: 413 }> {
	const rawLength = request.headers.get('Content-Length');
	if (rawLength !== null) {
		const contentLength = Number(rawLength);
		if (Number.isFinite(contentLength) && contentLength > maxBytes) {
			return { ok: false, status: 413 };
		}
	}
	if (!request.body) return { ok: true, text: '' };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return { ok: false, status: 413 };
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { ok: true, text: new TextDecoder().decode(combined) };
}

/** Extracts Basic-auth or JSON `client_id` from a pre-read `/token/revoke/defer` payload for rate-limit bucketing. */
export function readDeferTokenFields(request: Request, bodyText: string): TokenRequestFields {
	const out: TokenRequestFields = {};
	const auth = request.headers.get('Authorization');
	if (auth?.startsWith('Basic ')) {
		try {
			const decoded = atob(auth.slice(6));
			const idx = decoded.indexOf(':');
			const id = idx >= 0 ? decoded.slice(0, idx) : '';
			if (id) out.clientId = decodeURIComponent(id);
		} catch {
			// Ignore malformed Basic auth; per-client bucket falls back to body or unknown
		}
	}
	if (!out.clientId && bodyText) {
		try {
			const parsed = JSON.parse(bodyText) as Record<string, unknown>;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.client_id === 'string') {
				const trimmed = parsed.client_id.trim();
				if (trimmed) out.clientId = trimmed;
			}
		} catch {
			// Invalid JSON is rejected with 400 by handleTokenRevokeDefer after rate limiting
		}
	}
	return out;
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
	preReadBodyText?: string,
): Promise<Response> {
	let bodyText = preReadBodyText;
	if (bodyText === undefined) {
		const bounded = await readBoundedBodyText(request);
		if (!bounded.ok) {
			return Response.json(
				{ error: 'payload_too_large', error_description: 'Request body exceeds 64 KB limit' },
				{ status: 413, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		bodyText = bounded.text;
	}

	let body: Record<string, unknown>;
	try {
		body = JSON.parse(bodyText) as Record<string, unknown>;
	} catch {
		return Response.json({ error: 'invalid_request', error_description: 'JSON body required' }, { status: 400 });
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return Response.json({ error: 'invalid_request', error_description: 'JSON object required' }, { status: 400 });
	}
	const refreshInputs = stringList(body.refresh_tokens);
	const accessInputs = stringList(body.access_tokens);
	const clientId = typeof body.client_id === 'string' && body.client_id.trim() ? body.client_id.trim() : undefined;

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
export async function handleDeferredRevocationMessages(
	batch: MessageBatch<unknown>,
	env: Env,
	ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<void> {
	const dlq = batch.queue.endsWith('-dlq');
	const storage = authStorage(env);
	for (const msg of batch.messages) {
		if (!isDeferredRevocationMessage(msg.body)) continue;
		const body = msg.body;
		try {
			if (dlq) {
				const replays =
					typeof body.replays === 'number' && Number.isInteger(body.replays) && body.replays >= 0
						? body.replays
						: 0;
				const exhausted = replays >= MAX_DLQ_REPLAYS;
				const delaySeconds = Math.min(
					DEFERRED_REVOCATION_DELAY_SECONDS * (2 ** replays),
					MAX_DLQ_DELAY_SECONDS,
				);
				logger.error('[revocation] Deferred revocation reached DLQ', {
					type: body.type,
					queue: batch.queue,
					replays,
					exhausted,
				});
				reportNeedsAction(env, ctx, {
					key: `deferred-revocation:${batch.queue}:${body.type}`,
					source: 'dlq',
					title: exhausted
						? `Deferred ${body.type} exceeded ${MAX_DLQ_REPLAYS} DLQ replays`
						: `Deferred ${body.type} reached dead-letter queue`,
					message: exhausted
						? `Queue ${batch.queue} dropped ${body.type} after ${replays} DLQ replay(s); manual inspection required.`
						: `Re-queued ${body.type} from ${batch.queue} for replay ${replays + 1}/${MAX_DLQ_REPLAYS} in ${delaySeconds}s.`,
					itemType: 'queue',
					itemId: batch.queue,
					extra: { revocationType: body.type, replays, exhausted },
				});
				if (exhausted) {
					msg.ack();
					continue;
				}
				if (env.MODERATION_QUEUE) {
					try {
						const nextMessage: DeferredRevocationMessage = { ...body, replays: replays + 1 };
						await enqueueDeferredRevocation(env.MODERATION_QUEUE, nextMessage, delaySeconds);
						msg.ack();
						continue;
					} catch {
						// Fall back to retry below so non-exhausted deferred revocations are never dropped
					}
				}
				msg.retry({ delaySeconds: 120 });
				continue;
			}
			// User-wide revocations replayed after a freeze window must cover sign-ins issued during the gap.
			// Scoped revocations (s:<sid>, account session) stay pinned to body.now, and so does a sign-out
			// tried again after a password change: sign-ins with the new password are not its business.
			if (body.type === 'revocation.user') {
				const replayNow = body.pinned ? body.now : Math.max(body.now, Date.now());
				await revokeUser(
					{ kv: env.TOKEN_REVOCATIONS, db: env.AUTH_DB, appConfig: env.APP_CONFIG },
					body.userId,
					body.reason as RevocationReason,
					replayNow,
				);
				await endBrowserSignIns(env.AUTH_DB, body.userId, body.pinned ? body.now : undefined);
			} else if (body.type === 'revocation.scope') {
				await revokeScope(
					{ kv: env.TOKEN_REVOCATIONS, db: env.AUTH_DB, appConfig: env.APP_CONFIG },
					body.scopeKey,
					body.reason as ScopedRevocationReason,
					body.now,
				);
			} else if (body.type === 'revocation.end_all_sessions') {
				const replayNow = Math.max(body.now, Date.now());
				await endAllSessions(env.AUTH_DB, env.TOKEN_REVOCATIONS, body.userId, env.APP_CONFIG, replayNow);
			} else if (body.type === 'revocation.end_one_session') {
				await endOneSession(
					env.AUTH_DB,
					env.TOKEN_REVOCATIONS,
					body.userId,
					body.accountSessionId,
					body.reason as ScopedRevocationReason,
					env.APP_CONFIG,
					body.now,
				);
			} else if (body.type === 'revocation.sign_out') {
				if (await writeFreezeActive(env.APP_CONFIG, { failClosed: false })) throw new MaintenanceFreezeError();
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
