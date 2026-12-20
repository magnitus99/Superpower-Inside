import { createProviderForStrategy, type LLMProvider, type TokenUsage } from '../llm/providers';
import type { ProviderCapabilityOverrides } from '../llm/provider-capabilities';
import type { ProviderConfig, ProviderStrategyKey } from '../settings';
import type { ProviderWireCase, ProviderWireFormat } from './provider-strategy-coverage';

export const MULTI_FORMAT_STRATEGIES = new Set<ProviderStrategyKey>([
  'openAICompatible',
  'opencode',
  'commandCode',
]);

export interface FeatureProviderOptions {
  capabilityOverrides?: ProviderCapabilityOverrides;
  sessionId?: string;
  config?: Partial<ProviderConfig> & { id?: string; name?: string };
}

export function providerForFeature(
  testCase: ProviderWireCase,
  options: FeatureProviderOptions = {},
): LLMProvider {
  const baseUrl = testCase.baseUrl ?? options.config?.baseUrl;
  return createProviderForStrategy(
    testCase.strategy,
    {
      id: 'profile',
      name: 'Synthetic',
      apiKey: testCase.apiKey,
      enabled: true,
      models: [testCase.model],
      ...(baseUrl ? { baseUrl } : {}),
      ...(MULTI_FORMAT_STRATEGIES.has(testCase.strategy) && testCase.format !== 'ollama'
        ? { apiFormat: testCase.format }
        : {}),
      capabilityOverrides: {
        toolCalling: true,
        reasoning: true,
        ...options.capabilityOverrides,
      },
      ...options.config,
      ...(baseUrl ? { baseUrl } : {}),
    },
    testCase.model,
    'profile',
    options.sessionId,
  );
}

export interface MockUrlResponse {
  status: number;
  text: string;
  json: unknown;
  headers: Record<string, string>;
  arrayBuffer: ArrayBuffer;
}

export interface RequestCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  throw?: boolean;
}

export function requestCall(
  mock: { mock: { calls: unknown[][] } },
  index = -1,
): RequestCall {
  const raw = mock.mock.calls.at(index)?.[0];
  if (!raw || typeof raw === 'string') throw new Error('No request call found');
  return raw as RequestCall;
}

export function headerValue(request: RequestCall, name: string): string | undefined {
  const target = name.toLowerCase();
  return Object.entries(request.headers ?? {}).find(
    ([key]) => key.toLowerCase() === target,
  )?.[1];
}

export function toMockResponse(
  text: string,
  options: { status?: number; json?: unknown; headers?: Record<string, string> } = {},
): MockUrlResponse {
  return {
    status: options.status ?? 200,
    text,
    json: options.json ?? {},
    headers: options.headers ?? {},
    arrayBuffer: new ArrayBuffer(0),
  };
}

export function respondText(
  mock: { mockResolvedValueOnce(value: MockUrlResponse): unknown },
  text: string,
  options: { status?: number; json?: unknown; headers?: Record<string, string> } = {},
): void {
  mock.mockResolvedValueOnce(toMockResponse(text, options));
}

const CHAT_USAGE = {
  prompt_tokens: 20,
  completion_tokens: 8,
  total_tokens: 28,
  prompt_tokens_details: { cached_tokens: 4 },
  completion_tokens_details: { reasoning_tokens: 3 },
};

const RESPONSES_USAGE = {
  input_tokens: 20,
  output_tokens: 8,
  total_tokens: 28,
  input_tokens_details: { cached_tokens: 4 },
  output_tokens_details: { reasoning_tokens: 3 },
};

const CLAUDE_USAGE = {
  input_tokens: 16,
  cache_read_input_tokens: 4,
  output_tokens: 8,
};

const GEMINI_USAGE = {
  promptTokenCount: 20,
  candidatesTokenCount: 5,
  thoughtsTokenCount: 3,
  cachedContentTokenCount: 4,
  totalTokenCount: 28,
};

const OLLAMA_USAGE = {
  prompt_eval_count: 20,
  eval_count: 8,
};

/** 각 wire 형식이 실제로 보고하는 공통 사용량의 기대값입니다. */
export function expectedDefaultUsage(format: ProviderWireFormat): TokenUsage {
  switch (format) {
    case 'messages':
      return { inputTokens: 20, outputTokens: 8, cacheReadTokens: 4 };
    case 'ollama':
      return { inputTokens: 20, outputTokens: 8 };
    case 'gemini':
      return {
        inputTokens: 20,
        outputTokens: 8,
        totalTokens: 28,
        cacheReadTokens: 4,
        reasoningTokens: 3,
      };
    default:
      return {
        inputTokens: 20,
        outputTokens: 8,
        totalTokens: 28,
        cacheReadTokens: 4,
        reasoningTokens: 3,
      };
  }
}

export function completedResponsesBody(
  output: unknown[],
  usage?: Record<string, unknown>,
  model = 'selected-model',
): string {
  return `data: ${JSON.stringify({
    type: 'response.completed',
    response: { status: 'completed', model, output, ...(usage ? { usage } : {}) },
  })}\n\n`;
}

