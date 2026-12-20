/**
 * Who may give and take which role, for Auth and the accounts admin alike:
 * - Platform Admin (the default tenant only, apps/auth/src/platform): every role;
 * - Super Admin: every role except Platform Admin;
 * - Admin: every role except Admin and Super Admin;
 * - anyone else: none.
 * An account is changed by someone whose own role is at least as high.
 */
import { normaliseRole } from './passkey-policy.ts';

export type RoleRank = 0 | 1 | 2 | 3;
const RANKS: Readonly<Record<string, RoleRank>> = { platform_admin: 3, super_admin: 2, admin: 1 };

export interface RoleLike {
	id?: string | null;
	name?: string | null;
}

/** By name and by ID (`role_super_admin`), whichever is higher. */
export function roleRank(role: RoleLike): RoleRank {
	const byName = RANKS[normaliseRole(role.name ?? '')] ?? 0;
	const byId = RANKS[normaliseRole(role.id ?? '').replace(/^role_/, '').replace(/_default$/, '')] ?? 0;
	return Math.max(byName, byId) as RoleRank;
}

export const highestRank = (roles: readonly RoleLike[]): RoleRank => roles.reduce<RoleRank>((top, role) => Math.max(top, roleRank(role)) as RoleRank, 0);

export const rankOfNames = (names: readonly string[] | null | undefined): RoleRank => highestRank((names ?? []).map((name) => ({ name })));

/** May someone of rank `actor` give or take a role of rank `role`? */
export const mayGive = (actor: RoleRank, role: RoleRank): boolean => actor === 3 || (actor === 2 && role < 3) || (actor === 1 && role === 0);

/** May someone of rank `actor` change an account of rank `target` (its email, sign-in, sessions)? */
export const mayChange = (actor: RoleRank, target: RoleRank): boolean => actor > 0 && actor >= target;
