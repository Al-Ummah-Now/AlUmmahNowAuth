/** Al Ummah Now: the default brand. Changing a value here changes Al Ummah Now's live output. */
import type { Brand } from '../types.ts';

export const ALUMMAHNOW_BRAND: Brand = {
	id: 'alummahnow',
	name: { en: 'Al Ummah Now', ar: 'الأمة الآن' },
	nameWithArticle: { en: 'an Al Ummah Now' },
	nameWithLam: { ar: 'لأمة الآن' },
	site: {
		url: 'https://www.alummahnow.net',
		// The owner's logo as is (AlUmmahNowUI public/brand/alummah-now-logo-email.png), served from www
		emailLogoUrl: 'https://www.alummahnow.net/brand/alummah-now-logo-email.png',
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
	clients: {
		profile: '109a1087-6626-40f7-8a7f-7f42f83f4f30',
		admin: '1448ed27-39a6-417d-b4c8-07f881e81269',
		confidential: [
			'1448ed27-39a6-417d-b4c8-07f881e81269', // auth admin (dev, stage, production)
			'2448ed27-39a6-417d-b4c8-07f881e81269', // auth admin (QA)
			'aun-mcp-gateway', // the MCP gateway's /connect sign-in check (every environment, AUN-AGENTS)
		],
		pkceRequired: [
			'109a1087-6626-40f7-8a7f-7f42f83f4f30', // profile (QA, stage, production)
			'1448ed27-39a6-417d-b4c8-07f881e81269', // auth admin (stage, production)
			'2448ed27-39a6-417d-b4c8-07f881e81269', // auth admin (QA)
			'e0de3c30-0304-4ac4-86d6-1e185dec0439', // videos web (QA)
			'f0de3c30-0304-4ac4-86d6-1e185dec0439', // videos web (stage, production)
			'b24e39de-601d-463b-b50d-37a0a94e986b', // videos admin (QA)
			'a24e39de-601d-463b-b50d-37a0a94e986b', // videos admin (stage, production)
			'ecda6f18-89cb-415c-b746-7e77184d75a2', // www (QA)
			'd34701ed-03de-43f8-95a8-91cd1e1874bb', // www (stage, production)
			'0e613f49-674b-490a-93e5-97a35d586da1', // CMS (QA)
			'd06fd65a-5b79-45bc-8bfd-a856b8502330', // CMS (stage, production)
			'0abd9eac-e47e-4a1a-90bd-18cffec0303c', // scholar sites (QA)
			'81f2bb95-15c6-4896-b414-be2c24155a74', // scholar sites (stage, production)
			'aun-cli', // aun, the command line (every environment, AUN-AGENTS)
			'aun-mcp-gateway', // the MCP gateway's /connect sign-in check (every environment, AUN-AGENTS)
		],
		adminNative: [
			// prod + stage
			'95adb86e-fdfb-4955-984b-347aa16a5023', // Admin (iOS)
			'6a65d365-1352-4ffa-922f-4053d461ac3a', // Admin (macOS)
			'288b80b9-ecc6-4927-8b5a-bded5aa00e55', // Admin (Windows)
			'6634c4c9-a80d-4961-9427-d997349f8ea2', // Admin (Android)
			'cf0d26c6-4cd1-4bbf-8247-c63a5d417b15', // Admin Tools (desktop)
			// QA
			'77330b47-5747-4058-ba00-921e159f1ced', // Admin (iOS)
			'1c230211-7b90-4d0a-be9d-3068ebd79d5b', // Admin (macOS)
			'306b6f10-d9f0-4609-84a1-23c92da978e9', // Admin (Windows)
			'5b44a4f7-d369-4d12-bc69-028d0276604a', // Admin (Android)
			'75f36653-4dfd-44af-8f67-588a5b7e9613', // Admin Tools (desktop)
		],
		nativePasskey: [
			// prod + stage
			'6f8073c6-754b-4d63-bf80-0546214e0d62', // Studio (iOS / Android)
			'950e2b3b-6353-4472-affe-7c1f57f4e6a4', // Studio (desktop)
			'95adb86e-fdfb-4955-984b-347aa16a5023', // Admin (iOS)
			'6a65d365-1352-4ffa-922f-4053d461ac3a', // Admin (macOS)
			'288b80b9-ecc6-4927-8b5a-bded5aa00e55', // Admin (Windows)
			'6634c4c9-a80d-4961-9427-d997349f8ea2', // Admin (Android)
			// QA
			'45364a42-21f4-4359-a76c-0a1e6615fd7b', // Studio (iOS / Android)
			'29b4792a-caad-4814-a83f-4337bc6a1aeb', // Studio (desktop)
			'77330b47-5747-4058-ba00-921e159f1ced', // Admin (iOS)
			'1c230211-7b90-4d0a-be9d-3068ebd79d5b', // Admin (macOS)
			'306b6f10-d9f0-4609-84a1-23c92da978e9', // Admin (Windows)
			'5b44a4f7-d369-4d12-bc69-028d0276604a', // Admin (Android)
		],
		ageBand: [
			'e0de3c30-0304-4ac4-86d6-1e185dec0439', // videos web (QA)
			'f0de3c30-0304-4ac4-86d6-1e185dec0439', // videos web (stage, production)
			'567a2cbc-dab8-4d5c-9437-a9e61c7120f5', // Viewer (iOS / Android) (stage, production)
			'111648c6-24e6-4c35-8bcf-f50ab5c0d96d', // Viewer (TV) (stage, production)
			'f97abe68-ef61-41b6-bf08-d86650cc7cb3', // Viewer (desktop) (stage, production)
			'6f8073c6-754b-4d63-bf80-0546214e0d62', // Studio (iOS / Android) (stage, production)
			'950e2b3b-6353-4472-affe-7c1f57f4e6a4', // Studio (desktop) (stage, production)
			'31389afb-d4f8-4c26-9492-4c77f4d07e65', // Viewer (iOS / Android) (QA)
			'9c3a81c8-3f9c-4873-abb1-a51e4f1d9543', // Viewer (TV) (QA)
			'ce7de8a4-59dd-4682-ab4d-105399105294', // Viewer (desktop) (QA)
			'45364a42-21f4-4359-a76c-0a1e6615fd7b', // Studio (iOS / Android) (QA)
			'29b4792a-caad-4814-a83f-4337bc6a1aeb', // Studio (desktop) (QA)
		],
	},
	roles: {
		staff: ['platform_admin', 'super_admin', 'admin', 'moderator', 'writer', 'content_editor', 'content_reviewer', 'senior_reviewer', 'billing_admin', 'billing_viewer'],
		labelsAr: {
			admin: 'مشرف',
			'super admin': 'مشرف عام',
			'platform admin': 'مشرف المنصة',
			member: 'عضو',
			// the default role every account gets
			user: 'مستخدم',
			moderator: 'مراقب',
			scholar: 'عالم',
			writer: 'كاتب',
			creator: 'صانع محتوى',
			'content editor': 'محرر المحتوى',
			'content reviewer': 'مراجع محتوى',
			'senior reviewer': 'مراجع أول',
			'billing admin': 'مشرف الفوترة',
			'billing viewer': 'مطّلع على الفوترة',
		},
		labelsEn: {
			'billing admin': 'Billing Admin',
			'billing viewer': 'Billing Viewer',
		},
		descriptionsAr: {
			'Edit website content in the CMS': 'تحرير محتوى الموقع في نظام إدارة المحتوى',
			'Manage plans, assignments and overrides': 'إدارة الخطط وتعييناتها والتجاوزات',
			'View plans, assignments and overrides': 'عرض الخطط وتعييناتها والتجاوزات',
			'Can open every brand on the platform': 'يمكنه فتح كل العلامات على المنصة',
			'Administrative access': 'صلاحيات الإدارة',
			'Basic member access': 'صلاحيات العضو الأساسية',
			'Video platform content moderation': 'الإشراف على محتوى منصة المرئيات',
			'Writes and edits Al Ummah Now': 'يكتب ويحرّر محتوى الأمة الآن',
			'Writes articles in the CMS (own posts only) for their scholar page on www': 'يكتب مقالات في نظام إدارة المحتوى (منشوراته فقط) لصفحته العلمية على الموقع',
			'Decides videos and images held by pre-publication review (not escalations)': 'يقرّر في المرئيات والصور المعلّقة في المراجعة قبل النشر (دون الحالات المصعّدة)',
			'Decides held items including escalations, minor-present items and appeals': 'يقرّر في العناصر المعلّقة، ومنها الحالات المصعّدة والعناصر التي يظهر فيها قاصرون والطعون',
		},
	},
	services: {
		errorsIngest: true,
		sitesRegistry: true,
		videosErase: true,
		frontChannelLogout: true,
		invites: true,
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
