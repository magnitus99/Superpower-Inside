import { describe, expect, it, vi } from 'vitest';
import { retryTransientFileOperation } from './session-save-retry';

describe('retryTransientFileOperation', () => {
  it('retries transient busy errors with exponential backoff and succeeds', async () => {
    const delays: number[] = [];
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }))
      .mockRejectedValueOnce(new Error('The process cannot access the file because it is being used by another process.'))
      .mockResolvedValueOnce('ok');
    const result = await retryTransientFileOperation(operation, {
      retries: 3,
      baseDelayMs: 50,
      sleep: (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      },
    });
    expect(result).toBe('ok');
    expect(operation).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([50, 100]);
  });

  it('does not retry permanent errors and propagates after exhausted retries', async () => {
    const permanent = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('syntax error'));
    await expect(retryTransientFileOperation(permanent, { retries: 3, baseDelayMs: 0 })).rejects.toThrow(
      'syntax error',
    );
    expect(permanent).toHaveBeenCalledTimes(1);

    const exhausted = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error('EBUSY: resource busy'));
    await expect(
      retryTransientFileOperation(exhausted, {
        retries: 2,
        baseDelayMs: 0,
        sleep: () => Promise.resolve(),
      }),
    ).rejects.toThrow('EBUSY');
    expect(exhausted).toHaveBeenCalledTimes(3);
  });
});
