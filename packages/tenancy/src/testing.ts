/** A made-up second tenant, for tests and the local stack only. It shares nothing with the deployment's own brand. */
import type { Brand, EmailColors } from '../../ui/src/brand/types.ts';
import type { Tenant } from './registry.ts';

const colors: EmailColors = {
	page: '#f4f4f8', card: '#ffffff', text: '#1b1b2a', soft: '#55556a', line: '#dcdce6', link: '#4a2fb5', button: '#4a2fb5',
	buttonText: '#ffffff', codeBg: '#f0edfb', codeLine: '#cfc5f2', codeText: '#2b1a75', accent: '#4a2fb5', warnBg: '#fff5e0', warnLine: '#e0a030',
};

const perEnv = (app: string) => ({ production: `https://${app}.testbrand.test`, stage: `https://${app}.stage.testbrand.test`, qa: `https://${app}.qa.testbrand.test` });

export const TEST_BRAND: Brand = {
	id: 'testbrand',
	name: { en: 'Test Brand', ar: 'علامة تجريبية' },
	nameWithArticle: { en: 'a Test Brand' },
	nameWithLam: { ar: 'لعلامة تجريبية' },
	site: { url: 'https://www.testbrand.test', emailLogoUrl: 'https://www.testbrand.test/logo.png' },
	hosts: {
		zone: 'testbrand.test',
		auth: { issuer: perEnv('auth'), profile: perEnv('account'), admin: perEnv('accounts-admin') },
		platformDomains: ['testbrand.test'],
		shortLinkDomains: [],
		siteZoneDomains: [],
		e2eEmailDomain: 'e2e.testbrand.test',
		apps: { videos: perEnv('videos') },
	},
	clients: {
		profile: 'testbrand-profile',
		admin: 'testbrand-admin',
		confidential: ['testbrand-admin'],
		pkceRequired: ['testbrand-profile', 'testbrand-admin'],
		adminNative: [],
		nativePasskey: [],
		ageBand: [],
	},
	roles: { staff: ['super_admin', 'admin'], labelsAr: { 'super admin': 'مشرف عام', admin: 'مشرف', member: 'عضو' }, descriptionsAr: {} },
	services: { errorsIngest: false, sitesRegistry: false, videosErase: false, frontChannelLogout: true, invites: true },
	fileSlug: 'testbrand',
	theme: { defaultThemeId: 'classic', email: { light: colors, dark: colors, header: '#2b1a75', headerText: '#ffffff', lantern: '#8a6ff0' } },
	email: { from: 'Test Brand <login@testbrand.test>', support: 'support@testbrand.test' },
};

export const TEST_TENANT: Tenant = { id: 'testbrand', status: 'active', bindingSuffix: 'TESTBRAND', zones: ['testbrand.test'], brand: TEST_BRAND };
