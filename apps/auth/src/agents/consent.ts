/**
 * The consent screen for agents (wiki AUN-AGENTS §4.2.1): before an authorization code goes to an
 * agent client (a metadata-document app, a listed agent client, or any request for a resource), the
 * person sees who is asking, its verified domain, where it sends them back, and what it will be
 * able to do, then allows or cancels. Granted consents are kept per user, client and resource in
 * Auth's D1 (`alummahnow_agent_consents`); a later request for the same or fewer scopes goes straight
 * through.
 *
 * Flow: openauth calls `consentHook` just before it would issue the code. Without a stored consent
 * it returns this page. "Allow" posts a signed, 10-minute, single-user form token to
 * /agents/consent, which checks that the browser is still signed in as that user, stores the
 * consent and sends the browser back to /authorize with the same parameters; single sign-on then
 * issues the code. "Cancel" returns `access_denied` to the app.
 */
import { html, raw } from 'hono/html';
import { brandedLayout } from '../ui/branded-layout';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { signedInAccount } from '../passkeys/session';
import { sessionCookieKey } from '../utils/session-secret';
import { isAgentClient, isGatewayClient, isLoopbackHost, isMetadataClientId, type AgentEnv } from './config';
import { consentText, scopeLabel, type Lang } from './consent-copy';

/** The agent consents table (D1 schema name; the brand prefix predates white-labelling). */
export const CONSENTS_TABLE = 'alummahnow_agent_consents';

export const CONSENT_PATH = '/agents/consent';
const TOKEN_TTL_MS = 10 * 60 * 1000;

/**
 * The page's own layout, like the passkey card's (passkeys/pages.ts): one rhythm, full-width
 * actions with an outlined Cancel, the warnings set apart, the app's details as label/value rows.
 * Every theme token has a fallback, so the classic theme and stored themes read the same.
 */
const STYLE = `
[data-page="agent-consent"] { display:flex; flex-direction:column; gap:1rem; }
[data-page="agent-consent"] > * { margin:0; }
[data-page="agent-consent"] [data-component="title"] { font-size:1.25rem; font-weight:600; line-height:1.4; }
[data-page="agent-consent"] [data-warning] { padding:.75rem 1rem; border-radius:var(--border-radius, .5rem); border:1px solid var(--fanous-color-outline, color-mix(in srgb, currentColor 30%, transparent)); border-inline-start:4px solid var(--fanous-color-primary, var(--color-primary)); background:var(--fanous-color-surface-raised, color-mix(in srgb, currentColor 6%, transparent)); }
[data-page="agent-consent"] [data-part="client"] { display:grid; grid-template-columns:max-content minmax(0, 1fr); gap:.375rem 1rem; font-size:var(--font-size-sm, .875rem); }
[data-page="agent-consent"] [data-part="client"] dt { color:var(--fanous-color-text-muted, inherit); }
/* Phones: each label above its value, so an email or a long domain keeps its line */
@media (max-width: 30rem) { [data-page="agent-consent"] [data-part="client"] { grid-template-columns:minmax(0, 1fr); row-gap:0; } [data-page="agent-consent"] [data-part="client"] dd + dt { margin-block-start:.5rem; } }
[data-page="agent-consent"] [data-part="client"] dd { margin:0; overflow-wrap:anywhere; text-align:left; }
/* The values are left-to-right (domains, an email): in Arabic they still line up with the labels */
[dir="rtl"] [data-page="agent-consent"] [data-part="client"] dd { text-align:right; }
[data-page="agent-consent"] [data-part="wants"] { font-weight:600; }
[data-page="agent-consent"] [data-part="scopes"] { margin-block-start:-.5rem; padding-inline-start:1.25rem; display:flex; flex-direction:column; gap:.25rem; }
[data-page="agent-consent"] [data-part="note"] { font-size:var(--font-size-sm, .875rem); color:var(--fanous-color-text-muted, inherit); }
[data-page="agent-consent"] form { display:flex; flex-direction:column; gap:.75rem; }
[data-page="agent-consent"] [data-component="button"] { width:100%; }
[data-page="agent-consent"] [data-component="button"][data-color="ghost"] { background:transparent; color:inherit; border:1px solid color-mix(in srgb, currentColor 55%, transparent); box-shadow:none; }
`;

