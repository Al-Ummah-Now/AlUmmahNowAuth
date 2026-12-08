/**
 * Why a verification code was not sent: the address, or us (#226).
 *
 * Only a rejected address is the user's to fix ("Check the address"). A revoked
 * RESEND_API_KEY, a Resend outage, a timeout or a missing secret is ours: the page
 * says so, and an admin gets a needs-action item (handlers/auth-handlers.ts).
 *
 * SendEmail (email.ts) throws `Invalid email address` before calling Resend, and
 * otherwise an Error whose `cause` is Resend's error (`statusCode`, `name`) or the
 * exception the SDK threw.
 */

export type DeliveryFailureReason =
	/** The address itself: malformed, or Resend refused it (422, or 400 not about the key) */
	| 'address'
	/** RESEND_API_KEY is not bound or empty */
	| 'missing-key'
	/** Resend refused the key: revoked, deleted, or without sending access (401/403) */
	| 'key-rejected'
	/** Resend's rate limit or daily quota (429) */
	| 'rate-limited'
	/** Resend failed (5xx) */
	| 'provider-error'
	/** No answer from Resend: timeout or network */
	| 'network'
	/** Anything else on our side (template, storage) */
	| 'other';

export interface DeliveryFailure {
	reason: DeliveryFailureReason;
	/** Resend's HTTP status, when it answered */
	status: number | null;
	/** Resend's error name (e.g. `validation_error`), never its message (it can quote the address) */
	providerError: string | null;
}

const KEY_MESSAGE = /api key/i;

export function deliveryFailureOf(error: unknown): DeliveryFailure {
	const message = error instanceof Error ? error.message : String(error);
	if (message === 'Invalid email address') return { reason: 'address', status: null, providerError: null };
	if (/^Missing required secret: RESEND_API_KEY/.test(message)) return { reason: 'missing-key', status: null, providerError: null };

	const cause = error instanceof Error ? (error.cause as { statusCode?: unknown; name?: unknown; message?: unknown } | undefined) : undefined;
	const status = typeof cause?.statusCode === 'number' ? cause.statusCode : null;
	const providerError = typeof cause?.name === 'string' ? cause.name : null;
	const providerMessage = typeof cause?.message === 'string' ? cause.message : '';
	const of = (reason: DeliveryFailureReason): DeliveryFailure => ({ reason, status, providerError });

	if (status === 401 || status === 403 || providerError === 'invalid_api_key' || providerError === 'missing_api_key' || providerError === 'restricted_api_key') {
		return of('key-rejected');
	}
	if (status === 400 && KEY_MESSAGE.test(providerMessage)) return of('key-rejected');
	if (status === 422 || status === 400) return of('address');
	if (status === 429 || providerError === 'rate_limit_exceeded' || providerError === 'daily_quota_exceeded') return of('rate-limited');
	if ((status !== null && status >= 500) || providerError === 'internal_server_error') return of('provider-error');
	// The SDK reports a fetch that threw as application_error with no status
	if (providerError === 'application_error' || (cause instanceof Error && status === null)) return of('network');
	return of(cause === undefined ? 'other' : 'provider-error');
}