export function bufferedChatFixture(
  format: ProviderWireFormat,
  text: string,
  options: { withUsage?: boolean } = {},
): MockUrlResponse {
  const withUsage = options.withUsage !== false;
  switch (format) {
    case 'ollama': {
      const json = {
        model: 'selected-model',
        message: { content: text },
        done: true,
        ...(withUsage ? OLLAMA_USAGE : {}),
      };
      return toMockResponse(JSON.stringify(json), { json });
    }
    case 'gemini': {
      const json = {
        candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
        ...(withUsage ? { usageMetadata: GEMINI_USAGE } : {}),
      };
      return toMockResponse(JSON.stringify(json), { json });
    }
    case 'messages': {
      const json = {
        model: 'selected-model',
        content: [{ type: 'text', text }],
        ...(withUsage ? { usage: CLAUDE_USAGE } : {}),
      };
      return toMockResponse(JSON.stringify(json), { json });
    }
    case 'responses': {
      const body = completedResponsesBody(
        [{ type: 'message', content: [{ type: 'output_text', text }] }],
        withUsage ? RESPONSES_USAGE : undefined,
      );
      return toMockResponse(body);
    }
    default: {
      const json = {
        model: 'selected-model',
        choices: [{ message: { content: text } }],
        ...(withUsage ? { usage: CHAT_USAGE } : {}),
      };
      return toMockResponse(JSON.stringify(json), { json });
    }
  }
}

/** 텍스트/JSON 본문을 한 덩어리 스트림으로 전달합니다. */
export function streamContentBody(format: ProviderWireFormat, content: string): string {
  switch (format) {
    case 'ollama':
      return `${JSON.stringify({ message: { content }, done: false })}\n${JSON.stringify({ done: true })}\n`;
    case 'messages':
      return (
        [
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content } })}`,
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n'
      );
    case 'gemini':
      return `data: ${JSON.stringify({
        candidates: [{ content: { parts: [{ text: content }] }, finishReason: 'STOP' }],
      })}\n\n`;
    case 'responses':
      return completedResponsesBody([
        { type: 'message', content: [{ type: 'output_text', text: content }] },
      ]);
    default:
      return (
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n` + 'data: [DONE]\n\n'
      );
  }
}

export function streamReasoningUsageBody(
  format: ProviderWireFormat,
  options: { content?: string; reasoning?: string } = {},
): string {
  const content = options.content ?? 'Answer';
  const reasoning = options.reasoning ?? 'Thought';
  switch (format) {
    case 'ollama':
      return (
        `${JSON.stringify({ message: { content, thinking: reasoning }, done: false })}\n` +
        `${JSON.stringify({ done: true, ...OLLAMA_USAGE })}\n`
      );
    case 'messages':
      return (
        [
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: reasoning } })}`,
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content } })}`,
          `data: ${JSON.stringify({ type: 'message_delta', usage: CLAUDE_USAGE })}`,
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n'
      );
    case 'gemini':
      return `data: ${JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: reasoning, thought: true }, { text: content }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: GEMINI_USAGE,
      })}\n\n`;
    case 'responses':
      return (
        `data: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: reasoning })}\n\n` +
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: content })}\n\n` +
        completedResponsesBody(
          [
            { type: 'reasoning', summary: [{ type: 'summary_text', text: reasoning }] },
            { type: 'message', content: [{ type: 'output_text', text: content }] },
          ],
          RESPONSES_USAGE,
        )
      );
    default:
      return (
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: reasoning } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [], usage: CHAT_USAGE })}\n\n` +
        'data: [DONE]\n\n'
      );
  }
}

export function streamToolCallBody(
  format: ProviderWireFormat,
  name = 'read_plan',
  argumentsJson = '{"project":"alpha"}',
): string {
  const args = JSON.parse(argumentsJson) as Record<string, unknown>;
  switch (format) {
    case 'ollama':
      return (
        `${JSON.stringify({
          message: { tool_calls: [{ function: { name, arguments: args } }] },
          done: false,
        })}\n${JSON.stringify({ done: true })}\n`
      );
    case 'messages':
      return (
        [
          `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call-1', name } })}`,
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: argumentsJson } })}`,
          'data: {"type":"message_stop"}',
        ].join('\n\n') + '\n\n'
      );
    case 'gemini':
      return `data: ${JSON.stringify({
        candidates: [
          {
            content: { parts: [{ functionCall: { name, args } }] },
            finishReason: 'STOP',
          },
        ],
      })}\n\n`;
    case 'responses':
      return completedResponsesBody([
        {
          type: 'function_call',
          call_id: 'call-1',
          name,
          arguments: argumentsJson,
        },
      ]);
    default:
      return (
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-1',
                    type: 'function',
                    function: { name, arguments: argumentsJson },
                  },
                ],
              },
            },
          ],
        })}\n\n` + 'data: [DONE]\n\n'
      );
  }
}