export interface ConsentEnv extends AgentEnv {
	AUTH_DB: D1Database;
	SESSION_SECRET?: string;
}

export interface ConsentClient {
	name: string;
	/** Verified domain: the metadata URL's host; undefined for registered clients. */
	domain?: string;
	/** A registered (pre-approved) client: no unknown-app warning. */
	registered: boolean;
}

/** The authorization being consented to, as openauth passes it. */
export interface ConsentAuthorization {
	client_id: string;
	redirect_uri: string;
	response_type: string;
	state?: string;
	scope?: string;
	resource?: string;
	nonce?: string;
	pkce?: { challenge: string; method: string };
}

// ---------- store ----------

const scopes = (scope: string | undefined) => [...new Set((scope ?? '').split(' ').filter(Boolean))];

export async function storedConsentCovers(db: D1Database, userId: string, clientId: string, resource: string, scope: string | undefined): Promise<boolean> {
	const row = await db
		.prepare(`SELECT scope FROM ${CONSENTS_TABLE} WHERE user_id = ?1 AND client_id = ?2 AND resource = ?3`)
		.bind(userId, clientId, resource)
		.first<{ scope: string }>();
	if (!row) return false;
	const granted = new Set(scopes(row.scope));
	return scopes(scope).every((s) => granted.has(s));
}

/** Stores (widens) a consent. */
export async function storeConsent(db: D1Database, input: { userId: string; clientId: string; clientName: string; resource: string; scope: string | undefined }, now = Date.now()) {
	const existing = await db
		.prepare(`SELECT scope FROM ${CONSENTS_TABLE} WHERE user_id = ?1 AND client_id = ?2 AND resource = ?3`)
		.bind(input.userId, input.clientId, input.resource)
		.first<{ scope: string }>();
	const merged = [...new Set([...scopes(existing?.scope), ...scopes(input.scope)])].join(' ');
	await db
		.prepare(
			`INSERT INTO ${CONSENTS_TABLE} (user_id, client_id, resource, scope, client_name, granted_at, updated_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
			 ON CONFLICT(user_id, client_id, resource) DO UPDATE SET scope = excluded.scope, client_name = excluded.client_name, updated_at = excluded.updated_at`,
		)
		.bind(input.userId, input.clientId, input.resource, merged, input.clientName.slice(0, 100), now)
		.run();
}

// ---------- signed form token ----------

interface ConsentTokenBody {
	/** user id */
	u: string;
	/** client id and display name */
	c: string;
	n: string;
	/** resource and scope */
	r: string;
	s: string;
	/** the /authorize query to resume with, and the redirect for a cancel */
	q: string;
	d: string;
	st: string;
	/** expiry, epoch ms */
	x: number;
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function hmacKey(env: ConsentEnv) {
	// Domain-separated from the session cookie's own use of the secret
	const base = sessionCookieKey(env);
	const material = new Uint8Array([...new TextEncoder().encode('aun-agent-consent:'), ...base]);
	return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', material), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signConsentToken(env: ConsentEnv, body: ConsentTokenBody): Promise<string> {
	const payload = new TextEncoder().encode(JSON.stringify(body));
	const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), payload));
	return `${b64url(payload)}.${b64url(sig)}`;
}

export async function verifyConsentToken(env: ConsentEnv, token: string, now = Date.now()): Promise<ConsentTokenBody | null> {
	const [p, s] = token.split('.');
	if (!p || !s || token.length > 16_384) return null;
	try {
		const payload = fromB64url(p);
		const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), fromB64url(s), payload);
		if (!ok) return null;
		const body = JSON.parse(new TextDecoder().decode(payload)) as ConsentTokenBody;
		if (typeof body.x !== 'number' || body.x < now) return null;
		return body;
	} catch {
		return null;
	}
}

// ---------- the page ----------

