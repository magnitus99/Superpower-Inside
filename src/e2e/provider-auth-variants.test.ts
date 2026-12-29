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
import { clearQueryExpansionCache, expandVaultSearchQuery } from '../agent/query-expansion';
import { summarizeSessionTitle } from '../chat/session-title';
import { createProviderForStrategy, type TokenUsage } from '../llm/providers';
import { OPENCODE_GO_BASE_URL } from '../llm/provider-api-format';
import { connectTestGemini } from '../test/gemini';
import { COMMAND_CODE_BASE_URL } from '../test/provider-strategy-coverage';
import {
  expectedDefaultUsage,
  headerValue,
  requestCall,
  respondText,
  streamReasoningUsageBody,
} from '../test/provider-product-fixtures';
import type { RustIndexedSearchFacet } from '../core/rust-core';
import type { ChatMessageWithMeta, SessionState } from '../chat/types';

const requestMock = vi.mocked(requestUrl);

beforeEach(() => {
  requestMock.mockReset();
  clearQueryExpansionCache();
});

function titleSession() {
  const session: SessionState = {
    filePath: null,
    title: '임시 제목',
    isDirty: false,
    providerSessionId: 'variant-session',
  };
  const messages: ChatMessageWithMeta[] = [
    {
      id: 'u',
      role: 'user',
      content: '변형 제공자 질문',
      status: 'complete',
      timestamp: 0,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'a',
      role: 'assistant',
      content: '변형 제공자 답변',
      status: 'complete',
      stopReason: 'complete',
      turnStage: 'complete',
      timestamp: 0,
      createdAt: '',
      updatedAt: '',
    },
  ];
  return { session, messages };
}

const facets: RustIndexedSearchFacet[] = [
  { id: 'question', kind: 'question', query: 'alpha', queryIndex: 0, terms: ['alpha'] },
];

