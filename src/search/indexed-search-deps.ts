import type { App } from 'obsidian';
import type {
  IndexedEvidenceCandidate,
  IndexedEvidenceInventory,
} from '../agent/indexed-vault-review';
import type { QueryExpansionMap, QueryExpansionScope } from '../agent/query-expansion';
import type { LexicalIndexService } from '../core/lexical-index-service';
import type { RustIndexedEvidenceFilters, RustIndexedSearchFacet } from '../core/rust-core';
import type { SuperpowerInsideSettings } from '../settings';
import type { IndexedSearchSource } from './engine-adapter';
import { collectLexicalSearchSource } from './lexical-search-source';

export { createVaultRevisionReader, createVaultSourceReader } from './vault-source-readers';

/** 플러그인이 검색 화면과 채팅에 같은 방식으로 넘기는 검색 의존성. */
export interface IndexedSearchDepsHost {
  app: App;
  lexicalIndexService: LexicalIndexService | null;
  settings: Pick<SuperpowerInsideSettings, 'rag' | 'chat'>;
  getCurrentSettings?: () => Pick<SuperpowerInsideSettings, 'rag' | 'chat'>;
  expandQuery?: (
    facets: readonly RustIndexedSearchFacet[],
    scope?: QueryExpansionScope,
  ) => Promise<QueryExpansionMap | null>;
}

/** 단일 lexical 색인에서 검색 근거를 수집하는 얇은 위임 래퍼입니다. */
export async function collectIndexedSearchSource(
  host: IndexedSearchDepsHost,
  query: string,
  signal?: AbortSignal,
  question = query,
  _forceRefreshSources = true,
  _semanticTimeoutMs?: number,
  loadQueryVariants?: () => Promise<readonly string[]>,
  restriction?: { scopes: readonly string[]; filters?: RustIndexedEvidenceFilters },
): Promise<IndexedSearchSource | null> {
  const service = host.lexicalIndexService;
  if (!service) return null;
  const queryVariants = loadQueryVariants ? await loadQueryVariants() : undefined;
  return collectLexicalSearchSource({
    app: host.app,
    service,
    settings: host.settings,
    ...(host.getCurrentSettings ? { getCurrentSettings: host.getCurrentSettings } : {}),
    question,
    query,
    ...(signal ? { signal } : {}),
    ...(restriction ? { restriction } : {}),
    ...(queryVariants ? { queryVariants } : {}),
    ...(host.expandQuery ? { expandQuery: host.expandQuery } : {}),
  });
}

export type {
  IndexedEvidenceCandidate,
  IndexedEvidenceInventory,
  IndexedSearchSource,
};
