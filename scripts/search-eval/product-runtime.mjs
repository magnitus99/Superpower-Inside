// 메모리 번들 진입점: 검색 계산은 실제 제품 TS/Rust가 수행합니다.
import { TFile } from 'obsidian';
import { LexicalIndexService } from '../../src/core/lexical-index-service.ts';
import { collectLexicalSearchSource } from '../../src/search/lexical-search-source.ts';
import { createVaultSourceReader } from '../../src/search/vault-source-readers.ts';
import { createContentHash } from '../../src/core/hash.ts';
import { tokenizeRust } from '../../src/core/rust-core.ts';
import { getSearchCandidateFiles } from '../../src/utils/vault.ts';
import { reviewIndexedVault } from '../../src/agent/indexed-vault-review.ts';
import { appLogger } from '../../src/utils/logger.ts';
import { XLSX_WORKER_SOURCE } from '../../.local/generated/xlsx-worker-source';
import { PDF_WORKER_ASSETS } from '../../.local/generated/pdf-worker-assets';

export { createContentHash };

export function getQualityWorkerPolicy() {
  return { source: XLSX_WORKER_SOURCE, pdf: PDF_WORKER_ASSETS.find((asset) => asset.file === 'pdf-worker.js') };
}

const DEFAULT_QUALITY_SETTINGS = {
  rag: { excludePaths: [], excludeExts: [], excludeChatFolder: false },
  chat: {},
};

function qualitySettings(plugin) {
  const settings = plugin?.settings;
  if (settings?.rag && Array.isArray(settings.rag.excludePaths) && Array.isArray(settings.rag.excludeExts)) {
    return settings;
  }
  return DEFAULT_QUALITY_SETTINGS;
}

function createLiteralPageRepository() {
  const pages = new Map();
  return {
    pages,
    deleteLiteralPages(ownerId) {
      const removed = pages.get(ownerId)?.size ?? 0;
      pages.delete(ownerId);
      return Promise.resolve(removed);
    },
  };
}

/**
 * 새 lexical 색인의 phrase 일치와 현재 원문 line 스캔을 대조하는 literal 인벤토리 어댑터입니다.
 * 문서·발생 수는 lexical phrase inventory를 사용하고, 줄 단위 위치는 같은 NFKC 소문자 규칙으로
 * 현재 원문에서 계산합니다. 두 정의가 다르면 fail-closed합니다.
 */
