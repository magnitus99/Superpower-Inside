import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import type { SearchIndexingProgressSummary } from './indexing-progress';
import {
  formatSearchFailureSummary,
  getSearchIndexingProgressDisplay,
  renderSearchIndexingProgress,
} from './indexing-progress-view';

const summary: SearchIndexingProgressSummary = {
  activity: 'indexing',
  completedFiles: 1200,
  totalFiles: 4000,
  totalFilesKnown: true,
  failedFiles: 12,
  unreadableFiles: 0,
  searchAvailable: false,
  error: null,
  failureStage: null,
};
const display = (patch: Partial<SearchIndexingProgressSummary> = {}) =>
  getSearchIndexingProgressDisplay({ ...summary, ...patch });
const value = (key: string, patch: Partial<SearchIndexingProgressSummary> = {}) =>
  display(patch).rows.find((row) => row.key === key)?.value;
afterEach(() => setLanguage('ko'));

describe('공유 색인 표시 — DOM 없이 상태와 관측값을 포맷한다', () => {
  it.each(['ko', 'en'] as const)('언어 %s에서 첫 색인과 문서 수를 함께 알린다', (lang) => {
    setLanguage(lang);
    expect(display()).toMatchObject({
      headline: t('searchSharedFirstIndex'),
      detail: t('searchSharedUnavailableDetail'),
      tone: 'neutral',
    });
    expect(value('documents')).toBe('1,200 / 4,000');
    expect(value('failed')).toBe('12');
    expect(value('remaining')).toBe('2,788');
    expect(value('failureReason')).toBeUndefined();
  });

  it('preparing과 기존 색인 사용 가능 상태를 구분한다', () => {
    const preparing = display({
      activity: 'preparing',
      completedFiles: 0,
      totalFiles: 0,
      totalFilesKnown: false,
      failedFiles: 0,
    });
    expect(preparing.headline).toBe(t('searchSharedPreparing'));
    expect(preparing.detail).toBe(t('searchSharedUnavailableDetail'));
    expect(preparing.rows.find((row) => row.key === 'documents')?.value).toBe(
      t('searchSharedUnknown'),
    );
    expect(preparing.rows.find((row) => row.key === 'remaining')?.value).toBe(
      t('searchSharedUnknown'),
    );
    expect(preparing.rows.find((row) => row.key === 'documents')?.value).not.toBe('0 / 0');

    const existing = display({ searchAvailable: true, completedFiles: 3600, failedFiles: 0 });
    expect(existing.headline).toBe(t('searchSharedIndexingExisting'));
    expect(existing.detail).toBe(t('searchSharedServingDetail'));
    expect(existing.headline).not.toBe(t('searchOverviewReady'));
  });

  it.each(['ko', 'en'] as const)(
    '실패 상태는 사유·단계를 기본 행으로 표시하고 누락을 구분한다 (%s)',
    (lang) => {
      setLanguage(lang);
      const failed = display({
        activity: 'failed',
        error: 'SyntheticError: index build interrupted',
        failureStage: 'indexing',
      });
      expect(failed.headline).toBe(t('searchSharedFailed'));
      expect(failed.detail).toBe(t('searchSharedFailedDetail'));
      expect(failed.tone).toBe('danger');
      expect(failed.rows.find((row) => row.key === 'failureReason')?.value).toBe(
        'SyntheticError: index build interrupted',
      );
      expect(failed.rows.find((row) => row.key === 'failureStage')?.value).toBe(
        t('searchSharedStageIndexing'),
      );
      expect(
        display({ activity: 'failed', failureStage: 'preparing' }).rows.find(
          (row) => row.key === 'failureStage',
        )?.value,
      ).toBe(t('searchSharedStagePreparing'));
      expect(value('failureReason', { activity: 'failed', error: '  ' })).toBe(
        t('searchSharedFailureMissing'),
      );
      expect(value('failureStage', { activity: 'failed', failureStage: null })).toBe(
        t('searchSharedFailureStageMissing'),
      );
      expect(value('failureReason', { activity: 'indexing', error: 'hidden' })).toBeUndefined();
      expect(
        value('failureStage', { activity: 'indexing', failureStage: 'indexing' }),
      ).toBeUndefined();
    },
  );

  it('실패 사유의 민감값을 마스킹하고 요약 문구를 같은 라벨로 만든다', () => {
    const credential = 'Bearer ' + 'synthetic'.repeat(3);
    expect(value('failureReason', { activity: 'failed', error: credential })).toBe('[REDACTED]');
    expect(formatSearchFailureSummary('indexing', 'SyntheticError: stopped')).toContain(
      t('searchSharedFailureStage'),
    );
    expect(formatSearchFailureSummary('indexing', 'SyntheticError: stopped')).toContain(
      t('searchSharedFailureReason'),
    );
    expect(formatSearchFailureSummary('indexing', 'SyntheticError: stopped')).toContain(
      t('searchSharedStageIndexing'),
    );
    expect(formatSearchFailureSummary(null, null)).toContain(t('searchSharedFailureStageMissing'));
    expect(formatSearchFailureSummary(null, null)).toContain(t('searchSharedFailureMissing'));
  });

  it('허용된 표시 필드만 읽는다', () => {
    const input = {
      ...summary,
      currentFile: 'Synthetic/HiddenSource.md',
      internalDiagnostic: 'synthetic-internal-diagnostic',
      sourceText: 'synthetic-private-source',
      vector: [0.125, 0.375],
    };
    const text = JSON.stringify(getSearchIndexingProgressDisplay(input));
    expect(text).not.toContain(input.currentFile);
    expect(text).not.toContain(input.internalDiagnostic);
    expect(text).not.toContain(input.sourceText);
    expect(text).not.toContain(JSON.stringify(input.vector));
  });

  it.each(['ko', 'en'] as const)(
    '관측된 ETA는 초기 추정과 최근 추정을 구분하고 경과·속도·근거를 함께 표시한다 (%s)',
    (lang) => {
      setLanguage(lang);
      const initial = display({
        elapsedMs: 4000,
        etaRemainingMs: 27_000,
        etaConfidence: 'initial',
        etaReason: null,
        filesPerSecond: 3.33,
      });
      expect(initial.rows.find((row) => row.key === 'eta')?.value).toBe(
        t('searchSharedEtaInitialValue', {
          duration: t('searchSharedDurationSeconds', { seconds: '27' }),
        }),
      );
      expect(initial.rows.find((row) => row.key === 'elapsed')?.value).toBe(
        t('searchSharedDurationSeconds', { seconds: '4' }),
      );
      expect(initial.rows.find((row) => row.key === 'recentProgress')?.value).toBe(
        t('searchSharedRateValue', { rate: '3.3' }),
      );
      expect(initial.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
        t('searchSharedEtaBasisInitial'),
      );

      const recent = display({
        elapsedMs: 12_000,
        etaRemainingMs: 62_000,
        etaConfidence: 'recent',
        etaReason: null,
        filesPerSecond: 1,
      });
      expect(recent.rows.find((row) => row.key === 'eta')?.value).toBe(
        t('searchSharedEtaValue', {
          duration: t('searchSharedDurationMinutesSeconds', { minutes: '1', seconds: '2' }),
        }),
      );
      expect(recent.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
        t('searchSharedEtaBasisRecent'),
      );
    },
  );

  it('읽을 수 없는 파일을 남은 문서에서 제외하고 상세 행에 같은 라벨로 표시한다', () => {
    const withUnreadable = display({ unreadableFiles: 3 });
    expect(withUnreadable.rows.find((row) => row.key === 'unreadable')).toEqual({
      key: 'unreadable',
      label: t('searchSharedUnreadableLabel'),
      value: '3',
    });
    expect(withUnreadable.rows.find((row) => row.key === 'remaining')?.value).toBe('2,785');
    expect(display({ unreadableFiles: 0 }).rows.find((row) => row.key === 'unreadable')?.value).toBe(
      '0',
    );
  });

  it.each(['ko', 'en'] as const)(
    '일시정지 상태는 재개 안내와 멈춘 추정 기준을 표시한다 (%s)',
    (lang) => {
      setLanguage(lang);
      const unavailable = display({
        activity: 'paused',
        searchAvailable: false,
        unreadableFiles: 3,
      });
      expect(unavailable.headline).toBe(t('searchSharedPaused'));
      expect(unavailable.detail).toBe(t('searchSharedPausedUnavailableDetail'));
      expect(unavailable.tone).toBe('neutral');
      expect(unavailable.rows.find((row) => row.key === 'eta')?.value).toBe(
        t('searchSharedEtaPaused'),
      );
      expect(unavailable.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
        t('searchSharedEtaBasisPaused'),
      );
      expect(unavailable.rows.find((row) => row.key === 'recentProgress')?.value).toBe(
        t('searchSharedRecentProgressPaused'),
      );
      expect(unavailable.rows.find((row) => row.key === 'remaining')?.value).toBe('2,785');

      const serving = display({
        activity: 'paused',
        searchAvailable: true,
        completedFiles: 3600,
        failedFiles: 0,
        unreadableFiles: 0,
      });
      expect(serving.detail).toBe(t('searchSharedPausedServingDetail'));
      expect(serving.tone).toBe('neutral');
      expect(serving.headline).not.toBe(t('searchOverviewReady'));
    },
  );

  it('진행 부족·최근 진행 없음·전체 수 미확인은 수치 ETA를 만들지 않는다', () => {
    const collecting = display({ elapsedMs: 2000, etaReason: 'collecting' });
    expect(collecting.rows.find((row) => row.key === 'eta')?.value).toBe(
      t('searchSharedEtaCollecting'),
    );
    expect(collecting.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
      t('searchSharedEtaReasonCollecting'),
    );

    const stalled = display({
      elapsedMs: 8000,
      etaReason: 'no-recent-progress',
      filesPerSecond: 0,
    });
    expect(stalled.rows.find((row) => row.key === 'eta')?.value).toBe(
      t('searchSharedEtaUnavailable'),
    );
    expect(stalled.rows.find((row) => row.key === 'recentProgress')?.value).toBe(
      t('searchSharedNoRecentProgress'),
    );
    expect(stalled.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
      t('searchSharedEtaReasonNoProgress'),
    );

    const unknown = display({
      activity: 'preparing',
      totalFilesKnown: false,
      totalFiles: 0,
      etaReason: 'unknown-total',
    });
    expect(unknown.rows.find((row) => row.key === 'eta')?.value).toBe(t('searchSharedUnknown'));
    expect(unknown.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
      t('searchSharedEtaReasonUnknownTotal'),
    );

    const complete = display({
      completedFiles: 4000,
      etaRemainingMs: 0,
      etaReason: 'complete',
    });
    expect(complete.rows.find((row) => row.key === 'eta')?.value).toBe(
      t('searchSharedDurationSeconds', { seconds: '0' }),
    );
    expect(complete.rows.find((row) => row.key === 'etaBasis')?.value).toBe(
      t('searchSharedEtaBasisComplete'),
    );
  });
});

