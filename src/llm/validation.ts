import { requestUrl } from 'obsidian';
import { t } from '../i18n';
import type {
  CustomOpenAIProviderConfig,
  ProviderApiFormat,
  ProviderConfig,
  ProviderStrategyKey,
} from '../settings';
import {
  COMMAND_CODE_DEFAULT_BASE_URL,
  buildCommandCodeModelsUrl,
  buildOpenCodeModelsUrl,
  buildOpenCodeSessionHeaders,
  inferProviderApiFormatFromBaseUrl,
  isLocalOllamaBaseUrl,
  normalizeGeminiApiRoot,
  normalizeOpenCodeBaseUrl,
  normalizeProviderApiFormat,
  normalizeProviderApiRoot,
} from './provider-api-format';
import {
  LLMProviderHttpError,
  ResponsesStreamError,
  createProvider,
  createProviderForStrategy,
  type LLMProvider,
  type ProviderKey,
  type StreamChunk,
} from './providers';
import { planProviderModelDetailsRust } from '../core/rust-core';
import { googleGeminiOAuth } from './google-gemini-oauth';

export interface ProviderModelInfo {
  maxInputTokens?: number;
  id: string;
  name?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  apiFormat?: ProviderApiFormat;
  supportedApiFormats?: ProviderApiFormat[];
}

export type ProviderValidationFailureKind =
  | 'auth'
  | 'model'
  | 'rate-limit'
  | 'server'
  | 'network'
  | 'invalid-response'
  | 'configuration'
  | 'unknown';

export interface ValidationResult {
  valid: boolean;
  models: string[];
  error?: string;
  failureKind?: ProviderValidationFailureKind;
  modelDetails?: ProviderModelInfo[];
}

/** 일시적인 한도·서버·네트워크 실패는 모델 자체의 실패로 확정하지 않습니다. */
export function isTransientProviderValidationFailure(
  kind: ProviderValidationFailureKind | undefined,
): boolean {
  return kind === 'rate-limit' || kind === 'server' || kind === 'network';
}

export interface ProviderConnectionValidator {
  fetchModels(): Promise<ValidationResult>;
  validateConnection(): Promise<ValidationResult>;
}

export type ProviderValidationKey =
  ProviderKey | 'customOpenAI' | 'openAIChatGPT' | 'opencode' | 'commandCode' | 'gemini';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const OLLAMA_LOCAL_BASE_URL = 'http://localhost:11434';
const OLLAMA_CLOUD_BASE_URL = 'https://ollama.com';
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_FALLBACK_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro',
  'gemini-3-flash',
];

function normalizeOllamaBaseUrl(baseUrl: string): string {
  let url = baseUrl.trim().replace(/\/+$/, '');
  if (url.endsWith('/api')) {
    url = url.slice(0, -4);
  }
  return url.replace(/\/+$/, '');
}

export function normalizeOpenAICompatibleBaseUrl(baseUrl: string): string {
  let url = baseUrl.trim().replace(/\/+$/, '');
  if (url.endsWith('/chat/completions')) {
    url = url.slice(0, -17);
  }
  if (url.endsWith('/models')) {
    url = url.slice(0, -7);
  }
  if (!url.endsWith('/v1')) {
    url = `${url}/v1`;
  }
  return url.replace(/\/+$/, '');
}

function getFixedProviderBaseUrl(key: ProviderKey): string {
  switch (key) {
    case 'openai':
      return OPENAI_BASE_URL;
    case 'claude':
      return ANTHROPIC_BASE_URL;
    case 'ollama':
      return OLLAMA_LOCAL_BASE_URL;
    case 'ollamaCloud':
      return OLLAMA_CLOUD_BASE_URL;
    case 'openRouter':
      return OPENROUTER_BASE_URL;
    default:
      throw new Error(t('validationUnknownProvider'));
  }
}

