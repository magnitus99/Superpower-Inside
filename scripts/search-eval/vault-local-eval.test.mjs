import { describe, expect, it } from 'vitest';
import { parseUserQuestions } from './user-questions.mjs';
import { aggregateDecision, ndcgAt10 } from './vault-local-runtime.mjs';

describe('로컬 볼트 평가 하네스', () => {
  it('사용자 질문·참조 답안 Markdown에서 세션을 순서대로 추출하고 잘못된 세션을 오류로 남긴다', () => {
    const markdown = [
      '## Session 1',
      '### Question',
      '```text',
      '첫 질문',
      '```',
      '### Answer',
      '```text',
      '첫 답안',
      '```',
      '## Session 2',
      '### Question',
      '누락된 답안',
      '## Session 3',
      '### Question',
      '```text',
      '셋째 질문',
      '```',
      '### Answer',
      '```text',
      '셋째 답안',
      '```',
    ].join('\n');
    expect(parseUserQuestions(markdown)).toEqual({
      questions: [
        { id: 'user-1', text: '첫 질문', answer: '첫 답안' },
        { id: 'user-3', text: '셋째 질문', answer: '셋째 답안' },
      ],
      errors: [{ session: '2', reason: 'invalid-session' }],
    });
    expect(parseUserQuestions('# 질문 없음')).toEqual({
      questions: [],
      errors: [{ session: null, reason: 'no-questions' }],
    });
  });

  it('상위 10개 순위의 등급 기반 nDCG를 계산한다', () => {
    const gold = new Map([
      ['a', 3],
      ['b', 2],
      ['c', 1],
    ]);
    const expected =
      (2 / Math.log2(2) + 0 / Math.log2(3) + 3 / Math.log2(4)) /
      (3 / Math.log2(2) + 2 / Math.log2(3) + 1 / Math.log2(4));
    expect(ndcgAt10(['b', 'x', 'a'], gold)).toBeCloseTo(expected, 12);
    expect(ndcgAt10([], gold)).toBe(0);
    expect(ndcgAt10(['a', 'b', 'c'], new Map())).toBe(0);
  });

  it('세트별 게이트 통과율·평균 측정·미측정 지표와 실패 항목을 집계한다', () => {
    const evaluations = [
      {
        id: 'one',
        set: 'alpha',
        gate: { ok: true, checks: [] },
        measurements: { score: 1, retrievalMs: 10, missing: null },
      },
      {
        id: 'two',
        set: 'alpha',
        gate: { ok: false, checks: [{ name: 'threshold', pass: false }] },
        measurements: { score: 0.5, retrievalMs: 20, missing: null },
      },
      {
        id: 'three',
        set: 'beta',
        gate: { ok: true, checks: [] },
        measurements: { score: null, retrievalMs: 30, missing: null },
      },
    ];
    const decision = aggregateDecision(
      evaluations,
      {
        score: (row) => row.measurements?.score ?? null,
        retrievalMs: (row) => row.measurements?.retrievalMs ?? null,
        missing: (row) => row.measurements?.missing ?? null,
      },
      ['upper-bound-unmeasured'],
    );
    expect(decision.total).toBe(3);
    expect(decision.gatePassed).toBe(2);
    expect(decision.gateFailed).toBe(1);
    expect(decision.gateRate).toBeCloseTo(2 / 3);
    expect(decision.bySet.alpha.measurements).toMatchObject({ score: 0.75, retrievalMs: 15 });
    expect(decision.bySet.alpha.unmeasured).toEqual(['missing']);
    expect(decision.bySet.beta.unmeasured).toEqual(['score', 'missing']);
    expect(decision.gate.failures).toEqual([{ id: 'two', model: null, repeat: 0, checks: ['threshold'] }]);
    expect(decision.unmeasured).toEqual(['upper-bound-unmeasured']);
    expect(decision.latency.retrievalMs).toEqual({ count: 3, p50: 20, p95: 30 });
  });
});
