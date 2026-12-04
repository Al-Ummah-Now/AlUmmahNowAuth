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
	site: { url: string; emailLogoUrl: string };
	/** Used in file names people download (e.g. "<slug>-account.json"). */
	fileSlug: string;
	/** The brand's look. The theme belongs to the brand: pages, profile, admin and email. */
	theme: {
		/** Built-in theme package the pages use when nothing else is chosen. */
		defaultThemeId: string;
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
