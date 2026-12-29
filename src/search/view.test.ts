import { describe, expect, it, vi } from 'vitest';
import { t } from '../i18n';
import type { SearchStatusSnapshot } from '../core/search-status';
import type { SearchEvidence, SearchPort, SearchResponse } from './engine-port';

const dom = vi.hoisted(() => {
  interface TestEvent {
    type: string;
    key?: string;
    preventDefault: () => void;
  }

  class TestTextNode {
    constructor(public textContent: string) {}
  }

  class TestElement {
    readonly children: Array<TestElement | TestTextNode> = [];
    readonly tagName: string;
    parentElement: TestElement | null = null;
    className = '';
    textContent = '';
    value = '';
    disabled = false;
    hidden = false;
    inert = false;
    focused = false;
    dataset: Record<string, string | undefined> = {};
    ownerDocument: {
      createTextNode: (text: string) => TestTextNode;
      activeElement: TestElement | null;
    } = {
      createTextNode: (text: string) => new TestTextNode(text),
      activeElement: null,
    };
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
      options?: {
        cls?: string;
        text?: string;
        attr?: Record<string, string>;
        value?: string;
      },
    ) {
      const element = new TestElement(tagName);
      element.ownerDocument = this.ownerDocument;
      if (options?.cls) element.className = options.cls;
      if (options?.text !== undefined) element.textContent = options.text;
      if (options?.value !== undefined) element.value = options.value;
      for (const [name, value] of Object.entries(options?.attr ?? {})) {
        element.setAttribute(name, value);
      }
      element.parentElement = this;
      this.children.push(element);
      return element;
    }

    appendChild<T extends TestElement | TestTextNode>(child: T): T {
      if (child instanceof TestElement) {
        child.remove();
        child.parentElement = this;
        child.ownerDocument = this.ownerDocument;
      }
      this.children.push(child);
      return child;
    }

    addClass(cls: string): void {
      const classes = new Set(this.className.split(' ').filter((value) => value.length > 0));
      classes.add(cls);
      this.className = [...classes].join(' ');
    }

    removeClass(cls: string): void {
      this.className = this.className
        .split(' ')
        .filter((value) => value.length > 0 && value !== cls)
        .join(' ');
    }

    hasClass(cls: string): boolean {
      return this.className.split(' ').includes(cls);
    }

    toggleClass(cls: string, force: boolean): void {
      if (force) this.addClass(cls);
      else this.removeClass(cls);
    }

    setText(text: string): void {
      this.empty();
      this.textContent = text;
    }

    empty(): void {
      for (const child of this.children) {
        if (child instanceof TestElement) child.parentElement = null;
      }
      this.children.length = 0;
      this.textContent = '';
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

    dispatchEvent(type: string, options: { key?: string } = {}): void {
      const event: TestEvent = { type, key: options.key, preventDefault: () => {} };
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
    }

    focus(): void {
      this.focused = true;
      this.ownerDocument.activeElement = this;
    }

    blur(): void {
      this.focused = false;
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    }

    contains(node: TestElement): boolean {
      if (node === this) return true;
      return this.children.some(
        (child) => child instanceof TestElement && child.contains(node),
      );
    }

    remove(): void {
      if (!this.parentElement) return;
      const index = this.parentElement.children.indexOf(this);
      if (index >= 0) this.parentElement.children.splice(index, 1);
      this.parentElement = null;
    }

    querySelector<T extends TestElement = TestElement>(selector: string): T | null {
      return (this.findDescendants(selector)[0] ?? null) as T | null;
    }

    querySelectorAll<T extends TestElement = TestElement>(selector: string): T[] {
      return this.findDescendants(selector) as T[];
    }

    textOf(): string {
      return (
        this.textContent +
        this.children
          .map((child) => (child instanceof TestElement ? child.textOf() : child.textContent))
          .join('')
      );
    }

    private findDescendants(selector: string): TestElement[] {
      const found: TestElement[] = [];
      for (const child of this.children) {
        if (!(child instanceof TestElement)) continue;
        if (matches(child, selector)) found.push(child);
        found.push(...child.findDescendants(selector));
      }
      return found;
    }

  }

  function matches(element: TestElement, selector: string): boolean {
    if (selector.startsWith('.')) return element.hasClass(selector.slice(1));
    return element.tagName === selector.toUpperCase();
  }

  class ItemView {
    readonly containerEl = new TestElement('div');
    constructor() {
      this.containerEl.createDiv({ cls: 'view-header' });
      this.containerEl.createDiv({ cls: 'view-content' });
    }
  }

  class Notice {
    constructor(public readonly message: string) {}
  }

  class TFile {
    constructor(public readonly path: string) {}
  }

  function setIcon(element: TestElement, name: string): void {
    element.setAttribute('data-icon', name);
  }

  return { TestElement, ItemView, Notice, TFile, setIcon };
});

vi.mock('obsidian', () => ({
  ItemView: dom.ItemView,
  Notice: dom.Notice,
  TFile: dom.TFile,
  setIcon: dom.setIcon,
}));

const { SearchView, searchStatusSignature } = await import('./view');
const { RefreshBus } = await import('../utils/refresh-bus');

type TestElement = InstanceType<typeof dom.TestElement>;

