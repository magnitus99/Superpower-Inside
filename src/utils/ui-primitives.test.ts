import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setIcon } from 'obsidian';
import {
  createButton,
  createDisclosure,
  createIconButton,
  createListRow,
  createRow,
  createSection,
  createStatusBand,
  createTabs,
  createToneStatus,
} from './ui-primitives';
import { refreshIconButtonIcon, setIconButtonLabel } from './icon-button';

vi.mock('obsidian', () => ({
  setIcon: vi.fn(),
}));

interface FakeElementOptions {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
  title?: string;
}

interface FakeDocument {
  activeElement: FakeElement | null;
}

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  hidden = false;
  disabled = false;
  inert = false;
  value = '';
  dataset: Record<string, string | undefined> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly classList = {
    contains: (cls: string) => this.classes().includes(cls),
    add: (cls: string) => this.addClass(cls),
    remove: (cls: string) => this.removeClass(cls),
  };
  readonly ownerDocument: FakeDocument;

  constructor(
    readonly tagName = 'div',
    document?: FakeDocument,
  ) {
    this.ownerDocument = document ?? { activeElement: null };
  }

  classes(): string[] {
    return this.className.split(/\s+/).filter(Boolean);
  }

  createEl(tag: string, options?: FakeElementOptions | string): FakeElement {
    const normalized: FakeElementOptions =
      typeof options === 'string' ? { cls: options } : (options ?? {});
    const child = new FakeElement(tag.toLowerCase(), this.ownerDocument);
    if (normalized.cls)
      child.addClass(...(Array.isArray(normalized.cls) ? normalized.cls : [normalized.cls]));
    if (normalized.text !== undefined) child.textContent = normalized.text;
    if (normalized.title !== undefined) child.setAttribute('title', normalized.title);
    for (const [key, value] of Object.entries(normalized.attr ?? {})) {
      if (value !== null) child.setAttribute(key, String(value));
    }
    this.appendChild(child);
    return child;
  }

  createDiv(options?: FakeElementOptions | string): FakeElement {
    return this.createEl('div', options);
  }

  createSpan(options?: FakeElementOptions | string): FakeElement {
    return this.createEl('span', options);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  empty(): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
  }

  setText(text: string): void {
    this.textContent = text;
  }

  addClass(...classes: string[]): void {
    const next = new Set(this.classes());
    for (const value of classes) {
      for (const cls of value.split(/\s+/).filter(Boolean)) next.add(cls);
    }
    this.className = [...next].join(' ');
  }

  removeClass(...classes: string[]): void {
    const removed = new Set(classes.flatMap((value) => value.split(/\s+/).filter(Boolean)));
    this.className = this.classes()
      .filter((cls) => !removed.has(cls))
      .join(' ');
  }

  toggleClass(cls: string, force?: boolean): void {
    const enabled = force ?? !this.classList.contains(cls);
    if (enabled) this.addClass(cls);
    else this.removeClass(cls);
  }

  setAttribute(key: string, value: string): void {
    this.attributes.set(key, value);
  }

  getAttribute(key: string): string | null {
    return this.attributes.get(key) ?? null;
  }

  removeAttribute(key: string): void {
    this.attributes.delete(key);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  trigger(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  findByClass(cls: string): FakeElement | null {
    for (const child of this.children) {
      if (child.classList.contains(cls)) return child;
      const found = child.findByClass(cls);
      if (found) return found;
    }
    return null;
  }

  findByTag(tag: string): FakeElement | null {
    for (const child of this.children) {
      if (child.tagName === tag) return child;
      const found = child.findByTag(tag);
      if (found) return found;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) return this.findByClass(selector.slice(1));
    return this.findByTag(selector.toLowerCase());
  }
}

function asFake(element: HTMLElement): FakeElement {
  return element as unknown as FakeElement;
}

function createHost(document?: FakeDocument): { root: FakeElement; document: FakeDocument } {
  const doc = document ?? { activeElement: null };
  return { root: new FakeElement('div', doc), document: doc };
}

function findClass(root: HTMLElement, cls: string): FakeElement {
  const found = asFake(root).findByClass(cls);
  if (!found) throw new Error(`클래스를 찾지 못했습니다: ${cls}`);
  return found;
}

function keydown(key: string): { event: KeyboardEvent; preventDefault: ReturnType<typeof vi.fn> } {
  const preventDefault = vi.fn();
  return {
    event: { key, preventDefault } as unknown as KeyboardEvent,
    preventDefault,
  };
}

const setIconMock = vi.mocked(setIcon);
const createDivStub = vi.fn(() => new FakeElement('div'));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('createDiv', createDivStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSection', () => {
  it('아이콘·제목·설명과 헤더 액션 1개, 본문 컨테이너를 만든다', () => {
    const { root } = createHost();
    const action = new FakeElement('button');
    const section = createSection(root as unknown as HTMLElement, {
      icon: 'sliders-horizontal',
      title: '일반',
      description: '기본 동작',
      action: action as unknown as HTMLElement,
    });

    expect(asFake(section.root).tagName).toBe('section');
    expect(section.root.classList.contains('superpower-inside-section')).toBe(true);
    expect(asFake(section.header).parent).toBe(asFake(section.root));
    expect(section.body.classList.contains('superpower-inside-section-body')).toBe(true);

    const iconEl = findClass(section.header, 'superpower-inside-section-icon');
    expect(iconEl.getAttribute('aria-hidden')).toBe('true');
    expect(setIconMock).toHaveBeenCalledWith(iconEl, 'sliders-horizontal');

    expect(findClass(section.header, 'superpower-inside-section-title').textContent).toBe('일반');
    expect(findClass(section.header, 'superpower-inside-section-description').textContent).toBe(
      '기본 동작',
    );

    const actionWrap = findClass(section.header, 'superpower-inside-section-action');
    expect(actionWrap.children).toEqual([asFake(action as unknown as HTMLElement)]);
    expect(asFake(section.root).children).toEqual([asFake(section.header), asFake(section.body)]);
  });

  it('설명과 액션이 없으면 해당 노드를 만들지 않는다', () => {
    const { root } = createHost();
    const section = createSection(root as unknown as HTMLElement, {
      icon: 'plug',
      title: 'AI 연결',
    });
    expect(findClass(section.header, 'superpower-inside-section-title').textContent).toBe(
      'AI 연결',
    );
    expect(asFake(section.header).findByClass('superpower-inside-section-description')).toBeNull();
    expect(asFake(section.header).findByClass('superpower-inside-section-action')).toBeNull();
    expect(setIconMock).toHaveBeenCalledOnce();
    expect(setIconMock.mock.calls[0]?.[1]).toBe('plug');
  });
});

