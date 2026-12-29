import 'fake-indexeddb/auto';
import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import {
  reviewIndexedVault,
  toModelIndexedEvidenceDossier,
  type IndexedEvidenceDossier,
  type IndexedVaultCorpus,
} from '../agent/indexed-vault-review';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from '../core/lexical-index-service';
import { collectLexicalSearchSource } from './lexical-search-source';
import type { SuperpowerInsideSettings } from '../settings';

class ReviewHost implements LexicalIndexHost {
  readonly texts: string[] = [];
  private readonly files = new Map<string, { candidate: LexicalIndexCandidate; content: string }>();
  constructor(readonly dbName: string) {}
  put(path: string, content: string): void {
    this.texts.push(content);
    this.files.set(path, {
      candidate: { path, mtime: 1, size: content.length, title: path, headings: [], tags: [], aliases: [] },
      content,
    });
  }
  listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve([...this.files.values()].map((file) => file.candidate));
  }
  readText(path: string): Promise<LexicalIndexReadResult> {
    const file = this.files.get(path);
    if (!file) return Promise.reject(new Error('missing-file'));
    return Promise.resolve({ text: file.content, contentHash: `hash:${file.content.length}` });
  }
}

const settings = { rag: {}, chat: {} } as unknown as Pick<SuperpowerInsideSettings, 'rag' | 'chat'>;

