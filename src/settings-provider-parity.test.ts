import { beforeEach, describe, expect, it, vi } from 'vitest';

const validationMocks = vi.hoisted(() => ({
  testProviderGenerationForStrategy: vi.fn(),
}));

vi.mock('obsidian', () => ({
  App: class {},
  ItemView: class {},
  Menu: class {},
  Modal: class {},
  Notice: class {},
  Platform: { isDesktopApp: true },
  Plugin: class {},
  PluginSettingTab: class {},
  Setting: class {},
  TFile: class {},
  TFolder: class {},
  setIcon: vi.fn(),
}));

vi.mock('./llm/validation', () => ({
  testProviderGenerationForStrategy: validationMocks.testProviderGenerationForStrategy,
}));

import { connectTestChatGPT } from './test/chatgpt';
import { connectTestGemini } from './test/gemini';
import { ALL_PROVIDER_STRATEGIES, COMMAND_CODE_BASE_URL } from './test/provider-strategy-coverage';
import { OPENCODE_DEFAULT_BASE_URL, OPENCODE_GO_BASE_URL } from './llm/provider-api-format';
import {
  buildProviderPickerOptions,
  DEFAULT_SETTINGS,
  migrateLegacyProviderProfiles,
  resolveProviderProfileTone,
  SuperpowerInsideSettingTab,
  type ProviderModelConfig,
  type ProviderProfileConfig,
  type ProviderStrategyKey,
} from './settings';

interface SettingsProviderCase {
  name: string;
  profile: ProviderProfileConfig;
}

function providerModel(id = 'synthetic-model'): ProviderModelConfig {
  return {
    id,
    kind: 'general',
    contextLength: 128000,
    maxInputTokens: 120000,
    maxOutputTokens: 4096,
    apiFormat: 'messages',
    supportedApiFormats: ['messages', 'chat'],
    verification: {
      chatStatus: 'failed',
      lastCheckedAt: 1234,
      lastError: 'synthetic previous error',
    },
  };
}

function providerProfile(
  id: string,
  name: string,
  strategy: ProviderStrategyKey,
  overrides: Partial<ProviderProfileConfig> = {},
): ProviderProfileConfig {
  return {
    id,
    name: `Synthetic ${name}`,
    strategy,
    apiKey: 'synthetic-key',
    enabled: true,
    models: [providerModel()],
    ...overrides,
  };
}

