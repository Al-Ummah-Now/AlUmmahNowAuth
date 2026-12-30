/**
 * The one way Auth emails an account address: codes, invites, sign-in links, notices, setup links.
 * Test addresses get no real email: sinkDecision (utils/e2e-sink.ts) says which address counts as
 * one and where; every kind of email follows it. Only this file may import ../email (a test checks).
 */
import type { SendEmailOptions } from '../email';
import { SINK_TTL_SECONDS, sinkDecision, type E2ESinkEnv, type SinkDecision } from '../utils/e2e-sink';

export type Delivery =
	/** Handed to the email service */
	| { via: 'email'; success: boolean; emailId?: string }
	/** A test address: not mailed; what a test reads back is in KV */
	| { via: 'sink' }
	/** A test address whose sink is unavailable (warned): not mailed, not kept */
	| { via: 'unavailable' };

export interface AuthEmail {
	to: string;
	/** What a test reads back instead of the email (a code, a link). Notices have nothing to keep. */
	keep?: { key: string; value: Record<string, unknown> };
	/** The address's decision, when the caller already needed it */
	decision?: SinkDecision;
	/** Makes the email; only called for one that is really sent */
	build: () => Promise<Omit<SendEmailOptions, 'to'>> | Omit<SendEmailOptions, 'to'>;
}

/** Sends one email, or keeps it back for a test address. Throws what building or sending it throws. */
export async function sendAuthEmail(env: E2ESinkEnv, { to, keep, decision, build }: AuthEmail): Promise<Delivery> {
	const via = decision ?? (await sinkDecision(env, to));
	if (via === 'unavailable') return { via };
	if (via === 'sink') {
		if (keep) await env.AUTH_STORAGE.put(keep.key, JSON.stringify({ ...keep.value, at: Date.now() }), { expirationTtl: SINK_TTL_SECONDS });
		return { via };
	}
	const [{ default: SendEmail }, email] = await Promise.all([import('../email'), build()]);
	const { success, emailId } = await SendEmail({ ...email, to });
	return { via, success, emailId };
}
