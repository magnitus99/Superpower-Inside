import { ChatView } from '../../src/chat/view';
import { SearchView } from '../../src/search/view';
import { DEFAULT_SETTINGS, SuperpowerInsideSettingTab } from '../../src/settings';
import { RefreshBus } from '../../src/utils/refresh-bus';
import { setLanguage, t, formatNumber } from '../../src/i18n';
import { formatUserFacingDetail } from '../../src/utils/user-facing-error';
import {
  installHost,
  reportFailure,
  Events,
  TFile,
  TFolder,
  WorkspaceLeaf,
  Component,
  Modal,
  Menu,
} from './host.mjs';
import { checkProduct } from './checks.mjs';
import { createQuotaPreview } from './quota.mjs';
import { createIndexingPreviewSummary, checkIndexingProgress } from './progress.mjs';
import {
  formatSearchFailureSummary,
  getSearchIndexingProgressDisplay,
} from '../../src/core/indexing-progress-view';
import {
  auditContrast,
  checkSettingsScreen,
  checkStatusBandLayout,
  describeContrastFailures,
  mountSettingsTab,
  prepareSettingsPlugin,
} from './settings.mjs';
import { checkProviderPicker, mountProviderPicker } from './picker.mjs';
import {
  buildUnreadableReport,
  getUnreadableReasonLabel,
} from '../../src/core/unreadable-report';

