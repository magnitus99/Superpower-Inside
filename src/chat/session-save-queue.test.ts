import { describe, expect, it, vi } from 'vitest';
import { CoalescingSaveQueue } from './session-save-queue';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('CoalescingSaveQueue', () => {
  it('serializes concurrent triggers and reruns once for changes that arrived mid-save', async () => {
    const first = deferred();
    const save = vi.fn<() => Promise<void>>().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const queue = new CoalescingSaveQueue(save);
    const firstRun = queue.run();
    expect(queue.isActive).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const secondRun = queue.run();
    const thirdRun = queue.run();
    expect(save).toHaveBeenCalledTimes(1);
    first.resolve();
    await Promise.all([firstRun, secondRun, thirdRun]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(queue.isActive).toBe(false);
  });

  it('markPending during an active save coalesces repeated updates into one follow-up run', async () => {
    const first = deferred();
    const save = vi.fn<() => Promise<void>>().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const queue = new CoalescingSaveQueue(save);
    const active = queue.run();
    queue.markPending();
    queue.markPending();
    queue.markPending();
    first.resolve();
    await active;
    expect(save).toHaveBeenCalledTimes(2);

    queue.markPending();
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(2);
  });
});
