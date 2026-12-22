import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { logger } from '../logger';

/**
 * The base issuer handles an unexpected /authorize error itself, redirecting
 * with server_error before the enterprise onServerError hook sees it. Observe
 * the existing read for this request only. A cache hit needs no index read.
 */
export function observeAuthorization(storage: StorageAdapter, requestId: string) {
	const atomic = storage.atomic;
	let indexRead = 'not_observed';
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
		logFailure(response: Response) {
			if (response.status !== 302) return;
			const location = response.headers.get('Location');
			if (!location || !URL.canParse(location) || new URL(location).searchParams.get('error') !== 'server_error') return;
			// A failed read is evidence, not necessarily the cause of the redirect.
			logger.error('Authorization failed', {
				requestId, route: '/authorize', category: 'server_error', httpStatus: response.status, encryptionIndexRead: indexRead,
			});
		},
	};
}
