/**
 * White-label step 4: hosts and host patterns come from BRAND.hosts. Al Ummah Now's values give
 * exactly the hosts the code spelled before; another brand's hosts are used instead of them.
 */
import { describe, expect, it } from 'vitest';
import { BRAND, hostUnder, issuerEnvironment, type Brand } from '../../../../packages/ui/src/brand/index.ts';
import { agentResources } from '../agents/config';
import { requestOrigin } from '../errors/origin';
import { systemAccountsAdminUrl } from '../security/system-accounts';
import { contactHref } from '../ui/error-page';
import { E2E_EMAIL_DOMAIN, RUN_USER_EMAIL } from '../utils/e2e-sink';
import { E2E_DOMAIN } from '../utils/e2e-accounts';
import { addSecurityHeaders } from '../utils/security-headers';
import { isPlatformHost } from '../utils/site-redirects';
import { tenantCustomDomains } from '../utils/tenant-domains';
import { FIRST_PARTY_WORKER_ZONES } from '../utils/token-rate-limit-subject';

/** A second brand, nothing like Al Ummah Now's hosts. */
const OTHER: Brand = {
	...BRAND,
	hosts: {
		zone: 'example.dev',
		auth: {
			issuer: { production: 'https://auth.example.dev', qa: 'https://auth.qa.example.dev' },
			profile: { production: 'https://account.example.dev', qa: 'https://account.qa.example.dev' },
			admin: { production: 'https://admin.auth.example.dev', qa: 'https://admin.auth.qa.example.dev' },
		},
		platformDomains: ['example.dev'],
		shortLinkDomains: [],
		siteZoneDomains: [],
		e2eEmailDomain: 'e2e.example.dev',
		apps: {},
	},
};

describe('Al Ummah Now hosts are unchanged', () => {
	it('platform hosts are never sites: net, com, app and the short-link domain, not .org', () => {
		const old = /(^|\.)alummahnow\.(net|com|app|link)$/;
		for (const host of ['alummahnow.net', 'www.alummahnow.net', 'a.b.alummahnow.com', 'alummahnow.app', 'go.alummahnow.link', 'x.alummahnow.org', 'alummahnow.org', 'notalummahnow.net', 'alummahnow.net.evil.com', 'scholar.example.com']) {
			expect(isPlatformHost(host), host).toBe(old.test(host));
		}
	});

	it('referrer source: platform (net, org, app, com), short_link (.link), else site', () => {
		const sourceOf = (referer: string) =>
			requestOrigin(new Request('https://auth.alummahnow.net/authorize', { headers: { referer, 'user-agent': 'Mozilla/5.0' } }))?.source;
		expect(sourceOf('https://www.alummahnow.net/x')).toBe('platform');
		expect(sourceOf('https://scholar.alummahnow.org/')).toBe('platform');
		expect(sourceOf('https://alummahnow.app/')).toBe('platform');
		expect(sourceOf('https://alummahnow.com/')).toBe('platform');
		expect(sourceOf('https://alummahnow.link/abc')).toBe('short_link');
		expect(sourceOf('https://notalummahnow.net/')).toBe('site');
	});

	it('the fixed tenant hosts: local, production and QA issuers', () => {
		expect([...tenantCustomDomains(undefined)]).toEqual([
			['localhost', 'default'],
			['127.0.0.1', 'default'],
			['auth.alummahnow.net', 'default'],
			['auth.qa.alummahnow.net', 'default'],
		]);
	});

	it('agent resources per issuer', () => {
		const on = (issuer: string) => agentResources({ OPENAUTH_ISSUER: issuer });
		expect(on('https://auth.alummahnow.net')).toEqual({ mcp: 'https://mcp.alummahnow.net/mcp', videosApi: 'https://videos.api.alummahnow.net' });
		expect(on('https://auth.qa.alummahnow.net')).toEqual({ mcp: 'https://mcp.qa.alummahnow.net/mcp', videosApi: 'https://videos.api.qa.alummahnow.net' });
		expect(on('https://auth.stage.alummahnow.net')).toEqual({ mcp: 'https://mcp.stage.alummahnow.net/mcp', videosApi: 'https://videos.api.stage.alummahnow.net' });
		expect(on('https://auth.dev.alummahnow.net')).toBeUndefined();
		expect(on('https://login.alummahnow.net')).toBeUndefined();
	});

	it('E2E addresses, the first-party zone, the system-accounts link and the font CDN', () => {
		expect(E2E_EMAIL_DOMAIN).toBe('e2e.alummahnow.net');
		expect(E2E_DOMAIN).toBe('@e2e.alummahnow.net');
		expect(RUN_USER_EMAIL.source).toBe(/^e2e\+\d{1,20}-\d{1,3}-[a-z0-9][a-z0-9-]{0,62}@e2e\.alummahnow\.net$/.source);
		expect(RUN_USER_EMAIL.test('e2e+1-1-a@e2eXalummahnow.net')).toBe(false);
		expect(FIRST_PARTY_WORKER_ZONES).toEqual(['alummahnow.net']);
		expect(systemAccountsAdminUrl('https://auth.qa.alummahnow.net')).toBe('https://admin.auth.qa.alummahnow.net/users?view=system');
		expect(systemAccountsAdminUrl('https://auth.example.com')).toBeUndefined();
		const csp = addSecurityHeaders(new Response('')).headers.get('Content-Security-Policy');
		expect(csp).toContain("font-src 'self' https://fonts.gstatic.com https://cdn.alummahnow.net; ");
	});

	it('Contact us goes to the videos site of the environment', () => {
		expect(contactHref(new URL('https://auth.qa.alummahnow.net/x'), 'en', 'ERR-1')).toBe('https://videos.qa.alummahnow.net/en/contact?ref=ERR-1');
		expect(contactHref(new URL('http://localhost:3301/x'), 'en')).toBe(`mailto:${BRAND.email.support}`);
	});
});

