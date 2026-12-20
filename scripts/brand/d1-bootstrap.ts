/**
 * Clean D1 bootstrap SQL for a white-label Auth deployment (non-Al-Ummah-Now).
 *
 * Existing migrations under `apps/auth/migrations/` seed Al Ummah Now's OAuth clients and
 * roles, and are append-only (scripts/release/migration-guard.ts). A fresh deployment of
 * another brand bootstraps from the pure DDL snapshot (`apps/auth/schema.snapshot.sql`),
 * records the already-subsumed migration filenames in `d1_migrations` and
 * `_openauth_migrations` so future schema migrations apply cleanly via `wrangler d1
 * migrations apply`, and seeds only the brand's own tenant, system user, core roles and
 * first-party clients.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, urlHostname, type Brand, type BrandEnv } from '../../packages/ui/src/brand/index.ts';
import { DEFAULT_TENANT_ID } from '../../packages/tenancy/src/registry.ts';
import { migrationChecksum, sqlString } from '../release/d1-migrate.ts';

export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export interface SeedClient {
	id: string;
	name: string;
	grantTypes: readonly string[];
	scopes: readonly string[];
	redirectUris: readonly string[];
	metadata?: Record<string, unknown>;
}

export interface SeedRole {
	id: string;
	name: string;
	description: string;
	isSystemRole?: boolean;
}

export interface BootstrapOptions {
	brand: Brand;
	env: BrandEnv;
	/** Optional extra OAuth clients to seed alongside Auth Profile and Auth Admin. */
	extraClients?: readonly SeedClient[];
	/** Optional extra RBAC roles to seed alongside Super Admin, Admin and Member. */
	extraRoles?: readonly SeedRole[];
	/** Include localhost callback URLs on Profile and Admin (true for QA/stage, default false for production). */
	includeLocalRedirects?: boolean;
	/**
	 * The tenant this database is for (packages/tenancy). Default: `default`, a deployment of one brand.
	 * A second tenant of one deployment has its own database, seeded with its own ID.
	 */
	tenantId?: string;
	/** Repository root (defaults to this checkout). */
	root?: string;
}

export const CORE_ROLES: readonly SeedRole[] = [
	{ id: 'role_super_admin', name: 'Super Admin', description: 'Full system access with all permissions', isSystemRole: true },
	{ id: 'role_admin', name: 'Admin', description: 'Administrative access', isSystemRole: false },
	{ id: 'role_member', name: 'Member', description: 'Basic member access', isSystemRole: false },
];

/** Opens every tenant of the deployment (apps/auth/src/platform): the default tenant only. */
export const PLATFORM_ADMIN_ROLE: SeedRole = { id: 'role_platform_admin', name: 'Platform Admin', description: 'Can open every brand on the platform', isSystemRole: true };

/** Default OAuth clients every brand needs: Auth Profile and Auth Admin for the chosen environment. */
export function defaultBrandClients(brand: Brand, env: BrandEnv, includeLocalRedirects = env !== 'production'): SeedClient[] {
	const profileUrl = brand.hosts.auth.profile[env];
	const adminUrl = brand.hosts.auth.admin[env];
	if (!profileUrl) throw new Error(`Brand "${brand.id}" has no hosts.auth.profile.${env}`);
	if (!adminUrl) throw new Error(`Brand "${brand.id}" has no hosts.auth.admin.${env}`);

	const profileRedirects = includeLocalRedirects
		? ['http://localhost:3302/callback', `${profileUrl.replace(/\/+$/, '')}/callback`]
		: [`${profileUrl.replace(/\/+$/, '')}/callback`];
	const adminRedirects = includeLocalRedirects
		? ['http://localhost:3303/auth/callback', 'http://localhost:5175/auth/callback', `${adminUrl.replace(/\/+$/, '')}/auth/callback`]
		: [`${adminUrl.replace(/\/+$/, '')}/auth/callback`];

	return [
		{
			id: brand.clients.profile,
			name: 'Auth Profile',
			grantTypes: ['authorization_code', 'refresh_token'],
			scopes: ['openid', 'profile', 'email'],
			redirectUris: profileRedirects,
			metadata: {},
		},
		{
			id: brand.clients.admin,
			name: 'Auth Admin',
			grantTypes: ['authorization_code', 'refresh_token', 'client_credentials'],
			scopes: ['openid', 'profile', 'email', 'admin', 'admin:users', 'admin:roles', 'admin:clients'],
			redirectUris: adminRedirects,
			metadata: {},
		},
	];
}

function listSqlFiles(dir: string, pattern: RegExp): string[] {
	return readdirSync(dir)
		.filter((f) => pattern.test(f))
		.sort();
}

/**
 * Generates deterministic SQL to initialize a fresh D1 database for `options.brand` and `options.env`:
 *   1. Pure DDL schema from `apps/auth/schema.snapshot.sql`
 *   2. Brand tenant, system user, core + extra roles, core + extra OAuth clients, audit backfill cursor
 *   3. Migration ledger rows (`_openauth_migrations` and `d1_migrations`) so future schema migrations apply cleanly
 */
