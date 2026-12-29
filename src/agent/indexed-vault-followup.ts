import { t } from '../i18n';
import type { ChatMessage, TokenUsage } from '../llm/providers';
import { prepareProviderRequest } from '../llm/request-budget';
import {
  pageIndexedDiscoveryRust,
  planIndexedFollowupRust,
  planModelContextRust,
  planUncoveredMatchQueriesRust,
  scopeIndexedDiscoveryRust,
} from '../core/rust-core';
import { appLogger } from '../utils/logger';
import type { IndexedVaultReviewOptions, IndexedVaultSearchResult } from './indexed-vault-review';

import { parseFacetRetrieval, type RetrievalSubject } from './facet-retrieval';
import type { IndexedSearchPlan } from '../core/rust-core';

const FOLLOWUP_TIMEOUT_MS = 12_000;
const MAX_FOLLOWUP_QUERIES = 3;
const MAX_UNCOVERED_SOURCE_PATHS = 64;
const MAX_UNCOVERED_PROMPT_TERMS = 12;

type FollowupPhase = 'scope' | 'discovery-page' | 'request-budget' | 'provider' | 'plan' | 'scope-recheck' | 'search';
export type FollowupFailure = FollowupPhase | `timeout-${FollowupPhase}` | 'merge';

export interface IndexedFollowupResult {
  failure?: FollowupFailure;
  status: 'skipped' | 'searched' | 'failed';
  search?: IndexedVaultSearchResult;
  queries?: readonly string[];
  enumerate?: boolean;
  rankedPaths?: readonly (readonly string[])[];
  subjects?: RetrievalSubject[];
  /** 순위 검색이 실패해도 색인 인벤토리 상위 출처를 잃지 않게 남기는 결정적 후보 경로입니다. */
  fallbackPaths?: readonly string[];
}

function subjectsFromSearchPlan(plan: IndexedSearchPlan | undefined): RetrievalSubject[] | null {
  if (plan?.mode !== 'comparison') return null;
  const facets = plan.facets.filter((facet) => facet.kind === 'subject').slice(0, 2);
  if (facets.length !== 2) return null;
  const result: RetrievalSubject[] = [];
  for (const facet of facets) {
    const query = facet.query.trim();
    if (!query || query.length > 160 || /[\r\n/\\{}]/u.test(query)) return null;
    const terms = [...new Set(facet.terms.map((term) => term.trim().toLowerCase()).filter(Boolean))].slice(0, 6);
    if (!terms.length || !terms.some((word) => /\p{L}/u.test(word) && word.length >= 2)) return null;
    const groups = [terms];
    for (const identity of facet.identities ?? []) {
      const words = identity.map((term) => term.trim().toLowerCase()).filter(Boolean);
      if (words.length) groups.push(words);
    }
    const identities = [...new Map(groups.map((group) => [group.join(' '), group])).values()];
    let discoveryQuery = identities.map((group) => `"${group.join(' ')}"`).join(' ');
    if (discoveryQuery.length > 160) {
      discoveryQuery = `"${terms.join(' ')}"`;
    }
    result.push({ anchor: query, terms, identities, discoveryQuery, query });
  }
  return result[0].terms.join(' ') === result[1].terms.join(' ') ? null : result;
}

function uncoveredInventoryPlan(
  options: IndexedVaultReviewOptions,
  base: IndexedVaultSearchResult,
): ReturnType<typeof planUncoveredMatchQueriesRust> | null {
  if (!options.matchInventory?.length) return null;
  return planUncoveredMatchQueriesRust({
    question: options.question,
    reviewedPaths: base.coverage.plannedPaths,
    matchInventory: options.matchInventory.map((entry) => ({
      query: entry.query,
      totalDocuments: entry.totalDocuments,
      sourcePaths: entry.documents
        .slice(0, MAX_UNCOVERED_SOURCE_PATHS)
        .map((document) => document.sourcePath),
    })),
  });
}