const cases: SettingsProviderCase[] = [
  {
    name: 'ChatGPT OAuth',
    profile: providerProfile('settings-chatgpt', 'ChatGPT OAuth', 'openAIChatGPT', {
      apiKey: '',
      baseUrl: '',
    }),
  },
  {
    name: 'Gemini OAuth',
    profile: providerProfile('settings-gemini-oauth', 'Gemini OAuth', 'gemini', {
      apiKey: '',
      baseUrl: '',
      geminiAuthMode: 'oauth',
    }),
  },
  {
    name: 'Gemini API key',
    profile: providerProfile('settings-gemini-key', 'Gemini API', 'gemini', {
      apiKey: 'AIza-synthetic',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      geminiAuthMode: 'apiKey',
    }),
  },
  {
    name: 'OpenCode Zen',
    profile: providerProfile('settings-opencode-zen', 'OpenCode Zen', 'opencode', {
      apiKey: 'oc_synthetic',
      baseUrl: OPENCODE_DEFAULT_BASE_URL,
    }),
  },
  {
    name: 'OpenCode Go',
    profile: providerProfile('settings-opencode-go', 'OpenCode Go', 'opencode', {
      apiKey: 'oc_synthetic',
      baseUrl: OPENCODE_GO_BASE_URL,
    }),
  },
  {
    name: 'Claude',
    profile: providerProfile('settings-claude', 'Claude', 'claude', {
      apiKey: 'sk-ant-synthetic',
      baseUrl: 'https://api.anthropic.com',
    }),
  },
  {
    name: 'Ollama local',
    profile: providerProfile('settings-ollama-local', 'Ollama local', 'ollama', {
      apiKey: '',
      baseUrl: 'http://localhost:11434',
    }),
  },
  {
    name: 'Ollama remote',
    profile: providerProfile('settings-ollama-cloud', 'Ollama cloud', 'ollama', {
      apiKey: 'ollama-synthetic',
      baseUrl: 'https://ollama.com',
    }),
  },
  {
    name: 'Ollama Cloud legacy',
    profile: providerProfile('settings-ollama-cloud-legacy', 'Ollama legacy', 'ollamaCloud', {
      apiKey: 'ollama-synthetic',
      baseUrl: 'https://ollama.com',
    }),
  },
  {
    name: 'OpenRouter',
    profile: providerProfile('settings-openrouter', 'OpenRouter', 'openRouter', {
      apiKey: 'sk-or-synthetic',
      baseUrl: 'https://openrouter.ai/api',
    }),
  },
  {
    name: 'OpenAI',
    profile: providerProfile('settings-openai', 'OpenAI', 'openai', {
      apiKey: 'sk-synthetic',
      baseUrl: 'https://api.openai.com',
    }),
  },
  {
    name: 'Command Code',
    profile: providerProfile('settings-command-code', 'Command Code', 'commandCode', {
      apiKey: 'user_synthetic',
      baseUrl: COMMAND_CODE_BASE_URL,
      apiKeySecret: 'superpower-inside-settings-command-code',
      relayApiKey: 'relay-synthetic',
      capabilityOverrides: {
        toolCalling: false,
        reasoning: false,
        abort: 'best-effort',
        maxToolRounds: 3,
        knownLimitations: ['synthetic limitation'],
      },
    }),
  },
  {
    name: 'Custom OpenAI-compatible',
    profile: providerProfile('settings-custom', 'Custom endpoint', 'openAICompatible', {
      apiKey: 'gateway-synthetic',
      baseUrl: 'https://gateway.example/v1',
      useRequestUrl: true,
    }),
  },
];

const DEFAULT_BASE_URLS: Partial<Record<ProviderStrategyKey, string>> = {
  openai: 'https://api.openai.com',
  claude: 'https://api.anthropic.com',
  ollama: 'http://localhost:11434',
  ollamaCloud: 'https://ollama.com',
  opencode: OPENCODE_DEFAULT_BASE_URL,
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  openRouter: 'https://openrouter.ai/api',
  commandCode: COMMAND_CODE_BASE_URL,
  openAICompatible: 'http://localhost:1234/v1',
};

function settingsTab(profile: ProviderProfileConfig) {
  const plugin = {
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [profile],
    },
    saveSettings: vi.fn().mockResolvedValue({ success: true }),
    refreshBus: { emit: vi.fn() },
  };
  const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
  const state = tab as unknown as {
    verifyProviderProfileModel(
      target: ProviderProfileConfig,
      modelId: string,
      button: HTMLButtonElement,
      statusEl: HTMLElement,
    ): Promise<void>;
    refreshProvidersTab(profileId?: string): void;
  };
  const refresh = vi.spyOn(state, 'refreshProvidersTab').mockImplementation(() => {});
  const button = {
    disabled: false,
    textContent: 'test',
    setText: vi.fn(),
  } as unknown as HTMLButtonElement;
  const statusSetText = vi.fn();
  const statusEl = { setText: statusSetText } as unknown as HTMLElement;
  return { profile, plugin, state, refresh, button, statusEl, statusSetText };
}

beforeEach(() => {
  validationMocks.testProviderGenerationForStrategy.mockReset();
  connectTestChatGPT('settings-chatgpt');
  connectTestGemini('settings-gemini-oauth');
});

