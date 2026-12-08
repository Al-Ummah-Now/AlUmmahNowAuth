import { describe, it, expect, beforeEach } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../index';
import { ALUMMAHNOW_BRAND } from '../../../../packages/ui/src/brand/default/brand.ts';
import { deepHealth } from '../health';
import { resetResendKeyCache, RESEND_KEY_PROBE_URL } from '../email/resend-key';
import { mockResend } from './helpers/mock-resend';

/** Resend's answer to the key check (GET /domains): a full-access key by default. */
const resendAnswers = (status = 200, body: object = { data: [] }) => {
  const calls: { url: string; auth: string | null }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), auth: new Headers(init?.headers).get('Authorization') });
    return Response.json(body, { status });
  }) as typeof fetch;
  return { impl, calls };
};
const fullAccess = () => resendAnswers().impl;

beforeEach(() => resetResendKeyCache());

const baseEnv = () => env as unknown as Env & Record<string, unknown>;

/** Env shaped like a correct deployment: every Secrets Store binding resolves. */
function deployedEnv(overrides: Record<string, unknown> = {}): Env {
  const secret = (value: string) => ({ get: async () => value });
  return {
    ...baseEnv(),
    ENVIRONMENT: 'production',
    OPENAUTH_ISSUER: 'https://auth.alummahnow.net',
    CLIENT_SECRET_SALT: secret('salt'),
    KEY_ENCRYPTION_MASTER_KEY: secret('key'),
    PROFILE_DATA_KEY: secret(btoa('k'.repeat(32))),
    RESEND_API_KEY: secret('re_test'),
    SESSION_SECRET: 'ab'.repeat(32),
    ERRORS_INGEST_URL: 'https://admin.api.alummahnow.net/internal/errors',
    INTERNAL_API_KEY: secret('internal'),
    CF_VERSION_METADATA: { id: 'version-under-test', tag: '', timestamp: '' },
    ...overrides,
  } as unknown as Env;
}