/** The /authorize query that resumes this authorization (never prompt=consent: no loop). */
export function resumeQuery(a: ConsentAuthorization, lang?: string): string {
	const q = new URLSearchParams({ client_id: a.client_id, redirect_uri: a.redirect_uri, response_type: a.response_type || 'code' });
	if (a.state) q.set('state', a.state);
	if (a.scope) q.set('scope', a.scope);
	if (a.resource) q.set('resource', a.resource);
	if (a.nonce) q.set('nonce', a.nonce);
	if (a.pkce) {
		q.set('code_challenge', a.pkce.challenge);
		q.set('code_challenge_method', a.pkce.method);
	}
	if (lang === 'ar') q.set('lang', 'ar');
	return q.toString();
}

export async function renderConsentPage(input: {
	lang: Lang;
	client: ConsentClient;
	redirectUri: string;
	scope: string | undefined;
	email?: string;
	token: string;
	theme?: Theme;
}): Promise<Response> {
	const { lang, client } = input;
	const t = (key: Parameters<typeof consentText>[1], values?: Record<string, unknown>) => consentText(lang, key, values);
	let redirectHost: string;
	let loopback = false;
	try {
		const url = new URL(input.redirectUri);
		redirectHost = url.host;
		loopback = isLoopbackHost(url.hostname);
	} catch {
		redirectHost = input.redirectUri;
	}
	const list = scopes(input.scope);
	// hono/html escapes every interpolated value
	const body = html`<style>
			${raw(STYLE)}
		</style>
		<div data-component="form" data-page="agent-consent">
		<h1 data-component="title">${t('title', { clientName: client.name })}</h1>
		<p data-component="description">${t('intro', { clientName: client.name })}</p>
		${!client.registered
			? html`<p data-component="description" role="alert" data-warning="unknown-client">${t('unknownWarning', { clientName: client.name, domain: client.domain ?? redirectHost })}</p>`
			: ''}
		${loopback ? html`<p data-component="description" role="alert" data-warning="loopback">${t('loopbackWarning', { host: redirectHost })}</p>` : ''}
		<dl data-component="description" data-part="client">
			${client.domain ? html`<dt>${t('domainLabel')}</dt><dd dir="ltr"><strong>${client.domain}</strong></dd>` : ''}
			<dt>${t('redirectLabel')}</dt><dd dir="ltr">${redirectHost}</dd>
			${input.email ? html`<dt>${t('signedInAs')}</dt><dd dir="ltr">${input.email}</dd>` : ''}
		</dl>
		<p data-component="description" data-part="wants">${t('wants')}</p>
		<ul data-component="description" data-part="scopes">
			${list.map((s) => html`<li data-scope="${s}">${scopeLabel(s, lang)}</li>`)}
		</ul>
		<p data-component="description" data-part="note">${t('reviewNote')}</p>
		<form method="post" action="${CONSENT_PATH}">
			<input type="hidden" name="consent" value="${input.token}" />
			<input type="hidden" name="lang" value="${lang}" />
			<button data-component="button" type="submit" name="decision" value="allow">${t('allow')}</button>
			<button data-component="button" data-color="ghost" type="submit" name="decision" value="deny">${t('deny')}</button>
		</form>
	</div>`;
	const page = brandedLayout({ theme: input.theme, locale: lang, children: body });
	return new Response(`<!DOCTYPE html>${await page.toString()}`, {
		status: 200,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'Content-Language': lang,
			'Cache-Control': 'no-store',
			// The page must never be framed (clickjacking the Allow button)
			'X-Frame-Options': 'DENY',
			'Content-Security-Policy': "frame-ancestors 'none'",
		},
	});
}

/**
 * An Allow or Cancel that can't be used: the form is over 10 minutes old, was tampered with, or
 * this browser is no longer signed in as the person who saw it. They start again from the app.
 */
export async function renderConsentExpired(lang: Lang, status: 400 | 403, theme?: Theme): Promise<Response> {
	const body = html`<div data-component="form" data-page="agent-consent" role="alert">
		<h1 data-component="title">${consentText(lang, 'expired')}</h1>
	</div>`;
	// The site's theme (logo, name, colours), never openauth's own default
	const page = brandedLayout({ theme, locale: lang, children: body });
	return new Response(`<!DOCTYPE html>${await page.toString()}`, {
		status,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': lang, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" },
	});
}

