import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { connectTestChatGPT } from '../test/chatgpt';
import {
  ALL_PROVIDER_STRATEGIES,
  PROVIDER_WIRE_CASES,
  PROVIDER_WIRE_FORMATS,
  type ProviderWireCase,
} from '../test/provider-strategy-coverage';
import {
  bufferedChatFixture,
  expectedDefaultUsage,
  providerForFeature,
  requestCall,
  respondText,
  streamContentBody,
} from '../test/provider-product-fixtures';
import { clearQueryExpansionCache, expandVaultSearchQuery } from '../agent/query-expansion';
import {
  reviewIndexedVault,
  searchIndexedVault,
  type IndexedVaultCorpus,
  type IndexedVaultSearchResult,
} from '../agent/indexed-vault-review';
import { searchIndexedFollowup } from '../agent/indexed-vault-followup';
import { createNativeVaultToolDefinitions } from '../agent/native-vault-tool';
import { collectVaultEvidence, finalizeEvidenceAnswer } from '../chat/evidence-collection';
import { summarizeSessionTitle } from '../chat/session-title';
import { appendAssistantToolRound } from '../chat/tool-execution';
import { type RustIndexedSearchFacet } from '../core/rust-core';
import type { ChatMessage, LLMProvider, TokenUsage, ToolDefinition } from '../llm/providers';
import type { ChatMessageWithMeta, SessionState, ToolCallRecord } from '../chat/types';

const requestMock = vi.mocked(requestUrl);
const TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'read_plan',
    description: 'Read the current release plan.',
    parameters: { type: 'object', properties: { project: { type: 'string' } } },
  },
};
const FACETS: RustIndexedSearchFacet[] = [
  {
    id: 'question',
    kind: 'question',
    query: 'alpha topic',
    queryIndex: 0,
    terms: ['alpha', 'topic'],
  },
];

interface CapturedStreamCall {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  options?: Parameters<LLMProvider['streamChat']>[4];
}

function captureProvider(provider: LLMProvider) {
  const streamCalls: CapturedStreamCall[] = [];
  const captured: LLMProvider = {
    capability: provider.capability,
    ...(provider.contextBudget ? { contextBudget: provider.contextBudget } : {}),
    getObservedModel: () => provider.getObservedModel?.(),
    chat: (messages, temperature, tools, options) =>
      provider.chat(messages, temperature, tools, options),
    streamChat: (messages, onChunk, temperature, tools, options) => {
      streamCalls.push({ messages, tools, options });
      return provider.streamChat(messages, onChunk, temperature, tools, options);
    },
  };
  return { provider: captured, streamCalls };
}

const RELEVANT = 'Synthetic/Valve.md';
const OTHER = 'Synthetic/Calendar.md';
const TEXT = 'The copper valve closes after three pressure pulses.';
const OTHER_TEXT = 'The annual calendar starts in February.';

function reviewFixture() {
  const paths = [RELEVANT, OTHER];
  const records = paths.map((filePath) => ({
    filePath,
    contentHash: filePath,
    sourceMtime: 1,
    sourceSize: 100,
    passageCount: 1,
    updated: 1,
  }));
  const entries = paths.map((filePath, index) => ({
    id: filePath,
    metadata: {
      filePath,
      startLine: 0,
      endLine: 0,
      contentHash: filePath,
      text: index === 0 ? TEXT : OTHER_TEXT,
    },
  }));
  const read = vi.fn((requested: readonly string[]) =>
    Promise.resolve(entries.filter((entry) => requested.includes(entry.metadata.filePath))),
  );
  const corpus: IndexedVaultCorpus = {
    getEntriesByFilePaths: read,
    getFileIndexRecords: () => Promise.resolve(records),
  };
  return {
    question: 'When does the copper valve close?',
    indexedPaths: paths,
    scopes: [],
    corpus,
    read,
    candidates: [{ path: RELEVANT, score: 1, source: 'bm25' as const, rank: 1 }],
    revisionReader: vi.fn((_path: string) => Promise.resolve('1:100')),
  };
}

