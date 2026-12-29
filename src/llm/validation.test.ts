import { connectTestChatGPT, completedChatGPTResponse } from '../test/chatgpt';
import { connectTestGemini } from '../test/gemini';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import type { ProviderConfig } from '../settings';
import { resolveAutomaticProviderApiFormat } from './provider-api-format';
import {
  fetchAnthropicModelInfo,
  fetchOllamaModelInfo,
  fetchProviderModels,
  fetchProviderModelsForStrategy,
  isTransientProviderValidationFailure,
  normalizeOpenAICompatibleBaseUrl,
  testProviderGeneration,
  testProviderGenerationForStrategy,
  validateProviderConnection,
} from './validation';

const requestUrlMock = vi.hoisted(() => vi.fn());

vi.mock('obsidian', () => ({
  requestUrl: requestUrlMock,
}));
vi.mock('../utils/desktop-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/desktop-stream')>();
  const { providerStreamFixture } = await import('../test/provider-stream-fixture');
  return { ...actual, desktopFetch: providerStreamFixture };
});

const baseConfig: ProviderConfig = {
  apiKey: 'stored-key',
  models: [],
  enabled: true,
};

function response(text: string, status = 200) {
  return {
    status,
    text,
    json: {},
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  };
}

function chatSSE(content = 'pong') {
  return response(
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
  );
}

function responsesSSE(content = 'pong') {
  return response(
    completedChatGPTResponse([
      { type: 'message', content: [{ type: 'output_text', text: content }] },
    ]),
  );
}

function messagesSSE(content = 'pong') {
  return response(
    `data: ${JSON.stringify({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: content },
    })}\n\ndata: {"type":"message_stop"}\n\n`,
  );
}

