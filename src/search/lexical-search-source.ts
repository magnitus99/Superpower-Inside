import { TFile, getAllTags, type App } from 'obsidian';
import type {
  IndexedEvidenceCandidate,
  IndexedEvidenceInventory,
  IndexedMatchCount,
  IndexedVaultCorpus,
} from '../agent/indexed-vault-review';
import { createContentHash } from '../core/hash';
import { isIndexedLexicalRecordStatus } from '../core/lexical-index-service';
import type { LexicalFileRecord, LexicalIndexService } from '../core/lexical-index-service';
import { isFastTextFile } from '../core/obsidian-lexical-index-host';
import {
  planIndexedSearchQueriesRust,
  planNativeVaultFilteredIndicesRust,
  scopeIndexedDiscoveryRust,
  scriptProfileRust,
  tokenizeRust,
  type IndexedSearchPlan,
  type RustIndexedEvidenceFilters,
  type RustIndexedSearchFacet,
  type RustLexicalSearchResponse,
} from '../core/rust-core';
import type { FileIndexRecord, PassageEntry } from '../core/corpus-types';
import type { SuperpowerInsideSettings } from '../settings';
import { appLogger } from '../utils/logger';
import { getSearchPreparedContentVerdict, isSearchFileMetadataExcluded } from '../utils/vault';
import type { IndexedEvidenceSourceSnapshot, IndexedSearchSource } from './engine-adapter';
import { createVaultRevisionReader, createVaultSourceReader } from './vault-source-readers';
import type { QueryExpansionMap, QueryExpansionScope } from '../agent/query-expansion';

const REVIEW_PATH_LIMIT = 96;
const REVIEW_PATHS_PER_FACET = 8;
const MAX_FACET_TOKENS = 64;
const MAX_QUERY_VARIANTS = 3;
const EXPANSION_TERM_WEIGHT = 0.6;
const ATOMIC_IDENTIFIER_MIN_LENGTH = 20;

export interface LexicalSearchRestriction {
  scopes: readonly string[];
  filters?: RustIndexedEvidenceFilters;
}

export interface LexicalSearchSourceOptions {
  app: App;
  service: LexicalIndexService;
  settings: Pick<SuperpowerInsideSettings, 'rag' | 'chat'>;
  getCurrentSettings?: () => Pick<SuperpowerInsideSettings, 'rag' | 'chat'>;
  question: string;
  query: string;
  signal?: AbortSignal;
  restriction?: LexicalSearchRestriction;
  queryVariants?: readonly string[];
  expandQuery?: (
    facets: readonly RustIndexedSearchFacet[],
    scope?: QueryExpansionScope,
  ) => Promise<QueryExpansionMap | null>;
}

/**
 * 새 단일 lexical index에서 검색 근거 소스를 수집합니다.
 * 후보·인벤토리·검증 corpus 어댑터를 기존 vault-evidence 검토 흐름이 소비할 수 있는 형태로 제공합니다.
 */
