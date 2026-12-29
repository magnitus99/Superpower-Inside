import { formatNumber, t } from '../../src/i18n';

// 실제 파일·모델·관측과 독립적인 화면 검수용 요약입니다.
export function createIndexingPreviewSummary(name) {
  if (
    ![
      'preparing',
      'indexing',
      'indexing-existing',
      'paused',
      'paused-existing',
      'failed',
      'failed-missing',
    ].includes(name)
  ) {
    return null;
  }
  const base = {
    activity: 'indexing',
    completedFiles: 1200,
    totalFiles: 4000,
    totalFilesKnown: true,
    failedFiles: 12,
    unreadableFiles: 3,
    searchAvailable: false,
    error: null,
    failureStage: null,
    elapsedMs: 42_000,
    etaRemainingMs: 126_000,
    etaConfidence: 'initial',
    etaReason: null,
    filesPerSecond: 3.3,
  };
  if (name === 'preparing') {
    return {
      ...base,
      activity: 'preparing',
      completedFiles: 0,
      totalFiles: 0,
      totalFilesKnown: false,
      failedFiles: 0,
      unreadableFiles: 0,
      elapsedMs: 1500,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'unknown-total',
      filesPerSecond: null,
    };
  }
  if (name === 'indexing-existing') {
    return {
      ...base,
      completedFiles: 3600,
      searchAvailable: true,
      failedFiles: 0,
      elapsedMs: 58_000,
      etaRemainingMs: 15_000,
      etaConfidence: 'recent',
      filesPerSecond: 1.2,
    };
  }
  if (name === 'paused') {
    return {
      ...base,
      activity: 'paused',
      completedFiles: 1200,
      failedFiles: 12,
      unreadableFiles: 3,
      searchAvailable: false,
      elapsedMs: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: null,
      filesPerSecond: null,
    };
  }
  if (name === 'paused-existing') {
    return {
      ...base,
      activity: 'paused',
      completedFiles: 3600,
      failedFiles: 0,
      unreadableFiles: 3,
      searchAvailable: true,
      elapsedMs: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: null,
      filesPerSecond: null,
    };
  }
  if (name === 'failed') {
    return {
      ...base,
      activity: 'failed',
      completedFiles: 1200,
      failedFiles: 37,
      error:
        'SyntheticError: PREVIEW_STORAGE_CHANNEL_CLOSED — The storage connection closed before this operation could finish.',
      failureStage: 'indexing',
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: null,
      filesPerSecond: null,
    };
  }
  if (name === 'failed-missing') {
    return {
      ...base,
      activity: 'failed',
      completedFiles: 0,
      totalFiles: 0,
      totalFilesKnown: false,
      failedFiles: 0,
      unreadableFiles: 0,
      elapsedMs: 1200,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'unknown-total',
      filesPerSecond: null,
    };
  }
  return base;
}

