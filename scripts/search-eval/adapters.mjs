// 검색 평가 어댑터. 어댑터 계약:
//   build(documents)            -> Promise<void>      (문서 {path,title,text,passages}를 인덱스에 적재)
//   query(question, k)          -> Promise<results>   (results: {path,startLine,endLine,score,...} 절대 행 기준)
//   update({changedDocuments, removedPaths}) -> Promise<updateCounts>
//   stats()                     -> {passageCount, bodyBytes, indexBytes, ...}
//   free()                      -> void
// 이 파일의 실행은 Node 단위 평가이며 제품 DB/IO end-to-end가 아니다.
// 두 어댑터 모두 단일 passage lexical WASM 색인(LexicalVaultIndex)을 사용한다.
// 기준선은 lexical 색인 단일 단계, engine 어댑터는 같은 후보 위에 engine plan을 얹는다.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { ARTIFACT_PATHS } from '../artifact-paths.mjs';
import { readEmbeddedWasmBytes } from '../load-embedded-wasm.mjs';

export const SEARCH_EVAL_SCOPE = 'node-adapter-unit: lexical WASM retrieval(+engine plan feature-detect), not product DB/IO end-to-end';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let tokenizerVersion = null;

let wasmModulePromise = null;
let wasmInitialized = false;

export function loadGeneratedWasm() {
  wasmModulePromise ??= importGeneratedWasmModule();
  return wasmModulePromise;
}

export async function isEnginePlannerAvailable() {
  const module = await loadGeneratedWasm();
  return typeof module.plan_indexed_evidence_json === 'function';
}

export async function createSearchAdapter(name, options = {}) {
  if (name === 'baseline') return createBaselineAdapter(options);
  if (name === 'engine') return createEnginePlannerAdapter(options);
  throw new Error(`알 수 없는 어댑터: ${name}`);
}

// 기준선: 현재 제품 WASM의 passage lexical index를 그대로 사용한다.
export async function createBaselineAdapter(options = {}) {
  const module = await loadGeneratedWasm();
  await initWasm(module);
  const index = new module.LexicalVaultIndex(tokenizerVersion);
  const documentsByPath = new Map();
  const passageCountByPath = new Map();
  const bytesByPath = new Map();
  let passageCount = 0;
  let bodyBytes = 0;
  let indexBytes = null;

  const addDocument = (document) => {
    if (documentsByPath.has(document.path)) removeDocument(document.path);
    const content = assembledText(document);
    const fields = documentFields(document, content);
    const text = buildSearchText(document, fields, content);
    const prepared = index.add_file_text_json(
      document.path,
      text,
      metadataJson(fields),
      2000,
    );
    if (!prepared || prepared.length === 0) {
      throw new Error('lexical 평가 문서 적재에 실패했습니다.');
    }
    documentsByPath.set(document.path, document);
    passageCountByPath.set(document.path, document.passages.length);
    bytesByPath.set(document.path, document.bytes);
    passageCount += document.passages.length;
    bodyBytes += document.bytes;
  };

  const removeDocument = (sourcePath) => {
    index.remove_source(sourcePath);
    documentsByPath.delete(sourcePath);
    passageCount -= passageCountByPath.get(sourcePath) ?? 0;
    passageCountByPath.delete(sourcePath);
    bodyBytes -= bytesByPath.get(sourcePath) ?? 0;
    bytesByPath.delete(sourcePath);
  };

  const runSearch = (question, k) => {
    if (k < 1) return [];
    const parsed = parseQuery(question);
    const facets = buildFacets(module, parsed.query);
    if (facets.length === 0) return [];
    const raw = index.search_json(
      JSON.stringify({ facets, limit: Math.min(500, Math.max(1, k)) }),
    );
    if (!raw) return [];
    const response = JSON.parse(raw);
    const results = [];
    for (const document of response.documents ?? []) {
      const info = documentsByPath.get(document.path);
      if (!info) continue;
      if (!matchesFieldFilters(info, parsed.filters)) continue;
      results.push({
        path: document.path,
        startLine: document.startLine,
        endLine: document.endLine,
        text: info.text,
        score: document.score,
      });
      if (results.length >= k) break;
    }
    return results;
  };

  return {
    name: 'baseline-lexical-wasm',
    sentence: '현재 generated WASM passage lexical 색인 단일 단계',
    async build(documents) {
      for (const sourcePath of [...documentsByPath.keys()]) removeDocument(sourcePath);
      passageCount = 0;
      bodyBytes = 0;
      for (const document of documents) addDocument(document);
      if (options.measureIndexBytes) {
        const snapshot = index.export_snapshot_bytes();
        indexBytes = snapshot.length;
      }
    },
    async query(question, k) {
      return runSearch(question, k);
    },
    async update({ changedDocuments = [], removedPaths = [] } = {}) {
      for (const removed of removedPaths) removeDocument(removed);
      for (const document of changedDocuments) addDocument(document);
      if (options.measureIndexBytes) {
        const snapshot = index.export_snapshot_bytes();
        indexBytes = snapshot.length;
      }
      return { changedSources: changedDocuments.length, removedSources: removedPaths.length };
    },
    stats() {
      return {
        passageCount,
        indexedPassages: index.total_passages(),
        bodyBytes,
        indexBytes,
        plannerAvailable: null,
      };
    },
    free() {
      index.free();
    },
  };
}

