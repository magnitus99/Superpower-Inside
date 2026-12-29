import { ItemView, Notice, TFile, type WorkspaceLeaf } from 'obsidian';
import { formatNumber, t } from '../i18n';
import { renderSearchIndexingProgress } from '../core/indexing-progress-view';
import { describeSearchStatus, type SearchStatusSnapshot } from '../core/search-status';
import type { PluginLike } from '../settings';
import {
  createButton,
  createDisclosure,
  createIconButton,
  createStatusBand,
  type DisclosureElements,
  type StatusBandElements,
  type StatusTone,
} from '../utils/ui-primitives';
import { formatUserFacingError } from '../utils/user-facing-error';
import {
  groupEvidenceByPath,
  type SearchEvidence,
  type SearchFilters,
  type SearchPort,
  type SearchResponse,
} from './engine-port';
import {
  countSearchResults,
  formatLineRange,
  modifiedAfterFromPreset,
  parseFilterList,
  splitHighlightedText,
} from './view-state';

export const SEARCH_VIEW_TYPE = 'superpower-inside-search';

const HIDDEN_CLASS = 'superpower-inside-hidden';
const ACTIVE_CLASS = 'is-active';
const PASSAGE_CLASS = 'superpower-inside-search-passage';

let nextSearchViewId = 0;

interface SearchStatusPresentation {
  tone: StatusTone;
  headline: string;
  meta?: string;
}

const coverageStatusKeys = {
  supported: 'searchDiagnosticCoverageSupported',
  incomplete: 'searchDiagnosticCoverageIncomplete',
  'budget-exhausted': 'searchDiagnosticCoverageBudgetExhausted',
} as const satisfies Record<SearchResponse['coverage']['status'], Parameters<typeof t>[0]>;

export interface SearchViewHost {
  app: PluginLike['app'];
  logger: Pick<PluginLike['logger'], 'warn' | 'error'>;
  refreshBus: PluginLike['refreshBus'];
  getSearchStatusSnapshot(): SearchStatusSnapshot;
  getSearchPort(): SearchPort | null;
}

export interface SearchResultHandlers {
  openEvidence(evidence: SearchEvidence): void;
}

interface PendingSearch {
  query: string;
  filters?: SearchFilters;
  /** 준비가 끝나면 한 번 자동으로 이어갈 수 있는지 여부입니다. */
  autoResume: boolean;
}

/** 준비 중 전환과 색인 세대 변화를 구분하기 위한 안정적인 상태 서명입니다. */
export function searchStatusSignature(snapshot: SearchStatusSnapshot): string {
  return [
    snapshot.readiness,
    snapshot.indexing?.activity ?? 'idle',
    snapshot.searchStatus?.indexedDocuments ?? -1,
    snapshot.searchStatus?.failedDocuments ?? -1,
    snapshot.searchStatus?.unreadableDocuments ?? -1,
    snapshot.searchStatus?.totalCandidates ?? -1,
  ].join('|');
}

/** 엔진이 준 순서 그대로 결과 목록을 만든다. 점수 재계산·재정렬은 하지 않는다. */
export function createSearchResultList(
  container: HTMLElement,
  response: SearchResponse,
  handlers: SearchResultHandlers,
): HTMLElement[] {
  container.empty();
  const items: HTMLElement[] = [];
  for (const group of groupEvidenceByPath(response.evidence)) {
    const groupEl = container.createDiv({ cls: 'superpower-inside-search-group' });
    const header = groupEl.createDiv({ cls: 'superpower-inside-search-group-header' });
    const first = group.evidence[0];
    const pathButton = createButton(header, {
      label: group.path,
      variant: 'ghost',
      className: 'superpower-inside-search-path',
      ariaLabel: t('searchOpenDocumentLabel', { path: group.path }),
    });
    pathButton.addEventListener('click', () => {
      if (first) handlers.openEvidence(first);
    });
    header.createSpan({
      cls: 'superpower-inside-search-group-count',
      text: t('searchResultGroupCount', { count: formatNumber(group.evidence.length) }),
    });

    for (const evidence of group.evidence) {
      const item = groupEl.createDiv({
        cls: PASSAGE_CLASS,
        attr: { role: 'listitem', tabindex: '0' },
      });
      const quote = item.createEl('p', { cls: 'superpower-inside-search-quote' });
      const doc = quote.ownerDocument;
      for (const segment of splitHighlightedText(evidence.quote, evidence.highlights ?? [])) {
        if (segment.highlighted) quote.createEl('mark', { text: segment.text });
        else quote.appendChild(doc.createTextNode(segment.text));
      }

      const meta = item.createDiv({ cls: 'superpower-inside-search-meta' });
      meta.createSpan({
        cls: 'superpower-inside-search-location',
        text: t('searchResultLineLabel', {
          range: formatLineRange(evidence.startLine, evidence.endLine),
        }),
      });

      item.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        handlers.openEvidence(evidence);
      });
      items.push(item);
    }
  }
  return items;
}

