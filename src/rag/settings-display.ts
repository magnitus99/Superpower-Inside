import { t } from '../i18n';
import { isLocalOllamaBaseUrl } from '../llm/provider-api-format';

export type ProviderApiKeyVisibilityKey =
  | 'openai'
  | 'claude'
  | 'ollama'
  | 'ollamaCloud'
  | 'openRouter'
  | 'opencode'
  | 'gemini'
  | 'customOpenAI';

export type ModelCapabilityStatus = 'unknown' | 'success' | 'failed';

export interface ModelCapabilitySnapshot {
  chatStatus: ModelCapabilityStatus;
  embeddingStatus: ModelCapabilityStatus;
  lastCheckedAt?: number;
  lastError?: string;
}

export interface ProviderValidationSnapshot {
  providerFingerprint?: string;
  modelsFetched?: boolean;
  connectionTested?: boolean;
  generationTested?: boolean;
  authenticated?: boolean;
  serverReachable?: boolean;
  lastCheckedAt?: number;
  lastError?: string;
  modelCapabilities?: Record<string, ModelCapabilitySnapshot>;
}

export type ProviderReadinessTone = 'ready' | 'needs-key' | 'needs-models' | 'disabled';

export interface ProviderReadinessInput {
  enabled: boolean;
  modelCount: number;
  apiKeyRequired: boolean;
  hasApiKey: boolean;
  validation?: Pick<
    ProviderValidationSnapshot,
    'authenticated' | 'serverReachable' | 'modelsFetched' | 'connectionTested' | 'generationTested'
  >;
}

export interface ProviderReadinessState {
  tone: ProviderReadinessTone;
  validationAccepted: boolean;
}

export interface RagIndexingControlStateInput {
  hasIndexer: boolean;
  canStartUpdate?: boolean;
  canRebuild?: boolean;
  isInitializing?: boolean;
  isIndexing: boolean;
  totalDocuments: number | null;
  updateRequiredCount: number | null;
  guardMode: string | null;
  guardRemainingPauseMs: number | null;
  /** 사용자가 색인을 중단해 자동 복구까지 멈춘 상태입니다. */
  autoRecoveryPausedByUser?: boolean;
}

export interface RagIndexingButtonState {
  disabled: boolean;
  reason: string | null;
}

export interface RagIndexingControlState {
  updatePending: RagIndexingButtonState;
  reindexAll: RagIndexingButtonState;
  cancel: RagIndexingButtonState;
  reset: RagIndexingButtonState;
}

export function getChatFolderExcludeDescription(saveFolder: string): string {
  const folder = saveFolder.trim() || t('unsetLabel');
  return t('chatFolderExcludeCurrentDesc', { folder });
}

export function shouldShowProviderApiKey(_key: string): boolean {
  return true;
}

export function shouldRequireProviderApiKey(key: string, baseUrl?: string): boolean {
  if (!shouldShowProviderApiKey(key) || key === 'customOpenAI' || key === 'openAICompatible') {
    return false;
  }
  if (key === 'ollama' || key === 'ollamaCloud') {
    return !isLocalOllamaBaseUrl(baseUrl);
  }
  return true;
}

export function resolveProviderReadiness(input: ProviderReadinessInput): ProviderReadinessState {
  const validationAccepted = Boolean(
    input.validation?.authenticated ||
    input.validation?.serverReachable ||
    input.validation?.modelsFetched ||
    input.validation?.connectionTested ||
    input.validation?.generationTested,
  );
  if (!input.enabled) {
    return { tone: 'disabled', validationAccepted };
  }
  if (input.apiKeyRequired && !input.hasApiKey && !validationAccepted) {
    return { tone: 'needs-key', validationAccepted };
  }
  if (input.modelCount === 0) {
    return { tone: 'needs-models', validationAccepted };
  }
  return { tone: 'ready', validationAccepted };
}

export function getRagIndexingControlState(
  input: RagIndexingControlStateInput,
): RagIndexingControlState {
  const updateSetupReason = (input.canStartUpdate ?? input.hasIndexer) ? null : t('ragIndexerNotInitializedBase');
  const rebuildSetupReason = (input.canRebuild ?? input.hasIndexer) ? null : t('ragIndexerNotInitializedBase');
  const runningReason = input.isIndexing || input.isInitializing ? t('ragAutoUpdateAlreadyRunning') : null;
  const pauseReason =
    input.guardMode !== 'paused'
      ? null
      : input.guardRemainingPauseMs === null
        ? t('ragPerformancePaused')
        : t('ragAutoUpdatePausedRetry', {
            seconds: Math.ceil(input.guardRemainingPauseMs / 1000),
          });
  const noUpdatesReason = input.updateRequiredCount === 0 ? t('ragNoUpdates') : null;
  const noDocumentsReason = input.totalDocuments === 0 ? t('ragNoDocuments') : null;

  return {
    updatePending: toButtonState(updateSetupReason ?? runningReason ?? pauseReason ??
      (input.autoRecoveryPausedByUser ? null : noUpdatesReason)),
    reindexAll: toButtonState(rebuildSetupReason ?? runningReason ?? pauseReason ?? noDocumentsReason),
    cancel: toButtonState(input.isIndexing ? null : t('ragNoRunningIndexing')),
    reset: toButtonState(runningReason),
  };
}

function toButtonState(reason: string | null): RagIndexingButtonState {
  return { disabled: reason !== null, reason };
}
