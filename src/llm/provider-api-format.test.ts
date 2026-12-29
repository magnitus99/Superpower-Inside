import { describe, expect, it } from 'vitest';
import type { ProviderModelConfig } from '../settings';
import {
  buildCommandCodeEndpoint,
  buildCommandCodeModelsUrl,
  buildCommandCodeSessionHeaders,
  buildOpenCodeEndpoint,
  buildOpenCodeModelsUrl,
  buildOpenCodeSessionHeaders,
  buildProviderApiEndpoint,
  COMMAND_CODE_DEFAULT_BASE_URL,
  deriveProviderSessionId,
  inferCommandCodeApiFormat,
  inferProviderApiFormatFromBaseUrl,
  normalizeOpenCodeBaseUrl,
  normalizeProviderSessionId,
  resolveAutomaticProviderApiFormat,
  resolveOpenCodePlan,
  normalizeProviderApiRoot,
  providerStrategyUsesEditableBaseUrl,
  showsProviderModelApiFormat,
} from './provider-api-format';

function model(overrides: Partial<ProviderModelConfig> = {}): ProviderModelConfig {
  return {
    id: 'model',
    kind: 'general',
    verification: { chatStatus: 'unknown' },
    ...overrides,
  };
}

describe('provider API 형식과 endpoint 정규화', () => {
  it('API 루트와 형식별 경로를 만든다', () => {
    expect(normalizeProviderApiRoot('https://api.commandcode.ai/provider/v1/messages')).toBe(
      'https://api.commandcode.ai/provider/v1',
    );
    expect(buildProviderApiEndpoint('https://example.com', 'chat')).toBe(
      'https://example.com/v1/chat/completions',
    );
    expect(buildProviderApiEndpoint('https://example.com/v1/', 'responses')).toBe(
      'https://example.com/v1/responses',
    );
    expect(buildProviderApiEndpoint('https://example.com/v1', 'messages')).toBe(
      'https://example.com/v1/messages',
    );
    expect(buildProviderApiEndpoint('https://example.com/v1beta', 'gemini', 'gemini-x', true)).toBe(
      'https://example.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse',
    );
  });

  it('OpenCode Go와 일반 base URL을 형식별 endpoint로 바꾼다', () => {
    expect(normalizeOpenCodeBaseUrl('https://opencode.ai/zen/v1')).toBe(
      'https://opencode.ai/inference',
    );
    expect(buildOpenCodeEndpoint('https://opencode.ai/inference/go', 'chat')).toBe(
      'https://opencode.ai/inference/go/openai/v1/chat/completions',
    );
    expect(buildOpenCodeEndpoint(undefined, 'responses')).toBe(
      'https://opencode.ai/inference/openai/v1/responses',
    );
    expect(buildOpenCodeModelsUrl('https://opencode.ai/inference')).toBe(
      'https://opencode.ai/inference/v1/models',
    );
    expect(buildOpenCodeEndpoint('https://opencode.ai/inference/go', 'gemini', 'gemini-x')).toBe(
      'https://opencode.ai/inference/go/google/v1beta/models/gemini-x:generateContent',
    );
    // Go/Go Plus keys also use the older Zen Go base from the OpenCode CLI.
    expect(normalizeOpenCodeBaseUrl('https://opencode.ai/zen/go/v1')).toBe(
      'https://opencode.ai/inference/go',
    );
    expect(normalizeOpenCodeBaseUrl('https://opencode.ai/inference/go/v1')).toBe(
      'https://opencode.ai/inference/go',
    );
    expect(buildOpenCodeModelsUrl('https://opencode.ai/zen/go/v1')).toBe(
      'https://opencode.ai/inference/go/v1/models',
    );
    expect(buildOpenCodeEndpoint('https://opencode.ai/zen/go/v1', 'chat')).toBe(
      'https://opencode.ai/inference/go/openai/v1/chat/completions',
    );
  });

  it('OpenCode base URL은 Zen·Go 두 플랜으로만 정규화한다', () => {
    expect(resolveOpenCodePlan(undefined)).toBe('zen');
    expect(resolveOpenCodePlan('https://opencode.ai/inference')).toBe('zen');
    expect(resolveOpenCodePlan('https://opencode.ai/inference/go')).toBe('go');
    expect(resolveOpenCodePlan('https://opencode.ai/zen/go/v1')).toBe('go');
    expect(resolveOpenCodePlan('https://proxy.example/v1')).toBe('zen');
  });

  it('ChatGPT OAuth와 OpenCode 플랜은 base URL을 직접 편집하지 않는다', () => {
    for (const strategy of [
      'gemini',
      'claude',
      'ollama',
      'openRouter',
      'openai',
      'commandCode',
      'openAICompatible',
    ] as const) {
      expect(providerStrategyUsesEditableBaseUrl(strategy)).toBe(true);
    }
    expect(providerStrategyUsesEditableBaseUrl('openAIChatGPT')).toBe(false);
    expect(providerStrategyUsesEditableBaseUrl('opencode')).toBe(false);
  });

  it('Command Code 형식별 endpoint와 모델 목록 주소를 만든다', () => {
    expect(buildCommandCodeEndpoint(undefined, 'chat')).toBe(
      'https://api.commandcode.ai/provider/v1/chat/completions',
    );
    expect(buildCommandCodeEndpoint(COMMAND_CODE_DEFAULT_BASE_URL, 'responses')).toBe(
      'https://api.commandcode.ai/provider/v1/responses',
    );
    expect(buildCommandCodeEndpoint('https://api.commandcode.ai/provider', 'messages')).toBe(
      'https://api.commandcode.ai/provider/v1/messages',
    );
    expect(
      buildCommandCodeEndpoint('https://api.commandcode.ai/provider/v1/messages', 'chat'),
    ).toBe('https://api.commandcode.ai/provider/v1/chat/completions');
    expect(buildCommandCodeModelsUrl(undefined)).toBe(
      'https://api.commandcode.ai/provider/v1/models',
    );
    expect(inferCommandCodeApiFormat('claude-sonnet-5-5')).toBe('messages');
    expect(inferCommandCodeApiFormat('anthropic/claude-sonnet-5-5')).toBe('messages');
    expect(inferCommandCodeApiFormat('gpt-6-sol')).toBe('chat');
    expect(inferCommandCodeApiFormat('deepseek/deepseek-v4-flash')).toBe('chat');
  });

  it('대화 세션 ID를 출력 가능한 ASCII로 정규화하고 제공자 헤더에 반영한다', () => {
    expect(normalizeProviderSessionId('  a\u0000b\n유니코드  ')).toBe('ab');
    expect(normalizeProviderSessionId('x'.repeat(300))).toHaveLength(256);
    expect(normalizeProviderSessionId('   ')).toBe('superpower-inside');
    expect(buildCommandCodeSessionHeaders('conv-1')).toEqual({
      'CommandCode-Session-Id': 'conv-1',
    });
    expect(buildOpenCodeSessionHeaders('conv-1')).toEqual({
      'x-opencode-session': 'ses_conv-1',
    });
    const stored = deriveProviderSessionId('Chats/one.md');
    expect(stored).toMatch(/^spi-chat-[0-9a-f]{16}$/);
    expect(deriveProviderSessionId('Chats/one.md')).toBe(stored);
    expect(deriveProviderSessionId('Chats/two.md')).not.toBe(stored);
    expect(deriveProviderSessionId('Chats/한글.md')).toMatch(/^spi-chat-[0-9a-f]{16}$/);
    const fresh = deriveProviderSessionId();
    expect(fresh).toMatch(/^spi-[A-Za-z0-9-]+$/);
    expect(deriveProviderSessionId()).not.toBe(fresh);
  });

  it('provider와 모델 선언으로 API 형식을 자동 선택한다', () => {
    expect(
      resolveAutomaticProviderApiFormat('opencode', 'https://opencode.ai/inference', model()),
    ).toBe('responses');
    expect(
      resolveAutomaticProviderApiFormat(
        'openRouter',
        undefined,
        model({ supportedApiFormats: ['messages'] }),
      ),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat(
        'openAICompatible',
        'https://api.commandcode.ai/provider/v1',
        model({ supportedApiFormats: ['chat', 'responses'] }),
      ),
    ).toBe('responses');
    expect(
      resolveAutomaticProviderApiFormat(
        'openAICompatible',
        'https://api.commandcode.ai/provider/v1',
        model({ supportedApiFormats: ['messages'] }),
      ),
    ).toBe('messages');
    expect(
      resolveAutomaticProviderApiFormat(
        'openAICompatible',
        'https://api.commandcode.ai/provider/v1/messages',
        model(),
      ),
    ).toBe('messages');
    expect(
      resolveAutomaticProviderApiFormat('openAICompatible', 'https://example.com/v1', model()),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat('commandCode', COMMAND_CODE_DEFAULT_BASE_URL, model()),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'claude-sonnet-5-5' }),
      ),
    ).toBe('messages');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'gpt-6-sol', supportedApiFormats: ['responses', 'chat'] }),
      ),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({
          id: 'deepseek/deepseek-v4-flash',
          supportedApiFormats: ['chat', 'responses', 'messages'],
        }),
      ),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'deepseek/deepseek-v4-flash', supportedApiFormats: ['responses', 'chat'] }),
      ),
    ).toBe('chat');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'claude-sonnet-5-5', supportedApiFormats: ['responses', 'chat', 'messages'] }),
      ),
    ).toBe('messages');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'gpt-6-sol', supportedApiFormats: ['responses'] }),
      ),
    ).toBe('responses');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        COMMAND_CODE_DEFAULT_BASE_URL,
        model({ id: 'deepseek/deepseek-v4-flash', apiFormat: 'responses' }),
      ),
    ).toBe('responses');
    expect(
      resolveAutomaticProviderApiFormat(
        'commandCode',
        `${COMMAND_CODE_DEFAULT_BASE_URL}/messages`,
        model({ id: 'gpt-6-sol' }),
      ),
    ).toBe('messages');
    expect(resolveAutomaticProviderApiFormat('claude', undefined, model())).toBe('messages');
    expect(resolveAutomaticProviderApiFormat('gemini', undefined, model())).toBe('gemini');
    expect(inferProviderApiFormatFromBaseUrl('https://example.com/v1/responses')).toBe('responses');
    expect(inferProviderApiFormatFromBaseUrl('https://example.com/v1beta')).toBe('gemini');
    expect(showsProviderModelApiFormat('opencode')).toBe(true);
    expect(showsProviderModelApiFormat('commandCode')).toBe(true);
    expect(showsProviderModelApiFormat('openRouter')).toBe(false);
  });
});
