// Test setup file - runs before all tests
import { env } from "cloudflare:test";
import { beforeEach } from "vitest";
import passwordAttemptsSql from "../migrations/0020_password_attempts.sql?raw";
import atomicMigration from "../migrations/0021_openauth_atomic.sql?raw";
import themesMigration from "../migrations/0024_auth_themes.sql?raw";
import appSessionsSql from "../migrations/0025_app_sessions.sql?raw";
import userRevocationsSql from "../migrations/0026_user_revocations.sql?raw";
import scopedRevocationsSql from "../migrations/0042_scoped_revocations.sql?raw";
import adminDeletionsSql from "../migrations/0027_admin_deletions.sql?raw";
import userInvitesSql from "../migrations/0030_user_invites.sql?raw";
import supersededTokensSql from "../migrations/0043_invite_superseded_tokens.sql?raw";
import signinIndexesSql from "../migrations/0031_signin_scan_indexes.sql?raw";
import appSessionsUserIndexSql from "../migrations/0032_app_sessions_user_index.sql?raw";
import webauthnSql from "../migrations/0038_webauthn_credentials.sql?raw";
import systemAccountsSql from "../migrations/0041_system_accounts.sql?raw";
import accountEventsSql from "../migrations/0048_account_events.sql?raw";
import birthDatesSql from "../migrations/0049_user_birth_dates.sql?raw";
import accountEventClientIndexSql from "../migrations/0050_account_event_client_index.sql?raw";
import auditCountsSql from "../migrations/0052_audit_daily_counts_and_user_index.sql?raw";
import tokenAuditIndexesSql from "../migrations/0053_token_audit_keyset_indexes.sql?raw";
import adminRoleUserCountsSql from "../migrations/0062_admin_role_user_counts.sql?raw";

/** Statements of a migration file (comments stripped; a CREATE TRIGGER ... END stays one statement). */
export function sqlStatements(sql: string): string[] {
  const parts = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let stmt = parts[i];
    if (/^CREATE\s+TRIGGER\b/i.test(stmt)) {
      while (!/^END$/i.test(parts[i]) && i + 1 < parts.length) stmt += "; " + parts[++i];
      stmt = stmt.replace(/;\s*END$/i, "; END");
    }
    out.push(stmt);
  }
  return out;
}