// 후속: lexical 색인 후보 위에 엔진 plan export를 얹는 하이브리드 단위 평가.
// plan/verify export가 generated WASM에 아직 없으면 query 시 명확히 실패한다.
export async function createEnginePlannerAdapter(options = {}) {
  const module = await loadGeneratedWasm();
  await initWasm(module);
  if (typeof module.plan_indexed_evidence_json !== 'function')
    throw new Error(
      'engine plan export가 현재 generated WASM에 없습니다. engine rebuild 후 같은 데이터로 다시 실행하세요.',
    );
  const candidateLimit = options.candidateLimit ?? 64;
  const baseline = await createBaselineAdapter(options);
  const documentsByPath = new Map();
  return {
    name: 'engine-plan-lexical-candidates',
    sentence: 'lexical 후보 + engine plan(구절 결정) 하이브리드',
    async build(documents) {
      await baseline.build(documents);
      documentsByPath.clear();
      for (const document of documents) documentsByPath.set(document.path, document);
    },
    async query(question, k) {
      const candidates = await baseline.query(question, candidateLimit);
      const planInput = buildEnginePlanInput(question, candidates, documentsByPath, candidateLimit);
      const parsed = JSON.parse(module.plan_indexed_evidence_json(JSON.stringify(planInput)));
      const evidence = Array.isArray(parsed) ? parsed : (parsed.evidence ?? []);
      return evidence.slice(0, k).map((item, index) => ({
        path: item.path,
        startLine: item.startLine,
        endLine: item.endLine,
        score: item.score,
        rank: item.rank ?? index + 1,
        signal: item.signal,
        exactSignals: item.exactSignals,
        duplicateOf: item.duplicateOf,
      }));
    },
    async update(payload = {}) {
      const counts = await baseline.update(payload);
      for (const removed of payload.removedPaths ?? []) documentsByPath.delete(removed);
      for (const document of payload.changedDocuments ?? []) documentsByPath.set(document.path, document);
      return counts;
    },
    verifyEvidence(input) {
      const parsed = JSON.parse(module.verify_indexed_evidence_json(JSON.stringify(input)));
      return Array.isArray(parsed) ? parsed : (parsed.statuses ?? []);
    },
    stats() {
      return { ...baseline.stats(), plannerAvailable: true };
    },
    free() {
      baseline.free();
    },
  };
}

// 후보 청크는 신호로만 전달하고, 엔진에는 경로별 최신 전체 본문 하나를 전달한다.
export function buildEnginePlanInput(question, candidates, documentsByPath, candidateLimit) {
  const selected = [...new Set(candidates.map((candidate) => candidate.path))];
  const documents = selected.map((filePath) => {
    const document = documentsByPath.get(filePath);
    if (!document) throw new Error('후보의 합성 본문이 없습니다.');
    const lines = [];
    for (const passage of document.passages) {
      const passageLines = passage.text.split('\n');
      for (let index = 0; index < passageLines.length; index++)
        lines[passage.startLine - 1 + index] = passageLines[index];
    }
    const text = lines.join('\n');
    return {
      ...documentFields(document, text),
      path: filePath,
      revision: createHash('sha256').update(text).digest('hex'),
      indexed: true, reviewState: 'reviewed', text, startLine: 1,
    };
  });
  return {
    question, documents,
    candidates: candidates.map((candidate, index) => ({
      path: candidate.path, source: 'lexical', rank: index + 1,
      score: candidate.score, startLine: candidate.startLine,
    })),
    inventory: {
      indexedCount: documentsByPath.size,
      unreviewedCount: documentsByPath.size - documents.length,
      notIndexedCount: 0,
    },
    scopes: [],
    filters: { pathPrefixes: [], extensions: [], tags: [], modifiedAfter: null },
    budget: { maxDocuments: candidateLimit, maxPassages: 12, maxChars: 262144 },
  };
}

