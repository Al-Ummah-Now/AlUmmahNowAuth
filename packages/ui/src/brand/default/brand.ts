/** Al Ummah Now: the default brand. Changing a value here changes Al Ummah Now's live output. */
import type { Brand } from '../types.ts';

export const ALUMMAHNOW_BRAND: Brand = {
	id: 'alummahnow',
	name: { en: 'Al Ummah Now', ar: 'الأمة الآن' },
	nameWithArticle: { en: 'an Al Ummah Now' },
	site: {
		url: 'https://www.alummahnow.net',
		// The owner's logo as is (AlUmmahNowUI public/brand/alummah-now-logo.png), served from www
		emailLogoUrl: 'https://www.alummahnow.net/brand/alummah-now-logo.png',
	},
	fileSlug: 'alummahnow',
	email: {
		from: 'Al Ummah Now <login@alummahnow.net>',
		support: 'support@alummahnow.net',
	},
};