function isSubjectPlanAttempt(response: string): boolean {
  const trimmed = response.trim();
  let body = trimmed;
  if (trimmed.startsWith('```')) {
    const firstLineEnd = trimmed.indexOf('\n');
    const closing = trimmed.lastIndexOf('```');
    if (firstLineEnd >= 0 && closing > firstLineEnd) {
      body = trimmed.slice(firstLineEnd + 1, closing).trim();
    }
  }
  try {
    const parsed: unknown = JSON.parse(body);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'subjects' in parsed;
  } catch {
    return trimmed.includes('"subjects"');
  }
}

function uncoveredFallbackPaths(
  options: IndexedVaultReviewOptions,
  plan: ReturnType<typeof planUncoveredMatchQueriesRust> | null,
  reviewedPaths: readonly string[],
): string[] {
  if (!plan || !options.matchInventory?.length) return [];
  const wanted = new Set(plan.uncovered.map((row) => row.query));
  if (!wanted.size) return [];
  const reviewed = new Set(reviewedPaths);
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const entry of options.matchInventory) {
    if (!wanted.has(entry.query)) continue;
    for (const document of entry.documents.slice(0, 8)) {
      if (reviewed.has(document.sourcePath) || seen.has(document.sourcePath)) continue;
      seen.add(document.sourcePath);
      paths.push(document.sourcePath);
      if (paths.length >= 16) return paths;
    }
  }
  return paths;
}

function mergeUncoveredQueries(
  primary: readonly string[],
  fallback: readonly string[],
): string[] {
  const result = [...primary];
  const lower = result.map((query) => query.toLocaleLowerCase());
  for (const query of fallback) {
    if (result.length >= MAX_FOLLOWUP_QUERIES) break;
    const key = query.toLocaleLowerCase();
    if (lower.some((existing) => existing === key || existing.includes(key))) continue;
    result.push(query);
    lower.push(key);
  }
  return result;
}