describe('code reads the brand', () => {
	it('platform hosts and tenant hosts follow the brand', () => {
		expect(isPlatformHost('www.example.dev', OTHER)).toBe(true);
		expect(isPlatformHost('www.alummahnow.net', OTHER)).toBe(false);
		expect([...tenantCustomDomains('https://auth.example.dev', OTHER).keys()]).toEqual(['localhost', '127.0.0.1', 'auth.example.dev', 'auth.qa.example.dev']);
	});

	it('a brand without the agent services has no agent resources', () => {
		expect(issuerEnvironment('auth.qa.example.dev', OTHER)).toBe('qa');
		expect(agentResources({ OPENAUTH_ISSUER: 'https://auth.qa.example.dev' }, OTHER)).toBeUndefined();
		const withAgents: Brand = { ...OTHER, hosts: { ...OTHER.hosts, agentMcp: { production: 'https://mcp.example.dev/mcp' }, videosApi: { production: 'https://api.example.dev' } } };
		expect(agentResources({ OPENAUTH_ISSUER: 'https://auth.example.dev' }, withAgents)).toEqual({ mcp: 'https://mcp.example.dev/mcp', videosApi: 'https://api.example.dev' });
		expect(agentResources({ OPENAUTH_ISSUER: 'https://auth.qa.example.dev' }, withAgents)).toBeUndefined();
	});

	it('hostUnder matches the domain and its subdomains only', () => {
		expect(hostUnder('example.dev', ['example.dev'])).toBe(true);
		expect(hostUnder('a.b.example.dev', ['example.dev'])).toBe(true);
		expect(hostUnder('badexample.dev', ['example.dev'])).toBe(false);
		expect(hostUnder('example.dev.evil.com', ['example.dev'])).toBe(false);
		expect(hostUnder('example.dev', [])).toBe(false);
	});
});
