/**
 * Accounts with no sign-in method yet (docs/USER_INVITES.md "No sign-in method yet").
 *
 * An invited account whose passkey was skipped or failed has no password and
 * no passkey. On the normal sign-in page, once the email is typed, it is not
 * asked for a password; it gets these options instead:
 *
 * - "Create an account": /password/register with the email filled in (`setup=new`).
 * - "Email me a sign-in link": the invite's single-use link (invites/routes.ts
 *   emailLinkIfWaiting), in its own short email. It signs in and offers the
 *   passkey card again.
 * - "Add a password": /password/register with `setup=1`. Its emailed code proves
 *   the inbox, then the password is set (and an invited account is claimed).
 *
 * What it reveals: only whether the email has a password, which the sign-in page
 * already says (registering with it answers "email taken"). An unknown email and
 * an account with no method get the very same options and pages, so the words must be true for both
 * (never "no account", never "your account has no password"), and "Email me a
 * sign-in link" answers the same page whether or not anything was sent; the
 * lookup and the send run after the answer.
 *
 * Routes:
 *   POST /sign-in/method  { email } → { password: boolean }   the sign-in page's check (same origin)
 *   POST /sign-in/link    form link_email, csrf, lang, back       "Email me a sign-in link"
 *   GET  /sign-in/link?state=sent|busy|invalid&back&lang       that page again, display only: no
 *        email (sent says "this email"), nothing sent. Each POST answer names it in
 *        Content-Location, so the shared header's language switch (router.ts withSignInChrome) works.
 * Limits: the check, PASSWORD_IP_LIMITER per IP and PASSWORD_EMAIL_LIMITER per
 * email hash; the link, SEND_CODE_LIMITER per IP and per email hash (the
 * invite resend's limits).
 */
import { html, raw } from 'hono/html';
import { brandedLayout } from '../ui/branded-layout';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { Storage } from '@al-ummah-now/openauth/storage/storage';
import type { StorageAdapter } from '@al-ummah-now/openauth/storage/storage';
import { getClientIP, RATE_LIMIT_PERIOD_SECONDS, withinRateLimit } from '../rate-limit';
import { hashToken } from '../utils/crypto';
import { logger } from '../logger';
import { authStorage } from '../storage/auth-storage';
import { emailLinkIfWaiting, plausibleEmail } from '../invites/routes';
import { normalizeInviteEmail } from '../invites/service';
import { FIELD_ERRORS } from '../ui/copy';

export type Lang = 'en' | 'ar';
export const SIGN_IN_METHOD_PATH = '/sign-in/method';
export const SIGN_IN_LINK_PATH = '/sign-in/link';
export const CSRF_COOKIE = 'signin_csrf';
/**
 * The link form's email field: not `email`, so the sign-in page has a single
 * `input[name="email"]` (page.ts). The POST still reads `email` from a page
 * served before this name.
 */
export const LINK_EMAIL_FIELD = 'link_email';

/** sessionStorage key: the email typed on the sign-in page, prefilled by "Add a password" */
export const SETUP_EMAIL_KEY = 'aun.setupEmail';

const COPY = {
	en: {
		noPassword: 'There’s no password for this email. Check it for typos, or choose what fits\u00a0you.',
		newHere: 'Don’t have an account?',
		create: 'Create an account',
		notNew: 'Already have an account?',
		link: 'Email me a sign-in link',
		addPassword: 'Add a password',
		hint: 'The link works once and signs you in. To create an account or add a password, we first email you a code to confirm it’s your inbox.',
		setupTitle: 'Add a password',
		setupText: 'We’ll email you a code to confirm it’s your inbox. Then your password is saved and you’re signed in.',
		sentTitle: 'Check your inbox',
		sent: (email: string) => [`If `, email, ` can sign in with a link, we’ve sent one. It works once: open it to sign in. If nothing arrives in a few minutes, check your spam folder, or go back to create an account or add a password.`],
		sentAny: 'If this email can sign in with a link, we’ve sent one. It works once: open it to sign in. If nothing arrives in a few minutes, check your spam folder, or go back to create an account or add a password.',
		back: 'Back to sign in',
		busyTitle: 'Too many tries',
		busy: 'Wait a minute, then try again.',
		invalidTitle: 'Check the email address',
		invalid: FIELD_ERRORS.en.emailInvalid,
	},
	ar: {
		noPassword: 'لا توجد كلمة مرور لهذا البريد. تحقّق من كتابته، أو اختر ما\u00a0يناسبك.',
		newHere: 'ليس لديك حساب؟',
		create: 'إنشاء حساب',
		notNew: 'لديك حساب بالفعل؟',
		link: 'أرسل لي رابط تسجيل الدخول',
		addPassword: 'إضافة كلمة مرور',
		hint: 'يعمل الرابط مرة واحدة ويسجّل دخولك. ولإنشاء حساب أو إضافة كلمة\u00a0مرور، نرسل إليك أولًا رمزًا لنتأكد أن البريد بريدك.',
		setupTitle: 'إضافة كلمة مرور',
		setupText: 'سنرسل إليك رمزًا لنتأكد أن البريد بريدك، ثم نحفظ كلمة المرور ونسجّل دخولك.',
		sentTitle: 'تحقّق من بريدك',
		sent: (email: string) => [`إن كان بإمكان `, email, ` تسجيل الدخول برابط، فقد أرسلناه. يعمل مرة واحدة: افتحه لتسجيل الدخول. إن لم يصلك شيء خلال دقائق، فتحقّق من مجلد الرسائل غير المرغوب فيها، أو ارجع لإنشاء حساب أو إضافة كلمة مرور.`],
		sentAny: 'إن كان بإمكان هذا البريد تسجيل الدخول برابط، فقد أرسلناه. يعمل مرة واحدة: افتحه لتسجيل الدخول. إن لم يصلك شيء خلال دقائق، فتحقّق من مجلد الرسائل غير المرغوب فيها، أو ارجع لإنشاء حساب أو إضافة كلمة مرور.',
		back: 'العودة إلى تسجيل الدخول',
		busyTitle: 'محاولات كثيرة',
		busy: 'انتظر دقيقة ثم حاول مرة أخرى.',
		invalidTitle: 'تحقّق من البريد الإلكتروني',
		invalid: FIELD_ERRORS.ar.emailInvalid,
	},
} as const;

