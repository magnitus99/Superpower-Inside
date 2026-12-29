import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  App: class {},
  Modal: class {
    contentEl = document.createElement('div');
    open(): void {}
    close(): void {}
  },
  Notice: class {},
  Platform: { isDesktopApp: true },
  Plugin: class {},
  PluginSettingTab: class {},
  Setting: class {},
}));
import { setLanguage, t } from './i18n';
import type { SearchStatusSummary } from './core/status-summary';
import { formatSearchFailureSummary } from './core/indexing-progress-view';
import {
  buildSettingsOverviewSnapshot,
  resolveSettingsRetrievalReadiness,
  type SettingsOverviewRuntimeState,
} from './settings-overview';
import { DEFAULT_SETTINGS, type SuperpowerInsideSettings } from './settings';

function buildSettings(override: Partial<SuperpowerInsideSettings> = {}): SuperpowerInsideSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...override,
    openai: { ...DEFAULT_SETTINGS.openai, ...override.openai },
    claude: { ...DEFAULT_SETTINGS.claude, ...override.claude },
    ollama: { ...DEFAULT_SETTINGS.ollama, ...override.ollama },
    ollamaCloud: { ...DEFAULT_SETTINGS.ollamaCloud, ...override.ollamaCloud },
    openRouter: { ...DEFAULT_SETTINGS.openRouter, ...override.openRouter },
    rag: { ...DEFAULT_SETTINGS.rag, ...override.rag },
    chat: { ...DEFAULT_SETTINGS.chat, ...override.chat },
    customOpenAIProviders: override.customOpenAIProviders ?? DEFAULT_SETTINGS.customOpenAIProviders,
    mcpServers: override.mcpServers ?? DEFAULT_SETTINGS.mcpServers,
  };
}

function buildRuntime(
  override: Partial<SettingsOverviewRuntimeState> = {},
): SettingsOverviewRuntimeState {
  return {
    searchStatus: null,
    mcpConnectionState: 'idle',
    mcpServers: [],
    retrievalReadiness: 'ready',
    ...override,
  };
}

function buildSearchStatus(override: Partial<SearchStatusSummary> = {}): SearchStatusSummary {
  return {
    totalCandidates: 12,
    indexedDocuments: 12,
    failedDocuments: 0,
    unreadableDocuments: 0,
    deferredDocuments: 0,
    lastError: null,
    lastErrorStage: null,
    lastCalculatedAt: 1_780_371_000_000,
    ...override,
  };
}

describe('resolveSettingsRetrievalReadiness', () => {
  it.each(['ready', 'preparing', 'degraded'] as const)(
    '준비 상태 %s를 그대로 전달한다',
    (readiness) => {
      // 준비 중을 '준비됨'으로 낮추면 채팅 준비 표시와 어긋납니다.
      expect(resolveSettingsRetrievalReadiness(readiness)).toBe(readiness);
    },
  );
});