export class SearchView extends ItemView {
  private readonly host: SearchViewHost;
  private readonly panelId = ++nextSearchViewId;
  private queryInput: HTMLInputElement | null = null;
  private runButton: HTMLButtonElement | null = null;
  private cancelButton: HTMLButtonElement | null = null;
  private filterToggleButton: HTMLButtonElement | null = null;
  private filtersEl: HTMLElement | null = null;
  private folderInput: HTMLInputElement | null = null;
  private extensionInput: HTMLInputElement | null = null;
  private tagInput: HTMLInputElement | null = null;
  private modifiedSelect: HTMLSelectElement | null = null;
  private indexEl: HTMLElement | null = null;
  private statusBand: StatusBandElements | null = null;
  private diagnostics: DisclosureElements | null = null;
  private diagnosticsEl: HTMLElement | null = null;
  private resultsEl: HTMLElement | null = null;
  private resultItems: HTMLElement[] = [];
  private activeResultIndex = 0;
  private runController: AbortController | null = null;
  private pendingSearch: PendingSearch | null = null;
  private statusSignature = '';
  private indexEpoch = 0;
  private unsubscribeRefresh: (() => void) | null = null;
  private runAllowed = true;
  private running = false;
  private statusOverride: SearchStatusPresentation | null = null;
  private readinessStatus: SearchStatusPresentation | null = null;
  private hasIndexingProgress = false;

  constructor(leaf: WorkspaceLeaf, host: SearchViewHost) {
    super(leaf);
    this.host = host;
  }

  getViewType(): string {
    return SEARCH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('searchViewTitle');
  }

  async onOpen(): Promise<void> {
    await Promise.resolve();
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass('superpower-inside-search-container');

    this.buildSearchBar(root);
    this.buildFilterPanel(root);
    this.buildStatus(root);
    this.indexEl = root.createDiv({ cls: 'superpower-inside-search-index' });
    this.indexEl.addClass(HIDDEN_CLASS);
    this.buildDiagnostics(root);
    this.resultsEl = root.createDiv({
      cls: 'superpower-inside-search-results',
      attr: {
        role: 'list',
        'aria-label': t('searchResultsListLabel'),
        'aria-description': t('searchResultOpenHint'),
      },
    });

    root.addEventListener('keydown', (event) => this.handleKeydown(event));
    this.unsubscribeRefresh = this.host.refreshBus.on('rag', () => this.handleSearchRefresh());
    this.renderIndexState();
    this.renderIdle();
  }

  async onClose(): Promise<void> {
    await Promise.resolve();
    this.pendingSearch = null;
    this.cancelRun();
    this.unsubscribeRefresh?.();
    this.unsubscribeRefresh = null;
  }

