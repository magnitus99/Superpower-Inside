import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({ requestUrl: vi.fn() }));
vi.mock('../utils/desktop-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/desktop-stream')>();
  const { providerStreamFixture } = await import('../test/provider-stream-fixture');
  return { ...actual, desktopFetch: providerStreamFixture };
});

import { requestUrl } from 'obsidian';
import { connectTestChatGPT, completedChatGPTResponse, requestUrlPromise } from '../test/chatgpt';
import { connectTestGemini } from '../test/gemini';
import { chatGPTOAuth } from './chatgpt-oauth';
import type { ChatMessage, ToolCallInfo } from './providers';
import {
  createCustomOpenAIProvider,
  createProvider,
  createProviderForStrategy,
  LLMProviderHttpError,
  normalizeForClaude,
  normalizeForOllama,
  normalizeForOpenAI,
  type ToolDefinition,
} from './providers';

const requestUrlMock = vi.mocked(requestUrl);

it.each([
  [
    'openai',
    {
      usage: {
        prompt_tokens: 20,
        completion_tokens: 8,
        total_tokens: 28,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 3 },
      },
    },
    { inputTokens: 20, outputTokens: 8, totalTokens: 28, cacheReadTokens: 4, reasoningTokens: 3 },
  ],
  [
    'claude',
    {
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 4,
        cache_creation_input_tokens: 2,
        output_tokens: 8,
      },
    },
    { inputTokens: 16, outputTokens: 8, cacheReadTokens: 4 },
  ],
  ['ollama', { prompt_eval_count: 20, eval_count: 8 }, { inputTokens: 20, outputTokens: 8 }],
] as const)('%s의 실제 buffered 사용량을 전달한다', async (key, usage, expected) => {
  requestUrlMock.mockResolvedValueOnce({
    status: 200,
    text: '',
    json: { ...usage, choices: [], content: [], message: {} },
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  });
  const onUsage = vi.fn();
  await createProvider(key, { enabled: true, apiKey: '', models: ['synthetic'] }).chat(
    [],
    0.2,
    undefined,
    { onUsage },
  );
  expect(onUsage).toHaveBeenCalledWith(expected);
});

it.each([
  [
    'openai',
    'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":8,"total_tokens":28}}\n\ndata: [DONE]\n\n',
    { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
  ],
  [
    'claude',
    'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":4,"output_tokens":0}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":8}}\n\ndata: {"type":"message_stop"}\n\n',
    { outputTokens: 8 },
  ],
  [
    'ollama',
    '{"done":true,"prompt_eval_count":20,"eval_count":8}\n',
    { inputTokens: 20, outputTokens: 8 },
  ],
] as const)('%s의 내용 없는 usage 이벤트도 전달한다', async (key, text, expected) => {
  requestUrlMock.mockResolvedValueOnce({
    status: 200,
    text,
    json: {},
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  });
  const onUsage = vi.fn();
  const chunks: import('./providers').StreamChunk[] = [];
  await createProvider(key, { enabled: true, apiKey: '', models: ['synthetic'] }).streamChat(
    [],
    (chunk) => chunks.push(chunk),
    0.2,
    undefined,
    { onUsage },
  );
  expect(onUsage).toHaveBeenLastCalledWith(expected);
  expect(chunks).toContainEqual(expect.objectContaining({ usage: expected }));
  if (key === 'claude')
    expect(onUsage).toHaveBeenNthCalledWith(1, {
      inputTokens: 14,
      outputTokens: 0,
      cacheReadTokens: 4,
    });
});

it.each(['chat', 'streamChat'] as const)(
  'ChatGPT %s의 완료 이벤트 사용량을 전달한다',
  async (method) => {
    connectTestChatGPT();
    const provider = createProviderForStrategy('openAIChatGPT', {
      enabled: true,
      apiKey: '',
      models: ['synthetic'],
    });
    const text = `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [], usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28, input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 3 } } } })}\n\n`;
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text,
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const onUsage = vi.fn();
    if (method === 'chat') await provider.chat([], 0.2, undefined, { onUsage });
    else await provider.streamChat([], vi.fn(), 0.2, undefined, { onUsage });
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
      cacheReadTokens: 4,
      reasoningTokens: 3,
    });
  },
);

it('사용량이 없는 호환 서버는 0으로 보고하지 않고 추가 요청 옵션도 보내지 않는다', async () => {
  const provider = createCustomOpenAIProvider({
    id: 'synthetic',
    name: 'synthetic',
    enabled: true,
    apiKey: '',
    models: ['synthetic'],
    baseUrl: 'http://localhost:1234/v1',
  });
  requestUrlMock.mockResolvedValueOnce({
    status: 200,
    text: 'data: [DONE]\n\n',
    json: {},
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  });
  const onUsage = vi.fn();
  await provider.streamChat([], vi.fn(), 0.2, undefined, { onUsage });
  expect(onUsage).not.toHaveBeenCalled();
  expect(parseRequestUrlBody()).not.toHaveProperty('stream_options');
});

it.each(['openai', 'openRouter', 'claude', 'ollama'] as const)(
  '동적 모델 예산을 %s 실제 HTTP 요청과 출력 예약에 전달한다',
  async (key) => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: {
        choices: [{ message: { content: 'answer' } }],
        content: [{ type: 'text', text: 'answer' }],
        message: { content: 'answer' },
      },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      key,
      { apiKey: '', models: ['selected'], enabled: true },
      'selected',
    );
    await provider.chat([{ role: 'user', content: 'a'.repeat(60000) }], undefined, undefined, {
      inputBudgetBytes: 128000,
      maxOutputTokens: 1024,
      contextTokens: 200000,
    });
    const request = requestUrlMock.mock.calls.at(-1)?.[0];
    if (!request || typeof request === 'string' || typeof request.body !== 'string')
      throw new Error('요청 본문이 없습니다.');
    const body = JSON.parse(request.body) as Record<string, unknown>;
    if (key === 'openai') expect(body.max_completion_tokens).toBe(1024);
    else if (key === 'ollama')
      expect(body.options).toMatchObject({ num_ctx: 200000, num_predict: 1024 });
    else expect(body.max_tokens).toBe(1024);
  },
);

