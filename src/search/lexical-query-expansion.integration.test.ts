import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import {
  reviewIndexedVault,
  type IndexedVaultCorpus,
} from '../agent/indexed-vault-review';
import { createIndexedSearchPort } from './engine-adapter';
import { collectLexicalSearchSource, type LexicalSearchSourceOptions } from './lexical-search-source';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from '../core/lexical-index-service';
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

describe('한·영·라틴 lexical 질의 확장 통합', () => {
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
    '$id는 질의 확장으로 한국어·영어·라틴어 정답 3개를 모두 검증 근거로 반환한다',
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
        const result = await runReview(service, row, documents, expansion);
        const evidencePaths = new Set(result.dossier.evidence.map((item) => item.path));
        expect(expansionCalls.length).toBeGreaterThan(0);
        expect(expansionCalls[0]?.length ?? 0).toBeGreaterThan(0);
        const goldIds = goldDocumentIds(documents);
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

  it('질의 확장이 없으면 lexical-only 경로는 세 언어 정답을 모두 회수하지 못한다', async () => {
    const row = qualityCases[0];
    const documents = createDocuments(row);
    const { service } = await createService(documents);
    try {
      const baselinePaths = await collectRankedPaths(service, row, documents);
      const goldIds = goldDocumentIds(documents);
      expect(new Set(baselinePaths.slice(0, TOP_K))).not.toEqual(new Set(goldIds));
    } finally {
      service.dispose();
    }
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

function createVaultFixtures(documents: CaseDocuments) {
  const entries = documentList(documents).map((document) => ({
    id: `${document.id}::0`,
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
          passageCount: 1,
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
