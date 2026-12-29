import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  confirmWithModal: vi.fn<
    (app: unknown, message: string, options?: { confirmText?: string }) => Promise<boolean>
  >(() => Promise.resolve(true)),
  notices: [] as string[],
}));

vi.mock('../utils/modal-prompts', () => ({ confirmWithModal: mocks.confirmWithModal }));
vi.mock('obsidian', () => ({
  Notice: class {
    constructor(message: string) {
      mocks.notices.push(String(message));
    }
  },
  setIcon: vi.fn(),
}));

import { setIcon } from 'obsidian';
import { t, setLanguage } from '../i18n';
import {
  createDefaultPromptEntry,
  createPromptEntry,
  DEFAULT_OBSIDIAN_PROMPT_ID,
  type PromptLibraryEntry,
} from './prompt-library';
import { openPromptLibraryModal } from './prompt-library-modal';
import {
  ExclusiveAsyncAction,
  focusPromptModalTarget,
  getSharedPromptModalAction,
  getPromptModalTabTarget,
  resolvePromptModalSelection,
} from './prompt-library-modal-state';

describe('프롬프트 보관함 모달 상태', () => {
  it('저장 중 다른 변경을 시작하지 않고 실패 종료 후에만 다음 변경을 허용한다', async () => {
    const action = new ExclusiveAsyncAction();
    let releaseFirst: (() => void) | undefined;
    const firstFinished = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const state = { value: '초기' };

    const first = action.tryRun(async () => {
      state.value = '임시 변경';
      await firstFinished;
      state.value = '롤백';
    });
    const skipped = await action.tryRun(() => {
      state.value = '경쟁한 성공';
      return Promise.resolve();
    });

    expect(skipped).toBe(false);
    expect(state.value).toBe('임시 변경');
    releaseFirst?.();
    await first;

    const accepted = await action.tryRun(async () => {
      state.value = '최종 성공';
      return Promise.resolve();
    });
    expect(accepted).toBe(true);
    expect(state.value).toBe('최종 성공');
  });

  it('같은 plugin의 여러 모달은 하나의 변경 잠금을 공유한다', async () => {
    const owner = {};
    const firstModalAction = getSharedPromptModalAction(owner);
    const secondModalAction = getSharedPromptModalAction(owner);
    let releaseFirst: (() => void) | undefined;
    const firstFinished = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const transitions: boolean[] = [];
    const unsubscribe = secondModalAction.subscribe((running) => transitions.push(running));

    const first = firstModalAction.tryRun(() => firstFinished);
    await expect(secondModalAction.tryRun(() => Promise.resolve())).resolves.toBe(false);
    releaseFirst?.();
    await first;
    unsubscribe();

    expect(firstModalAction).toBe(secondModalAction);
    expect(transitions).toEqual([false, true, false]);
  });

  it('다른 모달에서 현재 항목이 삭제되면 활성 항목으로 선택을 복구한다', () => {
    expect(
      resolvePromptModalSelection(
        'deleted-prompt',
        'active-prompt',
        ['default-prompt', 'active-prompt'],
        'default-prompt',
      ),
    ).toBe('active-prompt');
    expect(
      resolvePromptModalSelection(
        'deleted-prompt',
        'missing-active',
        ['default-prompt', 'remaining-prompt'],
        'default-prompt',
      ),
    ).toBe('default-prompt');
  });

  it('변경 작업이 예외로 끝나도 잠금을 해제한다', async () => {
    const action = new ExclusiveAsyncAction();

    await expect(action.tryRun(() => Promise.reject(new Error('저장 실패')))).rejects.toThrow(
      '저장 실패',
    );

    expect(action.isRunning).toBe(false);
    await expect(action.tryRun(() => Promise.resolve())).resolves.toBe(true);
  });

  it('재렌더 후 새로 생성된 제어에 포커스를 복원한다', () => {
    const replacement = { focus: vi.fn(), isConnected: true };
    const querySelector = vi.fn(() => replacement);
    const root = { querySelector } as unknown as HTMLElement;

    expect(focusPromptModalTarget(root, 'titleInput')).toBe(true);
    expect(querySelector).toHaveBeenCalledWith('[data-prompt-focus="titleInput"]:not([disabled])');
    expect(replacement.focus).toHaveBeenCalledOnce();
  });

  it('포커스가 비활성 제어에서 사라져도 다음 Tab을 모달 안으로 되돌린다', () => {
    const first = {} as HTMLElement;
    const middle = {} as HTMLElement;
    const last = {} as HTMLElement;
    const outside = {} as HTMLElement;
    const focusable = [first, middle, last];

    expect(getPromptModalTabTarget(focusable, outside, false)).toBe(first);
    expect(getPromptModalTabTarget(focusable, outside, true)).toBe(last);
    expect(getPromptModalTabTarget(focusable, last, false)).toBe(first);
    expect(getPromptModalTabTarget(focusable, first, true)).toBe(last);
    expect(getPromptModalTabTarget(focusable, middle, false)).toBeNull();
  });
});