function classifyHttpError(status: number, bodyText: string): string {
  if (status === 401 || status === 403) {
    return t('apiKeyUnauthorizedError', { status });
  }
  if (status === 404) {
    return t('endpointOrModelNotFoundError', { status });
  }
  if (status === 429) {
    return t('providerRateLimitedError');
  }
  if (status >= 500) {
    return t('serverStatusError', { status });
  }
  return t('apiStatusError', { status, body: bodyText });
}

function failureKindForStatus(status: number): ProviderValidationFailureKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 400 || status === 404 || status === 422) return 'model';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'server';
  return 'unknown';
}

function classifyFetchError(
  err: unknown,
  fallbackKind: ProviderValidationFailureKind = 'unknown',
): { error: string; failureKind: ProviderValidationFailureKind } {
  if (err instanceof LLMProviderHttpError) {
    return {
      error: classifyHttpError(err.status, err.message),
      failureKind: failureKindForStatus(err.status),
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (
    msg.includes('ECONNREFUSED') ||
    msg.includes('ENOTFOUND') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError') ||
    msg.includes('fetch failed')
  ) {
    return { error: t('connectionFailedNoServer'), failureKind: 'network' };
  }
  return { error: msg, failureKind: fallbackKind };
}

function failureResult(status: number, bodyText: string, customHint = false): ValidationResult {
  const error = classifyHttpError(status, bodyText);
  return {
    valid: false,
    models: [],
    error: customHint ? withCustomProviderHint(error) : error,
    failureKind: failureKindForStatus(status),
  };
}

function buildBearerHeaders(apiKey: string): Record<string, string> {
  return apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {};
}

function getResponseText(text: unknown): string {
  return typeof text === 'string' ? text : String(text);
}

function withCustomProviderHint(error: string): string {
  return t('customProviderBaseUrlHint', { error });
}

export async function fetchOllamaModelInfo(
  key: 'ollama' | 'ollamaCloud',
  config: ProviderConfig | CustomOpenAIProviderConfig,
  model: string,
): Promise<ProviderModelInfo | undefined> {
  const baseUrl = normalizeOllamaBaseUrl(config.baseUrl?.trim() || getFixedProviderBaseUrl(key));
  const response = await requestUrl({
    url: `${baseUrl}/api/show`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(!isLocalOllamaBaseUrl(baseUrl) ? buildBearerHeaders(config.apiKey) : {}),
    },
    body: JSON.stringify({ model }),
    throw: false,
  });
  if (response.status >= 400) return undefined;
  return planProviderModelDetailsRust('ollama', {
    ...(response.json as Record<string, unknown>),
    id: model,
  })?.[0];
}

/** 목록의 페이지 수와 무관하게 선택한 Claude 모델 자체의 한도를 조회한다. */
export async function fetchAnthropicModelInfo(
  config: ProviderConfig | CustomOpenAIProviderConfig,
  model: string,
): Promise<ProviderModelInfo | undefined> {
  const baseUrl = config.baseUrl?.trim()
    ? normalizeProviderApiRoot(config.baseUrl)
    : ANTHROPIC_BASE_URL;
  const response = await requestUrl({
    url: `${baseUrl}/models/${encodeURIComponent(model)}`,
    method: 'GET',
    headers: { 'x-api-key': config.apiKey.trim(), 'anthropic-version': '2023-06-01' },
    throw: false,
  });
  if (response.status >= 400) return undefined;
  return planProviderModelDetailsRust('claude', { data: [response.json] })?.find(
    (detail) => detail.id === model,
  );
}

function parseModelListDetails(
  options: Pick<ModelListValidatorOptions, 'isOpenRouter'>,
  payload: unknown,
): ProviderModelInfo[] {
  if (options.isOpenRouter) return planProviderModelDetailsRust('openRouter', payload) ?? [];
  const raw =
    typeof payload === 'object' && payload !== null
      ? (payload as { models?: unknown; data?: unknown })
      : null;
  if (raw && Array.isArray(raw.models) && !Array.isArray(raw.data)) {
    const gemini = planProviderModelDetailsRust('gemini', payload);
    if (gemini && gemini.length > 0) return gemini;
  }
  return planProviderModelDetailsRust('openai', payload) ?? [];
}

interface ModelListValidatorOptions {
  baseUrl: string;
  isCustom?: boolean;
  isOpenRouter?: boolean;
  modelsUrl?: string;
  extraHeaders?: Record<string, string>;
}

class OpenAICompatibleValidator implements ProviderConnectionValidator {
  constructor(
    private readonly config: ProviderConfig | CustomOpenAIProviderConfig,
    private readonly options: ModelListValidatorOptions,
  ) {}

  async fetchModels(): Promise<ValidationResult> {
    try {
      const res = await requestUrl({
        url: this.options.modelsUrl ?? `${this.options.baseUrl}/models`,
        method: 'GET',
        headers: { ...buildBearerHeaders(this.config.apiKey), ...this.options.extraHeaders },
        throw: false,
      });
      if (res.status >= 400) {
        return failureResult(res.status, getResponseText(res.text), this.options.isCustom);
      }

      const modelDetails = parseModelListDetails(this.options, res.json);
      return { valid: true, models: modelDetails.map((model) => model.id), modelDetails };
    } catch (err) {
      return { valid: false, models: [], ...classifyFetchError(err) };
    }
  }

  async validateConnection(): Promise<ValidationResult> {
    return this.fetchModels();
  }
}

class GeminiValidator implements ProviderConnectionValidator {
  constructor(
    private readonly config: ProviderConfig | CustomOpenAIProviderConfig,
    private readonly profileId: string,
  ) {}

  private async auth(): Promise<{ headers: Record<string, string>; projectId?: string }> {
    if (this.config.geminiAuthMode === 'oauth') {
      const credentials = await googleGeminiOAuth.credentials(this.profileId);
      return {
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
        projectId: credentials.projectId,
      };
    }
    return this.config.apiKey.trim()
      ? { headers: { 'x-goog-api-key': this.config.apiKey.trim() } }
      : { headers: {} };
  }

  async fetchModels(): Promise<ValidationResult> {
    try {
      const auth = await this.auth();
      const res = await requestUrl({
        url: `${normalizeGeminiApiRoot(this.config.baseUrl?.trim() || GEMINI_BASE_URL)}/models`,
        method: 'GET',
        headers: auth.headers,
        throw: false,
      });
      if (res.status >= 400) {
        return this.config.geminiAuthMode === 'oauth'
          ? {
              valid: true,
              models: GEMINI_FALLBACK_MODELS,
              modelDetails: GEMINI_FALLBACK_MODELS.map((id) => ({ id })),
            }
          : failureResult(res.status, getResponseText(res.text));
      }
      const modelDetails = planProviderModelDetailsRust('gemini', res.json) ?? [];
      return { valid: true, models: modelDetails.map((model) => model.id), modelDetails };
    } catch (err) {
      return { valid: false, models: [], ...classifyFetchError(err) };
    }
  }

  async validateConnection(): Promise<ValidationResult> {
    return this.fetchModels();
  }
}

class AnthropicValidator implements ProviderConnectionValidator {
  constructor(
    private readonly config: ProviderConfig | CustomOpenAIProviderConfig,
    private readonly baseUrl = ANTHROPIC_BASE_URL,
  ) {}

  async fetchModels(): Promise<ValidationResult> {
    try {
      const res = await requestUrl({
        url: `${this.baseUrl}/models`,
        method: 'GET',
        headers: {
          'x-api-key': this.config.apiKey,
          'anthropic-version': '2023-06-01',
        },
        throw: false,
      });
      if (res.status >= 400) {
        return failureResult(res.status, getResponseText(res.text));
      }
      const modelDetails = planProviderModelDetailsRust('claude', res.json) ?? [];
      return { valid: true, models: modelDetails.map((model) => model.id), modelDetails };
    } catch (err) {
      return { valid: false, models: [], ...classifyFetchError(err) };
    }
  }

  async validateConnection(): Promise<ValidationResult> {
    return this.fetchModels();
  }
}

class OllamaValidator implements ProviderConnectionValidator {
  private readonly normalizedBaseUrl: string;

  constructor(
    private readonly config: ProviderConfig | CustomOpenAIProviderConfig,
    baseUrl: string,
    private readonly usesApiKey: boolean,
  ) {
    this.normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl);
  }

  async fetchModels(): Promise<ValidationResult> {
    try {
      const res = await requestUrl({
        url: `${this.normalizedBaseUrl}/api/tags`,
        method: 'GET',
        headers: this.usesApiKey ? buildBearerHeaders(this.config.apiKey) : {},
        throw: false,
      });
      if (res.status >= 400) {
        return failureResult(res.status, getResponseText(res.text));
      }
      const data = (res.json as { models?: Array<{ name: string }> }) ?? { models: [] };
      const models = (data.models?.map((model) => model.name) ?? []).sort((a, b) =>
        a.localeCompare(b),
      );
      return { valid: true, models, modelDetails: models.map((id) => ({ id })) };
    } catch (err) {
      return { valid: false, models: [], ...classifyFetchError(err) };
    }
  }

  async validateConnection(): Promise<ValidationResult> {
    return this.fetchModels();
  }
}

