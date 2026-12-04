/** Al Ummah Now: the default brand. Changing a value here changes Al Ummah Now's live output. */
import type { Brand } from '../types.ts';

export const ALUMMAHNOW_BRAND: Brand = {
	id: 'alummahnow',
	name: { en: 'Al Ummah Now', ar: 'الأمة الآن' },
	nameWithArticle: { en: 'an Al Ummah Now' },
	nameWithLam: { ar: 'لأمة الآن' },
	site: {
		url: 'https://www.alummahnow.net',
		// The owner's logo as is (AlUmmahNowUI public/brand/alummah-now-logo.png), served from www
		emailLogoUrl: 'https://www.alummahnow.net/brand/alummah-now-logo.png',
	},
	hosts: {
		zone: 'alummahnow.net',
		auth: {
			issuer: { production: 'https://auth.alummahnow.net', stage: 'https://auth.stage.alummahnow.net', qa: 'https://auth.qa.alummahnow.net' },
			profile: { production: 'https://profile.auth.alummahnow.net', stage: 'https://profile.auth.stage.alummahnow.net', qa: 'https://profile.auth.qa.alummahnow.net' },
			admin: { production: 'https://admin.auth.alummahnow.net', stage: 'https://admin.auth.stage.alummahnow.net', qa: 'https://admin.auth.qa.alummahnow.net' },
		},
		platformDomains: ['alummahnow.net', 'alummahnow.com', 'alummahnow.app'],
		shortLinkDomains: ['alummahnow.link'],
		// Domain plan: scholar sites and the SaaS zone live on .org
		siteZoneDomains: ['alummahnow.org'],
		e2eEmailDomain: 'e2e.alummahnow.net',
		docs: 'https://alummahnow.dev/en/auth/',
		fontCdn: 'https://cdn.alummahnow.net',
		apps: {
			www: { production: 'https://www.alummahnow.net', stage: 'https://www.stage.alummahnow.net', qa: 'https://www.qa.alummahnow.net' },
			videos: { production: 'https://videos.alummahnow.net', qa: 'https://videos.qa.alummahnow.net' },
			cms: { production: 'https://cms.alummahnow.net', stage: 'https://cms.stage.alummahnow.net', qa: 'https://cms.qa.alummahnow.net' },
			contentAdmin: { production: 'https://admin.alummahnow.net', qa: 'https://admin.qa.alummahnow.net' },
		},
		videosApi: { production: 'https://videos.api.alummahnow.net', stage: 'https://videos.api.stage.alummahnow.net', qa: 'https://videos.api.qa.alummahnow.net' },
		agentMcp: { production: 'https://mcp.alummahnow.net/mcp', stage: 'https://mcp.stage.alummahnow.net/mcp', qa: 'https://mcp.qa.alummahnow.net/mcp' },
	},
	fileSlug: 'alummahnow',
	theme: {
		defaultThemeId: 'fawanees',
		// www's tokens (AlUmmahNowUI src/styles/global.css), as email-safe hex
		email: {
			light: {
				page: '#f2f6f5', // mist
				card: '#ffffff', // paper
				text: '#12282f', // ink
				soft: '#435c63', // ink-soft
				line: '#d3dfdd',
				link: '#0a5c6e',
				button: '#0b3443', // night
				buttonText: '#ffffff',
				codeBg: '#fff4e3', // notice-bg
				codeLine: '#f1d3a6',
				codeText: '#0b3443',
				accent: '#8a5a12', // brass
				warnBg: '#fff4e3',
				warnLine: '#f5a443',
			},
			dark: {
				page: '#09151e',
				card: '#0e2b3d',
				text: '#f7f1e8',
				soft: '#b0c0c8',
				line: '#184456',
				link: '#fbc661',
				button: '#f5a443', // lantern
				buttonText: '#072832', // night-deep
				codeBg: '#133a4e',
				codeLine: '#3d6475',
				codeText: '#fbefd0',
				accent: '#f5cf92',
				warnBg: '#133a4e',
				warnLine: '#f5a443',
			},
			header: '#0b3443', // night: the band is dark in both modes
			headerText: '#e6f0ef', // on-night
			lantern: '#f5a443',
		},
	},
	email: {
		from: 'Al Ummah Now <login@alummahnow.net>',
		support: 'support@alummahnow.net',
	},
};
