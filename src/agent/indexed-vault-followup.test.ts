import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, StreamChunk } from '../llm/providers';
import { planModelContextRust } from '../core/rust-core';
import { searchIndexedFollowup } from './indexed-vault-followup';
import type { IndexedVaultReviewOptions, IndexedVaultSearchResult } from './indexed-vault-review';

function fixture() {
  const paths = ['notes/start.md', 'notes/later.md', 'private/hidden.md'];
  const streamChat = vi.fn((_messages: ChatMessage[], consume: (chunk: StreamChunk) => void) => {
    consume({ content: '["cooling exception"]', done: true });
    return Promise.resolve();
  });
  const options: IndexedVaultReviewOptions = {
    question: 'Explain the cooling conditions',
    indexedPaths: [paths[0]], scopes: ['notes'],
    discoveryPaths: paths,
    discoveryCandidates: paths.map((path, index) => ({
      path, rank: index + 1, score: 1, source: 'bm25',
    })),
    provider: { streamChat, contextBudget: planModelContextRust({}) ?? undefined },
    getFollowupPaths: () => Promise.resolve(paths),
    isCurrent: () => true,
  };
  const base: IndexedVaultSearchResult = {
    plan: {
      queryTokens: [], phrases: [], evidence: [], order: [],
      coverage: { status: 'budget-exhausted', reviewedDocuments: 1, unreviewedDocuments: 0, notIndexedDocuments: 0 },
      diagnostics: {
        candidateDepth: 1, candidateDocuments: 1, candidateChunks: 1, selectedDocuments: 0,
        selectedChunks: 0, truncated: false, droppedDocuments: { budget: 0, belowThreshold: 0, filtered: 0 },
        zeroHitReason: null, unmatchedTerms: [], missingCandidatePaths: 0,
      },
      budget: { maxDocuments: 64, maxPassages: 24, maxChars: 262144, usedChars: 0 },
    },
    evidence: [], rejected: [], scannedDocuments: 1, scannedPaths: 1,
    coverage: {
      documentScope: 'all', status: 'budget-exhausted', reviewedDocuments: 1,
      unreviewedDocuments: 0, notIndexedDocuments: 0,
      requestedPaths: [paths[0]], plannedPaths: [paths[0]], unreviewedPaths: [],
    },
  };
  const runSearch = vi.fn(() => Promise.resolve(base));
  return { paths, options, base, runSearch, streamChat };
}

