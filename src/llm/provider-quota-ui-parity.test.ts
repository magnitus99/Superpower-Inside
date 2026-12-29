import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { ChatView } from '../chat/view';
import { setLanguage, t } from '../i18n';
import { normalizeProviderQuotaRust } from '../core/rust-core';
import { connectTestChatGPT } from '../test/chatgpt';
import { connectTestGemini } from '../test/gemini';
import {
  buildProviderModelRef,
  DEFAULT_SETTINGS,
  getProviderProfileDisplayName,
  SuperpowerInsideSettingTab,
  type ProviderProfileConfig,
  type ProviderStrategyKey,
} from '../settings';
import { ALL_PROVIDER_STRATEGIES } from '../test/provider-strategy-coverage';
import { getProviderQuotaDisplay } from './provider-quota-display';
import type { ProviderQuotaState } from './provider-quota-service';
import { RefreshBus } from '../utils/refresh-bus';

interface UiElement {
  textContent: string;
  hidden: boolean;
  isConnected: boolean;
  dataset: Record<string, string>;
  attributes: Map<string, string>;
  writes: number;
  writesById?: Map<string, number>;
  empty(): void;
  setText(text: string): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

function uiElement(): UiElement {
  return {
    textContent: '',
    hidden: false,
    isConnected: true,
    dataset: {},
    attributes: new Map(),
    writes: 0,
    empty() {
      if (this.textContent !== '') this.writes += 1;
      this.textContent = '';
    },
    setText(text: string) {
      if (this.textContent !== text) this.writes += 1;
      this.textContent = text;
    },
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    },
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    },
  };
}

function profile(
  strategy: ProviderStrategyKey,
  id: string,
  overrides: Partial<ProviderProfileConfig> = {},
): ProviderProfileConfig {
  return {
    id,
    name: `${strategy} ${id}`,
    strategy,
    apiKey: 'synthetic-key',
    enabled: true,
    models: [
      {
        id: 'synthetic-model',
        kind: 'general',
        verification: { chatStatus: 'success' },
      },
    ],
    ...overrides,
  };
}

interface UiCase {
  name: string;
  profile: ProviderProfileConfig;
  state: ProviderQuotaState | undefined;
  expectedText: string;
  expectedStatus: string;
}

const commandCodeProfile = profile('commandCode', 'ui-command-code', {
  apiKey: 'user_synthetic',
  baseUrl: 'https://api.commandcode.ai/provider/v1',
});
const commandCodeSnapshot = normalizeProviderQuotaRust('command-code', {
  credits: { monthlyCredits: 7.69, purchasedCredits: 1, freeCredits: 0.31 },
  windowLimits: {
    limited: true,
    fiveHour: { used: 3, cap: 14, exceeded: false, resetAt: 0 },
    weekly: { used: 5, cap: 35, exceeded: false, resetAt: 1797683379006 },
  },
});
if (!commandCodeSnapshot) throw new Error('Command Code 합성 스냅샷 정규화 실패');

