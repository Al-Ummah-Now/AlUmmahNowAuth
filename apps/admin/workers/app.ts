import { createRequestHandler } from "react-router";
import { cloudflareLoadContext } from "../app/lib/cloudflare-context";
import { getAuthServerUrl } from "../app/lib/config";
import { applyLogLevel } from "../../../packages/ui/src/log-level.ts";
import { protectDocument } from '../../../packages/ui/src/document-security.ts';
import { noIndexWorker } from '../../../packages/ui/src/crawlers.ts';
import { releaseCheckedWorker } from '../../../packages/ui/src/release-check.ts';
import { streetResponse } from "../../../packages/ui/src/fanous-street/index.ts";

const requestHandler = createRequestHandler(
  // @ts-expect-error - virtual module
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

const worker = {
  async fetch(request, env, ctx) {
    applyLogLevel(env.LOG_LEVEL);
    // The Fanous lantern street's files (shared module), served from this origin
    if (request.method === "GET") {
      const street = streetResponse(new URL(request.url).pathname);
      if (street) return street;
    }
    // React Router 8: loaders get a RouterContextProvider; env and ctx live under cloudflareContext
    const response = await requestHandler(request, cloudflareLoadContext(env, ctx));
    return protectDocument(response, new URL(getAuthServerUrl(request, env)));
  },
} satisfies ExportedHandler<Env>;

/** Nothing on this host is for search engines: robots.txt Disallow: / and X-Robots-Tag: noindex (packages/ui/src/crawlers.ts) */
// releaseCheckedWorker: outermost, proves to the release which version answered (packages/ui/src/release-check.ts)
export default releaseCheckedWorker(noIndexWorker(worker));

interface Env {
  AUTH_STORAGE: KVNamespace;
  ASSETS: Fetcher;
  AUTH_SERVER_URL?: string;
  /** "warn" on QA/stage: console lines below it are dropped */
  LOG_LEVEL?: string;
}
