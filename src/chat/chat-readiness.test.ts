import { describe, expect, it } from 'vitest';
import type { SearchIndexingProgressSummary } from '../core/indexing-progress';
import { t } from '../i18n';
import { createChatReadinessSnapshot, resolveChatRetrievalReadiness } from './chat-readiness';

function progress(
  override: Partial<SearchIndexingProgressSummary> = {},
): SearchIndexingProgressSummary {
  return {
    activity: 'indexing',
    completedFiles: 12,
    totalFiles: 40,
    totalFilesKnown: true,
    failedFiles: 0,
    unreadableFiles: 0,
    searchAvailable: false,
    error: null,
    failureStage: null,
    ...override,
  };
}

describe('질문을 보내기 위한 준비 조건', () => {
  it('연결이 없으면 질문을 보존한 채 연결 설정만 안내한다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 0,
      availableModelCount: 0,
      selectedModel: '',
      retrieval: 'ready',
    });
    expect(snapshot.blocksSend).toBe(true);
    expect(snapshot.items).toEqual([
      expect.objectContaining({
        kind: 'provider',
        action: 'configure-provider',
        severity: 'blocking',
      }),
    ]);
  });
  it('모델이 등록되지 않았으면 연결 설정으로 안내한다', () => {
    expect(
      createChatReadinessSnapshot({
        enabledProviderCount: 1,
        availableModelCount: 0,
        selectedModel: '',
        retrieval: 'ready',
      }).items[0].action,
    ).toBe('configure-provider');
  });
  it('사용할 모델이 있지만 선택하지 않았을 때만 모델 선택을 요청한다', () => {
    expect(
      createChatReadinessSnapshot({
        enabledProviderCount: 1,
        availableModelCount: 2,
        selectedModel: '',
        retrieval: 'ready',
      }).items[0].action,
    ).toBe('select-model');
  });
  it('질문이 가능하고 검색이 준비됐으면 아무 관리도 요구하지 않는다', () => {
    expect(
      createChatReadinessSnapshot({
        enabledProviderCount: 1,
        availableModelCount: 1,
        selectedModel: 'example:model',
        retrieval: 'ready',
      }),
    ).toMatchObject({ status: 'ready', blocksSend: false, items: [] });
  });
  it('검색 인덱싱 중이면 전송을 막지 않고 누락 가능성만 알린다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'example:model',
      retrieval: 'preparing',
    });
    expect(snapshot).toMatchObject({ status: 'degraded', blocksSend: false });
    expect(snapshot.items).toEqual([
      expect.objectContaining({
        kind: 'rag',
        severity: 'notice',
        tone: 'neutral',
        label: t('chatReadinessSearchIndexing'),
        detail: t('chatReadinessSearchIndexingDetail'),
      }),
    ]);
  });
  it('검색이 준비되지 않았으면 준비되지 않았다고 알린다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'example:model',
      retrieval: 'degraded',
    });
    expect(snapshot).toMatchObject({ status: 'degraded', blocksSend: false });
    expect(snapshot.items).toEqual([
      expect.objectContaining({
        kind: 'rag',
        severity: 'notice',
        tone: 'warning',
        label: t('chatReadinessSearchNotReady'),
        detail: t('chatReadinessSearchNotReadyDetail'),
      }),
    ]);
  });
  it('연결이 막혀 있으면 검색 안내 대신 연결 문제만 보여 준다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 0,
      availableModelCount: 0,
      selectedModel: '',
      retrieval: 'degraded',
    });
    expect(snapshot.items.map((item) => item.kind)).toEqual(['provider']);
  });
});

