import {
  getProviderProfileDisplayName,
  resolveProviderProfileTone,
  SuperpowerInsideSettingTab,
} from '../../src/settings';
import { ProviderQuotaService } from '../../src/llm/provider-quota-service';
import { getProviderQuotaDisplay } from '../../src/llm/provider-quota-display';
import {
  providerStrategyUsesEditableBaseUrl,
  showsProviderModelApiFormat,
} from '../../src/llm/provider-api-format';
import { initializeChatGPTOAuth } from '../../src/llm/chatgpt-oauth';
import { initializeGoogleGeminiOAuth } from '../../src/llm/google-gemini-oauth';
import { normalizeProviderQuotaRust } from '../../src/core/rust-core';
import { t } from '../../src/i18n';

function elementsByAria(root, label) {
  return Array.from(root.querySelectorAll('[aria-label]')).filter(
    (element) => element.getAttribute('aria-label') === label,
  );
}

function hasAria(root, label) {
  return elementsByAria(root, label).length > 0;
}

function normalizedQuota(format, payload) {
  const snapshot = normalizeProviderQuotaRust(format, payload);
  if (!snapshot) throw Error(`합성 ${format} 한도 정규화 실패`);
  return { status: 'ready', snapshot };
}

/** 실제 공통 캐시·설정 목록·ChatView를 합성 응답으로 연결하며 외부 요청은 하지 않습니다. */
export async function createQuotaPreview({ app, plugin, params }) {
  const scenario = params.get('quota');
  const parity = scenario === 'parity';
  const model = {
    id: 'example-model',
    kind: 'general',
    verification: { chatStatus: 'success' },
  };
  const first = {
    id: 'quota-example',
    name: 'OpenCode Go',
    strategy: 'opencode',
    enabled: scenario !== 'disabled',
    apiKey: 'synthetic-key',
    baseUrl: 'https://opencode.ai/inference/go',
    models: [structuredClone(model)],
  };
  const custom = {
    ...first,
    id: 'quota-custom',
    name: 'Custom endpoint',
    strategy: 'openAICompatible',
    enabled: true,
    baseUrl: 'https://example.invalid/v1',
    models: [structuredClone(model)],
  };
  const credits = {
    ...first,
    id: 'quota-credits',
    name: 'OpenRouter',
    strategy: 'openRouter',
    enabled: true,
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [structuredClone(model)],
  };
  const commandCode = {
    ...first,
    id: 'quota-command-code',
    name: 'Command Code',
    strategy: 'commandCode',
    enabled: true,
    apiKey: 'user_synthetic',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    models: [structuredClone(model)],
  };
  const chatgpt = {
    ...first,
    id: 'quota-chatgpt',
    name: 'ChatGPT',
    strategy: 'openAIChatGPT',
    enabled: true,
    apiKey: '',
    baseUrl: '',
    models: [structuredClone(model)],
  };
  const geminiOAuth = {
    ...first,
    id: 'quota-gemini-oauth',
    name: 'Gemini OAuth',
    strategy: 'gemini',
    geminiAuthMode: 'oauth',
    enabled: true,
    apiKey: '',
    baseUrl: '',
    models: [structuredClone(model)],
  };
  const geminiKey = {
    ...first,
    id: 'quota-gemini-key',
    name: 'Gemini API',
    strategy: 'gemini',
    geminiAuthMode: 'apiKey',
    enabled: true,
    apiKey: 'AIza-synthetic',
    baseUrl: '',
    models: [structuredClone(model)],
  };
  const opencodeZen = {
    ...first,
    id: 'quota-opencode-zen',
    name: 'OpenCode Zen',
    strategy: 'opencode',
    enabled: true,
    apiKey: 'oc_synthetic',
    baseUrl: 'https://opencode.ai/inference',
    models: [structuredClone(model)],
  };
  const openai = {
    ...first,
    id: 'quota-openai',
    name: 'OpenAI',
    strategy: 'openai',
    enabled: true,
    apiKey: 'sk-synthetic',
    baseUrl: 'https://api.openai.com/v1',
    models: [structuredClone(model)],
  };
  const claude = {
    ...first,
    id: 'quota-claude',
    name: 'Claude',
    strategy: 'claude',
    enabled: true,
    apiKey: 'sk-ant-synthetic',
    baseUrl: 'https://api.anthropic.com',
    models: [structuredClone(model)],
  };
  const ollamaCloud = {
    ...first,
    id: 'quota-ollama-cloud',
    name: 'Ollama Cloud',
    strategy: 'ollamaCloud',
    enabled: true,
    apiKey: 'ollama-synthetic',
    baseUrl: 'https://ollama.com',
    models: [structuredClone(model)],
  };
  const ollamaLocal = {
    ...first,
    id: 'quota-ollama-local',
    name: 'Ollama Local',
    strategy: 'ollama',
    enabled: true,
    apiKey: '',
    baseUrl: 'http://localhost:11434',
    models: [structuredClone(model)],
  };
  if (parity) {
    const secrets = new Map();
    const storage = {
      getSecret: (id) => secrets.get(id) ?? null,
      setSecret: (id, value) => {
        secrets.set(id, value);
      },
      listSecrets: () => [...secrets.keys()],
    };
    app.secretStorage = storage;
    storage.setSecret(
      'superpower-inside-chatgpt-oauth-quota-chatgpt',
      JSON.stringify({
        accessToken: 'synthetic-access',
        refreshToken: 'synthetic-refresh',
        accountId: 'synthetic-account',
        expiresAt: Date.now() + 3_600_000,
      }),
    );
    storage.setSecret(
      'superpower-inside-gemini-oauth-quota-gemini-oauth',
      JSON.stringify({
        accessToken: 'synthetic-access',
        refreshToken: 'synthetic-refresh',
        expiresAt: Date.now() + 3_600_000,
        projectId: 'synthetic-project',
      }),
    );
    initializeChatGPTOAuth(app);
    initializeGoogleGeminiOAuth(app);
  }
  const parityProfiles = [
    first,
    custom,
    credits,
    commandCode,
    chatgpt,
    geminiOAuth,
    geminiKey,
    opencodeZen,
    openai,
    claude,
    ollamaCloud,
    ollamaLocal,
  ];
  plugin.settings.providerProfiles =
    scenario === 'empty' ? [] : parity ? parityProfiles : [first, custom, credits];
  plugin.settings.chat.defaultModel = scenario === 'empty' ? '' : `profile:${first.id}:${model.id}`;
  plugin.settings.autoSaveEnabled = false;
  const commandCodePayload = {
    credits: { monthlyCredits: 7.69, purchasedCredits: 1, freeCredits: 0.31 },
    windowLimits: {
      limited: true,
      fiveHour: { used: 3, cap: 14, exceeded: false, resetAt: 0 },
      weekly: { used: 5, cap: 35, exceeded: false, resetAt: 1797683379006 },
    },
  };
  const responses = new Map([
    [
      first.id,
      {
        status: 'ready',
        snapshot: {
          windows: [
            { id: 'actual-week', remainingPercent: 2.0000000000000004, durationSeconds: 604800 },
            { id: 'actual-short', remainingPercent: 80, durationSeconds: 18000 },
          ],
          credits: [],
        },
      },
    ],
    [custom.id, { status: 'unsupported' }],
    [
      credits.id,
      { status: 'ready', snapshot: { windows: [], credits: [{ remaining: 12.4, unit: 'USD' }] } },
    ],
    [commandCode.id, normalizedQuota('command-code', commandCodePayload)],
    [
      chatgpt.id,
      normalizedQuota('chatgpt', {
        rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18000 } },
      }),
    ],
    [
      geminiOAuth.id,
      normalizedQuota('gemini', {
        quota: { buckets: [{ modelId: 'gemini-synthetic', remainingFraction: 0.3 }] },
        creditInfo: {
          paidTier: {
            availableCredits: [{ creditType: 'GOOGLE_ONE_AI', creditAmount: '12' }],
          },
        },
      }),
    ],
    [geminiKey.id, { status: 'unavailable', reason: 'not-exposed' }],
    [opencodeZen.id, { status: 'unavailable', reason: 'not-exposed' }],
    [openai.id, { status: 'unavailable', reason: 'not-exposed' }],
    [claude.id, { status: 'unavailable', reason: 'not-exposed' }],
    [
      ollamaCloud.id,
      normalizedQuota('ollama-cloud', {
        included: { allowance_usd: 100, balance_usd: 20 },
        purchased: { balance_usd: 8 },
      }),
    ],
    [ollamaLocal.id, { status: 'not-applicable' }],
  ]);
  if (scenario === 'error')
    responses.set(first.id, { status: 'unavailable', reason: 'permission' });
  plugin.providerQuota = new ProviderQuotaService({
    getProfiles: () => plugin.settings.providerProfiles,
    getIntervalSeconds: () => plugin.settings.quotaCheckIntervalSeconds,
    identity: (profile) => JSON.stringify([profile.id, profile.enabled, profile.apiKey]),
    fetchQuota: async (profile) =>
      scenario === 'loading' && profile.id === first.id
        ? new Promise(() => {})
        : responses.get(profile.id),
    onChange: (profileId) =>
      plugin.refreshBus.emit('quota', { status: 'success', detail: profileId }),
  });
  const saves = [];
  plugin.saveSettings = async (options) => {
    saves.push(options);
    plugin.providerQuota.configure();
    return { success: true };
  };
  plugin.providerQuota.start();
  for (let flush = 0; flush < 8; flush++) await Promise.resolve();
  let tab;
  let root;
  return {
    mount() {
      if (!params.has('quotaSettings')) return;
      tab = new SuperpowerInsideSettingTab(app, plugin);
      root = tab.containerEl;
      root.addClass('view-content', 'superpower-inside-settings-root');
      root.setAttribute('lang', plugin.settings.language);
      document.getElementById('preview-leaf').replaceChildren(root);
      tab.buildProvidersTab(root);
      tab.labelSettingsControls?.(root);
      tab.registerQuotaRefreshEvents();
      if (params.has('expanded'))
        root
          .querySelector('.superpower-inside-provider-disclosure > .superpower-inside-disclosure-button')
          ?.click();
    },
    async check() {
      const checks = [];
      const check = (condition, label) => {
        if (!condition) throw Error(`한도 검수 실패: ${label}`);
        checks.push(label);
      };
      const expected = getProviderQuotaDisplay(first, plugin.providerQuota.get(first.id)).text;
      if (root) {
        const values = root.querySelectorAll('.superpower-inside-provider-quota');
        check(values.length === plugin.settings.providerProfiles.length, '모든 연결명 옆 표시');
        if (scenario !== 'empty') {
          check(values[0].textContent === expected, '설정의 실제 공통 캐시 표시');
          check(!/\.\d{3,}/.test(values[0].textContent), '부동소수 잔차 없는 표시');
          check(values[1].textContent === t('quotaUnsupported'), '사용자 지정 자동 조회 미지원');
          check(values[2].textContent.includes('12.40'), 'OpenRouter 잔여 크레딧');
          if (parity) {
            const disclosures = Array.from(
              root.querySelectorAll('.superpower-inside-provider-disclosure'),
            );
            check(
              disclosures.length === plugin.settings.providerProfiles.length,
              '모든 제공자 설정 행',
            );
            for (const [index, profile] of plugin.settings.providerProfiles.entries()) {
              const display = getProviderQuotaDisplay(
                profile,
                plugin.providerQuota.get(profile.id),
              );
              check(
                values[index].textContent === display.text,
                `모든 제공자 한도 표시 ${profile.name}`,
              );
              check(
                values[index].dataset.quotaStatus === display.status,
                `모든 제공자 한도 상태 ${profile.name}`,
              );
              check(
                values[index].title === display.description &&
                  values[index].getAttribute('aria-label') === display.description,
                `모든 제공자 한도 설명 ${profile.name}`,
              );
              check(
                !/\.\d{3,}/.test(values[index].textContent),
                `부동소수 잔차 없는 표시 ${profile.name}`,
              );

              const row = disclosures[index];
              const tone = resolveProviderProfileTone(profile);
              const expectedStatusTone =
                tone === 'ready'
                  ? 'success'
                  : tone === 'failed'
                    ? 'danger'
                    : tone === 'needs-key' || tone === 'needs-url' || tone === 'needs-models'
                      ? 'warning'
                      : 'neutral';
              check(row?.dataset.providerKey === profile.id, `제공자 행 식별 ${profile.name}`);
              check(
                row?.querySelector('.superpower-inside-provider-title-name')?.textContent ===
                  getProviderProfileDisplayName(profile),
                `제공자 이름 ${profile.name}`,
              );
              check(
                row?.querySelector('.superpower-inside-disclosure-description')?.textContent ===
                  t('providerModelCountLine', { general: profile.models.length }),
                `제공자 모델 수 ${profile.name}`,
              );
              const status = row?.querySelector('.superpower-inside-provider-disclosure-status');
              check(
                status?.classList.contains('superpower-inside-tone-status') === true &&
                  status?.dataset.providerTone === tone &&
                  status?.classList.contains(`is-${expectedStatusTone}`) === true &&
                  Boolean(status?.textContent?.trim()),
                `제공자 상태 표시 ${profile.name}`,
              );
              check(
                Boolean(
                  row
                    ?.querySelector('.superpower-inside-disclosure-value-content')
                    ?.contains(status ?? null),
                ),
                `제공자 값 클러스터 ${profile.name}`,
              );
              check(
                Boolean(row?.querySelector('.superpower-inside-provider-connection-group')),
                `제공자 연결 설정 ${profile.name}`,
              );
              check(hasAria(row, t('enabled')), `제공자 활성 토글 ${profile.name}`);
              check(hasAria(row, t('settingsAuto244')), `제공자 이름 입력 ${profile.name}`);
              check(
                hasAria(row, t('providerStrategyLabel')),
                `제공자 종류 선택 ${profile.name}`,
              );

              const isOAuthGemini =
                profile.strategy === 'gemini' && profile.geminiAuthMode === 'oauth';
              const editableBaseUrl =
                providerStrategyUsesEditableBaseUrl(profile.strategy) && !isOAuthGemini;
              check(
                hasAria(row, t('providerBaseUrl')) === editableBaseUrl,
                `제공자 기본 주소 입력 ${profile.name}`,
              );
              const showsApiKey =
                profile.strategy !== 'openAIChatGPT' && !isOAuthGemini;
              check(
                hasAria(row, t('apiKey')) === showsApiKey,
                `제공자 API 키 입력 ${profile.name}`,
              );
              check(
                Boolean(row?.querySelector('.superpower-inside-chatgpt-login')) ===
                  (profile.strategy === 'openAIChatGPT'),
                `ChatGPT 로그인 표시 ${profile.name}`,
              );
              check(
                Boolean(row?.querySelector('.superpower-inside-gemini-login')) === isOAuthGemini,
                `Gemini 로그인 표시 ${profile.name}`,
              );
              check(
                hasAria(row, t('geminiAuthModeLabel')) === (profile.strategy === 'gemini'),
                `Gemini 인증 방식 선택 ${profile.name}`,
              );
              check(
                hasAria(row, t('providerOpenCodePlanName')) === (profile.strategy === 'opencode'),
                `OpenCode 플랜 선택 ${profile.name}`,
              );

              check(
                Boolean(row?.querySelector('.superpower-inside-provider-profile-model-section')),
                `제공자 모델 섹션 ${profile.name}`,
              );
              const modelItems = row?.querySelectorAll('.superpower-inside-provider-model-row');
              check(
                modelItems?.length === profile.models.length,
                `제공자 모델 목록 ${profile.name}`,
              );
              check(
                Boolean(row?.querySelector('.superpower-inside-provider-model-fetch-btn')),
                `제공자 모델 가져오기 ${profile.name}`,
              );
              check(
                elementsByAria(row, t('providerTestChatModel')).length === profile.models.length,
                `제공자 모델 검증 버튼 ${profile.name}`,
              );
              check(
                hasAria(row, t('providerChatModelId')),
                `제공자 수동 모델 입력 ${profile.name}`,
              );
              const formatBadges = row?.querySelectorAll('.superpower-inside-provider-model-format');
              check(
                formatBadges?.length ===
                  (showsProviderModelApiFormat(profile.strategy) ? profile.models.length : 0),
                `제공자 모델 형식 배지 ${profile.name}`,
              );
              check(
                [...(modelItems ?? [])].every(
                  (item) =>
                    Boolean(
                      item.querySelector(
                        '.superpower-inside-tone-status.superpower-inside-provider-model-capability',
                      ),
                    ) && Boolean(item.querySelector('.superpower-inside-row-actions .superpower-inside-icon-button')),
                ),
                `제공자 모델 행 상태·제어 ${profile.name}`,
              );
            }
          }
        }
        const input = root.querySelector('[data-quota-interval]');
        check(input?.value === '30' && input.type === 'number', '빈 연결에도 기본 30초 입력 표시');
        check(
          input.min === '10' && input.max === '3600' && input.step === '1',
          '입력 경계·정수 계약',
        );
        input.focus();
        const change = async (value) => {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await tab.saveChain;
          await Promise.resolve();
        };
        for (const invalid of ['', '9', '3601', '12.5']) {
          await change(invalid);
          check(
            plugin.settings.quotaCheckIntervalSeconds === 30,
            `잘못된 간격 보존 ${invalid || 'empty'}`,
          );
        }
        await change('60');
        check(
          plugin.settings.quotaCheckIntervalSeconds === 60 && saves.length === 1,
          '60초 저장 연결',
        );
        check(!saves[0].reinitSearch && !saves[0].reinitMcp, '간격 저장은 검색·MCP 재초기화 없음');
        plugin.refreshBus.emit('quota', { status: 'error', detail: first.id });
        check(
          root.querySelector('[data-quota-interval]') === input && document.activeElement === input,
          '한도 갱신 시 DOM·입력 포커스 보존',
        );
        if (scenario === 'ready') {
          responses.set(first.id, {
            status: 'ready',
            snapshot: {
              windows: [{ id: 'new-window', period: 'week', remainingPercent: 0 }],
              credits: [],
            },
          });
          first.apiKey = 'synthetic-key-rotated';
          plugin.providerQuota.configure();
          await Promise.resolve();
          await Promise.resolve();
          check(values[0].textContent.includes('0%'), '실제 캐시 이벤트로 0% 갱신');
          responses.set(first.id, {
            status: 'ready',
            snapshot: {
              windows: [
                {
                  id: 'actual-week',
                  remainingPercent: 2.0000000000000004,
                  durationSeconds: 604800,
                },
              ],
              credits: [],
            },
          });
          first.apiKey = 'synthetic-key';
        }
        if (parity) {
          const commandIndex = plugin.settings.providerProfiles.findIndex(
            (profile) => profile.strategy === 'commandCode',
          );
          const commandProfile = plugin.settings.providerProfiles[commandIndex];
          const otherIndex = plugin.settings.providerProfiles.findIndex(
            (profile) => profile.id === credits.id,
          );
          const otherBefore = values[otherIndex].textContent;
          responses.set(
            commandProfile.id,
            normalizedQuota('command-code', {
              credits: { monthlyCredits: 4.5, purchasedCredits: 0, freeCredits: 0.5 },
              windowLimits: {
                limited: true,
                fiveHour: { used: 1, cap: 14 },
                weekly: { used: 17.5, cap: 35 },
              },
            }),
          );
          commandProfile.apiKey = 'user_synthetic_rotated';
          plugin.providerQuota.configure();
          for (let flush = 0; flush < 4; flush++) await Promise.resolve();
          const rotatedDisplay = getProviderQuotaDisplay(
            commandProfile,
            plugin.providerQuota.get(commandProfile.id),
          );
          check(
            values[commandIndex].textContent === rotatedDisplay.text &&
              rotatedDisplay.text.includes('50%'),
            'Command Code 한도 갱신',
          );
          check(values[otherIndex].textContent === otherBefore, '다른 제공자 한도 표시 보존');
          responses.set(commandProfile.id, normalizedQuota('command-code', commandCodePayload));
          commandProfile.apiKey = 'user_synthetic';
          plugin.providerQuota.configure();
          for (let flush = 0; flush < 4; flush++) await Promise.resolve();
        }
        await change('30');
        if (params.has('expanded'))
          check(
            root
              .querySelector('.superpower-inside-provider-disclosure > .superpower-inside-disclosure-button')
              ?.getAttribute('aria-expanded') === 'true',
            '갱신 후 펼침 상태 보존',
          );
      } else {
        const value = document.querySelector('.superpower-inside-chat-quota');
        if (scenario === 'empty' || scenario === 'disabled')
          check(value?.hidden === true, '선택 모델 없을 때 이전 한도 숨김');
        else {
          check(value?.textContent === expected && !value.hidden, '모델 선택 옆 공통 표시');
          check(value?.getAttribute('aria-live') === 'polite', '모델 선택 옆 한도 live region');
          const select = document.querySelector('.superpower-inside-chat-model-select');
          select.value = `profile:${credits.id}:${model.id}`;
          select.dispatchEvent(new Event('change'));
          check(
            value.textContent.includes('12.40') && !value.textContent.includes('%'),
            '모델 변경은 해당 연결 크레딧 표시',
          );
          select.value = plugin.settings.chat.defaultModel;
          select.dispatchEvent(new Event('change'));
          check(value.textContent === expected, '선택 복귀 시 이전 연결 캐시 표시');
          if (parity) {
            const expectedOptions = plugin.settings.providerProfiles
              .map((profile) => [
                `profile:${profile.id}:${model.id}`,
                `${getProviderProfileDisplayName(profile)} / ${model.id}`,
              ])
              .sort((left, right) =>
                left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0,
              );
            const renderedOptions = Array.from(select.options).map((option) => [
              option.value,
              option.text,
            ]);
            check(
              JSON.stringify(renderedOptions) === JSON.stringify(expectedOptions),
              '모든 제공자 채팅 모델 옵션 라벨·정렬',
            );
            for (const profile of plugin.settings.providerProfiles) {
              select.value = `profile:${profile.id}:${model.id}`;
              select.dispatchEvent(new Event('change'));
              const display = getProviderQuotaDisplay(
                profile,
                plugin.providerQuota.get(profile.id),
              );
              check(
                value?.textContent === display.text && !value.hidden,
                `모델 선택 옆 한도 표시 ${profile.name}`,
              );
              check(
                value?.dataset.quotaStatus === display.status,
                `모델 선택 옆 한도 상태 ${profile.name}`,
              );
              check(value?.getAttribute('aria-live') === 'polite', '한도 live region 유지');
            }
            select.value = plugin.settings.chat.defaultModel;
            select.dispatchEvent(new Event('change'));
            check(value.textContent === expected, '모든 제공자 순회 뒤 기본 선택 복원');
          }
        }
      }
      check(document.documentElement.scrollWidth <= window.innerWidth, '한도·간격 가로 넘침 없음');
      return checks;
    },
  };
}