it('buffered provider 오류는 HTTP 상태와 Retry-After를 구조화해 전달한다', async () => {
  requestUrlMock.mockResolvedValueOnce({
    status: 429,
    text: 'rate limited',
    json: {},
    headers: { 'retry-after': '2' },
    arrayBuffer: new ArrayBuffer(0),
  });
  const provider = createCustomOpenAIProvider(
    {
      id: 'custom',
      name: 'Custom',
      apiKey: 'test-key',
      baseUrl: 'http://localhost:1234/v1',
      enabled: true,
      models: ['custom-test'],
      useRequestUrl: true,
    },
    'custom-test',
  );

  await expect(provider.chat([{ role: 'user', content: 'Hello' }])).rejects.toMatchObject({
    name: LLMProviderHttpError.name,
    status: 429,
    retryAfterMs: 2_000,
  });
});

function tc(id: string, name: string, args: string): ToolCallInfo {
  return { id, type: 'function', function: { name, arguments: args } };
}

function createTool(): ToolDefinition {
  return {
    type: 'function',
    function: {
      name: 'search_notes',
      description: 'Search notes',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
      },
    },
  };
}

function parseRequestUrlBody(callIndex = 0): Record<string, unknown> {
  const call = requestUrlMock.mock.calls[callIndex]?.[0];
  if (typeof call === 'string' || call === undefined) {
    throw new Error('requestUrl should be called with RequestUrlParam');
  }
  if (typeof call.body !== 'string') {
    throw new Error('requestUrl body should be a JSON string');
  }
  return JSON.parse(call.body) as Record<string, unknown>;
}

beforeEach(() => {
  requestUrlMock.mockReset();
});

describe('ChatGPT 브라우저 OAuth 연결', () => {
  it('401이면 토큰을 갱신해 같은 모델과 요청을 한 번만 재시도한다', async () => {
    connectTestChatGPT();
    const refreshed = `header.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'account' } })).toString('base64url')}.signature`;
    requestUrlMock.mockResolvedValueOnce({
      status: 401,
      json: {},
      text: '',
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { access_token: refreshed, refresh_token: 'rotated', expires_in: 3600 },
      text: '',
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: {},
      text: completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
      ]),
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy('openAIChatGPT', {
      apiKey: '',
      enabled: true,
      models: ['selected-model'],
    });
    expect(await provider.chat([{ role: 'user', content: 'question' }])).toBe('answer');
    expect(requestUrlMock).toHaveBeenCalledTimes(3);
    expect(requestUrlMock.mock.calls[1]?.[0]).toMatchObject({
      url: 'https://auth.openai.com/oauth/token',
    });
    expect(requestUrlMock.mock.calls[2]?.[0]).toMatchObject({
      headers: { Authorization: `Bearer ${refreshed}` },
    });
    expect(parseRequestUrlBody(0)).toEqual(parseRequestUrlBody(2));
  });

  it('구독 한도 오류는 상태와 재시도 시간을 전달하고 원문 인증 정보를 노출하지 않는다', async () => {
    connectTestChatGPT();
    requestUrlMock.mockResolvedValueOnce({
      status: 429,
      text: 'sensitive-echo',
      json: {},
      headers: { 'retry-after': '3' },
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy('openAIChatGPT', {
      apiKey: '',
      enabled: true,
      models: ['selected-model'],
    });
    const error: unknown = await provider
      .chat([{ role: 'user', content: 'question' }])
      .catch((error: unknown) => error);
    expect(error).toMatchObject({ name: 'LLMProviderHttpError', status: 429, retryAfterMs: 3000 });
    expect(error instanceof Error ? error.message : '').not.toContain('sensitive-echo');
    expect(requestUrlMock).toHaveBeenCalledTimes(1);
  });

  it('API 키와 중계 URL을 무시하고 OAuth 토큰으로 선택한 모델을 호출한다', async () => {
    connectTestChatGPT();
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
      ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'openAIChatGPT',
      {
        enabled: true,
        apiKey: 'api-secret',
        relayApiKey: 'relay-secret',
        baseUrl: 'https://untrusted.example',
        models: ['other-model'],
      },
      'selected-model',
    );
    expect(
      await provider.chat([
        { role: 'system', content: 'instructions' },
        { role: 'user', content: 'question' },
      ]),
    ).toBe('answer');
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://chatgpt.com/backend-api/codex/responses',
      headers: {
        Authorization: 'Bearer oauth-access',
        'ChatGPT-Account-Id': 'account',
      },
    });
    expect(parseRequestUrlBody()).toMatchObject({
      model: 'selected-model',
      instructions: 'instructions',
      stream: true,
      store: false,
    });
    expect(provider.capability).toMatchObject({
      streaming: true,
      abort: 'native',
      toolCalling: true,
    });
    expect(provider.getObservedModel?.()).toBe('selected-model');
  });
  it('Responses 도구 호출과 결과의 call_id를 보존한다', async () => {
    connectTestChatGPT();
    const provider = createProviderForStrategy('openAIChatGPT', {
      enabled: true,
      apiKey: '',
      models: ['selected-model'],
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: completedChatGPTResponse([
        {
          type: 'function_call',
          call_id: 'call-1',
          name: 'search_notes',
          arguments: '{"query":"test"}',
        },
      ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const chunks: import('./providers').StreamChunk[] = [];
    await provider.streamChat(
      [{ role: 'user', content: 'question' }],
      (chunk) => chunks.push(chunk),
      0.7,
      [createTool()],
      { toolChoice: 'required' },
    );
    expect(chunks[0]?.toolCalls?.[0]).toMatchObject({
      id: 'call-1',
      function: { name: 'search_notes', arguments: '{"query":"test"}' },
    });
    expect(chunks.at(-1)).toEqual({ content: '', done: true });
    expect(parseRequestUrlBody()).toMatchObject({
      tools: [{ type: 'function', name: 'search_notes', strict: null }],
      tool_choice: 'required',
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: 'grounded' }] },
      ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    await provider.chat([
      { role: 'assistant', content: '', toolCalls: [tc('call-1', 'search_notes', '{}')] },
      { role: 'tool', content: 'evidence', tool_call_id: 'call-1' },
    ]);
    expect(parseRequestUrlBody(1).input).toEqual([
      { type: 'function_call', call_id: 'call-1', name: 'search_notes', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call-1', output: 'evidence' },
    ]);
  });
  it('연결 해제·실패·잘린 응답을 성공으로 표시하지 않는다', async () => {
    connectTestChatGPT();
    const provider = createProviderForStrategy('openAIChatGPT', {
      enabled: true,
      apiKey: 'api-secret',
      models: ['selected-model'],
    });
    for (const text of [
      'data: {"type":"response.output_text.delta","delta":"partial"}\n\n',
      'data: {"type":"response.failed"}\n\n',
    ]) {
      requestUrlMock.mockResolvedValueOnce({
        status: 200,
        text,
        json: {},
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      });
      await expect(provider.chat([{ role: 'user', content: 'question' }])).rejects.toThrow();
    }
    chatGPTOAuth.disconnect('profile');
    await expect(provider.chat([{ role: 'user', content: 'question' }])).rejects.toThrow();
    expect(requestUrlMock).toHaveBeenCalledTimes(2);
  });
  it('요청 중 취소되면 늦은 텍스트와 도구 결과를 전달하지 않는다', async () => {
    connectTestChatGPT();
    const controller = new AbortController();
    requestUrlMock.mockImplementationOnce(() => {
      controller.abort();
      return requestUrlPromise(
        Promise.resolve({
          status: 200,
          text: completedChatGPTResponse([
            { type: 'message', content: [{ type: 'output_text', text: 'late' }] },
          ]),
          json: {},
          headers: {},
          arrayBuffer: new ArrayBuffer(0),
        }),
      );
    });
    const chunks: import('./providers').StreamChunk[] = [];
    const provider = createProviderForStrategy('openAIChatGPT', {
      enabled: true,
      apiKey: '',
      models: ['selected-model'],
    });
    await expect(
      provider.streamChat(
        [{ role: 'user', content: 'question' }],
        (chunk) => chunks.push(chunk),
        0.7,
        undefined,
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(chunks).toEqual([]);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeForOpenAI', () => {
  it('plain user/assistant messages pass through unchanged', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi there!' },
    ];
    const result = normalizeForOpenAI(messages);
    expect(result).toEqual([
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi there!' },
    ]);
  });

  it('assistant with toolCalls → tool_calls and content: null', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'List files.' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('call_1', 'list_directory', '{"path":"/test"}')],
      },
    ];
    const result = normalizeForOpenAI(messages);
    expect(result).toEqual([
      { role: 'user', content: 'List files.' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'list_directory', arguments: '{"path":"/test"}' },
          },
        ],
      },
    ]);
  });

  it('assistant with text + toolCalls → content와 tool_calls를 함께 보존한다', () => {
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: 'Let me check...',
        toolCalls: [tc('call_2', 'read_file', '{"path":"/test/file.md"}')],
      },
    ];
    const result = normalizeForOpenAI(messages);
    const assistantMsg = result[0];
    expect(assistantMsg.content).toBe('Let me check...');
    expect(assistantMsg.tool_calls).toBeDefined();
    expect(assistantMsg.toolCalls).toBeUndefined();
  });

  it('tool role preserves tool_call_id and name', () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: '', toolCalls: [tc('call_3', 'list_directory', '{}')] },
      { role: 'tool', content: '[FILE] test.md', tool_call_id: 'call_3', name: 'list_directory' },
    ];
    const result = normalizeForOpenAI(messages);
    expect(result[1]).toEqual({
      role: 'tool',
      content: '[FILE] test.md',
      tool_call_id: 'call_3',
      name: 'list_directory',
    });
  });

  it('the exact bug scenario: tool result after assistant tool call', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: '@filesystem ~/ 경로 요약해줘.' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('call_x', 'list_allowed_directories', '{}')],
      },
      {
        role: 'tool',
        content: 'Allowed directories:\n/Users/test',
        tool_call_id: 'call_x',
        name: 'list_allowed_directories',
      },
    ];
    const result = normalizeForOpenAI(messages);
    expect(result[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_x',
          type: 'function',
          function: { name: 'list_allowed_directories', arguments: '{}' },
        },
      ],
    });
    expect(result[3]).toEqual({
      role: 'tool',
      content: 'Allowed directories:\n/Users/test',
      tool_call_id: 'call_x',
      name: 'list_allowed_directories',
    });
  });
});

