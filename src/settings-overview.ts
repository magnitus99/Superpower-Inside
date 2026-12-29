import type { ChatRetrievalReadiness } from './chat/chat-readiness';
import type { MCPConnectionState, MCPServerConnectionStatus } from './mcp/connection-state';
import {
  getPendingSearchDocuments,
  isSearchStatusUpToDate,
  type SearchStatusSummary,
} from './core/status-summary';
import { formatSearchFailureSummary } from './core/indexing-progress-view';
import { t } from './i18n';
import { shouldRequireProviderApiKey } from './core/settings-display';
import type {
  CustomOpenAIProviderConfig,
  MCPServerConfig,
  ProviderConfig,
  ProviderKey,
  ProviderProfileConfig,
  SuperpowerInsideSettings,
} from './settings';
import {
  buildChatModelOptions,
  getCustomOpenAIProviderDisplayName,
  getProviderProfileDisplayName,
  parseProviderModelRef,
  PROVIDER_KEYS,
  PROVIDER_LABELS,
  resolveProviderProfileTone,
} from './settings';
import { formatUserFacingDetail } from './utils/user-facing-error';

export type SettingsOverviewTone = 'neutral' | 'success' | 'warning' | 'danger';
export type SettingsOverviewTarget = 'general' | 'providers' | 'rag' | 'chat' | 'mcp' | 'advanced';

export interface SettingsOverviewRuntimeState {
  searchStatus: SearchStatusSummary | null;
  mcpConnectionState: MCPConnectionState;
  mcpServers: readonly SettingsOverviewMcpServerState[];
  retrievalReadiness: ChatRetrievalReadiness;
  searchIndexingPaused?: boolean;
}

export function resolveSettingsRetrievalReadiness(
  retrievalReadiness: ChatRetrievalReadiness,
): ChatRetrievalReadiness {
  // 준비 중을 '준비됨'으로 낮추면 채팅 준비 표시와 어긋납니다. 그대로 전달합니다.
  return retrievalReadiness;
}

export interface SettingsOverviewMcpServerState {
  name: string;
  status: MCPServerConnectionStatus;
  error?: string;
}

export interface SettingsOverviewStatusRow {
  id: string;
  label: string;
  value: string;
  statusLabel: string;
  detail: string;
  tone: SettingsOverviewTone;
  target: SettingsOverviewTarget;
}

export interface SettingsOverviewMetric {
  id: string;
  label: string;
  value: string;
  statusLabel: string;
  detail: string;
  tone: SettingsOverviewTone;
  target: SettingsOverviewTarget;
  /** 성공 톤에서도 근거 상세를 행 설명으로 보여 줄지 여부입니다. */
  showDetail?: boolean;
}

export interface SettingsOverviewAttentionItem {
  id: string;
  label: string;
  detail: string;
  tone: Exclude<SettingsOverviewTone, 'neutral' | 'success'>;
  target: SettingsOverviewTarget;
  actionLabel: string;
}

export interface SettingsOverviewSnapshot {
  metrics: SettingsOverviewMetric[];
  providerRows: SettingsOverviewStatusRow[];
  rag: SettingsOverviewMetric;
  mcp: SettingsOverviewMetric;
  mcpRows: SettingsOverviewStatusRow[];
  chat: SettingsOverviewMetric;
  attentionItems: SettingsOverviewAttentionItem[];
  retrievalReadiness: ChatRetrievalReadiness;
}

interface ProviderSource {
  id: string;
  label: string;
  key: ProviderKey | 'customOpenAI' | 'opencode' | 'commandCode' | 'gemini';
  config: ProviderConfig | CustomOpenAIProviderConfig;
  profile?: ProviderProfileConfig;
}

export function buildSettingsOverviewSnapshot(input: {
  settings: SuperpowerInsideSettings;
  runtime: SettingsOverviewRuntimeState;
}): SettingsOverviewSnapshot {
  const providerRows = buildProviderRows(input.settings);
  const rag = buildSearchMetric(input.runtime);
  const mcpRows = buildMcpRows(input.settings.mcpServers, input.runtime.mcpServers);
  const mcp = buildMcpMetric(input.settings.mcpServers, input.runtime, mcpRows);
  const chat = buildChatMetric(input.settings);
  const attentionItems = buildAttentionItems({
    settings: input.settings,
    providerRows,
    rag,
    mcp,
    chat,
    retrievalReadiness: input.runtime.retrievalReadiness,
  });

  return {
    metrics: [buildProviderMetric(providerRows), rag, mcp, chat],
    providerRows,
    rag,
    mcp,
    mcpRows,
    chat,
    attentionItems,
    retrievalReadiness: input.runtime.retrievalReadiness,
  };
}

