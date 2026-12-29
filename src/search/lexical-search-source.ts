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
  planIndexedQueryTermsRust,
  planIndexedSearchQueriesRust,
  planNativeVaultFilteredIndicesRust,
  scopeIndexedDiscoveryRust,
  scriptProfileRust,
  tokenizeRust,
  type IndexedSearchPlan,
  type RustIndexedEvidenceFilters,
  type RustIndexedSearchFacet,
  type RustLexicalFacetRequest,
  type RustLexicalSearchResponse,
  type RustLexicalTermInventory,
  type RustLexicalTermRequest,
} from '../core/rust-core';
import type { FileIndexRecord, PassageEntry } from '../core/corpus-types';
import type { SuperpowerInsideSettings } from '../settings';
import { appLogger } from '../utils/logger';
import { getSearchPreparedContentVerdict, isSearchFileMetadataExcluded } from '../utils/vault';
import type { IndexedEvidenceSourceSnapshot, IndexedSearchSource } from './engine-adapter';
import { createVaultRevisionReader, createVaultSourceReader } from './vault-source-readers';
import type { QueryExpansionMap, QueryExpansionScope } from '../agent/query-expansion';
import { boundMatchInventory } from './match-inventory';

const REVIEW_PATH_LIMIT = 96;
const REVIEW_PATHS_PER_FACET = 8;
const REVIEW_PATHS_PER_EXPANSION_TERM = 2;
const EXPANSION_REVIEW_QUOTA = 24;
const MAX_FACET_TOKENS = 64;
const MAX_QUERY_VARIANTS = 3;
const MAX_EXPANDED_VARIANT_CHARS = 480;
const EXPANSION_PRIMARY_TERM_MIN_WEIGHT = 0.6;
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

  const expansionScope = buildQueryExpansionScope(options.question, scopedPaths, records);
  let expansion: QueryExpansionMap | null = null;
  if (options.expandQuery) {
    try {
      expansion = await options.expandQuery(plan.facets, expansionScope);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      expansion = null;
    }
  }
  options.signal?.throwIfAborted();

  const request = buildLexicalRequest(plan, expansion, expansionScope, scopedPaths);
  const response = request ? await service.search(request) : null;
  const searchFailed = response === null;
  const facetQueryIndex = new Map(plan.facets.map((facet) => [facet.id, facet.queryIndex]));
  const candidates: IndexedEvidenceCandidate[] = [];
  const candidateKeys = new Set<string>();
  const addCandidate = (candidate: IndexedEvidenceCandidate & { queryIndex?: number }) => {
    const key = [
      candidate.path,
      candidate.source,
      candidate.rank,
      candidate.queryIndex ?? '',
      candidate.startLine ?? '',
      candidate.endLine ?? '',
    ].join('\u0000');
    if (candidateKeys.has(key)) return;
    candidateKeys.add(key);
    candidates.push(candidate);
  };
  const discoveryCandidates: IndexedEvidenceCandidate[] = [];
  if (response) {
    const scopedDocuments = response.documents.filter((document) =>
      scopedPathSet.has(document.path),
    );
    const documentRanks = new Map(
      scopedDocuments.map((document, index) => [document.path, index + 1]),
    );
    // 문서 요약은 facet을 합쳐 첫 값만 남기므로, passage별 facet·행 범위를 보존해
    // 비교 주제 양쪽의 귀속과 후보 prior를 같은 문서에서도 모두 전달합니다.
    for (const passage of response.passages ?? []) {
      const rank = documentRanks.get(passage.path);
      if (rank === undefined) continue;
      for (const facetId of passage.facets) {
        const queryIndex = facetQueryIndex.get(facetId);
        if (queryIndex === undefined) continue;
        addCandidate({
          path: passage.path,
          score: passage.score,
          source: 'lexical',
          rank,
          startLine: passage.startLine,
          endLine: passage.endLine,
          queryIndex,
        });
      }
    }
    for (const document of scopedDocuments) {
      const rank = documentRanks.get(document.path) ?? 1;
      const queryIndexes = document.facets
        .map((facetId) => facetQueryIndex.get(facetId))
        .filter((value): value is number => value !== undefined);
      const discoveryQueryIndex = queryIndexes[0];
      discoveryCandidates.push({
        path: document.path,
        score: document.score,
        source: 'lexical',
        rank,
        startLine: document.startLine,
        endLine: document.endLine,
        ...(discoveryQueryIndex !== undefined ? { queryIndex: discoveryQueryIndex } : {}),
      });
      let added = false;
      for (const queryIndex of [...new Set(queryIndexes)]) {
        if (candidates.some((candidate) => candidate.path === document.path && candidate.queryIndex === queryIndex)) {
          added = true;
          continue;
        }
        addCandidate({
          path: document.path,
          score: document.score,
          source: 'lexical',
          rank,
          startLine: document.startLine,
          endLine: document.endLine,
          queryIndex,
        });
        added = true;
      }
      if (!added) {
        addCandidate({
          path: document.path,
          score: document.score,
          source: 'lexical',
          rank,
          startLine: document.startLine,
          endLine: document.endLine,
        });
      }
    }
  }
  const reviewPaths = selectReviewPaths(
    candidates,
    plan,
    response?.inventory.terms ?? [],
    request?.facets ?? [],
  );
  const expandedQueryVariants = request ? buildExpandedQueryVariants(request.facets) : [];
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
    expandedQueryVariants,
    expansionScope,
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
      ...withExpansionIdentities(plan, expansion),
      failedFacetIds: searchFailed ? plan.facets.map((facet) => facet.id) : [],
    },
    revisionReader: createVaultRevisionReader(app),
    sourceReader,
  };
}