interface MockElementOptions {
  cls?: string | string[];
  text?: string;
  value?: string;
  attr?: Record<string, string>;
}

interface MockEvent {
  type: string;
  key?: string;
  shiftKey?: boolean;
  target?: MockElement;
  preventDefault: () => void;
}

interface MockDocumentState {
  activeElement: MockElement | null;
  defaultView: { HTMLElement: typeof MockElement } | null;
}

class MockElement {
  tagName: string;
  children: MockElement[] = [];
  parentElement: MockElement | null = null;
  ownerDocument: MockDocumentState;
  classes = new Set<string>();
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(event: MockEvent) => void>>();
  dataset: Record<string, string> = {};
  value = '';
  tabIndex = 0;
  spellcheck = true;
  rows = 0;
  inert = false;
  private ownText = '';
  private removed = false;

  constructor(
    doc: MockDocumentState,
    tag: string,
    options: MockElementOptions = {},
  ) {
    this.ownerDocument = doc;
    this.tagName = tag.toLowerCase();
    if (options.cls) {
      const list = Array.isArray(options.cls) ? options.cls : [options.cls];
      for (const cls of list) {
        for (const part of cls.split(/\s+/).filter(Boolean)) this.classes.add(part);
      }
    }
    if (options.text) this.ownText = options.text;
    if (options.value !== undefined) this.value = options.value;
    for (const [key, value] of Object.entries(options.attr ?? {})) this.setAttribute(key, value);
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }

  set id(value: string) {
    if (value) this.attributes.set('id', value);
    else this.attributes.delete('id');
  }

  get disabled(): boolean {
    return this.attributes.has('disabled');
  }

  set disabled(value: boolean) {
    if (value) this.attributes.set('disabled', '');
    else this.attributes.delete('disabled');
  }

  get hidden(): boolean {
    return this.attributes.has('hidden');
  }

  set hidden(value: boolean) {
    if (value) this.attributes.set('hidden', '');
    else this.attributes.delete('hidden');
  }

  get isConnected(): boolean {
    return !this.removed;
  }

  get textContent(): string {
    return `${this.ownText}${this.children.map((child) => child.textContent).join('')}`;
  }

  set textContent(value: string) {
    this.clearChildren();
    this.ownText = value ?? '';
  }

  get classList(): {
    add(name: string): void;
    remove(name: string): void;
    contains(name: string): boolean;
    toggle(name: string, force?: boolean): void;
  } {
    return {
      add: (name: string) => this.addClass(name),
      remove: (name: string) => this.removeClass(name),
      contains: (name: string) => this.classes.has(name),
      toggle: (name: string, force?: boolean) => this.toggleClass(name, force),
    };
  }

  addClass(...names: string[]): void {
    for (const name of names) {
      for (const part of name.split(/\s+/).filter(Boolean)) this.classes.add(part);
    }
  }

  removeClass(...names: string[]): void {
    for (const name of names) this.classes.delete(name);
  }

  toggleClass(name: string, force?: boolean): void {
    if (force === undefined) {
      if (this.classes.has(name)) this.classes.delete(name);
      else this.classes.add(name);
      return;
    }
    if (force) this.classes.add(name);
    else this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  empty(): void {
    this.clearChildren();
    this.ownText = '';
  }

  setText(text: string): void {
    this.clearChildren();
    this.ownText = text;
  }

  createEl(tag: string, options: MockElementOptions = {}): MockElement {
    const child = new MockElement(this.ownerDocument, tag, options);
    this.appendChild(child);
    return child;
  }

  createDiv(options: MockElementOptions = {}): MockElement {
    return this.createEl('div', options);
  }

  createSpan(options: MockElementOptions = {}): MockElement {
    return this.createEl('span', options);
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentElement) {
      const siblings = child.parentElement.children;
      const index = siblings.indexOf(child);
      if (index >= 0) siblings.splice(index, 1);
    }
    child.parentElement = this;
    child.removed = false;
    this.children.push(child);
    return child;
  }

