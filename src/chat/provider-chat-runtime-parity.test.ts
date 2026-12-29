import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtimeMocks = vi.hoisted(() => ({
  prepareChatProviderForModel: vi.fn(),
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
  requestUrl: vi.fn(),
}));
vi.mock('../utils/desktop-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/desktop-stream')>();
  const { providerStreamFixture } = await import('../test/provider-stream-fixture');
  return { ...actual, desktopFetch: providerStreamFixture };
});
vi.mock('../llm/provider-resolution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../llm/provider-resolution')>();
  return {
    ...actual,
    prepareChatProviderForModel: runtimeMocks.prepareChatProviderForModel,
  };
});

import { requestUrl } from 'obsidian';
import { ChatView } from './view';
import type { ChatMessageWithMeta } from './types';
import type { LLMProvider } from '../llm/providers';
import { connectTestChatGPT } from '../test/chatgpt';
import {
  PROVIDER_WIRE_CASES,
  type ProviderWireCase,
} from '../test/provider-strategy-coverage';
import {
  expectedDefaultUsage,
  providerForFeature,
  requestCall,
  respondText,
  streamReasoningUsageBody,
} from '../test/provider-product-fixtures';

const requestMock = vi.mocked(requestUrl);

interface ChatRuntimeView {
  inputArea: { value: string; focus(...args: unknown[]): void };
  messages: ChatMessageWithMeta[];
  activeRun: unknown;
  session: {
    filePath: string | null;
    title: string;
    isDirty: boolean;
    providerSessionId: string;
  };
  updateMessage: ReturnType<typeof vi.fn>;
  setLoading: ReturnType<typeof vi.fn>;
  saveCurrentSession: ReturnType<typeof vi.fn>;
  summarizeCurrentSessionTitle: ReturnType<typeof vi.fn>;
  isStreaming: boolean;
  plugin: {
    settings: { pluginAwareEnabled: boolean; chat: { defaultModel: string } };
    getRetrievalReadiness: () => string;
  };
  modelSelectEl: { value: string };
  handleSend(text?: string): Promise<void>;
}

function createHarness(testCase: ProviderWireCase) {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('window', globalThis);
  const stored: ChatMessageWithMeta[] = [];
  const modelRef = `profile:profile:${testCase.model}`;
  const context = vi.fn().mockResolvedValue({
    systemPrompt: null,
    attachments: [],
    citations: [],
    warnings: [],
    vaultSearchEnabled: false,
  });
  const updateMessage = vi.fn(
    (
      id: string,
      content: string,
      done: boolean,
      reasoning?: string,
      toolCalls?: ChatMessageWithMeta['toolCalls'],
      meta: Partial<ChatMessageWithMeta> = {},
    ) => {
      const message = stored.find((item) => item.id === id);
      if (!message) return;
      message.content = content;
      if (reasoning !== undefined) message.reasoning = reasoning;
      if (toolCalls !== undefined) message.toolCalls = toolCalls;
      Object.assign(message, meta);
      if (done && message.status === undefined) message.status = 'complete';
    },
  );
  const saveCurrentSession = vi.fn().mockResolvedValue(undefined);
  const summarizeCurrentSessionTitle = vi.fn();
  const rawView: unknown = Object.create(ChatView.prototype);
  const view = rawView as ChatRuntimeView;
  const setLoading = vi.fn((loading: boolean) => {
    view.isStreaming = loading;
  });
  Object.assign(view, {
    app: { workspace: { getActiveFile: () => null, iterateAllLeaves: vi.fn() } },
    plugin: {
      settings: {
        pluginAwareEnabled: false,
        chat: { defaultModel: modelRef },
      },
      getRetrievalReadiness: () => 'ready',
    },
    session: {
      filePath: null,
      title: '임시 제목',
      isDirty: false,
      providerSessionId: `session-${testCase.strategy}`,
    },
    inputArea: { value: '', focus: vi.fn() },
    messages: stored,
    activeVariantByRoot: new Map(),
    compatibilityToolModels: new Set(),
    indexedReviewCache: new Map(),
    messageEls: new Map(),
    runTokenSequence: 0,
    localToolCallSequence: 0,
    pendingRegeneration: null,
    isStreaming: false,
    modelSelectEl: { value: modelRef },
    activeRun: null,
    abortController: null,
    setLoading,
    getDraftAttachmentIds: () => [],
    autoResizeInput: vi.fn(),
    renderContextPreview: vi.fn(),
    parseMentions: () => [],
    getMentionedServerNames: () => [],
    getEffectiveMcpServerNames: () => [],
    getMentionOnlyServers: () => [],
    buildPromptContext: context,
    addMessage: (
      role: ChatMessageWithMeta['role'],
      content: string,
      _reasoning?: unknown,
      _tools?: unknown,
      meta: Partial<ChatMessageWithMeta> = {},
    ) => {
      const id = `message-${stored.length}`;
      stored.push({
        id,
        role,
        content,
        status: 'complete',
        timestamp: stored.length + 1,
        createdAt: '',
        updatedAt: '',
        ...meta,
      });
      return id;
    },
    updateMessage,
    markDirtyAndAutoSave: vi.fn(),
    validateAssistantSources: () => [],
    saveCurrentSession,
    summarizeCurrentSessionTitle,
    formatErrorDetail: (_key: string, _model: string, detail: string) => detail,
    cancelRunningToolCalls: (calls?: ChatMessageWithMeta['toolCalls']) => calls,
  });
  return {
    view,
    context,
    stored,
    updateMessage,
    saveCurrentSession,
    summarizeCurrentSessionTitle,
    setLoading,
    modelRef,
  };
}

