/**
 * Al Ummah Now - Audit Event Consumer
 *
 * Cloudflare Queue consumer that processes audit events and writes them to D1.
 * This worker runs separately from the main auth server for better scalability.
 *
 * Architecture:
 * - Auth server publishes audit events to queue (non-blocking)
 * - This consumer reads from queue in batches
 * - Writes to D1 in batch transactions for performance
 * - Automatic retries with exponential backoff
 * - Dead letter queue for failed messages
 *
 * @packageDocumentation
 */

import type { AuditEventMessage } from "@al-ummah-now/openauth/services/audit";
import type { ExportedHandler, MessageBatch as CloudflareMessageBatch, Message, D1Database } from "@cloudflare/workers-types";
import { applyLogLevel } from "../../../packages/ui/src/log-level";
// Only the tenancy files without node:async_hooks: this Worker has no nodejs_compat
import { tenantEnv } from "../../../packages/tenancy/src/bindings.ts";
import { splitBatch } from "../../../packages/tenancy/src/queue.ts";
import { DEFAULT_TENANT_ID, findTenant } from "../../../packages/tenancy/src/registry.ts";

/**
 * Application audit event published by apps/auth's QueueSink
 * (see apps/auth/src/audit-emitter.ts AppAuditQueueMessage).
 */
export interface AppAuditQueueMessage {
  version: 1;
  type: "app_audit_event";
  event: {
    id?: string;
    timestamp: string;
    eventType: string;
    severity: string;
    userId: string | null;
    ipAddress: string | null;
    userAgent: string | null;
    requestId: string | null;
    metadata?: Record<string, unknown>;
    success: boolean;
    errorMessage?: string | null;
  };
  enqueued_at: number;
}

type QueueMessageBody = AuditEventMessage | AppAuditQueueMessage;

export function isAppAuditMessage(body: unknown): body is AppAuditQueueMessage {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { type?: unknown }).type === "app_audit_event" &&
    typeof (body as { event?: unknown }).event === "object"
  );
}

/**
 * Convert an OpenAuth token-usage event to a row of the live token_usage table
 * (apps/auth/migrations/0002_jwt_tokens.sql):
 *   id, tenant_id, client_id NOT NULL, user_id, token_type NOT NULL,
 *   ip_address, user_agent, created_at (epoch ms)
 * The lifecycle event (generated/refreshed/revoked/reused) is stored in token_type.
 */
export function toTokenUsageRow(event: AuditEventMessage["event"], tenant: string = DEFAULT_TENANT_ID) {
  const subject = event.subject ?? "";
  const userId = subject.includes(":") ? subject.slice(subject.indexOf(":") + 1) : subject || null;
  const tenantId =
    typeof event.metadata?.tenant_id === "string" && event.metadata.tenant_id ? event.metadata.tenant_id : tenant;
  // Accept both seconds and milliseconds
  const ts = typeof event.timestamp === "number" && event.timestamp > 0 ? event.timestamp : Date.now();
  const createdAt = ts < 1e12 ? ts * 1000 : ts;
  return {
    tenant_id: tenantId,
    client_id: event.client_id || "unknown",
    user_id: userId,
    token_type: event.event_type,
    ip_address: event.ip_address ?? null,
    user_agent: event.user_agent ?? null,
    created_at: createdAt,
  };
}

/** Max delivery attempts before a message is acknowledged and dropped (logged) */
const MAX_APP_EVENT_ATTEMPTS = 3;

async function writeWithRetry<T>(
  messages: readonly Message<T>[],
  label: string,
  write: () => Promise<unknown>
): Promise<void> {
  if (messages.length === 0) return;
  try {
    await write();
    messages.forEach((m) => m.ack());
  } catch (error) {
    console.error(`AuditConsumer: failed to write ${label}:`, error);
    for (const m of messages) {
      if (m.attempts < MAX_APP_EVENT_ATTEMPTS) {
        m.retry({ delaySeconds: Math.pow(2, m.attempts) * 5 });
      } else {
        console.error(JSON.stringify({ type: "audit_events_backup", kind: label, body: m.body }));
        m.ack();
      }
    }
  }
}

/**
 * Write application audit events to the audit_events table (same columns as
 * apps/auth D1Sink). Retries the messages on failure; after the last attempt
 * the events are logged so they remain recoverable from Workers logs.
 *
 * Bounded samples use a stable row ID across Workers and retries. Older messages
 * without an ID still deduplicate on event contents during redelivery or DLQ replay.
 */