describe('createRow', () => {
  it('라벨·설명과 값·제어·행동을 값 열에 배치한다', () => {
    const { root } = createHost();
    const control = new FakeElement('select');
    const action = new FakeElement('button');
    const row = createRow(root as unknown as HTMLElement, {
      label: '모델',
      description: '응답에 사용',
      value: '1,200',
      control: control as unknown as HTMLElement,
      action: action as unknown as HTMLElement,
    });

    expect(row.root.classList.contains('superpower-inside-row')).toBe(true);
    expect(findClass(row.root, 'superpower-inside-row-label').textContent).toBe('모델');
    expect(findClass(row.root, 'superpower-inside-row-description').textContent).toBe(
      '응답에 사용',
    );
    expect(row.labelEl?.textContent).toBe('모델');
    expect(row.descriptionEl?.textContent).toBe('응답에 사용');
    expect(row.valueEl?.textContent).toBe('1,200');
    expect(row.valueEl?.classList.contains('superpower-inside-row-value')).toBe(true);
    expect(asFake(row.main).children.map((child) => child.className)).toEqual([
      'superpower-inside-row-label',
      'superpower-inside-row-description',
    ]);
    expect(asFake(row.control).children).toEqual([
      asFake(row.valueEl as unknown as HTMLElement),
      asFake(control as unknown as HTMLElement),
      asFake(action as unknown as HTMLElement),
    ]);
  });

  it('부모와 옵션 없이도 빈 행을 만든다', () => {
    const row = createRow();
    expect(createDivStub).toHaveBeenCalledOnce();
    expect(row.root.classList.contains('superpower-inside-row')).toBe(true);
    expect(row.main.classList.contains('superpower-inside-row-main')).toBe(true);
    expect(row.control.classList.contains('superpower-inside-row-control')).toBe(true);
    expect(row.labelEl).toBeNull();
    expect(row.descriptionEl).toBeNull();
    expect(row.valueEl).toBeNull();
    expect(asFake(row.main).children).toEqual([]);
    expect(asFake(row.control).children).toEqual([]);
  });

  it('onClick이 있으면 전체 행을 버튼으로 만들고 aria-label과 클릭을 연결한다', () => {
    const { root } = createHost();
    const onClick = vi.fn(() => undefined);
    const row = createRow(root as unknown as HTMLElement, {
      label: '일반',
      value: '준비됨',
      onClick,
      ariaLabel: '일반 탭으로 이동',
    });

    expect(asFake(row.root).tagName).toBe('button');
    expect(row.root.className).toBe(
      'superpower-inside-row superpower-inside-row-button',
    );
    expect(row.root.getAttribute('type')).toBe('button');
    expect(row.root.getAttribute('aria-label')).toBe('일반 탭으로 이동');
    expect(findClass(row.root, 'superpower-inside-row-label').textContent).toBe('일반');
    expect(row.valueEl?.textContent).toBe('준비됨');
    asFake(row.root).trigger('click');
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('createDisclosure', () => {
  it('접힘 기본 상태와 aria 속성·패널 포커스 제외를 맞추고 클릭으로 토글한다', () => {
    const { root } = createHost();
    const onToggle = vi.fn((_open: boolean) => undefined);
    const disclosure = createDisclosure(root as unknown as HTMLElement, {
      id: 'advanced-panel',
      title: '고급 설정',
      summary: '2개 항목',
      description: '진단과 복구',
      onToggle,
      buttonClassName: 'is-danger',
      rootClassName: 'superpower-inside-provider-disclosure',
      className: 'extra-root',
    });

    expect(disclosure.root.className).toBe(
      'superpower-inside-disclosure superpower-inside-provider-disclosure extra-root',
    );
    expect(disclosure.root.classList.contains('superpower-inside-disclosure')).toBe(true);
    expect(disclosure.button.tagName).toBe('button');
    expect(disclosure.button.getAttribute('type')).toBe('button');
    expect(disclosure.button.className).toBe('superpower-inside-disclosure-button is-danger');
    expect(disclosure.button.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.button.getAttribute('aria-controls')).toBe('advanced-panel');
    expect(findClass(disclosure.button, 'superpower-inside-disclosure-title').textContent).toBe(
      '고급 설정',
    );
    expect(findClass(disclosure.button, 'superpower-inside-disclosure-summary').textContent).toBe(
      '2개 항목',
    );
    expect(
      findClass(disclosure.button, 'superpower-inside-disclosure-description').textContent,
    ).toBe('진단과 복구');
    const icon = findClass(disclosure.button, 'superpower-inside-disclosure-icon');
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(setIconMock).toHaveBeenCalledWith(icon, 'chevron-right');

    expect(disclosure.panel.getAttribute('id')).toBe('advanced-panel');
    expect(disclosure.panel.classList.contains('is-collapsed')).toBe(true);
    expect(disclosure.root.classList.contains('is-open')).toBe(false);
    expect(asFake(disclosure.panel).inert).toBe(true);
    expect(disclosure.isOpen()).toBe(false);

    asFake(disclosure.button).trigger('click');
    expect(disclosure.isOpen()).toBe(true);
    expect(disclosure.root.classList.contains('is-open')).toBe(true);
    expect(disclosure.button.getAttribute('aria-expanded')).toBe('true');
    expect(disclosure.panel.classList.contains('is-collapsed')).toBe(false);
    expect(asFake(disclosure.panel).inert).toBe(false);
    expect(onToggle).toHaveBeenLastCalledWith(true);

    asFake(disclosure.button).trigger('click');
    expect(disclosure.isOpen()).toBe(false);
    expect(disclosure.root.classList.contains('is-open')).toBe(false);
    expect(disclosure.panel.classList.contains('is-collapsed')).toBe(true);
    expect(asFake(disclosure.panel).inert).toBe(true);
    expect(onToggle).toHaveBeenLastCalledWith(false);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('valueCluster는 값 호스트와 chevron을 한 값 클러스터에 묶는다', () => {
    const { root } = createHost();
    const disclosure = createDisclosure(root as unknown as HTMLElement, {
      id: 'provider-panel',
      title: '연결',
      description: '모델 1개',
      valueCluster: true,
    });
    expect(disclosure.valueEl?.classList.contains('superpower-inside-disclosure-value-content')).toBe(
      true,
    );
    expect(asFake(disclosure.button).findByClass('superpower-inside-disclosure-value')).not.toBeNull();
    expect(asFake(disclosure.button).findByClass('superpower-inside-disclosure-icon')).not.toBeNull();
    expect(asFake(disclosure.valueEl as unknown as HTMLElement).children).toEqual([]);
    expect(findClass(disclosure.button, 'superpower-inside-disclosure-icon').parent).toBe(
      findClass(disclosure.button, 'superpower-inside-disclosure-value'),
    );
  });

  it('defaultOpen과 setOpen의 silent 옵션을 반영한다', () => {
    const { root } = createHost();
    const onToggle = vi.fn((_open: boolean) => undefined);
    const disclosure = createDisclosure(root as unknown as HTMLElement, {
      id: 'open-panel',
      title: '펼침',
      defaultOpen: true,
      onToggle,
    });
    expect(disclosure.isOpen()).toBe(true);
    expect(disclosure.root.classList.contains('is-open')).toBe(true);
    expect(disclosure.panel.classList.contains('is-collapsed')).toBe(false);
    expect(asFake(disclosure.panel).inert).toBe(false);
    expect(onToggle).not.toHaveBeenCalled();

    disclosure.setOpen(false, { silent: true });
    expect(disclosure.isOpen()).toBe(false);
    expect(disclosure.button.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.panel.classList.contains('is-collapsed')).toBe(true);
    expect(asFake(disclosure.panel).inert).toBe(true);
    expect(onToggle).not.toHaveBeenCalled();

    disclosure.setOpen(true);
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onToggle).toHaveBeenCalledWith(true);
  });
});

describe('createToneStatus', () => {
  it('톤 마크 클래스와 본문색 문구를 만들고 setter로 클래스·문구만 바꾼다', () => {
    const { root } = createHost();
    const status = createToneStatus(root as unknown as HTMLElement, {
      tone: 'warning',
      text: '키 필요',
      className: 'superpower-inside-provider-disclosure-status',
    });
    expect(status.root.classList.contains('superpower-inside-tone-status')).toBe(true);
    expect(status.root.classList.contains('is-warning')).toBe(true);
    expect(status.root.classList.contains('superpower-inside-provider-disclosure-status')).toBe(true);
    expect(status.root.classList.contains('is-neutral')).toBe(false);
    expect(status.textEl.classList.contains('superpower-inside-tone-status-text')).toBe(true);
    expect(status.textEl.textContent).toBe('키 필요');

    status.setTone('success');
    expect(status.root.classList.contains('is-success')).toBe(true);
    expect(status.root.classList.contains('is-warning')).toBe(false);
    status.setText('준비됨');
    expect(status.textEl.textContent).toBe('준비됨');
    expect(status.root.classList.contains('superpower-inside-provider-disclosure-status')).toBe(true);
  });
});

describe('createStatusBand', () => {
  it('톤 클래스·마크·라이브 리전·행동 정렬과 빈 meta/detail 숨김을 만든다', () => {
    const { root } = createHost();
    const action = new FakeElement('button');
    const band = createStatusBand(root as unknown as HTMLElement, {
      tone: 'warning',
      headline: '저장하지 못했습니다',
      meta: '1,200개',
      detail: '권한을 확인하세요',
      action: action as unknown as HTMLElement,
      live: true,
    });

    expect(band.root.classList.contains('superpower-inside-status-band')).toBe(true);
    expect(band.root.classList.contains('is-warning')).toBe(true);
    expect(band.mark.classList.contains('superpower-inside-status-band-mark')).toBe(true);
    expect(band.mark.getAttribute('aria-hidden')).toBe('true');
    expect(band.headlineEl.textContent).toBe('저장하지 못했습니다');
    expect(band.headlineEl.classList.contains('superpower-inside-status-band-headline')).toBe(true);
    expect(band.headlineEl.getAttribute('aria-live')).toBe('polite');
    expect(band.metaEl.textContent).toBe('1,200개');
    expect(band.metaEl.hidden).toBe(false);
    expect(band.detailEl.textContent).toBe('권한을 확인하세요');
    expect(band.detailEl.hidden).toBe(false);
    const actionWrap = findClass(band.root, 'superpower-inside-status-band-action');
    expect(actionWrap.children).toEqual([asFake(action as unknown as HTMLElement)]);
    expect(setIconMock).not.toHaveBeenCalled();
  });

  it('빈 값은 hidden으로 두고 setter는 노드를 유지한 채 텍스트·클래스·hidden만 바꾼다', () => {
    const { root } = createHost();
    const band = createStatusBand(root as unknown as HTMLElement, {
      tone: 'neutral',
      headline: '준비됨',
    });
    expect(band.headlineEl.getAttribute('aria-live')).toBeNull();
    expect(band.metaEl.hidden).toBe(true);
    expect(band.detailEl.hidden).toBe(true);
    const originalRootChildren = [...asFake(band.root).children];
    const originalHeadline = band.headlineEl;
    const originalMeta = band.metaEl;
    const originalDetail = band.detailEl;

    band.setTone('success');
    expect(band.root.classList.contains('is-success')).toBe(true);
    expect(band.root.classList.contains('is-neutral')).toBe(false);
    band.setTone('danger');
    expect(band.root.classList.contains('is-danger')).toBe(true);
    expect(band.root.classList.contains('is-success')).toBe(false);

    band.setHeadline('연결됨');
    band.setMeta('42');
    band.setDetail('최근 확인');
    expect(band.headlineEl).toBe(originalHeadline);
    expect(band.metaEl).toBe(originalMeta);
    expect(band.detailEl).toBe(originalDetail);
    expect(originalHeadline.textContent).toBe('연결됨');
    expect(originalMeta.textContent).toBe('42');
    expect(originalMeta.hidden).toBe(false);
    expect(originalDetail.textContent).toBe('최근 확인');
    expect(originalDetail.hidden).toBe(false);
    expect(asFake(band.root).children).toEqual(originalRootChildren);

    band.setMeta(null);
    band.setDetail('');
    expect(originalMeta.textContent).toBe('');
    expect(originalMeta.hidden).toBe(true);
    expect(originalDetail.textContent).toBe('');
    expect(originalDetail.hidden).toBe(true);
    expect(asFake(band.root).children).toEqual(originalRootChildren);
  });
});

describe('createTabs', () => {
  function createTabset(document: FakeDocument, onSelect: (id: string) => void) {
    const root = new FakeElement('div', document);
    const tabs = createTabs(root as unknown as HTMLElement, {
      ariaLabel: '설정 탭',
      tabs: [
        { id: 'general', label: '일반' },
        { id: 'ai', label: 'AI 연결' },
        { id: 'search', label: '노트 검색' },
      ],
      activeId: 'ai',
      tabIdPrefix: 'tab-',
      panelIdPrefix: 'panel-',
      onSelect,
    });
    return { root: asFake(tabs.root), tabs };
  }

  it('tablist/tab/aria-controls·roving tabindex를 초기 활성에 맞춘다', () => {
    const { document } = createHost();
    const onSelect = vi.fn((_id: string) => undefined);
    const { root: tabRoot, tabs } = createTabset(document, onSelect);

    expect(tabRoot.classList.contains('superpower-inside-tabs')).toBe(true);
    expect(tabRoot.getAttribute('role')).toBe('tablist');
    expect(tabRoot.getAttribute('aria-label')).toBe('설정 탭');
    expect([...tabs.tabs.keys()]).toEqual(['general', 'ai', 'search']);
    expect(tabRoot.children).toHaveLength(3);

    for (const [id, button] of tabs.tabs) {
      const selected = id === 'ai';
      expect(button.tagName).toBe('button');
      expect(button.getAttribute('type')).toBe('button');
      expect(button.getAttribute('role')).toBe('tab');
      expect(button.getAttribute('id')).toBe(`tab-${id}`);
      expect(button.getAttribute('aria-controls')).toBe(`panel-${id}`);
      expect(button.getAttribute('aria-selected')).toBe(String(selected));
      expect(button.getAttribute('tabindex')).toBe(selected ? '0' : '-1');
      expect(button.classList.contains('superpower-inside-tab')).toBe(true);
      expect(button.classList.contains('is-active')).toBe(selected);
      expect(button.textContent).toBe(
        id === 'general' ? '일반' : id === 'ai' ? 'AI 연결' : '노트 검색',
      );
    }
    expect(tabs.getActive()).toBe('ai');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('클릭과 방향키·Home·End로 선택·포커스를 이동하고 onSelect를 통보한다', () => {
    const { document } = createHost();
    const onSelect = vi.fn((_id: string) => undefined);
    const { tabs } = createTabset(document, onSelect);
    const general = tabs.tabs.get('general')!;
    const ai = tabs.tabs.get('ai')!;
    const search = tabs.tabs.get('search')!;

    asFake(general).trigger('click');
    expect(tabs.getActive()).toBe('general');
    expect(onSelect).toHaveBeenLastCalledWith('general');
    expect(general.getAttribute('aria-selected')).toBe('true');
    expect(general.getAttribute('tabindex')).toBe('0');
    expect(general.classList.contains('is-active')).toBe(true);
    expect(ai.getAttribute('aria-selected')).toBe('false');
    expect(ai.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(asFake(general));

    const right = keydown('ArrowRight');
    asFake(general).trigger('keydown', right.event);
    expect(right.preventDefault).toHaveBeenCalledOnce();
    expect(tabs.getActive()).toBe('ai');
    expect(onSelect).toHaveBeenLastCalledWith('ai');
    expect(document.activeElement).toBe(asFake(ai));

    const leftWrap = keydown('ArrowLeft');
    asFake(general).trigger('keydown', leftWrap.event);
    expect(tabs.getActive()).toBe('search');
    expect(leftWrap.preventDefault).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(asFake(search));

    const rightWrap = keydown('ArrowRight');
    asFake(search).trigger('keydown', rightWrap.event);
    expect(tabs.getActive()).toBe('general');
    expect(rightWrap.preventDefault).toHaveBeenCalledOnce();

    const end = keydown('End');
    asFake(general).trigger('keydown', end.event);
    expect(tabs.getActive()).toBe('search');
    expect(document.activeElement).toBe(asFake(search));
    expect(end.preventDefault).toHaveBeenCalledOnce();

    const home = keydown('Home');
    asFake(search).trigger('keydown', home.event);
    expect(tabs.getActive()).toBe('general');
    expect(document.activeElement).toBe(asFake(general));
    expect(home.preventDefault).toHaveBeenCalledOnce();

    const other = keydown('a');
    asFake(general).trigger('keydown', other.event);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(tabs.getActive()).toBe('general');
  });

  it('setActive는 programmatic으로 상태만 바꾸고 알 수 없는 id는 무시한다', () => {
    const { document } = createHost();
    const onSelect = vi.fn((_id: string) => undefined);
    const { tabs } = createTabset(document, onSelect);
    const general = tabs.tabs.get('general')!;

    tabs.setActive('search');
    expect(tabs.getActive()).toBe('search');
    expect(tabs.tabs.get('search')?.getAttribute('aria-selected')).toBe('true');
    expect(tabs.tabs.get('search')?.getAttribute('tabindex')).toBe('0');
    expect(tabs.tabs.get('ai')?.getAttribute('aria-selected')).toBe('false');
    expect(onSelect).not.toHaveBeenCalled();

    tabs.setActive('missing');
    expect(tabs.getActive()).toBe('search');
    expect(general.getAttribute('aria-selected')).toBe('false');
  });
});

describe('createListRow', () => {
  it('onClick이 있으면 행 전체 버튼 + chevron을 쓰고 별도 action은 버튼 밖에 둔다', () => {
    const { root } = createHost();
    const onClick = vi.fn(() => undefined);
    const action = new FakeElement('button');
    const row = createListRow(root as unknown as HTMLElement, {
      icon: 'plug',
      title: '예시 연결',
      subtitle: '사용자 지정',
      trailing: '1,200',
      action: action as unknown as HTMLElement,
      onClick,
      ariaLabel: '예시 연결 선택',
    });

    expect(row.interactive).toBe(true);
    expect(row.root.classList.contains('superpower-inside-list-row')).toBe(true);
    expect(row.main.tagName).toBe('button');
    expect(row.main.className).toBe('superpower-inside-list-row-button');
    expect(row.main.getAttribute('type')).toBe('button');
    expect(row.main.getAttribute('aria-label')).toBe('예시 연결 선택');
    const icon = findClass(row.main, 'superpower-inside-list-row-icon');
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(setIconMock).toHaveBeenCalledWith(icon, 'plug');
    expect(row.titleEl.textContent).toBe('예시 연결');
    expect(row.titleEl.classList.contains('superpower-inside-list-row-title')).toBe(true);
    expect(row.subtitleEl?.textContent).toBe('사용자 지정');
    expect(row.subtitleEl?.classList.contains('superpower-inside-list-row-subtitle')).toBe(true);
    expect(row.trailingEl?.textContent).toBe('1,200');
    expect(row.trailingEl?.classList.contains('superpower-inside-list-row-trailing')).toBe(true);
    const chevron = findClass(row.main, 'superpower-inside-list-row-chevron');
    expect(chevron.getAttribute('aria-hidden')).toBe('true');
    expect(setIconMock).toHaveBeenCalledWith(chevron, 'chevron-right');

    expect(asFake(row.main).findByTag('button')).toBeNull();
    expect(asFake(row.root).children).toEqual([
      asFake(row.main),
      asFake(action as unknown as HTMLElement),
    ]);
    expect(asFake(action as unknown as HTMLElement).parent).toBe(asFake(row.root));

    asFake(row.main).trigger('click');
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('badge가 있으면 제목 옆에 단일 배지를 두고 없으면 생략한다', () => {
    const { root } = createHost();
    const row = createListRow(root as unknown as HTMLElement, {
      icon: 'sparkles',
      title: 'ChatGPT',
      badge: '기본',
      onClick: () => undefined,
    });
    expect(row.badgeEl?.classList.contains('superpower-inside-list-row-badge')).toBe(true);
    expect(row.badgeEl?.textContent).toBe('기본');
    const heading = findClass(row.main, 'superpower-inside-list-row-heading');
    expect(heading.children.map((child) => child.className)).toEqual([
      'superpower-inside-list-row-title',
      'superpower-inside-list-row-badge',
    ]);
    expect(row.subtitleEl).toBeNull();

    const plain = createListRow(root as unknown as HTMLElement, {
      title: '제목',
    });
    expect(plain.badgeEl).toBeNull();
    expect(asFake(plain.main).findByClass('superpower-inside-list-row-heading')).toBeNull();
    expect(findClass(plain.main, 'superpower-inside-list-row-title').textContent).toBe('제목');
  });

  it('onClick이 없으면 div main + action만 root에 두고 선택 요소를 생략한다', () => {
    const { root } = createHost();
    const action = new FakeElement('button');
    const row = createListRow(root as unknown as HTMLElement, {
      title: '제목',
      action: action as unknown as HTMLElement,
    });

    expect(row.interactive).toBe(false);
    expect(row.main.tagName).toBe('div');
    expect(row.main.classList.contains('superpower-inside-list-row-main')).toBe(true);
    expect(row.main.getAttribute('aria-label')).toBeNull();
    expect(row.subtitleEl).toBeNull();
    expect(row.trailingEl).toBeNull();
    expect(asFake(row.main).findByClass('superpower-inside-list-row-icon')).toBeNull();
    expect(asFake(row.main).findByClass('superpower-inside-list-row-chevron')).toBeNull();
    expect((asFake(row.main).listeners.get('click') ?? []).length).toBe(0);
    expect(asFake(row.root).children).toEqual([
      asFake(row.main),
      asFake(action as unknown as HTMLElement),
    ]);
  });
});

describe('createButton', () => {
  it('기본 secondary 버튼에 라벨 스팬·타입·aria-label·클릭·비활성을 반영한다', () => {
    const { root } = createHost();
    const clickEvent = { type: 'click' } as unknown as MouseEvent;
    const onClick = vi.fn((_event: MouseEvent) => undefined);
    const button = createButton(root as unknown as HTMLElement, {
      label: '저장',
      onClick,
      ariaLabel: '설정 저장',
      disabled: true,
      className: 'extra-class',
    });

    expect(button.tagName).toBe('button');
    expect(button.className).toBe('superpower-inside-button is-secondary extra-class');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('설정 저장');
    expect(button.disabled).toBe(true);
    const label = findClass(button, 'superpower-inside-button-label');
    expect(label.textContent).toBe('저장');
    expect(asFake(button).findByClass('superpower-inside-button-icon')).toBeNull();
    expect(setIconMock).not.toHaveBeenCalled();
    asFake(button).trigger('click', clickEvent);
    expect(onClick).toHaveBeenCalledWith(clickEvent);
  });

  it('primary·ghost 변형과 submit 타입을 반영한다', () => {
    const { root } = createHost();
    const primary = createButton(root as unknown as HTMLElement, {
      label: '추가',
      variant: 'primary',
      type: 'submit',
    });
    expect(primary.className).toBe('superpower-inside-button is-primary');
    expect(primary.getAttribute('type')).toBe('submit');
    expect(primary.disabled).toBe(false);
    expect(primary.getAttribute('aria-label')).toBeNull();

    const ghost = createButton(root as unknown as HTMLElement, {
      label: '취소',
      variant: 'ghost',
    });
    expect(ghost.className).toBe('superpower-inside-button is-ghost');
    expect(ghost.getAttribute('type')).toBe('button');
  });

  it('아이콘 버튼 내용은 applyIconButtonContent·refreshIconButtonIcon·setIconButtonLabel과 호환된다', () => {
    const { root } = createHost();
    const button = createButton(root as unknown as HTMLElement, {
      label: '추가',
      icon: 'plus',
    });

    expect(button.dataset.icon).toBe('plus');
    const iconEl = findClass(button, 'superpower-inside-button-icon');
    const labelEl = findClass(button, 'superpower-inside-button-label');
    expect(labelEl.textContent).toBe('추가');
    expect(setIconMock).toHaveBeenCalledWith(iconEl, 'plus');

    refreshIconButtonIcon(button, 'refresh-cw');
    expect(button.dataset.icon).toBe('refresh-cw');
    expect(setIconMock).toHaveBeenLastCalledWith(iconEl, 'refresh-cw');

    expect(setIconButtonLabel(button, '새로고침')).toBe(true);
    expect(labelEl.textContent).toBe('새로고침');
    expect(asFake(button).findByClass('superpower-inside-button-label')).toBe(labelEl);
  });
});

describe('createIconButton', () => {
  it('기본 ghost 28px 아이콘 버튼에 aria-label·title·아이콘 내용·클릭을 반영한다', () => {
    const { root } = createHost();
    const clickEvent = { type: 'click' } as unknown as MouseEvent;
    const onClick = vi.fn((_event: MouseEvent) => undefined);
    const button = createIconButton(root as unknown as HTMLElement, {
      icon: 'plus',
      ariaLabel: '새 대화',
      title: '새 대화',
      onClick,
    });

    expect(button.tagName).toBe('button');
    expect(button.className).toBe('superpower-inside-icon-button is-ghost');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('새 대화');
    expect(button.getAttribute('title')).toBe('새 대화');
    const iconEl = findClass(button, 'superpower-inside-button-icon');
    expect(setIconMock).toHaveBeenCalledWith(iconEl, 'plus');
    expect(button.dataset.icon).toBe('plus');
    const labelEl = findClass(button, 'superpower-inside-button-label');
    expect(labelEl.textContent).toBe('');
    asFake(button).trigger('click', clickEvent);
    expect(onClick).toHaveBeenCalledWith(clickEvent);
  });

  it('secondary 변형과 선택 라벨·title 생략을 반영한다', () => {
    const { root } = createHost();
    const button = createIconButton(root as unknown as HTMLElement, {
      icon: 'x',
      ariaLabel: '닫기',
      label: '닫기',
      variant: 'secondary',
      className: 'extra-class',
    });
    expect(button.className).toBe('superpower-inside-icon-button is-secondary extra-class');
    expect(button.getAttribute('title')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('닫기');
    expect(findClass(button, 'superpower-inside-button-label').textContent).toBe('닫기');
  });
});
