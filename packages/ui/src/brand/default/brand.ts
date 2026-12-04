/** Al Ummah Now: the default brand. Changing a value here changes Al Ummah Now's live output. */
import type { Brand } from '../types.ts';

export const ALUMMAHNOW_BRAND: Brand = {
	id: 'alummahnow',
	name: { en: 'Al Ummah Now', ar: 'الأمة الآن' },
	fileSlug: 'alummahnow',
	email: {
		from: 'Al Ummah Now <login@alummahnow.net>',
		support: 'support@alummahnow.net',
	},
};
