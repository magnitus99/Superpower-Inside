import { t } from '../i18n';
import { formatLogError } from '../utils/logger';
import { formatSearchEtaDuration, type SearchIndexingProgressSummary, type SearchRuntimeWorkProgress } from './indexing-progress';

export interface SearchIndexingProgressDisplay {
  headline: string;
  detail: string;
  tone: 'neutral' | 'warning' | 'danger';
  phase: string;
  rows: readonly { key: string; label: string; value: string }[];
  etaNote: string | null;
}

const numberFormat = new Intl.NumberFormat('en-US');

function count(value: number | null | undefined, fallback = t('searchSharedUnknown')): string {
  return value !== null && value !== undefined && Number.isFinite(value) && value >= 0
    ? numberFormat.format(value)
    : fallback;
}

const workStages = {
  'opening-storage': 'searchWorkOpenStorage',
  'restoring-corpus': 'searchWorkRestoreCorpus',
  'restoring-keyword-snapshot': 'searchWorkRestoreSnapshot',
  'restoring-keyword-documents': 'searchWorkRestoreDocuments',
  'loading-model': 'searchWorkLoadModel',
  'planning': 'searchWorkPlanning',
  'preparing-source': 'searchWorkPrepareSource',
  'lexical': 'searchWorkLexical',
  'verifying': 'searchWorkVerify',
  'publishing': 'searchWorkPublish',
  'waiting': 'searchWorkWaiting',
  'cleanup': 'searchWorkCleanup',
} as const satisfies Record<SearchRuntimeWorkProgress['stage'], Parameters<typeof t>[0]>;

const workUnits = { files: 'searchWorkFiles', documents: 'searchWorkDocuments', bytes: 'searchWorkBytes', steps: 'searchWorkSteps' } as const satisfies Record<SearchRuntimeWorkProgress['unit'], Parameters<typeof t>[0]>;

function workCount(work: SearchRuntimeWorkProgress): string {
  const values = { processed: count(work.processedUnits), total: count(work.totalUnits), unit: t(workUnits[work.unit]) };
  return t(work.totalUnits === null ? 'searchWorkUnknownTotal' : 'searchWorkKnownTotal', values);
}

function workTime(work: SearchRuntimeWorkProgress, terminal: string | null): string {
  const elapsed = t('searchWorkElapsed', { elapsed: formatSearchEtaDuration(work.elapsedMs) });
  const eta = work.remainingMs !== null && Number.isFinite(work.remainingMs) && work.remainingMs >= 0 && work.confidence !== 'calculating'
    ? t('searchWorkRemaining', { eta: t('searchIndexingProgressEtaApprox', { eta: formatSearchEtaDuration(work.remainingMs) }) }) + (work.confidence === 'low' ? ' (' + t('searchWorkEarlyEstimate') + ')' : '')
    : t(work.etaReason === 'stalled' ? 'searchWorkReasonStalled' : work.stage === 'loading-model' ? 'searchWorkReasonAtomic' : work.totalUnits === null ? 'searchWorkReasonTotal' : work.totalUnits <= 1 ? 'searchWorkReasonAtomic' : 'searchWorkReasonSamples');
  const recent = work.lastProgressAgeMs === null ? '' : ' · ' + t('searchWorkRecent', { age: formatSearchEtaDuration(work.lastProgressAgeMs) });
  return elapsed + ' · ' + (terminal ?? eta) + recent;
}

function stage(summary: SearchIndexingProgressSummary): string {
  if (summary.work) return t(workStages[summary.work.stage]);
  switch (summary.stage) {
    case 'preparing':
      return t('searchSharedStagePreparing');
    case 'lexical':
      return t('searchSharedStageLexical');
    case 'committing':
      return t('searchSharedStageCommitting');
    case 'settled':
      return t('searchSharedStageSettled');
  }
  switch (summary.phase) {
    case 'preparing':
      return t('chatReadinessIndexingPhasePreparing');
    case 'file':
      return t('chatReadinessIndexingPhaseFile');
    case 'pending':
      return t('chatReadinessIndexingPhasePending');
    case 'all':
      return t('chatReadinessIndexingPhaseAll');
    case 'paused':
      return t('chatReadinessIndexingPhasePaused');
    default:
      return t('chatReadinessIndexingPhaseIdle');
  }
}

function estimate(
  value: number | null | undefined,
  confidence: SearchIndexingProgressSummary['etaConfidence'],
): string {
  return value !== null &&
    value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    (confidence === 'medium' || confidence === 'high')
    ? t('searchIndexingProgressEtaApprox', { eta: formatSearchEtaDuration(value) })
    : t('searchIndexingProgressEtaCalculating');
}

