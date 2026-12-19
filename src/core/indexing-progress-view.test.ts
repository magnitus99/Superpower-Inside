import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import type { SearchIndexingProgressSummary } from './indexing-progress';
import { getSearchIndexingProgressDisplay, renderSearchIndexingProgress } from './indexing-progress-view';

const summary: SearchIndexingProgressSummary = {
  phase: 'all',
  activity: 'indexing',
  servingAvailable: true,
  totalFilesKnown: true,
  completedFiles: 1200,
  totalFiles: 4000,
  processedFiles: 1500,
  failedFiles: 100,
  partialFiles: 200,
  skippedFiles: 0,
  stage: 'lexical',
  etaRemainingMs: null,
  etaConfidence: 'calculating',
  pipelineRemainingMs: 120000,
  pipelineConfidence: 'medium',
  inferenceRemainingMs: 90000,
};
const display = (patch: Partial<SearchIndexingProgressSummary> = {}) =>
  getSearchIndexingProgressDisplay({ ...summary, ...patch });
const value = (key: string, patch: Partial<SearchIndexingProgressSummary> = {}) =>
  display(patch).rows.find((row) => row.key === key)?.value;
afterEach(() => setLanguage('ko'));

describe('공유 색인 표시 — DOM 없이 상태와 관측값을 포맷한다', () => {
  it.each(['ko', 'en'] as const)('언어 %s에서 serving과 미완료 범위를 함께 알린다', (lang) => {
    setLanguage(lang);
    expect(display()).toMatchObject({
      headline: t('searchSharedServing'),
      detail: t('searchSharedServingDetail'),
      tone: 'neutral',
      phase: t('searchSharedStageLexical'),
      etaNote: t('searchSharedPipelineScope'),
    });
    expect(value('completed')).toBe('1,200 / 4,000');
    expect(value('processed')).toBe('1,500');
    expect(value('skipped')).toBe('0');
    expect(value('overallEta')).toBe(t('searchIndexingProgressEtaCalculating'));
    expect(value('pipelineEta')).toBe(t('searchIndexingProgressEtaApprox', { eta: '2m' }));
  });
  it('총량 미확인과 관측되지 않은 값은 0으로 만들지 않는다', () => {
    const patch = {
      servingAvailable: false,
      completedFiles: 0,
      totalFiles: 0,
      totalFilesKnown: false,
      processedFiles: null,
      skippedFiles: undefined,
    };
    expect(display(patch).headline).toBe(t('searchSharedFirstIndex'));
    expect(display(patch).detail).toBe(t('searchSharedUnavailableDetail'));
    expect(value('completed', patch)).toBe(t('searchSharedUnknown'));
    expect(value('processed', patch)).toBe(t('searchSharedUnknown'));
    expect(value('skipped', patch)).toBe(t('searchSharedUnknown'));
    expect(value('completed', { ...patch, totalFilesKnown: true })).toBe('0 / 0');
    expect(display({ ...patch, totalFilesKnown: true }).headline).not.toBe(t('searchOverviewReady'));
  });
  it.each(['settling', 'failed', 'partial', 'cancelled', 'paused'] as const)(
    '%s는 숫자나 ETA로 완료를 주장하지 않는다',
    (activity) => {
      const current = display({ activity, etaRemainingMs: 0, etaConfidence: 'high' });
      expect(current.headline).not.toBe(t('searchOverviewReady'));
      expect(current.rows.find((row) => row.key === 'overallEta')?.value).not.toContain('0s');
      expect(current.rows.find((row) => row.key === 'pipelineEta')?.value).not.toContain('2m');
      expect(current.etaNote).toBeNull();
      if (activity === 'partial') expect(current.detail).toContain(t('searchSharedPartialDetail'));
      if (activity === 'settling') expect(current.headline).toBe(t('searchSharedSettling'));
    },
  );
  it('partial은 serving proof가 없어도 유효 부분의 검색 가능성을 부정하지 않는다', () => {
    const partial = display({ activity: 'partial', servingAvailable: false });
    expect(partial.detail).toBe(t('searchSharedPartialDetail'));
    expect(partial.detail).not.toContain(t('searchSharedUnavailableDetail'));
  });
  it('사용자 중단과 성능 보호 대기를 구별하며 unknown pause를 사용자 중단으로 단정하지 않는다', () => {
    expect(display({ activity: 'paused', pauseReason: 'user' }).headline).toBe(
      t('searchSharedStopped'),
    );
    expect(display({ activity: 'paused', pauseReason: 'performance' }).headline).toBe(
      t('searchPerformancePaused'),
    );
    expect(value('overallEta', { activity: 'paused', pauseReason: 'performance' })).toBe(
      t('searchPerformancePaused'),
    );
    expect(value('overallEta', { activity: 'paused', pauseReason: 'user' })).toBe(
      t('searchSharedStoppedValue'),
    );
    expect(display({ activity: 'paused', pauseReason: 'unknown' }).headline).toBe(
      t('chatReadinessIndexingPhasePaused'),
    );
  });
  it.each(['ko', 'en'] as const)('사용자 중단에만 자동 재개 없음과 설정 재개를 안내한다 (%s)', (language) => {
    setLanguage(language);
    const phrase = language === 'ko' ? '자동으로 다시 시작하지 않습니다.' : 'does not restart automatically';
    const stopped = display({ activity: 'paused', pauseReason: 'user' });
    expect(stopped.detail).toContain(phrase);
    expect(stopped.detail).toContain(language === 'ko' ? '설정' : 'settings');
    for (const pauseReason of ['performance', 'unknown'] as const) expect(display({ activity: 'paused', pauseReason }).detail).not.toContain(phrase);
    expect(display({ activity: 'cancelled', pauseReason: 'user' }).detail).not.toContain(phrase);
  });
  it.each([null, 0, -1, Infinity, NaN])(
    '유효하지 않은 pipeline ETA %s를 감춘다',
    (pipelineRemainingMs) => {
      expect(value('pipelineEta', { pipelineRemainingMs })).toBe(
        t('searchIndexingProgressEtaCalculating'),
      );
      expect(display({ pipelineRemainingMs }).etaNote).toBeNull();
    },
  );
  it.each(['low', 'calculating'] as const)(
    '%s 신뢰도 부분·전체 추정은 계산 중이다',
    (confidence) => {
      expect(value('pipelineEta', { pipelineConfidence: confidence })).toBe(
        t('searchIndexingProgressEtaCalculating'),
      );
      expect(value('overallEta', { etaRemainingMs: 120000, etaConfidence: confidence })).toBe(
        t('searchIndexingProgressEtaCalculating'),
      );
    },
  );
  it('원문·파일명·진단·벡터가 섞인 입력에서도 허용된 표시 필드만 읽는다', () => {
    const input = { ...summary, currentFile: 'Synthetic/HiddenSource.md', etaReason: 'synthetic-internal-diagnostic', sourceText: 'synthetic-private-source', vector: [0.125, 0.375] };
    const text = JSON.stringify(getSearchIndexingProgressDisplay(input));
    expect(text).not.toContain(input.currentFile);
    expect(text).not.toContain(input.etaReason);
    expect(text).not.toContain(input.sourceText);
    expect(text).not.toContain(JSON.stringify(input.vector));
  });
  it('부분 추정과 물리 설명 성분을 전체 ETA로 합산하지 않는다', () => {
    expect(value('overallEta')).toBe(t('searchIndexingProgressEtaCalculating'));
    expect(value('overallEta', { etaRemainingMs: 300000, etaConfidence: 'high' })).toBe(
      t('searchIndexingProgressEtaApprox', { eta: '5m' }),
    );
    expect(value('failed', { failedFiles: null })).toBe(t('searchSharedUnknown'));
  });
  it('legacy에는 근거 없는 첫 색인·새 완료 원장을 만들지 않고 기존 단계 의미를 유지한다', () => {
    const legacy = {
      phase: 'paused',
      completedFiles: 0,
      totalFiles: 0,
      etaRemainingMs: null,
    } as const;
    const current = getSearchIndexingProgressDisplay(legacy);
    expect(current.headline).toBe(t('chatReadinessIndexingPhasePaused'));
    expect(current.rows.find((row) => row.key === 'processed')?.value).toBe(t('searchSharedUnknown'));
    expect(current.rows.find((row) => row.key === 'completed')?.value).toBe(t('searchSharedUnknown'));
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
  it('기본 접힘·native button·고정 dl 행을 만들고 포커스·open·동일 노드를 유지한다', () => {
    const container = new Element();
    const render = (patch: Partial<SearchIndexingProgressSummary> = {}) =>
      renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...patch });
    render();
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    const toggle = root.querySelector('button')!;
    const headline = root.querySelector('.superpower-inside-indexing-headline')!;
    const panel = root.querySelector('.superpower-inside-indexing-details')!;
    const completed = root.querySelector('.superpower-inside-indexing-value-completed')!;
    expect(toggle.getAttribute('type')).toBe('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(panel.getAttribute('id'));
    expect(headline.getAttribute('aria-live')).toBe('polite');
    expect(root.getAttribute('aria-live')).toBeNull();
    expect(panel.getAttribute('aria-live')).toBeNull();
    expect(root.querySelector('dl')).not.toBeNull();
    const writes = headline.writes;
    toggle.focus();
    toggle.listeners.get('click')!();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    render({ completedFiles: 1201 });
    expect(container.querySelector('button')).toBe(toggle);
    expect(container.ownerDocument.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('.superpower-inside-indexing-value-completed')).toBe(completed);
    expect(completed.textContent).toBe('1,201 / 4,000');
    expect(headline.writes).toBe(writes);
    const valueWrites = completed.writes;
    render({ completedFiles: 1201 });
    expect(completed.writes).toBe(valueWrites);
    render({ activity: 'partial' });
    expect(container.querySelector('button')).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(headline.textContent).toBe(t('searchSharedPartial'));
    toggle.listeners.get('click')!();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
  it('여러 호스트의 controls ID를 분리한다', () => {
    const a = new Element();
    const b = new Element();
    renderSearchIndexingProgress(a as unknown as HTMLElement, summary);
    renderSearchIndexingProgress(b as unknown as HTMLElement, summary);
    expect(a.querySelector('button')?.getAttribute('aria-controls')).not.toBe(
      b.querySelector('button')?.getAttribute('aria-controls'),
    );
  });
});

describe('전체 준비 작업', () => {
  const work = { stage: 'opening-storage', unit: 'steps', processedUnits: 0, totalUnits: null, elapsedMs: 252000, lastProgressAgeMs: 12000, remainingMs: null, ratePerSecond: null, confidence: 'calculating', etaReason: 'unknown-total' } as const;
  it.each(['ko', 'en'] as const)('모든 작업의 고정 번역과 unknown/zero/bytes/atomic/stall를 보존한다 (%s)', language => {
    setLanguage(language);
    const stages = ['opening-storage', 'restoring-corpus', 'restoring-keyword-snapshot', 'restoring-keyword-documents', 'loading-model', 'planning', 'preparing-source', 'lexical', 'verifying', 'publishing', 'waiting', 'cleanup'] as const;
    const labels = stages.map(stage => display({ work: { ...work, stage } }).phase);
    expect(new Set(labels).size).toBe(stages.length);
    for (const [index, label] of labels.entries()) expect(label).not.toBe(stages[index]);
    expect(value('workCount', { work })).toBe(t('searchWorkUnknownTotal', { processed: '0', unit: t('searchWorkSteps') }));
    expect(value('workCount', { work: { ...work, unit: 'bytes', processedUnits: 8388608, totalUnits: 33554432 } })).toBe('8,388,608 / 33,554,432 bytes');
    expect(value('workTime', { work: { ...work, stage: 'loading-model' } })).toContain(t('searchWorkReasonAtomic'));
    expect(value('workTime', { work: { ...work, etaReason: 'stalled' } })).toContain(t('searchWorkReasonStalled'));
    expect(value('workTime', { work })).toContain('4m 12s');
    expect(value('workTime', { work })).toContain('12s');
    for (const stage of ['verifying', 'publishing', 'waiting'] as const) {
      const current = display({ activity: 'settling', work: { ...work, stage, remainingMs: 16000, confidence: 'medium' } });
      expect(current.headline).not.toBe(t('searchOverviewReady'));
      expect(current.rows.find(row => row.key === 'workTime')?.value).toContain('16s');
      expect(current.rows.find(row => row.key === 'overallEta')?.value).toBe(t('searchIndexingProgressEtaCalculating'));
    }
  });
  it('새 작업으로 바뀌어도 접힌 세 행과 button·focus를 유지하고 terminal ETA는 멈춘다', () => {
    const container = new Element();
    const render = (patch: Partial<SearchIndexingProgressSummary>) => renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...patch });
    render({ work });
    const visible = container.querySelector('.superpower-inside-indexing-stage')!;
    expect(visible.children.filter(child => !child.className.includes('superpower-inside-hidden')).length).toBe(3);
    const button = container.querySelector('button')!; button.focus();
    for (const stage of ['restoring-keyword-documents', 'loading-model', 'verifying', 'publishing', 'waiting'] as const) {
      render({ work: { ...work, stage } });
      expect(container.querySelector('.superpower-inside-indexing-stage')).toBe(visible);
      expect(container.querySelector('button')).toBe(button);
      expect(container.ownerDocument.activeElement).toBe(button);
      expect(button.getAttribute('aria-expanded')).toBe('false');
    }
    for (const activity of ['paused', 'failed', 'partial', 'cancelled'] as const) {
      expect(value('workTime', { activity, work: { ...work, remainingMs: 540000, confidence: 'low' } })).not.toContain('9m');
    }
  });
  it('복원 작업량과 저신뢰 단계 ETA를 상세 밖에 제공한다', () => {
    const current = display({ activity: 'preparing', work: { stage: 'restoring-keyword-documents', unit: 'documents', processedUnits: 41984, totalUnits: 135835, elapsedMs: 252000, lastProgressAgeMs: 1000, remainingMs: 540000, ratePerSecond: 166, confidence: 'low', etaReason: 'warming-up' } });
    expect(current.phase).toBe(t('searchWorkRestoreDocuments'));
    expect(current.rows.find(row => row.key === 'workCount')?.value).toContain('41,984 / 135,835');
    expect(current.rows.find(row => row.key === 'workTime')?.value).toContain('9m');
    expect(current.rows.find(row => row.key === 'workTime')?.value).toContain(t('searchWorkEarlyEstimate'));
  });
});


describe('실패 상세 기본 표시', () => {
  it.each(['ko', 'en'] as const)('현재 복원·과거 이력·명시 업데이트를 구분한다 (%s)', language => {
    setLanguage(language);
    const restored = display({ activity: 'failed', lastInitError: 'unrelated init',
      failure: { source: 'restore', error: 'synthetic trap', stage: 'restoring-keyword-documents' } });
    expect(restored.headline).toBe(t('searchSharedRestoreFailed'));
    expect(restored.rows.find(row => row.key === 'failureReason')?.value).toBe('synthetic trap');
    expect(restored.rows.find(row => row.key === 'failureStage')?.value).toBe(t('searchWorkRestoreDocuments'));
    const historical = display({ activity: 'failed', updateRequired: true, lastInitError: 'unrelated init',
      failure: { source: 'saved', error: null, stage: null } });
    expect(historical.headline).toBe(t('searchSharedHistoricalFailed'));
    expect(historical.tone).toBe('warning');
    expect(historical.detail).toContain(t('searchSharedUpdateRequiredDetail'));
    expect(historical.rows.find(row => row.key === 'failureReason')?.value).toBe(t('searchSharedFailureMissing'));
    expect(display({ activity: 'preparing', restoring: true }).headline).toBe(t('searchSharedRestoring'));
    const required = display({ activity: 'partial', updateRequired: true });
    expect(required.headline).toBe(t('searchSharedUpdateRequired'));
    expect(required.detail).toBe(t('searchSharedUpdateRequiredDetail'));
    for (const inactive of [restored, historical, required]) {
      expect(inactive.rows.find(row => row.key === 'stage')?.value).toBe(t('searchSharedNoActiveWork'));
      expect(inactive.rows.find(row => row.key === 'workCount')?.value).toBe(t('searchSharedFailureStageMissing'));
      expect(inactive.rows.find(row => row.key === 'workTime')?.value).toBe(t('searchSharedFailureStageMissing'));
    }
  });
  it.each(['ko', 'en'] as const)('임의 오류·미기록·기록된 단계만 표시한다 (%s)', language => {
    setLanguage(language);
    const failed = { activity: 'failed' as const, lastInitError: '<synthetic> arbitrary failure', lastInitStage: 'opening-storage' };
    expect(value('failureReason', failed)).toBe(failed.lastInitError);
    expect(value('failureStage', failed)).toBe(t('searchWorkOpenStorage'));
    expect(value('failureReason', { activity: 'failed' })).toBe(t('searchSharedFailureMissing'));
    expect(value('failureReason', { activity: 'failed', lastInitError: '  ' })).toBe(t('searchSharedFailureMissing'));
    expect(value('failureStage', { activity: 'failed', stage: 'settled' })).toBe(t('searchSharedFailureStageMissing'));
    expect(value('failureStage', { ...failed, lastInitStage: 'synthetic-unmapped-step' })).toBe('synthetic-unmapped-step');
    const credential = 'Bearer ' + 'synthetic'.repeat(3);
    expect(value('failureReason', { ...failed, lastInitError: credential })).toBe('[REDACTED]');
    expect(value('failureStage', { ...failed, lastInitStage: credential })).toBe('[REDACTED]');
    for (const activity of ['preparing', 'indexing', 'settling', 'partial', 'cancelled', 'paused'] as const) {
      expect(value('failureReason', { ...failed, activity })).toBeUndefined();
      expect(value('failureStage', { ...failed, activity })).toBeUndefined();
    }
  });
  it('접힘 밖 실패 행을 갱신하고 재시작 중 감추며 DOM·펼침·focus를 유지한다', () => {
    const container = new Element();
    const render = (patch: Partial<SearchIndexingProgressSummary>) => renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...patch });
    render({ activity: 'failed', lastInitError: '<synthetic> first failure', lastInitStage: 'opening-storage' });
    const root = container.querySelector('.superpower-inside-indexing-progress')!;
    const stage = root.querySelector('.superpower-inside-indexing-stage')!;
    const reason = stage.querySelector('.superpower-inside-indexing-value-failureReason')!;
    const reasonRow = stage.querySelector('.superpower-inside-indexing-row-failureReason')!;
    const panel = root.querySelector('.superpower-inside-indexing-details')!;
    const button = root.querySelector('button')!;
    expect(reason).not.toBeNull();
    expect(reason.textContent).toBe('<synthetic> first failure');
    expect(reasonRow.className).not.toContain('superpower-inside-hidden');
    expect(panel.querySelector('.superpower-inside-indexing-value-failureReason')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.focus(); button.listeners.get('click')!();
    render({ activity: 'preparing', lastInitError: 'synthetic stale failure' });
    expect(reasonRow.className).toContain('superpower-inside-hidden');
    expect(reason.textContent).toBe('');
    render({ activity: 'failed', lastInitError: 'synthetic second failure', lastInitStage: null });
    expect(stage.querySelector('.superpower-inside-indexing-value-failureReason')).toBe(reason);
    expect(reason.textContent).toBe('synthetic second failure');
    expect(reasonRow.className).not.toContain('superpower-inside-hidden');
    expect(stage.querySelector('.superpower-inside-indexing-value-failureStage')?.textContent).toBe(t('searchSharedFailureStageMissing'));
    expect(root.querySelector('button')).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(container.ownerDocument.activeElement).toBe(button);
    render({ activity: 'failed' });
    expect(reason.textContent).toBe(t('searchSharedFailureMissing'));
  });
});

