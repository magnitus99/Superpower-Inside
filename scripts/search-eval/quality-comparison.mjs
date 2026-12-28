// 한국어 활용 비교(NFD) 회귀: 번역 문서 채택·facet 지원·후속 검색 성공 지표를 측정합니다.
const QUESTION = '애스터라인과 브린들윅은 어떻게 다르고 무엇이 같은지 공통 지표로 비교하세요.'.normalize('NFD');
const TRANSLATED_PATHS = ['synthetic/compare-translated-a.md', 'synthetic/compare-translated-b.md'];
const DOCUMENTS = [
  {
    path: TRANSLATED_PATHS[0],
    text: 'Asterline uses a ceramic catch basin.\nAsterline drains only after the upstream latch closes.',
  },
  {
    path: TRANSLATED_PATHS[1],
    text: 'Brindlewick routes overflow to a gravel trench.\nBrindlewick bypasses the trench during a sediment alarm.',
  },
  ...Array.from({ length: 108 }, (_, index) => ({
    path: `synthetic/compare-filler-${String(index).padStart(3, '0')}.md`,
    text: '지표로 점검한다.',
  })),
];

function isFollowupRequest(messages) {
  const user = [...messages].reverse().find((message) => message.role === 'user');
  if (!user || typeof user.content !== 'string') return false;
  try {
    const parsed = JSON.parse(user.content);
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      'discovery' in parsed && !('evidence' in parsed));
  } catch {
    return false;
  }
}

function dossierFrom(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user' || typeof message.content !== 'string') continue;
    try {
      const parsed = JSON.parse(message.content);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.evidence) && parsed.answerPlan) return parsed;
    } catch { /* correction instructions are plain text, not a dossier. */ }
  }
  return null;
}

function validAnswer(dossier) {
  const supported = (dossier?.answerPlan?.facets ?? []).filter((facet) => facet.status === 'supported');
  const choices = dossier?.paragraphContract?.supportChoices;
  if (Array.isArray(choices)) {
    const keys = supported
      .map((facet) => choices.find((choice) => choice.facetId === facet.id)?.key)
      .filter(Boolean);
    return JSON.stringify({ paragraphs: [{ text: 'Synthetic grounded comparison.', supports: keys }] });
  }
  return JSON.stringify({
    paragraphs: supported.map((facet) => ({
      text: 'Synthetic grounded comparison.',
      sources: [facet.sourceIds[0]],
      covers: [facet.id],
    })),
  });
}

function providerFor() {
  const state = { answerCalls: 0, followupCalls: 0 };
  const provider = {
    streamChat: async (messages, onChunk) => {
      if (isFollowupRequest(messages)) {
        state.followupCalls += 1;
        onChunk({
          content: JSON.stringify({ subjects: [
            { anchor: '애스터라인', identity: 'Asterline', query: 'Asterline comparison' },
            { anchor: '브린들윅', identity: 'Brindlewick', query: 'Brindlewick comparison' },
          ] }),
          done: true,
        });
        return Promise.resolve();
      }
      state.answerCalls += 1;
      onChunk({ content: validAnswer(dossierFrom(messages)), done: true });
      return Promise.resolve();
    },
  };
  return { provider, state };
}

export async function runComparisonQuality(runtime, ledger) {
  runtime.clearQueryExpansionCache();
  const product = await runtime.createSyntheticProduct(DOCUMENTS, ledger);
  const { provider, state } = providerFor();
  const testCase = {
    question: QUESTION,
    terms: [],
    hardExcludedPaths: [],
    information: [],
    expectNoAnswer: false,
  };
  try {
    product.host.expandQuery = async (facets) => {
      const ids = new Set(facets.map((facet) => facet.id));
      const expansion = {};
      if (ids.has('subject-0')) expansion['subject-0'] = ['Asterline'];
      if (ids.has('subject-1')) expansion['subject-1'] = ['Brindlewick'];
      return Object.keys(expansion).length ? expansion : null;
    };
    const { result, source } = await runtime.runProductAnswerCase(product.host, testCase, ledger, { provider });
    const evidencePaths = new Set(result.dossier.evidence.map((item) => item.path));
    const translatedHits = TRANSLATED_PATHS.filter((path) => evidencePaths.has(path)).length;
    const subjectFacets = (result.dossier.answerPlan?.facets ?? []).filter((facet) => facet.kind === 'subject');
    const supportedFacets = subjectFacets.filter((facet) => facet.status === 'supported').length;
    const selection = result.diagnostics?.stageTrace?.selectionAndFollowup;
    const followupSearched = selection?.followup === 'searched';
    const verifiedCitations = result.citations.every((citation) => citation.status === 'verified')
      ? result.citations.length
      : -1;
    const translatedHitAdoptionRate = translatedHits / TRANSLATED_PATHS.length;
    const facetSupportRate = subjectFacets.length > 0 ? supportedFacets / subjectFacets.length : 0;
    const followupSuccessRate = followupSearched ? 1 : 0;
    const passed = source.searchPlan?.mode === 'comparison' &&
      source.searchPlan.failedFacetIds?.length === 0 &&
      result.outcome === 'answered' &&
      translatedHitAdoptionRate === 1 &&
      facetSupportRate === 1 &&
      followupSuccessRate === 1 &&
      verifiedCitations > 0;
    return {
      passed,
      cases: 1,
      failures: passed ? 0 : 1,
      translatedHitAdoptionRate,
      facetSupportRate,
      followupSuccessRate,
      results: [{
        scenario: 'nfd-korean-comparison',
        passed,
        answered: result.outcome === 'answered',
        evidenceOnly: result.outcome === 'evidence-only',
        translatedHits,
        translatedTotal: TRANSLATED_PATHS.length,
        supportedFacets,
        totalFacets: subjectFacets.length,
        followupSearched,
        providerCalls: state.answerCalls,
        followupCalls: state.followupCalls,
        verifiedCitations,
        translatedHitAdoptionRate,
        facetSupportRate,
        followupSuccessRate,
      }],
    };
  } finally {
    product.host.expandQuery = undefined;
    product.close();
  }
}
