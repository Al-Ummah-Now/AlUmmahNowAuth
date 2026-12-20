/**
 * The rule for changing roles and the accounts that hold them (packages/ui/src/role-rank.ts), checked
 * once for every admin route before it runs (router.ts enforceAdmin):
 * - a role is given or taken only by someone above it, or by a Super Admin;
 * - deleting, restoring, suspending or unsuspending an account gives or takes all its roles;
 * - any other change to an account needs a role at least as high as the account's;
 * - Admin and Super Admin keep their names, and one lasting Super Admin always stays;
 * - Platform Admin (platform/desk.ts) is given and taken on the default tenant only, and its holders'
 *   accounts are changed by platform admins only. Their staff accounts in other tenants (`pa_…`) follow
 *   the role and are changed by nobody; the role itself can't be changed, copied or deleted;
 * - the old tenant list (/admin/tenants) is read-only.
 * Roles are read in the request's tenant.
 */
import { highestRank, mayChange, mayGive, roleRank, type RoleLike, type RoleRank } from '../../../../packages/ui/src/role-rank.ts';
import { currentTenantId, DEFAULT_TENANT_ID } from '../../../../packages/tenancy/src/index.ts';
import { logger } from '../logger';
import { isPlatformAccountId } from '../platform/desk';
import { SYSTEM_USER_IDS_SQL } from './system-accounts';

/** The account's roles in force, from D1. */
export async function rolesOf(db: D1Database, userId: string): Promise<RoleLike[]> {
	const { results } = await db
		.prepare(
			`SELECT ur.role_id AS id, r.name AS name FROM rbac_user_roles ur LEFT JOIN rbac_roles r ON r.id = ur.role_id
			 WHERE ur.user_id = ? AND ur.tenant_id = ? AND (ur.expires_at IS NULL OR ur.expires_at > ?)`
		)
		.bind(userId, currentTenantId(), Date.now())
		.all<{ id: string; name: string | null }>();
	return results ?? [];
}

const sqlText = (value: string): string => `'${value.replace(/'/g, "''")}'`;

const rankOfUser = async (db: D1Database, userId: string): Promise<RoleRank> => highestRank(await rolesOf(db, userId));

/** True while someone other than the account in `userSql` is a Super Admin for good, on a live account. */
export const anotherSuperAdminSql = (userSql: string): string => `EXISTS (
	SELECT 1 FROM rbac_user_roles o JOIN rbac_roles r ON r.id = o.role_id JOIN users u ON u.id = o.user_id
	WHERE (r.id = 'role_super_admin' OR lower(replace(replace(trim(r.name), ' ', '_'), '-', '_')) = 'super_admin')
	  AND o.user_id <> ${userSql} AND o.tenant_id = ${sqlText(currentTenantId())} AND o.expires_at IS NULL
	  AND u.status = 'active' AND u.deleted_at IS NULL AND u.id NOT IN (${SYSTEM_USER_IDS_SQL}))`;

/** Whether the account is the only Super Admin left. */
export async function isLastSuperAdmin(db: D1Database, userId: string): Promise<boolean> {
	if (!(await rolesOf(db, userId)).some((role) => roleRank(role) === 2)) return false;
	const row = await db.prepare(`SELECT ${anotherSuperAdminSql('?1')} AS another`).bind(userId).first<{ another: number }>();
	return !row?.another;
}

export const LAST_SUPER_ADMIN = { error: 'last_super_admin', message: 'This is the last Super Admin. Make someone else a Super Admin first' } as const;