describe('편집 가능한 프로바이더 endpoint', () => {
  it.each([
    ['openai', 'https://proxy.example', 'https://proxy.example/v1/chat/completions'],
    ['claude', 'https://proxy.example', 'https://proxy.example/v1/messages'],
    ['openRouter', 'https://proxy.example/api', 'https://proxy.example/api/v1/chat/completions'],
  ] as const)('%s는 저장한 base URL을 사용한다', async (key, baseUrl, expected) => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: { choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      key,
      { apiKey: 'key', baseUrl, models: ['model'], enabled: true },
      'model',
    );
    await provider.chat([{ role: 'user', content: 'hello' }]);
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe(expected);
  });

  it('Gemini API 키도 편집한 base URL을 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: 'gemini-key',
        geminiAuthMode: 'apiKey',
        baseUrl: 'https://gemini.example/v1beta',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
    );
    await provider.chat([{ role: 'user', content: 'hello' }]);
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe('https://gemini.example/v1beta/models/gemini-test:generateContent');
  });
});

describe('Gemini 네이티브 연결', () => {
  it('API 키 모드는 공개 GenerateContent endpoint와 x-goog-api-key를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'gemini answer' }] } }],
        modelVersion: 'gemini-test',
      }),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: 'gemini-key',
        geminiAuthMode: 'apiKey',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
      'gemini-profile',
    );
    expect(await provider.chat([{ role: 'user', content: 'hello' }])).toBe('gemini answer');
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent',
    );
    expect(call.headers).toMatchObject({ 'x-goog-api-key': 'gemini-key' });
    const body = parseRequestUrlBody();
    expect(body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    });
  });

  it('API 키 버퍼 응답의 usageMetadata를 공통 사용량으로 전달한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'gemini answer' }] } }],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 8,
          totalTokenCount: 28,
        },
      }),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const onUsage = vi.fn();
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: 'gemini-key',
        geminiAuthMode: 'apiKey',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
      'gemini-profile',
    );
    expect(
      await provider.chat([{ role: 'user', content: 'hello' }], 0.2, undefined, { onUsage }),
    ).toBe('gemini answer');
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
    });
  });

  it('Google OAuth 스트림의 usageMetadata를 청크와 공통 사용량으로 전달한다', async () => {
    connectTestGemini('gemini-oauth-profile');
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        'data: {"response":{"candidates":[{"content":{"parts":[{"text":"answer"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":8,"totalTokenCount":28}}}\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const onUsage = vi.fn();
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: '',
        geminiAuthMode: 'oauth',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
      'gemini-oauth-profile',
    );
    const chunks: import('./providers').StreamChunk[] = [];
    await provider.streamChat(
      [{ role: 'user', content: 'hello' }],
      (chunk) => chunks.push(chunk),
      0.2,
      undefined,
      { onUsage },
    );
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 20,
      outputTokens: 8,
      totalTokens: 28,
    });
    expect(chunks).toContainEqual(
      expect.objectContaining({
        content: 'answer',
        usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
      }),
    );
  });

  it('Gemini 버퍼 응답의 제공자 오류 메시지를 손실하지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        error: { message: 'synthetic gemini quota exceeded' },
      }),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: 'gemini-key',
        geminiAuthMode: 'apiKey',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
      'gemini-profile',
    );
    await expect(provider.chat([{ role: 'user', content: 'hello' }])).rejects.toThrow(
      'synthetic gemini quota exceeded',
    );
  });

  it('Google OAuth 모드는 Code Assist envelope과 스트리밍을 사용한다', async () => {
    connectTestGemini('gemini-oauth-profile');
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        'data: {"response":{"candidates":[{"content":{"parts":[{"text":"oauth "},{"text":"answer"}]}}]}}\n\n' +
        'data: {"response":{"candidates":[{"content":{"parts":[{"text":" done"}]},"finishReason":"STOP"}]}}\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'gemini',
      {
        apiKey: '',
        geminiAuthMode: 'oauth',
        enabled: true,
        models: ['gemini-test'],
      },
      'gemini-test',
      'gemini-oauth-profile',
    );
    const chunks: string[] = [];
    await provider.streamChat([{ role: 'user', content: 'hello' }], (chunk) => {
      chunks.push(chunk.content);
    });
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe(
      'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse',
    );
    expect(call.headers).toMatchObject({ authorization: 'Bearer gemini-access' });
    const body = parseRequestUrlBody();
    expect(body).toMatchObject({
      project: 'gemini-project',
      model: 'gemini-test',
      request: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] },
    });
    expect(chunks.join('')).toBe('oauth answer done');
  });
});

