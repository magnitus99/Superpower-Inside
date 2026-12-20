import type { PluginUpdateChecker } from './plugin-update';
import type { ChatRetrievalReadiness } from './chat/chat-readiness';
import { chatGPTOAuth } from './llm/chatgpt-oauth';
import { buildRetiredArtifactSettings } from './storage/retired-artifacts-settings';
import type { RetiredArtifactService } from './storage/retired-artifacts';
import { buildChatGPTLoginSettings } from './llm/chatgpt-login-ui';
import { buildGeminiLoginSettings } from './llm/gemini-login-ui';
import { googleGeminiOAuth } from './llm/google-gemini-oauth';
import { DEBUG_TRACE_BUILD_ENABLED } from './debug/build-flags';
import { providerKeyState, type ProviderSecretConfig } from './secrets/provider-secrets';
import { renderProviderQuota, createProviderQuotaDisplay } from './llm/provider-quota-display';
import {
  App,
  DropdownComponent,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Platform,
  Setting,
  TFile,
  TFolder,
  TextComponent,
  ToggleComponent,
  setIcon,
  type EventRef,
  type Events,
} from 'obsidian';
import { McpServerDraftModal } from './settings-mcp-modal';
import {
  ExcludePathPopoverController,
  renderExcludeExtensionPopoverContent,
  renderExcludeFilePathPopoverContent,
} from './settings-exclude-popover';
import { refreshIconButtonIcon, setIconButtonLabel } from './utils/icon-button';
import {
  createButton,
  createDisclosure,
  createIconButton,
  createListRow,
  createRow,
  createSection,
  createStatusBand,
  createTabs,
  createToneStatus,
  type StatusTone,
  type TabsElements,
} from './utils/ui-primitives';
import { ProviderPickerModal, type ProviderPickerOption } from './provider-picker-modal';
import { validateMcpJson } from './utils/mcp-json';
import type { MCPRegistry } from './mcp/registry';
import {
  MCP_STATUS_CHANGE_EVENT,
  type MCPConnectionState,
  type MCPServerConnectionStatus,
} from './mcp/connection-state';
import { isMcpStdioAvailable } from './mcp/platform';
import { RefreshAction } from './utils/refresh-action';
import { runActionWithFeedback } from './utils/action-feedback';
import { confirmWithModal } from './utils/modal-prompts';
import {
  getPendingSearchDocuments,
  isSearchStatusUpToDate,
  type SearchStatusSummary,
} from './core/status-summary';
import {
  formatSearchFailureSummary,
  getSearchIndexingProgressDisplay,
} from './core/indexing-progress-view';
import type { SearchIndexingProgressSummary } from './core/indexing-progress';
import type { LexicalIndexStatus } from './core/lexical-index-service';
import { openUnreadableFilesModal } from './core/unreadable-files-modal';
import {
  isValidSettingsFolderRust,
  parseSettingsNumberRust,
  findReusablePromptRust,
  planChatModelStateRust,
  isExcludedPathRust,
  planProviderProfileStateRust,
  planProviderModelDetailsRust,
  planProviderVerificationResetRust,
  type RustChatModelStatePlan,
  type RustProviderStateInput,
} from './core/rust-core';
import {
  getChatFolderExcludeDescription,
  shouldRequireProviderApiKey,
  shouldShowProviderApiKey,
  type ProviderValidationSnapshot,
} from './core/settings-display';
import {
  createPromptEntry,
  getActivePromptEntry,
  getChatPromptPresets,
  resetActivePromptToDefault,
  setActivePromptEntry,
  type PromptLibraryEntry,
  updateActivePromptContent,
} from './chat/prompt-library';
import { openPromptLibraryModal } from './chat/prompt-library-modal';
import {
  isRecommendableExcludeExtension,
  validateExcludeExtensionInput,
  validateExcludePathInput,
  type ExcludeValidationIssue,
  type ExcludeValidationResult,
} from './utils/search-exclude-validation';
import {
  countFilesByExtensions,
  getExcludeExtensionMetadata,
  getExcludeFilePathMetadata,
  getExcludePathMetadata,
  getFrontmatterExcludedFiles,
  getEffectiveExcludePaths,
  getSearchFileTypeSummary,
  type ExcludeExtensionMetadata,
  type ExcludeFilePathMetadata,
  type ExcludePathMetadata,
} from './utils/vault';
import { TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID } from './utils/document-exclusion';
import {
  getDocumentExclusionHotkeyLabel,
  openDocumentExclusionHotkeys,
} from './utils/document-exclusion-hotkeys';
import {
  isLocalizedValue,
  LEGACY_PROVIDER_DEFAULT_NAMES,
  setLanguage,
  type Language,
  t,
  formatNumber,
} from './i18n';
import {
  COMMAND_CODE_DEFAULT_BASE_URL,
  normalizeProviderApiFormat,
  OPENCODE_DEFAULT_BASE_URL,
  OPENCODE_GO_BASE_URL,
  resolveAutomaticProviderApiFormat,
  resolveOpenCodePlan,
  providerStrategyUsesEditableBaseUrl,
  showsProviderModelApiFormat,
} from './llm/provider-api-format';
import {
  normalizeProviderCapabilityOverrides,
  type ProviderCapabilityOverrides,
} from './llm/provider-capabilities';
import {
  createDefaultContext7McpServer,
  isContext7McpServer,
  shouldShowPluginAwareContext7Warning,
} from './mcp/context7';
import {
  buildSettingsOverviewSnapshot,
  resolveSettingsRetrievalReadiness,
  type SettingsOverviewRuntimeState,
  type SettingsOverviewSnapshot,
} from './settings-overview';
import { type AppLogger, type LoggerConfig } from './utils/logger';
import type { ProviderValidationFailureKind } from './llm/validation';
interface StandardMcpServerEntry {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  transport?: 'stdio' | 'http' | 'sse';
  authTokenSecret?: string;
}
interface StandardMcpConfig {
  mcpServers: Record<string, StandardMcpServerEntry>;
}
export function internalToStandard(servers: MCPServerConfig[]): StandardMcpConfig {
  const mcpServers = Object.fromEntries(
    servers.map((s): [string, StandardMcpServerEntry] => {
      const entry: StandardMcpServerEntry = { command: s.command };
      if (s.url) {
        delete entry.command;
        entry.url = s.url;
        entry.transport = s.transport ?? 'http';
        if (s.authTokenSecret) entry.authTokenSecret = s.authTokenSecret;
      } else {
        if (s.transport === 'stdio') entry.transport = s.transport;
        if (s.args !== undefined && s.args.length > 0) entry.args = s.args;
        if (s.env !== undefined && Object.keys(s.env).length > 0) entry.env = s.env;
      }
      return [s.name, entry];
    }),
  );
  return { mcpServers };
}
export function buildMcpJsonEditorValue(servers: MCPServerConfig[]): string {
  return JSON.stringify(internalToStandard(servers), null, 2);
}
export function standardToInternal(standard: StandardMcpConfig): MCPServerConfig[] {
  const result: MCPServerConfig[] = [];
  for (const [name, cfg] of Object.entries(standard.mcpServers)) {
    result.push({
      name,
      command: cfg.command ?? '',
      args: cfg.args,
      env: cfg.env,
      url: cfg.url,
      transport: cfg.transport,
      authTokenSecret: cfg.authTokenSecret,
    });
  }
  return result;
}
export interface ProviderConfig {
  id?: string;
  apiKey: string;
  apiKeySecret?: string;
  relayApiKey?: string;
  baseUrl?: string;
  apiFormat?: ProviderApiFormat;
  geminiAuthMode?: GeminiAuthMode;
  models: string[];
  enabled: boolean;
}
export interface CustomOpenAIProviderConfig extends ProviderConfig {
  id: string;
  name: string;
  useRequestUrl?: boolean;
  capabilityOverrides?: ProviderCapabilityOverrides;
}
export const PROVIDER_KEYS = ['openai', 'claude', 'ollama', 'ollamaCloud', 'openRouter'] as const;
/** 채팅 모델 선택에 표시할 프로바이더 키 (ollama 계열만) */
export const CHAT_PROVIDER_KEYS: readonly ProviderKey[] = PROVIDER_KEYS;
export const PROVIDER_LABELS: Record<(typeof PROVIDER_KEYS)[number], string> = {
  openai: 'OpenAI',
  claude: 'Claude',
  ollama: 'Ollama (Local)',
  ollamaCloud: 'Ollama (Cloud)',
  openRouter: 'OpenRouter',
};
export type ProviderKey = (typeof PROVIDER_KEYS)[number];
export type ProviderApiFormat = 'responses' | 'chat' | 'messages' | 'gemini';
export type GeminiAuthMode = 'apiKey' | 'oauth';
export type ProviderStrategyKey =
  ProviderKey | 'openAICompatible' | 'openAIChatGPT' | 'opencode' | 'commandCode' | 'gemini';
/** 새 연결 선택과 종류 드롭다운에 표시하는 기본 제공 순서입니다. */
export const CHAT_PROVIDER_STRATEGY_ORDER = [
  'openAIChatGPT',
  'gemini',
  'opencode',
  'claude',
  'ollama',
  'openRouter',
  'openai',
  'commandCode',
  'openAICompatible',
] as const satisfies readonly ProviderStrategyKey[];
export type ProviderModelKind = 'general';
export type ModelCapabilityStatus = 'unknown' | 'success' | 'failed';
export interface ProviderModelVerification {
  chatStatus: ModelCapabilityStatus;
  lastCheckedAt?: number;
  lastError?: string;
}
export interface ProviderModelConfig {
  maxInputTokens?: number;
  contextLength?: number;
  maxOutputTokens?: number;
  id: string;
  kind: ProviderModelKind;
  /** 이 모델만 사용할 wire 형식입니다. 없으면 provider와 endpoint가 자동 선택합니다. */
  apiFormat?: ProviderApiFormat;
  /** 모델 목록이 선언한 지원 형식입니다. 첫 지원 형식을 자동 선택합니다. */
  supportedApiFormats?: ProviderApiFormat[];
  verification: ProviderModelVerification;
}
export interface ProviderProfileConfig {
  id: string;
  name: string;
  strategy: ProviderStrategyKey;
  apiKey: string;
  apiKeySecret?: string;
  relayApiKey?: string;
  baseUrl?: string;
  /** Gemini 내장 프로바이더의 인증 방식입니다. */
  geminiAuthMode?: GeminiAuthMode;
  enabled: boolean;
  models: ProviderModelConfig[];
  useRequestUrl?: boolean;
  capabilityOverrides?: ProviderCapabilityOverrides;
}
export type ProviderProfileTone =
  'ready' | 'configured' | 'needs-key' | 'needs-url' | 'needs-models' | 'failed' | 'disabled';

export function resolveProviderProfileTone(profile: ProviderProfileConfig): ProviderProfileTone {
  return resolveProviderProfileState(profile).tone;
}

function getProviderProfileStatusTone(tone: ProviderProfileTone): StatusTone {
  if (tone === 'ready') return 'success';
  if (tone === 'needs-key' || tone === 'needs-url' || tone === 'needs-models') return 'warning';
  if (tone === 'failed') return 'danger';
  return 'neutral';
}

export interface ProviderProfileState {
  tone: ProviderProfileTone;
  chatSupported: boolean;
  chatUsable: boolean;
  chatModelValues: string[];
}

export function resolveProviderProfileState(profile: ProviderProfileConfig): ProviderProfileState {
  const plan = planProviderProfileStateRust(toRustProviderProfileState(profile));
  if (!plan) {
    return { tone: 'failed', chatSupported: false, chatUsable: false, chatModelValues: [] };
  }
  return {
    tone: plan.tone,
    chatSupported: plan.chatSupported,
    chatUsable: plan.chatUsable,
    chatModelValues: plan.chatModelValues,
  };
}

export function resetProviderProfileVerification(profile: ProviderProfileConfig): void {
  const resetPlan = planProviderVerificationResetRust(
    profile.models.map((model) => ({
      chatStatus: model.verification.chatStatus,
    })),
  );
  profile.models = profile.models.map((model, index) => ({
    ...model,
    verification: {
      chatStatus: resetPlan?.[index]?.chatStatus ?? 'unknown',
    },
  }));
}

/** 생성 테스트 결과를 모델 상태로 반영한다. 일시적 실패는 기존 검증 상태를 보존한다. */
export function resolveProviderModelVerification(
  previous: ProviderModelVerification,
  result: {
    valid: boolean;
    error?: string;
    failureKind?: ProviderValidationFailureKind;
  },
  now = Date.now(),
): ProviderModelVerification {
  if (result.valid) {
    return { chatStatus: 'success', lastCheckedAt: now };
  }
  const lastError = result.error?.trim() || undefined;
  const transient =
    result.failureKind === 'rate-limit' ||
    result.failureKind === 'server' ||
    result.failureKind === 'network';
  return {
    chatStatus: transient ? previous.chatStatus : 'failed',
    lastCheckedAt: now,
    ...(lastError ? { lastError } : {}),
  };
}

function toRustProviderProfileState(profile: ProviderProfileConfig): RustProviderStateInput {
  const profileLabel = getProviderProfileDisplayName(profile);
  return {
    strategy: profile.strategy,
    enabled: profile.enabled,
    apiKeyConfigured:
      profile.strategy === 'openAIChatGPT'
        ? chatGPTOAuth.isConnected(profile.id)
        : profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth'
          ? googleGeminiOAuth.isConnected(profile.id)
          : profile.apiKey.trim().length > 0,
    apiKeyRequired:
      profile.strategy === 'openAIChatGPT' ||
      (profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth')
        ? true
        : shouldRequireProviderApiKey(profile.strategy, profile.baseUrl),
    baseUrlConfigured: (profile.baseUrl?.trim().length ?? 0) > 0,
    models: profile.models
      .filter((model) => model.id.trim().length > 0)
      .map((model) => ({
        value: buildProviderModelRef(profile.id, model.id),
        label: `${profileLabel} / ${model.id}`,
        verificationStatus: model.verification.chatStatus,
      })),
  };
}
export type ParsedProviderModelRef =
  | {
      kind: 'profile';
      profileId: string;
      modelId: string;
    }
  | {
      kind: 'legacy';
      providerKey: ProviderKey;
      modelId: string;
    }
  | {
      kind: 'legacy-custom-openai';
      providerId: string;
      modelId: string;
    }
  | {
      kind: 'invalid';
      raw: string;
    };

export function buildProviderModelRef(profileId: string, modelId: string): string {
  return `profile:${profileId}:${modelId}`;
}

export function parseProviderModelRef(value: string): ParsedProviderModelRef {
  const raw = value.trim();
  const parts = raw.split(':');
  if (parts[0] === 'profile') {
    const profileId = parts[1] ?? '';
    const modelId = parts.slice(2).join(':');
    if (profileId && modelId) return { kind: 'profile', profileId, modelId };
    return { kind: 'invalid', raw };
  }
  if (parts[0] === 'customOpenAI') {
    const providerId = parts[1] ?? '';
    const modelId = parts.slice(2).join(':');
    if (providerId && modelId) return { kind: 'legacy-custom-openai', providerId, modelId };
    return { kind: 'invalid', raw };
  }
  if (PROVIDER_KEYS.includes(parts[0] as ProviderKey)) {
    const modelId = parts.slice(1).join(':');
    if (modelId) return { kind: 'legacy', providerKey: parts[0] as ProviderKey, modelId };
  }
  return { kind: 'invalid', raw };
}

export function upsertProviderProfileModel(
  models: readonly ProviderModelConfig[],
  candidate: ProviderModelConfig,
): ProviderModelConfig[] {
  const id = candidate.id.trim();
  if (!id) return [...models];
  const existing = models.find((model) => model.id === id);
  const lastError =
    candidate.verification.lastError ??
    (candidate.verification.chatStatus === existing?.verification.chatStatus &&
    candidate.verification.chatStatus !== 'success'
      ? existing?.verification.lastError
      : undefined);
  const merged: ProviderModelConfig = {
    id,
    kind: 'general',
    ...(candidate.maxInputTokens !== undefined
      ? { maxInputTokens: candidate.maxInputTokens }
      : existing?.maxInputTokens !== undefined
        ? { maxInputTokens: existing.maxInputTokens }
        : {}),
    ...(candidate.contextLength !== undefined
      ? { contextLength: candidate.contextLength }
      : existing?.contextLength !== undefined
        ? { contextLength: existing.contextLength }
        : {}),
    ...(candidate.maxOutputTokens !== undefined
      ? { maxOutputTokens: candidate.maxOutputTokens }
      : existing?.maxOutputTokens !== undefined
        ? { maxOutputTokens: existing.maxOutputTokens }
        : {}),
    ...(candidate.apiFormat
      ? { apiFormat: candidate.apiFormat }
      : existing?.apiFormat
        ? { apiFormat: existing.apiFormat }
        : {}),
    ...(candidate.supportedApiFormats && candidate.supportedApiFormats.length > 0
      ? { supportedApiFormats: [...candidate.supportedApiFormats] }
      : existing?.supportedApiFormats && existing.supportedApiFormats.length > 0
        ? { supportedApiFormats: [...existing.supportedApiFormats] }
        : {}),
    verification: {
      chatStatus:
        candidate.verification.chatStatus ?? existing?.verification.chatStatus ?? 'unknown',
      ...(candidate.verification.lastCheckedAt !== undefined
        ? { lastCheckedAt: candidate.verification.lastCheckedAt }
        : existing?.verification.lastCheckedAt !== undefined
          ? { lastCheckedAt: existing.verification.lastCheckedAt }
          : {}),
      ...(lastError ? { lastError } : {}),
    },
  };
  return [...models.filter((model) => model.id !== id), merged];
}

function createProviderModel(
  id: string,
  verification: Partial<ProviderModelVerification> = {},
): ProviderModelConfig {
  return {
    id,
    kind: 'general',
    verification: {
      chatStatus: verification.chatStatus ?? 'unknown',
      ...(verification.lastCheckedAt !== undefined
        ? { lastCheckedAt: verification.lastCheckedAt }
        : {}),
      ...(verification.lastError ? { lastError: verification.lastError } : {}),
    },
  };
}

function migrateProviderDefaultName(strategy: string, name: string): string {
  if (!name) return '';
  if (!LEGACY_PROVIDER_DEFAULT_NAMES[strategy]?.includes(name)) return name;
  return getProviderStrategyLabels()[strategy as ProviderStrategyKey] ?? name;
}

function isDefaultProviderName(strategy: ProviderStrategyKey, name: string): boolean {
  return (
    !name ||
    name === getProviderStrategyLabels()[strategy] ||
    Boolean(LEGACY_PROVIDER_DEFAULT_NAMES[strategy]?.includes(name))
  );
}

export function getProviderStrategyLabels(): Record<ProviderStrategyKey, string> {
  return {
    openai: t('providerOpenAIApiLegacy'),
    claude: 'Claude',
    ollama: 'Ollama',
    ollamaCloud: t('providerOllamaCloudLegacy'),
    openRouter: 'OpenRouter',
    opencode: 'OpenCode',
    commandCode: 'Command Code',
    gemini: t('providerGeminiLabel'),
    openAIChatGPT: t('providerChatGPTLabel'),
    openAICompatible: t('providerCustomEndpointLabel'),
  };
}

/** 카탈로그 순서를 그대로 유지하면서 드롭다운에 표시할 항목을 반환합니다. */
export function getChatProviderStrategies(): readonly ProviderStrategyKey[] {
  return CHAT_PROVIDER_STRATEGY_ORDER;
}

export function getProviderStrategyDescription(strategy: ProviderStrategyKey): string {
  switch (strategy) {
    case 'openAIChatGPT':
      return t('providerStrategyChatGPTDesc');
    case 'opencode':
      return t('providerStrategyOpenCodeDesc');
    case 'commandCode':
      return t('providerStrategyCommandCodeDesc');
    case 'gemini':
      return t('providerStrategyGeminiDesc');
    case 'claude':
      return t('providerStrategyClaudeDesc');
    case 'ollama':
      return t('providerStrategyOllamaDesc');
    case 'openRouter':
      return t('providerStrategyOpenRouterDesc');
    case 'openai':
      return t('providerStrategyOpenAIDesc');
    case 'openAICompatible':
      return t('providerStrategyCustomDesc');
    case 'ollamaCloud':
      return t('providerStrategyOllamaCloudDesc');
    default:
      return '';
  }
}

export function getProviderApiFormatLabel(format: ProviderApiFormat): string {
  switch (format) {
    case 'responses':
      return t('providerApiFormatResponses');
    case 'messages':
      return t('providerApiFormatMessages');
    case 'gemini':
      return t('providerApiFormatGemini');
    case 'chat':
      return t('providerApiFormatChat');
    default:
      return format;
  }
}

const LEGACY_PROFILE_IDS: Record<ProviderKey, string> = {
  openai: 'openai',
  claude: 'claude',
  ollama: 'ollama',
  ollamaCloud: 'ollama-cloud',
  openRouter: 'openrouter',
};
export interface MCPServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  transport?: 'stdio' | 'http' | 'sse';
  authTokenSecret?: string;
}
export function getCustomOpenAIProviderDisplayName(
  provider: Pick<CustomOpenAIProviderConfig, 'name'>,
): string {
  return provider.name.trim() || t('providerCustomDockTitle');
}
export interface SearchConfig {
  excludePaths: string[];
  excludeExts: string[];
  excludeChatFolder: boolean;
}
export interface ChatConfig {
  saveFolder: string;
  defaultModel: string;
  systemPrompt?: string;
  promptLibrary: PromptLibraryEntry[];
  activePromptId?: string;
  mcpToolExecutionPolicy: 'mentioned-auto' | 'always-manual' | 'always-auto';
  autoSaveEnabled: boolean;
  autoSaveDebounceMs: number;
  mcpMentionOnly: boolean;
}
export const DEFAULT_CHAT_SAVE_FOLDER = 'SuperpowerInsideChats';
export function normalizeChatSaveFolder(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value;
}
export interface ChatDebugTraceSettings {
  enabled: boolean;
}

/**
 * 채팅 파일 추적 기록 설정을 정상화합니다.
 *
 * 값이 없으면 빌드 종류를 따릅니다. 개발 빌드는 켜짐, 배포 번들은 꺼짐이 기본입니다.
 */
export function normalizeChatDebugTraceSettings(value: unknown): ChatDebugTraceSettings {
  const raw =
    typeof value === 'object' && value !== null
      ? (value as Partial<ChatDebugTraceSettings>)
      : undefined;
  // 배포 빌드에는 추적 코드가 없으므로 저장된 값과 무관하게 항상 꺼 둡니다.
  if (!DEBUG_TRACE_BUILD_ENABLED) return { enabled: false };
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : true,
  };
}
export interface SuperpowerInsideSettings {
  openai: ProviderConfig;
  claude: ProviderConfig;
  ollama: ProviderConfig;
  ollamaCloud: ProviderConfig;
  openRouter: ProviderConfig;
  customOpenAIProviders: CustomOpenAIProviderConfig[];
  providerProfiles: ProviderProfileConfig[];
  providerValidation: Record<string, ProviderValidationSnapshot>;
  quotaCheckIntervalSeconds: number;
  rag: SearchConfig;
  mcpServers: MCPServerConfig[];
  mcpPath: string;
  mcpIncludeWslPath: boolean;
  chat: ChatConfig;
  pluginAwareEnabled: boolean;
  autoSaveEnabled: boolean;
  autoSaveDebounceMs: number;
  language: Language;
  logging: LoggerConfig;
  chatDebugTrace: ChatDebugTraceSettings;
}
export const DEFAULT_SETTINGS: SuperpowerInsideSettings = {
  openai: {
    apiKey: '',
    baseUrl: 'https://api.openai.com',
    models: ['gpt-4o-mini'],
    enabled: false,
  },
  claude: {
    apiKey: '',
    baseUrl: 'https://api.anthropic.com',
    models: ['claude-3-5-sonnet-20241022'],
    enabled: false,
  },
  ollama: {
    apiKey: '',
    baseUrl: 'http://localhost:11434',
    models: ['llama3.1'],
    enabled: false,
  },
  ollamaCloud: {
    apiKey: '',
    baseUrl: 'https://ollama.com',
    models: ['llama3.1'],
    enabled: false,
  },
  openRouter: {
    apiKey: '',
    baseUrl: 'https://openrouter.ai/api',
    models: ['openrouter/auto'],
    enabled: false,
  },
  customOpenAIProviders: [],
  providerProfiles: [],
  providerValidation: {},
  quotaCheckIntervalSeconds: 30,
  rag: {
    excludePaths: ['.git', 'node_modules', 'attachments'],
    excludeExts: ['png', 'jpg', 'jpeg', 'gif', 'mp4', 'zip'],
    excludeChatFolder: true,
  },
  mcpServers: [createDefaultContext7McpServer()],
  mcpPath: '',
  mcpIncludeWslPath: false,
  chat: {
    saveFolder: DEFAULT_CHAT_SAVE_FOLDER,
    defaultModel: '',
    systemPrompt: '',
    promptLibrary: [],
    activePromptId: 'default-obsidian-knowledge-work',
    mcpToolExecutionPolicy: 'always-auto',
    autoSaveEnabled: true,
    autoSaveDebounceMs: 3000,
    mcpMentionOnly: false,
  },
  pluginAwareEnabled: false,
  autoSaveEnabled: true,
  autoSaveDebounceMs: 1000,
  language: 'en',
  logging: {
    minLevel: 'info',
    maxEntries: 1000,
    mirrorToConsole: true,
  },
  chatDebugTrace: {
    enabled: DEBUG_TRACE_BUILD_ENABLED,
  },
};

