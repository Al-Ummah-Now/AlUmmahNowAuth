/**
 * A person's own sign-ins, for "Sessions and devices" (/settings/sessions), and ending them.
 *
 * Two kinds of sign-in exist:
 * - a browser sign-in: every app signed in through that browser shares its `sid`. Its account
 *   session (account_sessions) may be cleaned up long before its refresh tokens end;
 * - a sign-in without a browser session (a TV or a command line approved with a code): only its
 *   refresh token family joins its tokens.
 *
 * So the list joins the account sessions with the live refresh tokens. A token the refresh path
 * would refuse (token-gate.ts) is not listed: a device that was signed out does not come back.
 *
 * Ending a browser sign-in writes `s:<sid>` (refresh path and resource servers); ending a family
 * marks it revoked and removes its refresh tokens. Access tokens already issued live on for
 * ACCESS_TOKEN_TTL at most, less where the resource servers read `s:`.
 */
import { isOwnToken } from '../../../../packages/tenancy/src/index.ts';
import { refreshFamilyKey, revokeRefreshFamily } from '@al-ummah-now/openauth/authorization-code';
import { sessionTokenId } from '@al-ummah-now/openauth/session/token-id';
import { joinKey } from '@al-ummah-now/openauth/storage/storage';
import { clientNameAr } from '../middleware/client-validation';
import { authStorage } from '../storage/auth-storage';
import { writeFreezeActive } from '../write-freeze';
import { endOneSession } from './lifecycle';
import { isRevoked, MaintenanceFreezeError, readRevocationForRefresh, refreshScopeKeys, revokeScope, sessionScopeKey } from './revocation-list';
import { MAX_REFRESH_TOKEN_TTL, parseRefreshTtl } from './token-gate';

export interface DevicesEnv {
	AUTH_DB: D1Database;
	AUTH_STORAGE: KVNamespace;
	TOKEN_REVOCATIONS?: KVNamespace;
	APP_CONFIG?: KVNamespace;
	MODERATION_QUEUE?: Queue<unknown>;
	REFRESH_TOKEN_TTL?: string;
}

export interface Device {
	/** Opaque: names the sign-in in the page's forms, never a token. */
	id: string;
	/** The browser this request came from. */
	current: boolean;
	userAgent: string | null;
	/** The apps signed in there, for a sign-in whose browser is not known. */
	apps: { name: string; nameAr?: string }[];
	/** epoch ms */
	signedInAt: number | null;
	/** epoch ms */
	lastUsedAt: number;
	sid?: string;
	accountSessionIds: string[];
	family?: string;
	refreshKeys: string[];
}

interface TokenRow {
	key: string;
	expires_at: number | null;
	tenant_id: string | null;
	client_id: string | null;
	sid: string | null;
	install_id: string | null;
	family: string | null;
	auth_time: number | null;
	time_used: number | null;
	ttl_refresh: number | null;
}

/** D1 takes 100 bound values per statement. */
const CHUNK = 90;

async function selectIn<T>(db: D1Database, values: string[], sql: (marks: string) => string): Promise<T[]> {
	const unique = [...new Set(values)];
	const rows: T[] = [];
	for (let i = 0; i < unique.length; i += CHUNK) {
		const part = unique.slice(i, i + CHUNK);
		const { results } = await db.prepare(sql(part.map(() => '?').join(', '))).bind(...part).all<T>();
		rows.push(...(results ?? []));
	}
	return rows;
}

const toMs = (t: number) => (t < 1e12 ? t * 1000 : t);