describe('OpenCode·다중 프로토콜 연결', () => {
  it('OpenCode는 Responses 형식과 OpenCode 세션 헤더로 스트리밍한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        'data: {"type":"response.output_text.delta","delta":"한글 😀"}\n\n' +
        completedChatGPTResponse([
          { type: 'message', content: [{ type: 'output_text', text: '한글 😀' }] },
        ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'opencode',
      {
        apiKey: 'oc_sk_test',
        enabled: true,
        models: ['gpt-synthetic'],
        baseUrl: 'https://opencode.ai/inference',
      },
      'gpt-synthetic',
      'profile-a',
    );
    const chunks: string[] = [];
    await provider.streamChat([{ role: 'user', content: 'hello' }], (chunk) => {
      chunks.push(chunk.content);
    });

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe('https://opencode.ai/inference/openai/v1/responses');
    expect(call.headers).toMatchObject({
      authorization: 'Bearer oc_sk_test',
      'x-opencode-session': 'ses_profile-a',
    });
    expect(chunks.join('')).toBe('한글 😀');
  });

  it('OpenCode Anthropic 형식은 /anthropic/v1/messages로 보낸다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        [
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"claude"}}',
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'opencode',
      {
        apiKey: 'oc_sk_test',
        apiFormat: 'messages',
        enabled: true,
        models: ['claude-synthetic'],
        baseUrl: 'https://opencode.ai/inference/go',
      },
      'claude-synthetic',
    );
    const chunks: string[] = [];
    await provider.streamChat([{ role: 'user', content: 'hello' }], (chunk) => {
      chunks.push(chunk.content);
    });

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe('https://opencode.ai/inference/go/anthropic/v1/messages');
    expect(call.headers).toMatchObject({
      authorization: 'Bearer oc_sk_test',
      'anthropic-version': '2023-06-01',
      'x-opencode-session': 'ses_profile',
    });
    expect(chunks.join('')).toBe('claude');
  });

  it('OpenCode Gemini 형식은 google v1beta 모델 경로를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'data: {"candidates":[{"content":{"parts":[{"text":"gemini"}]},"finishReason":"STOP"}]}\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'opencode',
      {
        apiKey: 'oc_sk_test',
        apiFormat: 'gemini',
        enabled: true,
        models: ['gemini-synthetic'],
        baseUrl: 'https://opencode.ai/inference/go',
      },
      'gemini-synthetic',
      'profile-a',
    );
    const chunks: string[] = [];
    await provider.streamChat([{ role: 'user', content: 'hello' }], (chunk) => {
      chunks.push(chunk.content);
    });
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe(
      'https://opencode.ai/inference/go/google/v1beta/models/gemini-synthetic:streamGenerateContent?alt=sse',
    );
    expect(call.headers).toMatchObject({
      authorization: 'Bearer oc_sk_test',
      'x-opencode-session': 'ses_profile-a',
    });
    expect(chunks.join('')).toBe('gemini');
  });

  it('Custom endpoint는 선택한 Messages 형식과 API 루트를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n' +
        'data: {"type":"message_stop"}\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'openAICompatible',
      {
        apiKey: 'cmd_test',
        apiFormat: 'messages',
        baseUrl: 'https://api.commandcode.ai/provider/v1/messages',
        enabled: true,
        models: ['claude-synthetic'],
      },
      'claude-synthetic',
      'command-code',
    );
    await provider.streamChat([{ role: 'user', content: 'hello' }], () => {});

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe('https://api.commandcode.ai/provider/v1/messages');
    expect(call.headers).toMatchObject({
      authorization: 'Bearer cmd_test',
      'x-api-key': 'cmd_test',
    });
  });
});

