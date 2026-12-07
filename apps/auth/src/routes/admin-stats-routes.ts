/**
 * @fileoverview Admin Dashboard Statistics Routes
 *
 * Provides aggregated statistics for the admin dashboard:
 * - User counts (total, admins, regular users)
 * - Role statistics (total, system roles, custom roles)
 * - User distribution by role
 *
 * SECURITY: All operations require admin role
 * PERFORMANCE: Uses optimized COUNT queries with proper indexes
 */

import { Hono } from 'hono';
import { requireAdmin, requirePermission } from '../middleware/admin-auth';
import { rateLimit } from '../middleware/rate-limit';

import { countLiveUsers, countRoles } from '../services/admin-counts';

type DashboardStats = {
	users: { total: number; admins: number; regular: number };
	roles: { total: number; systemRoles: number; customRoles: number };
	usersByRole: Array<{ roleId: string; roleName: string; userCount: number }>;
};

// Define Hono app with admin variables
type AdminVariables = {
	browserSession: unknown;
	activeAccount: unknown;
	tenantId: string;
	adminUser: { userId: string; email: string; roles: string[] } | null;
};

const adminStatsRoutes = new Hono<{ Bindings: Env; Variables: AdminVariables }>().basePath('/admin');

/**
 * Rate Limiting Configuration for Admin Stats Endpoints
 *
 * Stats endpoints are read-heavy and should allow frequent access
 */
const adminRateLimit = {
	stats: rateLimit({ keyPrefix: 'admin:stats:view' }),
};

// Apply admin role check to all routes
adminStatsRoutes.use('*', requireAdmin());

/**
 * GET /admin/stats
 * Get comprehensive dashboard statistics
 *
 * Returns:
 * - users: { total, admins, regular }
 * - roles: { total, systemRoles, customRoles }
 * - usersByRole: Array of { roleId, roleName, userCount }
 *
 * Response Example:
 * {
 *   "users": {
 *     "total": 150,
 *     "admins": 5,
 *     "regular": 145
 *   },
 *   "roles": {
 *     "total": 8,
 *     "systemRoles": 3,
 *     "customRoles": 5
 *   },
 *   "usersByRole": [
 *     { "roleId": "role_member", "roleName": "Member", "userCount": 145 },
 *     { "roleId": "role_admin", "roleName": "Admin", "userCount": 5 }
 *   ]
 * }
 */
adminStatsRoutes.get(
	'/stats',
	adminRateLimit.stats,
	requirePermission('analytics:read'),
	async (c) => {
		const tenantId = c.get('tenantId');

		try {
			const db = c.env.AUTH_DB;
			// services/admin-counts.ts: admins exact; totals and users per role from a snapshot shared by every isolate
			const [totalUsers, roleCounts, rolesResult] = await Promise.all([
				countLiveUsers(db, tenantId),
				countRoles(db, tenantId),
				db.prepare(`SELECT id, name, is_system_role FROM rbac_roles WHERE tenant_id = ?`)
					.bind(tenantId)
					.all<{ id: string; name: string; is_system_role: number }>(),
			]);

			const roles = rolesResult.results ?? [];
			const held = new Map(roleCounts.roles.map((r) => [r.id, r.user_count]));
			const adminCount = roleCounts.admin_users;
			const systemRoles = roles.filter((r) => r.is_system_role === 1).length;

			// Every role of the tenant, held or not, most-held first
			const usersByRole = roles
				.map((r) => ({ roleId: r.id, roleName: r.name, userCount: held.get(r.id) ?? 0 }))
				.sort((x, y) => y.userCount - x.userCount || (x.roleName < y.roleName ? -1 : x.roleName > y.roleName ? 1 : 0));

			const stats: DashboardStats = {
				users: {
					total: totalUsers,
					admins: adminCount,
					// Regular users: everyone who is not an admin
					regular: Math.max(0, totalUsers - adminCount),
				},
				roles: {
					total: roles.length,
					systemRoles,
					customRoles: roles.length - systemRoles,
				},
				usersByRole,
			};
			return c.json(stats);
		} catch (error) {
			console.error('Error fetching admin stats:', error);
			return c.json(
				{
					error: 'Internal server error',
					code: 'STATS_FETCH_ERROR',
				},
				500
			);
		}
	}
);

export default adminStatsRoutes;