describe('설정 Overview snapshot', () => {
  beforeEach(() => {
    setLanguage('ko');
  });

  it('Provider metric과 사용자 지정 fallback 이름을 현재 UI 언어로 표시한다', () => {
    const settings = buildSettings({
      customOpenAIProviders: [
        {
          id: 'local',
          name: '',
          apiKey: '',
          baseUrl: 'http://localhost:1234/v1',
          models: ['local-model'],
          enabled: true,
          useRequestUrl: true,
        },
      ],
    });

    const korean = buildSettingsOverviewSnapshot({ settings, runtime: buildRuntime() });
    setLanguage('en');
    const english = buildSettingsOverviewSnapshot({ settings, runtime: buildRuntime() });

    expect(korean.metrics.find((metric) => metric.id === 'providers')?.label).toBe('AI 연결');
    expect(korean.providerRows.find((row) => row.id === 'provider-custom-local')?.label).toBe(
      '사용자 지정 OpenAI 호환',
    );
    expect(english.metrics.find((metric) => metric.id === 'providers')?.label).toBe(
      'AI connections',
    );
    expect(english.providerRows.find((row) => row.id === 'provider-custom-local')?.label).toBe(
      'Custom OpenAI-compatible',
    );
  });

  it('Provider enabled/model/key 상태를 조밀한 행으로 요약한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        openai: { enabled: true, apiKey: '', models: ['gpt-4.1'] },
        claude: { enabled: true, apiKey: 'anthropic-key', models: [] },
        ollama: { enabled: true, apiKey: '', models: ['llama3.1'] },
      }),
      runtime: buildRuntime(),
    });

    expect(snapshot.providerRows).toContainEqual(
      expect.objectContaining({
        id: 'provider-openai',
        label: 'OpenAI',
        statusLabel: '키 필요',
        tone: 'danger',
      }),
    );
    expect(snapshot.providerRows).toContainEqual(
      expect.objectContaining({
        id: 'provider-claude',
        label: 'Claude',
        statusLabel: '모델 없음',
        tone: 'warning',
      }),
    );
    expect(snapshot.providerRows).toContainEqual(
      expect.objectContaining({
        id: 'provider-ollama',
        label: 'Ollama Local',
        statusLabel: '준비됨',
        tone: 'success',
      }),
    );
  });

  it('OpenAI 호환 프로필의 빈 URL과 마지막 검증 실패를 준비됨으로 표시하지 않는다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        providerProfiles: [
          {
            id: 'missing-url',
            name: 'Missing URL',
            strategy: 'openAICompatible',
            apiKey: '',
            baseUrl: '',
            enabled: true,
            models: [
              {
                id: 'auto',
                kind: 'general',
                verification: { chatStatus: 'unknown' },
              },
            ],
          },
          {
            id: 'failed',
            name: 'Failed provider',
            strategy: 'openRouter',
            apiKey: 'test-key',
            enabled: true,
            models: [
              {
                id: 'model',
                kind: 'general',
                verification: { chatStatus: 'failed' },
              },
            ],
          },
        ],
      }),
      runtime: buildRuntime(),
    });

    expect(snapshot.providerRows).toEqual([
      expect.objectContaining({ id: 'provider-profile-missing-url', tone: 'danger' }),
      expect.objectContaining({ id: 'provider-profile-failed', tone: 'danger' }),
    ]);
    expect(snapshot.providerRows.map((row) => row.statusLabel)).not.toContain('준비됨');
    expect(snapshot.attentionItems.map((item) => item.id)).toEqual([
      'provider-profile-missing-url-base-url',
      'provider-profile-failed-validation',
      'chat-default-model-unavailable',
    ]);
  });

  it('Custom OpenAI-compatible provider는 빈 API 키만으로 주의 항목이 되지 않는다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        customOpenAIProviders: [
          {
            id: 'local',
            name: 'Local Provider',
            apiKey: '',
            baseUrl: 'http://localhost:1234/v1',
            models: ['local-model'],
            enabled: true,
            useRequestUrl: true,
          },
        ],
      }),
      runtime: buildRuntime(),
    });

    expect(snapshot.providerRows).toContainEqual(
      expect.objectContaining({
        id: 'provider-custom-local',
        label: 'Local Provider',
        statusLabel: '준비됨',
        tone: 'success',
      }),
    );
    expect(snapshot.attentionItems.map((item) => item.id)).not.toContain(
      'provider-custom-local-api-key',
    );
  });

  it('MCP connected/error/disconnected 상태를 서버 행과 요약 metric으로 표시한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        mcpServers: [
          { name: 'context7', command: 'npx', args: [], env: {} },
          { name: 'filesystem', command: 'node', args: [], env: {} },
        ],
      }),
      runtime: buildRuntime({
        mcpConnectionState: 'partial-error',
        mcpServers: [
          { name: 'context7', status: 'connected' },
          { name: 'filesystem', status: 'error', error: 'spawn failed' },
        ],
      }),
    });

    expect(snapshot.mcp.statusLabel).toBe('부분 오류');
    expect(snapshot.mcp.value).toBe('1/2');
    expect(snapshot.mcpRows).toEqual([
      expect.objectContaining({ label: 'context7', statusLabel: '연결됨', tone: 'success' }),
      expect.objectContaining({ label: 'filesystem', statusLabel: '오류', tone: 'danger' }),
    ]);
  });

  it('주의 필요 항목을 Provider, 모델, RAG, MCP 우선순위로 계산한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        openai: { enabled: true, apiKey: '', models: ['gpt-4.1'] },
        chat: { ...DEFAULT_SETTINGS.chat, defaultModel: 'openai:missing-model' },
        mcpServers: [{ name: 'context7', command: 'npx', args: [], env: {} }],
      }),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({ failedDocuments: 1 }),
        mcpConnectionState: 'error',
        mcpServers: [{ name: 'context7', status: 'error', error: 'spawn failed' }],
      }),
    });

    expect(snapshot.attentionItems.map((item) => item.id)).toEqual([
      'provider-openai-api-key',
      'chat-default-model-unavailable',
      'rag-update-required',
      'mcp-errors',
    ]);
    expect(snapshot.attentionItems.map((item) => item.actionLabel)).toEqual([
      t('overviewOpenProviders'),
      t('overviewOpenProviders'),
      t('overviewOpenRag'),
      t('overviewOpenMcp'),
    ]);
  });

  it('검색 준비 중과 제한 상태를 최신 상태보다 우선한다', () => {
    const preparing = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus(),
        retrievalReadiness: 'preparing',
      }),
    });

    expect(preparing.retrievalReadiness).toBe('preparing');
    expect(preparing.rag).toMatchObject({
      value: t('chatReadinessSearchIndexing'),
      statusLabel: t('chatReadinessSearchIndexing'),
      detail: t('chatReadinessSearchIndexingDetail'),
      tone: 'neutral',
      target: 'rag',
    });
    expect(preparing.rag.value).not.toBe(t('overviewLatest'));
    expect(preparing.attentionItems.map((item) => item.id)).not.toContain('rag-retrieval-degraded');

    const degradedDetail = formatSearchFailureSummary(
      'indexing',
      'index build interrupted',
    );
    const degraded = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          indexedDocuments: 10,
          failedDocuments: 2,
          lastError: 'SyntheticError: index build interrupted',
          lastErrorStage: 'indexing',
        }),
        retrievalReadiness: 'degraded',
      }),
    });

    expect(degraded.retrievalReadiness).toBe('degraded');
    expect(degraded.rag).toMatchObject({
      value: t('chatReadinessSearchNotReady'),
      statusLabel: t('chatReadinessSearchNotReady'),
      detail: degradedDetail,
      tone: 'danger',
      target: 'rag',
    });
    expect(degraded.rag.value).not.toBe(t('overviewLatest'));
    expect(degraded.attentionItems).toContainEqual({
      id: 'rag-retrieval-degraded',
      label: t('chatReadinessSearchNotReady'),
      detail: degradedDetail,
      tone: 'danger',
      target: 'rag',
      actionLabel: t('overviewOpenRag'),
    });
  });

  it('검색 실패 이유와 MCP 오류에 절대 경로·코드·스택을 노출하지 않는다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        mcpServers: [{ name: 'local', command: 'node', args: [], env: {} }],
      }),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          indexedDocuments: 10,
          failedDocuments: 2,
          lastError:
            "EPERM: operation not permitted, open 'C:\\Users\\Synthetic Vault\\index.json'\n    at async fs.open (node:internal/fs/promises:10:2)",
          lastErrorStage: 'indexing',
        }),
        retrievalReadiness: 'degraded',
        mcpConnectionState: 'error',
        mcpServers: [
          {
            name: 'local',
            status: 'error',
            error:
              "ENOENT: no such file or directory, open '/Users/synthetic/vault/mcp.json'\n    at async fs.open (node:internal/fs/promises:10:2)",
          },
        ],
      }),
    });

    const ragDetail = snapshot.rag.detail;
    expect(ragDetail).toBe(
      formatSearchFailureSummary('indexing', t('userFacingErrorPermission')),
    );
    expect(ragDetail).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\bEPERM\b|Synthetic/u,
    );
    const mcpDetail = snapshot.mcpRows[0]?.detail ?? '';
    expect(mcpDetail).toBe(t('userFacingErrorNotFound'));
    expect(mcpDetail).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\bENOENT\b|Synthetic/u,
    );
    expect(snapshot.attentionItems).toContainEqual(
      expect.objectContaining({ id: 'rag-retrieval-degraded', detail: ragDetail }),
    );
  });

  it('모든 후보가 색인되면 최신으로 표시하고 실패 문서가 있으면 확인 필요로 표시한다', () => {
    const healthy = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({ searchStatus: buildSearchStatus() }),
    });
    expect(healthy.rag).toMatchObject({
      value: t('overviewLatest'),
      statusLabel: t('overviewLatest'),
      detail: t('overviewSearchHealthyDetail', { healthy: 12, total: 12 }),
      tone: 'success',
    });

    const failed = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          indexedDocuments: 11,
          failedDocuments: 1,
        }),
      }),
    });
    expect(failed.rag).toMatchObject({
      value: t('overviewFailedCount', { count: 1 }),
      statusLabel: t('overviewCheckRequired'),
      detail: t('overviewSearchFailedDetail', { count: 1 }),
      tone: 'warning',
    });
    expect(failed.rag.detail).not.toMatch(/missing|stale|unknown/);
    expect(failed.attentionItems).toContainEqual(
      expect.objectContaining({
        id: 'rag-update-required',
        label: t('overviewSearchAttention'),
        detail: t('overviewSearchFailedDetail', { count: 1 }),
      }),
    );
  });

  it('백그라운드 추출 대기 문서가 남으면 최신 대신 처리 중으로 요약한다', () => {
    const pending = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          totalCandidates: 4000,
          indexedDocuments: 3600,
          deferredDocuments: 400,
        }),
      }),
    });
    expect(pending.rag).toMatchObject({
      value: t('overviewIndexingCount', { count: 400 }),
      statusLabel: t('searchIndexingInProgress'),
      detail: t('searchSharedServingDetail'),
      tone: 'neutral',
    });
    expect(pending.rag.value).not.toBe(t('overviewLatest'));
    expect(pending.rag.detail).not.toBe(
      t('overviewSearchHealthyDetail', { healthy: 3600, total: 4000 }),
    );
    expect(pending.attentionItems.map((item) => item.id)).not.toContain('rag-update-required');
  });

  it('인덱싱 대상이 없으면 최신으로 표시하지 않는다', () => {
    const empty = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          totalCandidates: 0,
          indexedDocuments: 0,
          failedDocuments: 0,
          deferredDocuments: 0,
        }),
      }),
    });
    expect(empty.rag).toMatchObject({
      value: t('overviewNoTargets'),
      statusLabel: t('overviewNoTargets'),
      detail: t('overviewNoIndexingTargetFiles'),
      tone: 'warning',
    });
  });

  it('읽을 수 없는 파일만 남아 종료되면 최신 성공으로 요약하고 경고 항목을 만들지 않는다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          totalCandidates: 12,
          indexedDocuments: 9,
          unreadableDocuments: 3,
        }),
      }),
    });
    expect(snapshot.rag).toMatchObject({
      value: t('overviewLatest'),
      statusLabel: t('overviewLatest'),
      detail: t('searchSharedUnreadableDetail', { count: 3 }),
      tone: 'success',
      showDetail: true,
    });
    expect(snapshot.attentionItems.map((item) => item.id)).not.toContain('rag-update-required');
  });

  it('읽을 수 없는 파일이 있어도 실패 문서가 남으면 확인 필요 경고를 유지한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({
          totalCandidates: 12,
          indexedDocuments: 8,
          failedDocuments: 1,
          unreadableDocuments: 3,
        }),
      }),
    });
    expect(snapshot.rag).toMatchObject({
      value: t('overviewFailedCount', { count: 1 }),
      statusLabel: t('overviewCheckRequired'),
      detail: t('overviewSearchFailedDetail', { count: 1 }),
      tone: 'warning',
    });
    expect(snapshot.attentionItems.map((item) => item.id)).toContain('rag-update-required');
  });

  it('일시정지는 준비·제한 상태보다 우선해 중립으로 표시한다', () => {
    const readyPaused = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus(),
        retrievalReadiness: 'ready',
        searchIndexingPaused: true,
      }),
    });
    expect(readyPaused.rag).toMatchObject({
      value: t('searchSharedPaused'),
      statusLabel: t('searchSharedPaused'),
      detail: t('searchSharedPausedServingDetail'),
      tone: 'neutral',
    });

    const preparingPaused = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({ totalCandidates: 12, indexedDocuments: 4 }),
        retrievalReadiness: 'preparing',
        searchIndexingPaused: true,
      }),
    });
    expect(preparingPaused.rag).toMatchObject({
      value: t('searchSharedPaused'),
      statusLabel: t('searchSharedPaused'),
      detail: t('searchSharedPausedUnavailableDetail'),
      tone: 'neutral',
    });

    const degradedPaused = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime({
        searchStatus: buildSearchStatus({ indexedDocuments: 10, failedDocuments: 2 }),
        retrievalReadiness: 'degraded',
        searchIndexingPaused: true,
      }),
    });
    expect(degradedPaused.rag).toMatchObject({
      value: t('searchSharedPaused'),
      tone: 'neutral',
    });
    expect(degradedPaused.attentionItems.map((item) => item.id)).not.toContain(
      'rag-retrieval-degraded',
    );
  });

  it('선택할 채팅 모델이 없는 첫 사용은 연결 설정으로 안내한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings(),
      runtime: buildRuntime(),
    });
    const attention = snapshot.attentionItems.find(
      (item) => item.id === 'chat-default-model-unavailable',
    );
    expect(attention?.target).toBe('providers');
    expect(attention?.actionLabel).toBe(t('overviewOpenProviders'));
  });

  it('provider profile의 활성 일반 모델을 기본 채팅 모델로 인식한다', () => {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: buildSettings({
        providerProfiles: [
          {
            id: 'freellmapi',
            name: 'FreeLLMAPI',
            strategy: 'openAICompatible',
            apiKey: '',
            baseUrl: 'http://localhost:35010/v1',
            enabled: true,
            models: [
              {
                id: 'auto',
                kind: 'general',
                verification: { chatStatus: 'success' },
              },
            ],
          },
        ],
        chat: { ...DEFAULT_SETTINGS.chat, defaultModel: 'profile:freellmapi:auto' },
      }),
      runtime: buildRuntime(),
    });

    expect(snapshot.chat).toMatchObject({
      statusLabel: '준비됨',
      detail: '기본 모델 FreeLLMAPI / auto',
      tone: 'success',
    });
    expect(snapshot.attentionItems.map((item) => item.id)).not.toContain(
      'chat-default-model-unavailable',
    );
  });
});
