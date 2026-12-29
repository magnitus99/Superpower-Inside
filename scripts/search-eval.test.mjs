import { describe, expect, it } from 'vitest';
import { createSyntheticCorpus, SEARCH_EVAL_CATEGORIES } from './search-eval/corpus.mjs';
import {
  aggregateRows,
  benchmarkGate,
  evaluateQuery,
  latencySummary,
  quantile,
  summarizeSearchEvaluation,
} from './search-eval/metrics.mjs';

describe('합성 검색 평가 코퍼스', () => {
  it('같은 시드·분할은 완전히 같고, 다른 시드는 다른 문서를 만든다', () => {
    const first = createSyntheticCorpus({ scale: 'ci', split: 'dev' });
    const second = createSyntheticCorpus({ scale: 'ci', split: 'dev' });
    const otherSeed = createSyntheticCorpus({ scale: 'ci', split: 'dev', seed: 7 });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(otherSeed)).not.toBe(JSON.stringify(first));
    // 문서 수는 스케일 계약이고, 청크·본문량은 생성기 집계에 남는다.
    expect(first.stats.documentCount).toBe(240);
    expect(first.stats.passageCount).toBeGreaterThan(200);
    expect(first.stats.bodyBytes).toBeGreaterThan(10_000);
  });

  it('dev와 held-out은 문서 경로·질의가 겹치지 않는다', () => {
    const dev = createSyntheticCorpus({ scale: 'ci', split: 'dev' });
    const heldout = createSyntheticCorpus({ scale: 'ci', split: 'heldout' });
    const devPaths = new Set(dev.documents.map((document) => document.path));
    expect(heldout.documents.every((document) => !devPaths.has(document.path))).toBe(true);
    const devQueries = new Set(dev.queries.map((query) => query.text));
    expect(heldout.queries.every((query) => !devQueries.has(query.text))).toBe(true);
  });

  it('모든 범주에 질의가 있고 골드(구절 line range)가 문서 안에 있다', () => {
    const corpus = createSyntheticCorpus({ scale: 'ci', split: 'heldout' });
    for (const category of SEARCH_EVAL_CATEGORIES)
      expect(corpus.stats.categoryCounts[category]).toBeGreaterThan(0);
    const byPath = new Map(corpus.documents.map((document) => [document.path, document]));
    for (const query of corpus.queries) {
      for (const path of query.goldPaths) expect(byPath.has(path)).toBe(true);
      for (const passage of query.goldPassages) {
        const document = byPath.get(passage.path);
        expect(passage.startLine).toBeGreaterThanOrEqual(1);
        expect(passage.endLine).toBeGreaterThanOrEqual(passage.startLine);
        expect(passage.endLine).toBeLessThanOrEqual(document.text.split('\n').length);
      }
    }
  });

  it('문서/구절/상충쌍 3단 골드와 no-answer 계약을 지킨다', () => {
    const corpus = createSyntheticCorpus({ scale: 'ci', split: 'dev' });
    const byPath = new Map(corpus.documents.map((document) => [document.path, document]));
    const conflicts = corpus.queries.filter((query) => query.category === 'conflict-pair');
    for (const query of conflicts) {
      expect(query.conflictPair).toBe(true);
      expect(new Set(query.goldPaths).size).toBe(2);
      const values = query.goldPaths.map((path) => byPath.get(path).text);
      expect(values[0]).not.toBe(values[1]);
    }
    const duplicates = corpus.queries.filter((query) => query.category === 'duplicates');
    for (const query of duplicates) expect(new Set(query.goldPaths).size).toBe(2);
    const multiHop = corpus.queries.filter((query) => query.category === 'multi-hop');
    for (const query of multiHop) expect(new Set(query.goldPaths).size).toBe(2);
    const noAnswer = corpus.queries.filter((query) => query.category === 'no-answer');
    expect(noAnswer.length).toBeGreaterThan(0);
    for (const query of noAnswer) {
      expect(query.expectNoAnswer).toBe(true);
      expect(query.goldPaths).toEqual([]);
      // 정답 없는 질의 토큰은 코퍼스 본문 어디에도 없어야 한다.
      const probes = query.text.split(' ').filter((token) => token.length > 3);
      for (const document of corpus.documents)
        for (const probe of probes) expect(document.text.includes(probe)).toBe(false);
    }
  });

  it('field-title·field-path 질의 토큰은 본문에 없다', () => {
    const corpus = createSyntheticCorpus({ scale: 'ci', split: 'dev' });
    const byPath = new Map(corpus.documents.map((document) => [document.path, document]));
    for (const query of corpus.queries.filter((item) => item.category === 'field-title')) {
      const document = byPath.get(query.goldPaths[0]);
      const titleToken = document.path.split('/').at(-1).replace(/\.md$/, '');
      expect(document.passages.every((passage) => !passage.text.includes(titleToken))).toBe(true);
    }
    for (const query of corpus.queries.filter((item) => item.category === 'field-path')) {
      const document = byPath.get(query.goldPaths[0]);
      const folderToken = document.path.split('/')[0];
      expect(document.text.includes(folderToken)).toBe(false);
    }
  });
});