describe('OpenAI-compatible chat request body', () => {
  it('profile strategy factory creates OpenAI-compatible providers from profile config', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'openAICompatible',
      {
        apiKey: 'test-key',
        baseUrl: 'http://localhost:1234/v1',
        enabled: true,
        models: [],
        useRequestUrl: true,
      },
      'custom-model',
      'local',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.1);

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) {
      throw new Error('requestUrl should be called with RequestUrlParam');
    }
    expect(call.url).toBe('http://localhost:1234/v1/chat/completions');
    expect(provider.capability.providerKey).toBe('customOpenAI:local');
  });

  it('OpenAI 비스트리밍 chat 요청은 Ollama 전용 options/think 필드를 보내지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'openai',
      { apiKey: 'test-key', enabled: true, models: ['gpt-test'] },
      'gpt-override',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.4, [createTool()]);

    const body = parseRequestUrlBody();
    expect(body).toMatchObject({
      model: 'gpt-override',
      temperature: 0.4,
      stream: false,
      tools: [createTool()],
    });
    expect(body.options).toBeUndefined();
    expect(body.think).toBeUndefined();
  });

  it.each(['auto', 'required', 'none'] as const)(
    'OpenAI toolChoice=%s를 Chat Completions 문자열로 전달한다',
    async (toolChoice) => {
      requestUrlMock.mockResolvedValueOnce({
        status: 200,
        text: 'ok',
        json: { choices: [{ message: { content: 'ok' } }] },
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      });
      const provider = createProvider(
        'openai',
        { apiKey: 'test-key', enabled: true, models: ['gpt-test'] },
        'gpt-test',
      );

      await provider.chat([{ role: 'user', content: 'Hello' }], 0.4, [createTool()], {
        toolChoice,
      });

      expect(parseRequestUrlBody()).toMatchObject({
        tools: [createTool()],
        tool_choice: toolChoice,
      });
    },
  );

  it('OpenRouter 비스트리밍 chat 요청도 OpenAI 호환 필드만 보낸다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'openRouter',
      { apiKey: 'test-key', enabled: true, models: ['openrouter-test'] },
      'openrouter-override',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.2, [createTool()], {
      toolChoice: 'required',
    });

    const body = parseRequestUrlBody();
    expect(body.temperature).toBe(0.2);
    expect(body.stream).toBe(false);
    expect(body.tool_choice).toBe('required');
    expect(body.options).toBeUndefined();
    expect(body.think).toBeUndefined();
  });

  it('Custom OpenAI requestUrl 경로도 native tools 활성화 시 문자열 toolChoice를 보낸다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createCustomOpenAIProvider(
      {
        id: 'custom',
        name: 'Custom',
        apiKey: 'test-key',
        baseUrl: 'http://localhost:1234/v1',
        enabled: true,
        models: ['custom-test'],
        useRequestUrl: true,
        capabilityOverrides: {
          toolCalling: true,
        },
      },
      'custom-override',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.1, [createTool()], {
      toolChoice: 'auto',
    });

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) {
      throw new Error('requestUrl should be called with RequestUrlParam');
    }
    if (typeof call.body !== 'string') {
      throw new Error('requestUrl body should be a JSON string');
    }
    const body = JSON.parse(call.body) as Record<string, unknown>;
    expect(body.temperature).toBe(0.1);
    expect(body.stream).toBe(false);
    expect(body.tool_choice).toBe('auto');
    expect(body.options).toBeUndefined();
    expect(body.think).toBeUndefined();
  });
});

describe('provider capability matrix', () => {
  it('built-in provider factory는 provider별 runtime capability snapshot을 노출한다', () => {
    expect(
      createProvider(
        'openai',
        { apiKey: 'test-key', enabled: true, models: ['gpt-test'] },
        'gpt-test',
      ).capability,
    ).toMatchObject({
      providerKey: 'openai',
      model: 'gpt-test',
      streaming: true,
      transport: 'desktop-stream',
      toolCalling: true,
      reasoning: true,
      abort: 'native',
      fileReference: true,
      maxToolRounds: 10,
    });
    expect(
      createProvider(
        'ollamaCloud',
        { apiKey: 'test-key', enabled: true, models: ['deepseek-v4-pro'] },
        'deepseek-v4-pro',
      ).capability,
    ).toMatchObject({
      providerKey: 'ollamaCloud',
      model: 'deepseek-v4-pro',
      streaming: true,
      transport: 'desktop-stream',
      toolCalling: true,
      reasoning: true,
      abort: 'native',
      fileReference: true,
      maxToolRounds: 10,
    });
  });

  it('custom OpenAI-compatible 기본값은 보수적으로 tools/reasoning을 보수적으로 비활성화하고 실시간 스트리밍을 지원한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createCustomOpenAIProvider(
      {
        id: 'custom',
        name: 'Custom',
        apiKey: 'test-key',
        baseUrl: 'http://localhost:1234/v1',
        enabled: true,
        models: ['custom-test'],
        useRequestUrl: true,
      },
      'custom-test',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.1, [createTool()]);

    expect(provider.capability).toMatchObject({
      providerKey: 'customOpenAI:custom',
      model: 'custom-test',
      streaming: true,
      transport: 'desktop-stream',
      toolCalling: false,
      reasoning: false,
      abort: 'native',
      fileReference: true,
      maxToolRounds: 10,
    });
    const body = parseRequestUrlBody();
    expect(body.tools).toBeUndefined();
  });

  it('custom OpenAI-compatible capability override가 tools/reasoning/abort 계약을 명시적으로 바꾼다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { choices: [{ message: { content: 'ok' } }] },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createCustomOpenAIProvider(
      {
        id: 'custom',
        name: 'Custom',
        apiKey: 'test-key',
        baseUrl: 'http://localhost:1234/v1',
        enabled: true,
        models: ['custom-test'],
        useRequestUrl: false,
        capabilityOverrides: {
          streaming: true,
          toolCalling: true,
          reasoning: true,
          abort: 'native',
          maxToolRounds: 3,
          knownLimitations: ['검증된 사내 endpoint'],
        },
      },
      'custom-test',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.1, [createTool()]);

    expect(provider.capability).toMatchObject({
      providerKey: 'customOpenAI:custom',
      model: 'custom-test',
      streaming: true,
      transport: 'desktop-stream',
      toolCalling: true,
      reasoning: true,
      abort: 'native',
      fileReference: true,
      maxToolRounds: 3,
    });
    expect(provider.capability.knownLimitations).toContain('검증된 사내 endpoint');
    const body = parseRequestUrlBody();
    expect(body.tools).toEqual([createTool()]);
  });

  it('Command Code capability override를 runtime capability와 요청에 반영한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'commandCode',
      {
        id: 'command-code',
        name: 'Command Code',
        apiKey: 'test-key',
        baseUrl: 'https://api.commandcode.ai/provider/v1',
        apiFormat: 'chat',
        enabled: true,
        models: ['deepseek/deepseek-v4-flash'],
        capabilityOverrides: {
          toolCalling: false,
          reasoning: false,
          maxToolRounds: 3,
          knownLimitations: ['custom commandCode limitation'],
        },
      },
      'deepseek/deepseek-v4-flash',
    );
    expect(provider.capability).toMatchObject({
      providerKey: 'commandCode',
      model: 'deepseek/deepseek-v4-flash',
      toolCalling: false,
      reasoning: false,
      maxToolRounds: 3,
    });
    expect(provider.capability.knownLimitations).toContain('custom commandCode limitation');

    const chunks: import('./providers').StreamChunk[] = [];
    await provider.streamChat(
      [{ role: 'user', content: 'hello' }],
      (chunk) => chunks.push(chunk),
      0.2,
      [createTool()],
      { toolChoice: 'required' },
    );
    expect(parseRequestUrlBody().tools).toBeUndefined();
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('ok');
  });
});