interface HarnessOptions {
  port: SearchPort | null;
  totalDocuments?: number;
  unreadableDocuments?: number;
  readiness?: SearchStatusSnapshot['readiness'];
  indexing?: SearchStatusSnapshot['indexing'];
}

function progress(
  override: Partial<NonNullable<SearchStatusSnapshot['indexing']>> = {},
): NonNullable<SearchStatusSnapshot['indexing']> {
  return {
    activity: 'indexing',
    completedFiles: 0,
    totalFiles: 0,
    totalFilesKnown: false,
    failedFiles: 0,
    unreadableFiles: 0,
    searchAvailable: false,
    error: null,
    failureStage: null,
    ...override,
  };
}

function createHarness(options: HarnessOptions) {
  const opened: Array<{ path: string; line: number | undefined }> = [];
  const errors: unknown[] = [];
  const files = new Map<string, InstanceType<typeof dom.TFile>>();
  const refreshBus = new RefreshBus();
  const state = {
    readiness: options.readiness ?? 'ready',
    indexing: options.indexing ?? null,
  };
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    },
    workspace: {
      getLeaf: () => ({
        openFile: (file: { path: string }, state?: { eState?: { line?: number } }) => {
          opened.push({ path: file.path, line: state?.eState?.line });
          return Promise.resolve();
        },
      }),
    },
  };
  const host = {
    app,
    logger: {
      warn: () => {},
      error: (_message: string, data?: { error?: unknown }) => {
        errors.push(data?.error);
      },
    },
    refreshBus,
    getSearchStatusSnapshot: () => ({
      readiness: state.readiness,
      keywordIndex: 'ready',
      searchStatus:
        options.totalDocuments === undefined
          ? null
          : {
              totalCandidates: options.totalDocuments,
              indexedDocuments: options.totalDocuments,
              failedDocuments: 0,
              unreadableDocuments: options.unreadableDocuments ?? 0,
              deferredDocuments: 0,
              lastError: null,
              lastErrorStage: null,
              lastCalculatedAt: 1,
            },
      indexing: state.indexing,
    }),
    getSearchPort: () => options.port,
  };
  const view = new SearchView(undefined as never, host as never);
  const setReadiness = (
    readiness: SearchStatusSnapshot['readiness'],
    indexing: SearchStatusSnapshot['indexing'] = null,
  ) => {
    state.readiness = readiness;
    state.indexing = indexing;
    refreshBus.emit('rag', { status: 'success' });
  };
  return { view, opened, errors, files, setReadiness };
}

function evidence(overrides: Partial<SearchEvidence> = {}): SearchEvidence {
  return {
    sourceId: 'source-1',
    path: 'Synthetic/Alpha.md',
    revision: 'rev-1',
    startLine: 3,
    endLine: 5,
    quote: 'Quartz restarts after cooling cycles.',
    contextBefore: '',
    contextAfter: '',
    score: 3,
    rank: 1,
    signal: 'bm25',
    phraseMatches: 1,
    proximityScore: 0.4,
    fieldScore: 1,
    exactSignals: [],
    negatedNearby: false,
    duplicateOf: null,
    highlights: [{ start: 0, end: 6 }],
    ...overrides,
  };
}

