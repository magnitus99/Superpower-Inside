import type { SearchIndexingFailureStage } from './indexing-progress';

/** 현행 lexical 색인의 파일 단위 현황입니다. */
export interface SearchStatusSummary {
  totalCandidates: number;
  indexedDocuments: number;
  failedDocuments: number;
  unreadableDocuments: number;
  deferredDocuments: number;
  lastError: string | null;
  lastErrorStage: SearchIndexingFailureStage | null;
  lastCalculatedAt: number;
}

type SearchDocumentCounts = Pick<
  SearchStatusSummary,
  'totalCandidates' | 'indexedDocuments' | 'failedDocuments' | 'unreadableDocuments' | 'deferredDocuments'
>;

/** 아직 색인되지 않은 후보 문서 수입니다. 백그라운드 대기와 미처리 후보를 함께 셉니다. */
export function getPendingSearchDocuments(status: SearchDocumentCounts): number {
  return Math.max(
    status.deferredDocuments,
    Math.max(
      0,
      status.totalCandidates -
        status.indexedDocuments -
        status.failedDocuments -
        status.unreadableDocuments,
    ),
  );
}

export function isSearchStatusUpToDate(status: SearchDocumentCounts): boolean {
  return (
    status.totalCandidates > 0 &&
    status.indexedDocuments + status.unreadableDocuments === status.totalCandidates &&
    status.failedDocuments === 0 &&
    status.deferredDocuments === 0
  );
}