export async function collectLexicalSearchSource(
  options: LexicalSearchSourceOptions,
): Promise<IndexedSearchSource | null> {
  options.signal?.throwIfAborted();
  const { app, service } = options;
  const records = new Map(service.getRecords().map((record) => [record.path, record]));
  const allIndexedPaths = service.getIndexedPaths();
  if (allIndexedPaths.length === 0 && service.getStatus().state !== 'ready') {
    return null;
  }
  const scopedPaths = scopePaths(app, allIndexedPaths, options.restriction);
  const scopedPathSet = new Set(scopedPaths);
  const liveSettings = () => options.getCurrentSettings?.() ?? options.settings;

  const baseSourceReader = createVaultSourceReader(app, true);
  const sourceCache = new Map<string, Promise<IndexedEvidenceSourceSnapshot>>();
  const readSource = async (
    path: string,
    signal?: AbortSignal,
  ): Promise<IndexedEvidenceSourceSnapshot> => {
    const unavailable = { revision: null, text: null };
    if (!scopedPathSet.has(path)) return unavailable;
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return unavailable;
    const settings = liveSettings();
    if (isSearchFileMetadataExcluded(app.vault, file, settings.rag, settings.chat))
      return unavailable;
    const source = isFastTextFile(file)
      ? await readCurrentTextSource(app, file, path, signal)
      : await baseSourceReader(path, signal);
    if (source.text === null) return source;
    if (app.vault.getAbstractFileByPath(path) !== file || file.path !== path) return unavailable;
    const verdict = getSearchPreparedContentVerdict(
      app.vault,
      file,
      source.text,
      settings.rag,
      settings.chat,
    );
    if (verdict.kind !== 'candidate') return unavailable;
    return source;
  };
  const sourceReader: NonNullable<IndexedSearchSource['sourceReader']> = (path, signal) => {
    let pending = sourceCache.get(path);
    if (!pending) {
      pending = readSource(path, signal);
      sourceCache.set(path, pending);
    }
    return pending;
  };

  const plan = planIndexedSearchQueriesRust({
    question: options.question,
    scoringQuestion: options.query,
    scopes: [],
  });
  if (!plan) {
    return {
      corpus: createLexicalVaultCorpus(app, service, records, sourceReader),
      getIndexedPaths: () => Promise.resolve(scopedPaths),
      candidatesState: 'unavailable',
      revisionReader: createVaultRevisionReader(app),
      sourceReader,
    };
  }

  let expansion: QueryExpansionMap | null = null;
  if (options.expandQuery) {
    try {
      expansion = await options.expandQuery(
        plan.facets,
        buildQueryExpansionScope(options.question, scopedPaths, records),
      );
    } catch (error) {
      if (options.signal?.aborted) throw error;
      expansion = null;
    }
  }
  options.signal?.throwIfAborted();

  const request = buildLexicalRequest(plan, expansion, scopedPaths);
  const response = request ? await service.search(request) : null;
  const searchFailed = response === null;
  const facetQueryIndex = new Map(plan.facets.map((facet) => [facet.id, facet.queryIndex]));
  const candidates: IndexedEvidenceCandidate[] = [];
  const discoveryCandidates: IndexedEvidenceCandidate[] = [];
  if (response) {
    for (const [index, document] of response.documents.entries()) {
      if (!scopedPathSet.has(document.path)) continue;
      const queryIndex = document.facets
        .map((facetId) => facetQueryIndex.get(facetId))
        .find((value): value is number => value !== undefined);
      const candidate: IndexedEvidenceCandidate & { queryIndex?: number } = {
        path: document.path,
        score: document.score,
        source: 'lexical',
        rank: index + 1,
        startLine: document.startLine,
        endLine: document.endLine,
        ...(queryIndex !== undefined ? { queryIndex } : {}),
      };
      discoveryCandidates.push(candidate);
      candidates.push(candidate);
    }
  }
  const reviewPaths = selectReviewPaths(candidates, plan);
  const reviewPathSet = new Set(reviewPaths);
  const reviewCandidates = candidates.filter((candidate) => reviewPathSet.has(candidate.path));
  const matchInventory = response ? toMatchInventory(response) : undefined;
  const serviceStatus = service.getStatus();
  const inventory: IndexedEvidenceInventory = {
    indexedCount: scopedPaths.length,
    unreviewedCount: 0,
    notIndexedCount: Math.max(
      0,
      serviceStatus.failedDocuments +
        serviceStatus.unreadableDocuments +
        serviceStatus.deferredDocuments,
    ),
  };
  const corpus = createLexicalVaultCorpus(app, service, records, sourceReader);
  appLogger.debug('Lexical search source collected.', {
    source: 'search.lexical',
    data: {
      indexedPaths: scopedPaths.length,
      documents: candidates.length,
      reviewPaths: reviewPaths.length,
      expanded: expansion !== null,
      failed: searchFailed,
    },
  });
  return {
    corpus,
    queryVariants: options.queryVariants?.slice(0, MAX_QUERY_VARIANTS),
    rankFollowup: createRankFollowup(service, scopedPathSet),
    getIndexedPaths: () => Promise.resolve(scopedPaths),
    candidates: reviewCandidates,
    discoveryCandidates,
    reviewPaths,
    exhaustiveReview: !searchFailed,
    candidatesState: searchFailed ? 'unavailable' : 'ready',
    inventory,
    ...(matchInventory ? { matchInventory } : {}),
    searchPlan: {
      ...plan,
      failedFacetIds: searchFailed ? plan.facets.map((facet) => facet.id) : [],
    },
    revisionReader: createVaultRevisionReader(app),
    sourceReader,
  };
}

