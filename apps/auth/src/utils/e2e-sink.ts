/**
 * E2E test support: the email-code sink and the test-route gate.
 * Spec: AlUmmahNow docs/release-pipeline/SPEC.md §9.2.
 *
 * On QA/stage, verification codes for addresses at E2E_EMAIL_DOMAIN are stored in
 * KV instead of being emailed, so E2E tests can read them without a Resend
 * account and without sending real mail. This must be impossible in production;
 * every one of these conditions is required:
 *   1. recipient domain is exactly E2E_EMAIL_DOMAIN (no MX record: undeliverable anyway)
 *   2. ENVIRONMENT is development, qa or stage
 *   3. the E2E_CODE_SINK_SECRET binding resolves (never bound in prod; CI config check)
 *   4. the issuer is not the production issuer
 */
import { BRAND, urlHostname } from '../../../../packages/ui/src/brand/index.ts';
import { logger } from '../logger';

export const E2E_EMAIL_DOMAIN = BRAND.hosts.e2eEmailDomain;
export const E2E_SECRET_HEADER = 'X-E2E-Secret';
export const SINK_TTL_SECONDS = 600;
const PRODUCTION_ISSUER_HOST = urlHostname(BRAND.hosts.auth.issuer.production);
const SINK_ENVIRONMENTS = new Set(['development', 'qa', 'stage']);

export interface E2ESinkEnv {
	ENVIRONMENT?: string;
	OPENAUTH_ISSUER?: string;
	E2E_CODE_SINK_SECRET?: unknown;
	AUTH_STORAGE: KVNamespace;
}

export const sinkKey = (email: string) => `test:email:${email.toLowerCase()}`;

const SINK_SECRET_BINDING = 'E2E_CODE_SINK_SECRET';

type Resolved = { secret: string; bound: boolean; reason?: string };

/**
 * Resolves a plain-string or Secrets Store binding. A Secrets Store lookup that
 * throws is tried once more (a transient failure); `reason` says why there is
 * no secret when the binding exists. Never returns or logs the value elsewhere.
 */
async function resolveSecret(binding: unknown): Promise<Resolved> {
	if (typeof binding === 'string') return { secret: binding, bound: true, reason: binding ? undefined : 'empty' };
	if (!binding || typeof (binding as { get?: unknown }).get !== 'function') return { secret: '', bound: false };
	let reason = 'empty';
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const secret = (await (binding as { get: () => Promise<string> }).get()) || '';
			if (secret) return { secret, bound: true };
			return { secret: '', bound: true, reason: 'empty' };
		} catch (error) {
			reason = error instanceof Error ? error.message : String(error);
		}
	}
	return { secret: '', bound: true, reason };
}

/** A bound secret that did not resolve: always worth a warning (binding name and reason, never the value). */
function warnUnresolved(resolved: Resolved, where: string): void {
	if (resolved.bound && !resolved.secret) {
		logger.warn(`E2E test support is off for this request: the ${SINK_SECRET_BINDING} binding did not resolve (${where})`, {
			binding: SINK_SECRET_BINDING,
			reason: resolved.reason,
		});
	}
}

function isNonProductionEnv(env: Pick<E2ESinkEnv, 'ENVIRONMENT' | 'OPENAUTH_ISSUER'>): boolean {
	if (!env.ENVIRONMENT || !SINK_ENVIRONMENTS.has(env.ENVIRONMENT)) return false;
	try {
		// No production host to compare with: fail closed
		return !!PRODUCTION_ISSUER_HOST && new URL(env.OPENAUTH_ISSUER ?? '').hostname !== PRODUCTION_ISSUER_HOST;
	} catch {
		return false;
	}
}

/** The secret, when test support is enabled in this deployment; otherwise ''. */
async function testSecret(env: Omit<E2ESinkEnv, 'AUTH_STORAGE'>, where: string): Promise<string> {
	if (!isNonProductionEnv(env)) return '';
	const resolved = await resolveSecret(env.E2E_CODE_SINK_SECRET);
	warnUnresolved(resolved, where);
	return resolved.secret;
}

export function isE2EAddress(email: string): boolean {
	const at = email.lastIndexOf('@');
	return at > 0 && email.slice(at + 1).toLowerCase() === E2E_EMAIL_DOMAIN;
}

/**
 * Where a code (or link) for `email` goes:
 * - 'sink': an E2E address on QA/stage with the secret: stored for the test, not emailed;
 * - 'email': every other address, production, and deployments with no secret bound at all;
 * - 'unavailable': an E2E address on QA/stage whose bound secret did not resolve. Fail closed:
 *   never mailed (the domain has no MX, so the code would just vanish) and never sinked; the
 *   caller reports "code not sent", so the test fails with that instead of waiting on an empty sink.
 */
