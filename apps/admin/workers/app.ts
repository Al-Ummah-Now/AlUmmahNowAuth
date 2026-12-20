import { withVersionUpdate } from "../../../packages/ui/src/version-update.ts";
import { createRequestHandler } from "react-router";
import { cloudflareLoadContext } from "../app/lib/cloudflare-context";
import { getAuthServerUrl } from "../app/lib/config";
import { applyLogLevel } from "../../../packages/ui/src/log-level.ts";
import { protectDocument } from '../../../packages/ui/src/document-security.ts';
import { noIndexWorker } from '../../../packages/ui/src/crawlers.ts';
import { releaseCheckedWorker } from '../../../packages/ui/src/release-check.ts';
import { streetResponse } from "../../../packages/ui/src/fanous-street/index.ts";

import { pausedTenantResponse, runInTenant, tenantEnv, tenantForRequest, unknownHostResponse } from "../../../packages/tenancy/src/index.ts";
import { enqueueReleaseChecks, runReleaseQueue } from "../app/lib/release-index.server";

const requestHandler = createRequestHandler(
  // @ts-expect-error - virtual module
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  applyLogLevel(env.LOG_LEVEL);
  // The Fanous lantern street's files (shared module), served from this origin
  if (request.method === "GET") {
    const street = streetResponse(new URL(request.url).pathname);
    if (street) return street;
  }
  // React Router 8: loaders get a RouterContextProvider; env and ctx live under cloudflareContext
  const response = await requestHandler(request, cloudflareLoadContext(env, ctx));
  return protectDocument(response, new URL(getAuthServerUrl(request, env)));
}

const worker = {
  // Release notes are the platform's own: kept in the default tenant's database only
  async scheduled(_controller, env) {
    await enqueueReleaseChecks(env.AUTH_DB);
    await runReleaseQueue(env.AUTH_DB);
  },
  /** One Worker for every tenant: the host says whose request it is (packages/tenancy), and it runs with that tenant's bindings only. */
  async fetch(request, env, ctx) {
    const tenant = tenantForRequest(request, env.APP_URL);
    if (!tenant) return unknownHostResponse();
    if (tenant.status === "paused") return pausedTenantResponse();
    return runInTenant(tenant, () => serve(request, tenantEnv(env, tenant, "admin"), ctx));
  },
} satisfies ExportedHandler<Env>;

/** Nothing on this host is for search engines: robots.txt Disallow: / and X-Robots-Tag: noindex (packages/ui/src/crawlers.ts) */
// releaseCheckedWorker: outermost, proves to the release which version answered (packages/ui/src/release-check.ts)
export default releaseCheckedWorker(noIndexWorker(withVersionUpdate("admin", worker)));

interface Env {
  AUTH_DB: D1Database;
  AUTH_STORAGE: KVNamespace;
  ASSETS: Fetcher;
  AUTH_SERVER_URL?: string;
  APP_URL?: string;
  /** "warn" on QA/stage: console lines below it are dropped */
  LOG_LEVEL?: string;
}
