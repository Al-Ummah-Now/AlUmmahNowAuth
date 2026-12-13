import type { LoaderFunctionArgs } from "react-router";
import { getCloudflare } from "../lib/cloudflare-context";
import { adminUserOf, type AdminEnv } from "../lib/passkeys.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getCloudflare(context).env as AdminEnv & { AUTH_DB: D1Database };
  const user = await adminUserOf(request, env);
  const row = await env.AUTH_DB.prepare(`SELECT EXISTS (
    SELECT 1 FROM admin_release_notes WHERE published_at > coalesce(
      (SELECT seen_at FROM admin_release_seen WHERE admin_id = ?), ''
    )
  ) AS unread`).bind(user.id).first<{ unread: number }>();
  return Response.json({ unread: row?.unread === 1 }, { headers: { "Cache-Control": "no-store" } });
}