function response(
  items: readonly SearchEvidence[],
  zeroHitReason: string | null = null,
  staleDocuments = 0,
): SearchResponse {
  return {
    evidence: items,
    queryTokens: [],
    phrases: [],
    diagnostics: {
      candidateDepth: 2,
      candidateDocuments: 4,
      selectedDocuments: 2,
      truncated: false,
      droppedDocuments: { budget: 0, belowThreshold: 1, filtered: 0 },
      unmatchedTerms: [],
      zeroHitReason,
    },
    coverage: {
      documentScope: 'all',
      status: staleDocuments > 0 ? 'incomplete' : 'supported',
      reviewedDocuments: 2,
      unreviewedDocuments: 0,
      notIndexedDocuments: 0,
    },
    staleDocuments,
    confidence: 'high',
    alternativeInterpretations: [],
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function contentOf(view: InstanceType<typeof SearchView>): TestElement {
  const container = view.containerEl as unknown as TestElement;
  return container.children[1] as TestElement;
}

function statusOf(root: TestElement): {
  root: TestElement | null;
  headline: string;
  meta: string;
  metaHidden: boolean;
} {
  const status = root.querySelector('.superpower-inside-search-status');
  const metaEl = status?.querySelector('.superpower-inside-status-band-meta');
  return {
    root: status,
    headline:
      status?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '',
    meta: metaEl?.textContent ?? '',
    metaHidden: metaEl?.hidden ?? true,
  };
}

function hasTone(root: TestElement, tone: 'neutral' | 'success' | 'warning' | 'danger'): boolean {
  return root.querySelector('.superpower-inside-search-status')?.hasClass(`is-${tone}`) ?? false;
}

function diagnosticsOf(root: TestElement): {
  root: TestElement | null;
  button: TestElement | null;
  panel: TestElement | null;
} {
  const disclosure = root.querySelector('.superpower-inside-search-diagnostics');
  return {
    root: disclosure,
    button: disclosure?.querySelector('button') ?? null,
    panel: disclosure?.querySelector('.superpower-inside-disclosure-panel') ?? null,
  };
}

function fillQuery(root: TestElement, value: string): TestElement {
  const input = root.querySelector('input');
  if (input) input.value = value;
  return root;
}

async function submitQuery(root: TestElement, value: string): Promise<void> {
  fillQuery(root, value);
  root.querySelector('form')?.dispatchEvent('submit');
  await flush();
}

describe('검색 화면 구조', () => {
  it('1행 검색 바·접힌 필터·상태 행·결과 목록과 접근성 라벨을 만든다', async () => {
    const harness = createHarness({ port: null, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);

    expect(root.hasClass('superpower-inside-search-container')).toBe(true);
    const bar = root.querySelector('.superpower-inside-search-bar');
    expect(bar).not.toBeNull();
    const form = root.querySelector('form');
    expect(form?.getAttribute('role')).toBe('search');
    expect(form?.parentElement).toBe(bar);
    const input = root.querySelector('.superpower-inside-search-input');
    expect(input?.getAttribute('aria-label')).toBe(t('searchQueryLabel'));
    const run = root.querySelector('.superpower-inside-search-run');
    expect(run?.hasClass('superpower-inside-button')).toBe(true);
    expect(run?.hasClass('is-primary')).toBe(true);
    expect(run?.getAttribute('type')).toBe('submit');
    const filterToggle = root.querySelector('.superpower-inside-search-filter-toggle');
    const filters = root.querySelector('.superpower-inside-search-filters');
    expect(filterToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(filterToggle?.getAttribute('aria-controls')).toBe(filters?.getAttribute('id'));
    expect(filterToggle?.querySelector('.superpower-inside-button-icon')?.getAttribute('data-icon')).toBe('filter');
    expect(filters?.hasClass('superpower-inside-hidden')).toBe(true);
    expect(filters?.inert).toBe(true);
    expect(root.querySelector('.superpower-inside-search-hint')).toBeNull();
    const list = root.querySelector('.superpower-inside-search-results');
    expect(list?.getAttribute('role')).toBe('list');
    expect(list?.getAttribute('aria-label')).toBe(t('searchResultsListLabel'));
    expect(list?.getAttribute('aria-description')).toBe(t('searchResultOpenHint'));
    expect(statusOf(root).headline).toBe(t('searchStatusIdle'));
    expect(hasTone(root, 'neutral')).toBe(true);
    expect(statusOf(root).root?.querySelector('.superpower-inside-status-band-headline')?.getAttribute('role')).toBe('status');
    expect(statusOf(root).root?.querySelector('.superpower-inside-status-band-headline')?.getAttribute('aria-live')).toBe('polite');
    expect(root.textOf()).not.toContain(t('searchResultOpenHint'));
    expect(root.textOf()).not.toContain(t('searchScoreNotice'));
  });

  it('필터 토글은 aria-expanded와 inert를 바꾸고 입력값을 검색에 전달·초기화한다', async () => {
    const port = vi.fn<SearchPort>(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const filterToggle = root.querySelector('.superpower-inside-search-filter-toggle');
    const filters = root.querySelector('.superpower-inside-search-filters');

    filterToggle?.dispatchEvent('click');
    expect(filterToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(filters?.hasClass('superpower-inside-hidden')).toBe(false);
    expect(filters?.inert).toBe(false);
    const fields = root.querySelectorAll('.superpower-inside-search-filter-field');
    expect(fields).toHaveLength(4);
    expect(fields.every((field) => Boolean(field.querySelector('.superpower-inside-search-filter-label')?.textContent))).toBe(true);
    const input = root.querySelector('.superpower-inside-search-input');
    const folder = fields[0]?.querySelector('input');
    const extension = fields[1]?.querySelector('input');
    const tag = fields[2]?.querySelector('input');
    const modified = fields[3]?.querySelector('select');
    if (input) input.value = 'quartz';
    if (folder) folder.value = 'Projects/Notes, Archive';
    if (extension) extension.value = '.MD, pdf';
    if (tag) tag.value = '#research';
    if (modified) modified.value = 'week';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    const request = port.mock.calls[0]?.[0];
    expect(request?.query).toBe('quartz');
    expect(request?.filters?.pathPrefixes).toEqual(['Projects/Notes', 'Archive']);
    expect(request?.filters?.extensions).toEqual(['md', 'pdf']);
    expect(request?.filters?.tags).toEqual(['research']);
    expect(typeof request?.filters?.modifiedAfter).toBe('number');
    root.querySelector('.superpower-inside-search-filter-reset')?.dispatchEvent('click');
    expect(folder?.value).toBe('');
    expect(extension?.value).toBe('');
    expect(tag?.value).toBe('');
    expect(modified?.value).toBe('any');
    filterToggle?.dispatchEvent('click');
    expect(filterToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(filters?.hasClass('superpower-inside-hidden')).toBe(true);
    expect(filters?.inert).toBe(true);
  });

  it('색인된 문서가 없으면 검색 실행을 막고 빈 색인을 알린다', async () => {
    const harness = createHarness({ port: null, totalDocuments: 0 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);

    expect(statusOf(root).headline).toBe(t('searchIndexEmpty'));
    expect(hasTone(root, 'warning')).toBe(true);
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(true);
  });

  it('색인 중이면 문서 범위를 보여 주고 대기 등록 제출 경로를 연다', async () => {
    const harness = createHarness({
      port: null,
      readiness: 'preparing',
      indexing: progress({ completedFiles: 2, totalFiles: 5, totalFilesKnown: true }),
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const index = root.querySelector('.superpower-inside-search-index');

    expect(index?.querySelector('.superpower-inside-indexing-headline')?.textContent).toBe(t('searchSharedFirstIndex'));
    expect(index?.querySelector('.superpower-inside-indexing-value-documents')?.textContent).toBe('2 / 5');
    const widget = index?.querySelector('.superpower-inside-indexing-progress');
    expect(widget?.hasClass('is-neutral')).toBe(true);
    expect(index?.querySelector('.superpower-inside-indexing-mark')?.getAttribute('aria-hidden')).toBe('true');
    expect(index?.querySelector('.superpower-inside-indexing-detail')).toBeNull();
    expect(
      index?.querySelector('.superpower-inside-indexing-details')?.hasClass('superpower-inside-hidden'),
    ).toBe(true);
    expect(
      index?.querySelector('.superpower-inside-indexing-stage')
        ?.querySelector('.superpower-inside-indexing-value-documents'),
    ).not.toBeNull();
    expect(index?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(index?.querySelector('button')?.textContent).toBe(t('searchSharedDetailsShow'));
    // 진행 표시가 상태 행을 대신하므로 별도 유휴 상태 행을 동시에 보이지 않습니다.
    expect(root.querySelector('.superpower-inside-search-status')?.hasClass('superpower-inside-hidden')).toBe(true);
    // 버튼을 비활성화하면 브라우저의 Enter 암시 제출도 막히므로 대기 등록은 허용합니다.
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(false);
  });

  it('일시정지 진행 표시를 유지하고 기존 색인이 있으면 검색 실행을 막지 않는다', async () => {
    const indexing = progress({
      activity: 'paused',
      completedFiles: 1200,
      totalFiles: 4000,
      totalFilesKnown: true,
      unreadableFiles: 3,
      searchAvailable: true,
    });
    const { view } = createHarness({
      port: null,
      totalDocuments: 1200,
      readiness: 'ready',
      indexing,
    });
    await view.onOpen();
    const root = contentOf(view);
    const index = root.querySelector('.superpower-inside-search-index');
    expect(index?.querySelector('.superpower-inside-indexing-headline')?.textContent).toBe(
      t('searchSharedPaused'),
    );
    expect(index?.querySelector('.superpower-inside-indexing-value-unreadable')?.textContent).toBe(
      '3',
    );
    expect(index?.querySelector('.superpower-inside-indexing-value-eta')?.textContent).toBe(
      t('searchSharedEtaPaused'),
    );
    expect(index?.querySelector('.superpower-inside-indexing-value-recentProgress')?.textContent).toBe(
      t('searchSharedRecentProgressPaused'),
    );
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(false);
  });

  it('상태 서명은 읽을 수 없는 파일 수와 진행 activity 전환을 구분한다', () => {
    const base: SearchStatusSnapshot = {
      readiness: 'ready',
      keywordIndex: 'ready',
      searchStatus: {
        totalCandidates: 10,
        indexedDocuments: 8,
        failedDocuments: 0,
        unreadableDocuments: 2,
        deferredDocuments: 0,
        lastError: null,
        lastErrorStage: null,
        lastCalculatedAt: 1,
      },
      indexing: null,
    };
    expect(searchStatusSignature(base)).not.toBe(
      searchStatusSignature({
        ...base,
        searchStatus: {
          ...base.searchStatus!,
          indexedDocuments: 9,
          unreadableDocuments: 1,
        },
      }),
    );
    const indexing = progress();
    expect(
      searchStatusSignature({
        ...base,
        indexing: { ...indexing, activity: 'indexing' },
      }),
    ).not.toBe(
      searchStatusSignature({
        ...base,
        indexing: { ...indexing, activity: 'paused' },
      }),
    );
  });

  it('준비 중에는 부분 색인 검색을 막고 대기 등록은 받는다', async () => {
    const harness = createHarness({
      port: null,
      totalDocuments: 10,
      readiness: 'preparing',
      indexing: progress({ activity: 'preparing' }),
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const index = root.querySelector('.superpower-inside-search-index');

    expect(index?.textOf()).toContain(t('searchSharedPreparing'));
    // 부분 색인을 정상 결과로 쓰지 않지만, 질의를 대기 등록할 수 있도록 제출은 엽니다.
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(false);
  });

  it('준비 중 Enter 제출은 질의를 보존하고 준비가 끝나면 한 번 재개한다', async () => {
    const port = vi.fn(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({
      port,
      totalDocuments: 10,
      readiness: 'preparing',
      indexing: progress({ activity: 'preparing' }),
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'quartz';
    // 실제 Enter 암시 제출이 동작하도록 실행 버튼이 비활성화되지 않아야 합니다.
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(false);
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();

    expect(port).not.toHaveBeenCalled();
    expect(input?.value).toBe('quartz');
    expect(statusOf(root).headline).toBe(
      t('searchStatusWaitingForIndex'),
    );

    harness.setReadiness('ready');
    await flush();

    expect(port).toHaveBeenCalledTimes(1);
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(1);
    expect(statusOf(root).headline).toBe(
      t('searchStatusResults', { count: 1, documents: 1 }),
    );
  });

  it('준비 중 Escape는 보존한 검색을 취소하고 재개하지 않는다', async () => {
    const port = vi.fn(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({
      port,
      totalDocuments: 10,
      readiness: 'preparing',
      indexing: progress({ activity: 'preparing' }),
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'quartz';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    root.dispatchEvent('keydown', { key: 'Escape' });

    harness.setReadiness('ready');
    await flush();

    expect(port).not.toHaveBeenCalled();
    expect(statusOf(root).headline).toBe(
      t('searchStatusIdle'),
    );
  });

  it('검색 중 색인 준비로 바뀐 늦은 결과는 게시하지 않고 한 번 재개한다', async () => {
    let resolveFirst!: (value: SearchResponse) => void;
    const first = new Promise<SearchResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const port = vi
      .fn<SearchPort>()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({ port, totalDocuments: 10 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'quartz';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    expect(port).toHaveBeenCalledTimes(1);

    harness.setReadiness('preparing', progress({
      completedFiles: 1,
      totalFiles: 4,
      totalFilesKnown: true,
    }));
    await flush();
    resolveFirst(response([evidence()]));
    await flush();

    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(0);
    expect(input?.value).toBe('quartz');
    expect(statusOf(root).headline).toBe(
      t('searchStatusWaitingForIndex'),
    );

    harness.setReadiness('ready');
    await flush();

    expect(port).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(1);
    expect(statusOf(root).headline).toBe(
      t('searchStatusResults', { count: 1, documents: 1 }),
    );
  });

  it('준비 전환이 첫 응답보다 먼저 끝나도 ready에서 즉시 한 번 재개한다', async () => {
    let resolveFirst!: (value: SearchResponse) => void;
    const first = new Promise<SearchResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const port = vi
      .fn<SearchPort>()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({ port, totalDocuments: 10 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'quartz';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    expect(port).toHaveBeenCalledTimes(1);

    harness.setReadiness('preparing', progress({
      completedFiles: 1,
      totalFiles: 4,
      totalFilesKnown: true,
    }));
    await flush();
    // 첫 응답이 오기 전에 다시 ready가 되어도 즉시 재개할 수 있어야 합니다.
    harness.setReadiness('ready');
    await flush();
    expect(port).toHaveBeenCalledTimes(1);

    resolveFirst(response([evidence()]));
    await flush();

    expect(port).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(1);
    expect(statusOf(root).headline).toBe(
      t('searchStatusResults', { count: 1, documents: 1 }),
    );
  });

  it('검색 중 대기 등록은 이전 실행을 취소해 늦은 응답이 새 대기를 덮지 않는다', async () => {
    let resolveFirst!: (value: SearchResponse) => void;
    const first = new Promise<SearchResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const port = vi
      .fn<SearchPort>()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({ port, totalDocuments: 10 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'first query';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    expect(port).toHaveBeenCalledTimes(1);

    harness.setReadiness('preparing', progress({
      completedFiles: 1,
      totalFiles: 4,
      totalFilesKnown: true,
    }));
    await flush();
    if (input) input.value = 'second query';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    expect(port).toHaveBeenCalledTimes(1);
    expect(statusOf(root).headline).toBe(
      t('searchStatusWaitingForIndex'),
    );

    // 취소된 첫 실행의 늦은 응답이 두 번째 대기를 지우거나 게시하지 않아야 합니다.
    resolveFirst(response([evidence()]));
    await flush();
    expect(input?.value).toBe('second query');
    expect(statusOf(root).headline).toBe(
      t('searchStatusWaitingForIndex'),
    );

    harness.setReadiness('ready');
    await flush();

    expect(port).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(1);
    expect(statusOf(root).headline).toBe(
      t('searchStatusResults', { count: 1, documents: 1 }),
    );
  });

  it('준비 대기 중 degraded가 되면 pending을 버리고 종료 상태를 표시한다', async () => {
    const port = vi.fn(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({
      port,
      totalDocuments: 10,
      readiness: 'preparing',
      indexing: progress({ activity: 'preparing' }),
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');
    if (input) input.value = 'quartz';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();
    expect(statusOf(root).headline).toBe(
      t('searchStatusWaitingForIndex'),
    );

    harness.setReadiness('degraded');
    await flush();
    expect(statusOf(root).headline).toBe(
      t('searchStatusUnavailable'),
    );

    harness.setReadiness('ready');
    await flush();
    expect(port).not.toHaveBeenCalled();
  });

  it('확인된 제한 상태에서는 색인된 문서 범위로 검색을 허용한다', async () => {
    const harness = createHarness({
      port: null,
      totalDocuments: 10,
      readiness: 'degraded',
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);

    expect(statusOf(root).headline).toBe(t('chatReadinessSearchNotReady'));
    expect(statusOf(root).meta).toBe(t('chatReadinessSearchNotReadyDetail'));
    expect(hasTone(root, 'warning')).toBe(true);
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(false);
  });

  it('확인된 제한 상태의 검색 결과를 색인 범위로 표시한다', async () => {
    const port = vi.fn(() => Promise.resolve(response([evidence()])));
    const harness = createHarness({
      port,
      totalDocuments: 10,
      readiness: 'degraded',
    });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(port).toHaveBeenCalledOnce();
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(1);
    expect(statusOf(root).headline).toBe(t('searchStatusResults', { count: 1, documents: 1 }));
    expect(statusOf(root).meta).toContain(t('chatReadinessSearchNotReady'));
    expect(hasTone(root, 'warning')).toBe(true);
  });

  it('색인 현황이 아직 없으면 색인 없음으로 안내한다', async () => {
    const harness = createHarness({ port: null, readiness: 'ready' });
    await harness.view.onOpen();
    const root = contentOf(harness.view);

    expect(statusOf(root).headline).toBe(t('searchIndexMissing'));
    expect(hasTone(root, 'warning')).toBe(true);
    expect(root.querySelector('.superpower-inside-search-run')?.disabled).toBe(true);
  });

  it('검색 엔진 포트가 없으면 사용 불가 상태를 표시한다', async () => {
    const harness = createHarness({ port: null, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    const input = root.querySelector('input');

    if (input) input.value = 'quartz';
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();

    expect(statusOf(root).headline).toBe(t('searchStatusUnavailable'));
    expect(hasTone(root, 'danger')).toBe(true);
    expect(diagnosticsOf(root).root?.hasClass('superpower-inside-hidden')).toBe(true);
  });

  it('결과를 파일별로 묶고 강조 구간·줄 범위를 표시하며 진단을 접힘 disclosure에 모은다', async () => {
    const port: SearchPort = () =>
      Promise.resolve(
        response([
          evidence({ rank: 1, startLine: 3, endLine: 5 }),
          evidence({
            rank: 2,
            sourceId: 'source-2',
            path: 'Synthetic/Beta.md',
            startLine: 12,
            endLine: 12,
            duplicateOf: 'source-1',
          }),
        ]),
      );
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).headline).toBe(t('searchStatusResults', { count: 2, documents: 2 }));
    expect(hasTone(root, 'neutral')).toBe(true);
    const passages = root.querySelectorAll('.superpower-inside-search-passage');
    expect(passages).toHaveLength(2);
    expect(passages[0]?.getAttribute('role')).toBe('listitem');
    expect(passages[0]?.getAttribute('tabindex')).toBe('0');
    expect(passages[0]?.querySelector('mark')?.textContent).toBe('Quartz');
    expect(passages[0]?.textOf()).toContain(t('searchResultLineLabel', { range: '3–5' }));
    expect(passages[1]?.textOf()).toContain(t('searchResultLineLabel', { range: '12' }));
    expect(passages[1]?.textOf()).not.toContain(t('searchResultDuplicate'));
    expect(passages[0]?.textOf()).not.toContain(t('searchResultSignals', { signals: 'bm25' }));
    const paths = root.querySelectorAll('.superpower-inside-search-path');
    expect(paths).toHaveLength(2);
    expect(
      paths[0]?.querySelector('.superpower-inside-button-label')?.textContent,
    ).toBe('Synthetic/Alpha.md');
    expect(paths[0]?.getAttribute('aria-label')).toBe(
      t('searchOpenDocumentLabel', { path: 'Synthetic/Alpha.md' }),
    );

    const diagnostics = diagnosticsOf(root);
    expect(diagnostics.root?.hasClass('superpower-inside-hidden')).toBe(false);
    expect(diagnostics.button?.getAttribute('aria-expanded')).toBe('false');
    expect(diagnostics.button?.querySelector('.superpower-inside-disclosure-title')?.textContent).toBe(
      t('searchDiagnosticsTitle'),
    );
    expect(diagnostics.panel?.hasClass('is-collapsed')).toBe(true);
    expect(diagnostics.panel?.inert).toBe(true);
    const diagnosticText = diagnostics.panel?.textOf() ?? '';
    expect(diagnosticText).toContain(t('searchDiagnosticTokens'));
    expect(diagnosticText).toContain(t('searchDiagnosticNone'));
    expect(diagnosticText).toContain(t('searchDiagnosticDropped'));
    expect(diagnosticText).toContain(t('searchDiagnosticCoverage'));
    expect(diagnosticText).toContain(t('searchDiagnosticEvidence'));
    expect(diagnosticText).toContain(t('searchResultSignals', { signals: 'bm25' }));
    expect(diagnosticText).toContain(t('searchResultDuplicate'));
    expect(diagnosticText).toContain(t('searchScoreNotice'));
    expect(statusOf(root).root?.textOf()).not.toContain(t('searchScoreNotice'));
    expect(root.querySelector('.superpower-inside-search-results')?.textOf()).not.toContain(
      t('searchScoreNotice'),
    );

    diagnostics.button?.dispatchEvent('click');
    expect(diagnostics.button?.getAttribute('aria-expanded')).toBe('true');
    expect(diagnostics.panel?.hasClass('is-collapsed')).toBe(false);
    expect(diagnostics.panel?.inert).toBe(false);
    diagnostics.button?.dispatchEvent('click');
    expect(diagnostics.button?.getAttribute('aria-expanded')).toBe('false');
    expect(diagnostics.panel?.hasClass('is-collapsed')).toBe(true);
    expect(diagnostics.panel?.inert).toBe(true);
  });

  it('확신도가 높지 않으면 상태 meta에 다른 해석 후보를 안내한다', async () => {
    const port: SearchPort = () =>
      Promise.resolve({
        ...response([evidence({ rank: 1 })]),
        confidence: 'medium',
        alternativeInterpretations: ['Synthetic/Beta.md', 'Synthetic/Gamma.md'],
      });
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).meta).toContain(
      t('searchStatusOtherInterpretations', {
        paths: 'Synthetic/Beta.md, Synthetic/Gamma.md',
      }),
    );
    expect(statusOf(root).metaHidden).toBe(false);
  });

  it('빈 결과는 경고 상태와 이유를 표시하고 진단을 접어 둔다', async () => {
    const port: SearchPort = () => Promise.resolve(response([], 'no-candidate'));
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).headline).toBe(t('searchStatusEmpty'));
    expect(hasTone(root, 'warning')).toBe(true);
    expect(statusOf(root).meta).toBe(t('searchStatusEmptyReason', { reason: 'no-candidate' }));
    expect(statusOf(root).metaHidden).toBe(false);
    const diagnostics = diagnosticsOf(root);
    expect(diagnostics.root?.hasClass('superpower-inside-hidden')).toBe(false);
    expect(diagnostics.button?.getAttribute('aria-expanded')).toBe('false');
    expect(diagnostics.panel?.textOf()).toContain(t('searchDiagnosticCoverage'));
    expect(diagnostics.panel?.textOf()).toContain(t('searchScoreNotice'));
  });

  it('후보 범위 검색의 빈 결과는 전체 색인 검토로 표시하지 않는다', async () => {
    const candidateResponse = response([], 'no-documents');
    candidateResponse.coverage = {
      ...candidateResponse.coverage,
      documentScope: 'candidates',
      status: 'incomplete',
      reviewedDocuments: 0,
      unreviewedDocuments: 4,
    };
    const port: SearchPort = () => Promise.resolve(candidateResponse);
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).meta).toContain(
      t('searchStatusTruncated', {
        total: candidateResponse.coverage.reviewedDocuments,
        candidate: candidateResponse.diagnostics.candidateDocuments,
        selected: candidateResponse.diagnostics.selectedDocuments,
      }),
    );
    expect(diagnosticsOf(root).panel?.textOf()).toContain(t('searchDiagnosticScopeCandidates'));
    expect(hasTone(root, 'warning')).toBe(true);
  });

  it('리비전 불일치로 결과가 비면 완료 대신 오래된 색인 상태를 표시한다', async () => {
    const port: SearchPort = () => Promise.resolve(response([], 'no-candidate', 1));
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).headline).toBe(t('searchStatusStaleNoResults', { count: 1 }));
    expect(hasTone(root, 'warning')).toBe(true);
  });

  it('일부 결과가 오래되면 결과와 함께 색인 갱신 안내를 표시한다', async () => {
    const port: SearchPort = () => Promise.resolve(response([evidence()], null, 1));
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).meta).toContain(t('searchStatusStale', { count: 1 }));
    expect(statusOf(root).metaHidden).toBe(false);
    expect(hasTone(root, 'warning')).toBe(true);
    expect(statusOf(root).headline).toBe(t('searchStatusResults', { count: 1, documents: 1 }));
  });

  it('실패하면 오류 톤 상태를 표시하고 진단을 숨기며 기록을 남긴다', async () => {
    const port: SearchPort = () => {
      return Promise.reject(new Error('synthetic failure'));
    };
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    expect(statusOf(root).headline).toBe(
      t('searchStatusFailed', { message: t('userFacingErrorOperationFailed') }),
    );
    expect(hasTone(root, 'danger')).toBe(true);
    expect(diagnosticsOf(root).root?.hasClass('superpower-inside-hidden')).toBe(true);
    expect(harness.errors).toHaveLength(1);
  });

  it.each([
    [
      "ENOENT: no such file or directory, open 'C:\\Users\\Synthetic Vault\\note.md'\n    at async fs.open (node:internal/fs/promises:10:2)",
      'userFacingErrorNotFound',
    ],
    [
      "EACCES: permission denied, open '/Users/synthetic/vault/note.md'\n    at async fs.open (node:internal/fs/promises:10:2)",
      'userFacingErrorPermission',
    ],
  ] as const)('검색 실패에 경로·코드·스택이 섞여도 내부 정보 없이 표시한다', async (raw, key) => {
    const port: SearchPort = () => Promise.reject(new Error(raw));
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');
    const headline = statusOf(root).headline;
    expect(headline).toBe(t('searchStatusFailed', { message: t(key) }));
    expect(headline).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\b(?:ENOENT|EACCES)\b|Synthetic/u,
    );
    expect(hasTone(root, 'danger')).toBe(true);
    expect(harness.errors).toHaveLength(1);
    await harness.view.onClose();
  });

  it('검색 중에는 다시 제출하지 못하고 취소 제어를 표시한다', async () => {
    let resolvePort!: (value: SearchResponse | null) => void;
    const port = vi.fn<SearchPort>(
      () =>
        new Promise<SearchResponse | null>((resolve) => {
          resolvePort = resolve;
        }),
    );
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    fillQuery(root, 'quartz');
    root.querySelector('form')?.dispatchEvent('submit');
    await flush();

    expect(port).toHaveBeenCalledTimes(1);
    expect(statusOf(root).headline).toBe(t('searchStatusSearching'));
    const run = root.querySelector('.superpower-inside-search-run');
    const cancel = root.querySelector('.superpower-inside-search-cancel');
    expect(run?.disabled).toBe(true);
    expect(cancel?.hasClass('superpower-inside-hidden')).toBe(false);
    cancel?.dispatchEvent('click');
    await flush();
    expect(run?.disabled).toBe(false);
    expect(cancel?.hasClass('superpower-inside-hidden')).toBe(true);
    expect(statusOf(root).headline).toBe(t('searchStatusIdle'));

    resolvePort(response([evidence()]));
    await flush();
    expect(root.querySelectorAll('.superpower-inside-search-passage')).toHaveLength(0);
  });

  it('↑/↓로 결과를 이동하고 Enter로 문서를 연다', async () => {
    const port: SearchPort = () =>
      Promise.resolve(
        response([evidence({ rank: 1 }), evidence({ rank: 2, sourceId: 'source-2', startLine: 9 })]),
      );
    const harness = createHarness({ port, totalDocuments: 4 });
    await harness.view.onOpen();
    const root = contentOf(harness.view);
    await submitQuery(root, 'quartz');

    harness.files.set('Synthetic/Alpha.md', new dom.TFile('Synthetic/Alpha.md'));
    const passages = root.querySelectorAll('.superpower-inside-search-passage');
    root.dispatchEvent('keydown', { key: 'ArrowDown' });
    expect(passages[1]?.focused).toBe(true);

    passages[1]?.dispatchEvent('keydown', { key: 'Enter' });
    await flush();
    expect(harness.opened).toEqual([{ path: 'Synthetic/Alpha.md', line: 8 }]);
  });
});

describe('공유 진행 widget 수명', () => {
  it('null 다음 복원·idle 다음 재작업을 같은 widget에 다시 표시한다', async () => {
    const { view, setReadiness } = createHarness({ port: null, totalDocuments: 0, readiness: 'preparing', indexing: null });
    await view.onOpen();
    const root = view.containerEl.children[1] as unknown as TestElement;
    const indexing = progress({
      completedFiles: 41984,
      totalFiles: 135835,
      totalFilesKnown: true,
    });
    setReadiness('preparing', indexing);
    const widget = root.querySelector('.superpower-inside-indexing-progress')!;
    expect(widget.textOf()).toContain('41,984 / 135,835');
    setReadiness('ready', null);
    expect(widget.hasClass('superpower-inside-hidden')).toBe(true);
    setReadiness('preparing', { ...indexing, completedFiles: 42112 });
    expect(root.querySelector('.superpower-inside-indexing-progress')).toBe(widget);
    expect(widget.hasClass('superpower-inside-hidden')).toBe(false);
    expect(widget.textOf()).toContain('42,112 / 135,835');
    await view.onClose();
  });
  it('기존 색인 사용 가능 상태에서 갱신·실패 전환에도 같은 버튼과 펼침을 유지한다', async () => {
    const indexing = progress({
      completedFiles: 1200,
      totalFiles: 4000,
      totalFilesKnown: true,
      searchAvailable: true,
    });
    const { view, setReadiness } = createHarness({ port: null, totalDocuments: 1200, readiness: 'ready', indexing });
    await view.onOpen();
    const root = view.containerEl.children[1] as unknown as TestElement;
    const widget = root.querySelector('.superpower-inside-indexing-progress');
    expect(widget).not.toBeNull();
    expect(widget?.hasClass('is-neutral')).toBe(true);
    expect(root.querySelector('.superpower-inside-indexing-detail')).toBeNull();
    const button = widget?.querySelector('button');
    const panel = widget?.querySelector('.superpower-inside-indexing-details');
    expect(panel?.hasClass('superpower-inside-hidden')).toBe(true);
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.textContent).toBe(t('searchSharedDetailsShow'));
    button?.focus(); button?.dispatchEvent('click');
    expect(button?.textContent).toBe(t('searchSharedDetailsHide'));
    expect(panel?.hasClass('superpower-inside-hidden')).toBe(false);
    setReadiness('ready', { ...indexing, completedFiles: 1201 });
    expect(root.querySelector('.superpower-inside-indexing-progress')).toBe(widget);
    expect(widget?.querySelector('button')).toBe(button);
    expect(button?.focused).toBe(true);
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(widget?.textOf()).toContain('1,201 / 4,000');
    setReadiness('ready', {
      ...indexing,
      activity: 'failed',
      error: 'synthetic failure',
      failureStage: 'indexing',
    });
    expect(widget?.hasClass('is-danger')).toBe(true);
    expect(widget?.querySelector('button')).toBe(button);
    expect(widget?.textOf()).toContain(t('searchSharedFailed'));
    expect(widget?.textOf()).toContain('synthetic failure');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    await view.onClose();
  });
});