  private buildSearchBar(root: HTMLElement): void {
    const bar = root.createDiv({ cls: 'superpower-inside-search-bar' });
    const form = bar.createEl('form', {
      cls: 'superpower-inside-search-form',
      attr: { role: 'search' },
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.runSearch();
    });
    this.queryInput = form.createEl('input', {
      cls: 'superpower-inside-search-input',
      attr: {
        type: 'search',
        'aria-label': t('searchQueryLabel'),
        placeholder: t('searchQueryPlaceholder'),
        spellcheck: 'false',
      },
    });
    this.runButton = createButton(form, {
      label: t('searchRun'),
      variant: 'primary',
      type: 'submit',
      className: 'superpower-inside-search-run',
    });
    this.cancelButton = createIconButton(form, {
      icon: 'x',
      ariaLabel: t('searchCancel'),
      title: t('searchCancel'),
      variant: 'ghost',
      className: 'superpower-inside-search-cancel',
    });
    this.cancelButton.addEventListener('click', () => this.cancelRun());
    const filterPanelId = `superpower-inside-search-filters-${this.panelId}`;
    this.filterToggleButton = createButton(bar, {
      label: t('searchFiltersToggle'),
      icon: 'filter',
      variant: 'secondary',
      className: 'superpower-inside-search-filter-toggle',
    });
    this.filterToggleButton.setAttribute('aria-expanded', 'false');
    this.filterToggleButton.setAttribute('aria-controls', filterPanelId);
    this.filterToggleButton.addEventListener('click', () => this.toggleFilters());
    this.setRunning(false);
  }

  private buildFilterPanel(root: HTMLElement): void {
    this.filtersEl = root.createDiv({
      cls: 'superpower-inside-search-filters',
      attr: { id: `superpower-inside-search-filters-${this.panelId}` },
    });
    this.filtersEl.addClass(HIDDEN_CLASS);
    this.filtersEl.inert = true;
    const filters = this.filtersEl;
    this.folderInput = this.buildFilterField(
      filters,
      t('searchFilterFolder'),
      t('searchFilterFolderPlaceholder'),
    );
    this.extensionInput = this.buildFilterField(
      filters,
      t('searchFilterExtension'),
      t('searchFilterExtensionPlaceholder'),
    );
    this.tagInput = this.buildFilterField(
      filters,
      t('searchFilterTag'),
      t('searchFilterTagPlaceholder'),
    );

    const field = filters.createEl('label', {
      cls: 'superpower-inside-search-filter-field',
    });
    field.createSpan({
      cls: 'superpower-inside-row-label superpower-inside-search-filter-label',
      text: t('searchFilterModified'),
    });
    this.modifiedSelect = field.createEl('select', {
      cls: 'dropdown superpower-inside-search-filter-input',
    });
    const presets: Array<[string, string]> = [
      ['any', t('searchFilterModifiedAny')],
      ['week', t('searchFilterModifiedWeek')],
      ['month', t('searchFilterModifiedMonth')],
      ['year', t('searchFilterModifiedYear')],
    ];
    for (const [value, label] of presets) {
      this.modifiedSelect.createEl('option', { value, text: label });
    }

    const actions = filters.createDiv({ cls: 'superpower-inside-search-filter-actions' });
    const reset = createButton(actions, {
      label: t('searchFilterReset'),
      variant: 'ghost',
      className: 'superpower-inside-search-filter-reset',
    });
    reset.addEventListener('click', () => this.resetFilters());
  }

  private buildFilterField(
    parent: HTMLElement,
    label: string,
    placeholder: string,
  ): HTMLInputElement {
    const field = parent.createEl('label', {
      cls: 'superpower-inside-search-filter-field',
    });
    field.createSpan({
      cls: 'superpower-inside-row-label superpower-inside-search-filter-label',
      text: label,
    });
    return field.createEl('input', {
      cls: 'superpower-inside-search-filter-input',
      attr: { type: 'text', placeholder, spellcheck: 'false' },
    });
  }

  private buildStatus(root: HTMLElement): void {
    const band = createStatusBand(root, {
      tone: 'neutral',
      headline: t('searchStatusIdle'),
      live: true,
    });
    band.root.addClass('superpower-inside-search-status', 'is-compact');
    band.headlineEl.setAttribute('role', 'status');
    band.headlineEl.setAttribute('aria-atomic', 'true');
    this.statusBand = band;
  }

