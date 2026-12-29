import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { formatNumber, setLanguage, t } from '../../src/i18n';
import { getSearchIndexingProgressDisplay } from '../../src/core/indexing-progress-view';
import { createIndexingPreviewSummary } from './progress.mjs';

afterEach(() => setLanguage('ko'));

describe('합성 lexical 진행 fixture', () => {
  it.each([
    'preparing',
    'indexing',
    'indexing-existing',
    'paused',
    'paused-existing',
    'failed',
    'failed-missing',
  ])('%s는 실제 호스트 필드만 전달한다', (name) => {
    const summary = createIndexingPreviewSummary(name);
    expect(summary).not.toBeNull();
    expect(Object.keys(summary).sort()).toEqual([
      'activity',
      'completedFiles',
      'elapsedMs',
      'error',
      'etaConfidence',
      'etaReason',
      'etaRemainingMs',
      'failedFiles',
      'failureStage',
      'filesPerSecond',
      'searchAvailable',
      'totalFiles',
      'totalFilesKnown',
      'unreadableFiles',
    ]);
    expect(summary.completedFiles).toBeLessThanOrEqual(summary.totalFiles);
    expect(summary).not.toHaveProperty('work');
    expect(summary).not.toHaveProperty('currentFile');
  });
  it('도달할 수 없는 레거시 상태 이름은 fixture를 만들지 않는다', () => {
    for (const name of [
      'opening',
      'legacy-restore',
      'snapshot-bytes',
      'model-init',
      'verifying',
      'publication-waiting',
      'stalled',
      'serving',
      'settling',
      'partial',
      'user-paused',
      'performance-paused',
      'restore-failed',
      'restore-history',
      'restore-required',
      'restore-progress',
    ]) {
      expect(createIndexingPreviewSummary(name)).toBeNull();
    }
    expect(createIndexingPreviewSummary(null)).toBeNull();
  });
  it('실제 entry의 snapshot 연결은 오류·준비·기존 색인 상태 전환을 반영한다', () => {
    const source = readFileSync(new URL('./entry.mjs', import.meta.url), 'utf8');
    const begin = source.indexOf('  if (progressSummary) plugin.getSearchStatusSnapshot');
    const end = source.indexOf('\n  const quotaPreview', begin);
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    let current = createIndexingPreviewSummary('indexing-existing');
    const plugin = {};
    const host = {
      getSearchStatusSnapshot: () => ({
        readiness: current
          ? current.activity === 'failed'
            ? 'degraded'
            : current.searchAvailable
              ? 'ready'
              : 'preparing'
          : 'preparing',
        indexing: current,
      }),
    };
    const readSnapshot = new Function(
      'plugin',
      'searchHost',
      'readSummary',
      `let progressSummary = readSummary(); ${source.slice(begin, end)}; return () => { progressSummary = readSummary(); return plugin.getSearchStatusSnapshot(); };`,
    )(plugin, host, () => current);
    expect(readSnapshot()).toMatchObject({ readiness: 'ready', indexing: current });
    current = null;
    expect(readSnapshot()).toMatchObject({ readiness: 'preparing', indexing: null });
    current = createIndexingPreviewSummary('failed');
    expect(readSnapshot()).toMatchObject({ readiness: 'degraded', indexing: current });
    current = createIndexingPreviewSummary('preparing');
    expect(readSnapshot()).toMatchObject({ readiness: 'preparing', indexing: current });
    current = createIndexingPreviewSummary('paused');
    expect(readSnapshot()).toMatchObject({ readiness: 'preparing', indexing: current });
    current = createIndexingPreviewSummary('paused-existing');
    expect(readSnapshot()).toMatchObject({ readiness: 'ready', indexing: current });
  });
  it('preparing은 총량 미확인을 유지하고 기존 색인 사용 가능 상태를 구분한다', () => {
    expect(createIndexingPreviewSummary('ready')).toBeNull();
    expect(createIndexingPreviewSummary('preparing')).toMatchObject({
      activity: 'preparing',
      totalFilesKnown: false,
      completedFiles: 0,
      totalFiles: 0,
      searchAvailable: false,
      etaReason: 'unknown-total',
      etaRemainingMs: null,
    });
    expect(createIndexingPreviewSummary('indexing')).toMatchObject({
      activity: 'indexing',
      totalFilesKnown: true,
      etaReason: null,
      etaConfidence: 'initial',
    });
    expect(createIndexingPreviewSummary('indexing-existing')).toMatchObject({
      activity: 'indexing',
      totalFilesKnown: true,
      searchAvailable: true,
      etaConfidence: 'recent',
    });
    expect(createIndexingPreviewSummary('paused')).toMatchObject({
      activity: 'paused',
      searchAvailable: false,
      etaRemainingMs: null,
      filesPerSecond: null,
    });
    expect(createIndexingPreviewSummary('paused-existing')).toMatchObject({
      activity: 'paused',
      searchAvailable: true,
      etaRemainingMs: null,
      filesPerSecond: null,
    });
  });
  it('모든 미리보기 fixture가 공용 compact 표시의 톤·행·숫자 계약을 만든다', () => {
    setLanguage('en');
    for (const name of [
      'preparing',
      'indexing',
      'indexing-existing',
      'paused',
      'paused-existing',
      'failed',
      'failed-missing',
    ]) {
      const summary = createIndexingPreviewSummary(name);
      const display = getSearchIndexingProgressDisplay(summary);
      const failed = summary.activity === 'failed';
      const paused = summary.activity === 'paused';
      expect(display.tone).toBe(failed ? 'danger' : 'neutral');
      expect(display.headline).toBe(
        failed
          ? t('searchSharedFailed')
          : paused
            ? t('searchSharedPaused')
            : summary.activity === 'preparing'
              ? t('searchSharedPreparing')
              : summary.searchAvailable
                ? t('searchSharedIndexingExisting')
                : t('searchSharedFirstIndex'),
      );
      expect(display.rows.some((row) => row.key === 'documents')).toBe(true);
      expect(display.rows.some((row) => row.key === 'eta')).toBe(true);
      expect(display.rows.find((row) => row.key === 'unreadable')?.value).toBe(
        formatNumber(summary.unreadableFiles),
      );
      expect(display.rows.filter((row) => row.key === 'failureReason')).toHaveLength(
        failed ? 1 : 0,
      );
      expect(display.rows.filter((row) => row.key === 'failureStage')).toHaveLength(
        failed ? 1 : 0,
      );
      if (paused) {
        expect(display.rows.find((row) => row.key === 'eta')?.value).toBe(
          t('searchSharedEtaPaused'),
        );
        expect(display.rows.find((row) => row.key === 'recentProgress')?.value).toBe(
          t('searchSharedRecentProgressPaused'),
        );
      }
      const documents = display.rows.find((row) => row.key === 'documents')?.value;
      if (summary.totalFilesKnown) {
        expect(documents).toBe(
          `${formatNumber(summary.completedFiles)} / ${formatNumber(summary.totalFiles)}`,
        );
      } else {
        expect(documents).toBe(t('searchSharedUnknown'));
        expect(documents).not.toBe('0 / 0');
      }
      if (failed) {
        expect(display.rows.find((row) => row.key === 'failureReason')?.value).toBe(
          summary.error ?? t('searchSharedFailureMissing'),
        );
        expect(display.rows.find((row) => row.key === 'failureStage')?.value).toBe(
          summary.failureStage ? t('searchSharedStageIndexing') : t('searchSharedFailureStageMissing'),
        );
      }
    }
  });
});