describe('제공자 인증·플랜 변형 기능 패리티', () => {
  it('Gemini OAuth는 Code Assist 버퍼 응답의 본문·사용량·인증 경로를 공통 계약으로 처리한다', async () => {
    connectTestGemini('profile');
    const provider = createProviderForStrategy(
      'gemini',
      {
        id: 'profile',
        name: 'Gemini OAuth',
        apiKey: '',
        geminiAuthMode: 'oauth',
        enabled: true,
        models: ['gemini-oauth-model'],
      },
      'gemini-oauth-model',
      'profile',
    );
    const usage = {
      promptTokenCount: 20,
      candidatesTokenCount: 5,
      thoughtsTokenCount: 3,
      cachedContentTokenCount: 4,
      totalTokenCount: 28,
    };
    respondText(
      requestMock,
      JSON.stringify({
        response: {
          candidates: [
            { content: { parts: [{ text: '구독 Gemini 답변' }] }, finishReason: 'STOP' },
          ],
          usageMetadata: usage,
        },
      }),
    );
    const onUsage = vi.fn<(usage: TokenUsage) => void>();

    const answer = await provider.chat(
      [{ role: 'user', content: 'Gemini OAuth 질문' }],
      0.2,
      undefined,
      { onUsage },
    );

    expect(answer).toBe('구독 Gemini 답변');
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expectedDefaultUsage('gemini'));
    const request = requestCall(requestMock);
    expect(request.url).toBe('https://cloudcode-pa.googleapis.com/v1internal:generateContent');
    expect(headerValue(request, 'authorization')).toBe('Bearer gemini-access');
    const body = JSON.parse(request.body ?? '{}') as {
      project?: string;
      model?: string;
      request?: { contents?: Array<{ parts?: Array<{ text?: string }> }> };
    };
    expect(body.project).toBe('gemini-project');
    expect(body.model).toBe('gemini-oauth-model');
    expect(JSON.stringify(body.request)).toContain('Gemini OAuth 질문');
  });

  it('Gemini OAuth 스트림에서도 질의 확장 JSON·toolChoice none·인증 envelope가 동작한다', async () => {
    connectTestGemini('profile');
    const provider = createProviderForStrategy(
      'gemini',
      {
        id: 'profile',
        name: 'Gemini OAuth',
        apiKey: '',
        geminiAuthMode: 'oauth',
        enabled: true,
        models: ['gemini-oauth-model'],
      },
      'gemini-oauth-model',
      'profile',
    );
    respondText(
      requestMock,
      `data: ${JSON.stringify({
        response: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      facets: [{ id: 'question', terms: ['oauth translation'] }],
                    }),
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      })}\n\n`,
    );

    const expansion = await expandVaultSearchQuery({
      provider,
      question: 'Gemini OAuth 확장 질문',
      facets,
    });

    expect(expansion).toEqual({ question: ['oauth translation'] });
    const request = requestCall(requestMock);
    expect(request.url).toBe(
      'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse',
    );
    expect(headerValue(request, 'authorization')).toBe('Bearer gemini-access');
    expect(request.body).toContain('Gemini OAuth 확장 질문');
    expect(request.body).not.toContain('"tools"');
  });

  it('OpenCode Go 플랜은 Go endpoint와 버퍼 제목 요약을 같은 계약으로 처리한다', async () => {
    const provider = createProviderForStrategy(
      'opencode',
      {
        id: 'profile',
        name: 'OpenCode Go',
        apiKey: 'oc_go_test',
        baseUrl: OPENCODE_GO_BASE_URL,
        apiFormat: 'responses',
        enabled: true,
        models: ['go-model'],
      },
      'go-model',
      'profile',
    );
    respondText(
      requestMock,
      `data: ${JSON.stringify({
        type: 'response.completed',
        response: {
          status: 'completed',
          model: 'go-model',
          output: [
            { type: 'message', content: [{ type: 'output_text', text: '"Go 플랜 요약"' }] },
          ],
        },
      })}\n\n`,
    );
    const { session, messages } = titleSession();
    const controller = new AbortController();

    const changed = await summarizeSessionTitle(
      session,
      messages,
      provider,
      controller.signal,
      () => true,
    );

    expect(changed).toBe(true);
    expect(session.title).toBe('Go 플랜 요약');
    const request = requestCall(requestMock);
    expect(request.url.startsWith('https://opencode.ai/inference/go')).toBe(true);
    expect(headerValue(request, 'authorization')).toBe('Bearer oc_go_test');
    expect(request.body).toContain('변형 제공자 질문');
  });

  it('OpenCode Go 스트림도 추론·사용량과 세션 헤더를 유지한다', async () => {
    const provider = createProviderForStrategy(
      'opencode',
      {
        id: 'profile',
        name: 'OpenCode Go',
        apiKey: 'oc_go_test',
        baseUrl: OPENCODE_GO_BASE_URL,
        apiFormat: 'responses',
        enabled: true,
        models: ['go-model'],
      },
      'go-model',
      'profile',
      'conversation-go',
    );
    respondText(requestMock, streamReasoningUsageBody('responses'));
    const onUsage = vi.fn<(usage: TokenUsage) => void>();
    const chunks: string[] = [];
    const reasoning: string[] = [];

    await provider.streamChat(
      [{ role: 'user', content: 'Go 스트림 질문' }],
      (chunk) => {
        chunks.push(chunk.content);
        if (chunk.reasoning) reasoning.push(chunk.reasoning);
      },
      0.2,
      undefined,
      { onUsage },
    );

    expect(chunks.join('')).toBe('Answer');
    expect(reasoning.join('')).toBe('Thought');
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expectedDefaultUsage('responses'));
    const request = requestCall(requestMock);
    expect(request.url.startsWith('https://opencode.ai/inference/go')).toBe(true);
    expect(request.headers?.['x-opencode-session']).toBe('ses_conversation-go');
  });

  it.each([true, false])(
    '커스텀 endpoint는 useRequestUrl=%s에서도 버퍼 응답과 사용량을 동일하게 처리한다',
    async (useRequestUrl) => {
      const provider = createProviderForStrategy(
        'openAICompatible',
        {
          id: 'profile',
          name: 'Custom',
          apiKey: 'gateway-key',
          baseUrl: 'https://gateway.example/v1',
          apiFormat: 'chat',
          useRequestUrl,
          enabled: true,
          models: ['custom-model'],
        },
        'custom-model',
        'profile',
      );
      requestMock.mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          choices: [{ message: { content: '커스텀 답변' } }],
          usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
        }),
        json: {
          choices: [{ message: { content: '커스텀 답변' } }],
          usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
        },
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      });
      const onUsage = vi.fn<(usage: TokenUsage) => void>();

      const answer = await provider.chat(
        [{ role: 'user', content: '커스텀 질문' }],
        0.2,
        undefined,
        { onUsage },
      );

      expect(answer).toBe('커스텀 답변');
      expect(onUsage).toHaveBeenCalledWith({
        inputTokens: 20,
        outputTokens: 8,
        totalTokens: 28,
      });
      const request = requestCall(requestMock);
      expect(request.url).toBe('https://gateway.example/v1/chat/completions');
      expect(headerValue(request, 'authorization')).toBe('Bearer gateway-key');
      expect(request.body).toContain('커스텀 질문');
    },
  );

  it('Command Code는 요청별 세션 헤더와 공통 추론·사용량을 유지한다', async () => {
    const provider = createProviderForStrategy(
      'commandCode',
      {
        id: 'profile',
        name: 'Command Code',
        apiKey: 'user_test',
        baseUrl: COMMAND_CODE_BASE_URL,
        apiFormat: 'responses',
        enabled: true,
        models: ['gpt-6-sol'],
      },
      'gpt-6-sol',
      'profile',
      'conversation-command',
    );
    respondText(requestMock, streamReasoningUsageBody('responses'));
    const onUsage = vi.fn<(usage: TokenUsage) => void>();
    const chunks: string[] = [];

    await provider.streamChat(
      [{ role: 'user', content: 'Command Code 질문' }],
      (chunk) => chunks.push(chunk.content),
      0.2,
      undefined,
      { onUsage },
    );

    expect(chunks.join('')).toBe('Answer');
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expectedDefaultUsage('responses'));
    const request = requestCall(requestMock);
    expect(request.url).toBe(`${COMMAND_CODE_BASE_URL}/responses`);
    expect(headerValue(request, 'CommandCode-Session-Id')).toBe('conversation-command');
  });

  it('Ollama 원격 base URL은 로컬과 달리 원격 인증을 요구하고 동일 스트림 계약을 쓴다', async () => {
    const provider = createProviderForStrategy(
      'ollama',
      {
        id: 'profile',
        name: 'Ollama Remote',
        apiKey: 'ollama-remote-key',
        baseUrl: 'https://ollama.com',
        enabled: true,
        models: ['remote-model'],
      },
      'remote-model',
      'profile',
    );
    respondText(requestMock, streamReasoningUsageBody('ollama'));
    const onUsage = vi.fn<(usage: TokenUsage) => void>();

    await provider.streamChat(
      [{ role: 'user', content: '원격 Ollama 질문' }],
      () => {},
      0.2,
      undefined,
      { onUsage },
    );

    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expectedDefaultUsage('ollama'));
    const request = requestCall(requestMock);
    expect(request.url).toBe('https://ollama.com/api/chat');
    expect(headerValue(request, 'authorization')).toBe('Bearer ollama-remote-key');
  });
});
