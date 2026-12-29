import {
  migrateStoredMcpServersRust,
  normalizeQuotaIntervalSecondsRust,
} from './src/core/rust-core';
import { ProviderQuotaService } from './src/llm/provider-quota-service';
import {
  getLanguage as getObsidianLanguage,
  Plugin,
  Notice,
  Platform,
  TFile,
  type TAbstractFile,
} from 'obsidian';
import { disposeSearchFileEligibilityCache } from './src/utils/vault';
import { configureSourceAssets, disposeSourceAssets } from './src/core/source-access';
import {
  TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID,
  toggleDocumentExclusion,
} from './src/utils/document-exclusion';
import {
  type SuperpowerInsideSettings,
  DEFAULT_SETTINGS,
  migrateLegacyProviderProfiles,
  normalizeChatDebugTraceSettings,
  normalizeChatSaveFolder,
  normalizeSearchConfig,
  resolveChatModelPlan,
  SuperpowerInsideSettingTab,
} from './src/settings';
import type { LLMProvider } from './src/llm/providers';
import { createChatProviderForModel } from './src/llm/provider-resolution';
import { normalizeProviderCapabilityOverrides } from './src/llm/provider-capabilities';
import {
  chatGPTOAuth,
  initializeChatGPTOAuth,
  migrateChatGPTCredentials,
} from './src/llm/chatgpt-oauth';
import { googleGeminiOAuth, initializeGoogleGeminiOAuth } from './src/llm/google-gemini-oauth';
import {
  hydrateProviderApiKeys,
  migrateProviderKeysToKeychain,
  neutralizeProviderSecrets,
  persistProviderApiKeys,
  readSecretStorage,
  settingsForPersistence,
} from './src/secrets/provider-secrets';
import { CHAT_VIEW_TYPE, ChatView } from './src/chat/view';
import { compactOversizedChatSessions } from './src/chat/persistence';
import { SEARCH_VIEW_TYPE, SearchView } from './src/search/view';
import { LexicalIndexService } from './src/core/lexical-index-service';
import type { LexicalUnreadableDocument } from './src/core/lexical-index-service';
import { ObsidianLexicalIndexHost } from './src/core/obsidian-lexical-index-host';
import { collectLexicalSearchSource } from './src/search/lexical-search-source';
import { createIndexedSearchPort } from './src/search/engine-adapter';
import type { SearchPort } from './src/search/engine-port';
import { normalizePromptLibrary } from './src/chat/prompt-library';
import type { ChatKeywordIndexState, ChatRetrievalReadiness } from './src/chat/chat-readiness';
import type { SearchIndexingProgressSummary } from './src/core/indexing-progress';
import type { SearchStatusSnapshot } from './src/core/search-status';
import type { SearchStatusSummary } from './src/core/status-summary';
import { MCPRegistry } from './src/mcp/registry';
import {
  MCP_STATUS_CHANGE_EVENT,
  getMcpConnectionState,
  type MCPConnectionState,
} from './src/mcp/connection-state';
import { shouldAppendMcpPathHint } from './src/mcp/errors';
import { getMcpDesktopOnlyMessage, isMcpStdioAvailable } from './src/mcp/platform';
import { isLocalizedValue, resolveUiLanguage, setLanguage, t } from './src/i18n';
import { PluginUpdateChecker, UPDATE_CHECK_INTERVAL_MS } from './src/plugin-update';
import { RefreshBus } from './src/utils/refresh-bus';
import {
  loadLocalSettings,
  resolveSettingsLoadData,
  saveLocalSettings,
} from './src/settings-storage';
import { appLogger, normalizeLoggerConfig, type AppLogger } from './src/utils/logger';
import { createSearchStorageLayout } from './src/core/storage-lifecycle';
import {
  RETIRED_PLUGIN_FILE_NAMES,
  RetiredArtifactService,
  createRetiredArtifactHost,
} from './src/storage/retired-artifacts';
import {
  GENERATED_ARTIFACT_FEATURES,
  GeneratedArtifactRegistry,
} from './src/storage/generated-artifacts';
import { buildPluginIndexedDbNames, resetPluginOwnedData } from './src/utils/plugin-data-reset';
import { maintainPluginOwnedFiles } from './src/utils/plugin-file-maintenance';
import { formatUserFacingError } from './src/utils/user-facing-error';

const MCP_AUTO_RETRY_DELAYS_MS = [2000, 5000] as const;

export default class SuperpowerInsidePlugin extends Plugin {
  private searchResetInProgress = false;
  private lexicalIndexService: LexicalIndexService | null = null;
  private lexicalIndexEventCleanup: (() => void) | null = null;
  private lexicalStatusUpdatedAt = Date.now();
  declare settings: SuperpowerInsideSettings;
  logger: AppLogger = appLogger;
  private provider: LLMProvider | null = null;
  mcpRegistry: MCPRegistry | null = null;
  mcpConnectionState: MCPConnectionState = 'idle';
  mcpLastErrors: string[] = [];
  private mcpConnectionRunId = 0;
  private mcpRetryTimers = new Map<number, () => void>();
  private unloaded = false;
  refreshBus: RefreshBus = new RefreshBus();
  updateChecker: PluginUpdateChecker | null = null;
  providerQuota: ProviderQuotaService | null = null;