describe('deepHealth', () => {
  it('is ok when every binding resolves', async () => {
    const report = await deepHealth(deployedEnv(), undefined, fullAccess());
    expect(report).toEqual({
      status: 'ok',
      environment: 'production',
      issuer: 'https://auth.alummahnow.net',
      version: expect.any(String),
      checks: {
        config: true,
        d1: true,
        kv: true,
        queue: true,
        ratelimit: true,
        errorReporting: true,
        'email:resend': true,
        'secret:CLIENT_SECRET_SALT': true,
        'secret:KEY_ENCRYPTION_MASTER_KEY': true,
        'secret:PROFILE_DATA_KEY': true,
        'secret:RESEND_API_KEY': true,
        'secret:SESSION_SECRET': true,
      },
    });
  });

  it('is degraded when errors cannot reach the admin Errors page (#341)', async () => {
    for (const overrides of [{ INTERNAL_API_KEY: undefined }, { INTERNAL_API_KEY: { get: async () => '' } }, { ERRORS_INGEST_URL: undefined }]) {
      const report = await deepHealth(deployedEnv(overrides), undefined, fullAccess());
      expect(report.status).toBe('degraded');
      expect(report.checks.errorReporting).toBe(false);
    }
  });

  it('skips errorReporting when the brand disables errorsIngest', async () => {
    const whiteLabel = { ...ALUMMAHNOW_BRAND, services: { ...ALUMMAHNOW_BRAND.services, errorsIngest: false } };
    const report = await deepHealth(deployedEnv({ ERRORS_INGEST_URL: undefined, INTERNAL_API_KEY: undefined }), whiteLabel, fullAccess());
    expect(report.status).toBe('ok');
    expect(report.checks.errorReporting).toBe(true);
  });

  it('is degraded when a password rate-limit binding is missing (AU-2)', async () => {
    const report = await deepHealth(deployedEnv({ PASSWORD_EMAIL_LIMITER: undefined }), undefined, fullAccess());
    expect(report.status).toBe('degraded');
    expect(report.checks.ratelimit).toBe(false);
  });

  it('is degraded when SESSION_SECRET is missing (SSO cookie would use the zero key)', async () => {
    const report = await deepHealth(deployedEnv({ SESSION_SECRET: undefined }), undefined, fullAccess());
    expect(report.status).toBe('degraded');
    expect(report.checks['secret:SESSION_SECRET']).toBe(false);
  });

  it('is degraded when RESEND_API_KEY is not bound (incident 2026-11-07)', async () => {
    const report = await deepHealth(deployedEnv({ RESEND_API_KEY: undefined }), undefined, fullAccess());
    expect(report.status).toBe('degraded');
    expect(report.checks['secret:RESEND_API_KEY']).toBe(false);
  });

  it('is degraded when a Secrets Store binding throws', async () => {
    const report = await deepHealth(
      deployedEnv({ KEY_ENCRYPTION_MASTER_KEY: { get: async () => { throw new Error('denied'); } } }),
      undefined,
      fullAccess()
    );
    expect(report.checks['secret:KEY_ENCRYPTION_MASTER_KEY']).toBe(false);
  });

  it('is degraded when PROFILE_DATA_KEY is missing or is not base64 of 32 bytes, without saying what it is', async () => {
    const secret = (value: string) => ({ get: async () => value });
    for (const bad of [undefined, secret(''), secret('not base64!'), secret(btoa('k'.repeat(31))), secret(btoa('k'.repeat(33)))]) {
      const report = await deepHealth(deployedEnv({ PROFILE_DATA_KEY: bad }), undefined, fullAccess());
      expect(report.status).toBe('degraded');
      expect(report.checks['secret:PROFILE_DATA_KEY']).toBe(false);
      expect(JSON.stringify(report)).not.toMatch(/kkk|a2tr/);
    }
  });

  it('flags a localhost issuer outside development', async () => {
    const report = await deepHealth(deployedEnv({ OPENAUTH_ISSUER: 'http://localhost:3301' }), undefined, fullAccess());
    expect(report.checks.config).toBe(false);
  });

  describe('email:resend: Resend accepts RESEND_API_KEY (#226)', () => {
    it('a full-access key is healthy, asked with the key only in the Authorization header', async () => {
      const resend = resendAnswers(200, { data: [{ name: 'example.com' }] });
      const report = await deepHealth(deployedEnv(), undefined, resend.impl);
      expect(report.status).toBe('ok');
      expect(report.checks['email:resend']).toBe(true);
      expect(resend.calls).toEqual([{ url: RESEND_KEY_PROBE_URL, auth: 'Bearer re_test' }]);
    });

    it('a send-only key is healthy (Resend answers restricted_api_key)', async () => {
      const resend = resendAnswers(401, { statusCode: 401, name: 'restricted_api_key', message: 'This API key is restricted to only send emails' });
      const report = await deepHealth(deployedEnv(), undefined, resend.impl);
      expect(report.status).toBe('ok');
      expect(report.checks['email:resend']).toBe(true);
    });

    it('an inactive key (403 restricted_api_key, "API key is not active") is degraded, not taken for a send-only key', async () => {
      const resend = resendAnswers(403, { statusCode: 403, name: 'restricted_api_key', message: 'API key is not active' });
      const report = await deepHealth(deployedEnv(), undefined, resend.impl);
      expect(report.status).toBe('degraded');
      expect(report.checks['email:resend']).toBe(false);
    });

    it('a suspended key is degraded', async () => {
      const resend = resendAnswers(403, { statusCode: 403, name: 'suspended_api_key', message: 'This API key is suspended' });
      expect((await deepHealth(deployedEnv(), undefined, resend.impl)).checks['email:resend']).toBe(false);
    });

    it('a revoked or invalid key is degraded, whatever status Resend uses for it', async () => {
      for (const status of [400, 401, 403]) {
        resetResendKeyCache();
        const resend = resendAnswers(status, { statusCode: status, name: 'validation_error', message: 'API key is invalid' });
        const report = await deepHealth(deployedEnv(), undefined, resend.impl);
        expect(report.status, String(status)).toBe('degraded');
        expect(report.checks['email:resend']).toBe(false);
        expect(report.checks['secret:RESEND_API_KEY']).toBe(true);
      }
    });

    it('a Resend outage, rate limit or network failure is degraded (nothing proven) and is asked again next time', async () => {
      for (const status of [429, 500, 503]) {
        resetResendKeyCache();
        const report = await deepHealth(deployedEnv(), undefined, resendAnswers(status, { name: 'internal_server_error' }).impl);
        expect(report.checks['email:resend'], String(status)).toBe(false);
      }
      const offline = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
      expect((await deepHealth(deployedEnv(), undefined, offline)).checks['email:resend']).toBe(false);
      // Not cached: Resend back up means healthy at once
      expect((await deepHealth(deployedEnv(), undefined, fullAccess())).checks['email:resend']).toBe(true);
    });

    it('a Resend that never answers is degraded within the check timeout', async () => {
      const hang = ((_: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')));
      })) as unknown as typeof fetch;
      const started = Date.now();
      const report = await deepHealth(deployedEnv(), undefined, hang);
      expect(report.checks['email:resend']).toBe(false);
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('an unbound key is degraded without asking Resend', async () => {
      const resend = resendAnswers();
      const report = await deepHealth(deployedEnv({ RESEND_API_KEY: undefined }), undefined, resend.impl);
      expect(report.checks['email:resend']).toBe(false);
      expect(resend.calls).toHaveLength(0);
    });

    it('local development is not asked (placeholder keys)', async () => {
      const resend = resendAnswers(401, { name: 'validation_error' });
      const report = await deepHealth(deployedEnv({ ENVIRONMENT: 'development', OPENAUTH_ISSUER: 'http://localhost:3301' }), undefined, resend.impl);
      expect(report.checks['email:resend']).toBe(true);
      expect(resend.calls).toHaveLength(0);
    });

    it('asks Resend once per isolate while the verdict is fresh, and again for a rotated key', async () => {
      const resend = resendAnswers();
      await deepHealth(deployedEnv(), undefined, resend.impl);
      await deepHealth(deployedEnv(), undefined, resend.impl);
      expect(resend.calls).toHaveLength(1);
      await deepHealth(deployedEnv({ RESEND_API_KEY: { get: async () => 're_rotated' } }), undefined, resend.impl);
      expect(resend.calls).toHaveLength(2);
    });

    it('never puts the key in the report', async () => {
      const report = await deepHealth(deployedEnv(), undefined, resendAnswers(401, { name: 'validation_error', message: 'API key is invalid' }).impl);
      expect(JSON.stringify(report)).not.toContain('re_test');
    });
  });

  it('never includes secret values in the report', async () => {
    const report = await deepHealth(deployedEnv(), undefined, fullAccess());
    expect(JSON.stringify(report)).not.toMatch(/salt|re_test|"key"/);
  });
});

describe('GET /health?deep=1', () => {
  it('returns 503 with the failed checks when a secret is missing', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request('https://auth.test/health?deep=1'),
      deployedEnv({ RESEND_API_KEY: undefined }),
      ctx
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { status: string; checks: Record<string, boolean> };
    expect(body.status).toBe('degraded');
    expect(body.checks['secret:RESEND_API_KEY']).toBe(false);
  });

  it('returns 503 when Resend rejects the key (pre-promote smoke fails, #226)', async () => {
    const resend = mockResend(() => Response.json({ statusCode: 400, name: 'validation_error', message: 'API key is invalid' }, { status: 400 }));
    resend.install();
    try {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request('https://auth.test/health?deep=1'), deployedEnv(), ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { status: string; checks: Record<string, boolean> };
      expect(body.checks['email:resend']).toBe(false);
      expect(resend.sends).toEqual([RESEND_KEY_PROBE_URL]);
    } finally {
      resend.restore();
    }
  });

  it('plain /health stays dependency-free', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request('https://auth.test/health'), deployedEnv({ AUTH_DB: undefined }), ctx);
    await waitOnExecutionContext(ctx);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});
