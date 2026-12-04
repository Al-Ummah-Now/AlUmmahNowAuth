# White-label Auth

Auth is white-label per deployment: one codebase, one brand per deployment. Al Ummah Now is the
default brand and its output does not change. A second deployment (Hamza Labs Auth at
auth.hamzalabs.dev) ships its own brand and theme from a thin deployment repo that pins this
code by version.

## Where brand values live

`packages/ui/src/brand/`

- `types.ts`: the `Brand` shape.
- `default/brand.ts`: Al Ummah Now's values, the only place they are spelled.
- `index.ts`: `BRAND`, what every app imports.

Code reads `BRAND.*`. It never spells a brand name, domain or address itself.

## Hosts (`BRAND.hosts`)

| Field | What reads it | Al Ummah Now |
| --- | --- | --- |
| `zone` | Known Host suffix, first-party Worker zone (token rate limits), system-accounts admin link, admin debug hosts | `alummahnow.net` |
| `auth.issuer` (per env) | Fixed tenant hosts (production + QA), E2E sink production guard, QA-only test routes, passkey run-user check, agent resources, default issuer in profile, admin and the error page | `auth[.qa\|.stage].alummahnow.net` |
| `auth.profile`, `auth.admin` (per env) | Launcher; account hub fallback when `PROFILE_APP_URL` is unset | `profile.auth[.env]…`, `admin.auth[.env]…` |
| `platformDomains`, `shortLinkDomains`, `siteZoneDomains` | Scholar-site redirects (platform + short links are never sites); error origin (platform + site zone = `platform`, short links = `short_link`) | net/com/app, link, org |
| `e2eEmailDomain` | E2E code sink, run accounts, disposable accounts, passkey card test domains | `e2e.alummahnow.net` |
| `docs` (optional) | `service_documentation` in discovery; absent = not advertised | `https://alummahnow.dev/en/auth/` |
| `fontCdn` (optional) | `font-src` in the Auth and account-page CSP; absent = left out | `https://cdn.alummahnow.net` |
| `apps` (optional entries) | Launcher apps beyond Auth's own (`www`, `videos`, `cms`, `contentAdmin`); an absent app is left out of the launcher, and without `videos` the error pages' Contact us is the support address | www, videos, cms, videos admin |
| `videosApi`, `agentMcp` (optional) | Account deletion's erase step (`VIDEOS_API_URLS`) and the agent resources (RFC 8707); absent = no such service, no agent resources | `videos.api[.env]…`, `mcp[.env]…/mcp` |

Per-env values are `{ production, stage?, qa? }`: an environment the brand does not run is left out, and
code that needs it fails closed (QA-only routes stay off without a QA issuer). Helpers in
`packages/ui/src/brand/index.ts`: `hostUnder(host, domains)`, `urlHostname(url)`, `issuerEnvironment(host)`.
Cookie domains and CORS origins are deployment vars (wrangler configs), not brand data.

## The guard

`scripts/__tests__/brand-strings.test.ts` counts "Al Ummah Now", «الأمة الآن» and `alummahnow`
spellings in product source (`apps/*/src`, `apps/admin/app`, `packages/*/src`, not tests) per file
against `scripts/brand/baseline.json`.

- A file that gains one fails: use `BRAND` instead.
- A file that loses one also fails until the baseline is lowered:
  `node --experimental-strip-types scripts/brand/scan.ts --write`.

The baseline only shrinks. Each brand PR moves one area into the brand and lowers it.

## Moving in, step by step

1. Email sender, support address, export file name.
2. Names and en/ar copy: email layout and templates, pages, profile and admin copy, header site name.
3. Theme: default theme id and the theme package's format and author, bundled with the brand.
4. Hosts (done, `BRAND.hosts`): host checks, tenant host map, platform/site host lists, discovery docs
   link, CSP font CDN, E2E domain, app launcher URLs, videos API and agent resources. Native app ids are
   client ids, so they move with step 5.
5. Clients and roles (done, `BRAND.clients`, `BRAND.roles`, `scripts/brand/d1-bootstrap.ts`):
   fixed client-id lists (profile, admin, confidential, PKCE, admin-native, native passkey, age band),
   staff roles, localized role labels/descriptions, and clean brand D1 bootstrap from the DDL snapshot
   without Al Ummah Now seed data.
6. Links to Al Ummah Now services (done, `BRAND.services`): errors ingest, sites registry,
   videos erase (profile deletes Auth directly when off), front-channel logout, and invites
   are boolean flags on the brand; invite emails read `BRAND.name`.
7. Brand swap at build time (done, `packages/ui/src/brand/active.ts`, `scripts/brand/apply.ts`,
   `scripts/brand/validate.ts`): a deployment runs
   `node --experimental-strip-types scripts/brand/apply.ts --brand <brand.json> --themes <dir>`
   before building/deploying, which validates the brand config, swaps `active.ts`, and compiles
   the brand's theme packages into `packages/ui/src/auth-theme/builtin.generated.ts`. `--reset`
   restores the Al Ummah Now default.