const cases: UiCase[] = [
  {
    name: 'openAIChatGPT',
    profile: profile('openAIChatGPT', 'ui-chatgpt', { apiKey: '' }),
    state: {
      status: 'ready',
      snapshot: {
        windows: [{ id: 'primary', remainingPercent: 60, durationSeconds: 18000 }],
        credits: [],
      },
    },
    expectedText: '5시간 · 60% 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'gemini oauth',
    profile: profile('gemini', 'ui-gemini-oauth', {
      apiKey: '',
      geminiAuthMode: 'oauth',
    }),
    state: {
      status: 'ready',
      snapshot: {
        windows: [{ id: 'gemini:synthetic', remainingPercent: 30 }],
        credits: [{ unit: 'credits', remaining: 12 }],
      },
    },
    expectedText: '기간 미제공 · 30% 남음 · 크레딧 12 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'gemini api key',
    profile: profile('gemini', 'ui-gemini-key', {
      apiKey: 'synthetic-gemini',
      geminiAuthMode: 'apiKey',
    }),
    state: { status: 'unavailable', reason: 'not-exposed' },
    expectedText: '한도를 조회할 수 없습니다',
    expectedStatus: 'unavailable',
  },
  {
    name: 'opencode Go',
    profile: profile('opencode', 'ui-opencode-go', {
      apiKey: 'oc_synthetic',
      baseUrl: 'https://opencode.ai/inference/go',
    }),
    state: {
      status: 'ready',
      snapshot: {
        windows: [{ id: 'weekly', remainingPercent: 40, period: 'week' }],
        credits: [],
      },
    },
    expectedText: '1주 · 40% 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'opencode Zen',
    profile: profile('opencode', 'ui-opencode-zen', {
      apiKey: 'oc_synthetic',
      baseUrl: 'https://opencode.ai/inference',
    }),
    state: { status: 'unavailable', reason: 'not-exposed' },
    expectedText: '한도를 조회할 수 없습니다',
    expectedStatus: 'unavailable',
  },
  {
    name: 'claude',
    profile: profile('claude', 'ui-claude', { apiKey: 'sk-ant-synthetic' }),
    state: { status: 'unavailable', reason: 'not-exposed' },
    expectedText: '한도를 조회할 수 없습니다',
    expectedStatus: 'unavailable',
  },
  {
    name: 'ollama local',
    profile: profile('ollama', 'ui-ollama-local', {
      apiKey: '',
      baseUrl: 'http://localhost:11434',
    }),
    state: { status: 'not-applicable' },
    expectedText: '로컬 · 원격 한도 없음',
    expectedStatus: 'not-applicable',
  },
  {
    name: 'ollamaCloud',
    profile: profile('ollamaCloud', 'ui-ollama-cloud', { apiKey: 'ollama-synthetic' }),
    state: {
      status: 'ready',
      snapshot: {
        windows: [{ id: 'included', remainingPercent: 20, period: 'month' }],
        credits: [{ unit: 'USD', remaining: 8 }],
      },
    },
    expectedText: '1개월 · 20% 남음 · 크레딧 $8.00 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'openRouter',
    profile: profile('openRouter', 'ui-openrouter', { apiKey: 'sk-or-synthetic' }),
    state: {
      status: 'ready',
      snapshot: {
        windows: [],
        credits: [{ unit: 'USD', remaining: 27 }],
      },
    },
    expectedText: '크레딧 $27.00 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'openai',
    profile: profile('openai', 'ui-openai', { apiKey: 'sk-synthetic' }),
    state: { status: 'unavailable', reason: 'not-exposed' },
    expectedText: '한도를 조회할 수 없습니다',
    expectedStatus: 'unavailable',
  },
  {
    name: 'commandCode',
    profile: commandCodeProfile,
    state: { status: 'ready', snapshot: commandCodeSnapshot },
    expectedText: '5시간 · 78.57% 남음 · 크레딧 $9.00 남음',
    expectedStatus: 'ready',
  },
  {
    name: 'commandCode disabled',
    profile: { ...commandCodeProfile, id: 'ui-command-code-off', enabled: false },
    state: { status: 'disabled' },
    expectedText: '연결 비활성',
    expectedStatus: 'disabled',
  },
  {
    name: 'openAICompatible',
    profile: profile('openAICompatible', 'ui-custom', {
      apiKey: 'gateway-synthetic',
      baseUrl: 'https://example.invalid/v1',
    }),
    state: undefined,
    expectedText: '자동 조회 미지원',
    expectedStatus: 'unsupported',
  },
];

const profiles = cases.map((testCase) => testCase.profile);
const states = new Map<string, ProviderQuotaState | undefined>(
  cases.map((testCase) => [testCase.profile.id, testCase.state]),
);

beforeEach(() => {
  setLanguage('ko');
});

