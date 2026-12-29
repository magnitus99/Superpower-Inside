import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, t } from '../i18n';

vi.mock('obsidian', () => ({
  setIcon: vi.fn((element: { setAttribute: (name: string, value: string) => void }, icon: string) => {
    element.setAttribute('data-test-icon', icon);
  }),
}));

import { planModelContextRust } from '../core/rust-core';
import {
  SourcePanel,
  createCitationSectionView,
  createCitationMarkerView,
  createContextAttachmentChipViews,
  createContextBudgetView,
  createDataBoundaryView,
  createSourceWarningViews,
  shouldRenderContextBudget,
} from './source-panel';
import type {
  ContextAttachment,
  DataBoundarySnapshot,
  SourceCitation,
  SourceValidationWarning,
} from './types';

interface TestElementOptions {
  cls?: string;
  text?: string;
  attr?: Record<string, string>;
}

type TestEventListener = () => void;

class TestHTMLElement {
  readonly children: TestHTMLElement[] = [];
  readonly tagName: string;
  parentElement: TestHTMLElement | null = null;
  className = '';
  hidden = false;
  id = '';
  textContent = '';
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, TestEventListener[]>();

  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
  }

  createDiv(options?: TestElementOptions): TestHTMLElement {
    return this.appendElement(new TestHTMLElement('div'), options);
  }

  createSpan(options?: TestElementOptions): TestHTMLElement {
    return this.appendElement(new TestHTMLElement('span'), options);
  }

  createEl(tagName: string, options?: TestElementOptions): TestHTMLElement {
    const element =
      tagName === 'details' ? new TestHTMLDetailsElement() : new TestHTMLElement(tagName);
    return this.appendElement(element, options);
  }

  empty(): void {
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
    this.textContent = '';
  }

  addClass(...names: string[]): void {
    const classes = new Set(this.className.split(/\s+/).filter(Boolean));
    for (const name of names) {
      for (const cls of name.split(/\s+/).filter(Boolean)) classes.add(cls);
    }
    this.className = [...classes].join(' ');
  }

  toggleClass(name: string, enabled?: boolean): void {
    const classes = new Set(this.className.split(/\s+/).filter(Boolean));
    if (enabled ?? !classes.has(name)) classes.add(name);
    else classes.delete(name);
    this.className = [...classes].join(' ');
  }

  querySelector(selector: string): TestHTMLElement | null {
    return this.findDescendant((element) => element.matches(selector));
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'class') this.className = value;
    if (name === 'id') this.id = value;
  }

  getAttribute(name: string): string | null {
    if (name === 'class') return this.className || null;
    if (name === 'id') return this.id || null;
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, listener: TestEventListener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) listener();
  }

  remove(): void {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }

  private appendElement<T extends TestHTMLElement>(element: T, options?: TestElementOptions): T {
    element.parentElement = this;
    if (options?.cls) element.className = options.cls;
    if (options?.text) element.textContent = options.text;
    for (const [name, value] of Object.entries(options?.attr ?? {})) {
      element.setAttribute(name, value);
    }
    this.children.push(element);
    return element;
  }

  private findDescendant(predicate: (element: TestHTMLElement) => boolean): TestHTMLElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const descendant = child.findDescendant(predicate);
      if (descendant) return descendant;
    }
    return null;
  }

  private matches(selector: string): boolean {
    if (selector.startsWith('.')) {
      const className = selector.slice(1);
      return this.className.split(/\s+/).includes(className);
    }
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return this.tagName === selector.toUpperCase();
  }
}

class TestHTMLDetailsElement extends TestHTMLElement {
  open = false;

  constructor() {
    super('details');
  }
}

function findAllByClass(root: TestHTMLElement, className: string): TestHTMLElement[] {
  const found: TestHTMLElement[] = [];
  const visit = (element: TestHTMLElement): void => {
    if (element.className.split(/\s+/).includes(className)) found.push(element);
    for (const child of element.children) visit(child);
  };
  visit(root);
  return found;
}

