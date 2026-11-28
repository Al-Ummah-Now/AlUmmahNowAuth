import { describe, expect, it } from 'vitest';
import { readOAuthCallback } from '../../../packages/ui/src/oauth-callback';
import { protectDocument } from '../../../packages/ui/src/document-security';

describe('account document headers', () => {
  it('adds CSP to HTML errors and limits connections to the configured Auth origin', async () => {
    const response = protectDocument(new Response('<p>Error</p>', {
      status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'session=; Max-Age=0' },
    }), new URL('https://auth.example/issuer'));
    const csp = response.headers.get('Content-Security-Policy');
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self' https://cloudflareinsights.com https://auth.example");
    expect(response.headers.get('Set-Cookie')).toBe('session=; Max-Age=0');
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('<p>Error</p>');
  });

  it('preserves the preview sandbox and skips API responses', () => {
    const preview = new Response('', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "sandbox; default-src 'none'" } });
    expect(protectDocument(preview)).toBe(preview);
    const api = Response.json({ ok: true });
    expect(protectDocument(api)).toBe(api);
  });
});

it('bounds and deduplicates callback values before state matching and exchange', () => {
  const params = new URLSearchParams('state=flow-a&code=test-code');
  expect(readOAuthCallback(params)).toEqual({ state: 'flow-a', code: 'test-code', error: null });
  params.append('state', 'flow-b');
  params.set('code', 'x'.repeat(513));
  params.set('error', 'first\nsecond');
  expect(readOAuthCallback(params)).toEqual({ state: null, code: null, error: 'invalid_request' });
});