describe('검색 준비 상태 요약', () => {
  it('넘어갈 준비가 모두 끝났으면 ready다', () => {
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: false,
        keywordIndex: 'ready',
        indexing: false,
      }),
    ).toBe('ready');
  });
  it('키워드 색인을 끈 구성은 준비 상태를 낮추지 않는다', () => {
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: false,
        keywordIndex: 'disabled',
        indexing: false,
      }),
    ).toBe('ready');
  });
  it('초기화·색인 로딩·문서 갱신은 모두 준비 중으로 묶는다', () => {
    expect(
      resolveChatRetrievalReadiness({
        initializing: true,
        failed: false,
        keywordIndex: 'ready',
        indexing: false,
      }),
    ).toBe('preparing');
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: false,
        keywordIndex: 'loading',
        indexing: false,
      }),
    ).toBe('preparing');
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: false,
        keywordIndex: 'ready',
        indexing: true,
      }),
    ).toBe('preparing');
  });
  it('진행 중에는 공유 진행 헤드라인과 설명을 함께 보여 준다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'model-a',
      retrieval: 'preparing',
      indexing: progress(),
    });
    expect(snapshot.items[0]).toEqual(
      expect.objectContaining({
        kind: 'rag',
        tone: 'neutral',
        label: t('searchSharedFirstIndex'),
        detail: t('searchSharedUnavailableDetail'),
      }),
    );
  });

  it('기존 색인으로 검색 가능한 진행은 ready 안내와 함께 남긴다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'model-a',
      retrieval: 'ready',
      indexing: progress({ searchAvailable: true, completedFiles: 3600 }),
    });
    expect(snapshot).toMatchObject({ status: 'ready', blocksSend: false });
    expect(snapshot.items[0]).toEqual(
      expect.objectContaining({
        kind: 'rag',
        tone: 'neutral',
        label: t('searchSharedIndexingExisting'),
        detail: t('searchSharedServingDetail'),
      }),
    );
  });

  it('일시정지 진행은 재개 안내를 표시하고 검색 가능 상태를 막지 않는다', () => {
    const serving = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'model-a',
      retrieval: 'ready',
      indexing: progress({ activity: 'paused', searchAvailable: true }),
    });
    expect(serving).toMatchObject({ status: 'ready', blocksSend: false });
    expect(serving.items[0]).toEqual(
      expect.objectContaining({
        kind: 'rag',
        tone: 'neutral',
        label: t('searchSharedPaused'),
        detail: t('searchSharedPausedServingDetail'),
      }),
    );

    const unavailable = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'model-a',
      retrieval: 'preparing',
      indexing: progress({ activity: 'paused', searchAvailable: false }),
    });
    expect(unavailable.items[0]).toEqual(
      expect.objectContaining({
        kind: 'rag',
        tone: 'neutral',
        label: t('searchSharedPaused'),
        detail: t('searchSharedPausedUnavailableDetail'),
      }),
    );
  });

  it('실패 안내는 danger로 표시하고 오류를 전달한다', () => {
    const snapshot = createChatReadinessSnapshot({
      enabledProviderCount: 1,
      availableModelCount: 1,
      selectedModel: 'model-a',
      retrieval: 'degraded',
      indexing: progress({
        activity: 'failed',
        error: 'synthetic failure',
        failureStage: 'indexing',
      }),
    });
    expect(snapshot.items[0]).toEqual(
      expect.objectContaining({
        kind: 'rag',
        tone: 'danger',
        label: t('searchSharedFailed'),
        detail: t('searchSharedFailedDetail'),
      }),
    );
  });

  it('초기화 실패·건너뜀과 색인 사용 불가는 제한 상태로 남긴다', () => {
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: true,
        keywordIndex: 'ready',
        indexing: false,
      }),
    ).toBe('degraded');
    expect(
      resolveChatRetrievalReadiness({
        initializing: false,
        failed: false,
        keywordIndex: 'unavailable',
        indexing: true,
      }),
    ).toBe('degraded');
  });
});

describe('준비 중에도 연결·모델 차단을 우선한다', () => {
  const indexing = progress({ searchAvailable: true, completedFiles: 1200, totalFiles: 4000 });
  const input = {
    enabledProviderCount: 1,
    availableModelCount: 1,
    selectedModel: 'example:model',
    retrieval: 'ready',
    indexing,
  } as const;
  it('연결·선택 모델 차단이 진행 안내보다 앞선다', () => {
    expect(
      createChatReadinessSnapshot({ ...input, enabledProviderCount: 0 }).items.map(
        (item) => item.kind,
      ),
    ).toEqual(['provider']);
    expect(createChatReadinessSnapshot({ ...input, selectedModel: '' })).toMatchObject({
      status: 'blocked',
      blocksSend: true,
    });
    expect(
      createChatReadinessSnapshot({ ...input, selectedModel: '' }).items.map((item) => item.kind),
    ).toEqual(['model']);
  });
  it('어떤 진행 activity도 ready 검색과 전송을 막지 않는다', () => {
    for (const activity of ['preparing', 'indexing', 'paused', 'failed'] as const) {
      const snapshot = createChatReadinessSnapshot({
        ...input,
        indexing: { ...indexing, activity },
      });
      expect(snapshot.blocksSend).toBe(false);
      expect(snapshot.items).toHaveLength(1);
      expect(snapshot.items[0].kind).toBe('rag');
    }
  });
});
