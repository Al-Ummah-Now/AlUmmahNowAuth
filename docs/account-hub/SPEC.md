# Account hub: `profile.auth.alummahnow.net`

Status: spec for owner review, 2026-11-08. Nothing here is built yet. The plan is in [PLAN.md](./PLAN.md).

The profile app (`apps/profile`, `profile.auth.alummahnow.net`) becomes **Al Ummah Now Account**: one place to see which account you are using and to manage it, like Google's myaccount. It stays a separate OAuth client Worker in this repo, on its existing host `profile.auth.alummahnow.net`. `account.alummahnow.net` is only a redirect to it (§4).

Facts below were read from `origin/main` of AlUmmahNowAuth and AlUmmahNow on 2026-11-08, plus AlUmmahNow PRs #441, #444 and #455.

## 0. Architectural rule: auth depends on no app

**The auth server and the account hub never depend on the apps that use them** (Videos, www, CMS, admin tools, native apps, any future site). Apps depend on auth, never the reverse. Auth is an SSO provider that can be split out and used by other sites.

In practice:

- Neither auth nor the hub calls an app's API, reads an app's database, queue or KV, or imports an app's code or types.
- Neither stores or serves app data, such as a photo, a display name or a channel.
- Neither hard-codes an app's name or URL in code. When the hub needs to show an app (connected apps, the launcher, a privacy link), it reads that from auth's own **client registry** (`oauth_clients` and its `metadata`), which each app's registration fills in as data.
- When an app must react to something in auth (account deleted), auth **publishes an event** to apps that subscribed through their client registration (§5.4). Auth never waits for the result, and each app does its own clean-up.
- Configuration that names an app's URL purely to send the browser there is allowed (a redirect URI, a front-channel logout URL). These are generic OIDC mechanisms, filled in per client, and auth works if an app is missing.

Every section below has been checked against this rule. §12 lists what it changed.

## 1. Today