  insertBefore(child: MockElement, reference: MockElement): MockElement {
    if (child.parentElement) {
      const siblings = child.parentElement.children;
      const oldIndex = siblings.indexOf(child);
      if (oldIndex >= 0) siblings.splice(oldIndex, 1);
    }
    const index = this.children.indexOf(reference);
    child.parentElement = this;
    child.removed = false;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  before(child: MockElement): void {
    if (this.parentElement) this.parentElement.insertBefore(child, this);
  }

  remove(): void {
    if (!this.parentElement) {
      this.removed = true;
      return;
    }
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
    this.removed = true;
  }

  setAttribute(key: string, value: string): void {
    this.attributes.set(key, String(value));
  }

  getAttribute(key: string): string | null {
    return this.attributes.get(key) ?? null;
  }

  hasAttribute(key: string): boolean {
    return this.attributes.has(key);
  }

  removeAttribute(key: string): void {
    this.attributes.delete(key);
  }

  addEventListener(type: string, listener: (event: MockEvent) => void): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  trigger(type: string, event: Partial<MockEvent> = {}): void {
    const dispatchEvent: MockEvent = {
      type,
      target: this,
      preventDefault: () => undefined,
      ...event,
    };
    for (const listener of this.listeners.get(type) ?? []) listener(dispatchEvent);
  }

  click(): void {
    this.trigger('click', {});
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  getClientRects(): Array<{ width: number; height: number }> {
    return [{ width: 1, height: 1 }];
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const result: MockElement[] = [];
    const visit = (element: MockElement): void => {
      for (const child of element.children) {
        if (matchesSelector(child, selector)) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }

  closest(selector: string): MockElement | null {
    if (matchesSelector(this, selector)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }

  private clearChildren(): void {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
  }
}

function matchesSelector(element: MockElement, selector: string): boolean {
  return selector.split(',').some((part) => matchesSimple(element, part.trim()));
}

function matchesSimple(element: MockElement, raw: string): boolean {
  if (!raw) return false;
  let rest = raw;
  for (const match of raw.matchAll(/:not\(([^)]+)\)/g)) {
    if (matchesCondition(element, match[1].trim())) return false;
  }
  rest = rest.replace(/:not\([^)]+\)/g, '');
  for (const match of rest.matchAll(/\[([^\]]+)\]/g)) {
    if (!matchesAttribute(element, match[1])) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, '').trim();
  if (!rest || rest === '*') return true;
  if (rest.includes('.')) {
    const [tag, ...classes] = rest.split('.');
    return (
      Boolean(tag) &&
      (tag === '*' || element.tagName === tag.toLowerCase()) &&
      classes.every((className) => element.classes.has(className))
    );
  }
  return element.tagName === rest.toLowerCase();
}

function matchesCondition(element: MockElement, condition: string): boolean {
  const attr = condition.match(/^\[([^\]]+)\]$/);
  if (attr) return matchesAttribute(element, attr[1]);
  return matchesSimple(element, condition);
}

function matchesAttribute(element: MockElement, spec: string): boolean {
  const parts = spec.split('=');
  const key = parts[0]?.trim() ?? '';
  if (parts.length === 1) return element.hasAttribute(key);
  let value = parts.slice(1).join('=').trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return element.getAttribute(key) === value;
}

function descendants(root: MockElement): MockElement[] {
  const result: MockElement[] = [];
  const visit = (element: MockElement): void => {
    for (const child of element.children) {
      result.push(child);
      visit(child);
    }
  };
  visit(root);
  return result;
}

function byClass(root: MockElement, className: string): MockElement | null {
  return descendants(root).find((element) => element.classes.has(className)) ?? null;
}

function findAllByClass(root: MockElement, className: string): MockElement[] {
  return descendants(root).filter((element) => element.classes.has(className));
}

function byTag(root: MockElement, tag: string): MockElement | null {
  return descendants(root).find((element) => element.tagName === tag.toLowerCase()) ?? null;
}

function byAttr(root: MockElement, name: string, value: string): MockElement | null {
  return descendants(root).find((element) => element.getAttribute(name) === value) ?? null;
}

function findButtonByText(root: MockElement, text: string): MockElement {
  const button = descendants(root).find(
    (element) => element.tagName === 'button' && element.textContent.trim() === text,
  );
  if (!button) throw new Error(`버튼을 찾지 못했습니다: ${text}`);
  return button;
}

function findDraftReason(root: MockElement): MockElement {
  const reason = descendants(root).find(
    (element) =>
      element.classes.has('superpower-inside-prompt-action-help') &&
      element.getAttribute('role') === 'status',
  );
  if (!reason) throw new Error('초안 안내를 찾지 못했습니다');
  return reason;
}

function findListRowByTitle(root: MockElement, title: string): MockElement {
  const row = findAllByClass(root, 'superpower-inside-list-row').find(
    (candidate) =>
      byClass(candidate, 'superpower-inside-list-row-title')?.textContent.trim() === title,
  );
  if (!row) throw new Error(`목록 행을 찾지 못했습니다: ${title}`);
  return row;
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function createPromptFixture(): {
  defaultEntry: PromptLibraryEntry;
  userEntry: PromptLibraryEntry;
} {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    defaultEntry: createDefaultPromptEntry(now),
    userEntry: createPromptEntry({
      title: '사용자 프롬프트',
      description: '설명',
      content: '사용자 본문',
      source: 'user',
      now,
    }),
  };
}

function openModal(
  options: {
    library?: PromptLibraryEntry[];
    activeId?: string;
    currentSessionPrompt?: string | null;
    onApplyToSession?: (prompt: string) => void;
  } = {},
) {
  const documentState: MockDocumentState = { activeElement: null, defaultView: null };
  documentState.defaultView = { HTMLElement: MockElement };
  const root = new MockElement(documentState, 'div');
  const library = options.library ?? [createDefaultPromptEntry('2026-01-01T00:00:00.000Z')];
  const activeId = options.activeId ?? library[0]?.id ?? DEFAULT_OBSIDIAN_PROMPT_ID;
  const saveSettings = vi.fn((_options?: { reinitSearch: boolean; reinitMcp: boolean }) =>
    Promise.resolve({
      success: true,
    }),
  );
  const plugin = {
    app: {},
    settings: {
      chat: {
        promptLibrary: library,
        activePromptId: activeId,
        systemPrompt: '',
        defaultModel: 'ollama:llama3.1',
        saveFolder: '',
        mcpToolExecutionPolicy: 'always-auto' as const,
        autoSaveEnabled: false,
        autoSaveDebounceMs: 3000,
        mcpMentionOnly: false,
      },
    },
    saveSettings,
  };
  const opener = new MockElement(documentState, 'button');
  documentState.activeElement = opener;
  const onClose = vi.fn();
  openPromptLibraryModal({
    containerEl: root as unknown as HTMLElement,
    plugin: plugin as never,
    currentSessionPrompt: options.currentSessionPrompt ?? null,
    selectedModel: 'ollama:llama3.1',
    ...(options.onApplyToSession ? { onApplyToSession: options.onApplyToSession } : {}),
    onClose,
  });
  const overlay = root.children[0];
  const modal = byClass(root, 'superpower-inside-prompt-modal');
  if (!overlay || !modal) throw new Error('모달이 열리지 않았습니다');
  return { documentState, root, overlay, modal, plugin, saveSettings, opener, onClose };
}

describe('프롬프트 보관함 모달 DOM 계약', () => {
  it('제목·닫기·본문·하단 행동 행과 프리미티브 문법을 구성한다', () => {
    setLanguage('ko');
    mocks.notices.length = 0;
    mocks.confirmWithModal.mockReset().mockResolvedValue(true);
    const { defaultEntry, userEntry } = createPromptFixture();
    const applied = vi.fn();
    const { modal, documentState } = openModal({
      library: [defaultEntry, userEntry],
      activeId: defaultEntry.id,
      onApplyToSession: applied,
    });

    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    const heading = byAttr(modal, 'role', 'heading');
    expect(heading?.tagName).toBe('div');
    expect(heading?.classes.has('superpower-inside-prompt-heading')).toBe(true);
    expect(heading?.getAttribute('aria-level')).toBe('2');
    expect(heading?.textContent).toBe(t('promptLibraryTitle'));
    expect(modal.getAttribute('aria-labelledby')).toBe(heading?.getAttribute('id'));
    const closeButton = byAttr(modal, 'data-prompt-focus', 'closeButton');
    expect(closeButton?.classes.has('superpower-inside-icon-button')).toBe(true);
    expect(closeButton?.getAttribute('aria-label')).toBe(t('closeLabel'));
    expect(closeButton?.getAttribute('title')).toBe(t('closeLabel'));
    expect(setIcon).toHaveBeenCalledWith(expect.anything(), 'x');
    expect(documentState.activeElement).toBe(closeButton);

    const form = byTag(modal, 'form');
    expect(form?.getAttribute('novalidate')).toBe('true');
    const body = byClass(modal, 'superpower-inside-prompt-body');
    const footer = byClass(modal, 'superpower-inside-prompt-footer');
    expect(body?.parentElement).toBe(form);
    expect(footer?.parentElement).toBe(form);
    expect(form?.children.indexOf(body as MockElement)).toBeLessThan(
      form?.children.indexOf(footer as MockElement) ?? -1,
    );

    const listTitles = findAllByClass(modal, 'superpower-inside-section-title').map(
      (element) => element.textContent.trim(),
    );
    expect(listTitles).toEqual([t('promptListSectionTitle'), t('promptEditorSectionTitle')]);
    const newButton = byAttr(modal, 'data-prompt-focus', 'newPromptButton');
    expect(newButton?.classes.has('superpower-inside-icon-button')).toBe(true);
    expect(newButton?.getAttribute('aria-label')).toBe(t('newPromptButton'));
    expect(newButton?.getAttribute('title')).toBe(t('newPromptButton'));

    const rows = findAllByClass(modal, 'superpower-inside-list-row');
    expect(rows.length).toBe(2);
    expect(rows[0]?.classes.has('is-active')).toBe(true);
    expect(byClass(rows[0], 'superpower-inside-list-row-button')?.tagName).toBe(
      'button',
    );
    expect(
      byClass(rows[0], 'superpower-inside-list-row-badge')?.textContent,
    ).toBe(t('globalDefault'));
    expect(
      byClass(rows[1], 'superpower-inside-list-row-badge'),
    ).toBeNull();
    expect(byClass(rows[0], 'superpower-inside-list-row-icon')).not.toBeNull();
    expect(byClass(rows[0], 'superpower-inside-list-row-chevron')).not.toBeNull();
    const activeRowButton = byClass(rows[0], 'superpower-inside-list-row-button');
    expect(activeRowButton?.getAttribute('aria-current')).toBe('true');
    expect(activeRowButton?.getAttribute('data-prompt-focus')).toBe('selectedPrompt');
    expect(
      byClass(rows[1], 'superpower-inside-list-row-button')?.getAttribute(
        'aria-current',
      ),
    ).toBeNull();

    const fieldLabels = descendants(modal).filter((element) => element.tagName === 'label');
    const labelFor = (id: string): string | null =>
      fieldLabels.find((label) => label.getAttribute('for') === id)?.textContent ?? null;
    const titleInput = byAttr(modal, 'data-prompt-focus', 'titleInput');
    expect(labelFor(titleInput?.getAttribute('id') ?? '')).toBe(t('titleLabel'));
    expect(titleInput?.getAttribute('type')).toBe('text');
    const descriptionInput = descendants(modal).find(
      (element) =>
        element.tagName === 'input' &&
        labelFor(element.getAttribute('id') ?? '') === t('descriptionLabel'),
    );
    expect(descriptionInput?.value).toBe(defaultEntry.description);
    const contentInput = byClass(modal, 'superpower-inside-prompt-textarea');
    expect(contentInput?.tagName).toBe('textarea');
    expect(labelFor(contentInput?.getAttribute('id') ?? '')).toBe(t('systemPrompt'));
    expect(contentInput?.getAttribute('aria-describedby')).toBe(
      byAttr(modal, 'role', 'alert')?.getAttribute('id'),
    );
    expect(contentInput?.value).toBe(defaultEntry.content);
    const feedback = byAttr(modal, 'role', 'alert');
    expect(feedback?.getAttribute('aria-live')).toBe('assertive');
    expect(feedback?.getAttribute('aria-atomic')).toBe('true');

    const actions = byClass(footer as MockElement, 'superpower-inside-modal-actions');
    const actionButtons = actions
      ? descendants(actions).filter((element) => element.tagName === 'button')
      : [];
    const primaryButtons = actionButtons.filter((button) => button.classes.has('is-primary'));
    expect(primaryButtons.length).toBe(1);
    expect(primaryButtons[0]?.textContent).toBe(t('save'));
    expect(primaryButtons[0]?.getAttribute('type')).toBe('submit');
    const deleteButton = findButtonByText(footer as MockElement, t('deleteLabel'));
    expect(deleteButton.classes.has('superpower-inside-prompt-delete')).toBe(true);
    expect(deleteButton.disabled).toBe(true);
    const protectedReason = byAttr(footer as MockElement, 'id', `${modal.getAttribute('aria-labelledby')?.replace('-title', '')}-protected-reason`);
    expect(protectedReason?.textContent).toBe(t('promptProtectedReason'));
    expect(deleteButton.getAttribute('aria-describedby')).toBe(protectedReason?.getAttribute('id'));
    const defaultButton = findButtonByText(footer as MockElement, t('globalDefault'));
    expect(defaultButton.disabled).toBe(true);
    const applyButton = findButtonByText(footer as MockElement, t('applyToCurrentSession'));
    expect(applyButton.disabled).toBe(false);
    const draftReason = findDraftReason(footer as MockElement);
    expect(draftReason?.getAttribute('role')).toBe('status');
    expect(draftReason?.hidden).toBe(true);
    expect(defaultButton.getAttribute('aria-describedby')).toBe(draftReason?.getAttribute('id'));
    expect(
      descendants(modal).some((element) =>
        [...element.classes].some((className) =>
          /^superpower-inside-prompt-(?:list-item|primary-btn|secondary-btn|danger-btn)$/.test(
            className,
          ),
        ),
      ),
    ).toBe(false);
  });

  it('빈 본문 저장은 필드 오류로 알리고 저장하지 않는다', async () => {
    setLanguage('ko');
    const { modal, saveSettings, documentState } = openModal();
    const contentInput = byClass(modal, 'superpower-inside-prompt-textarea');
    if (!contentInput) throw new Error('본문 입력이 없습니다');
    contentInput.value = '   ';
    contentInput.trigger('input');
    const saveButton = findButtonByText(modal, t('save'));
    saveButton.click();
    await flush();

    expect(saveSettings).not.toHaveBeenCalled();
    const feedback = byAttr(modal, 'role', 'alert');
    expect(feedback?.textContent).toBe(t('promptBodyRequired'));
    expect(contentInput.getAttribute('aria-invalid')).toBe('true');
    expect(documentState.activeElement).toBe(contentInput);
  });

  it.each([
    [
      "EACCES: permission denied, open 'C:\\Users\\Synthetic Vault\\prompts.json'\n    at async fs.writeFile (node:internal/fs/promises:10:2)",
      'userFacingErrorPermission',
    ],
    [
      "ENOENT: no such file or directory, open '/Users/synthetic/vault/prompts.json'\n    at async fs.readFile (node:internal/fs/promises:10:2)",
      'userFacingErrorNotFound',
    ],
  ] as const)('저장 실패에 경로·코드·스택이 섞여도 Notice에 내부 정보를 노출하지 않는다', async (raw, key) => {
    setLanguage('ko');
    mocks.notices.length = 0;
    const { modal, saveSettings } = openModal();
    saveSettings.mockRejectedValueOnce(new Error(raw));
    byAttr(modal, 'data-prompt-focus', 'newPromptButton')?.click();
    await flush();

    const expected = t('promptSettingsSaveFailed', { message: t(key) });
    expect(mocks.notices).toContain(expected);
    expect(mocks.notices.join('\n')).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\b(?:ENOENT|EACCES)\b|Synthetic/u,
    );
  });

  it('저장 버튼과 폼 제출은 편집 내용을 저장하고 초안 표시를 해제한다', async () => {
    setLanguage('ko');
    mocks.notices.length = 0;
    const { defaultEntry } = createPromptFixture();
    const { modal, plugin, saveSettings, documentState } = openModal({
      library: [defaultEntry],
      activeId: defaultEntry.id,
      onApplyToSession: vi.fn(),
    });
    const titleInput = byAttr(modal, 'data-prompt-focus', 'titleInput');
    const descriptionInput = descendants(modal).find(
      (element) =>
        element.tagName === 'input' && element.getAttribute('type') === 'text' && element !== titleInput,
    );
    const contentInput = byClass(modal, 'superpower-inside-prompt-textarea');
    if (!titleInput || !descriptionInput || !contentInput) throw new Error('편집 필드가 없습니다');
    titleInput.value = '새 제목';
    titleInput.trigger('input');
    descriptionInput.value = '새 설명';
    descriptionInput.trigger('input');
    contentInput.value = '  새 본문  ';
    contentInput.trigger('input');
    const draftReason = findDraftReason(modal);
    expect(draftReason?.hidden).toBe(false);
    const applyButton = findButtonByText(modal, t('applyToCurrentSession'));
    expect(applyButton.disabled).toBe(true);
    const saveButton = findButtonByText(modal, t('save'));
    saveButton.click();
    await flush();

    expect(saveSettings).toHaveBeenCalledExactlyOnceWith({
      reinitSearch: false,
      reinitMcp: false,
    });
    const entry = plugin.settings.chat.promptLibrary[0];
    expect(entry?.title).toBe('새 제목');
    expect(entry?.description).toBe('새 설명');
    expect(entry?.content).toBe('새 본문');
    expect(entry?.source).toBe('user');
    expect(mocks.notices).toContain(t('promptSavedNotice'));
    expect(findDraftReason(modal).hidden).toBe(true);
    const refreshedTitle = byAttr(modal, 'data-prompt-focus', 'titleInput');
    expect(documentState.activeElement).toBe(refreshedTitle);

    const contentAfterSave = byClass(modal, 'superpower-inside-prompt-textarea');
    if (!contentAfterSave) throw new Error('저장 후 본문 입력이 없습니다');
    contentAfterSave.value = '폼 제출 본문';
    contentAfterSave.trigger('input');
    const form = byTag(modal, 'form');
    if (!form) throw new Error('폼이 없습니다');
    const preventDefault = vi.fn();
    form.trigger('submit', { preventDefault });
    await flush();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(saveSettings).toHaveBeenCalledTimes(2);
    expect(plugin.settings.chat.promptLibrary[0]?.content).toBe('폼 제출 본문');
  });

  it('새 프롬프트는 목록에 추가하고 제목 입력으로 포커스를 옮긴다', async () => {
    setLanguage('ko');
    const { defaultEntry } = createPromptFixture();
    const { modal, plugin, saveSettings, documentState } = openModal({
      library: [defaultEntry],
      activeId: defaultEntry.id,
      currentSessionPrompt: '세션 본문',
    });
    const newButton = byAttr(modal, 'data-prompt-focus', 'newPromptButton');
    newButton?.click();
    await flush();

    expect(saveSettings).toHaveBeenCalledOnce();
    expect(plugin.settings.chat.promptLibrary).toHaveLength(2);
    const created = plugin.settings.chat.promptLibrary[0];
    expect(created?.title).toBe(t('promptNewSystemPromptTitle'));
    expect(created?.description).toBe(t('manualPromptDescription'));
    expect(created?.content).toBe('세션 본문');
    expect(created?.source).toBe('user');
    expect(modal.getAttribute('aria-busy')).toBeNull();
    const titleInput = byAttr(modal, 'data-prompt-focus', 'titleInput');
    expect(titleInput?.value).toBe(t('promptNewSystemPromptTitle'));
    expect(documentState.activeElement).toBe(titleInput);
  });

  it('세션 적용과 전역 기본값 지정은 저장과 선택 상태를 반영한다', async () => {
    setLanguage('ko');
    mocks.notices.length = 0;
    const { defaultEntry, userEntry } = createPromptFixture();
    const applied = vi.fn();
    const { modal, plugin, saveSettings } = openModal({
      library: [defaultEntry, userEntry],
      activeId: defaultEntry.id,
      onApplyToSession: applied,
    });
    const row = findListRowByTitle(modal, userEntry.title);
    byClass(row, 'superpower-inside-list-row-button')?.click();
    await flush();
    const applyButton = findButtonByText(modal, t('applyToCurrentSession'));
    applyButton.click();
    expect(applied).toHaveBeenCalledExactlyOnceWith(userEntry.content);
    expect(mocks.notices).toContain(
      t('promptAppliedToSessionNotice', { title: userEntry.title }),
    );

    const defaultButton = findButtonByText(modal, t('setGlobalDefault'));
    defaultButton.click();
    await flush();
    expect(saveSettings).toHaveBeenCalledOnce();
    expect(plugin.settings.chat.activePromptId).toBe(userEntry.id);
    expect(mocks.notices).toContain(
      t('promptSetGlobalDefaultNotice', { title: userEntry.title }),
    );
    expect(findButtonByText(modal, t('globalDefault')).disabled).toBe(true);
  });

  it('사용자 프롬프트 삭제는 확인 후 목록과 선택을 복구한다', async () => {
    setLanguage('ko');
    mocks.confirmWithModal.mockReset().mockResolvedValue(true);
    const { defaultEntry, userEntry } = createPromptFixture();
    const { modal, plugin, saveSettings, documentState } = openModal({
      library: [defaultEntry, userEntry],
      activeId: defaultEntry.id,
    });
    const row = findListRowByTitle(modal, userEntry.title);
    byClass(row, 'superpower-inside-list-row-button')?.click();
    await flush();
    const deleteButton = findButtonByText(modal, t('deleteLabel'));
    expect(deleteButton.disabled).toBe(false);
    mocks.confirmWithModal.mockResolvedValueOnce(false);
    deleteButton.click();
    await flush();
    expect(plugin.settings.chat.promptLibrary).toHaveLength(2);
    expect(mocks.confirmWithModal).toHaveBeenLastCalledWith(
      expect.anything(),
      t('promptDeleteConfirm', { title: userEntry.title }),
      { confirmText: t('deleteLabel') },
    );

    findButtonByText(modal, t('deleteLabel')).click();
    await flush();
    expect(saveSettings).toHaveBeenCalledOnce();
    expect(plugin.settings.chat.promptLibrary.map((entry) => entry.id)).toEqual([
      defaultEntry.id,
    ]);
    const activeRow = findAllByClass(modal, 'superpower-inside-list-row').find((candidate) =>
      candidate.classes.has('is-active'),
    );
    expect(
      byClass(activeRow as MockElement, 'superpower-inside-list-row-title')?.textContent,
    ).toBe(defaultEntry.title);
    expect(
      byClass(activeRow as MockElement, 'superpower-inside-list-row-button')?.getAttribute(
        'data-prompt-focus',
      ),
    ).toBe('selectedPrompt');
    expect(documentState.activeElement).toBe(
      byClass(activeRow as MockElement, 'superpower-inside-list-row-button'),
    );
  });

  it('Escape로 닫고 이전 포커스를 복원하며 Tab 포커스를 모달 안에 가둔다', async () => {
    setLanguage('ko');
    const { modal, root, overlay, documentState, opener, onClose } = openModal();
    const closeButton = byAttr(modal, 'data-prompt-focus', 'closeButton');
    expect(documentState.activeElement).toBe(closeButton);
    const focusable = modal.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    expect(focusable.length).toBeGreaterThan(2);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) throw new Error('포커스 후보가 없습니다');
    last.focus();
    const preventTab = vi.fn();
    overlay.trigger('keydown', { key: 'Tab', shiftKey: false, preventDefault: preventTab });
    expect(preventTab).toHaveBeenCalledOnce();
    expect(documentState.activeElement).toBe(first);
    first.focus();
    const preventBack = vi.fn();
    overlay.trigger('keydown', { key: 'Tab', shiftKey: true, preventDefault: preventBack });
    expect(preventBack).toHaveBeenCalledOnce();
    expect(documentState.activeElement).toBe(last);

    const preventEscape = vi.fn();
    overlay.trigger('keydown', { key: 'Escape', preventDefault: preventEscape });
    await flush();
    expect(preventEscape).toHaveBeenCalledOnce();
    expect(root.children).toHaveLength(0);
    expect(documentState.activeElement).toBe(opener);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('초안이 있는 닫기는 확인을 거쳐야 닫는다', async () => {
    setLanguage('ko');
    mocks.confirmWithModal.mockReset().mockResolvedValue(true);
    const { modal, root, documentState, opener } = openModal();
    const contentInput = byClass(modal, 'superpower-inside-prompt-textarea');
    if (!contentInput) throw new Error('본문 입력이 없습니다');
    contentInput.value = '임시 수정';
    contentInput.trigger('input');
    mocks.confirmWithModal.mockResolvedValueOnce(false);
    const closeButton = byAttr(modal, 'data-prompt-focus', 'closeButton');
    closeButton?.click();
    await flush();
    expect(mocks.confirmWithModal).toHaveBeenCalledWith(
      expect.anything(),
      t('settingsDiscardPromptDraft'),
    );
    expect(root.children).toHaveLength(1);
    expect(documentState.activeElement).toBe(closeButton);

    closeButton?.click();
    await flush();
    expect(root.children).toHaveLength(0);
    expect(documentState.activeElement).toBe(opener);
  });
});
