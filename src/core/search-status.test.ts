import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import { describeSearchStatus, type SearchStatusSnapshot } from './search-status';

function snapshot(overrides: Partial<SearchStatusSnapshot> = {}): SearchStatusSnapshot {
  return {
    readiness: 'ready',
    keywordIndex: 'ready',
    searchStatus: null,
    indexing: null,
    ...overrides,
  };
}

describe('검색 준비 상태 설명', () => {
  beforeEach(() => {
    setLanguage('ko');
  });

  it('준비 중이면 진행 안내와 같은 설명을 돌려준다', () => {
    const description = describeSearchStatus(
      snapshot({
        readiness: 'preparing',
        indexing: {
          activity: 'indexing',
          completedFiles: 12,
          totalFiles: 40,
          totalFilesKnown: true,
          failedFiles: 0,
          unreadableFiles: 0,
          searchAvailable: false,
          error: null,
          failureStage: null,
        },
      }),
    );

    expect(description.label).toBe(t('chatReadinessSearchIndexing'));
    expect(description.detail).toBe(t('searchSharedUnavailableDetail'));
  });

  it('기존 색인으로 검색 가능한 진행은 기존 색인 안내를 쓴다', () => {
    const description = describeSearchStatus(
      snapshot({
        readiness: 'preparing',
        indexing: {
          activity: 'indexing',
          completedFiles: 36,
          totalFiles: 40,
          totalFilesKnown: true,
          failedFiles: 0,
          unreadableFiles: 0,
          searchAvailable: true,
          error: null,
          failureStage: null,
        },
      }),
    );

    expect(description.detail).toBe(t('searchSharedServingDetail'));
  });

  it('제한 상태면 이유를 남기고, 준비 완료면 근거 문구를 비운다', () => {
    expect(
      describeSearchStatus(snapshot({ readiness: 'degraded', keywordIndex: 'unavailable' })),
    ).toEqual({
      label: t('chatReadinessSearchNotReady'),
      detail: t('chatReadinessSearchNotReadyDetail'),
    });
    expect(describeSearchStatus(snapshot())).toEqual({
      label: t('searchOverviewReady'),
      detail: '',
    });
  });

  it.each(['ko', 'en'] as const)(
    '읽을 수 없는 파일만 남아 종료된 준비 상태는 이유별 개수를 요약한다 (%s)',
    (lang) => {
      setLanguage(lang);
      const status = {
        totalCandidates: 12,
        indexedDocuments: 9,
        failedDocuments: 0,
        unreadableDocuments: 3,
        deferredDocuments: 0,
        lastError: null,
        lastErrorStage: null,
        lastCalculatedAt: 1,
      };
      expect(describeSearchStatus(snapshot({ searchStatus: status }))).toEqual({
        label: t('searchOverviewReady'),
        detail: t('searchStatusUnreadableDetail', { count: 3 }),
      });
      expect(
        describeSearchStatus(
          snapshot({
            searchStatus: {
              ...status,
              indexedDocuments: 8,
              failedDocuments: 1,
            },
          }),
        ).detail,
      ).toBe('');
      expect(
        describeSearchStatus(
          snapshot({
            searchStatus: {
              ...status,
              indexedDocuments: 8,
              deferredDocuments: 1,
            },
          }),
        ).detail,
      ).toBe('');
    },
  );

  it('일시정지 진행은 준비 중·제한·준비 상태보다 우선해 재개 안내를 쓴다', () => {
    const paused = {
      activity: 'paused' as const,
      completedFiles: 12,
      totalFiles: 40,
      totalFilesKnown: true,
      failedFiles: 0,
      unreadableFiles: 0,
      searchAvailable: false,
      error: null,
      failureStage: null,
    };
    expect(
      describeSearchStatus(snapshot({ readiness: 'preparing', indexing: paused })),
    ).toEqual({
      label: t('searchSharedPaused'),
      detail: t('searchSharedPausedUnavailableDetail'),
    });
    expect(
      describeSearchStatus(snapshot({ readiness: 'degraded', indexing: paused })),
    ).toEqual({
      label: t('searchSharedPaused'),
      detail: t('searchSharedPausedUnavailableDetail'),
    });
    expect(
      describeSearchStatus(
        snapshot({
          readiness: 'ready',
          indexing: { ...paused, searchAvailable: true },
        }),
      ),
    ).toEqual({
      label: t('searchOverviewReady'),
      detail: t('searchSharedPausedServingDetail'),
    });
  });
});
