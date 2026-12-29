import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { buildQualityVaultCode, validateVaultResult } from './quality-vault.mjs';
import { literalProtocolFixture } from './quality-test-runtime.mjs';

function setup({ gold, mutate } = {}) {
  const document = { path: 'synthetic/a.md', text: 'Gold fact line.' };
  const goldCase = {
    question: 'goldfact',
    terms: ['goldfact'],
    hardExcludedPaths: [],
    information: [{ id: 'fact', kind: 'fact', path: document.path, line: 1, text: document.text }],
  };
  const goldValue = gold ?? { version: 1, vault: 'synthetic', cases: [goldCase] };
  let goldBytes = Buffer.from(JSON.stringify(goldValue), 'utf8');
  const digest = goldBytes.length ? createHash('sha256').update(goldBytes).digest('hex') : '0'.repeat(64);
  const outputs = [];
  let finish;
  const completed = new Promise((resolve) => { finish = resolve; });
  const literal = literalProtocolFixture([document], goldCase.terms);
  const acquire = vi.fn(async () => ({ lexicalIndexService: { search() {} }, release: () => {} }));
  const runtime = {
    createEngineOnlyVaultHost: () => ({}),
    readOracleDocuments: async () => [{ ...document, revision: '1:10', contentHash: 'synthetic-hash' }],
    measureDossier: async () => ({}),
    runProductCase: async (_host, _case, _ledger, _signal, consume) => {
      mutate?.(() => { goldBytes = Buffer.from(JSON.stringify({ ...goldValue, cases: [] }), 'utf8'); });
      const value = {
        source: { discoveryCandidates: [{ path: document.path }] },
        result: {
          readLiteralDiscoveryPage: literal.readPage,
          dossier: {
            literalInventory: literal.inventory,
            evidence: [{ ...document, startLine: 1, endLine: 1, quote: document.text, revision: '1:10', contentHash: 'synthetic-hash' }],
            matchInventory: [{ query: 'goldfact', totalDocuments: 1, totalOccurrences: 1 }],
          },
        },
      };
      await consume?.(value);
      return value;
    },
  };
  const context = {
    app: { vault: { getName: () => 'synthetic' }, plugins: { plugins: { 'superpower-inside': { acquireSearchEngineOnlySnapshot: acquire } } } },
    __qualityRuntime: runtime,
    TextEncoder,
    require: (name) => {
      if (name === 'node:fs') {
        return {
          readFileSync: (file) => { if (file === 'C:\\gold.json') return goldBytes; throw new Error('missing'); },
          writeFileSync: (file, value) => { outputs.push(JSON.parse(value)); },
          renameSync: (from, to) => { if (to === 'status') finish(); },
        };
      }
      if (name === 'node:crypto') return { createHash };
      if (name === 'node:buffer') return { Buffer };
      if (name === 'node:module') {
        return { createRequire: () => () => ({ build: async () => ({ outputFiles: [{ text: 'module.exports=globalThis.__qualityRuntime' }] }) }) };
      }
      throw new Error('unexpected');
    },
  };
  return { context, outputs, completed, acquire, digest, goldValue };
}

