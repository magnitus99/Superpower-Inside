import { SuperpowerInsideSettingTab } from '../../src/settings';
import { t } from '../../src/i18n';

const defaultSearchStatus = () => ({
  totalCandidates: 12,
  indexedDocuments: 12,
  failedDocuments: 0,
  unreadableDocuments: 0,
  deferredDocuments: 0,
  lastError: null,
  lastErrorStage: null,
  lastCalculatedAt: Date.now(),
});

/** 설정 화면 display()가 필요로 하는 최소 호스트 경계를 채웁니다. */
export function prepareSettingsPlugin(plugin) {
  plugin.saveSettings ??= async () => ({ success: true });
  plugin.saveSettingsLight ??= async () => {};
  plugin.resetPluginData ??= async () => {};
  plugin.reconnectMCP ??= async () => [];
  plugin.isSearchIndexing ??= () => false;
  plugin.isSearchIndexingPaused ??= () => false;
  plugin.pauseSearchIndexing ??= () => false;
  plugin.resumeSearchIndexing ??= () => false;
  plugin.getUnreadableIndexDocuments ??= () => [];
  plugin.getSearchRuntimeState ??= () => ({
    searchStatus: defaultSearchStatus(),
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
      unreadableDocuments: 0,
      totalCandidates: 12,
      lastError: null,
      lastErrorStage: null,
      lastInitializeMs: null,
      lastSyncMs: null,
      restoreDecision: 'none',
      snapshotBytes: null,
      deferredDocuments: 0,
      paused: false,
      active: false,
    }),
    syncNow: async () => {},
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
    const button = root.querySelector(
      `.superpower-inside-tabs > button.superpower-inside-tab#superpower-inside-settings-tab-${tabName}`,
    );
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
      .querySelector('.superpower-inside-provider-disclosure > .superpower-inside-disclosure-button')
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

  const tablist = root.querySelector('.superpower-inside-tabs');
  check(tablist?.getAttribute('role') === 'tablist', '설정 탭 목록');
  const tabs = [...root.querySelectorAll('.superpower-inside-tab')];
  check(tabs.length === 5, '설정 탭 5개');
  check(
    tabs.every(
      (tab) =>
        tab.getAttribute('role') === 'tab' &&
        Boolean(tab.getAttribute('aria-controls')) &&
        tab.getAttribute('aria-selected') !== null,
    ),
    '설정 탭 역할·연결',
  );
  const activeTab = tabs.find((tab) => tab.classList.contains('is-active'));
  check(activeTab?.id === `superpower-inside-settings-tab-${tabName}`, '활성 설정 탭');
  check(activeTab?.getAttribute('aria-selected') === 'true', '활성 탭 선택 상태');
  const panels = [...root.querySelectorAll('.superpower-inside-tab-panel')];
  const visiblePanels = panels.filter((panel) => !panel.hidden);
  check(panels.length === 5 && visiblePanels.length === 1, '단일 활성 패널');
  const activePanel = visiblePanels[0];
  check(
    activePanel?.classList.contains('is-active') &&
      activePanel?.id === activeTab?.getAttribute('aria-controls') &&
      activePanel?.getAttribute('role') === 'tabpanel',
    '활성 패널 연결',
  );
  check(
    tabs.every((tab) => {
      const controls = tab.getAttribute('aria-controls');
      return Boolean(controls) && Boolean(root.querySelector(`#${CSS.escape(controls)}`));
    }),
    '탭과 패널 연결',
  );

  const band = root.querySelector('.superpower-inside-status-band');
  check(Boolean(band), '상태 밴드');
  check(Boolean(band?.querySelector('.superpower-inside-status-band-mark')), '상태 마크');
  check(
    ['neutral', 'success', 'warning', 'danger'].filter((tone) =>
      band?.classList.contains(`is-${tone}`),
    ).length === 1,
    '상태 밴드 톤',
  );
  check(
    (band?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '').trim()
      .length > 0,
    '상태 헤드라인',
  );

  const sectionIcons = root.querySelectorAll(
    '.superpower-inside-section-icon svg, .superpower-inside-section-action .superpower-inside-icon-button svg',
  );
  check(sectionIcons.length > 0, '섹션 아이콘·헤더 액션');
  const sectionActions = [
    ...root.querySelectorAll('.superpower-inside-section-action .superpower-inside-icon-button'),
  ];
  if (sectionActions.length > 0) {
    check(
      sectionActions.every(
        (button) =>
          Boolean(button.getAttribute('aria-label')) && Boolean(button.querySelector('svg')),
      ),
      '섹션 헤더 아이콘 버튼',
    );
  }

  if (tabName === 'general') {
    const workspace = root.querySelector(
      '.superpower-inside-tab-panel.is-active .superpower-inside-settings-workspace',
    );
    check(Boolean(workspace), '일반 작업 영역');
    const sectionTitles = [...root.querySelectorAll(
      '.superpower-inside-tab-panel.is-active .superpower-inside-section-title',
    )].map((title) => title.textContent?.trim() ?? '');
    check(sectionTitles.includes(t('generalBasicsTitle')), '기본 설정 섹션');
    check(!sectionTitles.includes(t('generalDiagnosticsTitle')), '별도 진단 섹션 없음');
    const basicsRows = root.querySelectorAll(
      '.superpower-inside-general-basics-section .setting-item',
    );
    check(basicsRows.length === 3, '기본 설정 3행');
    const band = root.querySelector(
      '.superpower-inside-general-status-section .superpower-inside-status-band',
    );
    check(Boolean(band), '일반 상태 밴드');
    check(
      Boolean(
        band?.querySelector(
          '.superpower-inside-status-band-extra .superpower-inside-disclosure-button',
        ),
      ),
      '일반 상세 disclosure',
    );
    const advanced = root.querySelector('.superpower-inside-general-advanced-section');
    check(Boolean(advanced), '고급 및 복구 섹션');
    const advancedTitles = [...(advanced?.querySelectorAll(
      '.superpower-inside-disclosure-title',
    ) ?? [])].map((title) => title.textContent?.trim() ?? '');
    check(
      advancedTitles.includes(t('generalDiagnosticsDisclosureTitle')),
      '진단 도구 접힘 통합',
    );
    check(
      advancedTitles.includes(t('generalAutoSaveDisclosureTitle')),
      '저장 세부 설정 접힘',
    );
    check(
      advancedTitles.includes(t('pluginDataResetTitle')),
      '플러그인 데이터 초기화 접힘',
    );
    check(
      Boolean(advanced?.querySelector('.superpower-inside-disclosure-button.is-danger')),
      '초기화 위험 표시',
    );
  }

  if (tabName === 'rag') {
    const activePanel = root.querySelector('.superpower-inside-tab-panel.is-active');
    check(
      Boolean(activePanel?.querySelector('.superpower-inside-search-settings-workspace')),
      '검색 설정 작업 영역',
    );
    check(
      activePanel?.querySelectorAll('.superpower-inside-status-band').length === 1,
      '검색 상태 밴드 하나',
    );
    const searchSections = [
      ...(activePanel?.querySelectorAll('.superpower-inside-search-settings-section') ?? []),
    ];
    check(searchSections.length === 1, '단일 검색 설정 섹션');
    const searchSection = searchSections[0];
    check(
      searchSection?.querySelector('.superpower-inside-section-title')?.textContent?.trim() ===
        t('searchFoundationTitle'),
      '검색 설정 섹션 제목',
    );
    check(
      Boolean(searchSection?.querySelector('.superpower-inside-section-icon svg')),
      '검색 설정 섹션 아이콘',
    );
    check(
      !searchSection?.querySelector('.superpower-inside-section-description'),
      '자명한 섹션 설명 없음',
    );
    const scopeRoot = searchSection?.querySelector('.superpower-inside-search-scope');
    const scopeButton = scopeRoot?.querySelector('.superpower-inside-disclosure-button');
    check(
      Boolean(scopeButton) &&
        (scopeButton?.textContent ?? '').includes(t('settingsScopeSummary')) &&
        scopeButton?.getAttribute('aria-expanded') === 'false',
      '범위와 제외 disclosure',
    );
    const scopePanelId = scopeButton?.getAttribute('aria-controls') ?? '';
    const scopePanel = scopePanelId
      ? searchSection?.querySelector(`#${CSS.escape(scopePanelId)}`)
      : null;
    check(
      Boolean(scopePanel) &&
        scopePanel?.classList.contains('superpower-inside-search-scope-panel') &&
        scopePanel?.classList.contains('is-collapsed'),
      '범위와 제외 패널 연결·기본 접힘',
    );
    check(
      !activePanel?.querySelector('[class*="superpower-inside-rag-"]'),
      '레거시 검색 설정 클래스 없음',
    );
    check(
      activePanel?.querySelectorAll('.setting-item').length === 0,
      '검색 탭 프리미티브 행 사용',
    );
  }

  if (tabName === 'mcp') {
    const statusBody = root.querySelector('.superpower-inside-mcp-status');
    check(Boolean(statusBody), 'MCP 상태 영역');
    const mcpBand = statusBody?.querySelector('.superpower-inside-status-band');
    check(Boolean(mcpBand), 'MCP 상태 밴드');
    check(
      (mcpBand?.querySelector('.superpower-inside-status-band-meta')?.textContent ?? '').includes(
        '/',
      ),
      'MCP 연결 수 메타',
    );
    const reconnect = mcpBand?.querySelector(
      '.superpower-inside-status-band-action .superpower-inside-button',
    );
    check(
      Boolean(reconnect) &&
        reconnect?.getAttribute('aria-label') === t('mcpReconnect') &&
        reconnect?.getAttribute('type') === 'button' &&
        Boolean(reconnect?.querySelector('svg')),
      'MCP 재연결 행동',
    );
    check(
      statusBody?.querySelectorAll('.superpower-inside-row-list, .superpower-inside-row').length ===
        0,
      'MCP 상태 목록 중복 없음',
    );

    const mcpSections = [
      ...root.querySelectorAll('.superpower-inside-mcp-settings-workspace > .superpower-inside-section'),
    ];
    const sectionTitles = mcpSections.map(
      (section) => section.querySelector('.superpower-inside-section-title')?.textContent?.trim() ?? '',
    );
    check(
      sectionTitles.includes(t('mcpServersSectionTitle')) &&
        sectionTitles.includes(t('mcpAdvancedSectionTitle')) &&
        !sectionTitles.includes(t('mcpEnvironmentSectionTitle')),
      'MCP 서버·고급 섹션 통합',
    );
    const serversSection = mcpSections.find(
      (section) =>
        section.querySelector('.superpower-inside-section-title')?.textContent?.trim() ===
        t('mcpServersSectionTitle'),
    );
    const addButton = serversSection?.querySelector(
      '.superpower-inside-section-action .superpower-inside-icon-button',
    );
    check(
      Boolean(addButton) &&
        addButton?.getAttribute('aria-label') === t('settingsAddServer') &&
        addButton?.getAttribute('title') === t('settingsAddServer') &&
        Boolean(addButton?.querySelector('svg')),
      'MCP 서버 추가 헤더 행동',
    );
    const addCandidates = [...root.querySelectorAll('button')].filter(
      (button) =>
        button.getAttribute('aria-label') === t('settingsAddServer') ||
        (button.textContent ?? '').trim() === t('settingsAddServer'),
    );
    check(addCandidates.length === 1, 'MCP 서버 추가 버튼 중복 없음');

    const serverRows = [...(serversSection?.querySelectorAll('.superpower-inside-list-row') ?? [])];
    check(serverRows.length >= 1, 'MCP 서버 목록 행');
    check(
      serverRows.every((row) => {
        const main = row.querySelector('.superpower-inside-list-row-main');
        const title = main?.querySelector('.superpower-inside-list-row-title')?.textContent?.trim();
        const subtitle = main
          ?.querySelector('.superpower-inside-list-row-subtitle')
          ?.textContent?.trim();
        const trailing = row.querySelector('.superpower-inside-list-row-trailing');
        const buttons = [
          ...row.querySelectorAll(
            '.superpower-inside-list-row-actions .superpower-inside-icon-button',
          ),
        ];
        return (
          main?.tagName === 'DIV' &&
          !main.querySelector('button') &&
          Boolean(title) &&
          Boolean(subtitle) &&
          Boolean(trailing?.textContent?.trim()) &&
          trailing?.classList.contains('superpower-inside-list-row-status') === true &&
          ['neutral', 'success', 'warning', 'danger'].filter((tone) =>
            row.classList.contains(`is-${tone}`),
          ).length === 1 &&
          buttons.length === 2 &&
          buttons.every(
            (button) =>
              Boolean(button.getAttribute('aria-label')) &&
              Boolean(button.getAttribute('title')) &&
              Boolean(button.querySelector('svg')),
          ) &&
          buttons.some(
            (button) =>
              button.getAttribute('aria-label') === t('settingsEditServerNamed', { name: title }),
          ) &&
          buttons.some(
            (button) =>
              button.getAttribute('aria-label') === t('settingsDeleteServerNamed', { name: title }),
          )
        );
      }),
      'MCP 서버 행·독립 제어',
    );
    check(
      !(root.textContent ?? '').includes(t('settingsMcpApplied')),
      'MCP 적용 자명 문구 없음',
    );

    const advanced = mcpSections.find(
      (section) =>
        section.querySelector('.superpower-inside-section-title')?.textContent?.trim() ===
        t('mcpAdvancedSectionTitle'),
    );
    check(Boolean(advanced), 'MCP 고급 섹션');
    const advancedTitles = [...(advanced?.querySelectorAll('.superpower-inside-disclosure-title') ?? [])].map(
      (title) => title.textContent?.trim() ?? '',
    );
    check(
      advancedTitles.includes(t('settingsMcpJsonTitle')) &&
        advancedTitles.includes(t('mcpEnvironmentDetailsTitle')),
      'MCP 고급 disclosure 구성',
    );
    check(
      advanced?.querySelectorAll('.superpower-inside-disclosure-panel.is-collapsed').length === 2,
      'MCP 고급 기본 접힘',
    );
  }

  if (tabName === 'chat') {
    const activePanel = root.querySelector('.superpower-inside-tab-panel.is-active');
    const workspace = activePanel?.querySelector('.superpower-inside-chat-settings-workspace');
    check(Boolean(workspace), '채팅 설정 작업 영역');
    const sections = [
      ...(workspace?.querySelectorAll(':scope > .superpower-inside-section') ?? []),
    ];
    const sectionTitles = sections.map(
      (section) =>
        section.querySelector('.superpower-inside-section-title')?.textContent?.trim() ?? '',
    );
    check(
      sectionTitles.length === 3 &&
        sectionTitles.includes(t('chatPromptSectionTitle')) &&
        sectionTitles.includes(t('chatStorageSectionTitle')) &&
        sectionTitles.includes(t('chatToolsSectionTitle')),
      '채팅 설정 섹션 구성',
    );
    check(
      sections.every((section) => !section.querySelector('.superpower-inside-section-description')),
      '채팅 섹션 자명한 설명 없음',
    );
    check(
      activePanel?.querySelectorAll('.setting-item').length === 0 &&
        activePanel?.querySelectorAll('.superpower-inside-settings-block').length === 0,
      '채팅 탭 프리미티브 행 사용',
    );
    check(
      [...(activePanel?.querySelectorAll('.superpower-inside-button.is-primary') ?? [])].length <=
        1 && activePanel?.querySelectorAll('.mod-cta').length === 0,
      '채팅 탭 주 행동 하나',
    );

    const chatBand = root.querySelector(
      '.superpower-inside-chat-status-section .superpower-inside-status-band',
    );
    check(
      chatBand?.classList.contains('is-success') === true &&
        (chatBand?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '')
          .trim()
          .length > 0 &&
        (chatBand?.querySelector('.superpower-inside-status-band-headline')?.textContent ?? '')
          .trim() !== t('chatReadinessModelMissing') &&
        !chatBand?.querySelector('.superpower-inside-row-list') &&
        !root.querySelector('.superpower-inside-chat-status-section .superpower-inside-disclosure'),
      '채팅 모델 준비 상태 밴드',
    );

    const defaultModel = [...(activePanel?.querySelectorAll('select') ?? [])].find(
      (select) => select.getAttribute('aria-label') === t('defaultModel'),
    );
    check(
      defaultModel?.closest('.superpower-inside-row') !== null && defaultModel?.disabled === false,
      '기본 모델 행',
    );

    const openButton = activePanel?.querySelector('button.superpower-inside-prompt-library-open');
    check(
      openButton?.classList.contains('is-secondary') === true &&
        (openButton?.textContent ?? '').trim() === t('openLabel') &&
        openButton?.getAttribute('aria-label') === t('promptLibraryOpen'),
      '프롬프트 보관함 보조 행동',
    );

    const systemDisclosure = [
      ...(activePanel?.querySelectorAll('.superpower-inside-chat-prompt-panel') ?? []),
    ]
      .map((panel) => panel.closest('.superpower-inside-disclosure'))
      .find(
        (disclosure) =>
          disclosure?.querySelector('.superpower-inside-disclosure-title')?.textContent?.trim() ===
          t('systemPrompt'),
      );
    const systemButton = systemDisclosure?.querySelector('.superpower-inside-disclosure-button');
    const systemPanel = systemDisclosure?.querySelector('.superpower-inside-disclosure-panel');
    const promptTextarea = systemPanel?.querySelector(
      'textarea.superpower-inside-chat-system-prompt',
    );
    const promptLabel = promptTextarea?.id
      ? systemPanel?.querySelector(`label[for="${CSS.escape(promptTextarea.id)}"]`)
      : null;
    const promptSummary = systemButton
      ?.querySelector('.superpower-inside-disclosure-summary')
      ?.textContent?.trim();
    const promptReset = systemPanel?.querySelector(
      'button.superpower-inside-button.superpower-inside-chat-prompt-reset',
    );
    check(
      Boolean(systemDisclosure) &&
        systemButton?.getAttribute('aria-expanded') === 'false' &&
        systemPanel?.classList.contains('is-collapsed') === true &&
        promptSummary === t('promptDefaultTitle') &&
        promptTextarea?.value === '' &&
        promptTextarea?.getAttribute('placeholder') === t('systemPromptPlaceholder') &&
        promptTextarea?.getAttribute('aria-label') === t('systemPrompt') &&
        Boolean(promptLabel) &&
        Boolean(promptReset) &&
        (promptReset?.textContent ?? '').trim() === t('resetToDefault'),
      '시스템 프롬프트 접힘 행',
    );
    check(
      !systemPanel?.querySelector('.superpower-inside-disclosure') &&
        !activePanel?.querySelector(
          '.superpower-inside-chat-preset-list, .superpower-inside-chat-preset-row, .superpower-inside-chat-preset-apply, .superpower-inside-settings-prompt-preview',
        ),
      '빠른 시작 프리셋 제거',
    );

    const folderControl = activePanel?.querySelector('.superpower-inside-folder-control');
    const folderInput = folderControl?.querySelector('input');
    const folderPicker = folderControl?.querySelector('.superpower-inside-folder-picker');
    const folderSelect = folderPicker?.querySelector('select');
    const pickerStyle = folderPicker ? getComputedStyle(folderPicker) : null;
    check(
      folderInput?.getAttribute('aria-label') === t('chatSaveFolder') &&
        folderInput?.value === 'Examples' &&
        folderSelect?.getAttribute('aria-label') === t('settingsChooseFolder') &&
        pickerStyle?.width === '32px' &&
        pickerStyle?.height === '32px',
      '채팅 저장 폴더 단일 컨트롤',
    );

    const autoSaveToggle = activePanel?.querySelector(
      `.checkbox-container[role="switch"][aria-label="${t('chatAutoSave')}"]`,
    );
    check(autoSaveToggle?.getAttribute('aria-checked') === 'false', '자동 저장 토글');
    const storageDisclosure = [
      ...(activePanel?.querySelectorAll('.superpower-inside-disclosure') ?? []),
    ].find(
      (disclosure) =>
        disclosure.querySelector('.superpower-inside-disclosure-title')?.textContent?.trim() ===
        t('chatStorageDetailsTitle'),
    );
    const delayInput = storageDisclosure?.querySelector('input[type="number"]');
    const dependentReason = storageDisclosure?.querySelector(
      '.superpower-inside-settings-dependent-reason',
    );
    check(
      storageDisclosure
        ?.querySelector('.superpower-inside-disclosure-button')
        ?.getAttribute('aria-expanded') === 'false' &&
        delayInput?.getAttribute('aria-label') === t('chatAutoSaveDelay') &&
        delayInput?.disabled === true &&
        dependentReason?.hidden === false,
      '저장 세부 조정 종속 입력',
    );

    const policySelect = [...(activePanel?.querySelectorAll('select') ?? [])].find(
      (select) => select.getAttribute('aria-label') === t('mcpToolExecutionPolicy'),
    );
    const toolWarning = activePanel?.querySelector('.superpower-inside-chat-tool-warning');
    check(
      policySelect?.value === 'always-auto' &&
        policySelect?.options.length === 3 &&
        toolWarning?.hidden === false,
      'MCP 도구 실행 정책 경고 조건',
    );
    const toolDisclosure = [
      ...(activePanel?.querySelectorAll('.superpower-inside-disclosure') ?? []),
    ].find(
      (disclosure) =>
        disclosure.querySelector('.superpower-inside-disclosure-title')?.textContent?.trim() ===
        t('chatToolDetailsTitle'),
    );
    check(
      Boolean(
        toolDisclosure?.querySelector(
          `.checkbox-container[role="switch"][aria-label="${t('mcpMentionOnly')}"]`,
        ),
      ) && toolDisclosure?.querySelector('.superpower-inside-disclosure-panel.is-collapsed'),
      '도구 세부 조정 접힘',
    );

    const advancedDisclosure = [
      ...(workspace?.querySelectorAll(':scope > .superpower-inside-disclosure') ?? []),
    ].find(
      (disclosure) =>
        disclosure.querySelector('.superpower-inside-disclosure-title')?.textContent?.trim() ===
        t('settingsChatAdvancedTitle'),
    );
    const advancedPanel = advancedDisclosure?.querySelector('.superpower-inside-disclosure-panel');
    check(
      advancedDisclosure
        ?.querySelector('.superpower-inside-disclosure-button')
        ?.getAttribute('aria-expanded') === 'false' &&
        advancedPanel?.querySelectorAll('.superpower-inside-section').length === 0 &&
        Boolean(
          advancedPanel?.querySelector(
            `.checkbox-container[role="switch"][aria-label="${t('pluginAwareGeneration')}"]`,
          ),
        ) &&
        advancedPanel?.querySelector('.superpower-inside-advanced-warning')?.hidden === true &&
        advancedPanel?.querySelector('.superpower-inside-advanced-limit')?.hidden === true,
      '고급 응답 설정 마지막 접힘',
    );
  }

  if (tabName === 'providers') {
    const providerSections = [
      ...root.querySelectorAll(
        '.superpower-inside-provider-workspace > .superpower-inside-section',
      ),
    ];
    const sectionTitle = (section) =>
      section?.querySelector('.superpower-inside-section-title')?.textContent?.trim() ?? '';
    check(providerSections.length >= 2, '연결 목록·한도 섹션');
    const connectionsSection = providerSections.find(
      (section) => sectionTitle(section) === t('providerConnectionsSectionTitle'),
    );
    check(Boolean(connectionsSection), '연결 목록 섹션');
    const addButton = connectionsSection?.querySelector(
      '.superpower-inside-section-action .superpower-inside-icon-button',
    );
    check(
      Boolean(addButton) &&
        addButton?.getAttribute('aria-label') === t('settingsAuto268') &&
        addButton?.getAttribute('title') === t('settingsAuto268') &&
        Boolean(addButton?.querySelector('svg')),
      '연결 추가 헤더 행동',
    );
    const quotaSection = providerSections.find(
      (section) => sectionTitle(section) === t('quotaSectionTitle'),
    );
    check(Boolean(quotaSection), '한도 조회 섹션');
    const intervalInput = quotaSection?.querySelector('[data-quota-interval]');
    check(
      intervalInput?.tagName === 'INPUT' &&
        intervalInput?.type === 'number' &&
        intervalInput?.getAttribute('aria-label') === t('quotaIntervalName'),
      '한도 확인 간격 입력',
    );
    check(
      quotaSection?.querySelectorAll('.superpower-inside-row').length === 1 &&
        quotaSection?.querySelectorAll('.setting-item').length === 0,
      '한도 조회 단일 행',
    );
    const rows = root.querySelectorAll('.superpower-inside-provider-disclosure');
    const statusBand = root.querySelector(
      '.superpower-inside-provider-status-section .superpower-inside-status-band',
    );
    if (statusBand) {
      const meta = statusBand.querySelector('.superpower-inside-status-band-meta');
      check(
        (meta?.hidden === true || (meta?.textContent ?? '').trim().length > 0) &&
          !(meta?.textContent ?? '').includes('활성 '),
        '연결 상태 요약 중복 없음',
      );
    }
    if (rows.length === 0) {
      check(
        Boolean(connectionsSection?.querySelector('.superpower-inside-settings-empty')),
        '빈 연결 목록 안내',
      );
    } else {
      check(
        [...rows].every((row) => {
          const button = row.querySelector('.superpower-inside-disclosure-button');
          const contentId = button?.getAttribute('aria-controls');
          const panel = contentId
            ? row.querySelector(`#${CSS.escape(contentId)}`)
            : null;
          const value = button?.querySelector('.superpower-inside-disclosure-value');
          const valueContent = value?.querySelector(
            '.superpower-inside-disclosure-value-content',
          );
          const quota = valueContent?.querySelector('.superpower-inside-provider-quota');
          const status = valueContent?.querySelector(
            '.superpower-inside-tone-status.superpower-inside-provider-disclosure-status',
          );
          const toneClasses = ['neutral', 'success', 'warning', 'danger'].filter((tone) =>
            status?.classList.contains(`is-${tone}`),
          );
          return (
            Boolean(button?.querySelector('.superpower-inside-provider-title-name')?.textContent?.trim()) &&
            Boolean(
              button?.querySelector('.superpower-inside-disclosure-description')?.textContent?.trim(),
            ) &&
            Boolean(quota) &&
            Boolean(status) &&
            Boolean(status?.textContent?.trim()) &&
            Boolean(status?.dataset.providerTone) &&
            toneClasses.length === 1 &&
            Boolean(value?.querySelector('.superpower-inside-disclosure-icon svg')) &&
            button?.getAttribute('aria-expanded') !== null &&
            Boolean(panel?.classList.contains('superpower-inside-disclosure-panel'))
          );
        }),
        '연결 행 구성·값 클러스터',
      );
      check(
        [...rows].every((row) => {
          const panel = row.querySelector('.superpower-inside-disclosure-panel');
          if (!panel?.classList.contains('superpower-inside-provider-profile-content')) {
            return false;
          }
          const style = getComputedStyle(panel);
          return (
            style.boxShadow === 'none' &&
            style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            panel.querySelectorAll('.superpower-inside-section').length === 0
          );
        }),
        '펼친 패널 평면·중첩 카드 없음',
      );
      const providerContent = root.querySelector(
        '.superpower-inside-provider-profile-content',
      );
      check(
        (providerContent?.querySelectorAll(
          '.superpower-inside-provider-connection-group > .superpower-inside-row',
        ).length ?? 0) >= 3,
        '연결 설정 행',
      );
      const enabledToggle = providerContent?.querySelector(
        '.superpower-inside-provider-connection-group .superpower-inside-row .checkbox-container',
      );
      check(Boolean(enabledToggle?.getAttribute('aria-label')), '활성 토글 접근 이름');
      check(
        Boolean(providerContent?.querySelector('.superpower-inside-provider-model-group')),
        '채팅 모델 그룹',
      );
      if (params.has('expanded')) {
        const expanded = root.querySelector('.superpower-inside-provider-disclosure.is-open');
        check(
          Boolean(
            expanded?.querySelector('.superpower-inside-disclosure-button[aria-expanded="true"]'),
          ),
          '펼친 연결',
        );
        const panel = expanded?.querySelector('.superpower-inside-disclosure-panel');
        check(
          Boolean(panel) && !panel?.classList.contains('is-collapsed') && panel?.inert === false,
          '펼친 패널 표시',
        );
        check(
          Boolean(expanded?.querySelector('.superpower-inside-provider-model-row')),
          '모델 목록 행',
        );
        check(
          Boolean(expanded?.querySelector('.superpower-inside-provider-model-format')),
          '모델 형식 칩',
        );
        check(
          Boolean(expanded?.querySelector('.superpower-inside-disclosure-button.is-danger')),
          '파괴적 제거 접힘',
        );
      }
    }
  }

  if (tabName !== 'rag') {
    const activeBand = activePanel?.querySelector('.superpower-inside-status-band');
    if (activeBand) checkStatusBandLayout({ root, band: activeBand, check });
  }

  const failures = auditContrast(root);
  check(
    failures.length === 0,
    `텍스트 대비 ${failures.length}건${failures.length > 0 ? ` · ${describeContrastFailures(failures)}` : ''}`,
  );
  check(root.scrollWidth <= root.clientWidth + 1, '설정 가로 넘침 없음');

  const disclosureButton = [...root.querySelectorAll('.superpower-inside-disclosure-button')].find(
    (button) =>
      !button.closest('.superpower-inside-provider-disclosure') &&
      button.getClientRects().length > 0 &&
      !button.closest('.is-collapsed'),
  );
  if (disclosureButton) {
    const contentId = disclosureButton.getAttribute('aria-controls');
    const content = contentId ? root.querySelector(`#${CSS.escape(contentId)}`) : null;
    check(Boolean(contentId) && Boolean(content), '펼침 제어 연결');
    disclosureButton.click();
    check(disclosureButton.getAttribute('aria-expanded') === 'true', '펼침 상태');
    if (content) {
      check(!content.classList.contains('is-collapsed'), '펼친 내용 표시');
      check(content.inert === false, '펼친 내용 포커스 가능');
      check(root.scrollWidth <= root.clientWidth + 1, '펼친 내용 가로 넘침 없음');
      if (params.has('reducedMotion')) {
        check(
          getComputedStyle(content).animationName === 'none',
          '동작 줄이기 펼침 모션',
        );
      }
    }
    disclosureButton.click();
    check(disclosureButton.getAttribute('aria-expanded') === 'false', '접힘 상태');
    if (content) {
      check(content.classList.contains('is-collapsed'), '접힌 내용 숨김');
      check(content.inert === true, '접힌 내용 포커스 제외');
    }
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

function layoutRect(element) {
  if (!element || element.hidden) return null;
  if (element.getClientRects().length === 0) return null;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return rect;
}

function layoutRectText(rect) {
  if (!rect) return 'none';
  return `${Math.round(rect.width)}x${Math.round(rect.height)}@${Math.round(rect.left)},${Math.round(rect.top)}`;
}

function layoutRectsOverlap(first, second, tolerance = 1) {
  const overlapX = Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const overlapY = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
  return overlapX > tolerance && overlapY > tolerance;
}

function layoutLineHeight(element) {
  const style = getComputedStyle(element);
  const lineHeight = Number.parseFloat(style.lineHeight);
  if (Number.isFinite(lineHeight) && lineHeight > 0) return lineHeight;
  const fontSize = Number.parseFloat(style.fontSize);
  return (Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 12) * 1.4;
}

function layoutLineCount(element, scale = 1) {
  const rect = element.getBoundingClientRect();
  const height = rect.height / scale;
  if (height <= 0) return 0;
  return Math.ceil((height - 1) / layoutLineHeight(element));
}

function layoutControlLabel(element) {
  return (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) || element.tagName;
}

/** 상태 밴드가 실제 계산된 폭·줄바꿈·겹침·잘림 계약을 지키는지 측정합니다. */
export function checkStatusBandLayout({ root, band, check }) {
  const bandRect = band.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  // CSS zoom은 getBoundingClientRect만 확대하므로 컨테이너 쿼리 기준인
  // 레이아웃 폭(clientWidth)과 시각 좌표를 구분해 측정합니다.
  const rootLayoutWidth = root.clientWidth;
  const scale =
    rootLayoutWidth > 0 && rootRect.width > 0
      ? Math.max(0.01, rootRect.width / rootLayoutWidth)
      : 1;
  const bandLayoutWidth = bandRect.width / scale;
  const body = band.querySelector('.superpower-inside-status-band-body');
  const bodyRect = layoutRect(body);
  const action = band.querySelector('.superpower-inside-status-band-action');
  const actionRect = layoutRect(action);
  const describe = () =>
    `band=${layoutRectText(bandRect)} body=${layoutRectText(bodyRect)} action=${layoutRectText(actionRect)}`;

  check(
    bandRect.width > 0 && bandRect.height > 0,
    `상태 밴드 렌더 영역 (${describe()})`,
  );
  check(Boolean(bodyRect), `상태 밴드 본문 렌더 (${describe()})`);
  const bodyLayoutWidth = bodyRect.width / scale;
  const wide = rootLayoutWidth > 520;
  const minimumBodyWidth = wide
    ? Math.max(220, bandLayoutWidth * 0.25)
    : Math.min(200, Math.max(0, bandLayoutWidth - 60));
  check(
    bodyLayoutWidth >= minimumBodyWidth,
    `상태 밴드 본문 폭 ${Math.round(bodyLayoutWidth)}px >= ${Math.round(minimumBodyWidth)}px (${describe()})`,
  );
  check(
    bodyRect.left >= bandRect.left - 1 && bodyRect.right <= bandRect.right + 1,
    `상태 밴드 본문 범위 (${describe()})`,
  );

  const headline = band.querySelector('.superpower-inside-status-band-headline');
  const meta = band.querySelector('.superpower-inside-status-band-meta');
  const detail = band.querySelector('.superpower-inside-status-band-detail');
  const unreadable = band.querySelector('.superpower-inside-status-band-unreadable');
  const unreadableSummary = band.querySelector(
    '.superpower-inside-status-band-unreadable-summary',
  );
  if (wide) {
    const lineLimits = [
      [headline, 2, '헤드라인'],
      [meta, 2, '메타'],
      [detail, 4, '상세'],
      [unreadableSummary, 3, '요약'],
    ];
    for (const [element, limit, label] of lineLimits) {
      if (!layoutRect(element)) continue;
      const lines = layoutLineCount(element, scale);
      check(lines <= limit, `상태 밴드 ${label} ${lines}줄 <= ${limit}줄 (${describe()})`);
    }
  }

  if (actionRect) {
    check(
      !layoutRectsOverlap(bodyRect, actionRect),
      `상태 밴드 본문·작업 열 겹침 (${describe()})`,
    );
    check(
      actionRect.left >= bandRect.left - 1 && actionRect.right <= bandRect.right + 1,
      `상태 밴드 작업 열 범위 (${describe()})`,
    );
    const controls = [...action.children].filter((child) => layoutRect(child));
    controls.forEach((control, index) => {
      const rect = layoutRect(control);
      const label = layoutControlLabel(control);
      check(
        !layoutRectsOverlap(bodyRect, rect),
        `상태 밴드 본문·제어 겹침 "${label}" (${describe()})`,
      );
      check(
        rect.left >= bandRect.left - 1 &&
          rect.right <= bandRect.right + 1 &&
          rect.top >= bandRect.top - 1 &&
          rect.bottom <= bandRect.bottom + 1,
        `상태 밴드 제어 범위 "${label}" ${layoutRectText(rect)} (${describe()})`,
      );
      check(
        control.scrollWidth <= control.clientWidth + 1,
        `상태 밴드 제어 가로 넘침 "${label}" (${describe()})`,
      );
      if (control.tagName === 'BUTTON') {
        check(
          rect.width / scale >= 24 && rect.height / scale >= 24,
          `상태 밴드 버튼 최소 크기 "${label}" ${layoutRectText(rect)} (${describe()})`,
        );
      }
      for (const next of controls.slice(index + 1)) {
        check(
          !layoutRectsOverlap(rect, layoutRect(next)),
          `상태 밴드 제어 겹침 "${label}"·"${layoutControlLabel(next)}" (${describe()})`,
        );
      }
    });
  }

  const extra = band.querySelector('.superpower-inside-status-band-extra');
  const extraRect = layoutRect(extra);
  if (extraRect) {
    check(
      extraRect.left >= bandRect.left - 1 && extraRect.right <= bandRect.right + 1,
      `상태 밴드 부가 영역 범위 (${describe()})`,
    );
    check(
      extra.scrollWidth <= extra.clientWidth + 1,
      `상태 밴드 부가 영역 가로 넘침 (${describe()})`,
    );
  }
  const unreadableRect = layoutRect(unreadable);
  if (unreadableRect) {
    check(
      unreadableRect.left >= bandRect.left - 1 &&
        unreadableRect.right <= bandRect.right + 1 &&
        unreadableRect.bottom <= bandRect.bottom + 1,
      `상태 밴드 요약 영역 범위 (${describe()})`,
    );
    check(
      unreadable.scrollWidth <= unreadable.clientWidth + 1,
      `상태 밴드 요약 영역 가로 넘침 (${describe()})`,
    );
    const summaryRect = layoutRect(unreadableSummary);
    const unreadableButton = unreadable.querySelector(
      '.superpower-inside-status-band-unreadable-button',
    );
    const unreadableButtonRect = layoutRect(unreadableButton);
    if (summaryRect && unreadableButtonRect) {
      check(
        !layoutRectsOverlap(summaryRect, unreadableButtonRect),
        `상태 밴드 요약·보기 버튼 겹침 (${describe()})`,
      );
    }
    if (unreadableButtonRect) {
      check(
        unreadableButtonRect.width / scale >= 24 &&
          unreadableButtonRect.height / scale >= 24 &&
          unreadableButton.scrollWidth <= unreadableButton.clientWidth + 1,
        `상태 밴드 보기 버튼 범위·잘림 없음 ${layoutRectText(unreadableButtonRect)} (${describe()})`,
      );
    }
  }

  check(
    band.scrollWidth <= band.clientWidth + 1,
    `상태 밴드 가로 넘침 없음 ${band.scrollWidth}/${band.clientWidth} (${describe()})`,
  );
  check(
    root.scrollWidth <= root.clientWidth + 1,
    `상태 밴드 설정 가로 넘침 없음 ${root.scrollWidth}/${root.clientWidth}`,
  );
}

export function describeContrastFailures(failures) {
  return failures
    .map(
      (failure) =>
        `${failure.text} (${failure.className}) ${failure.ratio}:1 < ${failure.required}:1 on ${failure.background}`,
    )
    .join('; ');
}
