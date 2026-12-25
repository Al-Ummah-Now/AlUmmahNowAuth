import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { logger } from '../logger';

const EMAIL = /[^\s"'<>]+@[^\s"'<>]+/g;
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const PEM = /-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g;
/**
 * A JSON parse error quotes the stored text, which can be a key and has quotes itself:
 * nothing after a double quote is kept, nor a name in single quotes.
 */
const QUOTED = /["`][\s\S]*$|(?<!\w)'[^']*(?:'|$)/g;
/** Keys, tokens, codes and ids: a long run without spaces, or a shorter one with a digit. */
const OPAQUE = /\beyJ[\w+/=.-]*|[\w+/=.-]{32,}|(?=[\w+/=.-]*\d)[\w+/=.-]{12,}/g;

/** An error's class and message for the log, with everything that could be a value taken out. */
export function describeError(error: unknown): { errorName: string; errorMessage: string } {
	const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	return {
		errorName: (error instanceof Error ? error.name : typeof error).replace(/[^\w.]/g, '').slice(0, 60),
		errorMessage: text
			.slice(0, 2000)
			.replace(PEM, '[key]')
			.replace(QUOTED, '[value]')
			.replace(URL_LIKE, '[url]')
			.replace(EMAIL, '[email]')
			.replace(OPAQUE, '[value]')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 200),
	};
}

/**
 * The base issuer handles an unexpected /authorize error itself, redirecting
 * with server_error before the enterprise onServerError hook sees it. Observe
 * the existing read for this request only. A cache hit needs no index read.
 */
export function observeAuthorization(storage: StorageAdapter, requestId: string) {
	const atomic = storage.atomic;
	let indexRead = 'not_observed';
	let failure: ReturnType<typeof describeError> | undefined;
	const observed: StorageAdapter = {
		...storage,
		atomic: atomic && {
			...atomic,
			async get(key) {
				if (key[0] !== 'keys:encryption') return atomic.get(key);
				try {
					const index = await atomic.get(key);
					indexRead = !index ? 'missing' : Array.isArray(index.keys) ? 'present' : 'invalid_shape';
					return index;
				} catch (error) {
					indexRead = error instanceof SyntaxError ? 'invalid_json' : 'read_failed';
					throw error;
				}
			},
		},
	};

	return {
		storage: observed,
		/** The issuer's `onFlowError`: the error behind the redirect. */
		onFlowError(error: unknown) {
			failure = describeError(error);
		},
		logFailure(response: Response) {
			if (response.status !== 302) return;
			const location = response.headers.get('Location');
			if (!location || !URL.canParse(location) || new URL(location).searchParams.get('error') !== 'server_error') return;
			// A failed read is evidence, not necessarily the cause of the redirect.
			logger.error('Authorization failed', {
				requestId, route: '/authorize', category: 'server_error', httpStatus: response.status, encryptionIndexRead: indexRead,
				...failure,
			});
		},
	};
}
