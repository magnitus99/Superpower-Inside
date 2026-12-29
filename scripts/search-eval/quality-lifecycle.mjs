// 색인 수명주기 end-to-end 품질: 수정·추가·삭제·rename·delta replay·compact 재시작·deferred 대기 문서를
// 실제 제품 LexicalIndexService와 collect/verify/dossier 경로로 검증합니다.
import { scoreInformation } from './quality-oracle.mjs';

const INITIAL_DOCUMENTS = [
  { path: 'synthetic/modify.md', text: 'LIFECYCLE marker original.\nLIFECYCLE legacyword only line.' },
  { path: 'synthetic/remove.md', text: 'LIFECYCLE removalword only.' },
  { path: 'synthetic/remove2.md', text: 'LIFECYCLE deltaremovetoken only.' },
  { path: 'synthetic/oldname.md', text: 'LIFECYCLE renametoken stays.' },
  { path: 'synthetic/delta.md', text: 'LIFECYCLE deltaword initial.' },
  { path: 'synthetic/compact.md', text: 'LIFECYCLE compactword v1.' },
  { path: 'excluded/hidden.md', text: 'LIFECYCLE marker excluded.' },
];

function caseFor(question, information = [], expectNoAnswer = false) {
  return {
    question,
    terms: [question],
    hardExcludedPaths: ['excluded/hidden.md'],
    expectNoAnswer,
    information,
  };
}

function info(id, path, line, text) {
  return { id, kind: 'fact', path, line, text };
}

function evidenceCurrent(runtime, product, evidence) {
  return evidence.every((item) => {
    const file = product.files.get(item.path);
    const text = product.texts.get(item.path);
    return Boolean(file && text !== undefined && item.revision === `${file.stat.mtime}:${file.stat.size}` &&
      item.contentHash === runtime.createContentHash(text));
  });
}