export const signInLinkCopy = (lang: Lang) => COPY[lang];

/** Whether the email has a password: the one fact the options depend on (the same key the provider checks). */
export async function hasPassword(storage: StorageAdapter, email: string): Promise<boolean> {
	return (await Storage.get(storage, ['email', email.trim().toLowerCase(), 'password'])) !== undefined;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
}

function readCookie(request: Request, name: string): string | null {
	for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
		const [k, ...v] = part.trim().split('=');
		if (k === name) return v.join('=') || null;
	}
	return null;
}

function sameBytes(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/** The sign-in page's CSRF token: the browser's existing one, else a new one with its cookie. */
export function csrfFor(request: Request): { token: string; cookie: string | null } {
	const existing = readCookie(request, CSRF_COOKIE);
	if (existing && /^[0-9a-f]{64}$/.test(existing)) return { token: existing, cookie: null };
	const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
	const secure = !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(request.url);
	return { token, cookie: `${CSRF_COOKIE}=${token}; Path=/sign-in; Max-Age=3600; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}` };
}

/** Same-origin Origin when the browser sends one (fetch always does for a POST). */
function sameOrigin(request: Request): boolean {
	const origin = request.headers.get('Origin');
	return !origin || origin === new URL(request.url).origin;
}

/** Where "Back to sign in" goes: the sign-in page it came from (our own paths only), else the issuer's start. */
export function safeBack(value: unknown): string {
	if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
	return /^\/(password\/authorize|authorize)(\?|$)/.test(value) ? value : '/';
}

const PAGE_STYLE = `
[data-page="sign-in-link"] { display:flex; flex-direction:column; gap:1rem; }
[data-page="sign-in-link"] [data-component="button"] { width:100%; text-decoration:none; text-align:center; }
[data-page="sign-in-link"] bdi { overflow-wrap:anywhere; }
/* The same heading as the passkey card's (passkeys/pages.ts) */
[data-page="sign-in-link"] [data-component="title"] { font-size:1.25rem; font-weight:600; line-height:1.4; margin:0; }
`;

type View = 'sent' | 'busy' | 'invalid';

/**
 * The page's GET twin (`Content-Location`): the same view without the email, so the header's
 * language switch (router.ts withSignInChrome) shows this page in the other language. The
 * answer to the POST can't be loaded again; this address only ever displays it.
 */
const viewPath = (view: View, back: string, lang: Lang) =>
	`${SIGN_IN_LINK_PATH}?${new URLSearchParams({ state: view, back, lang }).toString()}`;

async function respond(lang: Lang, theme: Theme | undefined, status: number, body: ReturnType<typeof html>, self: string): Promise<Response> {
	const page = brandedLayout({ theme, locale: lang, children: html`<style>${raw(PAGE_STYLE)}</style>${body}` });
	return new Response(`<!DOCTYPE html>${await page.toString()}`, {
		status,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': lang, 'Content-Location': self, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' },
	});
}

/** "Check your inbox": with the typed email after the form, "this email" on the GET twin. */
function sentPage(lang: Lang, theme: Theme | undefined, email: string | null, back: string) {
	const t = COPY[lang];
	const text = email === null ? html`${t.sentAny}` : (() => {
		const [before, addr, after] = t.sent(email);
		return html`${before}<bdi dir="ltr">${addr}</bdi>${after}`;
	})();
	return respond(
		lang,
		theme,
		200,
		html`<div data-component="form" data-page="sign-in-link" data-state="sent" role="status">
			<h1 data-component="title">${t.sentTitle}</h1>
			<p data-component="description">${text}</p>
			<a data-component="button" data-color="ghost" href="${back}">${t.back}</a>
		</div>`,
		viewPath('sent', back, lang)
	);
}

