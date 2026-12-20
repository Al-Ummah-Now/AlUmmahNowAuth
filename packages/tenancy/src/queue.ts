/** Queues are shared by the tenants: each message says whose it is. The default tenant's stay as they always were. */
import { DEFAULT_TENANT_ID, type TenantId } from './registry.ts';

const MARK = '__tenant';

interface Wrapped {
	[MARK]: TenantId;
	body: unknown;
}

export const wrapMessage = (tenant: TenantId, body: unknown): unknown => (tenant === DEFAULT_TENANT_ID ? body : ({ [MARK]: tenant, body } satisfies Wrapped));

/** A message without a mark (every message sent before tenants) is the default tenant's. */
export function unwrapMessage(message: unknown): { tenant: TenantId; body: unknown } {
	if (message && typeof message === 'object' && typeof (message as Wrapped)[MARK] === 'string') {
		const { [MARK]: tenant, body } = message as Wrapped;
		return { tenant, body };
	}
	return { tenant: DEFAULT_TENANT_ID, body: message };
}

/** A batch split by tenant. Each message keeps its own ack and retry. */
export function splitBatch<T>(batch: MessageBatch<T>): { tenant: TenantId; batch: MessageBatch<T> }[] {
	const groups = new Map<TenantId, Message<T>[]>();
	for (const message of batch.messages) {
		const { tenant, body } = unwrapMessage(message.body);
		const own = tenant === DEFAULT_TENANT_ID ? message : withBody(message, body as T);
		groups.set(tenant, [...(groups.get(tenant) ?? []), own]);
	}
	// One tenant, nothing unwrapped: the batch itself
	if (groups.size <= 1 && (!groups.size || groups.has(DEFAULT_TENANT_ID))) return [{ tenant: DEFAULT_TENANT_ID, batch }];
	return [...groups].map(([tenant, messages]) => ({
		tenant,
		batch: {
			queue: batch.queue,
			metadata: (batch as { metadata?: unknown }).metadata,
			messages,
			ackAll: () => messages.forEach((m) => m.ack()),
			retryAll: (options?: QueueRetryOptions) => messages.forEach((m) => m.retry(options)),
		} as unknown as MessageBatch<T>,
	}));
}

function withBody<T>(message: Message<T>, body: T): Message<T> {
	return {
		id: message.id,
		timestamp: message.timestamp,
		attempts: message.attempts,
		body,
		ack: () => message.ack(),
		retry: (options?: QueueRetryOptions) => message.retry(options),
	} as Message<T>;
}
