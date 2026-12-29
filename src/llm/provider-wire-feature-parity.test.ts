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
  requestUrl: vi.fn(),
}));
vi.mock('../utils/desktop-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/desktop-stream')>();
  const { providerStreamFixture } = await import('../test/provider-stream-fixture');
  return { ...actual, desktopFetch: providerStreamFixture };
});

import { requestUrl } from 'obsidian';
import { connectTestChatGPT, completedChatGPTResponse } from '../test/chatgpt';
import {
  ALL_PROVIDER_STRATEGIES,
  PROVIDER_WIRE_CASES,
  PROVIDER_WIRE_FORMATS,
  type ProviderWireCase,
  type ProviderWireFormat,
} from '../test/provider-strategy-coverage';
import {
  requestCall,
  respondText,
  streamContentBody,
  streamReasoningUsageBody,
} from '../test/provider-product-fixtures';
import { parseCompatibilityToolTurn } from '../chat/tool-protocol';
import { appendAssistantToolRound } from '../chat/tool-execution';
import type { ToolCallRecord } from '../chat/types';
import type { ProviderApiFormat, ProviderStrategyKey } from '../settings';
import {
  createProviderForStrategy,
  type StreamChunk,
  type TokenUsage,
  type ToolDefinition,
} from './providers';

const requestUrlMock = vi.mocked(requestUrl);

const TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'read_plan',
    description: 'Read the current release plan.',
    parameters: { type: 'object', properties: { project: { type: 'string' } } },
  },
};

const MULTI_FORMAT_STRATEGIES = new Set<ProviderStrategyKey>([
  'openAICompatible',
  'opencode',
  'commandCode',
]);

function providerFor(testCase: ProviderWireCase) {
  return createProviderForStrategy(
    testCase.strategy,
    {
      id: 'profile',
      name: 'Synthetic',
      apiKey: testCase.apiKey,
      enabled: true,
      models: [testCase.model],
      ...(testCase.baseUrl ? { baseUrl: testCase.baseUrl } : {}),
      ...(MULTI_FORMAT_STRATEGIES.has(testCase.strategy)
        ? { apiFormat: testCase.format as ProviderApiFormat }
        : {}),
      capabilityOverrides: { toolCalling: true, reasoning: true },
    },
    testCase.model,
    'profile',
  );
}

function respond(text: string): void {
  requestUrlMock.mockResolvedValueOnce({
    status: 200,
    text,
    json: {},
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
  });
}

function reasoningBody(format: ProviderWireFormat): string {
  switch (format) {
    case 'ollama':
      return `${JSON.stringify({ message: { content: '답', thinking: '생각' }, done: false })}\n${JSON.stringify({ done: true })}\n`;
    case 'messages':
      return (
        [
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '생각' } })}`,
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '답' } })}`,
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n'
      );
    case 'gemini':
      return `data: ${JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: '생각', thought: true }, { text: '답' }] },
            finishReason: 'STOP',
          },
        ],
      })}\n\n`;
    case 'responses':
      return (
        `data: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: '생각' })}\n\n` +
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '답' })}\n\n` +
        completedChatGPTResponse([
          {
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: '생각' }],
          },
          { type: 'message', content: [{ type: 'output_text', text: '답' }] },
        ])
      );
    default:
      return (
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '생각' } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: '답' } }] })}\n\n` +
        'data: [DONE]\n\n'
      );
  }
}

