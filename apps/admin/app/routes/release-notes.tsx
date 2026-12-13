import { withReleaseHistory } from "../lib/release-history";
import { formatNumber } from "../../../../packages/ui/src/format";
import { useEffect, useState } from "react";
import { Link, useFetcher, useLoaderData, useLocation, useRevalidator, useSearchParams } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { AdminLayout } from "../components/admin-layout";
import { AdminTime } from "../components/admin-time";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { getCloudflare } from "../lib/cloudflare-context";
import { getAuthServerUrl } from "../lib/config";
import { langOf } from "../lib/deletion-copy";
import { adminUserOf, type AdminEnv } from "../lib/passkeys.server";
import { withLang } from "../lib/shell-copy";
import { enqueueReleaseChecks, retryReleaseJob, runReleaseQueue, type ReleaseJob } from "../lib/release-index.server";
import { releaseNotesCopy } from "../lib/release-notes-copy";
import { releaseRepos, validCopy, validHighlights, type Editorial, type Highlight, type Release } from "../lib/release-notes";

type Env = AdminEnv & { AUTH_DB: D1Database };
const products = ["auth", "profile", "openauth"] as const;
export const meta: MetaFunction = ({ location }) => [{ title: releaseNotesCopy(langOf(location.search)).title }];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { env: bindings } = getCloudflare(context);
  const env = bindings as Env;
  const user = await adminUserOf(request, env);
  const db = env.AUTH_DB;
  const [{ results: notes }, { results: jobs }] = await Promise.all([
    db.prepare("SELECT notes, editorial FROM admin_release_notes ORDER BY published_at DESC, tag DESC, product")
      .all<{ notes: string; editorial: string | null }>(),
    db.prepare("SELECT * FROM admin_release_jobs ORDER BY CASE state WHEN 'dead' THEN 0 WHEN 'running' THEN 1 WHEN 'queued' THEN 2 ELSE 3 END, updated_at DESC LIMIT 60")
      .all<ReleaseJob>(),
  ]);
  const releases = notes.map(({ notes, editorial }) => withReleaseHistory(JSON.parse(notes), editorial ? JSON.parse(editorial) : null));
  const live = new Set<string>();
  for (const release of releases) {
    if (release.status !== "live") continue;
    if (live.has(release.product)) release.status = "superseded";
    else live.add(release.product);
  }
  return { releases, jobs, user: { id: user.id, email: user.email }, authServerUrl: getAuthServerUrl(request, env), passkeyGraceUntil: user.passkeyGraceUntil };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const { env: bindings, ctx } = getCloudflare(context);
  const env = bindings as Env;
  const user = await adminUserOf(request, env);
  if (request.headers.get("Origin") !== new URL(request.url).origin) throw new Response(null, { status: 403 });
  const form = await request.formData();
  const db = env.AUTH_DB;
  const intent = form.get("intent");
  const repo = String(form.get("repo") ?? "");
  const tag = String(form.get("tag") ?? "");
  if (intent === "seen") {
    const seen = String(form.get("publishedAt") ?? "");
    await db.prepare(`INSERT INTO admin_release_seen (admin_id, seen_at)
      SELECT ?, ? WHERE EXISTS (SELECT 1 FROM admin_release_notes WHERE published_at = ?)
      ON CONFLICT(admin_id) DO UPDATE SET seen_at = max(excluded.seen_at, admin_release_seen.seen_at)`)
      .bind(user.id, seen, seen).run();
    return { result: "seen" as const };
  }
  if (intent === "check" || intent === "retry") {
    if (intent === "check") await enqueueReleaseChecks(db);
    else await retryReleaseJob(db, repo, tag);
    ctx?.waitUntil(runReleaseQueue(db));
    return { result: "checked" as const };
  }
  if (intent !== "edit") throw new Response(null, { status: 400 });
  const product = String(form.get("product") ?? "");
  const summary = { en: String(form.get("summary-en") ?? "").trim(), ar: String(form.get("summary-ar") ?? "").trim() };
  const highlights: Highlight[] = form.getAll("highlight-kind").map((kind, index) => ({
    kind: kind as Highlight["kind"], en: String(form.getAll("highlight-en")[index] ?? "").trim(),
    ar: String(form.getAll("highlight-ar")[index] ?? "").trim(),
  }));
  if (!validCopy(summary) || !validHighlights(highlights)) return { result: "invalid" as const };
  const editorial: Editorial = { summary, highlights };
  const next = JSON.stringify(editorial);
  await db.batch([
    db.prepare(`INSERT INTO admin_release_edits (repo, tag, product, admin_id, edited_at, before, after)
      SELECT repo, tag, product, ?, ?, coalesce(editorial, json_object('summary', json_extract(notes, '$.summary'),
        'highlights', json_extract(notes, '$.highlights'))), ? FROM admin_release_notes WHERE repo = ? AND tag = ? AND product = ?`)
      .bind(user.id, new Date().toISOString(), next, repo, tag, product),
    db.prepare("UPDATE admin_release_notes SET editorial = ? WHERE repo = ? AND tag = ? AND product = ?").bind(next, repo, tag, product),
  ]);
  return { result: "saved" as const };
}