  private buildDiagnostics(root: HTMLElement): void {
    this.diagnostics = createDisclosure(root, {
      id: `superpower-inside-search-diagnostics-${this.panelId}`,
      title: t('searchDiagnosticsTitle'),
      defaultOpen: false,
      rootClassName: 'superpower-inside-search-diagnostics',
      buttonClassName: 'superpower-inside-search-diagnostics-toggle',
    });
    this.diagnosticsEl = this.diagnostics.root;
    this.diagnosticsEl.addClass(HIDDEN_CLASS);
  }

  private toggleFilters(): void {
    const filters = this.filtersEl;
    const button = this.filterToggleButton;
    if (!filters || !button) return;
    const expanded = filters.hasClass(HIDDEN_CLASS);
    filters.toggleClass(HIDDEN_CLASS, !expanded);
    filters.inert = !expanded;
    button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    button.toggleClass(ACTIVE_CLASS, expanded);
  }

  private resetFilters(): void {
    if (this.folderInput) this.folderInput.value = '';
    if (this.extensionInput) this.extensionInput.value = '';
    if (this.tagInput) this.tagInput.value = '';
    if (this.modifiedSelect) this.modifiedSelect.value = 'any';
  }

  private readFilters(): SearchFilters | undefined {
    const filters: SearchFilters = {};
    const pathPrefixes = parseFilterList(this.folderInput?.value ?? '');
    if (pathPrefixes.length > 0) filters.pathPrefixes = pathPrefixes;
    const extensions = parseFilterList(this.extensionInput?.value ?? '').map((value) =>
      value.replace(/^\./u, '').toLowerCase(),
    );
    if (extensions.length > 0) filters.extensions = extensions;
    const tags = parseFilterList(this.tagInput?.value ?? '').map((value) =>
      value.replace(/^#/u, ''),
    );
    if (tags.length > 0) filters.tags = tags;
    const modifiedAfter = modifiedAfterFromPreset(
      this.modifiedSelect?.value ?? 'any',
      Date.now(),
    );
    if (modifiedAfter !== undefined) filters.modifiedAfter = modifiedAfter;
    return Object.keys(filters).length > 0 ? filters : undefined;
  }

  private applyStatus(presentation: SearchStatusPresentation): void {
    const band = this.statusBand;
    if (!band) return;
    band.root.removeClass(HIDDEN_CLASS);
    band.setTone(presentation.tone);
    band.setHeadline(presentation.headline);
    band.setMeta(presentation.meta ?? null);
    band.setDetail(null);
  }

  private applyDefaultStatus(): void {
    const band = this.statusBand;
    if (!band) return;
    if (this.hasIndexingProgress) {
      // 진행 중에는 공용 compact 진행 표시 하나만 상태 행으로 보여 줍니다.
      band.setTone('neutral');
      band.setHeadline(t('searchStatusIdle'));
      band.setMeta(null);
      band.setDetail(null);
      band.root.addClass(HIDDEN_CLASS);
      return;
    }
    this.applyStatus(
      this.readinessStatus ?? { tone: 'neutral', headline: t('searchStatusIdle') },
    );
  }

  private setStatus(tone: StatusTone, headline: string, meta?: string): void {
    this.statusOverride = { tone, headline, meta };
    this.applyStatus(this.statusOverride);
  }

  private renderIndexState(): void {
    const el = this.indexEl;
    if (!el) return;
    const snapshot = this.host.getSearchStatusSnapshot();
    this.noteStatusSnapshot(snapshot);
    const status = snapshot.searchStatus;
    const hasDocuments = (status?.indexedDocuments ?? 0) > 0;
    const indexing = snapshot.indexing;
    if (indexing) {
      el.removeClass(HIDDEN_CLASS);
      renderSearchIndexingProgress(el, indexing);
      el.querySelector<HTMLElement>('.superpower-inside-indexing-progress')?.removeClass(
        HIDDEN_CLASS,
      );
      // 안내 표시가 실제 readiness나 기존 검색 가능 범위를 바꾸지는 않습니다.
      this.hasIndexingProgress = true;
      this.readinessStatus = null;
      this.setRunEnabled(snapshot.readiness === 'preparing' || hasDocuments);
      if (this.statusOverride === null) this.applyDefaultStatus();
      return;
    }
    this.hasIndexingProgress = false;
    el.querySelector<HTMLElement>('.superpower-inside-indexing-progress')?.addClass(HIDDEN_CLASS);
    el.addClass(HIDDEN_CLASS);
    if (snapshot.readiness !== 'ready') {
      // 준비 중에는 부분 색인을 결과 근거로 쓰지 않습니다. 확인된 제한(degraded)만
      // 이미 색인된 문서 범위에서 검색을 허용하고, preparing은 대기 등록을 받습니다.
      const description = describeSearchStatus(snapshot);
      this.readinessStatus = {
        tone: snapshot.readiness === 'degraded' ? 'warning' : 'neutral',
        headline: description.label,
        meta: description.detail || undefined,
      };
      this.setRunEnabled(
        snapshot.readiness === 'preparing' ||
          (snapshot.readiness === 'degraded' && hasDocuments),
      );
      if (this.statusOverride === null) this.applyDefaultStatus();
      return;
    }
    if (!status) {
      this.readinessStatus = { tone: 'warning', headline: t('searchIndexMissing') };
      this.setRunEnabled(false);
      if (this.statusOverride === null) this.applyDefaultStatus();
      return;
    }
    if (!hasDocuments) {
      this.readinessStatus = { tone: 'warning', headline: t('searchIndexEmpty') };
      this.setRunEnabled(false);
      if (this.statusOverride === null) this.applyDefaultStatus();
      return;
    }
    this.readinessStatus = null;
    this.setRunEnabled(true);
    if (this.statusOverride === null) this.applyDefaultStatus();
  }

  private renderIdle(): void {
    this.clearResults();
    this.statusOverride = null;
    this.applyDefaultStatus();
  }

  private renderSearching(): void {
    this.clearResults();
    this.setStatus('neutral', t('searchStatusSearching'));
  }

  private renderUnavailable(): void {
    this.clearResults();
    this.setStatus('danger', t('searchStatusUnavailable'));
  }

  private renderFailed(error: unknown): void {
    this.clearResults();
    this.setStatus('danger', t('searchStatusFailed', { message: formatUserFacingError(error) }));
  }

  private buildResponseNotices(
    response: SearchResponse,
    counts: { passages: number; documents: number },
  ): string | undefined {
    const parts: string[] = [];
    const readinessNotice = this.currentReadinessNotice();
    if (readinessNotice) parts.push(readinessNotice);
    if (response.staleDocuments > 0 && counts.passages > 0) {
      parts.push(t('searchStatusStale', { count: formatNumber(response.staleDocuments) }));
    }
    if (counts.passages === 0 && response.diagnostics.zeroHitReason !== null) {
      parts.push(t('searchStatusEmptyReason', { reason: response.diagnostics.zeroHitReason }));
    }
    if (response.diagnostics.unmatchedTerms.length > 0) {
      parts.push(
        t('searchStatusUnmatched', { terms: response.diagnostics.unmatchedTerms.join(', ') }),
      );
    }
    if (response.coverage.documentScope === 'candidates' || response.diagnostics.truncated) {
      parts.push(
        t('searchStatusTruncated', {
          total: formatNumber(response.coverage.reviewedDocuments),
          candidate: formatNumber(response.diagnostics.candidateDocuments),
          selected: formatNumber(response.diagnostics.selectedDocuments),
        }),
      );
    }
    const alternatives = response.alternativeInterpretations ?? [];
    if (response.confidence !== 'high' && alternatives.length > 0) {
      parts.push(t('searchStatusOtherInterpretations', { paths: alternatives.join(', ') }));
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }

  private currentReadinessNotice(): string | undefined {
    const snapshot = this.host.getSearchStatusSnapshot();
    if (snapshot.indexing || snapshot.readiness !== 'degraded') return undefined;
    const description = describeSearchStatus(snapshot);
    return description.detail
      ? `${description.label} · ${description.detail}`
      : description.label;
  }

  private renderResponse(response: SearchResponse): void {
    const counts = countSearchResults(response);
    const notices = this.buildResponseNotices(response, counts);
    const warning = response.staleDocuments > 0 || this.currentReadinessNotice() !== undefined;
    if (counts.passages === 0) {
      this.clearResults();
      this.setStatus(
        'warning',
        response.staleDocuments > 0
          ? t('searchStatusStaleNoResults', { count: formatNumber(response.staleDocuments) })
          : t('searchStatusEmpty'),
        notices,
      );
      this.renderDiagnostics(response);
      return;
    }
    this.clearResults();
    this.setStatus(
      warning ? 'warning' : 'neutral',
      t('searchStatusResults', {
        count: formatNumber(counts.passages),
        documents: formatNumber(counts.documents),
      }),
      notices,
    );
    this.renderDiagnostics(response);
    if (!this.resultsEl) return;
    this.resultItems = createSearchResultList(this.resultsEl, response, {
      openEvidence: (evidence) => this.openEvidence(evidence),
    });
    this.resultItems.forEach((item, index) => {
      item.addEventListener('focus', () => {
        this.activeResultIndex = index;
        this.markActiveResult();
      });
    });
    this.activeResultIndex = 0;
    this.markActiveResult();
  }

  /** 상세 진단은 접힘 disclosure에 모으고, 요약 문구는 상태 밴드 meta에 둡니다. */
  private renderDiagnostics(response: SearchResponse): void {
    const disclosure = this.diagnostics;
    if (!disclosure?.panel) return;
    const panel = disclosure.panel;
    panel.empty();
    const list = panel.createEl('dl', { cls: 'superpower-inside-search-diagnostic-list' });
    const addRow = (label: string, value: string): void => {
      const row = list.createDiv({ cls: 'superpower-inside-search-diagnostic-row' });
      row.createEl('dt', { cls: 'superpower-inside-search-diagnostic-label', text: label });
      row.createEl('dd', { cls: 'superpower-inside-search-diagnostic-value', text: value });
    };
    const tokens = response.queryTokens
      .map((token) => token.text)
      .filter((text) => text.length > 0);
    addRow(
      t('searchDiagnosticTokens'),
      tokens.length > 0 ? tokens.join(', ') : t('searchDiagnosticNone'),
    );
    const dropped = response.diagnostics.droppedDocuments;
    addRow(
      t('searchDiagnosticDropped'),
      t('searchDiagnosticDroppedValue', {
        budget: formatNumber(dropped.budget),
        belowThreshold: formatNumber(dropped.belowThreshold),
        filtered: formatNumber(dropped.filtered),
      }),
    );
    addRow(
      t('searchDiagnosticCandidates'),
      t('searchDiagnosticCandidatesValue', {
        candidate: formatNumber(response.diagnostics.candidateDocuments),
        selected: formatNumber(response.diagnostics.selectedDocuments),
      }),
    );
    const scope =
      response.coverage.documentScope === 'candidates'
        ? t('searchDiagnosticScopeCandidates')
        : t('searchDiagnosticScopeAll');
    addRow(
      t('searchDiagnosticCoverage'),
      t('searchDiagnosticCoverageValue', {
        status: t(coverageStatusKeys[response.coverage.status]),
        scope,
        reviewed: formatNumber(response.coverage.reviewedDocuments),
        unreviewed: formatNumber(response.coverage.unreviewedDocuments),
        notIndexed: formatNumber(response.coverage.notIndexedDocuments),
      }),
    );
    if (response.evidence.length > 0) {
      const evidenceSection = panel.createDiv({
        cls: 'superpower-inside-search-diagnostic-evidence',
      });
      evidenceSection.createDiv({
        cls: 'superpower-inside-search-diagnostic-heading',
        text: t('searchDiagnosticEvidence'),
      });
      for (const evidence of response.evidence) {
        const row = evidenceSection.createDiv({
          cls: 'superpower-inside-search-diagnostic-evidence-row',
        });
        row.createSpan({
          cls: 'superpower-inside-search-diagnostic-path',
          text: evidence.path,
        });
        const meta: string[] = [
          t('searchDiagnosticRank', { rank: formatNumber(evidence.rank) }),
          t('searchDiagnosticScore', { score: formatNumber(evidence.score) }),
        ];
        const signals = [evidence.signal, ...evidence.exactSignals].filter(
          (value) => value.length > 0,
        );
        if (signals.length > 0) {
          meta.push(t('searchResultSignals', { signals: signals.join(', ') }));
        }
        if (evidence.duplicateOf !== null) meta.push(t('searchResultDuplicate'));
        row.createSpan({
          cls: 'superpower-inside-search-diagnostic-meta',
          text: meta.join(' · '),
        });
      }
    }
    panel.createDiv({
      cls: 'superpower-inside-search-diagnostic-note',
      text: t('searchScoreNotice'),
    });
    this.diagnosticsEl?.removeClass(HIDDEN_CLASS);
  }

  private clearResults(): void {
    const doc = this.resultsEl?.ownerDocument ?? this.diagnosticsEl?.ownerDocument;
    const active = doc?.activeElement ?? null;
    const focusInResults = Boolean(active && this.resultsEl?.contains(active));
    const focusInDiagnostics = Boolean(active && this.diagnosticsEl?.contains(active));
    this.resultsEl?.empty();
    this.diagnostics?.panel.empty();
    this.diagnosticsEl?.addClass(HIDDEN_CLASS);
    this.resultItems = [];
    this.activeResultIndex = 0;
    if (focusInResults || focusInDiagnostics) this.queryInput?.focus();
  }

  private updateRunDisabled(): void {
    if (!this.runButton) return;
    this.runButton.disabled = !this.runAllowed || this.running;
  }

  private setRunEnabled(enabled: boolean): void {
    this.runAllowed = enabled;
    this.updateRunDisabled();
  }

  private setRunning(running: boolean): void {
    this.running = running;
    this.cancelButton?.toggleClass(HIDDEN_CLASS, !running);
    this.runButton?.toggleClass(ACTIVE_CLASS, running);
    this.updateRunDisabled();
  }

  private markActiveResult(): void {
    this.resultItems.forEach((item, index) => {
      item.toggleClass(ACTIVE_CLASS, index === this.activeResultIndex);
    });
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && (this.runController || this.pendingSearch)) {
      event.preventDefault();
      this.cancelRun();
      this.renderIdle();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') &&
      target !== this.queryInput
    ) {
      return;
    }
    if (this.resultItems.length === 0) return;
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const next = Math.min(Math.max(this.activeResultIndex + delta, 0), this.resultItems.length - 1);
    this.activeResultIndex = next;
    this.markActiveResult();
    this.resultItems[next]?.focus();
  }

  /** readiness·색인 수가 바뀌면 세대를 올려 진행 중 결과의 유효성을 판정합니다. */
  private noteStatusSnapshot(snapshot: SearchStatusSnapshot): void {
    const signature = searchStatusSignature(snapshot);
    if (this.statusSignature !== '' && this.statusSignature !== signature) {
      this.indexEpoch += 1;
    }
    this.statusSignature = signature;
  }

  /** 준비가 끝나면 보존한 검색을 한 번만 이어갑니다. */
  private handleSearchRefresh(): void {
    this.renderIndexState();
    this.resumePendingSearch();
  }

  /** 공통 재개 경로: ready에서 한 번 실행하고, degraded·실패에서는 대기를 버립니다. */
  private resumePendingSearch(): void {
    const pending = this.pendingSearch;
    if (!pending) return;
    const readiness = this.host.getSearchStatusSnapshot().readiness;
    if (readiness === 'degraded') {
      this.pendingSearch = null;
      this.setStatus('danger', t('searchStatusUnavailable'));
      return;
    }
    if (!pending.autoResume) return;
    if (readiness !== 'ready') return;
    this.pendingSearch = null;
    if (this.queryInput) this.queryInput.value = pending.query;
    void this.executeSearch(pending.query, pending.filters, { allowAutoResume: false });
  }

  private cancelRun(): void {
    this.pendingSearch = null;
    const controller = this.runController;
    if (!controller) return;
    this.runController = null;
    controller.abort();
    this.setRunning(false);
    this.renderIdle();
  }

  private async runSearch(): Promise<void> {
    const query = this.queryInput?.value.trim() ?? '';
    if (query.length === 0) {
      this.pendingSearch = null;
      this.renderIdle();
      return;
    }
    const filters = this.readFilters();
    // 준비 중 제출은 이전 실행을 먼저 취소해 늦은 응답이 새 대기를 덮지 않게 합니다.
    if (this.host.getSearchStatusSnapshot().readiness === 'preparing') {
      this.cancelRun();
      this.pendingSearch = { query, filters, autoResume: true };
      this.renderIndexState();
      this.setStatus('neutral', t('searchStatusWaitingForIndex'));
      return;
    }
    this.pendingSearch = null;
    await this.executeSearch(query, filters, { allowAutoResume: true });
  }

  private async executeSearch(
    query: string,
    filters: SearchFilters | undefined,
    options: { allowAutoResume: boolean },
  ): Promise<void> {
    const port = this.host.getSearchPort();
    if (!port) {
      this.pendingSearch = null;
      this.renderUnavailable();
      return;
    }
    this.cancelRun();
    const controller = new AbortController();
    this.runController = controller;
    const startEpoch = this.indexEpoch;
    this.renderSearching();
    this.setRunning(true);
    try {
      const response = await port({ query, filters, signal: controller.signal });
      if (controller.signal.aborted || this.runController !== controller) return;
      this.runController = null;
      this.setRunning(false);
      const current = this.host.getSearchStatusSnapshot();
      this.noteStatusSnapshot(current);
      if (current.readiness === 'degraded') {
        this.pendingSearch = null;
        // 확인된 제한은 이미 색인된 문서 범위의 결과를 계속 보여 줍니다.
        // 응답 자체가 없을 때만 사용 불가로 닫습니다.
        if (!response) {
          this.renderUnavailable();
          return;
        }
        this.renderResponse(response);
        return;
      }
      // 준비가 다시 시작됐거나 색인 세대가 달라진 결과는 게시하지 않고 대기로 돌립니다.
      if (current.readiness === 'preparing' || this.indexEpoch !== startEpoch) {
        this.pendingSearch = { query, filters, autoResume: options.allowAutoResume };
        this.renderIndexState();
        if (current.readiness === 'ready' && options.allowAutoResume) {
          // ready 이벤트가 이미 지나갔어도 남은 한 번의 재개를 즉시 시작합니다.
          this.resumePendingSearch();
          return;
        }
        this.setStatus(
          'neutral',
          t(options.allowAutoResume ? 'searchStatusWaitingForIndex' : 'searchStatusIndexChanged'),
        );
        return;
      }
      if (!response) {
        this.renderUnavailable();
        return;
      }
      this.renderResponse(response);
    } catch (error) {
      if (controller.signal.aborted || this.runController !== controller) return;
      this.runController = null;
      this.setRunning(false);
      this.pendingSearch = null;
      this.host.logger.error('Vault search failed.', { source: 'search.view', error });
      this.renderFailed(error);
    }
  }

  private openEvidence(evidence: SearchEvidence): void {
    const file = this.host.app.vault.getAbstractFileByPath(evidence.path);
    if (!(file instanceof TFile)) {
      new Notice(t('searchFileMissing', { path: evidence.path }));
      return;
    }
    const line = Math.max(0, evidence.startLine - 1);
    void this.host.app.workspace.getLeaf(false).openFile(file, { eState: { line } });
  }
}