export async function handleAppAuditMessages(
  messages: readonly Message<AppAuditQueueMessage>[],
  db: D1Database,
  tenant: string = DEFAULT_TENANT_ID
): Promise<void> {
  await writeWithRetry(messages, "app audit events", () => {
    const stmt = db.prepare(
      `INSERT INTO audit_events (
        timestamp, event_type, severity, user_id, ip_address,
        user_agent, request_id, metadata, success, error_message, id, tenant_id
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?11, lower(hex(randomblob(16)))), ?18
      WHERE ?11 IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM audit_events
        WHERE timestamp = ?12 AND event_type = ?13 AND user_id IS ?14
          AND ip_address IS ?15 AND request_id IS ?16 AND metadata IS ?17
      )
      ON CONFLICT(id) DO NOTHING`
    );
    return db.batch(
      messages.map(({ body: { event } }) => {
        const metadata = JSON.stringify(event.metadata ?? {});
        return stmt.bind(
          event.timestamp,
          event.eventType,
          event.severity,
          event.userId ?? null,
          event.ipAddress ?? null,
          event.userAgent ?? null,
          event.requestId ?? null,
          metadata,
          event.success ? 1 : 0,
          event.errorMessage ?? null,
          event.id ?? null,
          event.timestamp,
          event.eventType,
          event.userId ?? null,
          event.ipAddress ?? null,
          event.requestId ?? null,
          metadata,
          tenant
        );
      })
    );
  });
}

/**
 * Write OpenAuth token-usage events to the live token_usage table.
 */
export async function handleTokenUsageMessages(
  messages: readonly Message<AuditEventMessage>[],
  db: D1Database,
  tenant: string = DEFAULT_TENANT_ID
): Promise<void> {
  await writeWithRetry(messages, "token usage events", () => {
    const stmt = db.prepare(
      `INSERT INTO token_usage (
        tenant_id, client_id, user_id, token_type, ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    return db.batch(
      messages.map(({ body }) => {
        const r = toTokenUsageRow(body.event, tenant);
        return stmt.bind(r.tenant_id, r.client_id, r.user_id, r.token_type, r.ip_address, r.user_agent, r.created_at);
      })
    );
  });
}

/** The tenant's own audit database, or null when it has none here. */
function auditDb(env: Env, tenantId: string): D1Database | null {
  const tenant = findTenant(tenantId);
  try {
    return tenant && ((tenantEnv(env, tenant).AUDIT_DB as unknown as D1Database) ?? null);
  } catch {
    return null;
  }
}

export default {
  async queue(
    batch: CloudflareMessageBatch<QueueMessageBody>,
    env: Env
  ): Promise<void> {
    // "warn" on QA/stage: console lines below it are dropped (wrangler vars)
    applyLogLevel((env as { LOG_LEVEL?: string }).LOG_LEVEL);
    const startTime = Date.now();
    const messageCount = batch.messages.length;

    console.info(
      `AuditConsumer: Processing batch of ${messageCount} audit events`
    );

    try {
      // The queue is shared: each tenant's events go to its own database
      for (const part of splitBatch(batch as never) as unknown as { tenant: string; batch: CloudflareMessageBatch<QueueMessageBody> }[]) {
        const db = auditDb(env, part.tenant);
        if (!db) {
          console.error("AuditConsumer: events of a tenant this Worker does not serve", part.tenant);
          part.batch.messages.forEach((m) => m.retry({ delaySeconds: 300 }));
          continue;
        }
        // Split application audit events (-> audit_events) from OpenAuth token usage events
        const appMessages = part.batch.messages.filter((m) => isAppAuditMessage(m.body)) as Message<AppAuditQueueMessage>[];
        const tokenMessages = part.batch.messages.filter((m) => !isAppAuditMessage(m.body)) as Message<AuditEventMessage>[];
        await handleAppAuditMessages(appMessages, db, part.tenant);
        await handleTokenUsageMessages(tokenMessages, db, part.tenant);
      }

      const duration = Date.now() - startTime;
      console.info(
        `AuditConsumer: Successfully processed ${messageCount} events in ${duration}ms`
      );
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(
        `AuditConsumer: Failed to process batch after ${duration}ms:`,
        error
      );
      // Per-message retry/ack is handled by the write helpers; this is just for logging
    }
  },

  /**
   * HTTP endpoint for health checks and metrics
   */
  async fetch(request: Request, _env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Health check endpoint
    if (url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          status: "healthy",
          service: "audit-consumer",
          timestamp: Date.now(),
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    // Metrics endpoint (basic)
    if (url.pathname === "/metrics") {
      // In production, you'd track metrics via Cloudflare Analytics or a metrics service
      return new Response(
        JSON.stringify({
          service: "audit-consumer",
          message: "Metrics available via Cloudflare Analytics",
          timestamp: Date.now(),
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    return new Response("Audit Consumer - Queue Worker", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  },
} satisfies ExportedHandler<Env, QueueMessageBody>;