// Create the database schema for testing
export async function setupDatabase() {
  // Disable foreign keys temporarily for clean schema rebuild
  await env.AUTH_DB.prepare(`PRAGMA foreign_keys = OFF`).run();

  // Drop any existing views OR tables that might conflict
  // (legacy compatibility objects no longer needed)
  const conflictingObjects = ['user_permissions'];
  for (const name of conflictingObjects) {
    await env.AUTH_DB.prepare(`DROP VIEW IF EXISTS ${name}`).run().catch(() => {});
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS ${name}`).run().catch(() => {});
  }

  // Drop ALL tables that may have schema conflicts with OpenAuth 1.0.15
  // Order matters due to foreign key dependencies (drop dependents first)
  const tablesToRebuild = [
    'rbac_user_roles',
    'rbac_role_permissions',
    'rbac_permissions',
    'rbac_roles',
    'account_sessions',
    'browser_sessions',
    'oauth_clients',
    'user_identities',
    'users',
    'tenants',
    'token_usage',
  ];

  for (const table of tablesToRebuild) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS ${table}`).run().catch(() => {});
  }

  // Re-enable foreign keys
  await env.AUTH_DB.prepare(`PRAGMA foreign_keys = ON`).run();

  // Users table (matches OpenAuth schema)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      email TEXT NOT NULL,
      name TEXT,
      metadata TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER,
      deleted_at INTEGER,
      password_reset_required INTEGER DEFAULT 0
    )
  `).run();

  // As in production (schema.snapshot.sql): an email is unique among live users only
  await env.AUTH_DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_email ON users(tenant_id, email) WHERE deleted_at IS NULL`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`).run();
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS user_identities (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tenant_id TEXT NOT NULL, provider TEXT NOT NULL,
      provider_user_id TEXT NOT NULL, provider_data TEXT, created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  await env.AUTH_DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_identities_provider ON user_identities(tenant_id, provider, provider_user_id)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_users_tenant_id ON users(tenant_id)`).run();

  // Note: App uses OpenAuth's rbac_* tables directly (no compatibility views needed)

  // ============================================================================
  // OpenAuth RBAC tables (matching 001_schema.sql)
  // ============================================================================

  // tenants (required for oauth_clients FK)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      domain TEXT UNIQUE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      branding TEXT,
      settings TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    )
  `).run();

  // Insert default tenant
  await env.AUTH_DB.prepare(`
    INSERT OR IGNORE INTO tenants (id, name, status, branding, settings, created_at, updated_at)
    VALUES ('default', 'Default Tenant', 'active', '{}', '{}', unixepoch() * 1000, unixepoch() * 1000)
  `).run();

  // oauth_clients (OpenAuth schema)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      client_secret_hash TEXT,
      grant_types TEXT DEFAULT '[]',
      scopes TEXT DEFAULT '[]',
      redirect_uris TEXT DEFAULT '[]',
      metadata TEXT DEFAULT '{}',
      enabled INTEGER DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      rotated_at INTEGER,
      previous_secret_hash TEXT,
      previous_secret_expires_at INTEGER,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
    )
  `).run();
  await env.AUTH_DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_clients_tenant_name ON oauth_clients(tenant_id, name)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_oauth_clients_tenant ON oauth_clients(tenant_id)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_oauth_clients_created ON oauth_clients(created_at)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_oauth_clients_enabled ON oauth_clients(enabled)`).run();

  // rbac_roles
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS rbac_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      description TEXT,
      is_system_role INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      UNIQUE(name, tenant_id)
    )
  `).run();

  // rbac_permissions (scoped to oauth_clients)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS rbac_permissions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      client_id TEXT NOT NULL,
      description TEXT,
      resource TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (client_id) REFERENCES oauth_clients(id) ON DELETE CASCADE,
      UNIQUE(name, client_id)
    )
  `).run();

  // rbac_role_permissions
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS rbac_role_permissions (
      role_id TEXT NOT NULL,
      permission_id TEXT NOT NULL,
      granted_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      granted_by TEXT NOT NULL DEFAULT 'system',
      PRIMARY KEY (role_id, permission_id),
      FOREIGN KEY (role_id) REFERENCES rbac_roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES rbac_permissions(id) ON DELETE CASCADE
    )
  `).run();

  // rbac_user_roles
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS rbac_user_roles (
      user_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      assigned_at INTEGER NOT NULL,
      expires_at INTEGER,
      assigned_by TEXT NOT NULL,
      PRIMARY KEY (user_id, role_id, tenant_id)
    )
  `).run();

  // Migration 0009: Create audit_events table
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      timestamp TEXT NOT NULL,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('info', 'warning', 'error', 'critical')),
      user_id TEXT,
      ip_address TEXT,
      user_agent TEXT,
      request_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      success INTEGER NOT NULL CHECK(success IN (0, 1)),
      error_message TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      tenant_id TEXT NOT NULL DEFAULT 'default'
    )
  `).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_audit_events_timestamp ON audit_events(timestamp)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_audit_events_user_id ON audit_events(user_id)`).run();

  // Migration 0012: Create refresh_tokens table (OpenAuth schema)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      token_hash TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      scope TEXT,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      revoked_at INTEGER,
      revoked_reason TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    )
  `).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id)`).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token_hash ON refresh_tokens(token_hash)`).run();

  // The issuer's atomic store (migrations/0021_openauth_atomic.sql), from the migration itself
  for (const stmt of sqlStatements(atomicMigration)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  // Auth themes (migrations/0024_auth_themes.sql), from the migration itself
  for (const stmt of sqlStatements(themesMigration)) {
    await env.AUTH_DB.prepare(stmt).run();
  }

  // token_usage (matches migrations/0002_jwt_tokens.sql and the live QA/prod schema)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS token_usage (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      tenant_id TEXT NOT NULL DEFAULT 'default',
      client_id TEXT NOT NULL,
      user_id TEXT,
      token_type TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
    )
  `).run();
  await env.AUTH_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_token_usage_created_at ON token_usage(created_at)`).run();
  for (const stmt of sqlStatements(tokenAuditIndexesSql)) await env.AUTH_DB.prepare(stmt).run();

  // browser_sessions / account_sessions (OpenAuth 001_schema.sql)
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS browser_sessions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_activity INTEGER NOT NULL,
      user_agent TEXT,
      ip_address TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      active_user_id TEXT,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
    )
  `).run();
  await env.AUTH_DB.prepare(`
    CREATE TABLE IF NOT EXISTS account_sessions (
      id TEXT PRIMARY KEY,
      browser_session_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      authenticated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      subject_type TEXT NOT NULL,
      subject_properties TEXT,
      refresh_token TEXT NOT NULL,
      client_id TEXT NOT NULL,
      FOREIGN KEY (browser_session_id) REFERENCES browser_sessions(id) ON DELETE CASCADE
    )
  `).run();

  // Note: Roles are seeded by OpenAuth migrations (002_seed.sql)
  // Available roles: role_super_admin, role_admin, role_member, role_viewer, etc.

  const now = Date.now();

  // Create test users for use in tests (for foreign key references)
  // Note: No role assignments here - roles are seeded by OpenAuth migrations
  // Tests that need users with roles should set them up in beforeEach/beforeAll
  const testUserIds = [
    // System users
    'system', 'user_system', 'super-admin', 'admin',
    // Admin users for various tests
    'admin-user', 'admin-user-123', 'super-admin-user',
    'admin-for-assignment', 'admin-for-removal', 'admin-granter',
    'bulk-admin', 'audit-admin', 'remove-admin', 'expiry-admin',
    // Regular users
    'test-user-123', 'check-user-123', 'regular-user-123', 'regular-user-456',
    'regular-user', 'regular-granter', 'target-user', 'test-user',
    'expiring-user', 'no-duplicate-user', 'removal-user', 'no-role-user',
    'multi-role-user', 'no-roles-user', 'metadata-user', 'bulk-user',
    'expiry-user', 'user-one', 'user-two', 'user-three', 'cache-test-user',
    'super-admin-for-tests', 'super-admin-perm-tests', 'user-123', 'user-456',
  ];

  // Insert test users (no role assignments - handled by migrations)
  for (const userId of testUserIds) {
    await env.AUTH_DB.prepare(`
      INSERT OR IGNORE INTO users (id, tenant_id, email, status, created_at, updated_at, password_reset_required)
      VALUES (?, 'default', ?, 'active', ?, ?, 0)
    `).bind(userId, `${userId}@test.com`, now, now).run();
  }

  // Password attempt counters (AU-2): the real migration file, rows cleared
  for (const stmt of sqlStatements(passwordAttemptsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(appSessionsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(userRevocationsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(scopedRevocationsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(adminDeletionsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(userInvitesSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(supersededTokensSql)) await env.AUTH_DB.prepare(stmt).run();
  // Indexes for the sign-in path's lookups (#804); the tables above are rebuilt, so recreate them
  for (const stmt of sqlStatements(signinIndexesSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(appSessionsUserIndexSql)) await env.AUTH_DB.prepare(stmt).run();
  // Passkeys (AUTH-PASSKEYS)
  for (const t of ['webauthn_credentials', 'webauthn_prompts', 'passkey_setup_tickets', 'auth_settings']) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS ${t}`).run();
  }
  for (const stmt of sqlStatements(webauthnSql)) await env.AUTH_DB.prepare(stmt).run();
  // System accounts (0041): never a role (triggers); rbac_user_roles was rebuilt above
  for (const stmt of sqlStatements(systemAccountsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(accountEventsSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(birthDatesSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(accountEventClientIndexSql)) await env.AUTH_DB.prepare(stmt).run();
  for (const stmt of sqlStatements(auditCountsSql)) await env.AUTH_DB.prepare(stmt).run();
  // Admin dashboard figures (0062): the role index and the shared snapshots
  for (const stmt of sqlStatements(adminRoleUserCountsSql)) await env.AUTH_DB.prepare(stmt).run();
  await env.AUTH_DB.prepare(`DELETE FROM audit_daily_counts`).run();
  await env.AUTH_DB.prepare(`DELETE FROM audit_hourly_counts`).run();
  await env.AUTH_DB.prepare(`DELETE FROM admin_deletions`).run();
  await env.AUTH_DB.prepare(`DELETE FROM password_codes`).run();
  await env.AUTH_DB.prepare(`DELETE FROM password_login_attempts`).run();
}

// Run setup automatically when this module is imported
// (setupDatabase is already exported via the function declaration)
await setupDatabase();

// The dashboard's shared count snapshots (services/admin-counts.ts) outlive a test file in the shared
// D1; every test starts without them so counts reflect its own rows.
beforeEach(async () => {
  await env.AUTH_DB.prepare(`DELETE FROM admin_count_snapshots`).run();
});
