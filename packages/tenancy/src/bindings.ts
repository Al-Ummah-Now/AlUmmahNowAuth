/**
 * What one tenant may read of a Worker's bindings. The rest of the code takes `env` as before and gets
 * this view of it, so a query can't reach another tenant's database by forgetting a filter.
 *
 * Every binding and variable of the four Workers is listed here; scripts/__tests__/tenant-bindings.test.ts
 * reads the wrangler files and fails on one that is not.
 */
import { issuerEnvironment, urlHostname, type Brand, type BrandEnv } from '../../ui/src/brand/index.ts';
import { wrapMessage } from './queue.ts';
import { DEFAULT_TENANT_ID, getTenant, type Tenant } from './registry.ts';

type Rule =
	/** The tenant's own `<NAME>__<SUFFIX>`. Reading it throws when the default tenant has one and this tenant doesn't. */
	| 'own'
	/** The tenant's own `<NAME>__<SUFFIX>`, or nothing: the feature is off for a tenant that has none. */
	| 'optional'
	/** One for the whole platform. */
	| 'platform'
	/** One KV namespace, with the tenant's keys under `t:<id>:`. */
	| 'kv'
	/** One queue, with the tenant on every message. */
	| 'queue'
	/** One rate limiter, with the tenant in every key. */
	| 'limiter'
	/** From the tenant's brand, unless `<NAME>__<SUFFIX>` says otherwise (local stack). */
	| ((brand: Brand, env: BrandEnv) => string | undefined);

const slash = (url: string): string => `${url.replace(/\/$/, '')}/`;

const originList = (brand: Brand, env: BrandEnv): string =>
	env === 'production' ? `*.${brand.hosts.zone},https://${brand.hosts.zone}` : `*.${env}.${brand.hosts.zone}`;

function logoutUrls(brand: Brand, env: BrandEnv): string {
	const { auth, apps } = brand.hosts;
	const hops: [string | undefined, string][] = [
		[auth.profile[env], '/logout'],
		[auth.admin[env], '/logout'],
		[apps.videos?.[env], '/api/auth/logout'],
		[apps.contentAdmin?.[env], '/api/auth/logout'],
		[apps.www?.[env], '/auth/logout'],
		[apps.cms?.[env], '/sso/logout'],
	];
	return hops.flatMap(([origin, path]) => (origin ? [origin + path] : [])).join(',');
}

