/**
 * Optional companion service flags (white-label step 6):
 * Al Ummah Now keeps every service on; a second brand that leaves them off gets quiet no-ops / fail-closed routes.
 */
import { describe, expect, it, vi } from 'vitest';
import { ALUMMAHNOW_BRAND } from '../../../../packages/ui/src/brand/default/brand.ts';
import { BRAND, type Brand } from '../../../../packages/ui/src/brand/index.ts';
import { reportAuthError, reportNeedsAction, resetErrorReporter, sendEvents } from '../errors/report';
import { frontChannelLogoutUrls } from '../handlers/logout-handler';
import { BUILT_IN_COPY, SIGN_IN_LINK_COPY } from '../invites/email';
import { routeInvitePage, routeInviteProvisioning } from '../invites/routes';
import { isLiveSiteHost, isSiteReturnUrl, resetSiteRedirectCache, siteCallbackHost } from '../utils/site-redirects';

const STANDALONE_BRAND: Brand = {
	...ALUMMAHNOW_BRAND,
	id: 'hamzalabs',
	name: { en: 'Hamza Labs', ar: 'مختبرات حمزة' },
	nameWithArticle: { en: 'a Hamza Labs' },
	nameWithLam: { ar: 'لمختبرات حمزة' },
	services: {
		errorsIngest: false,
		sitesRegistry: false,
		videosErase: false,
		frontChannelLogout: false,
		invites: false,
	},
};

describe('BRAND.services optional companion links', () => {
	it('keeps every service enabled for Al Ummah Now', () => {
		expect(BRAND.services).toEqual({
			errorsIngest: true,
			sitesRegistry: true,
			videosErase: true,
			frontChannelLogout: true,
			invites: true,
		});
	});

	it('errors ingest: disabled brand skips reporting without fetching', async () => {
		resetErrorReporter();
		const fetchImpl = vi.fn<typeof fetch>();
		const env = { ERRORS_INGEST_URL: 'https://ingest.example/errors', INTERNAL_API_KEY: 'secret', ENVIRONMENT: 'production' };
		const ref = reportAuthError(env, undefined, new Error('boom'), { route: '/test' }, fetchImpl, STANDALONE_BRAND);
		expect(ref).toMatch(/^ERR-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
		const actionRef = reportNeedsAction(env, undefined, { key: 'k', source: 'ops', title: 't' }, fetchImpl, STANDALONE_BRAND);
		expect(actionRef).toMatch(/^ERR-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
		expect(await sendEvents(env, [], fetchImpl, STANDALONE_BRAND)).toBe('no-url');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('sites registry: disabled brand fails closed even when env vars are set', async () => {
		resetSiteRedirectCache();
		const fetcher = vi.fn();
		const env = { SITES_CLIENT_ID: 'sites-id', SITES_REGISTRY_URL: 'https://videos.api.example' };
		expect(siteCallbackHost(env, 'sites-id', 'https://scholar.example/auth/callback', STANDALONE_BRAND)).toBeNull();
		expect(await isLiveSiteHost(env, 'scholar.example', fetcher, Date.now(), STANDALONE_BRAND)).toBe(false);
		expect(await isSiteReturnUrl(env, new URL('https://scholar.example/'), fetcher, STANDALONE_BRAND)).toBe(false);
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('front-channel logout: disabled brand returns no hops', () => {
		const env = { FRONTCHANNEL_LOGOUT_URLS: 'https://a.example/logout,https://b.example/logout' };
		expect(frontChannelLogoutUrls(env)).toHaveLength(2);
		expect(frontChannelLogoutUrls(env, STANDALONE_BRAND)).toEqual([]);
	});

	it('invites: disabled brand returns null (404) on invite routes, and Al Ummah Now copy is unchanged', async () => {
		const req1 = new Request('https://auth.example/provisioning/invites', { method: 'POST' });
		const req2 = new Request('https://auth.example/invite/token123', { method: 'GET' });
		expect(await routeInviteProvisioning(req1, {} as never, {} as never, 'req-1', STANDALONE_BRAND)).toBeNull();
		expect(await routeInvitePage(req2, {} as never, {} as never, 'req-2', undefined, STANDALONE_BRAND)).toBeNull();

		expect(BUILT_IN_COPY.en.subject).toBe("You're invited to Al Ummah Now");
		expect(BUILT_IN_COPY.en.account).toBe('An Al Ummah Now admin has set up a creator account for you.');
		expect(BUILT_IN_COPY.en.videoAlt).toBe('Play "{title}" on Al Ummah Now');
		expect(BUILT_IN_COPY.ar.subject).toBe('دعوة للانضمام إلى الأمة الآن');
		expect(SIGN_IN_LINK_COPY.en.subject).toBe('Your sign-in link for Al Ummah Now');
		expect(SIGN_IN_LINK_COPY.ar.subject).toBe('رابط تسجيل الدخول إلى الأمة الآن');
	});
});