function buildProviderRows(settings: SuperpowerInsideSettings): SettingsOverviewStatusRow[] {
  return getProviderSources(settings).map((source) => {
    const modelCount = source.config.models.length;
    const profileTone = source.profile ? resolveProviderProfileTone(source.profile) : null;
    const requiresKey = shouldRequireProviderApiKey(source.key, source.config.baseUrl);
    const missingKey = requiresKey && source.config.enabled && source.config.apiKey.trim() === '';
    const tone: SettingsOverviewTone = profileTone
      ? profileTone === 'ready'
        ? 'success'
        : profileTone === 'configured' || profileTone === 'disabled'
          ? 'neutral'
          : profileTone === 'needs-models'
            ? 'warning'
            : 'danger'
      : !source.config.enabled
        ? 'neutral'
        : missingKey
          ? 'danger'
          : modelCount === 0
            ? 'warning'
            : 'success';
    const profileNeedsLogin =
      source.profile?.strategy === 'openAIChatGPT' ||
      (source.profile?.strategy === 'gemini' && source.profile.geminiAuthMode === 'oauth');
    const statusLabel = profileTone
      ? profileTone === 'ready'
        ? t('overviewReady')
        : profileTone === 'configured'
          ? t('providerStatusConfigured')
          : profileTone === 'needs-key'
            ? profileNeedsLogin
              ? t('providerStatusNeedsLogin')
              : t('overviewProviderKeyNeeded')
            : profileTone === 'needs-url'
              ? t('providerStatusNeedsBaseUrl')
              : profileTone === 'needs-models'
                ? t('overviewProviderNoModels')
                : profileTone === 'failed'
                  ? t('providerStatusValidationFailed')
                  : t('overviewProviderOff')
      : !source.config.enabled
        ? t('overviewProviderOff')
        : missingKey
          ? t('overviewProviderKeyNeeded')
          : modelCount === 0
            ? t('overviewProviderNoModels')
            : t('overviewReady');
    const value = source.config.enabled
      ? t('overviewModelsCount', { count: modelCount })
      : t('overviewDisabled');
    const detail =
      profileTone === 'needs-key' && profileNeedsLogin
        ? t('providerSummaryNeedsLogin')
        : profileTone === 'needs-url'
          ? t('providerSummaryNeedsBaseUrl')
          : profileTone === 'failed'
            ? t('providerSummaryValidationFailed')
            : missingKey
              ? t('overviewProviderMissingKeyDetail')
              : modelCount === 0 && source.config.enabled
                ? t('overviewProviderNoModelsDetail')
                : source.config.enabled
                  ? source.config.models.slice(0, 2).join(', ') ||
                    t('overviewProviderModelsSelected')
                  : t('overviewProviderDisabledDetail');

    return {
      id: `provider-${source.id}`,
      label: source.label.replace(' (Local)', ' Local').replace(' (Cloud)', ' Cloud'),
      value,
      statusLabel,
      detail,
      tone,
      target: 'providers',
    };
  });
}

function getProviderSources(settings: SuperpowerInsideSettings): ProviderSource[] {
  if (settings.providerProfiles.length > 0) {
    return settings.providerProfiles.map((profile) => ({
      id: `profile-${profile.id}`,
      label: getProviderProfileDisplayName(profile),
      key:
        profile.strategy === 'openAICompatible' || profile.strategy === 'openAIChatGPT'
          ? ('customOpenAI' as const)
          : profile.strategy,
      config: {
        ...profile,
        models: profile.models.map((model) => model.id),
      },
      profile,
    }));
  }
  const fixed = PROVIDER_KEYS.map((key) => ({
    id: key,
    label: PROVIDER_LABELS[key],
    key,
    config: settings[key],
  }));
  const custom = settings.customOpenAIProviders.map((provider) => ({
    id: `custom-${provider.id}`,
    label: getCustomOpenAIProviderDisplayName(provider),
    key: 'customOpenAI' as const,
    config: provider,
  }));
  return [...fixed, ...custom];
}