let SOURCE_ID = '';

beforeAll(async () => {
  const search = await searchIndexedVault(reviewFixture());
  const evidence = search?.evidence[0];
  if (!evidence) throw new Error('합성 검색 근거가 없습니다');
  SOURCE_ID = evidence.sourceId;
});

let evidenceFixture: Awaited<ReturnType<typeof collectVaultEvidence>>;

beforeAll(async () => {
  let sequence = 0;
  const nativeTool = {
    isNativeTool: () => true,
    execute: vi.fn(async (raw: string, _signal?: AbortSignal, name?: string) => {
      const args = JSON.parse(raw) as { query?: string; path: string };
      const action = name?.replace('superpower_inside_', '');
      const paths = args.query?.includes('rare failure')
        ? ['Research/Exception.md']
        : args.query?.includes('glass') && !args.query.includes('copper')
          ? ['Research/Glass.md']
          : ['Research/Copper.md', 'Research/Copper-alt.md'];
      const citations =
        action === 'read'
          ? [
              {
                id: `vault:${args.path}:1-20`,
                filePath: args.path,
                line: 1,
                endLine: 20,
                preview: '합성 원문과 조건·예외',
                status: 'verified' as const,
              },
            ]
          : [];
      return Promise.resolve({
        displayText: '합성 도구 결과',
        modelText: JSON.stringify(
          action === 'read'
            ? {
                action,
                citations,
                path: args.path,
                startLine: 1,
                endLine: 20,
                totalLines: 20,
                content: '합성 원문과 조건·예외',
                truncated: false,
              }
            : {
                action,
                citations,
                query: args.query ?? 'synthetic',
                queries: [args.query ?? 'synthetic'],
                path: args.path ?? '',
                match: 'any',
                scannedFiles: paths.length,
                unreadableFiles: 0,
                totalHits: paths.length,
                hits: paths.map((path) => ({
                  path,
                  startLine: 12,
                  endLine: 14,
                  preview: '합성 검색 원문',
                  citationStatus: 'verified',
                })),
                truncated: true,
              },
        ),
        citations,
      });
    }),
  };
  evidenceFixture = await collectVaultEvidence({
    question: 'Compare copper storage and glass queue latency',
    scopes: ['Research'],
    nativeTool,
    createId: () => `evidence-${++sequence}`,
  });
});

beforeEach(() => {
  requestMock.mockReset();
  clearQueryExpansionCache();
  connectTestChatGPT('profile');
});

afterEach(() => {
  vi.useRealTimers();
});

function titleMessages(): ChatMessageWithMeta[] {
  return [
    {
      id: 'u',
      role: 'user',
      content: '합성 계획을 비교해줘',
      status: 'complete',
      timestamp: 0,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'a',
      role: 'assistant',
      content: '두 계획의 일정과 비용을 비교했습니다.',
      status: 'complete',
      stopReason: 'complete',
      turnStage: 'complete',
      timestamp: 0,
      createdAt: '',
      updatedAt: '',
    },
  ];
}

function followupFixture(provider: LLMProvider) {
  const paths = ['notes/start.md', 'notes/later.md', 'private/hidden.md'];
  const options = {
    question: 'Explain the cooling conditions',
    indexedPaths: [paths[0]],
    scopes: ['notes'],
    discoveryPaths: paths,
    discoveryCandidates: paths.map((path, index) => ({
      path,
      rank: index + 1,
      score: 1,
      source: 'bm25' as const,
    })),
    provider,
    getFollowupPaths: () => Promise.resolve(paths),
    isCurrent: () => true,
  };
  const base: IndexedVaultSearchResult = {
    plan: {
      queryTokens: [],
      phrases: [],
      evidence: [],
      order: [],
      coverage: {
        status: 'budget-exhausted',
        reviewedDocuments: 1,
        unreviewedDocuments: 0,
        notIndexedDocuments: 0,
      },
      diagnostics: {
        candidateDepth: 1,
        candidateDocuments: 1,
        candidateChunks: 1,
        selectedDocuments: 0,
        selectedChunks: 0,
        truncated: false,
        droppedDocuments: { budget: 0, belowThreshold: 0, filtered: 0 },
        zeroHitReason: null,
        unmatchedTerms: [],
        missingCandidatePaths: 0,
      },
      budget: { maxDocuments: 64, maxPassages: 24, maxChars: 262144, usedChars: 0 },
    },
    evidence: [],
    rejected: [],
    scannedDocuments: 1,
    scannedPaths: 1,
    coverage: {
      documentScope: 'all',
      status: 'budget-exhausted',
      reviewedDocuments: 1,
      unreviewedDocuments: 0,
      notIndexedDocuments: 0,
      requestedPaths: [paths[0]],
      plannedPaths: [paths[0]],
      unreviewedPaths: [],
    },
  };
  return { paths, options, base, runSearch: vi.fn(() => Promise.resolve(base)) };
}