export async function runLifecycleQuality(runtime, ledger, options = {}) {
  const documents = new Map(INITIAL_DOCUMENTS.map((document) => [document.path, document.text]));
  const product = await runtime.createSyntheticProduct(INITIAL_DOCUMENTS, ledger);
  const results = [];
  const query = async (question, information = [], expectNoAnswer = false) => {
    const testCase = caseFor(question, information, expectNoAnswer);
    const { result } = await runtime.runProductCase(product.host, testCase, ledger);
    const currentDocuments = [...documents.entries()].map(([path, text]) => ({ path, text }));
    const score = scoreInformation(testCase, result.dossier.evidence, currentDocuments);
    const current = evidenceCurrent(runtime, product, result.dossier.evidence);
    return { result, score, current };
  };
  try {
    // 1. modify: 새 본문만 반영되고 이전 전용 용어는 사라진다.
    {
      const revised = 'LIFECYCLE marker revised.';
      product.upsert({ path: 'synthetic/modify.md', text: revised });
      documents.set('synthetic/modify.md', revised);
      await product.syncNow();
      const marker = await query('LIFECYCLE marker', [info('revised', 'synthetic/modify.md', 1, revised)]);
      const stale = await query('legacyword', [], true);
      const leaked = await query('LIFECYCLE marker', [info('revised', 'synthetic/modify.md', 1, revised)]);
      const currentText = leaked.result.dossier.evidence.some((item) =>
        item.path === 'synthetic/modify.md' && item.quote.includes('revised'));
      const legacyAbsent = !leaked.result.dossier.evidence.some((item) => item.quote.includes('legacyword'));
      results.push({
        scenario: 'modify',
        passed: marker.score.passed && marker.current && stale.score.passed && stale.current && currentText && legacyAbsent,
        current: marker.current && stale.current,
        revisionMatched: marker.score.found === 1,
      });
    }

    // 2. add: 새 문서가 discovery와 dossier에 도달한다.
    {
      const added = 'LIFECYCLE addednote fresh line.';
      product.upsert({ path: 'synthetic/added.md', text: added });
      documents.set('synthetic/added.md', added);
      await product.syncNow();
      const addedResult = await query('LIFECYCLE addednote', [info('added', 'synthetic/added.md', 1, added)]);
      results.push({
        scenario: 'add',
        passed: addedResult.score.passed && addedResult.current && product.status().indexedDocuments === documents.size - 1,
        current: addedResult.current,
        revisionMatched: addedResult.score.found === 1,
      });
    }

    // 3. remove: 삭제 문서가 색인·검색·dossier에서 사라진다.
    {
      product.remove('synthetic/remove.md');
      documents.delete('synthetic/remove.md');
      await product.syncNow();
      const removal = await query('removalword', [], true);
      const paths = product.status().indexedDocuments;
      results.push({
        scenario: 'remove',
        passed: removal.score.passed && removal.current && !product.host.lexicalIndexService.getIndexedPaths().includes('synthetic/remove.md') &&
          paths === documents.size - 1,
        current: removal.current,
        revisionMatched: removal.score.noAnswerPass === true,
      });
    }

    // 4. rename: 이전 경로가 사라지고 새 경로가 현재 원문까지 검증된다.
    {
      const renamed = 'LIFECYCLE renametoken stays.';
      product.rename('synthetic/oldname.md', 'synthetic/newname.md');
      documents.delete('synthetic/oldname.md');
      documents.set('synthetic/newname.md', renamed);
      await product.syncNow();
      const renamedResult = await query('renametoken', [info('renamed', 'synthetic/newname.md', 1, renamed)]);
      const indexed = product.host.lexicalIndexService.getIndexedPaths();
      results.push({
        scenario: 'rename',
        passed: renamedResult.score.passed && renamedResult.current && !indexed.includes('synthetic/oldname.md') && indexed.includes('synthetic/newname.md'),
        current: renamedResult.current,
        revisionMatched: renamedResult.score.found === 1,
      });
    }

    // 5. delta replay: compact 없이 수정·추가·삭제 후 재시작해도 snapshot+delta가 같은 결과를 만든다.
    {
      const changed = 'LIFECYCLE shareddelta deltaword changed delta2.';
      const added = 'LIFECYCLE shareddelta deltaadded fresh.';
      product.upsert({ path: 'synthetic/delta.md', text: changed });
      product.upsert({ path: 'synthetic/delta-added.md', text: added });
      product.remove('synthetic/remove2.md');
      documents.set('synthetic/delta.md', changed);
      documents.set('synthetic/delta-added.md', added);
      documents.delete('synthetic/remove2.md');
      await product.syncNow();
      product.resetReadCount();
      await product.restart();
      const status = product.status();
      const deltaResult = await query('shareddelta', [
        info('changed', 'synthetic/delta.md', 1, changed),
        info('added', 'synthetic/delta-added.md', 1, added),
      ]);
      const removed = await query('deltaremovetoken', [], true);
      results.push({
        scenario: 'delta-replay',
        passed: status.restoreDecision === 'snapshot' && product.readCounts.total === 0 && deltaResult.score.passed &&
          deltaResult.current && removed.score.passed && removed.current,
        current: deltaResult.current && removed.current,
        revisionMatched: deltaResult.score.found === 2 && removed.score.noAnswerPass === true,
      });
    }

    // 6. compact-restart: compact 후 재시작이 재읽기 없이 snapshot을 복원한다.
    {
      const compacted = 'LIFECYCLE compactword v2.';
      product.upsert({ path: 'synthetic/compact.md', text: compacted });
      documents.set('synthetic/compact.md', compacted);
      await product.syncNow();
      await product.compactNow();
      product.resetReadCount();
      await product.restart();
      const status = product.status();
      const compactResult = await query('compactword', [info('compacted', 'synthetic/compact.md', 1, compacted)]);
      results.push({
        scenario: 'compact-restart',
        passed: status.restoreDecision === 'snapshot' && product.readCounts.total === 0 && compactResult.score.passed && compactResult.current,
        current: compactResult.current,
        revisionMatched: compactResult.score.found === 1,
      });
    }

    // 7. deferred: ready 전에는 대기하고, 추출 릴리스 뒤 색인·검색·현재 원문 검증까지 도달한다.
    {
      const deferredText = 'LIFECYCLE deferredword extracted.';
      product.upsert({ path: 'synthetic/deferred.pdf', text: deferredText }, { deferred: true });
      product.setDeferred('synthetic/deferred.pdf', { ready: false });
      documents.set('synthetic/deferred.pdf', deferredText);
      await product.syncNow();
      const pending = product.status();
      const before = product.host.lexicalIndexService.getIndexedPaths();
      const waiting = pending.deferredDocuments === 1 && !before.includes('synthetic/deferred.pdf');
      product.releaseDeferred('synthetic/deferred.pdf');
      await product.syncNow();
      const completed = product.status();
      const deferredResult = await query('deferredword', [info('deferred', 'synthetic/deferred.pdf', 1, deferredText)]);
      results.push({
        scenario: 'deferred',
        passed: waiting && completed.deferredDocuments === 0 && deferredResult.score.passed && deferredResult.current,
        current: deferredResult.current,
        revisionMatched: deferredResult.score.found === 1,
      });
    }

    return {
      passed: results.length > 0 && results.every((row) => row.passed === true),
      cases: results.length,
      failures: results.filter((row) => row.passed !== true).length,
      results,
    };
  } finally {
    product.close();
  }
}
