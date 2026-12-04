/**
 * No new hard-coded brand strings (white-label Auth). Values belong in packages/ui/src/brand;
 * code reads them from BRAND. See scripts/brand/scan.ts.
 */
import { describe, expect, it } from 'vitest';
import { BRAND_PATTERN, readBaseline, scan } from '../brand/scan.ts';
import { ALUMMAHNOW_BRAND } from '../../packages/ui/src/brand/default/brand.ts';
import { BRAND } from '../../packages/ui/src/brand/index.ts';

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
		expect(BRAND).toBe(ALUMMAHNOW_BRAND);
		expect(BRAND.email.from).toBe('Al Ummah Now <login@alummahnow.net>');
		expect(BRAND.email.support).toBe('support@alummahnow.net');
		expect(BRAND.fileSlug).toBe('alummahnow');
		expect(BRAND.name).toEqual({ en: 'Al Ummah Now', ar: 'الأمة الآن' });
		expect(BRAND.nameWithArticle.en).toBe('an Al Ummah Now');
		expect(BRAND.nameWithLam.ar).toBe('لأمة الآن');
		expect(BRAND.theme.defaultThemeId).toBe('fawanees');
		expect(BRAND.theme.email.header).toBe('#0b3443');
		expect(BRAND.theme.email.lantern).toBe('#f5a443');
		expect(BRAND.site).toEqual({ url: 'https://www.alummahnow.net', emailLogoUrl: 'https://www.alummahnow.net/brand/alummah-now-logo.png' });
	});

	it('the pattern catches every spelling', () => {
		for (const s of ['Al Ummah Now', 'AlUmmahNow', 'alummahnow.net', 'al-ummah-now', 'الأمة الآن', 'لأمة الآن']) {
			expect(s.match(BRAND_PATTERN)?.length, s).toBe(1);
		}
		expect('@al-ummah-now/openauth'.match(BRAND_PATTERN)).toBeNull();
	});
});
