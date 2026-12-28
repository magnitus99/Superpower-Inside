import { describe, expect, it } from 'vitest';
import {
  PREVIEW_CASES,
  chromeCandidates,
  findChrome,
  parsePreviewResult,
} from './preview-verify.mjs';
import { selectPreviewCases } from './obsidian-preview/scenarios.mjs';

import { createIndexingPreviewSummary } from './obsidian-preview/progress.mjs';

describe('헤드리스 Chrome 검수', () => {
  it('실패 사유가 있는 화면과 미기록 화면을 별개로 검수한다', () => {
    expect(createIndexingPreviewSummary('failed')).toMatchObject({
      activity: 'failed',
      error: expect.any(String),
      failureStage: 'indexing',
    });
    expect(createIndexingPreviewSummary('failed-missing')).toMatchObject({
      activity: 'failed',
      error: null,
      failureStage: null,
    });
  });
  it('고정 뷰포트·테마·빈/오류 상태와 전체 설정 화면을 포함한다', () => {
    const names = PREVIEW_CASES.map((scenario) => scenario.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'settings-index-ready-light',
        'settings-index-ready-dark-narrow',
        'settings-index-pending-light',
        'settings-index-pending-dark-narrow-en',
        'settings-update-pending',
        'settings-update-failure',
        'settings-general-light',
        'settings-general-dark-narrow',
        'settings-general-zoom',
        'settings-providers-light',
        'settings-providers-expanded-dark',
        'settings-providers-empty-narrow',
        'settings-chat-light',
        'settings-chat-dark-narrow',
        'settings-mcp-light',
        'settings-mcp-dark-narrow',
        'settings-reduced-motion',
        'settings-scope-light',
        'settings-scope-dark-narrow',
        'settings-scope-zoom',
        'provider-picker-light',
        'provider-picker-dark-narrow',
        'quota-parity-settings-light',
        'quota-parity-settings-dark-narrow',
        'chat-error-dark',
        'chat-running-light',
        'chat-partial-dark',
        'chat-cancelled-light',
        'chat-blocked-dark-narrow',
        'quota-parity-chat-en-dark-narrow',
      ]),
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'progress-chat-preparing',
        'progress-chat-indexing',
        'progress-chat-indexing-existing',
        'progress-search-indexing-existing',
        'progress-chat-paused',
        'progress-chat-paused-existing-en',
        'progress-search-paused-existing',
        'progress-chat-failed',
        'progress-failed-missing-en',
      ]),
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'settings-index-paused-light',
        'settings-index-paused-dark-narrow-en',
        'settings-index-unreadable-light',
        'settings-index-unreadable-modal-dark-en',
        'settings-index-indexing-unreadable-light',
        'settings-index-indexing-unreadable-serving-en',
        'settings-index-indexing-unreadable-dark-narrow-en',
        'settings-index-indexing-unreadable-serving-light-narrow',
        'settings-index-indexing-unreadable-light-420',
        'settings-index-indexing-unreadable-serving-dark-520',
        'settings-index-indexing-unreadable-serving-zoom-en',
      ]),
    );
    const indexingUnreadable = PREVIEW_CASES.filter((scenario) =>
      scenario.query.includes('settingsIndex=indexing-unreadable'),
    );
    const wideIndexingUnreadable = indexingUnreadable.filter(
      (scenario) => scenario.width > 520,
    );
    expect(wideIndexingUnreadable.some((scenario) => scenario.width >= 800)).toBe(true);
    expect(
      wideIndexingUnreadable.some((scenario) => scenario.width > 520 && scenario.width <= 640),
    ).toBe(true);
    expect(wideIndexingUnreadable.some((scenario) => scenario.query.includes('lang=en'))).toBe(
      true,
    );
    expect(
      wideIndexingUnreadable.some((scenario) =>
        scenario.query.includes('settingsIndex=indexing-unreadable-serving'),
      ),
    ).toBe(true);
    expect(wideIndexingUnreadable.some((scenario) => scenario.query.includes('theme=light'))).toBe(
      true,
    );
    const narrowIndexingUnreadable = indexingUnreadable.filter(
      (scenario) => scenario.width <= 520,
    );
    expect(narrowIndexingUnreadable.map((scenario) => scenario.width).sort((a, b) => a - b)).toEqual(
      expect.arrayContaining([320, 360, 420, 520]),
    );
    expect(narrowIndexingUnreadable.some((scenario) => scenario.query.includes('lang=en'))).toBe(
      true,
    );
    expect(narrowIndexingUnreadable.some((scenario) => !scenario.query.includes('lang=en'))).toBe(
      true,
    );
    expect(narrowIndexingUnreadable.some((scenario) => scenario.query.includes('theme=dark'))).toBe(
      true,
    );
    expect(narrowIndexingUnreadable.some((scenario) => scenario.query.includes('theme=light'))).toBe(
      true,
    );
    expect(
      narrowIndexingUnreadable.some((scenario) =>
        scenario.query.includes('settingsIndex=indexing-unreadable-serving'),
      ),
    ).toBe(true);
    expect(indexingUnreadable.some((scenario) => scenario.query.includes('zoom=2'))).toBe(true);
    expect(names).toEqual(
      expect.arrayContaining([
        'search-light-narrow',
        'search-dark-medium',
        'search-empty-dark',
        'search-light-320',
        'search-filters-light-narrow',
        'search-diagnostics-dark',
        'search-failed-dark',
        'search-stale-light',
        'search-other-dark-narrow',
        'search-unavailable-light',
        'search-zoom-light',
        'search-reduced-motion-dark',
      ]),
    );
    expect(names).not.toEqual(
      expect.arrayContaining([
        'progress-all-opening',
        'restore-history-chat',
        'progress-chat-user-paused',
      ]),
    );
    expect(PREVIEW_CASES.every((scenario) => scenario.query.includes('check'))).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.width <= 360)).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.width >= 800)).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.query.includes('theme=dark'))).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.query.includes('theme=light'))).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.query.includes('lang=en'))).toBe(true);
    expect(PREVIEW_CASES.some((scenario) => scenario.reducedMotion === true)).toBe(true);
  });

  it('--only 필터는 정확한 이름이나 접두사로 시나리오를 고른다', () => {
    const cases = [
      { name: 'settings-general-light' },
      { name: 'settings-providers-light' },
      { name: 'chat-light-narrow' },
    ];
    expect(selectPreviewCases(cases, ['--only', 'settings-']).map((item) => item.name)).toEqual([
      'settings-general-light',
      'settings-providers-light',
    ]);
    expect(
      selectPreviewCases(cases, ['--only=settings-general-light,chat-light-narrow']).map(
        (item) => item.name,
      ),
    ).toEqual(['settings-general-light', 'chat-light-narrow']);
    expect(selectPreviewCases(cases, [])).toHaveLength(3);
    expect(selectPreviewCases(cases, ['--only', 'missing-'])).toEqual([]);
  });

  it('도달할 수 없는 복원·일시 중지 상태는 더 이상 fixture로 만들지 않는다', () => {
    expect(createIndexingPreviewSummary('restore-failed')).toBeNull();
    expect(createIndexingPreviewSummary('restore-history')).toBeNull();
    expect(createIndexingPreviewSummary('restore-required')).toBeNull();
    expect(createIndexingPreviewSummary('restore-progress')).toBeNull();
    expect(createIndexingPreviewSummary('user-paused')).toBeNull();
    expect(createIndexingPreviewSummary('performance-paused')).toBeNull();
    expect(createIndexingPreviewSummary('indexing-existing')).toMatchObject({
      activity: 'indexing',
      searchAvailable: true,
      totalFilesKnown: true,
    });
  });

  it('플랫폼별 Chrome 후보와 실행 파일 선택을 분리한다', () => {
    expect(
      chromeCandidates({
        platform: 'darwin',
        environment: { CHROME_PATH: '/custom/chrome' },
      }),
    ).toEqual([
      '/custom/chrome',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]);
    const candidates = ['/missing/chrome', 'google-chrome'];
    expect(
      findChrome(candidates, {
        exists: (path) => path === '/missing/chrome',
        which: () => false,
      }),
    ).toBe('/missing/chrome');
    expect(
      findChrome(candidates, {
        exists: () => false,
        which: (command) => command === 'google-chrome',
      }),
    ).toBe('google-chrome');
    expect(findChrome(candidates, { exists: () => false, which: () => false })).toBeNull();
  });

  it('DOM의 검수 상태·텍스트·metrics를 읽고 실패·누락을 성공으로 처리하지 않는다', () => {
    expect(
      parsePreviewResult(
        '<div id="preview-result" data-failed="false" data-metrics="{&quot;viewport&quot;:800}">기본 스타일·호스트 8개 통과</div>',
      ),
    ).toEqual({
      failed: false,
      text: '기본 스타일·호스트 8개 통과',
      metrics: { viewport: 800 },
    });
    expect(
      parsePreviewResult('<div data-failed="true" id="preview-result">검수 실패</div>').failed,
    ).toBe(true);
    expect(parsePreviewResult('<div id="preview-result">실행 중</div>').failed).toBe(true);
    expect(parsePreviewResult('<div>결과 없음</div>').failed).toBe(true);
  });
});
