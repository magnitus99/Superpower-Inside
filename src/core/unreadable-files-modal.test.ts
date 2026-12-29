import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, t } from '../i18n';
import type { LexicalUnreadableDocument } from './lexical-index-service';

interface TestEvent {
  type: string;
  preventDefault: () => void;
}

const dom = vi.hoisted(() => {
  class TestElement {
    readonly children: TestElement[] = [];
    readonly tagName: string;
    parentElement: TestElement | null = null;
    className = '';
    textContent = '';
    hidden = false;
    disabled = false;
    focused = false;
    isConnected = true;
    dataset: Record<string, string | undefined> = {};
    ownerDocument: { activeElement: TestElement | null } = { activeElement: null };
    private readonly attributes = new Map<string, string>();
    private readonly listeners = new Map<string, Array<(event: TestEvent) => void>>();

    constructor(tagName = 'div') {
      this.tagName = tagName.toUpperCase();
    }

    createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
      return this.createEl('div', options);
    }

    createSpan(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
      return this.createEl('span', options);
    }

    createEl(
      tagName: string,
      options?: { cls?: string; text?: string; attr?: Record<string, string> },
    ) {
      const element = new TestElement(tagName);
      element.ownerDocument = this.ownerDocument;
      if (options?.cls) element.className = options.cls;
      if (options?.text !== undefined) element.textContent = options.text;
      for (const [name, value] of Object.entries(options?.attr ?? {})) {
        element.setAttribute(name, value);
      }
      element.parentElement = this;
      this.children.push(element);
      return element;
    }

    addClass(cls: string): void {
      const classes = new Set(this.className.split(' ').filter((value) => value.length > 0));
      classes.add(cls);
      this.className = [...classes].join(' ');
    }

    hasClass(cls: string): boolean {
      return this.className.split(' ').includes(cls);
    }

    empty(): void {
      this.children.length = 0;
      this.textContent = '';
    }

    setText(text: string): void {
      this.textContent = text;
    }

    setAttribute(name: string, value: string): void {
      this.attributes.set(name, value);
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    addEventListener(type: string, listener: (event: TestEvent) => void): void {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    dispatchEvent(type: string): void {
      const event: TestEvent = { type, preventDefault: () => {} };
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
    }

    focus(): void {
      this.focused = true;
      this.ownerDocument.activeElement = this;
    }

    querySelector<T extends TestElement = TestElement>(selector: string): T | null {
      return (this.findDescendants(selector)[0] ?? null) as T | null;
    }

    querySelectorAll<T extends TestElement = TestElement>(selector: string): T[] {
      return this.findDescendants(selector) as T[];
    }

    private findDescendants(selector: string): TestElement[] {
      const found: TestElement[] = [];
      for (const child of this.children) {
        if (selector.startsWith('.') ? child.hasClass(selector.slice(1)) : child.tagName === selector.toUpperCase()) {
          found.push(child);
        }
        found.push(...child.findDescendants(selector));
      }
      return found;
    }
  }

  class Modal {
    app: unknown;
    title = '';
    contentEl = new TestElement('div');
    modalEl = new TestElement('div');
    opened = false;
    closed = false;
    constructor(app: unknown) {
      this.app = app;
    }
    setTitle(text: string) {
      this.title = text;
      return this;
    }
    open() {
      this.opened = true;
      (this as unknown as { onOpen?: () => void }).onOpen?.();
      return this;
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      (this as unknown as { onClose?: () => void }).onClose?.();
      return this;
    }
  }

  class Notice {
    constructor(public readonly message: string) {}
  }

  function setIcon(element: TestElement, name: string): void {
    element.setAttribute('data-icon', name);
  }

  return { TestElement, Modal, Notice, setIcon };
});

vi.mock('obsidian', () => ({
  Modal: dom.Modal,
  Notice: dom.Notice,
  setIcon: dom.setIcon,
  TFile: class {},
}));

const { openUnreadableFilesModal } = await import('./unreadable-files-modal');
const { buildUnreadableReport, getUnreadableReasonLabel } = await import('./unreadable-report');

type TestElement = InstanceType<typeof dom.TestElement>;

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => setLanguage('ko'));

