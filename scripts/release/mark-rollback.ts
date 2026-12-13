import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plain } from './record.ts';

export type RolledWorker = { worker: string; current: string; target: string };

export function rolledWorkers(markdown: string, workers: RolledWorker[]): RolledWorker[] {
	return workers.filter(({ worker, current }) => markdown.includes(`| \`${worker}\` | \`${current}\` |`));
}

export function markRollback(repo: string, workers: RolledWorker[], runUrl: string, publicReason?: string): void {
	if (!workers.length) return;
	const reason = publicReason?.replace(/\s+/g, " ").trim().slice(0, 300);
	const gh = (...args: string[]) => execFileSync('gh', args, {
		encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
	});
	const releases = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`)).flat() as {
		tag_name: string; body: string; assets: { name: string }[];
	}[];
	const dir = mkdtempSync(join(tmpdir(), 'rollback-notes-'));
	try {
		for (const { tag_name: tag, body, assets } of releases) {
			const affected = rolledWorkers(body ?? '', workers);
			if (!affected.length) continue;
			const file = join(dir, 'notes.md');
			const marker = `[Rollback run](${runUrl})`;
			const details = affected.map(({ worker, current, target }) => `- \`${worker}\`: \`${current}\` → \`${target}\``).join('\n');
			if (assets.some(({ name }) => name === 'release-notes.json')) {
				gh('release', 'download', tag, '-R', repo, '--pattern', 'release-notes.json', '--dir', dir, '--clobber');
				const asset = join(dir, 'release-notes.json');
				const notes = JSON.parse(readFileSync(asset, 'utf8'));
				const rollbacks = (notes.rollbacks ?? []).filter((entry: { url: string }) => entry.url !== runUrl);
				writeFileSync(asset, JSON.stringify({
					...notes, status: 'rolled-back', rollbacks: [...rollbacks, { url: runUrl, workers: affected, ...(reason ? { reason } : {}) }],
				}, null, 2) + '\n');
				gh('release', 'upload', tag, asset, '-R', repo, '--clobber');
			}
			if (!body.includes(marker)) {
				writeFileSync(file, `> **Rolled back** / **تم التراجع عن الإصدار** ${marker}\n\n${reason ? `**Reason (English)** ${plain(reason)}\n\n` : ""}${details}\n\n${body}`);
				gh('release', 'edit', tag, '-R', repo, '--notes-file', file);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
