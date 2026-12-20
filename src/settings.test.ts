import { connectTestChatGPT } from './test/chatgpt';
import { chatGPTOAuth } from './llm/chatgpt-oauth';
import { DEBUG_TRACE_BUILD_ENABLED } from './debug/build-flags';
import { googleGeminiOAuth } from './llm/google-gemini-oauth';
import { connectTestGemini } from './test/gemini';
import { afterEach, describe, expect, it, vi } from 'vitest';

const modalPromptMocks = vi.hoisted(() => ({
  confirmWithModal: vi.fn(() => Promise.resolve(true)),
  promptWithModal: vi.fn(),
}));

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

vi.mock('./utils/modal-prompts', () => modalPromptMocks);

import {
  getChatFolderExcludeDescription,
  shouldRequireProviderApiKey,
  shouldShowProviderApiKey,
} from './core/settings-display';
import {
  buildSettingsTabs,
  buildMcpJsonEditorValue,
  standardToInternal,
  buildChatModelOptions,
  buildProviderModelRef,
  DEFAULT_SETTINGS,
  getCustomOpenAIProviderDisplayName,
  getProviderProfileDisplayName,
  migrateLegacyProviderProfiles,
  normalizeChatDebugTraceSettings,
  parseProviderModelRef,
  resetProviderProfileVerification,
  resolveProviderProfileTone,
  resolveProviderProfileState,
  getChatProviderStrategies,
  getProviderStrategyDescription,
  getProviderStrategyLabels,
  resolveProviderModelVerification,
  resolveUsableProviderModelRef,
  SuperpowerInsideSettingTab,
  upsertProviderProfileModel,
} from './settings';
import { CONTEXT7_MCP_SERVER_NAME, shouldShowPluginAwareContext7Warning } from './mcp/context7';
import { setLanguage, t } from './i18n';
import { validateMcpJson } from './utils/mcp-json';
import { resolveSettingsLoadData } from './settings-storage';
import { migrateStoredMcpServersRust } from './core/rust-core';
import { OPENCODE_DEFAULT_BASE_URL, OPENCODE_GO_BASE_URL } from './llm/provider-api-format';

