/**
 * The platform admin role in the admin user and RBAC APIs (mounted on both, after requireAdmin).
 *
 * An ordinary admin runs one tenant, so they may not make or unmake someone who can open them all:
 * - the role is given and taken away only in the default tenant, and only by a platform admin;
 * - no tenant can have another role of that name, and the role itself can't be changed or deleted;
 * - a platform admin's own account is changed only by a platform admin, and their staff accounts in
 *   other tenants by nobody (they follow the role, desk.ts).
 *
 * The first platform admin is set in the database by the operator (docs/WHITE_LABEL.md).
 */
import type { Context, MiddlewareHandler } from 'hono';
import { currentTenantId, DEFAULT_TENANT_ID } from '../../../../packages/tenancy/src/index.ts';
import { logger } from '../logger';
import { normaliseRole } from '../passkeys/policy';
import { isPlatformAccountId, PLATFORM_ADMIN_ROLE, PLATFORM_ADMIN_ROLE_ID, type PlatformDesk } from './desk';

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
	try {
		const body = await c.req.json();
		return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function platformRoleGuard(desk: Pick<PlatformDesk, 'isPlatformAdmin'>): MiddlewareHandler {
	return async (c, next) => {
		if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return await next();
		const actor = (c.get('adminUser') as { userId?: string } | null | undefined)?.userId;
		const refuse = (message: string) => {
			logger.warn('[platform] Refused a change', { actor, method: c.req.method, message });
			return c.json({ error: 'platform_admin_only', message }, 403);
		};
		const segments = new URL(c.req.url).pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
		const body = await jsonBody(c);
		const onDefault = currentTenantId() === DEFAULT_TENANT_ID;

		// The account a path names: /<user>/… or /users/<user>/… (never a role or client path)
		const userId = segments[0] === 'users' ? segments[1] : segments[0] === 'roles' || segments[0] === 'clients' ? undefined : segments[0];
		const namesUser = !!userId;
		const granting = namesUser && segments[segments.length - 1] === 'roles';
		const roleOfPath = segments[0] === 'roles' ? segments[1] : segments[segments.length - 2] === 'roles' ? segments[segments.length - 1] : undefined;
		const roleId = granting ? (body.roleId ?? body.role_id) : roleOfPath;

		// The role itself, and any other role that would read the same in a token
		if (!namesUser && roleId === PLATFORM_ADMIN_ROLE_ID) return refuse("The platform admin role can't be changed");
		if (!granting && typeof body.name === 'string' && segments[0] === 'roles' && normaliseRole(body.name) === PLATFORM_ADMIN_ROLE) return refuse('This role name is reserved');

		if (namesUser && isPlatformAccountId(userId)) return refuse("A platform admin's account is managed on the main site");
		if (roleId === PLATFORM_ADMIN_ROLE_ID && !onDefault) return refuse('This role exists on the main site only');
		const protectedChange = roleId === PLATFORM_ADMIN_ROLE_ID || (onDefault && namesUser && (await desk.isPlatformAdmin(userId)));
		if (protectedChange && !(actor && (await desk.isPlatformAdmin(actor)))) return refuse('Only a platform admin can do this');
		await next();
	};
}