/** 확인된 관측만 표시하며 부분 ETA에서 전체 ETA나 완료를 추론하지 않습니다. */
export function getSearchIndexingProgressDisplay(
  summary: SearchIndexingProgressSummary,
): SearchIndexingProgressDisplay {
  const activity = summary.activity ?? (summary.phase === 'paused' ? 'paused' : 'indexing');
  const active = activity === 'indexing' || activity === 'preparing';
  const failureError = summary.failure ? summary.failure.error : summary.lastInitError;
  const failureStage = summary.failure ? summary.failure.stage : summary.lastInitStage;
  const serving = summary.servingAvailable;
  let headline = t(
    serving === true
      ? 'searchSharedServing'
      : serving === false
        ? 'searchSharedFirstIndex'
        : 'chatReadinessSearchIndexing',
  );
  let detail = t(
    serving === true
      ? 'searchSharedServingDetail'
      : serving === false
        ? 'searchSharedUnavailableDetail'
        : 'chatReadinessSearchIndexingDetail',
  );
  let tone: SearchIndexingProgressDisplay['tone'] = 'neutral';
  let terminal: string | null = null;
  if (activity === 'settling') headline = t('searchSharedSettling');
  if (activity === 'failed') {
    headline = t('searchSharedFailed');
    tone = 'danger';
    terminal = t('searchSharedFailedValue');
    if (summary.failure?.source === 'restore') {
      headline = t('searchSharedRestoreFailed');
      detail = t('searchSharedRestoreFailedDetail');
    } else if (summary.failure?.source === 'saved') {
      headline = t('searchSharedHistoricalFailed');
      detail = t('searchSharedHistoricalDetail');
      tone = 'warning';
      terminal = t('searchSharedHistoricalFailedValue');
    }
  } else if (activity === 'partial') {
    headline = t('searchSharedPartial');
    tone = 'warning';
    terminal = t('searchSharedPartialValue');
    // 유효한 일부 자료도 이미 검색 가능할 수 있어 전부 미반영이라고 말하지 않습니다.
    detail =
      serving === true
        ? `${t('searchSharedPartialDetail')} ${t('searchSharedServingDetail')}`
        : t('searchSharedPartialDetail');
  } else if (activity === 'cancelled' || activity === 'paused') {
    headline = t(
      activity === 'cancelled' || summary.pauseReason === 'user'
        ? 'searchSharedStopped'
        : summary.pauseReason === 'performance'
          ? 'searchPerformancePaused'
          : 'chatReadinessIndexingPhasePaused',
    );
    tone = 'warning';
    terminal =
      activity === 'cancelled' || summary.pauseReason === 'user'
        ? t('searchSharedStoppedValue')
        : headline;
  }
  if (activity === 'paused' && summary.pauseReason === 'user') detail = `${detail} ${t('searchSharedStoppedDetail')}`;
  if (summary.restoring && activity === 'preparing') headline = t('searchSharedRestoring');
  if (summary.updateRequired && !active && activity !== 'paused' && activity !== 'cancelled') {
    if (activity !== 'failed') {
      headline = t('searchSharedUpdateRequired'); tone = 'warning';
      detail = t('searchSharedUpdateRequiredDetail');
    } else detail = `${detail} ${t('searchSharedUpdateRequiredDetail')}`;
  }
  const noActiveWork = !active && activity !== 'paused' && activity !== 'cancelled' &&
    (!!summary.updateRequired || !!summary.failure && summary.failure.source !== 'init');
  const missingCount = t(noActiveWork ? 'searchSharedFailureStageMissing' : 'searchSharedUnknown');
  const calculating = t('searchIndexingProgressEtaCalculating');
  const pipelineEta = noActiveWork ? t('searchSharedNotApplicable') : active
    ? estimate(summary.pipelineRemainingMs, summary.pipelineConfidence)
    : (terminal ?? calculating);
  const overallEta = noActiveWork ? t('searchSharedNotApplicable') : active
    ? estimate(
        summary.etaRemainingMs,
        // legacy 요약의 ETA는 이미 host에서 신뢰도를 거른 값입니다.
        summary.etaConfidence ?? (summary.activity === undefined ? 'medium' : 'calculating'),
      )
    : (terminal ?? calculating);
  const totalKnown = summary.totalFilesKnown ?? summary.totalFiles > 0;
  const phase = noActiveWork ? t('searchSharedNoActiveWork') : !summary.work && activity === 'settling' ? t('searchSharedStageCommitting') : stage(summary);
  return {
    headline,
    detail,
    tone,
    phase,
    rows: [
      ...(activity === 'failed' ? [
        { key: 'failureReason', label: t('searchSharedFailureReason'), value: formatLogError(failureError?.trim() || undefined) ?? t('searchSharedFailureMissing') },
        { key: 'failureStage', label: t('searchSharedFailureStage'), value: failureStage?.trim()
          ? Object.hasOwn(workStages, failureStage)
            ? t(workStages[failureStage as SearchRuntimeWorkProgress['stage']])
            : formatLogError(failureStage) ?? t('searchSharedFailureStageMissing')
          : t('searchSharedFailureStageMissing') },
      ] : []),
      { key: 'stage', label: t(summary.work || noActiveWork ? 'searchWorkStageLabel' : 'searchSharedStageLabel'), value: phase },
      { key: 'workCount', label: t('searchWorkCountLabel'), value: noActiveWork ? t('searchSharedFailureStageMissing') : summary.work ? workCount(summary.work) : t('searchSharedUnknown') },
      { key: 'workTime', label: t('searchWorkTimeLabel'), value: noActiveWork ? t('searchSharedFailureStageMissing') : summary.work ? workTime(summary.work, terminal) : (terminal ?? calculating) },
      {
        key: 'completed',
        label: t('searchSharedCompletedLabel'),
        value: totalKnown
          ? t('searchIndexingProgressFilesValue', {
              completed: count(summary.completedFiles, missingCount),
              total: count(summary.totalFiles, missingCount),
            })
          : missingCount,
      },
      {
        key: 'processed',
        label: t('searchSharedProcessedLabel'),
        value: count(summary.processedFiles, missingCount),
      },
      { key: 'failed', label: t('searchSharedFailedLabel'), value: count(summary.failedFiles, missingCount) },
      { key: 'partial', label: t('searchSharedPartialLabel'), value: count(summary.partialFiles, missingCount) },
      { key: 'skipped', label: t('searchSharedSkippedLabel'), value: count(summary.skippedFiles, missingCount) },
      { key: 'pipelineEta', label: t('searchSharedPipelineEtaLabel'), value: pipelineEta },
      { key: 'overallEta', label: t('searchSharedOverallEtaLabel'), value: overallEta },
    ],
    etaNote: active && pipelineEta !== calculating ? t('searchSharedPipelineScope') : null,
  };
}