describe('staged vault gold 파일 로드', () => {
  it('앱 안에서 digest·vault·schema를 검증하고 gold 원문 없이 집계만 게시한다', async () => {
    const { context, outputs, completed, acquire, digest, goldValue } = setup();
    const code = buildQualityVaultCode({
      root: 'synthetic-root', outputPath: 'report', statusPath: 'status', vault: 'synthetic',
      goldFile: 'C:\\gold.json', goldDigest: digest,
    });
    expect(code).not.toContain('Gold fact line.');
    expect(code).not.toContain('synthetic/a.md');
    expect(runInNewContext(code, context)).toBe(1);
    await completed;
    const report = outputs[0];
    expect(report.status).toBe('passed');
    expect(validateVaultResult(report, 1)).toEqual(report);
    expect(acquire).toHaveBeenCalledOnce();
    const serialized = JSON.stringify(outputs);
    expect(serialized).not.toContain('Gold fact line.');
    expect(serialized).not.toContain('synthetic/a.md');
    expect(serialized).not.toContain(goldValue.cases[0].question);
  });

  it('digest 불일치는 lease 없이 independent-gold-required로 닫는다', async () => {
    const { context, outputs, completed, acquire } = setup();
    const code = buildQualityVaultCode({
      root: 'synthetic-root', outputPath: 'report', statusPath: 'status', vault: 'synthetic',
      goldFile: 'C:\\gold.json', goldDigest: '0'.repeat(64),
    });
    runInNewContext(code, context);
    await completed;
    expect(outputs[0]).toEqual({ status: 'blocked', reason: 'independent-gold-required' });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('잘못된 vault 이름의 gold 문서는 거부한다', async () => {
    const { context, outputs, completed, acquire, digest } = setup({
      gold: { version: 1, vault: 'other', cases: [{ question: 'q', terms: ['q'], information: [{ id: 'a', kind: 'fact', path: 'synthetic/a.md', line: 1, text: 'x' }] }] },
    });
    const code = buildQualityVaultCode({
      root: 'synthetic-root', outputPath: 'report', statusPath: 'status', vault: 'synthetic',
      goldFile: 'C:\\gold.json', goldDigest: digest,
    });
    runInNewContext(code, context);
    await completed;
    expect(outputs[0]).toEqual({ status: 'blocked', reason: 'independent-gold-required' });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('실행 중 gold 파일 hash가 바뀌면 결과를 independent-gold-required로 대체한다', async () => {
    const { context, outputs, completed, digest } = setup({ mutate: (mutateFile) => mutateFile() });
    const code = buildQualityVaultCode({
      root: 'synthetic-root', outputPath: 'report', statusPath: 'status', vault: 'synthetic',
      goldFile: 'C:\\gold.json', goldDigest: digest,
    });
    runInNewContext(code, context);
    await completed;
    expect(outputs[0]).toEqual({ status: 'blocked', reason: 'independent-gold-required' });
  });

  it('gold 없이 latency-only 모드로 vault dossier 지연만 측정한다', async () => {
    let finish;
    const completed = new Promise((resolve) => { finish = resolve; });
    const outputs = [];
    const runtime = {
      createEngineOnlyVaultHost: () => ({ getCandidatePaths: async () => ['synthetic/a.md'] }),
      measureDossier: async () => ({}),
    };
    const code = buildQualityVaultCode({
      root: 'synthetic-root', outputPath: 'report', statusPath: 'status', atomicStatus: true, latencyOnly: true,
    });
    runInNewContext(code, {
      app: { plugins: { plugins: { 'superpower-inside': { acquireSearchEngineOnlySnapshot: async () => ({
        lexicalIndexService: { search() {}, getIndexedPaths: () => ['synthetic/a.md'] },
        release: () => {},
      }) } } } },
      __qualityRuntime: runtime,
      TextEncoder,
      require: (name) => {
        if (name === 'node:fs') {
          return {
            writeFileSync: (file, value) => { outputs.push(JSON.parse(value)); },
            renameSync: (from, to) => { if (to === 'status') finish(); },
          };
        }
        if (name === 'node:module') {
          return { createRequire: () => () => ({ build: async () => ({ outputFiles: [{ text: 'module.exports=globalThis.__qualityRuntime' }] }) }) };
        }
        throw new Error('unexpected');
      },
    });
    await completed;
    expect(outputs[0]).toMatchObject({
      schemaVersion: 2,
      status: 'passed',
      scope: 'vault-product-runtime',
      rows: [],
      categories: {},
      latency: { boundary: 'search-request-to-dossier', warmup: 3, samples: 20, budgetMs: 1000, passed: true },
      ledger: { provider: 0, embedding: 0, network: 0, releases: 1 },
    });
    expect(validateVaultResult(outputs[0], 0)).toEqual(outputs[0]);
  });
});
