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

export interface Brand {
	/** Stable id, lowercase (e.g. "alummahnow"). */
	id: string;
	/** Product name as people see it. */
	name: LocalizedText;
	/** The name after an English indefinite article, for "… admin" ("an Al Ummah Now", "a Hamza Labs"). */
	nameWithArticle: { en: string };
	/** Public site: the email footer link and logo. */
	site: { url: string; emailLogoUrl: string };
	/** Used in file names people download (e.g. "<slug>-account.json"). */
	fileSlug: string;
	email: {
		/** RFC 5322 "Name <address>" sender for every email Auth sends. */
		from: string;
		/** Where people write when something is wrong. */
		support: string;
	};
}