async function initWasm(module) {
  if (wasmInitialized) return;
  const bytes = await readEmbeddedWasmBytes();
  if (wasmInitialized) return;
  module.initSync({ module: bytes });
  tokenizerVersion = module.tokenizer_version();
  wasmInitialized = true;
}

function buildFacets(module, question) {
  const raw = module.plan_indexed_search_queries_json(
    JSON.stringify({ question, scoringQuestion: question, scopes: [] }),
  );
  if (!raw) return [];
  const plan = JSON.parse(raw);
  const facets = [];
  for (const facet of plan.facets ?? []) {
    const terms = uniqueTokens(module, facet.query).slice(0, 64);
    const phrases = extractQuotedPhrases(facet.query).slice(0, 16);
    if (terms.length === 0 && phrases.length === 0) continue;
    facets.push({
      id: facet.id,
      weight: 1,
      ...(terms.length > 0 ? { terms: terms.map((term) => ({ term, weight: 1 })) } : {}),
      ...(phrases.length > 0 ? { phrases } : {}),
    });
    if (facets.length >= 16) break;
  }
  return facets;
}

const FIELD_PREFIX = /^(title|path|tag|tags|heading|headings|alias|aliases):(.*)$/i;

// 명시적 field: 접두어는 질의 값만 색인에 넘기고, 결과는 해당 메타데이터 필드로 제한한다.
function parseQuery(question) {
  const tokens = question.trim().split(/\s+/u).filter((token) => token.length > 0);
  const filters = [];
  const plain = [];
  for (const token of tokens) {
    const match = FIELD_PREFIX.exec(token);
    if (!match) {
      plain.push(token);
      continue;
    }
    const value = match[2];
    if (!value) continue;
    filters.push({ field: normalizeField(match[1]), value });
    plain.push(value);
  }
  return { query: plain.join(' '), filters };
}

function normalizeField(value) {
  const field = value.toLowerCase();
  if (field === 'tags') return 'tag';
  if (field === 'headings') return 'heading';
  if (field === 'aliases') return 'alias';
  return field;
}

function matchesFieldFilters(document, filters) {
  if (filters.length === 0) return true;
  for (const filter of filters) {
    const check = fieldChecks[filter.field];
    if (!check || !check(document, filter.value)) return false;
  }
  return true;
}

const fieldChecks = {
  title: (document, value) =>
    containsAll(
      tokensOf(documentFields(document, assembledText(document)).title ?? ''),
      tokensOf(value),
    ),
  path: (document, value) => containsAll(tokensOf(document.path), tokensOf(value)),
  heading: (document, value) => {
    const fields = documentFields(document, assembledText(document));
    return containsAll(tokensOf((fields.headings ?? []).join('\n')), tokensOf(value));
  },
  tag: (document, value) => {
    const fields = documentFields(document, assembledText(document));
    return containsAll(tokensOf((fields.tags ?? []).join('\n')), tokensOf(value));
  },
  alias: (document, value) => {
    const fields = documentFields(document, assembledText(document));
    return containsAll(tokensOf((fields.aliases ?? []).join('\n')), tokensOf(value));
  },
};

// 갱신된 구절이 있으면 원문을 절대 행으로 다시 조립해 오래된 text를 넘기지 않습니다.
function assembledText(document) {
  if (!Array.isArray(document.passages) || document.passages.length === 0) {
    return document.text ?? '';
  }
  const lines = [];
  for (const passage of document.passages) {
    const passageLines = passage.text.split('\n');
    for (let index = 0; index < passageLines.length; index++) {
      lines[passage.startLine - 1 + index] = passageLines[index];
    }
  }
  return lines.join('\n');
}