function buildProviderMetric(rows: readonly SettingsOverviewStatusRow[]): SettingsOverviewMetric {
  const enabledRows = rows.filter((row) => row.statusLabel !== t('overviewProviderOff'));
  const readyRows = rows.filter((row) => row.tone === 'success');
  const configuredRows = rows.filter((row) => row.statusLabel === t('providerStatusConfigured'));
  const availableRows = [...readyRows, ...configuredRows];
  const failingRows = rows.filter((row) => row.tone === 'danger');
  const warningRows = rows.filter((row) => row.tone === 'warning');
  const tone: SettingsOverviewTone =
    failingRows.length > 0
      ? 'danger'
      : warningRows.length > 0
        ? 'warning'
        : readyRows.length > 0
          ? 'success'
          : configuredRows.length > 0
            ? 'neutral'
            : 'neutral';
  const statusLabel =
    failingRows.length > 0
      ? (failingRows[0]?.statusLabel ?? t('overviewProviderKeyNeeded'))
      : warningRows.length > 0
        ? (warningRows[0]?.statusLabel ?? t('overviewProviderCheckModels'))
        : readyRows.length > 0
          ? t('overviewReady')
          : configuredRows.length > 0
            ? t('providerStatusConfigured')
            : t('overviewDisabled');

  return {
    id: 'providers',
    label: t('tabProviders'),
    value: `${availableRows.length}/${enabledRows.length}`,
    statusLabel,
    detail:
      enabledRows.length > 0
        ? t('overviewProviderSummaryDetail', {
            enabled: enabledRows.length,
            ready: availableRows.length,
          })
        : t('overviewProviderNoneActive'),
    tone,
    target: 'providers',
  };
}

function buildSearchMetric(runtime: SettingsOverviewRuntimeState): SettingsOverviewMetric {
  const status = runtime.searchStatus;
  if (runtime.searchIndexingPaused) {
    const hasUsableIndex =
      runtime.retrievalReadiness === 'ready' && (status?.indexedDocuments ?? 0) > 0;
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('searchSharedPaused'),
      statusLabel: t('searchSharedPaused'),
      detail: hasUsableIndex
        ? t('searchSharedPausedServingDetail')
        : t('searchSharedPausedUnavailableDetail'),
      tone: 'neutral',
      target: 'rag',
    };
  }
  if (runtime.retrievalReadiness === 'degraded') {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('chatReadinessSearchNotReady'),
      statusLabel: t('chatReadinessSearchNotReady'),
      detail: status
        ? formatSearchFailureSummary(
            status.lastErrorStage,
            status.lastError?.trim()
              ? formatUserFacingDetail(status.lastError)
              : status.lastError,
          )
        : t('chatReadinessSearchNotReadyDetail'),
      tone: 'danger',
      target: 'rag',
    };
  }
  if (runtime.retrievalReadiness === 'preparing') {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('chatReadinessSearchIndexing'),
      statusLabel: t('chatReadinessSearchIndexing'),
      detail: t('chatReadinessSearchIndexingDetail'),
      tone: 'neutral',
      target: 'rag',
    };
  }
  if (!status) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewBeforeCalculation'),
      statusLabel: t('overviewBeforeCalculation'),
      detail: t('overviewSearchNotCalculatedDetail'),
      tone: 'warning',
      target: 'rag',
    };
  }
  if (status.totalCandidates === 0) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewNoTargets'),
      statusLabel: t('overviewNoTargets'),
      detail: t('overviewNoIndexingTargetFiles'),
      tone: 'warning',
      target: 'rag',
    };
  }
  if (status.failedDocuments > 0) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewFailedCount', { count: status.failedDocuments }),
      statusLabel: t('overviewCheckRequired'),
      detail: t('overviewSearchFailedDetail', { count: status.failedDocuments }),
      tone: 'warning',
      target: 'rag',
    };
  }
  const unreadable = status.unreadableDocuments ?? 0;
  const normalizedStatus =
    unreadable === status.unreadableDocuments
      ? status
      : { ...status, unreadableDocuments: unreadable };
  if (unreadable > 0 && isSearchStatusUpToDate(normalizedStatus)) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewLatest'),
      statusLabel: t('overviewLatest'),
      detail: t('searchSharedUnreadableDetail', { count: unreadable }),
      tone: 'success',
      target: 'rag',
      showDetail: true,
    };
  }
  const pendingDocuments = getPendingSearchDocuments(normalizedStatus);
  if (pendingDocuments > 0) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewIndexingCount', { count: pendingDocuments }),
      statusLabel: t('searchIndexingInProgress'),
      detail: t('searchSharedServingDetail'),
      tone: 'neutral',
      target: 'rag',
    };
  }
  if (!isSearchStatusUpToDate(normalizedStatus)) {
    return {
      id: 'rag',
      label: t('tabSearch'),
      value: t('overviewCheckRequired'),
      statusLabel: t('overviewCheckRequired'),
      detail: t('overviewSearchCheckDetail', {
        indexed: status.indexedDocuments,
        total: status.totalCandidates,
      }),
      tone: 'warning',
      target: 'rag',
    };
  }
  return {
    id: 'rag',
    label: t('tabSearch'),
    value: t('overviewLatest'),
    statusLabel: t('overviewLatest'),
    detail: t('overviewSearchHealthyDetail', {
      healthy: status.indexedDocuments,
      total: status.totalCandidates,
    }),
    tone: 'success',
    target: 'rag',
  };
}

