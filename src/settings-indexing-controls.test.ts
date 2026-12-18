import { describe, expect, it, vi } from 'vitest';
import type { ActionFeedbackResult, RunActionWithFeedbackOptions } from './utils/action-feedback';

const feedback = vi.hoisted(() =>
  vi.fn(async (options: RunActionWithFeedbackOptions) => options.action()),
);
vi.mock('./utils/action-feedback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./utils/action-feedback')>();
  feedback.mockImplementation(actual.runActionWithFeedback);
  return { ...actual, runActionWithFeedback: feedback };
});
vi.mock('obsidian', () => ({
  PluginSettingTab: class {},
  Modal: class {},
  Notice: class {},
  Plugin: class {},
  Platform: { isDesktopApp: true },
}));

import { DEFAULT_SETTINGS, SuperpowerInsideSettingTab } from './settings';
import { t } from './i18n';

function createControlsHarness(overrides: {
  isRagIndexing?: () => boolean;
  service?: {
    rebuild: ReturnType<typeof vi.fn>;
    getStatus: () => { state: string; indexedDocuments: number };
  } | null;
} = {}) {
  const service = overrides.service === undefined
    ? {
        rebuild: vi.fn(() => Promise.resolve()),
        getStatus: () => ({ state: 'ready', indexedDocuments: 2 }),
      }
    : overrides.service;
  const plugin = {
    settings: structuredClone(DEFAULT_SETTINGS),
    refreshBus: { emit: vi.fn() },
    isRagIndexing: overrides.isRagIndexing ?? (() => false),
    getRagRuntimeState: () => ({
      ragStatus: null,
      hasIndexer: service !== null,
      lastInitError: null,
      lastInitSkippedReason: null,
    }),
    getLexicalIndexService: () => service,
    initRAG: vi.fn(() => Promise.resolve()),
    ensureRagRuntimeInitialized: vi.fn(() => Promise.resolve(true)),
  };
  const tab = new SuperpowerInsideSettingTab({} as never, plugin as never);
  const access = tab as unknown as {
    runReindexAll(button: unknown): void;
    updateRagControlStates(): void;
    getRagStatus(): Promise<unknown>;
    reindexAllButton: unknown;
    ragStatusBand: unknown;
  };
  const createButton = () => ({
    disabled: false,
    title: '',
    textContent: t('settingsAuto169'),
    addClass: () => undefined,
    removeClass: () => undefined,
    setText: (_text: string) => undefined,
  });
  return { service, plugin, tab, access, createButton };
}

describe('lexical 색인 제어', () => {
  it('전체 재인덱싱 버튼은 lexical 서비스의 rebuild를 호출하고 결과를 보고한다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness();
    const button = harness.createButton();
    harness.access.reindexAllButton = button;
    harness.access.ragStatusBand = null;
    harness.access.updateRagControlStates();
    expect(button.disabled).toBe(false);
    harness.access.runReindexAll(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(harness.service?.rebuild).toHaveBeenCalledOnce();
    expect(result?.status).toBe('success');
  });

  it('색인 중에는 재인덱싱 버튼을 비활성화하고 rebuild를 호출하지 않는다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness({ isRagIndexing: () => true });
    const button = harness.createButton();
    harness.access.reindexAllButton = button;
    harness.access.ragStatusBand = null;
    harness.access.updateRagControlStates();
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(t('ragAutoUpdateAlreadyRunning'));
    harness.access.runReindexAll(button);
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(harness.service?.rebuild).not.toHaveBeenCalled();
    expect(result?.status).toBe('noop');
  });

  it('서비스가 없으면 상태 계산 전에 명시 초기화를 시도한다', async () => {
    const harness = createControlsHarness({ service: null });
    const status = await harness.access.getRagStatus();
    expect(harness.plugin.ensureRagRuntimeInitialized).toHaveBeenCalledOnce();
    expect(status).toBeNull();
  });
});