describe('대화 세션 헤더', () => {
  it.each([
    [
      'chat',
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
      'deepseek/deepseek-v4-flash',
    ],
    [
      'responses',
      completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: 'ok' }] },
      ]),
      'gpt-synthetic',
    ],
    [
      'messages',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\ndata: {"type":"message_stop"}\n\n',
      'claude-synthetic',
    ],
  ] as const)(
    'Command Code %s는 한 대화에서 같은 세션 ID를 유지하고 새 대화에 새 ID를 보낸다',
    async (format, text, model) => {
      requestUrlMock.mockResolvedValue({
        status: 200,
        text,
        json: {},
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      });
      const config = {
        id: 'command-code',
        name: 'Command Code',
        apiKey: 'cmd_test',
        baseUrl: 'https://api.commandcode.ai/provider/v1',
        apiFormat: format,
        enabled: true,
        models: [model],
      };
      const provider = createProviderForStrategy(
        'commandCode',
        config,
        model,
        'command-code',
        'conversation-a',
      );
      await provider.streamChat([{ role: 'user', content: 'first' }], () => {});
      await provider.streamChat([{ role: 'user', content: 'second' }], () => {});
      const nextConversation = createProviderForStrategy(
        'commandCode',
        config,
        model,
        'command-code',
        'conversation-b',
      );
      await nextConversation.streamChat([{ role: 'user', content: 'next' }], () => {});
      const headers = requestUrlMock.mock.calls.map(([request]) =>
        typeof request === 'string' ? undefined : request.headers,
      );
      expect(headers[0]).toMatchObject({ 'commandcode-session-id': 'conversation-a' });
      expect(headers[1]).toMatchObject({ 'commandcode-session-id': 'conversation-a' });
      expect(headers[2]).toMatchObject({ 'commandcode-session-id': 'conversation-b' });
      requestUrlMock.mockReset();
    },
  );

  it('OpenCode는 대화 세션 ID가 있으면 프로필 ID 대신 대화 헤더에 쓴다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProviderForStrategy(
      'opencode',
      {
        id: 'profile-a',
        apiKey: 'oc_sk_test',
        apiFormat: 'chat',
        enabled: true,
        models: ['chat-synthetic'],
        baseUrl: 'https://opencode.ai/inference',
      },
      'chat-synthetic',
      'profile-a',
      'conversation-a',
    );
    await provider.streamChat([{ role: 'user', content: 'hello' }], () => {});
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.headers).toMatchObject({ 'x-opencode-session': 'ses_conversation-a' });
  });
});

describe('Responses transport headers', () => {
  it('스트리밍 Responses 요청에만 Accept SSE 헤더를 붙인다', async () => {
    const provider = createProviderForStrategy(
      'commandCode',
      {
        id: 'command-code',
        name: 'Command Code',
        apiKey: 'cmd_test',
        apiFormat: 'responses',
        baseUrl: 'https://api.commandcode.ai/provider/v1',
        enabled: true,
        models: ['gpt-synthetic'],
      },
      'gpt-synthetic',
    );
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: 'buffered' }] },
      ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    expect(await provider.chat([{ role: 'user', content: 'hello' }])).toBe('buffered');
    const chatCall = requestUrlMock.mock.calls[0]?.[0];
    if (!chatCall || typeof chatCall === 'string' || !chatCall.headers) {
      throw new Error('요청이 없습니다');
    }
    expect(Object.keys(chatCall.headers).map((key) => key.toLowerCase())).not.toContain('accept');

    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        'data: {"type":"response.output_text.delta","delta":"streamed"}\n\n' +
        completedChatGPTResponse([
          { type: 'message', content: [{ type: 'output_text', text: 'streamed' }] },
        ]),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const chunks: import('./providers').StreamChunk[] = [];
    await provider.streamChat([{ role: 'user', content: 'hello' }], (chunk) => chunks.push(chunk));
    const streamCall = requestUrlMock.mock.calls[1]?.[0];
    if (!streamCall || typeof streamCall === 'string' || !streamCall.headers) {
      throw new Error('요청이 없습니다');
    }
    expect(streamCall.headers).toMatchObject({ accept: 'text/event-stream' });
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('streamed');
  });
});

describe('provider별 toolChoice request mapping', () => {
  it.each([
    ['auto', { type: 'auto' }],
    ['required', { type: 'any' }],
    ['none', { type: 'none' }],
  ] as const)(
    'Claude toolChoice=%s를 Messages API 형식으로 변환한다',
    async (toolChoice, expected) => {
      requestUrlMock.mockResolvedValueOnce({
        status: 200,
        text: 'ok',
        json: { content: [{ type: 'text', text: 'ok' }] },
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      });
      const provider = createProvider(
        'claude',
        { apiKey: 'test-key', enabled: true, models: ['claude-test'] },
        'claude-test',
      );

      await provider.chat([{ role: 'user', content: 'Hello' }], 0.2, [createTool()], {
        toolChoice,
      });

      expect(parseRequestUrlBody()).toMatchObject({
        tool_choice: expected,
      });
    },
  );

  it('Claude streamChat도 같은 required→any 매핑을 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'data: {"type":"message_stop"}\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'claude',
      { apiKey: 'test-key', enabled: true, models: ['claude-test'] },
      'claude-test',
    );

    await provider.streamChat([{ role: 'user', content: 'Hello' }], vi.fn(), 0.2, [createTool()], {
      toolChoice: 'required',
    });

    expect(parseRequestUrlBody()).toMatchObject({
      tool_choice: { type: 'any' },
    });
  });

  it('Ollama에는 provider-neutral toolChoice를 전송하지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: 'ok',
      json: { message: { content: 'ok' } },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'ollama',
      { apiKey: '', enabled: true, models: ['llama3.1'] },
      'llama3.1',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }], 0.2, [createTool()], {
      toolChoice: 'required',
    });

    expect(parseRequestUrlBody().tool_choice).toBeUndefined();
  });
});