describe('검색 평가 지표', () => {
  const query = {
    id: 'synthetic-query',
    category: 'conflict-pair',
    goldPaths: ['a.md', 'b.md'],
    goldPassages: [
      { path: 'a.md', startLine: 3, endLine: 3 },
      { path: 'b.md', startLine: 2, endLine: 2 },
    ],
    forbiddenPaths: ['x.md'],
    multiGold: true,
    conflictPair: true,
    expectNoAnswer: false,
  };

  it('문서·구절·상충쌍·금지 문서 지표를 계산한다', () => {
    const row = evaluateQuery(
      query,
      [
        { path: 'x.md', startLine: 1, endLine: 1, score: 9 },
        { path: 'a.md', startLine: 2, endLine: 4, score: 8 },
        { path: 'a.md', startLine: 2, endLine: 4, score: 7 },
        { path: 'b.md', startLine: 5, endLine: 6, score: 6 },
      ],
      8,
    );
    // 경로 중복은 순위에서 한 번만 세므로 두 정답 문서가 모두 상위에 있다.
    expect(row.documentRecall).toBe(1);
    expect(row.reciprocalRank).toBeCloseTo(0.5, 10);
    expect(row.passageHitRatio).toBeCloseTo(0.5, 10);
    expect(row.multiGoldCovered).toBe(true);
    expect(row.conflictPairCovered).toBe(true);
    expect(row.forbiddenTop1).toBe(true);
  });

  it('같은 경로 반복으로 순위 점수를 올리지 못한다', () => {
    const row = evaluateQuery(
      { ...query, goldPaths: ['a.md'], goldPassages: [], forbiddenPaths: [], multiGold: false, conflictPair: false },
      [
        { path: 'a.md', startLine: 1, endLine: 1, score: 3 },
        { path: 'a.md', startLine: 1, endLine: 1, score: 2 },
      ],
      8,
    );
    expect(row.reciprocalRank).toBe(1);
    expect(row.ndcg10).toBe(1);
  });

  it('정답 없는 질의는 빈 결과만 통과로 센다', () => {
    const noAnswer = {
      id: 'q',
      category: 'no-answer',
      goldPaths: [],
      goldPassages: [],
      forbiddenPaths: [],
      multiGold: false,
      conflictPair: false,
      expectNoAnswer: true,
    };
    expect(evaluateQuery(noAnswer, [], 8).noAnswerPass).toBe(true);
    expect(evaluateQuery(noAnswer, [{ path: 'other.md', score: 1 }], 8).noAnswerPass).toBe(false);
  });

  it('요약은 범주별·전체 평균을 내고 결측 지표를 무시한다', () => {
    const queries = [
      { ...query, id: 'q1', category: 'conflict-pair' },
      {
        id: 'q2',
        category: 'no-answer',
        goldPaths: [],
        goldPassages: [],
        forbiddenPaths: [],
        multiGold: false,
        conflictPair: false,
        expectNoAnswer: true,
      },
    ];
    const results = new Map([
      ['q1', [{ path: 'a.md', startLine: 3, endLine: 3, score: 5 }]],
      ['q2', []],
    ]);
    const summary = summarizeSearchEvaluation(queries, results, { k: 8 });
    expect(summary.overall.queryCount).toBe(2);
    expect(summary.overall.noAnswerAccuracy).toBe(1);
    expect(summary.byCategory['no-answer'].documentRecall).toBeNull();
    expect(summary.byCategory['conflict-pair'].conflictPairCoverage).toBe(0);
  });

  it('지연 통계는 p50·p95·최대값을 낸다', () => {
    expect(latencySummary([1, 2, 3, 4, 5])).toEqual({
      count: 5,
      meanMs: 3,
      p50Ms: 3,
      p95Ms: 5,
      maxMs: 5,
    });
    expect(quantile([], 0.5)).toBeNull();
    expect(aggregateRows([]).documentRecall).toBeNull();
  });
});