const originalHTMLElement = globalThis.HTMLElement;
const originalHTMLDetailsElement = globalThis.HTMLDetailsElement;

beforeAll(() => {
  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    value: TestHTMLElement,
  });
  Object.defineProperty(globalThis, 'HTMLDetailsElement', {
    configurable: true,
    value: TestHTMLDetailsElement,
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    value: originalHTMLElement,
  });
  Object.defineProperty(globalThis, 'HTMLDetailsElement', {
    configurable: true,
    value: originalHTMLDetailsElement,
  });
});

describe('SourcePanel view model contract', () => {
  it('일치 집계와 제한된 발견 경로를 미검증 단서로 표시하고 펼침 상태를 보존한다', () => {
    setLanguage('ko');
    const openDiscoveredPath = vi.fn();
    const panel = new SourcePanel({
      setIcon: vi.fn(),
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
      openDiscoveredPath,
    });
    const container = new TestHTMLElement();
    const inventory = [
      {
        query: '<합성 검색어>',
        totalDocuments: 9,
        totalChunks: 17,
        totalOccurrences: 23,
        documents: [{ sourcePath: 'synthetic/未確認.md', occurrences: 4 }],
      },
    ];
    const render = () =>
      panel.renderMatchInventorySection(container as unknown as HTMLElement, inventory);
    render();
    const toggle = container.querySelector('.superpower-inside-chat-discovery-toggle')!;
    const contentId = toggle.getAttribute('aria-controls');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(contentId).toBeTruthy();
    expect(container.querySelector(`#${contentId}`)?.className.split(/\s+/)).toContain(
      'is-collapsed',
    );
    expect(findAllByClass(container, 'superpower-inside-chat-discovery-group')).toHaveLength(0);
    expect(container.querySelector('.superpower-inside-chat-discovery-open')).toBeNull();
    expect(container.querySelector('.superpower-inside-chat-discovery-limit')).toBeNull();
    expect(container.querySelector('.superpower-inside-chat-citation-status')).toBeNull();

    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      container.querySelector('.superpower-inside-chat-discovery-limit')?.textContent,
    ).toContain('원문 검증');
    expect(
      container.querySelector('.superpower-inside-chat-discovery-summary')?.textContent,
    ).toContain('색인 내 일치 23회');
    expect(
      container.querySelector('.superpower-inside-chat-discovery-limit')?.textContent,
    ).toContain('원문 고유 발생 횟수가 아닙니다');
    expect(
      container.querySelector('.superpower-inside-chat-discovery-path-count')?.textContent,
    ).toContain('1 / 9');
    expect(container.querySelector('.superpower-inside-chat-discovery-term')?.textContent).toBe(
      '<합성 검색어>',
    );
    expect(findAllByClass(container, 'superpower-inside-chat-discovery-group')).toHaveLength(1);
    container.querySelector('.superpower-inside-chat-discovery-open')?.click();
    expect(openDiscoveredPath).toHaveBeenCalledWith('synthetic/未確認.md');

    const updated = [
      {
        query: '<합성 검색어>',
        totalDocuments: 9,
        totalChunks: 17,
        totalOccurrences: 25,
        documents: [{ sourcePath: 'synthetic/更新.md', occurrences: 6 }],
      },
    ];
    panel.renderMatchInventorySection(container as unknown as HTMLElement, updated);
    const rerenderedToggle = container.querySelector('.superpower-inside-chat-discovery-toggle')!;
    expect(rerenderedToggle.getAttribute('aria-expanded')).toBe('true');
    expect(rerenderedToggle.getAttribute('aria-controls')).toBe(contentId);
    expect(findAllByClass(container, 'superpower-inside-chat-discovery-group')).toHaveLength(1);
    expect(
      container.querySelector('.superpower-inside-chat-discovery-summary')?.textContent,
    ).toContain('색인 내 일치 25회');
    expect(
      container.querySelector('.superpower-inside-chat-discovery-path-count')?.textContent,
    ).toContain('1 / 9');
    container.querySelector('.superpower-inside-chat-discovery-open')?.click();
    expect(openDiscoveredPath).toHaveBeenLastCalledWith('synthetic/更新.md');

    rerenderedToggle.click();
    expect(rerenderedToggle.getAttribute('aria-expanded')).toBe('false');
    expect(findAllByClass(container, 'superpower-inside-chat-discovery-group')).toHaveLength(0);
    expect(container.querySelector('.superpower-inside-chat-discovery-open')).toBeNull();
    panel.renderMatchInventorySection(container as unknown as HTMLElement, inventory);
    const closedToggle = container.querySelector('.superpower-inside-chat-discovery-toggle')!;
    expect(closedToggle.getAttribute('aria-expanded')).toBe('false');
    expect(closedToggle.getAttribute('aria-controls')).toBe(contentId);
    expect(findAllByClass(container, 'superpower-inside-chat-discovery-group')).toHaveLength(0);
    expect(container.querySelector('.superpower-inside-chat-discovery-open')).toBeNull();

    panel.renderMatchInventorySection(container as unknown as HTMLElement, undefined);
    expect(container.children).toHaveLength(0);
    setLanguage('en');
  });

  it('일치 0건은 집계로 표시하지만 집계 없는 과거 답변에 문서 부재를 만들지 않는다', () => {
    const panel = new SourcePanel({
      setIcon: vi.fn(),
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
    });
    const container = new TestHTMLElement();
    panel.renderMatchInventorySection(container as unknown as HTMLElement, []);
    expect(container.children).toHaveLength(0);
    panel.renderMatchInventorySection(container as unknown as HTMLElement, [
      {
        query: 'synthetic empty',
        totalDocuments: 0,
        totalChunks: 0,
        totalOccurrences: 0,
        documents: [],
      },
    ]);
    expect(container.querySelector('.superpower-inside-chat-discovery-group')).toBeNull();
    container.querySelector('.superpower-inside-chat-discovery-toggle')?.click();
    expect(
      container.querySelector('.superpower-inside-chat-discovery-summary')?.textContent,
    ).toContain('0');
    expect(container.querySelector('.superpower-inside-chat-discovery-open')).toBeNull();
  });
  it('같은 출처 경고라도 클릭한 답변의 식별자로 확인을 요청한다', () => {
    const repairSourceWarning = vi.fn();
    const panel = new SourcePanel({
      setIcon: vi.fn(),
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
      repairSourceWarning,
    });
    const warning: SourceValidationWarning = {
      id: 'warning',
      label: 'source-1',
      detail: '합성 미확인 출처',
      kind: 'unverified-source',
    };
    for (const id of ['earlier-answer', 'latest-answer']) {
      const container = new TestHTMLElement();
      panel.renderSourceWarningsSection(container as unknown as HTMLElement, [warning], id);
      container.querySelector('.superpower-inside-chat-source-repair')?.click();
      expect(repairSourceWarning).toHaveBeenLastCalledWith(warning, id);
    }
  });

  it('검색 범위를 첨부한 문서 수로 표시하지 않고 모델 기본값과 예약 공간을 구분한다', () => {
    setLanguage('ko');
    const scope = createContextAttachmentChipViews([
      {
        id: 'folder:docs',
        type: 'folder',
        name: 'docs',
        label: 'docs',
        status: 'attached',
        scopeOnly: true,
        fileCount: 19,
        sourceIds: [],
      },
    ]);
    expect(scope[0].label).toBe('docs 범위에서 검색');
    expect(scope[0].label).not.toContain('19');
    const snapshot = {
      maxChars: 6000,
      usedChars: 0,
      attachmentCount: 1,
      citationCount: 0,
      truncated: false,
      modelContext: planModelContextRust({})!,
    };
    expect(createContextBudgetView(snapshot).detailText).toContain('50,000토큰');
    expect(createContextBudgetView(snapshot).detailText).toContain('정보 없음, 기본값');
    expect(shouldRenderContextBudget(snapshot)).toBe(true);
    setLanguage('en');
  });
  it('한영 모델 한도와 출력 한도 숫자를 천 단위로 구분하고 계산 방식은 표시하지 않는다', () => {
    const snapshot = {
      maxChars: 6000,
      usedChars: 0,
      attachmentCount: 1,
      citationCount: 0,
      truncated: false,
      modelContext: planModelContextRust({ contextLength: 128_000 })!,
    };
    for (const language of ['ko', 'en'] as const) {
      setLanguage(language);
      const detail = createContextBudgetView(snapshot).detailText;
      expect(detail).toContain('128,000');
      expect(detail).toContain('4,096');
      expect(detail).not.toMatch(/UTF|bytes|바이트/iu);
      expect(detail).not.toMatch(/예약|reserved/iu);
    }
  });
  it('공급자 출력 한도와 기본값을 구분하고 네이티브 출력에는 임의 한도를 표시하지 않는다', () => {
    const snapshot = {
      maxChars: 6000,
      usedChars: 0,
      attachmentCount: 1,
      citationCount: 0,
      truncated: false,
      modelContext: planModelContextRust({ contextLength: 128_000, maxOutputTokens: 65_536 })!,
    };
    setLanguage('ko');
    expect(createContextBudgetView(snapshot).detailText).toContain(
      '출력 한도 65,536토큰 (공급자 정보)',
    );
    snapshot.modelContext = planModelContextRust({ maxInputTokens: 128_000 })!;
    expect(createContextBudgetView(snapshot).detailText).toContain('입력 한도 128,000토큰');
    expect(createContextBudgetView(snapshot).detailText).toContain(
      '출력 한도 4,096토큰 (정보 없음, 기본값)',
    );
    snapshot.modelContext = planModelContextRust({ contextLength: 128_000, nativeOutput: true })!;
    expect(createContextBudgetView(snapshot).detailText).toContain('출력은 모델 기본 동작');
    expect(createContextBudgetView(snapshot).detailText).not.toContain('4,096');
  });
  beforeEach(() => {
    setLanguage('en');
  });

  it('내부 출처 ID 대신 합성 파일 경로와 원문 범위를 표시한다', () => {
    setLanguage('ko');
    const view = createCitationMarkerView({
      id: 'folder-7',
      filePath: 'fixtures/parts.md',
      line: 12,
      endLine: 14,
      status: 'verified',
      preview: '합성 부품 설명',
    });
    expect(view.label).toBe('fixtures/parts.md · 12–14행');
    expect(view.ariaLabel).toBe('fixtures/parts.md · 12–14행 출처로 이동');
    expect(JSON.stringify(view)).not.toContain('folder-7');
  });

  it('출처 위치가 없거나 단일 행이면 내부 번호나 중복 범위를 표시하지 않는다', () => {
    const citation: SourceCitation = {
      id: 'rag-1',
      filePath: 'Notes/A.md',
      preview: '',
    };
    expect(createCitationMarkerView(citation).label).toBe('Notes/A.md');
    expect(createCitationMarkerView({ ...citation, line: 3, endLine: 3 }).label).toBe(
      'Notes/A.md · line 3',
    );
    expect(createCitationMarkerView({ ...citation, line: 3, endLine: 6 }).label).toBe(
      'Notes/A.md · line 3–6',
    );
  });

  it('실제 출처 패널의 첨부 표시 경로에서 포함·부분 포함·연결 실패 상태를 보존한다', () => {
    expect(
      createContextAttachmentChipViews([
        {
          id: 'file:Notes/A.md',
          type: 'file',
          name: 'Notes/A.md',
          label: 'Notes/A.md',
          status: 'attached',
          pinned: true,
          actualChars: 1180,
        },
        {
          id: 'rag:auto',
          type: 'rag',
          name: 'auto',
          label: 'Related notes',
          status: 'partial',
          sourceIds: ['rag-1'],
          detail: 'Some candidates left out',
        },
        {
          id: 'mcp:search',
          type: 'mcp-server',
          name: 'search',
          label: 'search',
          status: 'missing',
          excluded: true,
        },
      ]),
    ).toEqual([
      {
        id: 'file:Notes/A.md',
        className: 'superpower-inside-chat-context-chip file attached',
        label: 'Notes/A.md',
        icon: 'file-text',
        title: undefined,
      },
      {
        id: 'rag:auto',
        className: 'superpower-inside-chat-context-chip rag partial',
        label: 'Checked 1 related note',
        icon: 'search',
        title: 'Found related notes automatically.',
      },
      {
        id: 'mcp:search',
        className: 'superpower-inside-chat-context-chip mcp-server missing',
        label: 'Tool unavailable: search',
        icon: 'plug',
        title: undefined,
      },
    ]);
  });

  it('presents sources as checked evidence instead of retrieval internals', () => {
    const citations: SourceCitation[] = [
      {
        id: 'rag-1',
        filePath: 'Notes/A.md',
        heading: 'Overview',
        line: 3,
        score: 0.8123,
        status: 'verified',
        preview: 'Grounded note excerpt',
        selectionReason: 'keyword',
        previewTruncated: true,
      },
      {
        id: 'rag-2',
        filePath: 'Notes/Links.md',
        status: 'verified',
        selectionReason: 'strong-structural-evidence',
        preview: '현재 연결된 노트 원문',
      },
      {
        id: 'rag-3',
        filePath: 'Notes/Old.md',
        status: 'stale',
        detail: 'The note changed after this context was prepared.',
        preview: 'Older context preview',
      },
    ];

    const view = createCitationSectionView(citations);

    expect(view.labelText).toBe('2/3 sources checked');
    expect(view.collapsedByDefault).toBe(true);
    expect(view.cards[0]).toEqual(
      expect.objectContaining({
        statusText: 'Checked',
        headingText: ' # Overview',
        metaText: 'line 3 / keyword match / preview shortened',
      }),
    );
    expect(view.cards[1]).toEqual(
      expect.objectContaining({
        metaText: 'strong relationship match',
      }),
    );
    expect(view.cards[2]).toEqual(
      expect.objectContaining({
        statusText: 'Changed',
        detail: 'The note changed after this context was prepared.',
      }),
    );

    const renderedText = JSON.stringify(view);
    expect(renderedText).not.toContain('vector');
    expect(renderedText).not.toContain('relevance 0.812');
  });

  it('summarizes context attachments in user-facing work language', () => {
    const attachments: ContextAttachment[] = [
      {
        id: 'rag:auto',
        type: 'rag',
        name: 'auto',
        label: 'Auto RAG 3',
        status: 'attached',
        sourceIds: ['rag-1', 'rag-2', 'rag-3'],
        detail: 'Automatically searched nearby vault notes for this question.',
      },
      {
        id: 'folder:Research',
        type: 'folder',
        name: 'Research',
        label: 'Research',
        status: 'partial',
        fileCount: 1,
        folderLimitReason: 'budget',
        detail: 'Only part of the folder was attached to fit the context budget.',
      },
      {
        id: 'rag:skipped',
        type: 'rag',
        name: 'auto',
        label: 'Auto RAG',
        status: 'missing',
        autoSearchReason: 'server-only',
        detail: 'Auto RAG is disabled for this turn.',
      },
    ];

    expect(createContextAttachmentChipViews(attachments)).toEqual([
      {
        id: 'rag:auto',
        className: 'superpower-inside-chat-context-chip rag attached',
        label: 'Checked 3 related notes',
        icon: 'search',
        title: 'Found related notes automatically.',
      },
      {
        id: 'folder:Research',
        className: 'superpower-inside-chat-context-chip folder partial',
        label: 'Research: 1 note used',
        icon: 'folder',
        title: 'Only the part that fit was included.',
      },
      {
        id: 'rag:skipped',
        className: 'superpower-inside-chat-context-chip rag skipped',
        label: 'Vault search skipped',
        icon: 'search',
        title: 'Vault search was skipped for this question.',
      },
    ]);
  });

  it('구버전과 현재 자동 검색 스킵 문구를 첨부 필드 없이도 건너뜀으로 표시한다', () => {
    const skipped = (id: string, detail: string): ContextAttachment => ({
      id,
      type: 'rag',
      name: 'auto',
      label: 'Related notes',
      status: 'missing',
      detail,
    });
    const views = createContextAttachmentChipViews([
      skipped('legacy-en', 'Auto RAG is disabled for this turn.'),
      skipped('current-en', 'Auto search is disabled for this turn.'),
      skipped('current-ko', '자동 검색이 이 턴에서 비활성화되었습니다.'),
      skipped('server-only', t('contextAutoSearchReasonServerOnly')),
    ]);
    expect(views.map((view) => view.label)).toEqual(
      Array(4).fill(t('contextChipVaultSearchSkipped')),
    );
    expect(views.every((view) => view.className.includes('rag skipped'))).toBe(true);
    expect(views.every((view) => view.title === t('contextChipDetailSkipped'))).toBe(true);
  });

  it('이미 첨부된 검색 근거와 검색 오류를 빈 결과와 구분한다', () => {
    const views = createContextAttachmentChipViews([
      {
        id: 'covered',
        type: 'rag',
        name: 'auto',
        label: 'RAG',
        status: 'low-relevance',
        alreadyAttached: true,
        detail: 'Existing evidence covers these ranges.',
      },
      {
        id: 'failed',
        type: 'rag',
        name: 'auto',
        label: 'RAG',
        status: 'error',
        detail: 'Search timed out.',
      },
      {
        id: 'full',
        type: 'rag',
        name: 'auto',
        label: 'RAG',
        status: 'partial',
        sourceIds: [],
        detail: 'Context budget is full.',
      },
    ]);
    expect(views[0]).toEqual({
      id: 'covered',
      className: 'superpower-inside-chat-context-chip rag attached',
      label: 'Related evidence already attached',
      icon: 'search',
      title: 'Existing evidence covers these ranges.',
    });
    expect(views[1]?.label).toBe('Related note search failed');
    expect(views[2]?.label).toBe('Context attachment limit reached');
    expect(views[2]?.title).toBe('Context budget is full.');
  });

  it('keeps diagnostics available without turning the answer into an index dashboard', () => {
    expect(
      createContextBudgetView({
        maxChars: 4000,
        usedChars: 1200,
        attachmentCount: 4,
        citationCount: 2,
        truncated: true,
        includedAttachmentIds: ['file:a', 'rag:auto', 'server:local'],
        excludedAttachmentIds: ['rag:old'],
      }),
    ).toEqual({
      className: 'superpower-inside-chat-context-budget truncated',
      usageText: '3 context items prepared',
      detailText: '1 item left out',
      truncatedText: 'Some material was shortened.',
    });

    const boundary: DataBoundarySnapshot = {
      providerLabel: 'OpenAI',
      model: 'gpt-4.1',
      localOnly: ['Draft store', 'Source card UI state'],
      sentToProvider: ['System prompt', '3 context attachments', '2 source previews'],
      sentToMcp: ['search'],
      privacyNotes: ['1 excluded attachment is not sent to the provider.'],
    };

    expect(createDataBoundaryView(boundary)).toEqual({
      title: 'What this answer used',
      providerLabel: 'Sent to OpenAI / gpt-4.1',
      localLabel: 'Kept on this device',
      mcpLabel: 'Tools contacted',
      providerItems: ['Answer instructions', '3 notes and references', '2 source previews'],
      localItems: ['Draft and source state'],
      mcpItems: ['search'],
      privacyNotes: ['1 item was left out and was not sent.'],
    });
  });

  it('keeps source repair action explicit when an answer cites unchecked material', () => {
    const warnings: SourceValidationWarning[] = [
      {
        id: 'warn-1',
        label: 'Source rag-9',
        detail: 'This source ID is not in the checked evidence.',
        kind: 'unverified-source',
      },
    ];

    expect(createSourceWarningViews(warnings)).toEqual([
      {
        id: 'warn-1',
        className: 'superpower-inside-chat-source-warning unverified-source',
        label: 'Source rag-9',
        detail: 'This source ID is not in the checked evidence.',
        repairActionText: 'Check source',
      },
    ]);
  });

  it('정상적으로 모두 포함된 컨텍스트 예산은 숨기고 축약이나 제외가 있을 때만 표시한다', () => {
    expect(
      shouldRenderContextBudget({
        maxChars: 10_000,
        usedChars: 2_000,
        attachmentCount: 2,
        citationCount: 0,
        includedAttachmentIds: ['a', 'b'],
        excludedAttachmentIds: [],
        truncated: false,
      }),
    ).toBe(false);
    expect(
      shouldRenderContextBudget({
        maxChars: 10_000,
        usedChars: 9_500,
        attachmentCount: 2,
        citationCount: 0,
        includedAttachmentIds: ['a'],
        excludedAttachmentIds: ['b'],
        truncated: true,
      }),
    ).toBe(true);
  });
});

