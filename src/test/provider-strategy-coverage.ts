import type { ProviderApiFormat, ProviderStrategyKey } from '../settings';

/** 모든 프로바이더 전략을 타입 수준에서 강제합니다. 새 전략이 추가되면 갱신 전까지 타입 검사가 실패합니다. */
export const PROVIDER_STRATEGY_COVERAGE: Record<ProviderStrategyKey, true> = {
  openai: true,
  claude: true,
  ollama: true,
  ollamaCloud: true,
  openRouter: true,
  openAIChatGPT: true,
  opencode: true,
  commandCode: true,
  openAICompatible: true,
  gemini: true,
};

export const ALL_PROVIDER_STRATEGIES = Object.keys(
  PROVIDER_STRATEGY_COVERAGE,
) as ProviderStrategyKey[];

export const PROVIDER_WIRE_FORMATS = ['chat', 'responses', 'messages', 'gemini', 'ollama'] as const;
export type ProviderWireFormat = (typeof PROVIDER_WIRE_FORMATS)[number];

export interface ProviderWireCase {
  name: string;
  strategy: ProviderStrategyKey;
  format: ProviderWireFormat;
  model: string;
  apiKey: string;
  baseUrl?: string;
  supportedFormats?: ProviderApiFormat[];
}

export const COMMAND_CODE_BASE_URL = 'https://api.commandcode.ai/provider/v1';

function caseEntry(
  strategy: ProviderStrategyKey,
  format: ProviderWireFormat,
  model: string,
  apiKey: string,
  options: { baseUrl?: string; supportedFormats?: ProviderApiFormat[] } = {},
): ProviderWireCase {
  return {
    name: `${strategy}·${format}`,
    strategy,
    format,
    model,
    apiKey,
    ...options,
  };
}

/** 모든 제공자 전략과 지원 wire 형식 조합입니다. */
export const PROVIDER_WIRE_CASES: readonly ProviderWireCase[] = [
  caseEntry('openai', 'chat', 'gpt-synthetic', 'test-key', { baseUrl: 'https://api.openai.com' }),
  caseEntry('openRouter', 'chat', 'openrouter/auto', 'test-key', {
    baseUrl: 'https://openrouter.ai/api',
  }),
  caseEntry('claude', 'messages', 'claude-synthetic', 'test-key', {
    baseUrl: 'https://api.anthropic.com',
  }),
  caseEntry('ollama', 'ollama', 'llama-synthetic', '', { baseUrl: 'http://localhost:11434' }),
  caseEntry('ollamaCloud', 'ollama', 'llama-synthetic-cloud', 'ollama-cloud-key'),
  caseEntry('openAIChatGPT', 'responses', 'chatgpt-synthetic', ''),
  caseEntry('gemini', 'gemini', 'gemini-synthetic', 'AIza-test', {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  }),
  caseEntry('commandCode', 'chat', 'deepseek/deepseek-v4-flash-fast', 'user_test', {
    baseUrl: COMMAND_CODE_BASE_URL,
    supportedFormats: ['chat'],
  }),
  caseEntry('commandCode', 'responses', 'gpt-6-sol', 'user_test', {
    baseUrl: COMMAND_CODE_BASE_URL,
    supportedFormats: ['responses'],
  }),
  caseEntry('commandCode', 'messages', 'claude-sonnet-5-5', 'user_test', {
    baseUrl: COMMAND_CODE_BASE_URL,
    supportedFormats: ['messages'],
  }),
  caseEntry('opencode', 'responses', 'gpt-opencode', 'oc_test', {
    supportedFormats: ['responses'],
  }),
  caseEntry('opencode', 'chat', 'chat-opencode', 'oc_test', { supportedFormats: ['chat'] }),
  caseEntry('opencode', 'messages', 'claude-opencode', 'oc_test', {
    supportedFormats: ['messages'],
  }),
  caseEntry('opencode', 'gemini', 'gemini-opencode', 'oc_test', {
    supportedFormats: ['gemini'],
  }),
  caseEntry('openAICompatible', 'chat', 'custom-chat', 'gateway-key', {
    baseUrl: 'https://gateway.example/v1',
    supportedFormats: ['chat'],
  }),
  caseEntry('openAICompatible', 'responses', 'custom-responses', 'gateway-key', {
    baseUrl: 'https://gateway.example/v1',
    supportedFormats: ['responses'],
  }),
  caseEntry('openAICompatible', 'messages', 'custom-messages', 'gateway-key', {
    baseUrl: 'https://gateway.example/v1',
    supportedFormats: ['messages'],
  }),
  caseEntry('openAICompatible', 'gemini', 'gemini-custom', 'gateway-key', {
    baseUrl: 'https://gateway.example/v1beta',
    supportedFormats: ['gemini'],
  }),
];
