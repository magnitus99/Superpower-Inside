import { SuperpowerInsideSettingTab } from '../../src/settings';

const defaultRagStatus = () => ({
  totalDocuments: 12,
  healthyDocuments: 12,
  missingDocuments: 0,
  staleDocuments: 0,
  unknownDocuments: 0,
  failedDocuments: 0,
  excludedDocuments: 0,
  lastCalculatedAt: Date.now(),
  updateRequiredDocuments: [],
});

/** 설정 화면 display()가 필요로 하는 최소 호스트 경계를 채웁니다. */
export function prepareSettingsPlugin(plugin) {
  plugin.saveSettings ??= async () => ({ success: true });
  plugin.saveSettingsLight ??= async () => {};
  plugin.resetPluginData ??= async () => {};
  plugin.reconnectMCP ??= async () => [];
  plugin.isRagIndexing ??= () => false;
  plugin.getRagRuntimeState ??= () => ({
    ragStatus: defaultRagStatus(),
    hasIndexer: true,
    lastInitError: null,
    lastInitSkippedReason: null,
    initRunning: false,
  });
  plugin.getLexicalIndexService ??= () => ({
    getStatus: () => ({
      state: 'ready',
      indexedDocuments: 12,
      indexedPassages: 24,
      failedDocuments: 0,
      totalCandidates: 12,
      lastError: null,
      lastInitializeMs: null,
      lastSyncMs: null,
      restoreDecision: 'none',
      snapshotBytes: null,
      deferredDocuments: 0,
    }),
    rebuild: async () => {},
  });
}

export async function mountSettingsTab({ app, plugin, params, lang, tabName = 'general' }) {
  prepareSettingsPlugin(plugin);
  const tab = new SuperpowerInsideSettingTab(app, plugin);
  const root = tab.containerEl;
  root.addClass('view-content', 'superpower-inside-settings-root');
  root.setAttribute('lang', lang);
  const host = document.createElement('div');
  host.className = 'preview-settings-host';
  host.append(root);
  document.getElementById('preview-leaf').replaceChildren(host);
  tab.display();
  if (tabName !== 'general') {
    const button = root.querySelector(`#superpower-inside-settings-tab-${tabName}`);
    if (!button) throw new Error(`설정 탭을 찾지 못했습니다: ${tabName}`);
    let clickError = null;
    const captureError = (event) => {
      clickError = event.error?.stack ?? event.message ?? 'unknown error';
    };
    window.addEventListener('error', captureError);
    button.click();
    window.removeEventListener('error', captureError);
    if (clickError) throw new Error(`설정 탭 전환 실패: ${clickError}`);
  }
  if (params.has('expanded')) {
    root
      .querySelector('.superpower-inside-provider-disclosure > .superpower-inside-settings-disclosure-button')
      ?.click();
  }
  await new Promise((done) => setTimeout(done, 160));
  return tab;
}

