import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import {
  reviewIndexedVault,
  type IndexedVaultCorpus,
} from '../agent/indexed-vault-review';
import { createIndexedSearchPort } from '../search/engine-adapter';
import { collectLexicalSearchSource, type LexicalSearchSourceOptions } from '../search/lexical-search-source';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from './lexical-index-service';
import type { SuperpowerInsideSettings } from '../settings';

const LANGUAGES = ['ko', 'en', 'la'] as const;
type Language = (typeof LANGUAGES)[number];
const TOP_K = 3;

interface Concept {
  id: string;
  terms: Record<Language, string>;
}

interface SyntheticDocument {
  id: string;
  language: Language | 'neutral';
  text: string;
}

interface CaseDocuments {
  gold: Record<Language, SyntheticDocument>;
  distractors: readonly SyntheticDocument[];
  neutral: SyntheticDocument;
}

interface QualityCase {
  id: string;
  conceptIndex: number;
  queryLanguage: Language;
  query: string;
  terms: readonly string[];
}

interface GateCase {
  id: string;
  goldIds: readonly string[];
  engine: readonly string[];
  baseline: readonly string[];
  k: number;
}

interface GateRow extends GateCase {
  engineCoverage: number;
  baselineCoverage: number;
  engineMrr: number;
  baselineMrr: number;
  passed: boolean;
}

interface GateReport {
  passed: boolean;
  rows: readonly GateRow[];
  failures: readonly string[];
  engineMeanMrr: number;
  baselineMeanMrr: number;
}

// 세 언어의 정답 문서가 같은 개념 축을 공유하고, 다른 개념의 키워드만 반복한 방해 문서는
// 질의 확장 없이도 섞이지 않도록 만든 결정적 합성 lexical 색인 fixture입니다.
const CONCEPTS: readonly Concept[] = [
  {
    id: 'maintenance',
    terms: { ko: '유지보수', en: 'maintenance', la: 'sustentatio' },
  },
  { id: 'balance', terms: { ko: '균형', en: 'balance', la: 'aequilibrium' } },
  { id: 'memory', terms: { ko: '기억', en: 'memory', la: 'memoria' } },
];

const qualityCases: readonly QualityCase[] = CONCEPTS.flatMap((concept, conceptIndex) =>
  LANGUAGES.map((queryLanguage) => ({
    id: `${concept.id}-${queryLanguage}`,
    conceptIndex,
    queryLanguage,
    query: concept.terms[queryLanguage],
    terms: LANGUAGES.map((language) => concept.terms[language]),
  })),
);

const lexicalDbNames = new Set<string>();

afterEach(async () => {
  await Promise.all([...lexicalDbNames].map((name) => Dexie.delete(name)));
  lexicalDbNames.clear();
});

class MemoryLexicalHost implements LexicalIndexHost {
  private readonly files = new Map<
    string,
    { candidate: LexicalIndexCandidate; content: string }
  >();

  constructor(readonly dbName: string) {
    lexicalDbNames.add(dbName);
  }

  put(document: SyntheticDocument): void {
    this.files.set(document.id, {
      candidate: {
        path: document.id,
        mtime: 1,
        size: document.text.length,
        title: document.id.split('/').at(-1)?.replace(/\.md$/u, '') ?? document.id,
        headings: [],
        tags: [],
        aliases: [],
      },
      content: document.text,
    });
  }

  listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve([...this.files.values()].map((file) => file.candidate));
  }

  readText(path: string): Promise<LexicalIndexReadResult> {
    const file = this.files.get(path);
    if (!file) return Promise.reject(new Error('missing-file'));
    return Promise.resolve({
      text: file.content,
      contentHash: `hash:${file.content.length}`,
    });
  }
}

const settings = { rag: {}, chat: {} } as unknown as Pick<
  SuperpowerInsideSettings,
  'rag' | 'chat'
>;

