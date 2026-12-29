import { beforeEach, describe, expect, it, vi } from 'vitest';

const validationMocks = vi.hoisted(() => ({
  testProviderGenerationForStrategy: vi.fn(),
}));

vi.mock('obsidian', () => ({
  App: class {},
  Modal: class {},
  Notice: class {},
  Platform: { isDesktopApp: true },
  Plugin: class {},
  PluginSettingTab: class {},
  Setting: class {},
}));

vi.mock('./llm/validation', () => ({
  testProviderGenerationForStrategy: validationMocks.testProviderGenerationForStrategy,
}));

import {
  DEFAULT_SETTINGS,
  resolveProviderProfileTone,
  SuperpowerInsideSettingTab,
  type ProviderProfileConfig,
} from './settings';

function profileWith(verification: {
  chatStatus: 'unknown' | 'success' | 'failed';
  lastError?: string;
}): ProviderProfileConfig {
  return {
    id: 'profile',
    name: 'Command Code',
    strategy: 'commandCode',
    apiKey: 'user_test',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    enabled: true,
    models: [
      {
        id: 'claude-sonnet-5-5',
        kind: 'general',
        supportedApiFormats: ['messages'],
        verification,
      },
    ],
  };
}

function setup(profile = profileWith({ chatStatus: 'unknown' })) {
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
});

describe('설정창 모델 생성 테스트', () => {
  it('성공 결과를 모델 검증 상태로 저장하고 피커 갱신을 알린다', async () => {
    validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
      valid: true,
      models: ['claude-sonnet-5-5'],
    });
    const { profile, plugin, state, refresh, button, statusEl, statusSetText } = setup();

    await state.verifyProviderProfileModel(profile, 'claude-sonnet-5-5', button, statusEl);

    expect(validationMocks.testProviderGenerationForStrategy).toHaveBeenCalledWith(
      'commandCode',
      expect.objectContaining({
        strategy: 'commandCode',
        apiFormat: 'messages',
        models: ['claude-sonnet-5-5'],
      }),
      'claude-sonnet-5-5',
    );
    expect(profile.models[0]?.verification).toMatchObject({
      chatStatus: 'success',
    });
    expect(typeof profile.models[0]?.verification.lastCheckedAt).toBe('number');
    expect(profile.models[0]?.verification).not.toHaveProperty('lastError');
    expect(plugin.saveSettings).toHaveBeenCalledWith({ reinitSearch: true, reinitMcp: false });
    expect(plugin.refreshBus.emit).toHaveBeenCalledWith('models', { status: 'success' });
    expect(statusSetText).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledWith('profile');
    expect(button.disabled).toBe(false);
  });

  it('모델 실패는 실패 상태와 오류를 기록한다', async () => {
    validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
      valid: false,
      models: [],
      error: '모델을 찾을 수 없습니다 (404)',
      failureKind: 'model',
    });
    const { profile, state, button, statusEl } = setup();

    await state.verifyProviderProfileModel(profile, 'claude-sonnet-5-5', button, statusEl);

    expect(profile.models[0]?.verification).toMatchObject({
      chatStatus: 'failed',
      lastError: '모델을 찾을 수 없습니다 (404)',
    });
    expect(typeof profile.models[0]?.verification.lastCheckedAt).toBe('number');
    expect(resolveProviderProfileTone(profile)).toBe('failed');
  });

  it('일시적 한도 실패는 이전 성공 상태를 유지하고 계속 사용할 수 있다', async () => {
    const profile = profileWith({ chatStatus: 'success' });
    validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
      valid: false,
      models: [],
      error: '요청 한도를 초과했습니다 (429). 잠시 후 다시 시도하세요.',
      failureKind: 'rate-limit',
    });
    const { state, button, statusEl } = setup(profile);

    await state.verifyProviderProfileModel(profile, 'claude-sonnet-5-5', button, statusEl);

    expect(profile.models[0]?.verification).toMatchObject({
      chatStatus: 'success',
      lastError: '요청 한도를 초과했습니다 (429). 잠시 후 다시 시도하세요.',
    });
    expect(typeof profile.models[0]?.verification.lastCheckedAt).toBe('number');
    expect(resolveProviderProfileTone(profile)).toBe('ready');
  });

  it('저장에 실패하면 검증 갱신을 복원하고 성공 알림을 보내지 않는다', async () => {
    validationMocks.testProviderGenerationForStrategy.mockResolvedValue({
      valid: true,
      models: ['claude-sonnet-5-5'],
    });
    const { profile, plugin, state, button, statusEl } = setup();
    const previousModels = profile.models;
    plugin.saveSettings.mockResolvedValue({ success: false });

    await state.verifyProviderProfileModel(profile, 'claude-sonnet-5-5', button, statusEl);

    expect(profile.models).toBe(previousModels);
    expect(plugin.refreshBus.emit).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
  });
});
