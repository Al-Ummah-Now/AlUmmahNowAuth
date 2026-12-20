/**
 * App catalog for the profile app's app switcher ("launcher") and the
 * "Your apps" section on the profile home.
 *
 * Adding an app is one entry in APP_CATALOG. Its per-environment URLs are brand
 * data (BRAND.hosts: Auth's own apps, and the brand's other apps); the
 * environment is chosen by the APP_ENV var in wrangler.json / wrangler.qa.json
 * (never inferred from a hard-coded prod URL). An app the brand does not have
 * is left out of the catalog.
 *
 * Possible future source: the auth server already stores OAuth client metadata
 * (name, redirect_uris, metadata JSON). Launcher fields could live there and be
 * served to this app, but this catalog is deliberately self-contained for now.
 */

import { BRAND, type PerEnv, perBrand } from "../../../packages/ui/src/brand/index.ts";

export type AppEnv = "production" | "qa" | "stage" | "local";

export type Locale = "en" | "ar";

export type AppId = "www" | "videos" | "content-admin" | "cms" | "auth-admin" | "profile";

export interface AppEntry {
  id: AppId;
  /** "app" = product apps everyone can use; "admin" = staff tools */
  category: "app" | "admin";
  name: Record<Locale, string>;
  description: Record<Locale, string>;
  /** null = the app has no deployment in that environment, so it is hidden there */
  urls: Record<AppEnv, string | null>;
  /**
   * Roles allowed to see the app, as normalized role ids (see normalizeRole).
   * An empty list means every visitor sees it. These mirror each app's own
   * access guard, so we never show a link the user would be bounced from.
   */
  requiredRoles: readonly string[];
}

/**
 * An app's URLs: the brand's per-environment URLs (an environment it lacks is null, so the app is
 * hidden there) and the local dev URL. Undefined when the brand does not have the app at all.
 */
export function envUrls(brandUrls: PerEnv | undefined, local: string): AppEntry["urls"] | undefined {
  if (!brandUrls) return undefined;
  return { production: brandUrls.production, qa: brandUrls.qa ?? null, stage: brandUrls.stage ?? null, local };
}

type CatalogEntry = Omit<AppEntry, "urls"> & { urls: AppEntry["urls"] | undefined };

const hasUrls = (app: CatalogEntry): app is AppEntry => app.urls !== undefined;

/** Names and order are the shared "<brand> apps" list (AlUmmahNow docs/design/NAV.md). */
const CATALOG: readonly CatalogEntry[] = perBrand(() => [
  {
    id: "www",
    category: "app",
    name: { en: "Website", ar: "الموقع" },
    description: {
      en: "Articles, pages and what we do",
      ar: "المقالات والصفحات وما نقوم به",
    },
    urls: envUrls(BRAND.hosts.apps.www, "http://localhost:4321"),
    requiredRoles: [],
  },
  {
    id: "videos",
    category: "app",
    name: { en: "Videos", ar: "المرئيات" },
    description: {
      en: "Watch and share videos",
      ar: "شاهد المرئيات وشاركها",
    },
    urls: envUrls(BRAND.hosts.apps.videos, "http://localhost:3001"),
    requiredRoles: [],
  },
  {
    id: "profile",
    category: "app",
    name: { en: "Your profile", ar: "ملفك الشخصي" },
    description: {
      en: "Your account and sessions",
      ar: "حسابك وجلساتك",
    },
    urls: envUrls(BRAND.hosts.auth.profile, "http://localhost:3302"),
    requiredRoles: [],
  },
  {
    id: "cms",
    category: "admin",
    name: { en: "Content management", ar: "إدارة المحتوى" },
    description: {
      en: "Edit the website: pages, articles and featured videos",
      ar: "تحرير الموقع: الصفحات والمقالات والمرئيات المختارة",
    },
    urls: envUrls(BRAND.hosts.apps.cms, "http://localhost:8585"),
    // AlUmmahNowCMS docs/SPEC.md §3 (allowed roles; Scholar = CMS "writer", own articles only)
    // Keep Moderator access during the Content Editor rollout (AlUmmahNowAuth #212).
    requiredRoles: ["super_admin", "admin", "moderator", "scholar", "content_editor"],
  },
  {
    id: "content-admin",
    category: "admin",
    name: { en: "Videos admin", ar: "إدارة المرئيات" },
    description: {
      en: "Moderate videos, channels and reports",
      ar: "الإشراف على المرئيات والقنوات والبلاغات",
    },
    urls: envUrls(BRAND.hosts.apps.contentAdmin, "http://localhost:3091"),
    // AlUmmahNow apps/admin-web/src/lib/roles.ts ADMIN_ROLES; reviewers see only the review queue there
    requiredRoles: ["super_admin", "admin", "moderator", "content_reviewer", "senior_reviewer"],
  },
  {
    id: "auth-admin",
    category: "admin",
    name: { en: "Accounts admin", ar: "إدارة الحسابات" },
    description: {
      en: "Users, roles and sign-in clients",
      ar: "المستخدمون والأدوار وتطبيقات الدخول",
    },
    urls: envUrls(BRAND.hosts.auth.admin, "http://localhost:3303"),
    // apps/admin/app/lib/auth.server.ts hasAdminRole
    requiredRoles: ["super_admin", "admin"],
  },
], 'array');

/** The catalog without the apps this brand does not have. */
export const APP_CATALOG: readonly AppEntry[] = perBrand(() => CATALOG.filter(hasUrls), 'array');

/** The app this worker serves; marked as current in the launcher. */
export const CURRENT_APP_ID: AppId = "profile";

/**
 * Normalize a role from the token ("Super Admin", "super-admin", "admin")
 * to a snake_case id ("super_admin"). Same rule as the content admin's roles.ts.
 */
export function normalizeRole(role: string): string {
  return role.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Pick the environment. Localhost always means local dev; otherwise APP_ENV
 * must be set explicitly. Unknown or missing values return null so callers
 * fail closed (no cross-app links) instead of silently linking to production.
 */
export function resolveAppEnv(appEnv: string | undefined, hostname: string): AppEnv | null {
  if (hostname === "localhost" || hostname === "127.0.0.1") return "local";
  if (appEnv === "production" || appEnv === "qa" || appEnv === "stage") return appEnv;
  return null;
}

export function canSeeApp(app: AppEntry, roles: readonly string[]): boolean {
  if (app.requiredRoles.length === 0) return true;
  const normalized = new Set(roles.map(normalizeRole));
  return app.requiredRoles.some((r) => normalized.has(r));
}

export interface VisibleApp {
  id: AppId;
  category: AppEntry["category"];
  name: string;
  description: string;
  url: string;
  current: boolean;
}

/**
 * Apps a user may see, localized and resolved to the environment's URLs.
 * Admin apps the user lacks a role for are omitted, never shown disabled.
 * With no resolvable environment only the current app is returned.
 */
export function appsForUser(
  roles: readonly string[],
  env: AppEnv | null,
  locale: Locale,
  catalog: readonly AppEntry[] = APP_CATALOG,
  currentId: AppId = CURRENT_APP_ID,
): VisibleApp[] {
  return catalog
    .filter((app) =>
      app.id === currentId || (env !== null && app.urls[env] !== null && canSeeApp(app, roles)),
    )
    .map((app) => ({
      id: app.id,
      category: app.category,
      name: app.name[locale],
      description: app.description[locale],
      // The current app links to its own root so a misconfigured env can't
      // send the user elsewhere.
      url: app.id === currentId ? "/" : (app.urls[env as AppEnv] as string),
      current: app.id === currentId,
    }));
}
