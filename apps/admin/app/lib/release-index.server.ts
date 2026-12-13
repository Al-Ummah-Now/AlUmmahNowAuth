import { withReleaseHistory } from "./release-history";
import { logger } from "./logger.server";
import { githubReleasesBase as base, githubReleaseApiBase as api, githubUrl, releaseRepos, releaseTag, validCopy, validHighlights } from "./release-notes";
import type { Release, ReleaseNotes, ReleaseRepo, Section } from "./release-notes";

const headers = { "User-Agent": "Accounts-Admin-release-index", Accept: "application/vnd.github+json" };
const repos = Object.keys(releaseRepos) as ReleaseRepo[];
const maxAttempts = 5;
const leaseMs = 120_000;
const batchSize = 8;

type Source = { updated: string; published: string; body: string; archive?: number; html?: boolean };
export type ReleaseJob = {
  repo: ReleaseRepo; tag: string; payload: string; attempts: number;
  state: string; available_at: number; updated_at: number; logs: string;
};

function unescape(text: string) {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (entity, key: string) => {
    const known: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (known[key]) return known[key];
    const value = key.startsWith("#x") ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
  });
}

async function bodyText(source: Source) {
  if (!source.html || typeof HTMLRewriter === "undefined") return source.body.trim();
  const text: string[] = [];
  const response = new HTMLRewriter().onDocument({
    text(chunk) { text.push(chunk.text); },
  }).transform(new Response(source.body));
  await response.text();
  return unescape(text.join("")).trim();
}

export function readFeed(repo: ReleaseRepo, xml: string): { tag: string; source: Source }[] {
  if (!/<feed\b/.test(xml)) throw new Error("GitHub returned an invalid release feed");
  return [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)].flatMap(([, item]) => {
    const prefix = `${base}${repo}/releases/tag/`;
    const link = [...item.matchAll(/\bhref="([^"]+)"/g)].map((match) => match[1]).find((url) => url.startsWith(prefix));
    const tag = link?.slice(prefix.length);
    if (!tag || !releaseTag(repo, tag)) return [];
    const updated = /<updated>([^<]+)<\/updated>/.exec(item)?.[1] ?? "";
    if (!Number.isFinite(Date.parse(updated))) throw new Error("GitHub returned a release without a valid date");
    const source = { updated, published: updated, html: true, body: unescape(/<content\b[^>]*>([\s\S]*?)<\/content>/.exec(item)?.[1] ?? "") };
    return [{ tag, source }];
  });
}

function upsert(db: D1Database, repo: ReleaseRepo, tag: string, source: Source) {
  return db.prepare(`INSERT INTO admin_release_jobs (repo, tag, payload)
    VALUES (?, ?, ?) ON CONFLICT(repo, tag) DO UPDATE SET payload = excluded.payload,
      attempts = 0, state = 'queued', available_at = 0
    WHERE json_extract(excluded.payload, '$.updated') > json_extract(admin_release_jobs.payload, '$.updated')
      AND admin_release_jobs.state != 'running'`).bind(repo, tag, JSON.stringify(source));
}

async function fetchPublic(url: string, extra?: HeadersInit) {
  return fetch(url, { headers: { ...headers, ...extra }, signal: AbortSignal.timeout(15_000) });
}

async function archive(db: D1Database, repo: ReleaseRepo, page: number) {
  const response = await fetchPublic(`${api}${repo}/releases?per_page=30&page=${page}`);
  if (!response.ok) throw new Error(`GitHub archive returned HTTP ${response.status}`);
  const releases = await response.json<{ tag_name: string; published_at: string; created_at: string; draft: boolean; prerelease: boolean; body: string | null }[]>();
  const writes = releases.filter((item) => !item.draft && !item.prerelease && releaseTag(repo, item.tag_name)).map((item) =>
    upsert(db, repo, item.tag_name, { updated: item.published_at, published: item.published_at, body: item.body ?? "" }));
  if (response.headers.get("Link")?.includes('rel="next"')) {
    writes.push(upsert(db, repo, `@archive-${page + 1}`, { updated: "", published: "", body: "", archive: page + 1 }));
  }
  return writes;
}

export async function enqueueReleaseChecks(db: D1Database) {
  await db.batch(repos.flatMap((repo) => [
    db.prepare(`INSERT INTO admin_release_jobs (repo, tag, payload) VALUES (?, '@feed', '{}')
      ON CONFLICT(repo, tag) DO UPDATE SET state = 'queued', available_at = 0, attempts = 0 WHERE state = 'done'`).bind(repo),
    db.prepare(`INSERT OR IGNORE INTO admin_release_jobs (repo, tag, payload) VALUES (?, '@archive-1', ?)`)
      .bind(repo, JSON.stringify({ archive: 1 })),
  ]));
}

export async function retryReleaseJob(db: D1Database, repo: string, tag: string) {
  await db.prepare(`UPDATE admin_release_jobs SET state = 'queued', attempts = 0, available_at = 0
    WHERE repo = ? AND tag = ? AND state = 'dead'`).bind(repo, tag).run();
}

export async function legacyNotes(repo: ReleaseRepo, tag: string, source: Source): Promise<Release[]> {
  const text = await bodyText(source);
  const technical = [...source.body.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/gi)].filter(([url]) => githubUrl(url));
  const compare = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/compare\/[^\s<)"\]]+/i.exec(source.body)?.[0] ?? null;
  return releaseRepos[repo].map((product) => ({
    schema: 1, repo, tag, product, publishedAt: source.published, previousTag: null, compareUrl: githubUrl(compare) ? compare : null,
    status: /\bRolled back\b/i.test(source.body) ? "rolled-back" : "live",
    summary: null, highlights: [], migrations: [], deployed: [],
    technical: [...new Map(technical.map(([url, pr]) => [pr, { url, pr: Number(pr), area: product, title: `Pull request #${pr}` }])).values()],
    legacyBody: text.slice(0, 20_000),
  }));
}

