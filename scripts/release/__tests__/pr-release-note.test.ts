import { expect, it } from 'vitest';
import { parseReleaseNote, releaseEditorial, requiresReleaseNote } from '../pr-release-note.mjs';
import history from '../../../packages/ui/src/brand/default/release-notes-history.json';
import { validCopy, validHighlights } from '../../../apps/admin/app/lib/release-notes';

it('requires both plain language fields or an explicit internal-only note', () => {
	expect(parseReleaseNote('Release note: none')).toBe('none');
	expect(parseReleaseNote('<!-- Release note: none -->')).toBeNull();
	expect(parseReleaseNote('Release note: Retry a failed delivery.\nRelease note (ar): يمكنك إعادة الإرسال.')).toMatchObject({ en: 'Retry a failed delivery.' });
	expect(parseReleaseNote('Release note: Retry.\nRelease note (ar): جرّب 2 مرات.')).toBeNull();
	expect(parseReleaseNote('Release note: Retry.\nRelease note (ar): جرّب Retry.')).toBeNull();
	expect(requiresReleaseNote(['apps/auth/src/index.ts'], ['apps/'])).toBe(true);
	expect(requiresReleaseNote(['apps/auth/src/index.test.ts', 'docs/example.md'], ['apps/'])).toBe(false);
});

it('prefers feature copy and ignores missing, internal and Dependabot notes', () => {
	const copy = 'Release note: Open a shared account from its link.\nRelease note (ar): افتح حسابًا مشتركًا من رابطه.';
	const editorial = releaseEditorial([
		{ title: 'fix', body: 'Release note: Recover a lost session.\nRelease note (ar): استعد جلسة مفقودة.' },
		{ title: 'feat', body: copy },
		{ title: 'internal', body: 'Release note: none' },
		{ title: 'legacy' },
		{ title: 'dependencies', body: copy, author: 'dependabot[bot]' },
	], (title: string) => title === 'feat' ? 'new' : 'fixed');
	expect(editorial.summary?.en).toBe('Open a shared account from its link.');
	expect(editorial.highlights).toHaveLength(1);
	expect(releaseEditorial([{ title: 'legacy' }], () => 'fixed')).toEqual({ summary: null, highlights: [] });
});

it('stores valid bilingual highlights and sources for each historical release', () => {
	for (const repo of Object.values(history)) {
		for (const entry of Object.values(repo)) {
			expect(validCopy(entry.summary)).toBe(true);
			expect(validHighlights(entry.highlights)).toBe(true);
			expect(entry.highlights.length).toBeGreaterThanOrEqual(1);
			expect(entry.highlights.length).toBeLessThanOrEqual(4);
			expect(entry.sources.length).toBeGreaterThanOrEqual(1);
		}
	}
});
