import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  notices: [] as string[],
}));

vi.mock('obsidian', () => {
  class Modal {
    app: unknown;
    constructor(app: unknown) {
      this.app = app;
    }
  }
  class Notice {
    constructor(message: string) {
      mocks.notices.push(message);
    }
  }
  return {
    App: class {},
    ItemView: class {},
    Menu: class {},
    Modal,
    Notice,
    Platform: { isDesktopApp: true },
    Plugin: class {},
    PluginSettingTab: class {},
    Setting: class {},
    TFile: class {},
    TFolder: class {},
    requestUrl: vi.fn(),
  };
});

import { ProviderModelImportModal } from './settings';
import { t } from './i18n';

class FakeElement {
  tagName: string;
  children: FakeElement[] = [];
  classes = new Set<string>();
  attributes = new Map<string, string>();
  listeners = new Map<string, (event: unknown) => void>();
  textContent = '';
  value = '';
  checked = false;
  disabled = false;
  focused = false;
  isConnected = true;
  constructor(tagName = 'div') {
    this.tagName = tagName;
  }
  addClass(name: string) {
    this.classes.add(name);
  }
  createDiv(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.append(this.createElement('div', options));
  }
  createEl(
    tagName: string,
    options: { cls?: string; text?: string; attr?: Record<string, string> } = {},
  ) {
    return this.append(this.createElement(tagName, options));
  }
  createSpan(options: { cls?: string; text?: string } = {}) {
    return this.createEl('span', options);
  }
  private createElement(
    tagName: string,
    options: { cls?: string; text?: string; attr?: Record<string, string> } = {},
  ) {
    const child = new FakeElement(tagName);
    for (const name of (options.cls ?? '').split(/\s+/).filter(Boolean)) child.classes.add(name);
    if (options.text) child.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) child.setAttribute(key, value);
    return child;
  }
  private append(child: FakeElement) {
    this.children.push(child);
    return child;
  }
  empty() {
    this.children = [];
  }
  setText(value: string) {
    this.textContent = value;
  }
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null;
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, listener);
  }
  focus() {
    this.focused = true;
  }
  fire(type: string) {
    this.listeners.get(type)?.({});
  }
  click() {
    this.fire('click');
  }
}

interface ModalLike {
  app: unknown;
  contentEl: FakeElement;
  modalTitle: string;
  closed: boolean;
  candidates: Array<{ id: string; name?: string; contextLength?: number }>;
  existingIds: ReadonlySet<string>;
  selectedIds: Set<string>;
  listEl: FakeElement | null;
  countEl: FakeElement | null;
  addButton: FakeElement | null;
  providerName: string;
  onSubmit: (ids: string[]) => Promise<boolean>;
  onOpen(): void;
  setTitle(value: string): void;
  close(): void;
  submitSelection(): Promise<void>;
  renderList(): void;
}

function descendants(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [];
  for (const child of root.children) result.push(child, ...descendants(child));
  return result;
}

function openModal(options: {
  candidates?: Array<{ id: string; name?: string; contextLength?: number }>;
  existingIds?: string[];
  onSubmit?: (ids: string[]) => Promise<boolean>;
} = {}) {
  mocks.notices.length = 0;
  const candidates = options.candidates ?? [
    { id: 'model-z', name: 'Model Z', contextLength: 128000 },
    { id: 'existing-model' },
    { id: 'model-a', name: 'Alpha model', contextLength: 8192 },
    { id: '  ' },
  ];
  const existingIds = new Set(options.existingIds ?? ['existing-model']);
  const onSubmit = vi.fn(options.onSubmit ?? (() => Promise.resolve(true)));
  const instance = new ProviderModelImportModal({} as never, {
    providerName: 'Synthetic Provider',
    candidates,
    existingIds,
    onSubmit,
  }) as unknown as ModalLike;
  instance.contentEl = new FakeElement('div');
  instance.modalTitle = '';
  instance.closed = false;
  instance.setTitle = (value: string) => {
    instance.modalTitle = value;
  };
  instance.close = () => {
    instance.closed = true;
  };
  instance.onOpen();
  return { instance, onSubmit };
}

