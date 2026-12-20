/**
 * Audit Event Types and Interfaces
 *
 * This module defines the audit event system for tracking security-relevant
 * actions in the authentication server.
 */

/**
 * Enum of all audit event types
 */
export enum AuditEventType {
  // Authentication Events
  LOGIN_SUCCESS = 'auth.login.success',
  LOGIN_FAILED = 'auth.login.failed',
  LOGOUT = 'auth.logout',
  SESSION_EXPIRED = 'auth.session.expired',
  PASSWORD_RESET_REQUESTED = 'auth.password.reset_requested',
  PASSWORD_RESET_COMPLETED = 'auth.password.reset_completed',

  // Token Events
  TOKEN_ISSUED = 'auth.token.issued',
  TOKEN_REFRESH = 'auth.token.refresh',
  TOKEN_REVOKE = 'auth.token.revoke',
  TOKEN_VERIFY_FAILED = 'auth.token.verify_failed',

  // Account Events
  ACCOUNT_CREATED = 'auth.account.created',
  ACCOUNT_UPDATED = 'auth.account.updated',
  ACCOUNT_DELETED = 'auth.account.deleted',
  // Never the date or an age (wiki E20 §5.1)
  BIRTH_DATE_SET = 'auth.account.birth_date_set',
  BIRTH_DATE_CHANGED = 'auth.account.birth_date_changed',

  // Authorization Events
  AUTHORIZATION_GRANTED = 'auth.authorization.granted',
  AUTHORIZATION_DENIED = 'auth.authorization.denied',

  // Role management events
  ROLE_CREATED = 'rbac.role.created',
  ROLE_UPDATED = 'rbac.role.updated',
  ROLE_DELETED = 'rbac.role.deleted',
  ROLE_ASSIGNED = 'rbac.role.assigned',
  ROLE_REMOVED = 'rbac.role.removed',

  // Permission management events
  PERMISSION_CREATED = 'rbac.permission.created',
  PERMISSION_DELETED = 'rbac.permission.deleted',
  PERMISSION_GRANTED_TO_ROLE = 'rbac.permission.granted_to_role',
  PERMISSION_REVOKED_FROM_ROLE = 'rbac.permission.revoked_from_role',
  PERMISSION_GRANTED_TO_USER = 'rbac.permission.granted_to_user',
  PERMISSION_REVOKED_FROM_USER = 'rbac.permission.revoked_from_user',
  PERMISSION_CHECK_FAILED = 'rbac.permission.check_failed',

  // User management events
  USER_CREATED = 'user.created',
  USER_UPDATED = 'user.updated',
  USER_DELETED = 'user.deleted',
  USER_SUSPENDED = 'user.suspended',
  USER_REACTIVATED = 'user.reactivated',

  // Tenant management events
  TENANT_CREATED = 'tenant.created',
  TENANT_UPDATED = 'tenant.updated',
  TENANT_DELETED = 'tenant.deleted',
  TENANT_ADMIN_ADDED = 'tenant.admin.added',
  TENANT_ADMIN_REMOVED = 'tenant.admin.removed',
  /** A platform admin opened another tenant (platform/routes.ts): recorded on both sides */
  PLATFORM_TENANT_OPENED = 'platform.tenant_opened',

  // Security Events
  SECURITY_ALERT = 'security.alert',
  RATE_LIMIT_EXCEEDED = 'security.rate_limit.exceeded',
  INVALID_TOKEN = 'security.token.invalid',
  UNAUTHORIZED_ACCESS = 'security.access.unauthorized',
  PRIVILEGE_ESCALATION_ATTEMPT = 'security.privilege.escalation_attempt',
  // System accounts (security/system-accounts.ts): refused, and flagged on the admin Errors page
  SYSTEM_ACCOUNT_SIGNIN_REFUSED = 'security.system_account.sign_in_refused',
  SYSTEM_ACCOUNT_ROLE_REFUSED = 'security.system_account.role_grant_refused',
  SUSPICIOUS_ACTIVITY = 'security.suspicious_activity',

