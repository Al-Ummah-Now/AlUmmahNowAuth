/**
 * Where the revocation list (#437) meets the OpenAuth issuer.
 *
 * guardIssuerStorage wraps the storage handed to the issuer. Reading a
 * refresh token (["oauth:refresh", subject, token]) is how the refresh grant
 * starts, so:
 * - a refresh token whose sign-in (`authTime`) predates the user's revocation
 *   reads as missing and is deleted: the issuer answers invalid_grant. This
 *   works whatever the subject hash is, so every sign-out path only has to
 *   write the revocation entry.
 * - a code or approved device grant of a suspended or deleted account (D1
 *   `users`, #662) reads as missing (the device grant as denied): a code minted
 *   just before the suspension would otherwise still be redeemed. Refresh tokens
 *   are checked by onRefresh (handlers/refresh-check.ts), which also revokes
 *   the token family and answers a retryable 503 when D1 can't be read.
 * - refresh tokens and codes minted before the access-token TTL was cut carry
 *   their old `ttl.access` (the issuer copies it into every rotated token);
 *   it's capped here, so existing sessions get short tokens on their next
 *   refresh and nobody has to sign in again.
 * - the same goes for `ttl.refresh` (#419): refresh tokens live
 *   REFRESH_TOKEN_TTL (30 days by default) from their last use. Every refresh
 *   rotates the token and stores the next one for that long, so a session in
 *   use never ends, and one left unused for 30 days does. Tokens issued with
 *   openauth's old one-year lifetime are capped the same way; one that has
 *   already sat unused for longer than REFRESH_TOKEN_TTL reads as missing.
 *
 * handleTokenRevoke is POST /token/revoke (RFC 7009) in front of the issuer:
 * a refresh token is deleted (single sign-out). Access tokens are not listed
 * (see revocation-list.ts); they expire within ACCESS_TOKEN_TTL. Always 200,
 * as the RFC asks, so tokens can't be probed.
 */