async function shortHash(value: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
	return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The user's refresh tokens the refresh path would still accept. */
async function liveTokens(env: DevicesEnv, userId: string, now: number): Promise<TokenRow[]> {
	const db = env.AUTH_DB;
	// The predicate is idx_openauth_atomic_refresh_user's, so the index answers it
	const { results } = await db
		.prepare(
			`SELECT key, expires_at,
				json_extract(value, '$.properties.tenantId') AS tenant_id,
				json_extract(value, '$.clientID') AS client_id,
				json_extract(value, '$.sid') AS sid,
				json_extract(value, '$.installId') AS install_id,
				json_extract(value, '$.family') AS family,
				json_extract(value, '$.authTime') AS auth_time,
				json_extract(value, '$.timeUsed') AS time_used,
				json_extract(value, '$.ttl.refresh') AS ttl_refresh
			 FROM openauth_atomic
			 WHERE json_extract(value, '$.properties.id') = ?1
				AND key >= 'oauth:refresh' AND key < 'oauth:refresi'
				AND (expires_at IS NULL OR expires_at > ?2)`
		)
		.bind(userId, now)
		.all<TokenRow>();
	const refreshTtl = parseRefreshTtl(env.REFRESH_TOKEN_TTL);
	const own = (results ?? []).filter((t) => {
		if (!isOwnToken({ properties: { tenantId: t.tenant_id } })) return false;
		// An old long-lived token left unused for longer than REFRESH_TOKEN_TTL is refused (#419)
		const writtenAt = t.expires_at && t.ttl_refresh ? t.expires_at - t.ttl_refresh * 1000 : null;
		return writtenAt === null || writtenAt + refreshTtl * 1000 > now;
	});
	if (!own.length) return [];

	const scopesOf = (t: TokenRow) => refreshScopeKeys({ sid: t.sid, installId: t.install_id, clientID: t.client_id }, userId);
	const familyKeyOf = (family: string) => joinKey(refreshFamilyKey(family));
	const [everywhere, scoped, families] = await Promise.all([
		readRevocationForRefresh({ kv: env.TOKEN_REVOCATIONS, db }, userId),
		selectIn<{ scope_key: string; revoked_before: number }>(
			db,
			own.flatMap(scopesOf),
			(marks) => `SELECT scope_key, revoked_before FROM scoped_revocations WHERE scope_key IN (${marks})`
		),
		selectIn<{ key: string }>(
			db,
			own.flatMap((t) => (t.family ? [familyKeyOf(t.family)] : [])),
			(marks) => `SELECT key FROM openauth_atomic WHERE key IN (${marks}) AND (expires_at IS NULL OR expires_at > ${Math.floor(now)})`
		),
	]);
	const before = new Map(scoped.map((r) => [r.scope_key, r.revoked_before]));
	const endedFamilies = new Set(families.map((r) => r.key));
	return own.filter((t) => {
		if (t.family && endedFamilies.has(familyKeyOf(t.family))) return false;
		const times = { authTime: typeof t.auth_time === 'number' ? Math.floor(t.auth_time / 1000) : undefined };
		if (isRevoked(everywhere, times)) return false;
		return !scopesOf(t).some((k) => before.has(k) && isRevoked({ v: 1, before: before.get(k), updatedAt: 0 }, times));
	});
}

const lastUsed = (t: TokenRow): number =>
	Math.max(t.auth_time ?? 0, t.time_used ?? 0, t.time_used || !t.expires_at || !t.ttl_refresh ? 0 : t.expires_at - t.ttl_refresh * 1000);

/** Every live sign-in of the user: the current browser first, then the most recently used. */
export async function listDevices(env: DevicesEnv, userId: string, currentBrowserSessionId: string, now = Date.now()): Promise<Device[]> {
	const [{ results: sessions }, tokens, currentSid] = await Promise.all([
		env.AUTH_DB.prepare(
			`SELECT a.id, a.browser_session_id, a.authenticated_at, a.expires_at, b.user_agent, b.last_activity
			 FROM account_sessions a JOIN browser_sessions b ON b.id = a.browser_session_id
			 WHERE a.user_id = ?1`
		)
			.bind(userId)
			.all<{ id: string; browser_session_id: string; authenticated_at: number; expires_at: number; user_agent: string | null; last_activity: number }>(),
		liveTokens(env, userId, now),
		sessionTokenId(currentBrowserSessionId, userId),
	]);

	const devices = new Map<string, Device>();
	const clientsOf = new Map<string, Set<string>>();
	const deviceFor = (id: string, init: Partial<Device>): Device => {
		let device = devices.get(id);
		if (!device) {
			device = { id, current: false, userAgent: null, apps: [], signedInAt: null, lastUsedAt: 0, accountSessionIds: [], refreshKeys: [], ...init };
			devices.set(id, device);
		}
		return device;
	};

	for (const s of sessions ?? []) {
		if (toMs(s.expires_at) <= now) continue;
		const sid = await sessionTokenId(s.browser_session_id, userId);
		const device = deviceFor(`s.${sid}`, { sid, current: sid === currentSid });
		device.accountSessionIds.push(s.id);
		device.userAgent = s.user_agent;
		device.signedInAt = toMs(s.authenticated_at);
		device.lastUsedAt = Math.max(device.lastUsedAt, toMs(s.authenticated_at), toMs(s.last_activity));
	}
	for (const t of tokens) {
		const id = t.sid ? `s.${t.sid}` : `f.${await shortHash(t.family ?? t.key)}`;
		const device = deviceFor(id, t.sid ? { sid: t.sid, current: t.sid === currentSid } : { family: t.family ?? undefined });
		// The account session knows the latest sign-in; without one, the latest of its apps'
		if (t.auth_time && !device.accountSessionIds.length) device.signedInAt = Math.max(device.signedInAt ?? 0, t.auth_time);
		device.lastUsedAt = Math.max(device.lastUsedAt, lastUsed(t));
		device.refreshKeys.push(t.key);
		if (t.client_id) clientsOf.set(id, (clientsOf.get(id) ?? new Set()).add(t.client_id));
	}

	const clients = await selectIn<{ id: string; name: string; metadata: unknown }>(
		env.AUTH_DB,
		[...clientsOf.values()].flatMap((ids) => [...ids]),
		(marks) => `SELECT id, name, metadata FROM oauth_clients WHERE id IN (${marks})`
	);
	const names = new Map(clients.map((c) => [c.id, { name: c.name, nameAr: clientNameAr(c.metadata) }]));
	for (const [id, ids] of clientsOf) {
		devices.get(id)!.apps = [...ids].flatMap((c) => names.get(c) ?? []);
	}
	return [...devices.values()].sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsedAt - a.lastUsedAt);
}

