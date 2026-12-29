import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectTestChatGPT, completedChatGPTResponse } from '../test/chatgpt';
import {
  ALL_PROVIDER_STRATEGIES,
  PROVIDER_WIRE_CASES as cases,
  PROVIDER_WIRE_FORMATS,
  type ProviderWireCase as E2ECase,
  type ProviderWireFormat as WireFormat,
} from '../test/provider-strategy-coverage';
import {
  buildProviderModelRef,
  DEFAULT_SETTINGS,
  migrateLegacyProviderProfiles,
  resolveChatModelPlan,
  resolveProviderModelVerification,
  resolveProviderProfileState,
  resolveUsableProviderModelRef,
  type SuperpowerInsideSettings,
} from '../settings';
import { createChatProviderForModel, prepareChatProviderForModel } from './provider-resolution';
import { resolveAutomaticProviderApiFormat } from './provider-api-format';
import { fetchProviderModelsForStrategy, testProviderGenerationForStrategy } from './validation';
import type { StreamChunk } from './providers';

const route = vi.hoisted(() => ({ url: '' }));

vi.mock('obsidian', () => ({
  App: class {},
  Modal: class {},
  Notice: class {},
  Platform: { isDesktopApp: true },
  Plugin: class {},
  PluginSettingTab: class {},
  Setting: class {},
  TFile: class {},
  TFolder: class {},
  setIcon: vi.fn(),
  requestUrl: async (params: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    throw?: boolean;
  }) => {
    const target = new URL(params.url);
    const response = await fetch(new URL(`${target.pathname}${target.search}`, route.url), {
      method: params.method ?? 'GET',
      headers: params.headers,
      body: params.body,
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    if (params.throw !== false && !response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return {
      status: response.status,
      text,
      json,
      headers,
      arrayBuffer: new ArrayBuffer(0),
    };
  },
}));

vi.mock('../utils/desktop-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/desktop-stream')>();
  return {
    ...actual,
    desktopFetch: (input: string | URL, init?: RequestInit) => {
      const target = new URL(String(input));
      return actual.desktopFetch(new URL(`${target.pathname}${target.search}`, route.url), init);
    },
  };
});

interface CapturedRequest {
  method: string;
  path: string;
  pathname: string;
  search: string;
  headers: IncomingMessage['headers'];
  body: string;
}

interface MockResponse {
  status?: number;
  contentType?: string;
  body: string;
}

const servers: Server[] = [];
const requests: CapturedRequest[] = [];
let activeCase: E2ECase;

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  route.url = '';
});

beforeEach(() => {
  requests.length = 0;
});

function streamBody(format: WireFormat, text = '모의 응답'): string {
  if (format === 'ollama') {
    return `${JSON.stringify({ message: { content: text }, done: false })}\n${JSON.stringify({ done: true })}\n`;
  }
  if (format === 'messages') {
    return `data: ${JSON.stringify({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    })}\n\ndata: {"type":"message_stop"}\n\n`;
  }
  if (format === 'gemini') {
    return `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    })}\n\n`;
  }
  if (format === 'responses') {
    return (
      `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: text })}\n\n` +
      completedChatGPTResponse([{ type: 'message', content: [{ type: 'output_text', text }] }])
    );
  }
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
}

function supportedEndpoints(testCase: E2ECase): string[] {
  if (testCase.format === 'messages') return ['/messages'];
  if (testCase.format === 'responses') return ['/chat/completions', '/responses'];
  return ['/chat/completions'];
}

