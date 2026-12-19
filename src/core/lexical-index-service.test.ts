import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  LexicalIndexService,
  type LexicalIndexCandidate,
  type LexicalIndexHost,
  type LexicalIndexReadResult,
} from './lexical-index-service';
import { tokenizeRust } from './rust-core';

interface FakeFile {
  candidate: LexicalIndexCandidate;
  content?: string;
  failure?: string;
  deleted?: boolean;
}

class FakeHost implements LexicalIndexHost {
  readonly files = new Map<string, FakeFile>();
  readCount = 0;

  constructor(readonly dbName: string) {}

  put(path: string, content: string, mtime = 1): void {
    this.files.set(path, {
      candidate: {
        path,
        mtime,
        size: content.length,
        title: path.replace(/\.md$/u, ''),
        headings: [],
        tags: [],
        aliases: [],
      },
      content,
    });
  }

  remove(path: string): void {
    const file = this.files.get(path);
    if (file) file.deleted = true;
  }

  listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve(
      [...this.files.values()]
        .filter((file) => !file.deleted)
        .map((file) => file.candidate),
    );
  }

  readText(path: string): Promise<LexicalIndexReadResult> {
    this.readCount++;
    const file = this.files.get(path);
    if (!file || file.failure) return Promise.reject(new Error(file?.failure ?? 'missing-file'));
    return Promise.resolve({
      text: file.content ?? '',
      contentHash: `hash:${file.candidate.mtime}:${file.content?.length ?? 0}`,
    });
  }
}

function searchTerm(service: LexicalIndexService, word: string, allowedPaths?: readonly string[]) {
  const term = tokenizeRust(word)?.[0] ?? '';
  return service.search({
    facets: [{ id: 'f0', terms: [{ term }] }],
    ...(allowedPaths ? { allowedPaths } : {}),
    limit: 10,
  });
}

describe('LexicalIndexService', () => {
  it('builds, compacts, and reloads from snapshot without rereading files', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', '# Balance\n\nBalance keeps maintenance predictable.\n');
    host.put('b.md', '# Memory\n\nMemory notes mention balance too.\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus().indexedDocuments).toBe(2);
      expect((await searchTerm(service, 'balance'))?.documents.map((document) => document.path)).toEqual([
        'a.md',
        'b.md',
      ]);
      expect(host.readCount).toBe(2);
    } finally {
      service.dispose();
    }

    const reloadHost = new FakeHost(dbName);
    reloadHost.put('a.md', '# Balance\n\nBalance keeps maintenance predictable.\n');
    reloadHost.put('b.md', '# Memory\n\nMemory notes mention balance too.\n');
    const reloaded = new LexicalIndexService(reloadHost);
    try {
      await reloaded.initialize();
      await reloaded.syncNow();
      expect(reloaded.getStatus().indexedDocuments).toBe(2);
      expect(reloadHost.readCount).toBe(0);
      expect((await searchTerm(reloaded, 'maintenance'))?.documents.map((document) => document.path)).toEqual([
        'a.md',
      ]);
    } finally {
      reloaded.dispose();
    }
  });

  it('replays pending deltas over the snapshot and removes deleted sources', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance alpha.\n');
    host.put('b.md', 'Balance beta.\n');
    const service = new LexicalIndexService(host, { compactThreshold: 100 });
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
      host.put('b.md', 'Freshword beta.\n', 2);
      await service.syncNow();
      host.remove('a.md');
      await service.syncNow();
      expect((await searchTerm(service, 'freshword'))?.documents.map((document) => document.path)).toEqual([
        'b.md',
      ]);
      expect((await searchTerm(service, 'alpha'))?.documents).toEqual([]);
    } finally {
      service.dispose();
    }

    const reloadHost = new FakeHost(dbName);
    reloadHost.put('b.md', 'Freshword beta.\n', 2);
    const reloaded = new LexicalIndexService(reloadHost);
    try {
      await reloaded.initialize();
      await reloaded.syncNow();
      expect((await searchTerm(reloaded, 'freshword'))?.documents.map((document) => document.path)).toEqual([
        'b.md',
      ]);
      expect((await searchTerm(reloaded, 'balance'))?.documents).toEqual([]);
      expect(reloadHost.readCount).toBe(0);
    } finally {
      reloaded.dispose();
    }
  });

  it('records read failures without dropping other files', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('ok.md', 'Stable content.\n');
    host.files.set('bad.md', {
      candidate: {
        path: 'bad.md',
        mtime: 1,
        size: 1,
        title: 'bad',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: 'read-failed',
    });
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const status = service.getStatus();
      expect(status.indexedDocuments).toBe(1);
      expect(status.failedDocuments).toBe(1);
      expect((await searchTerm(service, 'stable'))?.documents.map((document) => document.path)).toEqual([
        'ok.md',
      ]);
    } finally {
      service.dispose();
    }
  });
});