describe('모든 프로바이더 설정 경험 동일성', () => {
  it('케이스 목록이 모든 프로바이더 전략과 인증·요금제 모드를 포함한다', () => {
    expect(new Set(cases.map((testCase) => testCase.profile.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(cases.some((testCase) => testCase.profile.geminiAuthMode === 'oauth')).toBe(true);
    expect(cases.some((testCase) => testCase.profile.geminiAuthMode === 'apiKey')).toBe(true);
    expect(
      cases.some(
        (testCase) =>
          testCase.profile.strategy === 'opencode' &&
          testCase.profile.baseUrl === OPENCODE_GO_BASE_URL,
      ),
    ).toBe(true);
    expect(
      cases.some(
        (testCase) =>
          testCase.profile.strategy === 'opencode' &&
          testCase.profile.baseUrl === OPENCODE_DEFAULT_BASE_URL,
      ),
    ).toBe(true);
  });

  it('프로바이더 추가 picker는 레거시 ollamaCloud를 제외한 모든 전략과 OpenCode Go를 제공한다', () => {
    const options = buildProviderPickerOptions();
    expect(new Set([...options.map((option) => option.strategy), 'ollamaCloud'])).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(
      options.filter((option) => option.strategy === 'opencode').map((option) => option.baseUrl),
    ).toEqual([undefined, OPENCODE_GO_BASE_URL]);
    expect(options.filter((option) => option.recommended)).toHaveLength(1);
    expect(options.find((option) => option.recommended)?.strategy).toBe('openAIChatGPT');
    for (const option of options) {
      expect(option.label.trim().length).toBeGreaterThan(0);
      expect(option.description.trim().length).toBeGreaterThan(0);
    }
  });

  it('프로바이더 추가는 모든 전략에 같은 기본 필드 규칙을 적용한다', () => {
    const plugin = {
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        providerProfiles: [] as ProviderProfileConfig[],
      },
      saveSettings: vi.fn().mockResolvedValue({ success: true }),
      refreshBus: { emit: vi.fn() },
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
    const state = tab as unknown as {
      createProviderProfile(
        strategy: ProviderStrategyKey,
        baseUrl?: string,
        profileName?: string,
      ): void;
      debouncedProviderSave(): void;
      refreshProvidersTab(profileId?: string): void;
    };
    const save = vi.spyOn(state, 'debouncedProviderSave').mockImplementation(() => {});
    const refresh = vi.spyOn(state, 'refreshProvidersTab').mockImplementation(() => {});
    const options = buildProviderPickerOptions();

    for (const option of options) {
      state.createProviderProfile(option.strategy, option.baseUrl, option.profileName);
    }

    expect(plugin.settings.providerProfiles).toHaveLength(options.length);
    options.forEach((option, index) => {
      const created = plugin.settings.providerProfiles[index];
      if (!created) throw new Error(`생성된 프로필이 없습니다: ${option.label}`);
      expect(created).toMatchObject({
        strategy: option.strategy,
        name: option.profileName ?? option.label,
        apiKey: '',
        enabled: true,
        models: [],
      });
      expect(created.baseUrl).toBe(
        option.baseUrl ?? DEFAULT_BASE_URLS[option.strategy] ?? undefined,
      );
      expect(created.geminiAuthMode).toBe(option.strategy === 'gemini' ? 'apiKey' : undefined);
      expect(created.useRequestUrl).toBe(option.strategy === 'openAICompatible' ? true : undefined);
    });
    expect(save).toHaveBeenCalledTimes(options.length);
    expect(refresh).toHaveBeenCalledTimes(options.length);
  });

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '저장 프로필 %s는 전략·인증·모델·capability 필드를 보존한다',
    (_name, testCase) => {
      const profile = structuredClone(testCase.profile);
      const migrated = migrateLegacyProviderProfiles({
        ...structuredClone(DEFAULT_SETTINGS),
        providerProfiles: [profile],
      }).providerProfiles[0];
      if (!migrated) throw new Error('마이그레이션된 프로필이 없습니다');

      const expectedStrategy = profile.strategy === 'ollamaCloud' ? 'ollama' : profile.strategy;
      expect(migrated).toMatchObject({
        id: profile.id,
        name: profile.name,
        strategy: expectedStrategy,
        apiKey: profile.apiKey,
        baseUrl: profile.baseUrl ?? '',
        enabled: true,
      });
      if (profile.apiKeySecret) expect(migrated.apiKeySecret).toBe(profile.apiKeySecret);
      if (profile.relayApiKey) expect(migrated.relayApiKey).toBe(profile.relayApiKey);
      expect(migrated.geminiAuthMode).toBe(
        profile.strategy === 'gemini' ? profile.geminiAuthMode : undefined,
      );
      expect(migrated.useRequestUrl).toBe(profile.useRequestUrl);
      expect(migrated.capabilityOverrides).toEqual(profile.capabilityOverrides);
      expect(migrated.models).toHaveLength(1);
      expect(migrated.models[0]).toMatchObject({
        id: 'synthetic-model',
        kind: 'general',
        contextLength: 128000,
        maxInputTokens: 120000,
        maxOutputTokens: 4096,
        apiFormat: 'messages',
        supportedApiFormats: ['messages', 'chat'],
        verification: {
          chatStatus: 'failed',
          lastCheckedAt: 1234,
          lastError: 'synthetic previous error',
        },
      });
    },
  );

  it('레거시 ollamaCloud 입력은 Ollama와 cloud URL로 정규화된다', () => {
    const migrated = migrateLegacyProviderProfiles({
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: [
        {
          id: 'legacy-cloud',
          name: 'Legacy Cloud',
          strategy: 'ollamaCloud',
          apiKey: 'cloud-key',
          baseUrl: '',
          enabled: true,
          models: [providerModel()],
        },
      ],
    }).providerProfiles[0];
    expect(migrated).toMatchObject({
      strategy: 'ollama',
      baseUrl: 'https://ollama.com',
      apiKey: 'cloud-key',
      name: 'Legacy Cloud',
    });
  });

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '모델 생성 테스트 UI는 %s에서 같은 성공·저장·새로고침 계약을 수행한다',
    async (_name, testCase) => {
      const profile = structuredClone(testCase.profile);
      validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
        valid: true,
        models: ['synthetic-model'],
      });
      const { plugin, state, refresh, button, statusEl, statusSetText } = settingsTab(profile);

      await state.verifyProviderProfileModel(profile, 'synthetic-model', button, statusEl);

      expect(validationMocks.testProviderGenerationForStrategy).toHaveBeenCalledWith(
        profile.strategy,
        expect.objectContaining({
          strategy: profile.strategy,
          models: ['synthetic-model'],
        }),
        'synthetic-model',
      );
      expect(profile.models[0]?.verification).toMatchObject({ chatStatus: 'success' });
      expect(typeof profile.models[0]?.verification.lastCheckedAt).toBe('number');
      expect(profile.models[0]?.verification).not.toHaveProperty('lastError');
      expect(plugin.saveSettings).toHaveBeenCalledWith({ reinitSearch: true, reinitMcp: false });
      expect(plugin.refreshBus.emit).toHaveBeenCalledWith('models', { status: 'success' });
      expect(statusSetText).toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledWith(profile.id);
      expect(button.disabled).toBe(false);
    },
  );

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '모델 생성 테스트 UI는 %s의 일시 실패에서 이전 성공 상태를 유지한다',
    async (_name, testCase) => {
      const profile = structuredClone(testCase.profile);
      profile.models[0].verification = { chatStatus: 'success' };
      validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
        valid: false,
        models: [],
        error: 'synthetic rate limit',
        failureKind: 'rate-limit',
      });
      const { state, button, statusEl } = settingsTab(profile);

      await state.verifyProviderProfileModel(profile, 'synthetic-model', button, statusEl);

      expect(profile.models[0]?.verification).toMatchObject({
        chatStatus: 'success',
        lastError: 'synthetic rate limit',
      });
      expect(resolveProviderProfileTone(profile)).toBe('ready');
    },
  );
});
