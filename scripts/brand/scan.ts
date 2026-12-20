/**
 * Hard-coded brand strings outside the brand config (white-label, Hamza Labs Auth plan).
 *
 *   node --experimental-strip-types scripts/brand/scan.ts           (report)
 *   node --experimental-strip-types scripts/brand/scan.ts --write   (rewrite the baseline)
 *
 * Every app reads its brand from packages/ui/src/brand. Today many files still spell
 * "Al Ummah Now", «الأمة الآن» or an alummahnow.* host. baseline.json records how many each
 * file has; scripts/__tests__/brand-strings.test.ts fails when a file gains one (use BRAND
 * instead) and when it loses one (lower the baseline with --write), so the list only shrinks.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const BASELINE_FILE = join(ROOT, 'scripts/brand/baseline.json');

/** The brand folder: the default brand and the docs of the Brand type are where these strings belong. */
const BRAND_HOME = 'packages/ui/src/brand/';
/** Product source: what a deployment ships. Tests, docs, migrations and scripts are checked separately later. */
const SOURCE = /^(apps\/[^/]+\/(src|app)\/|packages\/[^/]+\/src\/)/;
const SKIP = /(\.test\.[cm]?[jt]sx?$|\/__tests__\/|\.md$|\.(png|ico|webp|jpe?g|woff2?|ttf)$)/;
/** "Al Ummah Now", "AlUmmahNow", "alummahnow.net", "al-ummah-now", and the Arabic name (with or without its article), also with non-breaking spaces. The @al-ummah-now package scope is a code name, not brand. */
export const BRAND_PATTERN = /(?<!@)al(?:[\s_-]|\\u00a0|&nbsp;)?ummah(?:[\s_-]|\\u00a0|&nbsp;)?now|أمة(?:\s|\\u00a0|&nbsp;)الآن/gi;

export function sourceFiles(): string[] {
	const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	return out
		.split('\0')
		.filter((f) => f && SOURCE.test(f) && !SKIP.test(f) && !f.startsWith(BRAND_HOME))
		.sort();
}

export function scan(): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const file of sourceFiles()) {
		const n = readFileSync(join(ROOT, file), 'utf8').match(BRAND_PATTERN)?.length ?? 0;
		if (n > 0) counts[file] = n;
	}
	return counts;
}

export function readBaseline(): Record<string, number> {
	return JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Record<string, number>;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const counts = scan();
	const total = Object.values(counts).reduce((a, b) => a + b, 0);
	if (process.argv.includes('--write')) {
		writeFileSync(BASELINE_FILE, `${JSON.stringify(counts, null, '\t')}\n`);
		console.log(`baseline: ${Object.keys(counts).length} files, ${total} mentions`);
	} else {
		for (const [f, n] of Object.entries(counts)) console.log(`${String(n).padStart(4)}  ${f}`);
		console.log(`${Object.keys(counts).length} files, ${total} mentions`);
	}
}
