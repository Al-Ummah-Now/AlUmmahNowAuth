/**
 * Redact credential fields and email addresses in request diagnostics (AlUmmahNowAuth#313):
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
  'authorizeurl',
  'sessiontoken',
  'accesstoken',
  'refreshtoken',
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
export function logText(text: string): string {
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
