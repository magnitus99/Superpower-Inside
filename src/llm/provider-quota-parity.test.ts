import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderProfileConfig, ProviderStrategyKey } from '../settings';
import { ALL_PROVIDER_STRATEGIES } from '../test/provider-strategy-coverage';
import { setLanguage, t } from '../i18n';
import {
  fetchProviderQuota,
  getProviderQuotaIdentity,
  type ProviderQuotaResult,
} from './provider-quota-api';
import { getProviderQuotaDisplay, renderProviderQuota } from './provider-quota-display';
import { ProviderQuotaService } from './provider-quota-service';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  chatCredentials: vi.fn(),
  geminiCredentials: vi.fn(),
  chatConnected: true,
  geminiConnected: true,
  chatRevision: 0,
  geminiRevision: 0,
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
  requestUrl: mocks.request,
}));
vi.mock('./chatgpt-oauth', () => ({
  chatGPTOAuth: {
    credentials: mocks.chatCredentials,
    isConnected: () => mocks.chatConnected,
    getRevision: () => mocks.chatRevision,
  },
}));
vi.mock('./google-gemini-oauth', () => ({
  googleGeminiOAuth: {
    credentials: mocks.geminiCredentials,
    isConnected: () => mocks.geminiConnected,
    getRevision: () => mocks.geminiRevision,
  },
}));

interface QuotaRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  throw?: boolean;
}

interface MockResponse {
  status: number;
  json: unknown;
  headers: Record<string, string>;
}

interface ParityCase {
  name: string;
  strategy: ProviderStrategyKey;
  profile: ProviderProfileConfig;
  respond: (request: QuotaRequest) => MockResponse;
  assertRequest?: (request: QuotaRequest) => void;
  expectedStatus: ProviderQuotaResult['status'];
  expectedReason?: string;
  expectedText: string;
  expectedTextStatus: string;
  requestsPerCycle: number;
}

function response(json: unknown, status = 200, headers: Record<string, string> = {}): MockResponse {
  return { status, json, headers };
}