function rows(root: FakeElement): FakeElement[] {
  return descendants(root).filter((child) => child.classes.has('superpower-inside-provider-import-row'));
}

function checkbox(row: FakeElement): FakeElement {
  return descendants(row).find((child) => child.tagName === 'input') as FakeElement;
}

beforeEach(() => {
  mocks.notices.length = 0;
});

describe('제공자 모델 가져오기 선택 모달', () => {
  it('기존·공백 모델을 제외하고 정렬해 표시하며 검색과 선택 요약을 갱신한다', () => {
    const { instance } = openModal();
    expect(instance.modalTitle).toBe(t('providerImportModelsTitle'));
    expect(instance.contentEl.classes.has('superpower-inside-provider-import-modal')).toBe(true);
    expect(instance.candidates.map((model) => model.id)).toEqual(['model-a', 'model-z']);
    expect(rows(instance.contentEl)).toHaveLength(2);
    expect(
      JSON.stringify(rows(instance.contentEl).map((row) => descendants(row).map((el) => el.textContent))),
    ).toContain(t('providerImportContext', { v0: 128000 }));
    const search = descendants(instance.contentEl).find(
      (child) => child.getAttribute('aria-label') === t('providerImportSearchPlaceholder'),
    ) as FakeElement;
    expect(search.focused).toBe(true);
    search.value = 'alpha';
    search.fire('input');
    expect(rows(instance.contentEl)).toHaveLength(1);
    expect(instance.countEl?.textContent).toBe(t('providerImportCount', { v0: 0, v1: 1 }));
    search.value = 'missing';
    search.fire('input');
    expect(rows(instance.contentEl)).toHaveLength(0);
    expect(
      descendants(instance.contentEl).some((child) =>
        child.classes.has('superpower-inside-provider-import-empty'),
      ),
    ).toBe(true);
  });

  it('행 체크박스 선택을 모아 추가 버튼 활성화·제출하고 성공 시 닫는다', async () => {
    const { instance, onSubmit } = openModal();
    expect(instance.addButton?.disabled).toBe(true);
    const first = rows(instance.contentEl)[0];
    const firstCheckbox = checkbox(first);
    firstCheckbox.checked = true;
    firstCheckbox.fire('change');
    expect(instance.addButton?.disabled).toBe(false);
    expect(instance.countEl?.textContent).toBe(t('providerImportCount', { v0: 1, v1: 2 }));
    expect(firstCheckbox.checked).toBe(true);
    firstCheckbox.checked = false;
    firstCheckbox.fire('change');
    expect(instance.addButton?.disabled).toBe(true);
    const second = checkbox(rows(instance.contentEl)[1]);
    second.checked = true;
    second.fire('change');
    instance.addButton?.click();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(['model-z']);
    expect(instance.closed).toBe(true);
  });

  it('제출 실패는 알림을 표시하고 모달을 유지하며 버튼을 다시 활성화한다', async () => {
    const { instance, onSubmit } = openModal({
      onSubmit: () => Promise.reject(new Error('synthetic import failure')),
    });
    const only = checkbox(rows(instance.contentEl)[0]);
    only.checked = true;
    only.fire('change');
    instance.addButton?.click();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(instance.closed).toBe(false);
    expect(mocks.notices).toEqual([
      t('autoSaveFailedNotice', { message: t('userFacingErrorOperationFailed') }),
    ]);
    expect(instance.addButton?.disabled).toBe(false);
  });

  it('추가할 모델이 없으면 빈 안내와 비활성 버튼을 유지한다', () => {
    const { instance } = openModal({ candidates: [{ id: 'existing-model' }] });
    expect(rows(instance.contentEl)).toHaveLength(0);
    expect(instance.countEl?.textContent).toBe(t('providerImportCount', { v0: 0, v1: 0 }));
    expect(instance.addButton?.disabled).toBe(true);
    expect(
      descendants(instance.contentEl).some((child) =>
        child.classes.has('superpower-inside-provider-import-empty'),
      ),
    ).toBe(true);
  });
});