export function parseReleaseAsset(repo: ReleaseRepo, tag: string, value: unknown): Release[] {
  const { products, ...meta } = value as ReleaseNotes & { products: Section[] };
  if (meta.schema !== 1 || meta.repo !== repo || meta.tag !== tag || !Number.isFinite(Date.parse(meta.publishedAt)) ||
      !Array.isArray(products) || products.length !== releaseRepos[repo].length ||
      new Set(products.map(({ product }) => product)).size !== products.length ||
      (meta.compareUrl != null && !githubUrl(meta.compareUrl)) ||
      (meta.rollbackUrl != null && !githubUrl(meta.rollbackUrl)) ||
      (meta.rollbacks != null && (!Array.isArray(meta.rollbacks) || !meta.rollbacks.every((item) => githubUrl(item?.url) && (item.reason === undefined || typeof item.reason === "string" && item.reason.length <= 300)))) ||
      (meta.status != null && !["live", "rolled-back", "superseded"].includes(meta.status)) ||
      products.some((entry) => !(releaseRepos[repo] as readonly string[]).includes(entry.product) ||
        (entry.summary !== null && !validCopy(entry.summary)) || !validHighlights(entry.highlights) ||
        !Array.isArray(entry.technical) || !entry.technical.every((pr) => Number.isSafeInteger(pr.pr) && githubUrl(pr.url) && typeof pr.title === "string" && typeof pr.area === "string") ||
        !Array.isArray(entry.migrations) || !entry.migrations.every((item) => typeof item === "string") ||
        !Array.isArray(entry.deployed) || !entry.deployed.every((item) => typeof item.name === "string" && typeof item.version === "string"))) {
    throw new Error("Release notes asset did not match its expected schema, repository or tag");
  }
  return products.map((entry) => ({ ...entry, ...meta, status: meta.status ?? "live" }));
}

async function index(db: D1Database, job: ReleaseJob) {
  const { repo, tag } = job;
  if (tag === "@feed") {
    const response = await fetchPublic(`${base}${repo}/releases.atom`, { Accept: "application/atom+xml" });
    if (!response.ok) throw new Error(`GitHub release feed returned HTTP ${response.status}`);
    return readFeed(repo, await response.text()).map(({ tag, source }) => upsert(db, repo, tag, source));
  }
  const source = JSON.parse(job.payload) as Source;
  if (source.archive) return archive(db, repo, source.archive);
  const response = await fetchPublic(`${base}${repo}/releases/download/${encodeURIComponent(tag)}/release-notes.json`);
  if (!response.ok && response.status !== 404) throw new Error(`GitHub release asset returned HTTP ${response.status}`);
  const releases = response.ok ? parseReleaseAsset(repo, tag, await response.json()) : await legacyNotes(repo, tag, source);
  return releases.map(withNotes);

  function withNotes(release: Release) {
    const notes = withReleaseHistory(release);
    return db.prepare(`INSERT INTO admin_release_notes (repo, tag, product, published_at, notes)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(repo, tag, product) DO UPDATE SET
    notes = excluded.notes, published_at = excluded.published_at`)
    .bind(repo, tag, notes.product, notes.publishedAt, JSON.stringify(notes));
  }
}

async function drainReleaseJobs(db: D1Database) {
  const now = Date.now();
  const { results: jobs } = await db.prepare(`SELECT * FROM admin_release_jobs
    WHERE state IN ('queued', 'running') AND available_at <= ?
    ORDER BY CASE WHEN tag = '@feed' THEN 0 ELSE 1 END, available_at LIMIT ?`).bind(now, batchSize).all<ReleaseJob>();

  await Promise.all(jobs.map(async (job) => {
    const lease = Date.now() + leaseMs;
    const claimed = await db.prepare(`UPDATE admin_release_jobs SET state = 'running', attempts = attempts + 1, available_at = ?
      WHERE repo = ? AND tag = ? AND state = ? AND available_at = ?`)
      .bind(lease, job.repo, job.tag, job.state, job.available_at).run();
    if (!claimed.meta.changes) return;

    const attempts = job.attempts + 1;
    try {
      if (attempts > maxAttempts) throw new Error("The indexing job timed out");
      const writes = await index(db, job);
      await db.batch([...writes, db.prepare(`UPDATE admin_release_jobs SET state = 'done', updated_at = ?,
        logs = substr(logs || ?, -6000) WHERE repo = ? AND tag = ?`)
        .bind(Date.now(), `${new Date().toISOString()} Indexed\n`, job.repo, job.tag)]);
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 400) : "Unknown indexing error";
      logger.warn("Release notes indexing failed", { repo: job.repo, tag: job.tag, attempts, error: message });
      await db.prepare(`UPDATE admin_release_jobs SET state = ?, available_at = ?, updated_at = ?,
        logs = substr(logs || ?, -6000) WHERE repo = ? AND tag = ?`)
        .bind(attempts >= maxAttempts ? "dead" : "queued", Date.now() + 60_000 * 2 ** attempts, Date.now(),
          `${new Date().toISOString()} ${message}\n`, job.repo, job.tag).run();
    }
  }));
}

export async function runReleaseQueue(db: D1Database) {
  await drainReleaseJobs(db);
  // The first pass discovers tags. Index those jobs in the same wake-up.
  await drainReleaseJobs(db);
}
