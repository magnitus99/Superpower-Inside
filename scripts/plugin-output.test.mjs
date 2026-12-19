import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));

function createFixture(prefix, mainTs) {
  const fixture = mkdtempSync(resolve(tmpdir(), prefix));
  mkdirSync(resolve(fixture, 'scripts'));
  for (const file of [
    'esbuild.config.mjs',
    'scripts/artifact-paths.mjs',
    'scripts/mcp-stdio-build.mjs',
    'scripts/bundle-size-policy.mjs',
  ]) {
    copyFileSync(resolve(root, file), resolve(fixture, file));
  }
  symlinkSync(resolve(root, 'node_modules'), resolve(fixture, 'node_modules'), 'junction');
  writeFileSync(resolve(fixture, 'main.ts'), mainTs);
  for (const file of ['manifest.json', 'styles.css', 'THIRD_PARTY_NOTICES.md']) {
    writeFileSync(resolve(fixture, file), `fixture ${file}`);
  }
  return fixture;
}

describe('로컬 플러그인 출력 계약', () => {
  it.each(['dev', 'production'])('%s 빌드가 독립적인 플러그인 디렉터리를 실제로 생성한다', (mode) => {
    const fixture = createFixture(
      `plugin-output-${mode}-`,
      'export const fixture = `value\n    \nend`;',
    );
    try {
      execFileSync(process.execPath, ['esbuild.config.mjs', mode], { cwd: fixture });
      expect(existsSync(resolve(fixture, '.local/plugin/main.js'))).toBe(true);
      expect(readFileSync(resolve(fixture, '.local/plugin/main.js'), 'utf8')).not.toMatch(/[ \t]+$/m);
      expect(createRequire(import.meta.url)(resolve(fixture, '.local/plugin/main.js')).fixture).toBe(
        'value\n    \nend',
      );
      expect(existsSync(resolve(fixture, 'main.js'))).toBe(false);
      for (const file of ['manifest.json', 'styles.css', 'THIRD_PARTY_NOTICES.md']) {
        expect(readFileSync(resolve(fixture, `.local/plugin/${file}`), 'utf8')).toBe(`fixture ${file}`);
        expect(readFileSync(resolve(fixture, file), 'utf8')).toBe(`fixture ${file}`);
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('watch 중 CSS·manifest 변경도 출력 복사본에 반영한다', async () => {
    const fixture = createFixture('plugin-output-watch-', 'export const fixture = true;');
    for (const file of ['manifest.json', 'styles.css', 'THIRD_PARTY_NOTICES.md']) {
      writeFileSync(resolve(fixture, file), `before ${file}`);
    }
    const child = spawn(process.execPath, ['esbuild.config.mjs'], { cwd: fixture, stdio: 'ignore' });
    try {
      await vi.waitFor(() => {
        expect(existsSync(resolve(fixture, '.local/plugin/main.js'))).toBe(true);
        for (const file of ['styles.css', 'manifest.json', 'THIRD_PARTY_NOTICES.md']) {
          expect(readFileSync(resolve(fixture, `.local/plugin/${file}`), 'utf8')).toBe(`before ${file}`);
        }
      }, { timeout: 10000 });
      for (const file of ['styles.css', 'manifest.json', 'THIRD_PARTY_NOTICES.md']) {
        writeFileSync(resolve(fixture, file), `after ${file}`);
      }
      await vi.waitFor(() => {
        for (const file of ['styles.css', 'manifest.json', 'THIRD_PARTY_NOTICES.md']) {
          expect(readFileSync(resolve(fixture, `.local/plugin/${file}`), 'utf8')).toBe(`after ${file}`);
        }
      }, { timeout: 10000 });
    } finally {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  }, 25000);
});