function geminiSSE(content = 'pong') {
  return response(
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ text: content }] }, finishReason: 'STOP' }],
    })}\n\n`,
  );
}

function ollamaNDJSON(content = 'pong') {
  return response(`${JSON.stringify({ message: { content }, done: false })}\n{"done":true}\n`);
}

function jsonResponse(body: unknown, status = 200) {
  return { status, text: JSON.stringify(body), json: body, headers: {} };
}

function requestAt(index: number): {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
} {
  const request: unknown = requestUrlMock.mock.calls[index]?.[0];
  if (!request || typeof request !== 'object') throw new Error('요청이 없습니다');
  return request;
}

function parsedBody(request: { body?: string }): Record<string, unknown> {
  return JSON.parse(request.body ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  requestUrlMock.mockReset();
  setLanguage('ko');
});

describe('provider validation', () => {
  it('Claude 상세 조회는 선택 ID와 인증 헤더를 보내고 다른 ID의 한도를 거부한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { id: 'claude-selected', max_input_tokens: 200000, max_tokens: 8192 },
    });
    expect(await fetchAnthropicModelInfo(baseConfig, 'claude-selected')).toEqual({
      id: 'claude-selected',
      maxInputTokens: 200000,
      maxOutputTokens: 8192,
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://api.anthropic.com/v1/models/claude-selected',
      method: 'GET',
      headers: { 'x-api-key': baseConfig.apiKey, 'anthropic-version': '2023-06-01' },
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { id: 'different', max_input_tokens: 200000 },
    });
    expect(await fetchAnthropicModelInfo(baseConfig, 'claude-selected')).toBeUndefined();
    requestUrlMock.mockResolvedValueOnce({ status: 404 });
    expect(await fetchAnthropicModelInfo(baseConfig, 'missing')).toBeUndefined();
  });

  it('Ollama 선택 모델의 show API에서 모델 아키텍처 한도를 확인하고 누락은 추측하지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: { model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 } },
    });
    expect(await fetchOllamaModelInfo('ollama', baseConfig, 'selected')).toEqual({
      id: 'selected',
      contextLength: 8192,
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'http://localhost:11434/api/show',
      method: 'POST',
      body: JSON.stringify({ model: 'selected' }),
    });
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: { model_info: { 'llama.context_length': 999999 } },
    });
    expect(await fetchOllamaModelInfo('ollama', baseConfig, 'selected')).toEqual({
      id: 'selected',
    });
  });

  it('공급자가 보장한 경로 한도와 출력 한도를 사용하고 문자열·음수는 배제한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: {
        data: [
          {
            id: 'selected',
            context_length: 128000,
            top_provider: { context_length: 64000, max_completion_tokens: 2048 },
          },
          { id: 'invalid', context_length: '128000' },
        ],
      },
    });
    expect((await fetchProviderModels('openRouter', baseConfig)).modelDetails).toEqual([
      { id: 'invalid' },
      { id: 'selected', contextLength: 64000, maxOutputTokens: 2048 },
    ]);
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: { data: [{ id: 'claude', max_input_tokens: 200000, max_tokens: 8192 }] },
    });
    expect((await fetchProviderModels('claude', baseConfig)).modelDetails?.[0]).toMatchObject({
      maxInputTokens: 200000,
      maxOutputTokens: 8192,
    });
  });

  it('최종 output이 비어 있어도 완료된 항목의 답변으로 OAuth 모델 검사를 통과한다', async () => {
    connectTestChatGPT();
    requestUrlMock.mockResolvedValueOnce(
      response(
        `data: ${JSON.stringify({
          type: 'response.output_item.done',
          output_index: 0,
          item: { type: 'message', content: [{ type: 'output_text', text: 'pong' }] },
        })}\n\n` + completedChatGPTResponse([]),
      ),
    );
    expect(
      await testProviderGenerationForStrategy('openAIChatGPT', baseConfig, 'selected-model'),
    ).toMatchObject({ valid: true, models: ['selected-model'] });
  });

  it('OAuth로 모델 목록과 실제 생성 응답을 검증하고 임베딩을 제외한다', async () => {
    connectTestChatGPT();
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      text: '',
      json: {
        models: [
          {
            slug: 'selected-model',
            context_window: 128000,
            max_context_window: 256000,
            effective_context_window_percent: 90,
          },
        ],
      },
      headers: {},
    });
    expect(await fetchProviderModelsForStrategy('openAIChatGPT', baseConfig)).toMatchObject({
      valid: true,
      models: ['selected-model'],
      modelDetails: [{ id: 'selected-model', contextLength: 115200 }],
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      headers: { Authorization: 'Bearer oauth-access' },
    });
    const modelRequest = requestUrlMock.mock.calls[0]?.[0] as { url: string };
    expect(modelRequest.url).toContain('/codex/models?client_version=');
    requestUrlMock.mockResolvedValueOnce(responsesSSE('OK'));
    expect(
      await testProviderGenerationForStrategy('openAIChatGPT', baseConfig, 'selected-model'),
    ).toMatchObject({ valid: true });
    expect(requestUrlMock).toHaveBeenCalledTimes(2);
    const generation = requestAt(1);
    expect(generation.url).toBe('https://chatgpt.com/backend-api/codex/responses');
    expect(parsedBody(generation)).toMatchObject({
      model: 'selected-model',
      stream: true,
      max_output_tokens: 16,
    });
    expect(generation.headers).toMatchObject({
      authorization: 'Bearer oauth-access',
      'chatgpt-account-id': 'account',
    });
  });

  it('OpenAI 기본 연결 테스트는 모델 목록만 조회하고 생성 endpoint를 호출하지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { data: [{ id: 'gpt-4o-mini' }] },
      text: '',
    });

    const result = await validateProviderConnection('openai', baseConfig);

    expect(result.valid).toBe(true);
    expect(result.models).toEqual(['gpt-4o-mini']);
    expect(requestUrlMock).toHaveBeenCalledTimes(1);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.openai.com/v1/models',
        method: 'GET',
        headers: { Authorization: 'Bearer stored-key' },
        throw: false,
      }),
    );
  });

  it('Anthropic 모델 검증에는 저장된 API 키를 x-api-key로 붙인다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { data: [{ id: 'claude-sonnet', display_name: 'Claude Sonnet' }] },
      text: '',
    });

    const result = await fetchProviderModels('claude', baseConfig);

    expect(result.valid).toBe(true);
    expect(result.models).toEqual(['claude-sonnet']);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.anthropic.com/v1/models',
        method: 'GET',
        headers: {
          'x-api-key': 'stored-key',
          'anthropic-version': '2023-06-01',
        },
        throw: false,
      }),
    );
  });

  it('OpenRouter 모델 목록에서 모든 모델과 메타데이터를 파싱한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: {
        data: [
          {
            id: 'openai/gpt-4o',
            name: 'GPT-4o',
            context_length: 128000,
            architecture: { output_modalities: ['text'] },
          },
          {
            id: 'image/model',
            name: 'Image Model',
            architecture: { output_modalities: ['image'] },
          },
          {
            id: 'text-embedding-3-small',
            name: 'Embedding Model',
            architecture: { output_modalities: ['text'] },
          },
        ],
      },
      text: '',
    });

    const result = await fetchProviderModels('openRouter', baseConfig);

    expect(result.models).toEqual(['image/model', 'openai/gpt-4o', 'text-embedding-3-small']);
    expect(result.modelDetails).toEqual([
      { id: 'image/model', name: 'Image Model', contextLength: undefined },
      { id: 'openai/gpt-4o', name: 'GPT-4o', contextLength: 128000 },
      { id: 'text-embedding-3-small', name: 'Embedding Model', contextLength: undefined },
    ]);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://openrouter.ai/api/v1/models',
        headers: { Authorization: 'Bearer stored-key' },
        throw: false,
      }),
    );
  });

  it('Ollama Local 태그 목록에는 저장된 API 키를 붙이지 않는다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { models: [{ name: 'llama3.1' }, { name: 'qwen3' }] },
      text: '',
    });

    const result = await fetchProviderModels('ollama', baseConfig);

    expect(result.models).toEqual(['llama3.1', 'qwen3']);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://localhost:11434/api/tags',
        headers: {},
        throw: false,
      }),
    );
  });

  it('Ollama Cloud 태그 목록에는 저장된 API 키를 유지한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { models: [{ name: 'llama3.1' }] },
      text: '',
    });

    const result = await fetchProviderModels('ollamaCloud', baseConfig);

    expect(result.models).toEqual(['llama3.1']);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://ollama.com/api/tags',
        headers: { Authorization: 'Bearer stored-key' },
        throw: false,
      }),
    );
  });

  it('OpenAI-compatible profile strategy fetches models from the configured base URL', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { data: [{ id: 'local-chat' }] },
      text: '',
    });

    const result = await fetchProviderModelsForStrategy('openAICompatible', {
      apiKey: 'local-key',
      baseUrl: 'http://localhost:1234/v1',
      models: [],
      enabled: true,
    });

    expect(result.models).toEqual(['local-chat']);
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://localhost:1234/v1/models',
        headers: { Authorization: 'Bearer local-key' },
        throw: false,
      }),
    );
  });

  it('Custom OpenAI 호환 모델 검색 URL을 /v1/models로 정규화한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { data: [{ id: 'local-model' }] },
      text: '',
    });

    const result = await fetchProviderModels('customOpenAI', {
      ...baseConfig,
      id: 'local',
      name: 'Local',
      baseUrl: 'http://localhost:1234',
    });

    expect(result.models).toEqual(['local-model']);
    expect(normalizeOpenAICompatibleBaseUrl('http://localhost:1234')).toBe(
      'http://localhost:1234/v1',
    );
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://localhost:1234/v1/models',
        throw: false,
      }),
    );
  });

  it('최소 생성 테스트는 실제 스트림 endpoint를 호출하고 텍스트를 확인한다', async () => {
    requestUrlMock.mockResolvedValueOnce(chatSSE('ok'));

    const result = await testProviderGeneration(
      'customOpenAI',
      {
        ...baseConfig,
        apiKey: '',
        id: 'local',
        name: 'Local',
        baseUrl: 'http://localhost:1234/v1',
      },
      'local-model',
    );

    expect(result).toMatchObject({ valid: true, models: ['local-model'] });
    const request = requestAt(0);
    expect(request).toMatchObject({
      url: 'http://localhost:1234/v1/chat/completions',
      method: 'POST',
    });
    expect(request.headers).toEqual({ 'content-type': 'application/json' });
    expect(parsedBody(request)).toMatchObject({
      model: 'local-model',
      messages: [{ role: 'user', content: 'ping' }],
      stream: true,
      max_tokens: 16,
    });
  });

  it('OpenAI 생성 테스트는 stream_options와 최신 토큰 캡을 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce(chatSSE('ok'));

    expect(await testProviderGeneration('openai', baseConfig, 'gpt-4o-mini')).toMatchObject({
      valid: true,
    });
    const request = requestAt(0);
    expect(request.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request.headers).toMatchObject({ authorization: 'Bearer stored-key' });
    expect(parsedBody(request)).toMatchObject({
      model: 'gpt-4o-mini',
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 16,
    });
  });

  it('OpenAI·Claude·Ollama 생성 테스트는 실제 스트림 응답을 파싱한다', async () => {
    requestUrlMock.mockResolvedValueOnce(messagesSSE('claude'));
    expect(await testProviderGeneration('claude', baseConfig, 'claude-test')).toMatchObject({
      valid: true,
    });
    expect(requestAt(0)).toMatchObject({
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'stored-key',
        'anthropic-version': '2023-06-01',
      },
    });
    expect(parsedBody(requestAt(0))).toMatchObject({
      model: 'claude-test',
      max_tokens: 16,
      stream: true,
    });

    requestUrlMock.mockResolvedValueOnce(ollamaNDJSON('ollama'));
    expect(await testProviderGeneration('ollama', baseConfig, 'llama3.1')).toMatchObject({
      valid: true,
    });
    expect(requestAt(1)).toMatchObject({
      url: 'http://localhost:11434/api/chat',
      headers: { 'content-type': 'application/json' },
    });
    expect(parsedBody(requestAt(1))).toMatchObject({
      model: 'llama3.1',
      stream: true,
      options: { num_predict: 16 },
    });

    requestUrlMock.mockResolvedValueOnce(chatSSE('openrouter'));
    expect(await testProviderGeneration('openRouter', baseConfig, 'openrouter/auto')).toMatchObject(
      {
        valid: true,
      },
    );
    expect(requestAt(2).url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(parsedBody(requestAt(2))).toMatchObject({
      stream_options: { include_usage: true },
    });
  });

  it('401 응답은 throw 대신 분류된 오류로 반환한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 401,
      json: {},
      text: 'invalid key',
    });

    const result = await validateProviderConnection('openai', baseConfig);

    expect(result).toMatchObject({
      valid: false,
      error: 'API 키가 유효하지 않거나 권한이 없습니다 (401)',
      failureKind: 'auth',
    });
    expect(requestUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        throw: false,
      }),
    );
  });

  it('OpenCode 모델 목록과 형식별 생성 테스트 endpoint를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { object: 'list', data: [{ id: 'gpt-synthetic', object: 'model' }] },
    });
    const config = {
      ...baseConfig,
      id: 'profile-a',
      baseUrl: 'https://opencode.ai/inference',
    };
    expect(await fetchProviderModelsForStrategy('opencode', config)).toMatchObject({
      valid: true,
      models: ['gpt-synthetic'],
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://opencode.ai/inference/v1/models',
      headers: {
        Authorization: 'Bearer stored-key',
        'x-opencode-session': 'ses_profile-a',
      },
    });

    requestUrlMock.mockResolvedValueOnce(responsesSSE('opencode'));
    expect(
      await testProviderGenerationForStrategy(
        'opencode',
        { ...config, apiFormat: 'responses' },
        'gpt-synthetic',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(1)).toMatchObject({
      url: 'https://opencode.ai/inference/openai/v1/responses',
      headers: {
        authorization: 'Bearer stored-key',
        'x-opencode-session': 'ses_profile-a',
      },
    });

    requestUrlMock.mockResolvedValueOnce(messagesSSE('claude'));
    expect(
      await testProviderGenerationForStrategy(
        'opencode',
        { ...config, apiFormat: 'messages' },
        'claude-synthetic',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(2)).toMatchObject({
      url: 'https://opencode.ai/inference/anthropic/v1/messages',
      headers: {
        authorization: 'Bearer stored-key',
        'x-api-key': 'stored-key',
        'x-opencode-session': 'ses_profile-a',
      },
    });

    requestUrlMock.mockResolvedValueOnce(geminiSSE('gemini'));
    expect(
      await testProviderGenerationForStrategy(
        'opencode',
        { ...config, apiFormat: 'gemini' },
        'gemini-synthetic',
      ),
    ).toMatchObject({ valid: true });
    const geminiRequest = requestAt(3);
    expect(geminiRequest).toMatchObject({
      url: 'https://opencode.ai/inference/google/v1beta/models/gemini-synthetic:streamGenerateContent?alt=sse',
      headers: {
        authorization: 'Bearer stored-key',
        'x-opencode-session': 'ses_profile-a',
      },
    });
    expect(parsedBody(geminiRequest)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
    });

    requestUrlMock.mockResolvedValueOnce(chatSSE('chat'));
    expect(
      await testProviderGenerationForStrategy(
        'opencode',
        { ...config, apiFormat: 'chat' },
        'chat-synthetic',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(4).url).toBe('https://opencode.ai/inference/openai/v1/chat/completions');
  });

  it('OpenCode Go/Go Plus base URL은 Go 모델 목록과 생성 endpoint를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { object: 'list', data: [{ id: 'go-model', object: 'model' }] },
    });
    const config = {
      ...baseConfig,
      id: 'profile-go',
      baseUrl: 'https://opencode.ai/zen/go/v1',
    };
    expect(await fetchProviderModelsForStrategy('opencode', config)).toMatchObject({
      valid: true,
      models: ['go-model'],
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://opencode.ai/inference/go/v1/models',
      headers: { 'x-opencode-session': 'ses_profile-go' },
    });

    requestUrlMock.mockResolvedValueOnce(responsesSSE('go'));
    await testProviderGenerationForStrategy(
      'opencode',
      { ...config, apiFormat: 'responses' },
      'go-model',
    );
    expect(requestAt(1).url).toBe('https://opencode.ai/inference/go/openai/v1/responses');
  });

  it('Command Code 모델 목록은 지원 endpoint와 컨텍스트 한도를 형식 정보로 정규화한다', async () => {
    requestUrlMock.mockResolvedValueOnce(
      jsonResponse({
        object: 'list',
        data: [
          {
            id: 'claude-sonnet-5-5',
            name: 'Claude Sonnet 5.5',
            context_length: 1000000,
            supported_endpoints: ['/messages'],
          },
          {
            id: 'gpt-6-sol',
            name: 'GPT-6 Sol',
            context_length: 1050000,
            supported_endpoints: ['/chat/completions', '/responses'],
          },
          {
            id: 'deepseek/deepseek-v4-flash',
            name: 'DeepSeek V4 Flash',
            context_length: 1000000,
            supported_endpoints: ['/chat/completions', '/responses', '/messages'],
          },
        ],
      }),
    );

    const result = await fetchProviderModelsForStrategy('commandCode', baseConfig);

    expect(result).toMatchObject({ valid: true });
    expect(requestAt(0)).toMatchObject({
      url: 'https://api.commandcode.ai/provider/v1/models',
      method: 'GET',
      headers: { Authorization: 'Bearer stored-key' },
      throw: false,
    });
    expect(result.modelDetails).toEqual([
      {
        id: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        contextLength: 1000000,
        apiFormat: 'messages',
        supportedApiFormats: ['messages'],
      },
      {
        id: 'deepseek/deepseek-v4-flash',
        name: 'DeepSeek V4 Flash',
        contextLength: 1000000,
        supportedApiFormats: ['responses', 'chat', 'messages'],
      },
      {
        id: 'gpt-6-sol',
        name: 'GPT-6 Sol',
        contextLength: 1050000,
        supportedApiFormats: ['responses', 'chat'],
      },
    ]);
  });

  it('Command Code 생성 테스트는 모델 형식별 endpoint와 인증 헤더를 사용한다', async () => {
    const config = {
      ...baseConfig,
      id: 'command-code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
    };

    requestUrlMock.mockResolvedValueOnce(chatSSE('chat'));
    expect(
      await testProviderGenerationForStrategy(
        'commandCode',
        { ...config, apiFormat: 'chat' },
        'deepseek/deepseek-v4-flash-fast',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(0)).toMatchObject({
      url: 'https://api.commandcode.ai/provider/v1/chat/completions',
      headers: {
        authorization: 'Bearer stored-key',
        'content-type': 'application/json',
        'commandcode-session-id': 'command-code',
      },
    });
    expect(parsedBody(requestAt(0))).toMatchObject({
      model: 'deepseek/deepseek-v4-flash-fast',
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 16,
    });

    requestUrlMock.mockResolvedValueOnce(responsesSSE('responses'));
    expect(
      await testProviderGenerationForStrategy(
        'commandCode',
        { ...config, apiFormat: 'responses' },
        'gpt-6-sol',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(1)).toMatchObject({
      url: 'https://api.commandcode.ai/provider/v1/responses',
      headers: {
        authorization: 'Bearer stored-key',
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'commandcode-session-id': 'command-code',
      },
    });
    expect(requestAt(0).headers).not.toHaveProperty('accept');
    expect(parsedBody(requestAt(1))).toMatchObject({
      model: 'gpt-6-sol',
      stream: true,
      max_output_tokens: 16,
    });
    expect(parsedBody(requestAt(1))).not.toHaveProperty('instructions');
    expect(parsedBody(requestAt(1))).not.toHaveProperty('tools');
    expect(parsedBody(requestAt(1))).not.toHaveProperty('tool_choice');
    expect(parsedBody(requestAt(1))).not.toHaveProperty('parallel_tool_calls');

    requestUrlMock.mockResolvedValueOnce(messagesSSE('messages'));
    expect(
      await testProviderGenerationForStrategy(
        'commandCode',
        { ...config, apiFormat: 'messages' },
        'claude-sonnet-5-5',
      ),
    ).toMatchObject({ valid: true });
    expect(requestAt(2)).toMatchObject({
      url: 'https://api.commandcode.ai/provider/v1/messages',
      headers: {
        authorization: 'Bearer stored-key',
        'x-api-key': 'stored-key',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'commandcode-session-id': 'command-code',
      },
    });
    expect(parsedBody(requestAt(2))).toMatchObject({
      model: 'claude-sonnet-5-5',
      max_tokens: 16,
      stream: true,
    });
  });

  it('Command Code DeepSeek 모델 메타데이터를 프로필에 적용하면 Chat으로 생성 검증한다', async () => {
    const config = {
      ...baseConfig,
      id: 'command-code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
    };
    requestUrlMock.mockResolvedValueOnce(
      jsonResponse({
        object: 'list',
        data: [
          {
            id: 'deepseek/deepseek-v4-flash',
            name: 'DeepSeek V4 Flash',
            context_length: 1000000,
            supported_endpoints: ['/chat/completions', '/responses', '/messages'],
          },
        ],
      }),
    );
    const models = await fetchProviderModelsForStrategy('commandCode', config);
    expect(models).toMatchObject({ valid: true });
    const detail = models.modelDetails?.find((model) => model.id === 'deepseek/deepseek-v4-flash');
    if (!detail) throw new Error('DeepSeek 모델 메타데이터가 없습니다');
    expect(detail.supportedApiFormats).toContain('responses');
    const profileModel = {
      id: detail.id,
      kind: 'general' as const,
      verification: { chatStatus: 'unknown' as const },
      ...(detail.apiFormat ? { apiFormat: detail.apiFormat } : {}),
      ...(detail.supportedApiFormats
        ? { supportedApiFormats: [...detail.supportedApiFormats] }
        : {}),
    };
    const apiFormat = resolveAutomaticProviderApiFormat(
      'commandCode',
      config.baseUrl,
      profileModel,
    );
    expect(apiFormat).toBe('chat');

    requestUrlMock.mockResolvedValueOnce(chatSSE('pong'));
    const result = await testProviderGenerationForStrategy(
      'commandCode',
      { ...config, apiFormat, models: [profileModel.id] },
      profileModel.id,
    );
    expect(result).toMatchObject({ valid: true, models: ['deepseek/deepseek-v4-flash'] });
    const request = requestAt(1);
    expect(request.url).toBe('https://api.commandcode.ai/provider/v1/chat/completions');
    expect(request.url).not.toContain('/responses');
    expect(request.headers).toMatchObject({ authorization: 'Bearer stored-key' });
    expect(parsedBody(request)).toMatchObject({
      model: 'deepseek/deepseek-v4-flash',
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 16,
    });
  });

  it('Responses 스트림은 출력 후 incomplete면 연결 검증을 통과한다', async () => {
    const config = {
      ...baseConfig,
      id: 'command-code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
      apiFormat: 'responses' as const,
    };
    requestUrlMock.mockResolvedValueOnce(
      response(
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'pong' })}\n\n` +
          `data: ${JSON.stringify({
            type: 'response.incomplete',
            response: { incomplete_details: { reason: 'max_output_tokens' } },
          })}\n\n`,
      ),
    );
    expect(
      await testProviderGenerationForStrategy('commandCode', config, 'gpt-6-sol'),
    ).toMatchObject({ valid: true, models: ['gpt-6-sol'] });
  });

  it('Responses 스트림의 incomplete·failed 제공자 오류를 invalid-response로 표시한다', async () => {
    const config = {
      ...baseConfig,
      id: 'command-code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
      apiFormat: 'responses' as const,
    };
    requestUrlMock.mockResolvedValueOnce(
      response(
        `data: ${JSON.stringify({
          type: 'response.incomplete',
          response: { incomplete_details: { reason: 'max_output_tokens' } },
        })}\n\n`,
      ),
    );
    expect(
      await testProviderGenerationForStrategy('commandCode', config, 'gpt-6-sol'),
    ).toMatchObject({
      valid: false,
      failureKind: 'invalid-response',
      error: 'max_output_tokens',
    });

    requestUrlMock.mockResolvedValueOnce(
      response(
        `data: ${JSON.stringify({
          type: 'response.failed',
          response: { error: { message: 'provider quota exhausted' } },
        })}\n\n`,
      ),
    );
    expect(
      await testProviderGenerationForStrategy('commandCode', config, 'gpt-6-sol'),
    ).toMatchObject({
      valid: false,
      failureKind: 'invalid-response',
      error: 'provider quota exhausted',
    });
  });

  it('Responses 스트림은 [DONE] 종료에서도 출력이 있으면 검증을 통과한다', async () => {
    const config = {
      ...baseConfig,
      id: 'command-code',
      baseUrl: 'https://api.commandcode.ai/provider/v1',
      apiFormat: 'responses' as const,
    };
    requestUrlMock.mockResolvedValueOnce(
      response(
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'pong' })}\n\n` +
          'data: [DONE]\n\n',
      ),
    );
    expect(
      await testProviderGenerationForStrategy('commandCode', config, 'gpt-6-sol'),
    ).toMatchObject({ valid: true, models: ['gpt-6-sol'] });
    requestUrlMock.mockResolvedValueOnce(response('data: [DONE]\n\n'));
    expect(
      await testProviderGenerationForStrategy('commandCode', config, 'gpt-6-sol'),
    ).toMatchObject({ valid: false, failureKind: 'invalid-response' });
  });

  it('Command Code GPT 모델의 Chat Completions는 max_completion_tokens를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce(chatSSE('chat'));
    await testProviderGenerationForStrategy(
      'commandCode',
      {
        ...baseConfig,
        id: 'command-code',
        baseUrl: 'https://api.commandcode.ai/provider/v1',
        apiFormat: 'chat',
      },
      'gpt-6-sol',
    );
    expect(parsedBody(requestAt(0))).toMatchObject({
      model: 'gpt-6-sol',
      max_completion_tokens: 16,
    });
  });

  it('Custom endpoint는 선택한 Responses·Messages·Gemini 경로를 검증한다', async () => {
    const config = {
      ...baseConfig,
      baseUrl: 'https://api.commandcode.ai/provider/v1/messages',
      apiFormat: 'responses' as const,
    };
    requestUrlMock.mockResolvedValueOnce(responsesSSE('responses'));
    await testProviderGenerationForStrategy('openAICompatible', config, 'gpt-synthetic');
    expect(requestAt(0)).toMatchObject({
      url: 'https://api.commandcode.ai/provider/v1/responses',
      headers: { authorization: 'Bearer stored-key' },
    });

    requestUrlMock.mockResolvedValueOnce(messagesSSE('messages'));
    await testProviderGenerationForStrategy(
      'openAICompatible',
      { ...config, apiFormat: 'messages' },
      'claude-synthetic',
    );
    const messageRequest = requestAt(1);
    expect(messageRequest.url).toBe('https://api.commandcode.ai/provider/v1/messages');
    expect(messageRequest.headers).toMatchObject({
      authorization: 'Bearer stored-key',
      'x-api-key': 'stored-key',
    });

    requestUrlMock.mockResolvedValueOnce(geminiSSE('gemini'));
    await testProviderGenerationForStrategy(
      'openAICompatible',
      { ...config, apiFormat: 'gemini', baseUrl: 'https://gemini.example/v1beta' },
      'gemini-synthetic',
    );
    expect(requestAt(2)).toMatchObject({
      url: 'https://gemini.example/v1beta/models/gemini-synthetic:streamGenerateContent?alt=sse',
    });
  });

  it('Gemini API 키 모델 목록과 GenerateContent 테스트를 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: {
        models: [
          {
            name: 'models/gemini-test',
            displayName: 'Gemini Test',
            inputTokenLimit: 1000,
            outputTokenLimit: 100,
          },
        ],
      },
    });
    const config = { ...baseConfig, geminiAuthMode: 'apiKey' as const };
    const models = await fetchProviderModelsForStrategy('gemini', config);
    expect(models).toMatchObject({
      valid: true,
      models: ['gemini-test'],
      modelDetails: [{ id: 'gemini-test', contextLength: 1000, maxOutputTokens: 100 }],
    });
    const modelsRequest = requestUrlMock.mock.calls[0]?.[0] as
      { url?: string; headers?: Record<string, string> } | undefined;
    expect(modelsRequest?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(modelsRequest?.headers).toMatchObject({ 'x-goog-api-key': 'stored-key' });

    requestUrlMock.mockResolvedValueOnce(geminiSSE('pong'));
    expect(await testProviderGenerationForStrategy('gemini', config, 'gemini-test')).toMatchObject({
      valid: true,
      models: ['gemini-test'],
    });
    expect(requestAt(1)).toMatchObject({
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse',
      headers: { 'x-goog-api-key': 'stored-key' },
    });
  });

  it('OpenAI·Claude·Gemini 검증도 편집한 base URL을 사용한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { data: [{ id: 'model' }] },
    });
    await fetchProviderModels('openai', {
      ...baseConfig,
      baseUrl: 'https://openai-proxy.example',
    });
    expect(requestUrlMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://openai-proxy.example/v1/models',
    });

    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { id: 'claude-test', max_input_tokens: 1000 },
    });
    await fetchAnthropicModelInfo(
      { ...baseConfig, baseUrl: 'https://claude-proxy.example' },
      'claude-test',
    );
    expect(requestUrlMock.mock.calls[1]?.[0]).toMatchObject({
      url: 'https://claude-proxy.example/v1/models/claude-test',
    });

    requestUrlMock.mockResolvedValueOnce(geminiSSE('pong'));
    await testProviderGenerationForStrategy(
      'gemini',
      { ...baseConfig, baseUrl: 'https://gemini.example/v1beta' },
      'gemini-test',
    );
    expect(requestAt(2)).toMatchObject({
      url: 'https://gemini.example/v1beta/models/gemini-test:streamGenerateContent?alt=sse',
    });
  });

  it('Gemini OAuth 모델 목록은 Bearer 인증을 사용한다', async () => {
    connectTestGemini('gemini-profile');
    requestUrlMock.mockResolvedValueOnce({
      status: 200,
      json: { models: [{ name: 'models/gemini-test', inputTokenLimit: 1000 }] },
    });
    const result = await fetchProviderModelsForStrategy('gemini', {
      ...baseConfig,
      id: 'gemini-profile',
      geminiAuthMode: 'oauth',
    });
    expect(result).toMatchObject({ valid: true, models: ['gemini-test'] });
    const oauthModelsRequest = requestUrlMock.mock.calls[0]?.[0] as
      { headers?: Record<string, string> } | undefined;
    expect(oauthModelsRequest?.headers).toMatchObject({
      Authorization: 'Bearer gemini-access',
    });
  });

  it('생성 테스트는 HTTP·네트워크·빈 응답·잘린 스트림 실패를 구분한다', async () => {
    requestUrlMock.mockResolvedValueOnce({
      status: 429,
      text: 'slow down',
      json: {},
      headers: {},
    });
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'rate-limit',
      error: '요청 한도를 초과했습니다 (429). 잠시 후 다시 시도하세요.',
    });
    expect(isTransientProviderValidationFailure('rate-limit')).toBe(true);

    requestUrlMock.mockResolvedValueOnce({
      status: 500,
      text: 'server error',
      json: {},
      headers: {},
    });
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'server',
    });

    requestUrlMock.mockResolvedValueOnce({
      status: 401,
      text: 'unauthorized',
      json: {},
      headers: {},
    });
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'auth',
    });

    requestUrlMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'network',
      error: '연결 실패: 서버에 접근할 수 없습니다',
    });

    requestUrlMock.mockResolvedValueOnce(response('data: [DONE]\n\n'));
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'invalid-response',
      error: '생성 테스트 응답에 텍스트나 추론이 없습니다. 모델과 형식을 확인하세요.',
    });

    requestUrlMock.mockResolvedValueOnce(
      response('data: {"choices":[{"delta":{"content":"pong"}}]}\n\n'),
    );
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'invalid-response',
    });

    requestUrlMock.mockResolvedValueOnce(response('data: {broken}\n\n'));
    expect(await testProviderGeneration('openai', baseConfig, 'gpt-test')).toMatchObject({
      valid: false,
      failureKind: 'invalid-response',
    });

    expect(
      await testProviderGeneration(
        'customOpenAI',
        { ...baseConfig, id: 'missing', name: 'Missing', baseUrl: '' },
        'model',
      ),
    ).toMatchObject({ valid: false, failureKind: 'configuration' });
  });

  it('모델 목록 조회 실패도 한도·서버·네트워크 유형을 보존한다', async () => {
    requestUrlMock.mockResolvedValueOnce({ status: 429, text: 'slow down', json: {} });
    expect(await fetchProviderModels('openai', baseConfig)).toMatchObject({
      valid: false,
      failureKind: 'rate-limit',
    });
    requestUrlMock.mockResolvedValueOnce({ status: 503, text: 'down', json: {} });
    expect(await fetchProviderModels('openai', baseConfig)).toMatchObject({
      valid: false,
      failureKind: 'server',
    });
    requestUrlMock.mockRejectedValueOnce(new Error('fetch failed'));
    expect(await fetchProviderModels('openai', baseConfig)).toMatchObject({
      valid: false,
      failureKind: 'network',
    });
  });
});