/** 실제 ChatView/SearchView가 만든 widget DOM을 검수합니다. 렌더러 대역을 만들지 않습니다. */
export async function checkIndexingProgress({ container, summary, update, expanded }) {
  const checks = [];
  const check = (condition, label) => {
    if (!condition) throw Error(`공유 진행 검수 실패: ${label}`);
    checks.push(label);
  };
  const root = container.querySelector('.superpower-inside-indexing-progress');
  check(!!root, '실제 view의 공통 renderer');
  const settingsRow = root.closest('.superpower-inside-rag-overview-row');
  check(
    !settingsRow ||
      root.getBoundingClientRect().width >= settingsRow.getBoundingClientRect().width - 2,
    '설정 진행 영역은 행 전체 폭 사용',
  );
  const failed = summary.activity === 'failed';
  const toneMatches = (isFailed) =>
    root.classList.contains(isFailed ? 'is-danger' : 'is-neutral') &&
    !root.classList.contains(isFailed ? 'is-neutral' : 'is-danger') &&
    !root.className.split(/\s+/u).some((name) => name.startsWith('tone-'));
  check(toneMatches(failed), '프리미티브 톤 클래스');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const luminance = (color) =>
    rgba(color)
      .slice(0, 3)
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  for (const element of root.querySelectorAll(
    '.superpower-inside-indexing-headline, dt, dd, button',
  )) {
    if (!element.getClientRects().length) continue;
    let parent = element;
    while (parent.parentElement && rgba(getComputedStyle(parent).backgroundColor)[3] === 0) {
      parent = parent.parentElement;
    }
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(getComputedStyle(parent).backgroundColor);
    const ratio =
      (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    check(ratio >= 4.5, `진행 텍스트 대비 4.5:1 (${element.className}: ${ratio.toFixed(2)})`);
  }
  const mark = root.querySelector('.superpower-inside-indexing-mark');
  check(
    mark !== null &&
      mark.getAttribute('aria-hidden') === 'true' &&
      getComputedStyle(mark).display !== 'none',
    '톤 마크와 장식 숨김',
  );
  const button = root.querySelector('button');
  const panel = root.querySelector('.superpower-inside-indexing-details');
  const headline = root.querySelector('.superpower-inside-indexing-headline');
  const values = [...root.querySelectorAll('dd')];
  check(values.length === 10, '실패 진단·문서·ETA·상세 6행');
  const visibleRows = root.querySelector('.superpower-inside-indexing-stage');
  const facts = panel.querySelector('.superpower-inside-indexing-facts');
  check(
    visibleRows?.querySelectorAll('dd').length === 4 &&
      facts?.querySelectorAll('.superpower-inside-indexing-row').length === 6,
    'meta 4행과 상세 6행 구조',
  );
  check(root.querySelector('.superpower-inside-indexing-detail') === null, '긴 설명 문단 미렌더');
  const eta = root.querySelector('.superpower-inside-indexing-value-eta');
  check(
    !!eta &&
      !!root.querySelector('.superpower-inside-indexing-label-eta') &&
      eta.textContent.trim().length > 0 &&
      !eta.closest('.superpower-inside-indexing-details'),
    '남은 시간 행 기본 표시',
  );
  const unreadable = root.querySelector('.superpower-inside-indexing-value-unreadable');
  check(
    !!unreadable &&
      !!root.querySelector('.superpower-inside-indexing-label-unreadable') &&
      unreadable.textContent === formatNumber(summary.unreadableFiles) &&
      !!unreadable.closest('.superpower-inside-indexing-details'),
    '읽을 수 없는 파일 행',
  );
  if (summary.activity === 'paused') {
    check(
      headline.textContent === t('searchSharedPaused') &&
        eta.textContent === t('searchSharedEtaPaused') &&
        root.querySelector('.superpower-inside-indexing-value-recentProgress')?.textContent ===
          t('searchSharedRecentProgressPaused') &&
        root.querySelector('.superpower-inside-indexing-value-etaBasis')?.textContent ===
          t('searchSharedEtaBasisPaused'),
      '일시정지 헤드라인·남은 시간·최근 진척',
    );
  }
  const searchRunButton = container.querySelector('.superpower-inside-search-run');
  if (summary.searchAvailable && searchRunButton) {
    check(searchRunButton.disabled === false, '검색 가능한 색인 상태에서 검색 실행 활성');
  }
  check(
    button.getAttribute('aria-expanded') === 'false' && getComputedStyle(panel).display === 'none',
    '기본 접힘',
  );
  check(
    button.getAttribute('type') === 'button' && button.getAttribute('aria-controls') === panel.id,
    'native 제어와 panel 연결',
  );
  check(button.textContent.trim() === t('searchSharedDetailsShow'), '접힘 상태 버튼 문구');
  check(
    headline.getAttribute('role') === 'status' &&
      headline.getAttribute('aria-live') === 'polite' &&
      headline.getAttribute('aria-atomic') === 'true' &&
      root.querySelectorAll('[aria-live]').length === 1,
    '헤드라인만 live',
  );
  const visibleMetaRows = [
    ...visibleRows.querySelectorAll(
      '.superpower-inside-indexing-row:not(.superpower-inside-hidden)',
    ),
  ];
  check(
    visibleRows !== null &&
      getComputedStyle(visibleRows).display.includes('flex') &&
      getComputedStyle(visibleRows).flexWrap === 'wrap' &&
      visibleMetaRows.length > 0 &&
      visibleMetaRows.every((row) => {
        const style = getComputedStyle(row);
        return style.display.includes('flex') && style.gridTemplateColumns === 'none';
      }),
    '문서·ETA meta 한 줄 행',
  );
  check(
    visibleRows.querySelectorAll('dd').length === 4 &&
      visibleRows.querySelectorAll(
        '.superpower-inside-indexing-row:not(.superpower-inside-hidden) dd',
      ).length === (failed ? 4 : 2) &&
      !visibleRows.closest('.superpower-inside-indexing-details'),
    failed ? '접혀도 실패 진단·문서·ETA 표시' : '접혀도 문서 수·ETA 표시',
  );
  const reason = root.querySelector('.superpower-inside-indexing-value-failureReason');
  const failureStage = root.querySelector('.superpower-inside-indexing-value-failureStage');
  check(
    !!reason && !!failureStage && !reason.closest('.superpower-inside-indexing-details'),
    '실패 이유와 단계는 접힘 영역 밖',
  );
  check(reason.getClientRects().length > 0 === failed, '실패에서만 실패 진단 표시');
  if (failed) {
    check(
      reason.textContent.trim().length > 0 && failureStage.textContent.trim().length > 0,
      '사유와 단계 또는 미기록 대체 문구',
    );
    if (summary.error) check(reason.textContent === summary.error, '합성 오류 사유 전달');
  }
  const documents = root.querySelector('.superpower-inside-indexing-value-documents');
  if (summary.totalFilesKnown) {
    check(
      documents.textContent ===
        `${formatNumber(summary.completedFiles)} / ${formatNumber(summary.totalFiles)}`,
      '문서 수 포맷',
    );
  } else {
    check(
      documents.textContent.trim().length > 0 && documents.textContent !== '0 / 0',
      '미상 총량을 0으로 표시하지 않음',
    );
  }
  check(!root.closest('[aria-live]'), '숫자까지 감싸는 live region 없음');
  const collapsedText = button.textContent.trim();
  button.focus();
  button.click();
  check(
    button.getAttribute('aria-expanded') === 'true' &&
      getComputedStyle(panel).display !== 'none' &&
      button.textContent.trim() === t('searchSharedDetailsHide') &&
      button.textContent.trim() !== collapsedText,
    '실제 펼침',
  );
  check(
    root.querySelector('.superpower-inside-indexing-value-failed')?.textContent ===
      formatNumber(summary.failedFiles),
    '실패 문서 수 표시',
  );
  const detailValues = [...panel.querySelectorAll('.superpower-inside-indexing-row dd')];
  check(
    detailValues.length === 6 &&
      detailValues.every((value) => value.textContent.trim().length > 0),
    '상세 6행 표시',
  );
  check(
    root.querySelector('.superpower-inside-indexing-value-elapsed')?.textContent.trim().length >
      0 &&
      root.querySelector('.superpower-inside-indexing-value-recentProgress')?.textContent.trim()
        .length > 0 &&
      root.querySelector('.superpower-inside-indexing-value-etaBasis')?.textContent.trim().length >
        0,
    '경과·최근 진척·추정 기준 상세 표시',
  );
  const before = headline.textContent;
  const mutations = [];
  const observer = new MutationObserver((records) => mutations.push(...records));
  observer.observe(headline, { childList: true, characterData: true, subtree: true });
  const changed = {
    ...summary,
    completedFiles: Math.min(summary.completedFiles + 1, summary.totalFiles),
  };
  update(changed);
  await Promise.resolve();
  check(
    root.querySelector('button') === button && document.activeElement === button,
    '수치 갱신 후 동일 button과 실제 focus',
  );
  check(button.getAttribute('aria-expanded') === 'true', '갱신 후 open 유지');
  check(
    values.every((value, index) => value === root.querySelectorAll('dd')[index]),
    '동일 dl 행 유지',
  );
  check(
    headline.textContent === before && mutations.length === 0,
    '수치 갱신 시 헤드라인 재낭독 없음',
  );
  observer.disconnect();
  update({ ...summary, activity: 'failed', error: summary.error ?? null, failureStage: null });
  check(
    root.querySelector('button') === button &&
      document.activeElement === button &&
      button.getAttribute('aria-expanded') === 'true' &&
      toneMatches(true),
    '실패 전환에도 focus와 open 유지',
  );
  check(
    getComputedStyle(root.querySelector('.superpower-inside-indexing-row-failureReason')).display !==
      'none' &&
      !root.querySelector('.superpower-inside-indexing-row-failureReason').closest(
        '.superpower-inside-indexing-details',
      ),
    '실패 전환 시 사유 기본 노출',
  );
  check(
    root.querySelector('.superpower-inside-indexing-value-failureStage')?.textContent ===
      t('searchSharedFailureStageMissing'),
    '실패 단계 미기록 대체 문구',
  );
  update(summary);
  check(toneMatches(summary.activity === 'failed'), '상태 복원 후 톤 클래스');
  for (const element of root.querySelectorAll(
    '.superpower-inside-indexing-headline, dt, dd, button',
  )) {
    check(element.scrollWidth <= element.clientWidth + 1, '좁은 폭 라벨·값 줄바꿈');
  }
  check(root.scrollWidth <= root.clientWidth + 1, '진행 표시 가로 넘침 없음');
  check(container.scrollWidth <= container.clientWidth + 1, '패널 가로 넘침 없음');
  if (!expanded) button.click();
  check(
    button.getAttribute('aria-expanded') === String(expanded) &&
      (expanded
        ? getComputedStyle(panel).display !== 'none'
        : getComputedStyle(panel).display === 'none'),
    '최종 접힘/펼침 상태',
  );
  return checks;
}
