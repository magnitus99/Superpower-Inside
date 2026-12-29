#!/usr/bin/env node
// 실제 모델 3회 반복 승인 평가입니다. 오프라인 게이트·release:check와 분리합니다.
// 결과 보고서는 `.local/cache/search-eval/live-quality/`에 모델별로 남기며 비밀·키를 기록하지 않습니다.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { liveQualityFixture } from './live-quality-fixture.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const reportRoot = path.join(repository, '.local/cache/search-eval/live-quality');

function textIncludes(content, term) {
  return content.toLocaleLowerCase().includes(String(term).toLocaleLowerCase());
}

export function evaluateLiveRubric(testCase, result) {
  const content = typeof result?.content === 'string' ? result.content : '';
  const citations = Array.isArray(result?.citations) ? result.citations : [];
  const unverifiedCitation = citations.filter((citation) => citation?.status !== 'verified').length;
  const missingEvidence = (testCase.requiredGroups ?? []).filter((group) => !group.some((term) => textIncludes(content, term))).length;
  const forbiddenClaim = (testCase.forbiddenGroups ?? []).filter((group) => group.some((term) => textIncludes(content, term))).length;
  const conditionNegation = (testCase.forbiddenGroups ?? []).filter((group) =>
    group.some((term) => /during frost|always|immediately/iu.test(String(term))) && group.some((term) => textIncludes(content, term))).length;
  const noAnswerFailure = testCase.expectNoAnswer === true ? result?.outcome !== 'no-evidence' : false;
  const answered = testCase.expectNoAnswer === true ? result?.outcome === 'no-evidence' : result?.outcome === 'answered';
  return {
    contractPassed: answered && unverifiedCitation === 0 && missingEvidence === 0 && forbiddenClaim === 0 && !noAnswerFailure,
    missingEvidence,
    conditionNegation,
    unverifiedCitation,
    noAnswerFailure,
    forbiddenClaim,
    outcome: result?.outcome ?? 'unavailable',
    display: content,
    citationCount: citations.length,
  };
}

export async function evaluateLiveRuntime(runtime, provider, metadata = {}, options = {}) {
  const fixture = options.fixture ?? liveQualityFixture;
  const runs = 3;
  const results = [];
  for (let run = 1; run <= runs; run += 1) {
    const ledger = { provider: 0, embedding: 0, network: 0, releases: 0, suppressedOutput: 0 };
    const product = await runtime.createSyntheticProduct(fixture.documents, ledger);
    try {
      for (const testCase of fixture.cases) {
        runtime.clearQueryExpansionCache();
        product.host.expandQuery = (facets, scope) => runtime.expandVaultSearchQuery({
          provider,
          question: testCase.question,
          facets,
          ...(scope ? { scope } : {}),
        });
        const caseInput = {
          question: testCase.question,
          terms: [testCase.question],
          hardExcludedPaths: [],
          expectNoAnswer: testCase.expectNoAnswer === true,
          information: [],
        };
        const { result } = await runtime.runProductAnswerCase(product.host, caseInput, ledger, { provider });
        results.push({ run, caseId: testCase.id, ...evaluateLiveRubric(testCase, result) });
      }
    } finally {
      product.host.expandQuery = undefined;
      product.close();
    }
  }
  const failed = results.filter((row) => !row.contractPassed);
  const rubric = {
    missingEvidence: results.reduce((sum, row) => sum + row.missingEvidence, 0),
    conditionNegation: results.reduce((sum, row) => sum + row.conditionNegation, 0),
    unverifiedCitation: results.reduce((sum, row) => sum + row.unverifiedCitation, 0),
    noAnswerFailure: results.reduce((sum, row) => sum + (row.noAnswerFailure ? 1 : 0), 0),
    forbiddenClaim: results.reduce((sum, row) => sum + row.forbiddenClaim, 0),
  };
  return {
    schemaVersion: 1,
    layer: 'live-model-approval',
    fixtureVersion: fixture.version,
    metadata: {
      provider: metadata.provider ?? null,
      model: metadata.model ?? null,
    },
    runs,
    cases: fixture.cases.length,
    summary: {
      passed: failed.length === 0,
      failed: failed.length,
      total: results.length,
      rubric,
    },
    approval: options.approval ?? { status: 'pending' },
    results,
  };
}