  // OAuth Client Management Events
  OAUTH_CLIENT_CREATED = 'oauth.client.created',
  OAUTH_CLIENT_UPDATED = 'oauth.client.updated',
  OAUTH_CLIENT_DELETED = 'oauth.client.deleted',
  OAUTH_CLIENT_SECRET_ROTATED = 'oauth.client.secret_rotated',

  // Admin Operations
  USER_FORCE_LOGOUT = 'admin.user.force_logout',
  USER_TOKENS_REVOKED = 'admin.user.tokens_revoked',
  ADMIN_SESSION_TERMINATED = 'admin.session.terminated',
  ADMIN_SESSIONS_TERMINATED_ALL = 'admin.sessions.terminated_all',
  ADMIN_FORCE_LOGOUT = 'admin.force_logout',
  ADMIN_SESSION_VIEWED = 'admin.session.viewed',

  // Moderation requests from client apps (docs/MODERATION_REQUESTS.md)
  MODERATION_REQUEST_CREATED = 'moderation.request.created',
  MODERATION_REQUEST_INFO_REQUESTED = 'moderation.request.info_requested',
  MODERATION_REQUEST_INFO_PROVIDED = 'moderation.request.info_provided',
  MODERATION_REQUEST_APPROVED = 'moderation.request.approved',
  MODERATION_REQUEST_REJECTED = 'moderation.request.rejected',
  MODERATION_REQUEST_ACTIONED = 'moderation.request.actioned',
  MODERATION_REQUEST_ACTION_FAILED = 'moderation.request.action_failed',

  // Auth theme management (Auth admin)
  THEME_CREATED = 'theme.created',
  THEME_DRAFT_SAVED = 'theme.draft_saved',
  THEME_ASSET_UPLOADED = 'theme.asset_uploaded',
  THEME_ASSET_REMOVED = 'theme.asset_removed',
  THEME_PUBLISHED = 'theme.published',
  THEME_DEFAULT_SET = 'theme.default_set',
  THEME_CLIENT_DEFAULT_SET = 'theme.client_default_set',
  THEME_DELETED = 'theme.deleted',
  THEME_IMPORTED = 'theme.imported',

  // Admin soft delete (deletions/): delete, restore, permanent deletion asked for, removed by the cleanup
  ADMIN_ITEM_DELETED = 'admin.item.deleted',
  ADMIN_ITEM_RESTORED = 'admin.item.restored',
  ADMIN_ITEM_PURGE_REQUESTED = 'admin.item.purge_requested',
  ADMIN_ITEM_PURGED = 'admin.item.purged',
  // Admin invites (docs/USER_INVITES.md)
  USER_INVITED = 'user.invited',
  USER_INVITE_RESENT = 'user.invite.resent',
  USER_INVITE_LINK_CREATED = 'user.invite.link_created',
  USER_INVITE_OPENED = 'user.invite.opened',
  USER_INVITE_ACCEPTED = 'user.invite.accepted',
  USER_INVITE_REVOKED = 'user.invite.revoked',
  USER_INVITE_RESTORED = 'user.invite.restored',
  USER_INVITE_PURGE_REQUESTED = 'user.invite.purge_requested',
  USER_INVITE_PURGED = 'user.invite.purged',
  // Passkeys (AUTH-PASSKEYS)
  PASSKEY_ADDED = 'passkey.added',
  PASSKEY_REMOVED = 'passkey.removed',
  PASSKEY_SETUP_LINK_SENT = 'passkey.setup_link_sent',
  PASSKEY_ENFORCEMENT_CHANGED = 'passkey.enforcement_changed',
  /** Adding a passkey failed (reason failed|cancelled|network|expired, coarse browser/OS) */
  PASSKEY_ADD_FAILED = 'passkey.add_failed',
  // Signing-key rotation (signing-keys/rotation.ts, #13)
  SIGNING_KEY_ROTATION_REQUESTED = 'signing_key.rotation_requested',
  SIGNING_KEY_ADDED = 'signing_key.added',
  SIGNING_KEY_RETIRED = 'signing_key.retired',
  SIGNING_KEY_ROTATION_FAILED = 'signing_key.rotation_failed',
  // Account events (account-events/, #507)
  ACCOUNT_EVENT_DELIVERY_FAILED = 'account_event.delivery_failed',
  ACCOUNT_EVENT_RESENT = 'account_event.resent',
}