function prepareProvider(testCase: ProviderWireCase): LLMProvider {
  const provider = providerForFeature(testCase, {
    capabilityOverrides: { maxToolRounds: 0 },
  });
  runtimeMocks.prepareChatProviderForModel.mockResolvedValue({
    provider,
    providerKey: `profile:${testCase.strategy}`,
    providerLabel: `Synthetic ${testCase.name}`,
    model: testCase.model,
  });
  return provider;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  requestMock.mockReset();
  runtimeMocks.prepareChatProviderForModel.mockReset();
  connectTestChatGPT('profile');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ChatView 실제 전송 런타임 제공자 매트릭스', () => {
  it('모든 제공자 전략과 wire 형식 케이스를 사용한다', () => {
    expect(
      new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.strategy)).size,
    ).toBe(10);
    expect(new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.format)).size).toBe(5);
  });

  it.each(PROVIDER_WIRE_CASES.map((testCase) => [testCase.name, testCase] as const))(
    '%s 전송은 추론·사용량·메타데이터·세션 ID·제목·저장을 한 흐름으로 연결한다',
    async (_name, testCase) => {
      respondText(requestMock, streamReasoningUsageBody(testCase.format));
      const harness = createHarness(testCase);
      prepareProvider(testCase);

      await harness.view.handleSend('합성 질문');

      expect(runtimeMocks.prepareChatProviderForModel).toHaveBeenCalledExactlyOnceWith(
        harness.view.plugin.settings,
        harness.modelRef,
        `session-${testCase.strategy}`,
      );
      const request = requestCall(requestMock);
      expect(request.body).toContain('합성 질문');
      if (testCase.apiKey) {
        expect(request.body).not.toContain(testCase.apiKey);
        expect(request.url).not.toContain(testCase.apiKey);
      }

      const user = harness.stored.find((message) => message.role === 'user');
      expect(user).toMatchObject({
        content: '합성 질문',
        providerKey: `profile:${testCase.strategy}`,
        model: testCase.model,
      });
      const assistant = harness.stored.at(-1);
      if (!assistant) throw new Error('어시스턴트 메시지가 없습니다');
      expect(assistant).toMatchObject({
        role: 'assistant',
        content: 'Answer',
        reasoning: 'Thought',
        providerKey: `profile:${testCase.strategy}`,
        providerLabel: `Synthetic ${testCase.name}`,
        model: testCase.model,
        stopReason: 'complete',
        turnStage: 'complete',
      });
      const expectedUsage = expectedDefaultUsage(testCase.format);
      expect(assistant.usageSnapshot).toEqual({
        requests: 1,
        reportedRequests: 1,
        ...expectedUsage,
        totalTokens:
          expectedUsage.totalTokens ??
          (expectedUsage.inputTokens ?? 0) + (expectedUsage.outputTokens ?? 0),
      });
      expect(harness.saveCurrentSession).toHaveBeenCalled();
      expect(harness.summarizeCurrentSessionTitle).toHaveBeenCalledOnce();
      expect(harness.setLoading).toHaveBeenLastCalledWith(false);
      expect(harness.view.isStreaming).toBe(false);
      expect(harness.view.inputArea.value).toBe('');
    },
  );

  it.each(PROVIDER_WIRE_CASES.map((testCase) => [testCase.name, testCase] as const))(
    '%s 전송 실패는 오류 상태로 저장하고 로딩·제목·입력을 일관되게 정리한다',
    async (_name, testCase) => {
      requestMock.mockRejectedValueOnce(new Error('synthetic provider failure'));
      const harness = createHarness(testCase);
      prepareProvider(testCase);
      harness.view.inputArea.value = '실패 질문';

      await harness.view.handleSend();

      const assistant = harness.stored.at(-1);
      if (!assistant) throw new Error('어시스턴트 메시지가 없습니다');
      expect(assistant.role).toBe('assistant');
      expect(assistant.status).toBe('error');
      expect(assistant.stopReason).toBe('error');
      expect(JSON.stringify(assistant)).toContain('synthetic provider failure');
      expect(harness.saveCurrentSession).toHaveBeenCalled();
      expect(harness.summarizeCurrentSessionTitle).not.toHaveBeenCalled();
      expect(harness.setLoading).toHaveBeenLastCalledWith(false);
      expect(harness.view.isStreaming).toBe(false);
    },
  );

  it.each(PROVIDER_WIRE_CASES.map((testCase) => [testCase.name, testCase] as const))(
    '%s 전송은 세션 providerSessionId를 메타데이터와 함께 유지한다',
    async (_name, testCase) => {
      respondText(requestMock, streamReasoningUsageBody(testCase.format));
      const harness = createHarness(testCase);
      prepareProvider(testCase);
      Object.assign(harness.view.session, { providerSessionId: 'resumed-session-id' });

      await harness.view.handleSend('후속 질문');

      expect(runtimeMocks.prepareChatProviderForModel).toHaveBeenLastCalledWith(
        harness.view.plugin.settings,
        harness.modelRef,
        'resumed-session-id',
      );
      expect(harness.view.session.providerSessionId).toBe('resumed-session-id');
    },
  );
});