function noticePage(lang: Lang, theme: Theme | undefined, status: number, view: 'busy' | 'invalid', back: string) {
	const t = COPY[lang];
	return respond(
		lang,
		theme,
		status,
		html`<div data-component="form" data-page="sign-in-link" data-state="${view}" role="alert">
			<h1 data-component="title">${view === 'busy' ? t.busyTitle : t.invalidTitle}</h1>
			<p data-component="description">${view === 'busy' ? t.busy : t.invalid}</p>
			<a data-component="button" data-color="ghost" href="${back}">${t.back}</a>
		</div>`,
		viewPath(view, back, lang)
	);
}

/** The sign-in page to go back to, in this language. */
function backIn(back: string, lang: Lang): string {
	const u = new URL(back, 'https://x.invalid');
	if (lang === 'ar') u.searchParams.set('lang', 'ar');
	else u.searchParams.delete('lang');
	return safeBack(`${u.pathname}${u.search}`);
}

/** GET /sign-in/link?state=…: one of the form's answers again, for display only (no email, no sending). */
function showView(url: URL, theme: Theme | undefined): Promise<Response> | Response {
	const lang = langOf(url.searchParams.get('lang'));
	const back = backIn(safeBack(url.searchParams.get('back')), lang);
	switch (url.searchParams.get('state')) {
		case 'sent':
			return sentPage(lang, theme, null, back);
		case 'busy':
			return noticePage(lang, theme, 200, 'busy', back);
		case 'invalid':
			return noticePage(lang, theme, 200, 'invalid', back);
		default:
			return new Response(null, { status: 303, headers: { Location: back, 'Cache-Control': 'no-store' } });
	}
}

const langOf = (value: unknown): Lang => (value === 'ar' ? 'ar' : 'en');

/** Returns a response for /sign-in/method and /sign-in/link, or null for other paths. */
export async function routeSignInLink(request: Request, env: Env, ctx: ExecutionContext, requestId: string, theme?: Theme): Promise<Response | null> {
	const url = new URL(request.url);
	if (url.pathname !== SIGN_IN_METHOD_PATH && url.pathname !== SIGN_IN_LINK_PATH) return null;
	if (url.pathname === SIGN_IN_LINK_PATH && request.method === 'GET') return showView(url, theme);
	if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: url.pathname === SIGN_IN_LINK_PATH ? 'GET, POST' : 'POST' });
	if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);
	const ip = getClientIP(request);

	if (url.pathname === SIGN_IN_METHOD_PATH) {
		let email = '';
		try {
			const body = (await request.json()) as { email?: unknown };
			email = typeof body.email === 'string' ? normalizeInviteEmail(body.email) : '';
		} catch {
			// an empty or broken body is an invalid email
		}
		if (!plausibleEmail(email)) return json({ error: 'invalid_email' }, 400);
		if (
			!(await withinRateLimit(env.PASSWORD_IP_LIMITER, `signin:method:ip:${ip}`)) ||
			!(await withinRateLimit(env.PASSWORD_EMAIL_LIMITER, `signin:method:email:${await hashToken(email)}`))
		) {
			return json({ error: 'rate_limit_exceeded' }, 429, { 'Retry-After': String(RATE_LIMIT_PERIOD_SECONDS) });
		}
		return json({ password: await hasPassword(authStorage(env), email) });
	}

	// POST /sign-in/link: the form on the sign-in page
	const form = await request.formData().catch(() => null);
	const lang = langOf(form?.get('lang'));
	const back = safeBack(form?.get('back'));
	const field = form?.get('csrf');
	const cookie = readCookie(request, CSRF_COOKIE);
	if (!cookie || typeof field !== 'string' || !sameBytes(field, cookie)) return json({ error: 'forbidden' }, 403);
	const typed = form?.get(LINK_EMAIL_FIELD) ?? form?.get('email');
	const email = typeof typed === 'string' ? normalizeInviteEmail(typed) : '';
	if (!plausibleEmail(email)) return noticePage(lang, theme, 400, 'invalid', back);
	if (
		!(await withinRateLimit(env.SEND_CODE_LIMITER, `signin:link:ip:${ip}`)) ||
		!(await withinRateLimit(env.SEND_CODE_LIMITER, `signin:link:email:${await hashToken(email)}`))
	) {
		const busy = await noticePage(lang, theme, 429, 'busy', back);
		busy.headers.set('Retry-After', String(RATE_LIMIT_PERIOD_SECONDS));
		return busy;
	}
	// After the answer: the same page whether or not a link went out, in the same time
	ctx.waitUntil(
		emailLinkIfWaiting(env, ctx, request, requestId, email, lang, 'sign_in_page')
			.then((outcome) => logger.info('[sign-in-link] request handled', { requestId, outcome }))
			.catch((error) => logger.error('[sign-in-link] send failed', { requestId, error: String(error) }))
	);
	return sentPage(lang, theme, email, back);
}
