/**
 * Deep health check (`GET /health?deep=1`) for release smoke tests.
 *
 * Proves the deployed version has the bindings it needs: the 2026-11-07 incident
 * deployed a config without Secrets Store bindings, and registration only failed
 * when a user tried it. Reports pass/fail booleans plus the environment name and
 * issuer (already public via /.well-known metadata); never secret values or errors.
 *
 * `email:resend` asks Resend whether RESEND_API_KEY is accepted (email/resend-key.ts):
 * a bound but revoked key once passed every release check (#226).
 */
import { BRAND, type Brand } from '../../../packages/ui/src/brand/index.ts';
import { isProfileKey } from './birth-date/key';
import { logger } from './logger';
import { verifyResendKey } from './email/resend-key';

export const RATE_LIMIT_BINDINGS = [
	'PASSWORD_IP_LIMITER',
	'PASSWORD_EMAIL_LIMITER',
	'TOKEN_LIMITER',
	'TOKEN_CLIENT_LIMITER',
	'SEND_CODE_LIMITER',
	'ADMIN_LIMITER',
	'ADMIN_SENSITIVE_LIMITER',
	'NATIVE_PASSKEY_LIMITER',
	'BIRTH_DATE_LIMITER',
	'ACCOUNT_DELETION_LIMITER',
] as const;

export const REQUIRED_SECRETS = ['CLIENT_SECRET_SALT', 'KEY_ENCRYPTION_MASTER_KEY', 'RESEND_API_KEY', 'SESSION_SECRET'] as const;

const CHECK_TIMEOUT_MS = 3000;

/**
 * Resolves a secret binding without utils/secrets' module-level cache, so a
 * binding that stopped resolving is reported even in a warm isolate.
 */
async function secretValue(binding: unknown): Promise<string> {
	if (typeof binding === 'string') return binding;
	if (binding && typeof (binding as { get?: unknown }).get === 'function') {
		return (await (binding as { get: () => Promise<string> }).get()) || '';
	}
	return '';
}

const secretResolves = async (binding: unknown): Promise<boolean> => (await secretValue(binding)).length > 0;

async function probe(name: string, fn: () => Promise<boolean>): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
		});
		return await Promise.race([fn(), timeout]);
	} catch (error) {
		logger.warn('Deep health check failed', { check: name, error: error instanceof Error ? error.message : String(error) });
		return false;
	} finally {
		clearTimeout(timer);
	}
}

export interface DeepHealth {
	status: 'ok' | 'degraded';
	environment: string | null;
	issuer: string | null;
	/** Worker version that served this request (release smoke checks the candidate). */
	version: string | null;
	checks: Record<string, boolean>;
}

export async function deepHealth(env: Env, brand: Brand = BRAND, fetchImpl: typeof fetch = fetch): Promise<DeepHealth> {
	const raw = env as unknown as Record<string, unknown>;
	const issuer = typeof env.OPENAUTH_ISSUER === 'string' ? env.OPENAUTH_ISSUER : null;
	const environment = typeof env.ENVIRONMENT === 'string' ? env.ENVIRONMENT : null;

	const entries: [string, Promise<boolean>][] = [
		[
			'config',
			probe('config', async () => {
				if (!issuer || !environment) return false;
				const url = new URL(issuer);
				if (environment === 'development') return true;
				return url.protocol === 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1';
			}),
		],
		['d1', probe('d1', async () => (await env.AUTH_DB.prepare('SELECT 1 AS ok').first<{ ok: number }>())?.ok === 1)],
		[
			'kv',
			probe('kv', async () => {
				await env.AUTH_STORAGE.get('health:probe');
				return true;
			}),
		],
		['queue', probe('queue', async () => typeof env.AUDIT_QUEUE?.send === 'function')],
		// Every rate limit is a Workers Rate Limiting binding (AU-1, AU-2); a deploy
		// that lost one must not pass the release smoke
		[
			'ratelimit',
			probe(
				'ratelimit',
				async () => RATE_LIMIT_BINDINGS.every((name) => typeof (raw[name] as RateLimit | undefined)?.limit === 'function')
			),
		],
		// Unexpected errors reach the videos admin Errors page (#341): the ingest URL is set and its key
		// resolves. A deploy without them must not pass the release smoke (errors would be invisible).
		[
			'errorReporting',
			probe('errorReporting', async () => {
				if (environment === 'development' || !brand.services.errorsIngest) return true;
				return typeof raw.ERRORS_INGEST_URL === 'string' && raw.ERRORS_INGEST_URL.startsWith('https://') && (await secretResolves(raw.INTERNAL_API_KEY));
			}),
		],
		// Encrypts dates of birth: exactly 32 bytes, or nothing is saved or read (birth-date/key.ts). Yes or no only.
		['secret:PROFILE_DATA_KEY', probe('secret:PROFILE_DATA_KEY', async () => environment === 'development' || isProfileKey(await secretValue(raw.PROFILE_DATA_KEY)))],
		// Resend accepts the key (full-access or send-only); a revoked key fails the release
		// smoke before promotion. Local dev runs on placeholder keys and is not asked.
		[
			'email:resend',
			probe(
				'email:resend',
				async () => environment === 'development' || (await verifyResendKey(await secretValue(raw.RESEND_API_KEY), fetchImpl)) === 'accepted'
			),
		],
		...REQUIRED_SECRETS.map(
			(name) => [`secret:${name}`, probe(`secret:${name}`, () => secretResolves(raw[name]))] as [string, Promise<boolean>]
		),
	];

	const checks: Record<string, boolean> = {};
	for (const [name, result] of entries) checks[name] = await result;
	const status = Object.values(checks).every(Boolean) ? 'ok' : 'degraded';
	const version = (env as unknown as { CF_VERSION_METADATA?: { id?: string } }).CF_VERSION_METADATA?.id ?? null;
	return { status, environment, issuer, version, checks };
}
