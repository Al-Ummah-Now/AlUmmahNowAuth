import { expect, it, vi } from 'vitest';

it('suppresses dependency access logs even at the Auth debug level', async () => {
  vi.resetModules();
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const { applyLogLevel } = await import('../../../packages/ui/src/log-level');
  try {
    applyLogLevel('debug');
    console.log('normal access log');
    expect(log).toHaveBeenCalledTimes(1);

    applyLogLevel('debug', true);
    console.log('suppressed access log');
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    applyLogLevel('debug');
    log.mockRestore();
  }
});