function usageFixture(format: ProviderWireFormat): { text: string; expected: TokenUsage[] } {
  switch (format) {
    case 'ollama':
      return {
        text:
          `${JSON.stringify({ message: { content: '답' }, done: false })}\n` +
          `${JSON.stringify({ done: true, prompt_eval_count: 20, eval_count: 8 })}\n`,
        expected: [{ inputTokens: 20, outputTokens: 8 }],
      };
    case 'messages':
      return {
        text:
          [
            `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 4, output_tokens: 0 } } })}`,
            `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '답' } })}`,
            `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 8 } })}`,
            'data: {"type":"message_stop"}',
          ].join('\n\n') + '\n\n',
        expected: [{ inputTokens: 14, outputTokens: 0, cacheReadTokens: 4 }, { outputTokens: 8 }],
      };
    case 'gemini':
      return {
        text: `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: '답' }] }, finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 20,
            candidatesTokenCount: 8,
            totalTokenCount: 28,
          },
        })}\n\n`,
        expected: [{ inputTokens: 20, outputTokens: 8, totalTokens: 28 }],
      };
    case 'responses':
      return {
        text:
          `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '답' })}\n\n` +
          `data: ${JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              model: 'selected-model',
              output: [{ type: 'message', content: [{ type: 'output_text', text: '답' }] }],
              usage: {
                input_tokens: 20,
                output_tokens: 8,
                total_tokens: 28,
                input_tokens_details: { cached_tokens: 4 },
                output_tokens_details: { reasoning_tokens: 3 },
              },
            },
          })}\n\n`,
        expected: [
          {
            inputTokens: 20,
            outputTokens: 8,
            totalTokens: 28,
            cacheReadTokens: 4,
            reasoningTokens: 3,
          },
        ],
      };
    default:
      return {
        text:
          `data: ${JSON.stringify({ choices: [{ delta: { content: '답' } }] })}\n\n` +
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
          })}\n\n` +
          'data: [DONE]\n\n',
        expected: [{ inputTokens: 20, outputTokens: 8, totalTokens: 28 }],
      };
  }
}

function toolBody(format: ProviderWireFormat): string {
  switch (format) {
    case 'ollama':
      return `${JSON.stringify({
        message: {
          tool_calls: [{ function: { name: 'read_plan', arguments: { project: 'alpha' } } }],
        },
        done: false,
      })}\n${JSON.stringify({ done: true })}\n`;
    case 'messages':
      return (
        [
          `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call-1', name: 'read_plan' } })}`,
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"project":"alpha"}' } })}`,
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n'
      );
    case 'gemini':
      return `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: 'read_plan', args: { project: 'alpha' } } }],
            },
            finishReason: 'STOP',
          },
        ],
      })}\n\n`;
    case 'responses':
      return completedChatGPTResponse([
        {
          type: 'function_call',
          call_id: 'call-1',
          name: 'read_plan',
          arguments: '{"project":"alpha"}',
        },
      ]);
    default:
      return (
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"read_plan","arguments":"{\\"project\\":\\"alpha\\"}"}}]}}]}\n\n' +
        'data: [DONE]\n\n'
      );
  }
}

function lastRequestBody(): Record<string, unknown> {
  const request = requestUrlMock.mock.calls.at(-1)?.[0];
  if (!request || typeof request === 'string' || typeof request.body !== 'string') {
    throw new Error('요청 본문이 없습니다');
  }
  return JSON.parse(request.body) as Record<string, unknown>;
}

beforeEach(() => {
  requestUrlMock.mockReset();
  connectTestChatGPT('profile');
});

describe('모든 프로바이더 capability 계약 동일성', () => {
  const representatives = new Map<ProviderStrategyKey, ProviderWireCase>();
  for (const testCase of PROVIDER_WIRE_CASES) {
    if (!representatives.has(testCase.strategy)) representatives.set(testCase.strategy, testCase);
  }

  it('케이스 목록이 모든 전략과 wire 형식을 포함한다', () => {
    expect(new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.format))).toEqual(
      new Set(PROVIDER_WIRE_FORMATS),
    );
  });

  it('모든 내장 프로바이더는 기본 스트리밍·도구·추론·취소를 지원한다', () => {
    for (const testCase of representatives.values()) {
      const config = {
        id: 'profile',
        name: 'Synthetic',
        apiKey: testCase.apiKey,
        enabled: true,
        models: [testCase.model],
        ...(testCase.baseUrl ? { baseUrl: testCase.baseUrl } : {}),
      };
      const provider = createProviderForStrategy(
        testCase.strategy,
        config,
        testCase.model,
        'profile',
      );
      expect(provider.capability).toMatchObject({
        streaming: true,
        transport: 'desktop-stream',
        abort: 'native',
        fileReference: true,
      });
      if (testCase.strategy === 'openAICompatible') {
        expect(provider.capability).toMatchObject({ toolCalling: false, reasoning: false });
      } else {
        expect(provider.capability).toMatchObject({ toolCalling: true, reasoning: true });
      }
    }
  });

  it.each(ALL_PROVIDER_STRATEGIES.map((strategy) => [strategy] as const))(
    '%s는 capability override를 동일하게 반영한다',
    (strategy) => {
      const testCase = representatives.get(strategy);
      if (!testCase) throw new Error(`대표 케이스가 없습니다: ${strategy}`);
      const provider = createProviderForStrategy(
        strategy,
        {
          id: 'profile',
          name: 'Synthetic',
          apiKey: testCase.apiKey,
          enabled: true,
          models: [testCase.model],
          ...(testCase.baseUrl ? { baseUrl: testCase.baseUrl } : {}),
          ...(MULTI_FORMAT_STRATEGIES.has(strategy)
            ? { apiFormat: testCase.format as ProviderApiFormat }
            : {}),
          capabilityOverrides: {
            toolCalling: false,
            reasoning: false,
            abort: 'best-effort',
            maxToolRounds: 2,
            knownLimitations: ['synthetic capability override'],
          },
        },
        testCase.model,
        'profile',
      );
      expect(provider.capability).toMatchObject({
        streaming: true,
        transport: 'desktop-stream',
        toolCalling: false,
        reasoning: false,
        abort: 'best-effort',
        fileReference: true,
        maxToolRounds: 2,
      });
      expect(provider.capability.knownLimitations).toContain('synthetic capability override');
    },
  );
});

