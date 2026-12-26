export const DEFERRED_REVOCATION_DELAY_SECONDS = 900;
export const MAX_DLQ_REPLAYS = 6;
export const MAX_DLQ_DELAY_SECONDS = 6 * 3600;

export interface DeferredKvEntry {
	key: string;
	before: number;
	reason: string;
	updatedAt: number;
	expirationTtl: number;
	signedInAt?: number;
}

export type DeferredRevocationMessage =
	| { type: 'revocation.user'; userId: string; reason: string; now: number; /** Ends what was signed in by `now`, however late it runs. */ pinned?: true; replays?: number }
	| { type: 'revocation.scope'; scopeKey: string; reason: string; now: number; replays?: number }
	| { type: 'revocation.end_all_sessions'; userId: string; now: number; replays?: number }
	| { type: 'revocation.end_one_session'; userId: string; accountSessionId: string; reason: string; now: number; replays?: number }
	| {
			type: 'revocation.sign_out';
			refreshTokens: Array<{ token: string; clientId?: string }>;
			kvEntries: DeferredKvEntry[];
			replays?: number;
	  };

export function isDeferredRevocationMessage(body: unknown): body is DeferredRevocationMessage {
	if (!body || typeof body !== 'object') return false;
	const type = (body as { type?: unknown }).type;
	return (
		type === 'revocation.user'
		|| type === 'revocation.scope'
		|| type === 'revocation.end_all_sessions'
		|| type === 'revocation.end_one_session'
		|| type === 'revocation.sign_out'
	);
}

/**
 * Re-queues or defers work onto MODERATION_QUEUE without spending msg.retry() attempts,
 * so items paused by cf-move freeze() wait safely until bridge-source-queues delivers them.
 */
export async function enqueueDeferredRevocation<T = DeferredRevocationMessage>(
	queue: Pick<Queue<T>, 'send'>,
	message: T,
	delaySeconds = DEFERRED_REVOCATION_DELAY_SECONDS,
): Promise<void> {
	await queue.send(message, { delaySeconds, contentType: 'json' });
}
