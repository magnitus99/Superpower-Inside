#!/usr/bin/env node
// 로컬 사용자 질문/참조답안 Markdown을 gitignored vault gold 템플릿으로 준비합니다.
// 질문·답안 원문은 stdout/stderr로 출력하지 않습니다.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVaultGoldTemplate } from './search-eval/vault-gold.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

async function main() {
  const vault = option('--vault');
  const input = option('--input');
  const output = option('--output');
  if (typeof vault !== 'string' || !vault.trim() || typeof input !== 'string' || typeof output !== 'string') {
    throw new Error('gold-prepare-arguments-required');
  }
  if (!path.isAbsolute(input) || !path.isAbsolute(output)) throw new Error('gold-prepare-absolute-paths-required');
  execFileSync('git', ['check-ignore', '--quiet', '--', output], { cwd: root, stdio: 'ignore' });
  const markdown = await readFile(input, 'utf8');
  const template = buildVaultGoldTemplate({ markdown, vault });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(template, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  process.stdout.write(JSON.stringify({ status: 'prepared', cases: template.cases.length, incomplete: true }) + '\n');
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ status: 'failed', reason: 'gold-prepare-blocked' }) + '\n');
  process.exitCode = 1;
});
