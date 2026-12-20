/**
 * A platform admin opens another tenant (desk.ts). Three redirects, nothing to press:
 *
 *   1. <tenant>/platform/open?return=/authorize?…   the tenant's admin sends the browser here. It keeps a
 *                                                   random value in a cookie and goes to
 *   2. <default>/platform/ticket?tenant=&nonce=     the default host checks the live sign-in, the role and the
 *                                                   passkey rule, and gives a ticket (60 s, works once)
 *   3. <tenant>/platform/enter?ticket=              the ticket must be for this tenant and this browser; the
 *                                                   role is read again, then the staff account's session starts
 *
 * The app's own /authorize then completes silently, like any other single sign-on.
 */
import { html } from 'hono/html';
import { parseCookie } from '@al-ummah-now/openauth/session/cookie';
import { getLocaleFromRequest } from '@al-ummah-now/openauth/ui/i18n';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { currentTenant, DEFAULT_TENANT_ID, findTenant, type Tenant } from '../../../../packages/tenancy/src/index.ts';
import { BRAND } from '../../../../packages/ui/src/brand/index.ts';
import { emitAuditEvent } from '../audit-emitter';
import { AuditEventSeverity, AuditEventType } from '../audit-events';
import { startInviteSession } from '../invites/sign-in';
import { logger } from '../logger';
import { passkeyBlocked, passkeyDeadline, userRoleNames } from '../passkeys/policy';
import { signedInAccount } from '../passkeys/session';
import { sha256Hex } from '../passkeys/store';
import { getClientIP } from '../rate-limit';
import { brandedLayout } from '../ui/branded-layout';
import { generateSecureToken } from '../utils/crypto';
import { platformAccountEmail, platformAccountId, type PlatformDesk } from './desk';

export const PLATFORM_PATH = '/platform/';
const COOKIE = '__platform_open';

type Refusal = 'signed_out' | 'not_admin' | 'passkey' | 'expired';

const COPY: Record<'en' | 'ar', Record<Refusal, { title: string; message: string }> & { again: string }> = {
	en: {
		signed_out: { title: 'Sign in first', message: 'Sign in with your platform admin account, then open this brand again.' },
		not_admin: { title: 'Only platform admins can open this', message: 'The account you are signed in with is not a platform admin.' },
		passkey: { title: 'Sign in with your passkey', message: 'Platform admins need a passkey. Sign in again with yours, then open this brand again.' },
		expired: { title: 'This link has expired', message: 'Open the brand again from the admin.' },
		again: 'Try again',
	},
	ar: {
		signed_out: { title: 'سجّل الدخول أولًا', message: 'سجّل الدخول بحساب مشرف المنصة، ثم افتح هذه العلامة مرة أخرى.' },
		not_admin: { title: 'هذه الصفحة لمشرفي المنصة فقط', message: 'الحساب الذي سجّلت الدخول به ليس حساب مشرف منصة.' },
		passkey: { title: 'سجّل الدخول بمفتاح المرور', message: 'يحتاج مشرفو المنصة إلى مفتاح مرور. سجّل الدخول به، ثم افتح هذه العلامة مرة أخرى.' },
		expired: { title: 'انتهت صلاحية هذا الرابط', message: 'افتح العلامة مرة أخرى من لوحة الإدارة.' },
		again: 'حاول مرة أخرى',
	},
};

async function refused(request: Request, why: Refusal, theme: Theme): Promise<Response> {
	const lang = getLocaleFromRequest(request) === 'ar' ? 'ar' : 'en';
	const copy = COPY[lang][why];
	const body = html`<div data-component="form" data-page="platform-refused" role="alert">
		<h1 data-component="title">${copy.title}</h1>
		<p data-component="description">${copy.message}</p>
	</div>`;
	const page = brandedLayout({ theme, locale: lang, children: body });
	return new Response(`<!DOCTYPE html>${await page.toString()}`, {
		status: why === 'signed_out' ? 401 : 403,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': lang, 'Cache-Control': 'no-store' },
	});
}

