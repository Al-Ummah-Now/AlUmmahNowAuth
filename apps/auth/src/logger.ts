/**
 * Logging utility for OpenAuth server (Cloudflare Workers)
 * Provides structured logging with different levels and context
 * Logs to console (viewable via wrangler tail or Cloudflare dashboard)
 * Optionally logs to D1 database for persistent storage
 * 
 * Note: Cloudflare Workers don't have filesystem access. Use console logs
 * which are captured by Cloudflare's logging infrastructure. For persistent
 * logs, enable Logpush in your Cloudflare dashboard, or use D1 storage.
 */

/**
 * Logs never carry personal data or credentials (AlUmmahNowAuth#313):
 * - any email address, in the message or any context value, keeps only its domain ("***@example.com");
 * - values under credential/header keys (Location holds the authorization code,
 *   Set-Cookie the session) are replaced with "[redacted]".
 * This runs on every line, so a later `logger.info(msg, { email })` cannot leak.
 */
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const REDACTED_KEYS = new Set([
  'location',
  'set-cookie',
  'cookie',
  'authorization',
  'headers',
  'password',
  'code',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'client_secret',
  'secret',
  // Wiki E20 §5.1: no date of birth or age band in any log
  'birth_date',
  'birthdate',
  'birth_date_enc',
  'dob',
  'age_band',
  'ageband',
]);

export function maskEmails(text: string): string {
  return text.replace(EMAIL_PATTERN, '***@$1');
}

/** Keep an entire event on one line, including nested data from a request. */
function logText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return maskEmails(text).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ');
}

export function redactLogValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return logText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return '[truncated]';
  if (value instanceof Error) return logText(value.message);
  if (Array.isArray(value)) return value.map((v) => redactLogValue(v, depth + 1));
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[logText(key)] = REDACTED_KEYS.has(key.toLowerCase()) && v !== undefined && v !== null && v !== '' ? '[redacted]' : redactLogValue(v, depth + 1);
  }
  return out;
}

/** "?a=1&b=2" → "a,b": parameter names only (values can be emails, codes or tokens). */
export function queryKeys(search: string): string {
  return logText([...new URLSearchParams(search).keys()].join(','));
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  [key: string]: unknown;
}

class Logger {
  private db: D1Database | null = null;
  private enableD1Logging = false;
  private ctx: ExecutionContext | null = null;
  private logQueue: Array<{ level: LogLevel; message: string; context?: LogContext; timestamp: string }> = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private isFlushingLogs = false;
  private currentRequestId: string | null = null;

  /**
   * Initialize D1 logging (call this from your Worker's fetch handler)
   */
  setDatabase(db: D1Database | null, enabled: boolean = true): void {
    this.db = db;
    this.enableD1Logging = enabled && db !== null;
  }

  /**
   * Set the execution context to allow async operations to complete after response
   */
  setContext(ctx: ExecutionContext): void {
    this.ctx = ctx;
  }

  /**
   * Initialize a new request context
   * Call this at the start of each request to prevent stale context usage
   */
  initialRequest(requestId: string): void {
    // Clear any pending timers from previous requests
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    // Set the current request ID
    this.currentRequestId = requestId;

    this.debug('Request initialized', { requestId });
  }

  /**
   * Finalize the current request and flush any pending logs
   * Call this at the end of each request to ensure logs are written
   */
  async finalizeRequest(): Promise<void> {
    const requestId = this.currentRequestId;

    if (requestId) {
      this.debug('Request finalized', { requestId });
    }

    // Flush any remaining logs
    await this.flushLogsToD1();

    // Clear the timer
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    // Clear request ID
    this.currentRequestId = null;
  }

  private formatMessage(level: LogLevel, message: string, context?: LogContext): string {
    const timestamp = new Date().toISOString();
    const contextStr = context ? ` | ${JSON.stringify(context)}` : '';
    return `[${timestamp}] [AUTH] [${level.toUpperCase()}] ${message}${contextStr}`;
  }

  private async flushLogsToD1(): Promise<void> {
    if (!this.enableD1Logging || !this.db || this.logQueue.length === 0 || this.isFlushingLogs) {
      return;
    }

    this.isFlushingLogs = true;
    const logsToFlush = [...this.logQueue];
    this.logQueue = [];

    try {
      // Use D1 batch API to write all logs in a single transaction
      const statements = logsToFlush.map(log => {
        const contextStr = log.context ? JSON.stringify(log.context) : null;
        return this.db!.prepare(
          'INSERT INTO logs (timestamp, level, service, message, context) VALUES (?, ?, ?, ?, ?)'
        ).bind(log.timestamp, log.level.toUpperCase(), 'AUTH', log.message, contextStr);
      });

      await this.db.batch(statements);
    } catch (error) {
      // Silently fail D1 logging to avoid infinite loops
      console.error('[Logger] Failed to flush logs to D1:', error);
    } finally {
      this.isFlushingLogs = false;
    }
  }

  private queueLogForD1(level: LogLevel, message: string, context?: LogContext): void {
    if (!this.enableD1Logging) return;

    const timestamp = new Date().toISOString();
    this.logQueue.push({ level, message, context, timestamp });

    // Clear existing timer and set a new one to batch writes
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }

    // Flush logs after 100ms of inactivity or if queue is large
    const shouldFlushImmediately = this.logQueue.length >= 10;
    const flushDelay = shouldFlushImmediately ? 0 : 100;

    this.flushTimer = setTimeout(() => {
      if (this.ctx) {
        this.ctx.waitUntil(this.flushLogsToD1());
      } else {
        this.flushLogsToD1();
      }
    }, flushDelay);
  }

  private log(level: LogLevel, rawMessage: string, rawContext?: LogContext): void {
    const message = logText(rawMessage);
    const context = rawContext ? (redactLogValue(rawContext) as LogContext) : undefined;
    const formattedMessage = this.formatMessage(level, message, context);

    // Write to console (captured by Cloudflare Workers logging)
    switch (level) {
      case 'debug':
        console.debug(formattedMessage);
        break;
      case 'info':
        console.info(formattedMessage);
        break;
      case 'warn':
        console.warn(formattedMessage);
        break;
      case 'error':
        console.error(formattedMessage);
        break;
    }

    // Queue log for batched D1 write
    this.queueLogForD1(level, message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.log('debug', message, context);
  }

  info(message: string, context?: LogContext): void {
    this.log('info', message, context);
  }

  warn(message: string, context?: LogContext): void {
    this.log('warn', message, context);
  }

  error(message: string, context?: LogContext): void {
    this.log('error', message, context);
  }

  // Request logging helper
  logRequest(request: Request, additionalContext?: LogContext): void {
    const url = new URL(request.url);
    this.info('Incoming request', {
      method: request.method,
      path: url.pathname,
      queryKeys: queryKeys(url.search),
      ...additionalContext,
    });
  }

  // Response logging helper
  logResponse(request: Request, response: Response, duration?: number): void {
    const url = new URL(request.url);
    this.info('Outgoing response', {
      method: request.method,
      path: url.pathname,
      status: response.status,
      statusText: response.statusText,
      duration: duration ? `${duration}ms` : undefined,
    });
  }
}

export const logger = new Logger();