// Obsidian DOM API의 작은 대역. 실제 브라우저 포커스·레이아웃은 preview 계약에서 확인한다.
class Element {
  children: Element[] = [];
  className = '';
  textContent = '';
  writes = 0;
  attributes = new Map<string, string>();
  listeners = new Map<string, () => void>();
  ownerDocument: { activeElement: Element | null };
  constructor(
    public tagName = 'div',
    doc?: { activeElement: Element | null },
  ) {
    this.ownerDocument = doc ?? { activeElement: null };
  }
  createEl(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    const child = new Element(tag, this.ownerDocument);
    child.className = options?.cls ?? '';
    child.textContent = options?.text ?? '';
    for (const [key, value] of Object.entries(options?.attr ?? {})) child.setAttribute(key, value);
    this.children.push(child);
    return child;
  }
  createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    return this.createEl('div', options);
  }
  createSpan(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    return this.createEl('span', options);
  }
  querySelector(selector: string): Element | null {
    for (const child of this.children) {
      if (
        selector.startsWith('.')
          ? child.className.split(' ').includes(selector.slice(1))
          : child.tagName === selector
      )
        return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  setText(text: string) {
    this.writes++;
    this.textContent = text;
  }
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null;
  }
  toggleClass(cls: string, on: boolean) {
    this.className = [
      ...this.className.split(' ').filter((value) => value && value !== cls),
      ...(on ? [cls] : []),
    ].join(' ');
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
}

describe('공유 renderer DOM 갱신', () => {
  const walk = (element: Element): Element[] => [
    element,
    ...element.children.flatMap((child) => walk(child)),
  ];
  const renderIn = (container: Element, patch: Partial<SearchIndexingProgressSummary> = {}) =>
    renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...patch });

  it('기본 접힘·native button·고정 행을 만들고 포커스·open·동일 노드를 유지한다', () => {
    const container = new Element();
    renderIn(container);
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    const toggle = root.querySelector('button')!;
    const headline = root.querySelector('.superpower-inside-indexing-headline')!;
    const panel = root.querySelector('.superpower-inside-indexing-details')!;
    const documents = root.querySelector('.superpower-inside-indexing-value-documents')!;
    const eta = root.querySelector('.superpower-inside-indexing-value-eta')!;
    expect(root.className).toContain('is-neutral');
    expect(root.className).not.toContain('tone-');
    expect(root.querySelector('.superpower-inside-indexing-mark')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(root.querySelector('.superpower-inside-indexing-detail')).toBeNull();
    expect(toggle.getAttribute('type')).toBe('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(panel.getAttribute('id'));
    expect(toggle.textContent).toBe(t('searchSharedDetailsShow'));
    expect(headline.getAttribute('role')).toBe('status');
    expect(headline.getAttribute('aria-live')).toBe('polite');
    expect(headline.getAttribute('aria-atomic')).toBe('true');
    expect(walk(root).filter((element) => element.getAttribute('aria-live') !== null)).toEqual([
      headline,
    ]);
    expect(panel.getAttribute('aria-live')).toBeNull();
    expect(panel.className).toContain('superpower-inside-hidden');
    expect(
      root
        .querySelector('.superpower-inside-indexing-stage')
        ?.querySelector('.superpower-inside-indexing-value-documents'),
    ).toBe(documents);
    expect(root.querySelector('dl')).not.toBeNull();
    expect(eta.textContent).toBe(t('searchSharedEtaCollecting'));
    const writes = headline.writes;
    toggle.focus();
    toggle.listeners.get('click')!();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toBe(t('searchSharedDetailsHide'));
    expect(panel.className).not.toContain('superpower-inside-hidden');
    renderIn(container, { completedFiles: 1201 });
    expect(container.querySelector('button')).toBe(toggle);
    expect(container.ownerDocument.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('.superpower-inside-indexing-value-documents')).toBe(documents);
    expect(documents.textContent).toBe('1,201 / 4,000');
    expect(headline.writes).toBe(writes);
    expect(root.className).toContain('is-neutral');
    const valueWrites = documents.writes;
    renderIn(container, { completedFiles: 1201 });
    expect(documents.writes).toBe(valueWrites);
    renderIn(container, {
      activity: 'failed',
      error: 'synthetic failure',
      failureStage: 'indexing',
    });
    expect(container.querySelector('button')).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(root.className).toContain('is-danger');
    expect(root.className).not.toContain('is-neutral');
    expect(headline.textContent).toBe(t('searchSharedFailed'));
    expect(root.querySelector('.superpower-inside-indexing-value-failureReason')?.textContent).toBe(
      'synthetic failure',
    );
    toggle.listeners.get('click')!();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe(t('searchSharedDetailsShow'));
    expect(panel.className).toContain('superpower-inside-hidden');
  });

  it('여러 호스트의 controls ID를 분리한다', () => {
    const a = new Element();
    const b = new Element();
    renderIn(a);
    renderIn(b);
    expect(a.querySelector('button')?.getAttribute('aria-controls')).not.toBe(
      b.querySelector('button')?.getAttribute('aria-controls'),
    );
  });

  it('일시정지와 읽을 수 없는 파일 행을 같은 DOM에서 갱신하고 펼침을 보존한다', () => {
    const container = new Element();
    renderIn(container, {
      activity: 'paused',
      searchAvailable: true,
      unreadableFiles: 4,
      completedFiles: 1200,
      failedFiles: 12,
    });
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    const headline = root.querySelector('.superpower-inside-indexing-headline')!;
    const row = root.querySelector('.superpower-inside-indexing-row-unreadable')!;
    const valueEl = root.querySelector('.superpower-inside-indexing-value-unreadable')!;
    const eta = root.querySelector('.superpower-inside-indexing-value-eta')!;
    const recentProgress = root.querySelector('.superpower-inside-indexing-value-recentProgress')!;
    expect(root.className).toContain('is-neutral');
    expect(headline.textContent).toBe(t('searchSharedPaused'));
    expect(root.querySelector('.superpower-inside-indexing-details')?.querySelector('.superpower-inside-indexing-value-unreadable')).toBe(
      valueEl,
    );
    expect(valueEl.textContent).toBe('4');
    expect(root.querySelector('.superpower-inside-indexing-value-remaining')?.textContent).toBe(
      '2,784',
    );
    expect(eta.textContent).toBe(t('searchSharedEtaPaused'));
    expect(recentProgress.textContent).toBe(t('searchSharedRecentProgressPaused'));
    renderIn(container, {
      activity: 'paused',
      searchAvailable: true,
      unreadableFiles: 0,
      completedFiles: 3600,
      failedFiles: 0,
    });
    expect(root.querySelector('.superpower-inside-indexing-row-unreadable')).toBe(row);
    expect(root.querySelector('.superpower-inside-indexing-value-unreadable')).toBe(valueEl);
    expect(valueEl.textContent).toBe('0');
    expect(headline.textContent).toBe(t('searchSharedPaused'));
  });
});

describe('실패 진단 기본 표시', () => {
  it('실패 사유와 단계는 접힘 영역 밖에 있고 복구 시 감춘다', () => {
    const container = new Element();
    const render = (patch: Partial<SearchIndexingProgressSummary>) =>
      renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...patch });
    render({
      activity: 'failed',
      error: '<synthetic> first failure',
      failureStage: 'indexing',
    });
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    const stage = root.querySelector('.superpower-inside-indexing-stage')!;
    const reasonRow = stage.querySelector('.superpower-inside-indexing-row-failureReason')!;
    const reason = stage.querySelector('.superpower-inside-indexing-value-failureReason')!;
    const panel = root.querySelector('.superpower-inside-indexing-details')!;
    const button = root.querySelector('button')!;
    expect(root.className).toContain('is-danger');
    expect(button.textContent).toBe(t('searchSharedDetailsShow'));
    expect(reasonRow.className).not.toContain('superpower-inside-hidden');
    expect(reason.textContent).toBe('<synthetic> first failure');
    expect(panel.querySelector('.superpower-inside-indexing-value-failureReason')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.focus();
    button.listeners.get('click')!();
    expect(button.textContent).toBe(t('searchSharedDetailsHide'));
    expect(panel.className).not.toContain('superpower-inside-hidden');
    render({ activity: 'preparing', completedFiles: 0, totalFiles: 0, totalFilesKnown: false });
    expect(reasonRow.className).toContain('superpower-inside-hidden');
    expect(reason.textContent).toBe('');
    expect(root.className).toContain('is-neutral');
    expect(root.className).not.toContain('is-danger');
    render({
      activity: 'failed',
      error: '<synthetic> second failure',
      failureStage: null,
    });
    expect(root.className).toContain('is-danger');
    expect(stage.querySelector('.superpower-inside-indexing-value-failureReason')).toBe(reason);
    expect(reason.textContent).toBe('<synthetic> second failure');
    expect(reasonRow.className).not.toContain('superpower-inside-hidden');
    expect(stage.querySelector('.superpower-inside-indexing-value-failureStage')?.textContent).toBe(
      t('searchSharedFailureStageMissing'),
    );
    expect(root.querySelector('button')).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe(t('searchSharedDetailsHide'));
    expect(container.ownerDocument.activeElement).toBe(button);
    render({ activity: 'failed', error: null, failureStage: null });
    expect(reason.textContent).toBe(t('searchSharedFailureMissing'));
  });

  it('총량 미확인은 0으로 만들지 않고 확인 중으로 표시한다', () => {
    const container = new Element();
    renderSearchIndexingProgress(container as unknown as HTMLElement, {
      ...summary,
      activity: 'preparing',
      completedFiles: 0,
      totalFiles: 0,
      totalFilesKnown: false,
      failedFiles: 0,
    });
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    expect(root.className).toContain('is-neutral');
    expect(root.querySelector('.superpower-inside-indexing-mark')).not.toBeNull();
    expect(root.querySelector('.superpower-inside-indexing-detail')).toBeNull();
    expect(root.querySelector('.superpower-inside-indexing-value-documents')?.textContent).toBe(
      t('searchSharedUnknown'),
    );
    expect(root.querySelector('.superpower-inside-indexing-value-remaining')?.textContent).toBe(
      t('searchSharedUnknown'),
    );
    expect(root.querySelector('.superpower-inside-indexing-value-failed')?.textContent).toBe('0');
    expect(
      root.querySelector('.superpower-inside-indexing-row-failureReason')?.className,
    ).toContain('superpower-inside-hidden');
  });
});