import { isOwnToken } from '../../../../packages/tenancy/src/index.ts';
import { joinKey, type StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { loadRefreshToken, refreshKey, removeRefreshToken } from '@al-ummah-now/openauth/refresh-token';
import { logger } from '../logger';
import { isRevoked, readRefreshRevocations, refreshScopeKeys } from './revocation-list';
import { isRefusedAccountState, readAccountState } from '../security/account-status';

interface TokenRecord {
	properties?: { id?: string };
	clientID?: string;
	/** Milliseconds: when the user signed in. */
	authTime?: number;
	ttl?: { access?: number; refresh?: number };
	[key: string]: unknown;
}

/** An `oauth:device` record (openauth device.ts): `grant` is set once approved. */
interface DeviceRecord {
	status?: string;
	grant?: TokenRecord;
	[key: string]: unknown;
}

export interface IssuerStorageGuard {
	/** TOKEN_REVOCATIONS; read for entries written before D1 held them. */
	revocations?: KVNamespace;
	/** AUTH_DB (`user_revocations`): the current revocation, in every location (AU-4). */
	revocationsDb?: D1Database;
	/** Access-token lifetime cap in seconds (ACCESS_TOKEN_TTL). */
	accessTtl?: number;
	/** Refresh-token lifetime cap in seconds, from the last use (REFRESH_TOKEN_TTL, #419). */
	refreshTtl?: number;
	/** AUTH_DB: codes and device grants of suspended/deleted accounts are refused (#662). */
	db?: D1Database;
}

const GUARDED = new Set(['oauth:refresh', 'oauth:code']);

/** Positive ACCESS_TOKEN_TTL in seconds, else undefined (issuer default). */
export function parseAccessTtl(value: string | number | undefined): number | undefined {
	const n = Number(value);
	return Number.isInteger(n) && n >= 60 ? n : undefined;
}

/** A refresh token lives this long after its last use unless REFRESH_TOKEN_TTL says otherwise (#419). */
export const DEFAULT_REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60;
/** REFRESH_TOKEN_TTL is never longer than this (openauth's old default), never shorter than an hour. */
export const MAX_REFRESH_TOKEN_TTL = 365 * 24 * 60 * 60;
const MIN_REFRESH_TOKEN_TTL = 60 * 60;

/** REFRESH_TOKEN_TTL in whole seconds (1 hour to 365 days), else 30 days. */
export function parseRefreshTtl(value: string | number | undefined): number {
	const n = Number(value);
	return Number.isInteger(n) && n >= MIN_REFRESH_TOKEN_TTL && n <= MAX_REFRESH_TOKEN_TTL ? n : DEFAULT_REFRESH_TOKEN_TTL;
}

/**
 * Caps the access-token lifetime (ACCESS_TOKEN_TTL) of a code or refresh
 * token, and its refresh-token lifetime (REFRESH_TOKEN_TTL). Never raises one.
 */
function capTtl<T extends TokenRecord | undefined>(value: T, accessTtl: number | undefined, refreshTtl: number | undefined): T {
	if (!value?.ttl) return value;
	const { access, refresh } = value.ttl;
	const cutAccess = !!accessTtl && typeof access === 'number' && access > accessTtl;
	const cutRefresh = !!refreshTtl && typeof refresh === 'number' && refresh > refreshTtl;
	if (!cutAccess && !cutRefresh) return value;
	return {
		...value,
		ttl: { ...value.ttl, ...(cutAccess ? { access: accessTtl } : {}), ...(cutRefresh ? { refresh: refreshTtl } : {}) },
	};
}

/**
 * A refresh token stored with a longer lifetime than REFRESH_TOKEN_TTL (the
 * old one-year tokens) that has not been used for REFRESH_TOKEN_TTL: its row
 * expires `ttl.refresh` after it was written, which is when it was last used.
 */
async function idleTooLong(db: D1Database | undefined, key: string[], value: TokenRecord, refreshTtl: number | undefined) {
	const stored = value.ttl?.refresh;
	if (!db || !refreshTtl || typeof stored !== 'number' || stored <= refreshTtl) return false;
	const row = await db
		.prepare('SELECT expires_at FROM openauth_atomic WHERE key = ?')
		.bind(joinKey(key))
		.first<{ expires_at: number | null }>();
	if (!row?.expires_at) return false;
	const writtenAt = row.expires_at - stored * 1000;
	return writtenAt + refreshTtl * 1000 <= Date.now();
}

export function guardIssuerStorage(storage: StorageAdapter, guard: IssuerStorageGuard): StorageAdapter {
	if (!guard.revocations && !guard.revocationsDb && !guard.accessTtl && !guard.refreshTtl && !guard.db) return storage;

	/** The account is suspended or deleted in D1. A failed D1 read throws: nothing is issued on an error. */
	async function accountRefused(userId: string | undefined): Promise<boolean> {
		if (!guard.db || !userId) return false;
		return isRefusedAccountState(await readAccountState(guard.db, userId));
	}

	/** Refused (revoked sign-in) -> undefined; else the value with the TTL cap. */
	async function check(key: string[], value: TokenRecord | undefined, remove: () => Promise<void>) {
		if (!value || !GUARDED.has(key[0] ?? '')) return value;
		// Another tenant's code or sign-in: not there, and left alone
		if (!isOwnToken(value)) return undefined;
		if (key[0] === 'oauth:refresh' && (guard.revocations || guard.revocationsDb)) {
			const userId = value.properties?.id;
			const { global: entry, scoped } = await readRefreshRevocations(
				{ kv: guard.revocations, db: guard.revocationsDb }, userId, refreshScopeKeys(value, userId)
			);
			const authTime = typeof value.authTime === 'number' ? Math.floor(value.authTime / 1000) : undefined;
			if (entry && isRevoked(entry, { authTime })) {
				await remove();
				logger.info('[revocation] Refused a refresh token of a revoked sign-in', { userId, reason: entry.reason });
				return undefined;
			}
			// One device, install or client signed out (#442, #277, #363)
			if (scoped !== undefined && isRevoked({ v: 1, before: scoped, updatedAt: 0 }, { authTime })) {
				await remove();
				logger.info('[revocation] Refused a refresh token of a signed-out device or install', { userId });
				return undefined;
			}
		}
		if (key[0] === 'oauth:code' && (await accountRefused(value.properties?.id))) {
			await remove();
			logger.info('[revocation] Refused a code of a suspended or deleted account', { userId: value.properties?.id });
			return undefined;
		}
		return capTtl(value, guard.accessTtl, guard.refreshTtl);
	}

	const atomic = storage.atomic;
	// The issuer passes the same record to replace() after checking it. Keep
	// the D1 original so the TTL-capped copy still has an atomic comparison.
	const observed = new WeakMap<TokenRecord, { key: string; raw: TokenRecord; cappedJson: string }>();
	return {
		...storage,
		// Codes and refresh tokens live in the atomic store (D1): guard them there too
		...(atomic
			? {
					atomic: {
						...atomic,
						async get(key: string[]) {
							const value = (await atomic.get(key)) as TokenRecord | undefined;
							// An old one-year token unused for longer than REFRESH_TOKEN_TTL (#419)
							if (value && key[0] === 'oauth:refresh' && (await idleTooLong(guard.db, key, value, guard.refreshTtl))) {
								await atomic.remove(key);
								logger.info('[refresh] Refused a refresh token unused for longer than REFRESH_TOKEN_TTL', {
									userId: value.properties?.id,
								});
								return undefined;
							}
							const checked = await check(key, value, () => atomic.remove(key));
							if (value && checked && typeof checked === 'object' && GUARDED.has(key[0] ?? '')) {
								observed.set(checked, { key: joinKey(key), raw: value, cappedJson: JSON.stringify(checked) });
							}
							return checked;
						},
						// The device_code grant takes the approved record once, then mints tokens
						// from its grant: a suspended account's approval answers access_denied
						async take(key: string[]) {
							const value = (await atomic.take(key)) as DeviceRecord | undefined;
							if (key[0] !== 'oauth:device' || value?.status !== 'approved') return value;
							if (value.grant && isOwnToken(value.grant) && !(await accountRefused(value.grant?.properties?.id))) return value;
							logger.info('[revocation] Refused a device grant of a suspended or deleted account', {
								userId: value.grant?.properties?.id,
							});
							const { grant: _grant, ...rest } = value;
							return { ...rest, status: 'denied' };
						},
						// The issuer compares against what it read, which may carry the
						// TTL cap: compare against the stored value that caps to it
						async replace(key: string[], expected: unknown, value: unknown, expiry?: Date) {
							if (GUARDED.has(key[0] ?? '')) {
								const seen = expected && typeof expected === 'object' ? observed.get(expected as TokenRecord) : undefined;
								if (seen && seen.key === joinKey(key) && seen.cappedJson === JSON.stringify(expected)) {
									return atomic.replace(key, seen.raw, value, expiry);
								}
								const raw = (await atomic.get(key)) as TokenRecord | undefined;
								if (raw && JSON.stringify(capTtl(raw, guard.accessTtl, guard.refreshTtl)) === JSON.stringify(expected)) expected = raw;
							}
							return atomic.replace(key, expected, value, expiry);
						},
					},
				}
			: {}),
		async get(key: string[]) {
			const value = (await storage.get(key)) as TokenRecord | undefined;
			return check(key, value, () => storage.remove(key));
		},
	};
}

function presentedClientIds(request: Request, form: FormData): string[] {
	const ids: string[] = [];
	const formId = form.get('client_id')?.toString();
	if (formId) ids.push(formId);
	const [type, credentials] = (request.headers.get('Authorization') ?? '').split(' ');
	if (type === 'Basic' && credentials) {
		try {
			const decoded = atob(credentials);
			const id = decoded.split(':')[0];
			if (id) ids.push(decodeURIComponent(id));
		} catch {
			// Malformed Basic credentials: no client presented
		}
	}
	return ids;
}

const ok = () =>
	new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function revokeRefreshToken(
	storage: StorageAdapter,
	token: string,
	clients: string[] = [],
): Promise<boolean> {
	const parts = token.split(':');
	const secret = parts.pop();
	const subject = parts.join(':');
	if (!subject || !secret) return false;
	const key = refreshKey(subject, secret);
	// D1 since openauth OA-2; older tokens are still read from KV
	const record = (await loadRefreshToken(storage, key)) as TokenRecord | undefined;
	if (!record) return false;
	// A client may only revoke its own tokens
	if (clients.length && clients.some((id) => id !== record.clientID)) return false;
	await removeRefreshToken(storage, key);
	logger.info('[revocation] Refresh token revoked', { userId: record.properties?.id });
	return true;
}

export async function handleTokenRevoke(request: Request, storage: StorageAdapter): Promise<Response> {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return new Response(JSON.stringify({ error: 'invalid_request', error_description: 'Form body required' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}
	const token = form.get('token')?.toString().trim();
	if (!token) {
		return new Response(JSON.stringify({ error: 'invalid_request', error_description: 'Missing token' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}
	const clients = presentedClientIds(request, form);

	// Access tokens are short-lived and not listed (RFC 7009 lets a server
	// support refresh tokens only); sign-out everywhere is /account/sign-out-all
	if (token.split('.').length === 3) return ok();

	await revokeRefreshToken(storage, token, clients);
	return ok();
}
