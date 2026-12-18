import type { PluginUpdateChecker } from './plugin-update';
import type { ChatRetrievalReadiness } from './chat/chat-readiness';
import { chatGPTOAuth } from './llm/chatgpt-oauth';
import { buildRetiredArtifactSettings } from './storage/retired-artifacts-settings';
import type { RetiredArtifactService } from './storage/retired-artifacts';
import { buildChatGPTLoginSettings } from './llm/chatgpt-login-ui';
import { buildGeminiLoginSettings } from './llm/gemini-login-ui';
import { googleGeminiOAuth } from './llm/google-gemini-oauth';
import { DEFAULT_SEARCH_QUALITY } from './rag/search-defaults';
import { DEBUG_TRACE_BUILD_ENABLED } from './debug/build-flags';
import { providerKeyState, type ProviderSecretConfig } from './secrets/provider-secrets';
import { renderProviderQuota } from './llm/provider-quota-display';
import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Platform,
  Setting,
  TFile,
  TFolder,
  setIcon,
  type EventRef,
  type Events,
} from 'obsidian';
import { McpServerDraftModal } from './settings-mcp-modal';
import { ExcludePathPopoverController } from './settings-exclude-popover';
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
import type { RagStatusSummary } from './rag/status-summary';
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
} from './rag/rust-core';
import {
  getChatFolderExcludeDescription,
  shouldRequireProviderApiKey,
  shouldShowProviderApiKey,
  type ProviderValidationSnapshot,
} from './rag/settings-display';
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
} from './utils/rag-exclude-validation';
import {
  countFilesByExtensions,
  getExcludePathMetadata,
  getFrontmatterExcludedFiles,
  getEffectiveExcludePaths,
  getRagFileTypeSummary,
  type ExcludePathMetadata,
} from './utils/vault';
import { TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID } from './utils/document-exclusion';
import {
  getDocumentExclusionHotkeyLabel,
  openDocumentExclusionHotkeys,
} from './utils/document-exclusion-hotkeys';
import { isLocalizedValue, setLanguage, type Language, t, formatNumber } from './i18n';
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
  | ProviderKey
  | 'openAICompatible'
  | 'openAIChatGPT'
  | 'opencode'
  | 'commandCode'
  | 'gemini';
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
  | 'ready'
  | 'configured'
  | 'needs-key'
  | 'needs-url'
  | 'needs-models'
  | 'failed'
  | 'disabled';

export function resolveProviderProfileTone(profile: ProviderProfileConfig): ProviderProfileTone {
  return resolveProviderProfileState(profile).tone;
}

export interface ProviderProfileState {
  tone: ProviderProfileTone;
  chatSupported: boolean;
  chatUsable: boolean;
  chatModelValues: string[];
}