export function buildBrandBootstrapSql(options: BootstrapOptions): string {
	const { brand, env, extraClients = [], extraRoles = [], root = ROOT, tenantId = DEFAULT_TENANT_ID } = options;
	if (!/^[a-z][a-z0-9-]{1,30}$/.test(tenantId)) throw new Error(`"${tenantId}" is not a tenant ID`);
	const includeLocalRedirects = options.includeLocalRedirects ?? env !== 'production';
	const issuerUrl = brand.hosts.auth.issuer[env];
	const issuerHost = urlHostname(issuerUrl);
	if (!issuerHost) throw new Error(`Brand "${brand.id}" has no valid hosts.auth.issuer.${env}`);

	const schemaSql = readFileSync(join(root, 'apps/auth/schema.snapshot.sql'), 'utf8').trim();
	const openauthDir = join(root, 'apps/auth/node_modules/@al-ummah-now/openauth/src/migrations');
	const appMigrationsDir = join(root, 'apps/auth/migrations');
	const openauthFiles = listSqlFiles(openauthDir, /^\d{3}_.*\.sql$/);
	const appFiles = listSqlFiles(appMigrationsDir, /\.sql$/);

	const clients = [...defaultBrandClients(brand, env, includeLocalRedirects), ...extraClients];
	const roles = [...CORE_ROLES, ...(tenantId === DEFAULT_TENANT_ID ? [PLATFORM_ADMIN_ROLE] : []), ...extraRoles];

	const lines: string[] = [
		`-- White-label Auth D1 bootstrap for brand "${brand.id}" (${env})`,
		`-- Generated from apps/auth/schema.snapshot.sql with no Al Ummah Now seed data.`,
		'',
		schemaSql,
		'',
		'-- The tenant of this brand',
		`INSERT OR IGNORE INTO tenants (id, domain, name, status, branding, settings, created_at, updated_at)`,
		`VALUES (${sqlString(tenantId)}, ${sqlString(issuerHost)}, ${sqlString(brand.name.en)}, 'active', '{}', '{}', unixepoch() * 1000, unixepoch() * 1000);`,
		'',
		'-- System user: labels automatic actions (cannot sign in or hold roles)',
		`INSERT OR IGNORE INTO users (id, tenant_id, email, name, metadata, status, created_at, updated_at)`,
		`VALUES ('user_system', ${sqlString(tenantId)}, 'system@openauth.local', 'System', '{"type":"system","description":"Labels automatic actions; cannot sign in or hold roles"}', 'active', unixepoch() * 1000, unixepoch() * 1000);`,
		'',
		'-- RBAC roles',
	];

	for (const role of roles) {
		lines.push(
			`INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, description, is_system_role, created_at, updated_at)`,
			`VALUES (${sqlString(role.id)}, ${sqlString(role.name)}, ${sqlString(tenantId)}, ${sqlString(role.description)}, ${role.isSystemRole ? 1 : 0}, unixepoch() * 1000, unixepoch() * 1000);`
		);
	}

	lines.push('', '-- Brand OAuth clients');
	for (const client of clients) {
		lines.push(
			`INSERT OR IGNORE INTO oauth_clients (id, tenant_id, name, client_secret_hash, grant_types, scopes, redirect_uris, metadata, enabled, created_at, updated_at)`,
			`VALUES (${sqlString(client.id)}, ${sqlString(tenantId)}, ${sqlString(client.name)}, NULL, ${sqlString(JSON.stringify(client.grantTypes))}, ${sqlString(JSON.stringify(client.scopes))}, ${sqlString(JSON.stringify(client.redirectUris))}, ${sqlString(JSON.stringify(client.metadata ?? {}))}, 1, unixepoch() * 1000, unixepoch() * 1000);`
		);
	}

	lines.push(
		'',
		'-- Audit daily/hourly counts cursor (fresh database starts with backfill done)',
		`INSERT OR IGNORE INTO auth_settings (key, value, updated_at, updated_by)`,
		`VALUES ('audit_daily_counts_backfill', '{"cutoff_rowid":0,"cutoff_ts":"","cursor_ts":"","cursor_rowid":0,"done":1}', unixepoch() * 1000, 'brand-bootstrap');`,
		'',
		'-- Migration ledger: mark subsumed schema/seed migrations so future schema migrations apply cleanly',
		`CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);`
	);

	for (const file of openauthFiles) {
		const checksum = migrationChecksum(readFileSync(join(openauthDir, file), 'utf8'));
		lines.push(
			`INSERT OR IGNORE INTO _openauth_migrations (name, applied_at, checksum) VALUES (${sqlString(file)}, unixepoch() * 1000, ${sqlString(checksum)});`
		);
	}

	for (const file of appFiles) {
		lines.push(`INSERT OR IGNORE INTO d1_migrations (name) VALUES (${sqlString(file)});`);
	}

	return `${lines.join('\n')}\n`;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
	const envArg = process.argv[process.argv.indexOf('--env') + 1];
	if (envArg !== 'production' && envArg !== 'stage' && envArg !== 'qa') {
		process.stderr.write('usage: d1-bootstrap.ts --env production|stage|qa [--tenant id] [--brand path/to/brand.json] [--out path/to/bootstrap.sql]\n');
		process.exit(2);
	}
	const brandIdx = process.argv.indexOf('--brand');
	const brand: Brand = brandIdx !== -1 && process.argv[brandIdx + 1] ? (JSON.parse(readFileSync(process.argv[brandIdx + 1], 'utf8')) as Brand) : BRAND;
	const tenantIdx = process.argv.indexOf('--tenant');
	const tenantId = tenantIdx !== -1 ? process.argv[tenantIdx + 1] : undefined;
	const sql = buildBrandBootstrapSql({ brand, env: envArg, tenantId });
	const outIdx = process.argv.indexOf('--out');
	if (outIdx !== -1 && process.argv[outIdx + 1]) {
		writeFileSync(process.argv[outIdx + 1], sql);
		process.stdout.write(`Wrote ${process.argv[outIdx + 1]} (${sql.length} bytes)\n`);
	} else {
		process.stdout.write(sql);
	}
}
