import { describe, expect, it } from 'vitest';
import type { SearchStatusSummary } from './status-summary';
import { getPendingSearchDocuments, isSearchStatusUpToDate } from './status-summary';

function status(override: Partial<SearchStatusSummary> = {}): SearchStatusSummary {
  return {
    totalCandidates: 4000,
    indexedDocuments: 3700,
    failedDocuments: 0,
    unreadableDocuments: 0,
    deferredDocuments: 300,
    lastError: null,
    lastErrorStage: null,
    lastCalculatedAt: 1,
    ...override,
  };
}

describe('검색 색인 현황 계산', () => {
  it('백그라운드 대기와 미처리 후보를 남은 문서 수에 포함한다', () => {
    expect(getPendingSearchDocuments(status())).toBe(300);
    expect(getPendingSearchDocuments(status({ indexedDocuments: 1200 }))).toBe(2800);
    expect(
      getPendingSearchDocuments(status({ indexedDocuments: 4000, deferredDocuments: 0 })),
    ).toBe(0);
    expect(
      getPendingSearchDocuments(
        status({
          totalCandidates: 10,
          indexedDocuments: 8,
          failedDocuments: 1,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(1);
  });

  it('읽을 수 없는 파일은 남은 작업에서 제외하고 최신 상태로 판정한다', () => {
    expect(
      getPendingSearchDocuments(
        status({
          totalCandidates: 10,
          indexedDocuments: 8,
          failedDocuments: 0,
          unreadableDocuments: 2,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(0);
    expect(
      isSearchStatusUpToDate(
        status({
          totalCandidates: 10,
          indexedDocuments: 8,
          unreadableDocuments: 2,
          failedDocuments: 0,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(true);
    expect(
      isSearchStatusUpToDate(
        status({
          totalCandidates: 10,
          indexedDocuments: 8,
          unreadableDocuments: 1,
          failedDocuments: 0,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(false);
    expect(
      isSearchStatusUpToDate(
        status({
          totalCandidates: 10,
          indexedDocuments: 8,
          unreadableDocuments: 1,
          failedDocuments: 1,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(false);
  });

  it('모든 후보가 실패·대기 없이 색인되었을 때만 최신이다', () => {
    expect(isSearchStatusUpToDate(status({ indexedDocuments: 4000, deferredDocuments: 0 }))).toBe(
      true,
    );
    expect(isSearchStatusUpToDate(status({ deferredDocuments: 0 }))).toBe(false);
    expect(
      isSearchStatusUpToDate(
        status({
          indexedDocuments: 3999,
          failedDocuments: 1,
          deferredDocuments: 0,
        }),
      ),
    ).toBe(false);
    expect(
      isSearchStatusUpToDate(
        status({ totalCandidates: 0, indexedDocuments: 0, deferredDocuments: 0 }),
      ),
    ).toBe(false);
  });
});
