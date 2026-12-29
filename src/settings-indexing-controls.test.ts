import { describe, expect, it, vi } from 'vitest';
import type { ActionFeedbackResult, RunActionWithFeedbackOptions } from './utils/action-feedback';
import type { SearchIndexingProgressSummary } from './core/indexing-progress';

const feedback = vi.hoisted(() =>
  vi.fn(async (options: RunActionWithFeedbackOptions) => options.action()),
);
const unreadableModal = vi.hoisted(() => vi.fn());
vi.mock('./utils/action-feedback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./utils/action-feedback')>();
  feedback.mockImplementation(actual.runActionWithFeedback);
  return { ...actual, runActionWithFeedback: feedback };
});
vi.mock('./core/unreadable-files-modal', () => ({
  openUnreadableFilesModal: unreadableModal,
}));
vi.mock('obsidian', () => ({
  PluginSettingTab: class {
    app: unknown;
    constructor(app: unknown) {
      this.app = app;
    }
  },
  Modal: class {},
  Notice: class {},
  Plugin: class {},
  Platform: { isDesktopApp: true },
}));

import { DEFAULT_SETTINGS, SuperpowerInsideSettingTab } from './settings';
import { formatNumber, t } from './i18n';
import {
  formatSearchFailureSummary,
  getSearchIndexingProgressDisplay,
} from './core/indexing-progress-view';

interface TestSearchStatus {
  state: string;
  indexedDocuments: number;
  totalCandidates: number;
  failedDocuments: number;
  unreadableDocuments: number;
  deferredDocuments: number;
  paused: boolean;
  lastError: string | null;
  lastErrorStage: string | null;
}

function createControlsHarness(
  options: {
    isSearchIndexing?: () => boolean;
    isSearchIndexingPaused?: () => boolean;
    hasService?: boolean;
    status?: Partial<TestSearchStatus>;
    syncNow?: ReturnType<typeof vi.fn>;
    rebuild?: ReturnType<typeof vi.fn>;
    progressSummary?: SearchIndexingProgressSummary | null;
    readiness?: 'ready' | 'preparing' | 'degraded';
    unreadableList?: { path: string; reason: string }[];
  } = {},
) {
  const status: TestSearchStatus = {
    state: 'ready',
    indexedDocuments: 2,
    totalCandidates: 2,
    failedDocuments: 0,
    unreadableDocuments: 0,
    deferredDocuments: 0,
    paused: false,
    lastError: null,
    lastErrorStage: null,
    ...options.status,
  };
  const syncNow = options.syncNow ?? vi.fn(() => Promise.resolve());
  const rebuild = options.rebuild ?? vi.fn(() => Promise.resolve());
  const pauseSearchIndexing =
    vi.fn(() => {
      status.paused = true;
      return true;
    });
  const resumeSearchIndexing =
    vi.fn(() => {
      status.paused = false;
      return true;
    });
  const unreadableList = options.unreadableList ?? [];
  const service =
    options.hasService === false ? null : { syncNow, rebuild, getStatus: () => ({ ...status }) };
  const plugin = {
    settings: structuredClone(DEFAULT_SETTINGS),
    refreshBus: { emit: vi.fn() },
    isSearchIndexing: options.isSearchIndexing ?? (() => false),
    isSearchIndexingPaused:
      options.isSearchIndexingPaused ?? (() => Boolean(status.paused)),
    pauseSearchIndexing,
    resumeSearchIndexing,
    getUnreadableIndexDocuments: () => unreadableList,
    getSearchRuntimeState: () => ({
      searchStatus: null,
      hasIndexer: service !== null,
      lastInitError: null,
      lastInitSkippedReason: null,
    }),
    getLexicalIndexService: () => service,
    getSearchIndexingProgressSummary: () => options.progressSummary ?? null,
    initSearchIndex: vi.fn(() => Promise.resolve()),
    ensureSearchRuntimeInitialized: vi.fn(() => Promise.resolve(true)),
    getRetrievalReadiness: () => options.readiness ?? 'ready',
  };
  const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
  const access = tab as unknown as {
    runReindexAll(button: unknown): void;
    runIncrementalUpdate(button: unknown): void;
    updateSearchControlStates(): void;
    renderSearchStatusBody(): void;
    getSearchStatus(): Promise<unknown>;
    toggleSearchIndexing(): void;
    updateSearchIndexingProgress(): void;
    openUnreadableFilesDialog(): void;
    updateIndexButton: unknown;
    reindexAllButton: unknown;
    pauseIndexButton: unknown;
    searchUnreadableRow: unknown;
    searchUnreadableSummary: unknown;
    searchUnreadableButton: unknown;
    searchStatusBand: unknown;
  };
  const createButton = (text: string) => {
    let label = text;
    const labelEl = {
      textContent: text,
      setText(value: string) {
        this.textContent = value;
      },
    };
    const attributes = new Map<string, string>();
    return {
      disabled: false,
      hidden: false,
      title: '',
      dataset: {} as Record<string, string | undefined>,
      get textContent() {
        return label;
      },
      set textContent(value: string) {
        label = value;
        labelEl.textContent = value;
      },
      addClass: () => undefined,
      removeClass: () => undefined,
      setText(value: string) {
        label = value;
        labelEl.textContent = value;
      },
      setAttribute(key: string, value: string) {
        attributes.set(key, value);
      },
      getAttribute(key: string) {
        return attributes.get(key) ?? null;
      },
      querySelector(selector: string) {
        return selector.includes('superpower-inside-button-label') ? labelEl : null;
      },
    };
  };
  return {
    status,
    service,
    syncNow,
    rebuild,
    plugin,
    tab,
    access,
    createButton,
    pauseSearchIndexing,
    resumeSearchIndexing,
    unreadableList,
  };
}