describe('SourcePanel disclosure DOM contract', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  it('preserves the citation disclosure state and controlled content across rerenders', () => {
    const setIcon = vi.fn((element: HTMLElement, icon: string) => {
      element.setAttribute('data-test-icon', icon);
    });
    const panel = new SourcePanel({
      setIcon,
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
    });
    const container = new TestHTMLElement() as unknown as HTMLElement;
    const firstCitation: SourceCitation = {
      id: 'rag-1',
      filePath: 'Notes/A.md',
      status: 'verified',
      preview: 'First source',
    };

    panel.renderCitationsSection(container, [firstCitation]);
    const quote = container.querySelector<HTMLButtonElement>(
      '.superpower-inside-chat-citation-preview-toggle',
    );
    expect(quote?.getAttribute('aria-expanded')).toBe('false');
    quote?.click();
    expect(quote?.getAttribute('aria-expanded')).toBe('true');
    panel.renderCitationsSection(container, [firstCitation]);
    expect(
      container
        .querySelector('.superpower-inside-chat-citation-preview-toggle')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');

    const firstToggle = container.querySelector<HTMLButtonElement>(
      '.superpower-inside-chat-citations-label',
    );
    const firstContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-citations-content',
    );
    const firstIcon = firstToggle?.querySelector('.superpower-inside-disclosure-icon');
    expect(firstToggle?.tagName).toBe('BUTTON');
    expect(firstToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(firstToggle?.getAttribute('aria-controls')).toBe(firstContent?.id);
    expect(firstContent?.className.split(/\s+/)).toContain('is-collapsed');
    expect(firstContent?.inert).toBe(true);
    expect(firstIcon?.getAttribute('data-test-icon')).toBe('chevron-right');

    firstToggle?.click();
    const controlsId = firstToggle?.getAttribute('aria-controls');
    panel.renderCitationsSection(container, [
      {
        ...firstCitation,
        id: 'rag-2',
        preview: 'Updated source',
      },
    ]);

    const rerenderedToggle = container.querySelector<HTMLButtonElement>(
      '.superpower-inside-chat-citations-label',
    );
    const rerenderedContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-citations-content',
    );
    expect(rerenderedToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(rerenderedToggle?.getAttribute('aria-controls')).toBe(controlsId);
    expect(rerenderedContent?.id).toBe(controlsId);
    expect(rerenderedContent?.className.split(/\s+/)).not.toContain('is-collapsed');
    expect(rerenderedContent?.inert).toBe(false);

    rerenderedToggle?.click();
    panel.renderCitationsSection(container, [firstCitation]);

    expect(
      container
        .querySelector('.superpower-inside-chat-citations-label')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    const collapsedContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-citations-content',
    );
    expect(collapsedContent?.className.split(/\s+/)).toContain('is-collapsed');
    expect(collapsedContent?.inert).toBe(true);
  });

  it('sources tab 안에서는 중복 disclosure 없이 출처 목록을 바로 표시한다', () => {
    const panel = new SourcePanel({
      setIcon: vi.fn(),
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
    });
    const container = new TestHTMLElement() as unknown as HTMLElement;

    panel.renderCitationsSection(
      container,
      [
        {
          id: 'rag-1',
          filePath: 'Notes/A.md',
          status: 'verified',
          preview: 'First source',
        },
      ],
      { mode: 'embedded' },
    );

    expect(container.querySelector('.superpower-inside-chat-citations-label') === null).toBe(true);
    const embeddedContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-citations-content',
    );
    expect(embeddedContent?.className.split(/\s+/)).not.toContain('is-collapsed');
    expect(embeddedContent?.inert).toBeUndefined();
    expect(container.querySelector('.superpower-inside-chat-citation-card') !== null).toBe(true);
  });

  it('renders the data boundary as an accessible state-preserving disclosure', () => {
    const setIcon = vi.fn((element: HTMLElement, icon: string) => {
      element.setAttribute('data-test-icon', icon);
    });
    const panel = new SourcePanel({
      setIcon,
      openCitation: vi.fn(),
      copyCitationLink: vi.fn(),
      insertCitation: vi.fn(),
    });
    const container = new TestHTMLElement() as unknown as HTMLElement;
    const snapshot: DataBoundarySnapshot = {
      providerLabel: 'OpenAI',
      model: 'gpt-4.1',
      localOnly: ['Draft store'],
      sentToProvider: ['System prompt'],
      sentToMcp: [],
      privacyNotes: [],
    };

    panel.renderDataBoundarySection(container, snapshot);

    const firstToggle = container.querySelector<HTMLButtonElement>(
      '.superpower-inside-chat-data-boundary-title',
    );
    const firstContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-data-boundary-content',
    );
    const firstIcon = firstToggle?.querySelector('.superpower-inside-disclosure-icon');
    expect(firstToggle?.tagName).toBe('BUTTON');
    expect(firstToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(firstToggle?.getAttribute('aria-controls')).toBe(firstContent?.id);
    expect(firstContent?.className.split(/\s+/)).toContain('is-collapsed');
    expect(firstContent?.inert).toBe(true);
    expect(firstIcon?.getAttribute('data-test-icon')).toBe('chevron-right');

    firstToggle?.click();
    const controlsId = firstToggle?.getAttribute('aria-controls');
    panel.renderDataBoundarySection(container, {
      ...snapshot,
      sentToProvider: ['System prompt', '1 source preview'],
    });

    const rerenderedToggle = container.querySelector<HTMLButtonElement>(
      '.superpower-inside-chat-data-boundary-title',
    );
    const rerenderedContent = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-data-boundary-content',
    );
    expect(rerenderedToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(rerenderedToggle?.getAttribute('aria-controls')).toBe(controlsId);
    expect(rerenderedContent?.id).toBe(controlsId);
    expect(rerenderedContent?.className.split(/\s+/)).not.toContain('is-collapsed');
    expect(rerenderedContent?.inert).toBe(false);

    rerenderedToggle?.click();
    panel.renderDataBoundarySection(container, snapshot);

    expect(
      container
        .querySelector('.superpower-inside-chat-data-boundary-title')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    const collapsedBoundary = container.querySelector<HTMLElement>(
      '.superpower-inside-chat-data-boundary-content',
    );
    expect(collapsedBoundary?.className.split(/\s+/)).toContain('is-collapsed');
    expect(collapsedBoundary?.inert).toBe(true);
  });
});