export type SinkDecision = 'sink' | 'email' | 'unavailable';

export async function sinkDecision(env: E2ESinkEnv, email: string): Promise<SinkDecision> {
	if (!isE2EAddress(email) || !isNonProductionEnv(env)) return 'email';
	const resolved = await resolveSecret(env.E2E_CODE_SINK_SECRET);
	if (resolved.secret) return 'sink';
	if (!resolved.bound) return 'email';
	warnUnresolved(resolved, 'code not sent');
	return 'unavailable';
}

export async function storeSinkCode(env: E2ESinkEnv, email: string, code: string): Promise<void> {
	await env.AUTH_STORAGE.put(sinkKey(email), JSON.stringify({ code, at: Date.now() }), {
		expirationTtl: SINK_TTL_SECONDS,
	});
}

export function constantTimeEqual(a: string, b: string): boolean {
	const enc = new TextEncoder();
	const x = enc.encode(a);
	const y = enc.encode(b);
	let diff = x.length ^ y.length;
	for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
	return diff === 0;
}

/**
 * Gate for every /test/* route: test support must be enabled in this deployment
 * and the request must carry the secret. Callers answer 404 when false, so the
 * routes are not discoverable.
 */
export async function isAuthorizedTestRequest(env: E2ESinkEnv, request: Request): Promise<boolean> {
	const expected = await testSecret(env, 'test route');
	if (!expected) return false;
	const provided = request.headers.get(E2E_SECRET_HEADER) ?? '';
	return constantTimeEqual(provided, expected);
}

// ------------------------------------------------------------ E2E run accounts

/**
 * Accounts an E2E CI run registers for itself and deletes when it ends:
 * e2e+<run id>-<attempt>-<name>@<E2E_EMAIL_DOMAIN> (AlUmmahNow apps/web/e2e,
 * apps/admin-web/e2e, the release suite). routes/test-run-users.ts deletes them.
 */
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const RUN_USER_EMAIL = new RegExp(`^e2e\\+\\d{1,20}-\\d{1,3}-[a-z0-9][a-z0-9-]{0,62}@${escapeRegExp(E2E_EMAIL_DOMAIN)}$`);

export function isRunUserEmail(email: string): boolean {
	return RUN_USER_EMAIL.test(email);
}

/** The flag value that turns the run-account support on (wrangler vars, QA and stage only). */
export const RUN_USERS_FLAG = 'enabled';

export interface RunUsersEnv extends E2ESinkEnv {
	/** "enabled" on QA and stage (wrangler vars); never set in production (release check + test). */
	E2E_RUN_USERS?: string;
	TEST_PROMOTE_SECRET?: string;
}

/**
 * Run-account support (the provisioning marker and the /test/run-users routes)
 * needs ALL of: the E2E_RUN_USERS flag, a non-production environment and issuer,
 * the E2E_CODE_SINK_SECRET binding and the TEST_PROMOTE_SECRET secret.
 */
export async function runUsersEnabled(env: Omit<RunUsersEnv, 'AUTH_STORAGE'>): Promise<boolean> {
	if (env.E2E_RUN_USERS !== RUN_USERS_FLAG) return false;
	if (typeof env.TEST_PROMOTE_SECRET !== 'string' || env.TEST_PROMOTE_SECRET.length < 16) return false;
	return (await testSecret(env, 'run accounts')) !== '';
}

/** users.metadata key the provisioning path sets; only accounts carrying it can be deleted by the run routes. */
export const RUN_USER_MARKER = 'e2eRun';

/**
 * Called right after a registration (or an invite, or an admin) creates an account: a run
 * address on a deployment with run-account support gets the marker. Never throws.
 */
export async function markRunUser(
	env: RunUsersEnv,
	db: D1Database | undefined,
	user: { id: string; email: string },
	via: 'e2e-sink-registration' | 'invite' | 'admin-create' = 'e2e-sink-registration'
): Promise<boolean> {
	try {
		if (!db || !isRunUserEmail(user.email.toLowerCase()) || !(await runUsersEnabled(env))) return false;
		const marker = JSON.stringify({ via, at: Date.now() });
		await db
			.prepare(`UPDATE users SET metadata = json_set(coalesce(metadata, '{}'), '$.${RUN_USER_MARKER}', json(?)) WHERE id = ?`)
			.bind(marker, user.id)
			.run();
		return true;
	} catch {
		return false;
	}
}
