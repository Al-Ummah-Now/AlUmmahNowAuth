/**
 * The one way Auth emails an account address: codes, invites, sign-in links, notices, setup links.
 * Test addresses get no real email: sinkDecision (utils/e2e-sink.ts) says which address counts as
 * one and where; every kind of email follows it. An email that fails is one item per kind on the admin
 * Errors page (repeats are counted into it). Only this file may import ../email (a test checks).
 */
import type { SendEmailOptions } from '../email';
import { reportNeedsAction, type ErrorReportEnv } from '../errors/report';
import { SINK_TTL_SECONDS, sinkDecision, type E2ESinkEnv, type SinkDecision } from '../utils/e2e-sink';
import { DELIVERY_FAILURE_TITLES, deliveryFailureOf, deliveryFailureText } from './delivery-failure';

export type Delivery =
	/** Handed to the email service */
	| { via: 'email'; emailId?: string }
	/** A test address: not mailed; what a test reads back is in KV */
	| { via: 'sink' }
	/** A test address whose sink is unavailable (warned): not mailed, not kept */
	| { via: 'unavailable' };

/** The emails reported here, as an admin reads them. */
const KINDS = {
	invite: 'Invites',
	'sign-in-link': 'Sign-in links',
	'passkey-code': 'Passkey codes',
	'passkey-added': '"Passkey added" notices',
	'passkey-removed': '"Passkey removed" notices',
	'passkey-setup-link': 'Passkey setup links',
} as const;
export type EmailKind = keyof typeof KINDS;

export interface AuthEmail {
	to: string;
	/** What a test reads back instead of the email (a code, a link). Notices have nothing to keep. */
	keep?: { key: string; value: Record<string, unknown> };
	/** The address's decision, when the caller already needed it */
	decision?: SinkDecision;
	/** How a failure reaches the admin Errors page; 'caller': the caller reports it itself (sign-up and reset codes) */
	report: { kind: EmailKind; ctx: { waitUntil(p: Promise<unknown>): void } | undefined } | 'caller';
	/** Makes the email; only called for one that is really sent */
	build: () => Promise<Omit<SendEmailOptions, 'to'>> | Omit<SendEmailOptions, 'to'>;
}

/** Sends one email, or keeps it back for a test address. Throws when it could not be built or sent. */
export async function sendAuthEmail(env: E2ESinkEnv & ErrorReportEnv, { to, keep, decision, report, build }: AuthEmail): Promise<Delivery> {
	const via = decision ?? (await sinkDecision(env, to));
	if (via === 'unavailable') return { via };
	if (via === 'sink') {
		if (keep) await env.AUTH_STORAGE.put(keep.key, JSON.stringify({ ...keep.value, at: Date.now() }), { expirationTtl: SINK_TTL_SECONDS });
		return { via };
	}
	try {
		const [{ default: SendEmail }, email] = await Promise.all([import('../email'), build()]);
		const { success, emailId, error } = await SendEmail({ ...email, to });
		if (!success) throw new Error('Email not sent', { cause: error });
		return { via, emailId };
	} catch (error) {
		if (report !== 'caller') reportFailure(env, report, error);
		throw error;
	}
}

/** One item per kind: the kind, the reason, Resend's status and error name. Never the address or a link. */
function reportFailure(env: ErrorReportEnv, { kind, ctx }: Exclude<AuthEmail['report'], 'caller'>, error: unknown): void {
	const failure = deliveryFailureOf(error);
	reportNeedsAction(env, ctx, {
		key: `auth-email-failed:${kind}`,
		source: 'email',
		title: `${KINDS[kind]} are not sent: ${DELIVERY_FAILURE_TITLES[failure.reason]}`,
		message: `${KINDS[kind]} are not sent (${deliveryFailureText(failure)})`,
		extra: { kind, reason: failure.reason, status: failure.status, providerError: failure.providerError },
	});
}