function modelListResponse(testCase: E2ECase): MockResponse {
  const { model, strategy, format } = testCase;
  if (strategy === 'claude') {
    return {
      body: JSON.stringify({
        data: [
          {
            id: model,
            display_name: model,
            max_input_tokens: 120000,
            max_tokens: 4096,
          },
        ],
      }),
    };
  }
  if (strategy === 'ollama' || strategy === 'ollamaCloud') {
    return { body: JSON.stringify({ models: [{ name: model }] }) };
  }
  if (strategy === 'gemini' || (strategy === 'openAICompatible' && format === 'gemini')) {
    return {
      body: JSON.stringify({
        models: [
          {
            name: `models/${model}`,
            displayName: model,
            inputTokenLimit: 128000,
            outputTokenLimit: 4096,
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      }),
    };
  }
  if (strategy === 'openAIChatGPT') {
    return {
      body: JSON.stringify({ models: [{ slug: model, context_window: 128000 }] }),
    };
  }
  if (strategy === 'openRouter') {
    return {
      body: JSON.stringify({
        data: [
          {
            id: model,
            name: model,
            context_length: 128000,
            top_provider: { context_length: 128000, max_completion_tokens: 4096 },
          },
        ],
      }),
    };
  }
  if (strategy === 'commandCode') {
    return {
      body: JSON.stringify({
        object: 'list',
        data: [
          {
            id: model,
            name: model,
            context_length: 128000,
            supported_endpoints: supportedEndpoints(testCase),
          },
        ],
      }),
    };
  }
  if (strategy === 'opencode') {
    return {
      body: JSON.stringify({
        object: 'list',
        data: [{ id: model, name: model, context_length: 128000 }],
      }),
    };
  }
  return {
    body: JSON.stringify({
      data: [{ id: model, name: model, context_length: 128000 }],
    }),
  };
}

function detailResponse(testCase: E2ECase): MockResponse | null {
  const { strategy, model } = testCase;
  if (strategy === 'claude') {
    return {
      body: JSON.stringify({
        id: model,
        display_name: model,
        max_input_tokens: 120000,
        max_tokens: 4096,
      }),
    };
  }
  if (strategy === 'ollama' || strategy === 'ollamaCloud') {
    return {
      body: JSON.stringify({
        model_info: { 'general.architecture': 'llama', 'llama.context_length': 128000 },
      }),
    };
  }
  return null;
}

function respondFor(testCase: E2ECase, request: CapturedRequest): MockResponse {
  if (request.method === 'GET') {
    if (testCase.strategy === 'claude' && request.pathname.startsWith('/v1/models/')) {
      return detailResponse(testCase) ?? modelListResponse(testCase);
    }
    return modelListResponse(testCase);
  }
  if (
    (testCase.strategy === 'ollama' || testCase.strategy === 'ollamaCloud') &&
    request.pathname.endsWith('/api/show')
  ) {
    return detailResponse(testCase) ?? modelListResponse(testCase);
  }
  return { contentType: 'text/event-stream', body: streamBody(testCase.format) };
}

async function serve(): Promise<void> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      const path = request.url ?? '/';
      const parsed = new URL(path, 'http://localhost');
      const captured: CapturedRequest = {
        method: request.method ?? 'GET',
        path,
        pathname: parsed.pathname,
        search: parsed.search,
        headers: request.headers,
        body,
      };
      requests.push(captured);
      const result = respondFor(activeCase, captured);
      response.writeHead(result.status ?? 200, {
        'content-type': result.contentType ?? 'application/json',
      });
      response.end(result.body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  route.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function expectedModelListPath(testCase: E2ECase): string {
  switch (testCase.strategy) {
    case 'openai':
    case 'claude':
      return '/v1/models';
    case 'ollama':
      return '/api/tags';
    case 'ollamaCloud':
      return '/api/tags';
    case 'openRouter':
      return '/api/v1/models';
    case 'openAIChatGPT':
      return '/backend-api/codex/models';
    case 'gemini':
      return '/v1beta/models';
    case 'commandCode':
      return '/provider/v1/models';
    case 'opencode':
      return '/inference/v1/models';
    case 'openAICompatible':
      return testCase.format === 'gemini' ? '/v1beta/models' : '/v1/models';
    default:
      throw new Error('지원하지 않는 strategy');
  }
}

function expectedStreamPath(testCase: E2ECase): string {
  switch (testCase.strategy) {
    case 'openai':
      return '/v1/chat/completions';
    case 'openRouter':
      return '/api/v1/chat/completions';
    case 'claude':
      return '/v1/messages';
    case 'ollama':
      return '/api/chat';
    case 'ollamaCloud':
      return '/api/chat';
    case 'openAIChatGPT':
      return '/backend-api/codex/responses';
    case 'gemini':
      return `/v1beta/models/${testCase.model}:streamGenerateContent`;
    case 'commandCode':
      if (testCase.format === 'chat') return '/provider/v1/chat/completions';
      if (testCase.format === 'responses') return '/provider/v1/responses';
      return '/provider/v1/messages';
    case 'opencode':
      if (testCase.format === 'responses') return '/inference/openai/v1/responses';
      if (testCase.format === 'chat') return '/inference/openai/v1/chat/completions';
      if (testCase.format === 'messages') return '/inference/anthropic/v1/messages';
      return `/inference/google/v1beta/models/${testCase.model}:streamGenerateContent`;
    case 'openAICompatible':
      if (testCase.format === 'chat') return '/v1/chat/completions';
      if (testCase.format === 'responses') return '/v1/responses';
      if (testCase.format === 'messages') return '/v1/messages';
      return `/v1beta/models/${testCase.model}:streamGenerateContent`;
    default:
      throw new Error('지원하지 않는 strategy');
  }
}

function expectAuth(
  headers: IncomingMessage['headers'],
  testCase: E2ECase,
  options: { sessionId?: string } = {},
): void {
  switch (testCase.strategy) {
    case 'gemini':
      expect(headers['x-goog-api-key']).toBe(testCase.apiKey);
      return;
    case 'claude':
      expect(headers['x-api-key']).toBe(testCase.apiKey);
      return;
    case 'ollama':
      expect(headers.authorization).toBeUndefined();
      return;
    case 'ollamaCloud':
      expect(headers.authorization).toBe(`Bearer ${testCase.apiKey}`);
      return;
    case 'openAIChatGPT':
      expect(headers.authorization).toBe('Bearer oauth-access');
      expect(headers['chatgpt-account-id']).toBe('account');
      return;
    case 'openAICompatible':
      if (testCase.format === 'gemini') {
        expect(headers.authorization).toBe(`Bearer ${testCase.apiKey}`);
      } else if (testCase.format === 'messages') {
        expect(headers.authorization).toBe(`Bearer ${testCase.apiKey}`);
        expect(headers['x-api-key']).toBe(testCase.apiKey);
      } else {
        expect(headers.authorization).toBe(`Bearer ${testCase.apiKey}`);
      }
      return;
    default:
      expect(headers.authorization).toBe(`Bearer ${testCase.apiKey}`);
      if (testCase.strategy === 'opencode') {
        expect(headers['x-opencode-session']).toBe(
          options.sessionId ? `ses_${options.sessionId}` : 'ses_profile',
        );
      }
      if (testCase.strategy === 'commandCode') {
        expect(headers['commandcode-session-id']).toBe(options.sessionId ?? 'profile');
      }
  }
}

function makeSettings(testCase: E2ECase): SuperpowerInsideSettings {
  const model = {
    id: testCase.model,
    kind: 'general' as const,
    ...(testCase.supportedFormats ? { supportedApiFormats: [...testCase.supportedFormats] } : {}),
    verification: { chatStatus: 'unknown' as const },
  };
  const settings = migrateLegacyProviderProfiles({
    ...structuredClone(DEFAULT_SETTINGS),
    providerProfiles: [
      {
        id: 'profile',
        name: 'Synthetic',
        strategy: testCase.strategy,
        apiKey: testCase.apiKey,
        ...(testCase.baseUrl ? { baseUrl: testCase.baseUrl } : {}),
        enabled: true,
        models: [model],
      },
    ],
  });
  return settings;
}

describe('모든 프로바이더 설정-채팅 통합 커버리지', () => {
  it('케이스 목록이 모든 전략과 wire 형식을 포함한다', () => {
    expect(new Set(cases.map((testCase) => testCase.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(new Set(cases.map((testCase) => testCase.format))).toEqual(
      new Set(PROVIDER_WIRE_FORMATS),
    );
  });
});

describe.each(cases.map((testCase) => [testCase.name, testCase] as const))(
  '설정 테스트부터 채팅 스트리밍까지: %s',
  (_name, testCase) => {
    it('모델 목록·생성 테스트·채팅 계획·실제 스트리밍이 같은 설정으로 동작한다', async () => {
      activeCase = testCase;
      if (testCase.strategy === 'openAIChatGPT') connectTestChatGPT('profile');
      await serve();

      const settings = makeSettings(testCase);
      const profile = settings.providerProfiles.find((item) => item.id === 'profile');
      if (!profile) throw new Error('프로필이 없습니다');
      const modelConfig = profile.models[0];
      if (!modelConfig) throw new Error('모델이 없습니다');

      const modelResult = await fetchProviderModelsForStrategy(testCase.strategy, {
        ...profile,
        models: profile.models.map((item) => item.id),
      });
      expect(modelResult).toMatchObject({ valid: true });
      expect(modelResult.models).toContain(testCase.model);
      const modelListRequest = requests.at(-1);
      if (!modelListRequest) throw new Error('모델 목록 요청이 없습니다');
      expect(modelListRequest.method).toBe('GET');
      expect(modelListRequest.pathname).toBe(expectedModelListPath(testCase));

      const validationConfig = {
        ...profile,
        apiFormat: resolveAutomaticProviderApiFormat(
          profile.strategy,
          profile.baseUrl,
          modelConfig,
        ),
        models: profile.models.map((item) => item.id),
      };
      const generation = await testProviderGenerationForStrategy(
        profile.strategy,
        validationConfig,
        testCase.model,
      );
      expect(generation).toMatchObject({ valid: true, models: [testCase.model] });
      const generationRequest = requests.at(-1);
      if (!generationRequest) throw new Error('생성 테스트 요청이 없습니다');
      expect(generationRequest.method).toBe('POST');
      expect(generationRequest.pathname).toBe(expectedStreamPath(testCase));
      if (testCase.format === 'gemini') {
        expect(generationRequest.search).toBe('?alt=sse');
      }
      expectAuth(generationRequest.headers, testCase);
      expect(generationRequest.body).toContain('ping');
      if (testCase.format !== 'gemini') {
        expect(generationRequest.body).toContain(testCase.model);
      }

      modelConfig.verification = resolveProviderModelVerification(
        modelConfig.verification,
        generation,
        1_000,
      );
      expect(modelConfig.verification.chatStatus).toBe('success');
      const ref = buildProviderModelRef(profile.id, testCase.model);
      settings.chat.defaultModel = ref;

      expect(resolveProviderProfileState(profile)).toMatchObject({
        tone: 'ready',
        chatUsable: true,
      });
      expect(resolveProviderProfileState(profile).chatModelValues).toContain(ref);
      expect(resolveUsableProviderModelRef(settings, ref)).toMatchObject({
        modelId: testCase.model,
        profile: { id: 'profile' },
      });
      expect(resolveChatModelPlan(settings)).toMatchObject({ selectedModel: ref });
      expect(resolveChatModelPlan(settings).options.map((option) => option.value)).toContain(ref);
      expect(createChatProviderForModel(settings, ref)).not.toBeNull();

      const conversationSession =
        testCase.strategy === 'commandCode' || testCase.strategy === 'opencode'
          ? 'conversation-a'
          : undefined;
      const prepared = await prepareChatProviderForModel(settings, ref, conversationSession);
      if (!prepared) throw new Error('채팅 provider를 준비하지 못했습니다');
      expect(prepared.model).toBe(testCase.model);
      expect(prepared.provider.contextBudget?.contextTokens).toBeGreaterThan(0);

      const chunks: StreamChunk[] = [];
      await prepared.provider.streamChat([{ role: 'user', content: '질문' }], (chunk) =>
        chunks.push(chunk),
      );
      expect(chunks.map((chunk) => chunk.content).join('')).toBe('모의 응답');
      expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
      const chatRequest = requests.at(-1);
      if (!chatRequest) throw new Error('채팅 요청이 없습니다');
      expect(chatRequest.method).toBe('POST');
      expect(chatRequest.pathname).toBe(expectedStreamPath(testCase));
      if (testCase.format === 'gemini') {
        expect(chatRequest.search).toBe('?alt=sse');
      }
      expectAuth(chatRequest.headers, testCase, { sessionId: conversationSession });
      expect(chatRequest.body).toContain('질문');
      if (testCase.format !== 'gemini') {
        expect(chatRequest.body).toContain(testCase.model);
      }
      if (conversationSession) {
        const headerName =
          testCase.strategy === 'commandCode' ? 'commandcode-session-id' : 'x-opencode-session';
        const expected =
          testCase.strategy === 'commandCode' ? conversationSession : `ses_${conversationSession}`;
        chunks.length = 0;
        await prepared.provider.streamChat([{ role: 'user', content: '두 번째 질문' }], (chunk) =>
          chunks.push(chunk),
        );
        expectMockResponse(chunks);
        const repeatRequest = requests.at(-1);
        if (!repeatRequest) throw new Error('두 번째 채팅 요청이 없습니다');
        expect(repeatRequest.headers[headerName]).toBe(expected);

        const next = await prepareChatProviderForModel(settings, ref, 'conversation-b');
        if (!next) throw new Error('다음 대화 provider를 준비하지 못했습니다');
        chunks.length = 0;
        await next.provider.streamChat([{ role: 'user', content: '다음 대화' }], (chunk) =>
          chunks.push(chunk),
        );
        expectMockResponse(chunks);
        const nextRequest = requests.at(-1);
        if (!nextRequest) throw new Error('다음 대화 요청이 없습니다');
        expect(nextRequest.headers[headerName]).toBe(
          testCase.strategy === 'commandCode' ? 'conversation-b' : 'ses_conversation-b',
        );
      }
    });
  },
);

function expectMockResponse(chunks: StreamChunk[]): void {
  expect(chunks.map((chunk) => chunk.content).join('')).toBe('모의 응답');
  expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
}