/**
 * Severity levels for audit events
 */
export enum AuditEventSeverity {
  DEBUG = 'debug',
  INFO = 'info',
  WARNING = 'warning',
  ERROR = 'error',
  CRITICAL = 'critical',
}

/**
 * Base audit event interface
 */
export interface AuditEvent {
  /** Stable row ID for events bounded across Worker instances and delivery retries. */
  id?: string;

  /** ISO 8601 timestamp when the event occurred */
  timestamp: string;

  /** Type of audit event */
  eventType: AuditEventType;

  /** Severity level of the event */
  severity: AuditEventSeverity;

  /** User ID associated with the event (null for unauthenticated events) */
  userId: string | null;

  /** IP address of the client */
  ipAddress: string | null;

  /** User agent string */
  userAgent: string | null;

  /** Unique request ID for tracing */
  requestId: string | null;

  /** Event-specific metadata */
  metadata: Record<string, unknown>;

  /** Whether the action was successful */
  success: boolean;

  /** Error message if action failed (null for successful actions) */
  errorMessage: string | null;
}

/**
 * Login event metadata
 */
export interface LoginEventMetadata {
  email: string;
  method: 'email_code' | 'oauth' | 'password';
  clientId?: string;
  failureReason?: string;
}

/**
 * Token event metadata
 */
export interface TokenEventMetadata {
  tokenType: 'access' | 'refresh';
  clientId: string;
  grantType?: string;
  expiresIn?: number;
  scopes?: string[];
}

/**
 * Account event metadata
 */
export interface AccountEventMetadata {
  email: string;
  role?: string;
  changedFields?: string[];
  initiatedBy?: string; // userId of admin who made the change
}

/**
 * Authorization event metadata
 */
export interface AuthorizationEventMetadata {
  clientId: string;
  redirectUri: string;
  scopes?: string[];
  denialReason?: string;
}

/**
 * Rate limit event metadata
 */
export interface RateLimitEventMetadata {
  endpoint: string;
  limit: number;
  window: number; // seconds
  retryAfter: number; // seconds
}

/**
 * Helper function to create an audit event
 */
export function createAuditEvent(
  eventType: AuditEventType,
  options: {
    severity: AuditEventSeverity;
    userId?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string | null;
    metadata?: Record<string, unknown>;
    success?: boolean;
    errorMessage?: string | null;
  }
): AuditEvent {
  const metadata = options.metadata ?? {};
  const severity = options.severity;

  // Validate metadata size (10MB limit)
  const metadataStr = JSON.stringify(metadata);
  const metadataSize = new TextEncoder().encode(metadataStr).length;
  const maxSize = 10 * 1024 * 1024; // 10MB

  if (metadataSize > maxSize) {
    throw new Error(
      `Event metadata too large: ${metadataSize} bytes (max: ${maxSize} bytes). ` +
      `Consider reducing metadata or splitting into multiple events.`
    );
  }

  return {
    timestamp: new Date().toISOString(),
    eventType,
    severity,
    userId: options.userId ?? null,
    ipAddress: options.ipAddress ?? null,
    userAgent: options.userAgent ?? null,
    requestId: options.requestId ?? crypto.randomUUID(),
    metadata,
    success: options.success ?? true,
    errorMessage: options.errorMessage ?? null,
  };
}

/**
 * Helper functions for creating specific event types
 */

export function createLoginSuccessEvent(
  email: string,
  userId: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    clientId?: string;
    method?: LoginEventMetadata['method'];
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.LOGIN_SUCCESS, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {
      email,
      method: options.method ?? 'email_code',
      clientId: options.clientId,
    } satisfies LoginEventMetadata,
  });
}

