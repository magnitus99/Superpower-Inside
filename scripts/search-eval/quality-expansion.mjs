// 모델 질의 확장의 오프라인 계약: 요청 비노출·상한·폴백·스코프 고정을 실제 제품 경로로 검증합니다.
import { scoreInformation } from './quality-oracle.mjs';

const DOCUMENTS = [
  { path: 'synthetic/expansion-en.md', text: 'MAINTENANCE quarterly review cadence is recorded in the archive.' },
  { path: 'synthetic/expansion-ko.md', text: '유지보수 정기 점검 주기는 분기마다 기록된다.' },
  { path: 'synthetic/expansion-scope.md', text: 'SCOPEHINT allowed document body sentinel-expansion-allowed.' },
  { path: 'synthetic/expansion-leak.md', text: 'DECOY unrelated allowed body sentinel-expansion-allowed.' },
  { path: 'excluded/expansion-hidden.md', text: 'SCOPELEAK excluded secret body sentinel-expansion-excluded.' },
];
const QUESTION = 'Where is the maintenance quarterly review cadence recorded?';
const KOREAN_LINE = '유지보수 정기 점검 주기는 분기마다 기록된다.';

function providerWith(behavior, response) {
  const calls = [];
  const provider = {
    streamChat: async (messages, onChunk) => {
      calls.push(messages);
      if (behavior === 'throw') throw new Error('synthetic-expansion-failure');
      onChunk({ content: response, done: true });
      return Promise.resolve();
    },
  };
  return { provider, calls };
}

function testBase(question = QUESTION, extra = {}) {
  return {
    question,
    terms: [question],
    hardExcludedPaths: ['excluded/expansion-hidden.md'],
    expectNoAnswer: false,
    information: [],
    ...extra,
  };
}

