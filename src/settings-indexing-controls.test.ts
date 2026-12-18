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
  const clicks = new Map<string, () => void>();
  const buttons = new Map<string, { disabled: boolean }>();
  const container = {
    setText: () => undefined,
    createDiv: () => container,
    createEl: (
      _tag: string,
      options: { text: string },
      setup: (button: unknown) => void,
    ) => {
      const button = {
        disabled: false,
        title: '',
        addEventListener: (_event: string, listener: () => void) =>
          clicks.set(options.text, listener),
      };
      buttons.set(options.text, button);
      setup(button);
      return button;
    },
  };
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
    buildControlsSection(element: unknown): void;
    getRagStatus(): Promise<unknown>;
  };
  return { container, clicks, buttons, service, plugin, tab, access };
}

describe('lexical 색인 제어', () => {
  it('전체 재인덱싱 버튼은 lexical 서비스의 rebuild를 호출하고 결과를 보고한다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness();
    harness.access.buildControlsSection(harness.container);
    await Promise.resolve();
    const label = t('settingsAuto169');
    expect(harness.buttons.get(label)?.disabled).toBe(false);
    harness.clicks.get(label)?.();
    const result = await (feedback.mock.results[0]?.value as Promise<ActionFeedbackResult>);
    expect(harness.service?.rebuild).toHaveBeenCalledOnce();
    expect(result?.status).toBe('success');
  });

  it('색인 중에는 재인덱싱 버튼을 비활성화하고 rebuild를 호출하지 않는다', async () => {
    feedback.mockClear();
    const harness = createControlsHarness({ isRagIndexing: () => true });
    harness.access.buildControlsSection(harness.container);
    await Promise.resolve();
    const label = t('settingsAuto169');
    expect(harness.buttons.get(label)?.disabled).toBe(true);
    harness.clicks.get(label)?.();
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