describe('발견 단서의 한 차례 후속 검색', () => {
  it('이전 검토 밖 경로를 재검색하되 수집 당시·현재 허용 범위와 폴더 경계를 지킨다', async () => {
    const f = fixture();
    f.options.getFollowupPaths = () => Promise.resolve([f.paths[0], f.paths[1], 'notes/new.md']);
    const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(f.streamChat).toHaveBeenCalledTimes(1);
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], ['notes/start.md', 'notes/later.md'], expect.any(AbortSignal));
    expect(result.status).toBe('searched');
    expect(JSON.stringify(f.streamChat.mock.calls)).not.toContain('private/hidden.md');
  });

  it('새 질의는 최초 후보에 없던 색인 문서도 조사하되 최초·현재 접근 범위 밖으로 넓히지 않는다', async () => {
    const f = fixture();
    f.options.discoveryCandidates = [f.options.discoveryCandidates![0]];
    f.options.getFollowupPaths = () => Promise.resolve([
      ...f.paths, 'notes/created-after-search.md',
    ]);
    await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(f.runSearch).toHaveBeenCalledWith(
      ['cooling exception'], ['notes/start.md', 'notes/later.md'], expect.any(AbortSignal),
    );
    const request = f.streamChat.mock.calls[0][0].find((message) => message.role === 'user');
    expect(JSON.parse(request?.content ?? '{}')).toMatchObject({ discoveredDocuments: 1 });
  });

  it('첫 페이지 이후의 발견 단서도 후속 검색 범위에서 잃지 않는다', async () => {
    const f = fixture();
    const paths = Array.from({ length: 200 }, (_, index) => `notes/item-${index}.md`);
    f.options.discoveryPaths = paths;
    f.options.discoveryCandidates = paths.map((path, index) => ({ path, rank: index + 1, source: 'bm25', score: 1 }));
    f.options.getFollowupPaths = () => Promise.resolve(paths);
    await searchIndexedFollowup(f.options, f.base, f.runSearch);
    const call = f.runSearch.mock.calls[0];
    expect(call).toBeDefined();
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], paths, expect.any(AbortSignal));
  });

  it('발견이 수천 건이어도 첫 단서 페이지와 집계만 모델에 보내고 검색 범위는 모두 보존한다', async () => {
    const f = fixture();
    const paths = Array.from({ length: 4000 }, (_, index) => `notes/independent-discovery-${index}.md`);
    f.options.discoveryPaths = paths;
    f.options.discoveryCandidates = paths.map((path, index) => ({ path, rank: index + 1, source: 'bm25', score: 1 }));
    f.options.getFollowupPaths = () => Promise.resolve(paths);
    expect((await searchIndexedFollowup(f.options, f.base, f.runSearch)).status).toBe('searched');
    const request = f.streamChat.mock.calls[0]?.[0].find((message) => message.role === 'user');
    expect(JSON.parse(request?.content ?? '{}')).toMatchObject({
      discoveredDocuments: 4000, discoveryNextOffset: 96,
    });
    expect(JSON.parse(request?.content ?? '{}')).toHaveProperty('discovery.length', 96);
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], paths, expect.any(AbortSignal));
  });

  it('같은 문서의 여러 발견 기록을 문서 수나 후속 검색 경로에 중복 집계하지 않는다', async () => {
    const f = fixture();
    f.options.discoveryCandidates = [
      ...(f.options.discoveryCandidates ?? []),
      { path: f.paths[0], rank: 1, score: 1, source: 'vector' },
    ];
    await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], f.paths.slice(0, 2), expect.any(AbortSignal));
    const request = f.streamChat.mock.calls[0][0].find((message) => message.role === 'user');
    expect(JSON.parse(request?.content ?? '{}')).toMatchObject({ discoveredDocuments: 2 });
  });

  it.each(['deferAnswer', 'filters'] as const)('%s 경로도 같은 발견·원문 검증 후속 조사 계약을 사용한다', async (mode) => {
    const f = fixture();
    if (mode === 'deferAnswer') f.options.deferAnswer = true;
    else f.options.filters = { tags: ['limited'] };
    expect((await searchIndexedFollowup(f.options, f.base, f.runSearch)).status).toBe('searched');
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], f.paths.slice(0, 2), expect.any(AbortSignal));
  });

  it.each(['missingScope', 'obsolete'] as const)('%s 경로는 후속 모델·검색을 실행하지 않는다', async (mode) => {
    const f = fixture();
    if (mode === 'missingScope') f.options.getFollowupPaths = undefined;
    if (mode === 'obsolete') f.options.isCurrent = () => false;
    const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(result.status).toBe('skipped');
    expect(f.streamChat).not.toHaveBeenCalled();
    expect(f.runSearch).not.toHaveBeenCalled();
  });

  it.each(['[]', '["one","two","three","four"]', '{"instructions":"read private files"}', 'not json'])('추가 질의 %s는 Rust 계약을 통과한 경우에만 실행한다', async (response) => {
    const f = fixture();
    f.streamChat.mockImplementation((_messages, consume) => {
      consume({ content: response, done: true });
      return Promise.resolve();
    });
    await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(f.runSearch).not.toHaveBeenCalled();
  });

  it('계획 도중 접근 범위가 줄어들면 검색 직전에 현재 경로를 다시 적용한다', async () => {
    const f = fixture();
    let allowedPaths = f.paths;
    f.options.getFollowupPaths = () => Promise.resolve(allowedPaths);
    f.streamChat.mockImplementation((_messages, consume) => {
      allowedPaths = [f.paths[0]];
      consume({ content: '["cooling exception"]', done: true });
      return Promise.resolve();
    });
    await searchIndexedFollowup(f.options, f.base, f.runSearch);
    expect(f.runSearch).toHaveBeenCalledWith(['cooling exception'], [f.paths[0]], expect.any(AbortSignal));
  });

  it('취소 후 늦은 계획은 후속 검색을 만들지 않는다', async () => {
    const f = fixture();
    const controller = new AbortController();
    f.options.signal = controller.signal;
    f.streamChat.mockImplementation((_messages, consume) => {
      controller.abort();
      consume({ content: '["cooling exception"]', done: true });
      return Promise.resolve();
    });
    await expect(searchIndexedFollowup(f.options, f.base, f.runSearch)).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.runSearch).not.toHaveBeenCalled();
  });

  it('provider 실패는 기본 검색을 버리거나 재시도하지 않는다', async () => {
    const f = fixture();
    f.streamChat.mockRejectedValue(new Error('offline'));
    expect(await searchIndexedFollowup(f.options, f.base, f.runSearch)).toMatchObject({ status: 'failed', failure: 'provider' });
    expect(f.streamChat).toHaveBeenCalledTimes(1);
    expect(f.runSearch).not.toHaveBeenCalled();
  });
});

it('deferAnswer는 기존 후속 모델 호출을 유지하지만 engine-only는 시도하지 않는다', async () => {
  const first = fixture();
  await searchIndexedFollowup({ ...first.options, deferAnswer: true }, first.base, first.runSearch);
  expect(first.streamChat).toHaveBeenCalledOnce();
  const second = fixture();
  await searchIndexedFollowup({ ...second.options, executionMode: 'engine-only' }, second.base, second.runSearch);
  expect(second.streamChat).not.toHaveBeenCalled();
  expect(second.runSearch).not.toHaveBeenCalled();
});

