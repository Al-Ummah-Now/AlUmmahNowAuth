import { BRAND } from './brand/index.ts';

/** Security headers shared by the account HTML pages, including error documents. */
export function protectDocument(response: Response, connectTo?: URL): Response {
  if (!/^text\/html\b/i.test(response.headers.get('Content-Type') ?? '')) return response;
  if (response.headers.has('Content-Security-Policy')) return response;

  const connectSource = connectTo && ['https:', 'http:'].includes(connectTo.protocol) ? ` ${connectTo.origin}` : '';
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    // The pages use inline scripts for their UI and React Router hydration.
    "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
    "img-src 'self' data: https:",
    `font-src 'self' https://fonts.gstatic.com${BRAND.hosts.fontCdn ? ` ${BRAND.hosts.fontCdn}` : ''}`,
    `connect-src 'self' https://cloudflareinsights.com${connectSource}`,
  ].join('; '));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