/** 저장된 RAG 설정에서 lexical 색인·원문 자격에 필요한 값만 정규화합니다. */
export function normalizeSearchConfig(value: unknown): SearchConfig {
  const source =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const defaults = DEFAULT_SETTINGS.rag;
  return {
    excludePaths: Array.isArray(source.excludePaths)
      ? source.excludePaths.filter((entry): entry is string => typeof entry === 'string')
      : [...defaults.excludePaths],
    excludeExts: Array.isArray(source.excludeExts)
      ? source.excludeExts.filter((entry): entry is string => typeof entry === 'string')
      : [...defaults.excludeExts],
    excludeChatFolder:
      typeof source.excludeChatFolder === 'boolean'
        ? source.excludeChatFolder
        : defaults.excludeChatFolder,
  };
}

function sameStringList(left: readonly string[] = [], right: readonly string[] = []): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort((a, b) => a.localeCompare(b, 'en'));
  const sortedRight = [...right].sort((a, b) => a.localeCompare(b, 'en'));
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function hasLegacyProviderTrace(key: ProviderKey, config: ProviderConfig): boolean {
  const defaults = DEFAULT_SETTINGS[key];
  return (
    config.enabled ||
    config.apiKey.trim().length > 0 ||
    (config.baseUrl ?? '') !== (defaults.baseUrl ?? '') ||
    !sameStringList(config.models, defaults.models)
  );
}

function normalizeProviderProfileModel(value: unknown): ProviderModelConfig | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (!id) return null;
  const verificationSource =
    typeof source.verification === 'object' &&
    source.verification !== null &&
    !Array.isArray(source.verification)
      ? (source.verification as Partial<ProviderModelVerification>)
      : {};
  const details = planProviderModelDetailsRust('openai', {
    data: [
      {
        id,
        context_length: source.contextLength,
        max_input_tokens: source.maxInputTokens,
        max_completion_tokens: source.maxOutputTokens,
      },
    ],
  })?.[0];
  const apiFormat = normalizeProviderApiFormat(source.apiFormat);
  const supportedApiFormats = Array.isArray(source.supportedApiFormats)
    ? [...new Set(source.supportedApiFormats.map(normalizeProviderApiFormat))].filter(
        (format): format is ProviderApiFormat => format !== undefined,
      )
    : [];
  return {
    ...createProviderModel(id, verificationSource),
    ...(details?.contextLength ? { contextLength: details.contextLength } : {}),
    ...(details?.maxInputTokens ? { maxInputTokens: details.maxInputTokens } : {}),
    ...(details?.maxOutputTokens ? { maxOutputTokens: details.maxOutputTokens } : {}),
    ...(apiFormat ? { apiFormat } : {}),
    ...(supportedApiFormats.length > 0 ? { supportedApiFormats } : {}),
  };
}

function normalizeProviderProfile(
  value: unknown,
  fallbackIndex: number,
): ProviderProfileConfig | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const id =
    typeof source.id === 'string' && source.id.trim()
      ? source.id.trim()
      : `profile-${fallbackIndex + 1}`;
  const strategy =
    source.strategy === 'ollamaCloud'
      ? 'ollama'
      : PROVIDER_KEYS.includes(source.strategy as ProviderKey)
        ? (source.strategy as ProviderKey)
        : source.strategy === 'openAICompatible' ||
            source.strategy === 'openAIChatGPT' ||
            source.strategy === 'opencode' ||
            source.strategy === 'commandCode' ||
            source.strategy === 'gemini'
          ? source.strategy
          : null;
  if (!strategy) return null;
  const rawModels = Array.isArray(source.models) ? source.models : [];
  const models = rawModels.reduce<ProviderModelConfig[]>((acc, model) => {
    const normalized = normalizeProviderProfileModel(model);
    return normalized ? upsertProviderProfileModel(acc, normalized) : acc;
  }, []);
  const capabilityOverrides = normalizeProviderCapabilityOverrides(source.capabilityOverrides);
  const rawName = typeof source.name === 'string' ? source.name.trim() : '';
  const sourceBaseUrl = typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '';
  const baseUrl =
    strategy === 'opencode'
      ? resolveOpenCodePlan(sourceBaseUrl) === 'go'
        ? OPENCODE_GO_BASE_URL
        : OPENCODE_DEFAULT_BASE_URL
      : source.strategy === 'ollamaCloud' && !sourceBaseUrl
        ? DEFAULT_SETTINGS.ollamaCloud.baseUrl
        : sourceBaseUrl;
  const geminiAuthMode =
    strategy === 'gemini' ? (source.geminiAuthMode === 'oauth' ? 'oauth' : 'apiKey') : undefined;
  const baseName =
    source.strategy === 'ollamaCloud' && (!rawName || rawName === 'Ollama (Cloud)')
      ? 'Ollama'
      : rawName && !isLocalizedValue('providerNewName', rawName)
        ? rawName
        : '';
  const normalizedName =
    baseName === 'Ollama'
      ? baseName
      : migrateProviderDefaultName(String(source.strategy), baseName);
  return {
    id,
    name: normalizedName,
    strategy,
    apiKey: typeof source.apiKey === 'string' ? source.apiKey : '',
    ...(typeof source.apiKeySecret === 'string' && source.apiKeySecret
      ? { apiKeySecret: source.apiKeySecret }
      : {}),
    ...(typeof source.relayApiKey === 'string' ? { relayApiKey: source.relayApiKey } : {}),
    baseUrl,
    ...(geminiAuthMode ? { geminiAuthMode } : {}),
    enabled: typeof source.enabled === 'boolean' ? source.enabled : false,
    models,
    ...(typeof source.useRequestUrl === 'boolean' ? { useRequestUrl: source.useRequestUrl } : {}),
    ...(capabilityOverrides ? { capabilityOverrides } : {}),
  };
}

export function getProviderProfileDisplayName(profile: ProviderProfileConfig): string {
  return profile.name.trim() || t('providerNewName');
}

function legacyProfileIdForCustomOpenAI(
  provider: Pick<CustomOpenAIProviderConfig, 'id'>,
  existingIds: ReadonlySet<string>,
): string {
  if (!existingIds.has(provider.id)) return provider.id;
  return `custom-${provider.id}`;
}

function findProfileForParsedRef(
  profiles: readonly ProviderProfileConfig[],
  parsed: ParsedProviderModelRef,
): ProviderProfileConfig | undefined {
  if (parsed.kind === 'profile') {
    return profiles.find((profile) => profile.id === parsed.profileId);
  }
  if (parsed.kind === 'legacy') {
    const profileId = LEGACY_PROFILE_IDS[parsed.providerKey];
    return profiles.find((profile) => profile.id === profileId);
  }
  if (parsed.kind === 'legacy-custom-openai') {
    return profiles.find(
      (profile) =>
        (profile.id === parsed.providerId || profile.id === `custom-${parsed.providerId}`) &&
        profile.strategy === 'openAICompatible',
    );
  }
  return undefined;
}

function migrateModelRef(profiles: readonly ProviderProfileConfig[], value: string): string {
  const parsed = parseProviderModelRef(value);
  const profile = findProfileForParsedRef(profiles, parsed);
  const modelId =
    parsed.kind === 'profile' || parsed.kind === 'legacy' || parsed.kind === 'legacy-custom-openai'
      ? parsed.modelId
      : '';
  if (!profile || !modelId) return '';
  const model = profile.models.find((item) => item.id === modelId);
  if (!model) return '';
  return buildProviderModelRef(profile.id, modelId);
}

export interface ResolvedProviderModelRef {
  profile: ProviderProfileConfig;
  model: ProviderModelConfig;
  modelId: string;
}

export function resolveProviderModelRef(
  settings: SuperpowerInsideSettings,
  value: string,
): ResolvedProviderModelRef | null {
  const parsed = parseProviderModelRef(value);
  const profile = findProfileForParsedRef(settings.providerProfiles, parsed);
  const modelId =
    parsed.kind === 'profile' || parsed.kind === 'legacy' || parsed.kind === 'legacy-custom-openai'
      ? parsed.modelId
      : '';
  if (!profile || !modelId) return null;
  const model = profile.models.find((item) => item.id === modelId);
  if (!model) return null;
  return { profile, model, modelId };
}

export function resolveUsableProviderModelRef(
  settings: SuperpowerInsideSettings,
  value: string,
): ResolvedProviderModelRef | null {
  const resolved = resolveProviderModelRef(settings, value);
  if (!resolved) return null;
  const state = resolveProviderProfileState(resolved.profile);
  const modelRef = buildProviderModelRef(resolved.profile.id, resolved.modelId);
  return state.chatModelValues.includes(modelRef) ? resolved : null;
}

export function migrateLegacyProviderProfiles(
  settings: SuperpowerInsideSettings,
): SuperpowerInsideSettings {
  const normalizedProfiles =
    settings.providerProfiles.length > 0
      ? settings.providerProfiles.reduce<ProviderProfileConfig[]>((acc, profile, index) => {
          const normalized = normalizeProviderProfile(profile, index);
          return normalized ? [...acc, normalized] : acc;
        }, [])
      : [];

  const profiles = normalizedProfiles;
  if (profiles.length === 0) {
    const legacyRefs = [settings.chat.defaultModel]
      .map((value) => parseProviderModelRef(value))
      .filter((parsed): parsed is Exclude<ParsedProviderModelRef, { kind: 'invalid' }> => {
        return parsed.kind !== 'invalid';
      });

    const existingIds = new Set<string>();
    for (const key of PROVIDER_KEYS) {
      const config = settings[key];
      const profileId = LEGACY_PROFILE_IDS[key];
      const hasProviderTrace = hasLegacyProviderTrace(key, config);
      const referenced = legacyRefs.some((ref) => ref.kind === 'legacy' && ref.providerKey === key);
      if (!hasProviderTrace && !referenced) continue;
      existingIds.add(profileId);
      const models = config.models.reduce<ProviderModelConfig[]>((acc, model) => {
        if (!model.trim()) return acc;
        return upsertProviderProfileModel(acc, createProviderModel(model));
      }, []);
      profiles.push({
        id: profileId,
        name: key === 'ollamaCloud' ? PROVIDER_LABELS.ollama : PROVIDER_LABELS[key],
        strategy: key === 'ollamaCloud' ? 'ollama' : key,
        apiKey: config.apiKey,
        baseUrl:
          key === 'ollamaCloud'
            ? config.baseUrl?.trim() || DEFAULT_SETTINGS.ollamaCloud.baseUrl
            : config.baseUrl,
        enabled: config.enabled,
        models,
      });
    }

    for (const provider of settings.customOpenAIProviders) {
      const profileId = legacyProfileIdForCustomOpenAI(provider, existingIds);
      existingIds.add(profileId);
      const models = provider.models.reduce<ProviderModelConfig[]>((acc, model) => {
        if (!model.trim()) return acc;
        return upsertProviderProfileModel(acc, createProviderModel(model));
      }, []);
      profiles.push({
        id: profileId,
        name: provider.name.trim() || 'OpenAI-Compatible',
        strategy: 'openAICompatible',
        apiKey: provider.apiKey,
        baseUrl: provider.baseUrl,
        enabled: provider.enabled,
        models,
        useRequestUrl: provider.useRequestUrl ?? true,
        ...(provider.capabilityOverrides
          ? { capabilityOverrides: provider.capabilityOverrides }
          : {}),
      });
    }
  }

  const nextChat = {
    ...settings.chat,
    defaultModel: migrateModelRef(profiles, settings.chat.defaultModel),
  };

  return {
    ...settings,
    providerProfiles: profiles,
    chat: nextChat,
  };
}

export interface PluginLike {
  getLexicalIndexService?(): import('./core/lexical-index-service').LexicalIndexService | null;
  readonly retiredArtifacts?: RetiredArtifactService;
  app: App;
  manifest?: { id?: string; version?: string };
  settings: SuperpowerInsideSettings;
  getSearchRuntimeState(): {
    searchStatus: SearchStatusSummary | null;
    hasIndexer: boolean;
    lastInitError: string | null;
    lastInitSkippedReason: string | null;
    initRunning?: boolean;
  };
  saveSettings(options?: { reinitSearch?: boolean; reinitMcp?: boolean }): Promise<{
    success: boolean;
    mcpErrors?: string[];
  }>;
  saveSettingsLight(): Promise<void>;
  reconnectMCP(): Promise<string[]>;
  resetPluginData(): Promise<void>;
  initSearchIndex(): Promise<void>;
  ensureSearchRuntimeInitialized(): Promise<boolean>;
  prepareSearchForChat(): Promise<boolean>;
  isSearchIndexing(): boolean;
  isSearchIndexingPaused?(): boolean;
  pauseSearchIndexing?(): boolean;
  resumeSearchIndexing?(): boolean;
  getUnreadableIndexDocuments?(): import('./core/lexical-index-service').LexicalUnreadableDocument[];
  getRetrievalReadiness(): ChatRetrievalReadiness;
  getSearchIndexingProgressSummary?():
    import('./core/indexing-progress').SearchIndexingProgressSummary | null;
  getSearchStatusSnapshot?(): import('./core/search-status').SearchStatusSnapshot;
  createIndexedDbName(kind: string): string;
  mcpRegistry: MCPRegistry | null;
  mcpConnectionState?: MCPConnectionState;
  mcpLastErrors?: string[];
  refreshBus: import('./utils/refresh-bus').RefreshBus;
  updateChecker?: PluginUpdateChecker | null;
  providerQuota?: import('./llm/provider-quota-service').ProviderQuotaService | null;
  logger: AppLogger;
}
// 탭 타입 및 설정
type SettingsTabId = 'general' | 'providers' | 'rag' | 'chat' | 'mcp' | 'advanced';
export function buildSettingsTabs(): {
  id: SettingsTabId;
  label: string;
}[] {
  return [
    { id: 'general', label: t('tabGeneral') },
    { id: 'providers', label: t('tabProviders') },
    { id: 'rag', label: t('tabSearch') },
    { id: 'chat', label: t('tabChat') },
    { id: 'mcp', label: t('tabMcp') },
  ];
}
interface SettingsSaveOptions {
  reinitSearch: boolean;
  reinitMcp: boolean;
}
interface SettingsStatusBandAction {
  label: string;
  icon?: string;
  primary?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  disabled?: boolean;
}

interface SettingsStatusBandRefs {
  band: HTMLElement;
  headline: HTMLElement;
  meta: HTMLElement;
  detail: HTMLElement;
  extra: HTMLElement;
  actions: HTMLElement;
  actionButton: HTMLButtonElement | null;
  secondaryActionButton: HTMLButtonElement | null;
  reasonEl: HTMLElement;
  setTone(tone: StatusTone): void;
  setHeadline(text: string): void;
  setMeta(text: string | null): void;
  setDetail(text: string | null): void;
}

function createLightSaveOptions(): SettingsSaveOptions {
  return { reinitSearch: false, reinitMcp: false };
}

function normalizeSaveOptions(options: Partial<SettingsSaveOptions>): SettingsSaveOptions {
  return {
    reinitSearch: options.reinitSearch ?? false,
    reinitMcp: options.reinitMcp ?? false,
  };
}

function mergeSaveOptions(
  current: SettingsSaveOptions,
  next: SettingsSaveOptions,
): SettingsSaveOptions {
  return {
    reinitSearch: current.reinitSearch || next.reinitSearch,
    reinitMcp: current.reinitMcp || next.reinitMcp,
  };
}

interface ProviderModelImportCandidate {
  maxInputTokens?: number;
  id: string;
  name?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  apiFormat?: ProviderApiFormat;
  supportedApiFormats?: ProviderApiFormat[];
}

export class ProviderModelImportModal extends Modal {
  private readonly candidates: ProviderModelImportCandidate[];
  private readonly existingIds: ReadonlySet<string>;
  private readonly selectedIds = new Set<string>();
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private addButton: HTMLButtonElement | null = null;
  private query = '';

  constructor(
    app: App,
    options: {
      providerName: string;
      candidates: readonly ProviderModelImportCandidate[];
      existingIds: ReadonlySet<string>;
      onSubmit: (modelIds: string[]) => Promise<boolean>;
    },
  ) {
    super(app);
    this.candidates = [...options.candidates]
      .filter((model) => model.id.trim() && !options.existingIds.has(model.id))
      .sort((a, b) => a.id.localeCompare(b.id, 'en'));
    this.existingIds = options.existingIds;
    this.onSubmit = options.onSubmit;
    this.providerName = options.providerName;
  }

  private visibleLimit = 150;
  private readonly providerName: string;
  private readonly onSubmit: (modelIds: string[]) => Promise<boolean>;

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('superpower-inside-provider-import-modal');
    this.setTitle(t('providerImportModelsTitle'));
    contentEl.createDiv({
      cls: 'superpower-inside-provider-import-desc',
      text: t('providerImportModelsDesc', { v0: this.providerName }),
    });