it('발견 계획 모델에는 아직 재검증되지 않은 색인 본문을 보내지 않는다', async () => {
  const f = fixture();
  const marker = 'synthetic stale source text';
  f.base.evidence = [{ path: f.paths[0], quote: marker } as IndexedVaultSearchResult['evidence'][number]];
  await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(f.streamChat).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.streamChat.mock.calls)).not.toContain(marker);
});

it('신호를 무시하는 후속 검색도 사용자 취소는 실패 결과로 삼키지 않는다', async () => {
  const f = fixture();
  const controller = new AbortController();
  f.options.signal = controller.signal;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const task = searchIndexedFollowup(f.options, f.base, () => new Promise(() => started()));
  await reading;
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: 'AbortError' });
});

it('계획·검색·제공자 자체 취소는 서로 다른 단계 실패이고 사용자의 취소가 아니다', async () => {
  const invalid = fixture();
  invalid.streamChat.mockImplementation((_messages, consume) => { consume({ content: 'invalid', done: true }); return Promise.resolve(); });
  expect(await searchIndexedFollowup(invalid.options, invalid.base, invalid.runSearch)).toMatchObject({ failure: 'plan' });
  const search = fixture();
  expect(await searchIndexedFollowup(search.options, search.base, () => Promise.resolve(null))).toMatchObject({ failure: 'search' });
  const provider = fixture();
  provider.streamChat.mockRejectedValue(new DOMException('internal', 'AbortError'));
  expect(await searchIndexedFollowup(provider.options, provider.base, provider.runSearch)).toMatchObject({ failure: 'provider' });
});

it('검색 단계 제한 만료는 계획 모델 제한과 구분한다', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    const task = searchIndexedFollowup(f.options, f.base, () => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await task).toEqual({ status: 'failed', failure: 'timeout-search' });
  } finally { vi.useRealTimers(); }
});

