import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import { Platform, TFile } from 'obsidian';
import { createFakeSecretStorage } from './src/test/secret-storage';
import { RefreshBus } from './src/utils/refresh-bus';
import { DEFAULT_SETTINGS, type MCPServerConfig } from './src/settings';
import { MCP_STATUS_CHANGE_EVENT } from './src/mcp/connection-state';
import { SEARCH_VIEW_TYPE } from './src/search/view';
import { t } from './src/i18n';

const noticeState = vi.hoisted(() => ({ messages: [] as string[] }));
const mcpClientState = vi.hoisted(() => ({ failure: null as Error | null }));

vi.mock('./src/mcp/client', () => ({
  MCPClientManager: class {
    connect(): Promise<void> {
      if (mcpClientState.failure) return Promise.reject(mcpClientState.failure);
      return Promise.resolve();
    }
    disconnect(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

vi.mock('obsidian', () => {
  class MockTFile {
    path = '';
    name = '';
    basename = '';
    extension = 'md';
    stat = { ctime: 0, mtime: 0, size: 0 };
  }
  class MockTFolder {
    path = '';
    name = '';
    children: unknown[] = [];
  }
  class ChainableSetting {
    setName(): this {
      return this;
    }
    setDesc(): this {
      return this;
    }
    addText(): this {
      return this;
    }
    addToggle(): this {
      return this;
    }
    addButton(): this {
      return this;
    }
    addDropdown(): this {
      return this;
    }
    addSlider(): this {
      return this;
    }
  }

  return {
    App: class {},
    Component: class {},
    Editor: class {},
    ItemView: class {},
    MarkdownRenderer: { renderMarkdown: vi.fn() },
    Menu: class {},
    Modal: class {},
    Notice: class {
      constructor(message?: unknown) {
        if (message !== undefined) noticeState.messages.push(String(message));
      }
    },
    Platform: { isDesktopApp: true },
    Plugin: class {
      saveData(): Promise<void> {
        return Promise.resolve();
      }
    },
    PluginSettingTab: class {},
    Setting: ChainableSetting,
    TFile: MockTFile,
    TFolder: MockTFolder,
    WorkspaceLeaf: class {},
    getLanguage: () => 'en',
    normalizePath: (path: string) => path.replace(/\\/gu, '/'),
    requestUrl: vi.fn(),
    getAllTags: () => [],
    parseYaml: () => ({}),
    getFrontMatterInfo: (content: string) => {
      const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(content);
      return { exists: match !== null, frontmatter: match?.[1] ?? '' };
    },
    setIcon: vi.fn(),
  };
});

type AppOptions = {
  localSettings?: unknown;
  legacyDataExists?: boolean;
  pluginDataDirExists?: boolean;
  files?: readonly TFile[];
  contents?: ReadonlyMap<string, string>;
  secrets?: Record<string, string>;
};

function createApp(options: AppOptions = {}) {
  const vaultName = `synthetic-${crypto.randomUUID()}`;
  const refs: unknown[] = [];
  const files = [...(options.files ?? [])];
  const vault = {
    adapter: {
      exists: vi.fn((path: string) =>
        Promise.resolve(
          path.endsWith('/data.json')
            ? options.legacyDataExists === true
            : path === '.superpower-inside' && options.pluginDataDirExists === true,
        ),
      ),
      stat: vi.fn((path: string) => {
        const file = files.find((candidate) => candidate.path === path);
        return Promise.resolve(
          file
            ? { type: 'file', ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size }
            : null,
        );
      }),
      mkdir: vi.fn(() => Promise.resolve()),
      rmdir: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
      read: vi.fn(() => Promise.resolve('')),
      write: vi.fn(() => Promise.resolve()),
      list: vi.fn(() => Promise.resolve({ files: [] as string[] })),
    },
    getName: () => vaultName,
    getFiles: vi.fn(() => [...files]),
    getMarkdownFiles: vi.fn(() => [...files]),
    getAbstractFileByPath: vi.fn(
      (path: string) => files.find((file) => file.path === path) ?? null,
    ),
    getAllLoadedFiles: vi.fn(() => [...files]),
    cachedRead: vi.fn((file: TFile) => Promise.resolve(options.contents?.get(file.path) ?? '')),
    read: vi.fn((file: TFile) => Promise.resolve(options.contents?.get(file.path) ?? '')),
    readBinary: vi.fn((file: TFile) =>
      Promise.resolve(new TextEncoder().encode(options.contents?.get(file.path) ?? '').buffer),
    ),
    on: vi.fn((event: string, callback: unknown) => {
      const ref = { event, callback };
      refs.push(ref);
      return ref;
    }),
    offref: vi.fn((ref: unknown) => {
      const index = refs.indexOf(ref);
      if (index >= 0) refs.splice(index, 1);
    }),
    trigger: vi.fn((event: string, ...args: unknown[]) => {
      for (const ref of [...refs] as { event: string; callback: (...args: unknown[]) => void }[]) {
        if (ref.event === event) ref.callback(...args);
      }
    }),
    configDir: '.obsidian',
  };
  const metadataRefs: unknown[] = [];
  const metadataCache = {
    getFileCache: vi.fn(() => ({ headings: [], tags: [], frontmatter: {} })),
    on: vi.fn((event: string, callback: unknown) => {
      const ref = { event, callback };
      metadataRefs.push(ref);
      return ref;
    }),
    offref: vi.fn((ref: unknown) => {
      const index = metadataRefs.indexOf(ref);
      if (index >= 0) metadataRefs.splice(index, 1);
    }),
    trigger: vi.fn((event: string, ...args: unknown[]) => {
      for (const ref of [...metadataRefs] as {
        event: string;
        callback: (...args: unknown[]) => void;
      }[]) {
        if (ref.event === event) ref.callback(...args);
      }
    }),
  };

  return {
    loadLocalStorage: vi.fn(() => options.localSettings ?? null),
    saveLocalStorage: vi.fn(),
    secretStorage: createFakeSecretStorage(options.secrets),
    vault,
    metadataCache,
    workspace: { layoutReady: true, trigger: vi.fn(), getActiveFile: vi.fn(() => null) },
  };
}

async function createPlugin(options: AppOptions = {}) {
  const { default: PluginClass } = await import('./main.ts');
  const app = createApp(options);
  const plugin = Object.create(PluginClass.prototype) as InstanceType<typeof PluginClass>;
  Object.assign(plugin, {
    app,
    manifest: { id: 'superpower-inside', version: '0.0.0' },
    settings: structuredClone(DEFAULT_SETTINGS),
    refreshBus: new RefreshBus(),
    lexicalStatusUpdatedAt: 1,
    unloaded: false,
    searchResetInProgress: false,
    mcpRetryTimers: new Map(),
    loadData: vi.fn(() => Promise.resolve(null)),
    saveData: vi.fn(() => Promise.resolve()),
  });
  return { plugin, app };
}

function createSyntheticFile(path: string, content: string): TFile {
  const name = path.split('/').at(-1) ?? path;
  const extension = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  const TFileCtor = TFile as unknown as new () => TFile;
  return Object.assign(new TFileCtor(), {
    path,
    name,
    basename: extension ? name.slice(0, -(extension.length + 1)) : name,
    extension,
    stat: { ctime: 1, mtime: 1, size: content.length },
  });
}

describe('SuperpowerInsidePlugin lexical index path', () => {
  it('initSearchIndex는 단일 lexical 색인을 준비하고 준비 상태와 스냅샷을 갱신한다', async () => {
    const content = '# Balance\n\nBalance keeps maintenance predictable.\n';
    const file = createSyntheticFile('Notes/Balance.md', content);
    const { plugin, app } = await createPlugin({
      files: [file],
      contents: new Map([[file.path, content]]),
    });
    try {
      expect(plugin.getRetrievalReadiness()).toBe('preparing');
      expect(plugin.isSearchIndexing()).toBe(false);

      await plugin.initSearchIndex();
      const service = plugin.getLexicalIndexService();
      expect(service).not.toBeNull();
      expect(await service!.whenReady()).toBe(true);

      expect(plugin.getRetrievalReadiness()).toBe('ready');
      expect(plugin.isSearchIndexing()).toBe(false);
      expect(plugin.isIndexing()).toBe(false);
      const snapshot = plugin.getSearchStatusSnapshot();
      expect(snapshot.readiness).toBe('ready');
      expect(snapshot.keywordIndex).toBe('ready');
      expect(snapshot.searchStatus?.indexedDocuments).toBe(1);
      expect(snapshot.searchStatus?.failedDocuments).toBe(0);
      expect(snapshot.searchStatus?.deferredDocuments).toBe(0);
      expect(snapshot.searchStatus).not.toHaveProperty('excludedDocuments');
      expect(snapshot.indexing).toBeNull();
      expect(plugin.getSearchRuntimeState()).toMatchObject({
        hasIndexer: true,
        lastInitError: null,
      });
      expect(app.vault.on).toHaveBeenCalledWith('create', expect.any(Function));
      expect(app.vault.on).toHaveBeenCalledWith('modify', expect.any(Function));
      expect(app.vault.on).toHaveBeenCalledWith('delete', expect.any(Function));
      expect(app.vault.on).toHaveBeenCalledWith('rename', expect.any(Function));
      expect(app.metadataCache.on).toHaveBeenCalledWith('changed', expect.any(Function));
      expect(Object.getOwnPropertyNames(plugin)).not.toContain('vectorStore');
      expect(Object.getOwnPropertyNames(plugin)).not.toContain('searchEngine');
      expect(Object.getOwnPropertyNames(plugin)).not.toContain('bm25Index');
    } finally {
      plugin.getLexicalIndexService()?.dispose();
    }
  });

  it('vault 이벤트는 lexical 서비스에 변경 경로를 전달한다', async () => {
    const content = 'Alpha note.\n';
    const file = createSyntheticFile('Notes/Alpha.md', content);
    const { plugin, app } = await createPlugin({
      files: [file],
      contents: new Map([[file.path, content]]),
    });
    try {
      await plugin.initSearchIndex();
      const service = plugin.getLexicalIndexService()!;
      expect(await service.whenReady()).toBe(true);
      const queue = vi.spyOn(service, 'queuePathChange');
      app.vault.trigger('modify', file);
      expect(queue).toHaveBeenCalledWith(file.path);
      app.vault.trigger('rename', file, 'Notes/Old.md');
      expect(queue).toHaveBeenCalledWith('Notes/Old.md');
      expect(queue).toHaveBeenCalledWith(file.path);
    } finally {
      plugin.getLexicalIndexService()?.dispose();
    }
  });

  it('준비 상태 전이는 lexical 상태를 따르고 old RAG 필드를 노출하지 않는다', async () => {
    const { plugin } = await createPlugin();
    const status = (state: string, extra: Record<string, unknown> = {}) => ({
      state,
      indexedDocuments: 0,
      failedDocuments: 0,
      unreadableDocuments: 0,
      totalCandidates: 0,
      deferredDocuments: 0,
      paused: false,
      active: state === 'loading' || state === 'building',
      lastError: null,
      lastErrorStage: null,
      ...extra,
    });
    Object.assign(plugin, {
      lexicalIndexService: {
        getStatus: () => status('loading') as never,
      },
    });
    expect(plugin.getRetrievalReadiness()).toBe('preparing');
    expect(plugin.isSearchIndexing()).toBe(true);
    expect(plugin.isIndexing()).toBe(true);

    Object.assign(plugin, {
      lexicalIndexService: { getStatus: () => status('building') as never },
    });
    expect(plugin.isSearchIndexing()).toBe(true);
    expect(plugin.getSearchStatusSnapshot().keywordIndex).toBe('loading');

    Object.assign(plugin, {
      lexicalIndexService: { getStatus: () => status('failed') as never },
    });
    expect(plugin.getRetrievalReadiness()).toBe('degraded');
    expect(plugin.getSearchStatusSnapshot().keywordIndex).toBe('unavailable');

    Object.assign(plugin, {
      lexicalIndexService: { getStatus: () => status('ready') as never },
    });
    expect(plugin.getRetrievalReadiness()).toBe('ready');
    expect(plugin.isSearchIndexing()).toBe(false);
    expect(plugin.getSearchStatusSnapshot().keywordIndex).toBe('ready');
  });

  it('진행 요약은 ready 대기 문서와 실패 오류·단계를 전달한다', async () => {
    const { plugin } = await createPlugin();
    const baseStatus = {
      state: 'ready',
      indexedDocuments: 3700,
      indexedPassages: 7400,
      failedDocuments: 0,
      unreadableDocuments: 0,
      totalCandidates: 4000,
      lastError: null,
      lastErrorStage: null,
      lastInitializeMs: null,
      lastSyncMs: null,
      restoreDecision: 'snapshot',
      snapshotBytes: null,
      deferredDocuments: 300,
      paused: false,
      active: true,
    };
    Object.assign(plugin, {
      lexicalIndexService: { getStatus: () => baseStatus },
    });
    expect(plugin.isSearchIndexing()).toBe(true);
    expect(plugin.getSearchIndexingProgressSummary()).toEqual({
      activity: 'indexing',
      completedFiles: 3700,
      totalFiles: 4000,
      totalFilesKnown: true,
      failedFiles: 0,
      unreadableFiles: 0,
      searchAvailable: true,
      error: null,
      failureStage: null,
    });
    Object.assign(plugin, {
      lexicalIndexService: {
        getStatus: () => ({
          ...baseStatus,
          elapsedMs: 4000,
          etaRemainingMs: 27_000,
          etaConfidence: 'initial' as const,
          etaReason: null,
          filesPerSecond: 3.3,
        }),
      },
    });
    expect(plugin.getSearchIndexingProgressSummary()).toMatchObject({
      activity: 'indexing',
      elapsedMs: 4000,
      etaRemainingMs: 27_000,
      etaConfidence: 'initial',
      etaReason: null,
      filesPerSecond: 3.3,
    });
    expect(plugin.getSearchRuntimeState().searchStatus).toMatchObject({
      totalCandidates: 4000,
      indexedDocuments: 3700,
      failedDocuments: 0,
      unreadableDocuments: 0,
      deferredDocuments: 300,
      lastError: null,
      lastErrorStage: null,
    });

    Object.assign(plugin, {
      lexicalIndexService: {
        getStatus: () => ({
          ...baseStatus,
          paused: true,
          unreadableDocuments: 2,
        }),
      },
    });
    expect(plugin.isSearchIndexing()).toBe(true);
    expect(plugin.isSearchIndexingPaused()).toBe(true);
    expect(plugin.getSearchIndexingProgressSummary()).toMatchObject({
      activity: 'paused',
      unreadableFiles: 2,
      searchAvailable: true,
    });
    expect(plugin.getSearchRuntimeState().searchStatus).toMatchObject({
      unreadableDocuments: 2,
    });

    Object.assign(plugin, {
      lexicalIndexService: {
        getStatus: () => ({
          ...baseStatus,
          state: 'failed',
          indexedDocuments: 10,
          totalCandidates: 12,
          failedDocuments: 2,
          active: false,
          deferredDocuments: 0,
          lastError: 'lexical-snapshot-failed',
          lastErrorStage: 'indexing',
        }),
      },
    });
    expect(plugin.isSearchIndexing()).toBe(false);
    expect(plugin.getSearchIndexingProgressSummary()).toEqual({
      activity: 'failed',
      completedFiles: 10,
      totalFiles: 12,
      totalFilesKnown: true,
      failedFiles: 2,
      unreadableFiles: 0,
      searchAvailable: false,
      error: 'lexical-snapshot-failed',
      failureStage: 'indexing',
    });
    expect(plugin.getSearchRuntimeState().searchStatus).toMatchObject({
      lastError: 'lexical-snapshot-failed',
      lastErrorStage: 'indexing',
    });

    Object.assign(plugin, {
      lexicalIndexService: {
        getStatus: () => ({
          ...baseStatus,
          deferredDocuments: 0,
          active: false,
          unreadableDocuments: 75,
        }),
      },
    });
    expect(plugin.isSearchIndexing()).toBe(false);
    expect(plugin.getSearchIndexingProgressSummary()).toBeNull();
    expect(plugin.getSearchRuntimeState().searchStatus).toMatchObject({
      indexedDocuments: 3700,
      unreadableDocuments: 75,
      totalCandidates: 4000,
    });
  });

  it('일시정지·재개 명령은 lexical 서비스에 위임하고 읽을 수 없는 파일 목록을 전달한다', async () => {
    const { plugin } = await createPlugin();
    const service = {
      paused: false,
      getStatus() {
        return { paused: this.paused };
      },
      pause: vi.fn(function (this: { paused: boolean }) {
        if (this.paused) return false;
        this.paused = true;
        return true;
      }),
      resume: vi.fn(function (this: { paused: boolean }) {
        if (!this.paused) return false;
        this.paused = false;
        return true;
      }),
      isPaused: vi.fn(function (this: { paused: boolean }) {
        return this.paused;
      }),
      getUnreadableDocuments: vi.fn(() => [
        { path: 'broken.docx', reason: 'corrupt' },
        { path: 'legacy.mkd', reason: 'corrupt-encoding' },
      ]),
    };
    Object.assign(plugin, {
      lexicalIndexService: service,
    });
    const emit = vi.spyOn(plugin.refreshBus, 'emit');
    expect(plugin.isSearchIndexingPaused()).toBe(false);
    expect(plugin.pauseSearchIndexing()).toBe(true);
    expect(plugin.pauseSearchIndexing()).toBe(false);
    expect(plugin.isSearchIndexingPaused()).toBe(true);
    expect(service.pause).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledWith('rag', { status: 'success' });
    expect(plugin.resumeSearchIndexing()).toBe(true);
    expect(plugin.resumeSearchIndexing()).toBe(false);
    expect(plugin.isSearchIndexingPaused()).toBe(false);
    expect(service.resume).toHaveBeenCalledTimes(2);
    expect(plugin.getUnreadableIndexDocuments()).toEqual([
      { path: 'broken.docx', reason: 'corrupt' },
      { path: 'legacy.mkd', reason: 'corrupt-encoding' },
    ]);

    Object.assign(plugin, { lexicalIndexService: null });
    expect(plugin.pauseSearchIndexing()).toBe(false);
    expect(plugin.resumeSearchIndexing()).toBe(false);
    expect(plugin.getUnreadableIndexDocuments()).toEqual([]);
  });

  it('검색 포트는 lexical 서비스 검색을 사용한다', async () => {
    const content = 'Alpha fruit notes.\n';
    const file = createSyntheticFile('Notes/Alpha.md', content);
    const { plugin } = await createPlugin({
      files: [file],
      contents: new Map([[file.path, content]]),
    });
    try {
      await plugin.initSearchIndex();
      const service = plugin.getLexicalIndexService()!;
      expect(await service.whenReady()).toBe(true);
      const port = plugin.getSearchPort();
      expect(port).toBeTypeOf('function');
      const search = vi.spyOn(service, 'search');
      await port!({
        query: 'alpha',
        signal: new AbortController().signal,
        filters: undefined,
      } as Parameters<NonNullable<ReturnType<typeof plugin.getSearchPort>>>[0]);
      expect(search).toHaveBeenCalledOnce();
    } finally {
      plugin.getLexicalIndexService()?.dispose();
    }
  });

  it('reindex 명령은 lexical 서비스의 rebuild를 호출한다', async () => {
    const { plugin } = await createPlugin();
    const commands: Array<{ id: string; callback?: () => Promise<void> }> = [];
    Object.assign(plugin, {
      registerView: vi.fn(),
      addRibbonIcon: vi.fn(),
      addCommand: vi.fn((command: { id: string; callback?: () => Promise<void> }) => {
        commands.push(command);
        return command;
      }),
      addSettingTab: vi.fn(),
      register: vi.fn(() => () => undefined),
      registerInterval: vi.fn(() => 1),
      startPluginUpdateCheck: vi.fn(),
      startDeferredStartupTasks: vi.fn(),
      initMCP: vi.fn(() => Promise.resolve([])),
    });
    await plugin.loadSettings();
    await plugin.onload();
    await plugin.getLexicalIndexService()?.whenReady();
    const command = commands.find((item) => item.id === 'reindex-vault');
    expect(command).toBeDefined();
    const service = plugin.getLexicalIndexService()!;
    expect(service).toBeDefined();
    const rebuild = vi.spyOn(service, 'rebuild').mockResolvedValue(undefined);
    await command!.callback?.();
    expect(rebuild).toHaveBeenCalledOnce();
    plugin.onunload();
  });

  it('resetPluginData는 lexical IndexedDB와 소유 설정을 함께 초기화한다', async () => {
    const content = 'Alpha reset note.\n';
    const file = createSyntheticFile('Notes/Alpha.md', content);
    const { plugin, app } = await createPlugin({
      files: [file],
      contents: new Map([[file.path, content]]),
      pluginDataDirExists: true,
    });
    Object.assign(plugin, {
      initMCP: vi.fn(() => Promise.resolve([])),
      updateChecker: null,
      providerQuota: null,
    });
    await plugin.initSearchIndex();
    const service = plugin.getLexicalIndexService()!;
    expect(await service.whenReady()).toBe(true);
    const dbName = plugin.createIndexedDbName('LexicalIndex');
    expect(await Dexie.exists(dbName)).toBe(true);

    await plugin.resetPluginData();

    expect(plugin.getLexicalIndexService()).toBeNull();
    expect(await Dexie.exists(dbName)).toBe(false);
    expect(app.vault.adapter.rmdir).toHaveBeenCalledWith('.superpower-inside', true);
    expect(plugin.settings.chat.promptLibrary).toContainEqual(
      expect.objectContaining({
        id: 'default-obsidian-knowledge-work',
        source: 'default',
        content: '',
      }),
    );
    expect(plugin.refreshBus.emit).toBeDefined();
  });
});

it('설정 로드 시 data.json의 제외 경로가 stale localStorage 값을 덮고 제거된 RAG 필드는 버린다', async () => {
  const { plugin, app } = await createPlugin({
    localSettings: {
      ...DEFAULT_SETTINGS,
      openai: { ...DEFAULT_SETTINGS.openai, enabled: true, apiKey: 'local-key' },
      rag: {
        ...DEFAULT_SETTINGS.rag,
        excludePaths: ['**/.git', '**/node_modules', '**/.obsidian'],
        autoUpdateEnabled: true,
        enableBM25: true,
      },
    },
  });
  plugin.loadData = vi.fn(() =>
    Promise.resolve({
      rag: {
        ...DEFAULT_SETTINGS.rag,
        excludePaths: ['**/.git', '**/node_modules', '**/.obsidian', '**/.venv', '**/__pycache__'],
        autoUpdateEnabled: false,
        enableBM25: false,
      },
    }),
  );
  await plugin.loadSettings();
  expect(app.loadLocalStorage).toHaveBeenCalledWith('superpower-inside:settings');
  expect(plugin.settings.openai.apiKey).toBe('local-key');
  expect(plugin.settings.rag.excludePaths).toContain('**/__pycache__');
  expect(Object.keys(plugin.settings.rag).sort()).toEqual([
    'excludeChatFolder',
    'excludeExts',
    'excludePaths',
  ]);
});

it('저장된 언어가 없으면 Obsidian 호스트 언어로 빈 기본 프롬프트 항목을 초기화한다', async () => {
  const { t } = await import('./src/i18n');
  const { plugin, app } = await createPlugin({ localSettings: {} });
  await plugin.loadSettings();
  expect(plugin.settings.language).toBe('en');
  expect(plugin.settings.chat.promptLibrary).toContainEqual(
    expect.objectContaining({
      id: 'default-obsidian-knowledge-work',
      source: 'default',
      title: t('promptDefaultTitle'),
      description: t('promptDefaultDescription'),
      content: '',
    }),
  );
  expect(
    plugin.settings.chat.promptLibrary.some((entry) =>
      /[가-힣]/u.test(entry.title + (entry.description ?? '') + entry.content),
    ),
  ).toBe(false);
  expect(app.saveLocalStorage).toBeDefined();
});

it.each([
  [undefined, 30],
  [null, 30],
  ['60', 30],
  [0, 10],
  [12.5, 30],
  [60, 60],
  [99999, 3600],
])('전역 한도 조회 주기는 저장값 %s를 %s초로 정규화한다', async (saved, expected) => {
  const { plugin } = await createPlugin({
    localSettings: { ...DEFAULT_SETTINGS, quotaCheckIntervalSeconds: saved },
  });
  await plugin.loadSettings();
  expect(plugin.settings.quotaCheckIntervalSeconds).toBe(expected);
});

it('한도 갱신 이벤트는 연결 ID를 보존하고 비활성을 부분 실패로 올리지 않는다', async () => {
  const { plugin } = await createPlugin();
  const bus = new RefreshBus();
  const updates: Array<{ status: string; detail?: string }> = [];
  bus.on('quota', (result) => updates.push(result));
  Object.assign(plugin, {
    register: vi.fn(),
    refreshBus: bus,
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      providerProfiles: ['first', 'second'].map((id) => ({
        id,
        name: id,
        strategy: 'openai',
        enabled: false,
        apiKey: '',
        models: [],
      })),
    },
  });
  (plugin as unknown as { startProviderQuota(): void }).startProviderQuota();
  try {
    expect(updates).toEqual([
      { status: 'success', detail: 'first' },
      { status: 'success', detail: 'second' },
    ]);
    expect(plugin.providerQuota?.get('first')).toEqual({ status: 'disabled' });
  } finally {
    plugin.providerQuota?.dispose();
    bus.destroy();
  }
});

it.each(['load', 'save'] as const)(
  'WASM 간격 검증 실패 시 %s 경로는 기존 설정을 덮어쓰지 않는다',
  async (operation) => {
    const { plugin, app } = await createPlugin({
      localSettings: { ...structuredClone(DEFAULT_SETTINGS), quotaCheckIntervalSeconds: 60 },
    });
    plugin.settings = { ...structuredClone(DEFAULT_SETTINGS), quotaCheckIntervalSeconds: 60 };
    const rust = await import('./src/core/rust-core');
    const normalize = vi.spyOn(rust, 'normalizeQuotaIntervalSecondsRust').mockReturnValueOnce(null);
    try {
      await expect(
        operation === 'load' ? plugin.loadSettings() : plugin.saveSettingsLight(),
      ).rejects.toThrow();
      expect(plugin.settings.quotaCheckIntervalSeconds).toBe(60);
      expect(plugin.saveData).not.toHaveBeenCalled();
      expect(app.saveLocalStorage).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  },
);

it('가벼운 설정 저장도 공통 조회기를 갱신하되 RAG와 MCP는 재초기화하지 않는다', async () => {
  const { ProviderQuotaService } = await import('./src/llm/provider-quota-service');
  const quota = new ProviderQuotaService({
    getProfiles: () => [],
    getIntervalSeconds: () => 60,
    onChange: () => {},
  });
  const configure = vi.spyOn(quota, 'configure');
  const initSearchIndex = vi.fn();
  const initMCP = vi.fn();
  const { plugin } = await createPlugin();
  Object.assign(plugin, {
    settings: { ...structuredClone(DEFAULT_SETTINGS), quotaCheckIntervalSeconds: 60 },
    initProvider: vi.fn(),
    providerQuota: quota,
    initSearchIndex,
    initMCP,
  });
  await plugin.saveSettingsLight();
  expect(configure).toHaveBeenCalledOnce();
  expect(plugin.saveData).toHaveBeenCalledWith(
    expect.objectContaining({ quotaCheckIntervalSeconds: 60 }),
  );
  expect(initSearchIndex).not.toHaveBeenCalled();
  expect(initMCP).not.toHaveBeenCalled();
  quota.dispose();
});

it('기존 설정 로드 시 WSL PATH 조회 옵션 기본값을 보강한다', async () => {
  const oldSettings = { ...DEFAULT_SETTINGS };
  delete (oldSettings as Partial<typeof DEFAULT_SETTINGS>).mcpIncludeWslPath;
  const { plugin } = await createPlugin({ localSettings: oldSettings });
  await plugin.loadSettings();
  expect(plugin.settings.mcpIncludeWslPath).toBe(false);
});

it('localStorage 설정이 없으면 data.json의 평문 키를 키체인으로 옮기고 저장본에서는 지운다', async () => {
  const { plugin, app } = await createPlugin({ legacyDataExists: true });
  plugin.loadData = vi.fn(() =>
    Promise.resolve({
      openai: { ...DEFAULT_SETTINGS.openai, enabled: true, apiKey: 'legacy-key' },
    }),
  );
  await plugin.loadSettings();
  expect(plugin.loadData).toHaveBeenCalledOnce();
  expect(app.secretStorage.getSecret('superpower-inside-openai')).toBe('legacy-key');
  expect(plugin.settings.openai.apiKeySecret).toBe('superpower-inside-openai');
  expect(plugin.settings.openai.apiKey).toBe('legacy-key');
  expect(app.saveLocalStorage).toHaveBeenCalledWith(
    'superpower-inside:settings',
    expect.objectContaining({
      openai: expect.objectContaining({ apiKey: '', apiKeySecret: 'superpower-inside-openai' }),
    }),
  );
  expect(plugin.saveData).toHaveBeenCalledWith(
    expect.objectContaining({
      openai: expect.objectContaining({ apiKey: '', apiKeySecret: 'superpower-inside-openai' }),
    }),
  );
  expect(JSON.stringify(app.saveLocalStorage.mock.calls.at(-1)?.[1])).not.toContain('legacy-key');
  expect(JSON.stringify(plugin.saveData.mock.calls.at(-1)?.[0])).not.toContain('legacy-key');
  expect(app.vault.adapter.remove).not.toHaveBeenCalled();
});

it('설정 저장 시 localStorage와 data.json에 모두 저장해 재활성화 후에도 복구 가능하게 한다', async () => {
  const { plugin, app } = await createPlugin();
  plugin.settings = DEFAULT_SETTINGS;
  Object.assign(plugin, {
    initProvider: vi.fn(),
    initSearchIndex: vi.fn(() => Promise.resolve()),
    initMCP: vi.fn(() => Promise.resolve([])),
  });
  await plugin.saveSettings();
  expect(app.saveLocalStorage).toHaveBeenCalledWith('superpower-inside:settings', DEFAULT_SETTINGS);
  expect(plugin.saveData).toHaveBeenCalledWith(DEFAULT_SETTINGS);
});

it('설정 저장 시 키 원문을 보안 저장소에 넣고 저장본에서는 지운다', async () => {
  const { plugin, app } = await createPlugin();
  plugin.settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    openai: { ...DEFAULT_SETTINGS.openai, enabled: true, apiKey: 'typed-key' },
  };
  Object.assign(plugin, {
    initProvider: vi.fn(),
    initSearchIndex: vi.fn(() => Promise.resolve()),
    initMCP: vi.fn(() => Promise.resolve([])),
  });
  await plugin.saveSettings();
  expect(app.secretStorage.getSecret('superpower-inside-openai')).toBe('typed-key');
  expect(plugin.settings.openai.apiKeySecret).toBe('superpower-inside-openai');
  expect(plugin.settings.openai.apiKey).toBe('typed-key');
  expect(JSON.stringify(plugin.saveData.mock.calls.at(-1)?.[0])).not.toContain('typed-key');
});

describe('SuperpowerInsidePlugin chat view placement', () => {
  it('포커스된 사이드바 채팅 뷰는 reveal만 하고 새 탭을 만들지 않는다', async () => {
    const { default: SuperpowerInsidePlugin } = await import('./main.ts');
    const { CHAT_VIEW_TYPE, ChatView } = await import('./src/chat/view');
    const root = { kind: 'root' };
    const sidebarParent = { kind: 'right-sidebar' };
    const chatView = { kind: 'chat-view' };
    const chatLeaf = createChatPlacementLeaf({
      root: sidebarParent,
      parent: sidebarParent,
      view: chatView,
    });
    const workspace = {
      rootSplit: root,
      getLeavesOfType: vi.fn(() => [chatLeaf]),
      getActiveViewOfType: vi.fn(() => chatView),
      getMostRecentLeaf: vi.fn(() => null),
      getLeaf: vi.fn(),
      revealLeaf: vi.fn(() => Promise.resolve()),
    };
    const plugin = Object.create(SuperpowerInsidePlugin.prototype) as SuperpowerInsidePlugin & {
      app: { workspace: typeof workspace };
    };
    plugin.app = { workspace };
    await (plugin as unknown as { openChatView(): Promise<void> }).openChatView();
    expect(workspace.getActiveViewOfType).toHaveBeenCalledWith(ChatView);
    expect(workspace.getLeavesOfType).toHaveBeenCalledWith(CHAT_VIEW_TYPE);
    expect(workspace.revealLeaf).toHaveBeenCalledWith(chatLeaf);
    expect(workspace.getLeaf).not.toHaveBeenCalled();
    expect(chatLeaf.setViewState).not.toHaveBeenCalled();
  });

  it('활성 메인 탭 그룹의 기존 채팅 leaf를 재사용하고 setViewState를 다시 호출하지 않는다', async () => {
    const { default: SuperpowerInsidePlugin } = await import('./main.ts');
    const { CHAT_VIEW_TYPE } = await import('./src/chat/view');
    const root = { kind: 'root' };
    const activeGroup = { kind: 'root-group' };
    const contextLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'markdown' },
    });
    const existingLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'chat-view' },
    });
    const workspace = {
      rootSplit: root,
      getLeavesOfType: vi.fn(() => [existingLeaf]),
      getActiveViewOfType: vi.fn(() => null),
      getMostRecentLeaf: vi.fn(() => contextLeaf),
      getLeaf: vi.fn(),
      revealLeaf: vi.fn(() => Promise.resolve()),
    };
    const plugin = Object.create(SuperpowerInsidePlugin.prototype) as SuperpowerInsidePlugin & {
      app: { workspace: typeof workspace };
    };
    plugin.app = { workspace };
    await (plugin as unknown as { openChatView(): Promise<void> }).openChatView();
    expect(workspace.getMostRecentLeaf).toHaveBeenCalledWith(workspace.rootSplit);
    expect(workspace.getLeavesOfType).toHaveBeenCalledWith(CHAT_VIEW_TYPE);
    expect(workspace.revealLeaf).toHaveBeenCalledWith(existingLeaf);
    expect(workspace.getLeaf).not.toHaveBeenCalled();
    expect(existingLeaf.setViewState).not.toHaveBeenCalled();
  });

  it('오른쪽 사이드바 채팅만 있으면 활성 메인 탭 그룹에 새 탭을 연다', async () => {
    const { default: SuperpowerInsidePlugin } = await import('./main.ts');
    const { CHAT_VIEW_TYPE } = await import('./src/chat/view');
    const root = { kind: 'root' };
    const sidebarRoot = { kind: 'right-sidebar' };
    const sidebarParent = { kind: 'right-sidebar' };
    const activeGroup = { kind: 'root-group' };
    const sidebarChatLeaf = createChatPlacementLeaf({
      root: sidebarRoot,
      parent: sidebarParent,
      view: { kind: 'chat-view' },
    });
    const contextLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'markdown' },
    });
    const newLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'empty' },
    });
    const workspace = {
      rootSplit: root,
      getLeavesOfType: vi.fn(() => [sidebarChatLeaf]),
      getActiveViewOfType: vi.fn(() => null),
      getMostRecentLeaf: vi.fn(() => contextLeaf),
      getLeaf: vi.fn(() => newLeaf),
      revealLeaf: vi.fn(() => Promise.resolve()),
    };
    const plugin = Object.create(SuperpowerInsidePlugin.prototype) as SuperpowerInsidePlugin & {
      app: { workspace: typeof workspace };
    };
    plugin.app = { workspace };
    await (plugin as unknown as { openChatView(): Promise<void> }).openChatView();
    expect(workspace.getLeaf).toHaveBeenCalledWith('tab');
    expect(newLeaf.setViewState).toHaveBeenCalledWith({ type: CHAT_VIEW_TYPE, active: true });
    expect(workspace.revealLeaf).toHaveBeenCalledWith(newLeaf);
    expect(sidebarChatLeaf.setViewState).not.toHaveBeenCalled();
    expect(sidebarChatLeaf.detach).not.toHaveBeenCalled();
  });

  it('채팅이 하나도 없고 root leaf가 있으면 그 컨텍스트 그룹에 새 탭을 연다', async () => {
    const { default: SuperpowerInsidePlugin } = await import('./main.ts');
    const { CHAT_VIEW_TYPE } = await import('./src/chat/view');
    const root = { kind: 'root' };
    const activeGroup = { kind: 'root-group' };
    const contextLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'markdown' },
    });
    const newLeaf = createChatPlacementLeaf({
      root,
      parent: activeGroup,
      view: { kind: 'empty' },
    });
    const workspace = {
      rootSplit: root,
      getLeavesOfType: vi.fn(() => []),
      getActiveViewOfType: vi.fn(() => null),
      getMostRecentLeaf: vi.fn(() => contextLeaf),
      getLeaf: vi.fn(() => newLeaf),
      revealLeaf: vi.fn(() => Promise.resolve()),
    };
    const plugin = Object.create(SuperpowerInsidePlugin.prototype) as SuperpowerInsidePlugin & {
      app: { workspace: typeof workspace };
    };
    plugin.app = { workspace };
    await (plugin as unknown as { openChatView(): Promise<void> }).openChatView();
    expect(workspace.getLeavesOfType).toHaveBeenCalledWith(CHAT_VIEW_TYPE);
    expect(workspace.getLeaf).toHaveBeenCalledWith('tab');
    expect(newLeaf.setViewState).toHaveBeenCalledWith({ type: CHAT_VIEW_TYPE, active: true });
    expect(workspace.revealLeaf).toHaveBeenCalledWith(newLeaf);
  });

  it('컨텍스트 leaf가 없으면 기존 채팅 leaf를 재사용한다', async () => {
    const { default: SuperpowerInsidePlugin } = await import('./main.ts');
    const { CHAT_VIEW_TYPE } = await import('./src/chat/view');
    const root = { kind: 'root' };
    const floatingParent = { kind: 'floating' };
    const existingLeaf = createChatPlacementLeaf({
      root,
      parent: floatingParent,
      view: { kind: 'chat-view' },
    });
    const workspace = {
      rootSplit: root,
      getLeavesOfType: vi.fn(() => [existingLeaf]),
      getActiveViewOfType: vi.fn(() => null),
      getMostRecentLeaf: vi.fn(() => null),
      getLeaf: vi.fn(),
      revealLeaf: vi.fn(() => Promise.resolve()),
    };
    const plugin = Object.create(SuperpowerInsidePlugin.prototype) as SuperpowerInsidePlugin & {
      app: { workspace: typeof workspace };
    };
    plugin.app = { workspace };
    await (plugin as unknown as { openChatView(): Promise<void> }).openChatView();
    expect(workspace.getLeavesOfType).toHaveBeenCalledWith(CHAT_VIEW_TYPE);
    expect(workspace.revealLeaf).toHaveBeenCalledWith(existingLeaf);
    expect(workspace.getLeaf).not.toHaveBeenCalled();
    expect(existingLeaf.setViewState).not.toHaveBeenCalled();
  });
});

