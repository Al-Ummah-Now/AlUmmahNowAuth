import { describe, it, expect } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../index';
import { ALUMMAHNOW_BRAND } from '../../../../packages/ui/src/brand/default/brand.ts';
import { deepHealth } from '../health';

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
    const report = await deepHealth(deployedEnv());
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
      const report = await deepHealth(deployedEnv(overrides));
      expect(report.status).toBe('degraded');
      expect(report.checks.errorReporting).toBe(false);
    }
  });

  it('skips errorReporting when the brand disables errorsIngest', async () => {
    const whiteLabel = { ...ALUMMAHNOW_BRAND, services: { ...ALUMMAHNOW_BRAND.services, errorsIngest: false } };
    const report = await deepHealth(deployedEnv({ ERRORS_INGEST_URL: undefined, INTERNAL_API_KEY: undefined }), whiteLabel);
    expect(report.status).toBe('ok');
    expect(report.checks.errorReporting).toBe(true);
  });

  it('is degraded when a password rate-limit binding is missing (AU-2)', async () => {
    const report = await deepHealth(deployedEnv({ PASSWORD_EMAIL_LIMITER: undefined }));
    expect(report.status).toBe('degraded');
    expect(report.checks.ratelimit).toBe(false);
  });

  it('is degraded when SESSION_SECRET is missing (SSO cookie would use the zero key)', async () => {
    const report = await deepHealth(deployedEnv({ SESSION_SECRET: undefined }));
    expect(report.status).toBe('degraded');
    expect(report.checks['secret:SESSION_SECRET']).toBe(false);
  });

  it('is degraded when RESEND_API_KEY is not bound (incident 2026-11-07)', async () => {
    const report = await deepHealth(deployedEnv({ RESEND_API_KEY: undefined }));
    expect(report.status).toBe('degraded');
    expect(report.checks['secret:RESEND_API_KEY']).toBe(false);
  });

  it('is degraded when a Secrets Store binding throws', async () => {
    const report = await deepHealth(
      deployedEnv({ KEY_ENCRYPTION_MASTER_KEY: { get: async () => { throw new Error('denied'); } } })
    );
    expect(report.checks['secret:KEY_ENCRYPTION_MASTER_KEY']).toBe(false);
  });

  it('is degraded when PROFILE_DATA_KEY is missing or is not base64 of 32 bytes, without saying what it is', async () => {
    const secret = (value: string) => ({ get: async () => value });
    for (const bad of [undefined, secret(''), secret('not base64!'), secret(btoa('k'.repeat(31))), secret(btoa('k'.repeat(33)))]) {
      const report = await deepHealth(deployedEnv({ PROFILE_DATA_KEY: bad }));
      expect(report.status).toBe('degraded');
      expect(report.checks['secret:PROFILE_DATA_KEY']).toBe(false);
      expect(JSON.stringify(report)).not.toMatch(/kkk|a2tr/);
    }
  });

  it('flags a localhost issuer outside development', async () => {
    const report = await deepHealth(deployedEnv({ OPENAUTH_ISSUER: 'http://localhost:3301' }));
    expect(report.checks.config).toBe(false);
  });

  it('never includes secret values in the report', async () => {
    const report = await deepHealth(deployedEnv());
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

  it('plain /health stays dependency-free', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request('https://auth.test/health'), deployedEnv({ AUTH_DB: undefined }), ctx);
    await waitOnExecutionContext(ctx);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});
