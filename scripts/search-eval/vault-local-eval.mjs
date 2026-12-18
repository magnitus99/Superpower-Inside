#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const flag = (name) => args.includes(name);

function defaultCli() {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    return local ? path.join(local, 'Programs', 'Obsidian', 'Obsidian.com') : undefined;
  }
  if (process.platform === 'darwin') return '/Applications/Obsidian.app/Contents/MacOS/obsidian-cli';
  return undefined;
}

function summarizeQuestions(questions) {
  return Object.fromEntries(
    Object.entries(questions.sets ?? {}).map(([set, rows]) => [set, Array.isArray(rows) ? rows.length : 0]),
  );
}

function parseSets(raw) {
  const sets = [...new Set(String(raw ?? 'user,multilingual,benchmark').split(',').map((item) => item.trim()).filter(Boolean))];
  for (const set of sets) {
    if (!['user', 'multilingual', 'benchmark'].includes(set)) throw new Error('지원하지 않는 세트입니다.');
  }
  return sets.sort((left, right) => ['user', 'multilingual', 'benchmark'].indexOf(left) - ['user', 'multilingual', 'benchmark'].indexOf(right));
}

async function main() {
  const vault = option('--vault') ?? '.test-vault';
  const sets = parseSets(option('--sets'));
  const questionsPath = path.resolve(option('--questions') ?? path.join(vault, '.quality-loop', 'questions.json'));
  const evidencePlanPath = path.resolve(
    option('--evidence-plan') ?? path.join(vault, '.quality-loop', 'local', 'evidence-plan.json'),
  );
  const questions = JSON.parse(await readFile(questionsPath, 'utf8'));
  if (flag('--list') || flag('--dry-run')) {
    const summary = { sets, questions: summarizeQuestions(questions) };
    if (sets.includes('user')) {
      const plan = JSON.parse(await readFile(evidencePlanPath, 'utf8'));
      summary.evidencePlan = {
        rows: Array.isArray(plan.rows) ? plan.rows.length : 0,
        criteria: Array.isArray(plan.rows)
          ? plan.rows.reduce((sum, row) => sum + (row.criteria?.length ?? 0), 0)
          : 0,
      };
    }
    summary.measurementMode = 'search-only-engine-only';
    summary.modelEvaluation = { status: 'blocked', reason: 'provider-not-configured' };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }

  const cli = option('--obsidian-cli') ?? process.env.OBSIDIAN_CLI ?? defaultCli();
  if (!cli || !path.isAbsolute(cli)) throw new Error('--obsidian-cli 절대 경로가 필요합니다.');
  const timeoutMinutes = Number(option('--timeout-min') ?? 10);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) throw new Error('--timeout-min 값이 잘못되었습니다.');
  const evidencePlan = sets.includes('user') ? JSON.parse(await readFile(evidencePlanPath, 'utf8')) : null;
  const cacheRoot = path.resolve(root, '.local/cache');
  execFileSync('git', ['check-ignore', '--quiet', path.join(cacheRoot, 'probe')], { cwd: root });
  await mkdir(cacheRoot, { recursive: true });
  const directory = await mkdtemp(path.join(cacheRoot, 'vault-local-'));
  const scriptPath = path.join(directory, 'evaluate.cjs');
  const jobPath = path.join(directory, 'job.json');
  const outputPath = path.join(directory, 'report.json');
  const statusPath = path.join(directory, 'status.json');
  try {
    const bundled = await build({
      absWorkingDir: root,
      entryPoints: [path.resolve(root, 'scripts/search-eval/vault-local-runtime.mjs')],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'cjs',
      target: 'es2022',
      packages: 'external',
      logLevel: 'silent',
    });
    const script = bundled.outputFiles[0].text;
    const digest = createHash('sha256').update(script, 'utf8').digest('hex');
    await writeFile(scriptPath, script, { flag: 'wx', mode: 0o600 });
    const job = {
      sets,
      timeoutMs: Math.round(timeoutMinutes * 60_000),
      questions: Object.fromEntries(
        sets.filter((set) => set !== 'user').map((set) => [set, questions.sets?.[set] ?? []]),
      ),
      evidencePlan,
    };
    await writeFile(jobPath, JSON.stringify(job), { flag: 'wx', mode: 0o600 });
    const payload = Buffer.from(
      JSON.stringify({
        scriptPath,
        jobPath,
        outputPath,
        statusPath,
        vault,
        digest,
        packagePath: path.resolve(root, 'package.json'),
      }),
      'utf8',
    ).toString('base64');
    const loader = [
      '(() => { try {',
      `const cfg = JSON.parse(require('node:buffer').Buffer.from('${payload}', 'base64').toString('utf8'));`,
      'if (app.vault?.getName?.() !== cfg.vault) return 0;',
      "const bytes = require('node:fs').readFileSync(cfg.scriptPath);",
      "if (require('node:crypto').createHash('sha256').update(bytes).digest('hex') !== cfg.digest) return 0;",
      "const localRequire = require('node:module').createRequire(cfg.packagePath);",
      "const yaml = localRequire('js-yaml');",
      'const firstFile = app.vault?.getFiles?.()[0];',
      'const firstFolder = app.vault?.getRoot?.();',
      'const TFile = firstFile ? firstFile.constructor : class {};',
      'const TFolder = firstFolder ? firstFolder.constructor : class {};',
      'const getFrontMatterInfo = (content) => {',
      '  let text = content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content;',
      "  if (!text.startsWith('---')) return { exists: false, frontmatter: '', contentStart: 0 };",
      '  const firstEnd = text.indexOf(String.fromCharCode(10));',
      "  if (firstEnd < 0) return { exists: false, frontmatter: '', contentStart: 0 };",
      '  const rest = text.slice(firstEnd + 1);',
      '  const match = /(?:^|\\n)(?:---|\\.\\.\\.)[ \\t]*(?:\\n|$)/.exec(rest);',
      "  if (!match) return { exists: false, frontmatter: '', contentStart: 0 };",
      '  return { exists: true, frontmatter: rest.slice(0, match.index), contentStart: firstEnd + 1 + match.index + match[0].length };',
      '};',
      'const getAllTags = (cache) => {',
      '  const tags = [];',
      "  for (const item of cache?.tags ?? []) { const tag = typeof item === 'string' ? item : item?.tag; if (tag) tags.push(tag); }",
      '  for (const key of [\'tags\', \'tag\']) {',
      '    let value = cache?.frontmatter?.[key];',
      "    if (typeof value === 'string') value = value.split(/[,\\s]+/);",
      "    if (Array.isArray(value)) for (const item of value) if (typeof item === 'string' && item.trim()) tags.push(item.startsWith('#') ? item : '#' + item);",
      '  }',
      '  return tags;',
      '};',
      'const obsidian = {',
      '  TFile, TFolder, getAllTags, getFrontMatterInfo,',
      "  parseYaml: (text) => yaml.load(text),",
      '  normalizePath: (value) => {',
      '    let text = String(value).split(String.fromCharCode(92)).join(\'/\');',
      "    while (text.startsWith('/')) text = text.slice(1);",
      "    while (text.endsWith('/')) text = text.slice(0, -1);",
      "    while (text.includes('//')) text = text.split('//').join('/');",
      '    return text;',
      '  },',
      "  requestUrl: async () => { throw new Error('network-blocked'); },",
      '};',
      "const injected = { obsidian, 'js-yaml': yaml, dexie: localRequire('dexie'), fflate: localRequire('fflate') };",
      "const customRequire = (name) => Object.prototype.hasOwnProperty.call(injected, name) ? injected[name] : require(name);",
      'const moduleObj = { exports: {} };',
      "new Function('module', 'exports', 'require', bytes.toString('utf8'))(moduleObj, moduleObj.exports, customRequire);",
      'setTimeout(() => { void moduleObj.exports.runLocalEvaluation(app, cfg); }, 0);',
      'return 1;',
      '} catch { return 0; } })()',
    ].join('');
    if (Buffer.byteLength(`code=${loader}`, 'utf8') > 4096) throw new Error('평가 로더 인자가 너무 깁니다.');
    const launch = execFileSync(cli, [`vault=${vault}`, 'eval', `code=${loader}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 60_000,
      maxBuffer: 64 * 1024,
    });
    if (launch.trim() !== '=> 1') throw new Error('Obsidian 평가 스크립트를 시작하지 못했습니다.');
    const deadline = Date.now() + timeoutMinutes * 60_000;
    let status = null;
    while (Date.now() < deadline) {
      try {
        status = JSON.parse(await readFile(statusPath, 'utf8'));
        if (status?.completed) break;
      } catch {
        // 시작 전 또는 쓰기 전 상태는 다음 poll에서 다시 확인합니다.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!status?.completed) throw new Error('로컬 평가 대기 시간이 초과되었습니다.');
    const report = JSON.parse(await readFile(outputPath, 'utf8'));
    if (report.status === undefined || report.reason === 'local-eval-failed' || report.status === 'failed') {
      throw new Error('로컬 평가가 실패했습니다.');
    }
    const output = option('--json');
    if (output) {
      const target = path.resolve(output);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(
      `${JSON.stringify(
        {
          status: report.status ?? null,
          decision: report.decision
            ? {
                ok: report.decision.ok,
                gateRate: report.decision.gateRate,
                bySet: report.decision.bySet,
                benchmarkGate: report.decision.benchmarkGate
                  ? Object.fromEntries(
                      Object.entries(report.decision.benchmarkGate.groups ?? {}).map(([key, group]) => [
                        key,
                        { ok: group.ok, measurements: group.measurements, thresholds: group.thresholds },
                      ]),
                    )
                  : null,
              }
            : null,
          unmeasured: report.unmeasured ?? [],
          modelEvaluation: report.modelEvaluation ?? null,
          ledger: report.ledger ?? null,
          lease: report.lease ?? null,
          json: output ?? null,
        },
        null,
        2,
      )}\n`,
    );
    if (report.decision && report.decision.ok === false) process.exitCode = 1;
    if (report.status === 'blocked') process.exitCode = 1;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('로컬 볼트 평가 실패:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