describe('평가 원장 회귀', () => {
  const goldQuery = {
    id: 'hard-exclusion', category: 'synthetic', goldPaths: ['a'],
    goldPassages: [{ path: 'a', startLine: 9, endLine: 9 }], hardExcludedPaths: ['x'],
  };
  const goldResult = { path: 'a', startLine: 9, endLine: 9, score: 2 };
  const noUpdate = { supported: false };

  it.each([0.5, 0, -1, Number.NaN])(
    '점수 %s와 무관하게 hard 제외 누출은 게이트를 실패시킨다',
    (score) => {
      const raw = [goldResult, { path: 'x', startLine: 1, endLine: 1, score }];
      const row = evaluateQuery(goldQuery, raw, 1);
      expect(row.resultCount).toBe(1);
      expect(row.hardExclusionLeakage).toBe(true);
      const summary = summarizeSearchEvaluation([goldQuery], new Map([[goldQuery.id, raw]]), { k: 1 });
      expect(summary.rows[0].hardExclusionLeakage).toBe(true);
      expect(benchmarkGate(summary, noUpdate, true)).toBe(false);
    },
  );

  it('no-answer 반환에 hard 제외 문서가 있으면 무답으로 인정하지 않는다', () => {
    const noAnswer = { id: 'empty', category: 'no-answer', goldPaths: [], expectNoAnswer: true, hardExcludedPaths: ['x'] };
    const summary = summarizeSearchEvaluation([goldQuery, noAnswer], new Map([
      [goldQuery.id, [goldResult]], [noAnswer.id, [{ path: 'x', score: 0.5 }]],
    ]), { k: 1 });
    expect(summary.rows[1].resultCount).toBe(1);
    expect(summary.rows[1].noAnswerPass).toBe(false);
    expect(summary.rows[1].hardExclusionLeakage).toBe(true);
    expect(benchmarkGate(summary, noUpdate, true)).toBe(false);
  });

  it('낮은 점수라도 허용 자료의 문서·구절·상충쌍·distractor 순위 의미를 보존한다', () => {
    const query = {
      ...goldQuery, goldPaths: ['a', 'b'], multiGold: true, conflictPair: true,
      goldPassages: [...goldQuery.goldPassages, { path: 'b', startLine: 2, endLine: 2 }],
      forbiddenPaths: ['allowed-low'], forbiddenPassages: [{ path: 'allowed-low', startLine: 1, endLine: 1 }],
    };
    const noAnswer = { id: 'empty', category: 'no-answer', goldPaths: [], expectNoAnswer: true };
    const raw = [
      { path: 'allowed-low', startLine: 1, endLine: 1, score: 0.5 },
      goldResult,
      { path: 'b', startLine: 2, endLine: 2, score: 0.5 },
      { path: 'a', startLine: 1, endLine: 1 },
    ];
    const summary = summarizeSearchEvaluation([query, noAnswer], new Map([
      [query.id, raw], [noAnswer.id, [{ path: 'allowed-low', score: 0.5 }]],
    ]), { k: 1 });
    expect(summary.rows[0]).toMatchObject({
      resultCount: 1, documentRecall: 0, precision: 0, reciprocalRank: 0,
      passageHitRatio: 0, passageAllHit: false, multiGoldCovered: false,
      conflictPairCovered: false, forbiddenTop1: true, distractorLeakage: true,
      hardExclusionLeakage: false,
    });
    expect(summary.rows[1].noAnswerPass).toBe(false);
  });

  it('뒤쪽 같은 문서의 정답 구절과 rank 2 hard 제외 누출을 잃지 않는다', () => {
    const row = evaluateQuery({ goldPaths: ['a'], goldPassages: [{ path: 'a', startLine: 9, endLine: 9 }], hardExcludedPaths: ['x'] }, [
      { path: 'a', startLine: 1, endLine: 1 }, { path: 'a', startLine: 9, endLine: 9 }, { path: 'x', startLine: 1, endLine: 1 },
    ]);
    expect(row.passageAllHit).toBe(true);
    expect(row.hardExclusionLeakage).toBe(true);
  });
  it('문서의 금지 passage 원장을 관련성 distractor로 연결한다', () => {
    const corpus = createSyntheticCorpus({ scale: 'ci' });
    const documents = corpus.documents.filter((doc) => doc.forbiddenPassageIndexes.length);
    expect(documents.length).toBeGreaterThan(0);
    for (const doc of documents) expect(corpus.queries.some((q) => q.forbiddenPaths.includes(doc.path))).toBe(true);
  });
  it('범주 saturation 진단은 상한에 붙은 범주를 표시한다', async () => {
    const { saturationDiagnostic } = await import('./search-eval/metrics.mjs');
    const summary = summarizeSearchEvaluation([{ ...goldQuery, category: 'easy' }], new Map([[goldQuery.id, [{ path: 'a', startLine: 9, endLine: 9 }]]]), { k: 1 });
    expect(saturationDiagnostic(summary)).toMatchObject({ saturated: true, saturatedCategories: ['easy'] });
  });
});

