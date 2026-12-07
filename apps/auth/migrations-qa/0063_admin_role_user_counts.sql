-- Migration: 0063_admin_role_user_counts (migrations/0062 for stage and production)
-- Issue: AlUmmahNowAuth#610
--
-- The admin dashboard's figures read every grant of the tenant and looked up
-- each grant's user on every call; a 60 s cache per isolate missed most
-- requests.
--
-- 1. idx_rbac_user_roles_role_tenant_assigned (role_id, tenant_id, assigned_at)
--    serves a role's user list (ORDER BY assigned_at DESC LIMIT n, no sort) and
--    the admin count (role_id IN admin roles AND tenant_id = ?): each reads only
--    that role's grants, not the whole tenant's.
-- 2. admin_count_snapshots holds the two figures that must read every grant or
--    every user (users per role, live users), shared by every isolate. One
--    request recomputes a stale snapshot while the others keep serving the
--    previous one; an admin's role or user change marks the tenant's snapshots
--    stale, so the admin sees their own change at once.
--    No triggers on users or rbac_user_roles: D1 counts trigger writes in
--    meta.changes, and many writes to those tables check meta.changes === 1.

CREATE INDEX IF NOT EXISTS idx_rbac_user_roles_role_tenant_assigned
  ON rbac_user_roles(role_id, tenant_id, assigned_at);

CREATE TABLE IF NOT EXISTS admin_count_snapshots (
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, name)
);