function createHarness(options: { existing?: string[]; failCreate?: boolean; failOpen?: boolean } = {}) {
  const paths = new Set(options.existing ?? []);
  const created: { path: string; data: string }[] = [];
  const opened: string[] = [];
  const vault = {
    getAbstractFileByPath: (path: string) => (paths.has(path) ? { path } : null),
    create: (path: string, data: string) => {
      if (options.failCreate) return Promise.reject(new Error('synthetic write failure'));
      paths.add(path);
      created.push({ path, data });
      return Promise.resolve({ path });
    },
  };
  const workspace = {
    getLeaf: () => ({
      openFile: (file: { path: string }) => {
        if (options.failOpen) return Promise.reject(new Error('synthetic open failure'));
        opened.push(file.path);
        return Promise.resolve();
      },
    }),
  };
  const app = { vault, workspace };
  const returnFocus = new dom.TestElement('button');
  return { app, vault, workspace, created, opened, paths, returnFocus };
}

function openModal(
  documents: readonly LexicalUnreadableDocument[],
  harness: ReturnType<typeof createHarness>,
): { modal: InstanceType<typeof dom.Modal>; root: TestElement } {
  const modal = openUnreadableFilesModal(harness.app as never, {
    getDocuments: () => documents,
    returnFocus: harness.returnFocus as never,
  });
  return { modal: modal as unknown as InstanceType<typeof dom.Modal>, root: (modal as unknown as { contentEl: TestElement }).contentEl };
}

const documents: LexicalUnreadableDocument[] = [
  { path: 'Synthetic/Photo.png', reason: 'binary' },
  { path: 'Synthetic/Broken.md', reason: 'corrupt' },
  { path: 'Synthetic/Unknown.md', reason: 'synthetic-new-code' },
];