it('벤치 CLI 게이트도 필수 사례·갱신·안정성 실패를 평균으로 상쇄하지 않는다', async () => {
  const { benchmarkGate } = await import('./search-eval/metrics.mjs');
  const summary = { overall: { documentRecall: 1, mrr: 1, ndcg10: 1, passageHitRatio: 1 }, rows: [{ documentRecall: 1, noAnswerPass: null, multiGoldCovered: true, conflictPairCovered: true }] };
  const update = { supported: true, changedRetrievable: true, addedRetrievable: true, removedAbsent: true };
  expect(benchmarkGate(summary, update, true)).toBe(true);
  expect(benchmarkGate({ ...summary, rows: [...summary.rows, { documentRecall: 0 }] }, update, true)).toBe(false);
  expect(benchmarkGate({ ...summary, rows: [{ ...summary.rows[0], passageAllHit: false }] }, update, true)).toBe(false);
  for (const field of ['noAnswerPass', 'multiGoldCovered', 'conflictPairCovered'])
    expect(benchmarkGate({ ...summary, rows: [{ ...summary.rows[0], [field]: false }] }, update, true)).toBe(false);
  expect(benchmarkGate({ ...summary, rows: [{ ...summary.rows[0], hardExclusionLeakage: true }] }, update, true)).toBe(false);
  expect(benchmarkGate(summary, { ...update, removedAbsent: false }, true)).toBe(false);
  expect(benchmarkGate(summary, update, false)).toBe(false);
});