export function resolveProviderProfileState(
  profile: ProviderProfileConfig,
): ProviderProfileState {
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
export interface RAGConfig {
  excludePaths: string[];
  excludeExts: string[];
  excludeChatFolder: boolean;
  minScore: number;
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
  rag: RAGConfig;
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
    minScore: DEFAULT_SEARCH_QUALITY.minScore,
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
export function normalizeRagConfig(value: unknown): RAGConfig {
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
    minScore:
      typeof source.minScore === 'number' && Number.isFinite(source.minScore)
        ? source.minScore
        : defaults.minScore,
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
    strategy === 'gemini'
      ? source.geminiAuthMode === 'oauth'
        ? 'oauth'
        : 'apiKey'
      : undefined;
  const normalizedName =
    source.strategy === 'ollamaCloud' && (!rawName || rawName === 'Ollama (Cloud)')
      ? 'Ollama'
      : rawName && !isLocalizedValue('providerNewName', rawName)
        ? rawName
        : '';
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

function migrateModelRef(
  profiles: readonly ProviderProfileConfig[],
  value: string,
): string {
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
  getLexicalIndexService?(): import('./rag/lexical-index-service').LexicalIndexService | null;
  readonly retiredArtifacts?: RetiredArtifactService;
  app: App;
  manifest?: { id?: string; version?: string };
  settings: SuperpowerInsideSettings;
  getRagRuntimeState(): {
    ragStatus: RagStatusSummary | null;
    hasIndexer: boolean;
    lastInitError: string | null;
    lastInitSkippedReason: string | null;
    initRunning?: boolean;
  };
  saveSettings(options?: { reinitRag?: boolean; reinitMcp?: boolean }): Promise<{
    success: boolean;
    mcpErrors?: string[];
  }>;
  saveSettingsLight(): Promise<void>;
  reconnectMCP(): Promise<string[]>;
  resetPluginData(): Promise<void>;
  initRAG(): Promise<void>;
  ensureRagRuntimeInitialized(): Promise<boolean>;
  prepareRagForChat(): Promise<boolean>;
  isRagIndexing(): boolean;
  getRetrievalReadiness(): ChatRetrievalReadiness;
  getRagIndexingProgressSummary?(): import('./rag/indexing-progress').RagIndexingProgressSummary | null;
  getSearchStatusSnapshot?(): import('./rag/search-status').SearchStatusSnapshot;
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
    { id: 'rag', label: t('tabRag') },
    { id: 'chat', label: t('tabChat') },
    { id: 'mcp', label: t('tabMcp') },
  ];
}
interface SettingsSaveOptions {
  reinitRag: boolean;
  reinitMcp: boolean;
}

function createLightSaveOptions(): SettingsSaveOptions {
  return { reinitRag: false, reinitMcp: false };
}

function normalizeSaveOptions(options: Partial<SettingsSaveOptions>): SettingsSaveOptions {
  return {
    reinitRag: options.reinitRag ?? false,
    reinitMcp: options.reinitMcp ?? false,
  };
}

function mergeSaveOptions(
  current: SettingsSaveOptions,
  next: SettingsSaveOptions,
): SettingsSaveOptions {
  return {
    reinitRag: current.reinitRag || next.reinitRag,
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

class ProviderModelImportModal extends Modal {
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
  private tabButtons: Map<SettingsTabId, HTMLButtonElement> = new Map();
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
  private chatStatusBody: HTMLElement | null = null;
  private chatModelDropdownEl: HTMLSelectElement | null = null;
  private readonly openDisclosures = new Set<string>();
  private pendingModelRefresh = false;
  private pendingSaveOptions: SettingsSaveOptions = createLightSaveOptions();
  private defaultModelDropdownEl: HTMLSelectElement | null = null;
  private generalStatusBody: HTMLElement | null = null;
  private generalStatusSignature: string | null = null;
  // RefreshAction 인스턴스 (생명주기 == 탭 활성화 기간)
  private mcpStatusRefresh: RefreshAction | null = null;
  private excludeCountRenderer: (() => void) | null = null;
  private excludePathPopover: ExcludePathPopoverController | null = null;
  private frontmatterExclusionRenderer: (() => void) | null = null;
  private fileScopeRenderer: (() => void) | null = null;
  // RAG 상태 패널의 DOM 참조 (부분 업데이트용)
  private ragStatusBody: HTMLElement | null = null;
  private ragStatusTimestamp: HTMLElement | null = null;
  private reindexAllButton: HTMLButtonElement | null = null;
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
  private debouncedRagSave(): void {
    this.debouncedSave({ reinitRag: true });
    this.fileScopeRenderer?.();
    this.excludeCountRenderer?.();
  }
  private debouncedProviderSave(reinitRag = true): void {
    this.pendingModelRefresh = true;
    this.debouncedSave({ reinitRag });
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
    this.resetRagDomReferences();
    this.flushSave();
    super.hide();
  }
  private resetRagDomReferences(): void {
    this.excludePathPopover?.destroy();
    this.excludePathPopover = null;
    this.generalStatusBody = null;
    this.generalStatusSignature = null;
    this.chatStatusBody = null;
    this.chatModelDropdownEl = null;
    this.defaultModelDropdownEl = null;
    this.ragStatusBody = null;
    this.ragStatusTimestamp = null;
    this.reindexAllButton = null;
    this.providerStatusBody = null;
    this.providerQuotaElements.clear();
    this.updateNoticeEl = null;
  }
  display(): void {
    this.renderSettingsView();
  }

  private renderSettingsView(): void {
    const { containerEl } = this;
    containerEl.setAttribute('lang', this.plugin.settings.language);
    this.unregisterRefreshBusSubscriptions();
    this.resetRagDomReferences();
    this.tabButtons.clear();
    this.tabPanels.clear();
    this.builtTabPanelIds.clear();
    containerEl.empty();
    this.frontmatterExclusionRenderer = null;
    // RefreshBus 구독: 이벤트 수신 시 부분 업데이트
    const bus = this.plugin.refreshBus;
    if (bus) {
      this.registerQuotaRefreshEvents();
      this.refreshBusUnsubscribers.push(
        bus.on('rag', (result) => {
          this.refreshGeneralStatusSection();
          if (this.plugin.isRagIndexing() || this.plugin.getSearchStatusSnapshot?.()?.indexing?.work) {
            this.updateRagIndexingProgress();
            return;
          }
          this.updateRagStats(result.detail);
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
    const tabBar = containerEl.createDiv({ cls: 'superpower-inside-settings-tabs' });
    tabBar.setAttribute('role', 'tablist');
    tabBar.setAttribute('aria-label', t('settingsTitle'));
    const tabs = buildSettingsTabs();
    tabs.forEach((tab, index) => {
      const tabId = `superpower-inside-settings-tab-${tab.id}`;
      const panelId = `superpower-inside-settings-panel-${tab.id}`;
      const button = tabBar.createEl('button', {
        text: tab.label,
        cls: 'superpower-inside-settings-tab',
        attr: {
          id: tabId,
          type: 'button',
          role: 'tab',
          'aria-controls': panelId,
          'aria-selected': 'false',
          tabindex: '-1',
        },
      });
      this.tabButtons.set(tab.id, button);
      button.addEventListener('click', () => this.switchTab(tab.id));
      button.addEventListener('keydown', (event) => {
        let nextIndex: number | null = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = tabs.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTab = tabs[nextIndex];
        this.switchTab(nextTab.id);
        this.tabButtons.get(nextTab.id)?.focus();
      });
    });
    // 탭 콘텐츠 패널
    const tabContentContainer = containerEl.createDiv({
      cls: 'superpower-inside-settings-tab-panels',
    });
    tabs.forEach((tab) => {
      const panel = tabContentContainer.createDiv({
        cls: 'superpower-inside-settings-tab-content',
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
        this.buildRAGTab(panel);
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
    // 버튼 클래스 토글
    this.tabButtons.forEach((button, id) => {
      if (id === tabId) {
        button.classList.add('is-active');
        button.setAttribute('aria-selected', 'true');
        button.tabIndex = 0;
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else {
        button.classList.remove('is-active');
        button.setAttribute('aria-selected', 'false');
        button.tabIndex = -1;
      }
    });
    // 패널 클래스 토글
    this.tabPanels.forEach((panel, id) => {
      if (id === tabId) {
        panel.classList.add('is-active');
        panel.hidden = false;
      } else {
        panel.classList.remove('is-active');
        panel.hidden = true;
      }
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
    for (const dropdown of [this.defaultModelDropdownEl, this.chatModelDropdownEl]) {
      if (!dropdown?.isConnected) continue;
      const modelPlan = resolveChatModelPlan(this.plugin.settings);
      const allModels = modelPlan.options;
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
  }
  private createSettingsSection(
    containerEl: HTMLElement,
    titleText: string,
    options: {
      description?: string;
      className?: string;
      variantClass?: string;
    } = {},
  ): { section: HTMLElement; body: HTMLElement } {
    const variantClass = options.variantClass;
    const section = containerEl.createDiv({
      cls: ['superpower-inside-settings-section', variantClass, options.className]
        .filter((value): value is string => Boolean(value))
        .join(' '),
    });
    const header = section.createDiv({
      cls: [
        'superpower-inside-settings-section-header',
        variantClass ? `${variantClass}-header` : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    const heading = new Setting(header).setName(titleText).setHeading();
    heading.infoEl.addClass('superpower-inside-settings-section-copy');
    heading.nameEl.addClass('superpower-inside-settings-section-title');
    heading.nameEl.setAttribute('role', 'heading');
    heading.nameEl.setAttribute('aria-level', '3');
    heading.descEl.addClass('superpower-inside-settings-section-description');
    if (options.description) heading.setDesc(options.description);
    if (variantClass) {
      heading.infoEl.addClass(`${variantClass}-copy`);
      heading.nameEl.addClass(`${variantClass}-title`);
      heading.descEl.addClass(`${variantClass}-description`);
    }
    const body = section.createDiv({
      cls: ['superpower-inside-settings-section-body', variantClass ? `${variantClass}-body` : '']
        .filter(Boolean)
        .join(' '),
    });
    return { section, body };
  }
  private createSettingsStatusRow(
    containerEl: HTMLElement,
    options: {
      label: string;
      value: string;
      statusLabel: string;
      detail: string;
      tone: 'neutral' | 'success' | 'warning' | 'danger';
      onActivate?: () => void;
    },
  ): HTMLElement {
    const className = `superpower-inside-settings-row superpower-inside-settings-status-row is-${options.tone}`;
    const row = options.onActivate
      ? containerEl.createEl('button', { cls: className, attr: { type: 'button' } })
      : containerEl.createDiv({ cls: className });
    if (options.onActivate) row.addEventListener('click', options.onActivate);
    const copy = row.createDiv({ cls: 'superpower-inside-settings-status-copy' });
    copy.createDiv({ cls: 'superpower-inside-settings-status-label', text: options.label });
    copy.createDiv({ cls: 'superpower-inside-settings-status-detail', text: options.detail });
    const meta = row.createDiv({ cls: 'superpower-inside-settings-status-meta' });
    meta.createDiv({ cls: 'superpower-inside-settings-status-state', text: options.statusLabel });
    if (options.value !== options.statusLabel) {
      meta.createDiv({ cls: 'superpower-inside-settings-status-value', text: options.value });
    }
    return row;
  }
  private createSettingsActionRow(
    containerEl: HTMLElement,
    options: {
      label: string;
      detail: string;
      actionLabel: string;
      tone: 'info' | 'warning' | 'danger';
      onActivate: () => void;
    },
  ): HTMLElement {
    const row = containerEl.createDiv({
      cls: `superpower-inside-settings-row superpower-inside-settings-action-row is-${options.tone}`,
    });
    const copy = row.createDiv({ cls: 'superpower-inside-settings-action-copy' });
    copy.createDiv({ cls: 'superpower-inside-settings-action-label', text: options.label });
    copy.createDiv({ cls: 'superpower-inside-settings-action-detail', text: options.detail });
    const button = row.createEl('button', {
      cls: 'mod-cta superpower-inside-settings-primary-action',
      attr: { type: 'button' },
      text: options.actionLabel,
    });
    button.addEventListener('click', options.onActivate);
    return row;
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
    } = {},
  ): { button: HTMLButtonElement; content: HTMLElement } {
    const idPrefix = options.idPrefix ?? 'superpower-inside-settings-disclosure';
    const contentId = `${idPrefix}-${id}`;
    const variantClass = options.className;
    const disclosure = containerEl.createDiv({
      cls: ['superpower-inside-settings-disclosure', variantClass].filter(Boolean).join(' '),
    });
    const button = disclosure.createEl('button', {
      cls: [
        'superpower-inside-settings-disclosure-button',
        variantClass ? `${variantClass}-button` : '',
      ]
        .filter(Boolean)
        .join(' '),
      attr: {
        type: 'button',
        'aria-expanded': 'false',
        'aria-controls': contentId,
      },
    });
    const copy = button.createSpan({
      cls: [
        'superpower-inside-settings-disclosure-copy',
        variantClass ? `${variantClass}-copy` : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    copy.createSpan({
      cls: [
        'superpower-inside-settings-disclosure-title',
        variantClass ? `${variantClass}-title` : '',
      ]
        .filter(Boolean)
        .join(' '),
      text: titleText,
    });
    if (description) {
      copy.createSpan({
        cls: [
          'superpower-inside-settings-disclosure-description',
          variantClass ? `${variantClass}-description` : '',
        ]
          .filter(Boolean)
          .join(' '),
        text: description,
      });
    }
    const icon = button.createSpan({
      cls: [
        'superpower-inside-settings-disclosure-icon',
        variantClass ? `${variantClass}-icon` : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    setIcon(icon, 'chevron-right');
    const content = disclosure.createDiv({
      cls: [
        'superpower-inside-settings-disclosure-content',
        variantClass ? `${variantClass}-content` : '',
        'is-collapsed',
      ]
        .filter(Boolean)
        .join(' '),
      attr: { id: contentId },
    });
    const remembersOpenState = options.idPrefix !== 'superpower-inside-provider-disclosure';
    if (remembersOpenState && this.openDisclosures.has(contentId)) {
      button.setAttribute('aria-expanded', 'true');
      disclosure.addClass('is-open');
      content.removeClass('is-collapsed');
    }
    button.addEventListener('click', () => {
      const isOpen = button.getAttribute('aria-expanded') === 'true';
      if (remembersOpenState) {
        if (isOpen) this.openDisclosures.delete(contentId);
        else this.openDisclosures.add(contentId);
      }
      button.setAttribute('aria-expanded', String(!isOpen));
      disclosure.toggleClass('is-open', !isOpen);
      content.toggleClass('is-collapsed', isOpen);
    });
    return { button, content };
  }
  private createRagSection(
    containerEl: HTMLElement,
    titleText: string,
    options: {
      description?: string;
      className?: string;
    } = {},
  ): { section: HTMLElement; body: HTMLElement } {
    return this.createSettingsSection(containerEl, titleText, {
      ...options,
      variantClass: 'superpower-inside-rag-section',
    });
  }
  private createRagGroup(
    containerEl: HTMLElement,
    titleText: string,
    description?: string,
    className?: string,
  ): HTMLElement {
    const group = containerEl.createDiv({
      cls: `superpower-inside-rag-group${className ? ` ${className}` : ''}`,
    });
    group.createDiv({ cls: 'superpower-inside-rag-group-title', text: titleText });
    if (description) {
      group.createDiv({ cls: 'superpower-inside-rag-group-description', text: description });
    }
    return group;
  }
  private createRagDisclosure(
    containerEl: HTMLElement,
    id: string,
    titleText: string,
    description?: string,
  ): { button: HTMLButtonElement; content: HTMLElement } {
    return this.createSettingsDisclosure(containerEl, id, titleText, description, {
      className: 'superpower-inside-rag-disclosure',
      idPrefix: 'superpower-inside-rag-disclosure',
    });
  }
  private buildGeneralTab(containerEl: HTMLElement): void {
    containerEl.empty();
    const workspace = containerEl.createDiv({ cls: 'superpower-inside-settings-workspace' });
    this.buildGeneralStatusSection(workspace);
    this.buildGeneralBasicsSection(workspace);
    if (this.plugin.retiredArtifacts) {
      const storage = this.createSettingsSection(workspace, t('retiredArtifactsSection'), {
        description: t('retiredArtifactsDesc'),
      });
      buildRetiredArtifactSettings(storage.body, this.app, this.plugin.retiredArtifacts);
    }
    this.buildChatTraceSection(workspace);
    this.buildGeneralAdvancedSection(workspace);
  }
  private buildGeneralStatusSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('generalStatusTitle'), {
      description: t('generalStatusDesc'),
      className:
        'superpower-inside-general-status-section superpower-inside-settings-status-section',
    });
    section.body.setAttribute('role', 'status');
    section.body.setAttribute('aria-live', 'polite');
    this.generalStatusBody = section.body;
    this.renderGeneralStatus(section.body);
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
    if (primaryAttention) {
      this.createSettingsActionRow(containerEl, {
        label: primaryAttention.label,
        detail: primaryAttention.detail,
        actionLabel: primaryAttention.actionLabel,
        tone: primaryAttention.tone,
        onActivate: () => {
          this.switchTab(primaryAttention.target);
          if (primaryAttention.target === 'general') this.defaultModelDropdownEl?.focus();
        },
      });
    } else if (snapshot.retrievalReadiness === 'preparing') {
      // 채팅과 같은 검색 준비 상태를 사용해 초기화·색인 로딩·문서 갱신을 동일하게 안내합니다.
      this.createSettingsActionRow(containerEl, {
        label: t('chatReadinessRagIndexing'),
        detail: t('chatReadinessRagIndexingDetail'),
        actionLabel: t('tabRag'),
        tone: 'info',
        onActivate: () => this.switchTab('rag'),
      });
    } else {
      this.createSettingsNotice(containerEl, {
        text: t('generalAllReady'),
        tone: 'info',
        icon: 'check-circle-2',
      });
    }
    const details = this.createSettingsDisclosure(
      containerEl,
      'general-status-details',
      t('settingsStatusDetails'),
    );
    const statusList = details.content.createDiv({ cls: 'superpower-inside-settings-status-list' });
    for (const metric of snapshot.metrics) {
      this.createSettingsStatusRow(statusList, {
        label: metric.label,
        value: metric.value,
        statusLabel: metric.statusLabel,
        detail: metric.detail,
        tone: metric.tone,
        onActivate: () => this.switchTab(metric.target),
      });
    }
  }
  private getGeneralStatusSignature(snapshot: SettingsOverviewSnapshot): string {
    return JSON.stringify({
      attentionItems: snapshot.attentionItems,
      metrics: snapshot.metrics,
      providerRows: snapshot.providerRows,
      mcpRows: snapshot.mcpRows,
      retrievalReadiness: snapshot.retrievalReadiness,
    });
  }
  private buildGeneralBasicsSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('generalBasicsTitle'), {
      description: t('generalBasicsDesc'),
      className: 'superpower-inside-general-basics-section',
    });
    new Setting(section.body)
      .setName(t('language'))
      .setDesc(t('languageDesc'))
      .addDropdown((dropdown) => {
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
            const result = await this.plugin.saveSettings({ reinitRag: false, reinitMcp: false });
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
      .setDesc(t('defaultModelDesc'))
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
    if (allModels.length === 0)
      defaultSetting.addButton((button) =>
        button.setButtonText(t('overviewOpenProviders')).onClick(() => {
          this.switchTab('providers');
          this.tabPanels.get('providers')?.querySelector<HTMLButtonElement>('.mod-cta')?.focus();
        }),
      );
    // 새 버전 토스트는 하루 한 번만 보내며, 값은 업데이트 확인기 상태에 함께 저장합니다.
    new Setting(section.body)
      .setName(t('settingsUpdateNoticeLabel'))
      .setDesc(t('settingsUpdateNoticeDesc'))
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.updateChecker?.noticeEnabled ?? true);
        toggle.onChange((value) => this.plugin.updateChecker?.setNoticeEnabled(value));
      });
  }

  private buildChatTraceSection(containerEl: HTMLElement): void {
    // 배포 빌드에서는 추적 기록 자체가 불가능하므로 설정 항목을 노출하지 않습니다.
    if (!DEBUG_TRACE_BUILD_ENABLED) return;
    const section = this.createSettingsSection(containerEl, t('generalDiagnosticsTitle'), {
      description: t('generalDiagnosticsDesc'),
      className: 'superpower-inside-general-diagnostics-section',
    });
    const disclosure = this.createSettingsDisclosure(
      section.body,
      'general-diagnostics',
      t('generalDiagnosticsDisclosureTitle'),
      t('generalDiagnosticsDisclosureDesc'),
    );
    new Setting(disclosure.content)
      .setName(t('chatDebugTraceToggle'))
      .setDesc(t('chatDebugTraceToggleDesc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.chatDebugTrace.enabled).onChange(async (value) => {
          this.plugin.settings.chatDebugTrace.enabled = value;
          await this.plugin.saveSettingsLight();
        }),
      );
  }
  private buildGeneralAdvancedSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('generalAdvancedTitle'), {
      description: t('generalAdvancedDesc'),
      className: 'superpower-inside-general-advanced-section',
    });
    const saveDisclosure = this.createSettingsDisclosure(
      section.body,
      'general-auto-save-details',
      t('generalAutoSaveDisclosureTitle'),
      t('generalAutoSaveDisclosureDesc'),
    );
    new Setting(saveDisclosure.content)
      .setName(t('autoSaveDelay'))
      .setDesc(t('autoSaveDelayDesc'))
      .addText((text) => {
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
      t('generalDangerDisclosureDesc'),
    );
    dangerDisclosure.button.addClass('is-danger');
    this.buildPluginDataResetSection(dangerDisclosure.content);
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
    const button = actions.createEl('button', {
      cls: 'superpower-inside-settings-danger-button',
      attr: { type: 'button' },
    });
    setIcon(button, 'trash-2');
    button.createSpan({ text: t('pluginDataResetButton') });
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
    const runtime = this.plugin.getRagRuntimeState();
    const registry = this.plugin.mcpRegistry;
    return {
      ragStatus: runtime.ragStatus,
      mcpConnectionState: this.plugin.mcpConnectionState ?? 'idle',
      mcpServers: this.plugin.settings.mcpServers.map((server) => ({
        name: server.name,
        status: registry?.getConnectionStatus(server.name) ?? 'disconnected',
        error: registry?.getLastError(server.name),
      })),
      isRagIndexing: this.plugin.isRagIndexing(),
      retrievalReadiness: resolveSettingsRetrievalReadiness(this.plugin.getRetrievalReadiness()),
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
    this.buildProviderConnectionsSection(workspace, profiles);
    this.buildProviderQuotaSection(workspace);
  }

  private buildProviderQuotaSection(containerEl: HTMLElement): void {
    const section = this.createSettingsSection(containerEl, t('quotaSectionTitle'), { description: t('quotaSectionDesc') });
    new Setting(section.body).setName(t('quotaIntervalName')).setDesc(t('quotaIntervalDesc')).addText((text) => {
      text.inputEl.type = 'number'; text.inputEl.min = '10'; text.inputEl.max = '3600'; text.inputEl.step = '1';
      text.inputEl.setAttribute('aria-label', t('quotaIntervalName'));
      text.inputEl.setAttribute('data-quota-interval', 'true');
      text.setValue(String(this.plugin.settings.quotaCheckIntervalSeconds)).onChange((value) => {
        const interval = parseSettingsNumberRust(value, 10, 3600, true);
        this.showNumericInputValidation(text.inputEl, interval);
        if (interval === null) return;
        this.plugin.settings.quotaCheckIntervalSeconds = interval;
        this.debouncedSave();
      });
    });
  }

  private registerQuotaRefreshEvents(): void {
    this.refreshBusUnsubscribers.push(this.plugin.refreshBus.on('quota', (result) => this.refreshProviderQuotas(result.detail)));
  }

  private refreshProviderQuotas(profileId?: string): void {
    for (const [id, element] of this.providerQuotaElements) {
      if (profileId && profileId !== id) continue;
      const profile = this.plugin.settings.providerProfiles.find((candidate) => candidate.id === id);
      if (profile && element.isConnected) renderProviderQuota(element, profile, this.plugin.providerQuota?.get(id));
    }
  }

  private buildRAGTab(containerEl: HTMLElement): void {
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-rag-workspace',
    });
    this.buildRagStatusPanel(workspace);
    this.buildRagFoundationSection(workspace);
    this.buildSearchQualitySection(workspace);
  }
  private buildRagFoundationSection(containerEl: HTMLElement): void {
    const section = this.createRagSection(containerEl, t('ragFoundationTitle'), {
      description: t('ragFoundationDescription'),
      className: 'superpower-inside-rag-foundation-section',
    });
    const scope = this.createRagDisclosure(
      section.body,
      'search-scope',
      t('settingsScopeSummary'),
      t('settingsScopeDetail'),
    );
    this.buildExcludeOptionsSection(scope.content);
    this.buildTargetFileTypesSection(scope.content);
  }
  private buildRagStatusPanel(containerEl: HTMLElement): void {
    const section = this.createRagSection(containerEl, t('settingsAuto027'), {
      description: t('ragStatusSectionDescription'),
      className: 'superpower-inside-rag-status-panel superpower-inside-settings-status-section',
    });
    this.ragStatusBody = section.body.createDiv({
      cls: 'superpower-inside-rag-status-body',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    const timestampEl = section.body.createDiv({
      cls: 'superpower-inside-rag-status-timestamp',
      text: t('settingsAuto028'),
    });
    this.ragStatusTimestamp = timestampEl;
    this.buildControlsSection(section.body);
    this.updateRagStats();
  }

  private renderRagStatusBody(): void {
    const body = this.ragStatusBody;
    if (!body?.isConnected) return;
    body.empty();
    const lexical = this.plugin.getLexicalIndexService?.()?.getStatus() ?? null;
    const readiness = this.plugin.getRetrievalReadiness();
    const statusLabel =
      readiness === 'ready'
        ? t('ragOverviewReady')
        : readiness === 'degraded'
          ? t('chatReadinessRagNotReady')
          : t('chatReadinessRagIndexing');
    const detail =
      readiness === 'degraded'
        ? t('chatReadinessRagNotReadyDetail')
        : readiness === 'preparing'
          ? t('chatReadinessRagIndexingDetail')
          : t('ragStatusSectionDescription');
    const indexed = lexical?.indexedDocuments ?? 0;
    const total = lexical?.totalCandidates ?? 0;
    const failed = lexical?.failedDocuments ?? 0;
    this.createSettingsStatusRow(body, {
      label: t('ragStatusTotalDocs'),
      value: `${formatNumber(indexed)} / ${formatNumber(total)}`,
      statusLabel,
      detail: failed > 0 ? `${detail} · ${formatNumber(failed)}` : detail,
      tone: readiness === 'ready' ? 'success' : readiness === 'degraded' ? 'danger' : 'neutral',
    });
  }

  private buildControlsSection(containerEl: HTMLElement): void {
    const controls = containerEl.createDiv({ cls: 'superpower-inside-rag-primary-actions' });
    const primaryControls = controls.createDiv({ cls: 'superpower-inside-rag-controls-group' });
    primaryControls.createEl('button', { text: t('settingsAuto169') }, (btn) => {
      this.reindexAllButton = btn;
      btn.disabled = true;
      void this.getRagStatus().then(() => this.updateRagControlStates());
      btn.addEventListener('click', () => {
        void runActionWithFeedback({
          button: btn,
          loadingText: t('reindexingStarted'),
          refreshBus: this.plugin.refreshBus,
          refreshDomains: ['rag'],
          action: async () => {
            if (this.plugin.isRagIndexing()) {
              return { status: 'noop' as const, detail: t('ragAutoUpdateAlreadyRunning') };
            }
            if (!this.plugin.getLexicalIndexService?.()) await this.plugin.initRAG();
            const service = this.plugin.getLexicalIndexService?.() ?? null;
            if (!service) {
              return { status: 'error' as const, notice: t('settingsAuto164') };
            }
            new Notice(t('settingsAuto170'));
            try {
              await service.rebuild();
              this.updateRagStats();
              return {
                status: 'success' as const,
                detail: t('settingsAuto171', { v0: service.getStatus().indexedDocuments }),
              };
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              this.updateRagStats();
              return {
                status: 'error' as const,
                detail: msg,
                notice: t('settingsAuto172', { v0: msg }),
              };
            }
          },
        }).finally(() => this.updateRagControlStates());
      });
    });
    this.updateRagControlStates();
  }

  private updateRagControlStates(): void {
    const button = this.reindexAllButton;
    if (!button) return;
    const indexing = this.plugin.isRagIndexing();
    const hasIndexer = Boolean(this.plugin.getLexicalIndexService?.());
    button.disabled = indexing || !hasIndexer;
    button.title = indexing
      ? t('ragAutoUpdateAlreadyRunning')
      : hasIndexer
        ? ''
        : t('ragIndexerNotInitializedBase');
  }

  private async getRagStatus(): Promise<RagStatusSummary | null> {
    let runtime = this.plugin.getRagRuntimeState();
    if (runtime.ragStatus) return runtime.ragStatus;
    if (!runtime.hasIndexer) {
      await this.plugin.ensureRagRuntimeInitialized();
      runtime = this.plugin.getRagRuntimeState();
    }
    return runtime.ragStatus;
  }

  private numericInputSequence = 0;
  private setDependentInputState(input: HTMLInputElement, enabled: boolean): void {
    input.disabled = !enabled;
    const description = input
      .closest('.setting-item')
      ?.querySelector<HTMLElement>('.setting-item-description');
    if (!description) return;
    let reason = description.querySelector<HTMLElement>(
      '.superpower-inside-settings-dependent-reason',
    );
    if (!reason)
      reason = description.createDiv({
        cls: 'superpower-inside-settings-dependent-reason',
        text: t('settingsOffDependent'),
      });
    reason.hidden = enabled;
  }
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
    const ragTab = this.tabPanels.get('rag');
    if (!ragTab) return;
    const contentEl = ragTab.querySelector<HTMLElement>('.superpower-inside-rag-file-types');
    if (!contentEl) return;
    void (async () => {
      contentEl.empty();
      contentEl.setText(t('settingsAuto075'));
      try {
        const summary = await getRagFileTypeSummary(
          this.app.vault,
          this.plugin.settings.rag,
          this.plugin.settings.chat,
        );
        contentEl.empty();
        this.renderTargetFileTypeCounts(contentEl, summary.targetTypes);
        this.renderExcludeRecommendations(contentEl, summary.excludeRecommendations);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        contentEl.setText(t('settingsAuto076', { v0: String(msg) }));
      }
    })();
  }
  /** RefreshBus 'mcp' 이벤트 수신 시 MCP 상태 섹션을 갱신합니다. */
  private refreshMcpStatusSection(): void {
    const mcpTab = this.tabPanels.get('mcp');
    if (!mcpTab) return;
    const statusSection = mcpTab.querySelector<HTMLElement>('.superpower-inside-mcp-status');
    if (!statusSection) return;
    this.renderMCPStatus(statusSection);
  }

  private buildTargetFileTypesSection(containerEl: HTMLElement): void {
    const section = this.createRagGroup(
      containerEl,
      t('targetFileTypes'),
      t('targetFileTypesDesc'),
    );
    const contentEl = section.createDiv({ cls: 'superpower-inside-rag-file-types' });
    let revision = 0;
    const render = async (): Promise<void> => {
      const currentRevision = ++revision;
      contentEl.setText(t('settingsAuto075'));
      try {
        const summary = await getRagFileTypeSummary(
          this.app.vault,
          this.plugin.settings.rag,
          this.plugin.settings.chat,
        );
        if (currentRevision !== revision || this.fileScopeRenderer !== refresh) return;
        contentEl.empty();
        this.renderTargetFileTypeCounts(contentEl, summary.targetTypes);
        this.renderExcludeRecommendations(contentEl, summary.excludeRecommendations);
      } catch (err) {
        if (currentRevision !== revision || this.fileScopeRenderer !== refresh) return;
        const msg = err instanceof Error ? err.message : String(err);
        contentEl.setText(t('settingsAuto076', { v0: String(msg) }));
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
  ): void {
    if (targetTypes.length === 0) {
      containerEl.createDiv({
        cls: 'superpower-inside-rag-empty-state',
        text: t('targetFileTypesEmpty'),
      });
      return;
    }
    const grid = containerEl.createDiv({ cls: 'superpower-inside-rag-file-type-grid' });
    for (const item of targetTypes) {
      const row = grid.createDiv({ cls: 'superpower-inside-rag-file-type-row' });
      row.createDiv({ cls: 'superpower-inside-rag-file-type-label', text: item.label });
      row.createDiv({
        cls: 'superpower-inside-rag-file-type-count',
        text: t('settingsAuto022', { v0: item.count }),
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
  ): void {
    const section = containerEl.createDiv({ cls: 'superpower-inside-rag-recommendations' });
    section.createDiv({
      cls: 'superpower-inside-rag-recommendations-title',
      text: t('excludeRecommendations'),
    });
    if (recommendations.length === 0) {
      section.createDiv({
        cls: 'superpower-inside-rag-empty-state',
        text: t('excludeRecommendationEmpty'),
      });
      return;
    }
    for (const item of recommendations) {
      const row = section.createDiv({ cls: 'superpower-inside-rag-recommendation-row' });
      const body = row.createDiv({ cls: 'superpower-inside-rag-recommendation-body' });
      body.createDiv({
        cls: 'superpower-inside-rag-recommendation-label',
        text: t('settingsAuto114', { v0: String(item.label), v1: item.count }),
      });
      body.createDiv({ cls: 'superpower-inside-rag-recommendation-reason', text: item.reason });
      if (item.extension === '(none)' || !isRecommendableExcludeExtension(item.extension)) continue;
      const button = row.createEl('button', {
        cls: 'superpower-inside-rag-recommendation-add',
        text: t('addExcludeExtension'),
        attr: { type: 'button' },
      });
      button.addEventListener('click', () => {
        const normalized = item.extension.trim().toLowerCase();
        if (!this.plugin.settings.rag.excludeExts.includes(normalized)) {
          this.plugin.settings.rag.excludeExts.push(normalized);
          this.debouncedRagSave();
        }
        new Notice(`${item.label} ${t('addExcludeExtensionDone')}`);
        this.updateRagStats();
      });
    }
  }

  /** RefreshBus에서 rag 이벤트 수신 시 상태 패널만 갱신합니다. */
  private updateRagIndexingProgress(): void {
    this.updateRagControlStates();
    if (this.ragStatusTimestamp?.isConnected) {
      this.ragStatusTimestamp.setText(
        t('settingsAuto115', {
          v0: this.plugin.isRagIndexing() ? t('settingsAuto077') : t('settingsAuto078'),
        }),
      );
    }
    this.renderRagStatusBody();
    this.updateRagControlStates();
  }

  updateRagStats(indexingDetail?: string): void {
    this.renderRagStatusBody();
    this.updateRagControlStates();
    if (!this.ragStatusTimestamp?.isConnected) return;
    this.ragStatusTimestamp.setText(
      indexingDetail
        ? t('settingsAuto115', { v0: String(indexingDetail) })
        : t('settingsAuto028'),
    );
  }

  private buildExcludeListSetting(input: {
    containerEl: HTMLElement;
    name: string;
    description: string;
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
    getMetadata?: (value: string) => ExcludePathMetadata;
  }): void {
    const setting = new Setting(input.containerEl).setName(input.name).setDesc(input.description);
    setting.settingEl.addClass('superpower-inside-settings-block');
    const editor = setting.controlEl.createDiv({ cls: 'superpower-inside-exclude-editor' });
    const inputRow = editor.createDiv({ cls: 'superpower-inside-exclude-input-row' });
    const textInput = inputRow.createEl('input', {
      cls: 'superpower-inside-exclude-input',
      attr: { type: 'text', placeholder: input.placeholder, 'aria-label': input.name },
    });
    const addButton = inputRow.createEl('button', {
      cls: 'superpower-inside-exclude-add-btn',
      text: t('excludeListAdd'),
      attr: { type: 'button' },
    });
    const feedbackEl = editor.createDiv({
      cls: 'superpower-inside-exclude-feedback',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    const countMetaEl = input.countMeta
      ? editor.createDiv({ cls: 'superpower-inside-exclude-count-meta' })
      : null;
    const listEl = editor.createDiv({ cls: 'superpower-inside-exclude-list' });
    let itemCounts = input.countMeta?.getCounts() ?? {};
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
      renderIssues(feedbackEl, textInput.value.length > 0 ? result.issues : []);
      addButton.disabled = !result.valid || result.normalized.length === 0;
      return result;
    };
    let rowPopover: ExcludePathPopoverController | null = null;
    const renderList = (): void => {
      if (rowPopover) {
        rowPopover.destroy();
        rowPopover = null;
        this.excludePathPopover = null;
      }
      listEl.empty();
      if (countMetaEl && input.countMeta) {
        countMetaEl.empty();
        const totalCount = input.values.reduce(
          (sum, value) => sum + (itemCounts[value.trim().toLowerCase()] ?? 0),
          0,
        );
        countMetaEl.createDiv({
          cls: 'superpower-inside-exclude-count-summary',
          text: input.countMeta.getSummaryLabel(totalCount),
        });
        const countMeta = input.countMeta;
        this.excludeCountRenderer = () => {
          itemCounts = countMeta.getCounts();
          renderList();
        };
      }
      if (input.values.length === 0) {
        listEl.createDiv({
          cls: 'superpower-inside-exclude-empty',
          text: t('excludeListEmpty'),
        });
        return;
      }
      if (input.getMetadata) {
        rowPopover = new ExcludePathPopoverController({
          doc: listEl.ownerDocument,
          container: listEl.ownerDocument.body,
          boundsEl: editor,
          getMetadata: input.getMetadata,
        });
        this.excludePathPopover = rowPopover;
      }
      input.values.forEach((value, index) => {
        const item = listEl.createDiv({ cls: 'superpower-inside-exclude-item' });
        const content = item.createDiv({ cls: 'superpower-inside-exclude-item-content' });
        const valueRow = content.createDiv({ cls: 'superpower-inside-exclude-value-row' });
        const valueEl = valueRow.createDiv({ cls: 'superpower-inside-exclude-value', text: value });
        if (input.countMeta) {
          const count = itemCounts[value.trim().toLowerCase()] ?? 0;
          valueRow.createDiv({
            cls: 'superpower-inside-exclude-count-badge',
            text: input.countMeta.getItemLabel(count),
          });
        }
        const itemIssues = input.validate(value, getExistingWithoutIndex(index)).issues;
        if (itemIssues.length > 0) {
          const itemFeedback = content.createDiv({
            cls: 'superpower-inside-exclude-item-feedback',
          });
          renderIssues(itemFeedback, itemIssues);
        }
        const removeButton = item.createEl('button', {
          cls: 'superpower-inside-exclude-remove-btn',
          text: t('excludeListRemove'),
          attr: { type: 'button', 'aria-label': t('settingsRemoveNamed', { name: value }) },
        });
        removeButton.addEventListener('click', () => {
          input.values.splice(index, 1);
          input.onChange([...input.values]);
          renderInputValidation();
          renderList();
        });
        rowPopover?.attachRow({
          rowEl: item,
          valueEl,
          removeButtonEl: removeButton,
          value: value,
        });
      });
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
  private buildExcludeOptionsSection(containerEl: HTMLElement): void {
    const section = this.createRagGroup(containerEl, t('settingsAuto181'));
    const rag = this.plugin.settings.rag;
    this.buildExcludeListSetting({
      containerEl: section,
      name: t('excludePaths'),
      description: t('excludePathsDesc'),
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
        this.debouncedRagSave();
      },
      getMetadata: (value) => getExcludePathMetadata(this.app.vault, value),
    });
    new Setting(section)
      .setName(t('excludeChatFolder'))
      .setDesc(getChatFolderExcludeDescription(this.plugin.settings.chat.saveFolder))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.rag.excludeChatFolder).onChange((value) => {
          this.plugin.settings.rag.excludeChatFolder = value;
          this.debouncedRagSave();
        }),
      );
    this.buildExcludeListSetting({
      containerEl: section,
      name: t('excludeExts'),
      description: t('excludeExtsDesc'),
      placeholder: t('excludeExtPlaceholder'),
      get values() {
        return rag.excludeExts;
      },
      validate: validateExcludeExtensionInput,
      onChange: (values) => {
        this.plugin.settings.rag.excludeExts = values;
        this.debouncedRagSave();
      },
      countMeta: {
        getCounts: () =>
          countFilesByExtensions(
            this.app.vault,
            this.plugin.settings.rag.excludeExts,
            getEffectiveExcludePaths(
              this.plugin.settings.rag,
              this.plugin.settings.chat,
              this.app.vault.configDir,
            ),
          ),
        getItemLabel: (count) => t('excludeExtFileCount', { count }),
        getSummaryLabel: (count) => t('excludeExtTotalFileCount', { count }),
        refreshLabel: t('refresh'),
      },
    });
    this.buildFrontmatterExclusions(section);
  }
  private buildFrontmatterExclusions(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(t('frontmatterExclusions'))
      .setDesc(t('frontmatterExclusionsDesc'));
    const commandId = `${this.plugin.manifest?.id ?? 'superpower-inside'}:${TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID}`;
    const hotkey = getDocumentExclusionHotkeyLabel(this.app, commandId);
    const hotkeySetting = new Setting(containerEl)
      .setName(t('cmdToggleDocumentExclusion'))
      .setDesc(t('documentExclusionHotkeyDesc'));
    hotkeySetting.controlEl.createSpan({
      cls: 'superpower-inside-document-exclusion-hotkey',
      text:
        hotkey === ''
          ? t('documentExclusionHotkeyUnset')
          : (hotkey ?? t('documentExclusionHotkeyUnavailable')),
    });
    hotkeySetting.addButton((button) => {
      button.setButtonText(t('documentExclusionHotkeyConfigure')).setDisabled(hotkey === null);
      button.onClick(() => {
        if (!openDocumentExclusionHotkeys(this.app, commandId))
          new Notice(t('documentExclusionHotkeyUnavailable'));
      });
    });
    const list = containerEl.createDiv({
      cls: 'superpower-inside-frontmatter-exclusions',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    let revision = 0;
    const refresh = async (): Promise<void> => {
      const currentRevision = ++revision;
      list.setText(t('frontmatterExclusionsLoading'));
      try {
        const files = await getFrontmatterExcludedFiles(this.app.vault);
        if (currentRevision !== revision || this.frontmatterExclusionRenderer !== render) return;
        list.empty();
        if (files.length === 0) list.setText(t('frontmatterExclusionsEmpty'));
        for (const file of files)
          list.createDiv({ cls: 'superpower-inside-frontmatter-exclusion-path', text: file.path });
      } catch {
        if (currentRevision === revision && this.frontmatterExclusionRenderer === render)
          list.setText(t('frontmatterExclusionsError'));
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
  private buildSearchQualitySection(containerEl: HTMLElement): void {
    const section = this.createRagSection(containerEl, t('settingsAuto198'), {
      className: 'superpower-inside-rag-search-quality-section',
    });
    new Setting(section.body)
      .setName(t('minScore'))
      .setDesc(
        `${t('minScoreDesc')} ${t('searchQualityDefault', { value: DEFAULT_SEARCH_QUALITY.minScore })}`,
      )
      .addText((text) => {
        text
          .setValue(String(this.plugin.settings.rag.minScore))
          .setPlaceholder(String(DEFAULT_SEARCH_QUALITY.minScore))
          .onChange((value) => {
            const num = parseSettingsNumberRust(value, 0, 1, false);
            this.showNumericInputValidation(text.inputEl, num);
            if (num === null) return;
            this.plugin.settings.rag.minScore = num;
            this.debouncedRagSave();
          });
        text.inputEl.type = 'number';
        text.inputEl.min = '0';
        text.inputEl.max = '1';
        text.inputEl.step = '0.05';
      });
    new Setting(section.body)
      .setName(t('resetToDefault'))
      .setDesc(t('searchQualityResetDesc'))
      .addButton((button) =>
        button.setButtonText(t('resetToDefault')).onClick(() => {
          this.plugin.settings.rag.minScore = DEFAULT_SEARCH_QUALITY.minScore;
          this.debouncedRagSave();
          this.preserveSettingsFocus(containerEl, () => {
            section.section.remove();
            this.buildSearchQualitySection(containerEl);
          });
        }),
      );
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
    const { body } = this.createSettingsSection(containerEl, t('chatStatusTitle'), {
      description: t('chatStatusDesc'),
      className: 'superpower-inside-settings-status-section',
    });
    this.chatStatusBody = body;
    this.renderChatStatus(body);
  }
  private renderChatStatus(body: HTMLElement): void {
    body.empty();
    const modelPlan = resolveChatModelPlan(this.plugin.settings);
    const configuredModel = this.plugin.settings.chat.defaultModel.trim();
    const effectiveOption = modelPlan.options.find(
      (option) => option.value === modelPlan.selectedModel,
    );
    const configuredOption = modelPlan.options.find((option) => option.value === configuredModel);
    this.createSettingsStatusRow(body, {
      label: t('defaultModel'),
      value:
        effectiveOption?.label ??
        (modelPlan.options.length > 0 ? t('chatReadinessSelectModelAction') : t('noModelsEnabled')),
      statusLabel: configuredOption ? t('providerStatusReady') : t('chatReadinessModelMissing'),
      detail: configuredOption
        ? t('chatStatusModelReadyDetail')
        : t('chatReadinessModelMissingDetail'),
      tone: configuredOption ? 'success' : 'warning',
    });
    const activePrompt = getActivePromptEntry(this.plugin.settings);
    this.createSettingsStatusRow(body, {
      label: t('systemPrompt'),
      value: activePrompt.title,
      statusLabel: t('chatActiveStatus'),
      detail: t('chatStatusPromptDetail'),
      tone: 'success',
    });
    const autoSaveEnabled = this.plugin.settings.chat.autoSaveEnabled;
    this.createSettingsStatusRow(body, {
      label: t('chatAutoSave'),
      value: this.plugin.settings.chat.saveFolder,
      statusLabel: autoSaveEnabled ? t('chatEnabledStatus') : t('chatDisabledStatus'),
      detail: autoSaveEnabled ? t('chatStatusAutosaveOnDetail') : t('chatStatusAutosaveOffDetail'),
      tone: autoSaveEnabled ? 'success' : 'neutral',
    });
    this.createSettingsStatusRow(body, {
      label: t('mcpToolExecutionPolicy'),
      value: this.getChatToolPolicyLabel(),
      statusLabel: t('chatSelectedStatus'),
      detail: t('chatStatusToolsDetail'),
      tone:
        this.plugin.settings.chat.mcpToolExecutionPolicy === 'always-auto' ? 'warning' : 'neutral',
    });
  }
  private buildChatPromptSection(containerEl: HTMLElement): void {
    const { body } = this.createSettingsSection(containerEl, t('chatPromptSectionTitle'), {
      description: t('chatPromptSectionDesc'),
    });
    new Setting(body)
      .setName(t('defaultModel'))
      .setDesc(t('defaultModelDesc'))
      .addDropdown((dropdown) => {
        this.chatModelDropdownEl = dropdown.selectEl;
        this.repopulateDefaultModelDropdown();
        dropdown.onChange((value) => {
          this.plugin.settings.chat.defaultModel = value;
          this.debouncedSave();
          this.repopulateDefaultModelDropdown();
        });
      });
    new Setting(body)
      .setName(t('promptLibraryOpen'))
      .setDesc(t('chatPromptLibraryDesc'))
      .addButton((button) => {
        button.setButtonText(t('promptLibraryOpen')).setCta();
        button.buttonEl.addClass('superpower-inside-prompt-library-open');
        button.onClick(() => {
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
        });
      });
    new Setting(body)
      .setClass('superpower-inside-settings-block')
      .setName(t('systemPrompt'))
      .setDesc(t('systemPromptDesc'))
      .addTextArea((text) => {
        const activePrompt = getActivePromptEntry(this.plugin.settings);
        text.inputEl.rows = 10;
        text.inputEl.setAttribute('aria-label', t('systemPrompt'));
        text.setValue(activePrompt.content);
        text.setPlaceholder(t('systemPromptPlaceholder'));
        text.onChange((value) => {
          updateActivePromptContent(this.plugin.settings, value);
          this.debouncedSave();
        });
      });
    const shortcuts = this.createSettingsDisclosure(
      body,
      'chat-prompt-shortcuts',
      t('chatPromptShortcutsTitle'),
      t('chatPromptShortcutsDesc'),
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
      const button = presetList.createEl('button', {
        text: t('chatApplyPreset'),
        attr: { type: 'button', 'aria-label': t('chatApplyPreset') + ': ' + preset.label },
      });
      preview.content.before(button);
      preview.content.createEl('pre', {
        cls: 'superpower-inside-settings-prompt-preview',
        text: preset.prompt,
      });
      button.addEventListener('click', () => this.applyChatPromptPreset(preset));
    }
    const reset = this.createSettingsDisclosure(
      shortcuts.content,
      'chat-prompt-reset',
      t('resetToDefault'),
      t('chatPromptResetDesc'),
    );
    new Setting(reset.content).setName(t('systemPrompt')).addButton((button) =>
      button.setButtonText(t('resetToDefault')).onClick(async () => {
        if (!(await confirmWithModal(this.app, t('settingsResetPromptConfirm')))) return;
        resetActivePromptToDefault(this.plugin.settings);
        this.debouncedSave();
        this.refreshChatTab();
        new Notice(t('settingsAuto220'));
      }),
    );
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
      description: t('chatStorageSectionDesc'),
    });
    const folderFeedback = body.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
    let folderInput: HTMLInputElement | null = null;
    const applyFolder = (value: string): void => {
      const path = value.trim();
      const file = this.app.vault.getAbstractFileByPath(path);
      const valid = isValidSettingsFolderRust(path) === true && !(file instanceof TFile);
      folderInput?.setAttribute('aria-invalid', String(!valid));
      folderFeedback.setText(valid ? '' : t('settingsChatFolderError'));
      if (!valid) return;
      this.plugin.settings.chat.saveFolder = path;
      this.debouncedRagSave();
    };
    new Setting(body)
      .setName(t('chatSaveFolder'))
      .setDesc(t('chatSaveFolderDesc'))
      .addText((text) => {
        folderInput = text.inputEl;
        text.inputEl.setAttribute('aria-label', t('chatSaveFolder'));
        text.setValue(this.plugin.settings.chat.saveFolder).onChange(applyFolder);
      })
      .addDropdown((dropdown) => {
        dropdown.selectEl.setAttribute('aria-label', t('settingsChooseFolder'));
        dropdown.addOption('', t('settingsChooseFolder'));
        for (const folder of this.app.vault.getAllLoadedFiles()) {
          if (folder instanceof TFolder && folder.path)
            dropdown.addOption(folder.path, folder.path);
        }
        dropdown.onChange((value) => {
          if (!value) return;
          if (folderInput) folderInput.value = value;
          applyFolder(value);
        });
      });
    let chatDelayInput: HTMLInputElement | null = null;
    new Setting(body)
      .setName(t('chatAutoSave'))
      .setDesc(t('chatAutoSaveDesc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.chat.autoSaveEnabled).onChange((value) => {
          this.plugin.settings.chat.autoSaveEnabled = value;
          if (chatDelayInput) this.setDependentInputState(chatDelayInput, value);
          this.debouncedSave();
        }),
      );
    const details = this.createSettingsDisclosure(
      body,
      'chat-storage-details',
      t('chatStorageDetailsTitle'),
      t('chatStorageDetailsDesc'),
    );
    new Setting(details.content)
      .setName(t('chatAutoSaveDelay'))
      .setDesc(t('chatAutoSaveDelayDesc'))
      .addText((text) => {
        text
          .setValue(String(this.plugin.settings.chat.autoSaveDebounceMs))
          .setPlaceholder('3000')
          .onChange((value) => {
            const num = parseSettingsNumberRust(value, 1000, 10000);
            this.showNumericInputValidation(text.inputEl, num);
            if (num === null) return;
            this.plugin.settings.chat.autoSaveDebounceMs = num;
            this.debouncedSave();
          });
        text.inputEl.type = 'number';
        text.inputEl.min = '1000';
        text.inputEl.max = '10000';
        text.inputEl.step = '500';
        text.inputEl.setAttribute('aria-label', t('chatAutoSaveDelay'));
        this.setDependentInputState(text.inputEl, this.plugin.settings.chat.autoSaveEnabled);
        chatDelayInput = text.inputEl;
      });
  }
  private buildChatToolsSection(containerEl: HTMLElement): void {
    const { body } = this.createSettingsSection(containerEl, t('chatToolsSectionTitle'), {
      description: t('chatToolsSectionDesc'),
    });
    if (this.plugin.settings.chat.mcpToolExecutionPolicy === 'always-auto') {
      this.createSettingsNotice(body, {
        text: t('chatAlwaysAutoWarning'),
        tone: 'warning',
        icon: 'shield-alert',
      });
    }
    new Setting(body)
      .setName(t('mcpToolExecutionPolicy'))
      .setDesc(t('mcpToolExecutionPolicyDesc'))
      .addDropdown((dropdown) =>
        dropdown
          .addOption('mentioned-auto', t('mcpToolExecutionMentionedAuto'))
          .addOption('always-manual', t('mcpToolExecutionAlwaysManual'))
          .addOption('always-auto', t('mcpToolExecutionAlwaysAuto'))
          .setValue(this.plugin.settings.chat.mcpToolExecutionPolicy)
          .onChange((value) => {
            this.plugin.settings.chat.mcpToolExecutionPolicy =
              value as ChatConfig['mcpToolExecutionPolicy'];
            this.debouncedSave();
            this.refreshChatTab();
          }),
      );
    const details = this.createSettingsDisclosure(
      body,
      'chat-tool-details',
      t('chatToolDetailsTitle'),
      t('chatToolDetailsDesc'),
    );
    new Setting(details.content)
      .setName(t('mcpMentionOnly'))
      .setDesc(t('mcpMentionOnlyDesc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.chat.mcpMentionOnly).onChange((value) => {
          this.plugin.settings.chat.mcpMentionOnly = value;
          this.debouncedSave();
        }),
      );
  }
  private getChatToolPolicyLabel(): string {
    const value = this.plugin.settings.chat.mcpToolExecutionPolicy;
    if (value === 'always-manual') return t('mcpToolExecutionAlwaysManual');
    if (value === 'always-auto') return t('mcpToolExecutionAlwaysAuto');
    return t('mcpToolExecutionMentionedAuto');
  }
  private refreshChatTab(): void {
    const chatPanel = this.tabPanels.get('chat');
    if (chatPanel?.isConnected)
      this.preserveSettingsFocus(chatPanel, () => this.buildChatTab(chatPanel));
  }
  private buildMCPTab(containerEl: HTMLElement): void {
    if (this.mcpLintTimeout !== null) window.clearTimeout(this.mcpLintTimeout);
    containerEl.empty();
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-mcp-settings-workspace',
    });
    const statusSection = this.createSettingsSection(workspace, t('mcpStatusSectionTitle'), {
      description: t('mcpStatusSectionDesc'),
      className: 'superpower-inside-settings-status-section',
    });
    const serversSection = this.createSettingsSection(workspace, t('mcpServersSectionTitle'), {
      description: t('mcpServersSectionDesc'),
    });
    const environmentSection = this.createSettingsSection(
      workspace,
      t('mcpEnvironmentSectionTitle'),
      { description: t('mcpEnvironmentSectionDesc') },
    );
    const environmentDetails = this.createSettingsDisclosure(
      environmentSection.body,
      'mcp-environment-details',
      t('mcpEnvironmentDetailsTitle'),
      t('mcpEnvironmentDetailsDesc'),
    );
    const pathContent = environmentDetails.content;
    if (Platform.isWin) {
      new Setting(pathContent)
        .setName(t('mcpIncludeWslPath'))
        .setDesc(t('mcpIncludeWslPathDesc'))
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.mcpIncludeWslPath).onChange((value) => {
            this.plugin.settings.mcpIncludeWslPath = value;
            this.debouncedSave();
          }),
        );
    }
    const pathRow = pathContent.createDiv({
      cls: 'superpower-inside-mcp-path-row superpower-inside-settings-row',
    });
    pathRow.createEl('label', {
      text: t('settingsMcpPathLabel'),
      attr: { for: 'superpower-inside-mcp-path-input' },
    });
    const pathText = pathRow.createEl('textarea', {
      cls: 'superpower-inside-mcp-json-editor',
      attr: {
        id: 'superpower-inside-mcp-path-input',
        'aria-label': t('settingsMcpPathLabel'),
        rows: '3',
        placeholder: t('mcpPathPlaceholder'),
      },
    });
    pathText.value = this.plugin.settings.mcpPath;
    const pathStatus = pathRow.createDiv({
      attr: { role: 'status', 'aria-live': 'polite' },
      text: t('settingsMcpPathHelp'),
    });
    const pathActions = pathRow.createDiv({ cls: 'superpower-inside-mcp-path-actions' });
    const fetchBtn = pathActions.createEl('button', {
      text: t('mcpPathFetch'),
      attr: { type: 'button' },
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
    const pathApply = pathActions.createEl('button', {
      text: t('settingsApplyPath'),
      attr: { type: 'button' },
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
            const result = await this.plugin.saveSettings({ reinitRag: false, reinitMcp: true });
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
    const statusBody = statusSection.body.createDiv({
      cls: 'superpower-inside-mcp-status superpower-inside-settings-status-list',
    });
    this.renderMCPStatus(statusBody);
    this.unregisterMcpStatusEvent();
    this.mcpStatusEventRef = (this.app.workspace as unknown as Events).on(
      MCP_STATUS_CHANGE_EVENT,
      () => {
        if (statusBody.isConnected) this.renderMCPStatus(statusBody);
      },
    );
    const editorPanel = serversSection.body;
    const list = editorPanel.createDiv({ cls: 'superpower-inside-settings-status-list' });
    const addServer = editorPanel.createEl('button', {
      text: t('settingsAddServer'),
      attr: { type: 'button' },
    });
    const lintStatus = editorPanel.createDiv({
      cls: 'superpower-inside-mcp-lint-status',
      attr: {
        id: 'superpower-inside-mcp-lint-status',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
      },
    });
    const advanced = this.createSettingsDisclosure(
      editorPanel,
      'mcp-json',
      t('settingsMcpJsonTitle'),
      t('settingsMcpDraftHelp'),
    );
    advanced.content.createEl('p', {
      cls: 'setting-item-description',
      text: t('settingsMcpJsonFormatHelp'),
      attr: { id: 'superpower-inside-mcp-json-format-help' },
    });
    advanced.content.createEl('label', {
      text: t('settingsMcpJsonLabel'),
      attr: { for: 'superpower-inside-mcp-json-input' },
    });
    const jsonTextArea = advanced.content.createEl('textarea', {
      cls: 'superpower-inside-mcp-json-editor',
      attr: {
        id: 'superpower-inside-mcp-json-input',
        'aria-label': t('settingsMcpJsonLabel'),
        'aria-describedby':
          'superpower-inside-mcp-json-format-help superpower-inside-mcp-lint-status',
        rows: '12',
      },
    });
    jsonTextArea.spellcheck = false;
    jsonTextArea.value =
      this.mcpDraftJson ?? buildMcpJsonEditorValue(this.plugin.settings.mcpServers);
    jsonTextArea.disabled = this.mcpApplying;
    const apply = advanced.content.createEl('button', {
      cls: 'mod-cta',
      text: t('settingsApplyServers'),
      attr: { type: 'button' },
    });
    const revert = advanced.content.createEl('button', {
      text: t('settingsDiscardChanges'),
      attr: { type: 'button' },
    });
    const renderDraft = (): void => {
      list.empty();
      const result = validateMcpJson(jsonTextArea.value);
      jsonTextArea.setAttribute('aria-invalid', String(!result.valid));
      apply.disabled = this.mcpApplying || !result.valid || this.mcpDraftJson === null;
      revert.disabled = this.mcpApplying || this.mcpDraftJson === null;
      lintStatus.toggleClass('error', !result.valid);
      lintStatus.setText(
        result.valid
          ? t(this.mcpDraftJson === null ? 'settingsMcpApplied' : 'settingsMcpDraftValid')
          : this.buildDetailedMcpError(result.error ?? '').full,
      );
      addServer.disabled = this.mcpApplying || !result.valid;
      if (!result.valid) return;
      const servers = standardToInternal(result.data as StandardMcpConfig);
      if (servers.length === 0) list.createDiv({ text: t('mcpStatusNoServersDetail') });
      for (const server of servers) {
        new Setting(list)
          .setName(server.name)
          .setDesc(server.url ?? server.command)
          .addButton((button) =>
            button
              .setButtonText(t('settingsEditServer'))
              .setDisabled(this.mcpApplying)
              .onClick(() => openEditor(server, servers)),
          )
          .addButton((button) =>
            button
              .setButtonText(t('deleteLabel'))
              .setDisabled(this.mcpApplying)
              .onClick(() => {
                jsonTextArea.value = buildMcpJsonEditorValue(
                  servers.filter((item) => item.name !== server.name),
                );
                this.mcpDraftJson = jsonTextArea.value;
                this.mcpDraftRevision += 1;
                renderDraft();
              }),
          );
      }
    };
    const openEditor = (server: MCPServerConfig | null, servers: MCPServerConfig[]): void => {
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
        return true;
      }).open();
    };
    addServer.addEventListener('click', () => {
      const result = validateMcpJson(jsonTextArea.value);
      if (result.valid) openEditor(null, standardToInternal(result.data as StandardMcpConfig));
    });
    jsonTextArea.addEventListener('input', () => {
      this.mcpDraftJson = jsonTextArea.value;
      this.mcpDraftRevision += 1;
      lintStatus.setText(t('mcpJsonLinting'));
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
      const previous = this.plugin.settings.mcpServers;
      void (async () => {
        try {
          this.flushSave();
          await this.saveChain;
          this.plugin.settings.mcpServers = standardToInternal(result.data as StandardMcpConfig);
          const saved = await this.plugin.saveSettings({ reinitRag: false, reinitMcp: true });
          if (!saved.success && (saved.mcpErrors?.length ?? 0) === 0)
            throw new Error(t('settingsSaveFailed'));
          if (saved.success || (saved.mcpErrors?.length ?? 0) > 0) {
            if (draftRevision === this.mcpDraftRevision) this.mcpDraftJson = null;
            jsonTextArea.value = JSON.stringify(result.data, null, 2);
          }
          this.mcpApplying = false;
          renderDraft();
          if (!saved.success)
            lintStatus.setText(
              t('settingsMcpPartialFailure', { count: saved.mcpErrors?.length ?? 0 }),
            );
          if (statusBody.isConnected) this.renderMCPStatus(statusBody);
        } catch {
          this.plugin.settings.mcpServers = previous;
          this.mcpApplying = false;
          renderDraft();
          lintStatus.setText(t('settingsSaveFailed'));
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
    renderDraft();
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
    const workspace = containerEl.createDiv({
      cls: 'superpower-inside-settings-workspace superpower-inside-advanced-settings-workspace',
    });
    const { body } = this.createSettingsSection(workspace, t('advancedPluginAwareTitle'), {
      description: t('advancedPluginAwareDesc'),
    });
    const enabled = this.plugin.settings.pluginAwareEnabled;
    this.createSettingsStatusRow(body, {
      label: t('pluginAwareGeneration'),
      value: enabled ? t('advancedEnabledStatus') : t('advancedDisabledStatus'),
      statusLabel: enabled ? t('advancedEnabledStatus') : t('advancedDisabledStatus'),
      detail: enabled ? t('advancedPluginAwareOnDetail') : t('advancedPluginAwareOffDetail'),
      tone: enabled ? 'success' : 'neutral',
    });
    if (
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: enabled,
        servers: this.plugin.settings.mcpServers,
        connected: this.plugin.settings.mcpServers.some(
          (server) =>
            isContext7McpServer(server) &&
            this.plugin.mcpRegistry?.getConnectionStatus(server.name) === 'connected',
        ),
      })
    ) {
      this.createSettingsNotice(body, {
        text: t('pluginAwareContext7MissingWarning'),
        tone: 'warning',
        icon: 'triangle-alert',
      });
      const openMcp = body.createEl('button', {
        text: t('settingsOpenMcp'),
        attr: { type: 'button' },
      });
      openMcp.addEventListener('click', () => this.switchTab('mcp'));
    }
    new Setting(body)
      .setName(t('pluginAwareGeneration'))
      .setDesc(t('pluginAwareGenerationDesc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.pluginAwareEnabled).onChange((value) => {
          this.plugin.settings.pluginAwareEnabled = value;
          this.debouncedSave();
          this.preserveSettingsFocus(containerEl, () => this.buildAdvancedTab(containerEl));
        }),
      );
    this.createSettingsNotice(body, {
      text: t('pluginAwareGenerationLimitNotice'),
      tone: 'info',
      icon: 'info',
    });
  }
  private buildProviderStatusSection(
    containerEl: HTMLElement,
    profiles: readonly ProviderProfileConfig[],
  ): void {
    const section = this.createSettingsSection(containerEl, t('providerStatusSectionTitle'), {
      description: t('providerStatusSectionDesc'),
      className: 'superpower-inside-settings-status-section',
    });
    this.providerStatusBody = section.body;
    this.renderProviderStatusSection(section.body, profiles);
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
    const configuredCount = profiles.filter(
      (profile) => resolveProviderProfileTone(profile) === 'configured',
    ).length;
    const enabledCount = profiles.filter((profile) => profile.enabled).length;
    const attentionCount = profiles.filter((profile) =>
      attentionTones.has(resolveProviderProfileTone(profile)),
    ).length;
    const firstAttention = profiles.find((profile) =>
      attentionTones.has(resolveProviderProfileTone(profile)),
    );
    const firstAttentionName = firstAttention ? getProviderProfileDisplayName(firstAttention) : '';
    this.createSettingsStatusRow(containerEl, {
      label: t('providerConnectionTitle'),
      value: t('providerStatusReadyCount', { count: readyCount }),
      statusLabel:
        profiles.length === 0
          ? t('providerStatusNone')
          : attentionCount > 0
            ? t('providerStatusNeedsSetup', { count: attentionCount })
            : enabledCount === 0
              ? t('providerStatusOff')
              : readyCount > 0
                ? t('providerStatusReady')
                : t('providerStatusConfigured'),
      detail:
        profiles.length === 0
          ? t('providerSummaryNoProfiles')
          : t('providerStatusSummaryDetail', {
              total: profiles.length,
              enabled: enabledCount,
              ready: readyCount,
              configured: configuredCount,
            }),
      tone: attentionCount > 0 ? 'warning' : readyCount > 0 ? 'success' : 'neutral',
    });
    if (firstAttention) {
      const tone = resolveProviderProfileTone(firstAttention);
      this.createSettingsActionRow(containerEl, {
        label: t('providerAttentionTitle', { provider: firstAttentionName }),
        detail:
          tone === 'needs-key'
            ? t('providerSummaryNeedsKey')
            : tone === 'needs-url'
              ? t('providerSummaryNeedsBaseUrl')
              : tone === 'failed'
                ? t('providerSummaryValidationFailed')
                : t('providerSummaryNeedsModels'),
        actionLabel: t('providerContinueSetup'),
        tone: 'warning',
        onActivate: () => {
          this.expandedProviderProfileId = firstAttention.id;
          this.refreshProvidersTab(firstAttention.id);
        },
      });
    }
    new Setting(containerEl)
      .setName(t('providerAddTitle'))
      .setDesc(t('providerAddDesc'))
      .addButton((button) => {
        button.setButtonText(t('settingsAuto268'));
        if (!firstAttention) button.setCta();
        button.onClick(() => this.openProviderPicker());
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
      description: t('providerConnectionsSectionDesc'),
    });
    if (profiles.length === 0) {
      this.createSettingsNotice(section.body, {
        text: t('providerConnectionsEmpty'),
        tone: 'info',
        icon: 'plug-zap',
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
        provider: getProviderStrategyLabels()[profile.strategy],
        general: profile.models.length,
      }),
      { idPrefix: 'superpower-inside-provider-disclosure' },
    );
    const title = disclosure.button.querySelector<HTMLElement>('.superpower-inside-settings-disclosure-title');
    if (title) {
      title.empty();
      title.createSpan({ cls: 'superpower-inside-provider-title-name', text: getProviderProfileDisplayName(profile) });
      const quota = title.createSpan({ cls: 'superpower-inside-provider-quota', attr: { 'aria-live': 'polite', 'aria-atomic': 'true' } });
      this.providerQuotaElements.set(profile.id, quota);
      renderProviderQuota(quota, profile, this.plugin.providerQuota?.get(profile.id));
    }
    const root = disclosure.button.parentElement;
    root?.addClass('superpower-inside-provider-disclosure');
    root?.setAttribute('data-provider-key', profile.id);
    const icon = disclosure.button.querySelector('.superpower-inside-settings-disclosure-icon');
    const status = disclosure.button.createSpan({
      cls: `superpower-inside-provider-disclosure-status is-${tone}`,
      text: this.getProviderProfileStatusLabel(tone, profile),
    });
    status.dataset.providerTone = tone;
    status.setAttribute('aria-live', 'polite');
    if (icon) disclosure.button.insertBefore(status, icon);
    disclosure.content.addClass('superpower-inside-provider-profile-content');
    const detailContext = disclosure.content.createDiv({
      cls: 'superpower-inside-provider-detail-context',
    });
    const detailContextIcon = detailContext.createSpan({
      cls: 'superpower-inside-provider-detail-context-icon',
    });
    setIcon(detailContextIcon, 'settings-2');
    detailContext.createSpan({ text: t('providerDetailContextLabel') });
    disclosure.button.addEventListener('click', () => {
      this.expandedProviderProfileId =
        this.expandedProviderProfileId === profile.id ? null : profile.id;
      this.refreshProviderProfileDisclosures(containerEl);
    });
    if (this.expandedProviderProfileId === profile.id) {
      disclosure.button.setAttribute('aria-expanded', 'true');
      root?.addClass('is-open');
      disclosure.content.removeClass('is-collapsed');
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
      t('providerDangerDesc'),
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
    const removeButton = dangerActions.createEl('button', {
      cls: 'superpower-inside-settings-danger-button',
      attr: { type: 'button' },
    });
    setIcon(removeButton, 'trash-2');
    removeButton.createSpan({ text: t('settingsAuto267') });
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
    new Setting(group).setName(t('enabled')).addToggle((toggle) => {
      toggle.toggleEl.setAttribute('aria-label', t('enabled'));
      toggle.setValue(profile.enabled).onChange((value) => {
        profile.enabled = value;
        this.debouncedProviderSave();
        this.refreshProviderProfilePresentation(profile, disclosureRoot);
      });
    });
    new Setting(group).setName(t('settingsAuto244')).addText((text) => {
      text.inputEl.setAttribute('aria-label', t('settingsAuto244'));
      text
        .setPlaceholder(t('settingsAuto245'))
        .setValue(profile.name)
        .onChange((value) => {
          profile.name = value.trim();
          this.debouncedProviderSave(false);
          this.refreshProviderProfilePresentation(profile, disclosureRoot);
        });
    });
    this.buildProviderStrategySelector(group, profile);
    this.createSettingsNotice(group, {
      text:
        profile.strategy === 'openAIChatGPT'
          ? t('providerChatGPTSetup')
          : profile.strategy === 'gemini'
            ? t('providerGeminiSetup')
            : t('settingsProviderSetupSteps'),
      tone: 'info',
      icon: 'list-checks',
    });
    if (profile.strategy === 'openAIChatGPT') {
      buildChatGPTLoginSettings(group, profile.id, async () => {
        if (
          !this.plugin.settings.providerProfiles.includes(profile) ||
          profile.strategy !== 'openAIChatGPT'
        )
          return;
        this.invalidateProviderProfileVerification(profile);
        const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
        if (!saved.success) throw new Error(t('settingsApplyFailed'));
        this.notifyProviderModelsChanged();
        this.refreshProvidersTab(profile.id);
      });
      new Setting(group)
        .setName(t('providerBaseUrl'))
        .setDesc(t('providerChatGPTEndpointFixed'));
      return;
    }
    if (profile.strategy === 'gemini') {
      new Setting(group)
        .setName(t('geminiAuthModeLabel'))
        .setDesc(t('geminiAuthModeDesc'))
        .addDropdown((dropdown) => {
          dropdown.addOption('apiKey', t('geminiAuthModeApiKey'));
          dropdown.addOption('oauth', t('geminiAuthModeOAuth'));
          dropdown.selectEl.setAttribute('aria-label', t('geminiAuthModeLabel'));
          dropdown.setValue(profile.geminiAuthMode ?? 'apiKey').onChange((value) => {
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
          const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
          this.notifyProviderModelsChanged();
          this.refreshProvidersTab(profile.id);
        });
        new Setting(group)
          .setName(t('providerBaseUrl'))
          .setDesc(t('providerGeminiEndpointFixed'));
        return;
      }
    }
    if (shouldShowProviderApiKey(this.getProfileApiKeyVisibilityKey(profile))) {
      const keyLabel = t('apiKey');
      let apiKeyInput: HTMLInputElement | null = null;
      let keyStateNotice: HTMLElement | null = null;
      const keySetting = new Setting(group).setName(keyLabel);
      if (profile.strategy === 'ollama') {
        keySetting.setDesc(t('providerOllamaApiKeyDesc'));
      }
      keySetting
        .addText((text) => {
          apiKeyInput = text.inputEl;
          text.inputEl.type = 'password';
          text.inputEl.autocomplete = 'off';
          text.inputEl.setAttribute('aria-label', keyLabel);
          text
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
              this.refreshProviderProfilePresentation(profile, disclosureRoot);
            });
        })
        .addExtraButton((button) => {
          const showLabel = t('providerApiKeyShow');
          const hideLabel = t('providerApiKeyHide');
          button.setIcon('eye').setTooltip(showLabel);
          button.extraSettingsEl.setAttribute('aria-pressed', 'false');
          button.onClick(() => {
            if (!apiKeyInput) return;
            const isVisible = apiKeyInput.type === 'text';
            apiKeyInput.type = isVisible ? 'password' : 'text';
            button.extraSettingsEl.setAttribute('aria-pressed', String(!isVisible));
            button
              .setIcon(isVisible ? 'eye' : 'eye-off')
              .setTooltip(isVisible ? showLabel : hideLabel);
          });
        });
      keyStateNotice =
        profile.strategy === 'ollama' && !shouldRequireProviderApiKey('ollama', profile.baseUrl)
          ? null
          : this.appendProviderKeyStateNotice(group, profile);
    }
    if (providerStrategyUsesEditableBaseUrl(profile.strategy)) {
      new Setting(group)
        .setName(t('providerBaseUrl'))
        .setDesc(this.getProviderBaseUrlDescription(profile.strategy))
        .addText((text) => {
          text.inputEl.setAttribute('aria-label', t('providerBaseUrl'));
          text
            .setPlaceholder(this.getProviderStrategyDefaultBaseUrl(profile.strategy))
            .setValue(profile.baseUrl ?? '')
            .onChange((value) => {
              const nextBaseUrl = value.trim();
              if ((profile.baseUrl ?? '') === nextBaseUrl) return;
              profile.baseUrl = nextBaseUrl;
              this.invalidateProviderProfileVerification(profile);
              this.debouncedProviderSave();
              this.refreshProviderProfilePresentation(profile, disclosureRoot);
            });
        });
    }
    if (profile.strategy === 'opencode') {
      new Setting(group)
        .setName(t('providerOpenCodePlanName'))
        .setDesc(t('providerOpenCodePlanDesc'))
        .addDropdown((dropdown) => {
          dropdown.addOption('zen', t('providerOpenCodePlanZen'));
          dropdown.addOption('go', t('providerOpenCodePlanGo'));
          dropdown.setValue(resolveOpenCodePlan(profile.baseUrl) === 'go' ? 'go' : 'zen');
          dropdown.onChange((value) => {
            if (value !== 'zen' && value !== 'go') return;
            const nextBaseUrl =
              value === 'go' ? OPENCODE_GO_BASE_URL : OPENCODE_DEFAULT_BASE_URL;
            if ((profile.baseUrl ?? '') === nextBaseUrl) return;
            profile.baseUrl = nextBaseUrl;
            this.invalidateProviderProfileVerification(profile);
            this.debouncedProviderSave();
            this.refreshProvidersTab(profile.id);
          });
        });
    }
  }

  private getProviderBaseUrlDescription(strategy: ProviderStrategyKey): string {
    switch (strategy) {
      case 'ollama':
        return t('providerOllamaBaseUrlDesc');
      case 'openai':
        return t('providerOpenAIBaseUrlDesc');
      case 'claude':
        return t('providerClaudeBaseUrlDesc');
      case 'openRouter':
        return t('providerOpenRouterBaseUrlDesc');
      case 'commandCode':
        return t('providerCommandCodeBaseUrlDesc');
      case 'gemini':
        return t('providerGeminiBaseUrlDesc');
      case 'openAICompatible':
        return t('providerCustomBaseUrlDesc');
      default:
        return '';
    }
  }

  private renderProviderProfileAttention(
    containerEl: HTMLElement,
    tone: ProviderProfileTone,
    profile: ProviderProfileConfig,
  ): void {
    containerEl.empty();
    containerEl.dataset.providerTone = tone;
    if (
      tone !== 'needs-key' &&
      tone !== 'needs-url' &&
      tone !== 'needs-models' &&
      tone !== 'failed'
    ) {
      return;
    }
    this.createSettingsNotice(containerEl, {
      text:
        tone === 'needs-key'
          ? this.getProviderAuthRequiredText(profile)
          : tone === 'needs-url'
            ? t('providerSummaryNeedsBaseUrl')
            : tone === 'failed'
              ? t('providerSummaryValidationFailed')
              : t('providerSummaryNeedsModels'),
      tone: 'warning',
      icon:
        tone === 'needs-key'
          ? 'key-round'
          : tone === 'needs-url'
            ? 'link'
            : tone === 'failed'
              ? 'triangle-alert'
              : 'list-plus',
    });
  }

  private refreshProviderProfilePresentation(
    profile: ProviderProfileConfig,
    disclosureRoot: HTMLElement | null,
  ): void {
    if (!disclosureRoot?.isConnected) return;
    const tone = resolveProviderProfileTone(profile);
    disclosureRoot
      .querySelector<HTMLElement>('.superpower-inside-provider-title-name')
      ?.setText(getProviderProfileDisplayName(profile));
    this.refreshProviderQuotas(profile.id);
    const status = disclosureRoot.querySelector<HTMLElement>(
      '.superpower-inside-provider-disclosure-status',
    );
    if (status && status.dataset.providerTone !== tone) {
      status.className = `superpower-inside-provider-disclosure-status is-${tone}`;
      status.dataset.providerTone = tone;
      status.setText(this.getProviderProfileStatusLabel(tone, profile));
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
        ? this.getProviderAuthRequiredText(profile)
        : t('providerStatusNeedsKey');
    if (tone === 'needs-url') return t('providerStatusNeedsBaseUrl');
    if (tone === 'needs-models') return t('providerStatusNeedsModels');
    if (tone === 'failed') return t('providerStatusValidationFailed');
    return t('providerStatusOff');
  }

  private getProviderAuthRequiredText(profile: ProviderProfileConfig): string {
    if (profile.strategy === 'openAIChatGPT') return t('chatGPTOAuthRequired');
    if (profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth') {
      return t('geminiOAuthRequired');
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
        .querySelector<HTMLElement>('.superpower-inside-settings-disclosure-button')
        ?.setAttribute('aria-expanded', String(expanded));
      disclosure
        .querySelector<HTMLElement>('.superpower-inside-settings-disclosure-content')
        ?.toggleClass('is-collapsed', !expanded);
    }
  }

  private openProviderPicker(): void {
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
    const options: ProviderPickerOption[] = getChatProviderStrategies().flatMap((strategy) => {
      const shared = {
        strategy,
        icon: icons[strategy] ?? 'plug',
        recommended: strategy === 'openAIChatGPT',
        legacy: strategy === 'openai',
      };
      if (strategy !== 'opencode') {
        return [{
          ...shared,
          label: getProviderStrategyLabels()[strategy],
          description: getProviderStrategyDescription(strategy),
        }];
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
    new ProviderPickerModal(this.app, options, (option) => {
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
      : disclosure?.querySelector<HTMLElement>('.superpower-inside-settings-disclosure-button');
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
          const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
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
    const strategySetting = new Setting(containerEl)
      .setName(t('providerStrategyLabel'))
      .setDesc(getProviderStrategyDescription(profile.strategy));
    strategySetting.addDropdown((dropdown) => {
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
        const defaultName = getProviderStrategyLabels()[profile.strategy];
        if (!profile.name || profile.name === defaultName)
          profile.name = getProviderStrategyLabels()[strategy];
        if (strategy === 'gemini') {
          profile.geminiAuthMode = profile.geminiAuthMode ?? 'apiKey';
        } else {
          delete profile.geminiAuthMode;
        }
        profile.strategy = strategy;
        strategySetting.setDesc(getProviderStrategyDescription(strategy));
        this.invalidateProviderProfileVerification(profile);
        this.debouncedProviderSave();
        this.refreshProvidersTab(profile.id);
      });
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
    const header = section.createDiv({
      cls: 'superpower-inside-provider-model-group-header',
    });
    header.createDiv({
      cls: 'superpower-inside-provider-group-title',
      text: t('providerGeneralModels'),
    });
    const toolbar = header.createDiv({ cls: 'superpower-inside-provider-model-actions' });
    const fetchButton = toolbar.createEl('button', {
      cls: 'superpower-inside-provider-model-fetch-btn',
      attr: { type: 'button', 'aria-label': t('fetchModels'), title: t('fetchModels') },
    });
    setIcon(fetchButton, 'download');
    fetchButton.createSpan({ text: t('fetchModels') });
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
    const addRow = manual.content.createDiv({ cls: 'superpower-inside-provider-model-add-row' });
    const input = addRow.createEl('input', {
      type: 'text',
      placeholder: 'gpt-4o-mini',
      cls: 'superpower-inside-provider-model-add-input',
      attr: {
        'aria-label': t('providerChatModelId'),
      },
    });
    const addButton = addRow.createEl('button', {
      cls: 'superpower-inside-provider-model-add-btn',
      attr: {
        type: 'button',
        'aria-label': t('providerAddGeneralModel'),
        title: t('providerAddGeneralModel'),
      },
    });
    setIcon(addButton, 'plus');
    const updateAddButtonState = (): void => {
      addButton.disabled = !input.value.trim();
    };
    const addModel = (): void => {
      const id = input.value.trim();
      if (!id) return;
      profile.models = upsertProviderProfileModel(
        profile.models,
        createProviderModel(id),
      );
      input.value = '';
      this.debouncedProviderSave();
      this.refreshProvidersTab(profile.id);
    };
    addButton.addEventListener('click', addModel);
    input.addEventListener('input', updateAddButtonState);
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !input.value.trim()) return;
      event.preventDefault();
      addModel();
    });
    updateAddButtonState();
    const list = section.createDiv({
      cls: 'superpower-inside-settings-model-list superpower-inside-provider-model-list',
    });
    const models = profile.models.filter((model) => model.kind === 'general');
    if (models.length === 0) {
      list.createDiv({
        cls: 'superpower-inside-provider-empty-models',
        text: t('providerNoModelsAdded'),
      });
      return;
    }
    for (const model of models) {
      const item = list.createDiv({ cls: 'superpower-inside-settings-model-item' });
      item.createSpan({ cls: 'superpower-inside-provider-model-name', text: model.id });
      if (showsProviderModelApiFormat(profile.strategy)) {
        const format = resolveAutomaticProviderApiFormat(profile.strategy, profile.baseUrl, model);
        if (format) {
          item.createSpan({
            cls: 'superpower-inside-provider-model-format',
            text: getProviderApiFormatLabel(format),
          });
        }
      }
      const capabilityRow = item.createSpan({
        cls: 'superpower-inside-provider-model-capabilities',
      });
      const status = model.verification.chatStatus;
      capabilityRow.createSpan({
        cls: `superpower-inside-provider-model-capability is-${status}`,
        text: this.getCapabilityLabel(status),
      });
      const actions = item.createSpan({ cls: 'superpower-inside-provider-model-actions' });
      const verifyButton = actions.createEl('button', {
        cls: 'superpower-inside-provider-model-action-btn',
        attr: {
          type: 'button',
          'aria-label': t('providerTestChatModel'),
          title: t('providerTestChatModel'),
        },
      });
      setIcon(verifyButton, 'sparkles');
      verifyButton.createSpan({ text: t('settingsTestModel') });
      if (model.verification.lastCheckedAt)
        item.createSpan({
          cls: 'superpower-inside-provider-model-checked',
          text: t('settingsLastChecked', {
            time: new Date(model.verification.lastCheckedAt).toLocaleString(),
          }),
        });
      if (model.verification.lastError)
        item.createDiv({
          cls: 'superpower-inside-settings-input-feedback',
          text: model.verification.lastError,
        });
      verifyButton.addEventListener('click', () => {
        void this.verifyProviderProfileModel(profile, model.id, verifyButton, statusEl);
      });
      const removeButton = actions.createEl('button', {
        cls: 'superpower-inside-provider-model-action-btn',
        attr: {
          type: 'button',
          'aria-label': t('providerRemoveModel'),
          title: t('providerRemoveModel'),
        },
      });
      setIcon(removeButton, 'x');
      removeButton.setAttribute('aria-label', t('settingsRemoveNamed', { name: model.id }));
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
          const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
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
          const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
          if (!saved.success) throw new Error(t('settingsApplyFailed'));
          statusEl.setText(t('providerImportAdded', { v0: modelIds.length }));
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
        const saved = await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false });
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
      return t('ragIndexerEnableProvider', {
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
    this.createSettingsStatusRow(containerEl, {
      label: t('mcpConnectionHealth'),
      value: `${connectedCount}/${totalCount}`,
      statusLabel: overallLabel,
      detail:
        totalCount === 0
          ? t('mcpStatusNoServersDetail')
          : t('mcpStatusSummaryDetail', { connected: connectedCount, total: totalCount }),
      tone: overallTone,
    });
    const reconnectSetting = new Setting(containerEl)
      .setName(t('mcpReconnect'))
      .setDesc(t('mcpReconnectDesc'));
    let refreshBtn: HTMLButtonElement | null = null;
    reconnectSetting.addButton((button) => {
      button.setButtonText(t('mcpReconnect'));
      if (overallTone === 'danger' || state === 'partial-error') button.setCta();
      button.setDisabled(totalCount === 0 || state === 'connecting');
      refreshBtn = button.buttonEl;
    });
    if (!refreshBtn) return;
    this.mcpStatusRefresh = new RefreshAction({
      action: async (_signal) => {
        if (plugin.reconnectMCP) {
          const errors = await plugin.reconnectMCP();
          containerEl.empty();
          this.renderMCPStatus(containerEl);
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
    if (totalCount > 0) {
      const list = containerEl.createDiv({ cls: 'superpower-inside-settings-status-list' });
      for (const server of servers) {
        let status: MCPServerConnectionStatus = 'disconnected';
        if (registry) {
          status = registry.getConnectionStatus(server.name);
        }
        const labelText =
          status === 'connected'
            ? t('mcpStatusConnected')
            : status === 'connecting'
              ? t('mcpStatusConnecting')
              : status === 'error'
                ? t('mcpStatusError')
                : t('mcpStatusDisconnected');
        const error = registry?.getLastError(server.name);
        this.createSettingsStatusRow(list, {
          label: server.name,
          value: server.url ?? server.command,
          statusLabel: labelText,
          detail: error ?? t('mcpStatusServerDetail'),
          tone:
            status === 'connected'
              ? 'success'
              : status === 'error'
                ? 'danger'
                : status === 'connecting'
                  ? 'warning'
                  : 'neutral',
        });
      }
    }
  }
  private unregisterMcpStatusEvent(): void {
    if (!this.mcpStatusEventRef) return;
    this.app.workspace.offref(this.mcpStatusEventRef);
    this.mcpStatusEventRef = null;
  }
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