function profile(
  strategy: ProviderStrategyKey,
  overrides: Partial<ProviderProfileConfig> = {},
): ProviderProfileConfig {
  return {
    id: `profile-${strategy}`,
    name: strategy,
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

function expectJsonBody(request: QuotaRequest, expected: unknown): void {
  expect(JSON.parse(request.body ?? '{}')).toEqual(expected);
}

const CHATGPT_USAGE = 'https://chatgpt.com/backend-api/wham/usage';
const GEMINI_QUOTA = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota';
const GEMINI_CREDITS = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const OPENCODE_GO_USAGE = 'https://opencode.ai/zen/go/v1/usage';
const OPENROUTER_CREDITS = 'https://openrouter.ai/api/v1/credits';
const OLLAMA_BALANCE = 'https://ollama.com/api/balance';
const COMMAND_CODE_CREDITS = 'https://api.commandcode.ai/v1/billing/credits';

const cases: ParityCase[] = [
  {
    name: 'openAIChatGPT OAuth',
    strategy: 'openAIChatGPT',
    profile: profile('openAIChatGPT', { apiKey: '' }),
    respond: (request) => {
      expect(request.url).toBe(CHATGPT_USAGE);
      return response({
        rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18000 } },
      });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'GET',
        headers: {
          Authorization: 'Bearer synthetic-token',
          'ChatGPT-Account-Id': 'synthetic-account',
          Accept: 'application/json',
          originator: 'superpower-inside',
        },
      });
    },
    expectedStatus: 'ready',
    expectedText: '5시간 · 60% 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'gemini OAuth',
    strategy: 'gemini',
    profile: profile('gemini', { apiKey: '', geminiAuthMode: 'oauth' }),
    respond: (request) => {
      if (request.url === GEMINI_QUOTA) {
        expectJsonBody(request, { project: 'synthetic-project' });
        return response({ buckets: [{ modelId: 'synthetic-model', remainingFraction: 0.3 }] });
      }
      expect(request.url).toBe(GEMINI_CREDITS);
      expectJsonBody(request, {
        metadata: {
          ideType: 'IDE_UNSPECIFIED',
          platform: 'PLATFORM_UNSPECIFIED',
          pluginType: 'GEMINI',
        },
      });
      return response({
        paidTier: {
          availableCredits: [{ creditType: 'GOOGLE_ONE_AI', creditAmount: '12' }],
        },
      });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'POST',
        headers: {
          Authorization: 'Bearer synthetic-token',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      });
    },
    expectedStatus: 'ready',
    expectedText: '기간 미제공 · 30% 남음 · 크레딧 12 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 2,
  },
  {
    name: 'gemini API key',
    strategy: 'gemini',
    profile: profile('gemini', { apiKey: 'synthetic-gemini-key', geminiAuthMode: 'apiKey' }),
    respond: () => {
      throw new Error('한도 조회 네트워크를 보내면 안 됩니다');
    },
    expectedStatus: 'unavailable',
    expectedReason: 'not-exposed',
    expectedText: '한도를 조회할 수 없습니다',
    expectedTextStatus: 'unavailable',
    requestsPerCycle: 0,
  },
  {
    name: 'opencode Go',
    strategy: 'opencode',
    profile: profile('opencode', {
      id: 'profile-opencode-go',
      apiKey: 'oc_synthetic',
      baseUrl: 'https://opencode.ai/inference/go',
    }),
    respond: (request) => {
      expect(request.url).toBe(OPENCODE_GO_USAGE);
      return response({ usage: { weekly: { percent: 60 } } });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'GET',
        headers: {
          Authorization: 'Bearer oc_synthetic',
          Accept: 'application/json',
          'x-opencode-session': 'ses_profile-opencode-go',
          'User-Agent': 'superpower-inside',
        },
      });
    },
    expectedStatus: 'ready',
    expectedText: '1주 · 40% 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'opencode Zen',
    strategy: 'opencode',
    profile: profile('opencode', {
      apiKey: 'oc_synthetic',
      baseUrl: 'https://opencode.ai/inference',
    }),
    respond: () => {
      throw new Error('한도 조회 네트워크를 보내면 안 됩니다');
    },
    expectedStatus: 'unavailable',
    expectedReason: 'not-exposed',
    expectedText: '한도를 조회할 수 없습니다',
    expectedTextStatus: 'unavailable',
    requestsPerCycle: 0,
  },
  {
    name: 'openRouter',
    strategy: 'openRouter',
    profile: profile('openRouter', { apiKey: 'sk-or-synthetic' }),
    respond: (request) => {
      expect(request.url).toBe(OPENROUTER_CREDITS);
      return response({ data: { total_credits: 40, total_usage: 13 } });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'GET',
        headers: { Authorization: 'Bearer sk-or-synthetic', Accept: 'application/json' },
      });
    },
    expectedStatus: 'ready',
    expectedText: '크레딧 $27.00 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'ollamaCloud',
    strategy: 'ollamaCloud',
    profile: profile('ollamaCloud', { apiKey: 'ollama-synthetic' }),
    respond: (request) => {
      expect(request.url).toBe(OLLAMA_BALANCE);
      return response({
        included: { allowance_usd: 100, balance_usd: 20 },
        purchased: { balance_usd: 8 },
      });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'GET',
        headers: { Authorization: 'Bearer ollama-synthetic', Accept: 'application/json' },
      });
    },
    expectedStatus: 'ready',
    expectedText: '1개월 · 20% 남음 · 크레딧 $8.00 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'ollama Cloud base URL',
    strategy: 'ollama',
    profile: profile('ollama', {
      apiKey: 'ollama-synthetic',
      baseUrl: 'https://ollama.com',
    }),
    respond: (request) => {
      expect(request.url).toBe(OLLAMA_BALANCE);
      return response({
        included: { allowance_usd: 100, balance_usd: 20 },
        purchased: { balance_usd: 8 },
      });
    },
    expectedStatus: 'ready',
    expectedText: '1개월 · 20% 남음 · 크레딧 $8.00 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'ollama 로컬',
    strategy: 'ollama',
    profile: profile('ollama', { apiKey: '', baseUrl: 'http://localhost:11434' }),
    respond: () => {
      throw new Error('로컬 한도 조회를 보내면 안 됩니다');
    },
    expectedStatus: 'not-applicable',
    expectedText: '로컬 · 원격 한도 없음',
    expectedTextStatus: 'not-applicable',
    requestsPerCycle: 0,
  },
  {
    name: 'openai API key',
    strategy: 'openai',
    profile: profile('openai', { apiKey: 'sk-synthetic' }),
    respond: () => {
      throw new Error('공개되지 않은 한도 경로를 요청하면 안 됩니다');
    },
    expectedStatus: 'unavailable',
    expectedReason: 'not-exposed',
    expectedText: '한도를 조회할 수 없습니다',
    expectedTextStatus: 'unavailable',
    requestsPerCycle: 0,
  },
  {
    name: 'claude API key',
    strategy: 'claude',
    profile: profile('claude', { apiKey: 'sk-ant-synthetic' }),
    respond: () => {
      throw new Error('공개되지 않은 한도 경로를 요청하면 안 됩니다');
    },
    expectedStatus: 'unavailable',
    expectedReason: 'not-exposed',
    expectedText: '한도를 조회할 수 없습니다',
    expectedTextStatus: 'unavailable',
    requestsPerCycle: 0,
  },
  {
    name: 'commandCode',
    strategy: 'commandCode',
    profile: profile('commandCode', {
      id: 'profile-command-code',
      apiKey: 'user_synthetic',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
    }),
    respond: (request) => {
      expect(request.url).toBe(COMMAND_CODE_CREDITS);
      return response({
        credits: { monthlyCredits: 7.69, purchasedCredits: 1, freeCredits: 0.31 },
        windowLimits: {
          limited: true,
          fiveHour: { used: 3, cap: 14, exceeded: false, resetAt: 0 },
          weekly: { used: 5, cap: 35, exceeded: false, resetAt: 1797683379006 },
        },
      });
    },
    assertRequest: (request) => {
      expect(request).toMatchObject({
        method: 'GET',
        headers: { Authorization: 'Bearer user_synthetic', Accept: 'application/json' },
      });
    },
    expectedStatus: 'ready',
    expectedText: '5시간 · 78.57% 남음 · 크레딧 $9.00 남음',
    expectedTextStatus: 'ready',
    requestsPerCycle: 1,
  },
  {
    name: 'openAICompatible',
    strategy: 'openAICompatible',
    profile: profile('openAICompatible', {
      apiKey: 'gateway-synthetic',
      baseUrl: 'https://example.invalid/v1',
    }),
    respond: () => {
      throw new Error('사용자 지정 엔드포인트에 한도 조회를 보내면 안 됩니다');
    },
    expectedStatus: 'unsupported',
    expectedText: '자동 조회 미지원',
    expectedTextStatus: 'unsupported',
    requestsPerCycle: 0,
  },
];

