import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectTestChatGPT, completedChatGPTResponse } from '../test/chatgpt';
import {
  ALL_PROVIDER_STRATEGIES,
  PROVIDER_WIRE_CASES,
  PROVIDER_WIRE_FORMATS,
  type ProviderWireFormat as WireFormat,
} from '../test/provider-strategy-coverage';
import type { ProviderApiFormat, ProviderStrategyKey } from '../settings';
import { resolveAutomaticProviderApiFormat } from './provider-api-format';
import { createProviderForStrategy, ResponsesStreamError, type StreamChunk } from './providers';

const route = vi.hoisted(() => ({ url: '' }));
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
  // API 원점만 로컬 fixture로 바꾸고 실제 provider와 Node 소켓 경로를 모두 실행한다.
  return {
    ...actual,
    desktopFetch: (input: string | URL, init?: RequestInit) =>
      actual.desktopFetch(new URL(new URL(input).pathname, route.url), init),
  };
});

const servers: Server[] = [];
const requestedPaths: string[] = [];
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
});

interface StreamCase {
  name: string;
  strategy: ProviderStrategyKey;
  format: WireFormat;
  apiFormat?: ProviderApiFormat;
}

const MULTI_FORMAT_STRATEGIES = new Set<ProviderStrategyKey>([
  'openAICompatible',
  'opencode',
  'commandCode',
]);

const cases: StreamCase[] = PROVIDER_WIRE_CASES.map((testCase) => ({
  name: testCase.name,
  strategy: testCase.strategy,
  format: testCase.format,
  ...(MULTI_FORMAT_STRATEGIES.has(testCase.strategy) && testCase.format !== 'ollama'
    ? { apiFormat: testCase.format }
    : {}),
}));