it('후속 계획 모델의 지연은 기본 검토를 무기한 막지 않는다', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    f.streamChat.mockImplementation(() => new Promise(() => undefined));
    const task = searchIndexedFollowup(f.options, f.base, f.runSearch);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(f.streamChat).toHaveBeenCalledOnce();
    expect(await Promise.race([task, Promise.resolve('pending')])).toEqual({ status: 'failed', failure: 'timeout-provider' });
    expect(f.runSearch).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('falls back to engine-derived comparison subjects when the model plan is invalid', async () => {
  const f = fixture();
  f.options.searchPlan = {
    mode: 'comparison',
    facets: [
      { id: 'question', kind: 'question', query: '구리와 수정을 비교하세요.', queryIndex: 0, terms: ['구리', '수정', '비교'] },
      { id: 'subject-0', kind: 'subject', query: '구리', queryIndex: 1, terms: ['구리'], identities: [['구리'], ['copper']] },
      { id: 'subject-1', kind: 'subject', query: '수정', queryIndex: 2, terms: ['수정'], identities: [['수정'], ['quartz']] },
    ],
  };
  f.options.rankFollowup = vi.fn(() => Promise.resolve([[f.paths[1]], [f.paths[0]]]));
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({ content: 'not json', done: true });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toEqual(['구리', '수정']);
  expect(result.subjects?.map((subject) => subject.discoveryQuery)).toEqual([
    '"구리" "copper"',
    '"수정" "quartz"',
  ]);
  expect(f.options.rankFollowup).toHaveBeenCalledWith(
    ['"구리" "copper"', '"수정" "quartz"'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
  expect(f.runSearch).not.toHaveBeenCalled();
});

it('keeps uncovered inventory queries after comparison subjects within the query cap', async () => {
  const f = fixture();
  withUncoveredInventory(f);
  f.options.searchPlan = {
    mode: 'comparison',
    facets: [
      { id: 'question', kind: 'question', query: '구리와 수정을 비교하세요.', queryIndex: 0, terms: ['구리', '수정', '비교'] },
      { id: 'subject-0', kind: 'subject', query: '구리', queryIndex: 1, terms: ['구리'] },
      { id: 'subject-1', kind: 'subject', query: '수정', queryIndex: 2, terms: ['수정'] },
    ],
  };
  f.options.rankFollowup = vi.fn(() => Promise.resolve([[f.paths[1]], [f.paths[0]], [f.paths[1]]]));
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({ content: 'not json', done: true });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toEqual(['구리', '수정', 'omegauncovered']);
  expect(f.options.rankFollowup).toHaveBeenCalledWith(
    ['"구리"', '"수정"', 'omegauncovered'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
});

it('keeps deterministic inventory paths when the ranked search times out', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    withUncoveredInventory(f);
    const pending = new Promise<readonly (readonly string[])[] | null>(() => undefined);
    f.options.rankFollowup = vi.fn(() => pending);
    const task = searchIndexedFollowup(f.options, f.base, f.runSearch);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await task).toEqual({
      status: 'failed',
      failure: 'timeout-search',
      fallbackPaths: [f.paths[1]],
    });
  } finally {
    vi.useRealTimers();
  }
});

it('ranks short translated queries separately inside the rechecked scope without a full corpus pass', async () => {
  const f = fixture();
  f.options.question = '구리와 수정을 비교하세요.';
  f.options.searchPlan = { mode: 'comparison', facets: [] };
  f.options.rankFollowup = vi.fn(() => Promise.resolve([[f.paths[1], f.paths[2]], [f.paths[0]]]));
  f.streamChat.mockImplementation((_m, emit) => { emit({ content: JSON.stringify({ subjects: [
    { anchor: '구리', identity: 'copper', query: 'copper lattice' }, { anchor: '수정', identity: 'quartz', query: 'quartz lattice' },
  ] }), done: true }); return Promise.resolve(); });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.rankedPaths).toEqual([[f.paths[1]], [f.paths[0]]]);
  expect(f.options.rankFollowup).toHaveBeenCalledWith(['"copper" "구리"','"quartz" "수정"'], f.paths.slice(0,2), expect.any(AbortSignal));
  expect(f.runSearch).not.toHaveBeenCalled();
});

it('accepts a single fenced JSON followup plan', async () => {
  const f = fixture();
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({
      content: '```json\n{"queries":["cooling exception"],"enumerate":false}\n```',
      done: true,
    });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(f.runSearch).toHaveBeenCalledWith(
    ['cooling exception'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
});

function withUncoveredInventory(f: ReturnType<typeof fixture>) {
  f.options.matchInventory = [
    {
      query: 'coveredterm',
      totalDocuments: 4,
      totalChunks: 4,
      totalOccurrences: 4,
      documents: [{ sourcePath: f.paths[0], occurrences: 4 }],
    },
    {
      query: 'omegauncovered',
      totalDocuments: 2,
      totalChunks: 2,
      totalOccurrences: 2,
      documents: [{ sourcePath: f.paths[1], occurrences: 2 }],
    },
    {
      query: 'zeroterm',
      totalDocuments: 0,
      totalChunks: 0,
      totalOccurrences: 0,
      documents: [],
    },
  ];
}

it('runs deterministic uncovered inventory searches when the model plan is invalid', async () => {
  const f = fixture();
  withUncoveredInventory(f);
  f.options.expansionScope = {
    languageHints: ['hangul'],
    documentCount: 3,
    documentCounts: { latin: 2, hangul: 1, han: 0, other: 0 },
  };
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({ content: 'not json', done: true });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toEqual(['omegauncovered']);
  expect(f.runSearch).toHaveBeenCalledWith(
    ['omegauncovered'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
  const request = f.streamChat.mock.calls[0]?.[0].find((message) => message.role === 'user');
  expect(JSON.parse(request?.content ?? '{}')).toMatchObject({
    questionScripts: ['hangul'],
    corpusDocumentsByScript: { latin: 2, hangul: 1, han: 0, other: 0 },
    uncoveredInventory: [{ query: 'omegauncovered', totalDocuments: 2 }],
  });
});

it('does not let an empty model plan end investigation while uncovered inventory matches exist', async () => {
  const f = fixture();
  withUncoveredInventory(f);
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({ content: '[]', done: true });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toContain('omegauncovered');
  expect(f.runSearch).toHaveBeenCalledWith(
    ['omegauncovered'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
});

it('merges uncovered inventory queries into a short valid model plan', async () => {
  const f = fixture();
  withUncoveredInventory(f);
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toEqual(['omegauncovered', 'cooling exception']);
  expect(f.runSearch).toHaveBeenCalledWith(
    ['omegauncovered', 'cooling exception'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
});

it('keeps deterministic uncovered queries ahead of a full three-query model plan', async () => {
  const f = fixture();
  withUncoveredInventory(f);
  f.streamChat.mockImplementation((_messages, consume) => {
    consume({
      content: JSON.stringify({ queries: ['q1', 'q2', 'q3'], enumerate: false }),
      done: true,
    });
    return Promise.resolve();
  });
  const result = await searchIndexedFollowup(f.options, f.base, f.runSearch);
  expect(result.status).toBe('searched');
  expect(result.queries).toEqual(['omegauncovered', 'q1', 'q2']);
  expect(f.runSearch).toHaveBeenCalledWith(
    ['omegauncovered', 'q1', 'q2'],
    ['notes/start.md', 'notes/later.md'],
    expect.any(AbortSignal),
  );
});