describe('모든 프로바이더 사용자 경험 동일성 (Obsidian 설정·채팅 UI)', () => {
  it('UI 테스트가 모든 프로바이더 전략과 인증 모드를 포함한다', () => {
    expect(new Set(cases.map((testCase) => testCase.profile.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
  });

  it('채팅 모델 선택 옆 한도 슬롯이 모든 프로바이더를 같은 형식으로 표시하고 같은 값은 다시 쓰지 않는다', () => {
    const quotaEl = uiElement();
    const firstRef = buildProviderModelRef(cases[0].profile.id, 'synthetic-model');
    const view = Object.assign(Object.create(ChatView.prototype), {
      modelQuotaEl: quotaEl,
      modelSelectEl: { value: firstRef },
      plugin: {
        settings: {
          ...structuredClone(DEFAULT_SETTINGS),
          providerProfiles: profiles,
          chat: { ...structuredClone(DEFAULT_SETTINGS.chat), defaultModel: firstRef },
        },
        providerQuota: { get: (id: string) => states.get(id) },
      },
    }) as unknown as {
      modelQuotaEl: UiElement;
      modelSelectEl: { value: string };
      renderModelQuota(): void;
    };

    for (const testCase of cases) {
      view.modelSelectEl.value = buildProviderModelRef(testCase.profile.id, 'synthetic-model');
      view.renderModelQuota();
      const display = getProviderQuotaDisplay(testCase.profile, testCase.state);
      expect(display.text).toBe(testCase.expectedText);
      expect(quotaEl.hidden).toBe(false);
      expect(quotaEl.textContent).toBe(testCase.expectedText);
      expect(quotaEl.dataset.quotaStatus).toBe(testCase.expectedStatus);
      expect(quotaEl.getAttribute('title')).toBe(display.description);
      expect(quotaEl.getAttribute('aria-label')).toBe(display.description);
      const writes = quotaEl.writes;
      view.renderModelQuota();
      expect(quotaEl.writes).toBe(writes);
    }

    view.modelSelectEl.value = '';
    view.renderModelQuota();
    expect(quotaEl.hidden).toBe(true);
    expect(quotaEl.textContent).toBe('');

    view.modelSelectEl.value = buildProviderModelRef(commandCodeProfile.id, 'synthetic-model');
    view.renderModelQuota();
    expect(quotaEl.hidden).toBe(false);
    expect(quotaEl.textContent).toBe('5시간 · 78.57% 남음 · 크레딧 $9.00 남음');
  });

  it('설정 연결 목록의 한도 갱신이 모든 프로바이더에 같은 표시를 적용하고 무관한 행을 다시 쓰지 않는다', () => {
    const bus = new RefreshBus();
    const plugin = {
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        providerProfiles: profiles,
      },
      refreshBus: bus,
      providerQuota: { get: (id: string) => states.get(id) },
    };
    const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
    const internal = tab as unknown as {
      providerQuotaElements: Map<string, UiElement>;
      refreshProviderQuotas(profileId?: string): void;
      registerQuotaRefreshEvents(): void;
    };
    const elements = new Map<string, UiElement>();
    for (const testCase of cases) {
      const element = uiElement();
      elements.set(testCase.profile.id, element);
      internal.providerQuotaElements.set(testCase.profile.id, element);
    }
    internal.registerQuotaRefreshEvents();

    internal.refreshProviderQuotas();
    for (const testCase of cases) {
      const element = elements.get(testCase.profile.id);
      if (!element) throw new Error(`한도 요소가 없습니다: ${testCase.profile.id}`);
      const display = getProviderQuotaDisplay(testCase.profile, testCase.state);
      expect(display.text).toBe(testCase.expectedText);
      expect(element.textContent).toBe(testCase.expectedText);
      expect(element.dataset.quotaStatus).toBe(testCase.expectedStatus);
      expect(element.getAttribute('title')).toBe(display.description);
      expect(element.getAttribute('aria-label')).toBe(display.description);
    }

    const writes = new Map(
      [...elements.entries()].map(([id, element]) => [id, element.writes] as const),
    );
    internal.refreshProviderQuotas();
    for (const [id, element] of elements) expect(element.writes).toBe(writes.get(id));

    const commandElement = elements.get(commandCodeProfile.id);
    if (!commandElement) throw new Error('Command Code 한도 요소가 없습니다');
    const otherElement = elements.get('ui-openrouter');
    if (!otherElement) throw new Error('OpenRouter 한도 요소가 없습니다');
    const otherWrites = otherElement.writes;
    states.set(commandCodeProfile.id, {
      status: 'unavailable',
      reason: 'permission',
    });
    internal.refreshProviderQuotas(commandCodeProfile.id);
    expect(commandElement.textContent).toBe(t('quotaUnavailable'));
    expect(commandElement.dataset.quotaStatus).toBe('unavailable');
    expect(commandElement.writes).toBe(writes.get(commandCodeProfile.id)! + 1);
    expect(otherElement.writes).toBe(otherWrites);

    states.set('ui-openrouter', {
      status: 'ready',
      snapshot: { windows: [], credits: [{ unit: 'USD', remaining: 5 }] },
    });
    bus.emit('quota', { status: 'success', detail: 'ui-openrouter' });
    expect(otherElement.textContent).toBe('크레딧 $5.00 남음');
    expect(otherElement.dataset.quotaStatus).toBe('ready');
    expect(otherElement.writes).toBe(otherWrites + 1);

    states.set(commandCodeProfile.id, { status: 'ready', snapshot: commandCodeSnapshot });
    bus.emit('quota', { status: 'success', detail: commandCodeProfile.id });
    expect(commandElement.textContent).toBe('5시간 · 78.57% 남음 · 크레딧 $9.00 남음');
    expect(commandElement.dataset.quotaStatus).toBe('ready');
  });

  it('채팅 모델 선택은 모든 프로바이더를 같은 라벨 규칙과 정렬로 제공하고 비활성 연결만 제외한다', () => {
    connectTestChatGPT('ui-chatgpt');
    connectTestGemini('ui-gemini-oauth');
    const select = selectStub();
    const quotaEl = uiElement();
    const defaultRef = buildProviderModelRef(commandCodeProfile.id, 'synthetic-model');
    const view = Object.assign(Object.create(ChatView.prototype), {
      modelSelectEl: select,
      modelQuotaEl: quotaEl,
      readinessEl: null,
      plugin: {
        settings: {
          ...structuredClone(DEFAULT_SETTINGS),
          providerProfiles: profiles,
          chat: { ...structuredClone(DEFAULT_SETTINGS.chat), defaultModel: defaultRef },
        },
      },
    }) as unknown as { populateModelSelect(): void; modelSelectEl: SelectStub };

    view.populateModelSelect();

    const expected = cases
      .filter((testCase) => testCase.profile.enabled)
      .map((testCase) => {
        const value = buildProviderModelRef(testCase.profile.id, 'synthetic-model');
        const label = `${getProviderProfileDisplayName(testCase.profile)} / synthetic-model`;
        return [value, label] as const;
      })
      .sort((left, right) => (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0));
    expect(select.options.map((option) => [option.value, option.text])).toEqual(expected);
    expect(select.value).toBe(defaultRef);
    expect(select.disabled).toBe(false);
    expect(quotaEl.hidden).toBe(false);
  });

  it('모델이 비어 있는 모든 프로바이더는 채팅 모델 선택에서 같은 빈 상태 안내를 표시한다', () => {
    connectTestChatGPT('ui-chatgpt');
    connectTestGemini('ui-gemini-oauth');
    for (const testCase of cases) {
      const select = selectStub();
      const quotaEl = uiElement();
      const profile = { ...structuredClone(testCase.profile), models: [] };
      const view = Object.assign(Object.create(ChatView.prototype), {
        modelSelectEl: select,
        modelQuotaEl: quotaEl,
        readinessEl: null,
        plugin: {
          settings: {
            ...structuredClone(DEFAULT_SETTINGS),
            providerProfiles: [profile],
            chat: { ...structuredClone(DEFAULT_SETTINGS.chat), defaultModel: '' },
          },
        },
      }) as unknown as { populateModelSelect(): void };

      view.populateModelSelect();

      expect(select.options).toEqual([{ value: '', text: t('noModelsEnabled') }]);
      expect(select.disabled).toBe(true);
      expect(quotaEl.hidden).toBe(true);
    }
  });
});

interface OptionStub {
  value: string;
  text: string;
}

interface SelectStub {
  options: OptionStub[];
  value: string;
  disabled: boolean;
  empty(): void;
  createEl(tag: string): OptionStub;
}

function selectStub(): SelectStub {
  return {
    options: [],
    value: '',
    disabled: false,
    empty() {
      this.options = [];
    },
    createEl(tag: string) {
      if (tag !== 'option') throw new Error(`지원하지 않는 요소: ${tag}`);
      const option = { value: '', text: '' };
      this.options.push(option);
      return option;
    },
  };
}
