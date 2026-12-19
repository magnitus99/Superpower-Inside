// 문서 열거는 모델 문단과 별개로 현재 원문을 확인한 전체 목록을 붙입니다.
import { qualityFixture } from './quality-fixture.mjs';

export async function runEnumerationQuality(runtime, ledger) {
  const testCase = qualityFixture.cases.find((item) => item.id === 'enumeration-list');
  const expectedPaths = qualityFixture.documents
    .filter((document) => !document.path.startsWith('excluded/'))
    .filter((document) => document.text.toLowerCase().includes('quartz'))
    .map((document) => document.path)
    .sort();
  const product = await runtime.createSyntheticProduct(qualityFixture.documents, ledger);
  try {
    const { source, result } = await runtime.runProductCase(product.host, testCase, ledger);
    const enumeration = result.dossier.enumeration;
    const listedPaths = [...new Set((enumeration?.citations ?? []).map((citation) => citation.filePath))].sort();
    const quartzInventory = source.matchInventory?.find((item) => item.query.toLowerCase() === 'quartz');
    const inventoryDocuments = quartzInventory?.documents?.map((item) => item.sourcePath).sort() ?? [];
    const complete = enumeration?.incomplete === false &&
      listedPaths.length === expectedPaths.length &&
      listedPaths.every((path, index) => path === expectedPaths[index]) &&
      expectedPaths.every((path) => inventoryDocuments.includes(path));
    return {
      passed: complete,
      cases: 1,
      failures: complete ? 0 : 1,
      results: [{
        scenario: complete ? 'enumeration-complete' : 'enumeration-incomplete',
        passed: complete,
        answered: result.outcome === 'answered',
        evidenceOnly: result.outcome === 'evidence-only',
        correctionRequests: 0,
        validationFailures: 0,
        providerCalls: 0,
        verifiedCitations: enumeration?.citations?.every((citation) => citation.status === 'verified') === true
          ? enumeration.citations.length
          : -1,
        current: result.coverage.status === 'supported' && result.coverage.unreviewedDocuments === 0,
      }],
    };
  } finally {
    product.close();
  }
}