describe('lexical 색인 제어', () => {
  it('전체 재인덱싱 버튼은 lexical 서비스의 rebuild를 호출하고 증분 업데이트는 호출하지 않는다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness();
    const button = harness.createButton(t('settingsAuto169'));
    harness.access.reindexAllButton = button;
    harness.access.searchStatusBand = null;
    harness.access.updateSearchControlStates();
    expect(button.disabled).toBe(false);
    harness.access.runReindexAll(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(harness.rebuild).toHaveBeenCalledOnce();
    expect(harness.syncNow).not.toHaveBeenCalled();
    expect(result?.status).toBe('success');
    expect(result?.detail).toBe(t('settingsAuto171', { v0: formatNumber(2) }));
  });

  it('색인 업데이트 버튼은 lexical 서비스의 syncNow를 호출하고 전체 재구축은 호출하지 않는다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness();
    const button = harness.createButton(t('searchIndexUpdate'));
    harness.access.updateIndexButton = button;
    harness.access.searchStatusBand = null;
    harness.access.updateSearchControlStates();
    expect(button.disabled).toBe(false);
    harness.access.runIncrementalUpdate(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(harness.syncNow).toHaveBeenCalledOnce();
    expect(harness.rebuild).not.toHaveBeenCalled();
    expect(result?.status).toBe('success');
    expect(result?.detail).toBe(t('searchIndexUpdateDone'));
  });

  it('증분 업데이트 후 남은 문서가 있으면 백그라운드 색인 안내를 반환한다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness({
      status: { indexedDocuments: 1, totalCandidates: 2 },
    });
    const button = harness.createButton(t('searchIndexUpdate'));
    harness.access.runIncrementalUpdate(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(result).toMatchObject({
      status: 'success',
      detail: t('searchIndexUpdateBackground', { v0: formatNumber(1) }),
    });
  });

  it('증분 업데이트 후 실패 상태가 남으면 오류를 보고한다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness({
      status: { state: 'failed', lastError: 'synthetic sync failure', lastErrorStage: 'indexing' },
    });
    const button = harness.createButton(t('searchIndexUpdate'));
    harness.access.updateIndexButton = button;
    harness.access.runIncrementalUpdate(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(result).toMatchObject({
      status: 'error',
      detail: t('userFacingErrorOperationFailed'),
      notice: t('searchIndexUpdateFailed', { v0: t('userFacingErrorOperationFailed') }),
    });
    expect(button.disabled).toBe(false);
  });

  it('색인 중에는 두 버튼을 비활성화하고 작업을 호출하지 않는다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness({ isSearchIndexing: () => true });
    const updateButton = harness.createButton(t('searchIndexUpdate'));
    const reindexButton = harness.createButton(t('settingsAuto169'));
    harness.access.updateIndexButton = updateButton;
    harness.access.reindexAllButton = reindexButton;
    harness.access.searchStatusBand = null;
    harness.access.updateSearchControlStates();
    expect(updateButton.disabled).toBe(true);
    expect(reindexButton.disabled).toBe(true);
    expect(updateButton.title).toBe(t('searchAutoUpdateAlreadyRunning'));
    expect(reindexButton.title).toBe(t('searchAutoUpdateAlreadyRunning'));
    harness.access.runIncrementalUpdate(updateButton);
    const updateResult = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    harness.access.runReindexAll(reindexButton);
    const reindexResult = await (feedback.mock.results[1]?.value as Promise<ActionFeedbackResult>);
    expect(harness.syncNow).not.toHaveBeenCalled();
    expect(harness.rebuild).not.toHaveBeenCalled();
    expect(updateResult).toMatchObject({
      status: 'noop',
      detail: t('searchAutoUpdateAlreadyRunning'),
    });
    expect(reindexResult).toMatchObject({
      status: 'noop',
      detail: t('searchAutoUpdateAlreadyRunning'),
    });
  });

  it('색인 작업이 진행 중인 동안 두 버튼을 비활성화하고 사유를 표시한다', async () => {
    feedback.mockClear();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const harness = createControlsHarness({ syncNow: vi.fn(() => pending) });
    const updateButton = harness.createButton(t('searchIndexUpdate'));
    const reindexButton = harness.createButton(t('settingsAuto169'));
    const pauseButton = harness.createButton(t('searchIndexPause'));
    const reasonEl = {
      textContent: '',
      hidden: true,
      setText(value: string) {
        this.textContent = value;
      },
    };
    harness.access.updateIndexButton = updateButton;
    harness.access.reindexAllButton = reindexButton;
    harness.access.pauseIndexButton = pauseButton;
    harness.access.searchStatusBand = { band: { isConnected: false }, reasonEl };
    harness.access.runIncrementalUpdate(updateButton);
    const reason = t('searchAutoUpdateAlreadyRunning');
    expect(updateButton).toMatchObject({ disabled: true, title: reason });
    expect(reindexButton).toMatchObject({ disabled: true, title: reason });
    expect(reasonEl).toMatchObject({ textContent: reason, hidden: false });
    expect(pauseButton.hidden).toBe(false);
    expect(pauseButton.disabled).toBe(false);
    finish();
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(result?.status).toBe('success');
    expect(updateButton.disabled).toBe(false);
    expect(reindexButton.disabled).toBe(false);
    expect(pauseButton.hidden).toBe(true);
    expect(reasonEl.hidden).toBe(true);
  });

  it('서비스가 없으면 두 버튼을 비활성화하고 초기화 사유를 표시한다', () => {
    const harness = createControlsHarness({ hasService: false });
    const updateButton = harness.createButton(t('searchIndexUpdate'));
    const reindexButton = harness.createButton(t('settingsAuto169'));
    const reasonEl = {
      textContent: '',
      hidden: true,
      setText(value: string) {
        this.textContent = value;
      },
    };
    harness.access.updateIndexButton = updateButton;
    harness.access.reindexAllButton = reindexButton;
    harness.access.searchStatusBand = { reasonEl };
    harness.access.updateSearchControlStates();
    const reason = t('searchIndexerNotInitializedBase');
    expect(updateButton).toMatchObject({ disabled: true, title: reason });
    expect(reindexButton).toMatchObject({ disabled: true, title: reason });
    expect(reasonEl.textContent).toBe(reason);
    expect(reasonEl.hidden).toBe(false);
  });

  it('서비스가 없으면 상태 계산 전에 명시 초기화를 시도한다', async () => {
    const harness = createControlsHarness({ hasService: false });
    const status = await harness.access.getSearchStatus();
    expect(harness.plugin.ensureSearchRuntimeInitialized).toHaveBeenCalledOnce();
    expect(status).toBeNull();
  });

  it('상태 밴드 갱신은 공용 setter와 단일 톤 클래스를 사용한다', () => {
    const harness = createControlsHarness();
    const toneClasses = new Set(['is-neutral']);
    const bandRoot = {
      isConnected: true,
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force) toneClasses.add(cls);
          else toneClasses.delete(cls);
        },
      },
    };
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    harness.access.searchStatusBand = {
      band: bandRoot,
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.renderSearchStatusBody();
    expect([...toneClasses]).toEqual(['is-success']);
    expect(setHeadline).toHaveBeenCalledWith(t('searchOverviewReady'));
    expect(setMeta).toHaveBeenCalledWith(
      `${formatNumber(2)} / ${formatNumber(2)}`,
    );
    expect(setDetail).toHaveBeenCalledWith('');
  });

  it('색인 중 관측한 남은 시간만 공용 ETA 라벨·값으로 상세에 붙인다', () => {
    const observed: SearchIndexingProgressSummary = {
      activity: 'indexing',
      completedFiles: 1,
      totalFiles: 2,
      totalFilesKnown: true,
      failedFiles: 0,
      unreadableFiles: 0,
      searchAvailable: true,
      error: null,
      failureStage: null,
      elapsedMs: 1000,
      etaRemainingMs: 65000,
      etaConfidence: 'initial',
      etaReason: null,
      filesPerSecond: 1,
    };
    const harness = createControlsHarness({
      status: { indexedDocuments: 1, totalCandidates: 2 },
      progressSummary: observed,
    });
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    harness.access.searchStatusBand = {
      band: { isConnected: true, classList: { toggle: () => undefined } },
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.renderSearchStatusBody();
    const etaRow = getSearchIndexingProgressDisplay(observed).rows.find(
      (row) => row.key === 'eta',
    );
    expect(etaRow).toBeDefined();
    expect(setMeta).toHaveBeenCalledWith(
      `${formatNumber(1)} / ${formatNumber(2)}`,
    );
    expect(setDetail).toHaveBeenCalledWith(
      `${t('searchSharedServingDetail')} · ${etaRow?.label}: ${etaRow?.value}`,
    );

    setDetail.mockClear();
    const unobserved: SearchIndexingProgressSummary = {
      ...observed,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'collecting',
      filesPerSecond: null,
    };
    harness.plugin.getSearchIndexingProgressSummary = () => unobserved;
    harness.access.renderSearchStatusBody();
    expect(setDetail).toHaveBeenCalledWith(t('searchSharedServingDetail'));
  });

  it('저하 상태는 실패 단계·이유를 기본 상세로 표시하고 미기록을 구분한다', () => {
    const harness = createControlsHarness({
      readiness: 'degraded',
      status: {
        state: 'failed',
        indexedDocuments: 0,
        totalCandidates: 2,
        lastError: null,
        lastErrorStage: null,
      },
    });
    const toneClasses = new Set(['is-neutral']);
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    harness.access.searchStatusBand = {
      band: {
        isConnected: true,
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) toneClasses.add(cls);
            else toneClasses.delete(cls);
          },
        },
      },
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.renderSearchStatusBody();
    expect([...toneClasses]).toEqual(['is-danger']);
    expect(setHeadline).toHaveBeenCalledWith(t('chatReadinessSearchNotReady'));
    expect(setDetail).toHaveBeenCalledWith(formatSearchFailureSummary(null, null));
    expect(setMeta).toHaveBeenCalledWith(
      `${formatNumber(0)} / ${formatNumber(2)}`,
    );
  });

  it('색인 중에는 일시정지 버튼을 보여 주고 클릭하면 일시정지 후 즉시 상태를 갱신한다', () => {
    const harness = createControlsHarness({ isSearchIndexing: () => true });
    const updateButton = harness.createButton(t('searchIndexUpdate'));
    const reindexButton = harness.createButton(t('settingsAuto169'));
    const pauseButton = harness.createButton(t('searchIndexPause'));
    harness.access.updateIndexButton = updateButton;
    harness.access.reindexAllButton = reindexButton;
    harness.access.pauseIndexButton = pauseButton;
    harness.access.searchStatusBand = null;
    harness.access.updateSearchControlStates();
    expect(pauseButton.hidden).toBe(false);
    expect(pauseButton.disabled).toBe(false);
    expect(pauseButton.title).toBe('');
    expect(pauseButton.dataset.icon).toBe('pause');
    expect(pauseButton.querySelector('.superpower-inside-button-label')?.textContent).toBe(
      t('searchIndexPause'),
    );
    expect(pauseButton.getAttribute('aria-label')).toBe(t('searchIndexPause'));
    const updateSpy = vi.fn();
    harness.access.updateSearchIndexingProgress = updateSpy;
    harness.access.toggleSearchIndexing();
    expect(harness.pauseSearchIndexing).toHaveBeenCalledOnce();
    expect(harness.resumeSearchIndexing).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledOnce();
  });

  it('일시정지 상태에는 재개 버튼으로 바뀌고 업데이트·재인덱싱을 새 사유로 비활성화한다', () => {
    const harness = createControlsHarness({ status: { paused: true } });
    const updateButton = harness.createButton(t('searchIndexUpdate'));
    const reindexButton = harness.createButton(t('settingsAuto169'));
    const pauseButton = harness.createButton(t('searchIndexResume'));
    const reasonEl = {
      textContent: '',
      hidden: true,
      setText(value: string) {
        this.textContent = value;
      },
    };
    harness.access.updateIndexButton = updateButton;
    harness.access.reindexAllButton = reindexButton;
    harness.access.pauseIndexButton = pauseButton;
    harness.access.searchStatusBand = { reasonEl };
    harness.access.updateSearchControlStates();
    const reason = t('searchIndexPausedReason');
    expect(updateButton).toMatchObject({ disabled: true, title: reason });
    expect(reindexButton).toMatchObject({ disabled: true, title: reason });
    expect(reasonEl).toMatchObject({ textContent: reason, hidden: false });
    expect(pauseButton.hidden).toBe(false);
    expect(pauseButton.disabled).toBe(false);
    expect(pauseButton.dataset.icon).toBe('play');
    expect(pauseButton.querySelector('.superpower-inside-button-label')?.textContent).toBe(
      t('searchIndexResume'),
    );
    expect(pauseButton.getAttribute('aria-label')).toBe(t('searchIndexResume'));
    const updateSpy = vi.fn();
    harness.access.updateSearchIndexingProgress = updateSpy;
    harness.access.toggleSearchIndexing();
    expect(harness.resumeSearchIndexing).toHaveBeenCalledOnce();
    expect(harness.pauseSearchIndexing).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledOnce();
    expect(harness.status.paused).toBe(false);
  });

  it('색인 중도 일시정지 상태도 아니면 일시정지 버튼을 숨긴다', () => {
    const harness = createControlsHarness();
    const pauseButton = harness.createButton(t('searchIndexPause'));
    harness.access.pauseIndexButton = pauseButton;
    harness.access.updateSearchControlStates();
    expect(pauseButton.hidden).toBe(true);
    expect(pauseButton.disabled).toBe(true);
    expect(pauseButton.title).toBe('');
  });

  it('서비스가 없으면 일시정지 버튼을 비활성화하고 초기화 사유를 title로 표시한다', () => {
    const harness = createControlsHarness({ hasService: false, isSearchIndexing: () => true });
    const pauseButton = harness.createButton(t('searchIndexPause'));
    harness.access.pauseIndexButton = pauseButton;
    harness.access.updateSearchControlStates();
    expect(pauseButton.hidden).toBe(false);
    expect(pauseButton.disabled).toBe(true);
    expect(pauseButton.title).toBe(t('searchIndexerNotInitializedBase'));
  });

  it('읽을 수 없는 파일만 남으면 정상 종료 상태와 요약·보기 버튼을 표시하고 모달을 연다', () => {
    const unreadableList = [
      { path: 'Synthetic/Broken.md', reason: 'corrupt' },
      { path: 'Synthetic/Photo.png', reason: 'binary' },
    ];
    const harness = createControlsHarness({
      status: {
        indexedDocuments: 8,
        totalCandidates: 10,
        unreadableDocuments: 2,
        failedDocuments: 0,
        deferredDocuments: 0,
      },
      unreadableList,
    });
    const toneClasses = new Set(['is-neutral']);
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    const row = { hidden: true };
    const summary = {
      textContent: '',
      setText(value: string) {
        this.textContent = value;
      },
    };
    const unreadableButton = harness.createButton(t('unreadableFilesView'));
    unreadableButton.hidden = true;
    harness.access.searchStatusBand = {
      band: {
        isConnected: true,
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) toneClasses.add(cls);
            else toneClasses.delete(cls);
          },
        },
      },
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.searchUnreadableRow = row;
    harness.access.searchUnreadableSummary = summary;
    harness.access.searchUnreadableButton = unreadableButton;
    harness.access.renderSearchStatusBody();
    expect([...toneClasses]).toEqual(['is-success']);
    expect(setHeadline).toHaveBeenCalledWith(t('searchOverviewReady'));
    expect(setMeta).toHaveBeenCalledWith(`${formatNumber(8)} / ${formatNumber(8)}`);
    expect(setDetail).toHaveBeenCalledWith(t('searchSharedUnreadableDetail', { count: 2 }));
    expect(row.hidden).toBe(false);
    expect(summary.textContent).toBe(t('unreadableFilesCount', { count: 2 }));
    expect(unreadableButton.hidden).toBe(false);

    unreadableModal.mockClear();
    harness.access.openUnreadableFilesDialog();
    expect(unreadableModal).toHaveBeenCalledOnce();
    const [modalApp, modalOptions] = unreadableModal.mock.calls[0] as [
      unknown,
      {
        getDocuments: () => { path: string; reason: string }[];
        returnFocus: unknown;
      },
    ];
    expect(modalApp).toBeTruthy();
    expect(modalOptions.returnFocus).toBe(unreadableButton);
    expect(modalOptions.getDocuments()).toEqual(unreadableList);
  });

  it('읽을 수 없는 파일이 있어도 실패 문서가 남으면 확인 필요 상태와 요약을 함께 표시한다', () => {
    const harness = createControlsHarness({
      status: {
        indexedDocuments: 7,
        totalCandidates: 10,
        failedDocuments: 1,
        unreadableDocuments: 2,
        deferredDocuments: 0,
      },
    });
    const toneClasses = new Set(['is-neutral']);
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    const row = { hidden: true };
    const summary = {
      textContent: '',
      setText(value: string) {
        this.textContent = value;
      },
    };
    const unreadableButton = harness.createButton(t('unreadableFilesView'));
    unreadableButton.hidden = true;
    harness.access.searchStatusBand = {
      band: {
        isConnected: true,
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) toneClasses.add(cls);
            else toneClasses.delete(cls);
          },
        },
      },
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.searchUnreadableRow = row;
    harness.access.searchUnreadableSummary = summary;
    harness.access.searchUnreadableButton = unreadableButton;
    harness.access.renderSearchStatusBody();
    expect([...toneClasses]).toEqual(['is-warning']);
    expect(setHeadline).toHaveBeenCalledWith(t('overviewCheckRequired'));
    expect(setDetail).toHaveBeenCalledWith(t('overviewSearchFailedDetail', { count: 1 }));
    expect(setMeta).toHaveBeenCalledWith(`${formatNumber(7)} / ${formatNumber(8)}`);
    expect(row.hidden).toBe(false);
    expect(summary.textContent).toBe(t('unreadableFilesCount', { count: 2 }));
  });

  it('일시정지 상태는 준비 중·저하 상태보다 우선해 중립으로 표시한다', () => {
    const harness = createControlsHarness({
      status: {
        state: 'failed',
        paused: true,
        indexedDocuments: 1,
        totalCandidates: 2,
      },
      readiness: 'degraded',
    });
    const toneClasses = new Set(['is-warning']);
    const setHeadline = vi.fn();
    const setMeta = vi.fn();
    const setDetail = vi.fn();
    harness.access.searchStatusBand = {
      band: {
        isConnected: true,
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) toneClasses.add(cls);
            else toneClasses.delete(cls);
          },
        },
      },
      setHeadline,
      setMeta,
      setDetail,
    };
    harness.access.renderSearchStatusBody();
    expect([...toneClasses]).toEqual(['is-neutral']);
    expect(setHeadline).toHaveBeenCalledWith(t('searchSharedPaused'));
    expect(setDetail).toHaveBeenCalledWith(t('searchSharedPausedUnavailableDetail'));
  });
});
