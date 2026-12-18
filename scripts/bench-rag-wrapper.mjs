#!/usr/bin/env node

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { readEmbeddedWasmBytes } from './load-embedded-wasm.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const { LexicalVaultIndex, chunk_markdown_json, initSync } = await importGeneratedWasmModule();
const wasmBytes = await readEmbeddedWasmBytes();

initSync({ module: wasmBytes });

const PERFORMANCE_BUDGETS_MS = {
  lexical_add_search_bridge: 250,
  lexical_persist_bridge: 75,
  lexical_snapshot_import_bridge: 75,
  lexical_large_search_bridge: 100,
  markdown_chunk_2mb_bridge: 750,
};

const markdown = fixtureMarkdown2Mb();
const lexicalPersistIndex = buildLexicalIndex(1000);
const lexicalSnapshot = lexicalPersistIndex.export_snapshot_bytes();
const largeLexicalIndex = buildLexicalIndex(20_000);

const lexicalSearchRequest = JSON.stringify({
  facets: [{ id: 'question', weight: 1, terms: [{ term: 'alpha' }, { term: 'beta' }, { term: 'evidence' }] }],
  limit: 10,
});
// large index에서는 문서 수(20k) 대비 선택적인 compound term으로 검색 비용을 측정합니다.
const largeLexicalRequest = JSON.stringify({
  facets: [{ id: 'question', weight: 1, terms: [{ term: 'group-7' }] }],
  limit: 40,
});

const results = [
  ['lexical_add_search_bridge', medianNs(16, () => {
    const index = buildLexicalIndex(1000);
    const result = index.search_json(lexicalSearchRequest);
    index.free();
    return result;
  })],
  ['lexical_persist_bridge', medianNs(16, () => lexicalPersistIndex.export_snapshot_bytes().length)],
  ['lexical_snapshot_import_bridge', medianNs(16, () => {
    const index = new LexicalVaultIndex(2);
    const ok = index.import_snapshot_bytes(lexicalSnapshot);
    const result = ok ? index.search_json(lexicalSearchRequest) : '';
    index.free();
    return result;
  })],
  ['lexical_large_search_bridge', medianNs(20, () => largeLexicalIndex.search_json(largeLexicalRequest).length)],
  ['markdown_chunk_2mb_bridge', medianNs(16, () => chunk_markdown_json(markdown, 1200, 120))],
];

console.log('RAG wrapper benchmark (generated WASM bridge, median ns)');
for (const [name, median] of results) {
  const medianMs = Number(median) / 1_000_000;
  const budgetMs = PERFORMANCE_BUDGETS_MS[name];
  const status = budgetMs === undefined || medianMs <= budgetMs ? 'ok' : 'over-budget';
  console.log(`${name}: median_ns=${median} median_ms=${medianMs.toFixed(3)} budget_ms=${budgetMs ?? 'n/a'} status=${status}`);
  if (status === 'over-budget') {
    process.exitCode = 1;
  }
}

lexicalPersistIndex.free();
largeLexicalIndex.free();

function medianNs(sampleCount, operation) {
  const samples = [];
  for (let index = 0; index < Math.max(1, sampleCount); index++) {
    const startedAt = process.hrtime.bigint();
    const value = operation();
    consume(value);
    samples.push(process.hrtime.bigint() - startedAt);
  }
  samples.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return samples[Math.floor(samples.length / 2)]?.toString() ?? '0';
}

async function importGeneratedWasmModule() {
  const sourcePath = path.join(repoRoot, '.local/generated/rag-wasm/rag_wasm.js');
  const cache = path.join(repoRoot, '.local/cache/bench');
  mkdirSync(cache, { recursive: true });
  const tempDir = mkdtempSync(path.join(cache, 'rag-wasm-'));
  const modulePath = path.join(tempDir, 'rag_wasm.mjs');
  writeFileSync(modulePath, readFileSync(sourcePath, 'utf8'));
  try {
    return await import(pathToFileURL(modulePath).href);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function consume(value) {
  if (typeof value === 'number' && Number.isNaN(value)) {
    throw new Error('benchmark produced NaN');
  }
}

function buildLexicalIndex(documentCount) {
  const index = new LexicalVaultIndex(2);
  for (let documentIndex = 0; documentIndex < documentCount; documentIndex++) {
    const group = documentIndex % 17;
    const prepared = index.add_file_text_json(
      `doc-${documentIndex}.md`,
      `alpha beta retrieval evidence group-${group} doc-${documentIndex}`,
      '{}',
      2000,
    );
    if (prepared.length === 0) throw new Error('lexical benchmark fixture add failed');
  }
  return index;
}

function fixtureMarkdown2Mb() {
  const segment = [
    '# Heading',
    'alpha beta retrieval evidence paragraph.',
    '',
    'beta gamma delta with korean 요고49 포인트 페이백 tokens.',
    '',
    '```ts',
    'const value = 42;',
    '```',
    '',
  ].join('\n');
  let markdown = '';
  while (markdown.length < 2_000_000) {
    markdown += segment;
  }
  return markdown;
}