function parseColor(value) {
  if (!value) return null;
  const rgb = value.match(/rgba?\(([^)]+)\)/);
  if (rgb) {
    const parts = rgb[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  const srgb = value.match(/color\(srgb\s+([^)]+)\)/);
  if (srgb) {
    const parts = srgb[1]
      .split(/[\s/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return {
      r: Math.round(parts[0] * 255),
      g: Math.round(parts[1] * 255),
      b: Math.round(parts[2] * 255),
      a: parts.length > 3 ? parts[3] : 1,
    };
  }
  return null;
}

function blend(fg, bg) {
  return {
    r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
    g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
    b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
    a: 1,
  };
}

function effectiveBackground(element) {
  const layers = [];
  let current = element;
  while (current) {
    const background = parseColor(getComputedStyle(current).backgroundColor);
    if (background && background.a > 0) layers.push(background);
    if (current === document.body) break;
    current = current.parentElement;
  }
  let result = document.body.classList.contains('theme-dark')
    ? { r: 28, g: 28, b: 28, a: 1 }
    : { r: 255, g: 255, b: 255, a: 1 };
  for (let index = layers.length - 1; index >= 0; index--) {
    result = blend(layers[index], result);
  }
  return result;
}

function luminance(color) {
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastRatio(foreground, background) {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function auditContrast(root) {
  const failures = [];
  const seen = new Set();
  for (const element of root.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'OPTION', 'SVG', 'PATH'].includes(element.tagName)) continue;
    if (
      element.closest(
        '[hidden], [disabled], .is-collapsed, .superpower-inside-hidden, [aria-hidden="true"]',
      )
    )
      continue;
    const hasText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (!hasText) continue;
    const style = getComputedStyle(element);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0 ||
      element.getClientRects().length === 0
    )
      continue;
    const foreground = parseColor(style.color);
    if (!foreground) continue;
    const background = effectiveBackground(element);
    const resolvedForeground = blend(foreground, background);
    const ratio = contrastRatio(resolvedForeground, background);
    const fontSize = Number.parseFloat(style.fontSize);
    const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;
    const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const required = large ? 3 : 4.5;
    if (ratio >= required) continue;
    const text = element.textContent?.trim().replace(/\s+/g, ' ') ?? '';
    const key = `${element.className}|${text}|${style.color}`;
    if (seen.has(key)) continue;
    seen.add(key);
    failures.push({
      text: text.slice(0, 60),
      className: typeof element.className === 'string' ? element.className : element.tagName,
      color: style.color,
      background: `rgb(${background.r}, ${background.g}, ${background.b})`,
      ratio: Number(ratio.toFixed(2)),
      required,
    });
  }
  return failures.slice(0, 12);
}

export async function checkSettingsScreen({ root, tabName, params }) {
  const checks = [];
  const check = (condition, name) => {
    if (!condition) throw new Error(`설정 화면 검수 실패: ${name}`);
    checks.push(name);
  };

  check(Boolean(root.classList.contains('superpower-inside-settings-root')), '설정 루트');
  const heading = root.querySelector('.superpower-inside-settings-heading');
  check(Boolean(heading), '설정 제목 행');
  const saveState = root.querySelector('.superpower-inside-settings-save-state');
  check(Boolean(saveState?.getAttribute('data-save-state')), '저장 상태');
  check((saveState?.textContent ?? '').trim().length > 0, '저장 상태 문구');

  const tabs = [...root.querySelectorAll('.superpower-inside-settings-tab')];
  check(tabs.length === 5, '설정 탭 5개');
  const activeTab = tabs.find((tab) => tab.classList.contains('is-active'));
  check(activeTab?.id === `superpower-inside-settings-tab-${tabName}`, '활성 설정 탭');
  check(activeTab?.getAttribute('aria-selected') === 'true', '활성 탭 선택 상태');
  const visiblePanels = [...root.querySelectorAll('.superpower-inside-settings-tab-content')].filter(
    (panel) => !panel.hidden,
  );
  check(visiblePanels.length === 1, '단일 활성 패널');
  check(
    tabs.every((tab) => {
      const controls = tab.getAttribute('aria-controls');
      return Boolean(controls) && Boolean(root.querySelector(`#${CSS.escape(controls)}`));
    }),
    '탭과 패널 연결',
  );

  const band = root.querySelector('.superpower-inside-settings-band');
  check(Boolean(band), '상태 밴드');
  check(Boolean(band?.querySelector('.superpower-inside-settings-band-mark')), '상태 마크');
  check(
    (band?.querySelector('.superpower-inside-settings-band-headline')?.textContent ?? '').trim()
      .length > 0,
    '상태 헤드라인',
  );

  const sectionIcons = root.querySelectorAll(
    '.superpower-inside-settings-section-icon svg, .superpower-inside-settings-section-action svg',
  );
  check(sectionIcons.length > 0, '섹션 아이콘·헤더 액션');

  if (tabName === 'providers') {
    const rows = root.querySelectorAll('.superpower-inside-provider-disclosure');
    if (rows.length > 0) {
      check(
        [...rows].every((row) => {
          const button = row.querySelector('.superpower-inside-settings-disclosure-button');
          return (
            Boolean(button?.querySelector('.superpower-inside-provider-title-name')) &&
            Boolean(button?.querySelector('.superpower-inside-provider-quota')) &&
            Boolean(button?.querySelector('.superpower-inside-provider-disclosure-status')) &&
            Boolean(button?.querySelector('.superpower-inside-settings-disclosure-icon'))
          );
        }),
        '연결 행 구성',
      );
      if (params.has('expanded')) {
        check(
          Boolean(root.querySelector('.superpower-inside-provider-disclosure.is-open')),
          '펼친 연결',
        );
      }
    }
  }

  const failures = auditContrast(root);
  check(
    failures.length === 0,
    `텍스트 대비 ${failures.length}건${failures.length > 0 ? ` · ${describeContrastFailures(failures)}` : ''}`,
  );
  check(root.scrollWidth <= root.clientWidth + 1, '설정 가로 넘침 없음');

  const disclosureButton = [...root.querySelectorAll('.superpower-inside-settings-disclosure-button')].find(
    (button) =>
      !button.closest('.superpower-inside-provider-disclosure') &&
      button.getClientRects().length > 0 &&
      !button.closest('.is-collapsed'),
  );
  if (disclosureButton) {
    const contentId = disclosureButton.getAttribute('aria-controls');
    const content = contentId ? root.querySelector(`#${CSS.escape(contentId)}`) : null;
    disclosureButton.click();
    check(disclosureButton.getAttribute('aria-expanded') === 'true', '펼침 상태');
    if (content) {
      check(!content.classList.contains('is-collapsed'), '펼친 내용 표시');
      if (params.has('reducedMotion')) {
        check(
          getComputedStyle(content).animationName === 'none',
          '동작 줄이기 펼침 모션',
        );
      }
    }
    disclosureButton.click();
    check(disclosureButton.getAttribute('aria-expanded') === 'false', '접힘 상태');
  }

  if (params.has('reducedMotion')) {
    check(window.matchMedia('(prefers-reduced-motion: reduce)').matches, '동작 줄이기 환경');
  }

  if (activeTab) {
    activeTab.focus();
    activeTab.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    const nextActive = tabs.find((tab) => tab.classList.contains('is-active'));
    check(nextActive !== activeTab && nextActive?.getAttribute('aria-selected') === 'true', '탭 방향키 이동');
    activeTab.click();
    check(activeTab.classList.contains('is-active'), '탭 복귀');
    tabs.forEach((tab) => tab.blur());
  }

  return checks;
}

export function describeContrastFailures(failures) {
  return failures
    .map(
      (failure) =>
        `${failure.text} (${failure.className}) ${failure.ratio}:1 < ${failure.required}:1 on ${failure.background}`,
    )
    .join('; ');
}
