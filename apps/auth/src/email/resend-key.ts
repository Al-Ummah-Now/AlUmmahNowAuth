/**
 * Is RESEND_API_KEY accepted by Resend? (#226)
 *
 * A bound but revoked key passed every release check: /health?deep=1 only proved
 * the binding resolves, and stage E2E uses the code sink. This asks Resend itself,
 * without sending an email and without the key leaving the request header:
 *
 *   GET https://api.resend.com/domains
 *   - 200                         full-access key: accepted
 *   - 401 `restricted_api_key`    send-only key (it may only send): accepted
 *   - any other 400/401/403       revoked, deleted, inactive or malformed key: rejected
 *     (an invalid key answers 400 `validation_error` "API key is invalid" here, an
 *     inactive one 403 `restricted_api_key` "API key is not active")
 *   - 429, 5xx, timeout, network  unknown: nothing was proven either way
 *
 * A read can never send, so a bug here cannot email anybody. Verdicts are cached per
 * isolate (by a SHA-256 of the key, never the key) so health polling does not use up
 * the team's Resend rate limit: accepted for 5 minutes, rejected for 1 minute, and an
 * unknown answer is not cached, so the next check asks again.
 */
import { logger } from '../logger';

export type ResendKeyVerdict = 'accepted' | 'rejected' | 'unknown';

export const RESEND_KEY_PROBE_URL = 'https://api.resend.com/domains';
const PROBE_TIMEOUT_MS = 2500;
const TTL_MS: Record<ResendKeyVerdict, number> = { accepted: 5 * 60_000, rejected: 60_000, unknown: 0 };

let cached: { digest: string; verdict: ResendKeyVerdict; until: number } | null = null;

/** Exposed for tests. */
export function resetResendKeyCache(): void {
	cached = null;
}

async function digestOf(apiKey: string): Promise<string> {
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));
	return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The verdict for one answer of GET /domains. Pure; exported for tests. */
export function verdictOf(status: number, errorName: string | undefined): ResendKeyVerdict {
	if (status >= 200 && status < 300) return 'accepted';
	// Only 401: Resend uses 403 `restricted_api_key` for "API key is not active" (a deleted or revoked key)
	if (status === 401 && errorName === 'restricted_api_key') return 'accepted';
	if (status === 400 || status === 401 || status === 403) return 'rejected';
	return 'unknown';
}

export async function verifyResendKey(
	apiKey: string,
	fetchImpl: typeof fetch = fetch,
	now: () => number = Date.now
): Promise<ResendKeyVerdict> {
	if (!apiKey.trim()) return 'rejected';
	const digest = await digestOf(apiKey);
	if (cached && cached.digest === digest && now() < cached.until) return cached.verdict;

	let verdict: ResendKeyVerdict = 'unknown';
	let status: number | null = null;
	let errorName: string | undefined;
	try {
		const res = await fetchImpl(RESEND_KEY_PROBE_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		status = res.status;
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { name?: unknown } | null;
			errorName = typeof body?.name === 'string' ? body.name : undefined;
		} else {
			await res.body?.cancel();
		}
		verdict = verdictOf(res.status, errorName);
	} catch (error) {
		logger.warn('Resend key check could not reach Resend', { error: error instanceof Error ? error.name : 'unknown' });
	}

	// Status and Resend's error name only: never the key or its digest
	if (verdict === 'rejected') logger.error('Resend rejected RESEND_API_KEY', { status, providerError: errorName ?? null });
	else if (verdict === 'unknown' && status !== null) logger.warn('Resend key check inconclusive', { status, providerError: errorName ?? null });

	cached = TTL_MS[verdict] > 0 ? { digest, verdict, until: now() + TTL_MS[verdict] } : null;
	return verdict;
}