function tokensOf(text) {
  return (text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function containsAll(haystack, needles) {
  if (needles.length === 0) return true;
  const set = new Set(haystack);
  return needles.every((needle) => set.has(needle));
}

function uniqueTokens(module, text) {
  const raw = module.tokenize_json(text);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return [...new Set(parsed.filter((token) => typeof token === 'string' && token.length > 0))];
}

function extractQuotedPhrases(query) {
  const phrases = [];
  for (const match of query.matchAll(/"([^"\n]{2,120})"|“([^”\n]{2,120})”/gu)) {
    const phrase = (match[1] ?? match[2] ?? '').trim();
    if (phrase.length >= 2) phrases.push(phrase);
  }
  return [...new Set(phrases)];
}

// 제품 add_document_fields_json/add_documents_json 계약과 같은 문서 필드 묶음을 만든다.
// title·headings가 없으면 파일명과 ATX 헤딩 줄에서 유도하고, tags는 배열일 때만 넘긴다.
function documentFields(document, text) {
  const fields = {
    path: document.path,
    title: documentTitle(document),
    headings: Array.isArray(document.headings) ? document.headings : atxHeadings(text),
  };
  if (Array.isArray(document.tags)) fields.tags = document.tags;
  if (Array.isArray(document.aliases)) fields.aliases = document.aliases;
  return fields;
}

function metadataJson(fields) {
  const metadata = { title: fields.title, headings: fields.headings };
  if (Array.isArray(fields.tags)) metadata.tags = fields.tags;
  if (Array.isArray(fields.aliases)) metadata.aliases = fields.aliases;
  return JSON.stringify(metadata);
}

// 제품 문서 필드와 같은 기본값: 제목이 없으면 확장자를 뺀 파일명을 쓴다.
function documentTitle(document) {
  const title = typeof document.title === 'string' ? document.title.trim() : '';
  if (title.length > 0) return title;
  const basename = path.basename(document.path);
  const extension = path.extname(basename);
  return extension.length > 0 ? basename.slice(0, -extension.length) : basename;
}

// ATX 헤딩(# …) 줄만 뽑는다. 펜스 코드 블록 안의 줄은 헤딩으로 보지 않는다.
function atxHeadings(text) {
  const headings = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^\s{0,3}#{1,6}(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!heading) continue;
    const title = (heading[1] ?? '').replace(/[ \t]+#+[ \t]*$/, '');
    if (title.length > 0) headings.push(title);
  }
  return headings;
}

// 본문 첫 줄 앞에만 메타데이터를 같은 줄로 붙여 절대 행 번호를 유지합니다.
// 경로·제목·헤딩·태그 필드를 title/path/heading/tag 질의에서 공정하게 평가합니다.
function buildSearchText(document, fields, content) {
  const parts = [`File: ${document.path}`, `Title: ${fields.title}`];
  const basename = path.basename(document.path);
  const stem = basename.replace(/\.[^.]+$/u, '');
  if (stem && stem !== fields.title) parts.push(`Basename: ${stem}`);
  if (fields.headings?.length) parts.push(`Headings: ${fields.headings.join(' ')}`);
  if (fields.tags?.length) parts.push(`Tags: ${fields.tags.join(' ')}`);
  if (fields.aliases?.length) parts.push(`Aliases: ${fields.aliases.join(' ')}`);
  return `${parts.join(' ')} ${content}`;
}

async function importGeneratedWasmModule() {
  const sourcePath = path.join(repository, '.local/generated/core-wasm/core_wasm.js');
  const tempRoot = path.join(repository, ARTIFACT_PATHS.searchEval);
  execFileSync('git', ['check-ignore', '--quiet', path.join(tempRoot, 'probe')], { cwd: repository });
  mkdirSync(tempRoot, { recursive: true });
  const tempDir = mkdtempSync(path.join(tempRoot, 'wasm-'));
  const modulePath = path.join(tempDir, 'core_wasm.mjs');
  writeFileSync(modulePath, readFileSync(sourcePath, 'utf8'));
  try {
    return await import(pathToFileURL(modulePath).href);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