function buildQueryExpansionScope(
  question: string,
  scopedPaths: readonly string[],
  records: ReadonlyMap<string, LexicalFileRecord>,
): QueryExpansionScope {
  const languageHints: string[] = [];
  const questionProfile = scriptProfileRust(question);
  if (questionProfile) {
    for (const script of ['latin', 'hangul', 'han', 'other'] as const) {
      if (questionProfile[script]) languageHints.push(script);
    }
  }
  const documentCounts = { latin: 0, hangul: 0, han: 0, other: 0 };
  let documentCount = 0;
  for (const path of scopedPaths) {
    const record = records.get(path);
    if (!record || !isIndexedLexicalRecordStatus(record.status)) continue;
    documentCount += 1;
    if (!record.scripts) continue;
    for (const script of ['latin', 'hangul', 'han', 'other'] as const) {
      if (record.scripts[script]) documentCounts[script] += 1;
    }
  }
  return { languageHints, documentCount, documentCounts };
}

function scopePaths(
  app: App,
  paths: readonly string[],
  restriction: LexicalSearchRestriction | undefined,
): string[] {
  const scopes = restriction?.scopes ?? [];
  const scoped =
    scopes.length > 0
      ? (scopeIndexedDiscoveryRust({
          originalPaths: paths,
          allowedPaths: paths,
          originalScopes: scopes,
          scopes,
        }) ?? [...paths])
      : [...paths];
  const filters = restriction?.filters;
  if (!filters) return scoped;
  let filtered = scoped;
  if (filters.pathPrefixes && filters.pathPrefixes.length > 0) {
    const prefixes = filters.pathPrefixes.map((prefix) => prefix.replace(/\/+$/u, ''));
    filtered = filtered.filter((path) =>
      prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
    );
  }
  if (filters.extensions && filters.extensions.length > 0) {
    const extensions = new Set(
      filters.extensions.map((extension) => extension.replace(/^\./u, '').toLowerCase()),
    );
    filtered = filtered.filter((path) => {
      const dot = path.lastIndexOf('.');
      if (dot <= path.lastIndexOf('/')) return false;
      return extensions.has(path.slice(dot + 1).toLowerCase());
    });
  }
  if ((!filters.tags || filters.tags.length === 0) && filters.modifiedAfter === undefined) {
    return filtered;
  }
  const files = filtered.flatMap((path) => {
    const file = app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? [file] : [];
  });
  const rows = files.map((file) => {
    const cache = app.metadataCache?.getFileCache?.(file) ?? null;
    return {
      modifiedAt: file.stat.mtime,
      tags: cache ? (getAllTags(cache) ?? []) : [],
      properties: cache?.frontmatter ?? {},
    };
  });
  const indices = planNativeVaultFilteredIndicesRust(rows, {
    tags: filters.tags ? [...filters.tags] : undefined,
    modifiedAfter: filters.modifiedAfter,
  });
  if (!indices) return scoped;
  return indices.flatMap((index) => (files[index] ? [files[index].path] : []));
}

function buildLexicalRequest(
  plan: IndexedSearchPlan,
  expansion: QueryExpansionMap | null,
  allowedPaths: readonly string[],
): Parameters<LexicalIndexService['search']>[0] | null {
  const facets = plan.facets.slice(0, 16).flatMap((facet) => {
    const expandedTerms = [
      ...(expansion?.[facet.id] ?? []),
      ...(facet.kind === 'question' ? [] : (expansion?.question ?? [])),
    ];
    const terms = buildFacetTerms(facet, expandedTerms);
    const phrases = extractQuotedPhrases(facet.query);
    if (terms.length === 0 && phrases.length === 0) return [];
    return [
      {
        id: facet.id,
        weight: 1,
        terms,
        ...(phrases.length > 0 ? { phrases } : {}),
      },
    ];
  });
  if (facets.length === 0) return null;
  return {
    facets,
    allowedPaths: [...allowedPaths],
    limit: REVIEW_PATH_LIMIT,
  };
}

function buildFacetTerms(
  facet: RustIndexedSearchFacet,
  expandedTerms: readonly string[],
): { term: string; weight: number; expanded?: boolean }[] {
  const seen = new Map<string, number>();
  const add = (token: string, weight: number): void => {
    if (!token) return;
    const current = seen.get(token);
    if (current === undefined || weight > current) seen.set(token, weight);
  };
  const baseTokens = filterIdentifierFragments(
    facet.terms.length > 0
      ? facet.terms.flatMap((term) => tokenizeRust(term) ?? [term.toLowerCase()])
      : (tokenizeRust(facet.query) ?? []),
  );
  for (const token of baseTokens) {
    if (seen.size >= MAX_FACET_TOKENS) break;
    add(token, 1);
  }
  for (const term of expandedTerms) {
    if (seen.size >= MAX_FACET_TOKENS) break;
    const tokens = filterIdentifierFragments(tokenizeRust(term) ?? [term.toLowerCase()]);
    for (const token of tokens) {
      if (seen.size >= MAX_FACET_TOKENS) break;
      if (!seen.has(token)) add(token, EXPANSION_TERM_WEIGHT);
    }
  }
  return [...seen.entries()].map(([term, weight]) => ({
    term,
    weight,
    ...(weight < 1 ? { expanded: true } : {}),
  }));
}