function buildMcpRows(
  servers: readonly MCPServerConfig[],
  runtimeServers: readonly SettingsOverviewMcpServerState[],
): SettingsOverviewStatusRow[] {
  const runtimeByName = new Map(runtimeServers.map((server) => [server.name, server]));
  return servers.map((server) => {
    const runtime = runtimeByName.get(server.name);
    const status = runtime?.status ?? 'disconnected';
    const tone = mcpStatusTone(status);
    return {
      id: `mcp-${server.name}`,
      label: server.name,
      value: server.url ?? server.command,
      statusLabel: mcpStatusLabel(status),
      detail:
        runtime?.error?.trim()
          ? formatUserFacingDetail(runtime.error)
          : status === 'connected'
            ? t('overviewToolCallReady')
            : t('overviewConnectionCheck'),
      tone,
      target: 'mcp',
    };
  });
}

function buildMcpMetric(
  servers: readonly MCPServerConfig[],
  runtime: SettingsOverviewRuntimeState,
  rows: readonly SettingsOverviewStatusRow[],
): SettingsOverviewMetric {
  const total = servers.length;
  const connected = rows.filter((row) => row.tone === 'success').length;
  const errors = rows.filter((row) => row.tone === 'danger').length;
  const tone: SettingsOverviewTone =
    total === 0
      ? 'neutral'
      : errors > 0
        ? 'danger'
        : connected === total
          ? 'success'
          : runtime.mcpConnectionState === 'connecting'
            ? 'warning'
            : 'warning';
  const value = total === 0 ? t('overviewNone') : `${connected}/${total}`;
  const statusLabel =
    total === 0
      ? t('overviewNoServers')
      : errors > 0
        ? connected > 0
          ? t('overviewPartialError')
          : t('overviewError')
        : connected === total
          ? t('overviewConnected')
          : runtime.mcpConnectionState === 'connecting'
            ? t('overviewConnecting')
            : t('overviewDisconnected');
  const detail =
    total === 0
      ? t('overviewMcpNoServersDetail')
      : errors > 0
        ? t('overviewMcpErrorsDetail', { count: errors })
        : connected === total
          ? t('overviewMcpAllConnected')
          : t('overviewMcpSomeDisconnected');

  return {
    id: 'mcp',
    label: 'MCP',
    value,
    statusLabel,
    detail,
    tone,
    target: 'mcp',
  };
}

function buildChatMetric(settings: SuperpowerInsideSettings): SettingsOverviewMetric {
  const defaultModelAvailable = getAvailableChatModelValues(settings).includes(
    settings.chat.defaultModel,
  );
  return {
    id: 'chat',
    label: t('tabChat'),
    value: defaultModelAvailable ? t('overviewReady') : t('chatReadinessModelMissing'),
    statusLabel: defaultModelAvailable ? t('overviewReady') : t('chatReadinessModelMissing'),
    detail: defaultModelAvailable
      ? t('overviewChatDefaultModel', { model: getChatModelLabel(settings) })
      : t('overviewChatDefaultUnavailable'),
    tone: defaultModelAvailable ? 'success' : 'warning',
    target: 'chat',
  };
}

