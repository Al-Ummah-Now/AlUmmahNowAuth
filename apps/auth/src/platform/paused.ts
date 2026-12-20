/**
 * A paused tenant (packages/tenancy registry `status: 'paused'`) answers 503 to everyone, except the way a
 * platform admin takes to reach its admin: opening the tenant (routes.ts), the silent sign-in that follows,
 * the token endpoint and the keys apps verify tokens with. Only the platform admin's staff account (`pa_…`)
 * gets through: /authorize needs its live session, and the sign-in and refresh checks refuse every other
 * account while the tenant is paused (PlatformDesk.accountAllowed).
 */
import { isPlatformAccountId, type PlatformDesk } from './desk';
import { signedInAccount } from '../passkeys/session';

const OPEN = new Set(['/platform/open', '/platform/enter', '/logout']);
/** A user's tokens only: no machine tokens while paused. */
const USER_GRANTS = new Set(['authorization_code', 'refresh_token']);

async function grantOf(request: Request): Promise<string | null> {
	try {
		return (await request.clone().formData()).get('grant_type')?.toString() ?? null;
	} catch {
		return null;
	}
}

/** Whether this request on a paused tenant may go on. `env` is the tenant's. */
export async function pausedWayIn(request: Request, env: { AUTH_DB: D1Database; SESSION_SECRET?: string }, desk: Pick<PlatformDesk, 'accountAllowed'>): Promise<boolean> {
	const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
	if (OPEN.has(path) || path.startsWith('/.well-known/')) return true;
	if (path === '/token') return request.method === 'POST' && USER_GRANTS.has((await grantOf(request)) ?? '');
	if (path === '/authorize') {
		const account = await signedInAccount(request, env);
		return !!account && isPlatformAccountId(account.userId) && (await desk.accountAllowed(account.userId));
	}
	return false;
}