export const BINDING_RULES: Readonly<Record<string, Rule>> = {
	// Databases
	AUTH_DB: 'own',
	AUDIT_DB: 'own',
	// Secrets: one tenant's leaked key must not open another
	SESSION_SECRET: 'own',
	CLIENT_SECRET_SALT: 'own',
	KEY_ENCRYPTION_MASTER_KEY: 'own',
	PROFILE_DATA_KEY: 'own',
	ADMIN_CLIENT_SECRET: 'own',
	// Features a tenant has only when it has its own value. Counters must never stop a sign-in, so a tenant without its own has none
	AUTH_ANALYTICS: 'optional',
	ABUSE_EVENTS: 'optional',
	RESEND_API_KEY: 'optional',
	BOOTSTRAP_ADMIN_EMAILS: 'optional',
	TURNSTILE_SITE_KEY: 'optional',
	TURNSTILE_SECRET: 'optional',
	ANDROID_APP_CERTS: 'optional',
	WEBAUTHN_RP_ID: 'optional',
	DEVICE_ACTIVATE_URL: 'optional',
	SITES_CLIENT_ID: 'optional',
	SITES_REGISTRY_URL: 'optional',
	AGENT_ACCESS: 'optional',
	AGENT_CLIENT_IDS: 'optional',
	AGENT_MCP_CLIENT_ID: 'optional',
	AGENT_RESOURCES: 'optional',
	ACCOUNT_EVENTS: 'optional',
	ACCOUNT_EVENT_WEBHOOK_URLS: 'optional',
	AUDIT_WEBHOOK_URL: 'optional',
	AUDIT_WEBHOOK_SECRET: 'optional',
	PREVIEW_WEB_CLIENT_ID: 'optional',
	PREVIEW_WORKERS_SUBDOMAIN: 'optional',
	ADMIN_CLIENT_ID: 'optional',
	OAUTH_CLIENT_ID: 'optional',
	VIDEOS_ADMIN_API_URL: 'optional',
	CF_WEB_ANALYTICS_TOKEN: 'optional',
	// Shared storage with the tenant in every key or message
	AUTH_STORAGE: 'kv',
	TOKEN_REVOCATIONS: 'kv',
	AUTH_THEMES: 'kv',
	AUDIT_QUEUE: 'queue',
	MODERATION_QUEUE: 'queue',
	ACCOUNT_EVENTS_QUEUE: 'queue',
	TOKEN_LIMITER: 'limiter',
	TOKEN_CLIENT_LIMITER: 'limiter',
	SEND_CODE_LIMITER: 'limiter',
	ADMIN_LIMITER: 'limiter',
	ADMIN_SENSITIVE_LIMITER: 'limiter',
	PASSWORD_IP_LIMITER: 'limiter',
	PASSWORD_EMAIL_LIMITER: 'limiter',
	NATIVE_PASSKEY_LIMITER: 'limiter',
	BIRTH_DATE_LIMITER: 'limiter',
	ACCOUNT_DELETION_LIMITER: 'limiter',
	// Addresses, from the brand
	OPENAUTH_ISSUER: (b, e) => b.hosts.auth.issuer[e],
	AUTH_SERVER_URL: (b, e) => b.hosts.auth.issuer[e],
	PROFILE_APP_URL: (b, e) => b.hosts.auth.profile[e] && slash(b.hosts.auth.profile[e]!),
	SIGN_IN_FALLBACK_URL: (b, e) => {
		const url = b.hosts.apps.videos?.[e] ?? b.hosts.auth.profile[e];
		return url && slash(url);
	},
	VIDEOS_API_URL: (b, e) => b.hosts.videosApi?.[e],
	ALLOWED_ORIGINS: originList,
	FRONTCHANNEL_LOGOUT_URLS: logoutUrls,
	PROFILE_CLIENT_ID: (b) => b.clients.profile,
	// The platform's own
	APP_CONFIG: 'platform', // maintenance mode
	ASSETS: 'platform',
	CF_VERSION_METADATA: 'platform',
	ENVIRONMENT: 'platform',
	APP_ENV: 'platform',
	MODE: 'platform',
	LOG_LEVEL: 'platform',
	AUDIT_SAMPLE: 'platform',
	TURNSTILE_MODE: 'platform',
	PASSKEY_PROMPT: 'platform',
	ACCESS_TOKEN_TTL: 'platform',
	REFRESH_TOKEN_TTL: 'platform',
	INVITE_TTL_DAYS: 'platform',
	CLIENT_REGISTRY_MODE: 'platform',
	SIGNING_KEY_ROTATION_SCHEDULE: 'platform',
	ERRORS_INGEST_URL: 'platform',
	INTERNAL_API_KEY: 'platform',
	BOT_BYPASS_SECRET: 'platform',
	E2E_CODE_SINK_SECRET: 'platform',
	E2E_DISPOSABLE_DELETE: 'platform',
	E2E_RUN_USERS: 'platform',
	TEST_PROMOTE_SECRET: 'platform',
};

/** Profile and the accounts admin both call their own address APP_URL. */
export type TenantAppName = 'auth' | 'profile' | 'admin';

/** Which of the brand's environments this Worker runs in: its own variable, else (the accounts admin has none) the issuer it uses. */
function brandEnv(env: Record<string, unknown>): BrandEnv {
	const said = env.ENVIRONMENT ?? env.APP_ENV;
	if (said === 'qa' || said === 'stage' || said === 'production') return said;
	const issuer = env.OPENAUTH_ISSUER ?? env.AUTH_SERVER_URL;
	return issuerEnvironment(urlHostname(typeof issuer === 'string' ? issuer : undefined) ?? '', getTenant(DEFAULT_TENANT_ID).brand) ?? 'production';
}

const prefixOf = (tenant: Tenant): string => `t:${tenant.id}:`;

function tenantKv(kv: KVNamespace, tenant: Tenant): KVNamespace {
	const prefix = prefixOf(tenant);
	const own = (key: string) => prefix + key;
	/** A read of many keys answers a Map by key: the caller's own names again. */
	const many = async (read: Promise<Map<string, unknown>>) => new Map([...(await read)].map(([k, v]) => [k.slice(prefix.length), v]));
	const read =
		(method: 'get' | 'getWithMetadata') =>
		(key: string | string[], ...rest: unknown[]) => {
			const call = (k: string | string[]) => (kv[method] as (...a: unknown[]) => Promise<unknown>).call(kv, k, ...rest);
			return Array.isArray(key) ? many(call(key.map(own)) as Promise<Map<string, unknown>>) : call(own(key));
		};
	return {
		get: read('get'),
		getWithMetadata: read('getWithMetadata'),
		put: (key: string, ...rest: unknown[]) => (kv.put as (...a: unknown[]) => Promise<void>).call(kv, own(key), ...rest),
		delete: (key: string) => kv.delete(own(key)),
		list: async (options: KVNamespaceListOptions = {}) => {
			const page = await kv.list({ ...options, prefix: own(options.prefix ?? '') });
			return { ...page, keys: page.keys.map((k) => ({ ...k, name: k.name.slice(prefix.length) })) };
		},
	} as unknown as KVNamespace;
}

