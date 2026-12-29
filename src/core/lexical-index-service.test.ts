import 'fake-indexeddb/auto';
import Dexie from 'dexie';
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
  failure?: string | (Error & { reason?: string });
  deleted?: boolean;
  excluded?: boolean;
}

class FakeHost implements LexicalIndexHost {
  readonly files = new Map<string, FakeFile>();
  readCount = 0;
  deferredRead: Promise<void> | null = null;
  readGate: Promise<void> | null = null;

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

  listCandidates(paths?: ReadonlySet<string>): Promise<readonly LexicalIndexCandidate[]> {
    return Promise.resolve(
      [...this.files.values()]
        .filter((file) => !file.deleted)
        .filter((file) => !paths || paths.has(file.candidate.path))
        .map((file) => file.candidate),
    );
  }

  async readText(path: string): Promise<LexicalIndexReadResult> {
    this.readCount++;
    if (this.readGate) {
      const gate = this.readGate;
      this.readGate = null;
      await gate;
    }
    const file = this.files.get(path);
    if (!file || file.failure) {
      if (file && file.failure) {
        if (typeof file.failure === 'string') throw new Error(file.failure);
        throw file.failure;
      }
      throw new Error('missing-file');
    }
    if (file.excluded) {
      return { text: '', contentHash: '', status: 'excluded', reason: 'policy-excluded' };
    }
    if (file.candidate.deferred && this.deferredRead) await this.deferredRead;
    return {
      text: file.content ?? '',
      contentHash: `hash:${file.candidate.mtime}:${file.content?.length ?? 0}`,
    };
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

async function openMetaDb(dbName: string): Promise<Dexie> {
  const db = new Dexie(dbName);
  db.version(1).stores({ meta: 'key', files: 'path', deltas: 'path, seq' });
  await db.open();
  return db;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor timed out');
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
      expect(
        (await searchTerm(service, 'balance'))?.documents.map((document) => document.path),
      ).toEqual(['a.md', 'b.md']);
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
      expect(
        (await searchTerm(reloaded, 'maintenance'))?.documents.map((document) => document.path),
      ).toEqual(['a.md']);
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
      expect(
        (await searchTerm(service, 'freshword'))?.documents.map((document) => document.path),
      ).toEqual(['b.md']);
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
      expect(
        (await searchTerm(reloaded, 'freshword'))?.documents.map((document) => document.path),
      ).toEqual(['b.md']);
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
      expect(
        (await searchTerm(service, 'stable'))?.documents.map((document) => document.path),
      ).toEqual(['ok.md']);
    } finally {
      service.dispose();
    }
  });

  it('reports deferred background documents and clears the count after extraction', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('note.md', 'Fast note content.\n');
    host.put('report.pdf', 'Extracted report content.\n');
    const deferred = host.files.get('report.pdf');
    if (!deferred) throw new Error('missing-deferred-fixture');
    deferred.candidate.deferred = true;
    let release!: () => void;
    host.deferredRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const statuses: Array<ReturnType<LexicalIndexService['getStatus']>> = [];
    const service = new LexicalIndexService(host, {
      onStatusChange: (status) => statuses.push(status),
    });
    try {
      expect(await service.whenReady()).toBe(true);
      const pending = service.getStatus();
      expect(pending.state).toBe('ready');
      expect(pending.indexedDocuments).toBe(1);
      expect(pending.totalCandidates).toBe(2);
      expect(pending.deferredDocuments).toBe(1);
      expect(
        statuses.some((status) => status.state === 'ready' && status.deferredDocuments === 1),
      ).toBe(true);

      release();
      await service.syncNow();
      const completed = service.getStatus();
      expect(completed.deferredDocuments).toBe(0);
      expect(completed.indexedDocuments).toBe(2);
      expect(
        (await searchTerm(service, 'report'))?.documents.map((document) => document.path),
      ).toEqual(['report.pdf']);
    } finally {
      service.dispose();
    }
  });

  it('records failure stage and error when the initial build fails', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.listCandidates = () => Promise.reject(new Error('synthetic sync failure'));
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(false);
      const status = service.getStatus();
      expect(status.state).toBe('failed');
      expect(status.lastError).toBe('synthetic sync failure');
      expect(status.lastErrorStage).toBe('indexing');
    } finally {
      service.dispose();
    }
  });

  it('does not reread legacy records that only lack a script profile', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance legacy note.\n');
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
    } finally {
      service.dispose();
    }
    const db = await openMetaDb(dbName);
    const files = db.table('files');
    const records = await files.toArray();
    await files.clear();
    for (const record of records) {
      const legacy = { ...(record as Record<string, unknown>) };
      delete legacy.scripts;
      await files.put(legacy);
    }
    db.close();

    const reloadHost = new FakeHost(dbName);
    reloadHost.put('a.md', 'Balance legacy note.\n');
    const reloaded = new LexicalIndexService(reloadHost);
    try {
      expect(await reloaded.whenReady()).toBe(true);
      await reloaded.syncNow();
      expect(reloadHost.readCount).toBe(0);
      expect(reloaded.getStatus().indexedDocuments).toBe(1);
    } finally {
      reloaded.dispose();
    }
  });

  it('preserves records when a snapshot is rejected and resumes incremental recovery', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance alpha.\n');
    host.put('b.md', 'Balance beta.\n');
    const service = new LexicalIndexService(host, { compactThreshold: 100 });
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
      host.put('a.md', 'Freshword alpha.\n', 2);
      await service.syncNow();
    } finally {
      service.dispose();
    }
    const db = await openMetaDb(dbName);
    await db.table('meta').update('snapshot', { tokenizerVersion: 999 });
    db.close();

    const reloadHost = new FakeHost(dbName);
    reloadHost.put('a.md', 'Freshword alpha.\n', 2);
    reloadHost.put('b.md', 'Balance beta.\n');
    const reloaded = new LexicalIndexService(reloadHost);
    try {
      expect(await reloaded.whenReady()).toBe(true);
      await reloaded.syncNow();
      expect(reloaded.getStatus().restoreDecision).toBe('snapshot-rejected');
      expect(reloaded.getStatus().indexedDocuments).toBe(2);
      expect(reloadHost.readCount).toBe(1);
    } finally {
      reloaded.dispose();
    }
  });

  it('does not treat policy-excluded documents as failures or pending work', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('ok.md', 'Stable content.\n');
    host.put('secret.md', 'Should not be indexed.\n');
    const secret = host.files.get('secret.md');
    if (!secret) throw new Error('missing-secret-fixture');
    secret.excluded = true;
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      const status = service.getStatus();
      expect(status.indexedDocuments).toBe(1);
      expect(status.failedDocuments).toBe(0);
      expect(status.totalCandidates).toBe(1);
      expect(service.getRecord('secret.md')?.status).toBe('excluded');
      expect(service.getIndexedPaths()).toEqual(['ok.md']);
      expect((await searchTerm(service, 'stable'))?.documents.map((item) => item.path)).toEqual([
        'ok.md',
      ]);
    } finally {
      service.dispose();
    }
  });

  it('uses path-scoped sync for modifications, additions, and removals', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance alpha.\n');
    host.put('b.md', 'Balance beta.\n');
    const service = new LexicalIndexService(host, { compactThreshold: 100 });
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
      host.readCount = 0;

      host.put('a.md', 'Freshword alpha.\n', 2);
      service.queuePathChange('a.md');
      await waitFor(async () => {
        const result = await searchTerm(service, 'freshword');
        return result?.documents.some((item) => item.path === 'a.md') === true;
      });
      expect(host.readCount).toBe(1);

      host.put('c.md', 'Gamma content.\n', 1);
      service.queuePathChange('c.md');
      await waitFor(async () => {
        const result = await searchTerm(service, 'gamma');
        return result?.documents.some((item) => item.path === 'c.md') === true;
      });
      expect(host.readCount).toBe(2);
      expect(service.getStatus().totalCandidates).toBe(3);

      host.remove('b.md');
      service.queuePathChange('b.md');
      await waitFor(() => service.getRecord('b.md') === undefined);
      expect(service.getStatus().totalCandidates).toBe(2);
      expect(host.readCount).toBe(2);
    } finally {
      service.dispose();
    }
  });

  it('keeps serving ready when compaction fails and does not flip back to building', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance note.\n');
    const statuses: Array<ReturnType<LexicalIndexService['getStatus']>> = [];
    const service = new LexicalIndexService(host, {
      onStatusChange: (status) => statuses.push(status),
    });
    try {
      const init = service.initialize();
      const engine = (
        service as unknown as {
          engine: { exportSnapshot: () => Promise<Uint8Array | null> };
        }
      ).engine;
      engine.exportSnapshot = () => Promise.resolve(null);
      await init;
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus().state).toBe('ready');
      statuses.length = 0;
      await service.syncNow();
      expect(statuses.some((status) => status.state === 'building')).toBe(false);
      expect(service.getStatus().state).toBe('ready');
    } finally {
      service.dispose();
    }
  });

  it('ignores metadata differences while the metadata cache is unavailable', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance note.\n');
    const service = new LexicalIndexService(host, { compactThreshold: 100 });
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
      host.readCount = 0;
      const file = host.files.get('a.md');
      if (!file) throw new Error('missing-a-fixture');
      file.candidate = { ...file.candidate, title: 'UnknownTitle', metadataKnown: false };
      await service.syncNow();
      expect(host.readCount).toBe(0);
      expect(service.getRecord('a.md')?.title).toBe('a');
    } finally {
      service.dispose();
    }
  });

  it('pauses at a file boundary during the initial build and resumes to completion', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Alpha content.\n');
    host.put('b.md', 'Beta content.\n');
    host.put('c.md', 'Gamma content.\n');
    let release!: () => void;
    host.readGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const statuses: Array<ReturnType<LexicalIndexService['getStatus']>> = [];
    const service = new LexicalIndexService(host, {
      onStatusChange: (status) => statuses.push(status),
    });
    try {
      expect(service.pause()).toBe(false);
      expect(service.resume()).toBe(false);
      void service.initialize();
      await waitFor(() => host.readCount === 1);
      expect(service.pause()).toBe(true);
      expect(service.pause()).toBe(false);
      expect(service.getStatus()).toMatchObject({ paused: true, active: true });
      expect(statuses.some((status) => status.paused)).toBe(true);

      release();
      await waitFor(() => service.getStatus().indexedDocuments === 1);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(host.readCount).toBe(1);
      expect(service.getStatus().state).not.toBe('ready');
      expect(service.getStatus().paused).toBe(true);

      expect(service.resume()).toBe(true);
      expect(service.resume()).toBe(false);
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus()).toMatchObject({
        indexedDocuments: 3,
        paused: false,
        active: false,
      });
    } finally {
      service.dispose();
    }
  });

  it('pauses an incremental update while keeping the existing ready index searchable', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('a.md', 'Balance alpha.\n');
    host.put('b.md', 'Balance beta.\n');
    let release!: () => void;
    const service = new LexicalIndexService(host, { compactThreshold: 100 });
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
      host.readCount = 0;
      host.put('a.md', 'Freshword alpha updated.\n', 2);
      host.put('b.md', 'Secondword beta updated.\n', 2);
      host.readGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sync = service.syncNow();
      await waitFor(() => host.readCount === 1);
      expect(service.pause()).toBe(true);
      expect(service.getStatus()).toMatchObject({ state: 'ready', paused: true, active: true });
      release();
      await waitFor(() => service.getRecord('a.md')?.mtime === 2);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(host.readCount).toBe(1);
      expect(
        (await searchTerm(service, 'balance'))?.documents.map((document) => document.path),
      ).toEqual(['b.md']);

      expect(service.resume()).toBe(true);
      await sync;
      expect(host.readCount).toBe(2);
      expect(service.getStatus()).toMatchObject({ paused: false, active: false, state: 'ready' });
      expect(
        (await searchTerm(service, 'secondword'))?.documents.map((document) => document.path),
      ).toEqual(['b.md']);
    } finally {
      service.dispose();
    }
  });

  it('pauses deferred background extraction without dropping queued documents', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('note.md', 'Fast note content.\n');
    host.put('first.pdf', 'Extracted first report.\n');
    host.put('second.pdf', 'Extracted second report.\n');
    for (const path of ['first.pdf', 'second.pdf']) {
      const file = host.files.get(path);
      if (file) file.candidate = { ...file.candidate, deferred: true };
    }
    let release!: () => void;
    host.deferredRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus().deferredDocuments).toBe(2);
      expect(service.pause()).toBe(true);
      release();
      await waitFor(
        () =>
          service.getStatus().deferredDocuments === 1 &&
          service.getStatus().indexedDocuments === 2,
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(service.getStatus()).toMatchObject({ paused: true, deferredDocuments: 1 });
      expect(service.getRecord('second.pdf')).toBeUndefined();

      expect(service.resume()).toBe(true);
      await waitFor(
        () =>
          service.getStatus().deferredDocuments === 0 &&
          service.getStatus().indexedDocuments === 3,
      );
      await waitFor(() => service.getStatus().active === false);
      expect(service.getStatus()).toMatchObject({ paused: false, active: false, state: 'ready' });
    } finally {
      service.dispose();
    }
  });

  it('classifies deterministic read failures as terminal unreadable files and retries only transient failures', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('ok.md', 'Stable content.\n');
    host.files.set('broken.docx', {
      candidate: {
        path: 'broken.docx',
        mtime: 1,
        size: 10,
        title: 'broken',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: Object.assign(new Error('Source text extraction failed (corrupt).'), {
        reason: 'corrupt',
      }),
    });
    host.files.set('legacy.mkd', {
      candidate: {
        path: 'legacy.mkd',
        mtime: 1,
        size: 10,
        title: 'legacy',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: 'Source byte decoding failed / Source text extraction failed (corrupt-encoding).',
    });
    host.files.set('broken.pdf', {
      candidate: {
        path: 'broken.pdf',
        mtime: 1,
        size: 10,
        title: 'broken',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: Object.assign(new Error('Source text extraction failed (ocr-required).'), {
        reason: 'ocr-required',
      }),
    });
    host.files.set('transient.md', {
      candidate: {
        path: 'transient.md',
        mtime: 1,
        size: 10,
        title: 'transient',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: 'read-failed',
    });
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      expect(service.getStatus()).toMatchObject({
        indexedDocuments: 1,
        failedDocuments: 1,
        unreadableDocuments: 3,
        totalCandidates: 5,
        state: 'ready',
      });
      expect(service.getIndexedPaths()).toEqual(['ok.md']);
      expect(service.getUnreadableDocuments()).toEqual([
        { path: 'broken.docx', reason: 'corrupt' },
        { path: 'broken.pdf', reason: 'ocr-required' },
        { path: 'legacy.mkd', reason: 'corrupt-encoding' },
      ]);
      expect(service.getRecord('broken.docx')).toMatchObject({
        status: 'unreadable',
        reason: 'corrupt',
      });
      expect(service.getRecord('legacy.mkd')).toMatchObject({
        status: 'unreadable',
        reason: 'corrupt-encoding',
      });
      expect(service.getRecord('transient.md')).toMatchObject({
        status: 'failed',
        reason: 'read-failed',
      });

      host.readCount = 0;
      await service.syncNow();
      expect(host.readCount).toBe(1);
      expect(service.getStatus()).toMatchObject({ failedDocuments: 1, unreadableDocuments: 3 });

      host.put('broken.docx', 'Recovered content.\n', 2);
      host.put('transient.md', 'Transient content recovered.\n', 2);
      host.readCount = 0;
      await service.syncNow();
      expect(host.readCount).toBe(2);
      expect(service.getStatus()).toMatchObject({
        indexedDocuments: 3,
        failedDocuments: 0,
        unreadableDocuments: 2,
      });
      expect(service.getUnreadableDocuments()).toEqual([
        { path: 'broken.pdf', reason: 'ocr-required' },
        { path: 'legacy.mkd', reason: 'corrupt-encoding' },
      ]);
    } finally {
      service.dispose();
    }
  });

  it('keeps terminal unreadable records across snapshot reload without rereading them', async () => {
    const dbName = `lexical-service-${crypto.randomUUID()}`;
    const host = new FakeHost(dbName);
    host.put('ok.md', 'Stable content.\n');
    host.files.set('bad.mkd', {
      candidate: {
        path: 'bad.mkd',
        mtime: 1,
        size: 10,
        title: 'bad',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: 'invalid-text',
    });
    const service = new LexicalIndexService(host);
    try {
      expect(await service.whenReady()).toBe(true);
      await service.compactNow();
    } finally {
      service.dispose();
    }

    const reloadHost = new FakeHost(dbName);
    reloadHost.put('ok.md', 'Stable content.\n');
    reloadHost.files.set('bad.mkd', {
      candidate: {
        path: 'bad.mkd',
        mtime: 1,
        size: 10,
        title: 'bad',
        headings: [],
        tags: [],
        aliases: [],
      },
      failure: 'invalid-text',
    });
    const reloaded = new LexicalIndexService(reloadHost);
    try {
      await reloaded.initialize();
      await reloaded.syncNow();
      expect(reloadHost.readCount).toBe(0);
      expect(reloaded.getStatus()).toMatchObject({
        indexedDocuments: 1,
        unreadableDocuments: 1,
        totalCandidates: 2,
        state: 'ready',
      });
      expect(reloaded.getUnreadableDocuments()).toEqual([
        { path: 'bad.mkd', reason: 'invalid-text' },
      ]);
    } finally {
      reloaded.dispose();
    }
  });
});
