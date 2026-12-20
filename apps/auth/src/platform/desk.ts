/**
 * Platform admins: the role that may open every tenant (wiki AUN-TENANTS 3.4).
 *
 * The role lives in the default tenant only. A platform admin never signs in to another tenant with
 * their own account: they open it from a live sign-in on the default host, and get that tenant's own
 * staff account (`pa_<their user id>`), session and tokens. So no token, cookie or account is ever
 * valid in two tenants, and the tenant's apps and admin need no special case.
 *
 * The desk is the only way another tenant's request reaches the default tenant's database, and it
 * can ask two things: is this person a platform admin now, and what does this ticket say.
 */
import { currentTenant, DEFAULT_TENANT_ID, findTenant, tenantEnv, type Tenant } from '../../../../packages/tenancy/src/index.ts';
import { D1AtomicStorage } from '../storage/d1-atomic';
import { sha256Hex } from '../passkeys/store';

export const PLATFORM_ADMIN_ROLE_ID = 'role_platform_admin';
/** The role's name, normalised (passkey-policy.ts normaliseRole). */
export const PLATFORM_ADMIN_ROLE = 'platform_admin';

/** A platform admin's account in another tenant. */
const PREFIX = 'pa_';
const TICKET_MS = 60_000;

export const platformAccountId = (userId: string): string => PREFIX + userId;
export const isPlatformAccountId = (userId: string): boolean => userId.startsWith(PREFIX);
/** No address receives mail there (RFC 2606), so nobody can reset a password into the account. */
export const platformAccountEmail = (userId: string): string => `${userId.toLowerCase()}@platform-admin.invalid`;

export interface PlatformTicket {
	tenant: string;
	userId: string;
	/** Shown in the tenant's admin */
	name: string;
	/** SHA-256 of the value in the browser that asked */
	nonceHash: string;
	/** How they signed in on the default host: the tenant's passkey rule reads it */
	amr: string[];
}

export class PlatformDesk {
	private readonly db: D1Database;

	constructor(private readonly env: Env) {
		this.db = env.AUTH_DB;
	}

	/** The issuer origin of a tenant, or null when it is not set up. */
	issuerOf(tenant: Tenant): string | null {
		try {
			return tenantEnv(this.env, tenant).OPENAUTH_ISSUER?.replace(/\/+$/, '') || null;
		} catch {
			return null;
		}
	}

	defaultIssuer(): string {
		return (this.env.OPENAUTH_ISSUER ?? '').replace(/\/+$/, '');
	}

	/** A live grant on a live account. A database failure throws: it is never read as yes or no. */
	async isPlatformAdmin(userId: string): Promise<boolean> {
		const row = await this.db
			.prepare(
				`SELECT 1 AS ok FROM rbac_user_roles ur JOIN users u ON u.id = ur.user_id
				 WHERE ur.user_id = ?1 AND ur.role_id = ?2 AND ur.tenant_id = ?3 AND u.tenant_id = ?3
				   AND (ur.expires_at IS NULL OR ur.expires_at > ?4) AND u.status = 'active' AND u.deleted_at IS NULL`
			)
			.bind(userId, PLATFORM_ADMIN_ROLE_ID, DEFAULT_TENANT_ID, Date.now())
			.first<{ ok: number }>();
		return row !== null;
	}

	/**
	 * Whether a tenant account may sign in or refresh now: a platform admin's while they are one, the
	 * tenant's own people unless the tenant is paused (paused.ts).
	 */
	async accountAllowed(accountId: string): Promise<boolean> {
		if (isPlatformAccountId(accountId)) return this.isPlatformAdmin(accountId.slice(PREFIX.length));
		return currentTenant().status !== 'paused';
	}

	async mintTicket(ticket: PlatformTicket): Promise<string> {
		if (!findTenant(ticket.tenant) || ticket.tenant === DEFAULT_TENANT_ID) throw new Error('No such tenant to open');
		const secret = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '');
		await D1AtomicStorage(this.db).set(['platform:ticket', await sha256Hex(secret)], ticket as never, new Date(Date.now() + TICKET_MS));
		return secret;
	}

	/** Spends a ticket: it works once. */
	async takeTicket(secret: string): Promise<PlatformTicket | null> {
		if (!/^[0-9a-f]{64}$/.test(secret)) return null;
		return ((await D1AtomicStorage(this.db).take(['platform:ticket', await sha256Hex(secret)])) as PlatformTicket | undefined) ?? null;
	}
}