/** 기본 발견을 대체하지 않고 보존한 단서를 바탕으로 한 번만 추가 질의를 실행한다. */
export async function searchIndexedFollowup(
  options: IndexedVaultReviewOptions,
  base: IndexedVaultSearchResult,
  runSearch: (queries: readonly string[], paths: readonly string[], signal?: AbortSignal) => Promise<IndexedVaultSearchResult | null>,
  onUsage?: (usage: TokenUsage) => void,
  onRequest?: () => void,
): Promise<IndexedFollowupResult> {
  if (options.executionMode === 'engine-only') return { status: 'skipped' };
  const { getFollowupPaths, discoveryCandidates, discoveryPaths } = options;
  if (!getFollowupPaths || !discoveryCandidates?.length || !discoveryPaths?.length ||
    options.isCurrent?.() === false) {
    return { status: 'skipped' };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const timerHost = typeof window === 'undefined' ? globalThis : window;
  const expiresAt = performance.now() + FOLLOWUP_TIMEOUT_MS;
  const deadline = timerHost.setTimeout(abort, FOLLOWUP_TIMEOUT_MS);
  const { signal } = controller;
  const check = () => {
    if (performance.now() >= expiresAt) abort();
    signal.throwIfAborted();
  };
  const wait = async <T>(work: Promise<T>): Promise<T> => {
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException('Indexed follow-up aborted.', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      })]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  };
  let phase: FollowupPhase = 'scope';
  let deterministicFallbackPaths: string[] = [];
  const failed = (): IndexedFollowupResult => ({
    status: 'failed',
    failure: signal.aborted ? `timeout-${phase}` : phase,
    ...(deterministicFallbackPaths.length > 0 && options.isCurrent?.() !== false
      ? { fallbackPaths: deterministicFallbackPaths }
      : {}),
  });
  try {
    check();
    const uncoveredPlan = uncoveredInventoryPlan(options, base);
    deterministicFallbackPaths = uncoveredFallbackPaths(
      options,
      uncoveredPlan,
      base.coverage.plannedPaths,
    );
    const allowedPaths = await wait(getFollowupPaths());
    check();
    if (options.isCurrent?.() === false) return { status: 'skipped' };
    // 원장 전체는 로컬에 유지합니다. 계획 모델에는 첫 주소 페이지와 집계만 전달합니다.
    phase = 'discovery-page';
    const page = pageIndexedDiscoveryRust({
      candidates: discoveryCandidates, originalPaths: discoveryPaths,
      originalScopes: options.scopes, allowedPaths, scopes: options.scopes,
      reviewedPaths: base.coverage.plannedPaths,
      selectedPaths: base.evidence.map((item) => item.path), failedPaths: [],
      offset: 0, limit: 96,
    });
    check();
    if (!page) return failed();
    if (!page.items.length) return { status: 'skipped' };
    phase = 'request-budget';
    const budget = options.provider.contextBudget ?? planModelContextRust({});
    if (!budget) return failed();
    const compare = !!options.rankFollowup && options.searchPlan?.mode === 'comparison';
    const allowed = new Set(allowedPaths);
    // Aggregate script signal only. Never send unverified index excerpts to the planner.
    const scripts = { latin: 0, hangul: 0, han: 0, other: 0 };
    for (const item of base.evidence) {
      if (!allowed.has(item.path)) continue;
      const sample = item.quote.slice(0, 1024);
      const latin = /[A-Za-z]/u.test(sample), hangul = /[가-힣]/u.test(sample), han = /\p{Script=Han}/u.test(sample);
      if (latin) scripts.latin++;
      if (hangul) scripts.hangul++;
      if (han) scripts.han++;
      if (!latin && !hangul && !han) scripts.other++;
    }
    const messages: ChatMessage[] = [
      { role: 'system', content: [t('llmEvidenceDataBoundary'), compare ? t('llmIndexedFacetRetrieval') : t('llmIndexedReviewFollowup')].join('\n\n') },
      { role: 'user', content: JSON.stringify({
        question: options.question,
        sourcePassagesByScript: scripts,
        discoveredDocuments: page.summary.discoveredDocuments,
        discovery: page.items.map(({ path, startLine, endLine, state, verification }) => ({ path, startLine, endLine, state, verification })),
        discoveryNextOffset: page.nextOffset,
        ...(options.expansionScope
          ? {
              questionScripts: options.expansionScope.languageHints,
              corpusDocumentsByScript: options.expansionScope.documentCounts,
            }
          : {}),
        ...(uncoveredPlan?.uncovered.length
          ? { uncoveredInventory: uncoveredPlan.uncovered.slice(0, MAX_UNCOVERED_PROMPT_TERMS) }
          : {}),
      }) },
    ];
    const prepared = prepareProviderRequest(messages, undefined, budget.inputBytes);
    let response = '';
    check();
    phase = 'provider';
    onRequest?.();
    check();
    if (options.isCurrent?.() === false) return { status: 'skipped' };
    await wait(options.provider.streamChat(prepared.messages, (chunk) => {
      if (!signal.aborted && response.length <= 8192) response += chunk.content ?? '';
    }, 0.2, undefined, { signal, toolChoice: 'none', onUsage: (usage) => { if (!signal.aborted) onUsage?.(usage); } }));
    check();
    if (options.isCurrent?.() === false) return { status: 'skipped' };
    phase = 'plan';
    const parsedSubjects = compare ? parseFacetRetrieval(options.question, response) : null;
    const plannedSubjects = parsedSubjects ?? (compare && !isSubjectPlanAttempt(response)
      ? subjectsFromSearchPlan(options.searchPlan)
      : null);
    const plan = parsedSubjects
      ? planIndexedFollowupRust(options.question, JSON.stringify({ queries: parsedSubjects.map(s => s.query), enumerate: false }))
      : (!compare ? planIndexedFollowupRust(options.question, response) : null);
    check();
    const fallbackQueries = uncoveredPlan?.queries ?? [];
    let variants: string[] = [];
    const enumerate = plan?.enumerate ?? false;
    let compareSubjects: RetrievalSubject[] | null = null;
    if (compare) {
      if (plannedSubjects) {
        compareSubjects = plannedSubjects;
        variants = [...plannedSubjects.map((subject) => subject.query)];
        if (parsedSubjects && plan && plan.variants.length === parsedSubjects.length &&
          plan.variants.every((query, index) => query === parsedSubjects[index]?.query)) {
          variants = [...plan.variants];
        }
        if (variants.length < MAX_FOLLOWUP_QUERIES) {
          for (const query of fallbackQueries) {
            if (variants.length >= MAX_FOLLOWUP_QUERIES) break;
            if (!variants.some((existing) => existing.toLocaleLowerCase() === query.toLocaleLowerCase())) {
              variants.push(query);
            }
          }
        }
      } else if (!plan || plan.variants.length === 0) {
        if (fallbackQueries.length > 0) {
          variants = mergeUncoveredQueries([], fallbackQueries);
        } else {
          return failed();
        }
      } else {
        variants = mergeUncoveredQueries(fallbackQueries, plan.variants);
      }
    } else if (!plan || plan.variants.length === 0) {
      if (fallbackQueries.length > 0) {
        variants = mergeUncoveredQueries([], fallbackQueries);
      } else if (!plan) {
        return failed();
      } else {
        return { status: 'skipped', enumerate: plan.enumerate };
      }
    } else {
      variants = mergeUncoveredQueries(fallbackQueries, plan.variants);
    }
    if (!variants.length) return { status: 'skipped', enumerate };
    // 계획 생성 중 바뀐 제외·접근 범위를 검색 직전에 다시 적용한다.
    check();
    phase = 'scope-recheck';
    const livePaths = await wait(getFollowupPaths());
    check();
    if (options.isCurrent?.() === false) return { status: 'skipped' };
    const currentPaths = scopeIndexedDiscoveryRust({
      originalPaths: discoveryPaths, originalScopes: options.scopes,
      allowedPaths: livePaths, scopes: options.scopes,
    });
    check();
    if (!currentPaths) return failed();
    if (!currentPaths.length) return { status: 'skipped' };
    // 신호를 받지 않는 corpus 읽기의 소유권은 source가 정착까지 보존합니다. 늦은 결과는 병합하지 않습니다.
    phase = 'search';
    if (options.rankFollowup) {
      if (
        compareSubjects &&
        (variants.length < compareSubjects.length ||
          compareSubjects.some((subject, index) => subject.query !== variants[index]))
      ) {
        return failed();
      }
      const rankedQueries = compareSubjects
        ? [
            ...compareSubjects.map((subject) => subject.discoveryQuery),
            ...variants.slice(compareSubjects.length),
          ]
        : variants;
      const ranked = await wait(options.rankFollowup(rankedQueries, currentPaths, signal));
      check();
      if (!ranked || ranked.length !== variants.length || options.isCurrent?.() === false) {
        return failed();
      }
      const allowed = new Set(currentPaths);
      const rankedPaths = ranked.map((group) =>
        group.filter((path) => allowed.has(path)).slice(0, 8),
      );
      const rankedSet = new Set(rankedPaths.flat());
      const fallbackPaths = deterministicFallbackPaths.filter(
        (path) => allowed.has(path) && !rankedSet.has(path),
      );
      return {
        status: 'searched',
        queries: variants,
        enumerate,
        rankedPaths,
        ...(fallbackPaths.length ? { fallbackPaths } : {}),
        ...(compareSubjects ? { subjects: compareSubjects } : {}),
      };
    }
    const search = await wait(runSearch(variants, currentPaths, signal));
    check();
    if (options.isCurrent?.() === false) return { status: 'skipped' };
    return search
      ? { status: 'searched', search, queries: variants, enumerate }
      : { ...failed(), enumerate };
  } catch {
    options.signal?.throwIfAborted();
    if (signal.aborted) return failed();
    appLogger.warn('Follow-up search unavailable; retaining the base evidence.', {
      source: 'chat.indexed-followup',
    });
    return failed();
  } finally {
    timerHost.clearTimeout(deadline);
    options.signal?.removeEventListener('abort', abort);
  }
}