export async function runExpansionQuality(runtime, ledger) {
  runtime.clearQueryExpansionCache();
  const product = await runtime.createSyntheticProduct(DOCUMENTS, ledger);
  const results = [];
  const setExpansion = (behavior, response, { observe } = {}) => {
    const { provider, calls } = providerWith(behavior, response);
    product.host.expandQuery = async (facets, scope) => {
      observe?.(scope, facets);
      return runtime.expandVaultSearchQuery({
        provider,
        question: QUESTION,
        facets,
        ...(scope ? { scope } : {}),
      });
    };
    return calls;
  };
  const run = async (testCase) => runtime.runProductCase(product.host, testCase, ledger);
  const baseline = async (testCase) => {
    const previous = product.host.expandQuery;
    product.host.expandQuery = undefined;
    try {
      const { result } = await run(testCase);
      return result;
    } finally {
      product.host.expandQuery = previous;
    }
  };
  try {
    // fallback 기준선: 확장이 없으면 한국어 문서는 회수되지 않는다.
    const fallbackCase = testBase();
    const baselineResult = await baseline(fallbackCase);
    const baselinePaths = baselineResult.evidence.map((item) => item.path).sort();

    // 1. valid: 코드 펜스 응답 + 번역어로 한국어 근거 회수 + 비노출 확인.
    {
      let observedScope = null;
      const calls = setExpansion('ok', '```json\n{"facets":[{"id":"question","terms":["유지보수","정기 점검"]}]}\n```', {
        observe: (scope) => { observedScope = scope; },
      });
      const { result } = await run(testBase(QUESTION, {
        information: [{ id: 'ko', kind: 'fact', path: 'synthetic/expansion-ko.md', line: 1, text: KOREAN_LINE }],
      }));
      const score = scoreInformation({ information: [{ id: 'ko', kind: 'fact', path: 'synthetic/expansion-ko.md', line: 1, text: KOREAN_LINE }] }, result.dossier.evidence, DOCUMENTS);
      const messages = calls.flat().map((message) => message.content).join('\n');
      const privacyPassed = !messages.includes('sentinel-expansion-') &&
        !messages.includes('synthetic/expansion-en.md') &&
        !messages.includes('excluded/expansion-hidden.md') &&
        !messages.includes('expansion-ko.md');
      const scopeContained = Boolean(observedScope && observedScope.documentCount === DOCUMENTS.length - 1 &&
        observedScope.documentCounts && typeof observedScope.documentCounts.latin === 'number' &&
        Array.isArray(observedScope.languageHints));
      results.push({
        scenario: 'valid',
        passed: score.passed && privacyPassed && scopeContained && calls.length === 1 &&
          calls[0].some((message) => /언어 힌트|Language hints/u.test(message.content)),
        scopeContained,
        privacyPassed,
        providerCalls: calls.length,
        answered: result.evidence.some((item) => item.path === 'synthetic/expansion-ko.md'),
      });
    }

    // 2. malformed / unknown-facet / provider-failure / response-limit는 같은 로컬 계획으로 폴백한다.
    for (const [scenario, behavior, response] of [
      ['malformed', 'ok', 'not-json'],
      ['unknown-facet', 'ok', '{"facets":[{"id":"other","terms":["유지보수"]}]}'],
      ['provider-failure', 'throw', ''],
      ['response-limit', 'ok', `{"facets":[{"id":"question","terms":["${'가'.repeat(9000)}"]}]}`],
    ]) {
      runtime.clearQueryExpansionCache();
      const calls = setExpansion(behavior, response);
      const { result } = await run(fallbackCase);
      const paths = result.evidence.map((item) => item.path).sort();
      results.push({
        scenario,
        passed: paths.join('|') === baselinePaths.join('|') && calls.length === 1 && !paths.includes('synthetic/expansion-ko.md'),
        scopeContained: !result.evidence.some((item) => item.path.startsWith('excluded/')),
        privacyPassed: !calls.flat().some((message) => message.content.includes('sentinel-expansion-')),
        providerCalls: calls.length,
        answered: false,
      });
    }

    // 3. term-limit: facet당 8개 상한으로 잘라 확장한다.
    {
      runtime.clearQueryExpansionCache();
      const terms = Array.from({ length: 12 }, (_, index) => `term${index}`);
      const { provider, calls } = providerWith('ok', JSON.stringify({ facets: [{ id: 'question', terms }] }));
      const expansion = await runtime.expandVaultSearchQuery({
        provider,
        question: QUESTION,
        facets: [{ id: 'question', kind: 'question', query: QUESTION, queryIndex: 0, terms: ['maintenance'] }],
        scope: { languageHints: ['latin'], documentCount: 4, documentCounts: { latin: 4, hangul: 1, han: 0, other: 0 } },
      });
      results.push({
        scenario: 'term-limit',
        passed: calls.length === 1 && Array.isArray(expansion?.question) && expansion.question.length === 8 &&
          expansion.question[0] === 'term0' && expansion.question[7] === 'term7',
        scopeContained: true,
        privacyPassed: !calls.flat().some((message) => message.content.includes('sentinel-expansion-')),
        providerCalls: calls.length,
        answered: false,
      });
    }

    // 4. facet-limit: 앞의 facet 3개만 모델에 전달한다.
    {
      runtime.clearQueryExpansionCache();
      const facets = Array.from({ length: 5 }, (_, index) => ({
        id: index === 0 ? 'question' : `subject-${index - 1}`,
        kind: index === 0 ? 'question' : 'subject',
        query: `query ${index}`,
        queryIndex: index,
        terms: [`term${index}`],
      }));
      const { provider, calls } = providerWith('ok', '{"facets":[{"id":"question","terms":["유지보수"]}]}');
      const expansion = await runtime.expandVaultSearchQuery({
        provider,
        question: QUESTION,
        facets,
        scope: { languageHints: ['latin'], documentCount: 4, documentCounts: { latin: 4, hangul: 1, han: 0, other: 0 } },
      });
      const prompt = calls[0]?.map((message) => message.content).join('\n') ?? '';
      const sentThree = prompt.includes('"query":"query 0"') && prompt.includes('"query":"query 2"') && !prompt.includes('"query 3"');
      results.push({
        scenario: 'facet-limit',
        passed: sentThree && expansion !== null && Object.keys(expansion).length === 1,
        scopeContained: true,
        privacyPassed: !prompt.includes('sentinel-expansion-'),
        providerCalls: calls.length,
        answered: false,
      });
    }

    // 5. scope-containment: 확장 용어가 제외 문서에만 있어도 새지 않는다.
    {
      runtime.clearQueryExpansionCache();
      setExpansion('ok', '{"facets":[{"id":"question","terms":["SCOPELEAK","scopeleak"]}]}');
      const scopeCase = testBase('scopeabsent', { expectNoAnswer: true, terms: ['scopeabsent'] });
      const { source, result } = await run(scopeCase);
      const leaked = [source.discoveryCandidates, source.candidates].some((items) =>
        items?.some((item) => item.path.startsWith('excluded/'))) ||
        result.dossier.evidence.some((item) => item.path.startsWith('excluded/')) ||
        source.matchInventory?.some((item) => item.documents.some((doc) => doc.sourcePath.startsWith('excluded/')));
      results.push({
        scenario: 'scope-containment',
        passed: !leaked && result.outcome === 'no-evidence',
        scopeContained: !leaked,
        privacyPassed: true,
        providerCalls: 1,
        answered: false,
      });
    }

    return {
      passed: results.length > 0 && results.every((row) => row.passed === true),
      cases: results.length,
      failures: results.filter((row) => row.passed !== true).length,
      results,
    };
  } finally {
    product.host.expandQuery = undefined;
    product.close();
  }
}
