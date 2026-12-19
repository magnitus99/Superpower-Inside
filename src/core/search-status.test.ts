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
});