function createChatPlacementLeaf(options: { root: unknown; parent: unknown; view: unknown }) {
  return {
    getRoot: vi.fn(() => options.root),
    parent: options.parent,
    view: options.view,
    setViewState: vi.fn(() => Promise.resolve()),
    detach: vi.fn(),
  };
}

describe('SuperpowerInsidePlugin lifecycle and MCP connection runs', () => {
  function pluginLogger() {
    return {
      configure: vi.fn(),
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      notice: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      fatal: vi.fn(),
    };
  }

  const server: MCPServerConfig = {
    name: 'local',
    command: 'node',
    args: ['server.js'],
    env: {},
    transport: 'stdio',
  };

  it('desktop가 아닌 플랫폼에서는 MCP 연결을 시도하지 않고 활성 서버별 오류를 기록한다', async () => {
    const { plugin } = await createPlugin();
    plugin.settings.mcpServers = [server];
    const logger = pluginLogger();
    const connect = vi.fn();
    Object.assign(plugin, {
      getLogger: () => logger,
      connectMcpServers: connect,
      mcpConnectionRunId: 0,
    });
    const previous = Platform.isDesktopApp;
    Platform.isDesktopApp = false;
    try {
      const errors = await (
        plugin as unknown as {
          runMcpConnections(options: { retryFailed: boolean }): Promise<string[]>;
        }
      ).runMcpConnections({ retryFailed: true });
      expect(errors).toHaveLength(1);
      expect(errors[0]?.startsWith('local: ')).toBe(true);
      expect(connect).not.toHaveBeenCalled();
      expect(plugin.mcpRegistry?.getConnectionStatus('local')).toBe('error');
      expect(plugin.mcpConnectionState).toBe('error');
      expect(plugin.app.workspace.trigger).toHaveBeenCalledWith(
        MCP_STATUS_CHANGE_EVENT,
        expect.objectContaining({ state: expect.any(String), errors: expect.any(Array) }),
      );
    } finally {
      Platform.isDesktopApp = previous;
    }
  });

  it('초기 MCP 연결은 실패한 서버를 상한 내 자동 재시도하고 성공 상태로 갱신한다', async () => {
    const { plugin } = await createPlugin();
    plugin.settings.mcpServers = [server];
    const logger = pluginLogger();
    const connect = vi.fn(async (servers: MCPServerConfig[]) => {
      const registry = plugin.mcpRegistry;
      if (!registry) return [];
      if (connect.mock.calls.length === 1) {
        for (const item of servers)
          registry.setConnectionStatus(item.name, 'error', 'first failure');
        return ['local: first failure'];
      }
      for (const item of servers) registry.setConnectionStatus(item.name, 'connected');
      return [];
    });
    const sleep = vi.fn(async () => true);
    Object.assign(plugin, {
      getLogger: () => logger,
      connectMcpServers: connect,
      sleepForMcpRetry: sleep,
      mcpConnectionRunId: 0,
    });

    const errors = await (
      plugin as unknown as {
        runMcpConnections(options: { retryFailed: boolean }): Promise<string[]>;
      }
    ).runMcpConnections({ retryFailed: true });

    expect(errors).toEqual([]);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
    expect(plugin.mcpRegistry?.getConnectionStatus('local')).toBe('connected');
    expect(plugin.mcpConnectionState).toBe('connected');
    expect(plugin.mcpRetryTimers.size).toBe(0);
  });

  it('수동 reconnectMCP는 자동 재시도·대기 없이 한 번만 연결하고 실패를 반환한다', async () => {
    const { plugin } = await createPlugin();
    plugin.settings.mcpServers = [server];
    const logger = pluginLogger();
    const connect = vi.fn(async (servers: MCPServerConfig[]) => {
      for (const item of servers) {
        plugin.mcpRegistry?.setConnectionStatus(item.name, 'error', 'manual failure');
      }
      return ['local: manual failure'];
    });
    const sleep = vi.fn(async () => true);
    Object.assign(plugin, {
      getLogger: () => logger,
      connectMcpServers: connect,
      sleepForMcpRetry: sleep,
      mcpConnectionRunId: 0,
    });

    const errors = await plugin.reconnectMCP();

    expect(errors).toEqual(['local: manual failure']);
    expect(connect).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(plugin.mcpConnectionState).toBe('error');
    expect(plugin.mcpLastErrors).toEqual(['local: manual failure']);
  });

  it('onunload은 색인·MCP·업데이트·한도·타이머·이벤트 버스를 모두 정리하고 재진입을 막는다', async () => {
    const { plugin } = await createPlugin();
    const logger = pluginLogger();
    const cleanup = vi.fn();
    const disposeService = vi.fn();
    const disconnectAll = vi.fn().mockResolvedValue(undefined);
    const disposeUpdate = vi.fn();
    const disposeQuota = vi.fn();
    const cancelRetry = vi.fn();
    const destroyBus = vi.spyOn(plugin.refreshBus, 'destroy');
    Object.assign(plugin, {
      getLogger: () => logger,
      lexicalIndexEventCleanup: cleanup,
      lexicalIndexService: { dispose: disposeService },
      mcpRegistry: { disconnectAll },
      mcpConnectionRunId: 4,
      updateChecker: { dispose: disposeUpdate },
      providerQuota: { dispose: disposeQuota },
    });
    plugin.mcpRetryTimers.set(42, cancelRetry);

    vi.useFakeTimers();
    try {
      plugin.onunload();
      await Promise.resolve();
      expect(plugin.unloaded).toBe(true);
      expect(cleanup).toHaveBeenCalledOnce();
      expect(disposeService).toHaveBeenCalledOnce();
      expect(plugin.lexicalIndexService).toBeNull();
      expect(disconnectAll).toHaveBeenCalledOnce();
      expect(plugin.mcpConnectionRunId).toBe(5);
      expect(disposeUpdate).toHaveBeenCalledOnce();
      expect(plugin.updateChecker).toBeNull();
      expect(disposeQuota).toHaveBeenCalledOnce();
      expect(plugin.providerQuota).toBeNull();
      expect(cancelRetry).toHaveBeenCalledOnce();
      expect(plugin.mcpRetryTimers.size).toBe(0);
      expect(destroyBus).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('검색 화면 열기는 기존 검색 leaf를 재사용하고 없으면 탭 leaf를 만든다', async () => {
    const { plugin } = await createPlugin();
    const existing = createChatPlacementLeaf({ root: {}, parent: {}, view: {} });
    const workspace = {
      getLeavesOfType: vi.fn(() => [existing]),
      revealLeaf: vi.fn(),
      getLeaf: vi.fn(),
    };
    plugin.app = { workspace } as unknown as typeof plugin.app;
    await (plugin as unknown as { openSearchView(): Promise<void> }).openSearchView();
    expect(workspace.getLeavesOfType).toHaveBeenCalledWith(SEARCH_VIEW_TYPE);
    expect(workspace.revealLeaf).toHaveBeenCalledWith(existing);
    expect(workspace.getLeaf).not.toHaveBeenCalled();

    const created = createChatPlacementLeaf({ root: {}, parent: {}, view: {} });
    const emptyWorkspace = {
      getLeavesOfType: vi.fn(() => []),
      revealLeaf: vi.fn(),
      getLeaf: vi.fn(() => created),
    };
    plugin.app = { workspace: emptyWorkspace } as unknown as typeof plugin.app;
    await (plugin as unknown as { openSearchView(): Promise<void> }).openSearchView();
    expect(emptyWorkspace.getLeaf).toHaveBeenCalledWith('tab');
    expect(created.setViewState).toHaveBeenCalledWith({ type: SEARCH_VIEW_TYPE, active: true });
    expect(emptyWorkspace.revealLeaf).toHaveBeenCalledWith(created);
  });

  it('수동 재인덱싱 실패 Notice는 절대 경로·코드·스택을 노출하지 않고 원본 오류를 기록한다', async () => {
    const { plugin } = await createPlugin();
    const logger = pluginLogger();
    const commands: Array<{ id: string; callback?: () => Promise<void> }> = [];
    Object.assign(plugin, {
      getLogger: () => logger,
      registerView: vi.fn(),
      addRibbonIcon: vi.fn(),
      addCommand: vi.fn((command: { id: string; callback?: () => Promise<void> }) => {
        commands.push(command);
        return command;
      }),
      addSettingTab: vi.fn(),
      register: vi.fn(() => () => undefined),
      registerInterval: vi.fn(() => 1),
      startPluginUpdateCheck: vi.fn(),
      startDeferredStartupTasks: vi.fn(),
      initMCP: vi.fn(() => Promise.resolve([])),
    });
    await plugin.loadSettings();
    await plugin.onload();
    await plugin.getLexicalIndexService()?.whenReady();
    const command = commands.find((item) => item.id === 'reindex-vault');
    expect(command).toBeDefined();
    const service = plugin.getLexicalIndexService()!;
    const failure = new Error(
      "EACCES: permission denied, open 'C:\\Users\\Synthetic Vault\\index.db'\n    at async fs.open (node:internal/fs/promises:10:2)",
    );
    const rebuild = vi.spyOn(service, 'rebuild').mockRejectedValueOnce(failure);
    noticeState.messages.length = 0;
    try {
      await command!.callback?.();
    } finally {
      rebuild.mockRestore();
      plugin.onunload();
    }

    expect(noticeState.messages).toContain(
      t('indexingFailedWithMessage', { message: t('userFacingErrorPermission') }),
    );
    expect(noticeState.messages.join('\n')).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\bEACCES\b|Synthetic/u,
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Manual lexical reindex failed.',
      expect.objectContaining({ error: failure }),
    );
  });

  it('지연 MCP 자동 연결 실패 Notice는 절대 경로·코드·스택을 노출하지 않고 원본 오류를 기록한다', async () => {
    const { plugin } = await createPlugin();
    const logger = pluginLogger();
    const failure = new Error(
      "EACCES: permission denied, open 'C:\\Users\\Synthetic Vault\\mcp.json'\n    at async fs.open (node:internal/fs/promises:10:2)",
    );
    Object.assign(plugin, {
      getLogger: () => logger,
      initMCP: vi.fn(() => Promise.reject(failure)),
      register: vi.fn(() => () => undefined),
    });
    noticeState.messages.length = 0;
    vi.useFakeTimers();
    try {
      (
        plugin as unknown as { startDeferredMcpInitialization(): void }
      ).startDeferredMcpInitialization();
      await vi.advanceTimersByTimeAsync(1000);
    } finally {
      vi.useRealTimers();
    }

    expect(noticeState.messages).toEqual([
      t('mcpAutoConnectFailedMessage', { message: t('userFacingErrorPermission') }),
    ]);
    expect(noticeState.messages.join('\n')).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\bEACCES\b|Synthetic/u,
    );
    expect(logger.error).toHaveBeenCalledWith(
      'MCP auto-connect failed.',
      expect.objectContaining({ error: failure }),
    );
  });

  it.each([
    {
      command: 'C:\\Users\\Synthetic Vault\\npx.cmd',
      raw: 'spawn C:\\Users\\Synthetic Vault\\npx.cmd ENOENT\n    at ChildProcess.spawn (node:internal/child_process:10:2)',
      withHint: false,
    },
    {
      command: '/usr/local/bin/npx',
      raw: 'spawn /usr/local/bin/npx ENOENT\n    at ChildProcess.spawn (node:internal/child_process:10:2)',
      withHint: false,
    },
    {
      command: 'npx',
      raw: 'spawn npx ENOENT',
      withHint: true,
    },
  ] as const)(
    'MCP 연결 오류는 절대 경로·코드 없이 저장하고 안전한 상대 명령에만 추가 안내를 붙인다',
    async ({ command, raw, withHint }) => {
      const { plugin } = await createPlugin();
      const logger = pluginLogger();
      plugin.settings.mcpServers = [{ ...server, command }];
      Object.assign(plugin, {
        getLogger: () => logger,
        mcpConnectionRunId: 0,
      });
      const failure = new Error(raw);
      mcpClientState.failure = failure;
      let errors: string[];
      try {
        errors = await plugin.reconnectMCP();
      } finally {
        mcpClientState.failure = null;
      }

      const baseMessage = t('userFacingErrorNotFound');
      const expected = withHint
        ? `${baseMessage}\n${t('mcpPathCommandNotFoundHint').replace('{command}', command)}`
        : baseMessage;
      expect(errors).toEqual([`local: ${expected}`]);
      expect(plugin.mcpRegistry?.getLastError('local')).toBe(expected);
      expect(plugin.mcpLastErrors).toEqual([`local: ${expected}`]);
      expect(expected).not.toMatch(
        /[A-Za-z]:[\\/]|\/Users\/|\/usr\/local\/|node:internal|\bENOENT\b|Synthetic/u,
      );
      expect(logger.error).toHaveBeenCalledWith(
        'MCP server connection failed.',
        expect.objectContaining({ error: failure }),
      );
    },
  );
});
