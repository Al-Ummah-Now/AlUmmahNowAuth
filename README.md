# Al Ummah Now Auth

![OpenAuth Template Preview](https://imagedelivery.net/wSMYJvS3Xw-n339CbDyDIA/b2ff10c6-8f7c-419f-8757-e2ccf1c84500/public)

<!-- dash-content-start -->

[OpenAuth](https://openauth.js.org/) is a universal provider for managing user authentication. This monorepo contains three Cloudflare Workers applications:
- **Auth Server**: OpenAuth-based authentication service (OAuth 2.0 provider)
- **Admin Dashboard**: React-based user management interface
- **Profile App**: User-facing profile application (OAuth client example)

<!-- dash-content-end -->

## ✨ Features

- **🔐 Authentication**: Secure email-based authentication using OpenAuth
- **👥 Admin Dashboard**: Modern React Router v7 app with shadcn/ui
- **🛡️ Role-Based Access**: Support for admin and user roles
- **🔄 Password Reset**: Admin-initiated password reset functionality
- **🚀 CI/CD**: Automated deployments with preview environments
- **📊 Monitoring**: Built-in observability and logging
- **🔍 Audit Logging**: Comprehensive security event tracking with multiple sinks
- **🎨 Modern UI**: Dark theme with Slate/Blue color scheme

## 🏗️ Architecture

This is a **pnpm monorepo** with the following structure:

```
AlUmmahNowAuth/
├── apps/
│   ├── auth/              # OpenAuth server (Cloudflare Worker)
│   │   ├── src/
│   │   ├── migrations/    # D1 database migrations
│   │   └── wrangler.json
│   │
│   ├── admin/             # Admin dashboard (React Router v7)
│   │   ├── app/
│   │   │   ├── routes/    # React Router routes
│   │   │   ├── components/ui/  # shadcn/ui components
│   │   │   └── lib/       # Utilities and DB functions
│   │   ├── server.ts      # Cloudflare Worker entry
│   │   └── wrangler.json
│   │
│   └── profile/           # Profile app (Cloudflare Worker)
│       ├── src/
│       │   └── index.ts   # OAuth client implementation
│       └── wrangler.json
│
├── pnpm-workspace.yaml
├── QUICKSTART.md          # Quick start guide
├── ARCHITECTURE.md        # System architecture
└── package.json
```

### Apps Overview

#### Auth App (`apps/auth`)
- Deploys to: `al-ummah-now-auth` worker
- OpenAuth server handling authentication flows
- Email-based passwordless authentication
- JWT token generation
- Shared D1 database access

#### Admin App (`apps/admin`)
- Deploys to: `al-ummah-now-auth-admin` worker
- React Router v7 with Server-Side Rendering
- shadcn/ui components with dark theme
- User management CRUD operations
- Real-time stats and analytics
- Shares D1 database with auth app

#### Profile App (`apps/profile`)
- Deploys to: `al-ummah-now-profile` worker
- OAuth 2.0 client implementation
- User profile display and session management
- Account deletion: the public page `/delete-account` on the Profile host of each environment (`?lang=ar` for Arabic), see [apps/profile/README.md](./apps/profile/README.md#account-deletion-delete-account)
- Demonstrates proper client-server architecture
- Solves the 522 timeout issue (see [ARCHITECTURE.md](./ARCHITECTURE.md))
- Shares KV and D1 with auth app

## 🌐 Live Deployments

| | Production | Stage (release candidate) | QA (PRs) |
|---|---|---|---|
| Auth server | https://auth.alummahnow.net | https://auth.stage.alummahnow.net | https://auth.qa.alummahnow.net |
| Profile | https://profile.auth.alummahnow.net | https://profile.auth.stage.alummahnow.net | https://profile.auth.qa.alummahnow.net |
| Admin dashboard | https://admin.auth.alummahnow.net | https://admin.auth.stage.alummahnow.net | https://admin.auth.qa.alummahnow.net |

Stage has production config with separate data; changes are tested there before
production. See [CICD.md](CICD.md#stage-environment) and
[docs/release-pipeline.md](docs/release-pipeline.md).

## 🚀 Quick Start

**New here? Start with the [QUICKSTART.md](./QUICKSTART.md) guide!**

### Prerequisites

- Node.js 20+
- pnpm 9+
- Cloudflare account with Workers and D1 access
- **Bun** (for building the OpenAuth fork)

### ⚠️ Important: OpenAuth Fork Setup

This project uses a **forked version of OpenAuth** with enterprise features. The fork must be built locally before installation.

**Required setup steps:**

```bash
# 1. Clone and build the OpenAuth fork
cd /tmp
git clone https://github.com/Al-Ummah-Now/openauth.git openauth-fork
cd openauth-fork
git checkout feat/enterprise-features
bun install
cd packages/openauth
bun run build

# 2. Now you can install the project dependencies
cd /path/to/AlUmmahNowAuth
pnpm install
```

**Why this is needed:**
- The project uses `file:/tmp/openauth-fork/packages/openauth` as a dependency
- This is a temporary workaround until the fork is published to npm
- See [docs/OPENAUTH_FORK_SETUP.md](./docs/OPENAUTH_FORK_SETUP.md) for details

### Installation

```bash
# Install pnpm if you haven't
npm install -g pnpm@9

# Install all dependencies
pnpm install
```

### Development

Run all apps concurrently:
```bash
pnpm dev
```

Run individual apps:
```bash
# Auth server only (port 8787)
pnpm dev:auth

# Admin dashboard only (port 5174)
pnpm dev:admin

# Profile app only (port 8788)
pnpm dev:profile
```

**Recommended:** Start with the Profile App at `http://localhost:8788` to test authentication!

### Database Setup

Apply migrations to your local D1 database:
```bash
cd apps/auth
pnpm run migrations:local
```

Apply migrations to production:
```bash
cd apps/auth
pnpm run migrations:remote
```

### Deployment

Merging to `main` releases automatically: build once → stage → E2E on stage →
production at 0% traffic → smoke → 100% → smoke, with automatic rollback.

```bash
pnpm deploy:stage                          # deploy the current tree to stage by hand
pnpm smoke --env production                # smoke checks (safe against production)
pnpm release:rollback --env production     # one-command rollback (or Actions → Rollback)
```

Details: [CICD.md](CICD.md), [docs/release-pipeline.md](docs/release-pipeline.md).

## 📝 Configuration

### Auth App (`apps/auth/wrangler.json`)

```json
{
  "name": "al-ummah-now-auth",
  "main": "src/index.ts",
  "kv_namespaces": [...],
  "d1_databases": [
    {
      "binding": "AUTH_DB",
      "database_name": "al-ummah-now-d1",
      "database_id": "your-database-id"
    }
  ]
}
```

### Admin App (`apps/admin/wrangler.json`)

```json
{
  "name": "al-ummah-now-auth-admin",
  "main": ".react-router/worker.js",
  "d1_databases": [
    {
      "binding": "AUTH_DB",
      "database_name": "al-ummah-now-d1",
      "database_id": "same-database-id"
    }
  ]
}
```

**Important**: Both apps share the same D1 database.

### 🔑 Secrets per app

Names and purposes only. Values live in Cloudflare (Secrets Store or worker secrets) and GitHub secrets, never in git.
The source of truth is [`scripts/release/secrets-manifest.ts`](scripts/release/secrets-manifest.ts). Update it in the same PR as any code that reads a new secret.

| App (Worker) | Secret | Where | Envs | Purpose |
|---|---|---|---|---|
| auth (`al-ummah-now-auth[-qa\|-stage]`) | `KEY_ENCRYPTION_MASTER_KEY` | Secrets Store (`…_QA`, `…_STAGE`) | all | Encrypts JWT signing keys at rest in D1 |
| auth (`al-ummah-now-auth[-qa\|-stage]`) | `PROFILE_DATA_KEY` | Secrets Store (`…_QA`, `…_STAGE`) | all | Base64 of 32 bytes; encrypts dates of birth in D1. Without it they can no longer be read |
| | `RESEND_API_KEY` | Secrets Store | all | Sign-in and verification email |
| | `INTERNAL_API_KEY` | Secrets Store (`internal-api-key`, `-qa`, `-stage`; shared with the videos Workers) | all | Reports unexpected errors to the videos admin Errors page (`ERRORS_INGEST_URL`, app `auth`, #341) |
| | `SESSION_SECRET` | worker secret (64 hex chars) | all | Encrypts the `__session` SSO cookie, and derives the key of deletion receipts (`routes/deletion-receipt.ts`). Production returns 503 without it. Replacing it signs every browser out and ends open receipts: `GET /account/status` answers 401 for them, and an app that was waiting for an answer asks the person to check again or sign out |
| | `CLIENT_SECRET_SALT` | Secrets Store (`…_QA`, `…_STAGE`) | all | Legacy: required by deep health, read by no code (client secrets use per-secret PBKDF2 salts) |
| | `E2E_CODE_SINK_SECRET` | Secrets Store (`…_QA`, `…_STAGE`) | qa, stage only | Gates `/test/*` and the E2E email-code sink. **Forbidden in production** |
| | `TEST_PROMOTE_SECRET` | worker secret | qa, stage only | E2E role-promotion route. **Forbidden in production** |
| | `BOOTSTRAP_ADMIN_EMAILS` | worker secret | optional, any | Who may become the environment's first Super Admin ([docs/BOOTSTRAP_ADMIN.md](docs/BOOTSTRAP_ADMIN.md)). Nothing needs it to sign in or deploy |
| admin (`al-ummah-now-auth-admin[-qa\|-stage]`) | `ADMIN_CLIENT_SECRET` | worker secret | all | `client_credentials` secret of `ADMIN_CLIENT_ID` (the "Auth Admin" client) for M2M calls to auth `/admin/*` |
| profile, audit-consumer | none | | | |

Client ids that must exist (enabled) in each env's auth D1 `oauth_clients`:

| App | Client id comes from | prod | qa |
|---|---|---|---|
| auth | `PROFILE_CLIENT_ID` var | `109a1087-…` | `109a1087-…` |
| admin | `ADMIN_CLIENT_ID` var (login **and** M2M) | `1448ed27-…` Auth Admin | `2448ed27-…` Auth Admin |
| profile | hard-coded | `109a1087-…` | `109a1087-…` |

GitHub secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (deploys), `RESEND_API_KEY`, `E2E_CODE_SINK_SECRET_QA` and `E2E_ADMIN_CLIENT_SECRET` (QA E2E; the last must equal the QA admin worker's `ADMIN_CLIENT_SECRET`, and `qa-e2e.yml` writes it there), plus the `*_STAGE` equivalents.

**Check:** `pnpm check:secrets --live [--env production|qa|stage]` contacts the live accounts (without `--live` it stops; GitHub Actions needs no flag). It reads what is *deployed* and fails on any missing secret, any Secrets Store binding to a deleted secret, any test-only secret in production, or any client id missing from that env's auth D1. It runs daily, on PRs that touch configs, and as a reusable workflow (`.github/workflows/secrets-check.yml`) for the release pipeline's pre-promote step.

**Rotating a client secret:** secrets are stored only as hashes, so "seeding" one means rotating it. First list **every** consumer: worker secrets, Secrets Store secrets and GitHub secrets in both repos. Then run:

```bash
node --experimental-strip-types scripts/release/rotate-client-secret.ts \
  --db <auth D1 uuid> --client <oauth_clients.id> \
  --worker <worker>:<SECRET_NAME> [--store-secret <secrets store id>:<secret-name>] [--gh-secret <owner/repo>:<NAME>] \
  --token-url https://auth[.qa].alummahnow.net/token --scope "admin:users admin:roles"
```

`--store-secret` writes a Cloudflare Secrets Store secret that a Worker binds (the existing one by name, else a new one with scope workers). The AlUmmahNow MCP gateway (`aun-mcp-gateway`) takes its secret this way: `--store-secret <store id>:mcp-gateway-client-secret[-qa|-stage]`, no `--token-url` (its only grant is the token exchange).

The old secret stays valid for `--grace` seconds (default 3600) while consumers update. The new value is never printed or written to disk. To set a missing generated secret (for example `SESSION_SECRET`), use `scripts/release/seed-worker-secret.ts --worker <worker>:<NAME>`. It refuses to overwrite an existing secret without `--force`.

## 🎨 Admin Dashboard Features

- **Dashboard**: User statistics and system overview
- **User Management**:
  - View all users in a searchable table
  - Create new users with role assignment
  - Edit user details and roles
  - Delete users
- **Dark Theme**: Professional Slate/Blue color scheme
- **Responsive Design**: Works on all device sizes
- **Server-Side Rendering**: Fast initial page loads

## 🗺️ Project Roadmap

**Current Status:** Phase 1 Complete ✅ | Phase 2 In Progress 🚧

**Next Milestone:** Alpha v0.8.0 - February 15, 2025

This project follows a structured roadmap toward v1.0 release (March 31, 2025). We track progress through GitHub issues organized into major epics:

### 🎯 V1.0 Epics & Progress
- **🔐 Authentication & Tokens** - Enhanced security, MFA, rate limiting
- **🔑 OAuth & External Auth** - Full OAuth 2.0/OIDC compliance, social logins
- **🛡️ RBAC & User Management** - Advanced roles, multi-tenant support
- **📚 Documentation & DX** - OpenAPI docs, SDKs, integration guides
- **🚀 CI/CD & Infrastructure** - Monitoring, release automation, testing
- **📦 Release & Distribution** - Security audit, performance optimization

### 📋 How to Contribute to Roadmap
1. **See what is planned** in the [wiki](https://github.com/Al-Ummah-Now/AlUmmahNowWiki/blob/main/epics/README.md)
2. **Open an [issue](https://github.com/Al-Ummah-Now/AlUmmahNowAuth/issues/new/choose)** for a bug or an idea

## 🛠️ Technology Stack

### Auth App
- OpenAuth.js - Authentication framework
- Cloudflare Workers - Serverless runtime
- D1 Database - SQLite database
- KV Storage - Key-value storage
- Resend - Email delivery

### Admin App
- React 19 - UI library
- React Router v7 - Routing and SSR
- shadcn/ui - UI components
- Tailwind CSS v4 - Styling
- Lucide Icons - Icon library
- Cloudflare Workers - Serverless runtime
- D1 Database - Shared database access

## 📚 Documentation

### Getting Started
- **[Quick Start Guide](./QUICKSTART.md)** - Get up and running in minutes
- **[Architecture Overview](./ARCHITECTURE.md)** - System design and components

### Developer Guides
- **[API Reference](./API_REFERENCE.md)** - Complete API documentation
- **[OpenAPI specification](./openapi.json)** - Machine-readable API spec
- **[SDK Usage Guide](./SDK_USAGE.md)** - Client integration examples
- **[Authentication Flows](./AUTHENTICATION_FLOWS.md)** - Detailed flow diagrams

### Operations & Maintenance
- **[Testing Guide](./TESTING.md)** - Testing infrastructure and practices
- **[CI/CD Documentation](./CICD.md)** - Deployment and automation
- **[User Management Guide](./USER_MANAGEMENT.md)** - User administration
- **[Audit Logging](./AUDIT_LOGGING.md)** - Security event tracking and monitoring
- **[Security Policy](./SECURITY.md)** - Vulnerability reporting
- **[Contributing Guidelines](./CONTRIBUTING.md)** - How to contribute
- **[Project Roadmap](./ROADMAP.md)** - Feature roadmap and milestones

## 🔒 Security

- Email-based passwordless authentication
- JWT tokens with secure signing
- Role-based access control
- Admin-initiated password reset
- Secure secrets management via Cloudflare

## 🧪 Testing

This project has comprehensive test coverage with both **unit tests** (Vitest) and **E2E tests** (Playwright).

### Unit Tests

Uses [Vitest](https://vitest.dev/) with the [@cloudflare/vitest-plugin](https://developers.cloudflare.com/workers/testing/vitest-integration/) plugin for testing Cloudflare Workers applications.

```bash
# Run all unit tests across all apps
pnpm test

# Run tests in verbose mode
pnpm test:unit

# Run tests in watch mode (auto-rerun on changes)
pnpm test:watch

# Run tests with coverage report
pnpm test:coverage

# Run tests for a specific app
pnpm --filter auth test
pnpm --filter admin test
pnpm --filter profile test
```

### E2E Tests

Uses [Playwright](https://playwright.dev/) for end-to-end testing of complete user flows.

```bash
# Run E2E tests (services must be running)
pnpm test:e2e

# Run with interactive UI mode
pnpm test:e2e:ui

# Run in debug mode
pnpm test:e2e:debug

# View HTML report
pnpm test:e2e:report
```

**E2E Test Coverage**:
- ✅ Email-based authentication flow
- ✅ OAuth 2.0 authorization code flow
- ✅ Admin user CRUD operations
- ✅ Session management and persistence
- ✅ Cross-app session sharing
- ✅ Logout functionality

For detailed information, see:
- **[E2E Testing Guide](./E2E_TESTING_GUIDE.md)** - Complete guide to running and writing E2E tests
- **[E2E Testing Strategy](./E2E_TESTING_STRATEGY.md)** - Testing strategy and architecture
- **[E2E Implementation Summary](./E2E_IMPLEMENTATION_SUMMARY.md)** - Implementation details

### Test Structure

Each app has its own test suite with comprehensive coverage:

#### Auth App Tests (`apps/auth/src/*.test.ts`)

**User Management Tests** (`users.test.ts`)
- User creation and retrieval
- User updates (email, role)
- User deletion
- Password reset functionality
- Race condition handling
- Edge cases and error scenarios

**Session Management Tests** (`session.test.ts`)
- Session creation and storage in KV
- Session retrieval with cookie parsing
- Expired session handling
- Corrupted session data handling
- Session deletion
- Cookie helper functions

**Email Sending Tests** (`email.test.ts`)
- Email validation (valid/invalid addresses)
- Successful email delivery
- Retry logic with exponential backoff
- Error handling after retry exhaustion
- Resend API mocking

### Test Configuration

Each app has a `vitest.config.ts` file that configures:
- Cloudflare Workers testing environment
- D1 database bindings
- KV namespace bindings
- Coverage reporting

Example configuration:
```typescript
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.json" },
      miniflare: { d1Persist: false },
    }),
  ],
  test: {
    // One worker, files in sequence. Storage and modules are isolated per
    // test file (each file sets up its own tables via test-setup.ts).
    maxWorkers: 1,
    fileParallelism: false,
  },
});
```

### Writing Tests

Tests use the Vitest API and can access Cloudflare bindings:

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";

describe("My Feature", () => {
  beforeEach(async () => {
    // Clean up before each test
    await env.AUTH_DB.prepare("DELETE FROM user").run();
  });

  it("should work correctly", async () => {
    // Test implementation
    const result = await myFunction(env);
    expect(result).toBeDefined();
  });
});
```

### Type Checking

```bash
# Type check all apps
pnpm type-check

# Type check individual apps
pnpm --filter auth type-check
pnpm --filter admin type-check
pnpm --filter profile type-check
```

### Best Practices

1. **Isolation**: Each test is independent with cleanup in `beforeEach`
2. **Mocking**: External services (like Resend) are mocked using `vi.mock()`
3. **Coverage**: Aim for high coverage on business logic
4. **Fast**: Tests run quickly using in-memory Miniflare environment
5. **Real Bindings**: Tests use actual D1 and KV APIs for accuracy

## 📦 Scripts Reference

### Root Level
- `pnpm dev` - Run all apps in development
- `pnpm build` - Build all apps
- `pnpm deploy` - Deploy all apps
- `pnpm type-check` - Type check all apps
- `pnpm test` - Run all unit tests
- `pnpm test:unit` - Run unit tests in verbose mode
- `pnpm test:watch` - Run unit tests in watch mode
- `pnpm test:coverage` - Run unit tests with coverage
- `pnpm test:e2e` - Run E2E tests
- `pnpm test:e2e:ui` - Run E2E tests with UI mode
- `pnpm test:e2e:debug` - Run E2E tests in debug mode
- `pnpm test:e2e:report` - View E2E test report

### Per-App
- `pnpm dev:auth` / `pnpm dev:admin` / `pnpm dev:profile` - Run specific app
- `pnpm build:auth` / `pnpm build:admin` / `pnpm build:profile` - Build specific app
- `pnpm deploy:auth` / `pnpm deploy:admin` / `pnpm deploy:profile` - Deploy specific app
- `pnpm --filter auth test` - Run tests for specific app

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run tests and type checks
5. Submit a pull request

Preview deployments will be automatically created for your PR!

## 📄 License

This project is part of the Al Ummah Now ecosystem.

## 🙏 Acknowledgments

- [OpenAuth.js](https://openauth.js.org/) - Authentication framework
- [React Router](https://reactrouter.com/) - Routing library
- [shadcn/ui](https://ui.shadcn.com/) - UI components
- [Cloudflare Workers](https://workers.cloudflare.com/) - Serverless platform