export function createLoginFailedEvent(
  email: string,
  failureReason: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.LOGIN_FAILED, {
    severity: AuditEventSeverity.WARNING,
    userId: null,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: false,
    errorMessage: failureReason,
    metadata: {
      email,
      method: 'email_code',
      failureReason,
    } satisfies LoginEventMetadata,
  });
}

export function createLogoutEvent(
  userId: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.LOGOUT, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {},
  });
}

export function createTokenIssuedEvent(
  userId: string,
  clientId: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    tokenType?: TokenEventMetadata['tokenType'];
    grantType?: string;
    expiresIn?: number;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.TOKEN_ISSUED, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {
      tokenType: options.tokenType ?? 'access',
      clientId,
      grantType: options.grantType,
      expiresIn: options.expiresIn,
    } satisfies TokenEventMetadata,
  });
}

export function createTokenRefreshEvent(
  userId: string,
  clientId: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    expiresIn?: number;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.TOKEN_REFRESH, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {
      tokenType: 'refresh',
      clientId,
      grantType: 'refresh_token',
      expiresIn: options.expiresIn,
    } satisfies TokenEventMetadata,
  });
}

export function createRateLimitExceededEvent(
  endpoint: string,
  limit: number,
  window: number,
  retryAfter: number,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    userId?: string;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.RATE_LIMIT_EXCEEDED, {
    severity: AuditEventSeverity.WARNING,
    userId: options.userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: false,
    errorMessage: `Rate limit exceeded for ${endpoint}`,
    metadata: {
      endpoint,
      limit,
      window,
      retryAfter,
    } satisfies RateLimitEventMetadata,
  });
}

export function createAccountCreatedEvent(
  userId: string,
  email: string,
  role: string,
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    initiatedBy?: string;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.ACCOUNT_CREATED, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {
      email,
      role,
      initiatedBy: options.initiatedBy,
    } satisfies AccountEventMetadata,
  });
}

export function createAccountUpdatedEvent(
  userId: string,
  email: string,
  changedFields: string[],
  options: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    initiatedBy?: string;
  }
): AuditEvent {
  return createAuditEvent(AuditEventType.ACCOUNT_UPDATED, {
    severity: AuditEventSeverity.INFO,
    userId,
    ipAddress: options.ipAddress,
    userAgent: options.userAgent,
    requestId: options.requestId,
    success: true,
    metadata: {
      email,
      changedFields,
      initiatedBy: options.initiatedBy,
    } satisfies AccountEventMetadata,
  });
}

export function createSecurityAlertEvent(
  alertType: string,
  details: Record<string, unknown>,
  userId: string | null,
  ipAddress: string | null
): AuditEvent {
  return createAuditEvent(AuditEventType.SECURITY_ALERT, {
    severity: AuditEventSeverity.CRITICAL,
    userId,
    ipAddress,
    metadata: { alertType, ...details },
    success: false,
  });
}

export function createRoleManagementEvent(
  eventType: AuditEventType,
  roleId: string,
  roleName: string,
  performedBy: string,
  details: Record<string, unknown> = {}
): AuditEvent {
  return createAuditEvent(eventType, {
    severity: AuditEventSeverity.INFO,
    userId: performedBy,
    metadata: {
      roleId,
      roleName,
      ...details,
    },
  });
}

export function createPermissionManagementEvent(
  eventType: AuditEventType,
  permissionId: string,
  permissionName: string,
  performedBy: string,
  details: Record<string, unknown> = {}
): AuditEvent {
  return createAuditEvent(eventType, {
    severity: AuditEventSeverity.INFO,
    userId: performedBy,
    metadata: {
      permissionId,
      permissionName,
      ...details,
    },
  });
}

export function createUserManagementEvent(
  eventType: AuditEventType,
  targetUserId: string,
  targetEmail: string,
  performedBy: string,
  details: Record<string, unknown> = {}
): AuditEvent {
  return createAuditEvent(eventType, {
    severity: eventType === AuditEventType.USER_DELETED
      ? AuditEventSeverity.WARNING
      : AuditEventSeverity.INFO,
    userId: performedBy,
    metadata: {
      targetUserId,
      targetEmail,
      ...details,
    },
  });
}
