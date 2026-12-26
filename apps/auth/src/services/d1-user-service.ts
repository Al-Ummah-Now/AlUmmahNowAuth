/**
 * User records with D1 as the source of truth (AU-3).
 *
 * OpenAuth's UserServiceImpl kept a full copy of every user in KV and read only
 * that copy: each mutation read the KV record, changed it and wrote the whole
 * record back to KV and then to D1. KV reads can be about 60 s stale in another
 * location, so an admin suspension followed by a sign-in elsewhere (which wrote
 * last_login_at back over the record) could undo the suspension in both stores,
 * and two concurrent mutations always lost one of them.
 *
 * Here every read comes from D1 and every mutation is one conditional SQL
 * statement, so concurrent writers each apply their own column change and none
 * overwrites another. Email uniqueness is enforced by the partial unique index
 * idx_users_tenant_email, not by a read-then-write check.
 *
 * Existing data: a user the old code wrote to KV but not to D1 (its KV write
 * came first, so a failed D1 insert left one) is still found: when D1 has no
 * row, the KV record is copied into D1 (INSERT OR IGNORE, so an existing row or
 * email always wins) and the D1 row is returned. Nothing writes the KV copy any
 * more; deleting a user removes the old KV record and email index so a stale
 * copy can never be brought back. scripts/check-users-d1.ts reports KV records
 * that D1 lacks or disagrees with (read-only).
 */