const go = (to: string, cookie?: string[]): Response => {
	const headers = new Headers({ Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
	for (const c of cookie ?? []) headers.append('Set-Cookie', c);
	return new Response(null, { status: 302, headers });
};

/** A path on this host, or the front page. */
export function ownPath(value: string | null, origin: string): string {
	if (!value?.startsWith('/')) return '/';
	try {
		const url = new URL(value, origin);
		return url.origin === origin && !url.pathname.startsWith('//') ? url.pathname + url.search : '/';
	} catch {
		return '/';
	}
}

const openCookie = (value: string, maxAge: number, secure: boolean): string =>
	`${COOKIE}=${value}; Path=/platform; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

export async function routePlatform(request: Request, env: Env, _ctx: ExecutionContext, requestId: string, desk: PlatformDesk, theme: Theme): Promise<Response> {
	const url = new URL(request.url);
	const tenant = currentTenant();
	const isDefault = tenant.id === DEFAULT_TENANT_ID;
	if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
	if (url.pathname === '/platform/ticket' && isDefault) return await ticket(request, url, env, requestId, desk, theme);
	if (url.pathname === '/platform/open' && !isDefault) return await open(url, tenant, desk);
	if (url.pathname === '/platform/enter' && !isDefault) return await enter(request, url, tenant, env, requestId, desk, theme);
	return new Response('Not found', { status: 404 });
}

async function open(url: URL, tenant: Tenant, desk: PlatformDesk): Promise<Response> {
	const nonce = await generateSecureToken();
	const to = new URL('/platform/ticket', desk.defaultIssuer());
	to.searchParams.set('tenant', tenant.id);
	to.searchParams.set('nonce', await sha256Hex(nonce));
	const lang = url.searchParams.get('lang');
	if (lang === 'ar' || lang === 'en') to.searchParams.set('lang', lang);
	const back = ownPath(url.searchParams.get('return'), url.origin);
	return go(to.href, [openCookie(`${nonce}.${encodeURIComponent(back)}`, 300, url.protocol === 'https:')]);
}

async function ticket(request: Request, url: URL, env: Env, requestId: string, desk: PlatformDesk, theme: Theme): Promise<Response> {
	const target = findTenant(url.searchParams.get('tenant') ?? '');
	const nonceHash = url.searchParams.get('nonce') ?? '';
	const issuer = target && target.id !== DEFAULT_TENANT_ID && target.status === 'active' ? desk.issuerOf(target) : null;
	if (!target || !issuer || !/^[0-9a-f]{64}$/.test(nonceHash)) return new Response('Not found', { status: 404 });

	const account = await signedInAccount(request, env);
	if (!account) return await refused(request, 'signed_out', theme);
	if (!(await desk.isPlatformAdmin(account.userId))) {
		logger.warn('[platform] Refused: not a platform admin', { userId: account.userId, tenant: target.id });
		return await refused(request, 'not_admin', theme);
	}
	const roles = await userRoleNames(env.AUTH_DB, account.userId);
	const deadline = await passkeyDeadline(env.AUTH_DB, account.userId, roles, env);
	if (passkeyBlocked({ amr: account.amr, properties: { passkey_deadline: deadline, roles } })) return await refused(request, 'passkey', theme);

	const user = await env.AUTH_DB.prepare('SELECT email, name FROM users WHERE id = ?').bind(account.userId).first<{ email: string; name: string | null }>();
	const secret = await desk.mintTicket({ tenant: target.id, userId: account.userId, name: user?.name || user?.email || '', nonceHash, amr: account.amr });
	await record(request, requestId, account.userId, { tenant: target.id });
	const to = new URL('/platform/enter', issuer);
	to.searchParams.set('ticket', secret);
	return go(to.href);
}

async function enter(request: Request, url: URL, tenant: Tenant, env: Env, requestId: string, desk: PlatformDesk, theme: Theme): Promise<Response> {
	const [nonce, back] = (parseCookie(request.headers.get('Cookie'), COOKIE) ?? '').split('.', 2);
	const spent = await desk.takeTicket(url.searchParams.get('ticket') ?? '');
	if (!spent || !nonce || spent.tenant !== tenant.id || spent.nonceHash !== (await sha256Hex(nonce))) return await refused(request, 'expired', theme);
	if (!(await desk.isPlatformAdmin(spent.userId))) return await refused(request, 'not_admin', theme);

	const account = await staffAccount(env.AUTH_DB, tenant.id, spent.userId, spent.name);
	const { cookie } = await startInviteSession(env, request, account, BRAND.clients.profile, spent.amr);
	await record(request, requestId, account.id, { platformUserId: spent.userId });
	logger.info('[platform] A platform admin opened this tenant', { userId: account.id });
	let path = '/';
	try {
		path = ownPath(decodeURIComponent(back ?? ''), url.origin);
	} catch {
		// A damaged cookie: the front page
	}
	return go(path, [cookie, openCookie('', 0, url.protocol === 'https:')]);
}

/** The platform admin's account in this tenant: made on the first visit, with the tenant's own admin roles. */
async function staffAccount(db: D1Database, tenantId: string, userId: string, name: string) {
	const id = platformAccountId(userId);
	const email = platformAccountEmail(userId);
	const now = Date.now();
	await db.batch([
		db
			.prepare(
				`INSERT INTO users (id, tenant_id, email, name, metadata, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '{"type":"platform_admin"}', 'active', ?5, ?5)
				 ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, status = 'active', deleted_at = NULL, updated_at = excluded.updated_at`
			)
			.bind(id, tenantId, email, name || null, now),
		db
			.prepare(
				`INSERT OR IGNORE INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by)
				 SELECT ?1, id, ?2, ?3, 'user_system' FROM rbac_roles WHERE id IN ('role_super_admin', 'role_admin') AND tenant_id = ?2`
			)
			.bind(id, tenantId, now),
	]);
	return { id, tenant_id: tenantId, email };
}

const record = (request: Request, requestId: string, userId: string, metadata: Record<string, string>): Promise<void> =>
	emitAuditEvent({
		timestamp: new Date().toISOString(),
		eventType: AuditEventType.PLATFORM_TENANT_OPENED,
		severity: AuditEventSeverity.WARNING,
		userId,
		ipAddress: getClientIP(request),
		userAgent: request.headers.get('User-Agent') ?? null,
		requestId,
		success: true,
		errorMessage: null,
		metadata,
	});
