#!/usr/bin/env node
import { spawnNodeToolSync } from './run-node-tool.mjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const threshold = 15;
const languages = ['en', 'ko'];
// 사용자에게 제품을 소개하거나 사용을 안내하는 매체만 명시적으로 등록합니다.
const copyDocuments = new Set(['README.md']);

export function isCopyPath(file) {
  return copyDocuments.has(file);
}

export function languageText(text, language) {
  const boundary = /^## 한국어\s*$/m.exec(text);
  if (!boundary) return text;
  return language === 'en' ? text.slice(0, boundary.index) : text.slice(boundary.index);
}

export function validateScore(result, status, gate) {
  if (
    status !== 0 ||
    result.mode !== 'score' ||
    !Number.isFinite(result.overall) ||
    result.overall < 0 ||
    result.overall > gate ||
    result.gateResult?.passed !== true ||
    result.gateResult.threshold !== gate ||
    result.gateResult.exitCode !== 0
  ) {
    throw new Error(`점수 검사 실패: ${result.overall ?? '알 수 없음'} / 기준 ${gate}`);
  }
  return result.overall;
}

function command(program, args, options = {}) {
  const result = spawnNodeToolSync(program, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (result.error || result.signal || result.status === null) {
    throw result.error ?? new Error(`${program} 실행 중단: ${result.signal}`);
  }
  return result;
}

function git(args) {
  const result = command('git', args);
  if (result.status !== 0) throw new Error(result.stderr.trim());
  return result.stdout;
}

export function scoreArgs(language) {
  return ['--lang', language, '--score', '--offline', '--exit-on', String(threshold), '--format', 'json'];
}

function checkText(patina, file, text) {
  const failed = [];
  for (const language of languages) {
    const result = patina(scoreArgs(language), languageText(text, language));
    try {
      const score = JSON.parse(result.stdout);
      console.log(`${file} [${language}] 오프라인: ${score.overall ?? '?'} / ${threshold}`);
      validateScore(score, result.status, threshold);
    } catch (error) {
      console.error(`${file} [${language}]: ${error.message}\n${result.stdout}`);
      failed.push(language);
    }
  }
  return failed;
}

function offlinePatina() {
  const execute = (args, input) => {
    try {
      const execution = command('patina', [...args, '--no-interactive'], { input });
      if (execution.stderr.trim()) console.error(execution.stderr.trim());
      return execution;
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT')
        throw error;
    }
    // 전역 설치가 없으면 npm 캐시의 Patina CLI를 사용합니다. 이 경로는 모델을
    // 호출하지 않고 Patina의 결정적 --offline 점수만 실행합니다.
    const execution = command(
      'npm',
      [
        'exec',
        '--yes',
        '--prefer-offline',
        '--ignore-scripts',
        '--package=patina-cli',
        '--',
        'patina',
        ...args,
        '--no-interactive',
      ],
      { input },
    );
    if (execution.stderr.trim()) console.error(execution.stderr.trim());
    return execution;
  };
  execute.version = null;
  return execute;
}

function committedSnapshots(ref) {
  const commit = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
  return git(['ls-tree', '-r', '--name-only', '-z', commit])
    .split('\0')
    .filter(isCopyPath)
    .map((file) => {
      const content = git(['show', `${commit}:${file}`]);
      return { file, content, text: content };
    });
}

function snapshots(mode, args) {
  if (mode === '--release-ref') {
    if (!args[0]) throw new Error('--release-ref에는 커밋 또는 태그가 필요합니다.');
    return committedSnapshots(args[0]);
  }
  return git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .split('\0')
    .filter(isCopyPath)
    .map((file) => {
      const content = readFileSync(file, 'utf8');
      return { file, content, text: content };
    });
}

function run() {
  const argv = process.argv.slice(2).filter((arg) => arg !== '--offline');
  const [mode = '--worktree', ...args] = argv;
  if (!['--worktree', '--release-ref'].includes(mode))
    throw new Error(`알 수 없는 실행 모드: ${mode}`);
  const selected = snapshots(mode, args);
  if (!selected.length) {
    console.log('Patina: 검사할 릴리스 문구가 없습니다.');
    return;
  }
  const patina = offlinePatina();
  const unique = [...new Map(selected.map((snapshot) => [snapshot.text, snapshot])).values()];
  let passed = true;
  for (const snapshot of unique) {
    if (checkText(patina, snapshot.file, snapshot.text).length) passed = false;
  }
  if (!passed) {
    console.error('홍보 문구를 수정한 뒤 다시 검사하세요.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
