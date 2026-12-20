/**
 * A brand: everything that makes one deployment of Auth "Al Ummah Now" or another product.
 *
 * Auth is white-label per deployment. Each deployment ships one brand (names, hosts, email,
 * theme, copy). Al Ummah Now is the default brand (./default) and its output must not change.
 * Code reads brand values from `BRAND` (./index.ts) and never spells a brand name, domain
 * or address itself; scripts/__tests__/brand-strings.test.ts fails on new hard-coded ones.
 */
export interface LocalizedText {
	en: string;
	ar: string;
}

export interface EmailColors {
	page: string;
	card: string;
	text: string;
	soft: string;
	line: string;
	link: string;
	button: string;
	buttonText: string;
	codeBg: string;
	codeLine: string;
	codeText: string;
	accent: string;
	warnBg: string;
	warnLine: string;
}

export interface EmailPalette {
	light: EmailColors;
	dark: EmailColors;
	/** The header band (dark in both modes) and its text. */
	header: string;
	headerText: string;
	/** Accent line under the header and on quotes. */
	lantern: string;
}

/** The environments a brand deploys. Production always; stage and QA when the brand runs them. */
export type BrandEnv = 'production' | 'stage' | 'qa';

/** One URL per environment. An environment the brand does not run (or the service does not have) is left out. */
export type PerEnv = { production: string } & Partial<Record<Exclude<BrandEnv, 'production'>, string>>;

/** Apps of the brand that are not Auth's own: the account menu's launcher links to them. */
export interface BrandApps {
	/** The public website. */
	www?: PerEnv;
	/** The videos site (also where the error pages' "Contact us" goes). */
	videos?: PerEnv;
	/** The content management app. */
	cms?: PerEnv;
	/** The videos admin. */
	contentAdmin?: PerEnv;
}

export interface BrandHosts {
	/**
	 * The zone every environment's hosts live in: `<app>.<zone>` in production, `<app>.<env>.<zone>`
	 * on stage and QA (e.g. "alummahnow.net"). Known Host suffix, first-party Worker zone, debug hosts.
	 */
	zone: string;
	/** Auth's own hosts: the issuer, the account hub (profile) and the accounts admin. */
	auth: { issuer: PerEnv; profile: PerEnv; admin: PerEnv };
	/** Domains the brand's own apps run on (apex, no dot): never a scholar site, and a referrer from them is "platform". */
	platformDomains: string[];
	/** Short-link domains: never a scholar site, and a referrer from them is "short_link". */
	shortLinkDomains: string[];
	/** The scholar-site zone: sites may live under it, and a referrer from it is "platform". */
	siteZoneDomains: string[];
	/** The email domain E2E test accounts use (no MX: codes go to the QA/stage sink). */
	e2eEmailDomain: string;
	/** Developer docs for the sign-in: `service_documentation` in discovery. Absent: not advertised. */
	docs?: string;
	/** The brand's font CDN origin, allowed in font-src. Absent: fonts come from the page and Google Fonts only. */
	fontCdn?: string;
	/** The brand's other apps, for the launcher. A brand without them leaves this empty. */
	apps: BrandApps;
	/** The videos API (account deletion erases there first; an agent resource). Absent: no such service. */
	videosApi?: PerEnv;
	/** The MCP gateway agents get tokens for (wiki AUN-AGENTS). Absent: no agent resources. */
	agentMcp?: PerEnv;
}

export interface BrandClients {
	/** Account hub (profile) OAuth client id. */
	profile: string;
	/** Default Auth admin OAuth client id (used when ADMIN_CLIENT_ID / OAUTH_CLIENT_ID is unset). */
	admin: string;
	/** Confidential clients that must authenticate with their client secret on authorization_code and refresh_token. */
	confidential: readonly string[];
	/** Clients whose authorization codes require PKCE (or client auth) at /token. */
	pkceRequired: readonly string[];
	/** Staff-only native admin clients: refresh is refused once the user holds no staff role. */
	adminNative: readonly string[];
	/** Public native clients allowed to use native passkey sign-in and registration. */
	nativePasskey: readonly string[];
	/** Clients whose access tokens may carry the `age_band` claim when date-of-birth is enabled. */
	ageBand: readonly string[];
}

export interface BrandRoles {
	/** Normalised staff role names (lower-case, spaces → `_`): passkey enforcement & staff-only native clients. */
	staff: readonly string[];
	/** Arabic display labels keyed by lower-cased space-separated role name (e.g. "super admin"). */
	labelsAr: Record<string, string>;
	/** Optional English display label overrides keyed by lower-cased space-separated role name. */
	labelsEn?: Record<string, string>;
	/** Arabic translations for built-in seeded role descriptions, keyed by the English description text. */
	descriptionsAr: Record<string, string>;
}

export interface BrandServices {
	/** External error-reporting ingest (ERRORS_INGEST_URL): false disables reporting without warning. */
	errorsIngest: boolean;
	/** Dynamic scholar-site redirect registry (SITES_CLIENT_ID / SITES_REGISTRY_URL): false fails closed. */
	sitesRegistry: boolean;
	/** Videos content erasure before Auth account deletion: false deletes Auth account directly without a Videos API. */
	videosErase: boolean;
	/** Front-channel single sign-out hop chain (FRONTCHANNEL_LOGOUT_URLS): false skips walking hops. */
	frontChannelLogout: boolean;
	/** Pre-provisioned creator/user invite routes (/provisioning/invites/* and /invite/*): false turns them off (404). */
	invites: boolean;
}

export interface Brand {
	/** Stable id, lowercase (e.g. "alummahnow"). */
	id: string;
	/** Product name as people see it. */
	name: LocalizedText;
	/** The name after an English indefinite article, for "… admin" ("an Al Ummah Now", "a Hamza Labs"). */
	nameWithArticle: { en: string };
	/** The Arabic name after the preposition لـ ("صيانة لأمة الآن"). */
	nameWithLam: { ar: string };
	/** Public site: the email footer link and logo. */
	site: {
		url: string;
		emailLogoUrl: string;
		/** The accounts admin's header logo, for a tenant that shares another brand's deployment. Absent: its initial. */
		logoUrl?: string;
	};
	/** Hosts and host patterns: issuer, account hub, admin, owned domains and the brand's other services. */
	hosts: BrandHosts;
	/** First-party OAuth client ids and policy lists (PKCE, confidential, native, age band). */
	clients: BrandClients;
	/** Staff role policy and localized role labels/descriptions. */
	roles: BrandRoles;
	/** Optional companion services (errors ingest, sites registry, videos erase, front-channel logout, invites). */
	services: BrandServices;
	/** Used in file names people download (e.g. "<slug>-account.json"). */
	fileSlug: string;
	/** The brand's look. The theme belongs to the brand: pages, profile, admin and email. */
	theme: {
		/** Built-in theme package the pages use when nothing else is chosen. */
		defaultThemeId: string;
		/**
		 * Built-in theme packages made for this brand, with its own logo and art. Only a deployment that
		 * serves several brands needs it: a brand there sees no other package, and a default theme that is
		 * not listed is used for its colours only, without another brand's logo.
		 */
		ownThemeIds?: readonly string[];
		/** Email palette: light and dark cards, the header band and its accent line. */
		email: EmailPalette;
	};
	email: {
		/** RFC 5322 "Name <address>" sender for every email Auth sends. */
		from: string;
		/** Where people write when something is wrong. */
		support: string;
	};
}