const tenantQueue = (queue: Queue, tenant: Tenant): Queue =>
	({
		send: (body: unknown, options?: QueueSendOptions) => queue.send(wrapMessage(tenant.id, body), options),
		sendBatch: (messages: Iterable<MessageSendRequest>, options?: QueueSendBatchOptions) =>
			queue.sendBatch(
				[...messages].map((m) => ({ ...m, body: wrapMessage(tenant.id, m.body) })),
				options
			),
	}) as Queue;

const tenantLimiter = (limiter: RateLimit, tenant: Tenant): RateLimit =>
	({ limit: ({ key }: RateLimitOptions) => limiter.limit({ key: prefixOf(tenant) + key }) }) as RateLimit;

const views = new WeakMap<object, Map<string, object>>();

/** The tenant's view of `env`. The default tenant's is `env` itself. */
export function tenantEnv<E extends object>(env: E, tenant: Tenant, app: TenantAppName = 'auth'): E {
	if (tenant.id === DEFAULT_TENANT_ID) return env;
	const cached = views.get(env) ?? new Map<string, object>();
	views.set(env, cached);
	const cacheKey = `${app}:${tenant.id}`;
	if (!cached.has(cacheKey)) cached.set(cacheKey, buildView(env as Record<string, unknown>, tenant, app));
	return cached.get(cacheKey) as E;
}

function buildView(env: Record<string, unknown>, tenant: Tenant, app: TenantAppName): object {
	const made = new Map<string, unknown>();
	const missing = (name: string) => new Error(`Tenant "${tenant.id}" has no ${name}__${tenant.bindingSuffix}`);

	const resolve = (name: string): unknown => {
		const own = env[`${name}__${tenant.bindingSuffix}`];
		if (name === 'APP_URL') {
			return own ?? tenant.brand.hosts.auth[app === 'admin' ? 'admin' : 'profile'][brandEnv(env)];
		}
		const rule = BINDING_RULES[name];
		const base = env[name];
		if (rule === undefined) {
			if (base === undefined) return undefined;
			throw new Error(`Binding ${name} has no tenant rule (packages/tenancy/src/bindings.ts)`);
		}
		if (typeof rule === 'function') {
			const value = own ?? rule(tenant.brand, brandEnv(env));
			if (value === undefined && (name === 'OPENAUTH_ISSUER' || name === 'AUTH_SERVER_URL') && base !== undefined) throw missing(name);
			return value;
		}
		switch (rule) {
			case 'own':
				if (own === undefined && base !== undefined) throw missing(name);
				return own;
			case 'optional':
				return own;
			case 'platform':
				return base;
			case 'kv':
				return base && tenantKv(base as KVNamespace, tenant);
			case 'queue':
				return base && tenantQueue(base as Queue, tenant);
			case 'limiter':
				return base && tenantLimiter(base as RateLimit, tenant);
		}
	};

	return new Proxy(env, {
		get(_target, prop) {
			if (typeof prop !== 'string') return undefined;
			// A binding of another tenant, asked for by its full name
			if (prop.includes('__')) return undefined;
			if (!made.has(prop)) made.set(prop, resolve(prop));
			return made.get(prop);
		},
		has: (_target, prop) => typeof prop === 'string' && !prop.includes('__') && (prop in env || prop in BINDING_RULES),
		set() {
			throw new TypeError("A tenant's bindings can't be changed");
		},
		// `{ ...env }` would read every binding: list only the ones this tenant can have
		ownKeys: () => Object.keys(env).filter((k) => !k.includes('__')),
		getOwnPropertyDescriptor: (_target, prop) =>
			typeof prop === 'string' && !prop.includes('__') && prop in env ? { configurable: true, enumerable: true, get: () => (made.has(prop) ? made.get(prop) : resolve(prop)) } : undefined,
	});
}
