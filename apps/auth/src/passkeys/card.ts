/**
 * The after-sign-in card (AUTH-PASSKEYS PK1): after an interactive sign-in,
 * a user without a passkey sees "Sign in faster next time: add a passkey"
 * before going on to the app. At most once every 30 days ("Not now"); staff
 * see it on every sign-in until they have one (Continue, no snooze).
 *
 * The authorization code is already issued when the card shows, so Auth sets
 * the issuer's code lifetime to 10 minutes (`ttl.code`).
 *
 * Shown when the PASSKEY_PROMPT var is "on" (QA, stage, production; off on
 * the local stack and in unit tests, so other suites' sign-ins go straight
 * to their app). Never for silent sign-on or test accounts (E2E and QA seed
 * domains). An address whose local part starts with `pk-` (or has `+pk-`/`-pk-`,
 * as E2E run users `e2e+<run>-<n>-pk-name@…` do)
 * always gets it: the passkey specs opt in that way.
 */
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { CARD_LANGUAGE_PATH, renderAddPasskeyPage, type PageLocale } from './pages';
import { signCardLanguage } from './card-language';
import { isStaff } from './policy';
import { countForUser, promptDismissedAt, PROMPT_SNOOZE_MS } from './store';
import { e2eEmailDomain } from '../utils/e2e-sink';

const testDomains = () => [e2eEmailDomain(), 'delivered.resend.dev'];

/** A passkey spec's account: always offered the card. */
export function optsIntoCard(email: string): boolean {
	const local = email.toLowerCase().split('@')[0] ?? '';
	return /(^|[+-])pk-/.test(local);
}

export function isTestAccount(email: string): boolean {
	const domain = email.toLowerCase().split('@')[1];
	return !!domain && testDomains().includes(domain);
}

/** Whether this sign-in may be offered the card at all (before the D1 checks). */
export function cardEnabledFor(env: { PASSKEY_PROMPT?: string }, email: string): boolean {
	if (optsIntoCard(email)) return true;
	return env.PASSKEY_PROMPT === 'on' && !isTestAccount(email);
}

export interface CardInput {
	db: D1Database;
	env: { PASSKEY_PROMPT?: string; SESSION_SECRET?: string };
	provider: string;
	userId: string;
	email: string;
	roles: string[];
	/** epoch seconds, staff only while enforcement is on */
	deadline?: number;
	locale: PageLocale;
	theme?: Theme;
	/** The issuer's redirect back to the app (with the code) */
	redirect: Response;
	/**
	 * Whether Auth can send email. A staff member's first passkey is confirmed
	 * with an emailed code only, so without email their card is not shown.
	 */
	emailAvailable: boolean;
	now?: number;
}

/** The card page (carrying the redirect's cookies), or null to redirect at once. */
export async function afterSignInCard(input: CardInput): Promise<Response | null> {
	if (!cardEnabledFor(input.env, input.email)) return null;
	if (input.provider !== 'password' && input.provider !== 'passkey') return null;
	const location = input.redirect.headers.get('Location');
	if (!location || input.redirect.status < 300 || input.redirect.status >= 400) return null;
	if ((await countForUser(input.db, input.userId)) > 0) return null;
	const staff = isStaff(input.roles);
	if (staff && !input.emailAvailable) return null;
	if (!staff) {
		const dismissed = await promptDismissedAt(input.db, input.userId);
		if (dismissed !== null && (input.now ?? Date.now()) - dismissed < PROMPT_SNOOZE_MS) return null;
	}
	// What the header's language switch re-renders from (card-language.ts): posted, never in a link
	const languageToken = await signCardLanguage(input.env, { u: input.userId, m: input.email, s: staff, g: input.deadline, c: location }, input.now);
	const page = await renderAddPasskeyPage({
		languageToken,
		locale: input.locale,
		theme: input.theme,
		mode: 'card',
		staff,
		graceUntil: input.deadline,
		// Signed in with a password just now; a staff member's first passkey needs the emailed code
		needsCode: staff,
		email: input.email,
		continueUrl: location,
		autoContinue: true,
		lang: input.locale,
	});
	// Keep the issuer's cookies (the new __session, flow cleanup)
	const headers = new Headers(page.headers);
	// The language switch's no-script link (the page answers the issuer's POST): a path with no code in it
	headers.set('Content-Location', CARD_LANGUAGE_PATH);
	for (const cookie of (input.redirect.headers as Headers & { getSetCookie(): string[] }).getSetCookie()) headers.append('Set-Cookie', cookie);
	return new Response(page.body, { status: 200, headers });
}