/**
 * 긴 혼합 ASCII 식별자 하나에서 파생된 짧은 run 조각을 질의에서 제외합니다.
 * 전체 식별자가 우연한 숫자·문자 조각으로 무관 문서에 매칭되는 것을 막습니다.
 */
function filterIdentifierFragments(tokens: readonly string[]): string[] {
  const atomic = tokens.filter(
    (token) =>
      token.length >= ATOMIC_IDENTIFIER_MIN_LENGTH &&
      /^[a-z0-9]+$/u.test(token) &&
      /[a-z]/u.test(token) &&
      /[0-9]/u.test(token),
  );
  if (atomic.length === 0) return [...tokens];
  return tokens.filter(
    (token) =>
      !atomic.some((identifier) => token.length < identifier.length && identifier.includes(token)),
  );
}

function extractQuotedPhrases(query: string): string[] {
  const phrases: string[] = [];
  const seen = new Set<string>();
  const pattern = /"([^"\n]{2,120})"|“([^”\n]{2,120})”/gu;
  for (const match of query.matchAll(pattern)) {
    const phrase = (match[1] ?? match[2] ?? '').trim();
    if (phrase.length < 2) continue;
    const key = phrase.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    phrases.push(phrase);
    if (phrases.length >= 16) break;
  }
  return phrases;
}

function selectReviewPaths(
  candidates: readonly IndexedEvidenceCandidate[],
  plan: IndexedSearchPlan,
): string[] {
  const selected: string[] = [];
  const seen = new Set<string>();
  const groups = new Map<number, IndexedEvidenceCandidate[]>();
  for (const candidate of candidates) {
    const queryIndex = candidate.queryIndex ?? 0;
    const group = groups.get(queryIndex) ?? [];
    group.push(candidate);
    groups.set(queryIndex, group);
  }
  if (plan.mode === 'comparison') {
    const cursors = new Map<number, number>();
    let addedInRound = true;
    while (selected.length < REVIEW_PATH_LIMIT && addedInRound) {
      addedInRound = false;
      for (const queryIndex of [...groups.keys()].sort((left, right) => left - right)) {
        const group = groups.get(queryIndex) ?? [];
        const cursor = cursors.get(queryIndex) ?? 0;
        const limitPerGroup = Math.max(
          REVIEW_PATHS_PER_FACET,
          Math.floor(REVIEW_PATH_LIMIT / Math.max(1, groups.size)),
        );
        if (cursor >= group.length || cursor >= limitPerGroup) continue;
        const candidate = group[cursor];
        cursors.set(queryIndex, cursor + 1);
        if (!candidate || seen.has(candidate.path)) continue;
        seen.add(candidate.path);
        selected.push(candidate.path);
        addedInRound = true;
        if (selected.length >= REVIEW_PATH_LIMIT) break;
      }
    }
  }
  if (selected.length < REVIEW_PATH_LIMIT) {
    for (const candidate of candidates) {
      if (seen.has(candidate.path)) continue;
      seen.add(candidate.path);
      selected.push(candidate.path);
      if (selected.length >= REVIEW_PATH_LIMIT) break;
    }
  }
  return selected;
}

function toMatchInventory(response: RustLexicalSearchResponse): IndexedMatchCount[] {
  return response.inventory.terms.map((entry) => ({
    query: entry.term,
    totalDocuments: entry.documents,
    totalChunks: entry.passages,
    totalOccurrences: entry.occurrences,
    documents: (entry.sources ?? []).map((source) => ({
      sourcePath: source.path,
      occurrences: source.occurrences,
    })),
  }));
}

