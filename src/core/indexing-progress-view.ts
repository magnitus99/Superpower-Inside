import { t } from '../i18n';
import { formatLogError } from '../utils/logger';
import type {
  SearchIndexingFailureStage,
  SearchIndexingProgressSummary,
} from './indexing-progress';

export interface SearchIndexingProgressDisplay {
  headline: string;
  detail: string;
  tone: 'neutral' | 'danger';
  rows: readonly { key: string; label: string; value: string }[];
}

const numberFormat = new Intl.NumberFormat('en-US');

function count(value: number | null | undefined, fallback = t('searchSharedUnknown')): string {
  return value !== null && value !== undefined && Number.isFinite(value) && value >= 0
    ? numberFormat.format(value)
    : fallback;
}

const failureStages = {
  preparing: 'searchSharedStagePreparing',
  indexing: 'searchSharedStageIndexing',
} as const satisfies Record<SearchIndexingFailureStage, Parameters<typeof t>[0]>;

function failureStageText(stage: SearchIndexingFailureStage | null): string {
  return stage ? t(failureStages[stage]) : t('searchSharedFailureStageMissing');
}

function failureReasonText(error: string | null): string {
  return formatLogError(error?.trim() || undefined) ?? t('searchSharedFailureMissing');
}

/** 상태 밴드가 같은 실패 단계·이유를 한 줄로 보여 줄 때 씁니다. */
export function formatSearchFailureSummary(
  stage: SearchIndexingFailureStage | null,
  error: string | null,
): string {
  return `${t('searchSharedFailureStage')}: ${failureStageText(stage)} · ${t('searchSharedFailureReason')}: ${failureReasonText(error)}`;
}

/** 확인된 관측만 표시하며 진행 중인 상태를 완료로 표현하지 않습니다. */
export function getSearchIndexingProgressDisplay(
  summary: SearchIndexingProgressSummary,
): SearchIndexingProgressDisplay {
  const failed = summary.activity === 'failed';
  const headline = failed
    ? t('searchSharedFailed')
    : summary.activity === 'preparing'
      ? t('searchSharedPreparing')
      : summary.searchAvailable
        ? t('searchSharedIndexingExisting')
        : t('searchSharedFirstIndex');
  const detail = failed
    ? t('searchSharedFailedDetail')
    : summary.searchAvailable
      ? t('searchSharedServingDetail')
      : t('searchSharedUnavailableDetail');
  const completed = summary.totalFilesKnown
    ? t('searchIndexingProgressFilesValue', {
        completed: count(summary.completedFiles),
        total: count(summary.totalFiles),
      })
    : t('searchSharedUnknown');
  const remaining = summary.totalFilesKnown
    ? Math.max(0, summary.totalFiles - summary.completedFiles - summary.failedFiles)
    : null;
  return {
    headline,
    detail,
    tone: failed ? 'danger' : 'neutral',
    rows: [
      ...(failed
        ? [
            {
              key: 'failureReason',
              label: t('searchSharedFailureReason'),
              value: failureReasonText(summary.error),
            },
            {
              key: 'failureStage',
              label: t('searchSharedFailureStage'),
              value: failureStageText(summary.failureStage),
            },
          ]
        : []),
      { key: 'documents', label: t('searchSharedDocumentsLabel'), value: completed },
      {
        key: 'failed',
        label: t('searchSharedFailedLabel'),
        value: count(summary.failedFiles),
      },
      {
        key: 'remaining',
        label: t('searchSharedRemainingLabel'),
        value: remaining === null ? t('searchSharedUnknown') : count(remaining),
      },
    ],
  };
}

let nextDetailsId = 0;
const hiddenClass = 'superpower-inside-hidden';

function updateText(element: HTMLElement | null, text: string): void {
  if (element && element.textContent !== text) element.setText(text);
}

const visibleRowKeys = ['failureReason', 'failureStage', 'documents'] as const;
const detailRowKeys = ['failed', 'remaining'] as const;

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
    for (const key of visibleRowKeys) {
      const item = stageList.createDiv({
        cls: `superpower-inside-indexing-row superpower-inside-indexing-row-${key}`,
      });
      item.createEl('dt', { cls: `superpower-inside-indexing-label-${key}` });
      item.createEl('dd', { cls: `superpower-inside-indexing-value-${key}` });
    }
    const panel = root.createDiv({
      cls: `superpower-inside-indexing-details ${hiddenClass}`,
      attr: { id: `superpower-inside-indexing-details-${++nextDetailsId}` },
    });
    const list = panel.createEl('dl', { cls: 'superpower-inside-indexing-facts' });
    for (const key of detailRowKeys) {
      const item = list.createDiv({
        cls: `superpower-inside-indexing-row superpower-inside-indexing-row-${key}`,
      });
      item.createEl('dt', { cls: `superpower-inside-indexing-label-${key}` });
      item.createEl('dd', { cls: `superpower-inside-indexing-value-${key}` });
    }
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
    const visible = display.rows.some((row) => row.key === key);
    root
      .querySelector<HTMLElement>(`.superpower-inside-indexing-row-${key}`)
      ?.toggleClass(hiddenClass, !visible);
    if (!visible) updateText(root.querySelector(`.superpower-inside-indexing-value-${key}`), '');
  }
}
