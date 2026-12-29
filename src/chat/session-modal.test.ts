import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listChatMetasAsync: vi.fn(),
  renameChat: vi.fn(),
  deleteChat: vi.fn(),
  setIcon: vi.fn(),
  notices: [] as string[],
}));

vi.mock('obsidian', () => ({
  Modal: class {},
  Notice: class {
    constructor(message: string) {
      mocks.notices.push(message);
    }
  },
  setIcon: mocks.setIcon,
}));
vi.mock('./persistence', () => ({
  listChatMetasAsync: mocks.listChatMetasAsync,
  renameChat: mocks.renameChat,
  deleteChat: mocks.deleteChat,
}));
vi.mock('../utils/action-feedback', () => ({
  runActionWithFeedback: vi.fn(
    async (options: { action: () => Promise<unknown> }) => options.action(),
  ),
}));

import { t } from '../i18n';
import { openSessionHistoryModal } from './session-modal';
import type { App, Vault } from 'obsidian';
import type { ChatSessionMeta } from './types';

type FakeEvent = {
  preventDefault: () => void;
  stopPropagation: () => void;
  target: FakeElement;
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
  disabled = false;
  focused = false;
  selected = false;
  isConnected = true;
  ownerDocument: { activeElement: FakeElement | null };
  constructor(tagName = 'div', ownerDocument?: { activeElement: FakeElement | null }) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument ?? { activeElement: null };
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
  createDiv(options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    return this.append(this.createElement('div', options));
  }
  createEl(
    tagName: string,
    options: { cls?: string; text?: string; value?: string; attr?: Record<string, string> } = {},
  ) {
    return this.append(this.createElement(tagName, options));
  }
  createSpan(options: { cls?: string; text?: string } = {}) {
    return this.createEl('span', options);
  }
  private createElement(
    tagName: string,
    options: { cls?: string; text?: string; value?: string; attr?: Record<string, string> } = {},
  ) {
    const child = new FakeElement(tagName, this.ownerDocument);
    for (const name of (options.cls ?? '').split(/\s+/).filter(Boolean)) {
      child.classes.add(name);
    }
    if (options.text) child.textContent = options.text;
    if (options.value) child.value = options.value;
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
  remove() {
    this.isConnected = false;
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent = null;
    }
  }
  contains(target: FakeElement | null): boolean {
    if (!target) return false;
    for (const child of this.children) {
      if (child === target || child.contains(target)) return true;
    }
    return false;
  }
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (
        selector.startsWith('.')
          ? child.classes.has(selector.slice(1))
          : child.tagName === selector
      ) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  closest(): FakeElement | null {
    return null;
  }
  getClientRects(): unknown[] {
    return [];
  }
  setText(value: string) {
    this.textContent = value;
  }
  addClass(name: string) {
    for (const token of name.split(/\s+/).filter(Boolean)) this.classes.add(token);
  }
  toggleClass(name: string, force: boolean) {
    this.classList.toggle(name, force);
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

function descendants(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [];
  for (const child of root.children) result.push(child, ...descendants(child));
  return result;
}

function buttonLabel(button: FakeElement): string {
  const label = descendants(button).find((child) =>
    child.classes.has('superpower-inside-button-label'),
  );
  return label?.textContent ?? button.textContent;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function metas(): ChatSessionMeta[] {
  const now = new Date();
  const today = now.toISOString();
  const older = new Date(now.getTime() - 40 * 86_400_000).toISOString();
  return [
    {
      filePath: 'Chats/One.md',
      title: '오늘 대화',
      created: today,
      updated: today,
      messageCount: 3,
      preview: '첫 질문 미리보기',
      provider: 'Command Code',
      model: 'gpt-6-sol',
    },
    {
      filePath: 'Chats/Two.md',
      title: '지난 대화',
      created: older,
      updated: older,
      messageCount: 7,
    },
  ];
}

async function mount() {
  const container = new FakeElement('div');
  const activeVault = { name: 'fake-vault' };
  const fileManager = {};
  const app = { vault: activeVault, fileManager } as unknown as App;
  const onLoadSession = vi.fn();
  openSessionHistoryModal(
    container as unknown as HTMLElement,
    app,
    activeVault as unknown as Vault,
    'Chats',
    onLoadSession,
    'Chats/One.md',
  );
  await flush();
  const overlay = container.children[0];
  const modal = overlay.querySelector('.superpower-inside-session-modal') as FakeElement;
  return { container, overlay, modal, activeVault, fileManager, onLoadSession };
}

beforeEach(() => {
  mocks.listChatMetasAsync.mockReset();
  mocks.renameChat.mockReset();
  mocks.deleteChat.mockReset();
  mocks.setIcon.mockReset();
  mocks.notices.length = 0;
});

describe('세션 기록 모달', () => {
  it('세션을 날짜별로 묶어 현재 세션 표시·메타데이터·미리보기를 렌더하고 검색·초기화한다', async () => {
    mocks.listChatMetasAsync.mockResolvedValue(metas());
    const { container, modal, activeVault } = await mount();

    expect(mocks.listChatMetasAsync).toHaveBeenCalledWith(activeVault, 'Chats');
    expect(modal.querySelector('.superpower-inside-session-modal-heading')?.textContent).toBe(
      t('chatHistory'),
    );
    const items = descendants(modal).filter(
      (child) => child.classes.has('superpower-inside-session-item'),
    );
    expect(items).toHaveLength(2);
    expect(items[0]?.classes.has('is-active')).toBe(true);
    expect(items[0]?.dataset.sessionPath).toBe('Chats/One.md');
    expect(
      descendants(items[0]).some((child) => child.classes.has('superpower-inside-session-current-badge')),
    ).toBe(true);
    const renderedText = JSON.stringify(
      items.map((item) => descendants(item).map((child) => child.textContent)),
    );
    expect(renderedText).toContain('첫 질문 미리보기');
    expect(renderedText).toContain('Command Code');
    expect(modal.querySelector('.superpower-inside-session-count')?.textContent).toBe(
      t('chatSessionCount', { count: 2 }),
    );
    const groups = descendants(modal).filter((child) =>
      child.classes.has('superpower-inside-session-group-header'),
    );
    expect(groups).toHaveLength(2);

    const search = modal.querySelector('.superpower-inside-session-search-input') as FakeElement;
    const clear = modal.querySelector('.superpower-inside-session-search-clear') as FakeElement;
    search.value = '지난';
    search.fire('input');
    expect(
      descendants(modal).filter((child) => child.classes.has('superpower-inside-session-item')),
    ).toHaveLength(1);
    expect(clear.classes.has('superpower-inside-hidden')).toBe(false);
    clear.click();
    expect(search.value).toBe('');
    expect(clear.classes.has('superpower-inside-hidden')).toBe(true);
    expect(
      descendants(modal).filter((child) => child.classes.has('superpower-inside-session-item')),
    ).toHaveLength(2);
    expect(container.children).toHaveLength(1);
  });

  it('세션 열기와 닫기는 로드 콜백을 호출하고 오버레이를 제거한다', async () => {
    mocks.listChatMetasAsync.mockResolvedValue(metas());
    const first = await mount();
    const open = first.modal.querySelector('.superpower-inside-session-open') as FakeElement;
    open.click();
    expect(first.onLoadSession).toHaveBeenCalledExactlyOnceWith('Chats/One.md');
    expect(first.container.children).toHaveLength(0);

    const second = await mount();
    const close = second.modal.querySelector('.superpower-inside-session-close-btn') as FakeElement;
    close.click();
    expect(second.container.children).toHaveLength(0);
    expect(second.onLoadSession).not.toHaveBeenCalled();
  });

  it('인라인 이름 변경은 trim한 제목을 저장하고 목록을 다시 읽는다', async () => {
    const initial = metas();
    const renamed = initial.map((meta, index) =>
      index === 0 ? { ...meta, title: '새 제목' } : meta,
    );
    mocks.listChatMetasAsync.mockResolvedValueOnce(initial).mockResolvedValue(renamed);
    mocks.renameChat.mockResolvedValue(undefined);
    const { modal, activeVault } = await mount();
    const firstItem = descendants(modal).find((child) =>
      child.classes.has('superpower-inside-session-item'),
    ) as FakeElement;
    const renameButton = descendants(firstItem).find(
      (child) => child.getAttribute('aria-label') === t('chatRenameSession'),
    ) as FakeElement;
    renameButton.click();
    const input = modal.querySelector('.superpower-inside-session-title-input') as FakeElement;
    expect(input.value).toBe('오늘 대화');
    expect(input.focused).toBe(true);
    expect(input.selected).toBe(true);
    input.value = '  새 제목  ';
    const save = descendants(modal).find(
      (child) => child.tagName === 'button' && buttonLabel(child) === t('save'),
    ) as FakeElement;
    save.click();
    await flush();

    expect(mocks.renameChat).toHaveBeenCalledExactlyOnceWith(
      activeVault,
      'Chats/One.md',
      '새 제목',
    );
    expect(mocks.listChatMetasAsync).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(descendants(modal).map((child) => child.textContent))).toContain(
      '새 제목',
    );
  });

  it('삭제는 두 번 확인해야 실행되고 확인 상태는 다른 조작에서 초기화된다', async () => {
    const initial = metas();
    mocks.listChatMetasAsync.mockResolvedValueOnce(initial).mockResolvedValue([initial[1]]);
    mocks.deleteChat.mockResolvedValue(undefined);
    const { modal, activeVault, fileManager } = await mount();
    const firstItem = descendants(modal).find((child) =>
      child.classes.has('superpower-inside-session-item'),
    ) as FakeElement;
    const deleteButton = descendants(firstItem).find(
      (child) => child.getAttribute('aria-label') === t('chatDeleteSession'),
    ) as FakeElement;
    deleteButton.click();
    expect(deleteButton.classes.has('is-confirming')).toBe(true);
    expect(mocks.deleteChat).not.toHaveBeenCalled();
    deleteButton.click();
    await flush();

    expect(mocks.deleteChat).toHaveBeenCalledExactlyOnceWith(
      fileManager,
      activeVault,
      'Chats/One.md',
    );
    expect(mocks.listChatMetasAsync).toHaveBeenCalledTimes(2);
  });

  it('목록 로드 실패는 오류와 재시도 버튼을 표시하고 재시도로 복구한다', async () => {
    mocks.listChatMetasAsync
      .mockRejectedValueOnce(new Error('synthetic list failed'))
      .mockResolvedValue(metas());
    const { modal } = await mount();
    expect(
      descendants(modal).some((child) =>
        child.classes.has('superpower-inside-session-empty'),
      ),
    ).toBe(true);
    const retry = descendants(modal).find(
      (child) => child.tagName === 'button' && buttonLabel(child) === t('retryLabel'),
    ) as FakeElement;
    retry.click();
    await flush();
    expect(mocks.listChatMetasAsync).toHaveBeenCalledTimes(2);
    expect(
      descendants(modal).filter((child) =>
        child.classes.has('superpower-inside-session-item'),
      ),
    ).toHaveLength(2);
  });
});
