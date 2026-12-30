/**
 * Why a verification code was not sent: the address, or us (#226).
 *
 * Only a rejected address is the user's to fix ("Check the address"). A revoked
 * RESEND_API_KEY, a sender Resend refuses, a Resend outage, a timeout, a missing
 * secret or a bad request of ours is ours: the page says so, and an admin gets a
 * needs-action item (codes: handlers/auth-handlers.ts; every other email: email/send.ts).
 *
 * SendEmail (email.ts) throws `Invalid email address` before calling Resend, and
 * otherwise an Error whose `cause` is Resend's error body (`statusCode`, `name`,
 * `message`, see https://resend.com/docs/api-reference/errors) or the exception
 * the SDK threw.
 */

export type DeliveryFailureReason =
	/** The address itself: malformed, or Resend refused the recipient (422/400 `validation_error`) */
	| 'address'
	/** RESEND_API_KEY is not bound or empty */
	| 'missing-key'
	/** Resend refused the key: invalid, deleted, not active or suspended */
	| 'key-rejected'
	/** Resend refused our sender or account: unverified domain, testing-only account (403 `validation_error`) */
	| 'sender'
	/** Resend's rate limit or sending quota (429) */
	| 'rate-limited'
	/** Resend failed (5xx) */
	| 'provider-error'
	/** No answer from Resend: timeout or network */
	| 'network'
	/** Anything else on our side: a request Resend found malformed (missing field, attachment), template, storage */
	| 'other';

export interface DeliveryFailure {
	reason: DeliveryFailureReason;
	/** Resend's HTTP status, when it answered */
	status: number | null;
	/** Resend's error name (e.g. `validation_error`), never its message (it can quote the address) */
	providerError: string | null;
}

/** What an admin sees for each failure (needs-action item title). */
export const DELIVERY_FAILURE_TITLES: Record<DeliveryFailureReason, string> = {
	address: 'the address is malformed or Resend refuses it',
	'missing-key': 'RESEND_API_KEY is not bound',
	'key-rejected': 'Resend rejects RESEND_API_KEY (invalid, revoked, inactive or suspended)',
	sender: 'Resend refuses our sender (from domain not verified, or the account can only send test emails)',
	'rate-limited': 'Resend is rate-limiting our account (rate limit or sending quota)',
	'provider-error': 'Resend is failing (5xx)',
	network: 'Resend does not answer (timeout or network)',
	other: 'the send request failed on our side (Resend found it malformed, or the email could not be built)',
};

/** The reason in one line, for an admin: never the address, Resend's message or the key. */
export const deliveryFailureText = ({ reason, status, providerError }: DeliveryFailure): string => [reason, ...(status ? [`HTTP ${status}`] : []), ...(providerError ? [providerError] : [])].join(', ');

const KEY_ERRORS = new Set(['missing_api_key', 'invalid_api_key', 'restricted_api_key', 'suspended_api_key']);
const QUOTA_ERRORS = new Set(['rate_limit_exceeded', 'daily_quota_exceeded', 'monthly_quota_exceeded']);
const KEY_MESSAGE = /api key/i;
/** A 400 validation_error about the recipient (Resend names the field: "Invalid `to` field") */
const RECIPIENT_MESSAGE = /`to`|\brecipient/i;

export function deliveryFailureOf(error: unknown): DeliveryFailure {
	const message = error instanceof Error ? error.message : String(error);
	if (message === 'Invalid email address') return { reason: 'address', status: null, providerError: null };
	if (/^Missing required secret: RESEND_API_KEY/.test(message)) return { reason: 'missing-key', status: null, providerError: null };

	const cause = error instanceof Error ? (error.cause as { statusCode?: unknown; name?: unknown; message?: unknown } | undefined) : undefined;
	const status = typeof cause?.statusCode === 'number' ? cause.statusCode : null;
	const providerError = typeof cause?.name === 'string' ? cause.name : null;
	const providerMessage = typeof cause?.message === 'string' ? cause.message : '';
	const of = (reason: DeliveryFailureReason): DeliveryFailure => ({ reason, status, providerError });

	if (providerError !== null && KEY_ERRORS.has(providerError)) return of('key-rejected');
	if (status === 401 || ((status === 400 || status === 403) && KEY_MESSAGE.test(providerMessage))) return of('key-rejected');
	if (providerError === 'validation_error' && (status === 422 || (status === 400 && RECIPIENT_MESSAGE.test(providerMessage)))) {
		return of('address');
	}
	if (status === 403 || providerError === 'invalid_from_address' || providerError === 'invalid_permission') return of('sender');
	if (status === 429 || (providerError !== null && QUOTA_ERRORS.has(providerError))) return of('rate-limited');
	if ((status !== null && status >= 500) || providerError === 'internal_server_error' || providerError === 'service_unavailable') {
		return of('provider-error');
	}
	// The SDK reports a fetch that threw as application_error with no status
	if (providerError === 'application_error' || (cause instanceof Error && status === null)) return of('network');
	return of('other');
}