describe('읽을 수 없는 파일 모달', () => {
  it('제목·설명·정확한 경로와 이유 라벨 목록을 보여 주고 접근성 연결을 갖춘다', () => {
    const harness = createHarness();
    const { modal, root } = openModal(documents, harness);
    expect(modal.opened).toBe(true);
    expect(modal.title).toBe(t('unreadableFilesTitle'));
    expect(root.hasClass('superpower-inside-unreadable-modal')).toBe(true);
    const description = root.querySelector('.superpower-inside-unreadable-description');
    expect(description?.textContent).toBe(t('unreadableFilesDescription'));
    const scroll = root.querySelector('.superpower-inside-unreadable-scroll');
    expect(scroll?.getAttribute('role')).toBe('region');
    expect(scroll?.getAttribute('tabindex')).toBe('0');
    expect(scroll?.getAttribute('aria-label')).toBe(t('unreadableFilesListLabel'));
    expect(description?.getAttribute('id')).toBeTruthy();
    expect(scroll?.getAttribute('aria-describedby')).toBe(description?.getAttribute('id') ?? null);
    const rows = root.querySelectorAll('.superpower-inside-unreadable-row');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.querySelector('.superpower-inside-unreadable-path')?.textContent)).toEqual([
      'Synthetic/Broken.md',
      'Synthetic/Photo.png',
      'Synthetic/Unknown.md',
    ]);
    expect(
      rows.map((row) => row.querySelector('.superpower-inside-unreadable-reason')?.textContent),
    ).toEqual([
      getUnreadableReasonLabel('corrupt'),
      getUnreadableReasonLabel('binary'),
      getUnreadableReasonLabel('synthetic-new-code'),
    ]);
    const status = root.querySelector('.superpower-inside-unreadable-status');
    expect(status?.getAttribute('role')).toBe('status');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    const error = root.querySelector('.superpower-inside-unreadable-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.hidden).toBe(true);
    const reportButton = root.querySelector('.superpower-inside-unreadable-report');
    expect(reportButton?.hasClass('is-primary')).toBe(true);
    expect(
      reportButton?.querySelector('.superpower-inside-button-label')?.textContent,
    ).toBe(t('unreadableReportCreate'));
  });

  it('Markdown 보고서를 만들고 생성 경로를 표시하며 사용자가 열 수 있게 한다', async () => {
    const harness = createHarness();
    const { modal, root } = openModal(documents, harness);
    const reportButton = root.querySelector('.superpower-inside-unreadable-report')!;
    reportButton.dispatchEvent('click');
    await flush();
    const expectedPath = `${t('unreadableReportFileName', { count: 3 })}.md`;
    expect(harness.created).toEqual([
      { path: expectedPath, data: buildUnreadableReport(documents) },
    ]);
    const statusText = root.querySelector('.superpower-inside-unreadable-status-text');
    expect(statusText?.textContent).toBe(t('unreadableReportCreated', { path: expectedPath }));
    const openButton = root.querySelector('.superpower-inside-unreadable-open');
    expect(openButton?.hidden).toBe(false);
    expect(modal.contentEl.ownerDocument.activeElement).toBe(openButton);
    expect(reportButton.disabled).toBe(false);
    expect(
      reportButton.querySelector('.superpower-inside-button-label')?.textContent,
    ).toBe(t('unreadableReportCreate'));

    openButton!.dispatchEvent('click');
    await flush();
    expect(harness.opened).toEqual([expectedPath]);
    expect(root.querySelector('.superpower-inside-unreadable-error')?.hidden).toBe(true);
  });

  it('같은 이름의 파일이 있으면 덮어쓰지 않고 접미사를 붙인다', async () => {
    const base = t('unreadableReportFileName', { count: 3 });
    const harness = createHarness({ existing: [`${base}.md`, `${base} (2).md`] });
    const { root } = openModal(documents, harness);
    root.querySelector('.superpower-inside-unreadable-report')!.dispatchEvent('click');
    await flush();
    expect(harness.created[0]?.path).toBe(`${base} (3).md`);
    expect(harness.paths.has(`${base}.md`)).toBe(true);
  });

  it('보고서 생성 실패는 복구 안내를 같은 영역에 남기고 모달을 닫지 않는다', async () => {
    const harness = createHarness({ failCreate: true });
    const { modal, root } = openModal(documents, harness);
    const reportButton = root.querySelector('.superpower-inside-unreadable-report')!;
    reportButton.dispatchEvent('click');
    await flush();
    const error = root.querySelector('.superpower-inside-unreadable-error');
    expect(error?.hidden).toBe(false);
    expect(error?.textContent).toBe(
      t('unreadableReportFailed', { message: t('userFacingErrorOperationFailed') }),
    );
    expect(error?.textContent).not.toContain('synthetic write failure');
    expect(modal.closed).toBe(false);
    expect(reportButton.disabled).toBe(false);
    expect(
      reportButton.querySelector('.superpower-inside-button-label')?.textContent,
    ).toBe(t('unreadableReportCreate'));
    expect(modal.contentEl.ownerDocument.activeElement).toBe(reportButton);
  });

  it('보고서 열기 실패도 같은 오류 영역에 안내하고 모달을 유지한다', async () => {
    const harness = createHarness({ failOpen: true });
    const { modal, root } = openModal(documents, harness);
    root.querySelector('.superpower-inside-unreadable-report')!.dispatchEvent('click');
    await flush();
    root.querySelector('.superpower-inside-unreadable-open')!.dispatchEvent('click');
    await flush();
    const error = root.querySelector('.superpower-inside-unreadable-error');
    expect(error?.hidden).toBe(false);
    expect(error?.textContent).toBe(
      t('unreadableReportOpenFailed', { message: t('userFacingErrorOperationFailed') }),
    );
    expect(error?.textContent).not.toContain('synthetic open failure');
    expect(modal.closed).toBe(false);
  });

  it('닫으면 원래 버튼으로 포커스를 돌려주고 빈 목록도 안내한다', () => {
    const harness = createHarness();
    const { modal, root } = openModal([], harness);
    expect(root.querySelector('.superpower-inside-unreadable-empty')?.textContent).toBe(
      t('unreadableFilesEmpty'),
    );
    expect(root.querySelectorAll('.superpower-inside-unreadable-row')).toHaveLength(0);
    modal.close();
    expect(modal.closed).toBe(true);
    expect(harness.returnFocus.focused).toBe(true);
  });
});