function createProviderValidator(
  key: ProviderValidationKey | ProviderStrategyKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
): ProviderConnectionValidator | null {
  if (key === 'openAIChatGPT') {
    return {
      fetchModels: async () => {
        try {
          const { fetchChatGPTModelDetails } = await import('./chatgpt-provider');
          const modelDetails = await fetchChatGPTModelDetails(config.id ?? 'profile');
          return {
            valid: true,
            models: modelDetails.map((model) => model.id),
            modelDetails,
          };
        } catch (error) {
          return {
            valid: false,
            models: [],
            ...classifyFetchError(error, 'auth'),
          };
        }
      },
      validateConnection: async () => {
        return fetchProviderModels('openAIChatGPT', config);
      },
    };
  }
  if (key === 'gemini') {
    return new GeminiValidator(config, config.id ?? 'profile');
  }
  if (key === 'claude') {
    return new AnthropicValidator(
      config,
      config.baseUrl?.trim() ? normalizeProviderApiRoot(config.baseUrl) : ANTHROPIC_BASE_URL,
    );
  }
  if (key === 'ollama' || key === 'ollamaCloud') {
    const baseUrl =
      key === 'ollamaCloud'
        ? OLLAMA_CLOUD_BASE_URL
        : config.baseUrl?.trim() || OLLAMA_LOCAL_BASE_URL;
    return new OllamaValidator(config, baseUrl, !isLocalOllamaBaseUrl(baseUrl));
  }
  if (key === 'opencode') {
    return new OpenAICompatibleValidator(config, {
      baseUrl: normalizeOpenCodeBaseUrl(config.baseUrl),
      modelsUrl: buildOpenCodeModelsUrl(config.baseUrl),
      extraHeaders: buildOpenCodeSessionHeaders(config.id),
    });
  }
  if (key === 'commandCode') {
    return new OpenAICompatibleValidator(config, {
      baseUrl: normalizeProviderApiRoot(config.baseUrl?.trim() || COMMAND_CODE_DEFAULT_BASE_URL),
      modelsUrl: buildCommandCodeModelsUrl(config.baseUrl),
    });
  }
  if (key === 'openRouter') {
    return new OpenAICompatibleValidator(config, {
      baseUrl: config.baseUrl?.trim()
        ? normalizeProviderApiRoot(config.baseUrl)
        : OPENROUTER_BASE_URL,
      isOpenRouter: true,
    });
  }
  if (key === 'customOpenAI' || key === 'openAICompatible') {
    if (!config.baseUrl?.trim()) {
      return null;
    }
    const format =
      normalizeProviderApiFormat(config.apiFormat) ??
      inferProviderApiFormatFromBaseUrl(config.baseUrl) ??
      'chat';
    return new OpenAICompatibleValidator(config, {
      baseUrl:
        format === 'gemini'
          ? normalizeGeminiApiRoot(config.baseUrl)
          : normalizeProviderApiRoot(config.baseUrl),
      isCustom: true,
    });
  }
  if (key === 'openai') {
    return new OpenAICompatibleValidator(config, {
      baseUrl: config.baseUrl?.trim() ? normalizeProviderApiRoot(config.baseUrl) : OPENAI_BASE_URL,
    });
  }
  return null;
}