describe('프로바이더 모델 제거', () => {
  const setup = () => {
    const profile = {
      id: 'sample',
      name: 'Sample',
      strategy: 'openAI' as const,
      enabled: true,
      apiKey: '',
      models: [
        {
          id: 'chat-sample',
          kind: 'general' as const,
          verification: { chatStatus: 'unknown' as const },
        },
        {
          id: 'second-sample',
          verification: { chatStatus: 'unknown' as const },
        },
      ],
    };
    const plugin = {
      settings: { ...structuredClone(DEFAULT_SETTINGS), providerProfiles: [profile] },
      saveSettings: vi.fn().mockResolvedValue({ success: true }),
      refreshBus: { emit: vi.fn() },
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
    const state = tab as unknown as {
      removeProviderProfileModel(
        target: typeof profile,
        modelId: string,
        button: HTMLButtonElement,
      ): Promise<void>;
      refreshProvidersTab(profileId: string): void;
    };
    const refresh = vi.spyOn(state, 'refreshProvidersTab').mockImplementation(() => {});
    const button = { disabled: false } as HTMLButtonElement;
    modalPromptMocks.confirmWithModal.mockResolvedValue(true);
    return { profile, plugin, state, refresh, button };
  };

  it.each(['chat-sample', 'second-sample'])(
    '확인 후 %s만 제거하고 저장·모델 목록을 갱신한다',
    async (modelId) => {
      const { profile, plugin, state, refresh, button } = setup();
      await state.removeProviderProfileModel(profile, modelId, button);
      expect(profile.models.map((model) => model.id)).toEqual(
        modelId === 'chat-sample' ? ['second-sample'] : ['chat-sample'],
      );
      expect(plugin.saveSettings).toHaveBeenCalledWith({ reinitSearch: true, reinitMcp: false });
      expect(plugin.refreshBus.emit).toHaveBeenCalledWith('models', { status: 'success' });
      expect(refresh).toHaveBeenCalledWith(profile.id);
      expect(button.disabled).toBe(false);
    },
  );

  it('확인을 취소하면 모델과 저장 상태를 보존한다', async () => {
    const { profile, plugin, state, button } = setup();
    const previousModels = profile.models;
    modalPromptMocks.confirmWithModal.mockResolvedValueOnce(false);
    await state.removeProviderProfileModel(profile, 'chat-sample', button);
    expect(profile.models).toBe(previousModels);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(plugin.refreshBus.emit).not.toHaveBeenCalled();
  });

  it.each(['result', 'throw'])(
    '저장 실패(%s) 시 모델을 복원하고 성공 갱신을 하지 않는다',
    async (failure) => {
      const { profile, plugin, state, button } = setup();
      const previousModels = profile.models;
      if (failure === 'result') plugin.saveSettings.mockResolvedValueOnce({ success: false });
      else plugin.saveSettings.mockRejectedValueOnce(new Error('save failed'));
      await state.removeProviderProfileModel(profile, 'chat-sample', button);
      expect(profile.models).toBe(previousModels);
      expect(plugin.refreshBus.emit).not.toHaveBeenCalled();
      expect(button.disabled).toBe(false);
    },
  );
});

it('모델 한도는 설정 마이그레이션과 검증 갱신에서 보존한다', () => {
  const profile = {
    id: 'limits',
    name: 'Limits',
    strategy: 'openRouter' as const,
    enabled: true,
    apiKey: '',
    models: [
      {
        id: 'selected',
        kind: 'general' as const,
        contextLength: 128000,
        maxInputTokens: 120000,
        maxOutputTokens: 4096,
        verification: { chatStatus: 'success' as const },
      },
    ],
  };
  const settings = migrateLegacyProviderProfiles({
    ...structuredClone(DEFAULT_SETTINGS),
    providerProfiles: [profile],
  });
  const model = settings.providerProfiles.find((item) => item.id === 'limits')!.models[0];
  expect(model).toMatchObject({
    contextLength: 128000,
    maxInputTokens: 120000,
    maxOutputTokens: 4096,
  });
  expect(
    upsertProviderProfileModel([model], {
      id: model.id,
      kind: 'general',
      verification: { chatStatus: 'success' },
    })[0].contextLength,
  ).toBe(128000);
});

it('OpenCode 프로필 주소는 Zen/Console과 Go/Go Plus 두 플랜으로 정규화한다', () => {
  const settings = migrateLegacyProviderProfiles({
    ...structuredClone(DEFAULT_SETTINGS),
    providerProfiles: [
      {
        id: 'zen',
        name: 'Zen',
        strategy: 'opencode',
        enabled: true,
        apiKey: '',
        baseUrl: 'https://proxy.example/v1',
        models: [],
      },
      {
        id: 'go',
        name: 'Go',
        strategy: 'opencode',
        enabled: true,
        apiKey: '',
        baseUrl: 'https://opencode.ai/zen/go/v1',
        models: [],
      },
    ],
  });

  expect(settings.providerProfiles.find((item) => item.id === 'zen')?.baseUrl).toBe(
    OPENCODE_DEFAULT_BASE_URL,
  );
  expect(settings.providerProfiles.find((item) => item.id === 'go')?.baseUrl).toBe(
    OPENCODE_GO_BASE_URL,
  );
});

afterEach(() => {
  vi.useRealTimers();
  modalPromptMocks.confirmWithModal.mockClear();
  modalPromptMocks.promptWithModal.mockClear();
  setLanguage('ko');
});

describe('RAG 설정 표시 헬퍼', () => {
  it('모델 옵션은 custom provider 내부 id 대신 사용자가 정한 이름을 표시한다', () => {
    const options = buildChatModelOptions(
      {
        ...DEFAULT_SETTINGS,
        customOpenAIProviders: [
          {
            id: 'custom-1',
            name: 'Onyx Provider',
            apiKey: 'key',
            baseUrl: 'https://example.com/v1',
            models: ['auto'],
            enabled: true,
            useRequestUrl: true,
          },
        ],
      },
      { currentModel: 'customOpenAI:custom-1:auto', includeEmpty: true },
    );

    expect(options).toContainEqual({
      value: 'customOpenAI:custom-1:auto',
      label: 'Onyx Provider / auto',
    });
    expect(options.map((option) => option.label).join('\n')).not.toContain('custom-1');
  });

  it('ChatGPT OAuth는 기기 로그인으로 준비 상태를 판정하고 기존 설정 값을 보존한다', () => {
    connectTestChatGPT('subscription');
    const settings = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'subscription',
          name: 'My ChatGPT',
          strategy: 'openAIChatGPT',
          enabled: true,
          apiKey: 'preserved-api-key',
          relayApiKey: 'relay-key',
          baseUrl: 'http://127.0.0.1:8317/v1',
          models: [
            {
              id: 'selected-model',
              kind: 'general',
              verification: { chatStatus: 'success' },
            },
          ],
        },
      ],
    });
    const profile = settings.providerProfiles.find((item) => item.id === 'subscription');
    expect(profile).toMatchObject({
      strategy: 'openAIChatGPT',
      apiKey: 'preserved-api-key',
      relayApiKey: 'relay-key',
    });
    if (!profile) throw new Error('프로필이 없습니다');
    expect(resolveProviderProfileState(profile)).toMatchObject({
      tone: 'ready',
      chatUsable: true,
    });
    profile.apiKey = '';
    profile.relayApiKey = '';
    expect(resolveProviderProfileTone(profile)).toBe('ready');
    profile.baseUrl = '';
    expect(resolveProviderProfileTone(profile)).toBe('ready');
    chatGPTOAuth.disconnect(profile.id);
    expect(resolveProviderProfileTone(profile)).toBe('needs-key');
    expect(getProviderStrategyLabels().openai).toBe('OpenAI API');
    expect(getProviderStrategyLabels().openAIChatGPT).toBe('ChatGPT');
    setLanguage('en');
    expect(getProviderStrategyLabels().openAIChatGPT).toBe('ChatGPT');
    expect(getProviderStrategyLabels().openai).toBe('OpenAI API');
  });
  it('기본 제공 순서는 ChatGPT와 OpenCode를 앞에 두고 OpenAI API를 제공한다', () => {
    const order = getChatProviderStrategies();
    expect(order.slice(0, 4)).toEqual(['openAIChatGPT', 'gemini', 'opencode', 'claude']);
    expect(order).toContain('ollama');
    expect(order).toContain('commandCode');
    expect(order).not.toContain('ollamaCloud');
    expect(order.at(-1)).toBe('openAICompatible');
    expect(getProviderStrategyLabels().openai).toBe('OpenAI API');
    expect(getProviderStrategyLabels().openAIChatGPT).toBe('ChatGPT');
    expect(getProviderStrategyLabels().opencode).toBe('OpenCode');
    expect(getProviderStrategyLabels().commandCode).toBe('Command Code');
    expect(getProviderStrategyLabels().gemini).toBe('Gemini');
    expect(getProviderStrategyDescription('commandCode')).toContain('Command Code');
  });

  it('저장된 레거시 기본 프로바이더 이름만 간소화하고 사용자 지정 이름은 유지한다', () => {
    const settings = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'gpt',
          name: 'ChatGPT — 브라우저 OAuth',
          strategy: 'openAIChatGPT',
          apiKey: '',
          enabled: true,
          models: [],
        },
        {
          id: 'gem',
          name: 'Google Gemini',
          strategy: 'gemini',
          apiKey: '',
          enabled: true,
          models: [],
        },
        {
          id: 'legacy',
          name: 'OpenAI API (레거시)',
          strategy: 'openai',
          apiKey: '',
          enabled: true,
          models: [],
        },
        {
          id: 'custom',
          name: 'My Work GPT',
          strategy: 'openAIChatGPT',
          apiKey: '',
          enabled: true,
          models: [],
        },
      ],
    });
    expect(settings.providerProfiles.map((profile) => [profile.id, profile.name])).toEqual([
      ['gpt', 'ChatGPT'],
      ['gem', 'Gemini'],
      ['legacy', 'OpenAI API'],
      ['custom', 'My Work GPT'],
    ]);
  });

  it('Command Code 프로필은 전략과 모델 형식을 보존하고 검증 없이도 사용 가능하다', () => {
    const settings = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'cmd',
          name: 'Command Code',
          strategy: 'commandCode',
          apiKey: 'user_test',
          enabled: true,
          models: [
            {
              id: 'claude-sonnet-5-5',
              kind: 'general',
              supportedApiFormats: ['messages'],
              verification: { chatStatus: 'unknown' },
            },
          ],
        },
      ],
    });
    const profile = settings.providerProfiles.find((item) => item.id === 'cmd');
    if (!profile) throw new Error('Command Code 프로필이 없습니다');

    expect(profile.strategy).toBe('commandCode');
    expect(profile.models[0]?.supportedApiFormats).toEqual(['messages']);
    expect(resolveProviderProfileTone(profile)).toBe('configured');
    expect(resolveUsableProviderModelRef(settings, 'profile:cmd:claude-sonnet-5-5')).toMatchObject({
      modelId: 'claude-sonnet-5-5',
      profile: { id: 'cmd', strategy: 'commandCode' },
    });
  });

  it('Google Gemini OAuth는 연결 상태로 준비 상태를 판정하고 API 키 모드를 기본값으로 둔다', () => {
    connectTestGemini('gemini');
    const settings = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'gemini',
          name: 'Gemini',
          strategy: 'gemini',
          geminiAuthMode: 'oauth',
          apiKey: '',
          enabled: true,
          models: [
            {
              id: 'gemini-test',
              kind: 'general',
              verification: { chatStatus: 'success' },
            },
          ],
        },
      ],
    });
    const profile = settings.providerProfiles.find((item) => item.id === 'gemini');
    if (!profile) throw new Error('Gemini 프로필이 없습니다');
    expect(profile.geminiAuthMode).toBe('oauth');
    expect(resolveProviderProfileTone(profile)).toBe('ready');
    googleGeminiOAuth.disconnect(profile.id);
    expect(resolveProviderProfileTone(profile)).toBe('needs-key');
    expect(
      migrateLegacyProviderProfiles({
        ...structuredClone(DEFAULT_SETTINGS),
        providerProfiles: [
          {
            id: 'gemini-key',
            name: 'Gemini API',
            strategy: 'gemini',
            apiKey: 'gemini-key',
            enabled: true,
            models: [],
          },
        ],
      }).providerProfiles.find((item) => item.id === 'gemini-key')?.geminiAuthMode,
    ).toBe('apiKey');
  });

  it('provider profile model refs preserve provider id and colon-containing model ids', () => {
    const value = buildProviderModelRef('local-ollama', 'qwen3:8b-q8_0');

    expect(value).toBe('profile:local-ollama:qwen3:8b-q8_0');
    expect(parseProviderModelRef(value)).toEqual({
      kind: 'profile',
      profileId: 'local-ollama',
      modelId: 'qwen3:8b-q8_0',
    });
    expect(parseProviderModelRef('openai:gpt-4o-mini')).toEqual({
      kind: 'legacy',
      providerKey: 'openai',
      modelId: 'gpt-4o-mini',
    });
    expect(parseProviderModelRef('customOpenAI:local:auto')).toEqual({
      kind: 'legacy-custom-openai',
      providerId: 'local',
      modelId: 'auto',
    });
  });

  it('프로바이더 프로필 상태는 설정 완료와 연결 확인을 구분한다', () => {
    const baseProfile = {
      id: 'custom',
      name: 'Custom',
      strategy: 'openAICompatible' as const,
      apiKey: '',
      baseUrl: 'https://example.com/v1',
      enabled: true,
      models: [
        {
          id: 'auto',
          kind: 'general' as const,
          verification: {
            chatStatus: 'unknown' as const,
          },
        },
      ],
    };

    expect(resolveProviderProfileTone(baseProfile)).toBe('configured');
    expect(resolveProviderProfileTone({ ...baseProfile, baseUrl: '' })).toBe('needs-url');
    expect(
      resolveProviderProfileTone({
        ...baseProfile,
        models: [
          {
            ...baseProfile.models[0],
            verification: { chatStatus: 'failed' },
          },
        ],
      }),
    ).toBe('failed');
    expect(
      resolveProviderProfileTone({
        ...baseProfile,
        models: [
          {
            ...baseProfile.models[0],
            verification: { chatStatus: 'success' },
          },
        ],
      }),
    ).toBe('ready');
  });

  it('프로바이더 연결 정보가 바뀌면 저장된 모델 검증 결과를 초기화한다', () => {
    const profile = {
      id: 'custom',
      name: 'Custom',
      strategy: 'openAICompatible' as const,
      apiKey: 'old-key',
      baseUrl: 'https://old.example.com/v1',
      enabled: true,
      models: [
        {
          id: 'auto',
          kind: 'general' as const,
          verification: {
            chatStatus: 'success' as const,
            lastCheckedAt: 123,
            lastError: 'old failure',
          },
        },
      ],
    };

    resetProviderProfileVerification(profile);

    expect(profile.models[0]?.verification).toEqual({
      chatStatus: 'unknown',
    });
  });

  it('생성 테스트 결과는 일시 실패 시 기존 상태를 보존하고 성공 시 오류를 지운다', () => {
    expect(
      resolveProviderModelVerification(
        { chatStatus: 'success' },
        { valid: false, error: 'rate limited', failureKind: 'rate-limit' },
        100,
      ),
    ).toEqual({ chatStatus: 'success', lastCheckedAt: 100, lastError: 'rate limited' });
    expect(
      resolveProviderModelVerification(
        { chatStatus: 'unknown' },
        { valid: false, error: 'offline', failureKind: 'network' },
        100,
      ),
    ).toEqual({ chatStatus: 'unknown', lastCheckedAt: 100, lastError: 'offline' });
    expect(
      resolveProviderModelVerification(
        { chatStatus: 'failed', lastError: 'old failure' },
        { valid: true },
        100,
      ),
    ).toEqual({ chatStatus: 'success', lastCheckedAt: 100 });
    expect(
      resolveProviderModelVerification(
        { chatStatus: 'unknown' },
        { valid: false, error: 'model unavailable', failureKind: 'model' },
        100,
      ),
    ).toEqual({ chatStatus: 'failed', lastCheckedAt: 100, lastError: 'model unavailable' });
    expect(
      upsertProviderProfileModel(
        [
          {
            id: 'm',
            kind: 'general',
            verification: { chatStatus: 'failed', lastError: 'old failure' },
          },
        ],
        {
          id: 'm',
          kind: 'general',
          verification: { chatStatus: 'success', lastCheckedAt: 200 },
        },
      )[0]?.verification,
    ).toEqual({ chatStatus: 'success', lastCheckedAt: 200 });
  });

  it('필수 연결 정보가 없는 프로필은 채팅 모델 선택지에서 제외한다', () => {
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'missing-key',
          name: 'Missing key',
          strategy: 'openRouter' as const,
          apiKey: '',
          enabled: true,
          models: [
            {
              id: 'remote',
              kind: 'general' as const,
              verification: { chatStatus: 'unknown' as const },
            },
          ],
        },
        {
          id: 'missing-url',
          name: 'Missing URL',
          strategy: 'openAICompatible' as const,
          apiKey: '',
          baseUrl: '',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'unknown' as const },
            },
          ],
        },
        {
          id: 'usable',
          name: 'Usable',
          strategy: 'openAICompatible' as const,
          apiKey: '',
          baseUrl: 'https://example.com/v1',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'unknown' as const },
            },
          ],
        },
        {
          id: 'failed',
          name: 'Failed',
          strategy: 'openAICompatible' as const,
          apiKey: '',
          baseUrl: 'https://failed.example.com/v1',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'failed' as const, lastError: 'test failed' },
            },
          ],
        },
      ],
    };

    expect(buildChatModelOptions(settings, { currentModel: '' })).toEqual([
      { value: 'profile:failed:auto', label: 'Failed / auto' },
      { value: 'profile:usable:auto', label: 'Usable / auto' },
    ]);
  });

  it('연결이 없으면 모델을 선택할 수 없고 검증 실패 모델은 계속 선택할 수 있다', () => {
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'missing-url',
          name: 'Missing URL',
          strategy: 'openAICompatible' as const,
          apiKey: '',
          baseUrl: '',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'unknown' as const },
            },
          ],
        },
        {
          id: 'failed',
          name: 'Failed',
          strategy: 'openAICompatible' as const,
          apiKey: 'test-key',
          baseUrl: 'https://failed.example.com/v1',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'failed' as const },
            },
          ],
        },
        {
          id: 'usable',
          name: 'Usable',
          strategy: 'openAICompatible' as const,
          apiKey: '',
          baseUrl: 'https://usable.example.com/v1',
          enabled: true,
          models: [
            {
              id: 'auto',
              kind: 'general' as const,
              verification: { chatStatus: 'unknown' as const },
            },
          ],
        },
      ],
    };

    expect(resolveUsableProviderModelRef(settings, 'profile:missing-url:auto')).toBeNull();
    expect(resolveUsableProviderModelRef(settings, 'profile:failed:auto')).toMatchObject({
      modelId: 'auto',
      profile: { id: 'failed' },
    });
    expect(resolveUsableProviderModelRef(settings, 'profile:usable:auto')).toMatchObject({
      modelId: 'auto',
      profile: { id: 'usable' },
    });
  });

  it('Ollama Cloud 프로필은 Ollama와 cloud base URL로 통합한다', () => {
    const migrated = migrateLegacyProviderProfiles({
      ...DEFAULT_SETTINGS,
      providerProfiles: [
        {
          id: 'legacy-cloud',
          name: 'Legacy Cloud',
          strategy: 'ollamaCloud',
          apiKey: 'cloud-key',
          baseUrl: '',
          enabled: true,
          models: [
            {
              id: 'cloud-model',
              kind: 'general',
              verification: { chatStatus: 'unknown' },
            },
          ],
        },
      ],
    });

    expect(
      migrated.providerProfiles.find((profile) => profile.id === 'legacy-cloud'),
    ).toMatchObject({
      strategy: 'ollama',
      baseUrl: 'https://ollama.com',
      apiKey: 'cloud-key',
    });
  });

  it('저장된 자동 프로바이더 이름은 현재 언어로 표시하고 사용자 이름은 보존한다', () => {
    const migrated = migrateLegacyProviderProfiles({
      ...DEFAULT_SETTINGS,
      providerProfiles: [
        {
          id: 'auto-name',
          name: '새 프로바이더',
          strategy: 'openAICompatible',
          apiKey: '',
          enabled: false,
          models: [],
        },
        {
          id: 'custom-name',
          name: '서울 연구 서버',
          strategy: 'openAICompatible',
          apiKey: '',
          enabled: false,
          models: [],
        },
      ],
    });

    setLanguage('en');

    expect(migrated.providerProfiles[0]?.name).toBe('');
    expect(getProviderProfileDisplayName(migrated.providerProfiles[0])).toBe('New provider');
    expect(getProviderProfileDisplayName(migrated.providerProfiles[1])).toBe('서울 연구 서버');
  });

  it('비어 있는 사용자 지정 OpenAI 이름도 현재 언어로 표시한다', () => {
    setLanguage('en');
    expect(getCustomOpenAIProviderDisplayName({ name: '' })).toBe('Custom OpenAI-compatible');

    setLanguage('ko');
    expect(getCustomOpenAIProviderDisplayName({ name: '' })).toBe('사용자 지정 OpenAI 호환');
  });

  it('built-in과 custom provider ID가 충돌해도 custom 모델을 올바른 프로필로 마이그레이션한다', () => {
    const migrated = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      openai: {
        apiKey: 'built-in-key',
        baseUrl: 'https://api.openai.com',
        enabled: true,
        models: ['shared-model'],
      },
      customOpenAIProviders: [
        {
          id: 'openai',
          name: 'Private Gateway',
          apiKey: '',
          baseUrl: 'https://private.example.com/v1',
          enabled: true,
          models: ['shared-model'],
        },
      ],
      chat: {
        ...structuredClone(DEFAULT_SETTINGS.chat),
        defaultModel: 'customOpenAI:openai:shared-model',
      },
    });

    expect(migrated.chat.defaultModel).toBe('profile:custom-openai:shared-model');
    expect(
      migrated.providerProfiles.find((profile) => profile.id === 'custom-openai'),
    ).toMatchObject({
      strategy: 'openAICompatible',
      baseUrl: 'https://private.example.com/v1',
    });
  });

  it('설정 탭 라벨은 현재 언어로 매번 다시 계산한다', () => {
    setLanguage('ko');
    expect(buildSettingsTabs().find((tab) => tab.id === 'providers')?.label).toBe('AI 연결');

    setLanguage('en');
    expect(buildSettingsTabs().find((tab) => tab.id === 'providers')?.label).toBe('AI connections');
    expect(buildSettingsTabs().find((tab) => tab.id === 'chat')?.label).toBe('Chat');
    expect(buildSettingsTabs().map((tab) => tab.id)).toEqual([
      'general',
      'providers',
      'rag',
      'chat',
      'mcp',
    ]);
  });

  it('채팅 저장 폴더 제외 설명에 현재 폴더를 표시한다', () => {
    expect(getChatFolderExcludeDescription('CustomChats')).toContain('현재 제외 대상: CustomChats');
    expect(getChatFolderExcludeDescription('')).toContain('현재 제외 대상: 미설정');
  });

  it('Ollama는 base URL에 따라 API Key 입력을 표시하고 요구한다', () => {
    expect(shouldShowProviderApiKey('ollama')).toBe(true);
    expect(shouldShowProviderApiKey('ollamaCloud')).toBe(true);
    expect(shouldShowProviderApiKey('openai')).toBe(true);
    expect(shouldShowProviderApiKey('customOpenAI')).toBe(true);
    expect(shouldShowProviderApiKey('commandCode')).toBe(true);
    expect(shouldRequireProviderApiKey('ollama', 'http://localhost:11434')).toBe(false);
    expect(shouldRequireProviderApiKey('ollama', 'https://ollama.com')).toBe(true);
    expect(shouldRequireProviderApiKey('customOpenAI')).toBe(false);
    expect(shouldRequireProviderApiKey('openAICompatible', 'https://example.com/v1')).toBe(false);
    expect(
      shouldRequireProviderApiKey('commandCode', 'https://api.commandcode.ai/provider/v1'),
    ).toBe(true);
  });

  it('일반 설정 자동 저장은 RAG 런타임을 재초기화하지 않는다', async () => {
    const saveSettings = vi.fn().mockResolvedValue({ success: true });
    const saveSettingsLight = vi.fn().mockResolvedValue(undefined);
    const plugin = {
      settings: {
        ...DEFAULT_SETTINGS,
        autoSaveEnabled: false,
      },
      saveSettings,
      saveSettingsLight,
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);

    tab.debouncedSave();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(saveSettings).toHaveBeenCalledWith({ reinitSearch: false, reinitMcp: false });
    expect(saveSettingsLight).not.toHaveBeenCalled();
  });

  it('RAG 설정 자동 저장은 명시된 경우에만 RAG 런타임을 재초기화한다', async () => {
    const saveSettings = vi.fn().mockResolvedValue({ success: true });
    const plugin = {
      settings: {
        ...DEFAULT_SETTINGS,
        autoSaveEnabled: false,
      },
      saveSettings,
      saveSettingsLight: vi.fn().mockResolvedValue(undefined),
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);

    tab.debouncedSave({ reinitSearch: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(saveSettings).toHaveBeenCalledWith({ reinitSearch: true, reinitMcp: false });
  });

  it('여러 자동 저장 요청은 RAG 재초기화 요구를 보존해 한 번으로 병합한다', async () => {
    vi.useFakeTimers();
    const saveSettings = vi.fn().mockResolvedValue({ success: true });
    const plugin = {
      settings: {
        ...DEFAULT_SETTINGS,
        autoSaveEnabled: true,
        autoSaveDebounceMs: 1000,
      },
      saveSettings,
      saveSettingsLight: vi.fn().mockResolvedValue(undefined),
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);

    tab.debouncedSave();
    tab.debouncedSave({ reinitSearch: true });
    await vi.runAllTimersAsync();

    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith({ reinitSearch: true, reinitMcp: false });
  });

  it('설정 자동 저장 기본 debounce는 1초다', () => {
    expect(DEFAULT_SETTINGS.autoSaveDebounceMs).toBe(1000);
  });

  it('실패 결과를 저장 성공으로 처리하지 않고 재시도할 요구를 보존한다', async () => {
    const saveSettings = vi.fn().mockResolvedValue({ success: false });
    const tab = new SuperpowerInsideSettingTab(
      {} as never,
      {
        settings: { ...DEFAULT_SETTINGS, autoSaveEnabled: false },
        saveSettings,
      } as never,
    );
    tab.debouncedSave({ reinitSearch: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = tab as unknown as {
      saveState: string;
      pendingSaveOptions: { reinitSearch: boolean };
      saveSettingsWithFeedback(options: {
        reinitSearch: boolean;
        reinitMcp: boolean;
      }): Promise<void>;
    };
    expect(state.saveState).toBe('error');
    expect(state.pendingSaveOptions.reinitSearch).toBe(true);
    saveSettings.mockResolvedValue({ success: true });
    await state.saveSettingsWithFeedback({ reinitSearch: true, reinitMcp: false });
    expect(state.saveState).toBe('saved');
  });

  it('동시에 요청한 저장은 앞선 저장이 끝난 뒤 순서대로 수행한다', async () => {
    let finishFirst: (() => void) | undefined;
    const first = new Promise<{ success: boolean }>((resolve) => {
      finishFirst = () => resolve({ success: true });
    });
    const saveSettings = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ success: true });
    const tab = new SuperpowerInsideSettingTab(
      {} as never,
      { settings: { ...DEFAULT_SETTINGS, autoSaveEnabled: false }, saveSettings } as never,
    );
    tab.debouncedSave();
    tab.debouncedSave({ reinitSearch: true });
    await Promise.resolve();
    expect(saveSettings).toHaveBeenCalledTimes(1);
    finishFirst?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saveSettings).toHaveBeenCalledTimes(2);
    expect(saveSettings.mock.calls[1][0]).toEqual({ reinitSearch: true, reinitMcp: false });
  });

  it('채팅 추적 설정은 없으면 빌드 종류를 따르고 값이 있으면 그대로 따른다', () => {
    expect(normalizeChatDebugTraceSettings(undefined)).toEqual({
      enabled: DEBUG_TRACE_BUILD_ENABLED,
    });
    expect(DEFAULT_SETTINGS.chatDebugTrace.enabled).toBe(DEBUG_TRACE_BUILD_ENABLED);
    expect(normalizeChatDebugTraceSettings({ enabled: false })).toEqual({ enabled: false });
    expect(normalizeChatDebugTraceSettings({ enabled: 'true' })).toEqual({
      enabled: DEBUG_TRACE_BUILD_ENABLED,
    });
  });

  it('배포 빌드에서는 저장된 값이 켜져 있어도 채팅 추적을 끈다', () => {
    // 배포 번들에는 추적 코드가 없으므로 남은 설정이 추적을 되살리지 않아야 합니다.
    const enabled =
      DEBUG_TRACE_BUILD_ENABLED && normalizeChatDebugTraceSettings({ enabled: true }).enabled;
    expect(enabled).toBe(DEBUG_TRACE_BUILD_ENABLED);
  });

  it('기본 MCP 설정은 Context7 서버를 포함한다', () => {
    expect(DEFAULT_SETTINGS.mcpIncludeWslPath).toBe(false);
    expect(DEFAULT_SETTINGS.mcpServers).toContainEqual({
      name: CONTEXT7_MCP_SERVER_NAME,
      command: 'npx',
      args: ['-y', '@upstash/context7-mcp'],
    });
  });

  it('MCP JSON 편집기 초기값은 Context7 기본 서버를 포함한다', () => {
    const parsed = JSON.parse(buildMcpJsonEditorValue(DEFAULT_SETTINGS.mcpServers)) as {
      mcpServers: Record<string, { command: string; args?: string[] }>;
    };

    expect(parsed.mcpServers.context7).toEqual({
      command: 'npx',
      args: ['-y', '@upstash/context7-mcp'],
    });
  });

  it('사용자가 지정한 Context7 MCP 설정은 JSON 편집기 값에서 보존된다', () => {
    const parsed = JSON.parse(
      buildMcpJsonEditorValue([
        {
          name: 'context7',
          command: 'npx',
          args: ['-y', '@upstash/context7-mcp', '--api-key', 'ctx7-key'],
          env: { CONTEXT7_API_KEY: 'ctx7-env-key' },
        },
      ]),
    ) as {
      mcpServers: Record<
        string,
        { command: string; args?: string[]; env?: Record<string, string> }
      >;
    };

    expect(parsed.mcpServers.context7?.args).toEqual([
      '-y',
      '@upstash/context7-mcp',
      '--api-key',
      'ctx7-key',
    ]);
    expect(parsed.mcpServers.context7?.env).toEqual({ CONTEXT7_API_KEY: 'ctx7-env-key' });
  });

  it('명시적으로 빈 MCP 서버 목록을 저장한 경우 JSON 편집기 값도 빈 객체로 유지한다', () => {
    expect(buildMcpJsonEditorValue([])).toBe(JSON.stringify({ mcpServers: {} }, null, 2));
  });

  it('Claude Desktop의 로컬 JSON과 원격 서버를 함께 저장·복원하고 선택한 접속 방식을 유지한다', () => {
    const config = {
      mcpServers: {
        local: {
          command: '/synthetic/path with spaces/node',
          args: ['server.js', '한글 경로'],
          env: { SYNTHETIC_OPTION: 'value' },
        },
        explicit: { command: 'node', transport: 'stdio' as const },
        remote: {
          url: 'https://example.com/mcp',
          transport: 'http' as const,
          authTokenSecret: 'mcp-synthetic',
        },
        legacy: { url: 'http://127.0.0.1:8080/sse', transport: 'sse' as const },
      },
    };
    expect(validateMcpJson(JSON.stringify(config))).toEqual({ valid: true, data: config });
    const servers = standardToInternal(config);
    const stored: unknown = JSON.parse(JSON.stringify({ mcpServers: servers }));
    const loaded = resolveSettingsLoadData(null, stored);
    const migrated = migrateStoredMcpServersRust(loaded.raw.mcpServers);
    expect(migrated).toEqual(
      servers.map((server) =>
        Object.fromEntries(Object.entries(server).filter(([, value]) => value !== undefined)),
      ),
    );
    expect(migrateStoredMcpServersRust(migrated)).toEqual(migrated);
    expect(JSON.parse(buildMcpJsonEditorValue(migrated ?? []))).toEqual(config);
  });

  it.each(['__proto__', 'constructor', 'toString', '한글 서버 이름'])(
    '서버 이름 %s를 JSON 왕복 중 잃지 않는다',
    (name) => {
      const config = { mcpServers: Object.fromEntries([[name, { command: 'node' }]]) };
      expect(validateMcpJson(JSON.stringify(config)).valid).toBe(true);
      const servers = standardToInternal(config);
      expect(JSON.parse(buildMcpJsonEditorValue(servers))).toEqual(config);
      expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    },
  );

  it('원격 MCP JSON은 URL·연결 방식·비밀값 이름만 보존한다', () => {
    const servers = [
      {
        name: 'remote',
        command: '',
        url: 'https://example.com/mcp',
        transport: 'sse' as const,
        authTokenSecret: 'mcp-synthetic',
      },
    ];
    expect(JSON.parse(buildMcpJsonEditorValue(servers))).toEqual({
      mcpServers: {
        remote: {
          url: 'https://example.com/mcp',
          transport: 'sse',
          authTokenSecret: 'mcp-synthetic',
        },
      },
    });
  });

  it('플러그인 인식 생성이 켜졌고 Context7가 없거나 연결되지 않았을 때 경고한다', () => {
    expect(
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: true,
        servers: DEFAULT_SETTINGS.mcpServers,
        connected: false,
      }),
    ).toBe(true);
    expect(
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: true,
        servers: [],
      }),
    ).toBe(true);
    expect(
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: true,
        servers: DEFAULT_SETTINGS.mcpServers,
      }),
    ).toBe(false);
    expect(
      shouldShowPluginAwareContext7Warning({
        pluginAwareEnabled: false,
        servers: [],
      }),
    ).toBe(false);
  });

  it('MCP 기본 정책은 멘션 없이 자동 실행하고 멘션은 제안으로만 다룬다', () => {
    expect(DEFAULT_SETTINGS.chat.mcpToolExecutionPolicy).toBe('always-auto');
    expect(DEFAULT_SETTINGS.chat.mcpMentionOnly).toBe(false);
    for (const mode of ['always-manual', 'mentioned-auto', 'always-auto']) {
      const { raw } = resolveSettingsLoadData({ chat: { mcpToolExecutionPolicy: mode } }, null);
      expect({ ...DEFAULT_SETTINGS.chat, ...(raw.chat as object) }.mcpToolExecutionPolicy).toBe(
        mode,
      );
    }
    for (const mentionOnly of [true, false]) {
      const { raw } = resolveSettingsLoadData({ chat: { mcpMentionOnly: mentionOnly } }, null);
      expect({ ...DEFAULT_SETTINGS.chat, ...(raw.chat as object) }.mcpMentionOnly).toBe(
        mentionOnly,
      );
    }
  });

  it('MCP 멘션 전용 설명은 제안 기본값과 제한 동작을 안내한다', () => {
    setLanguage('ko');
    expect(t('mcpMentionOnly')).toContain('멘션한 MCP 서버만');
    expect(t('mcpMentionOnlyDesc')).toContain('제안');

    setLanguage('en');
    expect(t('mcpMentionOnly')).toContain('mentioned MCP servers only');
    expect(t('mcpMentionOnlyDesc')).toContain('suggests a server');

    setLanguage('ko');
  });

  it('MCP 툴 실행 정책 설명은 기본 자동 실행과 승인·결과 전달 범위를 안내한다', () => {
    setLanguage('ko');
    expect(t('mcpToolExecutionPolicyDesc')).toContain('멘션 없이');
    expect(t('mcpToolExecutionPolicyDesc')).toContain('위험한 툴은 승인');
    expect(t('mcpToolExecutionPolicyDesc')).toContain(
      '최종 답변 생성을 위해 LLM provider로 다시 전달',
    );

    setLanguage('en');
    expect(t('mcpToolExecutionPolicyDesc')).toContain('without mentions');
    expect(t('mcpToolExecutionPolicyDesc')).toContain('risky tools require approval');
    expect(t('mcpToolExecutionPolicyDesc')).toContain('sent back to the LLM provider');

    setLanguage('ko');
  });
});