    const searchRow = contentEl.createDiv({ cls: 'superpower-inside-provider-import-search-row' });
    const searchInput = searchRow.createEl('input', {
      cls: 'superpower-inside-provider-import-search',
      attr: {
        type: 'text',
        placeholder: t('providerImportSearchPlaceholder'),
        'aria-label': t('providerImportSearchPlaceholder'),
      },
    });
    this.countEl = searchRow.createDiv({
      cls: 'superpower-inside-provider-import-count',
      attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    searchInput.addEventListener('input', () => {
      this.query = searchInput.value.trim().toLowerCase();
      this.visibleLimit = 150;
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: 'superpower-inside-provider-import-list' });
    const footer = contentEl.createDiv({ cls: 'superpower-inside-provider-import-footer' });
    const cancelButton = footer.createEl('button', {
      text: t('cancel'),
      attr: { type: 'button' },
    });
    cancelButton.addEventListener('click', () => this.close());
    this.addButton = footer.createEl('button', {
      cls: 'mod-cta',
      text: t('providerImportAddSelected'),
      attr: { type: 'button' },
    });
    this.addButton.addEventListener('click', () => {
      void this.submitSelection();
    });

    this.renderList();
    searchInput.focus();
  }

  private async submitSelection(): Promise<void> {
    if (!this.addButton || this.selectedIds.size === 0) return;
    this.addButton.disabled = true;
    try {
      if (await this.onSubmit([...this.selectedIds])) this.close();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(t('autoSaveFailedNotice', { message }), 7000);
    } finally {
      if (this.addButton?.isConnected) this.addButton.disabled = false;
    }
  }

  private renderList(): void {
    if (!this.listEl || !this.countEl) return;
    this.listEl.empty();
    const filtered = this.candidates.filter((model) => {
      if (!this.query) return true;
      return (
        model.id.toLowerCase().includes(this.query) ||
        (model.name?.toLowerCase().includes(this.query) ?? false)
      );
    });
    const visible = filtered.slice(0, this.visibleLimit);
    this.refreshSelectionSummary(filtered.length);
    if (this.candidates.length === 0) {
      this.listEl.createDiv({
        cls: 'superpower-inside-provider-import-empty',
        text: t('providerImportNoNewModels'),
      });
      return;
    }
    if (filtered.length === 0) {
      this.listEl.createDiv({
        cls: 'superpower-inside-provider-import-empty',
        text: t('providerImportNoMatches'),
      });
      return;
    }
    for (const model of visible) {
      const row = this.listEl.createEl('label', {
        cls: 'superpower-inside-provider-import-row',
      });
      const checkbox = row.createEl('input', {
        attr: { type: 'checkbox' },
      });
      checkbox.checked = this.selectedIds.has(model.id);
      checkbox.disabled = this.existingIds.has(model.id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          this.selectedIds.add(model.id);
        } else {
          this.selectedIds.delete(model.id);
        }
        this.refreshSelectionSummary(filtered.length);
      });
      const copy = row.createSpan({ cls: 'superpower-inside-provider-import-row-copy' });
      copy.createSpan({ cls: 'superpower-inside-provider-import-model-id', text: model.id });
      const metaParts = [
        model.name && model.name !== model.id ? model.name : '',
        model.contextLength ? t('providerImportContext', { v0: model.contextLength }) : '',
      ].filter(Boolean);
      if (metaParts.length > 0) {
        copy.createSpan({
          cls: 'superpower-inside-provider-import-model-meta',
          text: metaParts.join(' / '),
        });
      }
    }
    if (filtered.length > visible.length) {
      const more = this.listEl.createEl('button', {
        text: t('settingsShowMore', { count: filtered.length - visible.length }),
        attr: { type: 'button' },
      });
      more.addEventListener('click', () => {
        this.visibleLimit += 150;
        this.renderList();
      });
    }
  }

  private refreshSelectionSummary(filteredCount: number): void {
    if (!this.countEl) return;
    this.countEl.setText(
      t('providerImportCount', {
        v0: this.selectedIds.size,
        v1: filteredCount,
      }),
    );
    if (this.addButton) {
      this.addButton.disabled = this.selectedIds.size === 0;
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class SuperpowerInsideSettingTab extends PluginSettingTab {
  private readonly providerQuotaElements = new Map<string, HTMLElement>();
  private plugin: PluginLike;
  private mcpStatusEventRef: EventRef | null = null;
  private activeTab: SettingsTabId = 'general';
  private tabsControl: TabsElements | null = null;
  private tabPanels: Map<SettingsTabId, HTMLDivElement> = new Map();
  private builtTabPanelIds: Set<SettingsTabId> = new Set();
  private saveTimeout: number | null = null;
  private pendingSave = false;
  private saveStateEl: HTMLElement | null = null;
  private saveState: 'saved' | 'pending' | 'saving' | 'error' = 'saved';
  private saveChain: Promise<void> = Promise.resolve();
  private saveRevision = 0;
  private mcpDraftJson: string | null = null;
  private mcpDraftRevision = 0;
  private mcpApplying = false;
  private mcpLintTimeout: number | null = null;
  private mcpServerListRenderer: (() => void) | null = null;
  private chatStatusBody: HTMLElement | null = null;
  private chatModelDropdownEl: HTMLSelectElement | null = null;
  private readonly openDisclosures = new Set<string>();
  private pendingModelRefresh = false;
  private pendingSaveOptions: SettingsSaveOptions = createLightSaveOptions();
  private defaultModelDropdownEl: HTMLSelectElement | null = null;
  private defaultModelActionButton: HTMLButtonElement | null = null;
  private generalStatusBody: HTMLElement | null = null;
  private generalStatusSignature: string | null = null;
  private chatStatusSignature: string | null = null;
  private chatFolderExcludeDescriptionRenderer: (() => void) | null = null;
  private providerModelSectionRenderers = new Map<string, () => void>();
  // RefreshAction 인스턴스 (생명주기 == 탭 활성화 기간)
  private mcpStatusRefresh: RefreshAction | null = null;
  private excludeCountRenderer: (() => void) | null = null;
  private metadataPopoverControllers: Array<{ destroy(): void }> = [];
  private frontmatterExclusionRenderer: (() => void) | null = null;
  private fileScopeRenderer: (() => void) | null = null;
  // RAG 상태 패널의 DOM 참조 (부분 업데이트용)
  private searchStatusBody: HTMLElement | null = null;
  private searchStatusBand: SettingsStatusBandRefs | null = null;
  private searchIndexActionRunning = false;
  private updateIndexButton: HTMLButtonElement | null = null;
  private reindexAllButton: HTMLButtonElement | null = null;
  private pauseIndexButton: HTMLButtonElement | null = null;
  private searchUnreadableRow: HTMLElement | null = null;
  private searchUnreadableSummary: HTMLElement | null = null;
  private searchUnreadableButton: HTMLButtonElement | null = null;
  private unreadableSummarySequence = 0;
  private excludeFieldSequence = 0;
  private providerStatusBody: HTMLElement | null = null;
  private updateNoticeEl: HTMLElement | null = null;
  // RefreshBus 구독 해제 함수들
  private refreshBusUnsubscribers: (() => void)[] = [];
  private expandedProviderProfileId: string | null = null;
  constructor(app: App, plugin: PluginLike) {
    super(app, plugin as unknown as Plugin);
    this.plugin = plugin;
  }
  debouncedSave(options: Partial<SettingsSaveOptions> = {}): void {
    this.saveRevision++;
    this.saveState = 'pending';
    this.renderSaveState();
    this.refreshGeneralStatusSection();
    this.refreshChatStatusSection();
    this.pendingSaveOptions = mergeSaveOptions(
      this.pendingSaveOptions,
      normalizeSaveOptions(options),
    );
    if (!this.plugin.settings.autoSaveEnabled) {
      const saveOptions = this.consumePendingSaveOptions();
      void this.saveSettingsWithFeedback(saveOptions);
      return;
    }
    this.pendingSave = true;
    if (this.saveTimeout) {
      window.clearTimeout(this.saveTimeout);
    }
    this.saveTimeout = window.setTimeout(() => {
      this.saveTimeout = null;
      this.pendingSave = false;
      const saveOptions = this.consumePendingSaveOptions();
      void this.saveSettingsWithFeedback(saveOptions);
    }, this.plugin.settings.autoSaveDebounceMs);
  }
  private debouncedSearchSave(): void {
    this.debouncedSave({ reinitSearch: true });
    this.fileScopeRenderer?.();
    this.excludeCountRenderer?.();
  }
  private debouncedProviderSave(reinitSearch = true): void {
    this.pendingModelRefresh = true;
    this.debouncedSave({ reinitSearch });
  }
  private notifyProviderModelsChanged(): void {
    this.plugin.refreshBus.emit('models', { status: 'success' });
  }
  flushSave(): void {
    if (this.saveTimeout) {
      window.clearTimeout(this.saveTimeout);
      this.saveTimeout = null;
    }
    if (this.pendingSave) {
      this.pendingSave = false;
      const saveOptions = this.consumePendingSaveOptions();
      void this.saveSettingsWithFeedback(saveOptions);
    }
  }
  private consumePendingSaveOptions(): SettingsSaveOptions {
    const options = this.pendingSaveOptions;
    this.pendingSaveOptions = createLightSaveOptions();
    return options;
  }
  private saveSettingsWithFeedback(options: SettingsSaveOptions): Promise<void> {
    const revision = this.saveRevision;
    const refreshModels = this.pendingModelRefresh;
    this.pendingModelRefresh = false;
    const save = async (): Promise<void> => {
      this.saveState = 'saving';
      this.renderSaveState();
      try {
        const result = await this.plugin.saveSettings(options);
        if (!result.success) throw new Error(t('settingsApplyFailed'));
        if (refreshModels) this.notifyProviderModelsChanged();
        if (revision === this.saveRevision && !this.pendingSave) this.saveState = 'saved';
      } catch {
        this.pendingModelRefresh ||= refreshModels;
        this.pendingSaveOptions = mergeSaveOptions(this.pendingSaveOptions, options);
        this.saveState = 'error';
        new Notice(t('settingsSaveFailed'), 7000);
      }
      this.renderSaveState();
    };
    this.saveChain = this.saveChain.then(save);
    return this.saveChain;
  }
  private renderSaveState(): void {
    const el = this.saveStateEl;
    if (!el?.isConnected) return;
    el.empty();
    el.setAttribute('data-save-state', this.saveState);
    el.createSpan({
      text: t(
        this.saveState === 'saved'
          ? 'settingsSaved'
          : this.saveState === 'pending'
            ? 'settingsSavePending'
            : this.saveState === 'saving'
              ? 'settingsSaving'
              : 'settingsSaveFailed',
      ),
    });
    if (this.saveState === 'error') {
      const button = el.createEl('button', {
        text: t('settingsSaveRetry'),
        attr: { type: 'button' },
      });
      button.addEventListener('click', () => {
        void this.saveSettingsWithFeedback(this.consumePendingSaveOptions());
      });
    }
  }
  private refreshChatStatusSection(): void {
    if (this.chatStatusBody?.isConnected) this.renderChatStatus(this.chatStatusBody);
  }
  private preserveSettingsFocus(container: HTMLElement, render: () => void): void {
    const active = container.ownerDocument.activeElement;
    const controls = Array.from(
      container.querySelectorAll<HTMLElement>('input, textarea, select, button'),
    );
    const index = controls.findIndex((control) => control === active);
    const label = index >= 0 ? controls[index].getAttribute('aria-label') : null;
    const providerKey =
      index >= 0
        ? controls[index].closest<HTMLElement>('[data-provider-key]')?.dataset.providerKey
        : undefined;
    const scrollTop = this.containerEl.scrollTop;
    render();
    this.labelSettingsControls(container);
    const next = Array.from(
      container.querySelectorAll<HTMLElement>('input, textarea, select, button'),
    );
    if (index >= 0) {
      const target = label
        ? next.find(
            (control) =>
              control.getAttribute('aria-label') === label &&
              control.closest<HTMLElement>('[data-provider-key]')?.dataset.providerKey ===
                providerKey &&
              control.getClientRects().length > 0,
          )
        : next[index];
      target?.focus({ preventScroll: true });
    }
    this.containerEl.scrollTop = scrollTop;
  }
  hide(): void {
    if (this.mcpLintTimeout !== null) window.clearTimeout(this.mcpLintTimeout);
    this.mcpLintTimeout = null;
    this.saveStateEl = null;
    this.unregisterMcpStatusEvent();
    // RefreshAction 인스턴스 정리
    this.mcpStatusRefresh?.detach();
    this.mcpStatusRefresh = null;
    this.excludeCountRenderer = null;
    this.frontmatterExclusionRenderer = null;
    this.fileScopeRenderer = null;
    this.unregisterRefreshBusSubscriptions();
    this.resetSearchDomReferences();
    this.flushSave();
    super.hide();
  }
  private resetSearchDomReferences(): void {
    for (const controller of this.metadataPopoverControllers) controller.destroy();
    this.metadataPopoverControllers = [];
    this.generalStatusBody = null;
    this.generalStatusSignature = null;
    this.mcpServerListRenderer = null;
    this.chatStatusBody = null;
    this.chatStatusSignature = null;
    this.chatModelDropdownEl = null;
    this.defaultModelDropdownEl = null;
    this.defaultModelActionButton = null;
    this.chatFolderExcludeDescriptionRenderer = null;
    this.providerModelSectionRenderers.clear();
    this.excludeCountRenderer = null;
    this.fileScopeRenderer = null;
    this.frontmatterExclusionRenderer = null;
    this.searchStatusBody = null;
    this.searchStatusBand = null;
    this.searchIndexActionRunning = false;
    this.updateIndexButton = null;
    this.reindexAllButton = null;
    this.pauseIndexButton = null;
    this.searchUnreadableRow = null;
    this.searchUnreadableSummary = null;
    this.searchUnreadableButton = null;
    this.providerStatusBody = null;
    this.providerQuotaElements.clear();
    this.updateNoticeEl = null;
  }
  display(): void {
    this.renderSettingsView();
  }

  private renderSettingsView(): void {
    this.preserveSettingsFocus(this.containerEl, () => this.buildSettingsView());
  }

  private buildSettingsView(): void {
    const { containerEl } = this;
    containerEl.setAttribute('lang', this.plugin.settings.language);
    this.unregisterRefreshBusSubscriptions();
    this.resetSearchDomReferences();
    this.tabsControl = null;
    this.tabPanels.clear();
    this.builtTabPanelIds.clear();
    containerEl.empty();
    // RefreshBus 구독: 이벤트 수신 시 부분 업데이트
    const bus = this.plugin.refreshBus;
    if (bus) {
      this.registerQuotaRefreshEvents();
      this.refreshBusUnsubscribers.push(
        bus.on('rag', (result) => {
          this.refreshGeneralStatusSection();
          if (this.plugin.isSearchIndexing() || this.plugin.getSearchStatusSnapshot?.()?.indexing) {
            this.updateSearchIndexingProgress();
            return;
          }
          this.updateSearchStats(result.detail);
          this.refreshFileTypeSummary();
        }),
      );

      this.refreshBusUnsubscribers.push(
        bus.on('models', () => {
          this.refreshGeneralStatusSection();
          this.repopulateDefaultModelDropdown();
          this.refreshChatStatusSection();
        }),
      );
      this.refreshBusUnsubscribers.push(
        bus.on('mcp', () => {
          this.refreshMcpStatusSection();
          this.refreshGeneralStatusSection();
        }),
      );

      this.refreshBusUnsubscribers.push(
        bus.on('exclude-counts', () => {
          this.excludeCountRenderer?.();
          this.frontmatterExclusionRenderer?.();
          this.fileScopeRenderer?.();
        }),
      );
    }
    containerEl.addClass('superpower-inside-settings-root');
    // 헤더
    const heading = new Setting(containerEl).setName(t('settingsTitle')).setHeading();
    heading.settingEl.addClass('superpower-inside-settings-heading');
    this.saveStateEl = heading.controlEl.createDiv({
      cls: 'superpower-inside-settings-save-state',
      attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    this.renderSaveState();
    // 새 버전 안내: 모든 탭 위, 설정 창 맨 앞에서 보입니다.
    this.updateNoticeEl = containerEl.createDiv({
      cls: 'superpower-inside-settings-update',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    this.refreshUpdateNotice();
    // 탭 바
    this.tabsControl = createTabs(containerEl, {
      ariaLabel: t('settingsTitle'),
      tabs: buildSettingsTabs(),
      activeId: this.activeTab,
      tabIdPrefix: 'superpower-inside-settings-tab-',
      panelIdPrefix: 'superpower-inside-settings-panel-',
      onSelect: (id) => this.switchTab(id as SettingsTabId),
    });
    // 탭 콘텐츠 패널
    buildSettingsTabs().forEach((tab) => {
      const panel = containerEl.createDiv({
        cls: 'superpower-inside-tab-panel',
        attr: {
          id: `superpower-inside-settings-panel-${tab.id}`,
          role: 'tabpanel',
          'aria-labelledby': `superpower-inside-settings-tab-${tab.id}`,
          tabindex: '0',
        },
      });
      panel.hidden = true;
      this.tabPanels.set(tab.id, panel);
    });
    // 첫 번째 탭을 활성 상태로 초기화
    this.switchTab(this.activeTab);
  }
  private unregisterRefreshBusSubscriptions(): void {
    for (const unsub of this.refreshBusUnsubscribers) {
      unsub();
    }
    this.refreshBusUnsubscribers = [];
  }
  private buildTabPanel(tabId: SettingsTabId): void {
    if (this.builtTabPanelIds.has(tabId)) return;
    const panel = this.tabPanels.get(tabId);
    if (!panel) return;
    panel.empty();
    switch (tabId) {
      case 'general':
        this.buildGeneralTab(panel);
        break;
      case 'providers':
        this.buildProvidersTab(panel);
        break;
      case 'rag':
        this.buildSearchTab(panel);
        break;
      case 'chat':
        this.buildChatTab(panel);
        break;
      case 'mcp':
        this.buildMCPTab(panel);
        break;
      case 'advanced':
        this.buildAdvancedTab(panel);
        break;
    }
    this.labelSettingsControls(panel);
    this.builtTabPanelIds.add(tabId);
  }
  private labelSettingsControls(container: HTMLElement): void {
    for (const control of Array.from(
      container.querySelectorAll<HTMLElement>('input, textarea, select, [role="switch"]'),
    )) {
      if (control.hasAttribute('aria-label') || control.hasAttribute('aria-labelledby')) continue;
      const name = control
        .closest('.setting-item')
        ?.querySelector('.setting-item-name')
        ?.textContent?.trim();
      if (name) control.setAttribute('aria-label', name);
    }
  }
  private switchTab(tabId: SettingsTabId): void {
    // 활성 탭 업데이트
    this.activeTab = tabId;
    this.buildTabPanel(tabId);
    this.tabsControl?.setActive(tabId);
    const activeButton = this.tabsControl?.tabs.get(tabId);
    if (typeof activeButton?.scrollIntoView === 'function') {
      activeButton.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    // 패널 표시 토글: 활성 패널 하나만 표시합니다.
    this.tabPanels.forEach((panel, id) => {
      const active = id === tabId;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    });
    if (tabId === 'general') {
      this.refreshGeneralTab();
    }
  }
  private refreshGeneralTab(): void {
    this.refreshGeneralStatusSection();
    this.repopulateDefaultModelDropdown();
  }
  /**
   * 설정 창 맨 앞 새 버전 안내를 다시 그립니다.
   * 새 릴리스가 확인된 동안에만 보이고, 열려 있지 않은 설정 창은 건너뜁니다.
   */
  refreshUpdateNotice(): void {
    const containerEl = this.updateNoticeEl;
    if (!containerEl || !containerEl.isConnected) return;
    const outdated = this.plugin.updateChecker?.available ?? false;
    containerEl.toggleClass('is-visible', outdated);
    containerEl.empty();
    if (!outdated) return;
    const icon = containerEl.createSpan({ cls: 'superpower-inside-settings-update-icon' });
    setIcon(icon, 'download');
    const copy = containerEl.createDiv({ cls: 'superpower-inside-settings-update-copy' });
    copy.createDiv({
      cls: 'superpower-inside-settings-update-title',
      text: t('settingsUpdateTitle'),
    });
    copy.createDiv({
      cls: 'superpower-inside-settings-update-detail',
      text: t('settingsUpdateDetail'),
    });
  }

  private refreshGeneralStatusSection(): void {
    const statusBody = this.generalStatusBody;
    if (!statusBody || !statusBody.isConnected) return;
    this.renderGeneralStatus(statusBody);
  }
  /** General 탭의 기본 모델 dropdown만 다시 채웁니다 (full rebuild 대신). */
  private repopulateDefaultModelDropdown(): void {
    const modelPlan = resolveChatModelPlan(this.plugin.settings);
    const allModels = modelPlan.options;
    for (const dropdown of [this.defaultModelDropdownEl, this.chatModelDropdownEl]) {
      if (!dropdown?.isConnected) continue;
      dropdown.empty();
      if (allModels.length === 0) {
        const opt = dropdown.createEl('option');
        opt.value = '';
        opt.text = t('noModelsEnabled');
        dropdown.disabled = true;
      } else {
        if (!allModels.some((option) => option.value === this.plugin.settings.chat.defaultModel)) {
          const opt = dropdown.createEl('option');
          opt.value = '';
          opt.text = t('chatReadinessSelectModelAction');
        }
        for (const m of allModels) {
          const opt = dropdown.createEl('option');
          opt.value = m.value;
          opt.text = m.label;
        }
        dropdown.value = this.plugin.settings.chat.defaultModel;
        dropdown.disabled = false;
      }
    }
    if (this.defaultModelActionButton) {
      this.defaultModelActionButton.hidden = allModels.length > 0;
    }
  }
  private createSettingsSection(
    containerEl: HTMLElement,
    titleText: string,
    options: {
      description?: string;
      className?: string;
      variantClass?: string;
      icon?: string;
      action?: { label: string; icon: string; onClick: () => void };
    } = {},
  ): { section: HTMLElement; body: HTMLElement; action: HTMLButtonElement | null } {
    const actionHost = options.action
      ? containerEl.createDiv({ cls: 'superpower-inside-hidden' })
      : null;
    const actionControl =
      actionHost && options.action
        ? createIconButton(actionHost, {
            icon: options.action.icon,
            ariaLabel: options.action.label,
            title: options.action.label,
            onClick: () => options.action?.onClick(),
          })
        : undefined;
    const elements = createSection(containerEl, {
      icon: options.icon ?? 'sliders-horizontal',
      title: titleText,
      description: options.description,
      action: actionControl,
    });
    actionHost?.remove();
    const titleEl = elements.header.querySelector<HTMLElement>(
      '.superpower-inside-section-title',
    );
    titleEl?.setAttribute('role', 'heading');
    titleEl?.setAttribute('aria-level', '3');
    const extraClasses = [options.variantClass, options.className]
      .filter((value): value is string => Boolean(value))
      .flatMap((value) => value.split(/\s+/).filter(Boolean));
    for (const cls of extraClasses) elements.root.addClass(cls);
    return { section: elements.root, body: elements.body, action: actionControl ?? null };
  }
  private createSettingsStatusBand(
    containerEl: HTMLElement,
    options: {
      tone: StatusTone;
      headline: string;
      meta?: string;
      detail?: string;
      className?: string;
      live?: boolean;
      action?: SettingsStatusBandAction;
      secondaryAction?: SettingsStatusBandAction;
      reason?: string;
    },
  ): SettingsStatusBandRefs {
    const elements = createStatusBand(containerEl, {
      tone: options.tone,
      headline: options.headline,
      meta: options.meta ?? '',
      detail: options.detail ?? '',
      live: options.live !== false,
    });
    const band = elements.root;
    if (options.className) {
      for (const cls of options.className.split(/\s+/).filter(Boolean)) band.addClass(cls);
    }
    if (options.live !== false) {
      elements.headlineEl.setAttribute('role', 'status');
      elements.headlineEl.setAttribute('aria-atomic', 'true');
    }
    const bodyEl =
      band.querySelector<HTMLElement>('.superpower-inside-status-band-body') ?? band;
    const extra = bodyEl.createDiv({ cls: 'superpower-inside-status-band-extra' });
    const actions = band.createDiv({ cls: 'superpower-inside-status-band-action' });
    const createActionButton = (
      action: SettingsStatusBandAction,
      primaryAllowed: boolean,
    ): HTMLButtonElement => {
      const button = createButton(actions, {
        label: action.label,
        icon: action.icon,
        variant: primaryAllowed && action.primary ? 'primary' : 'secondary',
        ariaLabel: action.ariaLabel ?? action.label,
        disabled: action.disabled ?? false,
        onClick: action.onClick,
      });
      button.title = action.ariaLabel ?? action.label;
      return button;
    };
    const actionButton = options.action ? createActionButton(options.action, true) : null;
    const secondaryActionButton = options.secondaryAction
      ? createActionButton(options.secondaryAction, false)
      : null;
    const reasonEl = actions.createDiv({ cls: 'superpower-inside-status-band-reason' });
    reasonEl.setText(options.reason ?? '');
    reasonEl.hidden = !options.reason;
    return {
      band,
      headline: elements.headlineEl,
      meta: elements.metaEl,
      detail: elements.detailEl,
      extra,
      actions,
      actionButton,
      secondaryActionButton,
      reasonEl,
      setTone: (tone) => elements.setTone(tone),
      setHeadline: (text) => elements.setHeadline(text),
      setMeta: (text) => elements.setMeta(text),
      setDetail: (text) => elements.setDetail(text),
    };
  }
  private createSettingsStatusRow(
    containerEl: HTMLElement,
    options: {
      label: string;
      value: string;
      statusLabel: string;
      detail: string;
      tone: StatusTone;
      onActivate?: () => void;
    },
  ): HTMLElement {
    const row = createRow(containerEl, {
      label: options.label,
      description: options.detail || undefined,
      value: options.value !== options.statusLabel ? options.value : undefined,
      onClick: options.onActivate,
    });
    row.root.addClass(`is-${options.tone}`);
    const state = createToneStatus(row.control, {
      tone: options.tone,
      text: options.statusLabel,
      className: 'superpower-inside-row-state',
    });
    if (row.valueEl) row.control.insertBefore(state.root, row.valueEl);
    return row.root;
  }
  private createSettingsNotice(
    containerEl: HTMLElement,
    options: {
      text: string;
      tone: 'info' | 'warning' | 'danger';
      icon: string;
    },
  ): HTMLElement {
    const notice = containerEl.createDiv({
      cls: `superpower-inside-settings-notice is-${options.tone}`,
    });
    const icon = notice.createSpan({ cls: 'superpower-inside-settings-notice-icon' });
    setIcon(icon, options.icon);
    notice.createSpan({ cls: 'superpower-inside-settings-notice-text', text: options.text });
    return notice;
  }

  /** 이 기기 보안 저장소에 값이 없는 상태를 알리고, 값을 입력하면 숨길 수 있게 요소를 돌려준다. */
  private appendProviderKeyStateNotice(
    containerEl: HTMLElement,
    config: ProviderSecretConfig,
  ): HTMLElement | null {
    if (providerKeyState(config) !== 'missing-on-device') return null;
    return this.createSettingsNotice(containerEl, {
      text: t('apiKeyMissingOnDevice'),
      tone: 'warning',
      icon: 'key-round',
    });
  }
  private createSettingsDisclosure(
    containerEl: HTMLElement,
    id: string,
    titleText: string,
    description?: string,
    options: {
      className?: string;
      idPrefix?: string;
      rootClassName?: string;
      valueCluster?: boolean;
      summary?: string;
    } = {},
  ): {
    root: HTMLElement;
    button: HTMLButtonElement;
    content: HTMLElement;
    value: HTMLElement | null;
    setOpen(open: boolean, options?: { silent?: boolean }): void;
  } {
    const idPrefix = options.idPrefix ?? 'superpower-inside-settings-disclosure';
    const contentId = `${idPrefix}-${id}`;
    const remembersOpenState = options.idPrefix !== 'superpower-inside-provider-disclosure';
    const elements = createDisclosure(containerEl, {
      id: contentId,
      title: titleText,
      summary: options.summary,
      description,
      defaultOpen: remembersOpenState && this.openDisclosures.has(contentId),
      rootClassName: options.rootClassName,
      className: options.className,
      valueCluster: options.valueCluster,
      onToggle: (open) => {
        if (!remembersOpenState) return;
        if (open) this.openDisclosures.add(contentId);
        else this.openDisclosures.delete(contentId);
      },
    });
    return {
      root: elements.root,
      button: elements.button,
      content: elements.panel,
      value: elements.valueEl,
      setOpen: (open, setOptions) => elements.setOpen(open, setOptions),
    };
  }
  private createSearchGroup(
    containerEl: HTMLElement,
    titleText: string,
  ): { root: HTMLElement; body: HTMLElement } {
    const root = containerEl.createDiv({ cls: 'superpower-inside-search-group' });
    root.createDiv({
      cls: 'superpower-inside-search-group-title',
      text: titleText,
      attr: { role: 'heading', 'aria-level': '4' },
    });
    const body = root.createDiv({ cls: 'superpower-inside-search-group-body' });
    return { root, body };
  }
  private createSearchDisclosure(
    containerEl: HTMLElement,
    id: string,
    titleText: string,
  ): { root: HTMLElement; button: HTMLButtonElement; content: HTMLElement } {
    const disclosure = this.createSettingsDisclosure(containerEl, id, titleText, undefined, {
      className: 'superpower-inside-search-scope',
      idPrefix: 'superpower-inside-search-disclosure',
    });
    disclosure.content.addClass('superpower-inside-search-scope-panel');
    return { root: disclosure.root, button: disclosure.button, content: disclosure.content };
  }
  private buildGeneralTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const workspace = containerEl.createDiv({ cls: 'superpower-inside-settings-workspace' });
    this.buildGeneralStatusSection(workspace);
    this.buildGeneralBasicsSection(workspace);
    if (this.plugin.retiredArtifacts) {
      const storage = this.createSettingsSection(workspace, t('retiredArtifactsSection'), {
        icon: 'archive',
      });
      buildRetiredArtifactSettings(storage.body, this.app, this.plugin.retiredArtifacts);
    }
    this.buildGeneralAdvancedSection(workspace);
  }
  private buildGeneralStatusSection(containerEl: HTMLElement): void {
    this.generalStatusBody = containerEl.createDiv({
      cls: 'superpower-inside-general-status-section',
    });
    this.renderGeneralStatus(this.generalStatusBody);
  }
  private renderGeneralStatus(containerEl: HTMLElement): void {
    const snapshot = buildSettingsOverviewSnapshot({
      settings: this.plugin.settings,
      runtime: this.buildOverviewRuntimeState(),
    });
    const signature = this.getGeneralStatusSignature(snapshot);
    if (this.generalStatusSignature === signature) return;
    this.generalStatusSignature = signature;
    containerEl.empty();
    const primaryAttention = snapshot.attentionItems[0];
    let band: SettingsStatusBandRefs;
    if (primaryAttention) {
      band = this.createSettingsStatusBand(containerEl, {
        tone: primaryAttention.tone,
        headline: primaryAttention.label,
        detail: primaryAttention.detail,
        action: {
          label: primaryAttention.actionLabel,
          icon: 'arrow-right',
          primary: true,
          onClick: () => {
            this.switchTab(primaryAttention.target);
            if (primaryAttention.target === 'general') this.defaultModelDropdownEl?.focus();
          },
        },
      });
    } else if (
      snapshot.rag.statusLabel === t('searchSharedPaused') ||
      snapshot.retrievalReadiness === 'preparing'
    ) {
      const paused = snapshot.rag.statusLabel === t('searchSharedPaused');
      band = this.createSettingsStatusBand(containerEl, {
        tone: 'neutral',
        headline: paused ? snapshot.rag.statusLabel : t('chatReadinessSearchIndexing'),
        detail: paused ? snapshot.rag.detail : undefined,
        action: {
          label: t('tabSearch'),
          icon: 'scan-search',
          onClick: () => this.switchTab('rag'),
        },
      });
    } else {
      band = this.createSettingsStatusBand(containerEl, {
        tone: 'success',
        headline: t('generalAllReady'),
      });
    }
    const extra = band.extra;
    const details = this.createSettingsDisclosure(
      extra,
      'general-status-details',
      t('settingsStatusDetails'),
    );
    const statusList = details.content.createDiv({ cls: 'superpower-inside-row-list' });
    for (const metric of snapshot.metrics) {
      this.createSettingsStatusRow(statusList, {
        label: metric.label,
        value: metric.value,
        statusLabel: metric.statusLabel,
        detail: metric.tone === 'success' && !metric.showDetail ? '' : metric.detail,
        tone: metric.tone,
        onActivate: () => this.switchTab(metric.target),
      });
    }
  }
  private getGeneralStatusSignature(snapshot: SettingsOverviewSnapshot): string {
    return JSON.stringify({
      attentionItems: snapshot.attentionItems,
      metrics: snapshot.metrics,
      retrievalReadiness: snapshot.retrievalReadiness,
    });
  }
  private buildGeneralBasicsSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('generalBasicsTitle'), {
      icon: 'sliders-horizontal',
      className: 'superpower-inside-general-basics-section',
    });
    new Setting(section.body).setName(t('language')).addDropdown((dropdown) => {
      dropdown.addOption('ko', t('langKo'));
      dropdown.addOption('en', t('langEn'));
      dropdown.setValue(this.plugin.settings.language);
      dropdown.onChange(async (value) => {
        const newLang = value as Language;
        const currentLang = this.plugin.settings.language;
        if (newLang === currentLang) {
          return;
        }
        const confirmed = await confirmWithModal(this.app, t('languageChangeConfirm'));
        if (!confirmed) {
          dropdown.setValue(currentLang);
          return;
        }
        dropdown.setDisabled(true);
        try {
          this.flushSave();
          await this.saveChain;
          this.plugin.settings.language = newLang;
          const result = await this.plugin.saveSettings({ reinitSearch: false, reinitMcp: false });
          if (!result.success) throw new Error(t('settingsSaveFailed'));
          setLanguage(newLang);
          this.renderSettingsView();
        } catch {
          this.plugin.settings.language = currentLang;
          dropdown.setValue(currentLang);
          new Notice(t('settingsSaveFailed'));
        } finally {
          dropdown.setDisabled(false);
        }
      });
    });
    const modelPlan = resolveChatModelPlan(this.plugin.settings);
    const allModels = modelPlan.options;
    const defaultSetting = new Setting(section.body)
      .setName(t('defaultModel'))
      .addDropdown((dropdown) => {
        this.defaultModelDropdownEl = dropdown.selectEl;
        if (allModels.length === 0) {
          dropdown.addOption('', t('noModelsEnabled'));
          dropdown.setDisabled(true);
        } else {
          if (
            !allModels.some((option) => option.value === this.plugin.settings.chat.defaultModel)
          ) {
            dropdown.addOption('', t('chatReadinessSelectModelAction'));
          }
          for (const opt of allModels) {
            dropdown.addOption(opt.value, opt.label);
          }
          dropdown.setValue(this.plugin.settings.chat.defaultModel);
          dropdown.setDisabled(false);
        }
        dropdown.onChange((value) => {
          this.plugin.settings.chat.defaultModel = value;
          this.debouncedSave();
          this.repopulateDefaultModelDropdown();
        });
      });
    defaultSetting.addButton((button) => {
      this.defaultModelActionButton = button.buttonEl;
      button.setButtonText(t('overviewOpenProviders')).onClick(() => {
        this.switchTab('providers');
        this.tabPanels
          .get('providers')
          ?.querySelector<HTMLButtonElement>('.superpower-inside-button.is-primary')
          ?.focus();
      });
    });
    if (this.defaultModelActionButton) {
      this.defaultModelActionButton.hidden = allModels.length > 0;
    }
    // 새 버전 토스트는 하루 한 번만 보내며, 값은 업데이트 확인기 상태에 함께 저장합니다.
    new Setting(section.body).setName(t('settingsUpdateNoticeLabel')).addToggle((toggle) => {
      toggle.setValue(this.plugin.updateChecker?.noticeEnabled ?? true);
      toggle.onChange((value) => this.plugin.updateChecker?.setNoticeEnabled(value));
    });
  }

  private buildGeneralAdvancedSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('generalAdvancedTitle'), {
      icon: 'wrench',
      className: 'superpower-inside-general-advanced-section',
    });
    this.buildChatTraceDisclosure(section.body);
    const saveDisclosure = this.createSettingsDisclosure(
      section.body,
      'general-auto-save-details',
      t('generalAutoSaveDisclosureTitle'),
    );
    new Setting(saveDisclosure.content).setName(t('autoSaveDelay')).addText((text) => {
      text.inputEl.type = 'number';
      text.inputEl.min = '0';
      text.inputEl.max = '5000';
      text.inputEl.step = '100';
      text.inputEl.setAttribute('aria-label', t('autoSaveDelay'));
      text.setValue(String(this.plugin.settings.autoSaveDebounceMs));
      text.inputEl.parentElement?.createSpan({
        cls: 'superpower-inside-delay-unit',
        text: ` ${t('delayMs')}`,
      });
      text.onChange((value) => {
        const num = parseSettingsNumberRust(value, 0, 5000);
        this.showNumericInputValidation(text.inputEl, num);
        if (num !== null) {
          this.plugin.settings.autoSaveDebounceMs = num;
          this.debouncedSave();
        }
      });
    });
    const dangerDisclosure = this.createSettingsDisclosure(
      section.body,
      'general-danger-zone',
      t('pluginDataResetTitle'),
    );
    dangerDisclosure.button.addClass('is-danger');
    this.buildPluginDataResetSection(dangerDisclosure.content);
  }
  private buildChatTraceDisclosure(containerEl: HTMLElement): void {
    // 배포 빌드에서는 추적 기록 자체가 불가능하므로 설정 항목을 노출하지 않습니다.
    if (!DEBUG_TRACE_BUILD_ENABLED) return;
    const disclosure = this.createSettingsDisclosure(
      containerEl,
      'general-diagnostics',
      t('generalDiagnosticsDisclosureTitle'),
    );
    new Setting(disclosure.content).setName(t('chatDebugTraceToggle')).addToggle((toggle) =>
      toggle.setValue(this.plugin.settings.chatDebugTrace.enabled).onChange(async (value) => {
        this.plugin.settings.chatDebugTrace.enabled = value;
        await this.plugin.saveSettingsLight();
      }),
    );
  }
  private buildPluginDataResetSection(containerEl: HTMLElement): void {
    this.createSettingsNotice(containerEl, {
      text: t('pluginDataResetWarning'),
      tone: 'danger',
      icon: 'triangle-alert',
    });
    containerEl.createDiv({
      cls: 'superpower-inside-settings-danger-scope',
      text: t('pluginDataResetScope'),
    });
    const actions = containerEl.createDiv({ cls: 'superpower-inside-settings-danger-actions' });
    const button = createButton(actions, {
      label: t('pluginDataResetButton'),
      icon: 'trash-2',
      variant: 'secondary',
      className: 'superpower-inside-settings-danger-button',
    });
    button.addEventListener('click', () => {
      void this.handlePluginDataReset(button);
    });
  }

  private async handlePluginDataReset(button: HTMLButtonElement): Promise<void> {
    const result = await runActionWithFeedback({
      button,
      loadingText: t('pluginDataResetRunning'),
      refreshDomains: ['rag', 'mcp', 'models'],
      refreshBus: this.plugin.refreshBus,
      action: async () => {
        if (!(await confirmWithModal(this.app, t('pluginDataResetConfirm')))) {
          return { status: 'noop', detail: t('actionCancelledNotice') };
        }
        if (!(await confirmWithModal(this.app, t('pluginDataResetSecondConfirm')))) {
          return { status: 'noop', detail: t('actionCancelledNotice') };
        }
        try {
          await this.plugin.resetPluginData();
          return { status: 'success', detail: t('pluginDataResetDone') };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            status: 'error',
            detail: message,
            notice: t('pluginDataResetFailed', { message }),
          };
        }
      },
    });
    if (result.status === 'success') {
      this.renderSettingsView();
    }
  }

  private buildOverviewRuntimeState(): SettingsOverviewRuntimeState {
    const runtime = this.plugin.getSearchRuntimeState();
    const registry = this.plugin.mcpRegistry;
    return {
      searchStatus: runtime.searchStatus,
      mcpConnectionState: this.plugin.mcpConnectionState ?? 'idle',
      mcpServers: this.plugin.settings.mcpServers.map((server) => ({
        name: server.name,
        status: registry?.getConnectionStatus(server.name) ?? 'disconnected',
        error: registry?.getLastError(server.name),
      })),
      retrievalReadiness: resolveSettingsRetrievalReadiness(this.plugin.getRetrievalReadiness()),
      searchIndexingPaused: this.plugin.isSearchIndexingPaused?.() ?? false,
    };
  }
  private buildProvidersTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-provider-workspace',
    });
    const profiles = this.plugin.settings.providerProfiles;
    this.buildProviderStatusSection(workspace, profiles);
    this.providerQuotaElements.clear();
    this.providerModelSectionRenderers.clear();
    this.buildProviderConnectionsSection(workspace, profiles);
    this.buildProviderQuotaSection(workspace);
  }

  private buildProviderQuotaSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('quotaSectionTitle'), {
      icon: 'gauge',
    });
    const row = createRow(section.body, { label: t('quotaIntervalName') });
    const text = new TextComponent(row.control);
    text.inputEl.type = 'number';
    text.inputEl.min = '10';
    text.inputEl.max = '3600';
    text.inputEl.step = '1';
    text.inputEl.setAttribute('aria-label', t('quotaIntervalName'));
    text.inputEl.setAttribute('data-quota-interval', 'true');
    text.setValue(String(this.plugin.settings.quotaCheckIntervalSeconds)).onChange((value) => {
      const interval = parseSettingsNumberRust(value, 10, 3600, true);
      this.showNumericInputValidation(text.inputEl, interval);
      if (interval === null) return;
      this.plugin.settings.quotaCheckIntervalSeconds = interval;
      this.debouncedSave();
    });
  }

  private registerQuotaRefreshEvents(): void {
    this.refreshBusUnsubscribers.push(
      this.plugin.refreshBus.on('quota', (result) => this.refreshProviderQuotas(result.detail)),
    );
  }

  private refreshProviderQuotas(profileId?: string): void {
    for (const [id, element] of this.providerQuotaElements) {
      if (profileId && profileId !== id) continue;
      const profile = this.plugin.settings.providerProfiles.find(
        (candidate) => candidate.id === id,
      );
      if (profile && element.isConnected)
        renderProviderQuota(element, profile, this.plugin.providerQuota?.get(id));
    }
  }

  private buildSearchTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-search-settings-workspace',
    });
    this.buildSearchStatusPanel(workspace);
    this.buildSearchFoundationSection(workspace);
  }
  private buildSearchFoundationSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('searchFoundationTitle'), {
      icon: 'database',
      className: 'superpower-inside-search-settings-section',
    });
    const scope = this.createSearchDisclosure(
      section.body,
      'search-scope',
      t('settingsScopeSummary'),
    );
    this.buildExcludeOptionsSection(scope.content);
    this.buildTargetFileTypesSection(scope.content);
  }
  private buildSearchStatusPanel(containerEl: HTMLElement): void {
    this.searchStatusBody = containerEl.createDiv({ cls: 'superpower-inside-search-status' });
    const band = this.createSettingsStatusBand(this.searchStatusBody, {
      tone: 'neutral',
      headline: t('settingsAuto028'),
      meta: '',
      detail: '',
      action: {
        label: t('searchIndexUpdate'),
        icon: 'refresh-cw',
        primary: true,
        onClick: () => {
          if (this.updateIndexButton) this.runIncrementalUpdate(this.updateIndexButton);
        },
      },
      secondaryAction: {
        label: t('settingsAuto169'),
        icon: 'rotate-ccw',
        onClick: () => {
          if (this.reindexAllButton) this.runReindexAll(this.reindexAllButton);
        },
      },
    });
    this.searchStatusBand = band;
    this.updateIndexButton = band.actionButton;
    this.reindexAllButton = band.secondaryActionButton;
    if (this.updateIndexButton) this.updateIndexButton.disabled = true;
    if (this.reindexAllButton) this.reindexAllButton.disabled = true;
    this.pauseIndexButton = createButton(band.actions, {
      label: t('searchIndexPause'),
      icon: 'pause',
      variant: 'secondary',
      className: 'superpower-inside-status-band-pause',
      onClick: () => this.toggleSearchIndexing(),
    });
    this.pauseIndexButton.hidden = true;
    band.actions.insertBefore(this.pauseIndexButton, band.reasonEl);
    this.searchUnreadableRow = band.extra.createDiv({
      cls: 'superpower-inside-status-band-unreadable',
    });
    this.searchUnreadableRow.hidden = true;
    this.searchUnreadableSummary = this.searchUnreadableRow.createSpan({
      cls: 'superpower-inside-status-band-unreadable-summary',
    });
    const summaryId = `superpower-inside-unreadable-summary-${++this.unreadableSummarySequence}`;
    this.searchUnreadableSummary.id = summaryId;
    this.searchUnreadableButton = createButton(this.searchUnreadableRow, {
      label: t('unreadableFilesView'),
      icon: 'file-text',
      variant: 'secondary',
      className: 'superpower-inside-status-band-unreadable-button',
      onClick: () => this.openUnreadableFilesDialog(),
    });
    this.searchUnreadableButton.hidden = true;
    this.searchUnreadableButton.setAttribute('aria-describedby', summaryId);
    this.searchUnreadableButton.setAttribute('aria-label', t('unreadableFilesView'));
    this.renderSearchStatusBody();
    this.updateSearchControlStates();
    void this.getSearchStatus().then(() => {
      this.renderSearchStatusBody();
      this.updateSearchControlStates();
    });
  }

  private setSettingsBandTone(band: HTMLElement, tone: StatusTone): void {
    for (const candidate of ['neutral', 'success', 'warning', 'danger'] as const) {
      band.classList.toggle(`is-${candidate}`, candidate === tone);
    }
  }

  private isSearchIndexPaused(
    lexical?: Pick<LexicalIndexStatus, 'paused'> | null,
    progressSummary?: SearchIndexingProgressSummary | null,
  ): boolean {
    if (this.plugin.isSearchIndexingPaused?.()) return true;
    const status = lexical ?? this.plugin.getLexicalIndexService?.()?.getStatus() ?? null;
    if (status?.paused) return true;
    const summary = progressSummary ?? this.plugin.getSearchIndexingProgressSummary?.() ?? null;
    return summary?.activity === 'paused';
  }

  private toggleSearchIndexing(): void {
    if (this.isSearchIndexPaused()) this.plugin.resumeSearchIndexing?.();
    else this.plugin.pauseSearchIndexing?.();
    this.updateSearchIndexingProgress();
  }

  private openUnreadableFilesDialog(): void {
    openUnreadableFilesModal(this.app, {
      getDocuments: () => this.plugin.getUnreadableIndexDocuments?.() ?? [],
      returnFocus: this.searchUnreadableButton,
    });
  }

  private renderSearchUnreadableExtra(count: number): void {
    const row = this.searchUnreadableRow;
    if (!row) return;
    const visible = count > 0;
    row.hidden = !visible;
    this.searchUnreadableSummary?.setText(visible ? t('unreadableFilesCount', { count }) : '');
    if (this.searchUnreadableButton) this.searchUnreadableButton.hidden = !visible;
  }

  private renderSearchStatusBody(): void {
    const band = this.searchStatusBand;
    if (!band?.band.isConnected) return;
    const lexical = this.plugin.getLexicalIndexService?.()?.getStatus() ?? null;
    const progressSummary = this.plugin.getSearchIndexingProgressSummary?.() ?? null;
    const paused = this.isSearchIndexPaused(lexical, progressSummary);
    const unreadableDocuments = lexical?.unreadableDocuments ?? progressSummary?.unreadableFiles ?? 0;
    const counts = lexical ? { ...lexical, unreadableDocuments } : null;
    const terminalUnreadable =
      counts !== null &&
      unreadableDocuments > 0 &&
      counts.failedDocuments === 0 &&
      getPendingSearchDocuments(counts) === 0 &&
      isSearchStatusUpToDate(counts);
    const progressDisplay = progressSummary
      ? getSearchIndexingProgressDisplay(progressSummary)
      : null;
    const etaRow = progressDisplay?.rows.find((row) => row.key === 'eta');
    const hasObservedEta =
      progressSummary?.activity === 'indexing' &&
      typeof progressSummary.etaRemainingMs === 'number' &&
      Number.isFinite(progressSummary.etaRemainingMs) &&
      progressSummary.etaRemainingMs >= 0;
    const appendEta = (value: string): string =>
      hasObservedEta && etaRow
        ? [value, `${etaRow.label}: ${etaRow.value}`].filter(Boolean).join(' · ')
        : value;
    const readiness = this.plugin.getRetrievalReadiness();
    const indexed = counts?.indexedDocuments ?? 0;
    const total = counts?.totalCandidates ?? 0;
    const indexableTotal = counts ? Math.max(0, total - unreadableDocuments) : 0;
    let statusLabel: string;
    let detail = '';
    let tone: 'neutral' | 'success' | 'warning' | 'danger';
    if (paused) {
      statusLabel = t('searchSharedPaused');
      tone = 'neutral';
      const searchAvailable = lexical
        ? lexical.state === 'ready' && lexical.indexedDocuments > 0
        : progressSummary?.searchAvailable === true;
      detail = searchAvailable
        ? t('searchSharedPausedServingDetail')
        : t('searchSharedPausedUnavailableDetail');
    } else if (readiness === 'degraded') {
      statusLabel = t('chatReadinessSearchNotReady');
      tone = 'danger';
      detail = lexical
        ? formatSearchFailureSummary(lexical.lastErrorStage, lexical.lastError)
        : t('chatReadinessSearchNotReadyDetail');
    } else if (readiness === 'preparing') {
      statusLabel = t('chatReadinessSearchIndexing');
      tone = 'neutral';
      detail = appendEta(t('chatReadinessSearchIndexingDetail'));
    } else if (!lexical || !counts) {
      statusLabel = t('overviewBeforeCalculation');
      tone = 'warning';
      detail = t('overviewSearchNotCalculatedDetail');
    } else if (lexical.totalCandidates === 0) {
      statusLabel = t('overviewNoTargets');
      tone = 'warning';
      detail = t('overviewNoIndexingTargetFiles');
    } else if (lexical.failedDocuments > 0) {
      statusLabel = t('overviewCheckRequired');
      tone = 'warning';
      detail = t('overviewSearchFailedDetail', { count: lexical.failedDocuments });
    } else if (terminalUnreadable) {
      statusLabel = t('searchOverviewReady');
      tone = 'success';
      detail = t('searchSharedUnreadableDetail', { count: unreadableDocuments });
    } else if (getPendingSearchDocuments(counts) > 0) {
      statusLabel = t('searchIndexingInProgress');
      tone = 'neutral';
      detail = appendEta(t('searchSharedServingDetail'));
    } else if (!isSearchStatusUpToDate(counts)) {
      statusLabel = t('overviewCheckRequired');
      tone = 'warning';
      detail = t('overviewSearchCheckDetail', {
        indexed: counts.indexedDocuments,
        total: indexableTotal,
      });
    } else {
      statusLabel = t('searchOverviewReady');
      tone = 'success';
    }
    const displayTotal = unreadableDocuments > 0 ? indexableTotal : total;
    this.setSettingsBandTone(band.band, tone);
    band.setHeadline(statusLabel);
    band.setMeta(`${formatNumber(indexed)} / ${formatNumber(displayTotal)}`);
    band.setDetail(detail);
    this.renderSearchUnreadableExtra(unreadableDocuments);
  }

  private runReindexAll(button: HTMLButtonElement): void {
    this.searchIndexActionRunning = true;
    this.updateSearchControlStates();
    void runActionWithFeedback({
      button,
      loadingText: t('reindexingStarted'),
      refreshBus: this.plugin.refreshBus,
      refreshDomains: ['rag'],
      action: async () => {
        if (this.isSearchIndexPaused()) {
          return { status: 'noop' as const, detail: t('searchIndexPausedReason') };
        }
        if (this.plugin.isSearchIndexing()) {
          return { status: 'noop' as const, detail: t('searchAutoUpdateAlreadyRunning') };
        }
        if (!this.plugin.getLexicalIndexService?.()) await this.plugin.initSearchIndex();
        const service = this.plugin.getLexicalIndexService?.() ?? null;
        if (!service) {
          return { status: 'error' as const, notice: t('settingsAuto164') };
        }
        new Notice(t('settingsAuto170'));
        try {
          await service.rebuild();
          const status = service.getStatus();
          this.updateSearchStats();
          if (status.state === 'failed' || status.lastError) {
            const message = status.lastError ?? t('autoSaveUnknownError');
            return {
              status: 'error' as const,
              detail: message,
              notice: t('settingsAuto172', { v0: message }),
            };
          }
          return {
            status: 'success' as const,
            detail: t('settingsAuto171', { v0: formatNumber(status.indexedDocuments) }),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.updateSearchStats();
          return {
            status: 'error' as const,
            detail: msg,
            notice: t('settingsAuto172', { v0: msg }),
          };
        }
      },
    }).finally(() => {
      this.searchIndexActionRunning = false;
      this.updateSearchControlStates();
    });
  }

  private runIncrementalUpdate(button: HTMLButtonElement): void {
    this.searchIndexActionRunning = true;
    this.updateSearchControlStates();
    void runActionWithFeedback({
      button,
      loadingText: t('searchIndexUpdating'),
      refreshBus: this.plugin.refreshBus,
      refreshDomains: ['rag'],
      action: async () => {
        if (this.isSearchIndexPaused()) {
          return { status: 'noop' as const, detail: t('searchIndexPausedReason') };
        }
        if (this.plugin.isSearchIndexing()) {
          return { status: 'noop' as const, detail: t('searchAutoUpdateAlreadyRunning') };
        }
        if (!this.plugin.getLexicalIndexService?.()) await this.plugin.initSearchIndex();
        const service = this.plugin.getLexicalIndexService?.() ?? null;
        if (!service) {
          return { status: 'error' as const, notice: t('settingsAuto164') };
        }
        try {
          await service.syncNow();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.updateSearchStats();
          return {
            status: 'error' as const,
            detail: message,
            notice: t('searchIndexUpdateFailed', { v0: message }),
          };
        }
        const status = service.getStatus();
        this.updateSearchStats();
        if (status.state === 'failed' || status.lastError) {
          const message = status.lastError ?? t('autoSaveUnknownError');
          return {
            status: 'error' as const,
            detail: message,
            notice: t('searchIndexUpdateFailed', { v0: message }),
          };
        }
        const pending = getPendingSearchDocuments({
          ...status,
          unreadableDocuments: status.unreadableDocuments ?? 0,
        });
        return {
          status: 'success' as const,
          detail:
            pending > 0
              ? t('searchIndexUpdateBackground', { v0: formatNumber(pending) })
              : t('searchIndexUpdateDone'),
        };
      },
    }).finally(() => {
      this.searchIndexActionRunning = false;
      this.updateSearchControlStates();
    });
  }

  private updateSearchControlStates(): void {
    const paused = this.isSearchIndexPaused();
    const indexing = this.plugin.isSearchIndexing() || this.searchIndexActionRunning;
    const hasIndexer = Boolean(this.plugin.getLexicalIndexService?.());
    const disabled = indexing || paused || !hasIndexer;
    const reason = paused
      ? t('searchIndexPausedReason')
      : indexing
        ? t('searchAutoUpdateAlreadyRunning')
        : hasIndexer
          ? ''
          : t('searchIndexerNotInitializedBase');
    for (const button of [this.updateIndexButton, this.reindexAllButton]) {
      if (!button) continue;
      button.disabled = disabled;
      button.title = reason;
    }
    const reasonEl = this.searchStatusBand?.reasonEl;
    if (reasonEl) {
      reasonEl.setText(reason);
      reasonEl.hidden = !reason;
    }
    const pauseButton = this.pauseIndexButton;
    if (!pauseButton) return;
    const pauseVisible = indexing || paused;
    pauseButton.hidden = !pauseVisible;
    if (!pauseVisible) {
      pauseButton.disabled = true;
      pauseButton.title = '';
      return;
    }
    pauseButton.disabled = !hasIndexer;
    pauseButton.title = hasIndexer ? '' : t('searchIndexerNotInitializedBase');
    const label = paused ? t('searchIndexResume') : t('searchIndexPause');
    const icon = paused ? 'play' : 'pause';
    if (typeof pauseButton.querySelector === 'function') {
      if (!setIconButtonLabel(pauseButton, label)) pauseButton.setText(label);
      if (pauseButton.dataset) refreshIconButtonIcon(pauseButton, icon);
    } else {
      pauseButton.textContent = label;
    }
    pauseButton.setAttribute?.('aria-label', label);
  }

  private async getSearchStatus(): Promise<SearchStatusSummary | null> {
    let runtime = this.plugin.getSearchRuntimeState();
    if (runtime.searchStatus) return runtime.searchStatus;
    if (!runtime.hasIndexer) {
      await this.plugin.ensureSearchRuntimeInitialized();
      runtime = this.plugin.getSearchRuntimeState();
    }
    return runtime.searchStatus;
  }

  private numericInputSequence = 0;
  private showNumericInputValidation(input: HTMLInputElement, value: number | null): void {
    input.setAttribute('aria-invalid', String(value === null));
    let feedback = input.parentElement?.querySelector<HTMLElement>('[data-number-feedback]');
    if (!feedback) {
      input.parentElement?.addClass('has-input-feedback');
      feedback = input.parentElement?.createDiv({
        cls: 'superpower-inside-settings-input-feedback',
        attr: { 'data-number-feedback': '', role: 'status', 'aria-live': 'polite' },
      });
      if (feedback) {
        feedback.id = 'superpower-inside-number-feedback-' + ++this.numericInputSequence;
        input.setAttribute('aria-describedby', feedback.id);
      }
    }
    feedback?.setText(
      value === null ? t('settingsNumericError', { min: input.min, max: input.max }) : '',
    );
  }

  /** RefreshBus 'rag' 이벤트 수신 시 파일 형식 요약을 갱신합니다. */
  private refreshFileTypeSummary(): void {
    if (!this.tabPanels.get('rag')) return;
    this.fileScopeRenderer?.();
  }
  /** RefreshBus 'mcp' 이벤트 수신 시 MCP 상태 밴드와 서버 목록 상태를 갱신합니다. */
  private refreshMcpStatusSection(): void {
    const mcpTab = this.tabPanels.get('mcp');
    if (!mcpTab) return;
    const statusSection = mcpTab.querySelector<HTMLElement>('.superpower-inside-mcp-status');
    if (statusSection) this.renderMCPStatus(statusSection);
    this.mcpServerListRenderer?.();
  }

  private buildTargetFileTypesSection(containerEl: HTMLElement): void {
    const host = containerEl.createDiv({ cls: 'superpower-inside-search-target-types' });
    let revision = 0;
    let typePopover: ExcludePathPopoverController<ExcludeExtensionMetadata> | null = null;
    let recommendationPopover: ExcludePathPopoverController<ExcludeExtensionMetadata> | null = null;
    const destroyPopovers = (): void => {
      const controllers = [typePopover, recommendationPopover].filter(
        (controller): controller is ExcludePathPopoverController<ExcludeExtensionMetadata> =>
          controller !== null,
      );
      typePopover = null;
      recommendationPopover = null;
      for (const controller of controllers) {
        controller.destroy();
        this.metadataPopoverControllers = this.metadataPopoverControllers.filter(
          (item) => item !== controller,
        );
      }
    };
    const createPopover = (
      notes?: ReadonlyMap<string, string>,
    ): ExcludePathPopoverController<ExcludeExtensionMetadata> => {
      const controller = new ExcludePathPopoverController<ExcludeExtensionMetadata>({
        doc: host.ownerDocument,
        container: host.ownerDocument.body,
        boundsEl: host,
        getMetadata: (value) => this.getExcludeExtensionMetadataForRow(value),
        renderContent: (root, metadata) => {
          const note = notes?.get(metadata.entry);
          renderExcludeExtensionPopoverContent(root, metadata, note ? { note } : {});
        },
      });
      this.metadataPopoverControllers.push(controller);
      return controller;
    };
    const render = async (): Promise<void> => {
      const currentRevision = ++revision;
      destroyPopovers();
      host.empty();
      host.createDiv({ cls: 'superpower-inside-settings-empty', text: t('settingsAuto075') });
      try {
        const summary = await getSearchFileTypeSummary(
          this.app.vault,
          this.plugin.settings.rag,
          this.plugin.settings.chat,
        );
        if (currentRevision !== revision || this.fileScopeRenderer !== refresh) return;
        destroyPopovers();
        host.empty();
        const targetGroup = this.createSearchGroup(host, t('targetFileTypes'));
        typePopover = createPopover();
        this.renderTargetFileTypeCounts(targetGroup.body, summary.targetTypes, typePopover);
        const recommendationGroup = this.createSearchGroup(host, t('excludeRecommendations'));
        const notes = new Map(
          summary.excludeRecommendations.map((item) => [
            item.extension,
            `${t('excludePopoverReasonLabel')}: ${item.reason}`,
          ]),
        );
        recommendationPopover = createPopover(notes);
        this.renderExcludeRecommendations(
          recommendationGroup.body,
          summary.excludeRecommendations,
          recommendationPopover,
        );
      } catch (err) {
        if (currentRevision !== revision || this.fileScopeRenderer !== refresh) return;
        destroyPopovers();
        host.empty();
        const msg = err instanceof Error ? err.message : String(err);
        host.createDiv({
          cls: 'superpower-inside-settings-empty',
          text: t('settingsAuto076', { v0: String(msg) }),
        });
      }
    };
    const refresh = (): void => {
      void render();
    };
    this.fileScopeRenderer = refresh;
    refresh();
  }
  private renderTargetFileTypeCounts(
    containerEl: HTMLElement,
    targetTypes: {
      extension: string;
      label: string;
      count: number;
    }[],
    popover?: ExcludePathPopoverController<ExcludeExtensionMetadata> | null,
  ): void {
    if (targetTypes.length === 0) {
      containerEl.createDiv({
        cls: 'superpower-inside-settings-empty',
        text: t('targetFileTypesEmpty'),
      });
      return;
    }
    for (const item of targetTypes) {
      const row = createListRow(containerEl, {
        title: item.label,
        trailing: t('settingsAuto022', { v0: item.count }),
      });
      row.root.addClass('superpower-inside-file-type-row');
      row.titleEl.addClass('superpower-inside-file-type-label');
      popover?.attachRow({
        rowEl: row.root,
        valueEl: row.titleEl,
        value: item.extension,
      });
    }
  }
  private renderExcludeRecommendations(
    containerEl: HTMLElement,
    recommendations: {
      extension: string;
      label: string;
      count: number;
      reason: string;
    }[],
    popover?: ExcludePathPopoverController<ExcludeExtensionMetadata> | null,
  ): void {
    if (recommendations.length === 0) {
      containerEl.createDiv({
        cls: 'superpower-inside-settings-empty',
        text: t('excludeRecommendationEmpty'),
      });
      return;
    }
    for (const item of recommendations) {
      const row = createListRow(containerEl, {
        title: t('settingsAuto114', { v0: String(item.label), v1: item.count }),
        subtitle: item.reason,
      });
      row.root.addClass('superpower-inside-recommendation-row');
      let addButton: HTMLButtonElement | null = null;
      if (item.extension !== '(none)' && isRecommendableExcludeExtension(item.extension)) {
        addButton = createButton(row.root, {
          label: t('addExcludeExtension'),
          ariaLabel: t('addExcludeExtensionNamed', { extension: item.extension }),
          variant: 'secondary',
          className: 'superpower-inside-recommendation-add',
          onClick: () => {
            const normalized = item.extension.trim().toLowerCase();
            if (!this.plugin.settings.rag.excludeExts.includes(normalized)) {
              this.plugin.settings.rag.excludeExts.push(normalized);
              this.debouncedSearchSave();
            }
            new Notice(`${item.label} ${t('addExcludeExtensionDone')}`);
            this.updateSearchStats();
          },
        });
      }
      popover?.attachRow({
        rowEl: row.root,
        valueEl: row.main,
        ...(addButton ? { removeButtonEl: addButton } : {}),
        value: item.extension,
      });
    }
  }

  /** RefreshBus에서 rag 이벤트 수신 시 상태 패널만 갱신합니다. */
  private updateSearchIndexingProgress(): void {
    this.renderSearchStatusBody();
    this.updateSearchControlStates();
  }

  updateSearchStats(_indexingDetail?: string): void {
    this.renderSearchStatusBody();
    this.updateSearchControlStates();
  }

  private buildExcludeListSetting(input: {
    containerEl: HTMLElement;
    name: string;
    description?: string;
    placeholder: string;
    values: string[];
    validate: (value: string, existingValues: readonly string[]) => ExcludeValidationResult;
    onChange: (values: string[]) => void;
    countMeta?: {
      getCounts: () => Record<string, number>;
      getItemLabel: (count: number) => string;
      getSummaryLabel: (count: number) => string;
      refreshLabel: string;
    };
    getMetadata?: (value: string) => ExcludePathMetadata | ExcludeExtensionMetadata;
    renderPopoverContent?: (
      root: HTMLElement,
      metadata: ExcludePathMetadata | ExcludeExtensionMetadata,
    ) => void;
  }): void {
    let itemCounts = input.countMeta?.getCounts() ?? {};
    const totalExcludedCount = (): number =>
      input.countMeta
        ? input.values.reduce(
            (sum, value) => sum + (itemCounts[value.trim().toLowerCase()] ?? 0),
            0,
          )
        : 0;
    const descriptionFor = (): string | undefined =>
      input.countMeta
        ? input.countMeta.getSummaryLabel(totalExcludedCount())
        : input.description;
    const row = createRow(input.containerEl, {
      label: input.name,
      description: descriptionFor(),
    });
    const fieldId = `superpower-inside-exclude-field-${++this.excludeFieldSequence}`;
    if (row.labelEl) row.labelEl.id = `${fieldId}-label`;
    const textInput = row.control.createEl('input', {
      cls: 'superpower-inside-exclude-input',
      attr: {
        type: 'text',
        placeholder: input.placeholder,
        'aria-label': input.name,
        ...(row.labelEl ? { 'aria-labelledby': `${fieldId}-label` } : {}),
        'aria-describedby': `${fieldId}-feedback`,
      },
    });
    const addButton = createButton(row.control, {
      label: t('excludeListAdd'),
      variant: 'secondary',
      className: 'superpower-inside-exclude-add',
    });
    const feedbackEl = input.containerEl.createDiv({
      cls: 'superpower-inside-exclude-feedback',
      attr: { id: `${fieldId}-feedback`, role: 'status', 'aria-live': 'polite' },
    });
    const listEl = input.containerEl.createDiv({ cls: 'superpower-inside-exclude-list' });
    const updateCountSummary = (): void => {
      if (!input.countMeta || !row.descriptionEl) return;
      row.descriptionEl.setText(input.countMeta.getSummaryLabel(totalExcludedCount()));
    };
    const getExistingWithoutIndex = (index: number): string[] =>
      input.values.filter((_, itemIndex) => itemIndex !== index);
    const renderIssues = (
      container: HTMLElement,
      issues: readonly ExcludeValidationIssue[],
    ): void => {
      container.empty();
      for (const issue of issues) {
        container.createDiv({
          cls: `superpower-inside-exclude-message is-${issue.level}`,
          text: this.getExcludeIssueText(issue),
        });
      }
    };
    const renderInputValidation = (): ExcludeValidationResult => {
      const result = input.validate(textInput.value, input.values);
      const issues = textInput.value.length > 0 ? result.issues : [];
      renderIssues(feedbackEl, issues);
      addButton.disabled = !result.valid || result.normalized.length === 0;
      textInput.setAttribute(
        'aria-invalid',
        String(issues.some((issue) => issue.level === 'error')),
      );
      return result;
    };
    let rowPopover: ExcludePathPopoverController<
      ExcludePathMetadata | ExcludeExtensionMetadata
    > | null = null;
    const destroyRowPopover = (): void => {
      if (!rowPopover) return;
      const controller = rowPopover;
      rowPopover = null;
      controller.destroy();
      this.metadataPopoverControllers = this.metadataPopoverControllers.filter(
        (item) => item !== controller,
      );
    };
    const renderList = (): void => {
      const active = listEl.ownerDocument.activeElement;
      let restoreValue: string | null = null;
      let restoreRemove = false;
      if (active && listEl.contains(active)) {
        const activeItem = active.closest<HTMLElement>('.superpower-inside-exclude-item');
        const activeValue = activeItem?.querySelector<HTMLElement>(
          '.superpower-inside-exclude-value',
        );
        if (activeValue?.textContent) {
          restoreValue = activeValue.textContent;
          restoreRemove = active !== activeValue;
        }
      }
      destroyRowPopover();
      listEl.empty();
      updateCountSummary();
      if (input.countMeta) {
        const countMeta = input.countMeta;
        this.excludeCountRenderer = () => {
          itemCounts = countMeta.getCounts();
          renderList();
        };
      }
      if (input.values.length === 0) {
        listEl.createDiv({
          cls: 'superpower-inside-settings-empty',
          text: t('excludeListEmpty'),
        });
      } else {
        if (input.getMetadata) {
          rowPopover = new ExcludePathPopoverController<
            ExcludePathMetadata | ExcludeExtensionMetadata
          >({
            doc: listEl.ownerDocument,
            container: listEl.ownerDocument.body,
            boundsEl: input.containerEl,
            getMetadata: input.getMetadata,
            ...(input.renderPopoverContent ? { renderContent: input.renderPopoverContent } : {}),
          });
          this.metadataPopoverControllers.push(rowPopover);
        }
        input.values.forEach((value, index) => {
          const count = itemCounts[value.trim().toLowerCase()] ?? 0;
          const itemRow = createListRow(listEl, {
            title: value,
            ...(input.countMeta ? { trailing: input.countMeta.getItemLabel(count) } : {}),
          });
          itemRow.root.addClass('superpower-inside-exclude-item');
          itemRow.titleEl.addClass('superpower-inside-exclude-value');
          const itemIssues = input.validate(value, getExistingWithoutIndex(index)).issues;
          if (itemIssues.length > 0) {
            const copy = itemRow.titleEl.parentElement;
            if (copy) {
              for (const issue of itemIssues) {
                copy.createSpan({
                  cls:
                    issue.level === 'error'
                      ? 'superpower-inside-list-row-detail is-danger'
                      : 'superpower-inside-list-row-detail',
                  text: this.getExcludeIssueText(issue),
                });
              }
            }
          }
          const removeButton = createIconButton(itemRow.root, {
            icon: 'trash-2',
            ariaLabel: t('settingsRemoveNamed', { name: value }),
            title: t('settingsRemoveNamed', { name: value }),
            variant: 'ghost',
            className: 'superpower-inside-exclude-remove',
            onClick: () => {
              const removedIndex = index;
              input.values.splice(index, 1);
              input.onChange([...input.values]);
              renderInputValidation();
              renderList();
              const remaining = [
                ...listEl.querySelectorAll<HTMLElement>('.superpower-inside-exclude-item'),
              ];
              const nextItem = remaining[Math.min(removedIndex, remaining.length - 1)];
              const nextControl =
                nextItem?.querySelector<HTMLElement>('.superpower-inside-exclude-remove') ??
                nextItem?.querySelector<HTMLElement>('.superpower-inside-exclude-value');
              if (nextControl) nextControl.focus({ preventScroll: true });
              else textInput.focus({ preventScroll: true });
            },
          });
          rowPopover?.attachRow({
            rowEl: itemRow.root,
            valueEl: itemRow.titleEl,
            removeButtonEl: removeButton,
            value: value,
          });
        });
      }
      if (restoreValue) {
        const matches = [
          ...listEl.querySelectorAll<HTMLElement>('.superpower-inside-exclude-item'),
        ];
        const match = matches.find(
          (item) =>
            item.querySelector<HTMLElement>('.superpower-inside-exclude-value')?.textContent ===
            restoreValue,
        );
        const target = restoreRemove
          ? match?.querySelector<HTMLElement>('.superpower-inside-exclude-remove')
          : match?.querySelector<HTMLElement>('.superpower-inside-exclude-value');
        target?.focus({ preventScroll: true });
      }
    };
    const addValue = (): void => {
      const result = renderInputValidation();
      if (!result.valid || !result.normalized) return;
      input.values.push(result.normalized);
      input.onChange([...input.values]);
      itemCounts = input.countMeta?.getCounts() ?? itemCounts;
      textInput.value = '';
      renderInputValidation();
      renderList();
    };
    textInput.addEventListener('input', () => renderInputValidation());
    textInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      addValue();
    });
    addButton.addEventListener('click', addValue);
    renderInputValidation();
    renderList();
  }
  private getExcludeIssueText(issue: ExcludeValidationIssue): string {
    switch (issue.code) {
      case 'empty':
        return t('excludeInputEmpty');
      case 'trimmed':
        return t('excludeInputTrimmed');
      case 'duplicate':
        return t('excludeInputDuplicate');
      case 'comma':
        return t('excludeInputComma');
      case 'path-backslash':
        return t('excludePathBackslash');
      case 'path-leading-slash':
        return t('excludePathLeadingSlash');
      case 'path-missing':
        return t('settingsExcludePathMissing');
      case 'extension-leading-dot':
        return t('excludeExtLeadingDot');
      case 'extension-invalid':
        return t('excludeExtInvalid');
      case 'extension-protected-document':
        return t('excludeExtProtectedDocument');
    }
  }
  private getEffectiveExcludePathsForVault(): readonly string[] {
    return getEffectiveExcludePaths(
      this.plugin.settings.rag,
      this.plugin.settings.chat,
      this.app.vault.configDir,
    );
  }

  private getExcludeExtensionMetadataForRow(value: string): ExcludeExtensionMetadata {
    const query = value === '(none)' ? '' : value;
    const metadata = getExcludeExtensionMetadata(
      this.app.vault,
      query,
      this.getEffectiveExcludePathsForVault(),
    );
    return value === '(none)'
      ? { ...metadata, entry: value, displayExtension: t('noExtensionLabel') }
      : metadata;
  }

  private buildExcludeOptionsSection(containerEl: HTMLElement): void {
    const rag = this.plugin.settings.rag;
    this.buildExcludeListSetting({
      containerEl,
      name: t('excludePaths'),
      placeholder: t('excludePathPlaceholder'),
      values: this.plugin.settings.rag.excludePaths,
      validate: (value, existingValues) =>
        validateExcludePathInput(value, existingValues, (path) =>
          this.app.vault
            .getAllLoadedFiles()
            .some((file) => isExcludedPathRust(file.path, [path]) === true),
        ),
      onChange: (values) => {
        this.plugin.settings.rag.excludePaths = values;
        this.debouncedSearchSave();
      },
      getMetadata: (value) => getExcludePathMetadata(this.app.vault, value),
    });
    const chatFolderRow = createRow(containerEl, {
      label: t('excludeChatFolder'),
      description: getChatFolderExcludeDescription(this.plugin.settings.chat.saveFolder),
    });
    const chatFolderToggle = new ToggleComponent(chatFolderRow.control);
    chatFolderToggle.toggleEl.setAttribute('aria-label', t('excludeChatFolder'));
    chatFolderToggle.setValue(this.plugin.settings.rag.excludeChatFolder).onChange((value) => {
      this.plugin.settings.rag.excludeChatFolder = value;
      this.debouncedSearchSave();
    });
    this.chatFolderExcludeDescriptionRenderer = () => {
      chatFolderRow.descriptionEl?.setText(
        getChatFolderExcludeDescription(this.plugin.settings.chat.saveFolder),
      );
    };
    this.buildExcludeListSetting({
      containerEl,
      name: t('excludeExts'),
      placeholder: t('excludeExtPlaceholder'),
      get values() {
        return rag.excludeExts;
      },
      validate: validateExcludeExtensionInput,
      onChange: (values) => {
        this.plugin.settings.rag.excludeExts = values;
        this.debouncedSearchSave();
      },
      countMeta: {
        getCounts: () =>
          countFilesByExtensions(
            this.app.vault,
            this.plugin.settings.rag.excludeExts,
            this.getEffectiveExcludePathsForVault(),
          ),
        getItemLabel: (count) => t('excludeExtFileCount', { count }),
        getSummaryLabel: (count) => t('excludeExtTotalFileCount', { count }),
        refreshLabel: t('refresh'),
      },
      getMetadata: (value) => this.getExcludeExtensionMetadataForRow(value),
      renderPopoverContent: (root, metadata) => {
        if ('extension' in metadata) {
          renderExcludeExtensionPopoverContent(root, metadata);
        }
      },
    });
    this.buildFrontmatterExclusions(containerEl);
  }
  private buildFrontmatterExclusions(containerEl: HTMLElement): void {
    const group = this.createSearchGroup(containerEl, t('frontmatterExclusions'));
    const commandId = `${this.plugin.manifest?.id ?? 'superpower-inside'}:${TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID}`;
    const hotkey = getDocumentExclusionHotkeyLabel(this.app, commandId);
    const hotkeyRow = createRow(group.body, {
      label: t('cmdToggleDocumentExclusion'),
      value:
        hotkey === ''
          ? t('documentExclusionHotkeyUnset')
          : (hotkey ?? t('documentExclusionHotkeyUnavailable')),
    });
    createButton(hotkeyRow.control, {
      label: t('documentExclusionHotkeyConfigure'),
      variant: 'secondary',
      disabled: hotkey === null,
      onClick: () => {
        if (!openDocumentExclusionHotkeys(this.app, commandId))
          new Notice(t('documentExclusionHotkeyUnavailable'));
      },
    });
    const list = group.body.createDiv({
      cls: 'superpower-inside-frontmatter-exclusions',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    let revision = 0;
    let popover: ExcludePathPopoverController<ExcludeFilePathMetadata> | null = null;
    const destroyPopover = (): void => {
      if (!popover) return;
      const controller = popover;
      popover = null;
      controller.destroy();
      this.metadataPopoverControllers = this.metadataPopoverControllers.filter(
        (item) => item !== controller,
      );
    };
    const setListMessage = (text: string): void => {
      list.empty();
      list.createDiv({ cls: 'superpower-inside-settings-empty', text });
    };
    const refresh = async (): Promise<void> => {
      const currentRevision = ++revision;
      destroyPopover();
      setListMessage(t('frontmatterExclusionsLoading'));
      try {
        const files = await getFrontmatterExcludedFiles(this.app.vault);
        if (currentRevision !== revision || this.frontmatterExclusionRenderer !== render) return;
        destroyPopover();
        list.empty();
        if (files.length === 0) {
          setListMessage(t('frontmatterExclusionsEmpty'));
          return;
        }
        popover = new ExcludePathPopoverController<ExcludeFilePathMetadata>({
          doc: list.ownerDocument,
          container: list.ownerDocument.body,
          boundsEl: containerEl,
          getMetadata: (value) => getExcludeFilePathMetadata(this.app.vault, value),
          renderContent: renderExcludeFilePathPopoverContent,
        });
        this.metadataPopoverControllers.push(popover);
        for (const file of files) {
          const row = createListRow(list, { title: file.path });
          row.root.addClass('superpower-inside-frontmatter-exclusion-path');
          row.titleEl.addClass('superpower-inside-exclude-value');
          popover.attachRow({ rowEl: row.root, valueEl: row.titleEl, value: file.path });
        }
      } catch {
        if (currentRevision === revision && this.frontmatterExclusionRenderer === render) {
          destroyPopover();
          setListMessage(t('frontmatterExclusionsError'));
        }
      }
    };
    const render = (): void => {
      void refresh();
    };
    this.frontmatterExclusionRenderer = render;
    for (const ref of [
      this.app.vault.on('create', render),
      this.app.vault.on('modify', render),
      this.app.vault.on('delete', render),
      this.app.vault.on('rename', render),
    ]) {
      this.refreshBusUnsubscribers.push(() => this.app.vault.offref(ref));
    }
    render();
  }
  private buildChatTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-chat-settings-workspace',
    });
    this.buildChatStatusSection(workspace);
    this.buildChatPromptSection(workspace);
    this.buildChatStorageSection(workspace);
    this.buildChatToolsSection(workspace);
    const advanced = this.createSettingsDisclosure(
      workspace,
      'chat-advanced',
      t('settingsChatAdvancedTitle'),
    );
    this.buildAdvancedTab(advanced.content);
  }
  private buildChatStatusSection(containerEl: HTMLElement): void {
    this.chatStatusBody = containerEl.createDiv({ cls: 'superpower-inside-chat-status-section' });
    this.chatStatusSignature = null;
    this.renderChatStatus(this.chatStatusBody);
  }
  private renderChatStatus(body: HTMLElement): void {
    const modelPlan = resolveChatModelPlan(this.plugin.settings);
    const signature = JSON.stringify({
      effectiveModel: modelPlan.selectedModel,
      options: modelPlan.options.map((option) => [option.value, option.label]),
      configuredModel: this.plugin.settings.chat.defaultModel.trim(),
    });
    if (this.chatStatusSignature === signature) return;
    this.chatStatusSignature = signature;
    this.preserveSettingsFocus(body, () => this.populateChatStatus(body));
  }
  private populateChatStatus(body: HTMLElement): void {
    body.empty();
    const modelPlan = resolveChatModelPlan(this.plugin.settings);
    const configuredModel = this.plugin.settings.chat.defaultModel.trim();
    const effectiveOption = modelPlan.options.find(
      (option) => option.value === modelPlan.selectedModel,
    );
    const configuredOption = modelPlan.options.find((option) => option.value === configuredModel);
    const ready = Boolean(configuredOption);
    const fallback = !ready && Boolean(effectiveOption);
    const band = this.createSettingsStatusBand(body, {
      tone: ready ? 'success' : 'warning',
      headline: ready
        ? (effectiveOption?.label ?? t('providerStatusReady'))
        : t('chatReadinessModelMissing'),
      meta: ready ? t('overviewReady') : '',
      detail: ready ? '' : t('chatReadinessModelMissingDetail'),
      action: ready
        ? undefined
        : {
            label: t('overviewOpenProviders'),
            icon: 'plug',
            primary: true,
            onClick: () => this.switchTab('providers'),
          },
      className: ready ? 'is-compact' : undefined,
    });
    if (!fallback) return;
    const details = this.createSettingsDisclosure(
      band.extra,
      'chat-status-details',
      t('settingsStatusDetails'),
    );
    details.content.createDiv({
      cls: 'superpower-inside-row-description superpower-inside-chat-status-fallback',
      text: t('chatStatusModelFallbackDetail'),
    });
  }
  private buildChatPromptSection(containerEl: HTMLElement): void {
    const { body } = this.createSettingsSection(containerEl, t('chatPromptSectionTitle'), {
      icon: 'message-square',
    });
    const modelRow = createRow(body, { label: t('defaultModel') });
    const modelDropdown = new DropdownComponent(modelRow.control);
    this.chatModelDropdownEl = modelDropdown.selectEl;
    this.chatModelDropdownEl.setAttribute('aria-label', t('defaultModel'));
    this.repopulateDefaultModelDropdown();
    modelDropdown.onChange((value) => {
      this.plugin.settings.chat.defaultModel = value;
      this.debouncedSave();
      this.repopulateDefaultModelDropdown();
    });

    const libraryRow = createRow(body, { label: t('promptLibraryTitle') });
    createButton(libraryRow.control, {
      label: t('openLabel'),
      variant: 'secondary',
      className: 'superpower-inside-prompt-library-open',
      ariaLabel: t('promptLibraryOpen'),
      onClick: () => {
        openPromptLibraryModal({
          containerEl: body,
          plugin: this.plugin,
          currentSessionPrompt: null,
          selectedModel: this.plugin.settings.chat.defaultModel,
          onClose: () => {
            this.refreshChatTab();
            this.tabPanels
              .get('chat')
              ?.querySelector<HTMLElement>('.superpower-inside-prompt-library-open')
              ?.focus();
          },
        });
      },
    });

    const activePrompt = getActivePromptEntry(this.plugin.settings);
    const systemPrompt = this.createSettingsDisclosure(
      body,
      'chat-system-prompt',
      t('systemPrompt'),
      undefined,
      { summary: activePrompt.title },
    );
    systemPrompt.content.addClass('superpower-inside-chat-prompt-panel');
    const promptId = 'superpower-inside-chat-system-prompt';
    const promptField = createRow(systemPrompt.content);
    promptField.root.addClass('is-block');
    promptField.main.createEl('label', {
      cls: 'superpower-inside-row-label',
      text: t('promptContentLabel'),
      attr: { for: promptId },
    });
    const promptInput = promptField.control.createEl('textarea', {
      cls: 'superpower-inside-chat-system-prompt',
      attr: {
        id: promptId,
        rows: '6',
        placeholder: t('systemPromptPlaceholder'),
        'aria-label': t('systemPrompt'),
      },
    });
    promptInput.rows = 6;
    promptInput.value = activePrompt.content;
    promptInput.addEventListener('input', () => {
      updateActivePromptContent(this.plugin.settings, promptInput.value);
      this.debouncedSave();
    });

    const shortcuts = this.createSettingsDisclosure(
      systemPrompt.content,
      'chat-prompt-shortcuts',
      t('chatPromptShortcutsTitle'),
    );
    const presetList = shortcuts.content.createDiv({ cls: 'superpower-inside-chat-preset-list' });
    for (const [presetIndex, preset] of getChatPromptPresets().entries()) {
      const preview = this.createSettingsDisclosure(
        presetList,
        'preset-' + presetIndex,
        preset.label,
        preset.description,
        { className: 'superpower-inside-chat-preset-row' },
      );
      preview.button.setAttribute('aria-label', t('settingsPresetPreview') + ': ' + preset.label);
      preview.button.setAttribute('title', t('settingsPresetPreview'));
      const applyButton = createButton(preview.root, {
        label: t('chatApplyPreset'),
        variant: 'secondary',
        className: 'superpower-inside-chat-preset-apply',
        ariaLabel: t('chatApplyPreset') + ': ' + preset.label,
        onClick: () => this.applyChatPromptPreset(preset),
      });
      preview.content.before(applyButton);
      preview.content.createEl('pre', {
        cls: 'superpower-inside-settings-prompt-preview',
        text: preset.prompt,
      });
    }
    const promptActions = systemPrompt.content.createDiv({
      cls: 'superpower-inside-chat-prompt-footer',
    });
    createButton(promptActions, {
      label: t('resetToDefault'),
      variant: 'secondary',
      className: 'superpower-inside-chat-prompt-reset',
      onClick: () => {
        void (async () => {
          if (!(await confirmWithModal(this.app, t('settingsResetPromptConfirm')))) return;
          resetActivePromptToDefault(this.plugin.settings);
          this.debouncedSave();
          this.refreshChatTab();
          new Notice(t('settingsAuto220'));
        })();
      },
    });
  }
  private applyChatPromptPreset(preset: {
    label: string;
    description: string;
    prompt: string;
  }): void {
    const reusableIndex = findReusablePromptRust(
      this.plugin.settings.chat.promptLibrary,
      preset.prompt,
    );
    if (reusableIndex === null) {
      new Notice(t('settingsApplyFailed'));
      return;
    }
    const existing =
      reusableIndex < 0 ? null : this.plugin.settings.chat.promptLibrary[reusableIndex];
    const entry =
      existing ??
      createPromptEntry({
        title: preset.label,
        description: preset.description,
        content: preset.prompt,
        source: 'user',
      });
    if (!existing)
      this.plugin.settings.chat.promptLibrary = [entry, ...this.plugin.settings.chat.promptLibrary];
    setActivePromptEntry(this.plugin.settings, entry);
    this.debouncedSave();
    this.refreshChatTab();
    new Notice(t('settingsAuto219', { v0: String(preset.label) }));
  }
  private buildChatStorageSection(containerEl: HTMLElement): void {
    const { body } = this.createSettingsSection(containerEl, t('chatStorageSectionTitle'), {
      icon: 'folder',
    });
    const folderRow = createRow(body, { label: t('chatSaveFolder') });
    const folderControl = folderRow.control.createDiv({
      cls: 'superpower-inside-folder-control',
    });
    const folderFeedbackId = 'superpower-inside-chat-folder-feedback';
    let folderInput: HTMLInputElement | null = null;
    let folderDropdown: HTMLSelectElement | null = null;
    let folderFeedback: HTMLElement | null = null;
    const applyFolder = (value: string): void => {
      const path = value.trim();
      const file = this.app.vault.getAbstractFileByPath(path);
      const valid = isValidSettingsFolderRust(path) === true && !(file instanceof TFile);
      folderInput?.setAttribute('aria-invalid', String(!valid));
      folderFeedback?.setText(valid ? '' : t('settingsChatFolderError'));
      if (!valid) return;
      this.plugin.settings.chat.saveFolder = path;
      if (folderDropdown) {
        const hasOption = Array.from(folderDropdown.options).some(
          (option) => option.value === path,
        );
        folderDropdown.value = hasOption ? path : '';
      }
      this.chatFolderExcludeDescriptionRenderer?.();
      this.refreshChatStatusSection();
      this.debouncedSearchSave();
    };
    const folderText = new TextComponent(folderControl);
    folderInput = folderText.inputEl;
    folderInput.setAttribute('aria-label', t('chatSaveFolder'));
    folderInput.setAttribute('aria-describedby', folderFeedbackId);
    folderText.setValue(this.plugin.settings.chat.saveFolder).onChange(applyFolder);
    const picker = folderControl.createDiv({ cls: 'superpower-inside-folder-picker' });
    const pickerIcon = picker.createSpan({
      cls: 'superpower-inside-folder-picker-icon',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(pickerIcon, 'folder');
    const dropdown = new DropdownComponent(picker);
    folderDropdown = dropdown.selectEl;
    folderDropdown.addClass('superpower-inside-folder-picker-select');
    folderDropdown.setAttribute('aria-label', t('settingsChooseFolder'));
    folderDropdown.setAttribute('title', t('settingsChooseFolder'));
    dropdown.addOption('', t('settingsChooseFolder'));
    for (const folder of this.app.vault.getAllLoadedFiles()) {
      if (folder instanceof TFolder && folder.path) dropdown.addOption(folder.path, folder.path);
    }
    const currentFolder = this.plugin.settings.chat.saveFolder;
    if (Array.from(folderDropdown.options).some((option) => option.value === currentFolder)) {
      folderDropdown.value = currentFolder;
    }
    dropdown.onChange((value) => {
      if (!value) return;
      if (folderInput) folderInput.value = value;
      applyFolder(value);
    });
    const folderFeedbackEl = body.createDiv({
      cls: 'superpower-inside-folder-feedback',
      attr: { id: folderFeedbackId, role: 'status', 'aria-live': 'polite' },
    });
    folderFeedback = folderFeedbackEl;
    const autoSaveRow = createRow(body, { label: t('chatAutoSave') });
    let delayInput: HTMLInputElement | null = null;
    let delayReason: HTMLElement | null = null;
    const syncDelayAvailability = (enabled: boolean): void => {
      if (delayInput) delayInput.disabled = !enabled;
      if (delayReason) delayReason.hidden = enabled;
    };
    const autoSaveToggle = new ToggleComponent(autoSaveRow.control);
    autoSaveToggle.toggleEl.setAttribute('aria-label', t('chatAutoSave'));
    autoSaveToggle.setValue(this.plugin.settings.chat.autoSaveEnabled).onChange((value) => {
      this.plugin.settings.chat.autoSaveEnabled = value;
      syncDelayAvailability(value);
      this.debouncedSave();
    });
    const details = this.createSettingsDisclosure(
      body,
      'chat-storage-details',
      t('chatStorageDetailsTitle'),
    );
    const delayRow = createRow(details.content, { label: t('chatAutoSaveDelay') });
    const delayDescription = delayRow.main.createDiv({
      cls: 'superpower-inside-row-description',
    });
    delayReason = delayDescription.createDiv({
      cls: 'superpower-inside-settings-dependent-reason',
      text: t('settingsOffDependent'),
    });
    const delayText = new TextComponent(delayRow.control);
    delayInput = delayText.inputEl;
    delayInput.type = 'number';
    delayInput.min = '1000';
    delayInput.max = '10000';
    delayInput.step = '500';
    delayInput.setAttribute('aria-label', t('chatAutoSaveDelay'));
    delayText
      .setValue(String(this.plugin.settings.chat.autoSaveDebounceMs))
      .setPlaceholder('3000')
      .onChange((value) => {
        const num = parseSettingsNumberRust(value, 1000, 10000);
        this.showNumericInputValidation(delayText.inputEl, num);
        if (num === null) return;
        this.plugin.settings.chat.autoSaveDebounceMs = num;
        this.debouncedSave();
      });
    syncDelayAvailability(this.plugin.settings.chat.autoSaveEnabled);
  }
  private buildChatToolsSection(containerEl: HTMLElement): void {
    const { body } = this.createSettingsSection(containerEl, t('chatToolsSectionTitle'), {
      icon: 'shield',
    });
    const policyRow = createRow(body, { label: t('mcpToolExecutionPolicy') });
    const policyDropdown = new DropdownComponent(policyRow.control);
    policyDropdown.selectEl.setAttribute('aria-label', t('mcpToolExecutionPolicy'));
    policyDropdown
      .addOption('mentioned-auto', t('mcpToolExecutionMentionedAuto'))
      .addOption('always-manual', t('mcpToolExecutionAlwaysManual'))
      .addOption('always-auto', t('mcpToolExecutionAlwaysAuto'))
      .setValue(this.plugin.settings.chat.mcpToolExecutionPolicy);
    const warning = this.createSettingsNotice(body, {
      text: t('chatAlwaysAutoWarning'),
      tone: 'warning',
      icon: 'shield-alert',
    });
    warning.addClass('superpower-inside-chat-tool-warning');
    const syncWarning = (policy: ChatConfig['mcpToolExecutionPolicy']): void => {
      warning.hidden = policy !== 'always-auto';
    };
    policyDropdown.onChange((value) => {
      const policy = value as ChatConfig['mcpToolExecutionPolicy'];
      this.plugin.settings.chat.mcpToolExecutionPolicy = policy;
      this.debouncedSave();
      syncWarning(policy);
    });
    syncWarning(this.plugin.settings.chat.mcpToolExecutionPolicy);
    const details = this.createSettingsDisclosure(
      body,
      'chat-tool-details',
      t('chatToolDetailsTitle'),
    );
    const mentionRow = createRow(details.content, { label: t('mcpMentionOnly') });
    const mentionToggle = new ToggleComponent(mentionRow.control);
    mentionToggle.toggleEl.setAttribute('aria-label', t('mcpMentionOnly'));
    mentionToggle.setValue(this.plugin.settings.chat.mcpMentionOnly).onChange((value) => {
      this.plugin.settings.chat.mcpMentionOnly = value;
      this.debouncedSave();
    });
  }
  private refreshChatTab(): void {
    const chatPanel = this.tabPanels.get('chat');
    if (chatPanel?.isConnected)
      this.preserveSettingsFocus(chatPanel, () => this.buildChatTab(chatPanel));
  }
  private buildMCPTab(containerEl: HTMLElement): void {
    if (this.mcpLintTimeout !== null) window.clearTimeout(this.mcpLintTimeout);
    this.mcpLintTimeout = null;
    this.mcpServerListRenderer = null;
    containerEl.empty();
    let openAddServer = (): void => {};
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-mcp-settings-workspace',
    });
    const statusBody = workspace.createDiv({ cls: 'superpower-inside-mcp-status' });
    const serversSection = this.createSettingsSection(workspace, t('mcpServersSectionTitle'), {
      icon: 'list',
      action: {
        label: t('settingsAddServer'),
        icon: 'plus',
        onClick: () => openAddServer(),
      },
    });
    const addServer = serversSection.action;
    const serverList = serversSection.body.createDiv({ cls: 'superpower-inside-row-list' });
    const lintStatus = serversSection.body.createDiv({
      cls: 'superpower-inside-mcp-lint-status',
      attr: {
        id: 'superpower-inside-mcp-lint-status',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
      },
    });
    lintStatus.hidden = true;
    const advancedSection = this.createSettingsSection(
      workspace,
      t('mcpAdvancedSectionTitle'),
      { icon: 'wrench' },
    );
    const jsonDetails = this.createSettingsDisclosure(
      advancedSection.body,
      'mcp-json',
      t('settingsMcpJsonTitle'),
    );
    const environmentDetails = this.createSettingsDisclosure(
      advancedSection.body,
      'mcp-environment-details',
      t('mcpEnvironmentDetailsTitle'),
    );

    const pathContent = environmentDetails.content;
    if (Platform.isWin) {
      new Setting(pathContent).setName(t('mcpIncludeWslPath')).addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.mcpIncludeWslPath).onChange((value) => {
          this.plugin.settings.mcpIncludeWslPath = value;
          this.debouncedSave();
        }),
      );
    }
    const pathField = pathContent.createDiv({ cls: 'superpower-inside-mcp-field-stack' });
    pathField.createEl('label', {
      text: t('settingsMcpPathLabel'),
      attr: { for: 'superpower-inside-mcp-path-input' },
    });
    const pathText = pathField.createEl('textarea', {
      attr: {
        id: 'superpower-inside-mcp-path-input',
        'aria-label': t('settingsMcpPathLabel'),
        'aria-describedby': 'superpower-inside-mcp-path-status',
        rows: '3',
        placeholder: t('mcpPathPlaceholder'),
      },
    });
    pathText.value = this.plugin.settings.mcpPath;
    const pathStatus = pathField.createDiv({
      attr: { id: 'superpower-inside-mcp-path-status', role: 'status', 'aria-live': 'polite' },
      text: t('settingsMcpPathHelp'),
    });
    const pathActions = pathField.createDiv({ cls: 'superpower-inside-mcp-actions' });
    const fetchBtn = createButton(pathActions, {
      label: t('mcpPathFetch'),
      variant: 'secondary',
    });
    fetchBtn.addEventListener('click', () => {
      void runActionWithFeedback({
        button: fetchBtn,
        loadingText: t('mcpPathFetching'),
        action: async () => {
          if (!isMcpStdioAvailable(Platform))
            return { status: 'error', detail: t('settingsAuto224') };
          const { getDesktopLoginShellPath } = await import('./mcp/path');
          pathText.value = getDesktopLoginShellPath({
            platform: Platform,
            includeWslPath: this.plugin.settings.mcpIncludeWslPath,
          });
          pathStatus.setText(t('settingsMcpPathDraft'));
          return { status: 'success' };
        },
      });
    });
    const pathApply = createButton(pathActions, {
      label: t('settingsApplyPath'),
      variant: 'secondary',
    });
    pathApply.disabled = this.mcpApplying;
    pathApply.addEventListener('click', () => {
      void runActionWithFeedback({
        button: pathApply,
        action: async () => {
          if (this.mcpApplying) return { status: 'noop' };
          this.mcpApplying = true;
          this.flushSave();
          await this.saveChain;
          const previous = this.plugin.settings.mcpPath;
          this.plugin.settings.mcpPath = pathText.value.trim();
          try {
            const result = await this.plugin.saveSettings({ reinitSearch: false, reinitMcp: true });
            if (!result.success && (result.mcpErrors?.length ?? 0) === 0)
              throw new Error(t('settingsSaveFailed'));
            const detail = result.success
              ? t('mcpJsonSaved')
              : t('settingsMcpPartialFailure', { count: result.mcpErrors?.length ?? 0 });
            pathStatus.setText(detail);
            return { status: result.success ? 'success' : 'partial', detail };
          } catch {
            this.plugin.settings.mcpPath = previous;
            pathStatus.setText(t('settingsSaveFailed'));
            return { status: 'error', detail: t('settingsSaveFailed') };
          } finally {
            this.mcpApplying = false;
          }
        },
      });
    });

    const jsonField = jsonDetails.content.createDiv({ cls: 'superpower-inside-mcp-field-stack' });
    jsonField.createEl('p', {
      cls: 'setting-item-description',
      text: t('settingsMcpJsonFormatHelp'),
      attr: { id: 'superpower-inside-mcp-json-format-help' },
    });
    jsonField.createEl('label', {
      text: t('settingsMcpJsonLabel'),
      attr: { for: 'superpower-inside-mcp-json-input' },
    });
    const jsonTextArea = jsonField.createEl('textarea', {
      cls: 'superpower-inside-mcp-json-editor',
      attr: {
        id: 'superpower-inside-mcp-json-input',
        'aria-label': t('settingsMcpJsonLabel'),
        'aria-describedby':
          'superpower-inside-mcp-json-format-help superpower-inside-mcp-lint-status',
        rows: '12',
        spellcheck: 'false',
      },
    });
    jsonTextArea.spellcheck = false;
    jsonTextArea.value =
      this.mcpDraftJson ?? buildMcpJsonEditorValue(this.plugin.settings.mcpServers);
    jsonTextArea.disabled = this.mcpApplying;
    const jsonActions = jsonField.createDiv({ cls: 'superpower-inside-mcp-actions' });
    const revert = createButton(jsonActions, {
      label: t('settingsDiscardChanges'),
      variant: 'secondary',
    });
    const apply = createButton(jsonActions, {
      label: t('settingsApplyServers'),
      variant: 'primary',
    });

    let lastDraftServers: MCPServerConfig[] = [];
    let draftValid = false;
    let renderDraft = (): void => {};

    const openEditor = (server: MCPServerConfig | null, servers: MCPServerConfig[]): void => {
      const trigger = this.containerEl.ownerDocument.activeElement;
      new McpServerDraftModal(this.app, server, (draft) => {
        if (servers.some((item) => item.name === draft.name && item.name !== server?.name))
          return false;
        const next = server
          ? servers.map((item) => (item.name === server.name ? draft : item))
          : [...servers, draft];
        jsonTextArea.value = buildMcpJsonEditorValue(next);
        this.mcpDraftJson = jsonTextArea.value;
        this.mcpDraftRevision += 1;
        renderDraft();
        if (!trigger || !trigger.isConnected) {
          window.setTimeout(() => {
            if (!serverList.isConnected) return;
            const editLabel = t('settingsEditServerNamed', { name: draft.name });
            const nextEdit = Array.from(
              serverList.querySelectorAll<HTMLButtonElement>('button'),
            ).find((button) => button.getAttribute('aria-label') === editLabel);
            (nextEdit ?? addServer)?.focus({ preventScroll: true });
          }, 0);
        }
        return true;
      }).open();
    };

    openAddServer = (): void => {
      const result = validateMcpJson(jsonTextArea.value);
      if (result.valid) openEditor(null, standardToInternal(result.data as StandardMcpConfig));
    };

    const renderServerRows = (servers: MCPServerConfig[]): void => {
      const active = serverList.ownerDocument.activeElement;
      const activeLabel =
        active && serverList.contains(active) ? active.getAttribute('aria-label') : null;
      serverList.empty();
      if (servers.length === 0) {
        serverList.createDiv({
          cls: 'superpower-inside-settings-empty',
          text: t('mcpStatusNoServersDetail'),
        });
        return;
      }
      for (const server of servers) {
        let status: MCPServerConnectionStatus = 'disconnected';
        if (this.plugin.mcpRegistry) {
          status = this.plugin.mcpRegistry.getConnectionStatus(server.name);
        }
        const statusLabel =
          status === 'connected'
            ? t('mcpStatusConnected')
            : status === 'connecting'
              ? t('mcpStatusConnecting')
              : status === 'error'
                ? t('mcpStatusError')
                : t('mcpStatusDisconnected');
        const tone: StatusTone =
          status === 'connected'
            ? 'success'
            : status === 'error'
              ? 'danger'
              : status === 'connecting'
                ? 'warning'
                : 'neutral';
        const subtitle = server.url
          ? `${server.url} · ${server.transport ?? 'http'}`
          : server.command;
        const row = createListRow(serverList, {
          title: server.name,
          subtitle,
          trailing: statusLabel,
        });
        row.root.addClass(`is-${tone}`);
        row.trailingEl?.addClass('superpower-inside-list-row-status');
        const error = this.plugin.mcpRegistry?.getLastError(server.name);
        if (error) {
          const copy = row.titleEl.parentElement;
          if (copy) {
            copy.createSpan({
              cls: 'superpower-inside-list-row-detail is-danger',
              text: error,
            });
          }
        }
        const actions = row.root.createDiv({ cls: 'superpower-inside-list-row-actions' });
        const editLabel = t('settingsEditServerNamed', { name: server.name });
        const editButton = createIconButton(actions, {
          icon: 'pencil',
          ariaLabel: editLabel,
          title: editLabel,
          onClick: () => openEditor(server, servers),
        });
        editButton.disabled = this.mcpApplying;
        const deleteLabel = t('settingsDeleteServerNamed', { name: server.name });
        const deleteButton = createIconButton(actions, {
          icon: 'trash-2',
          ariaLabel: deleteLabel,
          title: deleteLabel,
          onClick: () => {
            const index = servers.findIndex((item) => item.name === server.name);
            jsonTextArea.value = buildMcpJsonEditorValue(
              servers.filter((item) => item.name !== server.name),
            );
            this.mcpDraftJson = jsonTextArea.value;
            this.mcpDraftRevision += 1;
            renderDraft();
            const rows = Array.from(
              serverList.querySelectorAll<HTMLElement>('.superpower-inside-list-row'),
            );
            const nextRow = rows[Math.min(Math.max(index, 0), rows.length - 1)];
            const nextButton =
              nextRow?.querySelector<HTMLButtonElement>('button') ?? addServer ?? undefined;
            nextButton?.focus({ preventScroll: true });
          },
        });
        deleteButton.disabled = this.mcpApplying;
      }
      if (activeLabel) {
        const match = Array.from(serverList.querySelectorAll<HTMLButtonElement>('button')).find(
          (button) => button.getAttribute('aria-label') === activeLabel,
        );
        match?.focus({ preventScroll: true });
      }
    };

    renderDraft = (): void => {
      const result = validateMcpJson(jsonTextArea.value);
      draftValid = result.valid;
      jsonTextArea.setAttribute('aria-invalid', String(!result.valid));
      apply.disabled = this.mcpApplying || !result.valid || this.mcpDraftJson === null;
      revert.disabled = this.mcpApplying || this.mcpDraftJson === null;
      lintStatus.toggleClass('error', !result.valid);
      if (!result.valid) {
        lastDraftServers = [];
        serverList.empty();
        lintStatus.setText(this.buildDetailedMcpError(result.error ?? '').full);
        lintStatus.hidden = false;
        if (addServer) addServer.disabled = true;
        return;
      }
      const lintText = this.mcpDraftJson === null ? '' : t('settingsMcpDraftValid');
      lintStatus.setText(lintText);
      lintStatus.hidden = lintText === '';
      if (addServer) addServer.disabled = this.mcpApplying;
      lastDraftServers = standardToInternal(result.data as StandardMcpConfig);
      renderServerRows(lastDraftServers);
    };

    jsonTextArea.addEventListener('input', () => {
      this.mcpDraftJson = jsonTextArea.value;
      this.mcpDraftRevision += 1;
      lintStatus.toggleClass('error', false);
      lintStatus.setText(t('mcpJsonLinting'));
      lintStatus.hidden = false;
      apply.disabled = true;
      if (this.mcpLintTimeout !== null) window.clearTimeout(this.mcpLintTimeout);
      this.mcpLintTimeout = window.setTimeout(() => {
        this.mcpLintTimeout = null;
        if (jsonTextArea.isConnected) renderDraft();
      }, 400);
    });
    revert.addEventListener('click', () => {
      jsonTextArea.value = buildMcpJsonEditorValue(this.plugin.settings.mcpServers);
      this.mcpDraftJson = null;
      this.mcpDraftRevision += 1;
      renderDraft();
    });
    apply.addEventListener('click', () => {
      if (this.mcpApplying) return;
      const result = validateMcpJson(jsonTextArea.value);
      if (!result.valid) {
        renderDraft();
        return;
      }
      this.mcpApplying = true;
      const draftRevision = this.mcpDraftRevision;
      jsonTextArea.disabled = true;
      pathApply.disabled = true;
      renderDraft();
      lintStatus.setText(t('settingsApplyingServers'));
      lintStatus.hidden = false;
      const previous = this.plugin.settings.mcpServers;
      void (async () => {
        try {
          this.flushSave();
          await this.saveChain;
          this.plugin.settings.mcpServers = standardToInternal(result.data as StandardMcpConfig);
          const saved = await this.plugin.saveSettings({ reinitSearch: false, reinitMcp: true });
          if (!saved.success && (saved.mcpErrors?.length ?? 0) === 0)
            throw new Error(t('settingsSaveFailed'));
          if (saved.success || (saved.mcpErrors?.length ?? 0) > 0) {
            if (draftRevision === this.mcpDraftRevision) this.mcpDraftJson = null;
            jsonTextArea.value = JSON.stringify(result.data, null, 2);
          }
          this.mcpApplying = false;
          renderDraft();
          if (!saved.success) {
            lintStatus.toggleClass('error', true);
            lintStatus.setText(
              t('settingsMcpPartialFailure', { count: saved.mcpErrors?.length ?? 0 }),
            );
            lintStatus.hidden = false;
          }
          if (statusBody.isConnected) this.renderMCPStatus(statusBody);
          this.mcpServerListRenderer?.();
        } catch {
          this.plugin.settings.mcpServers = previous;
          this.mcpApplying = false;
          renderDraft();
          lintStatus.toggleClass('error', true);
          lintStatus.setText(t('settingsSaveFailed'));
          lintStatus.hidden = false;
        } finally {
          jsonTextArea.disabled = false;
          pathApply.disabled = false;
          if (!jsonTextArea.isConnected) {
            const currentPanel = this.tabPanels.get('mcp');
            if (currentPanel?.isConnected) this.buildMCPTab(currentPanel);
          }
        }
      })();
    });

    this.mcpServerListRenderer = () => {
      if (!serverList.isConnected || !draftValid) return;
      renderServerRows(lastDraftServers);
    };
    this.renderMCPStatus(statusBody);
    renderDraft();
    this.unregisterMcpStatusEvent();
    this.mcpStatusEventRef = (this.app.workspace as unknown as Events).on(
      MCP_STATUS_CHANGE_EVENT,
      () => {
        if (statusBody.isConnected) {
          this.renderMCPStatus(statusBody);
          this.mcpServerListRenderer?.();
        }
      },
    );
  }
  private buildDetailedMcpError(rawError: string): {
    short: string;
    full: string;
  } {
    if (rawError.includes(t('mcpJsonInvalidObject'))) {
      return {
        short: t('settingsAuto228'),
        full: t('settingsAuto229', { v0: String(t('mcpJsonInvalidObject')) }),
      };
    }
    if (rawError.includes(t('mcpJsonMissingMcpServers'))) {
      return {
        short: t('settingsAuto230'),
        full: t('settingsAuto231', { v0: String(t('mcpJsonMissingMcpServers')) }),
      };
    }
    if (rawError.includes(t('mcpJsonInvalidMcpServers'))) {
      return {
        short: t('settingsAuto232'),
        full: t('settingsAuto233', { v0: String(t('mcpJsonInvalidMcpServers')) }),
      };
    }
    if (rawError.includes(t('mcpJsonServerNeedsCommand'))) {
      return {
        short: t('settingsAuto234'),
        full: t('settingsAuto235', { v0: String(t('mcpJsonServerNeedsCommand')) }),
      };
    }
    if (rawError.includes(t('mcpJsonInvalidArgs'))) {
      return {
        short: t('settingsAuto236'),
        full: t('settingsAuto237', { v0: String(t('mcpJsonInvalidArgs')) }),
      };
    }
    if (rawError.includes(t('mcpJsonInvalidEnv'))) {
      return {
        short: t('settingsAuto238'),
        full: t('settingsAuto239', { v0: String(t('mcpJsonInvalidEnv')) }),
      };
    }
    if (rawError.includes('Unexpected token') || rawError.includes('JSON')) {
      return {
        short: t('settingsAuto240'),
        full: t('settingsAuto241', { v0: String(rawError) }),
      };
    }
    return {
      short: rawError,
      full: t('settingsAuto098', { v0: String(rawError) }),
    };
  }
  private buildAdvancedTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const controls = containerEl.createDiv({ cls: 'superpower-inside-advanced-controls' });
    const enabled = this.plugin.settings.pluginAwareEnabled;
    const enabledRow = createRow(controls, {
      label: t('pluginAwareGeneration'),
      description: t('pluginAwareGenerationDesc'),
    });
    const toggle = new ToggleComponent(enabledRow.control);
    toggle.toggleEl.setAttribute('aria-label', t('pluginAwareGeneration'));
    const warningRow = controls.createDiv({ cls: 'superpower-inside-advanced-warning' });
    this.createSettingsNotice(warningRow, {
      text: t('pluginAwareContext7MissingWarning'),
      tone: 'warning',
      icon: 'triangle-alert',
    });
    createButton(warningRow, {
      label: t('settingsOpenMcp'),
      variant: 'secondary',
      icon: 'server',
      onClick: () => this.switchTab('mcp'),
    });
    const limitNotice = this.createSettingsNotice(controls, {
      text: t('pluginAwareGenerationLimitNotice'),
      tone: 'info',
      icon: 'info',
    });
    limitNotice.addClass('superpower-inside-advanced-limit');
    const shouldShowWarning = (value: boolean): boolean =>
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: value,
        servers: this.plugin.settings.mcpServers,
        connected: this.plugin.settings.mcpServers.some(
          (server) =>
            isContext7McpServer(server) &&
            this.plugin.mcpRegistry?.getConnectionStatus(server.name) === 'connected',
        ),
      });
    const sync = (value: boolean): void => {
      warningRow.hidden = !(value && shouldShowWarning(value));
      limitNotice.hidden = !value;
    };
    toggle.setValue(enabled).onChange((value) => {
      this.plugin.settings.pluginAwareEnabled = value;
      this.debouncedSave();
      sync(value);
    });
    sync(enabled);
  }
  private buildProviderStatusSection(
    containerEl: HTMLElement,
    profiles: readonly ProviderProfileConfig[],
  ): void {
    this.providerStatusBody = containerEl.createDiv({
      cls: 'superpower-inside-provider-status-section',
    });
    this.renderProviderStatusSection(this.providerStatusBody, profiles);
  }

  private renderProviderStatusSection(
    containerEl: HTMLElement,
    profiles: readonly ProviderProfileConfig[],
  ): void {
    containerEl.empty();
    const attentionTones = new Set<ProviderProfileTone>([
      'needs-key',
      'needs-url',
      'needs-models',
      'failed',
    ]);
    const readyCount = profiles.filter(
      (profile) => resolveProviderProfileTone(profile) === 'ready',
    ).length;
    const enabledCount = profiles.filter((profile) => profile.enabled).length;
    const attentionCount = profiles.filter((profile) =>
      attentionTones.has(resolveProviderProfileTone(profile)),
    ).length;
    const firstAttention = profiles.find((profile) =>
      attentionTones.has(resolveProviderProfileTone(profile)),
    );
    const firstAttentionName = firstAttention ? getProviderProfileDisplayName(firstAttention) : '';
    const tone = attentionCount > 0 ? 'warning' : readyCount > 0 ? 'success' : 'neutral';
    const headline =
      profiles.length === 0
        ? t('providerStatusNone')
        : attentionCount > 0
          ? t('providerStatusNeedsSetup', { count: attentionCount })
          : enabledCount === 0
            ? t('providerStatusOff')
            : readyCount > 0
              ? t('providerStatusReady')
              : t('providerStatusConfigured');
    const meta =
      profiles.length === 0 ? '' : t('providerStatusConnections', { count: profiles.length });
    const detail = firstAttention
      ? t('providerAttentionTitle', { provider: firstAttentionName })
      : '';
    const action = firstAttention
      ? {
          label: t('providerContinueSetup'),
          icon: 'arrow-right',
          primary: true,
          onClick: () => {
            this.expandedProviderProfileId = firstAttention.id;
            this.refreshProvidersTab(firstAttention.id);
          },
        }
      : undefined;
    this.createSettingsStatusBand(containerEl, {
      tone,
      headline,
      meta,
      detail,
      action,
      className: action || detail ? undefined : 'is-compact',
    });
  }

  private refreshProviderStatusSection(): void {
    const containerEl = this.providerStatusBody;
    if (!containerEl?.isConnected) return;
    const profiles = this.plugin.settings.providerProfiles;
    this.renderProviderStatusSection(containerEl, profiles);
  }

  private buildProviderConnectionsSection(
    containerEl: HTMLElement,
    profiles: readonly ProviderProfileConfig[],
  ): void {
    const section = this.createSettingsSection(containerEl, t('providerConnectionsSectionTitle'), {
      icon: 'plug',
      action: {
        label: t('settingsAuto268'),
        icon: 'plus',
        onClick: () => this.openProviderPicker(),
      },
    });
    if (profiles.length === 0) {
      section.body.createDiv({
        cls: 'superpower-inside-settings-empty',
        text: t('providerConnectionsEmpty'),
      });
      return;
    }
    const list = section.body.createDiv({ cls: 'superpower-inside-provider-connection-list' });
    for (const profile of profiles) {
      this.buildProviderProfileDisclosure(list, profile);
    }
  }

  private buildProviderProfileDisclosure(
    containerEl: HTMLElement,
    profile: ProviderProfileConfig,
  ): void {
    const profileState = resolveProviderProfileState(profile);
    const tone = profileState.tone;
    const disclosure = this.createSettingsDisclosure(
      containerEl,
      `provider-${profile.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`,
      getProviderProfileDisplayName(profile),
      t('providerModelCountLine', {
        general: profile.models.length,
      }),
      {
        idPrefix: 'superpower-inside-provider-disclosure',
        rootClassName: 'superpower-inside-provider-disclosure',
        valueCluster: true,
      },
    );
    const title = disclosure.button.querySelector<HTMLElement>(
      '.superpower-inside-disclosure-title',
    );
    if (title) {
      title.empty();
      title.createSpan({
        cls: 'superpower-inside-provider-title-name',
        text: getProviderProfileDisplayName(profile),
      });
    }
    const root = disclosure.root;
    root.setAttribute('data-provider-key', profile.id);
    const valueHost = disclosure.value ?? disclosure.button;
    const quota = createProviderQuotaDisplay(valueHost);
    this.providerQuotaElements.set(profile.id, quota);
    renderProviderQuota(quota, profile, this.plugin.providerQuota?.get(profile.id));
    const status = createToneStatus(valueHost, {
      tone: getProviderProfileStatusTone(tone),
      text: this.getProviderProfileStatusLabel(tone, profile),
      className: 'superpower-inside-provider-disclosure-status',
    });
    status.root.dataset.providerTone = tone;
    status.root.setAttribute('aria-live', 'polite');
    disclosure.content.addClass('superpower-inside-provider-profile-content');
    disclosure.button.addEventListener('click', () => {
      this.expandedProviderProfileId =
        this.expandedProviderProfileId === profile.id ? null : profile.id;
      this.refreshProviderProfileDisclosures(containerEl);
    });
    if (this.expandedProviderProfileId === profile.id) {
      disclosure.setOpen(true, { silent: true });
    }
    const attention = disclosure.content.createDiv({
      cls: 'superpower-inside-provider-profile-attention',
    });
    this.renderProviderProfileAttention(attention, tone, profile);
    this.buildProviderConnectionSettings(disclosure.content, profile, root);
    if (profileState.chatSupported) {
      this.buildProviderProfileModelSection(
        disclosure.content,
        profile,
        this.getProviderStatusElement(disclosure.content),
      );
    }
    const danger = this.createSettingsDisclosure(
      disclosure.content,
      'provider-danger',
      t('providerDangerTitle'),
      undefined,
      { idPrefix: `superpower-inside-provider-${profile.id}` },
    );
    danger.button.addClass('is-danger');
    const profileName = getProviderProfileDisplayName(profile);
    const removeWarning = this.createSettingsNotice(danger.content, {
      text: t('providerRemoveWarning', { provider: profileName }),
      tone: 'danger',
      icon: 'triangle-alert',
    });
    removeWarning.addClass('superpower-inside-provider-remove-warning');
    const dangerActions = danger.content.createDiv({
      cls: 'superpower-inside-settings-danger-actions',
    });
    const removeButton = createButton(dangerActions, {
      label: t('settingsAuto267'),
      icon: 'trash-2',
      variant: 'ghost',
      className: 'superpower-inside-settings-danger-button',
    });
    removeButton.addEventListener('click', () => {
      void this.removeProviderProfile(profile, removeButton);
    });
  }

  private buildProviderConnectionSettings(
    containerEl: HTMLElement,
    profile: ProviderProfileConfig,
    disclosureRoot: HTMLElement | null,
  ): void {
    const group = containerEl.createDiv({ cls: 'superpower-inside-provider-connection-group' });
    this.createSettingsNotice(group, {
      text: t('securityWarning'),
      tone: 'info',
      icon: 'shield-check',
    });
    group.createDiv({
      cls: 'superpower-inside-provider-group-title',
      text: t('providerConnectionSection'),
    });
    const enabledRow = createRow(group, { label: t('enabled') });
    const enabledToggle = new ToggleComponent(enabledRow.control);
    enabledToggle.toggleEl.setAttribute('aria-label', t('enabled'));
    enabledToggle.setValue(profile.enabled).onChange((value) => {
      profile.enabled = value;
      this.debouncedProviderSave();
      this.refreshProviderProfilePresentation(profile, disclosureRoot);
    });
    const nameRow = createRow(group, { label: t('settingsAuto244') });
    const nameInput = new TextComponent(nameRow.control);
    nameInput.inputEl.setAttribute('aria-label', t('settingsAuto244'));
    nameInput
      .setPlaceholder(t('settingsAuto245'))
      .setValue(profile.name)
      .onChange((value) => {
        profile.name = value.trim();
        this.debouncedProviderSave(false);
        this.refreshProviderProfilePresentation(profile, disclosureRoot);
      });
    this.buildProviderStrategySelector(group, profile);
    if (profile.strategy === 'openAIChatGPT' || profile.strategy === 'gemini') {
      this.createSettingsNotice(group, {
        text:
          profile.strategy === 'openAIChatGPT'
            ? t('providerChatGPTSetup')
            : t('providerGeminiSetup'),
        tone: 'info',
        icon: 'info',
      });
    }
    if (profile.strategy === 'openAIChatGPT') {
      buildChatGPTLoginSettings(group, profile.id, async () => {
        if (
          !this.plugin.settings.providerProfiles.includes(profile) ||
          profile.strategy !== 'openAIChatGPT'
        )
          return;
        this.invalidateProviderProfileVerification(profile);
        const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
        if (!saved.success) throw new Error(t('settingsApplyFailed'));
        this.notifyProviderModelsChanged();
        this.refreshProvidersTab(profile.id);
      });
      createRow(group, {
        label: t('providerBaseUrl'),
        description: t('providerChatGPTEndpointFixed'),
      });
      return;
    }
    if (profile.strategy === 'gemini') {
      const authModeRow = createRow(group, { label: t('geminiAuthModeLabel') });
      const authModeDropdown = new DropdownComponent(authModeRow.control);
      authModeDropdown.addOption('apiKey', t('geminiAuthModeApiKey'));
      authModeDropdown.addOption('oauth', t('geminiAuthModeOAuth'));
      authModeDropdown.selectEl.setAttribute('aria-label', t('geminiAuthModeLabel'));
      authModeDropdown.setValue(profile.geminiAuthMode ?? 'apiKey').onChange((value) => {
        const mode = value === 'oauth' ? 'oauth' : 'apiKey';
        if ((profile.geminiAuthMode ?? 'apiKey') === mode) return;
        googleGeminiOAuth.cancelLogin(profile.id);
        profile.geminiAuthMode = mode;
        profile.baseUrl =
          mode === 'apiKey' ? this.getProviderStrategyDefaultBaseUrl('gemini') : undefined;
        this.invalidateProviderProfileVerification(profile);
        this.debouncedProviderSave();
        this.refreshProvidersTab(profile.id);
      });
      if (profile.geminiAuthMode === 'oauth') {
        buildGeminiLoginSettings(group, profile.id, async () => {
          if (
            !this.plugin.settings.providerProfiles.includes(profile) ||
            profile.strategy !== 'gemini' ||
            profile.geminiAuthMode !== 'oauth'
          )
            return;
          this.invalidateProviderProfileVerification(profile);
          const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
          this.notifyProviderModelsChanged();
          this.refreshProvidersTab(profile.id);
        });
        createRow(group, {
          label: t('providerBaseUrl'),
          description: t('providerGeminiEndpointFixed'),
        });
        return;
      }
    }
    if (shouldShowProviderApiKey(this.getProfileApiKeyVisibilityKey(profile))) {
      const keyLabel = t('apiKey');
      let keyStateNotice: HTMLElement | null = null;
      const keyRow = createRow(group, { label: keyLabel });
      const keyInput = new TextComponent(keyRow.control);
      keyInput.inputEl.type = 'password';
      keyInput.inputEl.autocomplete = 'off';
      keyInput.inputEl.setAttribute('aria-label', keyLabel);
      keyInput
        .setPlaceholder(
          profile.strategy === 'gemini'
            ? 'AIza...'
            : profile.strategy === 'opencode'
              ? 'oc_sk_...'
              : profile.strategy === 'commandCode'
                ? 'user_...'
                : 'sk-...',
        )
        .setValue(profile.apiKey)
        .onChange((value) => {
          const nextApiKey = value.trim();
          if (profile.apiKey === nextApiKey) return;
          profile.apiKey = nextApiKey;
          if (keyStateNotice) keyStateNotice.hidden = nextApiKey.length > 0;
          this.invalidateProviderProfileVerification(profile);
          this.debouncedProviderSave();
          this.refreshProviderProfilePresentation(profile, disclosureRoot, {
            refreshModels: true,
            clearValidation: true,
          });
        });
      const showLabel = t('providerApiKeyShow');
      const hideLabel = t('providerApiKeyHide');
      const eyeButton = createIconButton(keyRow.control, {
        icon: 'eye',
        ariaLabel: showLabel,
        title: showLabel,
      });
      eyeButton.setAttribute('aria-pressed', 'false');
      eyeButton.addEventListener('click', () => {
        const isVisible = keyInput.inputEl.type === 'text';
        keyInput.inputEl.type = isVisible ? 'password' : 'text';
        eyeButton.setAttribute('aria-pressed', String(!isVisible));
        const nextLabel = isVisible ? showLabel : hideLabel;
        eyeButton.setAttribute('aria-label', nextLabel);
        eyeButton.setAttribute('title', nextLabel);
        refreshIconButtonIcon(eyeButton, isVisible ? 'eye' : 'eye-off');
      });
      keyStateNotice =
        profile.strategy === 'ollama' && !shouldRequireProviderApiKey('ollama', profile.baseUrl)
          ? null
          : this.appendProviderKeyStateNotice(group, profile);
    }
    if (providerStrategyUsesEditableBaseUrl(profile.strategy)) {
      const baseUrlRow = createRow(group, { label: t('providerBaseUrl') });
      const baseUrlInput = new TextComponent(baseUrlRow.control);
      baseUrlInput.inputEl.setAttribute('aria-label', t('providerBaseUrl'));
      baseUrlInput
        .setPlaceholder(this.getProviderStrategyDefaultBaseUrl(profile.strategy))
        .setValue(profile.baseUrl ?? '')
        .onChange((value) => {
          const nextBaseUrl = value.trim();
          if ((profile.baseUrl ?? '') === nextBaseUrl) return;
          profile.baseUrl = nextBaseUrl;
          this.invalidateProviderProfileVerification(profile);
          this.debouncedProviderSave();
          this.refreshProviderProfilePresentation(profile, disclosureRoot, {
            refreshModels: true,
            clearValidation: true,
          });
        });
    }
    if (profile.strategy === 'opencode') {
      const planRow = createRow(group, { label: t('providerOpenCodePlanName') });
      const planDropdown = new DropdownComponent(planRow.control);
      planDropdown.addOption('zen', t('providerOpenCodePlanZen'));
      planDropdown.addOption('go', t('providerOpenCodePlanGo'));
      planDropdown.selectEl.setAttribute('aria-label', t('providerOpenCodePlanName'));
      planDropdown
        .setValue(resolveOpenCodePlan(profile.baseUrl) === 'go' ? 'go' : 'zen')
        .onChange((value) => {
          if (value !== 'zen' && value !== 'go') return;
          const nextBaseUrl = value === 'go' ? OPENCODE_GO_BASE_URL : OPENCODE_DEFAULT_BASE_URL;
          if ((profile.baseUrl ?? '') === nextBaseUrl) return;
          profile.baseUrl = nextBaseUrl;
          this.invalidateProviderProfileVerification(profile);
          this.debouncedProviderSave();
          this.refreshProvidersTab(profile.id);
        });
    }
  }

  private renderProviderProfileAttention(
    containerEl: HTMLElement,
    tone: ProviderProfileTone,
    profile: ProviderProfileConfig,
  ): void {
    containerEl.empty();
    containerEl.dataset.providerTone = tone;
    const message =
      tone === 'needs-key'
        ? this.getProviderAuthRequiredText(profile)
        : tone === 'needs-url'
          ? t('providerSummaryNeedsBaseUrl')
          : tone === 'failed'
            ? t('providerSummaryValidationFailed')
            : tone === 'needs-models'
              ? t('providerSummaryNeedsModels')
              : tone === 'disabled'
                ? t('providerDisabledReason')
                : '';
    containerEl.hidden = message === '';
    if (message === '') return;
    createToneStatus(containerEl, {
      tone:
        tone === 'failed'
          ? 'danger'
          : tone === 'disabled'
            ? 'neutral'
            : tone === 'needs-key' || tone === 'needs-url' || tone === 'needs-models'
              ? 'warning'
              : 'neutral',
      text: message,
      className: 'superpower-inside-provider-attention-status',
    });
  }

  private refreshProviderProfilePresentation(
    profile: ProviderProfileConfig,
    disclosureRoot: HTMLElement | null,
    options: { refreshModels?: boolean; clearValidation?: boolean } = {},
  ): void {
    if (!disclosureRoot?.isConnected) return;
    const tone = resolveProviderProfileTone(profile);
    disclosureRoot
      .querySelector<HTMLElement>('.superpower-inside-provider-title-name')
      ?.setText(getProviderProfileDisplayName(profile));
    disclosureRoot
      .querySelector<HTMLElement>('.superpower-inside-disclosure-description')
      ?.setText(t('providerModelCountLine', { general: profile.models.length }));
    this.refreshProviderQuotas(profile.id);
    const status = disclosureRoot.querySelector<HTMLElement>(
      '.superpower-inside-provider-disclosure-status',
    );
    if (status && status.dataset.providerTone !== tone) {
      const statusTone = getProviderProfileStatusTone(tone);
      for (const candidate of ['neutral', 'success', 'warning', 'danger'] as const) {
        status.toggleClass(`is-${candidate}`, candidate === statusTone);
      }
      status.dataset.providerTone = tone;
      const statusText = status.querySelector<HTMLElement>(
        '.superpower-inside-tone-status-text',
      );
      if (statusText) statusText.setText(this.getProviderProfileStatusLabel(tone, profile));
      else status.setText(this.getProviderProfileStatusLabel(tone, profile));
    }
    const attention = disclosureRoot.querySelector<HTMLElement>(
      '.superpower-inside-provider-profile-attention',
    );
    if (attention && attention.dataset.providerTone !== tone) {
      this.renderProviderProfileAttention(attention, tone, profile);
    }
    disclosureRoot
      .querySelector<HTMLElement>(
        '.superpower-inside-provider-remove-warning .superpower-inside-settings-notice-text',
      )
      ?.setText(t('providerRemoveWarning', { provider: getProviderProfileDisplayName(profile) }));
    if (options.clearValidation) {
      disclosureRoot
        .querySelector<HTMLElement>('.superpower-inside-provider-validation-status')
        ?.setText('');
    }
    if (options.refreshModels) this.providerModelSectionRenderers.get(profile.id)?.();
    const chevron = disclosureRoot.querySelector<HTMLElement>(
      '.superpower-inside-disclosure-icon',
    );
    if (chevron) setIcon(chevron, 'chevron-right');
    this.refreshProviderStatusSection();
  }

  private invalidateProviderProfileVerification(profile: ProviderProfileConfig): void {
    resetProviderProfileVerification(profile);
    delete this.plugin.settings.providerValidation[`profile:${profile.id}`];
  }

  private getProviderStatusElement(containerEl: HTMLElement): HTMLElement {
    const existing = containerEl.querySelector<HTMLElement>(
      '.superpower-inside-provider-validation-status',
    );
    if (existing) return existing;
    const status = containerEl.createDiv({ cls: 'superpower-inside-provider-validation-status' });
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    return status;
  }

  private getProviderProfileStatusLabel(
    tone: ProviderProfileTone,
    profile: ProviderProfileConfig,
  ): string {
    if (tone === 'ready') return t('providerStatusReady');
    if (tone === 'configured') return t('providerStatusConfigured');
    if (tone === 'needs-key')
      return profile.strategy === 'openAIChatGPT' ||
        (profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth')
        ? t('providerStatusNeedsLogin')
        : t('providerStatusNeedsKey');
    if (tone === 'needs-url') return t('providerStatusNeedsBaseUrl');
    if (tone === 'needs-models') return t('providerStatusNeedsModels');
    if (tone === 'failed') return t('providerStatusValidationFailed');
    return t('providerStatusOff');
  }

  private getProviderAuthRequiredText(profile: ProviderProfileConfig): string {
    if (profile.strategy === 'openAIChatGPT') return t('providerSummaryNeedsLogin');
    if (profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth') {
      return t('providerSummaryNeedsLogin');
    }
    return t('providerSummaryNeedsKey');
  }

  private refreshProviderProfileDisclosures(containerEl: HTMLElement): void {
    const list = containerEl.closest('.superpower-inside-provider-connection-list');
    if (!list) return;
    const disclosures = Array.from(
      list.querySelectorAll<HTMLElement>('.superpower-inside-provider-disclosure'),
    );
    for (const disclosure of disclosures) {
      const key = disclosure.dataset.providerKey ?? '';
      const expanded = key === this.expandedProviderProfileId;
      disclosure.toggleClass('is-open', expanded);
      disclosure
        .querySelector<HTMLElement>('.superpower-inside-disclosure-button')
        ?.setAttribute('aria-expanded', String(expanded));
      const panel = disclosure.querySelector<HTMLElement>(
        '.superpower-inside-disclosure-panel',
      );
      panel?.toggleClass('is-collapsed', !expanded);
      if (panel) panel.inert = !expanded;
    }
  }

  private openProviderPicker(): void {
    new ProviderPickerModal(this.app, buildProviderPickerOptions(), (option) => {
      this.createProviderProfile(option.strategy, option.baseUrl, option.profileName);
    }).open();
  }

  private createProviderProfile(
    strategy: ProviderStrategyKey = 'openAIChatGPT',
    baseUrl?: string,
    profileName?: string,
  ): void {
    const id = this.createProviderProfileId();
    this.plugin.settings.providerProfiles.push({
      id,
      name: profileName?.trim() || getProviderStrategyLabels()[strategy],
      strategy,
      apiKey: '',
      baseUrl: baseUrl?.trim() || this.getProviderStrategyDefaultBaseUrl(strategy) || undefined,
      ...(strategy === 'gemini' ? { geminiAuthMode: 'apiKey' as const } : {}),
      enabled: true,
      models: [],
      ...(strategy === 'openAICompatible' ? { useRequestUrl: true } : {}),
    });
    this.expandedProviderProfileId = id;
    this.debouncedProviderSave();
    this.refreshProvidersTab(id);
  }

  private refreshProvidersTab(focusProfileId?: string): void {
    const panel = this.tabPanels.get('providers');
    if (!panel?.isConnected) return;
    this.preserveSettingsFocus(panel, () => this.buildProvidersTab(panel));
    if (!focusProfileId) return;
    const disclosure = Array.from(
      panel.querySelectorAll<HTMLElement>('.superpower-inside-provider-disclosure'),
    ).find((candidate) => candidate.dataset.providerKey === focusProfileId);
    const profile = this.plugin.settings.providerProfiles.find(
      (item) => item.id === focusProfileId,
    );
    const tone = profile ? resolveProviderProfileTone(profile) : null;
    const targetLabel =
      tone === 'needs-key'
        ? profile?.strategy === 'openAIChatGPT'
          ? t('chatGPTOAuthSignIn')
          : profile?.strategy === 'gemini' && profile.geminiAuthMode === 'oauth'
            ? t('geminiOAuthSignIn')
            : t('apiKey')
        : tone === 'needs-url'
          ? t('providerBaseUrl')
          : null;
    const focusTarget = targetLabel
      ? Array.from(disclosure?.querySelectorAll<HTMLElement>('[aria-label]') ?? []).find(
          (el) => el.getAttribute('aria-label') === targetLabel,
        )
      : disclosure?.querySelector<HTMLElement>('.superpower-inside-disclosure-button');
    window.setTimeout(() => {
      if (focusTarget?.isConnected) focusTarget.focus();
    }, 0);
  }

  private async removeProviderProfile(
    profile: ProviderProfileConfig,
    button: HTMLButtonElement,
  ): Promise<void> {
    const profileName = getProviderProfileDisplayName(profile);
    await runActionWithFeedback({
      button,
      action: async () => {
        if (
          !(await confirmWithModal(this.app, t('providerRemoveConfirm', { provider: profileName })))
        ) {
          return { status: 'noop', detail: t('actionCancelledNotice') };
        }
        const previousProfiles = this.plugin.settings.providerProfiles;
        const previousExpandedProfileId = this.expandedProviderProfileId;
        this.plugin.settings.providerProfiles = this.plugin.settings.providerProfiles.filter(
          (item) => item.id !== profile.id,
        );
        if (this.expandedProviderProfileId === profile.id) {
          this.expandedProviderProfileId = null;
        }
        try {
          const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
        } catch (err) {
          this.plugin.settings.providerProfiles = previousProfiles;
          this.expandedProviderProfileId = previousExpandedProfileId;
          throw err;
        }
        chatGPTOAuth.disconnect(profile.id);
        googleGeminiOAuth.disconnect(profile.id);
        this.notifyProviderModelsChanged();
        return { status: 'success', detail: t('providerRemoved', { provider: profileName }) };
      },
    });
    this.refreshProvidersTab();
  }

  private buildProviderStrategySelector(
    containerEl: HTMLElement,
    profile: ProviderProfileConfig,
  ): void {
    const strategyRow = createRow(containerEl, { label: t('providerStrategyLabel') });
    const dropdown = new DropdownComponent(strategyRow.control);
    for (const strategy of getChatProviderStrategies()) {
      dropdown.addOption(strategy, getProviderStrategyLabels()[strategy]);
    }
    dropdown.selectEl.setAttribute('aria-label', t('providerStrategyLabel'));
    dropdown.setValue(profile.strategy).onChange((value) => {
      const strategy = value as ProviderStrategyKey;
      if (profile.strategy === strategy) return;
      chatGPTOAuth.cancelLogin(profile.id);
      googleGeminiOAuth.cancelLogin(profile.id);
      const nextDefault = this.getProviderStrategyDefaultBaseUrl(strategy);
      if (providerStrategyUsesEditableBaseUrl(strategy) || strategy === 'opencode') {
        profile.baseUrl = nextDefault || undefined;
      } else {
        profile.baseUrl = undefined;
      }
      if (isDefaultProviderName(profile.strategy, profile.name))
        profile.name = getProviderStrategyLabels()[strategy];
      if (strategy === 'gemini') {
        profile.geminiAuthMode = profile.geminiAuthMode ?? 'apiKey';
      } else {
        delete profile.geminiAuthMode;
      }
      profile.strategy = strategy;
      this.invalidateProviderProfileVerification(profile);
      this.debouncedProviderSave();
      this.refreshProvidersTab(profile.id);
    });
  }

  private buildProviderProfileModelSection(
    containerEl: HTMLElement,
    profile: ProviderProfileConfig,
    statusEl: HTMLElement,
  ): void {
    const section = containerEl.createDiv({
      cls: 'superpower-inside-provider-model-group superpower-inside-provider-profile-model-section',
    });
    const render = (): void => {
      this.populateProviderProfileModelSection(section, profile, statusEl);
    };
    this.providerModelSectionRenderers.set(profile.id, render);
    render();
  }

  private populateProviderProfileModelSection(
    section: HTMLElement,
    profile: ProviderProfileConfig,
    statusEl: HTMLElement,
  ): void {
    section.empty();
    const header = section.createDiv({
      cls: 'superpower-inside-provider-model-group-header',
    });
    header.createDiv({
      cls: 'superpower-inside-provider-group-title',
      text: t('providerGeneralModels'),
    });
    const toolbar = header.createDiv({ cls: 'superpower-inside-provider-model-actions' });
    const fetchButton = createButton(toolbar, {
      label: t('fetchModels'),
      icon: 'download',
      variant: 'secondary',
      className: 'superpower-inside-provider-model-fetch-btn',
      ariaLabel: t('fetchModels'),
    });
    fetchButton.title = t('fetchModels');
    fetchButton.addEventListener('click', () => {
      void runActionWithFeedback({
        button: fetchButton,
        action: async () => {
          const setupWarning = this.getProviderConnectionSetupWarning(profile);
          if (setupWarning) {
            statusEl.setText(setupWarning);
            return { status: 'error', detail: setupWarning, notice: setupWarning };
          }
          const { fetchProviderModelsForStrategy } = await import('./llm/validation');
          const result = await fetchProviderModelsForStrategy(profile.strategy, {
            ...profile,
            models: profile.models.map((model) => model.id),
          });
          if (!result.valid) {
            const detail = String(result.error);
            statusEl.setText(detail);
            return { status: 'error', detail, notice: detail };
          }
          const candidates =
            result.modelDetails && result.modelDetails.length > 0
              ? result.modelDetails
              : result.models.map((id) => ({ id }));
          this.openProviderModelImportModal(profile, candidates, statusEl);
          return {
            status: 'success',
            detail: t('providerImportFound', { count: candidates.length }),
            notice: false,
          };
        },
      });
    });
    const manual = this.createSettingsDisclosure(
      section,
      'manual-general',
      t('settingsAddModelManually'),
      undefined,
      { idPrefix: 'superpower-inside-model-' + profile.id },
    );
    const addRow = createRow(manual.content, { label: t('providerChatModelId') });
    const modelInput = new TextComponent(addRow.control);
    modelInput.inputEl.setAttribute('aria-label', t('providerChatModelId'));
    modelInput.setPlaceholder('gpt-4o-mini');
    const addButton = createIconButton(addRow.control, {
      icon: 'plus',
      ariaLabel: t('providerAddGeneralModel'),
      title: t('providerAddGeneralModel'),
    });
    const updateAddButtonState = (): void => {
      addButton.disabled = !modelInput.inputEl.value.trim();
    };
    const addModel = (): void => {
      const id = modelInput.inputEl.value.trim();
      if (!id) return;
      profile.models = upsertProviderProfileModel(profile.models, createProviderModel(id));
      modelInput.setValue('');
      updateAddButtonState();
      this.debouncedProviderSave();
      this.refreshProvidersTab(profile.id);
    };
    addButton.addEventListener('click', addModel);
    modelInput.inputEl.addEventListener('input', updateAddButtonState);
    modelInput.inputEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !modelInput.inputEl.value.trim()) return;
      event.preventDefault();
      addModel();
    });
    updateAddButtonState();
    const list = section.createDiv({
      cls: 'superpower-inside-provider-model-list',
    });
    const models = profile.models.filter((model) => model.kind === 'general');
    if (models.length === 0) {
      list.createDiv({
        cls: 'superpower-inside-settings-empty',
        text: t('providerNoModelsAdded'),
      });
      return;
    }
    for (const model of models) {
      const row = createRow(list, { label: model.id });
      row.root.addClass('superpower-inside-provider-model-row');
      row.labelEl?.addClass('superpower-inside-provider-model-name');
      if (showsProviderModelApiFormat(profile.strategy)) {
        const format = resolveAutomaticProviderApiFormat(profile.strategy, profile.baseUrl, model);
        if (format) {
          row.control.createSpan({
            cls: 'superpower-inside-provider-model-format',
            text: getProviderApiFormatLabel(format),
          });
        }
      }
      const chatStatus = model.verification.chatStatus;
      const capability = createToneStatus(row.control, {
        tone:
          chatStatus === 'success' ? 'success' : chatStatus === 'failed' ? 'danger' : 'neutral',
        text: this.getCapabilityLabel(chatStatus),
        className: 'superpower-inside-provider-model-capability',
      });
      capability.root.dataset.modelStatus = chatStatus ?? 'unknown';
      if (model.verification.lastError) {
        row.main.createDiv({
          cls: 'superpower-inside-row-description superpower-inside-provider-model-error',
          text: model.verification.lastError,
        });
      }
      const actions = row.control.createSpan({ cls: 'superpower-inside-row-actions' });
      const verifyButton = createIconButton(actions, {
        icon: 'sparkles',
        ariaLabel: t('providerTestChatModel'),
        title: t('providerTestChatModel'),
      });
      verifyButton.addEventListener('click', () => {
        void this.verifyProviderProfileModel(profile, model.id, verifyButton, statusEl);
      });
      const removeButton = createIconButton(actions, {
        icon: 'x',
        ariaLabel: t('settingsRemoveNamed', { name: model.id }),
        title: t('providerRemoveModel'),
      });
      removeButton.addEventListener('click', () => {
        void this.removeProviderProfileModel(profile, model.id, removeButton);
      });
    }
  }

  private async removeProviderProfileModel(
    profile: ProviderProfileConfig,
    modelId: string,
    button: HTMLButtonElement,
  ): Promise<void> {
    await runActionWithFeedback({
      button,
      restoreText: false,
      action: async () => {
        if (
          !(await confirmWithModal(this.app, t('providerRemoveModelConfirm', { model: modelId })))
        ) {
          return { status: 'noop', detail: t('actionCancelledNotice') };
        }
        const previousModels = profile.models;
        profile.models = profile.models.filter((model) => model.id !== modelId);
        try {
          const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
        } catch (err) {
          profile.models = previousModels;
          throw err;
        }
        this.notifyProviderModelsChanged();
        return { status: 'success', detail: t('providerModelRemoved', { model: modelId }) };
      },
    });
    this.refreshProvidersTab(profile.id);
  }

  private openProviderModelImportModal(
    profile: ProviderProfileConfig,
    candidates: readonly ProviderModelImportCandidate[],
    statusEl: HTMLElement,
  ): void {
    const modal = new ProviderModelImportModal(this.app, {
      providerName: getProviderProfileDisplayName(profile),
      candidates,
      existingIds: new Set(profile.models.map((model) => model.id)),
      onSubmit: async (modelIds) => {
        const previousModels = profile.models;
        for (const modelId of modelIds) {
          profile.models = upsertProviderProfileModel(profile.models, {
            ...createProviderModel(modelId),
            ...candidates.find((candidate) => candidate.id === modelId),
          });
        }
        try {
          const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
          new Notice(t('providerImportAdded', { v0: modelIds.length }));
          this.notifyProviderModelsChanged();
          this.refreshProvidersTab(profile.id);
          return true;
        } catch (err) {
          profile.models = previousModels;
          const message = err instanceof Error ? err.message : String(err);
          statusEl.setText(t('autoSaveFailedNotice', { message }));
          new Notice(t('autoSaveFailedNotice', { message }), 7000);
          return false;
        }
      },
    });
    modal.open();
  }

  private async verifyProviderProfileModel(
    profile: ProviderProfileConfig,
    modelId: string,
    button: HTMLButtonElement,
    statusEl: HTMLElement,
  ): Promise<void> {
    const previousModels = profile.models;
    const persistVerification = async (): Promise<void> => {
      try {
        const saved = await this.plugin.saveSettings({ reinitSearch: true, reinitMcp: false });
        if (!saved.success) throw new Error(t('settingsApplyFailed'));
      } catch (err) {
        profile.models = previousModels;
        throw err;
      }
    };
    await runActionWithFeedback({
      button,
      loadingText: t('testing'),
      action: async () => {
        const setupWarning = this.getProviderConnectionSetupWarning(profile);
        if (setupWarning) {
          statusEl.setText(setupWarning);
          return { status: 'error', detail: setupWarning, notice: setupWarning };
        }
        const profileState = resolveProviderProfileState(profile);
        if (!profileState.chatSupported) {
          const detail = t('providerSummaryNeedsModels');
          statusEl.setText(detail);
          return { status: 'error', detail, notice: detail };
        }
        const validationConfig = {
          ...profile,
          apiFormat: resolveAutomaticProviderApiFormat(
            profile.strategy,
            profile.baseUrl,
            profile.models.find((model) => model.id === modelId),
          ),
          models: profile.models.map((model) => model.id),
        };
        const { testProviderGenerationForStrategy } = await import('./llm/validation');
        const result = await testProviderGenerationForStrategy(
          profile.strategy,
          validationConfig,
          modelId,
        );
        const previousModel = profile.models.find((model) => model.id === modelId);
        profile.models = upsertProviderProfileModel(
          profile.models,
          createProviderModel(
            modelId,
            resolveProviderModelVerification(
              previousModel?.verification ?? { chatStatus: 'unknown' },
              result,
              Date.now(),
            ),
          ),
        );
        await persistVerification();
        this.notifyProviderModelsChanged();
        const detail = result.valid
          ? t('settingsAuto264', { v0: String(modelId) })
          : t('settingsAuto265', { v0: String(result.error) });
        statusEl.setText(detail);
        return result.valid
          ? { status: 'success' as const, detail }
          : { status: 'error' as const, detail: String(result.error), notice: detail };
      },
    });
    this.refreshProvidersTab(profile.id);
  }

  private getProviderConnectionSetupWarning(profile: ProviderProfileConfig): string | null {
    const tone = resolveProviderProfileTone(profile);
    if (tone === 'disabled') {
      return t('searchIndexerEnableProvider', {
        provider: getProviderProfileDisplayName(profile),
      });
    }
    if (tone === 'needs-key') return this.getProviderAuthRequiredText(profile);
    if (tone === 'needs-url') return t('providerSummaryNeedsBaseUrl');
    return null;
  }

  private getProfileApiKeyVisibilityKey(
    profile: ProviderProfileConfig,
  ):
    | 'openai'
    | 'claude'
    | 'ollama'
    | 'ollamaCloud'
    | 'openRouter'
    | 'opencode'
    | 'commandCode'
    | 'gemini'
    | 'customOpenAI' {
    if (profile.strategy === 'openAICompatible' || profile.strategy === 'openAIChatGPT')
      return 'customOpenAI';
    if (profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth') return 'customOpenAI';
    return profile.strategy;
  }

  private getProviderStrategyDefaultBaseUrl(strategy: ProviderStrategyKey): string {
    switch (strategy) {
      case 'openai':
        return 'https://api.openai.com';
      case 'claude':
        return 'https://api.anthropic.com';
      case 'ollama':
        return 'http://localhost:11434';
      case 'ollamaCloud':
        return 'https://ollama.com';
      case 'opencode':
        return OPENCODE_DEFAULT_BASE_URL;
      case 'gemini':
        return 'https://generativelanguage.googleapis.com/v1beta';
      case 'openRouter':
        return 'https://openrouter.ai/api';
      case 'commandCode':
        return COMMAND_CODE_DEFAULT_BASE_URL;
      case 'openAICompatible':
        return 'http://localhost:1234/v1';
      case 'openAIChatGPT':
        return '';
      default:
        return '';
    }
  }

  private createProviderProfileId(): string {
    const existing = new Set(this.plugin.settings.providerProfiles.map((profile) => profile.id));
    let index = this.plugin.settings.providerProfiles.length + 1;
    let id = `profile-${index}`;
    while (existing.has(id)) {
      index += 1;
      id = `profile-${index}`;
    }
    return id;
  }

  private getCapabilityLabel(status: ModelCapabilityStatus | undefined): string {
    if (status === 'success') return t('providerModelChatVerified');
    if (status === 'failed') return t('providerModelChatFailed');
    return t('providerModelChatUnknown');
  }
  private renderMCPStatus(containerEl: HTMLElement): void {
    this.mcpStatusRefresh?.detach();
    this.mcpStatusRefresh = null;
    const active = containerEl.ownerDocument.activeElement;
    const shouldRestoreFocus =
      active !== null &&
      containerEl.contains(active) &&
      active.getAttribute('aria-label') === t('mcpReconnect');
    containerEl.empty();
    const plugin = this.plugin as unknown as {
      mcpRegistry: import('./mcp/registry').MCPRegistry | null;
      mcpConnectionState?: MCPConnectionState;
      mcpLastErrors?: string[];
      reconnectMCP?(): Promise<string[]>;
    };
    const registry = plugin.mcpRegistry;
    const servers = this.plugin.settings.mcpServers;
    const totalCount = servers.length;
    const connectedCount = registry?.getConnectedCount() ?? 0;
    const state = plugin.mcpConnectionState ?? 'idle';
    const overallTone =
      state === 'error'
        ? 'danger'
        : state === 'connecting' || state === 'partial-error'
          ? 'warning'
          : totalCount > 0 && connectedCount === totalCount
            ? 'success'
            : 'neutral';
    const overallLabel =
      totalCount === 0
        ? t('mcpNoActiveServers')
        : state === 'connecting'
          ? t('mcpStatusConnecting')
          : state === 'error'
            ? t('mcpConnectionFailed')
            : state === 'partial-error'
              ? t('mcpPartialError')
              : connectedCount === totalCount
                ? t('mcpStatusConnected')
                : t('mcpStatusDisconnected');
    const band = this.createSettingsStatusBand(containerEl, {
      tone: overallTone,
      headline: overallLabel,
      meta: totalCount > 0
        ? `${formatNumber(connectedCount)}/${formatNumber(totalCount)}`
        : '',
    });
    const refreshBtn = createButton(band.actions, {
      label: t('mcpReconnect'),
      icon: 'refresh-cw',
      variant:
        overallTone === 'danger' || state === 'partial-error' ? 'primary' : 'secondary',
      ariaLabel: t('mcpReconnect'),
    });
    refreshBtn.title = t('mcpReconnect');
    const disabled = totalCount === 0 || state === 'connecting';
    refreshBtn.disabled = disabled;
    const disabledReason =
      totalCount === 0
        ? t('mcpReconnectNoServers')
        : state === 'connecting'
          ? t('mcpStatusConnecting')
          : '';
    band.reasonEl.setText(disabledReason);
    band.reasonEl.hidden = !disabledReason;
    this.mcpStatusRefresh = new RefreshAction({
      action: async (_signal) => {
        if (plugin.reconnectMCP) {
          const errors = await plugin.reconnectMCP();
          containerEl.empty();
          this.renderMCPStatus(containerEl);
          this.mcpServerListRenderer?.();
          if (errors.length > 0) {
            const errorDetails = errors.map((err) => `• ${err}`).join('\n');
            new Notice(t('settingsAuto227', { v0: String(errorDetails) }), 10000);
            return {
              status: 'partial',
              detail: t('settingsAuto270', { v0: errors.length }),
            };
          }
          return { status: 'success' };
        }
        return { status: 'error', detail: t('settingsAuto271') };
      },
      loadingText: t('settingsAuto272'),
      spinnerClass: 'spinning',
      successNotice: t('settingsAuto273'),
      errorNotice: false,
      refreshBus: this.plugin.refreshBus,
      refreshDomains: ['mcp'],
    });
    this.mcpStatusRefresh.attach(refreshBtn);
    if (shouldRestoreFocus && !refreshBtn.disabled) {
      refreshBtn.focus({ preventScroll: true });
    }
  }
  private unregisterMcpStatusEvent(): void {
    if (!this.mcpStatusEventRef) return;
    this.app.workspace.offref(this.mcpStatusEventRef);
    this.mcpStatusEventRef = null;
  }
}
export function buildProviderPickerOptions(): ProviderPickerOption[] {
  const icons: Partial<Record<ProviderStrategyKey, string>> = {
    openAIChatGPT: 'sparkles',
    opencode: 'terminal',
    commandCode: 'zap',
    gemini: 'sparkle',
    claude: 'brain',
    ollama: 'hard-drive',
    openRouter: 'route',
    openai: 'key-round',
    openAICompatible: 'plug',
  };
  return getChatProviderStrategies().flatMap((strategy) => {
    const shared = {
      strategy,
      icon: icons[strategy] ?? 'plug',
      recommended: strategy === 'openAIChatGPT',
    };
    if (strategy !== 'opencode') {
      return [
        {
          ...shared,
          label: getProviderStrategyLabels()[strategy],
          description: getProviderStrategyDescription(strategy),
        },
      ];
    }
    // Go/Go Plus 구독은 Console 크레딧과 다른 base URL을 사용합니다.
    return [
      {
        ...shared,
        label: getProviderStrategyLabels()[strategy],
        description: getProviderStrategyDescription(strategy),
      },
      {
        ...shared,
        label: t('providerStrategyOpenCodeGoLabel'),
        description: t('providerStrategyOpenCodeGoDesc'),
        baseUrl: OPENCODE_GO_BASE_URL,
        profileName: t('providerStrategyOpenCodeGoLabel'),
      },
    ];
  });
}