const VALIDATION_PROMPT = 'ping';

function createValidationProvider(
  key: ProviderValidationKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
  modelId: string,
): LLMProvider | null {
  const id = config.id?.trim() || 'profile';
  switch (key) {
    case 'openAIChatGPT':
    case 'gemini':
    case 'opencode':
    case 'commandCode':
      return createProviderForStrategy(key, { ...config, id }, modelId, id);
    case 'customOpenAI': {
      if (!config.baseUrl?.trim()) return null;
      const custom = config as Partial<CustomOpenAIProviderConfig>;
      return createProviderForStrategy(
        'openAICompatible',
        {
          ...config,
          id,
          name: custom.name?.trim() || 'Custom endpoint',
          useRequestUrl: custom.useRequestUrl ?? true,
        },
        modelId,
        id,
      );
    }
    default:
      return createProvider(key, config, modelId);
  }
}

function missingValidatorResult(key: ProviderValidationKey): ValidationResult {
  return {
    valid: false,
    models: [],
    error:
      key === 'customOpenAI' ? t('customProviderBaseUrlRequired') : t('validationUnknownProvider'),
    failureKind: 'configuration',
  };
}

export async function fetchProviderModels(
  key: ProviderValidationKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
): Promise<ValidationResult> {
  const validator = createProviderValidator(key, config);
  return validator ? validator.fetchModels() : missingValidatorResult(key);
}

