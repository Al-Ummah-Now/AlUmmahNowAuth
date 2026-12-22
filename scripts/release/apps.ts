/**
 * Deployable apps in this repo and what their deployed configs must look like.
 * Edit this file when an app gains an env (e.g. env.stage) or a required binding.
 */
import type { AppRule, Binding } from './wrangler-config.ts';

// E2E_RUN_USERS: the flag that enables the E2E run-account routes (QA/stage only)
// E2E_DISPOSABLE_DELETE: QA's cleanup of old test accounts (QA only)
// BOT_BYPASS_SECRET: signs the E2E Turnstile bypass header; production never has a bypass
const TEST_ONLY = ['E2E_CODE_SINK_SECRET', 'TEST_PROMOTE_SECRET', 'E2E_RUN_USERS', 'BOT_BYPASS_SECRET', 'E2E_DISPOSABLE_DELETE'];

const AUTH_BINDINGS: Binding[] = [
	{ kind: 'd1_databases', name: 'AUTH_DB' },
	{ kind: 'kv_namespaces', name: 'AUTH_STORAGE' },
	// Revocation list (#437): without it sign-out-all and deletion can't revoke sessions
	{ kind: 'kv_namespaces', name: 'TOKEN_REVOCATIONS' },
	// Auth's theme packages and files (theme admin, sign-in pages)
	{ kind: 'kv_namespaces', name: 'AUTH_THEMES' },
	{ kind: 'queue_producer', name: 'AUDIT_QUEUE' },
	// Account events to subscribed clients (#507)
	{ kind: 'queue_producer', name: 'ACCOUNT_EVENTS_QUEUE' },
	{ kind: 'secrets_store_secrets', name: 'CLIENT_SECRET_SALT' },
	{ kind: 'secrets_store_secrets', name: 'KEY_ENCRYPTION_MASTER_KEY' },
	{ kind: 'secrets_store_secrets', name: 'PROFILE_DATA_KEY' },
	{ kind: 'secrets_store_secrets', name: 'RESEND_API_KEY' },
	// Unexpected errors to the videos admin Errors page (#341)
	{ kind: 'secrets_store_secrets', name: 'INTERNAL_API_KEY' },
	// Password brute-force limits (AU-2)
	{ kind: 'ratelimits', name: 'PASSWORD_IP_LIMITER' },
	{ kind: 'ratelimits', name: 'PASSWORD_EMAIL_LIMITER' },
	// Every rate limit is a Workers Rate Limiting binding (AU-1)
	{ kind: 'ratelimits', name: 'TOKEN_LIMITER' },
	{ kind: 'ratelimits', name: 'TOKEN_CLIENT_LIMITER' },
	{ kind: 'ratelimits', name: 'SEND_CODE_LIMITER' },
	{ kind: 'ratelimits', name: 'ADMIN_LIMITER' },
	{ kind: 'ratelimits', name: 'ADMIN_SENSITIVE_LIMITER' },
	// Native passkey sign-in and registration (AUTH-PASSKEYS "Native apps")
	{ kind: 'ratelimits', name: 'NATIVE_PASSKEY_LIMITER' },
	// PUT /account/birth-date per person (wiki E20)
	{ kind: 'ratelimits', name: 'BIRTH_DATE_LIMITER' },
	// POST /account/deletion-receipt and GET /account/status
	{ kind: 'ratelimits', name: 'ACCOUNT_DELETION_LIMITER' },
	// Turnstile on sign-up, reset and sign-in (src/security/turnstile.ts) and the abuse counters
	{ kind: 'secrets_store_secrets', name: 'TURNSTILE_SECRET' },
	{ kind: 'analytics_engine_datasets', name: 'ABUSE_EVENTS' },
];

