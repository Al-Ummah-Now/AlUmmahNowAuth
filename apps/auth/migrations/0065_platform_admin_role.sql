-- Migration: 0065_platform_admin_role
-- The Platform Admin role (wiki AUN-TENANTS 3.4): may open every tenant. It exists in the default
-- tenant only and nobody has it until the operator gives it to the first person (docs/WHITE_LABEL.md).
-- Adds one row; running it again changes nothing.
INSERT OR IGNORE INTO rbac_roles (id, name, tenant_id, description, is_system_role, created_at, updated_at)
SELECT 'role_platform_admin', 'Platform Admin', id, 'Can open every brand on the platform', 1, unixepoch() * 1000, unixepoch() * 1000
FROM tenants WHERE id = 'default';