interface QuotaElementStub {
  textContent: string;
  dataset: Record<string, string>;
  attributes: Map<string, string>;
  writes: number;
  setText(text: string): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

function quotaElement(): QuotaElementStub {
  return {
    textContent: '',
    dataset: {},
    attributes: new Map(),
    writes: 0,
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

const services: ProviderQuotaService[] = [];

function installResponder(testCase: ParityCase): void {
  mocks.request.mockImplementation((request: QuotaRequest) =>
    Promise.resolve(testCase.respond(request)),
  );
}

function serviceFor(profiles: ProviderProfileConfig[], onChange = vi.fn()): ProviderQuotaService {
  const service = new ProviderQuotaService({
    getProfiles: () => profiles,
    getIntervalSeconds: () => 30,
    onChange,
  });
  services.push(service);
  return service;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  setLanguage('ko');
  mocks.request.mockReset();
  mocks.chatConnected = true;
  mocks.geminiConnected = true;
  mocks.chatRevision = 0;
  mocks.geminiRevision = 0;
  mocks.chatCredentials.mockResolvedValue({
    accessToken: 'synthetic-token',
    accountId: 'synthetic-account',
  });
  mocks.geminiCredentials.mockResolvedValue({
    accessToken: 'synthetic-token',
    projectId: 'synthetic-project',
  });
});

afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
  vi.useRealTimers();
  setLanguage('ko');
});