async function serve(handler: (response: ServerResponse) => void): Promise<void> {
  requestedPaths.length = 0;
  const server = createServer((request, response) => {
    request.resume();
    requestedPaths.push(request.url ?? '/');
    handler(response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  route.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function modelFor(testCase: StreamCase): string {
  if (testCase.format === 'gemini') return 'gemini-synthetic';
  if (testCase.format === 'messages') return 'claude-synthetic';
  return 'synthetic-model';
}

function baseUrlFor(strategy: ProviderStrategyKey): string | undefined {
  if (strategy === 'openAIChatGPT' || strategy === 'gemini') return undefined;
  if (strategy === 'ollama') return 'http://localhost:11434';
  if (strategy === 'opencode' || strategy === 'commandCode' || strategy === 'ollamaCloud') {
    return undefined;
  }
  return 'http://localhost/v1';
}

function provider(testCase: StreamCase) {
  connectTestChatGPT();
  return createProviderForStrategy(
    testCase.strategy,
    {
      id: 'profile',
      name: 'synthetic',
      apiKey: 'synthetic',
      enabled: true,
      models: [modelFor(testCase)],
      baseUrl: baseUrlFor(testCase.strategy),
      ...(testCase.apiFormat ? { apiFormat: testCase.apiFormat } : {}),
      capabilityOverrides: { toolCalling: true },
    },
    modelFor(testCase),
  );
}

function frames(format: WireFormat): [string, string] {
  if (format === 'ollama')
    return ['{"message":{"content":"한글 😀"},"done":false}\n', '{"done":true}\n'];
  if (format === 'messages')
    return [
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"한글 😀"}}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ];
  if (format === 'gemini')
    return [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '한글 😀' }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] })}\n\n`,
    ];
  if (format === 'responses')
    return [
      'data: {"type":"response.output_text.delta","delta":"한글 😀"}\n\n',
      completedChatGPTResponse([
        { type: 'message', content: [{ type: 'output_text', text: '한글 😀' }] },
      ]),
    ];
  return ['data: {"choices":[{"delta":{"content":"한글 😀"}}]}\n\n', 'data: [DONE]\n\n'];
}

function errorBody(format: WireFormat): string {
  if (format === 'ollama') return '{"error":"synthetic failure"}\n';
  const event =
    format === 'responses'
      ? {
          type: 'response.failed',
          response: { error: { message: 'synthetic failure', code: 'synthetic' } },
        }
      : format === 'messages'
        ? { type: 'error', error: { message: 'synthetic failure' } }
        : format === 'gemini'
          ? { error: { message: 'synthetic failure' } }
          : { error: { message: 'synthetic failure', code: 502 } };
  return `data: ${JSON.stringify(event)}\n\n`;
}

function streamCaseFor(strategy: ProviderStrategyKey, format: WireFormat): StreamCase {
  const found = cases.find(
    (testCase) => testCase.strategy === strategy && testCase.format === format,
  );
  if (!found) throw new Error(`스트림 케이스가 없습니다: ${strategy}·${format}`);
  return found;
}

const chatGPT = streamCaseFor('openAIChatGPT', 'responses');

describe('모든 채팅 provider의 실제 스트림 경로', () => {
  it('스트림 케이스 목록이 모든 전략과 wire 형식을 포함한다', () => {
    expect(new Set(cases.map((testCase) => testCase.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(new Set(cases.map((testCase) => testCase.format))).toEqual(
      new Set(PROVIDER_WIRE_FORMATS),
    );
  });

  it('ChatGPT는 출력 전 EOF만 한 번 재시도하고 반복 실패는 그대로 반환한다', async () => {
    let requests = 0;
    await serve((response) => {
      requests++;
      response.end(
        requests === 1
          ? ''
          : completedChatGPTResponse([
              { type: 'message', content: [{ type: 'output_text', text: 'recovered' }] },
            ]),
      );
    });
    const chunks: StreamChunk[] = [];
    await provider(chatGPT).streamChat([], (chunk) => chunks.push(chunk));
    expect(requests).toBe(2);
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('recovered');
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
    requests = 0;
    await serve((response) => {
      requests++;
      response.end();
    });
    await expect(provider(chatGPT).streamChat([], () => {})).rejects.toThrow('before completion');
    expect(requests).toBe(2);
  });

  it('ChatGPT의 대체 완료 이벤트도 도구 호출과 본문을 한 번만 전달한다', async () => {
    const completed = completedChatGPTResponse([
      { type: 'message', content: [{ type: 'output_text', text: '한글 😀' }] },
      { type: 'function_call', call_id: 'call-1', name: 'search', arguments: '{}' },
    ]).replace('response.completed', 'response.done');
    await serve((response) => response.end(frames('responses')[0] + completed));
    const chunks: StreamChunk[] = [];
    await provider(chatGPT).streamChat([], (chunk) => chunks.push(chunk));
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('한글 😀');
    expect(chunks.flatMap((chunk) => chunk.toolCalls ?? [])).toHaveLength(1);
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '%s 잘못된 프레임과 응답 안의 오류를 성공으로 바꾸지 않는다',
    async (_name, testCase) => {
      const ndjson = testCase.format === 'ollama';
      const chunks: StreamChunk[] = [];
      await serve((response) => response.end(ndjson ? '{broken}\n' : 'data: {broken}\n\n'));
      await expect(
        provider(testCase).streamChat([], (chunk) => chunks.push(chunk)),
      ).rejects.toBeDefined();
      expect(chunks.some((chunk) => chunk.done)).toBe(false);
      await serve((response) => response.end(errorBody(testCase.format)));
      await expect(
        provider(testCase).streamChat([], (chunk) => chunks.push(chunk)),
      ).rejects.toBeDefined();
      expect(chunks.some((chunk) => chunk.done)).toBe(false);
    },
  );

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '%s 응답 종료 전 표시·완료 1회·텍스트 중복 없음',
    async (_name, testCase) => {
      let finish = (): void => {};
      const [first, last] = frames(testCase.format);
      await serve((response) => {
        response.write(first);
        finish = () => response.end(last);
      });
      const selected = provider(testCase);
      let arrived = (): void => {};
      const firstChunk = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const chunks: StreamChunk[] = [];
      const pending = selected.streamChat(
        [{ role: 'user', content: 'synthetic query' }],
        (chunk) => {
          chunks.push(chunk);
          if (chunk.content) arrived();
        },
      );
      await firstChunk;
      expect(chunks.map((chunk) => chunk.content).join('')).toBe('한글 😀');
      expect(chunks.some((chunk) => chunk.done)).toBe(false);
      finish();
      await pending;
      expect(chunks.map((chunk) => chunk.content).join('')).toBe('한글 😀');
      expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
      expect(selected.capability).toMatchObject({
        streaming: true,
        transport: 'desktop-stream',
        abort: 'native',
      });
    },
  );

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '%s 부분 응답 이후 취소·끊김을 완료로 바꾸지 않는다',
    async (_name, testCase) => {
      const [first] = frames(testCase.format);
      await serve((response) => response.write(first));
      const controller = new AbortController();
      const chunks: StreamChunk[] = [];
      await expect(
        provider(testCase).streamChat(
          [],
          (chunk) => {
            chunks.push(chunk);
            controller.abort();
          },
          undefined,
          undefined,
          { signal: controller.signal },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(chunks.some((chunk) => chunk.done)).toBe(false);
      await serve((response) => response.end(first));
      await expect(provider(testCase).streamChat([], () => {})).rejects.toThrow(
        'before completion',
      );
    },
  );

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '%s HTTP 오류와 Retry-After를 보존한다',
    async (_name, testCase) => {
      await serve((response) => {
        response.writeHead(429, { 'Retry-After': '3' });
        response.end('synthetic overload');
      });
      await expect(provider(testCase).streamChat([], () => {})).rejects.toMatchObject({
        status: 429,
        retryAfterMs: 3000,
      });
    },
  );

  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    '%s 스트림 안의 오류 메시지를 제공자 메시지 그대로 전달한다',
    async (_name, testCase) => {
    await serve((response) => response.end(errorBody(testCase.format)));
    await expect(provider(testCase).streamChat([], () => {})).rejects.toThrow('synthetic failure');
  });

  it('Command Code Responses는 [DONE] 종료에서도 스트리밍된 출력을 한 번만 완료한다', async () => {
    const responses = streamCaseFor('commandCode', 'responses');
    await serve((response) => response.end(`${frames('responses')[0]}data: [DONE]\n\n`));
    const chunks: StreamChunk[] = [];
    await provider(responses).streamChat([{ role: 'user', content: 'synthetic query' }], (chunk) =>
      chunks.push(chunk),
    );
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('한글 😀');
    expect(chunks.filter((chunk) => chunk.content).length).toBe(1);
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);

    await serve((response) =>
      response.end(
        'data: {"type":"response.reasoning_summary_text.delta","delta":"thought"}\n\n' +
          'data: [DONE]\n\n',
      ),
    );
    const reasoningChunks: StreamChunk[] = [];
    await provider(responses).streamChat([], (chunk) => reasoningChunks.push(chunk));
    expect(reasoningChunks.map((chunk) => chunk.reasoning ?? '').join('')).toBe('thought');
    expect(reasoningChunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it('Command Code Responses는 response.failed와 error 이벤트의 제공자 메시지를 보존한다', async () => {
    const responses = streamCaseFor('commandCode', 'responses');
    await serve((response) =>
      response.end(
        'data: {"type":"response.failed","response":{"error":{"message":"provider quota exhausted","code":"quota"}}}\n\n',
      ),
    );
    const failed: unknown = await provider(responses)
      .streamChat([], () => {})
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ResponsesStreamError);
    expect(failed).toMatchObject({ kind: 'failed', message: 'provider quota exhausted' });

    await serve((response) =>
      response.end('data: {"type":"error","message":"in-band failure"}\n\n'),
    );
    const inBand: unknown = await provider(responses)
      .streamChat([], () => {})
      .catch((error: unknown) => error);
    expect(inBand).toBeInstanceOf(ResponsesStreamError);
    expect(inBand).toMatchObject({ kind: 'failed', message: 'in-band failure' });
  });

  it('Command Code Responses는 출력 뒤 response.incomplete를 incomplete 오류로 보존한다', async () => {
    const responses = streamCaseFor('commandCode', 'responses');
    await serve((response) =>
      response.end(
        'data: {"type":"response.output_text.delta","delta":"partial"}\n\n' +
          'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
      ),
    );
    const chunks: StreamChunk[] = [];
    const error: unknown = await provider(responses)
      .streamChat([], (chunk) => chunks.push(chunk))
      .catch((caught: unknown) => caught);
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('partial');
    expect(error).toBeInstanceOf(ResponsesStreamError);
    expect(error).toMatchObject({ kind: 'incomplete', message: 'max_output_tokens' });
  });

  it('Command Code DeepSeek 지원 형식 메타데이터는 Chat Completions 경로를 선택한다', async () => {
    await serve((response) => response.end(frames('chat').join('')));
    const apiFormat = resolveAutomaticProviderApiFormat(
      'commandCode',
      'https://api.commandcode.ai/provider/v1',
      {
        id: 'deepseek/deepseek-v4-flash',
        supportedApiFormats: ['responses', 'chat', 'messages'],
      },
    );
    expect(apiFormat).toBe('chat');
    const chunks: StreamChunk[] = [];
    await createProviderForStrategy(
      'commandCode',
      {
        id: 'profile',
        name: 'synthetic',
        apiKey: 'synthetic',
        enabled: true,
        models: ['deepseek/deepseek-v4-flash'],
        apiFormat,
        capabilityOverrides: { toolCalling: true },
      },
      'deepseek/deepseek-v4-flash',
    ).streamChat([{ role: 'user', content: 'synthetic query' }], (chunk) => chunks.push(chunk));
    expect(requestedPaths).toEqual(['/provider/v1/chat/completions']);
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('한글 😀');
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });
});