// ---------- the openauth hook ----------

export interface ConsentHookDeps {
	env: ConsentEnv;
	/** Name and verification of a client (metadata document or registry). */
	describeClient(clientId: string): Promise<ConsentClient>;
	lang(req: Request): Lang;
	theme?: Theme;
	now?: () => number;
}

/** openauth `consent` hook. Undefined: issue the code. A response: show it instead. */
export function consentHook(deps: ConsentHookDeps) {
	return async (
		input: { clientID: string; redirectURI: string; scope?: string; resource?: string; properties: any; authorization: ConsentAuthorization & { prompt?: string } },
		req: Request,
	): Promise<Response | undefined> => {
		const { env } = deps;
		// The gateway's /connect check: who is signed in, nothing more (never a resource token)
		if (isGatewayClient(env, input.clientID)) return input.resource ? new Response('Forbidden', { status: 403 }) : undefined;
		if (!input.resource && !isAgentClient(env, input.clientID)) return undefined;
		const userId = typeof input.properties?.id === 'string' ? input.properties.id : '';
		// Agent clients always name a resource (openauth `resources.required`); never a code without one
		if (!userId || !input.resource) return new Response('Forbidden', { status: 403 });
		const forced = input.authorization.prompt === 'consent';
		if (!forced && (await storedConsentCovers(env.AUTH_DB, userId, input.clientID, input.resource, input.scope))) return undefined;
		const client = await deps.describeClient(input.clientID);
		const lang = deps.lang(req);
		const now = deps.now?.() ?? Date.now();
		const token = await signConsentToken(env, {
			u: userId,
			c: input.clientID,
			n: client.name,
			r: input.resource,
			s: input.scope ?? '',
			q: resumeQuery(input.authorization, lang),
			d: input.redirectURI,
			st: input.authorization.state ?? '',
			x: now + TOKEN_TTL_MS,
		});
		return renderConsentPage({
			lang,
			client,
			redirectUri: input.redirectURI,
			scope: input.scope,
			email: typeof input.properties?.email === 'string' ? input.properties.email : undefined,
			token,
			theme: deps.theme,
		});
	};
}

/** Registry-based description for the hook: metadata clients are unverified apps. */
export function defaultClientDescription(clientId: string, metadata?: { name: string; domain: string }, registeredName?: string): ConsentClient {
	if (isMetadataClientId(clientId)) return { name: metadata?.name ?? new URL(clientId).hostname, domain: metadata?.domain ?? new URL(clientId).hostname, registered: false };
	return { name: registeredName ?? clientId, registered: true };
}

// ---------- POST /agents/consent ----------

export async function handleConsentPost(request: Request, env: ConsentEnv, issuer: string, opts: { theme?: Theme; now?: number } = {}): Promise<Response> {
	const now = opts.now ?? Date.now();
	const form = await request.formData().catch(() => null);
	const raw = form?.get('consent');
	const decision = form?.get('decision');
	const body = typeof raw === 'string' ? await verifyConsentToken(env, raw, now) : null;
	const lang: Lang = form?.get('lang') === 'ar' ? 'ar' : 'en';
	if (!body || (decision !== 'allow' && decision !== 'deny')) return renderConsentExpired(lang, 400, opts.theme);
	// The same person, still signed in on this browser (a form token can't be replayed by someone else)
	const account = await signedInAccount(request, env);
	if (!account || account.userId !== body.u) return renderConsentExpired(lang, 403, opts.theme);
	if (decision === 'deny') {
		const url = new URL(body.d);
		url.searchParams.set('error', 'access_denied');
		url.searchParams.set('error_description', 'The user did not allow access');
		if (body.st) url.searchParams.set('state', body.st);
		url.searchParams.set('iss', issuer);
		return new Response(null, { status: 302, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } });
	}
	await storeConsent(env.AUTH_DB, { userId: body.u, clientId: body.c, clientName: body.n, resource: body.r, scope: body.s || undefined }, now);
	return new Response(null, { status: 302, headers: { Location: `/authorize?${body.q}`, 'Cache-Control': 'no-store' } });
}
