import { afterEach, expect, it, vi } from 'vitest';
import { logger } from './logger.server';

afterEach(() => vi.restoreAllMocks());

it('records callback parameter names and sanitizes nested diagnostics', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  logger.logLoader('auth.callback', new Request('https://admin.example/auth/callback?code=sample-code&state=sample-state'), {
    headers: { cookie: 'session=sample session' },
    email: 'test.person@example.com',
  });
  logger.info('first\r\nsecond', { details: 'value\u001bline' });
  const output = info.mock.calls.flat().join(' ');
  expect(output).toContain('"queryKeys":"code,state"');
  expect(output).toContain('"email":"***@example.com"');
  expect(output).toContain('first second');
  expect(output).toContain('value line');
  expect(output).not.toMatch(/sample-code|sample-state|sample session|test\.person|[\r\n]/);
  expect(output).not.toContain(String.fromCharCode(27));
});