export const APPS: AppRule[] = [
	{
		app: 'auth',
		configPath: 'apps/auth/wrangler.json',
		devConfigPath: 'apps/auth/wrangler.dev.json',
		dir: 'apps/auth',
		production: {
			env: 'production',
			vars: {
				ENVIRONMENT: 'production',
				OPENAUTH_ISSUER: 'https://auth.alummahnow.net',
				// 15-minute access tokens (#437); clients refresh silently
				ACCESS_TOKEN_TTL: '900',
				SIGN_IN_FALLBACK_URL: 'https://videos.alummahnow.net/',
				// What a TV shows for typing its code: the main site's redirect to /activate
				DEVICE_ACTIVATE_URL: 'https://alummahnow.net/activate',
				FRONTCHANNEL_LOGOUT_URLS: 'https://profile.auth.alummahnow.net/logout,https://admin.auth.alummahnow.net/logout,https://videos.alummahnow.net/api/auth/logout,https://admin.alummahnow.net/api/auth/logout,https://www.alummahnow.net/auth/logout,https://cms.alummahnow.net/sso/logout',
				CLIENT_REGISTRY_MODE: 'enforce',
				// Agent access (wiki AUN-AGENTS) stays off in production until the owner decides; QA and stage have it on
				AGENT_ACCESS: 'off',
			},
			requiredBindings: AUTH_BINDINGS,
			allowedHosts: ['auth.alummahnow.net'],
			forbiddenNames: TEST_ONLY,
		},
		stage: {
			env: 'stage',
			vars: { ENVIRONMENT: 'stage', OPENAUTH_ISSUER: 'https://auth.stage.alummahnow.net', ACCESS_TOKEN_TTL: '900', CLIENT_REGISTRY_MODE: 'enforce' },
			requiredBindings: AUTH_BINDINGS,
			allowedHosts: ['*.stage.alummahnow.net'],
			testOnlyNames: TEST_ONLY,
			// QA's account cleanup: never on stage either
			forbiddenNames: ['E2E_DISPOSABLE_DELETE'],
		},
	},
	{
		app: 'profile',
		configPath: 'apps/profile/wrangler.json',
		devConfigPath: 'apps/profile/wrangler.dev.json',
		dir: 'apps/profile',
		production: {
			env: null,
			vars: { AUTH_SERVER_URL: 'https://auth.alummahnow.net', APP_URL: 'https://profile.auth.alummahnow.net' },
			// account.alummahnow.net is a redirect-only alias (301 to APP_URL), see apps/profile/src/alias.ts.
			allowedHosts: ['profile.auth.alummahnow.net', 'account.alummahnow.net'],
			// Sessions live in the auth D1 (PF-1); KV holds sessions from before it
			requiredBindings: [
				{ kind: 'kv_namespaces', name: 'AUTH_STORAGE' },
				{ kind: 'd1_databases', name: 'AUTH_DB' },
				// The release's proof of which version answered (X-Release-Check)
				{ kind: 'version_metadata', name: 'CF_VERSION_METADATA' },
			],
			forbiddenNames: TEST_ONLY,
		},
		stage: {
			env: 'stage',
			vars: { AUTH_SERVER_URL: 'https://auth.stage.alummahnow.net', APP_URL: 'https://profile.auth.stage.alummahnow.net' },
			requiredBindings: [
				{ kind: 'kv_namespaces', name: 'AUTH_STORAGE' },
				{ kind: 'd1_databases', name: 'AUTH_DB' },
				// The release's proof of which version answered (X-Release-Check)
				{ kind: 'version_metadata', name: 'CF_VERSION_METADATA' },
			],
			allowedHosts: ['*.stage.alummahnow.net'],
		},
	},
	{
		app: 'admin',
		configPath: 'apps/admin/wrangler.json',
		devConfigPath: 'apps/admin/wrangler.dev.json',
		dir: 'apps/admin',
		production: {
			env: null,
			vars: {
				AUTH_SERVER_URL: 'https://auth.alummahnow.net',
				APP_URL: 'https://admin.auth.alummahnow.net',
				// Auth Admin client in prod D1: login client AND the M2M client whose
				// secret is the worker's ADMIN_CLIENT_SECRET.
				ADMIN_CLIENT_ID: '1448ed27-39a6-417d-b4c8-07f881e81269',
			},
			allowedHosts: ['admin.auth.alummahnow.net'],
			// Sessions live in the auth D1 (AD-1); KV holds sessions from before it
			requiredBindings: [
				{ kind: 'kv_namespaces', name: 'AUTH_STORAGE' },
				{ kind: 'd1_databases', name: 'AUTH_DB' },
				// The release's proof of which version answered (X-Release-Check)
				{ kind: 'version_metadata', name: 'CF_VERSION_METADATA' },
			],
			forbiddenNames: TEST_ONLY,
		},
		stage: {
			env: 'stage',
			vars: {
				AUTH_SERVER_URL: 'https://auth.stage.alummahnow.net',
				APP_URL: 'https://admin.auth.stage.alummahnow.net',
				// prod's "Auth Admin" client; prod itself still points at a missing client (#190)
				ADMIN_CLIENT_ID: '1448ed27-39a6-417d-b4c8-07f881e81269',
			},
			requiredBindings: [
				{ kind: 'kv_namespaces', name: 'AUTH_STORAGE' },
				{ kind: 'd1_databases', name: 'AUTH_DB' },
				// The release's proof of which version answered (X-Release-Check)
				{ kind: 'version_metadata', name: 'CF_VERSION_METADATA' },
			],
			allowedHosts: ['*.stage.alummahnow.net'],
		},
	},
	{
		app: 'audit-consumer',
		configPath: 'apps/audit-consumer/wrangler.jsonc',
		devConfigPath: 'apps/audit-consumer/wrangler.dev.jsonc',
		dir: 'apps/audit-consumer',
		production: {
			env: null,
			requiredBindings: [
				{ kind: 'd1_databases', name: 'AUDIT_DB' },
				{ kind: 'queue_consumer', name: 'audit-events' },
				{ kind: 'queue_consumer', name: 'audit-events-dlq' },
			],
			allowedHosts: [],
			requireRoutes: false,
			forbiddenNames: TEST_ONLY,
		},
		stage: {
			env: 'stage',
			requiredBindings: [
				{ kind: 'd1_databases', name: 'AUDIT_DB' },
				{ kind: 'queue_consumer', name: 'audit-events-stage' },
				{ kind: 'queue_consumer', name: 'audit-events-stage-dlq' },
			],
			allowedHosts: [],
			requireRoutes: false,
		},
	},
];