describe('provider 요청 취소 경계', () => {
  it.each(['openai', 'claude', 'ollama'] as const)(
    '%s streamChat은 이미 취소된 run에서 네트워크 요청을 시작하지 않는다',
    async (providerKey) => {
      const provider = createProvider(
        providerKey,
        providerKey === 'ollama'
          ? { apiKey: '', enabled: true, models: ['test-model'] }
          : { apiKey: 'test-key', enabled: true, models: ['test-model'] },
        'test-model',
      );
      const controller = new AbortController();
      controller.abort();

      await expect(
        provider.streamChat([{ role: 'user', content: 'Hello' }], vi.fn(), 0.2, [createTool()], {
          signal: controller.signal,
          toolChoice: 'required',
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(requestUrlMock).not.toHaveBeenCalled();
    },
  );
});

describe('provider reasoning stream normalization', () => {
  it('OpenAI 호환 SSE의 reasoning_content와 content 내부 think 태그를 분리한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        [
          'data: {"choices":[{"delta":{"reasoning_content":"구조화 생각"}}]}',
          'data: {"choices":[{"delta":{"content":"<think>태그 생각</think>최종"}}]}',
          'data: [DONE]',
        ].join('\n\n') + '\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'openai',
      { apiKey: 'test-key', enabled: true, models: ['gpt-test'] },
      'gpt-test',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk);

    expect(onChunk).toHaveBeenNthCalledWith(1, {
      content: '',
      done: false,
      reasoning: '구조화 생각',
    });
    expect(onChunk).toHaveBeenNthCalledWith(2, {
      content: '최종',
      done: false,
      reasoning: '태그 생각',
    });
  });

  it('OpenRouter SSE의 reasoning 필드를 reasoning chunk로 분리한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        [
          'data: {"choices":[{"delta":{"reasoning":"openrouter 생각","content":"답변"}}]}',
          'data: [DONE]',
        ].join('\n\n') + '\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'openRouter',
      { apiKey: 'test-key', enabled: true, models: ['openrouter-test'] },
      'openrouter-test',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk);

    expect(onChunk).toHaveBeenCalledWith({
      content: '답변',
      done: false,
      reasoning: 'openrouter 생각',
    });
  });

  it('Claude thinking_delta는 reasoning으로, text_delta는 content로 전달한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text:
        [
          'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"claude 생각"}}',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"claude 답변"}}',
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n',
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'claude',
      { apiKey: 'test-key', enabled: true, models: ['claude-test'] },
      'claude-test',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk);

    expect(onChunk).toHaveBeenNthCalledWith(1, {
      content: '',
      done: false,
      reasoning: 'claude 생각',
    });
    expect(onChunk).toHaveBeenNthCalledWith(2, { content: 'claude 답변', done: false });
    expect(onChunk).toHaveBeenNthCalledWith(3, { content: '', done: true });
  });
});

describe('Ollama streamChat transport', () => {
  it('Ollama Cloud 스트리밍은 데스크톱 스트림으로 NDJSON 응답을 전달한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '{"message":{"content":"cloud answer"},"done":true}',
      json: { message: { content: 'cloud answer' }, done: true },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'ollamaCloud',
      { apiKey: 'test-key', enabled: true, models: ['deepseek-v4-pro'] },
      'deepseek-v4-pro',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk, 0.3, [createTool()], {
      toolChoice: 'required',
    });

    expect(requestUrlMock).toHaveBeenCalledOnce();
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) {
      throw new Error('requestUrl should be called with RequestUrlParam');
    }
    expect(call.url).toBe('https://ollama.com/api/chat');
    expect(call.headers).toMatchObject({
      'content-type': 'application/json',
      authorization: 'Bearer test-key',
    });
    const body = parseRequestUrlBody();
    expect(body).toMatchObject({
      model: 'deepseek-v4-pro',
      options: { temperature: 0.3 },
      stream: true,
      think: true,
      tools: [createTool()],
    });
    expect(body.tool_choice).toBeUndefined();
    expect(onChunk).toHaveBeenNthCalledWith(1, { content: 'cloud answer', done: false });
    expect(onChunk).toHaveBeenNthCalledWith(2, { content: '', done: true });
  });

  it('Ollama는 편집한 base URL과 원격 인증을 그대로 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: { message: { content: 'remote answer' } },
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'ollama',
      {
        apiKey: 'remote-key',
        baseUrl: 'https://ollama.example.com',
        enabled: true,
        models: ['llama-remote'],
      },
      'llama-remote',
    );

    await provider.chat([{ role: 'user', content: 'Hello' }]);

    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) throw new Error('request missing');
    expect(call.url).toBe('https://ollama.example.com/api/chat');
    expect(call.headers).toMatchObject({ Authorization: 'Bearer remote-key' });
  });

  it('Ollama Local 스트리밍은 데스크톱 NDJSON fixture를 순서대로 처리한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: [
        '{"message":{"content":"local "},"done":false}',
        '{"message":{"content":"answer"},"done":true}',
      ].join('\n'),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'ollama',
      { apiKey: '', enabled: true, models: ['llama3.1'] },
      'llama3.1',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk, 0.5);

    expect(requestUrlMock).toHaveBeenCalledOnce();
    const call = requestUrlMock.mock.calls[0]?.[0];
    if (typeof call === 'string' || call === undefined) {
      throw new Error('requestUrl should be called with RequestUrlParam');
    }
    expect(call.url).toBe('http://localhost:11434/api/chat');
    const body = parseRequestUrlBody();
    expect(body).toMatchObject({
      model: 'llama3.1',
      options: { temperature: 0.5 },
      stream: true,
      think: true,
    });
    expect(onChunk).toHaveBeenNthCalledWith(1, { content: 'local ', done: false });
    expect(onChunk).toHaveBeenNthCalledWith(2, { content: 'answer', done: false });
    expect(onChunk).toHaveBeenNthCalledWith(3, { content: '', done: true });
  });

  it('Ollama thinking 필드와 content 내부 think 태그를 reasoning으로 분리한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: [
        '{"message":{"thinking":"ollama 생각","content":"<think>태그 생각</think>답변"},"done":false}',
        '{"done":true}',
      ].join('\n'),
      json: {},
      headers: {},
      arrayBuffer: new ArrayBuffer(0),
    });
    const provider = createProvider(
      'ollama',
      { apiKey: '', enabled: true, models: ['llama3.1'] },
      'llama3.1',
    );
    const onChunk = vi.fn();

    await provider.streamChat([{ role: 'user', content: 'Hello' }], onChunk);

    expect(onChunk).toHaveBeenNthCalledWith(1, {
      content: '답변',
      done: false,
      reasoning: 'ollama 생각\n\n태그 생각',
    });
    expect(onChunk).toHaveBeenNthCalledWith(2, { content: '', done: true });
  });
});

