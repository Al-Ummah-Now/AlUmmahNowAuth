# The first Super Admin of an environment

A new environment has roles but nobody holding them. The seeded accounts (`user_system`, and `system_admin_user` on QA and stage) are placeholders nobody can sign in as. This is how the first real person becomes Super Admin, without editing the database.

## Set it up

1. Put the address in the auth Worker's `BOOTSTRAP_ADMIN_EMAILS` secret. Several are separated by commas; the first of them to sign in gets the roles. From `apps/auth`:

   ```bash
   npx wrangler secret put BOOTSTRAP_ADMIN_EMAILS -c wrangler.json --env stage   # or --env production
   npx wrangler secret put BOOTSTRAP_ADMIN_EMAILS -c wrangler.qa.json            # QA
   ```

   Type the address when asked, so it isn't in your shell history. It takes effect at once, with no deploy, and later releases keep it. Never put it in a config file, a workflow or a log: this repository is public (`pnpm check:config` refuses it in a wrangler file). Locally it goes in `.dev.vars`.
2. Sign in with that address **and a password**. Create the account first if there is none. A passkey or an open session isn't enough: registering or resetting a password proves the address with an emailed code, the others don't.
3. Check: `node --experimental-strip-types scripts/release/check-super-admin.ts --env stage`.
4. Remove the secret (`wrangler secret delete`, same flags). It does nothing any more, so this is tidiness.

The person gets Super Admin and Admin, in the token of that same sign-in. Each role writes an `rbac.role.assigned` audit event with `source: bootstrap`. They then give roles to everyone else in the accounts admin.

## What it never does

- **It happens once per environment** (per tenant). `auth_settings['bootstrap_super_admin']` is written in the same transaction as the roles. After that the list is ignored, so a role that was taken away doesn't come back.
- Where a real Super Admin already exists, nobody gets anything, and the first listed person to sign in closes it for good.
- Someone whose Super Admin role was removed before (audit event `rbac.role.removed`) doesn't get it back.
- Without the secret, or if anything here fails, sign-in works as usual.

## The pipeline check

`scripts/release/check-super-admin.ts` counts real Super Admins and prints only the number. Real means an active account with a role that doesn't expire. It leaves out system accounts, the seeded placeholders, reserved domains such as `.local` and `example.com`, and the E2E domain. Sign-in uses the same rule (`packages/ui/src/super-admins.ts`).

| Environment | When | With none |
|---|---|---|
| QA | after the deploy | warning |
| stage | after the deploy, before E2E | warning. A failure would stop every production release; to make it one, drop `--warn-only` in `release.yml` once stage has its Super Admin |
| production | after the promote | the run fails, nothing is rolled back |

It runs after the deploy so that a new environment can get the code that gives it a Super Admin.

## Starting over

If an environment has lost every Super Admin (only possible by editing the database: the admin refuses to remove the last one), delete the setting, then follow the steps above. An account whose own role was removed through the admin is still refused; list another address.

```sql
DELETE FROM auth_settings WHERE key = 'bootstrap_super_admin';
```
