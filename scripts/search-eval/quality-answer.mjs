// 답변 계약·1회 교정·evidence-only 폴백을 실제 제품 reviewIndexedVault 경로로 검증합니다.
import { qualityFixture } from './quality-fixture.mjs';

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

function providerFor(respond) {
  const state = { answerCalls: 0, followupCalls: 0 };
  const provider = {
    streamChat: async (messages, onChunk) => {
      if (isFollowupRequest(messages)) {
        state.followupCalls += 1;
        onChunk({ content: JSON.stringify({ queries: [], enumerate: false }), done: true });
        return Promise.resolve();
      }
      state.answerCalls += 1;
      const attempt = state.answerCalls;
      const result = await respond(messages, attempt);
      if (result && typeof result === 'object' && result.throw) throw new Error('synthetic-provider-error');
      onChunk({ content: String(result), done: true });
      return Promise.resolve();
    },
  };
  return { provider, state };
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

function supportedFacets(dossier) {
  return (dossier?.answerPlan?.facets ?? []).filter((facet) => facet.status === 'supported');
}

function comparisonKeys(dossier) {
  const contract = dossier?.paragraphContract;
  if (!contract?.supportChoices) return {};
  const keys = {};
  for (const facet of supportedFacets(dossier)) {
    const choice = contract.supportChoices.find((item) => item.facetId === facet.id);
    if (choice) keys[facet.id] = choice.key;
  }
  return keys;
}

function validAnswer(dossier) {
  if (dossier?.paragraphContract?.supportChoices) {
    const keys = Object.values(comparisonKeys(dossier));
    return JSON.stringify({ paragraphs: [{ text: 'Synthetic grounded comparison.', supports: keys }] });
  }
  const facets = supportedFacets(dossier);
  return JSON.stringify({
    paragraphs: facets.map((facet) => ({
      text: 'Synthetic grounded answer.',
      sources: [facet.sourceIds[0]],
      covers: [facet.id],
    })),
  });
}

function singleBadSource(dossier, sourceId) {
  const facet = supportedFacets(dossier)[0];
  return JSON.stringify({
    paragraphs: [{ text: 'Synthetic invalid source answer.', sources: [sourceId], covers: [facet.id] }],
  });
}

export async function runAnswerQuality(runtime, ledger) {
  runtime.clearQueryExpansionCache();
  const product = await runtime.createSyntheticProduct(qualityFixture.documents, ledger);
  const results = [];
  const cases = new Map(qualityFixture.cases.map((item) => [item.id, item]));
  const required = cases.get('required-information');
  const comparison = cases.get('two-facet-comparison');
  const noAnswer = cases.get('no-answer');
  const runScenario = async (scenario, testCase, respond) => {
    const { provider, state } = providerFor(respond);
    const { result } = await runtime.runProductAnswerCase(product.host, testCase, ledger, { provider });
    const failures = result.diagnostics?.stageTrace?.generationAndCorrection?.validationFailures ?? [];
    const verified = result.citations.every((citation) => citation.status === 'verified') ? result.citations.length : -1;
    const correctionRequests = result.diagnostics?.counts?.answerCorrectionRequests ?? -1;
    const row = {
      scenario,
      answered: result.outcome === 'answered',
      evidenceOnly: result.outcome === 'evidence-only',
      correctionRequests,
      validationFailures: failures.length,
      providerCalls: state.answerCalls,
      verifiedCitations: verified,
      current: verified >= 0,
    };
    row.passed = row.current;
    results.push({ row, result, state, failures });
  };

  try {
    // valid single: 올바른 문단 JSON.
    await runScenario('valid-single', required, (messages) => validAnswer(dossierFrom(messages)));
    // valid comparison: 양측 지지를 함께 가진 종합 문단.
    await runScenario('valid-comparison', comparison, (messages) => validAnswer(dossierFrom(messages)));
    // missing-facet: 1회 교정 뒤 성공.
    await runScenario('missing-facet', comparison, (messages, attempt) => {
      const dossier = dossierFrom(messages);
      if (attempt === 1) {
        const keys = comparisonKeys(dossier);
        return JSON.stringify({ paragraphs: [{ text: 'Only one side.', supports: [Object.values(keys)[0]] }] });
      }
      return validAnswer(dossier);
    });
    // missing-synthesis: 각 문단이 한쪽만 담당하면 1회 교정 뒤 종합 문단으로 성공.
    await runScenario('missing-synthesis', comparison, (messages, attempt) => {
      const dossier = dossierFrom(messages);
      const keys = comparisonKeys(dossier);
      if (attempt === 1) {
        return JSON.stringify({
          paragraphs: Object.values(keys).map((key, index) => ({ text: `Side ${index + 1}.`, supports: [key] })),
        });
      }
      return validAnswer(dossier);
    });
    // correction-failure: 교정도 실패하면 verified evidence-only로 닫는다.
    await runScenario('correction-failure', comparison, (messages) => {
      const dossier = dossierFrom(messages);
      const keys = comparisonKeys(dossier);
      return JSON.stringify({ paragraphs: [{ text: 'Only one side.', supports: [Object.values(keys)[0]] }] });
    });
    // source-mismatch: 비교 지지 키를 잘못된 보충 키로 섞으면 binding failure로 거부한다.
    await runScenario('source-mismatch', comparison, (messages) => {
      const dossier = dossierFrom(messages);
      const keys = comparisonKeys(dossier);
      const values = Object.values(keys);
      return JSON.stringify({
        paragraphs: [{
          text: 'Mixed facet support.',
          supports: [values[0]],
          additional: [values[1] ?? values[0]],
        }],
      });
    });
    // unknown-source: 없는 출처 인용.
    await runScenario('unknown-source', required, (messages) =>
      singleBadSource(dossierFrom(messages), 'synthetic/unknown.md#L1-L1'));
    // excluded-source: 제외 문서 출처 인용은 검증 근거로 승격되지 않는다.
    await runScenario('excluded-source', required, (messages) =>
      singleBadSource(dossierFrom(messages), 'excluded/hidden.md#L1-L1'));
    // malformed-json.
    await runScenario('malformed-json', required, () => '{"paragraphs":');
    // 거절 문구(비JSON).
    await runScenario('refusal', required, () => 'I cannot answer that from the provided material.');
    // provider 오류는 교정 없이 evidence-only.
    await runScenario('provider-error', required, () => ({ throw: true }));
    // 무답은 provider를 호출하지 않는다.
    await runScenario('no-answer-skip', noAnswer, () => {
      throw new Error('quality-provider-should-not-run');
    });

    // 각 시나리오 기대값을 고정한다.
    const expectations = {
      'valid-single': { answered: true, correctionRequests: 0, providerCalls: 1, validationFailures: 0 },
      'valid-comparison': { answered: true, correctionRequests: 0, providerCalls: 1, validationFailures: 0 },
      'missing-facet': { answered: true, correctionRequests: 1, providerCalls: 2, validationFailures: 1 },
      'missing-synthesis': { answered: true, correctionRequests: 1, providerCalls: 2, validationFailures: 1 },
      'correction-failure': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'source-mismatch': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'unknown-source': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'excluded-source': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'malformed-json': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'refusal': { evidenceOnly: true, correctionRequests: 1, providerCalls: 2, validationFailures: 2 },
      'provider-error': { evidenceOnly: true, correctionRequests: 0, providerCalls: 1, validationFailures: 0 },
      'no-answer-skip': { evidenceOnly: false, answered: false, correctionRequests: 0, providerCalls: 0, validationFailures: 0 },
    };
    for (const { row } of results) {
      const expected = expectations[row.scenario];
      row.passed = Boolean(expected) &&
        row.current &&
        (expected.answered === undefined || row.answered === expected.answered) &&
        (expected.evidenceOnly === undefined || row.evidenceOnly === expected.evidenceOnly) &&
        row.correctionRequests === expected.correctionRequests &&
        row.providerCalls === expected.providerCalls &&
        row.validationFailures === expected.validationFailures;
    }
    const normalized = results.map((entry) => entry.row);
    const noAnswerRow = normalized.find((row) => row.scenario === 'no-answer-skip');
    if (results.find((entry) => entry.row === noAnswerRow)?.result.outcome !== 'no-evidence') noAnswerRow.passed = false;
    const answerRows = normalized;
    return {
      passed: answerRows.length > 0 && answerRows.every((row) => row.passed === true),
      cases: answerRows.length,
      failures: answerRows.filter((row) => row.passed !== true).length,
      results: answerRows,
    };
  } finally {
    product.close();
  }
}
