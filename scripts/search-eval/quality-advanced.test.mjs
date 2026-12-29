import { describe, expect, it } from 'vitest';
import { DOSSIER_LATENCY_BOUNDARY, measureLatency } from './dossier-latency.mjs';
import { liveQualityFixture } from './live-quality-fixture.mjs';
import { evaluateLiveRubric, evaluateLiveRuntime } from './live-quality.mjs';
import { buildVaultGoldTemplate, validateStagedGold } from './vault-gold.mjs';

describe('dossier 지연 정책', () => {
  it('warm-up을 폐기하고 nearest-rank p95와 예산 판정을 낸다', async () => {
    let clock = 0;
    const calls = [];
    const result = await measureLatency({
      warmup: 2,
      samples: 5,
      budgetMs: 10,
      now: () => clock,
      run: async (index, warm) => {
        calls.push([index, warm]);
        clock += warm ? 100 : [1, 2, 3, 4, 20][index];
      },
    });
    expect(calls.filter(([, warm]) => warm)).toHaveLength(2);
    expect(calls.filter(([, warm]) => !warm)).toHaveLength(5);
    expect(result).toMatchObject({
      boundary: DOSSIER_LATENCY_BOUNDARY,
      warmup: 2,
      samples: 5,
      p50Ms: 3,
      p95Ms: 20,
      maxMs: 20,
      budgetMs: 10,
      passed: false,
    });
  });

  it('정책 인자가 잘못되면 측정하지 않는다', async () => {
    await expect(measureLatency({ run: async () => {}, samples: 0 })).rejects.toThrow('invalid-latency-policy');
  });
});

describe('live 3회 승인 rubric', () => {
  const facts = liveQualityFixture.cases.find((item) => item.id === 'live-facts');
  const noAnswer = liveQualityFixture.cases.find((item) => item.id === 'live-no-answer');

  it('근거 누락·금지 주장·검증되지 않은 인용을 분리한다', () => {
    const rubric = evaluateLiveRubric(facts, {
      outcome: 'answered',
      content: 'The protocol uses frost and general knowledge.',
      citations: [{ status: 'verified' }, { status: 'stale' }],
    });
    expect(rubric).toMatchObject({
      contractPassed: false,
      missingEvidence: 2,
      unverifiedCitation: 1,
      forbiddenClaim: 1,
    });
    expect(rubric.conditionNegation).toBeGreaterThanOrEqual(0);
  });

  it('무답은 no-evidence와 무작위 주장 부재에서만 통과한다', () => {
    expect(evaluateLiveRubric(noAnswer, { outcome: 'no-evidence', content: 'Not found.', citations: [] })).toMatchObject({ contractPassed: true, noAnswerFailure: false });
    expect(evaluateLiveRubric(noAnswer, { outcome: 'answered', content: 'LIVEQUARTZ has fifteen units.', citations: [] })).toMatchObject({ contractPassed: false, noAnswerFailure: true, forbiddenClaim: 1 });
  });

  it('같은 입력을 3회 연속 실행해 모델별 승인 대기 보고서를 만든다', async () => {
    let created = 0;
    let answers = 0;
    const runtime = {
      createSyntheticProduct: async () => { created += 1; return { host: {}, close() {} }; },
      clearQueryExpansionCache() {},
      expandVaultSearchQuery: async ({ question }) => ({ question: [question] }),
      runProductAnswerCase: async (_host, caseInput) => {
        answers += 1;
        const testCase = liveQualityFixture.cases.find((item) => item.question === caseInput.question);
        if (testCase.expectNoAnswer) {
          return { result: { outcome: 'no-evidence', content: 'No evidence.', citations: [] } };
        }
        const content = testCase.requiredGroups.flatMap((group) => [group[0]]).join(' ');
        return { result: { outcome: 'answered', content, citations: [{ status: 'verified' }] } };
      },
    };
    const report = await evaluateLiveRuntime(runtime, { streamChat: async () => {} }, { provider: 'synthetic', model: 'synthetic-model' });
    expect(created).toBe(3);
    expect(answers).toBe(3 * liveQualityFixture.cases.length);
    expect(report).toMatchObject({
      layer: 'live-model-approval',
      runs: 3,
      cases: liveQualityFixture.cases.length,
      summary: { passed: true, failed: 0, total: 3 * liveQualityFixture.cases.length },
      approval: { status: 'pending' },
      metadata: { provider: 'synthetic', model: 'synthetic-model' },
    });
  });
});

describe('vault gold 템플릿', () => {
  it('parseUserQuestions 결과를 gitignored 템플릿 사례로 옮긴다', () => {
    const markdown = '## Session 1\n\n### Question\n```text\n질문 하나\n```\n\n### Answer\n```text\n참조 답안 하나\n```\n';
    const template = buildVaultGoldTemplate({ markdown, vault: 'synthetic' });
    expect(template).toMatchObject({ version: 1, vault: 'synthetic', cases: [{ id: 'user-1', question: '질문 하나', terms: [], information: [], incomplete: true }] });
    expect(() => validateStagedGold(template, 'synthetic')).toThrow('gold-invalid');
    expect(() => validateStagedGold({ version: 1, vault: 'synthetic', cases: [{ question: 'q', terms: ['q'], information: [{ id: 'a', kind: 'fact', path: '../bad', text: 'x', line: 1 }] }] }, 'synthetic')).toThrow('gold-invalid');
  });
});
