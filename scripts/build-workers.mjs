import { build } from 'esbuild';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ARTIFACT_PATHS } from './artifact-paths.mjs';
import { pdfMaskBuildPlugin } from './pdf-mask-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workers = [
  ['core/lexical', 'lexical', 'LEXICAL'],
  ['core/xlsx', 'xlsx', 'XLSX'],
];

const generated = resolve(root, ARTIFACT_PATHS.generated);
const plugin = resolve(root, ARTIFACT_PATHS.plugin);
await mkdir(generated, { recursive: true });
await mkdir(plugin, { recursive: true });
for (const [entry, output, constant] of workers) {
  const result = await build({
    entryPoints: [resolve(root, `src/${entry}-worker-entry.ts`)],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
  });
  const source = result.outputFiles?.[0]?.text;
  if (!source) throw new Error(`${constant} worker 번들이 생성되지 않았습니다.`);
  await writeFile(
    resolve(generated, `${output}-worker-source.ts`),
    `// 이 파일은 scripts/build-workers.mjs가 생성합니다. 직접 수정하지 마세요.\nexport const ${constant}_WORKER_SOURCE = ${JSON.stringify(source)};\n`,
    'utf8',
  );
}

// Electron의 process와 관계없이 worker와 WASM 로더가 브라우저 환경을 사용합니다.
const browserDefines = { process: 'undefined', 'globalThis.process': 'undefined' };

// pdf.js는 자체 worker를 전제로 하므로 번들 안에서 fake worker로 실행되도록 묶습니다.
// main.js로 흡수하지 않고 별도 릴리스 자산으로 배포합니다.
// OCR 코어는 내장 WASM 빌드, 학습 데이터는 버전 고정 npm 패키지에서 가져옵니다.
const ocrLanguages = {};
for (const code of ['kor', 'eng']) {
  const raw = gunzipSync(await readFile(resolve(root, `node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`)));
  const compressed = gzipSync(raw, { level: 9 });
  compressed.writeUInt32LE(0, 4);
  compressed[9] = 255;
  ocrLanguages[code] = compressed.toString('base64');
}
const ocrCore = await readFile(resolve(root, 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js'), 'utf8');
const ocr = await build({
  entryPoints: [resolve(root, 'src/core/pdf-ocr-worker-entry.ts')],
  bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
  define: { ...browserDefines, global: 'globalThis' },
  banner: { js: `${ocrCore}\nglobalThis.TesseractCore = TesseractCore;\nglobalThis.PDF_OCR_LANGUAGES = ${JSON.stringify(ocrLanguages)};` },
  minify: true, legalComments: 'none',
});
await writeFile(resolve(plugin, 'pdf-ocr-worker.js'), ocr.outputFiles[0].contents);

const renderAssets = {};
for (const directory of ['cmaps', 'standard_fonts']) {
  for (const file of await readdir(resolve(root, `node_modules/pdfjs-dist/${directory}`))) {
    if (!/\.(bcmap|pfb|ttf)$/.test(file)) continue;
    renderAssets[`${directory}/${file}`] = (await readFile(resolve(root, `node_modules/pdfjs-dist/${directory}/${file}`))).toString('base64');
  }
}
const pdf = await build({
  entryPoints: [resolve(root, 'src/core/pdf-worker-entry.ts')],
  plugins: [pdfMaskBuildPlugin(resolve(root, 'src/core/pdf-mask.ts')), { name: 'pdf-render-assets', setup(builder) {
    builder.onResolve({ filter: /^pdf-render-assets$/ }, () => ({ path: 'assets', namespace: 'pdf-assets' }));
    builder.onLoad({ filter: /.*/, namespace: 'pdf-assets' }, () => ({ contents: `export const renderAssets = ${JSON.stringify(renderAssets)};`, loader: 'js' }));
  } }],
  bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
  define: browserDefines,
  minify: true, legalComments: 'none',
});
await writeFile(resolve(plugin, 'pdf-worker.js'), pdf.outputFiles[0].contents);
const { version } = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
const pdfAssets = [];
for (const file of ['pdf-worker.js', 'pdf-ocr-worker.js']) {
  const bytes = await readFile(resolve(plugin, file));
  pdfAssets.push({
    file,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    url: `https://github.com/magnitus99/Superpower-Inside/releases/download/${encodeURIComponent(version)}/${file}`,
  });
}
await writeFile(
  resolve(generated, 'pdf-worker-assets.ts'),
  `// 이 파일은 scripts/build-workers.mjs가 생성합니다. 직접 수정하지 마세요.\nexport const PDF_WORKER_ASSETS = ${JSON.stringify(pdfAssets, null, 2)} as const;\n`,
);