function getChatModelLabel(settings: SuperpowerInsideSettings): string {
  const parsed = parseProviderModelRef(settings.chat.defaultModel);
  if (parsed.kind === 'profile') {
    const profile = settings.providerProfiles.find(
      (candidate) => candidate.id === parsed.profileId,
    );
    return profile
      ? `${getProviderProfileDisplayName(profile)} / ${parsed.modelId}`
      : parsed.modelId;
  }
  if (parsed.kind === 'legacy') {
    return `${PROVIDER_LABELS[parsed.providerKey]} / ${parsed.modelId}`;
  }
  if (parsed.kind === 'legacy-custom-openai') {
    const provider = settings.customOpenAIProviders.find(
      (candidate) => candidate.id === parsed.providerId,
    );
    return provider
      ? `${getCustomOpenAIProviderDisplayName(provider)} / ${parsed.modelId}`
      : parsed.modelId;
  }
  return settings.chat.defaultModel;
}

function buildAttentionItems(input: {
  settings: SuperpowerInsideSettings;
  providerRows: readonly SettingsOverviewStatusRow[];
  rag: SettingsOverviewMetric;
  mcp: SettingsOverviewMetric;
  chat: SettingsOverviewMetric;
  retrievalReadiness: ChatRetrievalReadiness;
}): SettingsOverviewAttentionItem[] {
  const items: SettingsOverviewAttentionItem[] = [];

  for (const row of input.providerRows) {
    if (row.statusLabel === t('overviewProviderKeyNeeded')) {
      items.push({
        id: `${row.id}-api-key`,
        label: t('overviewProviderApiKeyNeeded', { provider: row.label }),
        detail: row.detail,
        tone: 'danger',
        target: 'providers',
        actionLabel: t('overviewOpenProviders'),
      });
      continue;
    }
    if (row.tone !== 'danger' && row.tone !== 'warning') continue;
    const suffix =
      row.statusLabel === t('providerStatusNeedsBaseUrl')
        ? 'base-url'
        : row.statusLabel === t('providerStatusValidationFailed')
          ? 'validation'
          : 'models';
    items.push({
      id: `${row.id}-${suffix}`,
      label: t('providerAttentionTitle', { provider: row.label }),
      detail: row.detail,
      tone: row.tone,
      target: 'providers',
      actionLabel: t('overviewOpenProviders'),
    });
  }

  if (input.chat.tone === 'warning') {
    const hasModels = buildChatModelOptions(input.settings, { currentModel: '' }).length > 0;
    items.push({
      id: 'chat-default-model-unavailable',
      label: t('overviewChatModelAttention'),
      detail: input.chat.detail,
      tone: 'warning',
      target: hasModels ? 'general' : 'providers',
      actionLabel: t(hasModels ? 'overviewOpenGeneral' : 'overviewOpenProviders'),
    });
  }

  if (
    input.retrievalReadiness === 'degraded' &&
    input.rag.statusLabel !== t('searchSharedPaused')
  ) {
    items.push({
      id: 'rag-retrieval-degraded',
      label: t('chatReadinessSearchNotReady'),
      detail: input.rag.detail,
      tone: 'danger',
      target: 'rag',
      actionLabel: t('overviewOpenRag'),
    });
  }

  if (input.rag.tone === 'warning' && input.rag.statusLabel === t('overviewCheckRequired')) {
    items.push({
      id: 'rag-update-required',
      label: t('overviewSearchAttention'),
      detail: input.rag.detail,
      tone: 'warning',
      target: 'rag',
      actionLabel: t('overviewOpenRag'),
    });
  }

  if (input.mcp.tone === 'danger') {
    items.push({
      id: 'mcp-errors',
      label: t('overviewMcpErrorAttention'),
      detail: input.mcp.detail,
      tone: 'danger',
      target: 'mcp',
      actionLabel: t('overviewOpenMcp'),
    });
  }

  return items.slice(0, 6);
}

function getAvailableChatModelValues(settings: SuperpowerInsideSettings): string[] {
  return buildChatModelOptions(settings, { currentModel: '' }).map((option) => option.value);
}

function mcpStatusTone(status: MCPServerConnectionStatus): SettingsOverviewTone {
  if (status === 'connected') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'connecting') return 'warning';
  return 'neutral';
}

function mcpStatusLabel(status: MCPServerConnectionStatus): string {
  if (status === 'connected') return t('overviewConnected');
  if (status === 'error') return t('overviewError');
  if (status === 'connecting') return t('overviewConnecting');
  return t('overviewDisconnected');
}
