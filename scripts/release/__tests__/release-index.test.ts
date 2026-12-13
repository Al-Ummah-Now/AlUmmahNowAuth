import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import {
	enqueueReleaseChecks, readFeed, retryReleaseJob, runReleaseQueue,
} from '../../../apps/admin/app/lib/release-index.server';

const repo = 'AlUmmahNowAuth';
const tag = 'v2026.12.12';
const date = '2026-12-12T15:00:00Z';
const feed = `<feed><entry><link href="https://github.com/Al-Ummah-Now/${repo}/releases/tag/${tag}"/><updated>${date}</updated>
<content type="html">&lt;p&gt;Production release&lt;/p&gt;</content></entry></feed>`;

function storage() {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(readFileSync('apps/auth/migrations/0064_admin_release_notes.sql', 'utf8'));
	const prepare = (sql: string) => {
		const statement = sqlite.prepare(sql);
		return {
			bind: (...values: (string | number)[]) => ({
				run: async () => ({ meta: { changes: statement.run(...values).changes } }),
				all: async () => ({ results: statement.all(...values) }),
			}),
		};
	};
	const facade = {
		prepare,
		batch: async (writes: { run: () => Promise<unknown> }[]) => {
			for (const write of writes) await write.run();
		},
	};
	return { sqlite, db: facade as unknown as Parameters<typeof runReleaseQueue>[0] };
}

afterEach(() => vi.unstubAllGlobals());

it('reads only stable release links from the public Atom feed', () => {
	expect(readFeed(repo, feed)).toEqual([{ tag, source: { published: date, updated: date, html: true, body: '<p>Production release</p>' } }]);
	expect(readFeed('openauth', feed)).toEqual([]);
	expect(() => readFeed(repo, '<html>bad response</html>')).toThrow();
});

it('backfills missing assets and keeps local editorial copy on reindex', async () => {
	const { sqlite, db } = storage();
	let source = feed;
	vi.stubGlobal('fetch', vi.fn(async (url: string) => {
		if (url.endsWith(`${repo}/releases.atom`)) return new Response(source);
		if (url.endsWith('releases.atom')) return new Response('<feed/>');
		if (new URL(url).hostname === 'api.github.com') return Response.json([]);
		return new Response(null, { status: 404 });
	}));
	await enqueueReleaseChecks(db);
	await runReleaseQueue(db);
	await runReleaseQueue(db);
	expect(sqlite.prepare('SELECT product FROM admin_release_notes ORDER BY product').all().map(({ product }) => product)).toEqual(['auth', 'profile']);
	sqlite.exec(`UPDATE admin_release_notes SET editorial = '{"summary":{"en":"Edited","ar":"عُدّل"}}' WHERE product = 'auth'`);
	source = source.replace(date, '2026-12-13T15:00:00Z').replace('Production release', 'Rolled back');
	await enqueueReleaseChecks(db);
	await runReleaseQueue(db);
	await runReleaseQueue(db);
	const updated = sqlite.prepare("SELECT notes, editorial FROM admin_release_notes WHERE product = 'auth'").get() as { notes: string; editorial: string };
	expect(JSON.parse(updated.notes)).toMatchObject({ status: 'rolled-back', summary: { en: expect.stringContaining('Accounts Admin') } });
	expect(JSON.parse(updated.editorial).summary.en).toBe('Edited');
	sqlite.close();
});

it('sends exhausted jobs to the dead-letter state and allows a successful retry', async () => {
	const { sqlite, db } = storage();
	await enqueueReleaseChecks(db);
	vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
	for (let attempt = 0; attempt < 5; attempt++) {
		await runReleaseQueue(db);
		sqlite.exec('UPDATE admin_release_jobs SET available_at = 0');
	}
	const job = () => sqlite.prepare("SELECT state, attempts, logs FROM admin_release_jobs WHERE repo = ? AND tag = '@feed'").get(repo);
	expect(job()).toMatchObject({ state: 'dead', attempts: 5, logs: expect.stringContaining('HTTP 503') });
	await retryReleaseJob(db, repo, '@feed');
	vi.stubGlobal('fetch', vi.fn(async () => new Response('<feed/>')));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'done', attempts: 1, logs: expect.stringContaining('Indexed') });
	sqlite.close();
});