describe('한·영·라틴 합성 검색 품질 필수 게이트', () => {
  it('합성 fixture는 개념마다 세 언어 정답과 질의를 가진다', () => {
    for (const concept of CONCEPTS) {
      expect(Object.keys(concept.terms)).toEqual([...LANGUAGES]);
      expect(concept.terms.ko.length).toBeGreaterThan(0);
      expect(concept.terms.en.length).toBeGreaterThan(0);
      expect(concept.terms.la.length).toBeGreaterThan(0);
    }
    expect(qualityCases).toHaveLength(CONCEPTS.length * LANGUAGES.length);
    for (const row of qualityCases) {
      const documents = createDocuments(row);
      for (const language of LANGUAGES) {
        expect(documents.gold[language].text).toContain(
          CONCEPTS[row.conceptIndex].terms[language],
        );
      }
      for (const distractor of documents.distractors) {
        expect(documents.gold[row.queryLanguage].text).not.toBe(distractor.text);
      }
    }
  });

  it.each(qualityCases)(
    '[필수] $id는 질의 확장으로 한국어·영어·라틴어 정답 3개를 모두 top-3에 반환해야 한다',
    async (row) => {
      const documents = createDocuments(row);
      const { service } = await createService(documents);
      try {
        const expansionTerms = LANGUAGES.map(
          (language) => CONCEPTS[row.conceptIndex].terms[language],
        );
        const expansionCalls: (readonly string[])[] = [];
        const expansion = (facets: Parameters<NonNullable<LexicalSearchSourceOptions['expandQuery']>>[0]) => {
          expansionCalls.push(facets.flatMap((facet) => facet.terms));
          return Promise.resolve(
            Object.fromEntries(facets.map((facet) => [facet.id, expansionTerms])),
          );
        };
        const enginePaths = await collectRankedPaths(service, row, documents, expansion);
        expect(expansionCalls.length).toBeGreaterThan(0);
        expect(expansionCalls[0]?.length ?? 0).toBeGreaterThan(0);
        const goldIds = goldDocumentIds(documents);
        expect(new Set(enginePaths.slice(0, TOP_K))).toEqual(new Set(goldIds));

        const baselinePaths = await collectRankedPaths(service, row, documents);
        const report = evaluateMandatoryRetrievalGate([
          {
            id: row.id,
            goldIds,
            engine: enginePaths,
            baseline: baselinePaths,
            k: TOP_K,
          },
        ]);
        expect(report.passed).toBe(true);
        expect(report.rows[0]?.engineCoverage).toBe(1);
        expect(report.engineMeanMrr).toBeGreaterThan(report.baselineMeanMrr);

        const finalEvidence = await selectFinalEvidence(service, row, documents, expansion);
        const evidencePaths = new Set(finalEvidence.evidence.map((item) => item.path));
        expect(
          goldIds.every((goldId) => evidencePaths.has(goldId)),
          `${row.id}: 최종 원문 근거 선택에서 한·영·라틴 정답이 모두 남아야 합니다. evidence=${[...evidencePaths].join(', ')}`,
        ).toBe(true);
      } finally {
        service.dispose();
      }
    },
  );

  it('제품 SearchPort 경로도 질의 확장으로 세 언어 정답을 함께 반환한다', async () => {
    const row = qualityCases[0];
    const documents = createDocuments(row);
    const { service } = await createService(documents);
    try {
      const expansion = conceptExpansion(row);
      const source = await collectServiceSource(service, row, expansion);
      if (!source) throw new Error('lexical search source unavailable');
      const fixtures = createVaultFixtures(documents);
      const port = createIndexedSearchPort({
        corpus: fixtures.corpus,
        getIndexedPaths: () => source.getIndexedPaths(),
        reviewPaths: source.reviewPaths,
        exhaustiveReview: source.exhaustiveReview,
        candidates: source.candidates,
        discoveryCandidates: source.discoveryCandidates,
        candidatesState: source.candidatesState,
        inventory: source.inventory,
        matchInventory: source.matchInventory,
        searchPlan: source.searchPlan,
        queryVariants: source.queryVariants,
        rankFollowup: source.rankFollowup,
        sourceReader: fixtures.sourceReader,
        revisionReader: fixtures.revisionReader,
        verifyCurrentSource: true,
      });
      const response = await port({ query: row.query });
      const evidencePaths = new Set(response?.evidence.map((item) => item.path) ?? []);
      expect(
        goldDocumentIds(documents).every((goldId) => evidencePaths.has(goldId)),
        `SearchPort evidence=${[...evidencePaths].join(', ')}`,
      ).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('질의 확장이 없으면 lexical-only 경로는 세 언어 정답을 모두 통과시키지 않는다', async () => {
    const row = qualityCases[0];
    const documents = createDocuments(row);
    const { service } = await createService(documents);
    try {
      const baselinePaths = await collectRankedPaths(service, row, documents);
      const report = evaluateMandatoryRetrievalGate([
        {
          id: row.id,
          goldIds: goldDocumentIds(documents),
          engine: baselinePaths,
          baseline: [],
          k: TOP_K,
        },
      ]);

      expect(report.passed).toBe(false);
      expect(report.failures.join('\n')).toContain(row.id);
      expect(report.rows[0]?.engineCoverage).toBeLessThan(1);
    } finally {
      service.dispose();
    }
  });

  it('한 언어 정답만 누락해도 3개 정답 동시 회수 테스트는 실패한다', () => {
    const goldIds = ['gold-ko.md', 'gold-en.md', 'gold-la.md'];
    const report = evaluateMandatoryRetrievalGate([
      {
        id: 'synthetic-case',
        goldIds,
        engine: ['gold-ko.md', 'gold-en.md', 'literal-la.md'],
        baseline: ['literal-en.md', 'literal-la.md', 'gold-ko.md'],
        k: TOP_K,
      },
    ]);

    expect(report.passed).toBe(false);
    expect(report.failures.join('\n')).toContain('missing 1/3');
  });

  it('다른 case의 높은 평균이 한 언어 정답 누락을 숨길 수 없다', () => {
    const report = evaluateMandatoryRetrievalGate([
      {
        id: 'large-win',
        goldIds: ['ko.md', 'en.md', 'la.md'],
        engine: ['ko.md', 'en.md', 'la.md'],
        baseline: ['literal-1.md', 'literal-2.md', 'literal-3.md'],
        k: TOP_K,
      },
      {
        id: 'hidden-language-regression',
        goldIds: ['ko.md', 'en.md', 'la.md'],
        engine: ['ko.md', 'en.md', 'literal-la.md'],
        baseline: ['ko.md', 'literal-en.md', 'literal-la.md'],
        k: TOP_K,
      },
    ]);

    expect(report.passed).toBe(false);
    expect(report.failures.join('\n')).toContain('hidden-language-regression');
  });

  it('npm test·빌드·릴리스 경로가 같은 필수 게이트를 실행한다', () => {
    const packageJson = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['test:unit']).toContain('vitest run');
    expect(packageJson.scripts.test).toContain('test:unit');
    expect(packageJson.scripts['search:quality-gate']).toBe(
      'vitest run src/rag/search-quality-gate.test.ts',
    );
    expect(packageJson.scripts.build).toContain(
      'npm run wasm:build && npm run search:quality-gate',
    );
    expect(packageJson.scripts['security:full']).toContain('npm run test');
  });
});

function conceptExpansion(row: QualityCase) {
  const terms = LANGUAGES.map((language) => CONCEPTS[row.conceptIndex].terms[language]);
  return (facets: Parameters<NonNullable<LexicalSearchSourceOptions['expandQuery']>>[0]) =>
    Promise.resolve(Object.fromEntries(facets.map((facet) => [facet.id, terms])));
}

function createDocuments(row: QualityCase): CaseDocuments {
  const concept = CONCEPTS[row.conceptIndex];
  const root = `Synthetic/Parallel/${row.id}`;
  const gold = Object.fromEntries(
    LANGUAGES.map((language) => [
      language,
      makeDocument(
        root,
        `gold-${language}`,
        language,
        `${concept.terms[language]} ${concept.terms[language]}: synthetic ${language} reference note.`,
      ),
    ]),
  ) as Record<Language, SyntheticDocument>;
  // 방해 문서는 다른 개념의 키워드만 반복해 질의 확장이 현재 개념 밖으로 넓어지지 않게 합니다.
  const otherConcept = CONCEPTS[(row.conceptIndex + 1) % CONCEPTS.length];
  const distractors = LANGUAGES.filter((language) => language !== row.queryLanguage).map(
    (language) => {
      const term = otherConcept.terms[language];
      return makeDocument(
        root,
        `literal-${language}`,
        language,
        `${term} ${term} ${term} ${term} ${term}: unrelated table of font names and box numbers.`,
      );
    },
  );
  return {
    gold,
    distractors,
    neutral: {
      id: `${root}/neutral.md`,
      language: 'neutral',
      text: 'The annual archive calendar uses blue labels for archived folders.',
    },
  };
}

function makeDocument(
  root: string,
  suffix: string,
  language: Language,
  text: string,
): SyntheticDocument {
  return { id: `${root}/${suffix}.md`, language, text };
}

function goldDocumentIds(documents: CaseDocuments): readonly string[] {
  return LANGUAGES.map((language) => documents.gold[language].id);
}

function documentList(documents: CaseDocuments): readonly SyntheticDocument[] {
  return [...LANGUAGES.map((language) => documents.gold[language]), ...documents.distractors, documents.neutral];
}

async function createService(
  documents: CaseDocuments,
): Promise<{ service: LexicalIndexService; host: MemoryLexicalHost }> {
  const host = new MemoryLexicalHost(`SuperpowerInsideSyntheticQualityGate-${crypto.randomUUID()}`);
  for (const document of documentList(documents)) host.put(document);
  const service = new LexicalIndexService(host);
  expect(await service.whenReady()).toBe(true);
  return { service, host };
}

async function collectServiceSource(
  service: LexicalIndexService,
  row: QualityCase,
  expandQuery?: LexicalSearchSourceOptions['expandQuery'],
) {
  return collectLexicalSearchSource({
    app: {} as App,
    service,
    settings,
    question: row.query,
    query: row.query,
    ...(expandQuery ? { expandQuery } : {}),
  });
}

async function runReview(
  service: LexicalIndexService,
  row: QualityCase,
  documents: CaseDocuments,
  expandQuery?: LexicalSearchSourceOptions['expandQuery'],
) {
  const source = await collectServiceSource(service, row, expandQuery);
  if (!source) throw new Error(`${row.id}: lexical 검색 소스가 null을 반환했습니다.`);
  const indexedPaths = await source.getIndexedPaths();
  const fixtures = createVaultFixtures(documents);
  return reviewIndexedVault({
    question: row.query,
    indexedPaths: source.reviewPaths ?? indexedPaths,
    discoveryPaths: indexedPaths,
    scopes: [],
    documentScope: 'all',
    executionMode: 'engine-only',
    corpus: fixtures.corpus,
    candidates: source.candidates,
    discoveryCandidates: source.discoveryCandidates,
    candidatesState: source.candidatesState,
    inventory: source.inventory,
    matchInventory: source.matchInventory,
    searchPlan: source.searchPlan,
    queryVariants: source.queryVariants,
    exhaustiveReview: source.exhaustiveReview,
    rankFollowup: source.rankFollowup,
    getFollowupPaths: () => Promise.resolve(indexedPaths),
    sourceReader: fixtures.sourceReader,
    revisionReader: fixtures.revisionReader,
    provider: {
      streamChat: () => Promise.reject(new Error('provider must not be called')),
    },
    isCurrent: () => true,
  });
}

async function collectRankedPaths(
  service: LexicalIndexService,
  row: QualityCase,
  documents: CaseDocuments,
  expandQuery?: LexicalSearchSourceOptions['expandQuery'],
): Promise<readonly string[]> {
  const result = await runReview(service, row, documents, expandQuery);
  const ranked = result.dossier.evidence.map((item) => item.path);
  return [...new Set(ranked)];
}

async function selectFinalEvidence(
  service: LexicalIndexService,
  row: QualityCase,
  documents: CaseDocuments,
  expandQuery?: LexicalSearchSourceOptions['expandQuery'],
) {
  const result = await runReview(service, row, documents, expandQuery);
  if (!result) throw new Error(`${row.id}: 최종 원문 근거 검색이 null을 반환했습니다.`);
  return result;
}

function createVaultFixtures(documents: CaseDocuments) {
  const entries = documentList(documents).map((document) => ({
    id: `${document.id}::0`,
    vector: [] as number[],
    metadata: {
      filePath: document.id,
      startLine: 1,
      endLine: document.text.split('\n').length,
      text: document.text,
      contentHash: `hash:${document.text.length}`,
      chunkHash: `hash:${document.text.length}`,
      sourceMtime: 1,
      sourceSize: document.text.length,
    },
  }));
  const corpus: IndexedVaultCorpus = {
    getEntriesByFilePaths: (paths) =>
      Promise.resolve(entries.filter((entry) => paths.includes(entry.metadata.filePath))),
    getFileIndexRecords: () =>
      Promise.resolve(
        entries.map((entry) => ({
          filePath: entry.metadata.filePath,
          contentHash: entry.metadata.contentHash,
          sourceMtime: entry.metadata.sourceMtime,
          sourceSize: entry.metadata.sourceSize,
          vectorCount: 1,
          updated: 1,
        })),
      ),
  };
  const byPath = new Map(documentList(documents).map((document) => [document.id, document.text]));
  const sourceReader = (path: string) => {
    const text = byPath.get(path);
    if (text === undefined) return Promise.resolve({ revision: null, text: null });
    return Promise.resolve({
      revision: `1:${text.length}`,
      text,
      contentHash: `hash:${text.length}`,
    });
  };
  const revisionReader = (path: string) => {
    const text = byPath.get(path);
    return Promise.resolve(text === undefined ? null : `1:${text.length}`);
  };
  return { corpus, sourceReader, revisionReader };
}

function evaluateMandatoryRetrievalGate(cases: readonly GateCase[]): GateReport {
  const rows = cases.map((row): GateRow => {
    const engineRanks = row.goldIds.map((goldId) => rankOf(row.engine.slice(0, row.k), goldId));
    const baselineRanks = row.goldIds.map((goldId) =>
      rankOf(row.baseline.slice(0, row.k), goldId),
    );
    const engineCoverage = coverageAtK(row.engine, row.goldIds, row.k);
    const baselineCoverage = coverageAtK(row.baseline, row.goldIds, row.k);
    const engineMrr = mean(engineRanks.map((rank) => (rank > 0 ? 1 / rank : 0)));
    const baselineMrr = mean(baselineRanks.map((rank) => (rank > 0 ? 1 / rank : 0)));
    return {
      ...row,
      engineCoverage,
      baselineCoverage,
      engineMrr,
      baselineMrr,
      passed: engineCoverage === 1 && engineMrr > baselineMrr,
    };
  });
  const failures = rows
    .filter((row) => !row.passed)
    .map(
      (row) =>
        `${row.id}: missing ${row.goldIds.length - Math.round(row.engineCoverage * row.goldIds.length)}/${row.goldIds.length} gold in top-${row.k}; engine coverage=${row.engineCoverage.toFixed(2)}, baseline coverage=${row.baselineCoverage.toFixed(2)}`,
    );
  return {
    passed: failures.length === 0,
    rows,
    failures,
    engineMeanMrr: mean(rows.map((row) => row.engineMrr)),
    baselineMeanMrr: mean(rows.map((row) => row.baselineMrr)),
  };
}

function coverageAtK(
  ids: readonly string[],
  goldIds: readonly string[],
  k: number,
): number {
  if (goldIds.length === 0) return 0;
  const top = new Set(ids.slice(0, Math.max(0, k)));
  return goldIds.filter((id) => top.has(id)).length / goldIds.length;
}

function rankOf(ids: readonly string[], goldId: string): number {
  const index = ids.indexOf(goldId);
  return index < 0 ? 0 : index + 1;
}

function mean(values: readonly number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((total, value) => total + value, 0) / values.length;
}