/** Ends one sign-in that `listDevices` returned for this user. Throws MaintenanceFreezeError while writes are frozen. */
export async function endDevice(env: DevicesEnv, userId: string, device: Device, now = Date.now()): Promise<void> {
	const { AUTH_DB: db, TOKEN_REVOCATIONS: kv, APP_CONFIG: appConfig, MODERATION_QUEUE: queue } = env;
	if (device.sid) {
		let ended = false;
		for (const id of device.accountSessionIds) {
			ended = (await endOneSession(db, kv, userId, id, 'device_signed_out', appConfig, now, queue)).ended || ended;
		}
		// No account session (cleaned up, or gone since the list was read): its tokens still have to end
		if (!ended) await revokeScope({ db, kv, appConfig, queue }, sessionScopeKey(device.sid), 'device_signed_out', now);
		return;
	}
	if (appConfig && (await writeFreezeActive(appConfig))) throw new MaintenanceFreezeError();
	if (device.family) await revokeRefreshFamily(authStorage(env), device.family, MAX_REFRESH_TOKEN_TTL);
	for (let i = 0; i < device.refreshKeys.length; i += CHUNK) {
		const keys = device.refreshKeys.slice(i, i + CHUNK);
		await db.prepare(`DELETE FROM openauth_atomic WHERE key IN (${keys.map(() => '?').join(', ')})`).bind(...keys).run();
	}
}
