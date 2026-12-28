// 앱 내부의 중간 파일과 최종 공개 보고서는 같은 쓰기 전 허용 목록을 사용합니다.
export function publicReport(value) {
  const keys = new Set(('schemaVersion status reason scope semantic rows ledger required found missing uniqueUsefulRecall duplication noise deliveredBytes density citationFailures hardLeakage noAnswerPass dossierBytes passed discoveryMissing oracleDocuments oraclePassages oracleOccurrences current aggregationPass firstLoss cappedRecall baseline provider embedding network releases suppressedOutput categories category deliveryPassed requiredEvidenceBytes contextOverheadBytes contextOverheadRatio suites fuzz lifecycle expansion comparison answer enumeration latency results total failed scenario code boundary warmup samples p50Ms p95Ms maxMs budgetMs scopeContained privacyPassed correctionRequests validationFailures answered evidenceOnly providerCalls verifiedCitations enumerationComplete documentsListed queryCount seed cases documents checks failures searchAvailable projection revisionMatched required-facts no-answer hard-exclusion multilingual-normalization condition-exception-negation long-document comparison-conflict metadata-field uncategorized translatedHitAdoptionRate facetSupportRate followupSuccessRate translatedHit translatedTotal translatedHits supportedFacets totalFacets followupSearched followupCalls').split(' '));
  const labels = new Set(('passed failed blocked synthetic-product-runtime vault-product-runtime unverified-offline-lexical-only unknown none discovery verification dossier engine-only-snapshot-required engine-only-snapshot-unavailable independent-gold-required quality-attempt-blocked quality-vault-blocked quality-loop-blocked provider-required required-facts no-answer hard-exclusion multilingual-normalization condition-exception-negation long-document comparison-conflict enumeration metadata-field uncategorized fuzz lifecycle expansion comparison answer lexical modify add remove rename delta-replay compact-restart deferred valid malformed unknown-facet facet-limit term-limit response-limit provider-failure scope-containment privacy valid-single valid-comparison missing-facet missing-facet-correction missing-synthesis missing-synthesis-correction source-mismatch excluded-source unknown-source malformed-json refusal correction-failure no-answer-skip provider-error enumeration-complete enumeration-incomplete search-request-to-dossier search-port-search-verify synthetic-node obsidian-vault synthetic-vault nfd-korean-comparison').split(' '));
  function copy(entry) {
    if (entry === null || typeof entry === 'boolean') return entry;
    if (typeof entry === 'number' && Number.isFinite(entry)) return entry;
    if (typeof entry === 'string' && labels.has(entry)) return entry;
    if (Array.isArray(entry)) return Array.from(entry, copy);
    if (entry && typeof entry === 'object') {
      const result = {};
      for (const [key, value] of Object.entries(entry)) {
        if (!keys.has(key)) throw new Error('quality-output-blocked');
        result[key] = copy(value);
      }
      return result;
    }
    throw new Error('quality-output-blocked');
  }
  return copy(value);
}