type Refusal = { status: 400 | 403 | 409; error: string; message: string };
const roleNotAllowed: Refusal = { status: 403, error: 'role_not_allowed', message: 'Only a Super Admin can do this' };
const platformOnly: Refusal = { status: 403, error: 'platform_admin_only', message: 'Only a platform admin can do this' };
const staffAccount: Refusal = { status: 403, error: 'platform_admin_only', message: "A platform admin's account is managed on the main site" };
const platformRole: Refusal = { status: 403, error: 'platform_admin_only', message: "The platform admin role can't be changed here" };
const readOnly: Refusal = { status: 403, error: 'read_only', message: 'Brands are set up in code, not here' };
const lastSuperAdmin: Refusal = { status: 409, ...LAST_SUPER_ADMIN };

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
	try {
		const body = await request.clone().json();
		return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** What a request changes: a role, or an account (all of its roles, or anything else about it). */
type Change =
	| { kind: 'role'; role: RoleLike; target?: string }
	| { kind: 'rename'; role: RoleLike; name: string }
	| { kind: 'account'; userId: string; change: 'roles' | 'other'; ends: boolean }
	| { kind: 'read-only' };

async function changesOf(request: Request, db: D1Database): Promise<Change[]> {
	const method = request.method.toUpperCase();
	if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return [];
	const s = new URL(request.url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
	if (s[0] !== 'admin') return [];
	const body = await jsonBody(request);
	const roleById = async (id: string): Promise<RoleLike> => (await db.prepare('SELECT id, name FROM rbac_roles WHERE id = ?').bind(id).first<RoleLike>()) ?? { id };
	const account = (userId: unknown, change: 'roles' | 'other', ends = false): Change[] => {
		const id = text(userId);
		return id ? [{ kind: 'account', userId: id, change, ends }] : [];
	};

	switch (s[1]) {
		case 'users': {
			if (!s[2]) return [];
			if (s[2] === 'tokens') return account(body.user_id, 'other');
			if (s[3] === 'roles') {
				const roles = s[4] ? [s[4]] : [text(body.roleId), text(body.role_id)].filter((id): id is string => !!id);
				return Promise.all(roles.map(async (id) => ({ kind: 'role' as const, role: await roleById(id), target: s[2] })));
			}
			if (method === 'DELETE' && !s[3]) return account(s[2], 'roles', true);
			if (s[3] === 'suspend') return account(s[2], 'roles', true);
			if (s[3] === 'unsuspend') return account(s[2], 'roles');
			return account(s[2], 'other');
		}
		case 'roles': {
			const name = text(body.name);
			if (!s[2]) return name ? [{ kind: 'role', role: { name } }] : [];
			const role = await roleById(s[2]);
			const changes: Change[] = [{ kind: 'role', role }];
			if (!s[3] && method === 'DELETE') changes.push({ kind: 'rename', role, name: '' });
			else if (!s[3] && name) changes.push({ kind: 'rename', role, name });
			return changes;
		}
		case 'deletions':
			if (s[2] === 'user') return account(s[3], 'roles');
			return s[2] === 'role' && s[3] ? [{ kind: 'role', role: await roleById(s[3]) }] : [];
		case 'sessions': {
			const session = text(body.sessionId);
			const owner = session ? await db.prepare('SELECT user_id FROM account_sessions WHERE id = ?').bind(session).first<{ user_id: string }>() : null;
			// A browser session can hold several accounts
			const browser = session
				? ((await db.prepare('SELECT user_id FROM account_sessions WHERE browser_session_id = ?').bind(session).all<{ user_id: string }>()).results ?? [])
				: [];
			return [body.userId, owner?.user_id, ...browser.map((b) => b.user_id)].flatMap((id) => account(id, 'other'));
		}
		case 'invites': {
			const invite = s[2] ? await db.prepare('SELECT user_id FROM user_invites WHERE id = ?').bind(s[2]).first<{ user_id: string }>() : null;
			return account(invite?.user_id, 'roles');
		}
		case 'moderation-requests': {
			if (s[3] !== 'approve' && s[3] !== 'execute') return [];
			const row = await db.prepare('SELECT subject_user_id, action FROM moderation_requests WHERE id = ?').bind(s[2]).first<{ subject_user_id: string; action: string }>();
			const ends = row?.action === 'suspend_account' || row?.action === 'delete_account';
			return account(row?.subject_user_id, ends ? 'roles' : 'other', ends);
		}
		case 'tenants':
			return [{ kind: 'read-only' }];
		default:
			return [];
	}
}

async function refusalOf(db: D1Database, actor: RoleRank, change: Change): Promise<Refusal | null> {
	switch (change.kind) {
		case 'role': {
			const rank = roleRank(change.role);
			if (rank === 3 && (!change.target || currentTenantId() !== DEFAULT_TENANT_ID)) return platformRole;
			if (change.target && isPlatformAccountId(change.target)) return staffAccount;
			if (!mayGive(actor, rank)) return rank === 3 ? platformOnly : roleNotAllowed;
			if (!change.target) return null;
			// Any role of a platform admin's account, as for the account itself
			if (actor < 3 && (await rankOfUser(db, change.target)) === 3) return platformOnly;
			return rank === 2 && (await isLastSuperAdmin(db, change.target)) ? lastSuperAdmin : null;
		}
		case 'rename':
			if (roleRank(change.role) === 3 || roleRank({ name: change.name }) === 3) return platformRole;
			return roleRank(change.role) > 0 && change.name !== change.role.name
				? { status: 403, error: 'role_fixed', message: "Admin and Super Admin can't be renamed or deleted" }
				: mayGive(actor, roleRank({ name: change.name })) ? null : roleNotAllowed;
		case 'account': {
			if (isPlatformAccountId(change.userId)) return staffAccount;
			const rank = await rankOfUser(db, change.userId);
			if (!(change.change === 'roles' ? mayGive(actor, rank) : mayChange(actor, rank))) return rank === 3 ? platformOnly : roleNotAllowed;
			return change.ends && (await isLastSuperAdmin(db, change.userId)) ? lastSuperAdmin : null;
		}
		case 'read-only':
			return readOnly;
	}
}

/** The answer to an admin request the actor may not make, or null when they may. */
export async function refuseRoleChange(request: Request, db: D1Database, actorId: string): Promise<Response | null> {
	let changes: Change[];
	try {
		changes = await changesOf(request, db);
	} catch (error) {
		if (error instanceof URIError) return Response.json({ error: 'invalid_request', message: 'Invalid path' }, { status: 400 });
		throw error;
	}
	if (!changes.length) return null;
	const actor = await rankOfUser(db, actorId);
	for (const change of changes) {
		const refusal = await refusalOf(db, actor, change);
		if (!refusal) continue;
		logger.warn('[roles] Change refused', { actorId, kind: change.kind, error: refusal.error });
		return Response.json({ error: refusal.error, error_description: refusal.message, message: refusal.message }, { status: refusal.status });
	}
	return null;
}
