import 'fake-indexeddb/auto';
import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from '../core/lexical-index-service';
import { collectLexicalSearchSource } from './lexical-search-source';
import { collectIndexedSearchSource } from './indexed-search-deps';
import type { SuperpowerInsideSettings } from '../settings';

class MemoryHost implements LexicalIndexHost {
  private readonly files = new Map<string, { candidate: LexicalIndexCandidate; content: string }>();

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

  listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve([...this.files.values()].map((file) => file.candidate));
  }

  readText(path: string): Promise<LexicalIndexReadResult> {
    const file = this.files.get(path);
    if (!file) return Promise.reject(new Error('missing-file'));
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
