import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  Modal: class {},
  App: class {},
}));

import { EditMessageModal } from './edit-modal';
import { t } from '../i18n';

type FakeEvent = {
  preventDefault?: () => void;
  stopPropagation?: () => void;
  ctrlKey?: boolean;
  metaKey?: boolean;
  key?: string;
};

class FakeElement {
  children: FakeElement[] = [];
  listeners = new Map<string, (event: FakeEvent) => void>();
  classes = new Set<string>();
  attributes = new Map<string, string>();
  dataset: Record<string, string | undefined> = {};
  className = '';
  textContent = '';
  value = '';
  rows = '';
  htmlFor = '';
  id = '';
  disabled = false;
  focused = false;
  selectionStart = 0;
  selectionEnd = 0;
  constructor(readonly tagName = 'div') {}
  get classList() {
    return {
      contains: (name: string) => this.classes.has(name),
      add: (name: string) => {
        for (const token of name.split(/\s+/).filter(Boolean)) this.classes.add(token);
      },
    };
  }
  addClass(value: string) {
    for (const token of value.split(/\s+/).filter(Boolean)) this.classes.add(token);
  }
  empty() {
    this.children = [];
  }
  createDiv(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.createEl('div', options);
  }
  createSpan(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.createEl('span', options);
  }
  createEl(
    tag: string,
    options: {
      cls?: string;
      text?: string;
      attr?: Record<string, string>;
      value?: string;
      type?: string;
    } = {},
  ) {
    const child = new FakeElement(tag);
    if (options.cls) child.addClass(options.cls);
    if (options.text) child.textContent = options.text;
    if (options.value) child.value = options.value;
    for (const [key, value] of Object.entries(options.attr ?? {})) child.setAttribute(key, value);
    this.children.push(child);
    return child;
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
  setSelectionRange(start: number, end: number) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  setText(value: string) {
    this.textContent = value;
  }
  click() {
    this.listeners.get('click')?.({ preventDefault: vi.fn() });
  }
}

function descendants(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [];
  for (const child of root.children) result.push(child, ...descendants(child));
  return result;
}

function buttonLabel(element: FakeElement): string {
  const label = descendants(element).find((child) => child.classes.has('superpower-inside-button-label'));
  return label?.textContent ?? element.textContent;
}

interface TestModal {
  app: unknown;
  contentEl: FakeElement;
  modalTitle: string;
  closed: boolean;
  originalContent: string;
  onSave: (text: string) => void;
  setTitle(value: string): void;
  onOpen(): void;
  onClose(): void;
  close(): void;
}

function createModal(original: string, onSave: (value: string) => void) {
  const instance = Object.create(EditMessageModal.prototype) as TestModal;
  instance.app = {};
  instance.contentEl = new FakeElement('div');
  instance.modalTitle = '';
  instance.closed = false;
  instance.originalContent = original;
  instance.onSave = onSave;
  instance.setTitle = (value: string) => {
    instance.modalTitle = value;
  };
  instance.close = () => {
    instance.closed = true;
    instance.onClose();
  };
  instance.onOpen();
  return { instance };
}

describe('메시지 편집 모달', () => {
  it('제목과 필드 라벨을 두고 원문을 채우며 커서를 끝에 둔다, 빈 입력은 저장하지 않는다', () => {
    const saved = vi.fn();
    const { instance } = createModal('원래 질문', saved);
    const root = instance.contentEl;
    expect(instance.modalTitle).toBe(t('editMessageTitle'));
    expect(root.classes.has('superpower-inside-edit-modal')).toBe(true);
    const textarea = descendants(root).find((child) => child.tagName === 'textarea') as FakeElement;
    const label = descendants(root).find((child) => child.tagName === 'label') as FakeElement;
    expect(label.textContent).toBe(t('chatQuestionLabel'));
    expect(label.htmlFor).toBe(textarea.id);
    expect(textarea.value).toBe('원래 질문');
    expect(textarea.focused).toBe(true);
    expect(textarea.selectionStart).toBe('원래 질문'.length);
    expect(textarea.selectionEnd).toBe('원래 질문'.length);

    textarea.value = '   ';
    textarea.listeners.get('keydown')?.({
      ctrlKey: true,
      metaKey: false,
      key: 'Enter',
      preventDefault: vi.fn(),
    });
    expect(saved).not.toHaveBeenCalled();
    expect(instance.closed).toBe(false);
  });

  it('저장 버튼과 Ctrl/Cmd+Enter는 trim한 텍스트로 저장하고 닫으며 취소는 저장하지 않는다', () => {
    const saved = vi.fn();
    const { instance } = createModal('원래 질문', saved);
    const root = instance.contentEl;
    const textarea = descendants(root).find((child) => child.tagName === 'textarea') as FakeElement;
    const buttons = descendants(root).filter(
      (child) => child.tagName === 'button' && child.classes.has('superpower-inside-button'),
    );
    expect(buttons.map(buttonLabel)).toEqual([t('cancel'), t('sendButton')]);
    const save = buttons[1];

    textarea.value = '  수정한 질문  ';
    save.click();
    expect(saved).toHaveBeenCalledExactlyOnceWith('수정한 질문');
    expect(instance.closed).toBe(true);
    expect(root.children).toHaveLength(0);

    const second = createModal('두 번째 질문', saved);
    const secondTextarea = descendants(second.instance.contentEl).find(
      (child) => child.tagName === 'textarea',
    ) as FakeElement;
    secondTextarea.value = '키보드 저장';
    const preventDefault = vi.fn();
    secondTextarea.listeners.get('keydown')?.({
      ctrlKey: false,
      metaKey: true,
      key: 'Enter',
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(saved).toHaveBeenLastCalledWith('키보드 저장');
    expect(second.instance.closed).toBe(true);

    const third = createModal('취소할 질문', saved);
    const thirdCancel = descendants(third.instance.contentEl).find(
      (child) => child.tagName === 'button' && buttonLabel(child) === t('cancel'),
    ) as FakeElement;
    thirdCancel.click();
    expect(third.instance.closed).toBe(true);
    expect(saved).toHaveBeenCalledTimes(2);
  });
});
