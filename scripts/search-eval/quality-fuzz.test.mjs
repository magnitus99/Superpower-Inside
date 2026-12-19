import { describe, expect, it } from 'vitest';
import { generateFuzzFixture, runFuzzQuality } from './quality-fuzz.mjs';
import { attemptLedger, loadProductRuntime } from './quality-loop.mjs';

describe('전수검색 property/fuzz', () => {
  it('같은 시드는 같은 문서·needle을 만들고 다른 시드는 다르게 만든다', () => {
    const first = generateFuzzFixture({ seed: 11, cases: 4, documents: 6 });
    const second = generateFuzzFixture({ seed: 11, cases: 4, documents: 6 });
    const other = generateFuzzFixture({ seed: 12, cases: 4, documents: 6 });
    expect(first).toEqual(second);
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(first));
    expect(first.cases.every((item) => item.needles.length > 0)).toBe(true);
    expect(first.cases.every((item) => item.hardExcludedPaths.length > 0)).toBe(true);
  });

  it('생성 사례가 실제 제품 lexical inventory와 독립 oracle을 문서·라인·발생 단위로 통과한다', async () => {
    const ledger = attemptLedger();
    const { runtime, restore } = await loadProductRuntime(ledger);
    try {
      const result = await runFuzzQuality(runtime, ledger, { seed: 20261219, cases: 2, documents: 6 });
      expect(result).toMatchObject({ passed: true, failures: 0, discoveryMissing: 0 });
      expect(result.checks).toBeGreaterThanOrEqual(4);
      expect(result.oracleOccurrences).toBeGreaterThanOrEqual(result.oraclePassages);
      expect(result.oraclePassages).toBeGreaterThanOrEqual(result.oracleDocuments);
    } finally { restore(); }
  });
});