function createLexicalLiteralInventory({ service, readText, repository }) {
  if (!service || typeof service.search !== 'function') return undefined;
  return async (needles, signal, allowedPaths) => {
    signal?.throwIfAborted();
    const ownerId = crypto.randomUUID();
    const requested = [...needles];
    const normalized = requested.map((needle) => String(needle).normalize('NFKC').toLowerCase());
    const paths = [...new Set(allowedPaths ?? service.getIndexedPaths())];
    const encoder = new TextEncoder();
    const documents = new Map();
    for (const path of paths) {
      signal?.throwIfAborted();
      const text = await readText(path);
      if (text === null || text === undefined) throw new Error('literal-source-unavailable');
      documents.set(path, text);
    }
    const uniqueNeedles = new Map();
    for (const [index, needle] of requested.entries()) {
      const key = normalized[index];
      if (!key) continue;
      if (!uniqueNeedles.has(key)) uniqueNeedles.set(key, needle);
    }
    const phraseCounts = new Map();
    const needleList = [...uniqueNeedles.values()];
    for (let offset = 0; offset < needleList.length; offset += 16) {
      const chunk = needleList.slice(offset, offset + 16);
      const facets = chunk.map((phrase, index) => ({ id: `literal-${index}`, phrases: [phrase] }));
      const response = await service.search({ facets, allowedPaths: paths, limit: 1 });
      if (!response) throw new Error('literal-lexical-unavailable');
      for (const entry of response.inventory.phrases) phraseCounts.set(entry.phrase, entry);
    }
    const countsByNeedle = new Map();
    for (const [index, key] of normalized.entries()) {
      if (!key) continue;
      if (!countsByNeedle.has(key)) {
        countsByNeedle.set(key, { needle: requested[index], normalizedNeedle: key, documents: 0, matchingLines: 0, occurrences: 0, lastPath: null });
      }
    }
    const references = [];
    for (const [path, text] of [...documents.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
      const lines = text.split('\n');
      for (const [lineIndex, rawLine] of lines.entries()) {
        const line = rawLine.normalize('NFKC').toLowerCase();
        for (const [key] of uniqueNeedles) {
          const needleIndexes = [];
          for (const [index, normalizedNeedle] of normalized.entries()) {
            if (normalizedNeedle === key) needleIndexes.push(index);
          }
          let from = 0;
          let occurrences = 0;
          const state = countsByNeedle.get(key);
          while ((from = line.indexOf(key, from)) !== -1) {
            occurrences++;
            const normalizedStart = encoder.encode(line.slice(0, from)).length;
            const normalizedEnd = normalizedStart + encoder.encode(key).length;
            for (const needleIndex of needleIndexes) {
              references.push({
                path,
                contentHash: createContentHash(text),
                sourceMetadataHash: 'lexical-literal-v1',
                sourceMtime: 1,
                sourceSize: text.length,
                needleIndex,
                line: lineIndex + 1,
                byteStart: encoder.encode(rawLine.slice(0, from)).length,
                byteEnd: encoder.encode(rawLine.slice(0, from)).length + encoder.encode(requested[needleIndex]).length,
                utf16Start: from,
                utf16End: from + key.length,
                normalizedStart,
                normalizedEnd,
                sourceSegments: [],
              });
            }
            from += key.length;
          }
          if (occurrences > 0) {
            state.occurrences += occurrences;
            state.matchingLines += 1;
            if (state.lastPath !== path) {
              state.lastPath = path;
              state.documents += 1;
            }
          }
        }
      }
    }
    // lexical phrase inventory와 line 스캔의 문서·발생 정의가 어긋나면 결과를 신뢰하지 않습니다.
    for (const [key, original] of uniqueNeedles) {
      const lexical = phraseCounts.get(original.normalize('NFKC').toLowerCase()) ?? { documents: 0, occurrences: 0 };
      const state = countsByNeedle.get(key);
      if (lexical.documents !== state.documents || lexical.occurrences !== state.occurrences) {
        throw new Error('literal-lexical-mismatch');
      }
    }
    references.sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 :
      left.line - right.line || left.needleIndex - right.needleIndex || left.normalizedStart - right.normalizedStart);
    const pageSize = 256;
    const pages = [];
    for (let offset = 0; offset < references.length; offset += pageSize) pages.push(references.slice(offset, offset + pageSize));
    repository?.pages?.set(ownerId, new Map(pages.map((page, index) => [index, page])));
    const summary = {
      matchMode: 'nfkc-unicode-lower-line-substring-v1',
      generationId: 'synthetic-lexical-literal',
      receipt: { version: 1, incarnation: 'lexical-literal', mutation: 1 },
      sources: documents.size,
      needles: normalized.map((key, index) => {
        const state = countsByNeedle.get(key);
        return state
          ? { needle: requested[index], normalizedNeedle: key, documents: state.documents, matchingLines: state.matchingLines, occurrences: state.occurrences }
          : { needle: requested[index], normalizedNeedle: key, documents: 0, matchingLines: 0, occurrences: 0 };
      }),
      pageCount: pages.length,
    };
    let closed = false;
    const handle = {
      getSummary: () => {
        if (closed) return Promise.reject(new Error('inventory-closed'));
        signal?.throwIfAborted();
        return Promise.resolve(summary);
      },
      readPage: (index) => {
        if (closed) return Promise.reject(new Error('inventory-closed'));
        signal?.throwIfAborted();
        if (!Number.isSafeInteger(index) || index < 0 || index >= pages.length) return Promise.resolve(null);
        return Promise.resolve({ pageIndex: index, nextPage: index + 1 < pages.length ? index + 1 : null, references: pages[index] });
      },
      close: async () => {
        if (closed) return;
        closed = true;
        await repository?.deleteLiteralPages?.(ownerId);
      },
    };
    return handle;
  };
}