function withExpansionIdentities(
  plan: IndexedSearchPlan,
  expansion: QueryExpansionMap | null,
): IndexedSearchPlan {
  if (!expansion) return plan;
  const facets = plan.facets.map((facet) => {
    const groups = (expansion[facet.id] ?? [])
      .map((term) => term.normalize('NFKC').toLowerCase().match(/[\p{Alphabetic}\p{N}_-]+/gu) ?? [])
      .filter((group) => group.length > 0);
    if (groups.length === 0) return facet;
    return {
      ...facet,
      identities: [facet.terms.map((term) => term.normalize('NFKC').toLowerCase()), ...groups],
    };
  });
  return { ...plan, facets };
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
  scope: QueryExpansionScope,
  allowedPaths: readonly string[],
): Parameters<LexicalIndexService['search']>[0] | null {
  const effectiveExpansion: Record<string, readonly string[]> = {};
  for (const facet of plan.facets) {
    const specific = expansion?.[facet.id] ?? [];
    const shared = facet.kind === 'question' ? [] : (expansion?.question ?? []);
    if (specific.length > 0 || shared.length > 0) {
      effectiveExpansion[facet.id] = [...specific, ...shared];
    }
  }
  const planned = planIndexedQueryTermsRust({
    facets: plan.facets.slice(0, 16).map((facet) => ({
      id: facet.id,
      query: facet.query,
      terms: facet.terms,
    })),
    ...(Object.keys(effectiveExpansion).length > 0 ? { expansion: effectiveExpansion } : {}),
    scope: scope.documentCounts,
  });
  if (!planned) return null;
  const facets: RustLexicalFacetRequest[] = [];
  for (const facet of planned.facets) {
    const sourceFacet = plan.facets.find((item) => item.id === facet.id);
    const phrases = extractQuotedPhrases(sourceFacet?.query ?? '');
    const terms: RustLexicalTermRequest[] = facet.terms.map((term) => ({
      term: term.term,
      weight: term.weight,
      expanded: term.expanded,
    }));
    if (terms.length === 0 && phrases.length === 0) continue;
    facets.push({
      id: facet.id,
      weight: 1,
      terms,
      ...(phrases.length > 0 ? { phrases } : {}),
    });
  }
  if (facets.length === 0) return null;
  return {
    facets,
    allowedPaths: [...allowedPaths],
    limit: REVIEW_PATH_LIMIT,
  };
}

/** 검증된 확장 전체 토큰만 증거 평가용 질의 변형으로 묶습니다. */
function buildExpandedQueryVariants(facets: readonly RustLexicalFacetRequest[]): string[] {
  const variants: string[] = [];
  for (const facet of facets) {
    const tokens: string[] = [];
    let length = 0;
    for (const term of facet.terms ?? []) {
      if (
        !term.expanded ||
        (term.weight ?? 0) + 1e-9 < EXPANSION_PRIMARY_TERM_MIN_WEIGHT ||
        term.term.length === 0
      ) {
        continue;
      }
      const nextLength = length + (tokens.length > 0 ? 1 : 0) + term.term.length;
      if (nextLength > MAX_EXPANDED_VARIANT_CHARS) break;
      tokens.push(term.term);
      length = nextLength;
    }
    if (tokens.length === 0) continue;
    variants.push(tokens.join(' '));
    if (variants.length >= MAX_QUERY_VARIANTS) break;
  }
  return variants;
}

/** 후보 수집의 번역 변형과 긴 질문 분할 변형을 증거 평가 예산 안에서 합칩니다. */
export function combineEvidenceQueryVariants(
  expandedVariants: readonly string[] | undefined,
  longVariants: readonly string[] | undefined,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const group of [expandedVariants ?? [], longVariants ?? []]) {
    for (const raw of group) {
      const variant = raw.trim();
      if (!variant) continue;
      const key = variant.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(variant);
      if (result.length >= MAX_QUERY_VARIANTS) return result;
    }
  }
  return result;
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
  inventoryTerms: readonly RustLexicalTermInventory[] = [],
  requestFacets: readonly RustLexicalFacetRequest[] = [],
): string[] {
  const selected: string[] = [];
  const seen = new Set<string>();
  const candidatePaths = new Set(candidates.map((candidate) => candidate.path));
  const inventoryByTerm = new Map(inventoryTerms.map((entry) => [entry.term, entry]));
  for (const facet of requestFacets) {
    for (const term of facet.terms ?? []) {
      if (
        !term.expanded ||
        (term.weight ?? 0) + 1e-9 < EXPANSION_PRIMARY_TERM_MIN_WEIGHT
      ) {
        continue;
      }
      let added = 0;
      for (const source of inventoryByTerm.get(term.term)?.sources ?? []) {
        if (
          added >= REVIEW_PATHS_PER_EXPANSION_TERM ||
          selected.length >= EXPANSION_REVIEW_QUOTA ||
          selected.length >= REVIEW_PATH_LIMIT
        ) {
          break;
        }
        if (seen.has(source.path) || !candidatePaths.has(source.path)) continue;
        seen.add(source.path);
        selected.push(source.path);
        added += 1;
      }
      if (selected.length >= EXPANSION_REVIEW_QUOTA || selected.length >= REVIEW_PATH_LIMIT) break;
    }
    if (selected.length >= EXPANSION_REVIEW_QUOTA || selected.length >= REVIEW_PATH_LIMIT) break;
  }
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
  return boundMatchInventory(
    response.inventory.terms.map((entry) => ({
      query: entry.term,
      totalDocuments: entry.documents,
      totalChunks: entry.passages,
      totalOccurrences: entry.occurrences,
      documents: (entry.sources ?? []).map((source) => ({
        sourcePath: source.path,
        occurrences: source.occurrences,
      })),
    })),
  ) ?? [];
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
