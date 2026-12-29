import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const notices: string[] = [];
  return {
    notices,
    saveAnswerNote: vi.fn(),
  };
});

vi.mock('obsidian', () => ({
  Modal: class {},
  Notice: class {
    constructor(message: string) {
      mocks.notices.push(message);
    }
  },
}));
vi.mock('./persistence', () => ({
  saveAnswerNote: mocks.saveAnswerNote,
}));

import { SaveAnswerModal } from './save-answer-modal';
import { t } from '../i18n';
import type { ChatMessageWithMeta } from './types';

type FakeEvent = {
  preventDefault: () => void;
  stopPropagation: () => void;
  target?: FakeElement;
};

class FakeElement {
  tagName: string;
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  classes = new Set<string>();
  attributes = new Map<string, string>();
  listeners = new Map<string, (event: FakeEvent) => void>();
  dataset: Record<string, string> = {};
  textContent = '';
  value = '';
  type = '';
  required = false;
  disabled = false;
  focused = false;
  selected = false;
  isConnected = true;
  reportValidityResult = true;
  constructor(tagName = 'div') {
    this.tagName = tagName;
  }
  get classList() {
    return {
      add: (name: string) => this.classes.add(name),
      contains: (name: string) => this.classes.has(name),
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (this.classes.has(name)) this.classes.delete(name);
          else this.classes.add(name);
        } else if (force) this.classes.add(name);
        else this.classes.delete(name);
      },
    };
  }
  addClass(name: string) {
    for (const token of name.split(/\s+/).filter(Boolean)) this.classes.add(token);
  }
  removeClass(name: string) {
    for (const token of name.split(/\s+/).filter(Boolean)) this.classes.delete(token);
  }
  createSpan(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.append(this.createElement('span', options));
  }
  querySelector(selector: string): FakeElement | null {
    const className = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (className ? child.classes.has(className) : child.tagName === selector) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  createDiv(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.append(this.createElement('div', options));
  }
  createEl(
    tagName: string,
    options: { cls?: string; text?: string; value?: string; type?: string; attr?: Record<string, string> } = {},
  ) {
    const child = this.createElement(tagName, options);
    this.append(child);
    return child;
  }
  private createElement(
    tagName: string,
    options: { cls?: string; text?: string; value?: string; type?: string; attr?: Record<string, string> } = {},
  ) {
    const child = new FakeElement(tagName);
    if (options.cls) child.addClass(options.cls);
    if (options.text) child.textContent = options.text;
    if (options.value) child.value = options.value;
    if (options.type) child.type = options.type;
    for (const [key, value] of Object.entries(options.attr ?? {})) {
      child.setAttribute(key, value);
    }
    return child;
  }
  private append(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  empty() {
    for (const child of this.children) {
      child.isConnected = false;
      child.parent = null;
    }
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
  addEventListener(type: string, listener: (event: FakeEvent) => void) {
    this.listeners.set(type, listener);
  }
  focus() {
    this.focused = true;
  }
  select() {
    this.selected = true;
  }
  reportValidity() {
    return this.reportValidityResult;
  }
  fire(type: string, event: Partial<FakeEvent> = {}) {
    this.listeners.get(type)?.({
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      target: this,
      ...event,
    });
  }
  click() {
    this.fire('click', { target: this });
  }
}

interface ModalLike {
  app: {
    vault: {
      getAllFolders: () => Array<{ path: string; isRoot: () => boolean }>;
      getAbstractFileByPath: (path: string) => unknown;
    };
    workspace: { getLeaf: (newTab: boolean) => { openFile: (file: unknown) => Promise<void> } };
  };
  message: ChatMessageWithMeta;
  folder: string;
  title: string;
  returnFocus: FakeElement;
  contentEl: FakeElement;
  closed: boolean;
  modalTitle: string;
  setTitle(value: string): void;
  close(): void;
  onClose(): void;
  onOpen(): void;
}

function openSaveModal(options: { folder?: string; missingFolder?: boolean } = {}) {
  const root = new FakeElement('div');
  const returnFocus = new FakeElement('button');
  const openFile = vi.fn().mockResolvedValue(undefined);
  const app = {
    vault: {
      getAllFolders: () => [
        { path: '', isRoot: () => true },
        { path: 'Notes', isRoot: () => false },
      ],
      getAbstractFileByPath: (path: string) =>
        path === 'Examples' && !options.missingFolder ? { path } : null,
    },
    workspace: { getLeaf: vi.fn(() => ({ openFile })) },
  };
  const instance = Object.create(SaveAnswerModal.prototype) as ModalLike;
  instance.app = app;
  instance.message = {
    id: 'answer',
    role: 'assistant',
    content: '저장할 답변 [source-1]',
    status: 'complete',
    citations: [
      {
        id: 'source-1',
        filePath: 'Sources/Note.md',
        status: 'verified',
        preview: '합성 근거',
      },
    ],
    timestamp: 1,
    createdAt: '',
    updatedAt: '',
  };
  instance.folder = options.folder ?? 'Notes';
  instance.title = 'Synthetic answer';
  instance.returnFocus = returnFocus;
  instance.contentEl = root;
  instance.closed = false;
  instance.modalTitle = '';
  instance.setTitle = (value: string) => {
    instance.modalTitle = value;
  };
  instance.close = () => {
    if (instance.closed) return;
    instance.closed = true;
    instance.onClose();
  };
  instance.onOpen();
  return { instance, root, returnFocus, openFile, app };
}

function descendants(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [];
  for (const child of root.children) result.push(child, ...descendants(child));
  return result;
}

function buttonLabel(button: FakeElement): string {
  const label = descendants(button).find((child) => child.classes.has('superpower-inside-button-label'));
  return label?.textContent ?? button.textContent;
}

function buttonElements(root: FakeElement): FakeElement[] {
  return descendants(root).filter((child) => child.tagName === 'button');
}

function submitForm(root: FakeElement): { call: () => void; form: FakeElement } {
  const form = descendants(root).find((child) => child.tagName === 'form') as FakeElement;
  return { form, call: () => form.fire('submit') };
}

beforeEach(() => {
  mocks.notices.length = 0;
  mocks.saveAnswerNote.mockReset();
});

describe('답변 노트 저장 모달', () => {
  it('볼트 루트·기존 폴더·사용자 지정 누락 폴더를 선택지로 채우고 이름 입력에 포커스한다', () => {
    const { instance, root } = openSaveModal({ folder: 'Examples', missingFolder: true });
    expect(instance.modalTitle).toBe(t('messageNewNoteAction'));
    expect(root.classes.has('superpower-inside-save-answer')).toBe(true);
    const select = descendants(root).find((child) => child.tagName === 'select') as FakeElement;
    expect(select.children.map((option) => option.value)).toEqual(['', 'Notes', 'Examples']);
    expect(select.children.map((option) => option.textContent)).toEqual([
      t('answerNoteVaultRoot'),
      'Notes',
      'Examples',
    ]);
    expect(select.value).toBe('Examples');
    const input = descendants(root).find((child) => child.tagName === 'input') as FakeElement;
    expect(input.value).toBe('Synthetic answer');
    expect(input.getAttribute('required')).toBe('');
    expect(input.focused).toBe(true);
    expect(input.selected).toBe(true);
  });

  it('저장 중 중복 실행을 막고 실패하면 입력·버튼을 복원하며 오류를 표시한다', async () => {
    const { instance, root } = openSaveModal();
    const input = descendants(root).find((child) => child.tagName === 'input') as FakeElement;
    const buttons = buttonElements(root);
    const cancel = buttons[0];
    const save = buttons[1];
    const status = descendants(root).find(
      (child) => child.getAttribute('role') === 'status',
    ) as FakeElement;
    let rejectSave!: (error: Error) => void;
    mocks.saveAnswerNote.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectSave = reject;
        }),
    );
    const { call, form } = submitForm(root);
    input.value = 'Changed title';
    call();
    call();

    expect(mocks.saveAnswerNote).toHaveBeenCalledExactlyOnceWith(
      instance.app.vault,
      instance.message,
      'Notes',
      'Changed title',
    );
    expect(save.disabled).toBe(true);
    expect(input.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(buttonLabel(save)).toBe(t('answerNoteSaving'));
    expect(form.reportValidity()).toBe(true);

    rejectSave(
      Object.assign(
        new Error("ENOSPC: no space left on device, write 'C:\\Users\\Synthetic\\note.md'"),
        { code: 'ENOSPC' },
      ),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(save.disabled).toBe(false);
    expect(input.disabled).toBe(false);
    expect(cancel.disabled).toBe(false);
    expect(buttonLabel(save)).toBe(t('answerNoteSaveAction'));
    expect(status.textContent).toBe(
      t('savedAsNewNoteFailedNotice', { message: t('userFacingErrorNoSpace') }),
    );
    expect(status.textContent).not.toContain('ENOSPC');
    expect(status.textContent).not.toContain('Synthetic');
    expect(save.focused).toBe(true);
  });

  it('저장 성공 뒤 열기·닫기 동작과 원래 제어로의 포커스 복귀를 연결한다', async () => {
    const { instance, root, returnFocus, openFile, app } = openSaveModal();
    const file = { path: 'Notes/Out.md' };
    mocks.saveAnswerNote.mockResolvedValue(file);
    const { call } = submitForm(root);
    call();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const buttons = buttonElements(root);
    const status = descendants(root).find(
      (child) => child.getAttribute('role') === 'status',
    ) as FakeElement;
    expect(status.textContent).toBe(t('savedAsNewNoteNotice', { path: file.path }));
    const open = buttons.find((button) => buttonLabel(button) === t('answerNoteOpen'));
    expect(open).toBeDefined();
    expect(open?.focused).toBe(true);

    open?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(app.workspace.getLeaf).toHaveBeenCalledWith(false);
    expect(openFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(instance.closed).toBe(true);
    expect(returnFocus.focused).toBe(true);
  });

  it('닫힌 뒤 늦게 끝난 저장 결과는 연결된 모달을 건드리지 않고 알림만 남긴다', async () => {
    const { instance, root } = openSaveModal();
    let resolveSave!: (file: { path: string }) => void;
    mocks.saveAnswerNote.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { call } = submitForm(root);
    call();
    instance.close();
    root.isConnected = false;
    resolveSave({ path: 'Notes/Late.md' });
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.notices).toEqual([
      t('savedAsNewNoteNotice', { path: 'Notes/Late.md' }),
    ]);
  });
});