describe('모든 프로바이더 한도 경험 동일성', () => {
  it('테스트 목록이 모든 프로바이더 전략을 포함한다', () => {
    expect(new Set(cases.map((testCase) => testCase.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    for (const testCase of cases) expect(testCase.expectedText.trim().length).toBeGreaterThan(0);
  });
});

describe.each(cases.map((testCase) => [testCase.name, testCase] as const))(
  '제공자 경험: %s',
  (_name, testCase) => {
    it('실제 응답을 같은 상태·표시 형식과 요청 계약으로 정규화하고 DOM 표시를 멱등하게 갱신한다', async () => {
      installResponder(testCase);
      const current = structuredClone(testCase.profile);

      const state = await fetchProviderQuota(current);

      expect(state.status).toBe(testCase.expectedStatus);
      if (testCase.expectedReason) expect(state).toMatchObject({ reason: testCase.expectedReason });
      if (state.status === 'ready') {
        expect(state.snapshot.windows.length + state.snapshot.credits.length).toBeGreaterThan(0);
      }
      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);
      if (testCase.assertRequest && testCase.requestsPerCycle > 0) {
        const first = mocks.request.mock.calls[0]?.[0] as QuotaRequest | undefined;
        if (!first) throw new Error('한도 조회 요청이 없습니다');
        testCase.assertRequest(first);
      }

      const display = getProviderQuotaDisplay(current, state);
      expect(display).toMatchObject({
        text: testCase.expectedText,
        status: testCase.expectedTextStatus,
      });
      expect(display.description.trim().length).toBeGreaterThan(0);

      const element = quotaElement();
      const render = () => renderProviderQuota(element as unknown as HTMLElement, current, state);
      render();
      render();
      render();
      expect(element.textContent).toBe(testCase.expectedText);
      expect(element.dataset.quotaStatus).toBe(testCase.expectedTextStatus);
      expect(element.attributes.size).toBe(2);
      expect(element.writes).toBe(1);
    });

    it('비활성 연결은 전략과 관계없이 네트워크 없이 비활성 상태를 우선 표시한다', async () => {
      mocks.request.mockImplementation(() => {
        throw new Error('비활성 연결은 네트워크를 사용하면 안 됩니다');
      });
      const disabled = { ...structuredClone(testCase.profile), enabled: false };

      const state = await fetchProviderQuota(disabled);

      expect(state).toEqual({ status: 'disabled' });
      expect(mocks.request).not.toHaveBeenCalled();
      const display = getProviderQuotaDisplay(disabled, state);
      expect(display).toMatchObject({ text: t('quotaDisabled'), status: 'disabled' });
      const element = quotaElement();
      renderProviderQuota(element as unknown as HTMLElement, disabled, state);
      expect(element.textContent).toBe(t('quotaDisabled'));
      expect(element.dataset.quotaStatus).toBe('disabled');
    });

    it('공통 조회기가 시작·저장 반복·주기 갱신에서 같은 캐시와 중복 방지 계약을 지킨다', async () => {
      installResponder(testCase);
      const profiles = [structuredClone(testCase.profile)];
      const onChange = vi.fn();
      const service = serviceFor(profiles, onChange);

      service.start();
      await vi.advanceTimersByTimeAsync(0);
      const current = profiles[0];
      const first = service.get(current.id);
      expect(first?.status).toBe(testCase.expectedStatus);
      expect(getProviderQuotaDisplay(current, first).text).toBe(testCase.expectedText);
      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);
      expect(vi.getTimerCount()).toBe(1);

      const eventCount = onChange.mock.calls.length;
      service.configure();
      service.configure();
      service.refresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);
      expect(vi.getTimerCount()).toBe(1);
      expect(onChange.mock.calls.length).toBe(eventCount);

      await vi.advanceTimersByTimeAsync(30000);
      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle * 2);
      expect(service.get(current.id)?.status).toBe(testCase.expectedStatus);
      expect(getProviderQuotaDisplay(current, service.get(current.id)).text).toBe(
        testCase.expectedText,
      );
    });

    it('연결 키 회전은 이전 캐시를 버리고 새 세대만 조회한다', async () => {
      installResponder(testCase);
      const original = structuredClone(testCase.profile);
      const profiles = [original];
      const service = serviceFor(profiles);
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);

      const rotated = { ...original, apiKey: `${original.apiKey || 'oauth'}-rotated` };
      expect(getProviderQuotaIdentity(rotated)).not.toBe(getProviderQuotaIdentity(original));
      profiles[0] = rotated;
      expect(service.get(original.id)).toBeUndefined();
      service.configure();
      expect(service.get(original.id)).toEqual({ status: 'loading' });
      await vi.advanceTimersByTimeAsync(0);

      expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle * 2);
      expect(service.get(original.id)?.status).toBe(testCase.expectedStatus);
      expect(getProviderQuotaDisplay(rotated, service.get(original.id)).text).toBe(
        testCase.expectedText,
      );
    });

    if (testCase.requestsPerCycle > 0) {
      it('실패 응답은 모든 네트워크 프로바이더에서 같은 조회 불가와 재시도 간격으로 닫힌다', async () => {
        mocks.request.mockResolvedValue(response({}, 503));
        const profiles = [structuredClone(testCase.profile)];
        const service = serviceFor(profiles);
        service.start();
        await vi.advanceTimersByTimeAsync(0);
        const current = profiles[0];

        expect(service.get(current.id)).toEqual({ status: 'unavailable', reason: 'network' });
        expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);
        const display = getProviderQuotaDisplay(current, service.get(current.id));
        expect(display).toMatchObject({ text: t('quotaUnavailable'), status: 'unavailable' });

        service.refresh();
        service.configure();
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle);

        await vi.advanceTimersByTimeAsync(30000);
        expect(mocks.request).toHaveBeenCalledTimes(testCase.requestsPerCycle * 2);
        expect(service.get(current.id)).toEqual({ status: 'unavailable', reason: 'network' });
      });
    }
  },
);
