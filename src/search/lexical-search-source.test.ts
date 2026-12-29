import 'fake-indexeddb/auto';
import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from '../core/lexical-index-service';
import { collectLexicalSearchSource, combineEvidenceQueryVariants } from './lexical-search-source';
import { collectIndexedSearchSource } from './indexed-search-deps';
import type { SuperpowerInsideSettings } from '../settings';

class MemoryHost implements LexicalIndexHost {
  private readonly files = new Map<
    string,
    { candidate: LexicalIndexCandidate; content: string; reason?: string }
  >();

  constructor(readonly dbName: string) {}

  put(path: string, content: string): void {
    this.files.set(path, {
      candidate: {
        path,
        mtime: 1,
        size: content.length,
        title: path.replace(/\.md$/u, ''),
        headings: [],
        tags: [],
        aliases: [],
      },
      content,
    });
  }

  fail(path: string, reason: string): void {
    this.files.set(path, {
      candidate: {
        path,
        mtime: 1,
        size: 1,
        title: path,
        headings: [],
        tags: [],
        aliases: [],
      },
      content: '',
      reason,
    });
  }

  listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve([...this.files.values()].map((file) => file.candidate));
  }

  readText(path: string): Promise<LexicalIndexReadResult> {
    const file = this.files.get(path);
    if (!file) return Promise.reject(new Error('missing-file'));
    if (file.reason) {
      return Promise.reject(Object.assign(new Error(file.reason), { reason: file.reason }));
    }
    return Promise.resolve({
      text: file.content,
      contentHash: `hash:${file.content.length}`,
    });
  }
}

const settings = { rag: {}, chat: {} } as unknown as Pick<
  SuperpowerInsideSettings,
  'rag' | 'chat'
>;

async function createService(): Promise<{ service: LexicalIndexService; host: MemoryHost }> {
  const host = new MemoryHost(`lexical-source-${crypto.randomUUID()}`);
  host.put('a.md', 'Alpha fruit notes.\n');
  host.put('b.md', 'Beta vegetable notes.\n');
  host.put('c.md', 'Gamma mineral notes.\n');
  const service = new LexicalIndexService(host);
  expect(await service.whenReady()).toBe(true);
  return { service, host };
}

