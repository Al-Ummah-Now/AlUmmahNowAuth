import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { logger } from '../../../apps/admin/app/lib/logger.server';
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

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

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

function singleJob(jobTag: string, payload = JSON.stringify({ published: date, updated: date, body: '' })) {
	const { sqlite, db } = storage();
	sqlite.prepare('INSERT INTO admin_release_jobs (repo, tag, payload) VALUES (?, ?, ?)').run(repo, jobTag, payload);
	const job = () => sqlite.prepare('SELECT state, attempts, available_at, logs FROM admin_release_jobs').get()!;
	const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
	return { sqlite, db, job, warn };
}

it.each([
	['invalid_json', 'private-marker{', 200],
	['invalid_schema', JSON.stringify({ schema: 1, repo, tag, publishedAt: date, products: [null, null] }), 200],
	['invalid_schema', 'null', 200],
	['http', 'private-marker', 410],
	['http', 'private-marker', 403],
] as const)('stops permanent asset errors (%s, case %#) until retried', async (category, body, httpStatus) => {
	const { sqlite, db, job, warn } = singleJob(tag);
	vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: httpStatus })));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'dead', attempts: 1, logs: expect.stringContaining(category) });
	expect(warn).toHaveBeenCalledWith('Release notes indexing failed', {
		jobKind: 'asset', repo, tag, attempt: 1, category, httpStatus, willRetry: false,
	});
	expect(JSON.stringify([job(), warn.mock.calls])).not.toContain('private-marker');
	await retryReleaseJob(db, repo, tag);
	vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'done', attempts: 1 });
	sqlite.close();
});

it.each([
	[403, { 'X-RateLimit-Remaining': '0' }],
	[403, { 'Retry-After': '3600' }],
	[429, {}],
] as const)('respects GitHub throttling on the archive (HTTP %i, case %#)', async (status, headers) => {
	const { sqlite, db, job, warn } = singleJob('@archive-1', '{"archive":1}');
	const reset = Math.floor(Date.now() / 1000) + 1800;
	vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status, headers: { ...headers, 'X-RateLimit-Reset': String(reset) } })));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'queued', attempts: 1 });
	expect(job().available_at).toBeGreaterThanOrEqual('Retry-After' in headers ? (reset + 1800) * 1000 : reset * 1000);
	expect(warn).toHaveBeenCalledWith('Release notes indexing failed', {
		jobKind: 'archive', repo, tag: '@archive-1', attempt: 1, category: 'rate_limit', httpStatus: status, willRetry: true,
	});
	sqlite.close();
});

it('keeps network errors retryable without storing or logging the raw exception', async () => {
	const { sqlite, db, job, warn } = singleJob('@feed');
	vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('https://example.invalid/?private-marker'); }));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'queued', attempts: 1, logs: expect.stringContaining('network') });
	expect(warn).toHaveBeenCalledWith('Release notes indexing failed', {
		jobKind: 'feed', repo, tag: '@feed', attempt: 1, category: 'network', httpStatus: null, willRetry: true,
	});
	expect(JSON.stringify([job(), warn.mock.calls])).not.toContain('private-marker');
	sqlite.close();
});

it('keeps checking a changing feed after a malformed response', async () => {
	const { sqlite, db, job, warn } = singleJob('@feed');
	vi.stubGlobal('fetch', vi.fn(async () => new Response('private-marker')));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'queued', attempts: 1 });
	expect(warn).toHaveBeenCalledWith('Release notes indexing failed', expect.objectContaining({
		jobKind: 'feed', category: 'invalid_feed', httpStatus: 200, willRetry: true,
	}));
	expect(JSON.stringify([job(), warn.mock.calls])).not.toContain('private-marker');
	sqlite.close();
});

it('recognizes a secondary throttle without headers and discards its message', async () => {
	const { sqlite, db, job, warn } = singleJob('@archive-1', '{"archive":1}');
	vi.stubGlobal('fetch', vi.fn(async () => new Response('Secondary rate limit. private-marker', { status: 403 })));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'queued', attempts: 1, logs: expect.stringContaining('rate_limit HTTP 403') });
	expect(JSON.stringify([job(), warn.mock.calls])).not.toContain('private-marker');
	sqlite.close();
});

it('starts a permanently failed feed again on the schedule, after its wait', async () => {
	const { sqlite, db, job } = singleJob('@feed');
	vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
	await runReleaseQueue(db);
	expect(job()).toMatchObject({ state: 'dead', attempts: 1 });
	await enqueueReleaseChecks(db);
	expect(job()).toMatchObject({ state: 'dead' });
	sqlite.exec('UPDATE admin_release_jobs SET available_at = 1');
	await enqueueReleaseChecks(db);
	expect(job()).toMatchObject({ state: 'queued', attempts: 0 });
	sqlite.close();
});