export interface ChatModelOption {
  value: string;
  label: string;
}

export function buildChatModelOptions(
  settings: SuperpowerInsideSettings,
  options: {
    currentModel: string;
    includeEmpty?: boolean;
    emptyLabel?: string;
  },
): ChatModelOption[] {
  const result: ChatModelOption[] = [];
  if (options.includeEmpty) {
    result.push({ value: '', label: options.emptyLabel ?? t('settingsAuto008') });
  }
  result.push(...resolveChatModelPlan(settings).options);
  const current = options.currentModel.trim();
  if (current && !result.some((option) => option.value === current)) {
    result.push({ value: current, label: t('settingsAuto274', { v0: String(current) }) });
  }
  return result;
}

export function resolveChatModelPlan(
  settings: SuperpowerInsideSettings,
  configuredDefault = settings.chat.defaultModel,
): RustChatModelStatePlan {
  return (
    planChatModelStateRust(toRustChatProviderStates(settings), configuredDefault.trim()) ?? {
      options: [],
      selectedModel: '',
      enabledProviderCount: 0,
      availableModelCount: 0,
    }
  );
}

function toRustChatProviderStates(settings: SuperpowerInsideSettings): RustProviderStateInput[] {
  if (settings.providerProfiles.length > 0) {
    return settings.providerProfiles.map(toRustProviderProfileState);
  }
  const providers = [
    {
      strategy: 'openai',
      prefix: 'openai',
      label: PROVIDER_LABELS.openai,
      config: settings.openai,
    },
    {
      strategy: 'claude',
      prefix: 'claude',
      label: PROVIDER_LABELS.claude,
      config: settings.claude,
    },
    {
      strategy: 'ollama',
      prefix: 'ollama',
      label: PROVIDER_LABELS.ollama,
      config: settings.ollama,
    },
    {
      strategy: 'ollamaCloud',
      prefix: 'ollamaCloud',
      label: PROVIDER_LABELS.ollamaCloud,
      config: settings.ollamaCloud,
    },
    {
      strategy: 'openRouter',
      prefix: 'openRouter',
      label: PROVIDER_LABELS.openRouter,
      config: settings.openRouter,
    },
  ] as const;
  return [
    ...providers.map(({ strategy, prefix, label, config }) => ({
      strategy,
      enabled: config.enabled,
      apiKeyConfigured: config.apiKey.trim().length > 0,
      baseUrlConfigured: (config.baseUrl?.trim().length ?? 0) > 0,
      models: config.models
        .filter((model) => model.trim().length > 0)
        .map((model) => ({
          value: `${prefix}:${model}`,
          label: `${label} / ${model}`,
          kind: 'general' as const,
          verificationStatus: 'unknown' as const,
        })),
    })),
    ...settings.customOpenAIProviders.map((provider) => ({
      strategy: 'openAICompatible',
      enabled: provider.enabled,
      apiKeyConfigured: provider.apiKey.trim().length > 0,
      baseUrlConfigured: (provider.baseUrl?.trim().length ?? 0) > 0,
      models: provider.models
        .filter((model) => model.trim().length > 0)
        .map((model) => ({
          value: `customOpenAI:${provider.id}:${model}`,
          label: `${getCustomOpenAIProviderDisplayName(provider)} / ${model}`,
          kind: 'general' as const,
          verificationStatus: 'unknown' as const,
        })),
    })),
  ];
}