let nextDetailsId = 0;
const hiddenClass = 'superpower-inside-hidden';

function updateText(element: HTMLElement | null, text: string): void {
  if (element && element.textContent !== text) element.setText(text);
}

/** 고정 DOM을 재사용해 숫자·상태 갱신 동안 펼침과 키보드 포커스를 보존합니다. */
export function renderSearchIndexingProgress(
  container: HTMLElement,
  summary: SearchIndexingProgressSummary,
): void {
  const display = getSearchIndexingProgressDisplay(summary);
  let root = container.querySelector<HTMLElement>('.superpower-inside-indexing-progress');
  if (!root) {
    root = container.createDiv({ cls: 'superpower-inside-indexing-progress' });
    const header = root.createDiv({ cls: 'superpower-inside-indexing-header' });
    header.createSpan({
      cls: 'superpower-inside-indexing-headline',
      attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    const button = header.createEl('button', {
      cls: 'superpower-inside-indexing-toggle',
      attr: { type: 'button', 'aria-expanded': 'false' },
    });
    root.createDiv({ cls: 'superpower-inside-indexing-detail' });
    const stageList = root.createEl('dl', { cls: 'superpower-inside-indexing-stage' });
    const panel = root.createDiv({
      cls: `superpower-inside-indexing-details ${hiddenClass}`,
      attr: { id: `superpower-inside-indexing-details-${++nextDetailsId}` },
    });
    const list = panel.createEl('dl', { cls: 'superpower-inside-indexing-facts' });
    for (const row of [{ key: 'failureReason' }, { key: 'failureStage' }, ...display.rows.filter(row => !['failureReason', 'failureStage'].includes(row.key))]) {
      const item = (['failureReason', 'failureStage', 'stage', 'workCount', 'workTime'].includes(row.key) ? stageList : list).createDiv({
        cls: `superpower-inside-indexing-row superpower-inside-indexing-row-${row.key}`,
      });
      item.createEl('dt', { cls: `superpower-inside-indexing-label-${row.key}` });
      item.createEl('dd', { cls: `superpower-inside-indexing-value-${row.key}` });
    }
    panel.createDiv({ cls: 'superpower-inside-indexing-scope' });
    button.setAttribute('aria-controls', panel.getAttribute('id')!);
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(open));
      panel.toggleClass(hiddenClass, !open);
      updateText(button, t(open ? 'searchSharedDetailsHide' : 'searchSharedDetailsShow'));
    });
  }
  root.className = `superpower-inside-indexing-progress tone-${display.tone}`;
  updateText(root.querySelector('.superpower-inside-indexing-headline'), display.headline);
  updateText(root.querySelector('.superpower-inside-indexing-detail'), display.detail);
  const button = root.querySelector<HTMLElement>('.superpower-inside-indexing-toggle');
  updateText(
    button,
    t(
      button?.getAttribute('aria-expanded') === 'true'
        ? 'searchSharedDetailsHide'
        : 'searchSharedDetailsShow',
    ),
  );
  for (const row of display.rows) {
    updateText(root.querySelector(`.superpower-inside-indexing-label-${row.key}`), row.label);
    updateText(root.querySelector(`.superpower-inside-indexing-value-${row.key}`), row.value);
  }
  for (const key of ['failureReason', 'failureStage']) {
    const visible = display.rows.some(row => row.key === key);
    root.querySelector<HTMLElement>(`.superpower-inside-indexing-row-${key}`)?.toggleClass(hiddenClass, !visible);
    if (!visible) updateText(root.querySelector(`.superpower-inside-indexing-value-${key}`), '');
  }
  const note = root.querySelector<HTMLElement>('.superpower-inside-indexing-scope');
  updateText(note, display.etaNote ?? '');
  note?.toggleClass(hiddenClass, display.etaNote === null);
}