import type {
	CreateUserParams,
	D1UserAdapter,
	ListUsersParams,
	ListUsersResponse,
	UpdateUserParams,
	User,
	UserIdentity,
	UserService,
	UserWithIdentities,
} from '@al-ummah-now/openauth';
import { UserError } from '@al-ummah-now/openauth';
import { Storage, type StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { logger } from '../logger';
import { revokedBefore, revokeUserSql } from '../revocation/revocation-list';
import { forgetAddresses } from '../security/address-records';
import { D1AtomicStorage } from '../storage/d1-atomic';

/** The subset of OpenAuth's StorageAdapter this service uses (the legacy KV copy). */
export interface LegacyUserStorage {
	get(key: string[]): Promise<Record<string, unknown> | undefined>;
	remove(key: string[]): Promise<void>;
}

type SuspendUserResponse = Awaited<ReturnType<UserService['suspendUser']>>;
type RevokeSessionsResponse = Awaited<ReturnType<UserService['revokeUserSessions']>>;
type NewIdentity = Parameters<UserService['linkIdentity']>[2];

/** OpenAuth's KV keys for users (USER_STORAGE_KEYS); read and removed, never written. */
export const LEGACY_USER_KEYS = {
	user: (tenantId: string, userId: string) => ['user', tenantId, userId],
	email: (tenantId: string, email: string) => ['user', 'email', tenantId, email],
	identity: (tenantId: string, provider: string, providerUserId: string) => ['user', 'identity', tenantId, provider, providerUserId],
};

interface UserRow {
	id: string;
	tenant_id: string;
	email: string;
	name: string | null;
	metadata: string | null;
	status: string;
	created_at: number;
	updated_at: number;
	last_login_at: number | null;
	deleted_at: number | null;
	password_reset_required: number | null;
}

const USER_COLUMNS =
	'id, tenant_id, email, name, metadata, status, created_at, updated_at, last_login_at, deleted_at, password_reset_required';

export function rowToUser(row: UserRow): User {
	return {
		id: row.id,
		tenant_id: row.tenant_id,
		email: row.email,
		name: row.name,
		metadata: row.metadata ? JSON.parse(row.metadata) : null,
		status: row.status as User['status'],
		created_at: row.created_at,
		updated_at: row.updated_at,
		last_login_at: row.last_login_at,
		deleted_at: row.deleted_at,
		password_reset_required: row.password_reset_required === 1,
	};
}

/** Longer than a change of address takes, with every delete tried again. */
const ADDRESS_CLAIM_MS = 60_000;

const normalizeEmail = (email: string) => email.toLowerCase().trim();

function isUniqueViolation(error: unknown): boolean {
	return /UNIQUE constraint failed/i.test(error instanceof Error ? error.message : String(error));
}

export interface D1UserServiceConfig {
	db: D1Database;
	/** OpenAuth's D1 adapter: listing, identities and session revocation (already D1-only). */
	adapter: D1UserAdapter;
	/** The issuer's storage: an address's records (security/address-records.ts), and the legacy KV copy, read only for users D1 does not have yet. */
	legacy?: LegacyUserStorage;
	/** The account has another address now, and no password: signs it out everywhere. */
	onAddressChanged?: (userId: string) => Promise<unknown>;
	/** A password saved for the old address during the change could not be deleted: for the admin Errors page. */
	onCleanupFailed?: (error: unknown) => void;
	now?: () => number;
}

export class D1UserService implements UserService {
	private readonly db: D1Database;
	private readonly adapter: D1UserAdapter;
	private readonly legacy?: LegacyUserStorage;
	private readonly onAddressChanged?: (userId: string) => Promise<unknown>;
	private readonly onCleanupFailed?: (error: unknown) => void;
	private readonly now: () => number;

	constructor(config: D1UserServiceConfig) {
		this.db = config.db;
		this.adapter = config.adapter;
		this.legacy = config.legacy;
		this.onAddressChanged = config.onAddressChanged;
		this.onCleanupFailed = config.onCleanupFailed;
		this.now = config.now ?? Date.now;
	}

	/** The D1 row in any state (deleted included), copying a KV-only user into D1 first. */
	private async row(tenantId: string, userId: string): Promise<User | null> {
		const row = await this.db
			.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE tenant_id = ?1 AND id = ?2`)
			.bind(tenantId, userId)
			.first<UserRow>();
		if (row) return rowToUser(row);
		return this.backfill(tenantId, userId);
	}

	/** Copies the old KV record of a user D1 lacks; an existing D1 row or email wins. */
	private async backfill(tenantId: string, userId: string): Promise<User | null> {
		if (!this.legacy) return null;
		const kv = (await this.legacy.get(LEGACY_USER_KEYS.user(tenantId, userId))) as Partial<User> | undefined;
		if (!kv || kv.id !== userId || typeof kv.email !== 'string') return null;
		const created = typeof kv.created_at === 'number' ? kv.created_at : this.now();
		const row = await this.db
			.prepare(
				`INSERT OR IGNORE INTO users (${USER_COLUMNS})
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
				 RETURNING ${USER_COLUMNS}`
			)
			.bind(
				userId,
				tenantId,
				normalizeEmail(kv.email),
				kv.name ?? null,
				kv.metadata ? JSON.stringify(kv.metadata) : null,
				kv.status ?? 'active',
				created,
				typeof kv.updated_at === 'number' ? kv.updated_at : created,
				kv.last_login_at ?? null,
				kv.deleted_at ?? null,
				kv.password_reset_required ? 1 : 0
			)
			.first<UserRow>();
		if (row) return rowToUser(row);
		// Ignored: a concurrent backfill won (read it), or another D1 user owns the email (stale copy)
		const existing = await this.db
			.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE tenant_id = ?1 AND id = ?2`)
			.bind(tenantId, userId)
			.first<UserRow>();
		return existing ? rowToUser(existing) : null;
	}

	/**
	 * The live user (copied from KV first if needed). UserServiceImpl hid deleted
	 * users from reads, so a mutation on one has always answered user_not_found.
	 */
	private async requireLive(tenantId: string, userId: string): Promise<User> {
		const user = await this.row(tenantId, userId);
		if (!user || user.deleted_at !== null || user.status === 'deleted') {
			throw new UserError('user_not_found', `User '${userId}' not found`);
		}
		return user;
	}

	/** Runs one `UPDATE ... RETURNING` on a live user; null when no row matched. */
	private async update(sql: string, binds: unknown[]): Promise<User | null> {
		const row = await this.db
			.prepare(sql)
			.bind(...binds)
			.first<UserRow>();
		return row ? rowToUser(row) : null;
	}

	/** `signedUp`: the person just proved the address, so the password there is theirs. For anyone else's account it is deleted. */
	async createUser(tenantId: string, params: CreateUserParams, { signedUp = false }: { signedUp?: boolean } = {}): Promise<User> {
		const email = normalizeEmail(params.email);
		// A KV-only account with this email must be found (and copied) before a new one is made
		if (await this.getUserByEmail(tenantId, email)) {
			throw new UserError('email_already_exists', `Email '${email}' is already registered`);
		}
		if (!signedUp && this.legacy) await forgetAddresses(this.db, this.legacy, email);
		const now = this.now();
		const user: User = {
			id: `usr_${crypto.randomUUID().replace(/-/g, '')}`,
			tenant_id: tenantId,
			email,
			name: params.name?.trim() || null,
			metadata: params.metadata || null,
			status: 'active',
			created_at: now,
			updated_at: now,
			last_login_at: null,
			deleted_at: null,
			password_reset_required: false,
		};
		try {
			await this.db
				.prepare(
					`INSERT INTO users (${USER_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?6, NULL, NULL, 0)`
				)
				.bind(user.id, tenantId, email, user.name, user.metadata ? JSON.stringify(user.metadata) : null, now)
				.run();
		} catch (error) {
			// Two sign-ups for one address at once: the unique index lets exactly one in
			if (isUniqueViolation(error)) throw new UserError('email_already_exists', `Email '${email}' is already registered`);
			throw error;
		}
		return user;
	}

	async getUser(tenantId: string, userId: string): Promise<User | null> {
		const user = await this.row(tenantId, userId);
		return user && user.deleted_at === null ? user : null;
	}

	async getUserWithIdentities(tenantId: string, userId: string): Promise<UserWithIdentities | null> {
		const user = await this.getUser(tenantId, userId);
		if (!user) return null;
		return { ...user, identities: await this.getUserIdentities(tenantId, userId) };
	}

	async getUserByEmail(tenantId: string, email: string): Promise<User | null> {
		const normalized = normalizeEmail(email);
		const row = await this.db
			// Old rows can have capitals in the email. idx_users_email_lower finds both; `+` keeps SQLite from
			// reading the whole tenant instead
			.prepare(
				`SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = ?2 AND +tenant_id = ?1 AND deleted_at IS NULL
				 ORDER BY email = ?2 DESC, created_at, id LIMIT 1`
			)
			.bind(tenantId, normalized)
			.first<UserRow>();
		if (row) return rowToUser(row);
		if (!this.legacy) return null;
		const lookup = (await this.legacy.get(LEGACY_USER_KEYS.email(tenantId, normalized))) as { userId?: string } | undefined;
		if (!lookup?.userId) return null;
		const user = await this.getUser(tenantId, lookup.userId);
		// The KV index can point at a user whose email has since changed in D1
		return user && user.email === normalized ? user : null;
	}

	/**
	 * Another address (not only other capitals) ends what let anyone in through the old one: its password
	 * and subject, the invite links sent there, and every sign-in. All of it before or with the change, so
	 * a failure never leaves the account open. The person sets a new password with Forgot password.
	 */
	async updateUser(tenantId: string, userId: string, params: UpdateUserParams): Promise<User> {
		const current = await this.requireLive(tenantId, userId);
		const email = params.email !== undefined ? normalizeEmail(params.email) : null;
		if (email === null || email === normalizeEmail(current.email)) return this.change(tenantId, userId, params, current, email, false);
		// One account at a time for an address: a second one is refused before it loses its password
		const claims = D1AtomicStorage(this.db);
		const key = ['address_claim', tenantId, email];
		let mine: boolean;
		while (!(mine = await claims.add(key, userId, new Date(Date.now() + ADDRESS_CLAIM_MS)))) {
			const holder = await claims.get(key);
			if (holder === userId) break;
			if (holder) throw new UserError('email_already_exists', `Email '${email}' is already registered`);
		}
		try {
			return await this.change(tenantId, userId, params, current, email, true);
		} finally {
			if (mine) await claims.remove(key).catch(() => undefined);
		}
	}

	private async change(tenantId: string, userId: string, params: UpdateUserParams, current: User, email: string | null, moves: boolean): Promise<User> {
		// The unique index compares exactly; an old row can have the same address with capitals
		const taken = moves && (await this.db
			.prepare('SELECT 1 FROM users WHERE lower(email) = ?2 AND +tenant_id = ?1 AND deleted_at IS NULL AND id != ?3 LIMIT 1')
			.bind(tenantId, email, userId)
			.first());
		if (taken) throw new UserError('email_already_exists', `Email '${email}' is already registered`);
		if (moves) await this.forgetForMove(tenantId, userId, current.email, email!);
		const now = this.now();
		const change = this.db
			.prepare(
				`UPDATE users SET
				   email = COALESCE(?3, email),
				   name = CASE WHEN ?4 THEN ?5 ELSE name END,
				   metadata = CASE WHEN ?6 THEN ?7 ELSE metadata END,
				   updated_at = ?8
				 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL AND (?9 IS NULL OR email = ?9)
				 RETURNING ${USER_COLUMNS}`
			)
			.bind(
				tenantId,
				userId,
				email,
				params.name !== undefined ? 1 : 0,
				params.name ?? null,
				params.metadata !== undefined ? 1 : 0,
				params.metadata ? JSON.stringify(params.metadata) : null,
				now,
				// Two changes at once: the second starts again from the first one's address
				moves ? current.email : null
			);
		let row: UserRow | undefined;
		try {
			row = moves
				? (await this.db.batch<UserRow>([change, ...this.moveInvites(tenantId, userId, email!, now), ...this.signOutMoved(tenantId, userId, email!, now)]))[0]!.results[0]
				: ((await change.first<UserRow>()) ?? undefined);
		} catch (error) {
			if (isUniqueViolation(error)) throw new UserError('email_already_exists', `Email '${email}' is already registered`);
			throw error;
		}
		if (!row) {
			if (moves && (await this.requireLive(tenantId, userId)).email !== current.email) return this.updateUser(tenantId, userId, params);
			throw new UserError('user_deleted', 'Cannot update a deleted user');
		}
		if (moves) {
			await this.forgetLate(tenantId, userId, current.email);
			await this.onAddressChanged?.(userId);
		}
		return rowToUser(row);
	}

	/** The old address keeps its records when they are another account's (an old row with the same address in capitals). */
	private async forgetForMove(tenantId: string, userId: string, from: string, to?: string): Promise<void> {
		if (!this.legacy) return;
		const owner = await this.getUserByEmail(tenantId, from);
		const addresses = [...(owner && owner.id !== userId ? [] : [from]), ...(to ? [to] : [])];
		await forgetAddresses(this.db, this.legacy, ...addresses);
	}

	/** A password saved for the old address during the change. The address is changed by now: never an error to the admin. */
	private async forgetLate(tenantId: string, userId: string, from: string): Promise<void> {
		if (!this.legacy) return;
		try {
			const storage = this.legacy as StorageAdapter;
			const held = await Promise.all([...new Set([from, normalizeEmail(from)])].map((email) => Storage.get(storage, ['email', email, 'password'])));
			// Storage tries a delete that fails again (storage/auth-storage.ts)
			if (held.some(Boolean)) await this.forgetForMove(tenantId, userId, from);
		} catch (error) {
			logger.error("A password at an account's earlier address could not be deleted", { userId, error: error instanceof Error ? error.message : String(error) });
			this.onCleanupFailed?.(error);
		}
	}

	/** The account's invites go to its new address, and the links already sent stop working. */
	private moveInvites(tenantId: string, userId: string, email: string, now: number): D1PreparedStatement[] {
		const moved = 'EXISTS (SELECT 1 FROM users WHERE tenant_id = ?1 AND id = ?2 AND email = ?3)';
		return [
			this.db
				.prepare(`UPDATE user_invites SET email = ?3, token_hash = NULL, last_sent_at = NULL, updated_at = ?4 WHERE tenant_id = ?1 AND user_id = ?2 AND ${moved}`)
				.bind(tenantId, userId, email, now),
			this.db.prepare(`DELETE FROM user_invite_superseded_tokens WHERE user_id = ?2 AND ${moved}`).bind(tenantId, userId, email),
		];
	}

	/**
	 * Refresh and every browser sign-in end in the change itself, so nothing that fails after it leaves them
	 * open; onAddressChanged then tells the apps. The entry also says that nobody has signed in with the new
	 * address yet (packages/ui/src/super-admins.ts).
	 */
	private signOutMoved(tenantId: string, userId: string, email: string, now: number): D1PreparedStatement[] {
		const moved = (tenant: string, address: string) => `EXISTS (SELECT 1 FROM users WHERE tenant_id = ${tenant} AND id = ?1 AND email = ${address})`;
		return [
			this.db.prepare(revokeUserSql(moved('?5', '?6'))).bind(userId, revokedBefore(now), 'email_changed', now, tenantId, email),
			this.db.prepare(`DELETE FROM account_sessions WHERE user_id = ?1 AND ${moved('?2', '?3')}`).bind(userId, tenantId, email),
			this.db.prepare(`UPDATE browser_sessions SET active_user_id = NULL WHERE active_user_id = ?1 AND ${moved('?2', '?3')}`).bind(userId, tenantId, email),
		];
	}

	async deleteUser(tenantId: string, userId: string): Promise<void> {
		const existing = await this.requireLive(tenantId, userId);
		const now = this.now();
		await this.update(
			`UPDATE users SET status = 'deleted', deleted_at = ?3, updated_at = ?3
			 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL
			 RETURNING ${USER_COLUMNS}`,
			[tenantId, userId, now]
		);
		await this.adapter.revokeAllUserSessions(tenantId, userId);
		await this.removeLegacy(tenantId, userId, existing.email);
	}

	/** Drops the old KV record and email index, so a stale copy can never be read back. */
	async removeLegacy(tenantId: string, userId: string, email: string): Promise<void> {
		if (!this.legacy) return;
		const lookup = (await this.legacy.get(LEGACY_USER_KEYS.email(tenantId, email))) as { userId?: string } | undefined;
		if (lookup?.userId === userId) await this.legacy.remove(LEGACY_USER_KEYS.email(tenantId, email));
		await this.legacy.remove(LEGACY_USER_KEYS.user(tenantId, userId));
	}

	async listUsers(tenantId: string, params?: ListUsersParams): Promise<ListUsersResponse> {
		return this.adapter.listUsers(tenantId, params || {});
	}

	async suspendUser(tenantId: string, userId: string): Promise<SuspendUserResponse> {
		await this.requireLive(tenantId, userId);
		const user = await this.update(
			`UPDATE users SET status = 'suspended', updated_at = ?3
			 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL AND status = 'active'
			 RETURNING ${USER_COLUMNS}`,
			[tenantId, userId, this.now()]
		);
		if (!user) {
			const current = await this.row(tenantId, userId);
			if (!current || current.deleted_at !== null) throw new UserError('user_deleted', 'Cannot suspend a deleted user');
			return { user: current, revoked_sessions: 0 };
		}
		const { deletedCount } = await this.adapter.revokeAllUserSessions(tenantId, userId);
		return { user, revoked_sessions: deletedCount };
	}

	async unsuspendUser(tenantId: string, userId: string): Promise<User> {
		await this.requireLive(tenantId, userId);
		const user = await this.update(
			`UPDATE users SET status = 'active', updated_at = ?3
			 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL AND status = 'suspended'
			 RETURNING ${USER_COLUMNS}`,
			[tenantId, userId, this.now()]
		);
		if (!user) throw new UserError('user_not_found', 'User is not suspended');
		return user;
	}

	async revokeUserSessions(tenantId: string, userId: string): Promise<RevokeSessionsResponse> {
		await this.requireLive(tenantId, userId);
		const { deletedCount } = await this.adapter.revokeAllUserSessions(tenantId, userId);
		return { revoked_count: deletedCount };
	}

	async getUserIdentities(tenantId: string, userId: string): Promise<UserIdentity[]> {
		return this.adapter.getUserIdentities(tenantId, userId);
	}

	async linkIdentity(tenantId: string, userId: string, identity: NewIdentity): Promise<UserIdentity> {
		await this.requireLive(tenantId, userId);
		const created: UserIdentity = {
			id: `idt_${crypto.randomUUID().replace(/-/g, '')}`,
			user_id: userId,
			tenant_id: tenantId,
			provider: identity.provider,
			provider_user_id: identity.provider_user_id,
			provider_data: identity.provider_data,
			created_at: this.now(),
		};
		try {
			await this.adapter.createIdentity(created);
		} catch (error) {
			// idx_identities_provider: one link per provider account, even under concurrent links
			if (isUniqueViolation(error)) {
				throw new UserError('identity_already_linked', `Identity ${identity.provider}:${identity.provider_user_id} is already linked`);
			}
			throw error;
		}
		return created;
	}

	async unlinkIdentity(tenantId: string, userId: string, identityId: string): Promise<void> {
		const identity = await this.adapter.getIdentity(tenantId, identityId);
		if (!identity || identity.user_id !== userId) {
			throw new UserError('identity_not_found', `Identity '${identityId}' not found`);
		}
		await this.adapter.deleteIdentity(tenantId, identityId);
		await this.legacy?.remove(LEGACY_USER_KEYS.identity(tenantId, identity.provider, identity.provider_user_id));
	}

	/** One statement; the sign-in path has already found (and, if needed, copied) the user. */
	async updateLastLogin(tenantId: string, userId: string): Promise<void> {
		await this.db
			.prepare(`UPDATE users SET last_login_at = ?3 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL`)
			.bind(tenantId, userId, this.now())
			.run();
	}

	async forcePasswordReset(tenantId: string, userId: string): Promise<User> {
		await this.requireLive(tenantId, userId);
		const user = await this.update(
			`UPDATE users SET password_reset_required = 1, updated_at = ?3
			 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL
			 RETURNING ${USER_COLUMNS}`,
			[tenantId, userId, this.now()]
		);
		if (!user) throw new UserError('user_deleted', 'Cannot force password reset for a deleted user');
		return user;
	}

	async clearPasswordResetRequired(tenantId: string, userId: string): Promise<User> {
		await this.requireLive(tenantId, userId);
		const user = await this.update(
			`UPDATE users SET password_reset_required = 0, updated_at = ?3
			 WHERE tenant_id = ?1 AND id = ?2 AND deleted_at IS NULL
			 RETURNING ${USER_COLUMNS}`,
			[tenantId, userId, this.now()]
		);
		if (!user) throw new UserError('user_not_found', `User '${userId}' not found`);
		return user;
	}
}