/**
 * 새 lexical 색인 결과에 아직 본문 일치가 없는 메타데이터(경로·제목·헤딩·태그) 후보를 보강합니다.
 * 새 lexical 엔진은 metadata token만으로 passage를 새로 일치시키지 않으므로 field-title/path 단서를
 * 같은 색인 안에서 경로 prior로 복원합니다. 본문 일치 후보보다 낮은 점수로만 덧붙입니다.
 */
function createQualityLexicalService(service, lineCountFor) {
  const searchBase = service.search.bind(service);
  let lastPassages = [];
  const metadataCandidates = (request) => {
    const records = service.getRecords();
    const termsByFacet = request.facets
      .map((facet) => ({
        id: facet.id,
        terms: [...new Set((facet.terms ?? []).map((term) => term.term))].filter(Boolean),
      }))
      .filter((facet) => facet.terms.length > 0);
    if (termsByFacet.length === 0) return [];
    const allTerms = [...new Set(termsByFacet.flatMap((facet) => facet.terms))];
    const recordTokens = new Map();
    const frequencies = new Map();
    for (const record of records) {
      if (record.status === 'failed') continue;
      const metadata = [record.path, record.title, ...record.headings, ...record.tags, ...record.aliases].join('\n');
      const tokens = new Set(tokenizeRust(metadata) ?? metadata.toLowerCase().split(/[^\p{L}\p{N}]+/u));
      recordTokens.set(record.path, tokens);
      for (const term of allTerms) if (tokens.has(term)) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
    if (frequencies.size === 0) return [];
    const total = Math.max(1, records.length);
    const scored = [];
    for (const record of records) {
      if (record.status === 'failed') continue;
      const tokens = recordTokens.get(record.path);
      if (!tokens) continue;
      const matchedFacets = [];
      let score = 0;
      let matchedCount = 0;
      for (const facet of termsByFacet) {
        let facetMatched = false;
        for (const term of facet.terms) {
          if (!tokens.has(term)) continue;
          facetMatched = true;
          matchedCount++;
          const frequency = frequencies.get(term) ?? 1;
          score += Math.log(1 + total / Math.max(1, frequency));
        }
        if (facetMatched) matchedFacets.push(facet.id);
      }
      if (matchedCount < 2 || matchedFacets.length === 0) continue;
      if (score <= 0) continue;
      scored.push({
        path: record.path,
        score: score * 0.25,
        facets: matchedFacets,
        passageCount: 1,
        startLine: 1,
        endLine: Math.max(1, lineCountFor(record.path)),
      });
    }
    scored.sort((left, right) => right.score - left.score || (left.path < right.path ? -1 : 1));
    return scored.slice(0, 16);
  };
  return {
    getStatus: () => service.getStatus(),
    isReady: () => service.isReady(),
    initialize: () => service.initialize(),
    whenReady: () => service.whenReady(),
    syncNow: () => service.syncNow(),
    compactNow: () => service.compactNow(),
    rebuild: () => service.rebuild(),
    queuePathChange: (path) => service.queuePathChange(path),
    getIndexedPaths: () => service.getIndexedPaths(),
    getRecord: (path) => service.getRecord(path),
    getRecords: () => service.getRecords(),
    dispose: () => service.dispose(),
    getLastSearchPassages: () => lastPassages,
    search: async (request) => {
      const response = await searchBase(request);
      lastPassages = response?.passages ?? [];
      if (!response) return response;
      const existing = new Set(response.documents.map((document) => document.path));
      const extra = metadataCandidates(request).filter((document) => !existing.has(document.path));
      const documents = extra.length === 0
        ? response.documents
        : [...response.documents, ...extra].sort(
            (left, right) => right.score - left.score || (left.path < right.path ? -1 : 1),
          );
      // 비교 질의는 facet별 후보 귀속을 보존해야 하므로 facet 하나만 남긴 문서 행으로 나눕니다.
      const expanded = (request.facets?.length ?? 0) > 1
        ? documents.flatMap((document) =>
            (document.facets?.length ? document.facets : ['']).map((facetId) => ({
              ...document,
              facets: [facetId],
            })),
          )
        : documents;
      return extra.length === 0 && expanded === documents
        ? response
        : { ...response, documents: expanded };
    },
  };
}

const QUALITY_LEXICAL_DB_PREFIX = 'quality-lexical-';

async function createSyntheticLexicalRuntime(documents, ledger) {
  const encoder = new TextEncoder();
  const files = new Map();
  const texts = new Map();
  for (const document of documents) {
    const name = document.path.split('/').at(-1) ?? document.path;
    const dot = name.lastIndexOf('.');
    const extension = dot >= 0 ? name.slice(dot + 1) : '';
    const basename = dot >= 0 ? name.slice(0, dot) : name;
    const size = encoder.encode(document.text).length;
    const file = Object.assign(new TFile(), {
      path: document.path,
      name,
      basename,
      extension,
      stat: { mtime: 1, ctime: 1, size },
    });
    files.set(document.path, file);
    texts.set(document.path, document.text);
  }
  let allowed = documents.filter((document) => !document.path.startsWith('excluded/')).map((document) => document.path);
  const settings = DEFAULT_QUALITY_SETTINGS;
  const app = {
    configDir: '.obsidian',
    vault: {
      getAbstractFileByPath: (path) => files.get(path) ?? null,
      getFiles: () => [...files.values()],
      cachedRead: async (file) => texts.get(file.path) ?? '',
      read: async (file) => texts.get(file.path) ?? '',
      readBinary: async (file) => encoder.encode(texts.get(file.path) ?? '').buffer,
      adapter: {
        stat: async (path) => files.get(path)?.stat ?? null,
        read: async (path) => texts.get(path) ?? null,
      },
    },
    metadataCache: { getFileCache: () => ({}) },
  };
  const dbName = `${QUALITY_LEXICAL_DB_PREFIX}${crypto.randomUUID()}`;
  const lexicalHost = {
    dbName,
    listCandidates() {
      const candidates = [];
      for (const path of allowed) {
        const file = files.get(path);
        if (!file) continue;
        candidates.push({
          path,
          mtime: file.stat.mtime,
          size: file.stat.size,
          title: file.basename,
          headings: [],
          tags: [],
          aliases: [],
        });
      }
      return Promise.resolve(candidates);
    },
    readText(path) {
      const file = files.get(path);
      if (!file) return Promise.reject(new Error('missing-file'));
      const text = texts.get(path) ?? '';
      return Promise.resolve({ text, contentHash: createContentHash(text) });
    },
  };
  const service = new LexicalIndexService(lexicalHost);
  if (!(await service.whenReady())) throw new Error('quality-lexical-index-unavailable');
  const wrappedService = createQualityLexicalService(service, (path) => {
    const text = texts.get(path);
    return text === undefined ? 1 : text.split('\n').length;
  });
  let closed = false;
  let epoch = 0;
  const literalRepository = createLiteralPageRepository();
  const host = {
    app,
    lexicalIndexService: wrappedService,
    settings,
    getCurrentSettings: () => settings,
    getCandidatePaths: async () => allowed,
    literalStore: literalRepository,
    openLiteralInventory: createLexicalLiteralInventory({
      service: wrappedService,
      readText: (path) => Promise.resolve(texts.get(path) ?? null),
      repository: literalRepository,
    }),
    acquireSnapshot: () => {
      const capturedEpoch = epoch;
      return {
        service: wrappedService,
        isCurrent: () => !closed && capturedEpoch === epoch,
        release: () => { if (ledger) ledger.releases++; },
      };
    },
  };
  return {
    host,
    texts,
    files,
    service,
    setAllowed: (paths) => { allowed = [...paths]; epoch++; },
    close: () => {
      if (closed) return;
      closed = true;
      wrappedService.dispose();
    },
  };
}

export function createEngineOnlyVaultHost(app, plugin, lease) {
  appLogger.configure({ mirrorToConsole: false, minLevel: 'fatal' });
  const settings = qualitySettings(plugin);
  const getCandidatePaths = async () => (await getSearchCandidateFiles(app.vault, settings.rag, settings.chat)).map((file) => file.path);
  const service = lease?.lexicalIndexService ?? plugin?.getLexicalIndexService?.() ?? null;
  const reader = createVaultSourceReader(app, true);
  const literalRepository = createLiteralPageRepository();
  return {
    app,
    lexicalIndexService: service,
    settings,
    getCurrentSettings: () => qualitySettings(plugin),
    literalStore: literalRepository,
    openLiteralInventory: service
      ? createLexicalLiteralInventory({
          service,
          readText: async (path) => (await reader(path)).text,
          repository: literalRepository,
        })
      : undefined,
    getCandidatePaths,
    acquireSnapshot: () => ({ ...lease, release: () => {} }),
  };
}

export async function readOracleDocuments(host, lease, assertGoldCurrent) {
  const allowed = new Set(await host.getCandidatePaths());
  const indexedPaths = await (lease?.lexicalIndexService?.getIndexedPaths?.() ?? []);
  const paths = indexedPaths.filter((path) => allowed.has(path));
  const reader = createVaultSourceReader(host.app, true);
  const documents = [];
  const batchSize = 16;
  for (let offset = 0; offset < paths.length; offset += batchSize) {
    assertGoldCurrent?.();
    const batch = paths.slice(offset, offset + batchSize);
    const sources = await Promise.all(batch.map((path) => reader(path)));
    assertGoldCurrent?.();
    for (const [index, source] of sources.entries()) {
      if (source.text === null) throw new Error('quality-source-unavailable');
      documents.push({
        path: batch[index],
        text: source.text,
        revision: source.revision,
        contentHash: source.contentHash,
      });
    }
  }
  return documents;
}

export async function createSyntheticProduct(documents, ledger) {
  appLogger.configure({ mirrorToConsole: false, minLevel: 'fatal' });
  return createSyntheticLexicalRuntime(documents, ledger);
}

function assertQualityOutcome(testCase, source, result) {
  if (result.engineUnavailable || (result.outcome !== 'no-evidence' && result.outcome !== 'evidence-only')) {
    throw new Error('quality-outcome-incomplete');
  }
  if (testCase.expectNoAnswer === true && (
    result.outcome !== 'no-evidence' || result.evidence.length !== 0 || result.dossier.evidence.length !== 0 ||
    result.coverage.status !== 'supported' || result.coverage.unreviewedDocuments !== 0 ||
    result.coverage.notIndexedDocuments !== 0 || result.rejectedFiles !== 0 ||
    !source.searchPlan || source.searchPlan.failedFacetIds?.length || result.dossier.literalInventory?.status !== 'complete'
  )) throw new Error('quality-outcome-incomplete');
}

function splitEntryByPassages(entry, passages) {
  const text = entry.metadata.text ?? '';
  const lines = text.split('\n');
  const baseStart = Number.isSafeInteger(entry.metadata.startLine) && entry.metadata.startLine >= 1
    ? entry.metadata.startLine
    : 1;
  const lastLine = baseStart + lines.length - 1;
  const ranges = [];
  const seen = new Set();
  for (const passage of passages) {
    const start = passage?.startLine;
    const end = passage?.endLine;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < baseStart || end < start || end > lastLine) continue;
    const key = `${start}:${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push([start, end]);
  }
  ranges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  if (ranges.length === 0) return [entry];
  return ranges.map(([start, end]) => ({
    id: `${entry.metadata.filePath}::${start}-${end}`,
    metadata: {
      ...entry.metadata,
      startLine: start,
      endLine: end,
      text: lines.slice(start - baseStart, end - baseStart + 1).join('\n'),
    },
  }));
}

// lexical 검색 응답의 실제 passage 경계로 같은 문서의 여러 구절을 심사합니다.
function wrapCorpusWithPassages(corpus, passages) {
  const grouped = new Map();
  for (const passage of passages ?? []) {
    if (!passage?.path) continue;
    const list = grouped.get(passage.path) ?? [];
    list.push(passage);
    grouped.set(passage.path, list);
  }
  if (grouped.size === 0) return corpus;
  const cache = new Map();
  const loadChunks = async (path) => {
    if (!cache.has(path)) {
      const pending = Promise.resolve(corpus.getEntriesByFilePaths([path])).then((entries) => {
        const pathPassages = grouped.get(path);
        return pathPassages ? entries.flatMap((entry) => splitEntryByPassages(entry, pathPassages)) : entries;
      });
      cache.set(path, pending);
    }
    return cache.get(path);
  };
  return {
    getFileIndexRecords: async () => {
      const records = await corpus.getFileIndexRecords();
      const counts = new Map();
      await Promise.all(records.map(async (record) => {
        const chunks = await loadChunks(record.filePath);
        counts.set(record.filePath, chunks.length);
      }));
      return records.map((record) => ({
        ...record,
        passageCount: Math.max(1, counts.get(record.filePath) ?? record.passageCount ?? 1),
      }));
    },
    getEntriesByFilePaths: (paths) => {
      const unique = [...new Set(paths)];
      return Promise.all(unique.map((path) => loadChunks(path))).then((groups) => groups.flat());
    },
  };
}

async function collectQualitySearchSource(host, question, query, signal, lease, releaseLease) {
  if (!host.lexicalIndexService) return null;
  const initialIndexedPaths = host.lexicalIndexService.getIndexedPaths();
  const initialAllowedPaths = typeof host.getCandidatePaths === 'function'
    ? await host.getCandidatePaths()
    : initialIndexedPaths;
  const base = await collectLexicalSearchSource({
    app: host.app,
    service: host.lexicalIndexService,
    settings: host.settings ?? DEFAULT_QUALITY_SETTINGS,
    getCurrentSettings: host.getCurrentSettings,
    question,
    query,
    signal,
    ...(typeof host.expandQuery === 'function' ? { expandQuery: host.expandQuery } : {}),
  });
  if (!base) return null;
  const passages = host.lexicalIndexService.getLastSearchPassages?.() ?? [];
  const allIndexedPaths = await base.getIndexedPaths();
  const allowedPaths = initialAllowedPaths ?? allIndexedPaths;
  const allowed = new Set(allowedPaths);
  const scopedPaths = allIndexedPaths.filter((path) => allowed.has(path));
  const notIndexed = [...allowed].filter((path) => !allIndexedPaths.includes(path)).length;
  const handles = new Set();
  let released = false;
  const openLiteral = host.openLiteralInventory;
  const wrappedOpen = typeof openLiteral === 'function'
    ? async (needles, literalSignal, paths) => {
        const handle = await openLiteral(needles, literalSignal, paths);
        handles.add(handle);
        return handle;
      }
    : undefined;
  const release = () => {
    if (released) return Promise.resolve();
    released = true;
    return (async () => {
      for (const handle of handles) {
        try { await handle.close?.(); } catch { /* 정리 실패는 finally 경로에서 다시 판정합니다. */ }
      }
      handles.clear();
      releaseLease?.();
    })();
  };
  const inventory = base.inventory
    ? { ...base.inventory, indexedCount: scopedPaths.length, unreviewedCount: 0, notIndexedCount: notIndexed }
    : { indexedCount: scopedPaths.length, unreviewedCount: 0, notIndexedCount: notIndexed };
  return {
    ...base,
    corpus: wrapCorpusWithPassages(base.corpus, passages),
    getIndexedPaths: () => Promise.resolve(scopedPaths),
    inventory,
    openLiteralInventory: wrappedOpen,
    isCurrent: lease && typeof lease.isCurrent === 'function' ? lease.isCurrent : undefined,
    release,
  };
}

export async function collectIndexedSearchSource(host, query, signal, question = query) {
  const source = await collectQualitySearchSource(host, question, query, signal, null, undefined);
  return source;
}

export async function runProductCase(host, testCase, ledger, signal, consume) {
  appLogger.configure({ mirrorToConsole: false, minLevel: 'fatal' });
  const gold = testCase.information ?? [];
  if (new Set(gold.map((info) => info.id)).size !== gold.length) throw new Error('quality-duplicate-gold-id');
  const excluded = new Set(testCase.hardExcludedPaths);
  const hasExcluded = (paths) => paths?.some((path) => excluded.has(path));
  let lease = null;
  let leaseReleased = false;
  const releaseLease = () => {
    if (leaseReleased) return;
    leaseReleased = true;
    lease?.release?.();
  };
  if (typeof host.acquireSnapshot === 'function') {
    lease = host.acquireSnapshot();
    if (!lease) {
      signal?.throwIfAborted();
      throw new Error('quality-source-unavailable');
    }
  }
  let source;
  try {
    source = await collectQualitySearchSource(host, testCase.question, testCase.question, signal, lease, releaseLease);
  } catch (error) {
    releaseLease();
    throw error;
  }
  if (!source) {
    releaseLease();
    signal?.throwIfAborted();
    throw new Error('quality-source-unavailable');
  }
  let indexedPaths, value;
  const assertAllowedPaths = (paths) => {
    signal?.throwIfAborted();
    if (!paths) throw new Error('quality-policy-changed');
    const allowed = new Set(paths);
    for (const path of indexedPaths) if (!allowed.has(path)) throw new Error('quality-policy-changed');
    return allowed;
  };
  const assertNoAnswerScope = (allowed) => {
    // 무답은 새로 허용된 경로까지 검색했다는 뜻이 아니므로 범위 확장도 허용하지 않습니다.
    if (testCase.expectNoAnswer === true && allowed.size !== indexedPaths.size) throw new Error('quality-policy-changed');
  };
  const assertCurrent = () => {
    signal?.throwIfAborted();
    // 내부 catch가 sentinel을 흡수해도 최종 원장을 반드시 검사합니다.
    if (ledger.provider || ledger.embedding || ledger.network) throw new Error('quality-attempt-blocked');
    if (source.isCurrent?.() !== true) throw new Error('quality-outcome-incomplete');
  };
  try {
    signal?.throwIfAborted();
    const paths = await source.getIndexedPaths();
    signal?.throwIfAborted();
    indexedPaths = new Set(paths);
    const result = await reviewIndexedVault({
      ...source, question: testCase.question, indexedPaths: source.reviewPaths ?? paths,
      discoveryPaths: paths, scopes: [], documentScope: 'all', executionMode: 'engine-only', signal,
      getFollowupPaths: host.getCandidatePaths,
      provider: { streamChat: async () => { ledger.provider++; throw new Error('quality-model-blocked'); } },
      onProgress: () => {},
    });
    signal?.throwIfAborted();
    const currentAllowed = assertAllowedPaths(await host.getCandidatePaths?.());
    assertCurrent();
    const { requestedPaths, plannedPaths, unreviewedPaths } = result.coverage;
    // 최종 근거가 없어도 discovery·review 후보나 집계에서의 누출은 실패입니다.
    if (excluded.size && ([paths, source.reviewPaths, requestedPaths, plannedPaths, unreviewedPaths].some(hasExcluded) ||
      [source.discoveryCandidates, source.candidates].some((items) => items?.some(({ path }) => excluded.has(path))) ||
      source.matchInventory?.some((item) => item.documents.some(({ sourcePath }) => excluded.has(sourcePath)))
    )) throw new Error('quality-hard-exclusion-leak');
    assertQualityOutcome(testCase, source, result);
    assertNoAnswerScope(currentAllowed);
    value = { source, result };
    await consume?.(value);
    assertCurrent();
  } finally { await source.release?.(); }
  // 소비와 정리 양쪽이 비동기입니다. 마지막 정책 조회 뒤에도 현재 세대·중단을 확인합니다.
  signal?.throwIfAborted();
  const currentAllowed = assertAllowedPaths(await host.getCandidatePaths?.());
  assertNoAnswerScope(currentAllowed);
  assertCurrent();
  return value;
}
