import { readFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"

export function parseReleaseNote(body) {
  let inComment = false
  const lines = (body ?? "").split(/\r?\n/).filter((line) => {
    const start = line.lastIndexOf("<!--")
    const end = line.lastIndexOf("-->")
    const commented = inComment || start >= 0
    if (start >= 0 || end >= 0) inComment = start > end
    return !commented
  })
  const english = lines.filter((line) => /^Release note:/i.test(line))
  const arabic = lines.filter((line) => /^Release note \(ar\):/i.test(line))
  const en = english[0]?.slice("Release note:".length).trim()
  const ar = arabic[0]?.slice("Release note (ar):".length).trim()
  if (english.length === 1 && /^none$/i.test(en ?? "") && arabic.length === 0) return "none"
  if (english.length !== 1 || arabic.length !== 1 || !en || !ar || /^none$/i.test(en)) return null
  if (!/[a-z]/i.test(en) || !/\p{Script=Arabic}/u.test(ar) || /[\p{Script=Latin}0-9·]/u.test(ar)) return null
  if ([en, ar].some((line) => line.length > 500 || /[<>`]|https?:\/\/|^[-*#>]/.test(line))) return null
  return { en, ar }
}

export function releaseEditorial(prs, changeKind) {
  const notes = prs.flatMap(({ title, body, author }) => {
    if (isDependabot(author)) return []
    const note = parseReleaseNote(body)
    if (!note || note === "none") return []
    const kind = changeKind(title)
    return [{ ...(kind === "security" ? { en: "Security fix", ar: "إصلاح أمني" } : note), kind }]
  })
  const priority = ["new", "fixed", "improved", "security"]
  notes.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind))
  const distinct = [...new Map(notes.map((note) => [JSON.stringify(note), note])).values()]
  const [lead, ...highlights] = distinct
  return { summary: lead ? { en: lead.en, ar: lead.ar } : null, highlights }
}

function isDependabot(login) {
  return login === "dependabot[bot]" || login === "app/dependabot"
}

export function requiresReleaseNote(paths, productPaths) {
  return paths.some((path) =>
    productPaths.some((prefix) => path.startsWith(prefix)) &&
    !/(?:^|\/)(?:docs|__tests__|test|tests|hydration)\/|\.(?:test|spec)\.[^.]+$|\.mdx?$/i.test(path))
}

function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
  const pr = event.pull_request
  if (isDependabot(pr.user.login)) return
  const paths = execFileSync("gh", ["api", "--paginate",
    `repos/${process.env.GITHUB_REPOSITORY}/pulls/${pr.number}/files?per_page=100`,
    "--jq", ".[] | .filename, (.previous_filename // empty)"], { encoding: "utf8" }).trim().split("\n")
  if (paths.length >= 3000 || requiresReleaseNote(paths, process.argv.slice(2))) {
    if (!parseReleaseNote(pr.body)) {
      process.stderr.write("Add one plain English Release note: line and one Release note (ar): line in Arabic without Latin letters or ASCII digits. For internal-only changes use Release note: none.\n")
      process.exitCode = 1
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
