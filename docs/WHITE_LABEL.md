# White-label Auth

Auth is white-label: one codebase, and one brand per deployment or several as tenants of one
deployment (below). Al Ummah Now is the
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

## Several brands in one deployment (tenants)

A tenant is one brand with its own people, databases, secrets and settings (wiki `AUN-TENANTS`).
`default` is the deployment's own brand; every existing row, session and token is its own. Code:
`packages/tenancy`.

- **The host decides.** `tenantForRequest` reads the request's host only, never a header, a parameter
  or a path. A host nobody owns gets a 404.
- **Own bindings.** The rest of the code gets `tenantEnv(env, tenant)`: `AUTH_DB` is `AUTH_DB__<SUFFIX>`,
  KV keys, rate-limit keys and queue messages carry the tenant, addresses come from the brand. A binding the
  tenant needs and lacks throws. Every binding has a rule in `packages/tenancy/src/bindings.ts`;
  `scripts/__tests__/tenant-bindings.test.ts` fails on a new one without.
- **`BRAND` is the current tenant's.** Read it while work runs, never while a module loads
  (`scripts/__tests__/brand-load-time.test.ts`); copy made from it goes through `perBrand`. Anything a
  module keeps between requests goes through `perTenant`.
- **Tokens name their tenant** (`tenant_id`). One without it, from before tenants, is the default tenant's.
  Codes, refresh tokens, device codes, sessions and tokens of another tenant are refused.
- **The same email at two brands is two accounts**, each with its own password, passkeys and roles.
- **Queues and schedules:** a message names its tenant; a scheduled run happens once per active tenant.

To add a tenant: an entry in `packages/tenancy/src/registry.ts`, its brand, its theme package (listed in
`theme.ownThemeIds`; without one it gets its initial as a logo, never another brand's art), its bindings with
the suffix, its hosts, and its own database from `d1-bootstrap.ts --tenant <id> --brand <brand.json>`. Use
`packages/tenancy/src/testing.ts` in tests.

### The first Super Admin

A fresh database has roles and no one holding them. Set `BOOTSTRAP_ADMIN_EMAILS` on the auth Worker
(`BOOTSTRAP_ADMIN_EMAILS__<SUFFIX>` for another tenant) and sign in: [BOOTSTRAP_ADMIN.md](BOOTSTRAP_ADMIN.md).

### Platform admins

The `Platform Admin` role exists on the default tenant only and may open every tenant. It gives nothing
else: to manage the default tenant's accounts a person also needs Admin. Opening a tenant
(`<tenant issuer>/platform/open?return=/authorize?…`) gives the person that tenant's own staff account
(`pa_<user id>`) and session, recorded in both audit logs. The role is checked again at every sign-in and
refresh there, so taking it away closes those tenants within the life of an access token.

A platform admin's account is changed only by a platform admin, on every admin route that changes an
account (`apps/auth/src/security/role-changes.ts`); their staff accounts in other tenants by nobody. Roles
are read in the request's tenant. The old tenant list (`/admin/tenants`) is read-only.

Only a platform admin can give or take the role, so the operator sets the first one in the default
tenant's database:

```sql
INSERT INTO rbac_user_roles (user_id, role_id, tenant_id, assigned_at, assigned_by)
VALUES ('<user id>', 'role_platform_admin', 'default', unixepoch() * 1000, 'user_system');
```