describe('normalizeForClaude', () => {
  it('plain messages pass through as-is', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi there!' },
    ];
    const result = normalizeForClaude(messages);
    expect(result).toEqual([
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi there!' },
    ]);
  });

  it('system messages are excluded (handled as top-level field)', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Hello!' },
    ];
    const result = normalizeForClaude(messages);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ role: 'user', content: 'Hello!' });
  });

  it('assistant with toolCalls → content block (tool_use)', () => {
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('toolu_abc', 'list_directory', '{"path":"/test"}')],
      },
    ];
    const result = normalizeForClaude(messages);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'toolu_abc', name: 'list_directory', input: { path: '/test' } },
      ],
    });
  });

  it('assistant with text + toolCalls → text block + tool_use block', () => {
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: 'I will check the directory.',
        toolCalls: [tc('toolu_xyz', 'list_directory', '{}')],
      },
    ];
    const result = normalizeForClaude(messages);
    expect(result[0]).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'I will check the directory.' },
        { type: 'tool_use', id: 'toolu_xyz', name: 'list_directory', input: {} },
      ],
    });
  });

  it('tool role → user message with tool_result content block', () => {
    const messages: ChatMessage[] = [
      {
        role: 'tool',
        content: '[FILE] test.md',
        tool_call_id: 'toolu_abc',
        name: 'list_directory',
      },
    ];
    const result = normalizeForClaude(messages);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_abc', content: '[FILE] test.md' }],
    });
  });

  it('병렬 tool result를 하나의 user 메시지에 묶고 오류 상태를 보존한다', () => {
    const messages: ChatMessage[] = [
      { role: 'tool', content: 'first', tool_call_id: 'toolu_1', name: 'first_tool' },
      {
        role: 'tool',
        content: 'second failed',
        tool_call_id: 'toolu_2',
        name: 'second_tool',
        tool_result_is_error: true,
      },
    ];

    expect(normalizeForClaude(messages)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'first' },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_2',
            content: 'second failed',
            is_error: true,
          },
        ],
      },
    ]);
  });

  it('the exact bug scenario: tool result after assistant tool call', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'List files.' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('toolu_1', 'list_allowed_directories', '{}')],
      },
      {
        role: 'tool',
        content: 'Allowed directories:\n/Users/test',
        tool_call_id: 'toolu_1',
        name: 'list_allowed_directories',
      },
    ];
    const result = normalizeForClaude(messages);
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({ role: 'user', content: 'List files.' });
    expect(result[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'list_allowed_directories', input: {} }],
    });
    expect(result[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_1',
          content: 'Allowed directories:\n/Users/test',
        },
      ],
    });
  });
});

describe('normalizeForOllama', () => {
  it('도구 라운드의 thinking을 후속 요청에 보존한다', () => {
    expect(
      normalizeForOllama([
        {
          role: 'assistant',
          content: '',
          reasoning: '원문을 확인해야 합니다.',
          toolCalls: [tc('read-1', 'read_plan', '{}')],
        },
        { role: 'tool', content: 'Release: 2031-04-17', name: 'read_plan', tool_call_id: 'read-1' },
      ])[0],
    ).toMatchObject({
      thinking: '원문을 확인해야 합니다.',
      tool_calls: [{ function: { name: 'read_plan', arguments: {} } }],
    });
  });
  it('plain messages pass through with role and content', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi!' },
    ];
    const result = normalizeForOllama(messages);
    expect(result).toEqual([
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi!' },
    ]);
  });

  it('assistant with toolCalls → Ollama tool_calls format (no id/type)', () => {
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('call_1', 'list_directory', '{"path":"/test"}')],
      },
    ];
    const result = normalizeForOllama(messages);
    expect(result[0]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name: 'list_directory', arguments: { path: '/test' } } }],
    });
  });

  it('tool role preserves tool_name, omits id and type', () => {
    const messages: ChatMessage[] = [
      { role: 'tool', content: '[FILE] test.md', tool_call_id: 'call_1', name: 'list_directory' },
    ];
    const result = normalizeForOllama(messages);
    expect(result[0]).toEqual({
      role: 'tool',
      content: '[FILE] test.md',
      tool_name: 'list_directory',
    });
  });

  it('tool role without name uses fallback', () => {
    const messages: ChatMessage[] = [{ role: 'tool', content: 'result', tool_call_id: 'call_1' }];
    const result = normalizeForOllama(messages);
    expect(result[0]).toEqual({
      role: 'tool',
      content: 'result',
      tool_name: 'unknown_tool',
    });
  });

  it('ToolCallInfo arguments string is parsed to object', () => {
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [tc('call_2', 'read_file', '{"path":"/test/file.md"}')],
      },
    ];
    const result = normalizeForOllama(messages);
    const msg = result[0];
    const calls = msg.tool_calls as Array<Record<string, unknown>>;
    const fn = calls[0].function as Record<string, unknown>;
    expect(fn.arguments).toEqual({ path: '/test/file.md' });
  });
});