  async onload(): Promise<void> {
    this.unloaded = false;
    configureSourceAssets(
      this.manifest?.id ?? 'superpower-inside',
      this.getVaultStorageIdentity(),
      this.generatedArtifacts.forFeature('pdf-sources'),
    );
    this.getLogger().info('Plugin loading started.', { source: 'lifecycle' });
    const chatGPTAuth = initializeChatGPTOAuth(this.app, this.getLogger(), this.manifest.version);
    this.register(() => chatGPTAuth.dispose());
    const geminiAuth = initializeGoogleGeminiOAuth(this.app, this.getLogger());
    this.register(() => geminiAuth.dispose());
    await this.loadSettings();
    await this.runStartupPluginFileMaintenance();
    this.initProvider();
    this.startProviderQuota();

    // 채팅 뷰 등록
    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));
    this.registerView(SEARCH_VIEW_TYPE, (leaf) => new SearchView(leaf, this));
    this.addRibbonIcon('message-circle', t('cmdOpenAiChat'), () => {
      void this.openChatView();
    });

    // 명령어
    this.addCommand({
      id: TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID,
      name: t('cmdToggleDocumentExclusion'),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return false;
        if (!checking) {
          void toggleDocumentExclusion(this.app, file)
            .then(async (excluded) => {
              new Notice(
                t(excluded ? 'documentExclusionEnabled' : 'documentExclusionDisabled', {
                  path: file.path,
                }),
              );
              if (excluded) {
                try {
                  const service = this.getLexicalIndexService();
                  if (service) {
                    service.queuePathChange(file.path);
                    await service.syncNow();
                  }
                } catch (error) {
                  this.getLogger().warn('Excluded document lexical cleanup failed.', {
                    source: 'vault.exclusion',
                    error,
                  });
                }
              }
              this.refreshBus.emit('rag', { status: 'success' });
              this.refreshBus.emit('exclude-counts', { status: 'success' });
            })
            .catch((error: unknown) => {
              this.getLogger().error('Document exclusion toggle failed.', {
                source: 'vault.exclusion',
                error,
              });
              new Notice(t('documentExclusionFailed'));
            });
        }
        return true;
      },
    });
    this.addCommand({
      id: 'open-ai-chat',
      name: t('cmdOpenAiChat'),
      callback: () => this.openChatView(),
    });

    this.addCommand({
      id: 'open-vault-search',
      name: t('cmdOpenSearchView'),
      callback: () => this.openSearchView(),
    });

    this.addCommand({
      id: 'reindex-vault',
      name: t('cmdReindexVault'),
      callback: async () => {
        const service = this.getOrCreateLexicalIndex();
        if (this.isSearchIndexing()) return;
        new Notice(t('vaultIndexingStarted'));
        try {
          await service.rebuild();
          const count = service.getStatus().indexedDocuments;
          this.getLogger().notice('Manual lexical reindex completed.', {
            source: 'search.lexical',
            data: { indexed: count },
          });
          new Notice(t('vaultIndexingDone', { count }));
        } catch (err) {
          const message = formatUserFacingError(err);
          this.getLogger().error('Manual lexical reindex failed.', {
            source: 'search.lexical',
            error: err,
          });
          new Notice(t('indexingFailedWithMessage', { message }));
        }
      },
    });

    // 설정 탭
    const settingsTab = new SuperpowerInsideSettingTab(this.app, this);
    this.addSettingTab(settingsTab);
    this.startPluginUpdateCheck(settingsTab);
    this.startDeferredStartupTasks();
    this.startLexicalIndex();
    this.getLogger().info('Plugin loaded.', { source: 'lifecycle' });
  }

  onunload(): void {
    this.unloaded = true;
    this.lexicalIndexEventCleanup?.();
    this.lexicalIndexEventCleanup = null;
    this.lexicalIndexService?.dispose();
    this.lexicalIndexService = null;
    this.getLogger().info('Plugin unloading.', { source: 'lifecycle' });
    disposeSourceAssets();
    disposeSearchFileEligibilityCache(this.app.vault);
    if (this.mcpRegistry) {
      const disconnectPromise = this.mcpRegistry.disconnectAll();
      const timeoutPromise = new Promise<void>((_, reject) =>
        window.setTimeout(() => reject(new Error('MCP disconnect timeout')), 3000),
      );
      void Promise.race([disconnectPromise, timeoutPromise]).catch(() => {
        // MCP 연결 정리 타임아웃 — 강제 종료
      });
    }
    this.mcpConnectionRunId++;
    this.updateChecker?.dispose();
    this.updateChecker = null;
    this.providerQuota?.dispose();
    this.providerQuota = null;
    this.clearMcpRetryTimers();
    this.refreshBus.destroy();
    this.getLogger().info('Plugin unloaded.', { source: 'lifecycle' });
  }

  private startProviderQuota(): void {
    const providerQuota = new ProviderQuotaService({
      getProfiles: () => this.settings.providerProfiles,
      getIntervalSeconds: () => this.settings.quotaCheckIntervalSeconds,
      onChange: (profileId) => {
        const state = this.providerQuota?.get(profileId);
        this.refreshBus.emit('quota', {
          status:
            state?.status === 'unavailable'
              ? 'error'
              : state?.status === 'loading'
                ? 'partial'
                : 'success',
          detail: profileId,
        });
      },
      logger: this.getLogger(),
    });
    this.providerQuota = providerQuota;
    this.register(() => providerQuota.dispose());
    providerQuota.start();
  }

  /**
   * 릴리스 확인을 시작합니다. 시작할 때 한 번 조회하고, 이후 하루 간격으로만 다시 확인합니다.
   * 확인기는 하루가 지나기 전의 호출을 건너뛰므로 타이머는 실제 조회를 만들지 않습니다.
   */
  private startPluginUpdateCheck(settingsTab: SuperpowerInsideSettingTab): void {
    this.updateChecker = new PluginUpdateChecker(
      this.app,
      this.manifest.version,
      this.getLogger(),
      () => settingsTab.refreshUpdateNotice(),
    );
    this.registerInterval(
      window.setInterval(() => {
        void this.updateChecker?.check();
      }, UPDATE_CHECK_INTERVAL_MS),
    );
    void this.updateChecker.check();
  }

  private startDeferredStartupTasks(): void {
    this.startDeferredSessionCompaction();
    this.startDeferredMcpInitialization();
  }

  private startDeferredSessionCompaction(): void {
    const start = (): void => {
      const timeoutId = window.setTimeout(() => {
        if (this.unloaded) return;
        const folder = this.settings.chat.saveFolder;
        if (!folder) return;
        const openPaths = new Set(
          this.app.workspace
            .getLeavesOfType('markdown')
            .map((leaf) => (leaf.view as { file?: { path?: string } }).file?.path)
            .filter((path): path is string => typeof path === 'string'),
        );
        void compactOversizedChatSessions(this.app.vault, folder, {
          isPathOpen: (path) => openPaths.has(path),
        }).catch((error: unknown) => {
          this.getLogger().warn('Chat session metadata compaction failed to start.', {
            source: 'chat.persistence',
            error,
          });
        });
      }, 2000);
      this.register(() => window.clearTimeout(timeoutId));
    };
    const workspace = this.app?.workspace;
    if (!workspace || workspace.layoutReady || typeof workspace.onLayoutReady !== 'function') {
      start();
      return;
    }
    workspace.onLayoutReady(start);
  }

  private startDeferredMcpInitialization(): void {
    const timeoutId = window.setTimeout(() => {
      void this.initMCP()
        .then((errors) => {
          if (!this.unloaded && errors.length > 0) {
            new Notice(t('mcpAutoConnectFailedCount', { count: errors.length }), 10000);
          }
        })
        .catch((err) => {
          if (this.unloaded) return;
          const msg = formatUserFacingError(err);
          this.getLogger().error('MCP auto-connect failed.', { source: 'mcp', error: err });
          new Notice(t('mcpAutoConnectFailedMessage', { message: msg }), 10000);
        });
    }, 1000);
    this.register(() => window.clearTimeout(timeoutId));
  }

  private getLogger(): AppLogger {
    if (!this.logger) {
      this.logger = appLogger;
    }
    return this.logger;
  }

  isSearchIndexing(): boolean {
    const status = this.lexicalIndexService?.getStatus();
    if (!status) return false;
    return status.active;
  }

  isSearchIndexingPaused(): boolean {
    return this.lexicalIndexService?.getStatus().paused ?? false;
  }

  pauseSearchIndexing(): boolean {
    const service = this.lexicalIndexService;
    if (typeof service?.pause !== 'function' || !service.pause()) return false;
    this.refreshBus?.emit('rag', { status: 'success' });
    return true;
  }

  resumeSearchIndexing(): boolean {
    const service = this.lexicalIndexService;
    if (typeof service?.resume !== 'function' || !service.resume()) return false;
    this.refreshBus?.emit('rag', { status: 'success' });
    return true;
  }

  getUnreadableIndexDocuments(): LexicalUnreadableDocument[] {
    const service = this.lexicalIndexService;
    return typeof service?.getUnreadableDocuments === 'function'
      ? service.getUnreadableDocuments()
      : [];
  }

  /** 검색 포트와 공유하는 동기 readiness 판정입니다. */
  isIndexing(): boolean {
    const service = this.lexicalIndexService;
    return service ? service.getStatus().state !== 'ready' : false;
  }

  /** 진행 중인 lexical 색인 요약입니다. */
  getSearchIndexingProgressSummary(): SearchIndexingProgressSummary | null {
    const status = this.lexicalIndexService?.getStatus();
    if (!status) return null;
    let activity: SearchIndexingProgressSummary['activity'] | null;
    if (status.state === 'failed') activity = 'failed';
    else if (status.paused) activity = 'paused';
    else if (status.state === 'building') activity = 'indexing';
    else if (status.state === 'loading' || status.state === 'idle') activity = 'preparing';
    else activity = status.deferredDocuments > 0 || status.active ? 'indexing' : null;
    if (!activity) return null;
    const timing =
      'etaRemainingMs' in status
        ? {
            elapsedMs: status.elapsedMs ?? null,
            etaRemainingMs: status.etaRemainingMs ?? null,
            etaConfidence: status.etaConfidence ?? null,
            etaReason: status.etaReason ?? null,
            filesPerSecond: status.filesPerSecond ?? null,
          }
        : {};
    return {
      activity,
      completedFiles: status.indexedDocuments,
      totalFiles: status.totalCandidates,
      totalFilesKnown: status.totalCandidates > 0,
      failedFiles: status.failedDocuments,
      unreadableFiles: status.unreadableDocuments,
      searchAvailable: status.state === 'ready',
      error: activity === 'failed' ? status.lastError : null,
      failureStage: activity === 'failed' ? status.lastErrorStage : null,
      ...timing,
    };
  }

  getLexicalIndexService(): LexicalIndexService | null {
    return this.lexicalIndexService;
  }

  private startLexicalIndex(): void {
    const start = (): void => {
      if (this.unloaded) return;
      try {
        const service = this.getOrCreateLexicalIndex();
        void service.initialize().catch((error: unknown) => {
          this.getLogger().warn('Lexical index initialization failed.', {
            source: 'search.lexical',
            error,
          });
        });
      } catch (error) {
        this.getLogger().warn('Lexical index startup failed.', { source: 'search.lexical', error });
      }
    };
    const workspace = this.app?.workspace;
    if (!workspace || workspace.layoutReady || typeof workspace.onLayoutReady !== 'function') {
      start();
      return;
    }
    workspace.onLayoutReady(start);
  }

  private getOrCreateLexicalIndex(): LexicalIndexService {
    if (this.lexicalIndexService) return this.lexicalIndexService;
    const host = new ObsidianLexicalIndexHost(
      this.app,
      () => this.settings,
      this.createIndexedDbName('LexicalIndex'),
    );
    const service = new LexicalIndexService(host, {
      ownership: this.generatedArtifacts.forFeature('lexical-index'),
      onStatusChange: () => {
        this.lexicalStatusUpdatedAt = Date.now();
        this.refreshBus?.emit('rag', { status: 'success' });
      },
    });
    this.lexicalIndexService = service;
    this.wireLexicalIndexEvents(service);
    return service;
  }

  private wireLexicalIndexEvents(service: LexicalIndexService): void {
    if (this.lexicalIndexEventCleanup) return;
    const vault = this.app.vault;
    const changed = (file: TAbstractFile): void => {
      if (file instanceof TFile) service.queuePathChange(file.path);
    };
    const renamed = (file: TAbstractFile, oldPath: string): void => {
      service.queuePathChange(oldPath);
      if (file instanceof TFile) service.queuePathChange(file.path);
    };
    const refs = [
      vault.on('create', changed),
      vault.on('modify', changed),
      vault.on('delete', changed),
      vault.on('rename', renamed),
    ];
    const metadata =
      typeof this.app.metadataCache?.on === 'function'
        ? this.app.metadataCache.on('changed', changed)
        : null;
    this.lexicalIndexEventCleanup = () => {
      for (const ref of refs) vault.offref(ref);
      if (metadata) this.app.metadataCache.offref(metadata);
    };
  }

  /** 채팅 입력부에 보여 줄 검색 준비 상태입니다. 준비되지 않아도 질문은 보낼 수 있습니다. */
  getRetrievalReadiness(): ChatRetrievalReadiness {
    if (this.searchResetInProgress) return 'preparing';
    const state = this.lexicalIndexService?.getStatus().state;
    if (state === 'ready') return 'ready';
    if (state === 'failed') return 'degraded';
    return 'preparing';
  }

  /** 화면들이 같은 순간의 준비 상태와 색인 숫자를 함께 읽도록 모아 줍니다. */
  getSearchStatusSnapshot(): SearchStatusSnapshot {
    return {
      readiness: this.getRetrievalReadiness(),
      keywordIndex: this.getKeywordIndexState(),
      searchStatus: this.getSearchRuntimeState().searchStatus,
      indexing: this.getSearchIndexingProgressSummary(),
    };
  }

  private getKeywordIndexState(): ChatKeywordIndexState {
    const state = this.lexicalIndexService?.getStatus().state;
    if (state === 'ready') return 'ready';
    if (state === 'failed') return 'unavailable';
    return 'loading';
  }

  getSearchRuntimeState(): {
    searchStatus: SearchStatusSummary | null;
    hasIndexer: boolean;
    lastInitError: string | null;
    lastInitSkippedReason: string | null;
    initRunning: boolean;
  } {
    const lexicalStatus = this.lexicalIndexService?.getStatus();
    const searchStatus: SearchStatusSummary | null = lexicalStatus
      ? {
          totalCandidates: lexicalStatus.totalCandidates,
          indexedDocuments: lexicalStatus.indexedDocuments,
          failedDocuments: lexicalStatus.failedDocuments,
          unreadableDocuments: lexicalStatus.unreadableDocuments,
          deferredDocuments: lexicalStatus.deferredDocuments,
          lastError: lexicalStatus.lastError,
          lastErrorStage: lexicalStatus.lastErrorStage,
          lastCalculatedAt: this.lexicalStatusUpdatedAt,
        }
      : null;
    return {
      searchStatus,
      hasIndexer: Boolean(this.lexicalIndexService),
      lastInitError: lexicalStatus?.lastError ?? null,
      lastInitSkippedReason: null,
      initRunning: lexicalStatus?.state === 'loading' || lexicalStatus?.state === 'building',
    };
  }

  private getPluginDirectoryPath(): string {
    return `${this.app.vault.configDir}/plugins/${this.manifest?.id ?? 'superpower-inside'}`;
  }

  private retiredArtifactService: RetiredArtifactService | null = null;
  private generatedArtifactRegistry: GeneratedArtifactRegistry | null = null;

  private get generatedArtifacts(): GeneratedArtifactRegistry {
    return (this.generatedArtifactRegistry ??= new GeneratedArtifactRegistry(
      this.app,
      this.manifest?.id ?? 'superpower-inside',
      ['.superpower-inside', this.getPluginDirectoryPath()],
    ));
  }

  get retiredArtifacts(): RetiredArtifactService {
    return (this.retiredArtifactService ??= new RetiredArtifactService(
      createRetiredArtifactHost(this.app.vault.adapter, () => {
        const pluginId = this.manifest?.id ?? 'superpower-inside';
        const layout = createSearchStorageLayout({
          pluginId,
          vaultIdentity: this.getVaultStorageIdentity(),
          legacyVaultName: this.getVaultName(),
        });
        return Promise.resolve({
          pluginId,
          vaultPrefixes: layout.ownedVaultPrefixes,
          legacyNames: [...layout.cleanupLegacyNames, this.createIndexedDbName('KnowledgeGraph')],
          activeNames: [
            this.createIndexedDbName('LexicalIndex'),
            ...(this.generatedArtifactRegistry?.active ?? [])
              .filter((record) => record.kind === 'database')
              .map((record) => record.id),
          ],
          legacyFilesSafe: false,
          revision: 0,
          tracked: this.generatedArtifacts.read(),
          activeArtifacts: this.generatedArtifacts.active,
          features: GENERATED_ARTIFACT_FEATURES,
          artifactFileRoots: ['.superpower-inside', this.getPluginDirectoryPath()],
          retiredFileNames: RETIRED_PLUGIN_FILE_NAMES,
        });
      }),
      this.getLogger(),
    ));
  }

  private async runStartupPluginFileMaintenance(): Promise<void> {
    try {
      const result = await maintainPluginOwnedFiles({
        adapter: this.app.vault.adapter,
        includeLegacyDirectory: false,
        pluginDirectory: this.getPluginDirectoryPath(),
      });
      if (result.deletedPaths.length > 0 || result.rotatedEventLogPath) {
        this.getLogger().info('Plugin-owned file maintenance completed.', {
          source: 'storage.maintenance',
          data: {
            deletedFileCount: result.deletedPaths.length,
            rotatedDiagnosticsLog: result.rotatedEventLogPath !== null,
          },
        });
      }
      if (result.failedPaths.length > 0 || result.remainingDeleteCount > 0) {
        this.getLogger().warn('Plugin-owned file maintenance remains incomplete.', {
          source: 'storage.maintenance',
          data: {
            failedFileCount: result.failedPaths.length,
            remainingDeleteCount: result.remainingDeleteCount,
          },
        });
      }
    } catch (error) {
      this.getLogger().warn('Plugin-owned file maintenance failed.', {
        source: 'storage.maintenance',
        error,
      });
    }
  }

  private getVaultName(): string {
    const vault = this.app.vault as { getName?: () => string };
    return vault.getName?.() ?? 'unknown-vault';
  }

  private getVaultAdapterBasePath(): string | null {
    const adapter = this.app.vault.adapter as { basePath?: unknown };
    return typeof adapter.basePath === 'string' ? adapter.basePath : null;
  }

  private getVaultStorageIdentity(): string {
    return this.getVaultAdapterBasePath() ?? this.getVaultName();
  }

  async resetPluginData(): Promise<void> {
    if (this.searchResetInProgress) throw new Error('rag-reset-in-progress');
    this.searchResetInProgress = true;
    try {
      this.getLogger().info('Plugin data reset started.', { source: 'settings.reset' });
      this.lexicalIndexEventCleanup?.();
      this.lexicalIndexEventCleanup = null;
      this.lexicalIndexService?.dispose();
      this.lexicalIndexService = null;
      const indexedDbNames = [
        this.createIndexedDbName('LexicalIndex'),
        ...buildPluginIndexedDbNames((kind) => this.createIndexedDbName(kind)),
      ];
      const resetResult = await resetPluginOwnedData({
        adapter: this.app.vault.adapter,
        indexedDbNames,
      });
      const resetLanguage = resolveUiLanguage(undefined, getObsidianLanguage());
      for (const profile of this.settings.providerProfiles) {
        chatGPTOAuth.disconnect(profile.id);
        googleGeminiOAuth.disconnect(profile.id);
      }
      neutralizeProviderSecrets(this.app, this.settings);
      setLanguage(resetLanguage);
      this.settings = structuredClone(DEFAULT_SETTINGS);
      this.settings.language = resetLanguage;
      const resetPromptLibrary = normalizePromptLibrary([], undefined, '');
      this.settings.chat.promptLibrary = resetPromptLibrary.promptLibrary;
      this.settings.chat.activePromptId = resetPromptLibrary.activePromptId;
      this.settings.logging = normalizeLoggerConfig(this.settings.logging);
      this.getLogger().configure(this.settings.logging);
      await this.persistSettings();
      this.initProvider();
      const mcpErrors = await this.initMCP();

      this.refreshBus.emit('models', { status: 'success', detail: 'Plugin data reset' });
      this.refreshBus.emit('rag', { status: 'success', detail: 'Plugin data reset' });
      this.refreshBus.emit('mcp', {
        status: mcpErrors.length === 0 ? 'success' : 'partial',
        detail: 'Plugin data reset',
      });

      this.getLogger().notice('Plugin data reset completed.', {
        source: 'settings.reset',
        data: {
          deletedLegacyDataDir: resetResult.deletedLegacyDataDir,
          deletedIndexedDbNames: resetResult.deletedIndexedDbNames,
          mcpErrors,
        },
      });
    } catch (error) {
      this.lexicalIndexService?.dispose();
      this.lexicalIndexService = null;
      throw error;
    } finally {
      this.searchResetInProgress = false;
    }
  }

  async loadSettings(): Promise<void> {
    const localRaw = loadLocalSettings(this.app);
    const legacyRaw = (await this.loadData()) as unknown;
    const { raw, migratedFromLegacyData } = resolveSettingsLoadData(localRaw, legacyRaw);
    const data = { ...raw };
    const resolvedLanguage = resolveUiLanguage(data.language, getObsidianLanguage());
    data.language = resolvedLanguage;
    setLanguage(resolvedLanguage);

    const providerKeys = ['openai', 'claude', 'ollama', 'ollamaCloud', 'openRouter'] as const;
    for (const pk of providerKeys) {
      const pConf = data[pk] as Record<string, unknown> | undefined;
      if (pConf && 'model' in pConf && Array.isArray(pConf.models) === false) {
        const rawModel = pConf.model;
        const oldModel = typeof rawModel === 'string' ? rawModel : '';
        pConf.models = oldModel ? [oldModel] : [];
      }
      if (pConf && typeof pConf.baseUrl === 'string') {
        let url = pConf.baseUrl.trim();
        if ((pk === 'ollama' || pk === 'ollamaCloud') && url === 'https://api.ollama.com') {
          url = 'https://ollama.com';
        }
        url = url.replace(/\/+$/, '');
        if (url.endsWith('/api')) {
          url = url.slice(0, -4);
        }
        url = url.replace(/\/+$/, '');
        pConf.baseUrl = url;
      }
    }

    const customOpenAIProviders = data.customOpenAIProviders;
    if (Array.isArray(customOpenAIProviders)) {
      data.customOpenAIProviders = customOpenAIProviders
        .filter((provider): provider is Record<string, unknown> => {
          return typeof provider === 'object' && provider !== null && !Array.isArray(provider);
        })
        .map((provider, index) => {
          const id =
            typeof provider.id === 'string' && provider.id ? provider.id : `custom-${index + 1}`;
          const storedName =
            typeof provider.name === 'string' && provider.name.trim() ? provider.name.trim() : '';
          const name =
            storedName === 'Custom OpenAI-Compatible' ||
            isLocalizedValue('providerCustomDockTitle', storedName)
              ? ''
              : storedName;
          const apiKey = typeof provider.apiKey === 'string' ? provider.apiKey : '';
          const baseUrl = typeof provider.baseUrl === 'string' ? provider.baseUrl.trim() : '';
          const models = Array.isArray(provider.models)
            ? provider.models.filter((model): model is string => typeof model === 'string')
            : [];
          const enabled = typeof provider.enabled === 'boolean' ? provider.enabled : false;
          const useRequestUrl =
            typeof provider.useRequestUrl === 'boolean' ? provider.useRequestUrl : true;
          const capabilityOverrides = normalizeProviderCapabilityOverrides(
            provider.capabilityOverrides,
          );
          return {
            id,
            name,
            apiKey,
            baseUrl,
            models,
            enabled,
            useRequestUrl,
            ...(capabilityOverrides ? { capabilityOverrides } : {}),
          };
        });
    } else {
      data.customOpenAIProviders = [];
    }

    if (!Array.isArray(data.providerProfiles)) {
      data.providerProfiles = [];
    }

    if (
      typeof data.providerValidation !== 'object' ||
      data.providerValidation === null ||
      Array.isArray(data.providerValidation)
    ) {
      data.providerValidation = {};
    }

    const chat =
      data.chat && typeof data.chat === 'object' && !Array.isArray(data.chat)
        ? { ...(data.chat as Record<string, unknown>) }
        : {};
    data.chat = chat;
    if ('defaultProvider' in chat && !('defaultModel' in chat)) {
      const rawProvider = chat.defaultProvider;
      const oldProvider = typeof rawProvider === 'string' ? rawProvider : '';
      const oldModel =
        (
          (data[oldProvider] as Record<string, unknown> | undefined)?.models as string[] | undefined
        )?.[0] ?? '';
      if (oldProvider && oldModel) {
        chat.defaultModel = `${oldProvider}:${oldModel}`;
      }
    }

    if (!('systemPrompt' in chat)) {
      chat.systemPrompt = '';
    }
    const normalizedSaveFolder = normalizeChatSaveFolder(chat.saveFolder);
    if (normalizedSaveFolder !== null) {
      chat.saveFolder = normalizedSaveFolder;
    }
    const migratedPromptLibrary = normalizePromptLibrary(
      chat.promptLibrary,
      chat.activePromptId,
      typeof chat.systemPrompt === 'string' ? chat.systemPrompt : '',
    );
    chat.promptLibrary = migratedPromptLibrary.promptLibrary;
    chat.activePromptId = migratedPromptLibrary.activePromptId;
    if (!('mcpToolExecutionPolicy' in chat)) {
      chat.mcpToolExecutionPolicy = 'always-auto';
    }

    if (typeof data.mcpIncludeWslPath !== 'boolean') {
      data.mcpIncludeWslPath = false;
    }

    // 기존 로컬 설정과 새 원격 설정을 재시작 후에도 함께 유지한다.
    if (Array.isArray(data.mcpServers)) {
      const migrated = migrateStoredMcpServersRust(data.mcpServers);
      if (!migrated) throw new Error(t('mcpConnectionFailed'));
      data.mcpServers = migrated;
    }

    this.settings = Object.assign({}, DEFAULT_SETTINGS, data as Partial<SuperpowerInsideSettings>);
    const quotaInterval = normalizeQuotaIntervalSecondsRust(data.quotaCheckIntervalSeconds);
    if (quotaInterval === null) throw new Error(t('settingsApplyFailed'));
    this.settings.quotaCheckIntervalSeconds = quotaInterval;
    this.settings.rag = normalizeSearchConfig(data.rag);
    this.settings.chat = {
      ...DEFAULT_SETTINGS.chat,
      ...(data.chat as Partial<SuperpowerInsideSettings['chat']> | undefined),
    };
    this.settings = migrateLegacyProviderProfiles(this.settings);
    this.settings.logging = normalizeLoggerConfig(
      data.logging as Partial<SuperpowerInsideSettings['logging']> | undefined,
    );
    this.settings.chatDebugTrace = normalizeChatDebugTraceSettings(data.chatDebugTrace);
    this.getLogger().configure(this.settings.logging);
    setLanguage(this.settings.language);
    this.getLogger().info('Settings loaded.', {
      source: 'settings',
      data: {
        language: this.settings.language,
        logLevel: this.settings.logging.minLevel,
        logMaxEntries: this.settings.logging.maxEntries,
      },
    });
    const secretStorage = readSecretStorage(this.app);
    const keyMigration = migrateProviderKeysToKeychain(this.app, this.settings);
    hydrateProviderApiKeys(this.app, this.settings);
    migrateChatGPTCredentials(
      this.app,
      this.settings.providerProfiles.map((profile) => profile.id),
    );
    if (!secretStorage) {
      this.getLogger().error('Obsidian secret storage unavailable; API keys stay in memory only.', {
        source: 'secrets.storage',
      });
      new Notice(t('apiKeySecretStorageUnavailable'));
    }
    if (migratedFromLegacyData || keyMigration.changed) {
      await this.persistSettings();
    }
    if (keyMigration.migrated > 0) {
      new Notice(t('apiKeyMigratedToSecretStorage', { count: keyMigration.migrated }));
    }
  }

  /** 저장 전에 키 원문을 보안 저장소에 반영하고 저장 사본에서 제거한다. 모든 저장 경로가 이 메서드를 지난다. */
  private async persistSettings(): Promise<void> {
    const quotaInterval = normalizeQuotaIntervalSecondsRust(
      this.settings.quotaCheckIntervalSeconds,
    );
    if (quotaInterval === null) throw new Error(t('settingsApplyFailed'));
    this.settings.quotaCheckIntervalSeconds = quotaInterval;
    persistProviderApiKeys(this.app, this.settings);
    const persisted = settingsForPersistence(this.settings);
    saveLocalSettings(this.app, persisted);
    await this.saveData(persisted);
    this.providerQuota?.configure();
  }

  async saveSettings(options?: {
    reinitSearch?: boolean;
    reinitMcp?: boolean;
  }): Promise<{ success: boolean; mcpErrors?: string[] }> {
    const reinitSearch = options?.reinitSearch ?? true;
    const reinitMcp = options?.reinitMcp ?? true;
    this.settings.logging = normalizeLoggerConfig(this.settings.logging);
    this.settings.chatDebugTrace = normalizeChatDebugTraceSettings(this.settings.chatDebugTrace);
    this.getLogger().configure(this.settings.logging);
    await this.persistSettings();
    this.getLogger().debug('Settings saved.', {
      source: 'settings',
      data: { reinitSearch, reinitMcp },
    });
    this.initProvider();
    if (reinitSearch) {
      await this.initSearchIndex();
      void this.lexicalIndexService?.syncNow().catch(() => undefined);
    }
    const mcpErrors: string[] = [];
    if (reinitMcp) {
      const errs = await this.initMCP();
      mcpErrors.push(...errs);
    }
    return { success: mcpErrors.length === 0, mcpErrors };
  }

  async saveSettingsLight(): Promise<void> {
    this.settings.logging = normalizeLoggerConfig(this.settings.logging);
    this.settings.chatDebugTrace = normalizeChatDebugTraceSettings(this.settings.chatDebugTrace);
    this.getLogger().configure(this.settings.logging);
    await this.persistSettings();
    this.getLogger().debug('Settings saved without runtime reinitialization.', {
      source: 'settings',
    });
    this.initProvider();
  }

  getActiveProvider(): LLMProvider | null {
    if (this.provider) return this.provider;
    this.initProvider();
    return this.provider;
  }

  get llmProvider(): LLMProvider | null {
    return this.provider;
  }

  private initProvider(): void {
    const modelPlan = resolveChatModelPlan(this.settings);
    const effectiveModel = modelPlan.selectedModel;
    if (!effectiveModel) {
      this.provider = null;
      this.getLogger().warn('No usable chat model is configured.', {
        source: 'provider',
        data: {
          configuredModel: this.settings.chat.defaultModel,
          enabledProviderCount: modelPlan.enabledProviderCount,
        },
      });
      return;
    }
    try {
      const resolved = createChatProviderForModel(this.settings, effectiveModel);
      if (!resolved) {
        this.provider = null;
        this.getLogger().warn('Rust model plan rejected the selected chat provider.', {
          source: 'provider',
          data: { configuredModel: this.settings.chat.defaultModel, effectiveModel },
        });
        return;
      }
      this.provider = resolved.provider;
      this.getLogger().info('Chat provider initialized.', {
        source: 'provider',
        data: { provider: resolved.providerKey, model: resolved.model },
      });
    } catch (err) {
      this.provider = null;
      this.getLogger().error('Chat provider initialization failed.', {
        source: 'provider',
        data: { effectiveModel },
        error: err,
      });
    }
  }

  async initSearchIndex(): Promise<void> {
    if (this.searchResetInProgress || this.unloaded) return;
    const service = this.getOrCreateLexicalIndex();
    await service.initialize();
  }

  async ensureSearchRuntimeInitialized(): Promise<boolean> {
    if (this.searchResetInProgress || this.unloaded) return false;
    const service = this.getOrCreateLexicalIndex();
    await service.initialize();
    return !this.unloaded && service.getStatus().state !== 'failed';
  }

  async prepareSearchForChat(): Promise<boolean> {
    if (this.searchResetInProgress || this.unloaded) return false;
    const service = this.getOrCreateLexicalIndex();
    await service.initialize();
    if (this.unloaded || this.searchResetInProgress) return false;
    return service.getStatus().state !== 'failed';
  }

  createIndexedDbName(kind: string): string {
    const vault = this.app.vault as { getName?: () => string };
    const vaultName = vault.getName ? vault.getName() : 'default-vault';
    const pluginId = this.manifest?.id ?? 'superpower-inside';
    return `${pluginId}:${vaultName}:${kind}`.replace(/[^a-zA-Z0-9:_-]/g, '_');
  }

  private async initMCP(): Promise<string[]> {
    const errors = await this.runMcpConnections({ retryFailed: true });
    return errors;
  }

  async reconnectMCP(): Promise<string[]> {
    const errors = await this.runMcpConnections({ retryFailed: false });
    return errors;
  }

  private async runMcpConnections(options: { retryFailed: boolean }): Promise<string[]> {
    const runId = ++this.mcpConnectionRunId;
    this.clearMcpRetryTimers();
    this.getLogger().info('MCP connection run started.', {
      source: 'mcp',
      data: {
        runId,
        retryFailed: options.retryFailed,
        serverCount: this.settings.mcpServers.length,
      },
    });

    if (this.mcpRegistry) {
      try {
        await this.mcpRegistry.disconnectAll();
      } catch (err) {
        this.getLogger().warn('Previous MCP connections did not disconnect cleanly.', {
          source: 'mcp',
          error: err,
        });
      }
    }
    this.mcpRegistry = new MCPRegistry(this.settings.mcpServers);
    this.setMcpConnectionState('connecting', []);

    if (!isMcpStdioAvailable(Platform)) {
      const enabledServers = this.mcpRegistry.getEnabledServers();
      const desktopOnlyMessage = getMcpDesktopOnlyMessage();
      const errors = enabledServers.map((server) => `${server.name}: ${desktopOnlyMessage}`);
      for (const server of enabledServers) {
        this.mcpRegistry.setConnectionStatus(server.name, 'error', desktopOnlyMessage);
      }
      this.refreshMcpConnectionState();
      this.getLogger().error('MCP stdio is not available on this platform.', {
        source: 'mcp',
        data: { serverCount: enabledServers.length },
      });
      return errors;
    }

    let errors = await this.connectMcpServers(this.mcpRegistry.getEnabledServers(), runId);

    if (options.retryFailed) {
      for (const delayMs of MCP_AUTO_RETRY_DELAYS_MS) {
        if (runId !== this.mcpConnectionRunId || errors.length === 0 || !this.mcpRegistry) {
          break;
        }

        const shouldContinue = await this.sleepForMcpRetry(delayMs, runId);
        if (!shouldContinue || runId !== this.mcpConnectionRunId || !this.mcpRegistry) {
          break;
        }

        const failedServers = this.mcpRegistry
          .getFailedServerNames()
          .map((name) => this.mcpRegistry?.getServer(name))
          .filter((server): server is NonNullable<typeof server> => server !== undefined);

        if (failedServers.length === 0) {
          break;
        }

        this.getLogger().warn('Retrying failed MCP connections.', {
          source: 'mcp',
          data: { delayMs, failedServers: failedServers.map((server) => server.name) },
        });
        this.setMcpConnectionState('connecting', errors);
        errors = await this.connectMcpServers(failedServers, runId);
      }
    }

    this.refreshMcpConnectionState();
    this.getLogger().notice('MCP connection run completed.', {
      source: 'mcp',
      data: { runId, errorCount: errors.length },
    });
    return errors;
  }

  private async connectMcpServers(
    servers: SuperpowerInsideSettings['mcpServers'],
    runId: number,
  ): Promise<string[]> {
    const registry = this.mcpRegistry;
    if (!registry) return [];
    const { MCPClientManager } = await import('./src/mcp/client');

    const errors: string[] = [];
    const promises = servers.map(async (server) => {
      const previousClient = registry.getClient(server.name);
      if (previousClient) {
        try {
          await previousClient.disconnect();
        } catch {
          // 이전 연결 정리 실패는 새 연결 시도를 막지 않는다.
        }
      }

      const client = new MCPClientManager();
      registry.setClient(server.name, client);
      registry.setConnectionStatus(server.name, 'connecting');
      this.refreshMcpConnectionState();

      try {
        if (!server.command && !server.url) {
          throw new Error('Command is required for stdio transport');
        }

        const effectivePath =
          this.settings.mcpPath || (typeof process !== 'undefined' ? process.env.PATH : '') || '';
        const env: Record<string, string> = {
          ...(server.env || {}),
          PATH: server.env?.PATH || effectivePath,
        };

        const token = server.authTokenSecret
          ? readSecretStorage(this.app)?.getSecret(server.authTokenSecret)
          : undefined;
        if (server.authTokenSecret && !token) throw new Error(t('mcpAuthSecretMissing'));
        await client.connect({ ...server, env: server.url ? undefined : env }, token ?? undefined);

        if (runId !== this.mcpConnectionRunId) {
          await client.disconnect();
          return;
        }

        registry.setConnectionStatus(server.name, 'connected');
        this.getLogger().info('MCP server connected.', {
          source: 'mcp',
          data: { server: server.name, command: server.command },
        });
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : String(err);
        let msg = formatUserFacingError(err);
        const commandForHint = server.command.trim();
        const hintCommandIsSafeRelative =
          commandForHint.length > 0 &&
          !/[\\/]/u.test(commandForHint) &&
          !/^[A-Za-z]:/u.test(commandForHint);
        if (hintCommandIsSafeRelative && shouldAppendMcpPathHint(server.command, rawMessage)) {
          msg = `${msg}\n${t('mcpPathCommandNotFoundHint').replace('{command}', commandForHint)}`;
        }
        if (runId !== this.mcpConnectionRunId) return;
        registry.setConnectionStatus(server.name, 'error', msg);
        this.getLogger().error('MCP server connection failed.', {
          source: 'mcp',
          data: { server: server.name, command: server.command },
          error: err,
        });
        errors.push(`${server.name}: ${msg}`);
      } finally {
        if (runId === this.mcpConnectionRunId) {
          this.refreshMcpConnectionState();
        }
      }
    });

    await Promise.all(promises);
    return errors;
  }

  private setMcpConnectionState(state: MCPConnectionState, errors: string[]): void {
    this.mcpConnectionState = state;
    this.mcpLastErrors = errors;
    this.app.workspace.trigger(MCP_STATUS_CHANGE_EVENT, {
      state: this.mcpConnectionState,
      errors: this.mcpLastErrors,
    });
  }

  private refreshMcpConnectionState(): void {
    const registry = this.mcpRegistry;
    if (!registry) {
      this.setMcpConnectionState('idle', []);
      return;
    }

    const servers = registry.getEnabledServers();
    const errors = registry
      .getFailedServerNames()
      .map((name) => `${name}: ${registry.getLastError(name) ?? 'Unknown error'}`);

    this.setMcpConnectionState(
      getMcpConnectionState({
        totalCount: servers.length,
        connectedCount: registry.getConnectedCount(),
        failedCount: registry.getErrorCount(),
        isConnecting: registry.isConnecting(),
      }),
      errors,
    );
  }

  private sleepForMcpRetry(delayMs: number, runId: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (runId !== this.mcpConnectionRunId) {
        resolve(false);
        return;
      }
      const timer = window.setTimeout(() => {
        this.mcpRetryTimers.delete(timer);
        resolve(runId === this.mcpConnectionRunId);
      }, delayMs);
      this.mcpRetryTimers.set(timer, () => {
        window.clearTimeout(timer);
        this.mcpRetryTimers.delete(timer);
      });
    });
  }

  private clearMcpRetryTimers(): void {
    for (const [, cancel] of this.mcpRetryTimers) {
      cancel();
    }
    this.mcpRetryTimers.clear();
  }

  /**
   * 품질 검사는 이미 준비된 lexical 색인만 빌려 주고 새 구축이나 모델 호출을 시작하지 않습니다.
   */
  async acquireSearchEngineOnlySnapshot(): Promise<{
    lexicalIndexService: LexicalIndexService;
    isCurrent: () => boolean;
    release: () => void;
  } | null> {
    if (this.unloaded || this.searchResetInProgress) return null;
    const service = this.lexicalIndexService;
    if (!service) return null;
    if (service.getStatus().state === 'loading') {
      try {
        await service.initialize();
      } catch {
        return null;
      }
    }
    if (this.unloaded || this.searchResetInProgress || this.lexicalIndexService !== service) {
      return null;
    }
    if (!service.isReady()) return null;
    let released = false;
    return {
      lexicalIndexService: service,
      isCurrent: () =>
        !released &&
        !this.unloaded &&
        !this.searchResetInProgress &&
        this.lexicalIndexService === service &&
        service.isReady(),
      release: () => {
        released = true;
      },
    };
  }

  /**
   * 색인 검색 화면이 쓰는 포트. lexical 색인에서 검색 근거를 수집합니다.
   */
  getSearchPort(): SearchPort | null {
    const service = this.getOrCreateLexicalIndex();
    return async (request) => {
      await this.prepareSearchForChat();
      if (this.unloaded || !service.isReady()) return null;
      const source = await collectLexicalSearchSource({
        app: this.app,
        service,
        settings: this.settings,
        getCurrentSettings: () => this.settings,
        question: request.query,
        query: request.query,
        signal: request.signal,
        ...(request.filters ? { restriction: { scopes: [], filters: request.filters } } : {}),
      });
      if (!source) return null;
      const port = createIndexedSearchPort({ ...source, verifyCurrentSource: true });
      return port(request);
    };
  }

  private async openSearchView(): Promise<void> {
    const workspace = this.app.workspace;
    const leaves = workspace.getLeavesOfType(SEARCH_VIEW_TYPE);
    if (leaves.length > 0) {
      void workspace.revealLeaf(leaves[0]);
      return;
    }
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: SEARCH_VIEW_TYPE, active: true });
    void workspace.revealLeaf(leaf);
  }

  private async openChatView(): Promise<void> {
    const workspace = this.app.workspace;
    const chatLeaves = workspace.getLeavesOfType(CHAT_VIEW_TYPE);
    const activeChatView = workspace.getActiveViewOfType(ChatView);
    const contextLeaf = workspace.getMostRecentLeaf(workspace.rootSplit);
    const existingLeaf =
      (activeChatView ? chatLeaves.find((leaf) => leaf.view === activeChatView) : undefined) ??
      (contextLeaf ? chatLeaves.find((leaf) => leaf.parent === contextLeaf.parent) : chatLeaves[0]);
    if (existingLeaf) {
      void workspace.revealLeaf(existingLeaf);
      return;
    }
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: CHAT_VIEW_TYPE, active: true });
    void workspace.revealLeaf(leaf);
  }
}
