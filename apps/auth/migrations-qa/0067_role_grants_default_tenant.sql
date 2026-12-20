-- Migration: 0067_role_grants_default_tenant
-- Roles are now read in the request's tenant (packages/tenancy). Before, a grant counted whatever
-- tenant_id it carried, and sign-in on a host outside the fixed list could record another tenant's ID.
-- So a default account keeps every role it has today: its grants move to 'default'. Where the account
-- already has the same role there, that row keeps the later end (NULL: no end). Grants of accounts that
-- belong to another tenant stay as they are. Running it again changes nothing.

-- 1. Move the grant where the account has no such row in 'default' yet
UPDATE OR IGNORE rbac_user_roles SET tenant_id = 'default'
WHERE tenant_id <> 'default'
  AND user_id IN (SELECT id FROM users WHERE tenant_id = 'default');

-- 2. The rows left had a twin in 'default': it keeps the later end of the two
UPDATE rbac_user_roles
SET expires_at = CASE
  WHEN EXISTS (SELECT 1 FROM rbac_user_roles o WHERE o.user_id = rbac_user_roles.user_id AND o.role_id = rbac_user_roles.role_id
                 AND o.tenant_id <> 'default' AND o.expires_at IS NULL) THEN NULL
  ELSE max(expires_at, (SELECT max(o.expires_at) FROM rbac_user_roles o WHERE o.user_id = rbac_user_roles.user_id
                          AND o.role_id = rbac_user_roles.role_id AND o.tenant_id <> 'default'))
END
WHERE tenant_id = 'default'
  AND user_id IN (SELECT id FROM users WHERE tenant_id = 'default')
  AND EXISTS (SELECT 1 FROM rbac_user_roles o WHERE o.user_id = rbac_user_roles.user_id AND o.role_id = rbac_user_roles.role_id AND o.tenant_id <> 'default');

-- 3. Then the twins go
DELETE FROM rbac_user_roles
WHERE tenant_id <> 'default'
  AND user_id IN (SELECT id FROM users WHERE tenant_id = 'default')
  AND EXISTS (SELECT 1 FROM rbac_user_roles d WHERE d.user_id = rbac_user_roles.user_id AND d.role_id = rbac_user_roles.role_id AND d.tenant_id = 'default');