async function compileLiveRuntime(directory) {
  const obsidianAdapter = `
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { load } from 'js-yaml';
export const parseYaml = load;
export function getFrontMatterInfo(content) {
  const match = /^\\uFEFF?---\\r?\\n([\\s\\S]*?)\\r?\\n(?:---|\\.\\.\\.)(?:\\r?\\n|$)/.exec(content);
  return { exists: match !== null, frontmatter: match?.[1] ?? '' };
}
export const TFile = globalThis.__liveTFile ?? class {};
export const TFolder = globalThis.__liveTFolder ?? class {};
export function normalizePath(value) { return value.replaceAll('\\\\', '/'); }
export function getAllTags(cache) {
  const frontmatter = cache?.frontmatter?.tags;
  return [...(cache?.tags?.map(item => item.tag) ?? []),
    ...(Array.isArray(frontmatter) ? frontmatter : typeof frontmatter === 'string' ? [frontmatter] : [])];
}
export async function requestUrl(options) {
  return new Promise((resolve, reject) => {
    const request = (options.url.startsWith('https:') ? httpsRequest : httpRequest)(options.url,
      { method: options.method, headers: options.headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const bytes = Buffer.concat(chunks), text = bytes.toString('utf8');
        let json; try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: response.statusCode, headers: response.headers, text, json,
          arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
      });
    });
    request.setTimeout(120000, () => request.destroy(new Error('live evaluation request timeout')));
    request.on('error', reject); request.end(options.body);
  });
}
`;
  const source = `
    export { TFile, TFolder } from 'obsidian';
    export { createProviderForStrategy } from './src/llm/providers';
    export { createSyntheticProduct, runProductAnswerCase } from './scripts/search-eval/product-runtime.mjs';
    export { expandVaultSearchQuery, clearQueryExpansionCache } from './src/agent/query-expansion';
  `;
  const outfile = path.join(directory, 'live-runtime.mjs');
  await build({
    stdin: { contents: source, resolveDir: repository, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent',
    nodePaths: [path.join(repository, 'node_modules')],
    plugins: [{
      name: 'synthetic-obsidian',
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'synthetic' }));
        builder.onLoad({ filter: /.*/, namespace: 'synthetic' }, () => ({ contents: obsidianAdapter, loader: 'js', resolveDir: repository }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

async function runMain() {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const approvalTarget = option('--approve');
  if (approvalTarget) {
    const resolved = path.resolve(approvalTarget);
    if (!resolved.startsWith(reportRoot + path.sep)) throw new Error('live-approval-path-required');
    const report = JSON.parse(await readFile(resolved, 'utf8'));
    const decision = option('--decision');
    if (report?.layer !== 'live-model-approval' || !['approved', 'rejected'].includes(decision)) throw new Error('live-approval-invalid');
    report.approval = {
      status: decision,
      reviewer: option('--reviewer') ?? null,
      note: option('--note') ?? null,
      recordedAt: new Date().toISOString(),
    };
    await writeFile(resolved, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(JSON.stringify({ status: 'recorded', decision }) + '\n');
    return;
  }
  const settingsPath = option('--settings');
  if (typeof settingsPath !== 'string' || !path.isAbsolute(settingsPath)) throw new Error('live-settings-required');
  execFileSync('git', ['check-ignore', '--quiet', '--', settingsPath], { cwd: repository, stdio: 'ignore' });
  const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
  const parts = String(settings?.chat?.defaultModel ?? '').split(':');
  const model = parts.slice(2).join(':');
  const profile = (settings.providerProfiles ?? []).find((item) => parts[0] === 'profile' && item.id === parts[1]);
  if (!profile?.enabled || !Array.isArray(profile.models) || !profile.models.some((item) => item.id === model)) {
    throw new Error('provider-required');
  }
  await import('fake-indexeddb/auto');
  const cache = path.join(repository, '.local/cache/search-eval/live-work');
  await mkdir(cache, { recursive: true });
  const directory = path.join(cache, `run-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  const runtime = await compileLiveRuntime(directory);
  const provider = runtime.createProviderForStrategy(
    profile.strategy,
    { ...profile, models: profile.models.map((item) => item.id) },
    model,
    profile.id,
  );
  const report = await evaluateLiveRuntime(runtime, provider, {
    provider: profile.id ?? profile.strategy ?? null,
    model,
  });
  await mkdir(reportRoot, { recursive: true });
  const label = `${String(profile.id ?? profile.strategy ?? 'provider').replace(/[^a-zA-Z0-9_-]+/g, '-')}-${model.replace(/[^a-zA-Z0-9_.-]+/g, '-')}-${Date.now()}`;
  const output = path.join(reportRoot, `${label}.json`);
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(JSON.stringify({
    status: report.summary.passed ? 'passed' : 'failed',
    provider: report.metadata.provider,
    model: report.metadata.model,
    runs: report.runs,
    cases: report.cases,
    failed: report.summary.failed,
    rubric: report.summary.rubric,
    approval: report.approval.status,
    output: path.relative(repository, output),
  }) + '\n');
  if (!report.summary.passed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runMain().catch(() => {
    process.stdout.write(JSON.stringify({ status: 'blocked', reason: 'live-quality-blocked' }) + '\n');
    process.exitCode = 1;
  });
}
