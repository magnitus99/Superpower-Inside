import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('작업 디렉터리와 무관하게 worker와 pdf 자산을 생성한다', async () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const fixtures = join(repo, '.thinkrail/context/worker-output-tests');
  mkdirSync(fixtures, { recursive: true });
  const root = mkdtempSync(join(fixtures, 'fixture-'));
  const workers = [
    ['rag/lexical', 'lexical', 'LEXICAL'],
    ['rag/xlsx', 'xlsx', 'XLSX'],
  ];
  try {
    mkdirSync(join(root, 'scripts'));
    copyFileSync(join(repo, 'scripts/build-workers.mjs'), join(root, 'scripts/build-workers.mjs'));
    copyFileSync(join(repo, 'scripts/pdf-mask-build.mjs'), join(root, 'scripts/pdf-mask-build.mjs'));
    copyFileSync(join(repo, 'scripts/artifact-paths.mjs'), join(root, 'scripts/artifact-paths.mjs'));
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ version: '1.2.3' }));
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
    mkdirSync(join(root, 'src/llm'), { recursive: true });
    for (const [entry, , constant] of workers) {
      const path = join(root, `src/${entry}-worker-entry.ts`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `globalThis.workerKind = ${JSON.stringify(constant)};`);
    }
    writeFileSync(join(root, 'src/rag/pdf-worker-entry.ts'), 'globalThis.workerKind = "PDF";');
    copyFileSync(join(repo, 'src/rag/pdf-ocr-worker-entry.ts'), join(root, 'src/rag/pdf-ocr-worker-entry.ts'));
    execFileSync(process.execPath, [join(root, 'scripts/build-workers.mjs')], { cwd: fixtures });
    for (const [, output, constant] of workers) {
      const source = readFileSync(join(root, `.local/generated/${output}-worker-source.ts`), 'utf8');
      const encoded = source.match(/export const \w+ = (.+);/u)?.[1];
      expect(source).toContain(`export const ${constant}_WORKER_SOURCE = `);
      expect(encoded).toBeDefined();
      expect(JSON.parse(encoded)).toContain(`workerKind="${constant}"`);
    }
    expect(existsSync(join(root, 'generated'))).toBe(false);
    // PDF worker는 main.js에 흡수하지 않고 별도 릴리스 자산으로 남아야 합니다.
    expect(readFileSync(join(root, '.local/plugin/pdf-worker.js'), 'utf8')).toContain('workerKind="PDF"');
    expect(readFileSync(join(root, '.local/plugin/pdf-ocr-worker.js'), 'utf8')).toContain('PDF_OCR_LANGUAGES');
    const pdfManifest = readFileSync(join(root, '.local/generated/pdf-worker-assets.ts'), 'utf8');
    expect(pdfManifest).toContain('/releases/download/1.2.3/pdf-worker.js');
    expect(pdfManifest).toContain('/releases/download/1.2.3/pdf-ocr-worker.js');
  } finally {
    // 검증 생성물은 Artifacts에서 확인할 수 있도록 보존합니다.
  }
});
