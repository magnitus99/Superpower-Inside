import { describe, expect, it } from 'vitest';
import { formatRagEtaDuration } from './indexing-progress';

describe('색인 남은 시간 표기', () => {
  it('1분 미만은 초로 반올림한다', () => {
    expect(formatRagEtaDuration(0)).toBe('0s');
    expect(formatRagEtaDuration(59_400)).toBe('1m');
  });

  it('분과 시간 단위를 함께 표기한다', () => {
    expect(formatRagEtaDuration(60_000)).toBe('1m');
    expect(formatRagEtaDuration(95_000)).toBe('1m 35s');
    expect(formatRagEtaDuration(3_600_000)).toBe('1h');
    expect(formatRagEtaDuration(5_400_000)).toBe('1h 30m');
  });
});