| Piece | Where | What it does |
|---|---|---|
| Profile app | `apps/profile` (~900 lines plus tests) | OAuth client `109a1087-6626-40f7-8a7f-7f42f83f4f30`, public, no secret. KV sessions (`profile_session` cookie, 7 days). Shows the signed-in email, ID and roles, an account menu, the app launcher (`apps.ts`, `launcher.ts`) and "Your apps". en/ar via `?lang=` and a cookie. No light/dark handling. |
| Hosts | `apps/profile/wrangler.json` (prod, `env.stage`), `wrangler.qa.json` | `profile.auth.alummahnow.net`, `profile.auth.stage.…`, `profile.auth.qa.…` as Worker custom domains. |
| Auth browser session | `apps/auth`, `__session` cookie on the auth host | Multi-account sessions (Lane 1): `browser_sessions` and `account_sessions` in D1. |
| Session APIs (cookie) | `apps/auth/src/routes/session-routes.ts` | `GET /session/accounts`, `POST /session/switch`, `DELETE /session/accounts/:userId`, `DELETE /session/all`, `GET /session/check`, `GET /session/devices`, `DELETE /session/devices/:id`. Rate-limited, CORS by `ALLOWED_ORIGINS`. Hard sign-out revokes tokens. |
| Account APIs (Bearer, user token) | `apps/auth/src/routes/account-routes.ts` | `DELETE /account` (needs `auth_time` within 600 s, RFC 9470 step-up challenge otherwise), `GET /account/export`, `POST /account/sign-out-all` (revocation list, #437). |
| Account picker | `routes/select-account.ts`, `ui/select-account.ts`, `ui/account-switcher.ts` | `prompt=select_account` page and an embeddable switcher. |
| Password change | openauth fork, `PasswordProvider` `/password/change` | Change by emailed code. `onPasswordChanged` revokes every sign-in for that email (#437). |
| Audit | `apps/audit-consumer` → D1 `audit_events` | Indexed on `user_id` and `timestamp` separately. Login, logout, password reset, revoke and admin events. |
| Videos settings | AlUmmahNow `apps/web` | Profile (display name, bio, photo, cover, timezone), channel settings, upload defaults, privacy (Videos data export and erasure, link to the account app via `getAuthProfileUrl()`). |
| Videos erasure | AlUmmahNow `apps/api-videos` `POST /api/privacy/erase` | Resumable. Sends `UserDataErased` to the processor when complete. Accepts any user access token of the issuer. Nothing calls auth `DELETE /account` yet. |

Gaps found on the way, fixed by this work:

- The profile sign-in sends no `state` and no PKCE.
- The profile app never refreshes its access token. Tokens live 15 minutes now (#437), so any server-side API call from it would fail after that.
- `handleAuthorizeRedirect` in `apps/auth/src/router.ts` builds `${PROFILE_APP_URL}/callback`, but `PROFILE_APP_URL` ends in `/`, so the redirect URI becomes `…net//callback`, which is not registered.

## 2. Scope of the hub

### 2.1 In the hub

| Area | Contents | Backed by |
|---|---|---|
| **Home** | Who you're signed in as: initials avatar, name, email. Other signed-in accounts, switch, add another account, sign out of this account, sign out of all accounts. Shortcuts to the sections below. | Browser → auth `/session/*` (exists) |
| **Personal info** | Name. Email, read-only and permanent (§5.3). Language. No photo (§2.3). | New `GET/PATCH /account/profile` |
| **Security** | Change password. Recent activity: sign-ins, sign-outs, password changes, devices removed, from `audit_events`. | `/password/change` (exists). New `GET /account/activity` |
| **Devices** | Where you're signed in: device, browser, approximate location from IP, last active, "This device". Remove one device. Sign out of all devices. | `/session/devices` (exists). `POST /account/sign-out-all` (exists) |
| **Connected apps** | Apps holding a sign-in for you, when they were last used, and **Remove access**. Names, icons and links come from the client registry, not from the apps. | New `GET /account/apps`, `DELETE /account/apps/:clientId` |
| **Data and privacy** | Download your account data (auth's data only). For each connected app that registered a `privacy_url`, a link "Manage your data in {app}". Delete your account. | `GET /account/export` (exists). Deletion with events (§5.4) |
| **Your apps** | The launcher and "Your apps" grid. | Phase A: the existing `apps.ts` catalog, a known exception to §0. Phase B: client registry metadata (§5.2) |

### 2.2 Stays in each app

The test: if it is about **who you are and how you sign in**, it belongs in the hub. If it is about **what you do or show in one app**, it stays in that app.

| Stays in `apps/web` (Videos) | Why |
|---|---|
| Public profile: display name, localized names, bio, photo, cover | It is the public page people see on Videos, not the sign-in identity. |
| Channel settings (all of #441) | Per channel, Videos only. |
| Upload defaults, video and playback preferences, timezone | Videos behaviour. |
| Videos data export and erasure | Videos owns that data. The hub links to it through Videos' registered `privacy_url` and never calls it. On account deletion, Videos erases its data when it receives auth's event (§5.4). |

`apps/web` keeps its settings pages and adds links to the hub where the topic is account-level (§3.2).

### 2.3 Photo: none in auth (owner decision, 2026-11-08)

- The auth server stores and serves **no profile photo** and issues **no `picture` claim**.
- The hub shows an **initials avatar**: the first letter of the name, or of the email's local part when there is no name. It takes the first grapheme (`Intl.Segmenter`), so Arabic and combined characters work, and it is upper-cased where the script has case. Colours come from theme tokens, an `avatar.*` component part (background, text). If `tokens/components.json` has no such part yet, it is added in the tokens package with the usual contrast checks. That is a design-system change, not a dependency on any app.
- Videos keeps its own profile photo and channel photos, unchanged. The hub **never reads from Videos**, neither its API nor its database.
- **Possible later addition:** an optional account-wide photo served by a **separate profile service** (Graph-style), which apps may choose to use. It would never be in the SSO tokens or the auth server, and it is not planned.

## 3. Naming and copy

### 3.1 The name

The product is **Al Ummah Now Account** (Arabic **حساب الأمة الآن**), short form **Account** (**الحساب**). "Profile" is not used in the hub, because on Videos the profile and channel are the public pages.

| Key | English | Arabic |
|---|---|---|
| Page title | Al Ummah Now Account | حساب الأمة الآن |
| Header app name | Account | الحساب |
| Launcher name | Account | الحساب |
| Launcher description | Your account, security and devices | حسابك وأمانه وأجهزتك |
| Link from other apps | Manage your Account | إدارة حسابك |
| Home | Home | الرئيسية |
| Home greeting | Welcome, {name} | مرحبًا، {name} |
| Home subtitle | Manage your info, security and devices across Al Ummah Now. | أدِر معلوماتك وأمانك وأجهزتك في كل تطبيقات الأمة الآن. |
| Personal info | Personal info | المعلومات الشخصية |
| Name | Name | الاسم |
| Email | Email | البريد الإلكتروني |
| Email permanent | Your email can't be changed. | لا يمكن تغيير بريدك الإلكتروني. |
| Different email | To use a different email, create a new account and move your channels to it. | لاستخدام بريد إلكتروني آخر، أنشئ حسابًا جديدًا وانقل قنواتك إليه. |
| Create account | Create a new account | إنشاء حساب جديد |
| Language | Language | اللغة |
| Security | Security | الأمان |
| Change password | Change password | تغيير كلمة المرور |
| Password note | Changing your password signs you out on all devices. | تغيير كلمة المرور يُخرجك من كل الأجهزة. |
| Recent activity | Recent activity | النشاط الأخير |
| Devices | Devices | الأجهزة |
| This device | This device | هذا الجهاز |
| Remove device | Sign out of this device | تسجيل الخروج من هذا الجهاز |
| Sign out all devices | Sign out of all devices | تسجيل الخروج من كل الأجهزة |
| Connected apps | Connected apps | التطبيقات المتصلة |
| Remove access | Remove access | إزالة الوصول |
| Last used | Last used {time} | آخر استخدام {time} |
| Data and privacy | Data and privacy | البيانات والخصوصية |
| Download data | Download your account data | تنزيل بيانات حسابك |
| App data | Manage your data in {app} | إدارة بياناتك في {app} |
| Delete account | Delete your account | حذف حسابك |
| Delete warning | This permanently deletes your account. The apps you used with it are told, and each deletes the data it holds for you. It can't be undone. | يحذف هذا حسابك نهائيًا. وتُبلَّغ التطبيقات التي استخدمتها به، فيحذف كلٌّ منها بياناتك لديه. ولا يمكن التراجع عن ذلك. |
| Step-up title | Confirm it's you | تأكيد هويتك |
| Step-up body | For your security, sign in again to continue. | لحمايتك، سجّل الدخول مجددًا للمتابعة. |
| Switch account | Switch account | تبديل الحساب |
| Add account | Add another account | إضافة حساب آخر |
| Sign out | Sign out | تسجيل الخروج |
| Sign out all accounts | Sign out of all accounts | تسجيل الخروج من كل الحسابات |
| Your apps | Your apps | تطبيقاتك |
| Signed-out hero | Sign in to manage your Al Ummah Now Account. | سجّل الدخول لإدارة حسابك في الأمة الآن. |

Strings live in `apps/profile/src/i18n.ts`, and a test keeps the en and ar key sets equal. Emails, handles and URLs stay `dir="ltr"` inside Arabic text.

The OAuth client's display name changes from "Auth Profile" to "Al Ummah Now Account" in the migration (§6.2), so it reads correctly on the account picker and in Connected apps.

### 3.2 How `apps/web` links to the hub, and changes to #441 and #444

`<account>` below means the hub's URL, `https://profile.auth.<env>alummahnow.net` (§4). Links keep using that host.

- **#441 (channel settings, in-place editing): no change.** Channel settings are Videos-only and stay as designed.
- **#444 (profile and account settings headers): three changes before merge.**
  1. The first settings tab is keyed `account` and links to `/settings`. Rename its label from "Account" to **"Overview"** (**نظرة عامة**), so "Account" means only the hub. The key can stay.
  2. In the identity header, add **"Manage your Account"** next to "View profile". It links to `getAuthProfileUrl()` and opens in the same tab. That helper already returns the right host (`profile.<auth host>`), so nothing about it changes.
  3. In Profile → Preferences, the email row stays read-only, because email is permanent (§5.3). Keep `emailCannotBeChanged` and add the same explanation as the hub ("To use a different email, create a new account and move your channels to it.") with a link to `<account>/personal-info#email`. Show the email from the auth token (`auth.user.email`), because auth is its source.
- **Privacy page (follow-up PR after hub phase B):** the existing "manage account" link points to `<account>/data`. When the hub ships deletion (phase C), the Videos "Erase my data" section stays for Videos-only erasure, and a "Delete your whole account" link goes to `<account>/data#delete`.
- **Client registration (phase B):** Videos fills in its registry metadata (launcher name, icon, URL, `privacy_url`), and in phase C its event subscription (§5.4). That is how Videos appears in the hub without the hub knowing about Videos.
- **Photo:** none of this changes Videos' own profile and channel photos (§2.3).
- **No host rename in the monorepo or other repos.** `AUTH_PROFILE_URL`, `getAuthProfileUrl`, `deriveAuthProfileUrl` and AlUmmahNowUI's `PROFILE_URL` keep pointing at `profile.auth.*`, which stays the hub host (§4). Only the visible wording changes to "Account".

## 4. Hosting

Owner decision (Q4, 2026-11-08): **"just a redirect".**

### 4.1 Hosts

| Env | Hub host (unchanged) | Redirect only | Worker (unchanged) | Config |
|---|---|---|---|---|
| prod | `profile.auth.alummahnow.net` | `account.alummahnow.net` | `al-ummah-now-profile` | `apps/profile/wrangler.json` top level |
| stage | `profile.auth.stage.alummahnow.net` | `account.stage.alummahnow.net` | `al-ummah-now-profile-stage` | `wrangler.json` `env.stage` |
| QA | `profile.auth.qa.alummahnow.net` | `account.qa.alummahnow.net` | `al-ummah-now-profile-qa` | `wrangler.qa.json` |

- **`profile.auth.*` is the hub host, unchanged.** It serves every hub page, it is the OAuth redirect URI, and links, the launcher and docs keep using it. `APP_URL`, `PROFILE_APP_URL`, CSP, `ALLOWED_ORIGINS` (the `/session/*` CORS allowlist) and `FRONTCHANNEL_LOGOUT_URLS` stay as they are.
- **`account.*` is only a redirect:** a **301 to the same path and query on `profile.auth.*`** in the same environment, for every method and path. It serves no hub page, sets no cookie, and has no OAuth redirect URI, CSP entry or CORS entry. No canonical tag is needed, because it never serves content.
- The Worker names, the `apps/profile` directory and the release app id `profile` stay as they are.

### 4.2 How the redirect is served

**Recommended: a minimal custom-domain route on the hub Worker.** Each wrangler config gets `account.*` as a second `custom_domain: true` route, and a new var `REDIRECT_HOSTS` lists it. The first line of `fetch` checks whether the `Host` is in `REDIRECT_HOSTS`. If it is, the Worker returns `301 Location: <APP_URL><path><query>` with `Cache-Control: max-age=3600` and does nothing else: no session read, no KV, no cookie. Why this one: the route lives in the reviewed wrangler config, ships through `release.yml` like everything else, exists in QA, stage and prod alike, and Cloudflare creates its DNS record and certificate.

*Alternative:* a Cloudflare Single Redirect rule on the `alummahnow.net` zone (`account.*` → `https://profile.auth.*${uri}`, preserving the query, 301) plus a proxied DNS record per host. It needs no Worker code, but it lives outside the repo and its CI, so drift in one environment would go unnoticed. Use it only if the owner prefers to keep this out of code.

### 4.3 Cookies and session

- Hub session cookie: `__Host-account_session`. Host-only on `profile.auth.*`, `Path=/`, `Secure`, `HttpOnly`, `SameSite=Lax`, 7 days. On localhost, `account_session` without the prefix. An existing `profile_session` cookie is carried over once to the new cookie and then cleared, so the rename signs nobody out.
- KV session `session:<random>` as today, holding user id, email, roles, access token, refresh token and the access token's `auth_time`. Nothing token-like reaches the browser.
- **Refresh:** before each server-side API call, if the access token expires within 60 s, refresh with the refresh token and store the new pair. A refused refresh (signed out everywhere, password changed, account deleted) deletes the KV session and sends the user to sign in.
- **Following the auth account:** the account you are using is the auth browser session's active account. On every full page load, the hub's script calls `GET /session/check` on auth with credentials. If the active user differs from the hub session's user, or there is none, it re-runs `/authorize?prompt=none`. So switching account anywhere shows up in the hub on the next load.
- **Sign-in flow:** add `state` (random, in a short-lived host-only cookie) and PKCE S256 to every `/authorize` the hub starts. The callback checks both.
- `lang` cookie unchanged.

### 4.4 Changes in this repo and others

AlUmmahNowAuth:

| File | Change |
|---|---|
| `apps/profile/wrangler.json` (top level, `env.stage`), `wrangler.qa.json` | Add the `account.*` custom-domain route and `REDIRECT_HOSTS`. Everything else unchanged. |
| `apps/auth/src/router.ts` `handleAuthorizeRedirect` | Fix the `//callback` join (`PROFILE_APP_URL` ends in `/`). No var changes. |
| `apps/profile/src/apps.ts` | Entry `profile`: name and description from §3.1. URLs unchanged. |
| `scripts/release/apps.ts` | `allowedHosts` adds the `account.*` host per env. |
| `scripts/release/smoke.ts` | `account.*` answers 301 to `profile.auth.*` with the path and query preserved. `profile.auth.*` answers 200 as today. |
| `docs/release-pipeline.md`, `README.md` | Mention the `account.*` redirect next to the profile host. |

Other repos: **no change.** Every link found by the org-wide code search (`profile.auth`, `PROFILE_URL`, `PROFILE_APP_URL`, `profile.${`) already points at the hub host. Only the visible wording in Videos changes (§3.2).

## 5. Architecture

### 5.1 Shape

The hub stays a **separate OAuth client Worker** in this repo. It is not merged into the auth server: the issuer stays small, its blast radius stays small, and the hub is a client like every other app, so it can only do what its tokens allow.

It is server-rendered HTML with a little script, as today. It reaches auth in two ways:

1. **Browser → auth `/session/*`, with credentials.** These APIs are about the auth browser session (`__session` on the auth host). The hub Worker never sees that cookie, so only the browser can call them. The hub uses them for: accounts list, switch, sign out of one account, sign out of all accounts, devices list and remove. They exist, are rate-limited and are covered by CORS.
2. **Hub Worker → auth `/account/*`, with the user's Bearer access token** from the hub's KV session. Used for everything about the account itself. Pages post forms to the hub, and the hub calls auth server to server.

```text
browser ──(cookie __Host-account_session)──► hub Worker ──(Bearer user token)──► auth /account/*
   └──(cookie __session, CORS)──► auth /session/*

auth ──(signed event, to subscribed clients only)──► each app's own endpoint   (§5.4)
```

The hub talks only to auth. Neither the hub nor auth calls any app's API.

### 5.2 Auth APIs the hub needs

| API | Exists | Notes |
|---|---|---|
| `GET /session/accounts`, `POST /session/switch`, `DELETE /session/accounts/:id`, `DELETE /session/all`, `GET /session/check` | yes | Browser calls. QA CORS origin added. |
| `GET /session/devices`, `DELETE /session/devices/:id` | yes | Browser calls. `isCurrentSession` already marks this device. |
| `POST /account/sign-out-all` | yes | "Sign out of all devices". |
| `/password/change` (openauth) | yes | Hub links to `<auth>/password/change?redirect_uri=<hub /authorize URL>`, so you come back signed in again. It already signs you out everywhere. |
| `GET /account/export` | yes | Auth data JSON download, proxied by the hub. |
| `DELETE /account` | yes | Step-up already enforced. |
| `GET /account/profile`, `PATCH /account/profile` | **new** | `{ name, email, locale, createdAt }`. PATCH takes `name` (1 to 100 chars, trimmed, no control characters) and `locale` (`en` or `ar`), stored in `users.name` and `users.metadata.locale`. Emits `auth.account.updated`. |
| `GET /account/activity?cursor=` | **new** | The caller's own `audit_events` of a fixed list of types, newest first, 20 per page, last 90 days. Returns time, type, success, coarse device from the user agent, and IP. Never returns metadata as-is. |
| `GET /account/apps`, `DELETE /account/apps/:clientId` | **new** | Clients holding a live refresh token for the user (KV `oauth:refresh` by subject, plus D1 `refresh_tokens`), joined with `oauth_clients` for name, icon and `privacy_url`. Only auth's own data, no call to any app. DELETE removes that client's refresh tokens. Access tokens already issued expire within 15 minutes. The hub's own client is listed but can't be removed from here. |
| `GET /account/launcher` | **new** (phase B) | The launcher list, from `oauth_clients.metadata.launcher` (`name` en/ar, `description` en/ar, `icon`, `url`, `category`, `requiredRoles`), filtered by the caller's roles. It replaces the hard-coded `apps.ts` catalog, so adding a site is a registry change with no hub code. Registry fields are set through auth admin or a migration, per environment. |

New endpoints go in `account-routes.ts` next to the existing ones and reuse `verifyUserAccessToken` and `requireRecentSignIn`.

### 5.3 Email is permanent (owner decision, 2026-11-08)

**Nobody can change an account's email: not the hub, not the auth server, not any app.** There is no email-change API, flow or event.

- To use a different email, the user creates a new account with it. Multi-account sessions already let one browser hold both accounts and switch between them. The user then moves their data across **in each app**, using that app's own tools (for Videos, moving channels). The hub does not move anything, because auth never depends on apps (§0).
- **Personal info** shows the email read-only, with the explanation from §3.1 and a **Create a new account** button. The button starts the generic add-account flow (`/authorize?prompt=select_account`, then "use another account" to sign up), the same as the account menu's "Add another account".
- The hub links into no app from here. If an app later wants its "move your data" page linked, it registers that URL in its own client-registry metadata, and the hub lists it next to that app's `privacy_url` links. The hub never hard-codes it.
- This removes a whole class of problems: no moving password credentials between email keys, no OpenAuth subject change, no stale emails in tokens, and no email copies in apps going out of date.

**Edge case: the old email is lost before moving.** The password reset sends its code to the account's email. Someone who has lost that mailbox can't reset the password, so they can't sign in to move their data. Auth offers no recovery that changes the email. Recovery is in the app that holds the data: for Videos, a super admin transfers the channel to the user's new account (AlUmmahNow spec PR #460, super admin channel claim and transfer). The old account stays as it is, or its owner deletes it if they still can.

### 5.4 Account deletion and account events (phase C)

**Built (2026-11-24, #533):** the profile app's public page `/delete-account`. It erases the Videos data first (`DELETE /api/privacy/data`, one bounded pass per request, again on every attempt) and then calls auth `DELETE /account`; see `apps/profile/README.md` and the shared rules in AlUmmahNowWiki `guides/data-lifecycle.md`. The text below is the plan for when apps clean up from account events.

**Changed from the first draft.** The first draft had the hub call Videos' erase API, then auth. That broke §0. Now auth only deletes its own data and publishes an event. Each app cleans up its own data.

**Deletion:**

1. Step-up (fresh sign-in) on the hub's confirmation page.
2. The hub calls auth `DELETE /account` (exists). Auth soft-deletes the user, removes the password and refresh tokens, adds the user to the revocation list, and emits `user.deleted` to the audit queue, as it already does.
3. Auth records `account-disabled` (`reason: deleted`) for its subscribers, and `account-purged` when it purges the account 30 days later (below).
4. The hub signs out and shows a confirmation page: your account is deleted, and the apps you used have been told to delete their data.

Auth does not wait for apps and does not know whether they have finished. Each app's handling is that app's own concern. For Videos: a handler in api-videos receives the events; on `account-purged` it runs its existing resumable erasure (`eraseUserData`) as a background job on its own queue, and sends `UserDataErased` to its processor as it does today. That work is planned in the AlUmmahNow repo, not here.

The revocation list already makes every token of the deleted user fail at the APIs that check it (api-videos does), so nothing can act for the user while the apps clean up.

**Account events: how auth tells apps, without depending on them.**

- **Approved delivery endpoints.** Configure `ACCOUNT_EVENT_WEBHOOK_URLS` with the exact HTTPS webhook URLs approved for the environment, separated by commas. A client’s metadata must name one of those URLs. Approve only endpoints whose DNS and service are controlled by the operator, and remove old endpoints when retiring an integration.
- **Off by default.** Nothing is recorded or sent until the variable `ACCOUNT_EVENTS` is `on` in that environment **and** a client subscribes. Events that happen while it is off are not sent later. The admin Worker has the same variable for its Account events page (the config check compares them): while it is off there is no link and the page answers 404.
- **Subscription is registry data.** A client opts in with `oauth_clients.metadata.events = { "uri": "https://…", "types": ["account-purged", …] }`. Auth has no list of apps in its code. An unsubscribed, disabled or missing client changes nothing for auth. **Only a confidential machine client subscribes**: grant `client_credentials`, an enabled secret, and the scope `account-events:receive`; a public or browser client's `metadata.events` is ignored (tested). A subscriber of `account-export-requested` also needs the scope `account-exports:write` and `metadata.exportPart`, with which it uploads its part (`PUT /internal/account-exports/<export id>/<part>`, authenticated like `tokens:revoke`); Auth takes a part only from a client it asked. `uri` must be `https`, with a host name (no address, port or credentials); redirects are not followed.
- **Format:** a Security Event Token (RFC 8417), one per subscribed client: header `typ: secevent+jwt` and the active key's `kid`; claims `iss`, `aud` (the client id), `iat`, `jti`, `toe`, `sub_id` (`iss_sub`: the user id) and one event in `events`. There is no `sub`, `exp`, `mode` or `type`, so no access-token check can take it for one (tested). The receiver verifies it with the JWKS, as it does access tokens. **Never an email, a name, a date of birth or an age band.**
- **Events** (E20 §5.3):

| Type | Event URI | When | The subscriber |
|---|---|---|---|
| `account-disabled` | RISC `account-disabled`, `reason: "age"` or `"deleted"` | `age_disabled` is set (E20-P4); or the account is deleted and can still be restored | hides the account's content; stops push, email, scheduled posts and payouts |
| `account-enabled` | RISC `account-enabled` | staff lift or restore it | puts back exactly what it hid |
| `account-purged` | RISC `account-purged` | the account is purged: 30 days after deletion or disabling, or, when a permanent deletion is asked for, at the next hourly run of `purge.ts` (E20-P4's Delete now calls `purgeItem` directly) | erases everything |
| `account-export-requested` | `https://alummahnow.dev/events/account-export-requested`, with a random `export_id` | the person asks for their data on the disabled page (E20-P5) | builds its part and uploads it with its machine client and `account-exports:write` |
| `verification` | SSF `verification` (no user: `sub_id` is the client) | daily, per subscriber | records that delivery works |

  **Why deletion is two events.** Deleting an account, by its owner or an admin, is undone by an admin for 30 days (`deletions/`). Erasing the apps' data at once would make that restore an empty account. So the apps hide at once and erase when Auth does. A revoked invite deletes its unclaimed account the same way, and its restore and clean-up are the same two events. Each event is recorded only if the account is still in the state the change expects, read in the same batch, so a request that came second records nothing and a restored account is never announced as purged. The E2E run accounts that QA and stage erase directly send no event.
- **Recorded before it is sent.** The event is a row in `account_events`, written in the same D1 batch as the change that causes it, with one `account_event_deliveries` row per subscribed client. The request then queues the deliveries on `account-events`; a failed enqueue loses nothing, because the hourly cron queues due rows again (by index, in pages). The request never waits for an app.
- **Delivery:** `POST` (RFC 8935), `Content-Type: application/secevent+jwt`, 10 seconds. `202` is delivered. `400` with a SET error is a permanent failure. Anything else is retried by the queue (30 s doubling to 15 min, 6 retries), then goes to `account-events-dlq`, which marks the row `failed` with the status and error, emits an audit event, and shows it to auth admins, who can **send it again**. Failed rows are kept; delivered ones go after 30 days. The old `webhook_dlq` is not used: its code and table don't match ([#509](https://github.com/Al-Ummah-Now/AlUmmahNowAuth/issues/509)).
- **Order.** `seq` grows with every event and is in the SET. A client gets a user's events in order: while an earlier one is pending, a later one waits. A failed one doesn't hold back the next: sent again later, it is ignored by its `seq`. Because `202` means received, not done, the receiver's **worker** compares and records the **applied** `seq` with the change itself (in one conditional write per user), so a retried hide can't overwrite a later restore. An event whose `seq` is not above the last applied is ignored, and nothing follows `account-purged`.
- **At least once.** A delivery can repeat with the same `jti`; receivers keep the `jti` and do nothing the second time.
- **Why not the audit queue directly:** `audit_events` is auth's internal log, and its schema is not a contract. Apps must not consume it. The audit queue still records the event.
- **Why not Videos' `UserDataErased`:** that is a message on Videos' own queue. Auth sending to it would be auth depending on Videos. Videos turns `account-purged` into its own `UserDataErased`.

### 5.5 Security model

- **Who may call the new endpoints:** user access tokens only (existing `verifyUserAccessToken`). The write endpoints (`PATCH /account/profile`, `DELETE /account/apps/:id`) also require the token's `aud` to be the hub client, from a new var `ACCOUNT_CLIENT_ID`. A compromised or buggy app token then cannot rename someone or cut off their other apps. The read endpoints, export, sign-out-all and delete stay open to any first-party user token, as today, because native apps use them.
- **Scopes:** tokens carry no useful scope claim today, so the audience check above is the control. A scope such as `account:manage` can replace it once scopes are enforced (Lane 4).
- **Re-authentication:** a sign-in within 600 s (`auth_time`, the existing `REAUTH_MAX_AGE_SECONDS`) is required for removing a connected app and deleting the account. Password change verifies by code anyway. On the 401 `insufficient_user_authentication`, the hub shows "Confirm it's you" and sends you to `/authorize?prompt=login&max_age=0`. It comes back to the same page with the form still to submit. The hub never replays the action automatically.
- **CSRF:** hub forms post to the hub with a per-session CSRF token (random, in the KV session, in a hidden field) and an `Origin` check. The session cookie is `SameSite=Lax`. Browser calls to `/session/*` need a CORS preflight (DELETE, or POST with JSON), and auth allows only listed origins.
- **Rate limits** (existing `rateLimit` middleware, keyed by user id): profile PATCH 10/min. Activity 30/min. Apps DELETE 10/min. The hub also limits its form posts per session.
- **Headers:** strict CSP with a nonce for the inline script, `frame-ancestors 'none'`, `Referrer-Policy: same-origin`, and `Cache-Control: no-store` on signed-in pages.
- **Audit:** every change through the hub emits an audit event with `initiatedBy: 'self'` and `clientId`. Those events are what Recent activity shows.

## 6. Data changes and migrations

### 6.1 Schema

- **New tables** (phase C): `account_events` (`seq` INTEGER PRIMARY KEY AUTOINCREMENT, `id`, `type`, `user_id`, `reason`, `export_id`, `created_at`) and `account_event_deliveries` (`jti` PRIMARY KEY, `seq`, `client_id`, `status`, `attempts`, `error`, `next_at`, `delivered_at`), with indexes for the due rows, a client's and user's earlier rows, and clean-up. No email, name or age. **`account_events.user_id` has no foreign key to `users`**, so deleting the user in the same batch can't delete the `account-purged` row (tested). Otherwise none. Language goes in `users.metadata` (JSON) as `locale`. Launcher entries, `privacy_url` and event subscriptions go in `oauth_clients.metadata` (JSON). The current clients are filled in by migration, per environment.
- **No photo column or storage** (§2.3).
- New queue `account-events` (and `-qa`, `-stage`) for event delivery (§5.4), with the same binding name in every env, as the config check requires.
- **Index** `idx_audit_events_user_time ON audit_events(user_id, timestamp)` for the activity query. This is expand-only.

### 6.2 Migrations (both `apps/auth/migrations/` and `apps/auth/migrations-qa/`, append-only)

Numbering: AlUmmahNowAuth #249 already took `migrations-qa/0014_theme_demo_redirect_uris.sql`, a temporary QA-only redirect for the theme demo sites. This work therefore starts at **0015 in both directories**. `migrations/` leaves 0014 unused, so each file below has the same number in both directories, as the plan assumes. Any later QA-only or prod-only migration takes the next number free in **both** directories, and the other directory skips it.

| File | Prod and stage (`migrations/`) | QA (`migrations-qa/`) |
|---|---|---|
| `0015_account_hub_client_name.sql` | `UPDATE oauth_clients SET name = 'Al Ummah Now Account', updated_at = … WHERE id = '109a1087-…'`. Name only: `redirect_uris` are not touched. | same |
| `0016_audit_events_user_time.sql` | the index | the index |
| `0017_client_registry_metadata.sql` (phase B) | `metadata.launcher` and `privacy_url` for the current first-party clients, prod URLs | same, with QA URLs |
| `NNNN_client_event_subscriptions.sql` (C4, once Videos' receiver is released; next free number) | `metadata.events` for subscribing clients | same |
| `NNNN_drop_theme_demo_redirect_uris.sql` (when the theme demos are torn down; next number free in both directories) | none (prod skips the number) | removes the `theme-demo-*` URIs that `0014_theme_demo_redirect_uris.sql` added to the QA web client, keeping every other URI |

**No migration touches hosts.** The hub client keeps its existing `profile.auth` redirect URIs, and `account.*` gets none (§4). Stage replays `migrations/`, and `scripts/stage/seed.ts` needs no new mapping. Regenerate `schema.snapshot.sql` and `schema.qa.snapshot.sql` when a migration changes the schema (CI fails if stale).

## 7. Theming

The hub follows [THEMES.md](https://github.com/Al-Ummah-Now/AlUmmahNow/blob/main/docs/design/THEMES.md) (row "Profile": Worker, HTML strings, generated CSS module, `ACTIVE_THEME` in `vars`).

- `ACTIVE_THEME` in each wrangler config's `vars` (`lantern` everywhere at first). The build runs `fanous-tokens build --theme $ACTIVE_THEME --app profile --out apps/profile/src/generated/` (gitignored). The CSS is inlined as a string module.
- Light and dark from `prefers-color-scheme` in the generated CSS. No toggle and no script, so nothing flashes on load.
- Pages use only component tokens (`--fanous-c-nav-*`, `button.*`, `form.*`, `card.*`, `tabs.*`, `menu.*`, `dialog.*`, `toast.*`, `link.text`, `divider.line`, `skeleton.*`, `empty.*`). No hex, `rgb()` or palette literals: the 55 hard-coded hex lines in `apps/profile/src` go to zero. `check:theme-colors` runs with an empty allowlist for this app.
- Logo, wordmark, favicon and `themeColor` come from the theme slots.
- The initials avatar (§2.3) uses the `avatar.*` component part in both modes. No image is loaded for it.
- The theme matrix (each registered theme × light/dark × en/ar) runs a smoke page and axe on Home and Security.

How tokens reach this repo depends on how the theme package ships (THEMES §"Across repos": `@al-ummah-now/fanous-themes` on GitHub Packages). Until it is published, the hub vendors the Lantern generated CSS from a pinned monorepo commit, with a CI check that the copy matches the pin.

## 8. Tests

| Level | What |
|---|---|
| Unit (`apps/profile`, vitest pool workers) | `account.*` hosts: every method and path answers 301 to `profile.auth.*` with the path and query preserved, sets no cookie and touches no KV. `profile.auth.*` serves the hub. Cookie attributes. State and PKCE checks. Refresh-before-call and refused-refresh handling. CSRF token and Origin check. Step-up 401 → re-auth redirect. Launcher catalog with the new host. en/ar key parity. No colour literals. Initials: name, email fallback, Arabic and combined first grapheme. **Dependency rule:** a test fails if `apps/profile/src` or `apps/auth/src` contains an app hostname (`videos.`, `www.`, `cms.`, `admin.alummahnow`) outside wrangler config, `apps.ts` (until phase B removes it) and test fixtures. |
| Unit and API (`apps/auth`) | Each new endpoint: own data only, the hub-audience rule on writes, step-up, rate limits, audit event emitted, input validation. Launcher: built from registry metadata, filtered by role. Account events: `ACCOUNT_EVENTS` off records and sends nothing; every type (`account-disabled` for `age` and `deleted`, `account-enabled`, `account-purged`, `account-export-requested`, `verification`) is a signed SET verifiable with the JWKS; the payload carries no email, name, date or band; a SET is refused as an access token; only subscribed, enabled machine clients with the scope receive it, never a public client; a user's events go out in `seq` order; a repeat has the same `jti`; a failing endpoint is retried and lands in the DLQ, and Send again delivers it; a failed enqueue is sent by the cron; the `account-purged` row outlives the user; `DELETE /account` returns without waiting for delivery; every query, the admin page's included, uses an index (`EXPLAIN QUERY PLAN`, no scan). No route or registry event type changes an email (a test asserts there is none). Connected apps: only the user's clients, the hub not removable, refresh tokens gone in KV and D1. Activity: type allowlist, 90-day window, cursor, no metadata leak. Fix for the `//callback` join. |
| Migrations | The existing migration checks and snapshot regeneration. 0015 changes the client name only (a test asserts `redirect_uris` is unchanged). |
| E2E on QA (`e2e/tests/account/`, Playwright) | `https://account.qa.alummahnow.net/security?lang=ar` answers 301 to `https://profile.auth.qa.alummahnow.net/security?lang=ar`, and the browser lands on the hub. Sign up and sign in. Two accounts: switch, sign out one, sign out all. Remove a second device (second browser context). Sign out of all devices. Password change through the `@e2e.alummahnow.net` code sink. Personal info shows the email read-only and "Create a new account" starts the add-account flow. Export download. Step-up prompt. Remove a connected app, then that app has to sign in again. Delete an account: a test receiver subscribed on QA gets a valid `account-disabled` SET (`reason: deleted`). Every page in en and ar, light and dark, with axe. That Videos then erases its data is tested in the AlUmmahNow repo, not here. |
| Release | `scripts/release/smoke.ts`: `profile.auth.*` 200 and its client redirect URI registered, `account.*` 301 to `profile.auth.*` with path and query preserved, on stage and prod. |

## 9. Release

- **This repo:** every merge to `main` goes through `release.yml`: build once, stage (deploy, smoke, E2E), then production through Workers versions (0% candidate with version-override smoke, 100%, smoke, automatic rollback). There are no manual deploys. PRs are tested on QA by `qa-e2e.yml`.
- **AlUmmahNow:** production ships only from a `v*` tag on `main` through `release.yml`. The web follow-ups (§3.2) go out in the next tag after the hub is live on prod.
- **Order:** (1) auth and hub phase A merge, released to stage, then prod. (2) The #444 wording changes in AlUmmahNow. (3) Later phases.
- Rollback of phase A is safe: the hub host and its redirect URI never change, and the `account.*` route is only a redirect.

## 10. Phasing

| Phase | Ships | New auth APIs |
|---|---|---|
| **A: alias and rename** (first release) | `account.*` 301 redirect to the unchanged `profile.auth.*`, naming and copy, the client name migration, state and PKCE, token refresh, the theme and light/dark rebuild of the existing pages, the initials avatar. Home (who you are, switch, add, sign out one/all), Devices (list, remove, sign out of all devices), Change password (link to the existing flow), Download account data, Your apps. Personal info read-only, with the permanent-email explanation and "Create a new account" (§5.3). | None. Only config, the name migration and the `//callback` fix. |
| **B: manage** | Name and language editing, Recent activity, Connected apps, the launcher and privacy links from the client registry (`apps.ts` removed). #444 follow-up links. | `/account/profile`, `/account/activity`, `/account/apps`, `/account/launcher` |
| **C: deletion and events** | Account events (`account-events` queue, SETs to subscribed clients), deletion in the hub (auth data plus an event), the migration that subscribes Videos. In AlUmmahNow: the Videos receiver that hides, restores and erases. | Event delivery. No new public endpoint. |

Phase A changes no auth behaviour, so it can ship as soon as it is reviewed. Each later phase is a separate PR series.

## 11. Owner decisions

All four questions are answered (2026-11-08): photo A (no photo in auth), email permanent, deletion everywhere, and `account.*` as a redirect only.

1. ~~**Photo.**~~ **Answered 2026-11-08: no photo in auth** (§2.3). The hub shows initials and never reads from Videos.
2. ~~**Email change signs you out everywhere.**~~ **Answered 2026-11-08: email is permanent**, so there is no email change (§5.3).
3. ~~**Deletion scope.**~~ **Answered 2026-11-08: yes.** When an account is deleted, every app subscribed to `account.deleted` deletes all of that user's data on its side. For Videos, that means channels, videos and everything else it holds. The event model in §5.4 is unchanged: auth deletes its own data and publishes the event, and each app does its own clean-up. Videos keeps its own "erase my Videos data" option for erasing Videos data without deleting the account.
4. ~~**Old host lifetime.**~~ **Answered 2026-11-08: "just a redirect".** `profile.auth.*` stays the hub host. `account.*` is only a 301 to the same path on `profile.auth.*`, with no hub pages, redirect URIs, CSP or CORS entries (§4).

## 12. Changes after owner review (2026-11-08)

- **New §0 rule:** auth and the hub never depend on consuming apps.
- **Photo (Q1):** no photo in auth and no `picture` claim. The hub shows an initials avatar themed with tokens. Videos photos are unchanged. A separate profile service is noted as a possible later addition (§2.3).
- **Deletion redesigned (§5.4):** the hub no longer calls Videos' erase API. Auth deletes its own data and publishes a signed `account.deleted` event to subscribed clients. Each app, Videos included, erases its own data.
- **Launcher and app links:** the hard-coded `apps.ts` catalog (which names Videos, www, CMS and admin URLs) is a phase A exception and is replaced in phase B by client registry metadata. The Videos-specific "data in Videos" link and delete warning became generic.
- **Connected apps:** checked, and already compliant. It reads only auth's own refresh tokens and client registry.
- **Migrations renumbered:** `migrations-qa/0014` is taken by the theme demo redirect (#249), so this work starts at 0015 in both directories: 0015 hub client, 0016 audit index, 0017 registry metadata, 0018 event subscriptions. 0015 now renames the client only, and no migration touches hosts. A QA-only migration removes the theme demo URIs when the demos are torn down.
- **Email events:** with email permanent, no `account.email_changed` event exists. `account.deleted` is the only event type.
- **Email is permanent (Q2):** email change is removed everywhere: the `/account/email/*` APIs, its flow, rate limits, KV state, copy, tests and the `identifier-changed` event. Personal info shows the email read-only with "create a new account and move your channels" and the generic add-account flow. Losing the old mailbox is recovered in the app that holds the data (Videos: super admin channel transfer, AlUmmahNow #460), never by auth.
- **Deletion scope (Q3):** decided as everywhere. Every subscribed app deletes all of the user's data when it receives `account.deleted`. Subscribing to the event commits an app to that. The event model is unchanged.
- **Hosting (Q4):** reversed from the first draft. `profile.auth.*` stays the hub host, unchanged. `account.*` is only a 301 to the same path on `profile.auth.*`, served by a minimal custom-domain route on the hub Worker (or a Cloudflare redirect rule). This drops the `ACCOUNT_APP_URL` var, the link renames in AlUmmahNow and AlUmmahNowUI, the extra redirect URIs, CORS and front-channel entries, the stage seed mapping, and the redirect-URI removal (former 0019).

**2026-11-23 (E20, [#507](https://github.com/Al-Ummah-Now/AlUmmahNowAuth/issues/507)):** §5.4 has five event types instead of one, because accounts are now disabled for age, restored and exported, and deletion can be undone for 30 days. `account.deleted` above is `account-disabled` at once and `account-purged` at the purge; Q3's answer (apps erase everything) is unchanged. Delivery no longer uses `webhook_dlq`. C1 no longer waits for B5.