async function start() {
  const params = new URLSearchParams(location.search);
  const reference = await (await fetch('/reference.json')).json();
  installHost(reference);
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  const lang = params.get('lang') === 'en' ? 'en' : 'ko';
  const state = params.get('state') ?? 'answer';
  let progressSummary = createIndexingPreviewSummary(params.get('progress'));
  document.body.className = `mod-macos theme-${theme}`;
  if (params.get('zoom') === '2') document.body.addClass('preview-zoom');
  document.documentElement.lang = lang;
  setLanguage(lang);
  const width = Number(params.get('width') ?? 420);
  document.body.setCssProps({
    '--preview-width': `${Math.max(240, Math.min(1200, Number.isFinite(width) ? width : 420))}px`,
  });

  const files = new Map();
  const folders = new Map([
    ['', new TFolder()],
    ['Examples', new TFolder('Examples')],
  ]);
  if (params.has('settingsScope')) {
    const addPreviewFile = (path, content, extension, size) => {
      const file = new TFile(path);
      file.extension = extension;
      file.basename = file.name.replace(/\.[^.]+$/u, '');
      file.stat = { ctime: 1, mtime: 1, size };
      files.set(path, { file, content });
    };
    addPreviewFile('Notes/note.md', '# Note\n\nAlpha body.\n', 'md', 24);
    addPreviewFile(
      'Notes/excluded.md',
      '---\nsuperpower-inside-exclude: true\n---\nHidden note body.\n',
      'md',
      58,
    );
    addPreviewFile('Notes/photo.png', '', 'png', 123);
  }
  const vault = Object.assign(new Events(), {
    configDir: '.obsidian',
    adapter: { exists: async (path) => files.has(path) || folders.has(path) },
    getAllFolders: () => [...folders.values()],
    getRoot: () => folders.get(''),
    getAbstractFileByPath: (path) => files.get(path)?.file ?? folders.get(path) ?? null,
    getMarkdownFiles: () => [...files.values()].map((entry) => entry.file),
    getFiles: () => [...files.values()].map((entry) => entry.file),
    getAllLoadedFiles: () => [...folders.values(), ...vault.getFiles()],
    createFolder: async (path) => {
      const folder = new TFolder(path);
      folders.set(path, folder);
      vault.trigger('create', folder);
      return folder;
    },
    cachedRead: async (file) => {
      const entry = files.get(file.path);
      if (!entry) throw Error('합성 파일이 없습니다.');
      return entry.content;
    },
    readBinary: async (file) => {
      const entry = files.get(file.path);
      if (!entry) throw Error('합성 파일이 없습니다.');
      return new TextEncoder().encode(entry.content);
    },
    read: async (file) => vault.cachedRead(file),
    create: async (path, content) => {
      await new Promise((done) => setTimeout(done, 300));
      if (window.preview.failSave) throw Error('합성 저장 실패');
      if (files.has(path) || folders.has(path)) throw Error('이미 존재하는 합성 경로입니다.');
      const file = new TFile(path);
      files.set(path, { file, content });
      vault.trigger('create', file);
      return file;
    },
  });
  const workspace = Object.assign(new Events(), {
    getActiveFile: () => null,
    getLeavesOfType: () => [],
    iterateAllLeaves() {},
    getMostRecentLeaf: () => null,
    getActiveViewOfType: () => null,
    getLeaf: () => ({
      openFile: async (file, state) => {
        window.preview.openedPath = file.path;
        window.preview.openedLine = state?.eState?.line ?? null;
      },
    }),
  });
  const app = {
    vault,
    workspace,
    metadataCache: {
      getFileCache: () => null,
      getFirstLinkpathDest: () => null,
      getTags: () => ({}),
    },
    plugins: { plugins: {} },
    setting: {
      open() {
        throw Error('이 검수에서는 설정 화면을 지원하지 않습니다.');
      },
      openTabById() {
        throw Error('설정 화면을 지원하지 않습니다.');
      },
    },
  };
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.language = lang;
  settings.chat.autoSaveEnabled = false;
  settings.chat.saveFolder = 'Examples';
  settings.ollama.enabled = state !== 'blocked';
  settings.chat.defaultModel = state === 'blocked' ? '' : 'ollama:llama3.1';
  const logger = Object.fromEntries(
    ['trace', 'debug', 'info', 'notice', 'warn', 'error', 'fatal'].map((name) => [name, () => {}]),
  );
  const previewMcpRegistry = {
    getConnectionStatus: (name) =>
      settings.mcpServers.some((server) => server.name === name) ? 'connected' : 'disconnected',
    getConnectedCount: () => settings.mcpServers.length,
    getLastError: () => undefined,
  };
  const plugin = {
    app,
    manifest: { id: 'superpower-inside' },
    settings,
    logger,
    refreshBus: new RefreshBus(),
    mcpRegistry: previewMcpRegistry,
    mcpConnectionState: settings.mcpServers.length > 0 ? 'connected' : 'idle',
    prepareSearchForChat: async () => false,
    isSearchIndexing: () => false,
    // ?retrieval=preparing|degraded로 검색 준비 안내를 검수합니다.
    getRetrievalReadiness: () =>
      ['preparing', 'degraded'].includes(params.get('retrieval') ?? '')
        ? params.get('retrieval')
        : 'ready',
  };
  window.preview = {
    files,
    failSave: params.has('saveError'),
    reference,
    openedPath: null,
    openedLine: null,
  };

  // ?state=search는 색인 검색 화면을 합성 엔진 결과로 검수합니다.
  const searchScenario = {
    query: params.get('query') ?? (lang === 'en' ? 'topic organization' : '주제별 정리'),
    empty: params.has('empty'),
    fail: params.has('fail'),
    unavailable: params.has('unavailable'),
    truncated: params.has('truncated'),
    unmatched: params.has('unmatched'),
    stale: params.has('stale'),
    // ?other=1은 확신도가 높지 않을 때의 "다른 해석" 안내를 검수합니다.
    ambiguous: params.has('other'),
  };
  if (state === 'search') {
    for (const path of ['Examples/Search-Topic.md', 'Examples/Search-Daily.md']) {
      files.set(path, { file: new TFile(path), content: '' });
    }
  }
  const searchHost = {
    app,
    logger,
    refreshBus: plugin.refreshBus,
    getSearchRuntimeState: () => ({
      searchStatus: params.has('noindex')
        ? null
        : {
            totalCandidates: Number(params.get('docs') ?? 12),
            indexedDocuments: Number(params.get('docs') ?? 12),
            failedDocuments: 0,
            unreadableDocuments: Number(params.get('unreadable') ?? 0),
            deferredDocuments: 0,
            lastError: null,
            lastErrorStage: null,
            lastCalculatedAt: Date.now(),
          },
      searchIndexingStatus: params.has('indexing')
        ? { running: true, progress: { completedFiles: 3, totalFiles: 12 } }
        : null,
    }),
    isSearchIndexing: () => params.has('indexing'),
    // 검색 화면은 색인 상태 스냅샷을 직접 받습니다.
    // ?readiness=preparing|degraded와 ?docs=N 조합으로 준비·제한 화면을 검수합니다.
    getSearchStatusSnapshot: () => ({
      readiness: progressSummary
        ? progressSummary.activity === 'failed'
          ? 'degraded'
          : progressSummary.searchAvailable
            ? 'ready'
            : 'preparing'
        : params.has('noindex')
          ? 'ready'
          : params.get('readiness') === 'preparing' || params.get('readiness') === 'degraded'
            ? params.get('readiness')
            : 'ready',
      keywordIndex: params.has('noindex') ? 'unavailable' : 'ready',
      searchStatus: params.has('noindex')
        ? null
        : {
            totalCandidates: Number(params.get('docs') ?? 12),
            indexedDocuments: Number(params.get('docs') ?? 12),
            failedDocuments: 0,
            unreadableDocuments: Number(params.get('unreadable') ?? 0),
            deferredDocuments: 0,
            lastError: null,
            lastErrorStage: null,
            lastCalculatedAt: Date.now(),
          },
      indexing:
        progressSummary ??
        (params.has('indexing')
          ? {
              activity: 'indexing',
              completedFiles: 3,
              totalFiles: 12,
              totalFilesKnown: true,
              failedFiles: 0,
              unreadableFiles: 0,
              searchAvailable: false,
              error: null,
              failureStage: null,
            }
          : null),
    }),
    getSearchPort: () => {
      if (searchScenario.unavailable) return null;
      return async (request) => {
        await new Promise((done) => setTimeout(done, 120));
        if (searchScenario.fail) {
          throw Error(lang === 'en' ? 'synthetic engine failure' : '합성 엔진 실패');
        }
        const ko = lang === 'ko';
        const evidence =
          searchScenario.empty || searchScenario.stale
            ? []
            : [
                {
                  sourceId: 'search-1',
                  path: 'Examples/Search-Topic.md',
                  revision: 'rev-1',
                  startLine: 4,
                  endLine: 6,
                  quote: ko
                    ? '주제별 정리는 관련된 생각을 모아 비교하는 기록입니다.'
                    : 'Topic-based organization groups related notes for comparison.',
                  contextBefore: '',
                  contextAfter: '',
                  score: 4.2,
                  rank: 1,
                  signal: 'phrase',
                  phraseMatches: 1,
                  proximityScore: 0.7,
                  fieldScore: 1,
                  exactSignals: [],
                  negatedNearby: false,
                  duplicateOf: null,
                  highlights: [{ start: 0, end: ko ? 7 : 12 }],
                },
                {
                  sourceId: 'search-2',
                  path: 'Examples/Search-Daily.md',
                  revision: 'rev-1',
                  startLine: 12,
                  endLine: 12,
                  quote: ko
                    ? '시간순 기록은 날짜별 변화를 남깁니다.'
                    : 'Chronological notes keep changes next to their dates.',
                  contextBefore: '',
                  contextAfter: '',
                  score: 2.1,
                  rank: 2,
                  signal: 'lexical',
                  phraseMatches: 0,
                  proximityScore: 0.2,
                  fieldScore: 0.5,
                  exactSignals: [],
                  negatedNearby: false,
                  duplicateOf: null,
                  highlights: [{ start: 0, end: ko ? 6 : 13 }],
                },
              ];
        return {
          evidence,
          queryTokens: [
            {
              text: request.query,
              position: 0,
              field: 'content',
              kind: 'term',
              negated: false,
              phraseIndex: null,
            },
          ],
          phrases: [],
          diagnostics: {
            candidateDepth: 8,
            candidateDocuments: 24,
            selectedDocuments: 2,
            truncated: searchScenario.truncated,
            droppedDocuments: { budget: 2, belowThreshold: 9, filtered: 0 },
            unmatchedTerms: searchScenario.unmatched ? ['quarz'] : [],
            zeroHitReason: searchScenario.empty ? 'no-candidate' : null,
          },
          coverage: {
            status: searchScenario.stale ? 'incomplete' : 'supported',
            reviewedDocuments: 2,
            unreviewedDocuments: 0,
            notIndexedDocuments: 0,
          },
          staleDocuments: searchScenario.stale ? 1 : 0,
          confidence: searchScenario.empty ? 'low' : searchScenario.ambiguous ? 'medium' : 'high',
          alternativeInterpretations: searchScenario.ambiguous ? ['Examples/Search-Daily.md'] : [],
        };
      };
    },
  };

  if (progressSummary) plugin.getSearchStatusSnapshot = () => searchHost.getSearchStatusSnapshot();
  const quotaPreview = params.has('quota')
    ? await createQuotaPreview({ app, plugin, params })
    : null;
  const view =
    state === 'search'
      ? new SearchView(new WorkspaceLeaf(app), searchHost)
      : new ChatView(new WorkspaceLeaf(app), plugin);
  window.preview.view = view;
  view.load();
  await view.onOpen();

  if (state === 'search') {
    window.preview.runSearch = async (query) => {
      const input = document.querySelector('.superpower-inside-search-input');
      const form = document.querySelector('.superpower-inside-search-form');
      if (!input || !form) throw Error('검색 입력을 찾지 못했습니다.');
      input.value = query ?? searchScenario.query;
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((done) => setTimeout(done, 260));
    };
    if (params.has('openFilters')) {
      document.querySelector('.superpower-inside-search-filter-toggle')?.click();
    }
    if (!params.has('idle')) {
      await window.preview.runSearch();
      if (params.has('openDiagnostics')) {
        document
          .querySelector(
            '.superpower-inside-search-diagnostics .superpower-inside-disclosure-button',
          )
          ?.click();
      }
    }
  } else if (!['empty', 'blocked'].includes(state)) {
    view.addMessage(
      'user',
      lang === 'en'
        ? 'Compare two ways of organizing notes.'
        : '노트를 정리하는 두 방식을 비교해줘.',
      undefined,
      undefined,
      { status: 'complete' },
    );
    const syntheticReasoning = params.has('tools')
      ? lang === 'en'
        ? 'Checked the related notes first, then compared the outlines.'
        : '관련 노트를 먼저 확인한 뒤 두 방식을 비교했습니다.'
      : undefined;
    const syntheticToolCalls = params.has('tools')
      ? [
          {
            id: 'tool-success',
            name: 'superpower_inside_search',
            serverName: 'Superpower Inside',
            executionKind: 'native',
            arguments: '{"action":"search","query":"notes"}',
            result: '2 synthetic results',
            resultSummary: lang === 'en' ? '2 vault search results' : '볼트 검색 결과 2개',
            status: 'success',
            approved: true,
          },
          {
            id: 'tool-approval',
            name: 'superpower_inside_search',
            serverName: 'Superpower Inside',
            executionKind: 'native',
            arguments: '{"action":"search","query":"approval"}',
            status: 'running',
            approved: false,
          },
          {
            id: 'tool-error',
            name: 'superpower_inside_read',
            serverName: 'Superpower Inside',
            executionKind: 'native',
            arguments: '{"action":"read","path":"Examples/Topic.md"}',
            result: 'Synthetic read failure',
            resultSummary: lang === 'en' ? 'Synthetic read failure' : '합성 읽기 실패',
            status: 'error',
            approved: true,
          },
        ]
      : undefined;
    view.addMessage(
      'assistant',
      reference.markdown[lang],
      syntheticReasoning,
      syntheticToolCalls,
      {
      status: state === 'running' ? 'streaming' : state === 'error' ? 'error' : 'complete',
      turnStage:
        state === 'running' ? 'streaming-answer' : state === 'error' ? 'error' : 'complete',
      errorKind: state === 'error' ? 'network' : undefined,
      errorMessage: state === 'error' ? '합성 네트워크 오류' : undefined,
      stopReason: state === 'cancelled' ? 'cancelled' : undefined,
      providerLabel: lang === 'en' ? 'Ollama (Local)' : 'Ollama (로컬)',
      model: 'llama3.1',
      progressText: params.has('progressText')
        ? lang === 'en'
          ? 'Reviewing indexed evidence'
          : '색인 근거를 검토하는 중입니다.'
        : undefined,
      assistantQuestion: params.has('question')
        ? {
            prompt:
              lang === 'en' ? 'Which scope should I cover?' : '어떤 범위를 진행할까요?',
            choices: [
              { id: 'choice-all', label: lang === 'en' ? 'Everything' : '전체' },
              { id: 'choice-changed', label: lang === 'en' ? 'Changes only' : '변경분만' },
            ],
            selectionMode: 'single',
            allowFreeText: true,
            source: 'answer',
          }
        : undefined,
      contextAttachments: params.has('context')
        ? [
            {
              id: 'file:Examples/Topic.md',
              type: 'file',
              name: 'Examples/Topic.md',
              label: 'Examples/Topic.md',
              status: 'attached',
              pinned: true,
            },
            {
              id: 'rag:auto',
              type: 'rag',
              name: 'auto',
              label: 'Related notes',
              status: 'partial',
              sourceIds: ['source-1'],
            },
          ]
        : undefined,
      contextBudgetSnapshot: params.has('context')
        ? {
            maxChars: 4000,
            usedChars: 3200,
            attachmentCount: 2,
            citationCount: 2,
            truncated: true,
            includedAttachmentIds: ['file:Examples/Topic.md', 'rag:auto'],
            excludedAttachmentIds: ['folder:Examples/Old'],
          }
        : undefined,
      dataBoundarySnapshot: params.has('context')
        ? {
            providerLabel: 'Ollama',
            model: 'llama3.1',
            localOnly: ['Draft store', 'Source card UI state'],
            sentToProvider: ['System prompt', '2 context attachments', '2 source previews'],
            sentToMcp: ['search'],
            privacyNotes: ['1 excluded attachment is not sent to the provider.'],
          }
        : undefined,
      indexedMatchInventory: params.has('context')
        ? [
            {
              query: lang === 'en' ? 'notes' : '정리',
              totalDocuments: 3,
              totalChunks: 5,
              totalOccurrences: 7,
              documents: [{ sourcePath: 'Examples/Topic.md', occurrences: 2 }],
            },
          ]
        : undefined,
      usageSnapshot:
        params.get('diagnostics') === 'missing'
          ? undefined
          : {
              requests: 3,
              reportedRequests: state === 'partial' ? 2 : 3,
              inputTokens: 12450,
              outputTokens: 690,
              totalTokens: 13140,
              cacheReadTokens: 2048,
              reasoningTokens: 240,
            },
      citations: [
        {
          id: 'source-1',
          filePath: 'Examples/Topic.md',
          status: 'verified',
          preview: '관련된 생각을 모아 비교합니다. / Group related ideas.',
          line: 1,
          selectionReason: 'keyword',
        },
        {
          id: 'source-2',
          filePath: 'Examples/Daily.md',
          status: 'verified',
          preview: '시간에 따른 변화를 살핍니다. / Follow changes over time.',
          line: 2,
          selectionReason: 'keyword',
        },
      ],
      sourceWarnings:
        state === 'partial' || params.has('warnings')
          ? [
              {
                id: 'limited',
                kind: 'unverified-source',
                label: '일부 자료 미확인',
                detail: '합성 시나리오에서 확인 범위를 제한했습니다.',
              },
            ]
          : undefined,
    },
    );
    if (state === 'running') view.setLoading(true);
    const requestedTab = params.get('tab');
    if (['answer', 'work', 'sources'].includes(requestedTab ?? '')) {
      document
        .querySelector(`.superpower-inside-chat-assistant-response-tab.is-${requestedTab}`)
        ?.click();
    }
    if (params.has('openDiagnostics')) {
      document.querySelector('.superpower-inside-answer-diagnostics-toggle')?.click();
    }
    if (params.has('openPreview')) {
      document.querySelector('.superpower-inside-chat-citation-preview-toggle')?.click();
    }
    if (params.has('openBoundary')) {
      document.querySelector('.superpower-inside-chat-data-boundary-title')?.click();
    }
    if (params.has('openDiscovery')) {
      document.querySelector('.superpower-inside-chat-discovery-toggle')?.click();
    }
    if (params.has('collapse')) {
      document.querySelector('.superpower-inside-chat-response-collapse')?.click();
    }
    if (params.has('top')) {
      const messagesEl = document.querySelector('.superpower-inside-chat-messages');
      if (messagesEl) messagesEl.scrollTop = 0;
    }
  }

  quotaPreview?.mount();
  let checkSettingsIndex = null;
  let checkSettingsTab = null;
  if (params.has('settingsIndex')) {
    const mode = params.get('settingsIndex');
    const scenarios = {
      preparing: {
        state: 'loading',
        readiness: 'preparing',
        indexedDocuments: 0,
        totalCandidates: 0,
        failedDocuments: 0,
      },
      ready: {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 4000,
        totalCandidates: 4000,
        failedDocuments: 0,
      },
      pending: {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 3700,
        totalCandidates: 4000,
        failedDocuments: 0,
        deferredDocuments: 300,
      },
      degraded: {
        state: 'failed',
        readiness: 'degraded',
        indexedDocuments: 3600,
        totalCandidates: 4000,
        failedDocuments: 100,
        lastError:
          lang === 'en'
            ? 'SyntheticError: index build interrupted'
            : 'SyntheticError: 합성 색인 구축 실패',
        lastErrorStage: 'indexing',
      },
      indexing: {
        state: 'building',
        readiness: 'preparing',
        indexedDocuments: 1500,
        totalCandidates: 4000,
        failedDocuments: 0,
      },
      'indexing-unreadable': {
        state: 'building',
        readiness: 'ready',
        indexedDocuments: 13789,
        totalCandidates: 13810,
        failedDocuments: 1,
        unreadableDocuments: 3,
      },
      'indexing-unreadable-serving': {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 13789,
        totalCandidates: 13810,
        failedDocuments: 0,
        unreadableDocuments: 3,
        deferredDocuments: 18,
      },
      missing: {
        state: 'idle',
        readiness: 'preparing',
        indexedDocuments: 0,
        totalCandidates: 0,
        failedDocuments: 0,
        service: false,
      },
      'reindex-ready': {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 4000,
        totalCandidates: 4000,
        failedDocuments: 0,
        action: 'ready',
      },
      'reindex-indexing': {
        state: 'building',
        readiness: 'preparing',
        indexedDocuments: 1500,
        totalCandidates: 4000,
        failedDocuments: 0,
        action: 'indexing',
      },
      'reindex-failure': {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 4000,
        totalCandidates: 4000,
        failedDocuments: 0,
        action: 'failure',
      },
      'reindex-missing': {
        state: 'idle',
        readiness: 'preparing',
        indexedDocuments: 0,
        totalCandidates: 0,
        failedDocuments: 0,
        service: false,
        action: 'missing',
      },
      'update-pending': {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 3700,
        totalCandidates: 4000,
        failedDocuments: 0,
        action: 'update',
      },
      'update-failure': {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 3700,
        totalCandidates: 4000,
        failedDocuments: 0,
        action: 'update-failure',
      },
      paused: {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 3700,
        totalCandidates: 4000,
        failedDocuments: 0,
        deferredDocuments: 300,
        paused: true,
        pauseControls: true,
      },
      unreadable: {
        state: 'ready',
        readiness: 'ready',
        indexedDocuments: 3997,
        totalCandidates: 4000,
        failedDocuments: 0,
        unreadableDocuments: 3,
      },
    }[mode];
    if (!scenarios) throw Error('알 수 없는 합성 인덱스 상태');
    const previewUnreadable = [
      { path: 'Examples/Broken.md', reason: 'corrupt' },
      { path: 'Examples/Diagram.png', reason: 'binary' },
      { path: 'Examples/Legacy.dat', reason: 'unsupported' },
    ];
    const status = {
      state: scenarios.state,
      indexedDocuments: scenarios.indexedDocuments,
      indexedPassages: scenarios.indexedDocuments * 2,
      failedDocuments: scenarios.failedDocuments,
      unreadableDocuments: scenarios.unreadableDocuments ?? 0,
      totalCandidates: scenarios.totalCandidates,
      lastError: scenarios.lastError ?? null,
      lastErrorStage: scenarios.lastErrorStage ?? null,
      lastInitializeMs: null,
      lastSyncMs: null,
      restoreDecision: 'none',
      snapshotBytes: null,
      deferredDocuments: scenarios.deferredDocuments ?? 0,
      paused: scenarios.paused ?? false,
      active:
        scenarios.state === 'loading' ||
        scenarios.state === 'building' ||
        (scenarios.deferredDocuments ?? 0) > 0,
    };
    let rebuilds = 0;
    let syncs = 0;
    let initCalls = 0;
    let pauseCalls = 0;
    let resumeCalls = 0;
    const hasService = scenarios.service !== false;
    const service = hasService
      ? {
          getStatus: () => ({ ...status }),
          syncNow: async () => {
            syncs++;
            if (scenarios.action === 'update-failure') {
              throw Error(
                lang === 'en' ? 'synthetic index update failure' : '합성 색인 업데이트 실패',
              );
            }
            status.indexedDocuments = status.totalCandidates;
            status.failedDocuments = 0;
            status.deferredDocuments = 0;
            status.lastError = null;
            status.lastErrorStage = null;
          },
          rebuild: async () => {
            rebuilds++;
            if (scenarios.action === 'failure') {
              throw Error(lang === 'en' ? 'synthetic reindex failure' : '합성 재색인 실패');
            }
            status.state = 'ready';
            status.indexedDocuments = status.totalCandidates;
            status.failedDocuments = 0;
            status.deferredDocuments = 0;
            status.lastError = null;
            status.lastErrorStage = null;
          },
        }
      : null;
    Object.assign(plugin, {
      getLexicalIndexService: () => service,
      getRetrievalReadiness: () => scenarios.readiness,
      isSearchIndexing: () =>
        status.state === 'loading' || status.state === 'building' || status.deferredDocuments > 0,
      isSearchIndexingPaused: () => status.paused,
      pauseSearchIndexing: () => {
        if (status.paused) return false;
        status.paused = true;
        pauseCalls++;
        plugin.refreshBus.emit('rag', { status: 'success' });
        return true;
      },
      resumeSearchIndexing: () => {
        if (!status.paused) return false;
        status.paused = false;
        resumeCalls++;
        plugin.refreshBus.emit('rag', { status: 'success' });
        return true;
      },
      getUnreadableIndexDocuments: () =>
        status.unreadableDocuments > 0 ? previewUnreadable : [],
      getSearchRuntimeState: () => {
        const current = service?.getStatus() ?? null;
        const indexed = current?.indexedDocuments ?? 0;
        const failed = current?.failedDocuments ?? 0;
        return {
          searchStatus: service
            ? {
                totalCandidates: current?.totalCandidates ?? indexed,
                indexedDocuments: indexed,
                failedDocuments: failed,
                unreadableDocuments: current?.unreadableDocuments ?? 0,
                deferredDocuments: current?.deferredDocuments ?? 0,
                lastError: current?.lastError ?? null,
                lastErrorStage: current?.lastErrorStage ?? null,
                lastCalculatedAt: Date.now(),
              }
            : null,
          hasIndexer: Boolean(service),
          lastInitError: current?.lastError ?? null,
          lastInitSkippedReason: null,
          initRunning: status.state === 'loading' || status.state === 'building',
        };
      },
      ensureSearchRuntimeInitialized: async () => false,
      initSearchIndex: async () => {
        initCalls++;
      },
      getSearchIndexingProgressSummary: () => {
        const current = service?.getStatus() ?? null;
        if (!current) return null;
        const activity =
          current.state === 'failed'
            ? 'failed'
            : current.paused
              ? 'paused'
              : current.state === 'building'
                ? 'indexing'
                : current.state === 'ready' && current.deferredDocuments > 0
                  ? 'indexing'
                  : current.state === 'loading' || current.state === 'idle'
                    ? 'preparing'
                    : null;
        if (!activity) return null;
        const base = {
          activity,
          completedFiles: current.indexedDocuments,
          totalFiles: current.totalCandidates,
          totalFilesKnown: current.totalCandidates > 0,
          failedFiles: current.failedDocuments,
          unreadableFiles: current.unreadableDocuments ?? 0,
          searchAvailable: current.state === 'ready',
          error: activity === 'failed' ? current.lastError : null,
          failureStage: activity === 'failed' ? current.lastErrorStage : null,
        };
        if (activity === 'failed') {
          return {
            ...base,
            elapsedMs: base.totalFilesKnown ? 42_000 : 1200,
            etaRemainingMs: null,
            etaConfidence: null,
            etaReason: base.totalFilesKnown ? null : 'unknown-total',
            filesPerSecond: null,
          };
        }
        if (activity === 'preparing') {
          return {
            ...base,
            elapsedMs: 1500,
            etaRemainingMs: null,
            etaConfidence: null,
            etaReason: base.totalFilesKnown ? 'collecting' : 'unknown-total',
            filesPerSecond: null,
          };
        }
        if (activity === 'paused') {
          return {
            ...base,
            elapsedMs: null,
            etaRemainingMs: null,
            etaConfidence: null,
            etaReason: null,
            filesPerSecond: null,
          };
        }
        return {
          ...base,
          elapsedMs: 42_000,
          etaRemainingMs: 126_000,
          etaConfidence: 'initial',
          etaReason: null,
          filesPerSecond: 3.3,
        };
      },
    });
    prepareSettingsPlugin(plugin);
    const tab = await mountSettingsTab({ app, plugin, params, lang, tabName: 'rag' });
    const root = tab.containerEl;
    checkSettingsIndex = async () => {
      const shellChecks = await checkSettingsScreen({ root, tabName: 'rag', params });
      const checks = [];
      const check = (condition, name) => {
        if (!condition) throw Error(`설정 인덱스 검수 실패: ${name}`);
        checks.push(name);
      };
      const body = tab.searchStatusBody;
      check(Boolean(body), '실제 설정 상태 본문');
      const readBand = () => {
        const band = body.querySelector('.superpower-inside-status-band');
        return {
          band,
          headline:
            band?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '',
          meta: band?.querySelector('.superpower-inside-status-band-meta')?.textContent ?? '',
          detail: band?.querySelector('.superpower-inside-status-band-detail')?.textContent ?? '',
          tone:
            ['neutral', 'success', 'warning', 'danger'].find((tone) =>
              band?.classList.contains(`is-${tone}`),
            ) ?? '',
        };
      };
      const metaFor = (current) => {
        if (!current) return `${formatNumber(0)} / ${formatNumber(0)}`;
        const unreadable = current.unreadableDocuments ?? 0;
        const indexableTotal =
          unreadable > 0
            ? Math.max(0, current.totalCandidates - unreadable)
            : current.totalCandidates;
        return `${formatNumber(current.indexedDocuments)} / ${formatNumber(indexableTotal)}`;
      };
      const expectedBand = () => {
        const current = service?.getStatus() ?? null;
        const meta = metaFor(current);
        const summary = plugin.getSearchIndexingProgressSummary?.() ?? null;
        const etaRow = summary
          ? getSearchIndexingProgressDisplay(summary).rows.find((row) => row.key === 'eta')
          : null;
        const etaObserved =
          summary?.activity === 'indexing' &&
          typeof summary.etaRemainingMs === 'number' &&
          Number.isFinite(summary.etaRemainingMs) &&
          summary.etaRemainingMs >= 0;
        const appendEta = (value) =>
          etaRow && etaObserved
            ? [value, `${etaRow.label}: ${etaRow.value}`].filter(Boolean).join(' · ')
            : value;
        if (current?.paused) {
          return {
            headline: t('searchSharedPaused'),
            detail:
              current.state === 'ready' && current.indexedDocuments > 0
                ? t('searchSharedPausedServingDetail')
                : t('searchSharedPausedUnavailableDetail'),
            tone: 'neutral',
            meta,
          };
        }
        if (scenarios.readiness === 'degraded') {
          return {
            headline: t('chatReadinessSearchNotReady'),
            detail: current
              ? formatSearchFailureSummary(
                  current.lastErrorStage,
                  current.lastError ? formatUserFacingDetail(current.lastError) : null,
                )
              : t('chatReadinessSearchNotReadyDetail'),
            tone: 'danger',
            meta,
          };
        }
        if (scenarios.readiness === 'preparing') {
          return {
            headline: t('chatReadinessSearchIndexing'),
            detail: appendEta(t('chatReadinessSearchIndexingDetail')),
            tone: 'neutral',
            meta,
          };
        }
        if (!current) {
          return {
            headline: t('overviewBeforeCalculation'),
            detail: t('overviewSearchNotCalculatedDetail'),
            tone: 'warning',
            meta,
          };
        }
        if (current.totalCandidates === 0) {
          return {
            headline: t('overviewNoTargets'),
            detail: t('overviewNoIndexingTargetFiles'),
            tone: 'warning',
            meta,
          };
        }
        if (current.failedDocuments > 0) {
          return {
            headline: t('overviewCheckRequired'),
            detail: t('overviewSearchFailedDetail', { count: current.failedDocuments }),
            tone: 'warning',
            meta,
          };
        }
        const unreadable = current.unreadableDocuments ?? 0;
        const pending = Math.max(
          current.deferredDocuments ?? 0,
          Math.max(
            0,
            current.totalCandidates -
              current.indexedDocuments -
              current.failedDocuments -
              unreadable,
          ),
        );
        const upToDate =
          current.totalCandidates > 0 &&
          current.indexedDocuments + unreadable === current.totalCandidates &&
          current.failedDocuments === 0 &&
          (current.deferredDocuments ?? 0) === 0;
        if (unreadable > 0 && current.failedDocuments === 0 && pending === 0 && upToDate) {
          return {
            headline: t('searchOverviewReady'),
            detail: t('searchSharedUnreadableDetail', { count: unreadable }),
            tone: 'success',
            meta,
          };
        }
        if (pending > 0) {
          return {
            headline: t('searchIndexingInProgress'),
            detail: appendEta(t('searchSharedServingDetail')),
            tone: 'neutral',
            meta,
          };
        }
        if (!upToDate) {
          return {
            headline: t('overviewCheckRequired'),
            detail: t('overviewSearchCheckDetail', {
              indexed: current.indexedDocuments,
              total: Math.max(0, current.totalCandidates - unreadable),
            }),
            tone: 'warning',
            meta,
          };
        }
        return { headline: t('searchOverviewReady'), detail: '', tone: 'success', meta };
      };
      const state = readBand();
      check(state.band !== null, '상태 밴드 DOM');
      checkStatusBandLayout({ root, band: state.band, check });
      const expected = expectedBand();
      check(state.headline === expected.headline, '준비 상태 라벨');
      check(state.meta === expected.meta, '문서 수 포맷');
      check(state.detail === expected.detail, '상태 상세');
      check(state.tone === expected.tone, '준비 상태 톤');
      const activePanel = root.querySelector('.superpower-inside-tab-panel.is-active');
      check(
        Boolean(activePanel?.querySelector('.superpower-inside-search-settings-workspace')),
        '검색 설정 작업 영역',
      );
      check(
        activePanel?.querySelectorAll('.superpower-inside-status-band').length === 1,
        '상태 밴드 하나',
      );
      const searchSections = [
        ...(activePanel?.querySelectorAll('.superpower-inside-search-settings-section') ?? []),
      ];
      check(
        searchSections.length === 1 &&
          searchSections[0]?.querySelector('.superpower-inside-section-title')?.textContent?.trim() ===
            t('searchFoundationTitle'),
        '단일 검색 설정 섹션',
      );
      check(
        Boolean(searchSections[0]?.querySelector('.superpower-inside-section-icon svg')),
        '검색 설정 섹션 아이콘',
      );
      check(
        !searchSections[0]?.querySelector('.superpower-inside-section-description'),
        '반복 섹션 설명 없음',
      );
      const scopeRoot = searchSections[0]?.querySelector('.superpower-inside-search-scope');
      const scopeButton = scopeRoot?.querySelector('.superpower-inside-disclosure-button');
      check(
        Boolean(scopeButton) &&
          (scopeButton?.textContent ?? '').includes(t('settingsScopeSummary')) &&
          scopeButton?.getAttribute('aria-expanded') === 'false',
        '범위와 제외 disclosure',
      );
      const scopePanelId = scopeButton?.getAttribute('aria-controls') ?? '';
      const scopePanel = scopePanelId
        ? searchSections[0]?.querySelector(`#${CSS.escape(scopePanelId)}`)
        : null;
      check(
        Boolean(scopePanel) &&
          scopePanel?.classList.contains('superpower-inside-search-scope-panel') &&
          scopePanel?.classList.contains('is-collapsed'),
        '범위와 제외 패널 기본 접힘',
      );
      check(
        !activePanel?.querySelector('[class*="superpower-inside-rag-"]'),
        '레거시 검색 설정 클래스 없음',
      );
      check(
        activePanel?.querySelectorAll('.setting-item').length === 0,
        '검색 탭 프리미티브 행 사용',
      );
      const reindexButton = tab.reindexAllButton;
      const updateButton = tab.updateIndexButton;
      const pauseButton = tab.pauseIndexButton;
      check(Boolean(pauseButton), '일시정지 버튼 DOM');
      const pausedState = status.paused === true;
      const pauseVisible = plugin.isSearchIndexing() || pausedState;
      check(pauseButton.hidden === !pauseVisible, '일시정지 버튼 표시 조건');
      if (pauseVisible) {
        const pauseLabel = pausedState ? t('searchIndexResume') : t('searchIndexPause');
        const pauseIcon = pausedState ? 'play' : 'pause';
        check(
          pauseButton.disabled === !hasService &&
            pauseButton.title === (hasService ? '' : t('searchIndexerNotInitializedBase')),
          '일시정지 버튼 disabled·사유',
        );
        check(
          pauseButton.querySelector('.superpower-inside-button-label')?.textContent ===
            pauseLabel &&
            pauseButton.dataset.icon === pauseIcon &&
            pauseButton.getAttribute('aria-label') === pauseLabel,
          '일시정지·재개 버튼 label·icon',
        );
        if (!pauseButton.disabled) {
          pauseButton.focus();
          check(document.activeElement === pauseButton, '일시정지 버튼 키보드 focus');
          pauseButton.blur();
        }
      } else {
        check(
          pauseButton.disabled === true && pauseButton.title === '',
          '숨긴 일시정지 버튼 비활성',
        );
      }
      check(
        Boolean(updateButton) && updateButton.textContent === t('searchIndexUpdate'),
        '변경 사항 업데이트 버튼',
      );
      check(
        Boolean(reindexButton) && reindexButton.textContent === t('settingsAuto169'),
        '전체 재인덱싱 버튼',
      );
      check(
        updateButton.classList.contains('superpower-inside-button') &&
          updateButton.classList.contains('is-primary'),
        '색인 업데이트 primary 행동',
      );
      check(
        reindexButton.classList.contains('superpower-inside-button') &&
          (reindexButton.classList.contains('is-secondary') ||
            reindexButton.classList.contains('is-ghost')),
        '전체 재인덱싱 보조 행동',
      );
      check(
        activePanel.querySelectorAll('.superpower-inside-button.is-primary').length === 1,
        '구역 primary 행동 최대 1개',
      );
      const indexing =
        status.state === 'loading' ||
        status.state === 'building' ||
        (status.deferredDocuments ?? 0) > 0;
      const blocked = indexing || pausedState || !hasService;
      check(
        updateButton.disabled === blocked && reindexButton.disabled === blocked,
        '색인 버튼 disabled 계약',
      );
      const expectedReason = pausedState
        ? t('searchIndexPausedReason')
        : indexing
          ? t('searchAutoUpdateAlreadyRunning')
          : !hasService
            ? t('searchIndexerNotInitializedBase')
            : '';
      check(
        (updateButton.title ?? '') === expectedReason &&
          (reindexButton.title ?? '') === expectedReason,
        '색인 버튼 비활성 사유',
      );
      const reasonEl = body.querySelector('.superpower-inside-status-band-reason');
      check(
        (reasonEl?.textContent ?? '') === expectedReason &&
          (reasonEl?.hidden ?? true) === !expectedReason,
        '재색인 비활성 사유 표시',
      );
      if (pauseVisible && (status.unreadableDocuments ?? 0) > 0) {
        const bandEl = readBand().band;
        const visibleActionButtons = [
          ...(bandEl?.querySelectorAll(
            '.superpower-inside-status-band-action > button',
          ) ?? []),
        ].filter((button) => !button.hidden && button.getClientRects().length > 0);
        check(
          visibleActionButtons.length === 3 &&
            visibleActionButtons.includes(updateButton) &&
            visibleActionButtons.includes(reindexButton) &&
            visibleActionButtons.includes(pauseButton),
          '상태 밴드 행동 버튼 3개 표시',
        );
        const reasonRect = reasonEl?.getBoundingClientRect();
        const bandRect = bandEl?.getBoundingClientRect();
        check(
          Boolean(bandEl) &&
            Boolean(reasonRect && bandRect) &&
            reasonRect.width > 0 &&
            reasonRect.height > 0 &&
            reasonRect.left >= bandRect.left - 1 &&
            reasonRect.right <= bandRect.right + 1 &&
            (reasonEl?.scrollWidth ?? 0) <= (reasonEl?.clientWidth ?? 0) + 1,
          '상태 밴드 사유 표시·범위·잘림 없음',
        );
      }
      const checkActionInFlight = (name) => {
        const inFlightReason = t('searchAutoUpdateAlreadyRunning');
        check(
          updateButton.disabled &&
            reindexButton.disabled &&
            updateButton.title === inFlightReason &&
            reindexButton.title === inFlightReason &&
            (reasonEl?.textContent ?? '') === inFlightReason &&
            (reasonEl?.hidden ?? true) === false,
          name,
        );
      };
      check(rebuilds === 0 && syncs === 0 && initCalls === 0, '자동 색인 작업 없음');
      if (!blocked) {
        updateButton.focus();
        check(document.activeElement === updateButton, '업데이트 버튼 키보드 focus');
        reindexButton.focus();
        check(document.activeElement === reindexButton, '재인덱싱 버튼 키보드 focus');
      }
      const beforeUpdateButton = updateButton;
      const beforeReindexButton = reindexButton;
      if (scenarios.pauseControls) {
        check(pausedState === true && pauseVisible, '합성 일시정지 초기 상태');
        const pausedBand = readBand();
        check(
          pausedBand.headline === t('searchSharedPaused') &&
            pausedBand.tone === 'neutral' &&
            pausedBand.detail === t('searchSharedPausedServingDetail'),
          '일시정지 상태 밴드',
        );
        check(
          pauseButton.getAttribute('aria-label') === t('searchIndexResume') &&
            pauseButton.dataset.icon === 'play',
          '초기 재개 버튼 라벨·icon',
        );
        pauseButton.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(status.paused === false && resumeCalls === 1, '재개 호출·상태 반영');
        check(
          pauseButton.dataset.icon === 'pause' &&
            pauseButton.getAttribute('aria-label') === t('searchIndexPause'),
          '재개 후 일시정지 버튼 전환',
        );
        const resumed = readBand();
        check(
          resumed.headline === t('searchIndexingInProgress') &&
            resumed.tone === 'neutral' &&
            resumed.meta === metaFor(status),
          '재개 후 상태 밴드 갱신',
        );
        check(
          updateButton.disabled === true &&
            reindexButton.disabled === true &&
            (updateButton.title ?? '') === t('searchAutoUpdateAlreadyRunning') &&
            (reasonEl?.hidden ?? true) === false,
          '재개 후 색인 작업 중 버튼 비활성·사유',
        );
        pauseButton.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(status.paused === true && pauseCalls === 1, '일시정지 호출·상태 반영');
        check(
          pauseButton.dataset.icon === 'play' &&
            pauseButton.getAttribute('aria-label') === t('searchIndexResume') &&
            (updateButton.title ?? '') === t('searchIndexPausedReason') &&
            (reasonEl?.textContent ?? '') === t('searchIndexPausedReason'),
          '다시 일시정지 상태 반영',
        );
        const pausedAgain = readBand();
        check(
          pausedAgain.headline === t('searchSharedPaused') &&
            pausedAgain.tone === 'neutral' &&
            pausedAgain.detail === t('searchSharedPausedServingDetail'),
          '일시정지 복귀 밴드',
        );
      }
      if (scenarios.action === 'ready' || scenarios.action === 'failure') {
        reindexButton.click();
        checkActionInFlight('전체 재인덱싱 진행 중 두 버튼 비활성·사유 표시');
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(rebuilds === 1 && syncs === 0, '명시적 전체 재구축 호출');
        check(initCalls === 0, '서비스 존재 시 init 우회 없음');
        check(
          tab.reindexAllButton === beforeReindexButton &&
            reindexButton.isConnected &&
            tab.updateIndexButton === beforeUpdateButton,
          '재구축 후 버튼 유지',
        );
        if (scenarios.action === 'failure') {
          check(!reindexButton.disabled && !updateButton.disabled, '실패 후 버튼 다시 활성');
          check(
            document
              .querySelector('.notice-container')
              ?.textContent.includes(t('userFacingErrorOperationFailed')) ?? false,
            '재색인 실패 안내',
          );
        } else {
          check(
            status.state === 'ready' && status.indexedDocuments === status.totalCandidates,
            '재구축 결과 반영',
          );
          check(
            !reindexButton.disabled &&
              !updateButton.disabled &&
              (reasonEl?.hidden ?? false) === true,
            '재구축 후 버튼 활성·사유 숨김',
          );
          const after = readBand();
          const afterExpected = expectedBand();
          check(
            after.meta === afterExpected.meta,
            '재구축 후 상태 수치 갱신',
          );
          check(
            after.headline === afterExpected.headline && after.detail === afterExpected.detail,
            '재구축 후 상태 문구 갱신',
          );
        }
      } else if (scenarios.action === 'update' || scenarios.action === 'update-failure') {
        updateButton.click();
        checkActionInFlight('업데이트 진행 중 두 버튼 비활성·사유 표시');
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(syncs === 1 && rebuilds === 0, '명시적 증분 업데이트 호출');
        check(initCalls === 0, '서비스 존재 시 init 우회 없음');
        check(
          tab.updateIndexButton === beforeUpdateButton &&
            updateButton.isConnected &&
            tab.reindexAllButton === beforeReindexButton,
          '업데이트 후 버튼 유지',
        );
        if (scenarios.action === 'update-failure') {
          check(!updateButton.disabled && !reindexButton.disabled, '실패 후 버튼 다시 활성');
          check(
            document
              .querySelector('.notice-container')
              ?.textContent.includes(t('userFacingErrorOperationFailed')) ?? false,
            '업데이트 실패 안내',
          );
        } else {
          check(
            status.state === 'ready' && status.indexedDocuments === status.totalCandidates,
            '증분 업데이트 결과 반영',
          );
          check(
            !updateButton.disabled &&
              !reindexButton.disabled &&
              (reasonEl?.hidden ?? false) === true,
            '업데이트 후 버튼 활성·사유 숨김',
          );
          const after = readBand();
          const afterExpected = expectedBand();
          check(
            after.meta === afterExpected.meta,
            '업데이트 후 상태 수치 갱신',
          );
          check(
            after.headline === afterExpected.headline &&
              after.detail === afterExpected.detail &&
              after.tone === afterExpected.tone,
            '업데이트 후 상태 문구 갱신',
          );
        }
      } else {
        if (blocked) {
          updateButton.click();
          reindexButton.click();
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          check(syncs === 0 && rebuilds === 0 && initCalls === 0, '비활성·실행 중 클릭 차단');
        }
        const focusable = !blocked;
        if (focusable) updateButton.focus();
        if (hasService && status.totalCandidates > 0) {
          const indexableTotal = Math.max(
            0,
            status.totalCandidates - (status.unreadableDocuments ?? 0),
          );
          status.indexedDocuments = Math.min(status.indexedDocuments + 1, indexableTotal);
        }
        tab.updateSearchIndexingProgress();
        check(
          tab.updateIndexButton === beforeUpdateButton &&
            tab.reindexAllButton === beforeReindexButton,
          '상태 갱신 후 버튼 DOM 유지',
        );
        if (focusable)
          check(document.activeElement === beforeUpdateButton, '상태 갱신 후 focus 유지');
        const refreshed = readBand();
        const refreshedExpected = expectedBand();
        check(
          refreshed.meta === refreshedExpected.meta,
          '상태 갱신 수치 반영',
        );
        check(
          refreshed.headline === refreshedExpected.headline &&
            refreshed.detail === refreshedExpected.detail &&
            refreshed.tone === refreshedExpected.tone,
          '상태 갱신 문구 반영',
        );
      }
      const unreadable = status.unreadableDocuments ?? 0;
      const unreadableRow = body.querySelector('.superpower-inside-status-band-unreadable');
      const unreadableSummary = body.querySelector(
        '.superpower-inside-status-band-unreadable-summary',
      );
      const unreadableButton = body.querySelector(
        '.superpower-inside-status-band-unreadable-button',
      );
      if (unreadable > 0) {
        check(
          Boolean(unreadableRow) &&
            unreadableRow.hidden === false &&
            unreadableSummary?.textContent === t('unreadableFilesCount', { count: unreadable }) &&
            Boolean(unreadableButton) &&
            unreadableButton.hidden === false &&
            (unreadableButton.textContent ?? '').includes(t('unreadableFilesView')),
          '읽을 수 없는 파일 요약·보기 버튼',
        );
        check(
          unreadableButton.getAttribute('aria-describedby') === unreadableSummary?.id &&
            unreadableButton.getAttribute('aria-label') === t('unreadableFilesView'),
          '읽을 수 없는 파일 요약·버튼 연결',
        );
        const unreadableButtonRect = unreadableButton.getBoundingClientRect();
        const unreadableBandRect = body
          .querySelector('.superpower-inside-status-band')
          ?.getBoundingClientRect();
        check(
          unreadableButtonRect.width >= 24 &&
            unreadableButtonRect.height >= 24 &&
            Boolean(unreadableBandRect) &&
            unreadableButtonRect.left >= unreadableBandRect.left - 1 &&
            unreadableButtonRect.right <= unreadableBandRect.right + 1 &&
            unreadableButton.scrollWidth <= unreadableButton.clientWidth + 1,
          '파일 보기 버튼 범위·잘림 없음',
        );
        unreadableButton.focus();
        check(document.activeElement === unreadableButton, '파일 보기 버튼 키보드 focus');
        unreadableButton.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        const modalContent = document.querySelector('.superpower-inside-unreadable-modal');
        const modalRoot = modalContent?.closest('.modal-container') ?? modalContent?.parentElement;
        check(Boolean(modalContent) && Boolean(modalRoot), '읽을 수 없는 파일 모달 열림');
        check(
          modalRoot?.querySelector('.modal-title')?.textContent === t('unreadableFilesTitle') &&
            Boolean(modalRoot?.querySelector('.modal-close-button, .modal-header-button')),
          '모달 제목·닫기',
        );
        check(
          modalContent?.querySelector('.superpower-inside-unreadable-description')?.textContent ===
            t('unreadableFilesDescription'),
          '모달 설명',
        );
        const sortedUnreadable = [...previewUnreadable].sort((left, right) =>
          left.path.localeCompare(right.path),
        );
        const unreadableRows = [
          ...(modalContent?.querySelectorAll('.superpower-inside-unreadable-row') ?? []),
        ];
        check(unreadableRows.length === sortedUnreadable.length, '정확한 읽을 수 없는 파일 목록');
        check(
          unreadableRows.every((row, index) => {
            const doc = sortedUnreadable[index];
            return (
              row.querySelector('.superpower-inside-unreadable-path')?.textContent === doc.path &&
              row.querySelector('.superpower-inside-unreadable-reason')?.textContent ===
                getUnreadableReasonLabel(doc.reason)
            );
          }),
          '모달 경로·이유 라벨',
        );
        const modalScroll = modalContent?.querySelector('.superpower-inside-unreadable-scroll');
        const modalScrollStyle = modalScroll ? getComputedStyle(modalScroll) : null;
        check(
          modalScroll?.getAttribute('role') === 'region' &&
            modalScroll?.getAttribute('tabindex') === '0' &&
            modalScroll?.getAttribute('aria-label') === t('unreadableFilesListLabel') &&
            (modalScrollStyle?.overflowY === 'auto' || modalScrollStyle?.overflowY === 'scroll') &&
            modalScrollStyle?.maxHeight !== 'none',
          '모달 스크롤 영역',
        );
        const reportButton = modalContent?.querySelector('.superpower-inside-unreadable-report');
        check(
          Boolean(reportButton) &&
            reportButton.classList.contains('superpower-inside-button') &&
            reportButton.classList.contains('is-primary') &&
            reportButton.querySelector('.superpower-inside-button-label')?.textContent ===
              t('unreadableReportCreate'),
          '보고서 만들기 주 행동',
        );
        check(
          modalContent?.querySelector('.superpower-inside-unreadable-error')?.hidden === true &&
            modalContent
              ?.querySelector('.superpower-inside-unreadable-status')
              ?.getAttribute('role') === 'status' &&
            Boolean(document.activeElement && modalRoot?.contains(document.activeElement)),
          '모달 상태·오류 영역·초기 포커스',
        );
        const modalFailures = auditContrast(modalRoot ?? modalContent);
        check(
          modalFailures.length === 0,
          `모달 텍스트 대비 ${modalFailures.length}건${modalFailures.length > 0 ? ` · ${describeContrastFailures(modalFailures)}` : ''}`,
        );
        check(
          modalContent.scrollWidth <= modalContent.clientWidth + 1 &&
            modalRoot.scrollWidth <= modalRoot.clientWidth + 1,
          '모달 가로 넘침 없음',
        );
        const reportPath = `${t('unreadableReportFileName', { count: unreadable })}.md`;
        reportButton.click();
        await new Promise((resolve) => window.setTimeout(resolve, 450));
        const createdReport = window.preview.files.get(reportPath);
        check(
          Boolean(createdReport) &&
            createdReport.content === buildUnreadableReport(previewUnreadable),
          '보고서 파일 생성·본문',
        );
        check(
          modalContent.querySelector('.superpower-inside-unreadable-status-text')?.textContent ===
            t('unreadableReportCreated', { path: reportPath }),
          '생성 경로 상태 표시',
        );
        const openReportButton = modalContent.querySelector('.superpower-inside-unreadable-open');
        check(
          openReportButton?.hidden === false && document.activeElement === openReportButton,
          '보고서 열기 버튼·포커스',
        );
        openReportButton.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(window.preview.openedPath === reportPath, '보고서 열기');
        if (params.has('openUnreadable')) {
          check(
            Boolean(document.querySelector('.superpower-inside-unreadable-modal')),
            '열린 모달 유지',
          );
        } else {
          modalRoot
            ?.querySelector('.modal-close-button, .modal-header-button')
            ?.click();
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          check(
            !document.querySelector('.superpower-inside-unreadable-modal') &&
              document.activeElement === unreadableButton,
            '모달 닫힘·원래 버튼 포커스 복귀',
          );
          unreadableButton.click();
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          check(
            Boolean(document.querySelector('.superpower-inside-unreadable-modal')),
            '모달 재열림',
          );
          document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          );
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          check(
            !document.querySelector('.superpower-inside-unreadable-modal') &&
              document.activeElement === unreadableButton,
            'Escape 닫힘·포커스 복귀',
          );
        }
      } else {
        check(
          unreadableRow?.hidden === true &&
            unreadableButton?.hidden === true &&
            (unreadableSummary?.textContent ?? '') === '',
          '읽을 수 없는 파일 요약 숨김',
        );
      }
      check(root.scrollWidth <= root.clientWidth + 1, '설정 상태 가로 넘침 없음');
      if (params.has('settingsScope')) {
        const scopeButtonForCheck = [
          ...root.querySelectorAll(
            '.superpower-inside-search-settings-section .superpower-inside-disclosure-button',
          ),
        ].find((button) => button.textContent?.includes(t('settingsScopeSummary')));
        check(Boolean(scopeButtonForCheck), '검색 범위 펼침 제어');
        if (scopeButtonForCheck && scopeButtonForCheck.getAttribute('aria-expanded') !== 'true')
          scopeButtonForCheck.click();
        await new Promise((done) => window.setTimeout(done, 180));
        const expandedPanelId = scopeButtonForCheck?.getAttribute('aria-controls') ?? '';
        const expandedPanel = expandedPanelId
          ? root.querySelector(`#${CSS.escape(expandedPanelId)}`)
          : null;
        check(
          scopeButtonForCheck?.getAttribute('aria-expanded') === 'true' &&
            Boolean(expandedPanel) &&
            !expandedPanel.classList.contains('is-collapsed') &&
            expandedPanel.inert === false,
          '검색 범위 패널 펼침',
        );
        const expandedStyle = expandedPanel ? getComputedStyle(expandedPanel) : null;
        check(
          Boolean(expandedStyle) &&
            expandedStyle.backgroundColor === 'rgba(0, 0, 0, 0)' &&
            expandedStyle.boxShadow === 'none' &&
            expandedPanel.querySelectorAll('.superpower-inside-section').length === 0 &&
            expandedPanel.querySelectorAll('.setting-item').length === 0,
          '검색 범위 평면 패널·중첩 카드 없음',
        );
        const scopeLabels = [
          ...(expandedPanel?.querySelectorAll(
            '.superpower-inside-row-label, .superpower-inside-search-group-title',
          ) ?? []),
        ].map((element) => element.textContent?.trim() ?? '');
        check(
          [
            t('excludePaths'),
            t('excludeChatFolder'),
            t('excludeExts'),
            t('frontmatterExclusions'),
            t('targetFileTypes'),
            t('excludeRecommendations'),
          ].every((label) => scopeLabels.includes(label)),
          '범위와 제외 그룹 라벨',
        );
        check(
          !(expandedPanel?.textContent ?? '').includes(t('settingsAuto181')),
          '반복 제외 그룹 제목 없음',
        );
        check(
          !(expandedPanel?.textContent ?? '').includes(
            `${formatNumber(status.indexedDocuments)} / ${formatNumber(status.totalCandidates)}`,
          ),
          '상태 수치 중복 없음',
        );
        const excludeItems = [...root.querySelectorAll('.superpower-inside-exclude-item')];
        check(excludeItems.length >= 9, '제외 경로·확장자 행 렌더링');
        for (const item of excludeItems) {
          const value = item.querySelector('.superpower-inside-exclude-value');
          const popoverId = value?.getAttribute('aria-describedby') ?? '';
          const popover = document.getElementById(popoverId);
          check(
            value?.getAttribute('tabindex') === '0' &&
              popover?.getAttribute('role') === 'tooltip' &&
              popover.parentElement === document.body,
            '제외 행 지연 호버 팝오버 연결',
          );
          const main = item.querySelector('.superpower-inside-list-row-main');
          const removeButton = item.querySelector('.superpower-inside-exclude-remove');
          check(
            item.classList.contains('superpower-inside-list-row') &&
              main?.tagName === 'DIV' &&
              !main.querySelector('button') &&
              value?.classList.contains('superpower-inside-tooltip-trigger') &&
              Boolean(removeButton?.getAttribute('aria-label')) &&
              Boolean(removeButton?.getAttribute('title')) &&
              Boolean(removeButton?.querySelector('svg')) &&
              removeButton?.parentElement === item,
            '제외 행 프리미티브 구조·독립 제거 제어',
          );
        }
        const pngItem = excludeItems.find(
          (item) => item.querySelector('.superpower-inside-exclude-value')?.textContent === 'png',
        );
        const pngValue = pngItem?.querySelector('.superpower-inside-exclude-value');
        const pngPopover = document.getElementById(
          pngValue?.getAttribute('aria-describedby') ?? '',
        );
        check(Boolean(pngValue && pngPopover), '제외 확장자 팝오버 생성');
        pngValue?.focus();
        check(
          pngPopover?.classList.contains('is-open') === true &&
            pngPopover.querySelector('.superpower-inside-exclude-popover-title')?.textContent ===
              '*.png',
          '제외 확장자 키보드 포커스 열림',
        );
        check(
          Boolean(
            pngPopover?.querySelector(
              '.superpower-inside-tone-status.superpower-inside-exclude-popover-status',
            ),
          ) && !/[○◇]/.test(pngPopover?.textContent ?? ''),
          '제외 팝오버 톤 프리미티브',
        );
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(pngPopover?.classList.contains('is-open') === false, '제외 확장자 Escape 닫힘');
        const typeLabel = root.querySelector(
          '.superpower-inside-file-type-label[tabindex="0"]',
        );
        const typePopover = document.getElementById(
          typeLabel?.getAttribute('aria-describedby') ?? '',
        );
        const typeRow = typeLabel?.closest('.superpower-inside-file-type-row');
        check(
          Boolean(typeLabel && typePopover) &&
            typeRow?.classList.contains('superpower-inside-list-row') === true &&
            typeRow.querySelector('.superpower-inside-list-row-main')?.tagName === 'DIV' &&
            !typeRow.querySelector('.superpower-inside-list-row-main button') &&
            typeLabel.classList.contains('superpower-inside-tooltip-trigger') &&
            typePopover.getAttribute('role') === 'tooltip',
          '파일 형식 요약 행 프리미티브·팝오버 연결',
        );
        typeLabel?.focus();
        check(typePopover?.classList.contains('is-open') === true, '파일 형식 키보드 포커스 열림');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(typePopover?.classList.contains('is-open') === false, '파일 형식 Escape 닫힘');
        for (const row of root.querySelectorAll('.superpower-inside-recommendation-row')) {
          const main = row.querySelector('.superpower-inside-list-row-main');
          const popover = document.getElementById(main?.getAttribute('aria-describedby') ?? '');
          check(
            row.classList.contains('superpower-inside-list-row') &&
              main?.getAttribute('tabindex') === '0' &&
              main?.classList.contains('superpower-inside-tooltip-trigger') &&
              popover?.getAttribute('role') === 'tooltip',
            '제외 추천 행 팝오버 연결',
          );
          const addButton = row.querySelector('.superpower-inside-recommendation-add');
          if (addButton) {
            check(
              addButton.parentElement === row &&
                !main?.contains(addButton) &&
                addButton.classList.contains('superpower-inside-button') &&
                !addButton.classList.contains('is-primary') &&
                Boolean(addButton.getAttribute('aria-label')),
              '제외 추천 독립 추가 제어',
            );
          }
        }
        const frontRows = [
          ...root.querySelectorAll('.superpower-inside-frontmatter-exclusion-path'),
        ];
        check(frontRows.length > 0, 'YAML 제외 문서 행 렌더링');
        for (const row of frontRows) {
          const value = row.querySelector('.superpower-inside-exclude-value[tabindex="0"]');
          const popover = document.getElementById(value?.getAttribute('aria-describedby') ?? '');
          check(
            row.classList.contains('superpower-inside-list-row') &&
              row.querySelector('.superpower-inside-list-row-main')?.tagName === 'DIV' &&
              value?.classList.contains('superpower-inside-tooltip-trigger') &&
              popover?.getAttribute('role') === 'tooltip' &&
              popover.parentElement === document.body,
            'YAML 제외 문서 팝오버 연결',
          );
        }
        const firstFrontValue = frontRows[0]?.querySelector('.superpower-inside-exclude-value');
        const firstFrontPopover = document.getElementById(
          firstFrontValue?.getAttribute('aria-describedby') ?? '',
        );
        firstFrontValue?.focus();
        check(
          firstFrontPopover?.classList.contains('is-open') === true,
          'YAML 제외 문서 키보드 포커스 열림',
        );
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(
          firstFrontPopover?.classList.contains('is-open') === false,
          'YAML 제외 문서 Escape 닫힘',
        );
        const scopeContrastFailures = auditContrast(root);
        check(
          scopeContrastFailures.length === 0,
          `스코프 텍스트 대비 ${scopeContrastFailures.length}건${scopeContrastFailures.length > 0 ? ` · ${describeContrastFailures(scopeContrastFailures)}` : ''}`,
        );
        check(root.scrollWidth <= root.clientWidth + 1, '스코프 펼침 가로 넘침 없음');
        pngValue?.focus();
        const pngRect = pngPopover?.getBoundingClientRect();
        check(
          Boolean(pngRect) &&
            pngPopover?.classList.contains('is-open') === true &&
            pngRect.left >= -1 &&
            pngRect.right <= window.innerWidth + 1 &&
            pngRect.top >= -1 &&
            pngRect.bottom <= window.innerHeight + 1,
          '팝오버 뷰포트 clamp',
        );
      }
      tab.updateIndexButton?.blur();
      tab.reindexAllButton?.blur();
      return [...shellChecks, ...checks];
    };
  } else if (params.has('settings')) {
    const requestedTab = params.get('settings') || 'general';
    if (!['general', 'providers', 'rag', 'chat', 'mcp'].includes(requestedTab)) {
      throw Error('알 수 없는 설정 탭: ' + requestedTab);
    }
    const tab = await mountSettingsTab({ app, plugin, params, lang, tabName: requestedTab });
    checkSettingsTab = async () =>
      checkSettingsScreen({ root: tab.containerEl, tabName: requestedTab, params, lang });
  }

  const toolbar = document.getElementById('preview-toolbar');
  toolbar.createSpan({
    text: `Obsidian ${reference.version} · 공식 기본 CSS · 합성 자료 · 외부 요청 차단`,
  });
  for (const [key, label, values, selected] of [
    ['width', '패널 폭', ['320', '420', '520', '800'], String(width)],
    ['theme', '테마', ['light', 'dark'], theme],
    ['lang', '언어', ['ko', 'en'], lang],
    [
      'state',
      '상태',
      ['answer', 'empty', 'blocked', 'running', 'error', 'partial', 'cancelled', 'search'],
      state,
    ],
  ]) {
    const field = toolbar.createEl('label', { text: label });
    const select = field.createEl('select');
    for (const value of values) select.createEl('option', { text: value, value });
    select.value = selected;
    select.addEventListener('change', () => {
      params.set(key, select.value);
      location.search = params.toString();
    });
  }
  const failLabel = toolbar.createEl('label', { text: '저장 실패' });
  const failSave = failLabel.createEl('input', { type: 'checkbox' });
  failSave.checked = window.preview.failSave;
  failSave.addEventListener('change', () => {
    window.preview.failSave = failSave.checked;
  });

  async function checkHost() {
    const checks = [];
    function check(condition, name) {
      if (!condition) throw Error(`검수 실패: ${name}`);
      checks.push(name);
    }
    await document.fonts.ready;
    const button = document.body.createEl('button', { text: '검수', cls: 'preview-calibration' });
    const computed = getComputedStyle(button);
    const expected = reference.measurements[`theme-${theme}`];
    for (const [property, value] of Object.entries(expected))
      check(computed.getPropertyValue(property) === value, `기본 버튼 ${property}`);
    button.remove();
    const component = new Component();
    const eventTarget = new EventTarget();
    let calls = 0;
    component.registerDomEvent(eventTarget, 'change', () => calls++);
    component.unload();
    eventTarget.dispatchEvent(new Event('change'));
    check(calls === 0, '이벤트 해제');
    const trigger = toolbar.createEl('button', { text: '모달 검수' });
    trigger.focus();
    const modal = new Modal(app);
    modal.setTitle('모달 계약');
    const first = modal.contentEl.createEl('input', { attr: { 'aria-label': '첫 입력' } });
    const last = modal.contentEl.createEl('button', { text: '끝 버튼' });
    modal.open();
    await Promise.resolve();
    last.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
    check(
      modal.modalEl.contains(document.activeElement) && document.activeElement !== last,
      '모달 포커스 순환',
    );
    first.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    check(
      !modal.containerEl.isConnected && document.activeElement === trigger,
      'Escape와 포커스 복귀',
    );
    const menu = new Menu();
    let selected = false;
    menu.addItem((item) =>
      item.setTitle('첫 행동').onClick(() => {
        selected = true;
      }),
    );
    menu.addItem((item) => item.setTitle('두 번째 행동').onClick(() => {}));
    menu.showAtPosition({ x: 20, y: 80 });
    menu.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }),
    );
    check(document.activeElement.textContent.includes('두 번째'), '메뉴 키보드 이동');
    menu.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }),
    );
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    check(selected && !menu.element.isConnected, '메뉴 실행·닫기');
    trigger.remove();
    check(document.documentElement.scrollWidth <= window.innerWidth, '전체 가로 넘침 없음');
    const leaf = document.getElementById('preview-leaf');
    if (leaf) check(leaf.scrollWidth <= leaf.clientWidth + 1, '패널 가로 넘침 없음');
    const shell = document.querySelector('.superpower-inside-chat-messages-shell');
    const messages = document.querySelector('.superpower-inside-chat-messages');
    if (shell && messages) {
      check(
        messages.getBoundingClientRect().bottom <= shell.getBoundingClientRect().bottom + 1,
        '답변 스크롤 영역이 입력 영역을 침범하지 않음',
      );
    }
    if (messages) {
      const chatContainer = document.querySelector('.superpower-inside-chat-container');
      if (chatContainer) {
        const expectedGutter = chatContainer.clientWidth <= 420 ? 14 : 20;
        const messagesStyle = getComputedStyle(messages);
        check(
          Math.round(parseFloat(messagesStyle.paddingLeft)) === expectedGutter &&
            Math.round(parseFloat(messagesStyle.paddingRight)) === expectedGutter,
          `메시지 좌우 여백 ${expectedGutter}px`,
        );
        check(messages.scrollWidth <= messages.clientWidth + 1, '메시지 가로 넘침 없음');
      }
      const userBubble = messages.querySelector(
        '.superpower-inside-chat-message-wrapper.user .superpower-inside-chat-bubble.user',
      );
      const assistantBubble = messages.querySelector(
        '.superpower-inside-chat-assistant-response-panel.is-answer .superpower-inside-chat-bubble.assistant',
      );
      if (userBubble) {
        const userStyle = getComputedStyle(userBubble);
        check(
          userStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            userStyle.backgroundColor !== 'transparent',
          '사용자 질문 옅은 면',
        );
      }
      if (assistantBubble) {
        const assistantStyle = getComputedStyle(assistantBubble);
        check(
          assistantStyle.backgroundColor === 'rgba(0, 0, 0, 0)' &&
            assistantStyle.boxShadow === 'none',
          '답변 카드 배경·그림자 없음',
        );
        const fontSize = parseFloat(assistantStyle.fontSize);
        const lineHeight = parseFloat(assistantStyle.lineHeight);
        check(
          Number.isFinite(fontSize) &&
            Number.isFinite(lineHeight) &&
            Math.abs(lineHeight / fontSize - 1.85) < 0.05,
          '답변 본문 줄간격 1.85',
        );
        check(
          assistantBubble.scrollWidth <= assistantBubble.clientWidth + 1,
          '답변 본문 가로 넘침 없음',
        );
        const table = assistantBubble.querySelector('table');
        if (table) {
          const scroll = table.closest('.superpower-inside-table-scroll');
          check(
            Boolean(scroll) &&
              scroll.getAttribute('role') === 'region' &&
              scroll.getAttribute('tabindex') === '0' &&
              scroll.getAttribute('aria-label') === t('markdownTableRegion'),
            '표 가로 스크롤 블록',
          );
          check(getComputedStyle(table).borderCollapse === 'collapse', '표 테두리');
        }
        const codeWrapper = assistantBubble.querySelector('.superpower-inside-code-block-wrapper');
        if (codeWrapper) {
          const copyButton = codeWrapper.querySelector('.superpower-inside-code-copy-btn');
          check(
            copyButton?.classList.contains('superpower-inside-button') === true &&
              copyButton.classList.contains('is-ghost') &&
              Boolean(copyButton.querySelector('.superpower-inside-button-label')?.textContent),
            '코드 복사 프리미티브 버튼',
          );
        }
      }
      if (state === 'answer' || state === 'partial' || state === 'cancelled') {
        const meta = messages.querySelector(
          '.superpower-inside-chat-message-wrapper.assistant .superpower-inside-chat-meta',
        );
        if (meta) {
          const items = meta.querySelector('.superpower-inside-chat-meta-items');
          check(
            Boolean(items) &&
              Boolean(items.querySelector('.superpower-inside-chat-timestamp')) &&
              !items.querySelector('.superpower-inside-chat-role') &&
              !items.querySelector('.superpower-inside-chat-message-status'),
            '완료 응답 메타는 시각만 최소 표시',
          );
        }
      }
      const response = messages.querySelector('.superpower-inside-chat-assistant-response');
      if (response) {
        const tablist = response.querySelector('.superpower-inside-chat-assistant-response-tabs');
        const tabs = tablist ? Array.from(tablist.querySelectorAll('[role="tab"]')) : [];
        const availableTabs = tabs.filter((tab) => !tab.hidden);
        check(
          Boolean(tablist) &&
            tablist.getAttribute('role') === 'tablist' &&
            tablist.classList.contains('superpower-inside-tabs') &&
            Boolean(tablist.getAttribute('aria-label')),
          '응답 탭 tablist 프리미티브',
        );
        if (availableTabs.length > 1) {
          check(tablist?.hidden === false, '응답 탭 바 표시');
          check(
            availableTabs.every((tab) => tab.classList.contains('superpower-inside-tab')) &&
              availableTabs.every((tab) => Boolean(tab.getAttribute('aria-controls'))),
            '응답 탭 프리미티브·aria-controls',
          );
          const selectedTab = availableTabs.find(
            (tab) => tab.getAttribute('aria-selected') === 'true',
          );
          const panels = availableTabs
            .map((tab) => document.getElementById(tab.getAttribute('aria-controls') ?? ''))
            .filter(Boolean);
          check(
            Boolean(selectedTab) &&
              selectedTab.classList.contains('is-active') &&
              selectedTab.tabIndex === 0 &&
              availableTabs
                .filter((tab) => tab !== selectedTab)
                .every((tab) => tab.tabIndex === -1),
            '응답 탭 roving tabindex·선택 표시',
          );
          const visiblePanels = panels.filter((panel) => !panel.hidden);
          check(
            panels.length === availableTabs.length &&
              panels.every(
                (panel) =>
                  panel.getAttribute('role') === 'tabpanel' &&
                  panel.classList.contains('superpower-inside-tab-panel'),
              ) &&
              visiblePanels.length === 1 &&
              visiblePanels[0].id === selectedTab?.getAttribute('aria-controls'),
            '활성 응답 패널 하나',
          );
          if (!response.hidden && selectedTab) {
            const selectedId = selectedTab.id;
            const previousScrollTop = messages.scrollTop;
            selectedTab.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
            );
            const nextTab = availableTabs.find(
              (tab) => tab.getAttribute('aria-selected') === 'true',
            );
            check(
              Boolean(nextTab) && nextTab !== selectedTab && document.activeElement === nextTab,
              '응답 탭 방향키 이동·포커스',
            );
            document.getElementById(selectedId)?.click();
            check(
              document.getElementById(selectedId)?.getAttribute('aria-selected') === 'true',
              '응답 탭 선택 복원',
            );
            messages.scrollTop = previousScrollTop;
          }
        }
        const actions = response.parentElement?.querySelector(
          '.superpower-inside-chat-message-actions',
        );
        if (actions && !actions.hidden) {
          const actionButtons = Array.from(actions.querySelectorAll('button'));
          check(actionButtons.length > 0, '메시지 액션 버튼 존재');
          check(
            actionButtons.every(
              (button) =>
                button.classList.contains('superpower-inside-button') ||
                button.classList.contains('superpower-inside-icon-button') ||
                button.classList.contains('superpower-inside-disclosure-button'),
            ),
            '메시지 액션 프리미티브 버튼',
          );
          check(
            actionButtons.some((button) => button.getAttribute('data-chat-action-id')),
            '메시지 액션 식별자',
          );
          if (state === 'answer' || state === 'partial') {
            check(
              Boolean(
                actions.querySelector(
                  '.superpower-inside-chat-message-action-buttons .superpower-inside-button',
                ),
              ) &&
                Boolean(
                  actions.querySelector(
                    '.superpower-inside-chat-message-more-actions.superpower-inside-icon-button',
                  ),
                ),
              '일반 메시지 ghost·iconButton 액션',
            );
          }
          if (state === 'error') {
            check(
              Boolean(actions.querySelector('.superpower-inside-chat-status-block')) &&
                Boolean(
                  actions.querySelector(
                    '.superpower-inside-chat-error-diagnostics.superpower-inside-disclosure',
                  ),
                ),
              '오류 상태 블록·진단 disclosure',
            );
          }
        }
        const citationCards = Array.from(
          response.querySelectorAll(
            '.superpower-inside-chat-citations .superpower-inside-chat-citation-card',
          ),
        );
        if (citationCards.length > 0) {
          check(
            citationCards.every(
              (card) =>
                card.getAttribute('tabindex') === '0' &&
                Boolean(card.getAttribute('aria-label')) &&
                Boolean(
                  card.querySelector(
                    '.superpower-inside-tone-status.superpower-inside-chat-citation-status',
                  ),
                ) &&
                getComputedStyle(card).backgroundColor === 'rgba(0, 0, 0, 0)',
            ),
            '출처 평면 행·톤 상태',
          );
          check(
            citationCards.every((card) =>
              Array.from(
                card.querySelectorAll('.superpower-inside-chat-citation-actions button'),
              ).every((button) => button.classList.contains('superpower-inside-button')),
            ),
            '출처 행동 프리미티브 버튼',
          );
        }
        const warningsSection = response.querySelector('.superpower-inside-chat-source-warnings');
        if (warningsSection) {
          const repair = warningsSection.querySelector('.superpower-inside-chat-source-repair');
          check(
            Boolean(warningsSection.querySelector('.superpower-inside-list-row')) &&
              warningsSection.textContent?.includes(t('sourceUnverifiedCount', { count: 1 })) !==
                true &&
              (!repair || repair.classList.contains('superpower-inside-button')),
            '출처 경고 행·버튼 프리미티브',
          );
        }
        const diagnostics = response.querySelector('.superpower-inside-answer-diagnostics');
        if (diagnostics) {
          const toggle = diagnostics.querySelector('.superpower-inside-answer-diagnostics-toggle');
          const panelId = toggle?.getAttribute('aria-controls') ?? '';
          const panel = panelId ? document.getElementById(panelId) : null;
          const expanded = toggle?.getAttribute('aria-expanded') === 'true';
          check(
            Boolean(toggle) &&
              toggle.classList.contains('superpower-inside-disclosure-button') &&
              toggle.getAttribute('aria-controls') === panel?.id &&
              Boolean(panel?.classList.contains('superpower-inside-disclosure-panel')) &&
              expanded === params.has('openDiagnostics') &&
              panel.classList.contains('is-collapsed') === !expanded &&
              panel.inert === !expanded,
            '답변 진단 disclosure 접힘·펼침',
          );
          check(
            !expanded || Boolean(panel?.querySelector('.superpower-inside-answer-diagnostics-flow')),
            '답변 진단 내용',
          );
        }
        const previewToggle = response.querySelector(
          '.superpower-inside-chat-citation-preview-toggle',
        );
        if (previewToggle && params.has('openPreview')) {
          const previewPanel = document.getElementById(
            previewToggle.getAttribute('aria-controls') ?? '',
          );
          check(
            previewToggle.getAttribute('aria-expanded') === 'true' &&
              Boolean(previewPanel) &&
              !previewPanel.classList.contains('is-collapsed') &&
              previewPanel.inert === false,
            '출처 인용 미리보기 펼침',
          );
        }
        const boundaryToggle = response.querySelector(
          '.superpower-inside-chat-data-boundary-title',
        );
        if (boundaryToggle) {
          const body = document.getElementById(boundaryToggle.getAttribute('aria-controls') ?? '');
          const expanded = boundaryToggle.getAttribute('aria-expanded') === 'true';
          check(
            boundaryToggle.classList.contains('superpower-inside-disclosure-button') &&
              Boolean(body) &&
              expanded === params.has('openBoundary') &&
              body.classList.contains('is-collapsed') === !expanded,
            '보관 범위 disclosure 상태',
          );
        }
        if (params.has('context')) {
          const attachments = response.querySelectorAll(
            '.superpower-inside-chat-context-attachments .superpower-inside-chat-context-chip',
          );
          check(attachments.length === 2, '컨텍스트 첨부 칩');
          check(
            Array.from(attachments).every((chip) => getComputedStyle(chip).whiteSpace !== 'nowrap'),
            '첨부 칩 줄바꿈 허용',
          );
          const budget = response.querySelector('.superpower-inside-chat-context-budget.truncated');
          check(
            Boolean(budget) &&
              Boolean(
                budget.querySelector(
                  '.superpower-inside-chat-context-budget-truncated.superpower-inside-tone-status',
                ),
              ),
            '컨텍스트 예산 축약 톤 상태',
          );
          check(
            budget?.querySelector('.superpower-inside-chat-context-budget-usage')?.textContent ===
              t('contextBudgetItemsPrepared', {
                count: 2,
                itemLabel: t('contextItemPlural'),
              }),
            '컨텍스트 예산 문구 언어',
          );
          const discoveryToggle = response.querySelector('.superpower-inside-chat-discovery-toggle');
          const discoveryExpanded = params.has('openDiscovery');
          const discoveryPanel = document.getElementById(
            discoveryToggle?.getAttribute('aria-controls') ?? '',
          );
          const discoveryGroups = response.querySelectorAll(
            '.superpower-inside-chat-discovery-group',
          );
          const discoveryOpenButtons = response.querySelectorAll(
            '.superpower-inside-chat-discovery-open',
          );
          check(
            Boolean(discoveryToggle) &&
              discoveryToggle.classList.contains('superpower-inside-disclosure-button') &&
              discoveryToggle.getAttribute('aria-expanded') === String(discoveryExpanded) &&
              Boolean(discoveryPanel) &&
              discoveryPanel.classList.contains('superpower-inside-chat-citations-content') &&
              discoveryPanel.classList.contains('is-collapsed') === !discoveryExpanded,
            discoveryExpanded
              ? '검색 일치 disclosure 펼침'
              : '검색 일치 disclosure 기본 접힘',
          );
          check(
            discoveryExpanded
              ? discoveryGroups.length === 1 &&
                  discoveryGroups[0].querySelector('.superpower-inside-chat-discovery-summary')
                    ?.textContent.includes('3') === true &&
                  discoveryGroups[0].querySelector('.superpower-inside-chat-discovery-path-count')
                    ?.textContent.includes('/ 3') === true &&
                  discoveryOpenButtons.length === 1
              : discoveryGroups.length === 0 && discoveryOpenButtons.length === 0,
            discoveryExpanded ? '검색 일치 펼침 목록' : '검색 일치 접힘 지연 렌더',
          );
        }
        if (params.has('tools')) {
          const groups = response.querySelectorAll(
            '.superpower-inside-tool-call-group:not(.placeholder)',
          );
          check(groups.length === 3, '도구 호출 행 렌더');
          check(
            Array.from(groups).every(
              (group) =>
                Boolean(
                  group.querySelector(
                    '.superpower-inside-tool-call-status.superpower-inside-tone-status',
                  ),
                ) &&
                Boolean(
                  group
                    .querySelector('.superpower-inside-tool-call-details-summary')
                    ?.getAttribute('aria-controls'),
                ) &&
                Boolean(group.querySelector('.superpower-inside-tool-call-details-content')),
            ),
            '도구 호출 상태·세부정보 프리미티브',
          );
          const approve = response.querySelector('.superpower-inside-tool-call-approve');
          check(
            Boolean(approve) &&
              approve.classList.contains('superpower-inside-button') &&
              approve.classList.contains('is-secondary') &&
              Boolean(approve.getAttribute('aria-label')),
            '도구 승인 버튼 프리미티브',
          );
        }
        if (params.has('question')) {
          const questionCard = response.querySelector('.superpower-inside-chat-question-card');
          const submit = questionCard?.querySelector('.superpower-inside-chat-question-submit');
          const textarea = questionCard?.querySelector(
            '.superpower-inside-chat-question-free-text',
          );
          const label =
            textarea?.id && response
              ? response.querySelector(`label[for="${CSS.escape(textarea.id)}"]`)
              : null;
          check(
            Boolean(questionCard) &&
              submit?.classList.contains('superpower-inside-button') === true &&
              submit.classList.contains('is-primary'),
            '질문 카드 주 행동 버튼',
          );
          check(
            Boolean(label) &&
              label.textContent.trim().length > 0 &&
              textarea?.hasAttribute('placeholder') === false,
            '질문 자유 입력 라벨 연결',
          );
        }
        if (params.has('collapse')) {
          check(response.hidden === true, '응답 접기 상태');
          const collapseButton = messages.querySelector(
            '.superpower-inside-chat-response-collapse',
          );
          check(
            collapseButton?.getAttribute('aria-expanded') === 'false' &&
              collapseButton.getAttribute('aria-controls') === response.id &&
              Boolean(collapseButton.getAttribute('aria-label')),
            '응답 접기 제어 aria',
          );
        }
      }
    }
    window.preview.checks = checks;
    document.getElementById('preview-result').textContent =
      state === 'search'
        ? `호스트 계약 ${checks.length}개 통과 · ${reference.cssSha256.slice(0, 12)} · 합성 검색 결과`
        : `호스트 계약 ${checks.length}개 통과 · ${reference.cssSha256.slice(0, 12)} · 임의 Markdown은 일반 텍스트, 합성 답변은 실제 Obsidian 렌더 결과`;
    return checks;
  }
  window.preview.checkHost = checkHost;
  toolbar.createEl('button', { text: '호스트 계약 검사' }).addEventListener('click', () => {
    void checkHost().catch(reportFailure);
  });
  async function checkSearch() {
    const checks = [];
    function check(condition, name) {
      if (!condition) throw Error(`검수 실패: ${name}`);
      checks.push(name);
    }
    const root = document.querySelector('.superpower-inside-search-container');
    check(Boolean(root), '검색 화면 컨테이너');
    const form = root.querySelector('.superpower-inside-search-form');
    check(form?.getAttribute('role') === 'search', '검색 폼 role');
    const input = root.querySelector('.superpower-inside-search-input');
    check(input?.getAttribute('aria-label') === t('searchQueryLabel'), '검색 입력 라벨');
    const runButton = root.querySelector('.superpower-inside-search-run');
    check(
      runButton?.classList.contains('superpower-inside-button') === true &&
        runButton.classList.contains('is-primary') &&
        runButton.getAttribute('type') === 'submit',
      '검색 주 행동 primary 제출 버튼',
    );
    const list = root.querySelector('.superpower-inside-search-results');
    check(list?.getAttribute('role') === 'list', '결과 목록 role');
    check(
      list?.getAttribute('aria-label') === t('searchResultsListLabel') &&
        list?.getAttribute('aria-description') === t('searchResultOpenHint'),
      '결과 목록 접근성 라벨·키보드 도움말',
    );
    const filterToggle = root.querySelector('.superpower-inside-search-filter-toggle');
    const filters = root.querySelector('.superpower-inside-search-filters');
    check(
      Boolean(filterToggle) &&
        filterToggle.getAttribute('aria-controls') === filters?.id &&
        Boolean(filterToggle.querySelector('svg')),
      '필터 토글 아이콘·aria-controls',
    );
    if (params.has('openFilters')) {
      check(
        filterToggle?.getAttribute('aria-expanded') === 'true' &&
          filters?.classList.contains('superpower-inside-hidden') === false &&
          filters?.inert === false,
        '필터 펼침 상태',
      );
      const fields = [...root.querySelectorAll('.superpower-inside-search-filter-field')];
      check(fields.length === 4, '필터 필드 4개');
      check(
        fields.every((field) => {
          const label = field.querySelector('.superpower-inside-search-filter-label');
          const control = field.querySelector('input, select');
          return (
            Boolean(label?.textContent.trim()) &&
            Boolean(control) &&
            field.scrollWidth <= field.clientWidth + 1 &&
            control.scrollWidth <= control.clientWidth + 1
          );
        }),
        '필터 라벨·제어 넘침 없음',
      );
    } else {
      check(
        filterToggle?.getAttribute('aria-expanded') === 'false' &&
          filters?.classList.contains('superpower-inside-hidden') === true &&
          filters?.inert === true,
        '필터 기본 접힘',
      );
    }
    const status = root.querySelector('.superpower-inside-search-status');
    const headline =
      status?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '';
    const statusMetaEl = status?.querySelector('.superpower-inside-status-band-meta');
    const statusMeta = statusMetaEl?.textContent ?? '';
    const statusTone = (tone) => status?.classList.contains(`is-${tone}`) === true;
    const diagnostics = root.querySelector('.superpower-inside-search-diagnostics');
    const diagnosticsToggle = diagnostics?.querySelector(
      '.superpower-inside-disclosure-button',
    );
    const diagnosticsPanelId = diagnosticsToggle?.getAttribute('aria-controls') ?? '';
    const diagnosticsPanel = diagnosticsPanelId
      ? document.getElementById(diagnosticsPanelId)
      : null;
    const diagnosticsCollapsed =
      Boolean(diagnostics) &&
      !diagnostics.classList.contains('superpower-inside-hidden') &&
      diagnosticsToggle?.getAttribute('aria-expanded') === 'false' &&
      diagnosticsPanel?.classList.contains('is-collapsed') === true &&
      diagnosticsPanel?.inert === true;
    const diagnosticsExpanded =
      Boolean(diagnostics) &&
      !diagnostics.classList.contains('superpower-inside-hidden') &&
      diagnosticsToggle?.getAttribute('aria-expanded') === 'true' &&
      diagnosticsPanel?.classList.contains('is-collapsed') === false &&
      diagnosticsPanel?.inert === false;
    if (params.has('unavailable')) {
      check(headline === t('searchStatusUnavailable'), '엔진 사용 불가 상태');
      check(statusTone('danger'), '엔진 사용 불가 오류 톤');
    } else if (params.has('fail')) {
      check(
        headline.startsWith(t('searchStatusFailed', { message: '' }).split(':')[0]),
        '검색 실패 상태',
      );
      check(statusTone('danger'), '검색 실패 오류 톤');
    } else if (params.has('stale')) {
      check(
        headline === t('searchStatusStaleNoResults', { count: formatNumber(1) }),
        '오래된 색인 상태',
      );
      check(statusTone('warning'), '오래된 색인 경고 표시');
    } else if (params.has('empty')) {
      check(headline === t('searchStatusEmpty'), '빈 결과 상태');
      check(statusTone('warning'), '빈 결과 경고 표시');
      check(
        statusMeta.includes(t('searchStatusEmptyReason', { reason: 'no-candidate' })) &&
          statusMetaEl?.hidden === false,
        '빈 결과 사유',
      );
    } else {
      const passages = root.querySelectorAll('.superpower-inside-search-passage');
      check(passages.length === 2, '결과 구절 렌더');
      check(passages[0].querySelector('mark')?.textContent.length > 0, '강조 구간 표시');
      check(root.querySelectorAll('.superpower-inside-search-path').length === 2, '파일별 그룹');
      check(
        headline ===
          t('searchStatusResults', {
            count: formatNumber(2),
            documents: formatNumber(2),
          }),
        '결과 요약 상태',
      );
      check(statusTone('neutral'), '결과 상태 중립 톤');
      if (params.has('other')) {
        check(
          statusMeta.includes(
            t('searchStatusOtherInterpretations', { paths: 'Examples/Search-Daily.md' }),
          ) && statusMetaEl?.hidden === false,
          '대체 해석 안내',
        );
      }
      check(
        !passages[0].textContent.includes(t('searchResultSignals', { signals: 'phrase' })) &&
          !passages[1].textContent.includes(t('searchResultSignals', { signals: 'lexical' })),
        '구절 신호는 진단으로 이동',
      );
      input.focus();
      root.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      check(document.activeElement === passages[1], '키보드 결과 이동');
      passages[1].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      check(window.preview.openedPath === 'Examples/Search-Daily.md', '결과에서 문서 열기');
      check(window.preview.openedLine === 11, '원문 줄 위치 전달');
    }
    if (params.has('unavailable') || params.has('fail')) {
      check(
        diagnostics?.classList.contains('superpower-inside-hidden') === true,
        '응답 없는 상태의 진단 숨김',
      );
    } else {
      check(
        params.has('openDiagnostics') ? diagnosticsExpanded : diagnosticsCollapsed,
        params.has('openDiagnostics') ? '진단 펼침 상태' : '진단 기본 접힘',
      );
      const diagnosticText = diagnosticsPanel?.textContent ?? '';
      check(
        diagnosticText.includes(t('searchDiagnosticTokens')) &&
          diagnosticText.includes(t('searchDiagnosticCoverage')) &&
          diagnosticText.includes(t('searchScoreNotice')),
        '접힘 진단 상세 내용',
      );
      check(
        !root
          .querySelector('.superpower-inside-search-status')
          ?.textContent.includes(t('searchScoreNotice')),
        '면책 문구 상시 노출 없음',
      );
    }
    check(document.documentElement.scrollWidth <= window.innerWidth, '전체 가로 넘침 없음');
    check(root.scrollWidth <= root.clientWidth + 1, '검색 패널 가로 넘침 없음');
    return checks;
  }

  function previewMetrics() {
    const leaf = document.getElementById('preview-leaf');
    return JSON.stringify({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      leafClient: leaf?.clientWidth ?? null,
      leafScroll: leaf?.scrollWidth ?? null,
    });
  }
  async function checkAll() {
    const host = await checkHost();
    if (params.has('picker')) {
      const modal = await mountProviderPicker({ app });
      const picker = await checkProviderPicker({ modal });
      window.preview.checks = [...host, ...picker];
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 프로바이더 선택 ${picker.length}개 통과 · 합성 연결 목록`;
      return;
    }
    if (checkSettingsTab) {
      const settingsChecks = await checkSettingsTab();
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 설정 화면 ${settingsChecks.length}개 통과 · 합성 설정 상태`;
      return;
    }
    if (checkSettingsIndex) {
      const settingsChecks = await checkSettingsIndex();
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 설정 인덱스 ${settingsChecks.length}개 통과 · 합성 설정 상태`;
      return;
    }
    if (progressSummary) {
      const progress = await checkIndexingProgress({
        container: document.getElementById('preview-leaf'),
        summary: progressSummary,
        expanded: params.has('expanded'),
        update: (summary) => {
          progressSummary = summary;
          plugin.refreshBus.emit('rag', { status: 'partial' });
        },
      });
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 공유 진행 ${progress.length}개 통과 · 합성 색인 상태`;
      return;
    }
    if (quotaPreview) {
      const quota = await quotaPreview.check();
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 한도·인터벌 ${quota.length}개 통과 · 합성 응답`;
      return;
    }
    if (state === 'search') {
      const search = await checkSearch();
      window.preview.checks = [...host, ...search];
      const result = document.getElementById('preview-result');
      result.dataset.failed = 'false';
      result.dataset.metrics = previewMetrics();
      result.textContent = `기본 스타일·호스트 ${host.length}개 / 검색 화면 ${search.length}개 통과 · Obsidian ${reference.version} · ${reference.cssSha256.slice(0, 12)}`;
      return;
    }
    const product = await checkProduct({
      app,
      files,
      reference,
      lang,
      preview: window.preview,
      toolbar,
    });
    window.preview.checks = [...host, ...product];
    const result = document.getElementById('preview-result');
    result.dataset.failed = 'false';
    result.dataset.metrics = previewMetrics();
    result.textContent = `기본 스타일·호스트 ${host.length}개 / 실제 저장 계약 ${product.length}개 통과 · Obsidian ${reference.version} · ${reference.cssSha256.slice(0, 12)}`;
  }
  toolbar.createEl('button', { text: '제품 계약 검사' }).addEventListener('click', () => {
    void checkAll().catch(reportFailure);
  });
  window.addEventListener('error', (event) => reportFailure(event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => reportFailure(event.reason));
  document.getElementById('preview-result').textContent =
    state === 'search'
      ? '제품 SearchView 실행 중. 색인 엔진은 합성 결과이며 LLM을 호출하지 않습니다.'
      : '제품 ChatView·출처 패널·저장 모달 실행 중. 검색·LLM·디스크 저장은 모의 환경입니다.';
  if (params.has('check')) await checkAll();
}
void start().catch(reportFailure);