describe('커스텀 엔드포인트 기본 capability 기능 보장', () => {
  it('보수적 native capability에서도 호환 도구 호출·결과 재주입·추론·사용량을 사용할 수 있다', async () => {
    const testCase = PROVIDER_WIRE_CASES.find(
      (item) => item.strategy === 'openAICompatible' && item.format === 'chat',
    );
    if (!testCase) throw new Error('커스텀 chat 케이스가 없습니다');
    const provider = createProviderForStrategy(
      testCase.strategy,
      {
        id: 'profile',
        name: 'Custom',
        apiKey: testCase.apiKey,
        baseUrl: testCase.baseUrl,
        enabled: true,
        models: [testCase.model],
        useRequestUrl: true,
      },
      testCase.model,
      'profile',
    );
    expect(provider.capability).toMatchObject({ toolCalling: false, reasoning: false });
    respondText(
      requestUrlMock,
      streamContentBody(
        'chat',
        '<tool_call>{"name":"read_plan","arguments":{"project":"alpha"}}</tool_call>',
      ),
    );
    const compatibilityChunks: StreamChunk[] = [];
    await provider.streamChat(
      [{ role: 'user', content: 'Read alpha.' }],
      (chunk) => compatibilityChunks.push(chunk),
    );
    const parsed = parseCompatibilityToolTurn(
      compatibilityChunks.map((chunk) => chunk.content).join(''),
      '',
      (_, index) => `compat-${index}`,
    );
    expect(parsed.toolCalls[0]).toMatchObject({
      name: 'read_plan',
      arguments: '{"project":"alpha"}',
    });

    const call: ToolCallRecord = {
      id: 'call-1',
      name: 'read_plan',
      arguments: '{"project":"alpha"}',
      status: 'success',
      normalizedResult: 'Release: 2031-04-17',
      serverName: 'plans',
      actualToolName: 'read_plan',
    };
    const followup = appendAssistantToolRound(
      [{ role: 'user', content: 'When is the release?' }],
      '',
      [call],
    );
    respondText(requestUrlMock, streamReasoningUsageBody('chat', { content: '답변', reasoning: '생각' }));
    const chunks: StreamChunk[] = [];
    const onUsage = vi.fn();
    await provider.streamChat(
      followup,
      (chunk) => chunks.push(chunk),
      0.2,
      undefined,
      { onUsage },
    );
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('답변');
    expect(chunks.map((chunk) => chunk.reasoning ?? '').join('')).toBe('생각');
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({ inputTokens: 20, outputTokens: 8 }),
    );
    expect(requestCall(requestUrlMock).body).toContain('Release: 2031-04-17');
  });
});

describe.each(PROVIDER_WIRE_CASES.map((testCase) => [testCase.name, testCase] as const))(
  'provider wire 기능 패리티: %s',
  (_name, testCase) => {
    it('추론 델타를 본문과 분리해 같은 공통 청크 형식으로 전달한다', async () => {
      respond(reasoningBody(testCase.format));
      const chunks: StreamChunk[] = [];
      await providerFor(testCase).streamChat(
        [{ role: 'user', content: '질문' }],
        (chunk) => chunks.push(chunk),
        0.2,
      );

      expect(chunks.map((chunk) => chunk.content).join('')).toBe('답');
      expect(chunks.map((chunk) => chunk.reasoning ?? '').join('')).toBe('생각');
      expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
    });

    it('토큰 사용량을 공통 형식으로 보고하고 스트림 청크에도 보존한다', async () => {
      const fixture = usageFixture(testCase.format);
      respond(fixture.text);
      const onUsage = vi.fn<(usage: TokenUsage) => void>();
      const chunks: StreamChunk[] = [];
      await providerFor(testCase).streamChat(
        [{ role: 'user', content: '질문' }],
        (chunk) => chunks.push(chunk),
        0.2,
        undefined,
        { onUsage },
      );

      expect(onUsage.mock.calls.map(([usage]) => usage)).toEqual(fixture.expected);
      expect(chunks.map((chunk) => chunk.content).join('')).toBe('답');
      expect(chunks.some((chunk) => chunk.usage !== undefined)).toBe(true);
      expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
    });

    it('도구 호출 이름·인자를 손실 없이 전달하고 요청 본문에 도구 정의를 싣는다', async () => {
      respond(toolBody(testCase.format));
      const chunks: StreamChunk[] = [];
      await providerFor(testCase).streamChat(
        [{ role: 'user', content: '질문' }],
        (chunk) => chunks.push(chunk),
        0.2,
        [TOOL],
      );

      const deltas = chunks.flatMap((chunk) => chunk.toolCalls ?? []);
      expect(deltas.find((delta) => delta.function?.name)?.function?.name).toBe('read_plan');
      expect(deltas.map((delta) => delta.function?.arguments ?? '').join('')).toBe(
        '{"project":"alpha"}',
      );
      expect(JSON.stringify(lastRequestBody())).toContain('read_plan');
    });
  },
);