describe('collectLexicalSearchSource', () => {
  it('caps match inventory documents per term while preserving whole-index totals', async () => {
    const host = new MemoryHost(`lexical-inventory-cap-${crypto.randomUUID()}`);
    for (let index = 0; index < 12; index += 1) {
      host.put(`doc-${String(index).padStart(2, '0')}.md`, `alpha synthetic entry ${index}\n`);
    }
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'alpha',
        query: 'alpha',
      });
      const entry = source?.matchInventory?.find((item) => item.query === 'alpha');
      expect(entry?.totalDocuments).toBe(12);
      expect(entry?.totalChunks).toBe(12);
      expect(entry?.documents).toHaveLength(8);
    } finally {
      service.dispose();
    }
  });

  it('maps lexical search documents to evidence candidates and inventory', async () => {
    const { service } = await createService();
    try {
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'alpha',
        query: 'alpha',
      });
      expect(source).not.toBeNull();
      expect(source?.candidatesState).toBe('ready');
      expect(source?.exhaustiveReview).toBe(true);
      expect(source?.candidates?.map((candidate) => candidate.path)).toEqual(['a.md']);
      expect(source?.candidates?.[0]?.source).toBe('lexical');
      expect(source?.reviewPaths).toEqual(['a.md']);
      expect(source?.inventory?.indexedCount).toBe(3);
      expect(source?.matchInventory?.some((entry) => entry.totalDocuments === 1)).toBe(true);
      expect(source?.searchPlan?.failedFacetIds).toEqual([]);
      expect((await source?.getIndexedPaths())?.length).toBe(3);
      const records = await source?.corpus.getFileIndexRecords();
      expect(records?.map((record) => record.filePath)).toEqual(['a.md', 'b.md', 'c.md']);
      const followup = await source?.rankFollowup?.(
        ['beta'],
        ['a.md', 'b.md', 'c.md'],
        new AbortController().signal,
      );
      expect(followup).toEqual([['b.md']]);
    } finally {
      service.dispose();
    }
  });

  it('excludes terminal unreadable files from indexed paths, records, and review candidates', async () => {
    const host = new MemoryHost(`lexical-source-${crypto.randomUUID()}`);
    host.put('ok.md', 'Alpha usable evidence.\n');
    host.fail('broken.docx', 'corrupt');
    host.fail('legacy.mkd', 'corrupt-encoding');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus()).toMatchObject({
        indexedDocuments: 1,
        unreadableDocuments: 2,
        failedDocuments: 0,
        totalCandidates: 3,
      });
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'alpha',
        query: 'alpha',
      });
      expect(source).not.toBeNull();
      expect(await source?.getIndexedPaths()).toEqual(['ok.md']);
      expect((await source?.corpus.getFileIndexRecords())?.map((record) => record.filePath)).toEqual(
        ['ok.md'],
      );
      expect(source?.candidates?.map((candidate) => candidate.path)).toEqual(['ok.md']);
      expect(source?.inventory).toMatchObject({
        indexedCount: 1,
        unreviewedCount: 0,
        notIndexedCount: 2,
      });
      expect(
        await source?.corpus.getEntriesByFilePaths(['broken.docx', 'legacy.mkd']),
      ).toEqual([]);
    } finally {
      service.dispose();
    }
  });

  it('adds expanded terms at lower weight and records matched expansion documents', async () => {
    const { service } = await createService();
    try {
      let sawFacetIds: string[] = [];
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'unmatchedword',
        query: 'unmatchedword',
        expandQuery: (facets) => {
          sawFacetIds = facets.map((facet) => facet.id);
          return Promise.resolve({ question: ['beta'] });
        },
      });
      expect(sawFacetIds).toContain('question');
      expect(source?.candidates?.map((candidate) => candidate.path)).toContain('b.md');
      expect(source?.searchPlan?.facets[0]?.identities?.flat()).toContain('beta');
    } finally {
      service.dispose();
    }
  });

  it('delegates collectIndexedSearchSource hosts with a lexical service to the new collector', async () => {
    const { service } = await createService();
    try {
      const source = await collectIndexedSearchSource(
        {
          app: {} as App,
          settings,
          getCurrentSettings: () => settings,
          lexicalIndexService: service,
          expandQuery: () => Promise.resolve({ question: ['beta'] }),
        },
        'alphaterm',
        undefined,
        'alphaterm',
        true,
        12_000,
        () => Promise.resolve(['variant one']),
      );
      expect(source?.candidates?.map((candidate) => candidate.path)).toContain('b.md');
      expect(source?.queryVariants).toEqual(['variant one']);
    } finally {
      service.dispose();
    }
  });

  it('passes query variants through and bounds them', async () => {
    const { service } = await createService();
    try {
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'alpha',
        query: 'alpha',
        queryVariants: ['v1', 'v2', 'v3', 'v4'],
      });
      expect(source?.queryVariants).toEqual(['v1', 'v2', 'v3']);
    } finally {
      service.dispose();
    }
  });

  it('keeps translated expansion documents in the review paths before the top-96 cutoff', async () => {
    const host = new MemoryHost(`lexical-expansion-diversity-${crypto.randomUUID()}`);
    for (let index = 0; index < 97; index += 1) {
      host.put(`notes/base-${index}.md`, 'alphatopic alphatopic alphatopic\n');
    }
    host.put('en/omega.md', 'omegalabel synthetic translated evidence\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'alphatopic',
        query: 'alphatopic',
        expandQuery: () => Promise.resolve({ question: ['omegalabel', 'テスト'] }),
      });
      expect(source?.reviewPaths).toContain('en/omega.md');
      expect(source?.candidates?.some((candidate) => candidate.path === 'en/omega.md')).toBe(true);
      expect(source?.expandedQueryVariants?.some((variant) => variant.includes('omegalabel'))).toBe(
        true,
      );
      expect(source?.expandedQueryVariants?.some((variant) => variant.includes('テスト'))).toBe(
        false,
      );
      expect(source?.matchInventory?.some((entry) => entry.query === 'テスト')).toBe(false);
    } finally {
      service.dispose();
    }
  });

  it('keeps every matched comparison facet and passage range as an evidence candidate', async () => {
    const host = new MemoryHost(`lexical-multifacet-${crypto.randomUUID()}`);
    host.put('both.md', '구리 수정 비교\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: '구리와 수정을 비교하세요.',
        query: '구리와 수정을 비교하세요.',
      });
      expect(source?.searchPlan?.mode).toBe('comparison');
      const indexes = new Set(
        (source?.candidates ?? [])
          .filter((candidate) => candidate.path === 'both.md')
          .map((candidate) => candidate.queryIndex),
      );
      expect(indexes).toEqual(new Set([0, 1, 2]));
      expect(
        (source?.candidates ?? []).filter(
          (candidate) => candidate.path === 'both.md' && candidate.queryIndex === 1,
        ),
      ).toEqual([expect.objectContaining({ startLine: 1, endLine: 2 })]);
      expect(
        (source?.discoveryCandidates ?? []).filter((candidate) => candidate.path === 'both.md'),
      ).toHaveLength(1);
    } finally {
      service.dispose();
    }
  });

  it('bounds combined evidence variants with translated variants first', () => {
    expect(combineEvidenceQueryVariants(['translated'], ['translated', 'long one', 'long two', 'long three'])).toEqual([
      'translated',
      'long one',
      'long two',
    ]);
    expect(combineEvidenceQueryVariants(undefined, ['v1', 'v2'])).toEqual(['v1', 'v2']);
  });

  it('ignores fragments split from one long mixed identifier while keeping short identifiers searchable', async () => {
    const host = new MemoryHost(`lexical-identifier-${crypto.randomUUID()}`);
    host.put('fragments.md', 'zzabsent ef 3409 444 eb edd 06 dab 109 note\n');
    host.put('short.md', 'short identifier abc123 token\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const absent = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'zzabsent7f0ef3409a444d8b9eb5edd06dab109a',
        query: 'zzabsent7f0ef3409a444d8b9eb5edd06dab109a',
      });
      expect(absent?.candidates).toEqual([]);
      expect(absent?.reviewPaths).toEqual([]);
      const short = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'abc123',
        query: 'abc123',
      });
      expect(short?.candidates?.map((candidate) => candidate.path)).toContain('short.md');
    } finally {
      service.dispose();
    }
  });
});
