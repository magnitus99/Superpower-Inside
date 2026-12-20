/**
 * 헤드리스 Chrome 검수의 고정 시나리오.
 * preview-verify와 테스트가 같은 목록을 사용합니다.
 */
export const PREVIEW_CASES = [
  {
    name: 'quota-settings-light',
    query: 'check&state=empty&quota=ready&quotaSettings&theme=light&width=800',
    width: 800,
    height: 1050,
  },
  {
    name: 'quota-settings-dark-narrow',
    query: 'check&state=empty&quota=ready&quotaSettings&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'quota-settings-expanded',
    query: 'check&state=empty&quota=ready&quotaSettings&expanded&theme=light&width=800',
    width: 800,
    height: 1100,
  },
  {
    name: 'quota-settings-empty',
    query: 'check&state=empty&quota=empty&quotaSettings&theme=light&width=520',
    width: 520,
    height: 720,
  },
  {
    name: 'quota-settings-disabled',
    query: 'check&state=empty&quota=disabled&quotaSettings&theme=dark&width=520',
    width: 520,
    height: 900,
  },
  {
    name: 'quota-chat-light',
    query: 'check&state=empty&quota=ready&theme=light&width=520',
    width: 520,
    height: 720,
  },
  {
    name: 'quota-chat-error',
    query: 'check&state=empty&quota=error&theme=light&width=320',
    width: 320,
    height: 720,
  },
  {
    name: 'quota-chat-loading-en',
    query: 'check&state=empty&quota=loading&theme=dark&lang=en&width=360',
    width: 360,
    height: 720,
  },
  { name: 'chat-light-narrow', query: 'check&theme=light&width=360', width: 360, height: 720 },
  { name: 'chat-dark-medium', query: 'check&theme=dark&width=520', width: 520, height: 800 },
  {
    name: 'chat-empty-light',
    query: 'check&state=empty&theme=light&width=360',
    width: 360,
    height: 720,
  },
  {
    name: 'chat-error-dark',
    query: 'check&state=error&theme=dark&width=520',
    width: 520,
    height: 800,
  },
  {
    name: 'search-light-narrow',
    query: 'check&state=search&theme=light&width=360',
    width: 360,
    height: 720,
  },
  {
    name: 'search-dark-medium',
    query: 'check&state=search&theme=dark&width=520',
    width: 520,
    height: 800,
  },
  {
    name: 'search-empty-dark',
    query: 'check&state=search&empty&theme=dark&width=360',
    width: 360,
    height: 720,
  },
  {
    name: 'progress-chat-preparing',
    query: 'check&state=empty&progress=preparing&theme=light&width=360',
    width: 360,
    height: 900,
  },
  {
    name: 'progress-chat-preparing-en',
    query: 'check&state=empty&progress=preparing&lang=en&theme=dark&width=320',
    width: 320,
    height: 900,
  },
  {
    name: 'progress-chat-indexing',
    query: 'check&state=empty&progress=indexing&theme=light&width=420',
    width: 420,
    height: 900,
  },
  {
    name: 'progress-chat-indexing-expanded-en',
    query: 'check&state=empty&progress=indexing&expanded&lang=en&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'progress-chat-indexing-existing',
    query: 'check&state=empty&progress=indexing-existing&theme=light&width=420',
    width: 420,
    height: 900,
  },
  {
    name: 'progress-search-indexing-existing',
    query:
      'check&state=search&progress=indexing-existing&idle&expanded&lang=en&theme=dark&width=520',
    width: 520,
    height: 1100,
  },
  {
    name: 'progress-search-preparing-dark',
    query: 'check&state=search&progress=preparing&idle&theme=dark&width=360',
    width: 360,
    height: 1000,
  },
  {
    name: 'progress-chat-failed',
    query: 'check&state=empty&progress=failed&expanded&theme=light&width=420',
    width: 420,
    height: 1100,
  },
  {
    name: 'progress-chat-failed-collapsed',
    query: 'check&state=empty&progress=failed&theme=dark&width=320',
    width: 320,
    height: 1100,
  },
  {
    name: 'progress-search-failed-dark',
    query: 'check&state=search&progress=failed&idle&lang=en&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'progress-failed-missing-en',
    query: 'check&state=empty&progress=failed-missing&theme=light&lang=en&width=320',
    width: 320,
    height: 1100,
  },
  {
    name: 'progress-chat-zoom',
    query: 'check&state=empty&progress=indexing-existing&expanded&zoom=2&theme=light&width=800',
    width: 800,
    height: 1600,
  },
  {
    name: 'settings-index-preparing-dark-narrow',
    query: 'check&state=empty&settingsIndex=preparing&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'settings-index-preparing-light',
    query: 'check&state=empty&settingsIndex=preparing&theme=light&width=520',
    width: 520,
    height: 1100,
  },
  {
    name: 'settings-index-preparing-en',
    query: 'check&state=empty&settingsIndex=preparing&lang=en&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'settings-index-degraded-light',
    query: 'check&state=empty&settingsIndex=degraded&theme=light&width=520',
    width: 520,
    height: 1100,
  },
  {
    name: 'settings-index-degraded-dark',
    query: 'check&state=empty&settingsIndex=degraded&theme=dark&width=520',
    width: 520,
    height: 1100,
  },
  {
    name: 'settings-index-ready-dark-narrow-en',
    query: 'check&state=empty&settingsIndex=ready&lang=en&theme=dark&width=360',
    width: 360,
    height: 1300,
  },
  {
    name: 'settings-index-ready-light',
    query: 'check&state=empty&settingsIndex=ready&theme=light&width=800',
    width: 800,
    height: 1000,
  },
  {
    name: 'settings-index-ready-dark-narrow',
    query: 'check&state=empty&settingsIndex=ready&theme=dark&width=360',
    width: 360,
    height: 1200,
  },
  {
    name: 'settings-index-pending-light',
    query: 'check&state=empty&settingsIndex=pending&theme=light&width=520',
    width: 520,
    height: 1100,
  },
  {
    name: 'settings-index-pending-dark-narrow-en',
    query: 'check&state=empty&settingsIndex=pending&lang=en&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'settings-index-indexing-narrow',
    query: 'check&state=empty&settingsIndex=indexing&theme=dark&width=360',
    width: 360,
    height: 1100,
  },
  {
    name: 'settings-reindex-indexing',
    query: 'check&state=empty&settingsIndex=reindex-indexing&theme=dark&width=360',
    width: 360,
    height: 1000,
  },
  {
    name: 'settings-index-missing-service-en',
    query: 'check&state=empty&settingsIndex=missing&lang=en&theme=light&width=360',
    width: 360,
    height: 1000,
  },
  {
    name: 'settings-reindex-ready',
    query: 'check&state=empty&settingsIndex=reindex-ready&theme=light&width=360',
    width: 360,
    height: 1000,
  },
  {
    name: 'settings-reindex-failure',
    query: 'check&state=empty&settingsIndex=reindex-failure&theme=light&width=520',
    width: 520,
    height: 1000,
  },
  {
    name: 'settings-reindex-missing',
    query: 'check&state=empty&settingsIndex=reindex-missing&lang=en&theme=dark&width=520',
    width: 520,
    height: 1000,
  },
  {
    name: 'settings-general-light',
    query: 'check&state=empty&settings=general&quota=ready&theme=light&width=800',
    width: 800,
    height: 1050,
  },
  {
    name: 'settings-general-dark-narrow',
    query: 'check&state=empty&settings=general&quota=ready&theme=dark&width=360',
    width: 360,
    height: 1150,
  },
  {
    name: 'settings-general-zoom',
    query: 'check&state=empty&settings=general&quota=ready&zoom=2&theme=light&width=800',
    width: 800,
    height: 1500,
  },
  {
    name: 'settings-providers-light',
    query: 'check&state=empty&settings=providers&quota=ready&theme=light&width=800',
    width: 800,
    height: 1250,
  },
  {
    name: 'settings-providers-expanded-dark',
    query: 'check&state=empty&settings=providers&quota=ready&expanded&theme=dark&width=520',
    width: 520,
    height: 1400,
  },
  {
    name: 'settings-providers-empty-narrow',
    query: 'check&state=empty&settings=providers&quota=empty&theme=dark&width=360',
    width: 360,
    height: 900,
  },
  {
    name: 'settings-chat-light',
    query: 'check&state=empty&settings=chat&quota=ready&theme=light&width=800',
    width: 800,
    height: 1200,
  },
  {
    name: 'settings-chat-dark-narrow',
    query: 'check&state=empty&settings=chat&quota=ready&theme=dark&width=360',
    width: 360,
    height: 1200,
  },
  {
    name: 'settings-mcp-light',
    query: 'check&state=empty&settings=mcp&theme=light&width=800',
    width: 800,
    height: 1100,
  },
  {
    name: 'settings-mcp-dark-narrow',
    query: 'check&state=empty&settings=mcp&theme=dark&width=360',
    width: 360,
    height: 1200,
  },
  {
    name: 'settings-reduced-motion',
    query: 'check&state=empty&settingsIndex=ready&reducedMotion=1&theme=dark&width=520',
    width: 520,
    height: 1000,
    reducedMotion: true,
  },
  {
    name: 'settings-scope-light',
    query: 'check&state=empty&settingsIndex=ready&settingsScope&theme=light&width=800',
    width: 800,
    height: 1500,
  },
  {
    name: 'provider-picker-light',
    query: 'check&state=empty&picker=1&theme=light&width=520',
    width: 520,
    height: 760,
  },
  {
    name: 'provider-picker-dark-narrow',
    query: 'check&state=empty&picker=1&theme=dark&width=360',
    width: 360,
    height: 760,
  },
];

/**
 * --only/--list 필터를 적용합니다. 이름이 정확히 같거나 접두사로 시작하면 포함합니다.
 * @param {readonly {name: string}[]} cases
 * @param {readonly string[]} args
 */
export function selectPreviewCases(cases, args) {
  const index = args.indexOf('--only');
  const inline = args.find((arg) => arg.startsWith('--only='));
  const raw = inline?.slice('--only='.length) ?? (index >= 0 ? args[index + 1] : '');
  if (!raw || raw.startsWith('--')) return [...cases];
  const filters = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (filters.length === 0) return [...cases];
  return cases.filter((scenario) =>
    filters.some((filter) => scenario.name === filter || scenario.name.startsWith(filter)),
  );
}