function EditNotes({ release, lang }: { release: Release; lang: "en" | "ar" }) {
  const t = releaseNotesCopy(lang);
  const fetcher = useFetcher<typeof action>();
  const [highlights, setHighlights] = useState(() => release.highlights.map((line, id) => ({ ...line, id })));
  return (
    <details className="border-t border-border pt-4">
      <summary className="cursor-pointer font-medium">{t.edit}</summary>
      <fetcher.Form method="post" action={withLang("/release-notes", lang)} className="mt-4 space-y-3">
        <input type="hidden" name="repo" value={release.repo} />
        <input type="hidden" name="tag" value={release.tag} />
        <input type="hidden" name="product" value={release.product} />
        {(["en", "ar"] as const).map((language) => (
          <label key={language} className="block text-sm">
            {t.summary} ({t[language]})
            <textarea required name={`summary-${language}`} dir={language === "ar" ? "rtl" : "ltr"} maxLength={2000}
              className="mt-1 block w-full rounded-md border border-input bg-background p-2" defaultValue={release.summary?.[language]} />
          </label>
        ))}
        {highlights.map((line) => (
          <fieldset key={line.id} className="space-y-2 rounded-md border border-border p-3">
            <legend>{t.highlight}</legend>
            <label className="block text-sm">{t.kind}{" "}
              <select name="highlight-kind" defaultValue={line.kind} className="rounded-md border border-input bg-background p-1">
                {Object.entries(t.kinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
              </select>
            </label>
            {(["en", "ar"] as const).map((language) => (
              <label key={language} className="block text-sm">
                {t[language]}
                <textarea required name={`highlight-${language}`} dir={language === "ar" ? "rtl" : "ltr"} maxLength={2000}
                  className="mt-1 block w-full rounded-md border border-input bg-background p-2" defaultValue={line[language]} />
              </label>
            ))}
            <Button type="button" variant="ghost" onClick={() => setHighlights((lines) => lines.filter(({ id }) => id !== line.id))}>{t.remove}</Button>
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setHighlights((lines) => [
            ...lines, { id: (lines.at(-1)?.id ?? -1) + 1, kind: "improved", en: "", ar: "" },
          ])}>{t.add}</Button>
          <Button name="intent" value="edit" disabled={fetcher.state !== "idle"}>{t.save}</Button>
        </div>
        {fetcher.data?.result === "invalid" && <p role="alert">{t.invalid}</p>}
        {fetcher.data?.result === "saved" && <p role="status">{t.saved}</p>}
      </fetcher.Form>
    </details>
  );
}

const badgeClass = "inline-flex rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium";

function VersionChip({ tag }: { tag: string }) {
  return <code dir="ltr" className="inline-flex whitespace-nowrap rounded-md border border-border bg-background/50 px-2 py-0.5 text-xs font-medium [unicode-bidi:isolate]">{tag}</code>;
}

function jobId(job: ReleaseJob) {
  return `index-job-${job.repo}-${job.tag.replace(/^@/, "")}`;
}

function JobTitle({ job, lang }: { job: ReleaseJob; lang: "en" | "ar" }) {
  const t = releaseNotesCopy(lang);
  const names = releaseRepos[job.repo].map((product) => t[product]).join(lang === "ar" ? "، " : ", ");
  return <>
    <span>{names}</span>
    {job.tag.startsWith("@") ? <span className="text-xs text-muted-foreground">{job.tag === "@feed" ? t.feed : t.archive}</span> : <VersionChip tag={job.tag} />}
  </>;
}

function jobReason(job: ReleaseJob, t: ReturnType<typeof releaseNotesCopy>) {
  const latest = job.logs.trimEnd().split("\n").at(-1) ?? "";
  const unavailable = /HTTP 5\d\d|timed? ?out|timeout|fetch failed|network/i.test(latest);
  const invalid = /invalid|expected schema|without a valid date/i.test(latest);
  if ((job.state === "queued" && job.attempts > 0) || job.state === "dead") {
    const reason = unavailable ? t.jobReason.unavailable : invalid ? t.jobReason.invalid : t.jobReason.failed;
    return `${reason} ${job.state === "dead" ? t.needsRetry : t.autoRetry}`;
  }
  return job.state === "done" ? t.jobReason.done : job.state === "running" ? t.jobReason.running : t.jobReason.queued;
}

export default function ReleaseNotesPage() {
  const { releases, jobs, user, authServerUrl, passkeyGraceUntil } = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const lang = langOf(params);
  const t = releaseNotesCopy(lang);
  const fetcher = useFetcher<typeof action>();
  const { submit: markSeen } = useFetcher<typeof action>();
  const { revalidate } = useRevalidator();
  const latest = releases[0]?.publishedAt;
  const [query, setQuery] = useState("");
  const product = params.get("product") ?? "";
  const target = location.hash.slice(1) || params.get("release");
  const shown = releases.filter((release) => (!product || release.product === product) && [
    release.tag, release.summary?.[lang], ...release.highlights.map((line) => line[lang]),
    ...release.technical.map((pr) => pr.title),
  ].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    if (latest) void markSeen({ intent: "seen", publishedAt: latest }, { method: "post", action: withLang("/release-notes", lang) });
  }, [latest, lang, markSeen]);
  useEffect(() => {
    const destination = target && document.getElementById(target);
    if (!destination) return;
    const disclosure = destination.closest<HTMLDetailsElement>("#indexing-jobs");
    if (disclosure) disclosure.open = true;
    destination.scrollIntoView();
  }, [target, product]);
  const pending = jobs.some(({ state }) => state === "queued" || state === "running");
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => { if (!document.hidden) void revalidate(); }, 5000);
    return () => window.clearInterval(timer);
  }, [pending, revalidate]);
  const busy = fetcher.state !== "idle";
  const failed = jobs.filter(({ state }) => state === "dead");
  return (
    <AdminLayout user={user} authServerUrl={authServerUrl} passkeyGraceUntil={passkeyGraceUntil}>
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
            <p className="mt-2 text-muted-foreground">{t.help}</p>
          </div>
          <fetcher.Form method="post" action={withLang("/release-notes", lang)}>
            <Button variant="outline" name="intent" value="check" disabled={busy}>{busy ? t.checking : t.check}</Button>
          </fetcher.Form>
        </header>
        {fetcher.data?.result === "checked" && <p role="status" className="text-sm text-muted-foreground">{t.checked}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {(["", ...products] as const).map((value) => (
              <Button type="button" key={value} variant={product === value ? "default" : "ghost"} size="sm"
                aria-pressed={product === value} onClick={() => setParams((current) => {
                  const next = new URLSearchParams(current);
                  if (value) next.set("product", value); else next.delete("product");
                  return next;
                })}>{value ? t[value] : t.all}</Button>
            ))}
          </div>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t.search}
            placeholder={t.search} className="w-full rounded-md border border-input bg-background px-3 py-2 sm:w-56" />
        </div>
        {failed.length > 0 && <section aria-labelledby="release-needs-action" className="rounded-lg border border-destructive bg-card p-4">
          <h2 id="release-needs-action" className="font-semibold">{t.errors}</h2>
          <ul className="mt-2 space-y-1">
            {failed.map((job) => <li key={jobId(job)}>
              <Link className="inline-flex flex-wrap items-center gap-2 text-sm underline" to={{ search: location.search, hash: `#${jobId(job)}` }}>
                <JobTitle job={job} lang={lang} />
              </Link>
            </li>)}
          </ul>
        </section>}
        {shown.length === 0 && <Card><CardContent className="py-8 text-center text-muted-foreground">{busy || pending ? t.checking : t.empty}</CardContent></Card>}
        {shown.map((release, index) => (
          <section key={`${release.repo}/${release.tag}/${release.product}`}
            id={shown.findIndex(({ tag }) => tag === release.tag) === index ? release.tag : undefined} className="scroll-mt-20">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>{t[release.product]}</CardTitle>
                    <Link className="rounded-md hover:underline" to={`${withLang(`/release-notes?product=${release.product}&release=${release.tag}`, lang)}#${release.tag}`}>
                      <VersionChip tag={release.tag} />
                    </Link>
                  </div>
                  <span className={badgeClass}>{t.status[release.status]}</span>
                </div>
                <div className="text-sm text-muted-foreground"><AdminTime value={release.publishedAt} lang={lang} /></div>
              </CardHeader>
              <CardContent className="space-y-4">
                {release.summary && <p>{release.summary[lang]}</p>}
                {release.highlights.length > 0 && <ul className="list-disc space-y-1 ps-5">
                  {release.highlights.map((line, item) => <li key={item}>{line[lang]}</li>)}
                </ul>}
                <details className="border-t border-border pt-4">
                  <summary className="cursor-pointer font-medium">{t.technical}</summary>
                  <div dir="ltr" lang="en" className="mt-3 space-y-2 break-words text-left text-sm text-muted-foreground">
                    {release.technical.map((pr) => <p key={pr.pr}><a className="underline" href={pr.url}>#{pr.pr} {pr.title}</a> — {pr.area}</p>)}
                    {release.compareUrl && <p><a className="underline" href={release.compareUrl}>{releaseNotesCopy("en").compare}</a></p>}
                    {release.migrations.map((migration) => <p key={migration}><code>{migration}</code></p>)}
                    {release.deployed.map(({ name, version }) => <p key={name}>{name} <code>{version}</code></p>)}
                    {release.rollbackUrl && <p><a className="underline" href={release.rollbackUrl}>{releaseNotesCopy("en").rollback}</a></p>}
                    {release.rollbacks?.map(({ url }) => <p key={url}><a className="underline" href={url}>{releaseNotesCopy("en").rollback}</a></p>)}
                    {release.legacyBody && <p className="whitespace-pre-wrap">{release.legacyBody}</p>}
                  </div>
                </details>
                {release.rollbacks?.map(({ url, reason }) => reason && (
                  <div key={url} className="space-y-1">
                    <p className="text-sm text-muted-foreground">{t.rollbackReason}</p>
                    <p dir="ltr" lang="en" className="break-words text-left text-sm">{reason}</p>
                  </div>
                ))}
                <EditNotes release={release} lang={lang} />
              </CardContent>
            </Card>
          </section>
        ))}
        <details id="indexing-jobs" open={failed.length > 0 || undefined} className="rounded-lg border border-border p-4">
          <summary className="cursor-pointer font-medium">{t.jobs}</summary>
          {jobs.map((job) => (
            <article key={jobId(job)} id={jobId(job)} className="mt-3 scroll-mt-20 space-y-2 border-t border-border pt-3">
              <div className="flex flex-wrap items-start justify-between gap-2 max-sm:flex-col">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <JobTitle job={job} lang={lang} />
                  <span className={`${badgeClass}${job.state === "dead" ? " border-destructive text-[var(--color-destructive-text)]" : ""}`}>{t.job[job.state as keyof typeof t.job]}</span>
                </div>
              </div>
              <p className="text-sm">{jobReason(job, t)}</p>
              {job.state === "dead" && <fetcher.Form method="post" action={withLang("/release-notes", lang)}>
                  <input type="hidden" name="repo" value={job.repo} />
                  <input type="hidden" name="tag" value={job.tag} />
                  <Button size="sm" name="intent" value="retry" disabled={busy}>{t.retry}</Button>
                </fetcher.Form>}
              <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                <div className="flex items-baseline gap-2"><dt>{t.attempts}</dt><dd>{formatNumber(job.attempts, lang)}</dd></div>
                <div className="flex flex-wrap items-baseline gap-2"><dt>{t.retryTime}</dt>
                  <dd>{job.state === "queued" && job.attempts > 0
                    ? <AdminTime value={job.available_at} lang={lang} />
                    : job.state === "dead" ? t.manualRetry : t.noRetry}</dd>
                </div>
              </dl>
              {job.logs && <details><summary className="cursor-pointer text-sm">{t.logs}</summary>
                <pre dir="ltr" lang="en" className="whitespace-pre-wrap break-all text-left text-xs">{job.logs}</pre>
              </details>}
            </article>
          ))}
        </details>
        <Link className="text-sm underline" to={withLang("/security", lang)}>{t.security}</Link>
      </div>
    </AdminLayout>
  );
}
