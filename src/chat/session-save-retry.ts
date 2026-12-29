import { isTransientFileBusyError } from '../utils/user-facing-error';

export interface TransientRetryOptions {
  retries?: number;
  baseDelayMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timerHost = globalThis.window ?? globalThis;
    timerHost.setTimeout(resolve, milliseconds);
  });
}

/** 파일 사용 중처럼 짧게 다시 시도하면 풀릴 수 있는 오류만 지수 백오프로 재시도합니다. */
export async function retryTransientFileOperation<T>(
  operation: () => Promise<T>,
  options: TransientRetryOptions = {},
): Promise<T> {
  const retries = Math.max(0, Math.trunc(options.retries ?? 3));
  const baseDelay = Math.max(0, options.baseDelayMs ?? 120);
  const sleep = options.sleep ?? defaultSleep;
  let attempt = 0;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientFileBusyError(error) || attempt >= retries) throw error;
      attempt += 1;
      await sleep(baseDelay * 2 ** (attempt - 1));
    }
  }
}