function createRankFollowup(
  service: LexicalIndexService,
  scopedPathSet: ReadonlySet<string>,
): NonNullable<IndexedSearchSource['rankFollowup']> {
  return async (queries, paths, signal) => {
    signal.throwIfAborted();
    const allowed = paths.filter((path) => scopedPathSet.has(path));
    if (allowed.length === 0 || queries.length === 0) return null;
    const results: string[][] = [];
    for (const query of queries.slice(0, MAX_QUERY_VARIANTS)) {
      const tokens = filterIdentifierFragments(tokenizeRust(query) ?? [query.toLowerCase()]);
      const terms = [...new Set(tokens)].slice(0, MAX_FACET_TOKENS).map((term) => ({ term }));
      const response = await service.search({
        facets: [{ id: 'followup', terms }],
        allowedPaths: allowed,
        limit: 8,
      });
      signal.throwIfAborted();
      if (!response) return null;
      results.push(response.documents.slice(0, 8).map((document) => document.path));
    }
    return results;
  };
}

async function readCurrentTextSource(
  app: App,
  file: TFile,
  path: string,
  signal?: AbortSignal,
): Promise<IndexedEvidenceSourceSnapshot> {
  try {
    signal?.throwIfAborted();
    const before = await app.vault.adapter.stat(path);
    if (!before) return { revision: null, text: null };
    const text = await app.vault.cachedRead(file);
    signal?.throwIfAborted();
    const after = await app.vault.adapter.stat(path);
    signal?.throwIfAborted();
    const current = app.vault.getAbstractFileByPath(path);
    if (
      !after ||
      before.mtime !== after.mtime ||
      before.size !== after.size ||
      current !== file ||
      file.path !== path ||
      file.stat.mtime !== after.mtime ||
      file.stat.size !== after.size
    ) {
      return { revision: null, text: null, failure: 'changed-during-read' };
    }
    return {
      revision: `${after.mtime}:${after.size}`,
      text,
      contentHash: createContentHash(text),
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return { revision: null, text: null, failure: 'read-failed' };
  }
}

function createLexicalVaultCorpus(
  app: App,
  _service: LexicalIndexService,
  records: ReadonlyMap<string, LexicalFileRecord>,
  sourceReader: NonNullable<IndexedSearchSource['sourceReader']>,
): IndexedVaultCorpus & { getIndexedFilePaths(): Promise<string[]> } {
  const entryCache = new Map<string, Promise<PassageEntry[]>>();
  let recordCache: Promise<readonly FileIndexRecord[]> | null = null;

  const loadEntries = async (path: string): Promise<PassageEntry[]> => {
    const record = records.get(path);
    if (!record || !isIndexedLexicalRecordStatus(record.status)) return [];
    const snapshot = await sourceReader(path);
    if (snapshot.text === null) return [];
    const contentHash = snapshot.contentHash ?? createContentHash(snapshot.text);
    const file = app.vault.getAbstractFileByPath(path);
    const mtime = file instanceof TFile ? file.stat.mtime : record.mtime;
    const size = file instanceof TFile ? file.stat.size : record.size;
    return [
      {
        id: `${path}::${record.contentHash ?? '0'}`,
        metadata: {
          filePath: path,
          heading: record.headings[0],
          title: record.title,
          headings: [...record.headings],
          tags: [...record.tags],
          aliases: [...record.aliases],
          startLine: 1,
          endLine: snapshot.text.split('\n').length,
          text: snapshot.text,
          sourceMtime: mtime,
          sourceSize: size,
          contentHash,
          chunkHash: contentHash,
        },
      },
    ];
  };

  return {
    getIndexedFilePaths: () =>
      Promise.resolve(
        [...records.values()]
          .filter((record) => isIndexedLexicalRecordStatus(record.status))
          .map((record) => record.path),
      ),
    getFileIndexRecords: () => {
      recordCache ??= Promise.resolve(
        [...records.values()]
          .filter((record) => isIndexedLexicalRecordStatus(record.status))
          .map((record) => ({
            filePath: record.path,
            sourceMtime: record.mtime,
            sourceSize: record.size,
            ...(record.contentHash ? { contentHash: record.contentHash } : {}),
            passageCount: 1,
            updated: record.updatedAt,
            hasCompleteMetadata: true,
          })),
      );
      return recordCache;
    },
    getEntriesByFilePaths: (paths) => {
      const unique = [...new Set(paths)];
      return Promise.all(
        unique.map((path) => {
          let pending = entryCache.get(path);
          if (!pending) {
            pending = loadEntries(path);
            entryCache.set(path, pending);
          }
          return pending;
        }),
      ).then((groups) => groups.flat());
    },
  };
}

export type { IndexedEvidenceSourceSnapshot };
