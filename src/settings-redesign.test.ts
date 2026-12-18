import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const styles = readFileSync(resolve(root, 'styles.css'), 'utf8');
const settingsSource = readFileSync(resolve(root, 'src/settings.ts'), 'utf8');
const mainSource = readFileSync(resolve(root, 'main.ts'), 'utf8');
const logViewPath = resolve(root, 'src/logs/view.ts');

const method = (start: string, end: string): string => {
  const startIndex = settingsSource.indexOf(start);
  if (startIndex < 0) return '';
  const endIndex = settingsSource.indexOf(end, startIndex + start.length);
  return settingsSource.slice(startIndex, endIndex < 0 ? undefined : endIndex);
};

describe('설정 화면 Quiet Ledger 계약', () => {
  it('공통 토큰은 24/16/8 간격과 상태 헤드라인·오류 텍스트 혼합 토큰을 사용한다', () => {
    expect(styles).toMatch(/--superpower-inside-section-gap:\s*24px/);
    expect(styles).toMatch(/--superpower-inside-section-padding:\s*16px/);
    expect(styles).toMatch(/--superpower-inside-row-padding:\s*8px/);
    expect(styles).toMatch(/--superpower-inside-surface-radius:\s*8px/);
    expect(styles).toContain('--superpower-inside-type-status: var(--font-ui-medium);');
    expect(styles).toContain(
      '--superpower-inside-danger-text: color-mix(in oklch, var(--text-error) 80%, var(--text-normal));',
    );
    expect(styles).not.toContain('--superpower-inside-rag-section-gap');
  });

  it('설정 루트는 패널 콘텐츠 폭을 컨테이너로 삼고 520px에서 한 열로 전환한다', () => {
    expect(styles).toMatch(
      /\.superpower-inside-settings-root\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*superpower-inside-settings/s,
    );
    expect(styles).toContain('@container superpower-inside-settings (max-width: 520px)');
    expect(styles).not.toContain('@container superpower-inside-rag');
    expect(styles).toContain('--superpower-inside-value-column: 260px');
  });

  it('최상위 섹션과 상태 밴드는 한 경계만 두고 카드 테두리를 만들지 않는다', () => {
    expect(styles).toMatch(
      /\.superpower-inside-settings-section\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-band\s*\{[^}]*border-bottom:\s*1px solid var\(--background-modifier-border\)/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-provider-profile-content\s*\{[^}]*border:\s*0;[^}]*background:\s*var\(--background-secondary\)/s,
    );
    expect(settingsSource).toContain('private createSettingsStatusBand(');
  });

  it('수평 탭은 글자를 줄이지 않고 바 안에서만 스크롤하며 선택된 탭만 밑줄로 표시한다', () => {
    expect(styles).toMatch(
      /\.superpower-inside-settings-tabs\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*border:\s*0;[^}]*overflow-x:\s*auto;/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-tab\.is-active::after\s*\{[^}]*background:\s*var\(--interactive-accent\)/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-tab:focus-visible\s*\{[^}]*outline-offset:\s*-2px/s,
    );
    expect(settingsSource).toContain(
      "button.scrollIntoView({ block: 'nearest', inline: 'nearest' })",
    );
  });

  it('주 행동은 잉크 반전을 쓰고 강조색은 선택·포커스·활성 탭에 남긴다', () => {
    expect(styles).toMatch(
      /button\.mod-cta\s*\{[^}]*background:\s*var\(--text-normal\);[^}]*color:\s*var\(--background-primary\)/s,
    );
    expect(styles).toMatch(
      /button\.mod-cta:hover:not\(:disabled\)\s*\{[^}]*background:\s*color-mix/s,
    );
    expect(styles).toContain('.superpower-inside-settings-root button:focus-visible');
  });

  it('상태 마크는 원·채운 원·마름모·정사각형으로 구분하고 문구 색은 읽기 쉬운 본문색을 유지한다', () => {
    expect(styles).toMatch(
      /\.superpower-inside-settings-status-state::before[\s\S]*border:\s*1\.5px solid currentColor;/,
    );
    expect(styles).toMatch(
      /\.is-warning \.superpower-inside-settings-status-state::before[\s\S]*transform:\s*rotate\(45deg\)/,
    );
    expect(styles).toMatch(
      /\.is-danger \.superpower-inside-settings-status-state::before[\s\S]*border-radius:\s*1px/,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-status-state\s*\{[^}]*color:\s*var\(--text-normal\)/s,
    );
  });

  it('설정 행과 펼침 영역은 값 축·줄바꿈·최소 높이를 공통으로 사용한다', () => {
    expect(styles).toContain('flex: 0 1 var(--superpower-inside-value-column);');
    expect(styles).toMatch(
      /\.superpower-inside-settings-status-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) minmax\(0,\s*var\(--superpower-inside-value-column\)\)/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-disclosure-button\s*\{[^}]*white-space:\s*normal/s,
    );
    expect(styles).toMatch(
      /\.superpower-inside-provider-disclosure > \.superpower-inside-settings-disclosure-button\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) 140px 96px 16px/s,
    );
  });

  it('연결 행은 좁은 폭에서 이름과 한도·상태를 두 줄로 재배치한다', () => {
    expect(styles).toContain("'main main chevron'");
    expect(styles).toContain("'quota state chevron'");
    expect(styles).toMatch(
      /\.superpower-inside-provider-disclosure \.superpower-inside-provider-quota\s*\{[^}]*grid-area:\s*quota/s,
    );
  });

  it('settings.ts는 범용 섹션·아이콘·헤더 액션·상태 밴드·펼침 helper를 제공한다', () => {
    expect(settingsSource).toContain('private createSettingsSection(');
    expect(settingsSource).toContain('private createSettingsStatusBand(');
    expect(settingsSource).toContain('private createSettingsStatusRow(');
    expect(settingsSource).toContain('private createSettingsDisclosure(');
    expect(settingsSource).toContain('icon?: string;');
    expect(settingsSource).toContain(
      'action?: { label: string; icon: string; onClick: () => void };',
    );
    expect(settingsSource).toContain('superpower-inside-settings-section-icon');
    expect(settingsSource).toContain('superpower-inside-settings-section-action');
    expect(settingsSource).toContain('superpower-inside-settings-band-headline');
    expect(settingsSource).toContain('superpower-inside-settings-band-reason');
    expect(settingsSource).toContain("'aria-expanded': 'false'");
    expect(settingsSource).toContain("setIcon(icon, 'chevron-right')");
  });

  it('General 탭은 상태 → 기본 설정 → 진단 → 고급 및 복구 순서로 읽힌다', () => {
    const source = method('private buildGeneralTab(', 'private buildGeneralStatusSection');
    const order = [
      'buildGeneralStatusSection',
      'buildGeneralBasicsSection',
      'buildChatTraceSection',
      'buildGeneralAdvancedSection',
    ].map((name) => source.indexOf(name));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(method('private buildGeneralBasicsSection(', 'private buildChatTraceSection')).toContain(
      "icon: 'sliders-horizontal'",
    );
    expect(method('private buildChatTraceSection(', 'private buildGeneralAdvancedSection')).toContain(
      "icon: 'bug'",
    );
    expect(
      method('private buildGeneralAdvancedSection(', 'private buildPluginDataResetSection'),
    ).toContain("icon: 'wrench'");
  });

  it('General 상태는 첫 attention만 primary action으로 표시하고 준비 중에는 검색 탭으로 안내한다', () => {
    const source = method('private renderGeneralStatus(', 'private buildGeneralBasicsSection');
    expect(source).toContain('const primaryAttention = snapshot.attentionItems[0]');
    expect(source).toContain('createSettingsStatusBand');
    expect(source).toContain("snapshot.retrievalReadiness === 'preparing'");
    expect(source).toContain("t('chatReadinessRagIndexing')");
    expect(source).toContain("label: t('tabRag')");
    expect(source).toContain("icon: 'scan-search'");
    expect(source).toContain("this.switchTab('rag')");
    expect(source).not.toContain('for (const item of snapshot.attentionItems)');
    expect(source.indexOf('const primaryAttention')).toBeLessThan(
      source.indexOf("t('chatReadinessRagIndexing')"),
    );
  });

  it('General 상태는 같은 snapshot의 heartbeat에서 재렌더하지 않고 reset 시 signature를 지운다', () => {
    const renderSource = method('private renderGeneralStatus(', 'private buildGeneralBasicsSection');
    const helperSource = method('private getGeneralStatusSignature(', 'private ');
    const resetSource = method('private resetRagDomReferences(', 'display(): void');
    expect(renderSource).toContain('this.getGeneralStatusSignature(snapshot)');
    expect(renderSource).toContain('this.generalStatusSignature === signature');
    expect(renderSource).toContain('this.generalStatusSignature = signature');
    expect(helperSource).toContain('attentionItems');
    expect(helperSource).toContain('metrics');
    expect(helperSource).toContain('retrievalReadiness');
    expect(helperSource).not.toContain('providerRows');
    expect(resetSource).toContain('this.generalStatusSignature = null');
  });

  it('General 기본 설정은 언어·기본 모델·업데이트 알림만 두고 중복 설명을 표시하지 않는다', () => {
    const source = method('private buildGeneralBasicsSection', 'private buildChatTraceSection');
    expect(source).toContain("t('language')");
    expect(source).toContain("t('defaultModel')");
    expect(source).toContain("t('settingsUpdateNoticeLabel')");
    expect(source).toContain('noticeEnabled');
    expect(source).not.toContain("t('generalBasicsDesc')");
    expect(source).not.toContain("t('languageDesc')");
    expect(source).not.toContain("t('defaultModelDesc')");
  });

  it('General 진단·고급·초기화는 점진 공개와 확인 단계를 유지한다', () => {
    const source = method('private buildChatTraceSection(', 'private async handlePluginDataReset');
    expect(source).toContain("'general-diagnostics'");
    expect(source).toContain("'general-auto-save-details'");
    expect(source).toContain("'general-danger-zone'");
    expect(source).toContain('pluginDataResetWarning');
    expect(settingsSource).toContain('handlePluginDataReset(button)');
    expect(settingsSource).toContain(
      "confirmWithModal(this.app, t('pluginDataResetSecondConfirm'))",
    );
  });

  it('General 상태는 refresh bus에서 전체 탭 대신 상태 밴드만 갱신한다', () => {
    const renderSource = method(
      'private renderSettingsView(',
      'private unregisterRefreshBusSubscriptions',
    );
    const refreshSource = method(
      'private refreshGeneralStatusSection(',
      'private repopulateDefaultModelDropdown',
    );
    for (const domain of ['rag', 'models', 'mcp']) {
      const start = renderSource.indexOf(`bus.on('${domain}'`);
      const next = renderSource.indexOf('bus.on(', start + 1);
      const callback = renderSource.slice(start, next < 0 ? undefined : next);
      expect(callback).toContain('this.refreshGeneralStatusSection()');
    }
    expect(refreshSource).toContain('this.generalStatusBody');
    expect(refreshSource).toContain('statusBody.isConnected');
    expect(refreshSource).not.toContain('this.buildGeneralTab');
  });

  it('채팅 탭은 상태 → 응답 기본값 → 대화 저장 → 도구 사용 → 고급 순서로 읽힌다', () => {
    const source = method('private buildChatTab(', 'private buildChatStatusSection');
    const order = [
      'buildChatStatusSection',
      'buildChatPromptSection',
      'buildChatStorageSection',
      'buildChatToolsSection',
    ].map((name) => source.indexOf(name));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(source).toContain("'chat-advanced'");
    expect(source).toContain('superpower-inside-chat-settings-workspace');
  });

  it('채팅 상태 밴드는 저장된 기본 모델의 실제 사용 가능 여부를 점검하고 누락 시 연결로 안내한다', () => {
    const source = method('private renderChatStatus(', 'private buildChatPromptSection');
    expect(source).toContain('resolveChatModelPlan');
    expect(source).toContain('modelPlan.selectedModel');
    expect(source).toContain('this.plugin.settings.chat.defaultModel');
    expect(source).toContain('createSettingsStatusBand');
    expect(source).toContain("t('chatReadinessModelMissing')");
    expect(source).toContain("t('chatReadinessModelMissingDetail')");
    expect(source).toContain("this.switchTab('providers')");
    expect(source).toContain("t('settingsStatusDetails')");
  });

  it('채팅 프리셋·저장 지연·도구 세부 설정은 공통 disclosure로 점진 공개한다', () => {
    const source = method('private buildChatStatusSection', 'private buildMCPTab');
    expect(source).toContain('createSettingsStatusRow');
    expect(source).toContain("'chat-prompt-shortcuts'");
    expect(source).toContain("'chat-storage-details'");
    expect(source).toContain("'chat-tool-details'");
    expect(source).toContain('createSettingsNotice');
    expect(source).toContain("value === 'always-auto'");
    expect(source).toContain('openPromptLibraryModal');
    expect(source).toContain('autoSaveDebounceMs');
    expect(source).toContain('mcpMentionOnly');
    expect(styles).toMatch(
      /\.superpower-inside-chat-preset-row > \.superpower-inside-settings-disclosure-content\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s,
    );
  });

  it('빠른 시작은 이름으로 미리보기를 펼치고 적용 행동과 초기화 영역을 구분한다', () => {
    const source = method('private buildChatPromptSection(', 'private applyChatPromptPreset');
    expect(source).toContain('getChatPromptPresets().entries()');
    expect(source).toContain("className: 'superpower-inside-chat-preset-row'");
    expect(source).toContain("t('settingsPresetPreview') + ': ' + preset.label");
    expect(source).toContain('preview.content.before(button)');
    expect(source).toContain("'chat-prompt-reset'");
    expect(source).toContain("confirmWithModal(this.app, t('settingsResetPromptConfirm'))");
    expect(source).toContain('.addTextArea((text) =>');
  });

  it('MCP 탭은 상태 밴드 → 서버 → 환경 순서로 읽고 서버 추가·편집·삭제 아이콘을 사용한다', () => {
    const source = method('private buildMCPTab(', 'private buildDetailedMcpError');
    expect(source).toContain('superpower-inside-mcp-status');
    expect(source).toContain("icon: 'server'");
    expect(source).toContain("icon: 'terminal'");
    expect(source).toContain("'mcp-environment-details'");
    expect(source).toContain("setIcon(addServerIcon, 'plus')");
    expect(source).toContain(".setIcon('pencil')");
    expect(source).toContain(".setIcon('trash-2')");
    expect(source).toContain("text: t('settingsMcpJsonFormatHelp')");
    expect(source).toContain(
      "'superpower-inside-mcp-json-format-help superpower-inside-mcp-lint-status'",
    );
    expect(source).not.toContain("t('mcpServersSectionDesc')");
    expect(source).not.toContain('superpower-inside-mcp-collapsible-header');
    const positions = [
      'superpower-inside-mcp-status',
      "t('mcpServersSectionTitle')",
      "t('mcpEnvironmentSectionTitle')",
    ].map((text) => source.indexOf(text));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('MCP 상태 밴드는 하나의 재연결 행동과 보이는 비활성 사유를 제공한다', () => {
    const source = method('private renderMCPStatus(', 'private unregisterMcpStatusEvent');
    expect(source).toContain('createSettingsStatusBand');
    expect(source).toContain('new RefreshAction');
    expect(source).toContain("setIcon(refreshIcon, 'refresh-cw')");
    expect(source).toContain("t('mcpReconnect')");
    expect(source).toContain('band.reasonEl.setText(disabledReason)');
    expect(source).toContain('createSettingsStatusRow');
    expect(source).not.toContain('superpower-inside-mcp-status-box');
    expect(source).not.toContain('superpower-inside-mcp-status-dot');
  });

  it('고급 응답 설정은 플러그인 인식 경고·토글·한계 안내를 공통 섹션과 notice로 표현한다', () => {
    const source = method('private buildAdvancedTab(', 'private buildProviderStatusSection');
    expect(source).toContain('superpower-inside-advanced-settings-workspace');
    expect(source).toContain("icon: 'puzzle'");
    expect(source).toContain('shouldShowPluginAwareContext7Warning');
    expect(source.match(/createSettingsNotice/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain('pluginAwareGenerationLimitNotice');
    expect(source).not.toContain('createSettingsStatusRow');
    expect(source).not.toContain('superpower-inside-settings-help');
  });

  it('RAG 탭은 상태 밴드 → 검색 설정 → 검색 품질 순서로 공통 섹션을 사용한다', () => {
    const source = method('private buildRAGTab(', 'private buildRagStatusPanel');
    const order = [
      'buildRagStatusPanel',
      'buildRagFoundationSection',
      'buildSearchQualitySection',
    ].map((name) => source.indexOf(name));
    expect(source).toContain('superpower-inside-rag-workspace');
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(source).not.toContain('superpower-inside-rag-dashboard');
  });

  it('RAG 상태 밴드는 lexical 스냅샷·공유 readiness·문서 수·재인덱싱 버튼을 쓴다', () => {
    const source = method('private buildRagStatusPanel(', 'private runReindexAll');
    expect(source).toContain('createSettingsStatusBand');
    expect(source).toContain("t('settingsAuto169')");
    expect(source).toContain("icon: 'refresh-cw'");
    expect(source).toContain('this.reindexAllButton = band.actionButton');
    const renderSource = method('private renderRagStatusBody(', 'private runReindexAll');
    expect(renderSource).toContain('this.plugin.getLexicalIndexService?.()?.getStatus()');
    expect(renderSource).toContain('this.plugin.getRetrievalReadiness()');
    expect(renderSource).toContain("t('ragOverviewReady')");
    expect(renderSource).toContain("t('chatReadinessRagNotReady')");
    expect(renderSource).toContain("t('chatReadinessRagIndexing')");
    expect(renderSource).toContain('band.headline.setText');
    expect(renderSource).toContain('band.meta.setText');
    expect(renderSource).toContain('setSettingsBandTone');
    expect(renderSource).not.toContain('resolveProviderModelRef(');
  });

  it('RAG 재인덱싱은 lexical 서비스만 재구축하고 상태 갱신에서 버튼 DOM을 유지한다', () => {
    const source = method('private runReindexAll(', 'private updateRagControlStates');
    expect(source).toContain('runActionWithFeedback');
    expect(source).toContain('service.rebuild()');
    expect(source).toContain('this.plugin.isRagIndexing()');
    expect(source).toContain("t('settingsAuto170')");
    expect(source).toContain('this.updateRagStats()');
    const controls = method('private updateRagControlStates(', 'private async getRagStatus');
    expect(controls).toContain('button.disabled = indexing || !hasIndexer');
    expect(controls).toContain('reasonEl.setText(reason)');
    expect(controls).toContain('reasonEl.hidden = !reason');
    expect(method('private resetRagDomReferences(', 'display(): void')).toContain(
      'this.reindexAllButton = null',
    );
    expect(settingsSource).not.toContain('private buildControlsSection(');
  });

  it('RAG 갱신은 현재 연결된 상태 밴드만 갱신하고 IndexedDB 통계를 다시 읽지 않는다', () => {
    const updateSource = method(
      'private updateRagIndexingProgress(',
      'private buildExcludeListSetting',
    );
    const subscriptionSource = method("bus.on('rag', (result) => {", '\n        }),');
    expect(updateSource).toContain('this.renderRagStatusBody()');
    expect(updateSource).toContain('this.updateRagControlStates()');
    expect(updateSource).not.toContain('this.getRagStatus()');
    expect(updateSource).not.toContain('ragStatusTimestamp');
    expect(subscriptionSource).toContain('this.updateRagIndexingProgress()');
    expect(settingsSource).not.toContain('ragStatusTimestamp');
  });

  it('검색 설정은 제외 편집 다음에 대상 파일 형식을 두고 최소 점수 기본값을 아이콘 버튼으로 되돌린다', () => {
    const foundation = method('private buildRagFoundationSection(', 'private buildRagStatusPanel');
    expect(foundation).toMatch(/buildExcludeOptionsSection[\s\S]*buildTargetFileTypesSection/);
    expect(settingsSource).toContain('currentRevision !== revision');
    expect(settingsSource).toContain('isExcludedPathRust(file.path, [path]) === true');
    const quality = method('private buildSearchQualitySection(', 'private buildChatTab');
    expect(quality).toContain("t('searchQualityDefault'");
    expect(quality).toContain('DEFAULT_SEARCH_QUALITY.minScore');
    expect(quality).toContain("button.setIcon('rotate-ccw')");
    expect(quality).toContain("button.extraSettingsEl.addClass('superpower-inside-icon-button')");
    expect(quality).toContain('minScoreInputEl.value = String(DEFAULT_SEARCH_QUALITY.minScore)');
    expect(quality).not.toContain('enableBM25');
    expect(quality).not.toContain('bm25Weight');
  });

  it('검색 대상 파일 형식·제외 추천·빈 상태는 공통 토큰으로 표시한다', () => {
    expect(settingsSource).toContain('private buildTargetFileTypesSection(');
    expect(styles).toContain('.superpower-inside-rag-file-type-grid');
    expect(styles).toContain('.superpower-inside-rag-recommendation-row');
    expect(styles).toContain('.superpower-inside-rag-empty-state');
  });

  it('Providers 탭은 상태 밴드 → 연결 목록 → 한도 조회 순서로 읽는다', () => {
    const source = method('private buildProvidersTab(', 'private buildRAGTab');
    expect(source).toContain('superpower-inside-provider-workspace');
    expect(source.indexOf('buildProviderStatusSection')).toBeLessThan(
      source.indexOf('buildProviderConnectionsSection'),
    );
    expect(source.indexOf('buildProviderConnectionsSection')).toBeLessThan(
      source.indexOf('buildProviderQuotaSection'),
    );
  });

  it('Providers 상태 밴드는 주의 항목을 우선 표시하고 연결 추가를 헤더 아이콘으로 유지한다', () => {
    const source = method(
      'private buildProviderStatusSection(',
      'private buildProviderConnectionsSection',
    );
    expect(source).toContain('createSettingsStatusBand');
    expect(source).toContain('const firstAttention = profiles.find');
    expect(source).toContain("t('providerContinueSetup')");
    expect(source).toContain("icon: 'arrow-right'");
    expect(source).toContain('openProviderPicker');
    expect(source).not.toContain('createSettingsActionRow');
    expect(source).not.toContain('superpower-inside-provider-summary-bar');
  });

  it('연결 목록은 헤더 아이콘 액션과 한 번에 하나만 펼치는 disclosure를 사용한다', () => {
    const section = method(
      'private buildProviderConnectionsSection(',
      'private buildProviderProfileDisclosure',
    );
    expect(section).toContain("icon: 'plug'");
    expect(section).toContain("icon: 'plus'");
    expect(section).toContain('openProviderPicker');
    const card = method(
      'private buildProviderProfileDisclosure(',
      'private buildProviderConnectionSettings',
    );
    expect(card).toContain('createSettingsDisclosure');
    expect(card).toContain('this.expandedProviderProfileId === profile.id ? null : profile.id');
    expect(card).toContain('this.refreshProviderProfileDisclosures(containerEl)');
    expect(card).toContain('superpower-inside-provider-title-name');
    expect(card).toContain('superpower-inside-provider-quota');
    expect(card).toContain('superpower-inside-provider-disclosure-status');
    expect(card).not.toContain('superpower-inside-provider-detail-context');
    expect(card).not.toContain("t('providerDetailContextLabel')");
    expect(card).not.toContain('superpower-inside-provider-shell');
  });

  it('Provider 연결 설정은 중복 설명 없이 키 마스킹·표시 토글·보안 안내를 유지한다', () => {
    const source = method(
      'private buildProviderConnectionSettings(',
      'private renderProviderProfileAttention',
    );
    expect(source).toContain("text.inputEl.type = 'password'");
    expect(source).toContain('this.appendProviderKeyStateNotice(group, profile)');
    expect(source).toContain("t('securityWarning')");
    expect(source).toContain("button.setIcon('eye').setTooltip(showLabel)");
    expect(source).toContain("t('providerBaseUrl')");
    expect(source).not.toContain("t('providerOllamaApiKeyDesc')");
    expect(source).not.toContain("t('geminiAuthModeDesc')");
    expect(source).not.toContain("t('providerOpenCodePlanDesc')");
  });

  it('Provider 모델 관리는 수동 ID 추가와 원격 가져오기 버튼을 분리하고 아이콘으로 테스트·제거한다', () => {
    const source = method(
      'private buildProviderProfileModelSection(',
      'private openProviderModelImportModal',
    );
    expect(source).toContain('superpower-inside-provider-model-fetch-btn');
    expect(source).toContain("setIcon(fetchButton, 'download')");
    expect(source).toContain('superpower-inside-provider-model-add-row');
    expect(source).toContain('addButton.disabled = !input.value.trim()');
    expect(source).toContain("setIcon(verifyButton, 'sparkles')");
    expect(source).toContain("setIcon(removeButton, 'x')");
    expect(source).toContain("removeButton.addEventListener('click'");
    expect(source).toContain('this.removeProviderProfileModel(profile, model.id, removeButton)');
    expect(source).not.toContain('settingsLastChecked');
    expect(source).toContain('getProviderConnectionSetupWarning(profile)');
    const composerSource = source.slice(
      source.indexOf('superpower-inside-provider-model-add-row'),
      source.indexOf('superpower-inside-settings-model-list'),
    );
    expect(composerSource).not.toContain('fetchProviderModelsForStrategy');
  });

  it('Provider 모델 가져오기는 체크박스 포커스를 유지하고 완료 안내를 남긴 뒤 목록을 갱신한다', () => {
    const modal = method(
      'class ProviderModelImportModal extends Modal',
      '\nexport class SuperpowerInsideSettingTab',
    );
    expect(modal).toContain("this.setTitle(t('providerImportModelsTitle'))");
    expect(modal).toContain('private refreshSelectionSummary(');
    expect(modal).toContain("'aria-live': 'polite'");
    const importSource = method(
      'private openProviderModelImportModal(',
      'private async verifyProviderProfileModel',
    );
    expect(importSource).toContain("new Notice(t('providerImportAdded'");
    expect(importSource).toContain('profile.models = previousModels');
    expect(
      importSource.indexOf('await this.plugin.saveSettings({ reinitRag: true, reinitMcp: false })'),
    ).toBeLessThan(importSource.indexOf('this.notifyProviderModelsChanged()'));
  });

  it('ChatGPT는 브라우저 로그인 행을 제공하고 API 키와 중계 URL 입력을 숨긴다', () => {
    const start = settingsSource.indexOf(
      "if (profile.strategy === 'openAIChatGPT') {",
      settingsSource.indexOf('private buildProviderConnectionSettings('),
    );
    const end = settingsSource.indexOf('if (shouldShowProviderApiKey(', start);
    const source = settingsSource.slice(start, end);
    expect(source).toContain('buildChatGPTLoginSettings(group, profile.id');
    expect(source).toContain('return;');
    const login = readFileSync(resolve(root, 'src/llm/chatgpt-login-ui.ts'), 'utf8');
    expect(login).toContain('await chatGPTOAuth.startLogin(profileId)');
    expect(login).toContain('await login.completed');
    expect(login).toContain("'aria-live': 'polite'");
  });

  it('Provider 연결 입력은 DOM 전체를 교체하지 않고 상태 표현만 갱신한다', () => {
    const connection = method(
      'private buildProviderConnectionSettings(',
      'private renderProviderProfileAttention',
    );
    const refresh = method(
      'private refreshProviderProfilePresentation(',
      'private invalidateProviderProfileVerification',
    );
    expect(connection).toContain('refreshProviderProfilePresentation');
    expect(connection).not.toContain("addEventListener('blur'");
    expect(refresh).toContain('superpower-inside-provider-disclosure-status');
    expect(refresh).toContain('superpower-inside-provider-profile-attention');
    expect(refresh).toContain('refreshProviderStatusSection');
    expect(refresh).toContain('status.dataset.providerTone !== tone');
    expect(refresh).toContain('attention.dataset.providerTone !== tone');
    expect(refresh).not.toContain('refreshProvidersTab');
    expect(refresh).not.toContain('renderSettingsView');
  });

  it('API 키는 저장 경로에서만 보안 저장소에 기록되고 설정 파일에는 원문이 남지 않는다', () => {
    expect(mainSource).toContain('persistProviderApiKeys(this.app, this.settings)');
    expect(mainSource).toContain('await this.saveData(persisted)');
    expect(mainSource).toContain('migrateProviderKeysToKeychain(this.app, this.settings)');
    expect(mainSource).toContain('hydrateProviderApiKeys(this.app, this.settings)');
    expect(mainSource).not.toContain('saveData(this.settings)');
    expect(mainSource).not.toContain('saveLocalSettings(this.app, this.settings)');
  });

  it('Provider 저장 성공 뒤에만 모델 변경 알림을 발행한다', () => {
    const save = method('private saveSettingsWithFeedback(', 'hide(): void');
    expect(save.indexOf('await this.plugin.saveSettings(options)')).toBeLessThan(
      save.indexOf('this.notifyProviderModelsChanged()'),
    );
    expect(save.indexOf('this.notifyProviderModelsChanged()')).toBeLessThan(
      save.indexOf('} catch'),
    );
    expect(save).not.toContain('finally');
    expect(settingsSource).toContain('private debouncedProviderSave(reinitRag = true)');
    const verify = method(
      'private async verifyProviderProfileModel(',
      'private getProfileApiKeyVisibilityKey',
    );
    expect(verify).toContain('const persistVerification = async');
    expect(verify).toContain('profileState.chatSupported');
    expect(verify).toContain('profile.models = previousModels');
    expect(verify).not.toContain('profileState.embeddingSupported');
  });

  it('저장 상태는 제목 옆 보조 문구와 재시도 버튼을 제공하고 상태별 마크를 쓴다', () => {
    const renderSource = method('private renderSaveState(', 'private refreshChatStatusSection');
    expect(renderSource).toContain("'settingsSaveRetry'");
    expect(renderSource).toContain("setAttribute('data-save-state', this.saveState)");
    expect(styles).toMatch(
      /\.superpower-inside-settings-save-state::before[\s\S]*border:\s*1\.5px solid currentColor/,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-save-state\[data-save-state='saved'\]::before[\s\S]*background:\s*var\(--color-green/,
    );
    expect(styles).toMatch(
      /\.superpower-inside-settings-save-state\[data-save-state='error'\]\s*\{[^}]*color:\s*var\(--superpower-inside-danger-text\)/s,
    );
  });

  it('YAML 제외 영역은 토글 명령 핫키·기본 설정 화면 진입·읽기 전용 목록 갱신을 유지한다', () => {
    const source = method('private buildFrontmatterExclusions(', 'private buildSearchQualitySection');
    expect(source).toContain('getDocumentExclusionHotkeyLabel');
    expect(source).toContain('openDocumentExclusionHotkeys');
    expect(source).toContain("t('documentExclusionHotkeyUnset')");
    expect(source).toContain("t('documentExclusionHotkeyUnavailable')");
    expect(source).toContain('getFrontmatterExcludedFiles');
    expect(source).toContain("'aria-live': 'polite'");
    expect(source).not.toContain('removeButton');
    expect(source).not.toContain('.modify(');
    for (const event of ['create', 'modify', 'delete', 'rename']) {
      expect(source).toContain(`this.app.vault.on('${event}', render)`);
    }
    expect(source).toContain('this.app.vault.offref(ref)');
    expect(source).not.toContain('saveSettings(');
    expect(mainSource).toContain('id: TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID');
    expect(mainSource).toContain('toggleDocumentExclusion(this.app, file)');
    const commandStart = mainSource.indexOf('id: TOGGLE_DOCUMENT_EXCLUSION_COMMAND_ID');
    const commandEnd = mainSource.indexOf("id: 'open-ai-chat'", commandStart);
    expect(mainSource.slice(commandStart, commandEnd)).not.toContain('hotkeys:');
  });

  it('설정 탭은 키보드 이동과 tab/tabpanel 관계를 제공한다', () => {
    expect(settingsSource).toContain("tabBar.setAttribute('role', 'tablist')");
    expect(settingsSource).toContain("role: 'tab'");
    expect(settingsSource).toContain("'aria-controls': panelId");
    expect(settingsSource).toContain("role: 'tabpanel'");
    expect(settingsSource).toContain("'aria-labelledby': `superpower-inside-settings-tab-${tab.id}`");
    expect(settingsSource).toContain("event.key === 'ArrowRight'");
    expect(settingsSource).toContain("event.key === 'ArrowLeft'");
    expect(settingsSource).toContain("event.key === 'Home'");
    expect(settingsSource).toContain("event.key === 'End'");
  });

  it('분리된 로그 화면은 없고 Agent Diagnostics가 소유한다', () => {
    expect(settingsSource).not.toContain("| 'logs'");
    expect(settingsSource).not.toContain("id: 'logs'");
    expect(settingsSource).not.toContain('buildLogsTab(');
    expect(existsSync(logViewPath)).toBe(false);
    expect(mainSource).not.toContain('LOG_VIEW_TYPE');
    expect(mainSource).not.toContain('LogView');
  });

  it('로그 레벨 색상 클래스가 CSS에 정의되어 있다', () => {
    for (const level of ['trace', 'debug', 'info', 'notice', 'warn', 'error', 'fatal']) {
      expect(styles).toContain(`.superpower-inside-log-entry--${level}`);
    }
  });

  it('설정 화면에서 제거된 임베딩·BM25·자동 업데이트·성능 보호 UI를 되살리지 않는다', () => {
    for (const removed of [
      'private buildEmbeddingProviderSection(',
      'rag.embeddingProvider',
      'rag.embeddingModel',
      'rag.chunkSize',
      'rag.enableBM25',
      'rag.bm25Weight',
      'rag.performanceGuardEnabled',
      'rag.performanceTuningMode',
      'rag.maxEmbeddingBatchSize',
      'getRagSetupWarning',
      'renderRagUnavailableState',
      'private buildIndexingOptionsSection(',
    ]) {
      expect(settingsSource).not.toContain(removed);
    }
  });
});