describe('lexical search source + indexed review integration', () => {
  it('verifies current-source quotes selected from the new lexical index', async () => {
    const host = new ReviewHost(`lexical-review-${crypto.randomUUID()}`);
    host.put('a.md', '# Balance\n\nBalance keeps maintenance predictable.\n');
    host.put('b.md', '# Memory\n\nMemory notes mention balance too.\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'balance maintenance',
        query: 'balance maintenance',
      });
      expect(source).not.toBeNull();
      const allPaths = (await source?.getIndexedPaths()) ?? [];
      const records = (await source?.corpus.getFileIndexRecords()) ?? [];
      const contentByPath = new Map([
        ['a.md', '# Balance\n\nBalance keeps maintenance predictable.\n'],
        ['b.md', '# Memory\n\nMemory notes mention balance too.\n'],
      ]);
      const corpus: IndexedVaultCorpus = {
        getFileIndexRecords: () => Promise.resolve(records),
        getEntriesByFilePaths: (paths) =>
          Promise.resolve(
            paths.flatMap((path) => {
              const text = contentByPath.get(path);
              if (text === undefined) return [];
              return [
                {
                  id: `${path}::0`,
                  metadata: {
                    filePath: path,
                    startLine: 1,
                    endLine: text.split('\n').length,
                    text,
                    contentHash: `hash:${text.length}`,
                    chunkHash: `hash:${text.length}`,
                    sourceMtime: 1,
                    sourceSize: text.length,
                  },
                },
              ];
            }),
          ),
      };
      const sourceReader = (path: string) => {
        const text = contentByPath.get(path);
        if (text === undefined) return Promise.resolve({ revision: null, text: null });
        return Promise.resolve({
          revision: `1:${text.length}`,
          text,
          contentHash: `hash:${text.length}`,
        });
      };
      const result = await reviewIndexedVault({
        question: 'balance maintenance',
        indexedPaths: source?.reviewPaths ?? allPaths,
        scopes: [],
        corpus,
        candidates: source?.candidates,
        discoveryCandidates: source?.discoveryCandidates,
        discoveryPaths: allPaths,
        rankFollowup: source?.rankFollowup,
        getFollowupPaths: () => Promise.resolve(allPaths),
        candidatesState: source?.candidatesState,
        inventory: source?.inventory,
        matchInventory: source?.matchInventory,
        searchPlan: source?.searchPlan,
        queryVariants: source?.queryVariants,
        exhaustiveReview: source?.exhaustiveReview,
        sourceReader,
        revisionReader: (path) =>
          Promise.resolve(
            contentByPath.has(path) ? `1:${contentByPath.get(path)?.length ?? 0}` : null,
          ),
        provider: {
          streamChat: () => Promise.reject(new Error('provider must not be called')),
        },
        executionMode: 'engine-only',
        documentScope: 'all',
        isCurrent: () => true,
      });
      expect(result.evidence.some((item) => item.path === 'a.md')).toBe(true);
      expect(
        result.evidence.some(
          (item) => item.path === 'a.md' && item.quote.includes('maintenance predictable'),
        ),
      ).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('produces a validated answer and verified citations through the new search source', async () => {
    const host = new ReviewHost(`lexical-answer-${crypto.randomUUID()}`);
    host.put('a.md', '# Balance\n\nBalance keeps maintenance predictable.\n');
    host.put('b.md', '# Memory\n\nMemory notes mention balance too.\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'balance maintenance',
        query: 'balance maintenance',
      });
      expect(source).not.toBeNull();
      const allPaths = (await source?.getIndexedPaths()) ?? [];
      const records = (await source?.corpus.getFileIndexRecords()) ?? [];
      const contentByPath = new Map([
        ['a.md', '# Balance\n\nBalance keeps maintenance predictable.\n'],
        ['b.md', '# Memory\n\nMemory notes mention balance too.\n'],
      ]);
      const corpus: IndexedVaultCorpus = {
        getFileIndexRecords: () => Promise.resolve(records),
        getEntriesByFilePaths: (paths) =>
          Promise.resolve(
            paths.flatMap((path) => {
              const text = contentByPath.get(path);
              if (text === undefined) return [];
              return [
                {
                  id: `${path}::0`,
                  metadata: {
                    filePath: path,
                    startLine: 1,
                    endLine: text.split('\n').length,
                    text,
                    contentHash: `hash:${text.length}`,
                    chunkHash: `hash:${text.length}`,
                    sourceMtime: 1,
                    sourceSize: text.length,
                  },
                },
              ];
            }),
          ),
      };
      const sourceReader = (path: string) => {
        const text = contentByPath.get(path);
        if (text === undefined) return Promise.resolve({ revision: null, text: null });
        return Promise.resolve({
          revision: `1:${text.length}`,
          text,
          contentHash: `hash:${text.length}`,
        });
      };
      const streamChat = vi.fn(async (messages: Array<{ role: string; content?: string }>, onChunk: (chunk: { content?: string; done?: boolean }) => void) => {
        await Promise.resolve();
        const parsed = JSON.parse(
          messages.find((message) => message.role === 'user')?.content ?? '{}',
        ) as Partial<IndexedEvidenceDossier>;
        if (!parsed.evidence) {
          onChunk({ content: '{"queries":[],"enumerate":false}', done: true });
          return;
        }
        const dossier = parsed as IndexedEvidenceDossier;
        onChunk({
          content: JSON.stringify({
            paragraphs: [
              {
                text: 'Balance keeps maintenance predictable.',
                sources: [dossier.evidence[0]?.sourceId],
              },
            ],
          }),
          done: true,
        });
      });
      const result = await reviewIndexedVault({
        question: 'balance maintenance',
        indexedPaths: source?.reviewPaths ?? allPaths,
        scopes: [],
        corpus,
        candidates: source?.candidates,
        discoveryCandidates: source?.discoveryCandidates,
        discoveryPaths: allPaths,
        rankFollowup: source?.rankFollowup,
        getFollowupPaths: () => Promise.resolve(allPaths),
        candidatesState: source?.candidatesState,
        inventory: source?.inventory,
        matchInventory: source?.matchInventory,
        searchPlan: source?.searchPlan,
        queryVariants: source?.queryVariants,
        exhaustiveReview: source?.exhaustiveReview,
        sourceReader,
        revisionReader: (path) =>
          Promise.resolve(
            contentByPath.has(path) ? `1:${contentByPath.get(path)?.length ?? 0}` : null,
          ),
        provider: { streamChat },
        documentScope: 'all',
        isCurrent: () => true,
      });
      expect(result.outcome).toBe('answered');
      expect(streamChat.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(result.citations).toEqual([
        expect.objectContaining({ filePath: 'a.md', status: 'verified' }),
      ]);
      expect(result.content).toContain('maintenance predictable');
    } finally {
      service.dispose();
    }
  });

  it('reserves translated variant documents when original-script matches dominate', async () => {
    const host = new ReviewHost(`lexical-variant-${crypto.randomUUID()}`);
    const contentByPath = new Map<string, string>();
    for (let index = 0; index < 12; index += 1) {
      const path = `original-${String(index).padStart(2, '0')}.md`;
      const text = '별빛 기록 보관 지연 분석 별빛 기록 보관 지연 분석';
      host.put(path, text);
      contentByPath.set(path, text);
    }
    for (let index = 1; index <= 3; index += 1) {
      const path = `translated-${index}.md`;
      const text = 'Storage latency batching writes keep synthetic indexing predictable.';
      host.put(path, text);
      contentByPath.set(path, text);
    }
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: '별빛 기록 보관 지연 분석',
        query: '별빛 기록 보관 지연 분석',
        expandQuery: () =>
          Promise.resolve({ question: ['storage latency batching writes'] }),
      });
      expect(source).not.toBeNull();
      if (!source) return;
      const allPaths = await source.getIndexedPaths();
      const records = await source.corpus.getFileIndexRecords();
      const corpus: IndexedVaultCorpus = {
        getFileIndexRecords: () => Promise.resolve(records),
        getEntriesByFilePaths: (paths) =>
          Promise.resolve(
            paths.flatMap((path) => {
              const text = contentByPath.get(path);
              if (text === undefined) return [];
              return [
                {
                  id: `${path}::0`,
                  metadata: {
                    filePath: path,
                    startLine: 1,
                    endLine: text.split('\n').length,
                    text,
                    contentHash: `hash:${text.length}`,
                    chunkHash: `hash:${text.length}`,
                    sourceMtime: 1,
                    sourceSize: text.length,
                  },
                },
              ];
            }),
          ),
      };
      const result = await reviewIndexedVault({
        question: '별빛 기록 보관 지연 분석',
        indexedPaths: source.reviewPaths ?? allPaths,
        scopes: [],
        corpus,
        candidates: source.candidates,
        discoveryCandidates: source.discoveryCandidates,
        discoveryPaths: allPaths,
        getFollowupPaths: () => Promise.resolve(allPaths),
        candidatesState: source.candidatesState,
        inventory: source.inventory,
        matchInventory: source.matchInventory,
        searchPlan: source.searchPlan,
        queryVariants: source.expandedQueryVariants ?? [],
        sourceReader: (path) => {
          const text = contentByPath.get(path);
          if (text === undefined) return Promise.resolve({ revision: null, text: null });
          return Promise.resolve({
            revision: `1:${text.length}`,
            text,
            contentHash: `hash:${text.length}`,
          });
        },
        revisionReader: (path) =>
          Promise.resolve(contentByPath.has(path) ? `1:${contentByPath.get(path)?.length ?? 0}` : null),
        provider: { streamChat: () => Promise.reject(new Error('provider must not be called')) },
        executionMode: 'engine-only',
        documentScope: 'all',
        isCurrent: () => true,
      });
      const paths = new Set(result.evidence.map((item) => item.path));
      expect(paths.has('translated-1.md')).toBe(true);
      expect(paths.has('translated-2.md')).toBe(true);
      expect(paths.has('translated-3.md')).toBe(true);
      expect([...paths].some((path) => path.startsWith('original-'))).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('adds compact source headers to the model dossier for adopted evidence documents', async () => {
    const host = new ReviewHost(`lexical-header-${crypto.randomUUID()}`);
    const contentByPath = new Map<string, string>();
    const adoptedText =
      'Title: Synthetic Lecture\nDate: 2024-01-02\nAuthor: Synthesis\n\nQuartz maintenance depends on cooling cycles.';
    const unusedText = 'Title: Unused Document\nDate: 2024-02-03\n\nUnrelated archive note.';
    host.put('adopted.md', adoptedText);
    host.put('unused.md', unusedText);
    contentByPath.set('adopted.md', adoptedText);
    contentByPath.set('unused.md', unusedText);
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const source = await collectLexicalSearchSource({
        app: {} as App,
        service,
        settings,
        question: 'quartz maintenance cooling cycles',
        query: 'quartz maintenance cooling cycles',
      });
      expect(source).not.toBeNull();
      if (!source) return;
      const allPaths = await source.getIndexedPaths();
      const records = await source.corpus.getFileIndexRecords();
      const corpus: IndexedVaultCorpus = {
        getFileIndexRecords: () => Promise.resolve(records),
        getEntriesByFilePaths: (paths) =>
          Promise.resolve(
            paths.flatMap((path) => {
              const text = contentByPath.get(path);
              if (text === undefined) return [];
              return [
                {
                  id: `${path}::0`,
                  metadata: {
                    filePath: path,
                    startLine: 1,
                    endLine: text.split('\n').length,
                    text,
                    contentHash: `hash:${text.length}`,
                    chunkHash: `hash:${text.length}`,
                    sourceMtime: 1,
                    sourceSize: text.length,
                  },
                },
              ];
            }),
          ),
      };
      const result = await reviewIndexedVault({
        question: 'quartz maintenance cooling cycles',
        indexedPaths: source.reviewPaths ?? allPaths,
        scopes: [],
        corpus,
        candidates: source.candidates,
        discoveryCandidates: source.discoveryCandidates,
        discoveryPaths: allPaths,
        getFollowupPaths: () => Promise.resolve(allPaths),
        candidatesState: source.candidatesState,
        inventory: source.inventory,
        matchInventory: source.matchInventory,
        searchPlan: source.searchPlan,
        queryVariants: source.queryVariants ?? [],
        sourceReader: (path) => {
          const text = contentByPath.get(path);
          if (text === undefined) return Promise.resolve({ revision: null, text: null });
          return Promise.resolve({
            revision: `1:${text.length}`,
            text,
            contentHash: `hash:${text.length}`,
          });
        },
        revisionReader: (path) =>
          Promise.resolve(contentByPath.has(path) ? `1:${contentByPath.get(path)?.length ?? 0}` : null),
        provider: { streamChat: () => Promise.reject(new Error('provider must not be called')) },
        executionMode: 'engine-only',
        documentScope: 'all',
        isCurrent: () => true,
      });
      expect(result.dossier.sourceHeaders?.['adopted.md']).toContain('Synthetic Lecture');
      expect(result.dossier.sourceHeaders?.['unused.md']).toBeUndefined();
      const modelDossier = toModelIndexedEvidenceDossier({
        ...result.dossier,
        sourceHeaders: {
          ...result.dossier.sourceHeaders,
          'not-evidence.md': 'Title: Should be filtered',
        },
      });
      const headers = (modelDossier as { sourceHeaders?: Record<string, string> }).sourceHeaders;
      expect(headers?.['adopted.md']).toContain('Synthetic Lecture');
      expect(headers?.['unused.md']).toBeUndefined();
      expect(headers?.['not-evidence.md']).toBeUndefined();
    } finally {
      service.dispose();
    }
  });
});
