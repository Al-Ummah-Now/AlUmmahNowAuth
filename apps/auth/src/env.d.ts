// Type for Cloudflare Secrets Store binding
interface SecretsStoreBinding {
  get(): Promise<string>;
}

// Union type for secrets that can be either a plain string (local dev) or Secrets Store binding (production)
type SecretBinding = string | SecretsStoreBinding;

// Declare Env bindings globally to work with declare global pattern in other files
// Type for Cloudflare Analytics Engine
interface AnalyticsEngineDataset {
  writeDataPoint(data: {
    blobs?: string[];
    doubles?: number[];
    indexes?: string[];
  }): void;
}

declare global {
  // The theme package zip reader names the DOM's BlobPart, which the Workers types don't declare
  type BlobPart = ArrayBuffer | ArrayBufferView | Blob | string;

  interface Env {
    APP_CONFIG?: KVNamespace;
    AUTH_STORAGE: KVNamespace;
    /** "warn" on QA/stage: console lines below it are dropped (packages/ui/src/log-level.ts) */
    LOG_LEVEL?: string;
    /** Token revocation list shared with the resource servers (u:<usr_id>). */
    TOKEN_REVOCATIONS?: KVNamespace;
    AUDIT_WEBHOOK_URL: string;
    /** Non-production audit sampling, e.g. "auth.login.success=0.1,admin.item.*=0.1" (audit-emitter parseAuditSample) */
    AUDIT_SAMPLE?: string;
    AUDIT_WEBHOOK_SECRET: string;
    PROFILE_APP_URL: string;
    /** Auth theme packages and their files, by content hash (themes/store.ts) */
    AUTH_THEMES?: KVNamespace;
    /** Static files (apps/auth/public): the built-in themes' street tiles at /fanous/street/<file> */
    ASSETS?: Fetcher;
    /** Where the "Start sign-in again" page links when the sign-in's app is unknown. */
    SIGN_IN_FALLBACK_URL?: string;
    /** The short address TVs show for typing their code (the main site's /activate); default `{issuer}/activate` */
    DEVICE_ACTIVATE_URL?: string;
    /** Comma-separated app logout URLs walked on single sign-out */
    FRONTCHANNEL_LOGOUT_URLS?: string;
    /** "enforce" | "report": check /authorize against oauth_clients */
    CLIENT_REGISTRY_MODE?: string;
    PREVIEW_WEB_CLIENT_ID?: string;
    /** Scholar sites' public PKCE client (one per env) and the site registry it is checked against (site-redirects.ts) */
    SITES_CLIENT_ID?: string;
    SITES_REGISTRY_URL?: string;
    PREVIEW_WORKERS_SUBDOMAIN?: string;
    PROFILE_CLIENT_ID?: string;
    /** Agent access (AUN-AGENTS, agents/config.ts): "on" enables it; off by default */
    AGENT_ACCESS?: string;
    /** Local stacks: "<mcp resource> <videos api resource>" instead of the ones derived from the issuer */
    AGENT_RESOURCES?: string;
    /** The MCP gateway's confidential client: the only client allowed the token exchange */
    AGENT_MCP_CLIENT_ID?: string;
    /** Registered agent clients (comma-separated): they must name a resource */
    AGENT_CLIENT_IDS?: string;
    RESEND_API_KEY: SecretBinding;
    ALLOWED_ORIGINS: string;
    OPENAUTH_ISSUER: string;
    AUTH_DB: D1Database;
    AUDIT_QUEUE: Queue;
    /** Approved moderation requests' actions (moderation/queue.ts); consumed by this worker */
    MODERATION_QUEUE?: Queue;
    /** Account events to subscribed clients (account-events/). "on" sends them; off by default. */
    ACCOUNT_EVENTS?: string;
    ACCOUNT_EVENTS_QUEUE?: Queue;
    ACCOUNT_EVENT_WEBHOOK_URLS?: string;
    AUTH_ANALYTICS?: AnalyticsEngineDataset;
    /** Bot protection (security/turnstile.ts, docs/BOT_PROTECTION.md): "off" | "monitor" | "enforce" */
    TURNSTILE_MODE?: string;
    /** Public Turnstile site key (test key outside production) */
    TURNSTILE_SITE_KEY?: string;
    /** Turnstile secret: Secrets Store in production, the public test secret elsewhere */
    TURNSTILE_SECRET?: SecretBinding;
    /** Signs X-AUN-Bot-Bypass for E2E; never bound in production */
    BOT_BYPASS_SECRET?: SecretBinding;
    /** Abuse counters (Turnstile outcomes, rate-limit hits) for the videos admin Abuse panel */
    ABUSE_EVENTS?: AnalyticsEngineDataset;
    TEST_PROMOTE_SECRET?: string;
    /** Worker secret, optional: who may become the first Super Admin (security/bootstrap-admin.ts, docs/BOOTSTRAP_ADMIN.md) */
    BOOTSTRAP_ADMIN_EMAILS?: SecretBinding;
    ACCESS_TOKEN_EXPIRY?: number;
    /**
     * Access-token lifetime in seconds (#437), e.g. "900". Unset: the issuer
     * default (30 days). Existing sessions are capped on their next refresh.
     */
    ACCESS_TOKEN_TTL?: string;
    /** Refresh-token lifetime in seconds from its last use (#419); 30 days when unset. */
    REFRESH_TOKEN_TTL?: string;
    /** "on": the hourly job starts signing-key rotations when a key is due (signing-keys/rotation.ts) */
    SIGNING_KEY_ROTATION_SCHEDULE?: string;
    REFRESH_TOKEN_EXPIRY?: number;
    // Environment identifier: "production", "qa", or "development"
    ENVIRONMENT?: string;
    /** admin-api's error ingest (videos admin Errors page), e.g. https://admin.api.alummahnow.net/internal/errors */
    ERRORS_INGEST_URL?: string;
    /** Key for the error ingest: Secrets Store internal-api-key[-stage|-qa], shared with the videos Workers */
    INTERNAL_API_KEY?: SecretBinding;
    CF_VERSION_METADATA?: { id?: string; tag?: string };
    // 64-character hex string (32 bytes) for encrypting browser session cookies
    SESSION_SECRET?: string;
    /** "on": offer the add-a-passkey card after sign-in (AUTH-PASSKEYS PK1) */
    PASSKEY_PROMPT?: string;
    /** WebAuthn RP id override (default: the issuer host without "auth.") */
    WEBAUTHN_RP_ID?: string;
    /**
     * Android signing certificates accepted as native passkey origins (android:apk-key-hash:),
     * JSON { "<package>": ["AA:BB:… SHA-256", …] }. Same value as the www Worker's (assetlinks.json).
     */
    ANDROID_APP_CERTS?: string;
    /** Workers Rate Limiting: /native/passkey/* per route, client IP and client id */
    NATIVE_PASSKEY_LIMITER?: RateLimit;
    /** PUT /account/birth-date per person */
    BIRTH_DATE_LIMITER?: RateLimit;
    /** POST /account/deletion-receipt per person, GET /account/status per client IP */
    ACCOUNT_DELETION_LIMITER?: RateLimit;
    /** Encrypts dates of birth (birth-date/key.ts); the previous key while one is replaced */
    PROFILE_DATA_KEY?: SecretBinding;
    PROFILE_DATA_KEY_PREVIOUS?: SecretBinding;
    /** Workers Rate Limiting: POST /password/* per client IP (AU-2) */
    PASSWORD_IP_LIMITER?: RateLimit;
    /** Workers Rate Limiting: POST /password/* per email (AU-2) */
    PASSWORD_EMAIL_LIMITER?: RateLimit;
    /** Workers Rate Limiting (AU-1): /token per user (refresh) or per client IP */
    TOKEN_LIMITER?: RateLimit;
    /** Workers Rate Limiting (AU-1): /token per client for our own server-side apps */
    TOKEN_CLIENT_LIMITER?: RateLimit;
    /** Workers Rate Limiting (AU-1): verification emails per client IP (per address for E2E) */
    SEND_CODE_LIMITER?: RateLimit;
    /** Workers Rate Limiting (AU-1): admin API per admin */
    ADMIN_LIMITER?: RateLimit;
    /** Workers Rate Limiting (AU-1): destructive admin actions per admin */
    ADMIN_SENSITIVE_LIMITER?: RateLimit;
    /** Days an invite link works (docs/USER_INVITES.md); default 14, at most 90 */
    INVITE_TTL_DAYS?: string;
  }
}

export {};