describe('작업 없는 펼친 상세의 미기록 수치와 해당 없는 ETA', () => {
  const inactiveCases: Partial<SearchIndexingProgressSummary>[] = [
    { activity: 'failed', failure: { source: 'saved', error: null, stage: null } },
    { activity: 'failed', failure: { source: 'restore', error: 'synthetic restore failure', stage: 'opening-storage' } },
    { activity: 'partial', updateRequired: true },
  ];
  // 진행 없는 실제 producer의 자리값 0은 확인된 완료 수가 아니다.
  const unknownCounts = {
    completedFiles: 0,
    totalFiles: 0,
    totalFilesKnown: false,
    processedFiles: null, failedFiles: null, partialFiles: null, skippedFiles: null,
  };
  it.each(['ko', 'en'] as const)('saved/restore/updateRequired 상세를 펼쳐 구별한다 (%s)', language => {
    setLanguage(language);
    const notRecorded = language === 'ko' ? '기록되지 않음' : 'Not recorded';
    const notApplicable = language === 'ko' ? '해당 없음' : 'Not applicable';
    for (const inactive of inactiveCases) {
      const container = new Element();
      renderSearchIndexingProgress(container as unknown as HTMLElement, { ...summary, ...unknownCounts, ...inactive });
      const toggle = container.querySelector('button')!;
      toggle.focus(); toggle.listeners.get('click')!();
      const panel = container.querySelector('.superpower-inside-indexing-details')!;
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(panel.className).not.toContain('superpower-inside-hidden');
      for (const key of ['completed', 'processed', 'failed', 'partial', 'skipped']) {
        expect(panel.querySelector(`.superpower-inside-indexing-value-${key}`)?.textContent).toBe(notRecorded);
      }
      for (const key of ['pipelineEta', 'overallEta']) {
        expect(panel.querySelector(`.superpower-inside-indexing-value-${key}`)?.textContent).toBe(notApplicable);
      }
      expect(container.ownerDocument.activeElement).toBe(toggle);
    }
  });
  it.each(['ko', 'en'] as const)('확인된 0과 수치는 보존하되 총량 미상의 완료 수는 승격하지 않는다 (%s)', language => {
    setLanguage(language);
    for (const inactive of inactiveCases) {
      for (const n of [0, 1200]) {
        const patch = { ...inactive, completedFiles: n, totalFiles: n, totalFilesKnown: true,
          processedFiles: n, failedFiles: n, partialFiles: n, skippedFiles: n };
        const formatted = n === 0 ? '0' : '1,200';
        expect(value('completed', patch)).toBe(`${formatted} / ${formatted}`);
        expect(value('completed', { ...patch, totalFilesKnown: false })).toBe(language === 'ko' ? '기록되지 않음' : 'Not recorded');
        for (const key of ['processed', 'failed', 'partial', 'skipped']) expect(value(key, patch)).toBe(formatted);
        expect(value('completed', { ...patch, ...unknownCounts })).toBe(t('searchSharedFailureStageMissing'));
      }
    }
  });
  it.each(['ko', 'en'] as const)('실제 active unknown과 중단·live 초기화 실패 표시는 유지한다 (%s)', language => {
    setLanguage(language);
    for (const activity of ['preparing', 'indexing', 'paused', 'cancelled', 'failed'] as const) {
      const patch = { ...unknownCounts, activity,
        ...(activity === 'failed' ? { failure: { source: 'init' as const, error: 'synthetic init failure', stage: null } } : {}) };
      for (const key of ['completed', 'processed', 'failed', 'partial', 'skipped']) expect(value(key, patch)).toBe(t('searchSharedUnknown'));
      const eta = activity === 'failed' ? t('searchSharedFailedValue')
        : activity === 'cancelled' ? t('searchSharedStoppedValue')
          : activity === 'paused' ? t('chatReadinessIndexingPhasePaused') : t('searchIndexingProgressEtaCalculating');
      for (const key of ['pipelineEta', 'overallEta']) expect(value(key, { ...patch, pipelineRemainingMs: null })).toBe(eta);
    }
  });
});
