/**
 * No new hard-coded brand strings (white-label Auth). Values belong in packages/ui/src/brand;
 * code reads them from BRAND. See scripts/brand/scan.ts.
 */
import { describe, expect, it } from 'vitest';
import { BRAND_PATTERN, readBaseline, scan } from '../brand/scan.ts';
import { ALUMMAHNOW_BRAND } from '../../packages/ui/src/brand/default/brand.ts';
import { BRAND, brandNow } from '../../packages/ui/src/brand/index.ts';

describe('brand strings', () => {
	const now = scan();
	const baseline = readBaseline();

	it('no file gains a hard-coded brand name or host (use BRAND from packages/ui/src/brand)', () => {
		const grew = Object.entries(now)
			.filter(([f, n]) => n > (baseline[f] ?? 0))
			.map(([f, n]) => `${f}: ${baseline[f] ?? 0} → ${n}`);
		expect(grew).toEqual([]);
	});

	it('the baseline is tight (run: node --experimental-strip-types scripts/brand/scan.ts --write)', () => {
		const shrank = Object.entries(baseline)
			.filter(([f, n]) => (now[f] ?? 0) < n)
			.map(([f, n]) => `${f}: ${n} → ${now[f] ?? 0}`);
		expect(shrank).toEqual([]);
	});

	it('Al Ummah Now is the default brand, unchanged', () => {
		expect(brandNow()).toBe(ALUMMAHNOW_BRAND);
		expect(BRAND.email.from).toBe('Al Ummah Now <login@alummahnow.net>');
		expect(BRAND.email.support).toBe('support@alummahnow.net');
		expect(BRAND.fileSlug).toBe('alummahnow');
		expect(BRAND.name).toEqual({ en: 'Al Ummah Now', ar: 'الأمة الآن' });
		expect(BRAND.nameWithArticle.en).toBe('an Al Ummah Now');
		expect(BRAND.nameWithLam.ar).toBe('لأمة الآن');
		expect(BRAND.theme.defaultThemeId).toBe('fawanees');
		expect(BRAND.theme.email.header).toBe('#0b3443');
		expect(BRAND.theme.email.lantern).toBe('#f5a443');
		expect(BRAND.site).toEqual({ url: 'https://www.alummahnow.net', emailLogoUrl: 'https://www.alummahnow.net/brand/alummah-now-logo-email.png' });
	});

	it("Al Ummah Now's hosts are unchanged", () => {
		const h = BRAND.hosts;
		expect(h.zone).toBe('alummahnow.net');
		expect(h.auth.issuer).toEqual({ production: 'https://auth.alummahnow.net', stage: 'https://auth.stage.alummahnow.net', qa: 'https://auth.qa.alummahnow.net' });
		expect(h.auth.profile.production).toBe('https://profile.auth.alummahnow.net');
		expect(h.auth.admin.production).toBe('https://admin.auth.alummahnow.net');
		expect(h.platformDomains).toEqual(['alummahnow.net', 'alummahnow.com', 'alummahnow.app']);
		expect(h.shortLinkDomains).toEqual(['alummahnow.link']);
		expect(h.siteZoneDomains).toEqual(['alummahnow.org']);
		expect(h.e2eEmailDomain).toBe('e2e.alummahnow.net');
		expect(h.docs).toBe('https://alummahnow.dev/en/auth/');
		expect(h.fontCdn).toBe('https://cdn.alummahnow.net');
		expect(Object.keys(h.apps)).toEqual(['www', 'videos', 'cms', 'contentAdmin']);
		expect(h.videosApi?.production).toBe('https://videos.api.alummahnow.net');
		expect(h.agentMcp?.qa).toBe('https://mcp.qa.alummahnow.net/mcp');
	});

	it("Al Ummah Now's clients and roles are unchanged", () => {
		expect(BRAND.clients.profile).toBe('109a1087-6626-40f7-8a7f-7f42f83f4f30');
		expect(BRAND.clients.admin).toBe('1448ed27-39a6-417d-b4c8-07f881e81269');
		// The MCP gateway's /connect sign-in check (AUN-AGENTS) is the third confidential, fifteenth PKCE client
		expect(BRAND.clients.confidential).toHaveLength(3);
		expect(BRAND.clients.confidential).toContain('aun-mcp-gateway');
		expect(BRAND.clients.pkceRequired).toHaveLength(15);
		expect(BRAND.clients.pkceRequired).toContain('aun-mcp-gateway');
		expect(BRAND.clients.adminNative).toHaveLength(10);
		expect(BRAND.clients.nativePasskey).toHaveLength(12);
		expect(BRAND.clients.ageBand).toHaveLength(12);
		expect(BRAND.roles.staff).toHaveLength(10);
		expect(BRAND.roles.labelsAr['super admin']).toBe('مشرف عام');
		expect(BRAND.roles.descriptionsAr['Writes and edits Al Ummah Now']).toBe('يكتب ويحرّر محتوى الأمة الآن');
	});

	it("Al Ummah Now's companion services stay enabled", () => {
		expect(BRAND.services).toEqual({
			errorsIngest: true,
			sitesRegistry: true,
			videosErase: true,
			frontChannelLogout: true,
			invites: true,
		});
	});

	it('the pattern catches every spelling', () => {
		for (const s of ['Al Ummah Now', 'AlUmmahNow', 'alummahnow.net', 'al-ummah-now', 'الأمة الآن', 'لأمة الآن']) {
			expect(s.match(BRAND_PATTERN)?.length, s).toBe(1);
		}
		expect('@al-ummah-now/openauth'.match(BRAND_PATTERN)).toBeNull();
	});
});