export async function fetchProviderModelsForStrategy(
  key: ProviderStrategyKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
): Promise<ValidationResult> {
  return fetchProviderModels(key === 'openAICompatible' ? 'customOpenAI' : key, config);
}

export async function validateProviderConnection(
  key: ProviderValidationKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
): Promise<ValidationResult> {
  const validator = createProviderValidator(key, config);
  return validator ? validator.validateConnection() : missingValidatorResult(key);
}

export async function testProviderGeneration(
  key: ProviderValidationKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
  modelId: string,
): Promise<ValidationResult> {
  let provider: LLMProvider | null;
  try {
    provider = createValidationProvider(key, config, modelId);
  } catch (err) {
    return { valid: false, models: [], ...classifyFetchError(err, 'configuration') };
  }
  if (!provider) return missingValidatorResult(key);

  let sawOutput = false;
  try {
    await provider.streamChat(
      [{ role: 'user', content: VALIDATION_PROMPT }],
      (chunk: StreamChunk) => {
        if (chunk.content || chunk.reasoning) sawOutput = true;
      },
      0,
      undefined,
      { maxOutputTokens: 16, toolChoice: 'none' },
    );
  } catch (err) {
    if (err instanceof ResponsesStreamError && err.kind === 'incomplete') {
      if (sawOutput) return { valid: true, models: [modelId] };
      return {
        valid: false,
        models: [],
        error: err.message || t('providerGenerationEmptyResponse'),
        failureKind: 'invalid-response',
      };
    }
    return { valid: false, models: [], ...classifyFetchError(err, 'invalid-response') };
  }
  if (!sawOutput) {
    return {
      valid: false,
      models: [],
      error: t('providerGenerationEmptyResponse'),
      failureKind: 'invalid-response',
    };
  }
  return { valid: true, models: [modelId] };
}

export async function testProviderGenerationForStrategy(
  key: ProviderStrategyKey,
  config: ProviderConfig | CustomOpenAIProviderConfig,
  modelId: string,
): Promise<ValidationResult> {
  return testProviderGeneration(key === 'openAICompatible' ? 'customOpenAI' : key, config, modelId);
}
