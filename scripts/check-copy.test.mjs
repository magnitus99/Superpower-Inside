import { describe, expect, it } from 'vitest';
import { isCopyPath, languageText, scoreArgs, validateScore } from './check-copy.mjs';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

describe('홍보 문구 검사 계약', () => {
  it('검사 인자는 오프라인 점수만 요청한다', () => {
    expect(scoreArgs('en')).toContain('--offline');
    expect(scoreArgs('ko')).toContain('15');
  });
  it('README만 검사하고 다른 문서는 제외한다', () => {
    expect(isCopyPath('README.md')).toBe(true);
    for (const file of [
      'marketing/launch.md',
      'copy/homepage.md',
      'manifest.json',
      'package.json',
      'releases/2.3.0.md',
      'AGENTS.md',
      'docs/AGENTS.md',
      'src/chat/AGENTS.md',
      'design.md',
      'docs/architecture.md',
      'docs/guide.md',
      'crates/README.md',
      'public/robots.txt',
      'THIRD_PARTY_NOTICES.md',
      'tests/fixtures/sample.md',
      'package-lock.json',
    ])
      expect(isCopyPath(file)).toBe(false);
  });
  it('README 언어 구간을 분리해 다른 언어로 점수가 희석되지 않는다', () => {
    const text = '# Product\nEnglish copy\n## 한국어\n한국어 문구';
    expect(languageText(text, 'en')).toBe('# Product\nEnglish copy\n');
    expect(languageText(text, 'ko')).toBe('## 한국어\n한국어 문구');
  });
  it('15점은 통과하고 초과 점수 및 잘못된 응답은 실패한다', () => {
    const envelope = {
      mode: 'score',
      overall: 15,
      gateResult: { threshold: 15, passed: true, exitCode: 0 },
    };
    expect(validateScore(envelope, 0, 15)).toBe(15);
    expect(() => validateScore({ ...envelope, overall: 16 }, 0, 15)).toThrow();
    expect(() => validateScore({ ...envelope, overall: null }, 0, 15)).toThrow();
    expect(() => validateScore(envelope, 3, 15)).toThrow();
  });
});

describe('Patina 오프라인 실행 정책', () => {
  function fixture(action) {
    const cwd = mkdtempSync(join(tmpdir(), 'patina-policy-'));
    const bin = join(cwd, 'bin');
    const log = join(cwd, 'calls.jsonl');
    writeFileSync(join(cwd, 'README.md'), 'Safe copy\n');
    mkdirSync(bin, { recursive: true });
    const patina = join(bin, 'patina');
    writeFileSync(
      patina,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const text = fs.readFileSync(0, 'utf8');
fs.appendFileSync(process.env.COPY_LOG, JSON.stringify({ tool: 'patina', args, text }) + '\\n');
const failed = text.includes('BAD');
console.log(JSON.stringify({ mode: 'score', overall: failed ? 80 : 0, gateResult: { threshold: 15, passed: !failed, exitCode: failed ? 3 : 0 } }));
process.exitCode = failed ? 3 : 0;
`,
    );
    chmodSync(patina, 0o755);
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.test');
    git('config', 'user.name', '검사 테스트');
    git('config', 'core.hooksPath', '/dev/null');
    const run = (args) =>
      spawnSync(process.execPath, [resolve('scripts/check-copy.mjs'), ...args], {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          COPY_LOG: log,
        },
      });
    const calls = () =>
      !existsSync(log)
        ? []
        : readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line));
    try {
      action({ cwd, git, run, calls });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  it('기본 검사는 오프라인이며 모델을 호출하지 않는다', () =>
    fixture(({ run, calls }) => {
      expect(run([]).status).toBe(0);
      expect(calls().map((call) => call.tool)).toEqual(['patina', 'patina']);
      expect(calls().every((call) => call.args.includes('--offline'))).toBe(true);
    }));

  it('릴리스 참조 오프라인 검사는 커밋 문구만 읽고 모델을 호출하지 않는다', () =>
    fixture(({ git, run, calls }) => {
      writeFileSync(join(git('rev-parse', '--show-toplevel'), 'README.md'), 'Safe release copy\n');
      git('add', '.');
      git('commit', '-qm', 'fixture');
      const result = run(['--release-ref', 'HEAD']);
      expect(result.status).toBe(0);
      expect(calls().map((call) => call.tool)).toEqual(['patina', 'patina']);
      expect(calls()[0].text).toContain('Safe release copy');
    }));

  it('알 수 없는 모드를 쓰면 거부한다', () =>
    fixture(({ run, calls }) => {
      expect(run(['--online', '--offline']).status).toBe(1);
      expect(run(['--push']).status).toBe(1);
      expect(calls()).toEqual([]);
    }));
});
