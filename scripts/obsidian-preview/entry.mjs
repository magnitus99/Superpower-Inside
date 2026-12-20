import { ChatView } from '../../src/chat/view';
import { SearchView } from '../../src/search/view';
import { DEFAULT_SETTINGS, SuperpowerInsideSettingTab } from '../../src/settings';
import { RefreshBus } from '../../src/utils/refresh-bus';
import { setLanguage, t, formatNumber } from '../../src/i18n';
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
import { checkSettingsScreen, mountSettingsTab, prepareSettingsPlugin } from './settings.mjs';
import { checkProviderPicker, mountProviderPicker } from './picker.mjs';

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
  const plugin = {
    app,
    manifest: { id: 'superpower-inside' },
    settings,
    logger,
    refreshBus: new RefreshBus(),
    mcpRegistry: null,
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
    if (!params.has('idle')) await window.preview.runSearch();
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
    view.addMessage('assistant', reference.markdown[lang], undefined, undefined, {
      status: state === 'running' ? 'streaming' : state === 'error' ? 'error' : 'complete',
      turnStage:
        state === 'running' ? 'streaming-answer' : state === 'error' ? 'error' : 'complete',
      errorKind: state === 'error' ? 'network' : undefined,
      errorMessage: state === 'error' ? '합성 네트워크 오류' : undefined,
      stopReason: state === 'cancelled' ? 'cancelled' : undefined,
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
        state === 'partial'
          ? [
              {
                id: 'limited',
                kind: 'unverified-source',
                label: '일부 자료 미확인',
                detail: '합성 시나리오에서 확인 범위를 제한했습니다.',
              },
            ]
          : undefined,
    });
    if (state === 'running') view.setLoading(true);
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
    }[mode];
    if (!scenarios) throw Error('알 수 없는 합성 인덱스 상태');
    const status = {
      state: scenarios.state,
      indexedDocuments: scenarios.indexedDocuments,
      indexedPassages: scenarios.indexedDocuments * 2,
      failedDocuments: scenarios.failedDocuments,
      totalCandidates: scenarios.totalCandidates,
      lastError: scenarios.lastError ?? null,
      lastErrorStage: scenarios.lastErrorStage ?? null,
      lastInitializeMs: null,
      lastSyncMs: null,
      restoreDecision: 'none',
      snapshotBytes: null,
      deferredDocuments: scenarios.deferredDocuments ?? 0,
    };
    let rebuilds = 0;
    let initCalls = 0;
    const hasService = scenarios.service !== false;
    const service = hasService
      ? {
          getStatus: () => ({ ...status }),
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
        const band = body.querySelector('.superpower-inside-settings-band');
        return {
          band,
          headline:
            band?.querySelector('.superpower-inside-settings-band-headline')?.textContent ?? '',
          meta: band?.querySelector('.superpower-inside-settings-band-meta')?.textContent ?? '',
          detail: band?.querySelector('.superpower-inside-settings-band-detail')?.textContent ?? '',
          tone:
            ['neutral', 'success', 'warning', 'danger'].find((tone) =>
              band?.classList.contains(`is-${tone}`),
            ) ?? '',
        };
      };
      const expectedBand = () => {
        const current = service?.getStatus() ?? null;
        const summary = plugin.getSearchIndexingProgressSummary?.() ?? null;
        const etaRow = summary
          ? getSearchIndexingProgressDisplay(summary).rows.find((row) => row.key === 'eta')
          : null;
        const appendEta = (value) =>
          etaRow && summary?.activity === 'indexing'
            ? [value, `${etaRow.label}: ${etaRow.value}`].filter(Boolean).join(' · ')
            : value;
        if (scenarios.readiness === 'degraded') {
          return {
            headline: t('chatReadinessSearchNotReady'),
            detail: current
              ? formatSearchFailureSummary(current.lastErrorStage, current.lastError)
              : t('chatReadinessSearchNotReadyDetail'),
            tone: 'danger',
          };
        }
        if (scenarios.readiness === 'preparing') {
          return {
            headline: t('chatReadinessSearchIndexing'),
            detail: appendEta(t('chatReadinessSearchIndexingDetail')),
            tone: 'neutral',
          };
        }
        if (!current) {
          return {
            headline: t('overviewBeforeCalculation'),
            detail: t('overviewSearchNotCalculatedDetail'),
            tone: 'warning',
          };
        }
        if (current.totalCandidates === 0) {
          return {
            headline: t('overviewNoTargets'),
            detail: t('overviewNoIndexingTargetFiles'),
            tone: 'warning',
          };
        }
        if (current.failedDocuments > 0) {
          return {
            headline: t('overviewCheckRequired'),
            detail: t('overviewSearchFailedDetail', { count: current.failedDocuments }),
            tone: 'warning',
          };
        }
        const pending = Math.max(
          current.deferredDocuments ?? 0,
          Math.max(0, current.totalCandidates - current.indexedDocuments - current.failedDocuments),
        );
        if (pending > 0) {
          return {
            headline: t('searchIndexingInProgress'),
            detail: appendEta(t('searchSharedServingDetail')),
            tone: 'neutral',
          };
        }
        if (current.indexedDocuments !== current.totalCandidates) {
          return {
            headline: t('overviewCheckRequired'),
            detail: t('overviewSearchCheckDetail', {
              indexed: current.indexedDocuments,
              total: current.totalCandidates,
            }),
            tone: 'warning',
          };
        }
        return { headline: t('searchOverviewReady'), detail: '', tone: 'success' };
      };
      const state = readBand();
      check(state.band !== null, '상태 밴드 DOM');
      const expected = expectedBand();
      check(state.headline === expected.headline, '준비 상태 라벨');
      check(
        state.meta ===
          `${formatNumber(status.indexedDocuments)} / ${formatNumber(status.totalCandidates)}`,
        '문서 수 포맷',
      );
      check(state.detail === expected.detail, '상태 상세');
      check(state.tone === expected.tone, '준비 상태 톤');
      const button = tab.reindexAllButton;
      check(
        Boolean(button) && button.textContent === t('settingsAuto169'),
        '단일 전체 재인덱싱 버튼',
      );
      const indexing =
        status.state === 'loading' ||
        status.state === 'building' ||
        (status.deferredDocuments ?? 0) > 0;
      const blocked = indexing || !hasService;
      check(button.disabled === blocked, '재색인 버튼 disabled 계약');
      const expectedReason = indexing
        ? t('searchAutoUpdateAlreadyRunning')
        : !hasService
          ? t('searchIndexerNotInitializedBase')
          : '';
      check((button.title ?? '') === expectedReason, '재색인 버튼 사유');
      const reasonEl = body.querySelector('.superpower-inside-settings-band-reason');
      check(
        (reasonEl?.textContent ?? '') === expectedReason &&
          (reasonEl?.hidden ?? true) === !expectedReason,
        '재색인 비활성 사유 표시',
      );
      check(rebuilds === 0 && initCalls === 0, '자동 재인덱싱 없음');
      if (!blocked) {
        button.focus();
        check(document.activeElement === button, '재색인 버튼 키보드 focus');
      }
      const beforeButton = button;
      if (scenarios.action === 'ready' || scenarios.action === 'failure') {
        button.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        check(rebuilds === 1, '명시적 전체 재구축 호출');
        check(initCalls === 0, '서비스 존재 시 init 우회 없음');
        check(button === beforeButton && button.isConnected, '재구축 후 버튼 유지');
        if (scenarios.action === 'failure') {
          check(!button.disabled, '실패 후 버튼 다시 활성');
          check(
            document
              .querySelector('.notice-container')
              ?.textContent.includes(
                lang === 'en' ? 'synthetic reindex failure' : '합성 재색인 실패',
              ) ?? false,
            '재색인 실패 안내',
          );
        } else {
          check(
            status.state === 'ready' && status.indexedDocuments === status.totalCandidates,
            '재구축 결과 반영',
          );
          const after = readBand();
          const afterExpected = expectedBand();
          check(
            after.meta ===
              `${formatNumber(status.indexedDocuments)} / ${formatNumber(status.totalCandidates)}`,
            '재구축 후 상태 수치 갱신',
          );
          check(
            after.headline === afterExpected.headline && after.detail === afterExpected.detail,
            '재구축 후 상태 문구 갱신',
          );
        }
      } else {
        if (blocked) {
          button.click();
          await new Promise((resolve) => window.setTimeout(resolve, 0));
          check(rebuilds === 0 && initCalls === 0, '비활성·실행 중 클릭 차단');
        }
        const focusable = !blocked;
        if (focusable) button.focus();
        if (hasService && status.totalCandidates > 0) {
          status.indexedDocuments = Math.min(status.indexedDocuments + 1, status.totalCandidates);
        }
        tab.updateSearchIndexingProgress();
        check(tab.reindexAllButton === beforeButton, '상태 갱신 후 버튼 DOM 유지');
        if (focusable) check(document.activeElement === beforeButton, '상태 갱신 후 focus 유지');
        const refreshed = readBand();
        const refreshedExpected = expectedBand();
        check(
          refreshed.meta ===
            `${formatNumber(status.indexedDocuments)} / ${formatNumber(status.totalCandidates)}`,
          '상태 갱신 수치 반영',
        );
        check(
          refreshed.headline === refreshedExpected.headline &&
            refreshed.detail === refreshedExpected.detail &&
            refreshed.tone === refreshedExpected.tone,
          '상태 갱신 문구 반영',
        );
      }
      check(root.scrollWidth <= root.clientWidth + 1, '설정 상태 가로 넘침 없음');
      if (params.has('settingsScope')) {
        const scopeButton = [
          ...root.querySelectorAll(
            '.superpower-inside-rag-foundation-section .superpower-inside-settings-disclosure-button',
          ),
        ].find((button) => button.textContent?.includes(t('settingsScopeSummary')));
        check(Boolean(scopeButton), '검색 범위 펼침 제어');
        if (scopeButton && scopeButton.getAttribute('aria-expanded') !== 'true')
          scopeButton.click();
        await new Promise((done) => window.setTimeout(done, 180));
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
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(pngPopover?.classList.contains('is-open') === false, '제외 확장자 Escape 닫힘');
        const typeLabel = root.querySelector(
          '.superpower-inside-rag-file-type-label[tabindex="0"]',
        );
        const typePopover = document.getElementById(
          typeLabel?.getAttribute('aria-describedby') ?? '',
        );
        check(Boolean(typeLabel && typePopover), '파일 형식 요약 행 팝오버 연결');
        typeLabel?.focus();
        check(typePopover?.classList.contains('is-open') === true, '파일 형식 키보드 포커스 열림');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        check(typePopover?.classList.contains('is-open') === false, '파일 형식 Escape 닫힘');
        const frontRows = [
          ...root.querySelectorAll('.superpower-inside-frontmatter-exclusion-path'),
        ];
        check(frontRows.length > 0, 'YAML 제외 문서 행 렌더링');
        for (const row of frontRows) {
          const value = row.querySelector('[tabindex="0"]');
          const popover = document.getElementById(value?.getAttribute('aria-describedby') ?? '');
          check(popover?.getAttribute('role') === 'tooltip', 'YAML 제외 문서 팝오버 연결');
        }
        pngValue?.focus();
      }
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
    const input = root.querySelector('.superpower-inside-search-input');
    check(input?.getAttribute('aria-label') === t('searchQueryLabel'), '검색 입력 라벨');
    check(
      root.querySelector('.superpower-inside-search-results')?.getAttribute('role') === 'list',
      '결과 목록 role',
    );
    check(
      root
        .querySelector('.superpower-inside-search-filters')
        ?.hasClass('superpower-inside-hidden') === true,
      '필터 기본 접힘',
    );
    if (params.has('unavailable')) {
      check(
        root.querySelector('.superpower-inside-search-status')?.textContent ===
          t('searchStatusUnavailable'),
        '엔진 사용 불가 상태',
      );
    } else if (params.has('fail')) {
      check(
        root
          .querySelector('.superpower-inside-search-status')
          ?.textContent.startsWith(t('searchStatusFailed', { message: '' }).split(':')[0]),
        '검색 실패 상태',
      );
    } else if (params.has('stale')) {
      check(
        root.querySelector('.superpower-inside-search-status')?.textContent ===
          t('searchStatusStaleNoResults', { count: 1 }),
        '오래된 색인 상태',
      );
      check(
        root.querySelector('.superpower-inside-search-status')?.hasClass('is-warning') === true,
        '오래된 색인 경고 표시',
      );
    } else if (params.has('empty')) {
      check(
        root.querySelector('.superpower-inside-search-status')?.textContent ===
          t('searchStatusEmpty'),
        '빈 결과 상태',
      );
      check(
        root.textContent.includes(t('searchStatusEmptyReason', { reason: 'no-candidate' })),
        '빈 결과 사유',
      );
    } else {
      const passages = root.querySelectorAll('.superpower-inside-search-passage');
      check(passages.length === 2, '결과 구절 렌더');
      check(passages[0].querySelector('mark')?.textContent.length > 0, '강조 구간 표시');
      check(root.querySelectorAll('.superpower-inside-search-path').length === 2, '파일별 그룹');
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
    check(document.documentElement.scrollWidth <= window.innerWidth, '전체 가로 넘침 없음');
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