function toolCall(): ToolCallRecord {
  return {
    id: 'call-1',
    name: 'read_plan',
    arguments: '{"project":"alpha"}',
    status: 'success',
    normalizedResult: 'Release: 2031-04-17',
    serverName: 'plans',
    actualToolName: 'read_plan',
  };
}

describe('전체 제공자 제품 기능 커버리지', () => {
  it('모든 제공자 전략과 wire 형식을 포함한다', () => {
    expect(new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.strategy))).toEqual(
      new Set(ALL_PROVIDER_STRATEGIES),
    );
    expect(new Set(PROVIDER_WIRE_CASES.map((testCase) => testCase.format))).toEqual(
      new Set(PROVIDER_WIRE_FORMATS),
    );
  });
});

describe.each(PROVIDER_WIRE_CASES.map((testCase) => [testCase.name, testCase] as const))(
  '제품 기능 매트릭스: %s',
  (_name, testCase: ProviderWireCase) => {
    it('버퍼 응답 chat과 사용량 보고가 모든 형식에서 동작한다', async () => {
      requestMock.mockResolvedValueOnce(bufferedChatFixture(testCase.format, '합성 답변'));
      const onUsage = vi.fn<(usage: TokenUsage) => void>();
      const provider = providerForFeature(testCase);

      const answer = await provider.chat(
        [{ role: 'user', content: '합성 질문' }],
        0.2,
        undefined,
        { onUsage },
      );

      expect(answer).toBe('합성 답변');
      expect(onUsage).toHaveBeenCalledExactlyOnceWith(expectedDefaultUsage(testCase.format));
      const request = requestCall(requestMock);
      expect(request.body).toContain('합성 질문');
      if (testCase.apiKey) {
        expect(request.body).not.toContain(testCase.apiKey);
        expect(request.url).not.toContain(testCase.apiKey);
      }
    });

    it('세션 제목 요약이 선택된 제공자로 실제 대화를 제목으로 만든다', async () => {
      requestMock.mockResolvedValueOnce(
        bufferedChatFixture(testCase.format, '"계획별 일정과 비용 비교"'),
      );
      const session: SessionState = {
        filePath: null,
        title: '임시 제목',
        isDirty: false,
        providerSessionId: 'synthetic-session',
      };
      const controller = new AbortController();
      const provider = providerForFeature(testCase);

      const changed = await summarizeSessionTitle(
        session,
        titleMessages(),
        provider,
        controller.signal,
        () => true,
      );

      expect(changed).toBe(true);
      expect(session).toMatchObject({
        title: '계획별 일정과 비용 비교',
        isDirty: true,
      });
      const request = requestCall(requestMock);
      expect(request.body).toContain('합성 계획을 비교해줘');
      expect(request.body).toContain('두 계획의 일정과 비용을 비교했습니다.');
      expect(request.body).not.toContain('providerSessionId');
    });

    it('질의 확장은 질문·facet만 보내고 toolChoice none과 캐시·실패 폴백을 지킨다', async () => {
      const question = `원래 질문 ${testCase.name}`;
      respondText(
        requestMock,
        streamContentBody(
          testCase.format,
          JSON.stringify({ facets: [{ id: 'question', terms: ['translated term'] }] }),
        ),
      );
      const { provider, streamCalls } = captureProvider(providerForFeature(testCase));

      const expansion = await expandVaultSearchQuery({
        provider,
        question,
        facets: FACETS,
        scope: {
          languageHints: ['en'],
          documentCount: 1,
          documentCounts: { latin: 1, hangul: 0, han: 0, other: 0 },
        },
      });

      expect(expansion).toEqual({ question: ['translated term'] });
      expect(streamCalls).toHaveLength(1);
      expect(streamCalls[0]?.tools).toBeUndefined();
      expect(streamCalls[0]?.options).toMatchObject({ toolChoice: 'none' });
      const request = requestCall(requestMock);
      expect(request.body).toContain(question);
      expect(request.body).toContain('question');
      expect(request.body).not.toContain('"tools"');

      const callsBefore = requestMock.mock.calls.length;
      const cached = await expandVaultSearchQuery({
        provider,
        question,
        facets: FACETS,
        scope: {
          languageHints: ['ko'],
          documentCount: 99,
          documentCounts: { latin: 0, hangul: 99, han: 0, other: 0 },
        },
      });
      expect(cached).toEqual(expansion);
      expect(requestMock.mock.calls.length).toBe(callsBefore);
      expect(streamCalls).toHaveLength(1);

      requestMock.mockRejectedValueOnce(new Error('synthetic provider offline'));
      const failed = await expandVaultSearchQuery({
        provider,
        question: `${question}-실패`,
        facets: FACETS,
      });
      expect(failed).toBeNull();
    });

    it('색인 볼트 검토는 실제 계약 provider로 답변과 검증 출처를 만들고 비채택 원문을 보내지 않는다', async () => {
      const answer = JSON.stringify({
        paragraphs: [
          { text: 'The valve closes after three pulses.', sources: [SOURCE_ID] },
        ],
      });
      respondText(requestMock, streamContentBody(testCase.format, answer));
      const sourceReader = vi.fn((_path: string) =>
        Promise.resolve({
          revision: '1:100',
          contentHash: 'fresh-synthetic-hash',
          text: TEXT,
          chunks: [{ text: TEXT, startLine: 1, endLine: 1 }],
        }),
      );
      const { provider, streamCalls } = captureProvider(providerForFeature(testCase));

      const result = await reviewIndexedVault({
        ...reviewFixture(),
        sourceReader,
        provider,
      });

      expect(result.outcome).toBe('answered');
      expect(result.citations).toEqual([
        expect.objectContaining({ id: SOURCE_ID, status: 'verified' }),
      ]);
      expect(result.content).toContain('three pulses');
      expect(streamCalls).toHaveLength(1);
      expect(streamCalls[0]?.tools).toBeUndefined();
      expect(streamCalls[0]?.options).toMatchObject({ toolChoice: 'none' });
      const request = requestCall(requestMock);
      expect(request.body).toContain(TEXT);
      expect(request.body).not.toContain(OTHER_TEXT);
      expect(request.body).not.toContain('"tools"');
    });

    it('색인 후속 검색은 실제 provider로 추가 질의를 계획하고 허용 범위를 보존한다', async () => {
      respondText(requestMock, streamContentBody(testCase.format, '["cooling exception"]'));
      const { provider, streamCalls } = captureProvider(providerForFeature(testCase));
      const fixture = followupFixture(provider);

      const result = await searchIndexedFollowup(
        fixture.options,
        fixture.base,
        fixture.runSearch,
      );

      expect(result.status).toBe('searched');
      expect(fixture.runSearch).toHaveBeenCalledWith(
        ['cooling exception'],
        ['notes/start.md', 'notes/later.md'],
        expect.any(AbortSignal),
      );
      expect(streamCalls).toHaveLength(1);
      expect(streamCalls[0]?.tools).toBeUndefined();
      expect(streamCalls[0]?.options).toMatchObject({ toolChoice: 'none' });
      const request = requestCall(requestMock);
      expect(request.body).toContain('discoveredDocuments');
      expect(request.body).not.toContain('private/hidden.md');
    });

    it('근거 답변 교정은 같은 provider를 한 번만 호출하고 인용 연결을 복구한다', async () => {
      respondText(
        requestMock,
        streamContentBody(
          testCase.format,
          '두 원문 비교 [vault:Research/Copper.md:1-20] [vault:Research/Glass.md:1-20]',
        ),
      );
      const { provider, streamCalls } = captureProvider(providerForFeature(testCase));

      const result = await finalizeEvidenceAnswer({
        question: 'Compare copper storage and glass queue latency',
        content: '일반 지식만으로 작성한 답변',
        reasoning: '',
        contextAttachments: [
          { id: 'rag:auto', type: 'rag', name: 'auto', label: 'RAG', status: 'attached' },
        ],
        toolDefinitions: createNativeVaultToolDefinitions(),
        toolCalls: evidenceFixture.toolCalls,
        messages: appendAssistantToolRound(
          [{ role: 'user', content: '합성 질문' }],
          '',
          evidenceFixture.toolCalls,
        ),
        provider,
      });

      expect(streamCalls).toHaveLength(1);
      expect(streamCalls[0]?.tools).toBeUndefined();
      expect(streamCalls[0]?.options).toMatchObject({ toolChoice: 'none' });
      expect(result.content).toContain('Research/Glass.md');
      expect(result.warnings).toEqual([]);
    });

    it('도구 호출 결과가 후속 요청에 직렬화되어 전달된다', async () => {
      respondText(
        requestMock,
        streamContentBody(testCase.format, 'Release: 2031-04-17'),
      );
      const provider = providerForFeature(testCase);
      const messages = appendAssistantToolRound(
        [{ role: 'user', content: 'When is the release?' }],
        '',
        [toolCall()],
      );
      const chunks: import('../llm/providers').StreamChunk[] = [];

      await provider.streamChat(messages, (chunk) => chunks.push(chunk), 0.2, [TOOL]);

      const request = requestCall(requestMock);
      expect(request.body).toContain('Release: 2031-04-17');
      expect(chunks.map((chunk) => chunk.content).join('')).toContain('Release: 2031-04-17');
    });

    it.each(['auto', 'required', 'none'] as const)(
      'toolChoice %s를 각 wire 형식의 요청 계약으로 매핑한다',
      async (toolChoice) => {
        respondText(requestMock, streamContentBody(testCase.format, 'ok'));
        const provider = providerForFeature(testCase);

        await provider.streamChat(
          [{ role: 'user', content: 'Use a tool if needed.' }],
          () => {},
          0.2,
          [TOOL],
          { toolChoice },
        );

        const body = JSON.parse(requestCall(requestMock).body ?? '{}') as Record<string, unknown>;
        if (testCase.format === 'chat') {
          expect(body.tool_choice).toBe(toolChoice);
          expect(body.tools).toHaveLength(1);
        } else if (testCase.format === 'responses') {
          expect(body.tool_choice).toBe(toolChoice);
          expect(body.tools).toHaveLength(1);
        } else if (testCase.format === 'messages') {
          expect(body.tool_choice).toEqual({
            type: toolChoice === 'required' ? 'any' : toolChoice,
          });
          expect(body.tools).toHaveLength(1);
        } else if (testCase.format === 'gemini') {
          const toolConfig = body.toolConfig as
            | { functionCallingConfig?: { mode?: string } }
            | undefined;
          expect(toolConfig?.functionCallingConfig?.mode).toBe(
            { auto: 'AUTO', required: 'ANY', none: 'NONE' }[toolChoice],
          );
          expect(body.tools).toHaveLength(1);
        } else {
          // Ollama API에는 강제 toolChoice 필드가 없으므로 none일 때 도구 자체를 보내지 않습니다.
          expect(body.tool_choice).toBeUndefined();
          if (toolChoice === 'none') expect(body.tools).toBeUndefined();
          else expect(body.tools).toHaveLength(1);
        }
      },
    );
  },
);
