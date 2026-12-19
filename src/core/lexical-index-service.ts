import Dexie from 'dexie';
import {
  GeneratedArtifactDatabase,
  type GeneratedArtifactBinding,
} from '../storage/generated-artifacts';
import {
  scriptProfileRust,
  tokenizerVersionRust,
  type RustLexicalFileMetadata,
  type RustLexicalSearchRequest,
  type RustLexicalSearchResponse,
  type RustScriptProfile,
} from './rust-core';
import {
  canUseLexicalWorker,
  createLexicalIndexEngine,
  type LexicalIndexEngine,
} from './lexical-index-engine';
import type { SearchIndexingFailureStage } from './indexing-progress';

const INDEX_SCHEMA_VERSION = 1;
const DEFAULT_MAX_PASSAGE_CHARS = 2048;
const DEFAULT_COMPACT_THRESHOLD = 512;
const RECORD_WRITE_BATCH = 64;
const YIELD_EVERY_FILES = 16;
const PARALLEL_SYNC_THRESHOLD = 24;
const PREPARE_IN_FLIGHT_PER_WORKER = 4;

export interface LexicalIndexCandidate {
  path: string;
  mtime: number;
  size: number;
  title: string;
  headings: readonly string[];
  tags: readonly string[];
  aliases: readonly string[];
  deferred?: boolean;
}

export interface LexicalIndexReadResult {
  text: string;
  contentHash: string;
  status?: 'partial';
  reason?: string;
}

export interface LexicalIndexHost {
  dbName: string;
  listCandidates(): Promise<readonly LexicalIndexCandidate[]>;
  readText(path: string): Promise<LexicalIndexReadResult>;
}

export interface LexicalFileRecord {
  path: string;
  mtime: number;
  size: number;
  contentHash: string | null;
  status: 'ok' | 'empty' | 'partial' | 'failed';
  reason?: string;
  title: string;
  headings: string[];
  tags: string[];
  aliases: string[];
  updatedAt: number;
  scripts?: RustScriptProfile;
}

export type LexicalIndexState = 'idle' | 'loading' | 'building' | 'ready' | 'failed';

export interface LexicalIndexStatus {
  state: LexicalIndexState;
  indexedDocuments: number;
  indexedPassages: number;
  failedDocuments: number;
  totalCandidates: number;
  lastError: string | null;
  lastErrorStage: SearchIndexingFailureStage | null;
  lastInitializeMs: number | null;
  lastSyncMs: number | null;
  restoreDecision: 'none' | 'snapshot' | 'snapshot-rejected' | 'deltas';
  snapshotBytes: number | null;
  deferredDocuments: number;
}

export interface LexicalIndexServiceOptions {
  maxPassageChars?: number;
  compactThreshold?: number;
  onStatusChange?: (status: LexicalIndexStatus) => void;
  ownership?: GeneratedArtifactBinding;
}

interface SnapshotRow {
  key: 'snapshot';
  schema: number;
  tokenizerVersion: number;
  bytes: Uint8Array;
  updatedAt: number;
}

interface DeltaRow {
  path: string;
  seq: number;
  updatedAt: number;
  removed: boolean;
  bytes?: Uint8Array;
}

interface RecordResult {
  record: LexicalFileRecord;
  delta: DeltaRow | null;
  removeExisting: boolean;
}

interface PreparedFile {
  candidate: LexicalIndexCandidate;
  read: LexicalIndexReadResult | null;
  bytes: Uint8Array | null;
  error: string | null;
}

class LexicalMetaDatabase extends GeneratedArtifactDatabase {
  meta!: Dexie.Table<SnapshotRow, string>;
  files!: Dexie.Table<LexicalFileRecord, string>;
  deltas!: Dexie.Table<DeltaRow, string>;

  constructor(name: string, ownership?: GeneratedArtifactBinding) {
    super(name, ownership);
    this.version(1).stores({
      meta: 'key',
      files: 'path',
      deltas: 'path, seq',
    });
  }
}

/**
 * 단일 IndexedDB에 전역 snapshot과 변경 delta를 보관하는 passage lexical 색인 서비스입니다.
 * 기동 시 파일을 다시 읽지 않고 snapshot+delta로 준비하며, 변경 파일만 증분 반영합니다.
 */
export class LexicalIndexService {
  private readonly maxPassageChars: number;
  private readonly compactThreshold: number;
  private readonly onStatusChange?: (status: LexicalIndexStatus) => void;
  private readonly ownership?: GeneratedArtifactBinding;
  private db: LexicalMetaDatabase | null = null;
  private engine: LexicalIndexEngine | null = null;
  private readonly records = new Map<string, LexicalFileRecord>();
  private state: LexicalIndexState = 'idle';
  private lastError: string | null = null;
  private lastErrorStage: SearchIndexingFailureStage | null = null;
  private lastInitializeMs: number | null = null;
  private lastSyncMs: number | null = null;
  private restoreDecision: LexicalIndexStatus['restoreDecision'] = 'none';
  private snapshotBytes: number | null = null;
  private sequence = 0;
  private deltaCount = 0;
  private initializePromise: Promise<void> | null = null;
  private syncPromise: Promise<void> | null = null;
  private syncRequested = false;
  private pendingPaths = new Set<string>();
  private pendingTimer: number | null = null;
  private totalCandidates = 0;
  private compactedSinceBuild = true;
  private disposed = false;
  private deferredQueue: LexicalIndexCandidate[] = [];
  private deferredPending = new Set<string>();
  private deferredPromise: Promise<void> | null = null;
  private deferredPrepareEngine: LexicalIndexEngine | null = null;
  private readonly tokenizerVersion: number;

  constructor(
    private readonly host: LexicalIndexHost,
    options: LexicalIndexServiceOptions = {},
  ) {
    this.maxPassageChars = options.maxPassageChars ?? DEFAULT_MAX_PASSAGE_CHARS;
    this.compactThreshold = options.compactThreshold ?? DEFAULT_COMPACT_THRESHOLD;
    this.onStatusChange = options.onStatusChange;
    this.ownership = options.ownership;
    this.tokenizerVersion = tokenizerVersionRust() ?? 0;
  }

  getStatus(): LexicalIndexStatus {
    const records = [...this.records.values()];
    const stats = this.engine?.stats();
    return {
      state: this.state,
      indexedDocuments: stats?.documents ?? 0,
      indexedPassages: stats?.passages ?? 0,
      failedDocuments: records.filter((record) => record.status === 'failed').length,
      totalCandidates: this.totalCandidates,
      lastError: this.lastError,
      lastErrorStage: this.lastErrorStage,
      lastInitializeMs: this.lastInitializeMs,
      lastSyncMs: this.lastSyncMs,
      restoreDecision: this.restoreDecision,
      snapshotBytes: this.snapshotBytes,
      deferredDocuments: this.deferredPending.size,
    };
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  /** 저장된 snapshot+delta를 불러옵니다. snapshot이 있으면 즉시 검색 가능하고 배경 동기화를 시작합니다. */
  initialize(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.initializePromise ??= this.initializeInternal();
    return this.initializePromise;
  }

  /** 초기 구축이 필요하면 완료될 때까지 기다립니다. */
  async whenReady(): Promise<boolean> {
    await this.initialize();
    while (!this.disposed && this.state !== 'ready' && this.state !== 'failed') {
      if (!this.syncPromise) {
        this.startSync();
      }
      await this.syncPromise?.catch(() => undefined);
    }
    return this.state === 'ready';
  }

  /** 후보 목록을 비교해 변경·추가·삭제 파일만 증분 반영합니다. */
  syncNow(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.initializePromise ??= this.initializeInternal();
    return this.initializePromise.then(() => this.requestSync());
  }

  /** 현재 메모리 색인을 전역 snapshot으로 압축하고 delta를 비웁니다. */
  async compactNow(): Promise<void> {
    await this.initialize();
    if (this.syncPromise) await this.syncPromise;
    if (this.disposed || this.state !== 'ready') return;
    await this.compact();
  }

  /** 전체 색인을 비우고 다시 구축합니다. */
  async rebuild(): Promise<void> {
    await this.initialize();
    if (this.disposed) return;
    await this.writeDatabase('rw', async () => {
      await this.db?.table('meta').clear();
      await this.db?.table('files').clear();
      await this.db?.table('deltas').clear();
    });
    this.records.clear();
    this.sequence = 0;
    this.deltaCount = 0;
    this.compactedSinceBuild = false;
    const engine = this.engine;
    if (!engine) {
      this.fail('lexical-index-unavailable', 'preparing');
      return;
    }
    await engine.reset(this.tokenizerVersion);
    this.state = 'building';
    this.emitStatus();
    await this.requestSync();
  }

  /** Obsidian vault 이벤트를 debounce해 증분 동기화합니다. */
  queuePathChange(path?: string): void {
    if (this.disposed || !path) return;
    this.pendingPaths.add(path);
    if (this.pendingTimer !== null) return;
    const timerHost = globalThis.window ?? globalThis;
    this.pendingTimer = timerHost.setTimeout(() => {
      this.pendingTimer = null;
      this.pendingPaths.clear();
      void this.requestSync().catch(() => undefined);
    }, 50);
  }

  /** 현재 메모리 lexical index에서 단일 순회 검색을 수행합니다. */
  search(request: RustLexicalSearchRequest): Promise<RustLexicalSearchResponse | null> {
    if (!this.engine) return Promise.resolve(null);
    return this.engine.search(request);
  }

  getIndexedPaths(): string[] {
    return [...this.records.values()]
      .filter((record) => record.status !== 'failed')
      .map((record) => record.path)
      .sort();
  }

  getRecord(path: string): LexicalFileRecord | undefined {
    return this.records.get(path);
  }

  getRecords(): readonly LexicalFileRecord[] {
    return [...this.records.values()];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pendingTimer !== null) {
      const timerHost = globalThis.window ?? globalThis;
      timerHost.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.engine?.dispose();
    this.engine = null;
    this.deferredPrepareEngine?.dispose();
    this.deferredPrepareEngine = null;
    this.db?.close();
    this.db = null;
  }

  private async initializeInternal(): Promise<void> {
    if (this.disposed) return;
    const startedAt = performance.now();
    this.state = 'loading';
    this.lastError = null;
    this.lastErrorStage = null;
    this.emitStatus();
    try {
      if (!Number.isSafeInteger(this.tokenizerVersion) || this.tokenizerVersion <= 0) {
        this.fail('tokenizer-version-unavailable', 'preparing');
        return;
      }
      const engine = createLexicalIndexEngine(this.tokenizerVersion);
      this.engine = engine;
      const db = new LexicalMetaDatabase(this.host.dbName, this.ownership);
      this.db = db;
      const snapshot = await db.table<SnapshotRow, string>('meta').get('snapshot');
      let storedRecords = await db.table<LexicalFileRecord, string>('files').toArray();
      let deltas = await db.table<DeltaRow, string>('deltas').orderBy('seq').toArray();
      let restoredSnapshot = false;
      this.snapshotBytes = snapshot?.bytes instanceof Uint8Array ? snapshot.bytes.length : null;
      if (snapshot) {
        const validHeader =
          snapshot.schema === INDEX_SCHEMA_VERSION &&
          snapshot.tokenizerVersion === this.tokenizerVersion &&
          snapshot.bytes instanceof Uint8Array;
        restoredSnapshot = validHeader && (await engine.importSnapshot(snapshot.bytes));
        this.restoreDecision = restoredSnapshot ? 'snapshot' : 'snapshot-rejected';
        if (!restoredSnapshot) {
          // 손상·구버전 snapshot은 신뢰하지 않고 전체 재구축 대상으로 되돌립니다.
          await engine.reset(this.tokenizerVersion);
          storedRecords = [];
          deltas = [];
          await this.writeDatabase('rw', async () => {
            await this.db?.table('meta').clear();
            await this.db?.table('files').clear();
            await this.db?.table('deltas').clear();
          });
        }
      }
      for (const record of storedRecords) this.records.set(record.path, record);
      this.sequence = deltas.reduce((max, row) => Math.max(max, row.seq), 0);
      this.deltaCount = deltas.length;
      for (const delta of deltas) await this.applyDelta(engine, delta);
      if (!snapshot) this.restoreDecision = deltas.length > 0 ? 'deltas' : 'none';
      this.compactedSinceBuild = restoredSnapshot;
      this.state = restoredSnapshot ? 'ready' : 'building';
      this.lastInitializeMs = Math.round(performance.now() - startedAt);
      this.emitStatus();
      // 기동 직후 변경분만 확인하고, 유효한 snapshot이 없으면 전체를 구축합니다.
      void this.requestSync().catch((error: unknown) => {
        this.reportError(error);
      });
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error), 'preparing');
    }
  }

  private async applyDelta(engine: LexicalIndexEngine, delta: DeltaRow): Promise<void> {
    if (delta.removed) {
      await engine.remove(delta.path);
    } else if (delta.bytes instanceof Uint8Array) {
      await engine.addPrepared(delta.bytes);
    }
  }

  private requestSync(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.syncPromise) {
      this.syncRequested = true;
      return this.syncPromise;
    }
    const run = this.runSync().finally(() => {
      this.syncPromise = null;
      if (this.syncRequested && !this.disposed) {
        this.syncRequested = false;
        void this.requestSync().catch(() => undefined);
      }
    });
    this.syncPromise = run;
    return run;
  }

  private startSync(): void {
    if (this.syncPromise) return;
    void this.requestSync().catch(() => undefined);
  }

  private async runSync(): Promise<void> {
    if (this.disposed || !this.engine || !this.db) return;
    const startedAt = performance.now();
    if (this.deferredPromise) await this.deferredPromise.catch(() => undefined);
    if (this.disposed || !this.engine || !this.db) return;
    const wasBuilding = this.state === 'building' || !this.compactedSinceBuild;
    if (wasBuilding) {
      this.state = 'building';
      this.emitStatus();
    }
    try {
      const candidates = await this.host.listCandidates();
      if (this.disposed) return;
      this.totalCandidates = candidates.length;
      const candidatePaths = new Set(candidates.map((candidate) => candidate.path));
      const pendingWrites: { record: LexicalFileRecord; delta: DeltaRow | null }[] = [];
      let processed = 0;
      const flushWrites = async (): Promise<void> => {
        if (pendingWrites.length === 0 || !this.db) return;
        const batch = pendingWrites.splice(0, pendingWrites.length);
        const db = this.db;
        const deltas = batch.flatMap((entry) => (entry.delta ? [entry.delta] : []));
        await this.writeDatabase('rw', async () => {
          await db.table('files').bulkPut(batch.map((entry) => entry.record));
          if (deltas.length > 0) await db.table('deltas').bulkPut(deltas);
        });
      };
      const engine = this.engine;
      if (!engine) return;
      const outdated: LexicalIndexCandidate[] = [];
      const deferred: LexicalIndexCandidate[] = [];
      for (const candidate of candidates) {
        const existing = this.records.get(candidate.path);
        if (
          existing &&
          existing.mtime === candidate.mtime &&
          existing.size === candidate.size &&
          (existing.status === 'failed' || sameMetadata(existing, candidate))
        ) {
          continue;
        }
        if (candidate.deferred) deferred.push(candidate);
        else outdated.push(candidate);
      }
      const commitResult = async (
        candidate: LexicalIndexCandidate,
        result: RecordResult,
      ): Promise<void> => {
        if (result.removeExisting) await engine.remove(candidate.path);
        this.records.set(candidate.path, result.record);
        if (result.delta) {
          this.sequence++;
          this.deltaCount++;
          pendingWrites.push({
            record: result.record,
            delta: { ...result.delta, seq: this.sequence },
          });
        } else {
          pendingWrites.push({ record: result.record, delta: null });
        }
        processed++;
        if (pendingWrites.length >= RECORD_WRITE_BATCH) await flushWrites();
      };
      if (outdated.length >= PARALLEL_SYNC_THRESHOLD && canUseLexicalWorker()) {
        const poolSize = Math.max(
          2,
          Math.min(4, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) - 2)),
        );
        const preparePool: LexicalIndexEngine[] = [];
        const workerLoad = new Array<number>(poolSize).fill(0);
        const maxInFlight = poolSize * PREPARE_IN_FLIGHT_PER_WORKER;
        let inFlight = 0;
        const waiters: (() => void)[] = [];
        const acquireSlot = async (): Promise<void> => {
          if (inFlight < maxInFlight) {
            inFlight++;
            return;
          }
          await new Promise<void>((resolve) => waiters.push(resolve));
        };
        const releaseSlot = (): void => {
          const next = waiters.shift();
          if (next) next();
          else inFlight--;
        };
        const pickWorker = (): number => {
          let best = 0;
          for (let index = 1; index < workerLoad.length; index++) {
            if ((workerLoad[index] ?? 0) < (workerLoad[best] ?? 0)) best = index;
          }
          workerLoad[best] = (workerLoad[best] ?? 0) + 1;
          return best;
        };
        let syncError: Error | null = null;
        let mergeTail: Promise<void> = Promise.resolve();
        const enqueueMerge = (item: PreparedFile): Promise<void> => {
          const task = mergeTail
            .then(async () => {
              if (syncError !== null || this.disposed) return;
              const previous = this.records.get(item.candidate.path);
              if (item.bytes) {
                const merged = await engine.addPrepared(item.bytes);
                if (!merged) {
                  await commitResult(
                    item.candidate,
                    this.recordResult(item.candidate, item.read, 'index-merge-failed', null, previous),
                  );
                  return;
                }
              }
              await commitResult(
                item.candidate,
                this.recordResult(item.candidate, item.read, item.error, item.bytes, previous),
              );
              if (processed % 512 === 0) this.emitStatus();
            })
            .catch((caught: unknown) => {
              syncError ??= caught instanceof Error ? caught : new Error(String(caught));
            });
          mergeTail = task;
          return task;
        };
        const works: Promise<void>[] = [];
        try {
          for (let index = 0; index < poolSize; index++) {
            preparePool.push(createLexicalIndexEngine(this.tokenizerVersion));
          }
          for (const candidate of outdated) {
            if (this.disposed) break;
            await acquireSlot();
            const workerIndex = pickWorker();
            const prepareEngine = preparePool[workerIndex];
            const work = (async (): Promise<void> => {
              let read: LexicalIndexReadResult | null = null;
              let error: string | null = null;
              try {
                read = await this.host.readText(candidate.path);
              } catch (caught) {
                error = errorMessage(caught, 'read-failed');
              }
              let bytes: Uint8Array | null = null;
              if (read && !this.disposed && prepareEngine) {
                try {
                  bytes = await prepareEngine.prepareFile(
                    candidate.path,
                    read.text,
                    candidateMetadata(candidate),
                    this.maxPassageChars,
                  );
                  if (!bytes) error = error ?? 'index-failed';
                } catch (caught) {
                  error = errorMessage(caught, 'index-failed');
                }
              } else if (read && !prepareEngine) {
                error = 'prepare-worker-unavailable';
              }
              workerLoad[workerIndex] = Math.max(0, (workerLoad[workerIndex] ?? 1) - 1);
              releaseSlot();
              await enqueueMerge({ candidate, read, bytes, error });
            })();
            works.push(work);
          }
          await Promise.all(works);
          await mergeTail;
          if (syncError !== null) {
            const failure: Error = syncError;
            throw failure;
          }
        } finally {
          for (const prepareEngine of preparePool) prepareEngine.dispose();
        }
      } else {
        for (const candidate of outdated) {
          if (this.disposed) return;
          const previous = this.records.get(candidate.path);
          const result = await this.indexOne(candidate, previous);
          await commitResult(candidate, result);
          if (processed % YIELD_EVERY_FILES === 0) await yieldToHost();
        }
      }
      // 삭제·이름변경으로 후보에서 사라진 파일을 정리합니다.
      for (const path of [...this.records.keys()]) {
        if (candidatePaths.has(path)) continue;
        await engine.remove(path);
        this.records.delete(path);
        this.sequence++;
        this.deltaCount++;
        const delta: DeltaRow = {
          path,
          seq: this.sequence,
          updatedAt: Date.now(),
          removed: true,
        };
        await this.writeDatabase('rw', async () => {
          await this.db?.table('files').delete(path);
          await this.db?.table('deltas').put(delta);
        });
      }
      await flushWrites();
      this.totalCandidates = candidates.length;
      this.lastError = null;
      this.lastErrorStage = null;
      if (this.deltaCount >= this.compactThreshold || wasBuilding) {
        await this.compact();
      }
      this.lastSyncMs = Math.round(performance.now() - startedAt);
      this.state = 'ready';
      this.emitStatus();
      if (deferred.length > 0) this.startDeferred(deferred);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      if (!this.compactedSinceBuild) {
        this.lastErrorStage = 'indexing';
        this.state = 'failed';
      }
      this.emitStatus();
    }
  }

  private startDeferred(candidates: readonly LexicalIndexCandidate[]): void {
    if (this.disposed) return;
    for (const candidate of candidates) {
      if (this.deferredPending.has(candidate.path)) continue;
      this.deferredPending.add(candidate.path);
      this.deferredQueue.push(candidate);
    }
    this.emitStatus();
    if (this.deferredPromise) return;
    const drain: Promise<void> = this.drainDeferred()
      .then(async () => {
        if (!this.disposed && this.deltaCount > 0) {
          await this.compact();
        }
      })
      .catch((error: unknown) => {
        this.reportError(error);
      })
      .finally(() => {
        if (this.deferredPromise === drain) this.deferredPromise = null;
        this.deferredPrepareEngine?.dispose();
        this.deferredPrepareEngine = null;
        this.emitStatus();
      });
    this.deferredPromise = drain;
  }

  private async drainDeferred(): Promise<void> {
    while (!this.disposed && this.deferredQueue.length > 0) {
      const candidate = this.deferredQueue.shift();
      if (!candidate) break;
      try {
        await this.indexDeferred(candidate);
      } catch (error) {
        this.reportError(error);
      } finally {
        this.deferredPending.delete(candidate.path);
      }
      this.emitStatus();
    }
  }

  private async indexDeferred(candidate: LexicalIndexCandidate): Promise<void> {
    const engine = this.engine;
    if (!engine || this.disposed) return;
    if (!this.deferredPrepareEngine) {
      this.deferredPrepareEngine = createLexicalIndexEngine(this.tokenizerVersion);
    }
    const previous = this.records.get(candidate.path);
    let read: LexicalIndexReadResult | null = null;
    let error: string | null = null;
    try {
      read = await this.host.readText(candidate.path);
    } catch (caught) {
      error = errorMessage(caught, 'read-failed');
    }
    let bytes: Uint8Array | null = null;
    if (read && !this.disposed) {
      try {
        bytes = await this.deferredPrepareEngine.prepareFile(
          candidate.path,
          read.text,
          candidateMetadata(candidate),
          this.maxPassageChars,
        );
        if (!bytes) error = error ?? 'index-failed';
      } catch (caught) {
        error = errorMessage(caught, 'index-failed');
      }
    }
    if (this.disposed) return;
    if (bytes) {
      const merged = await engine.addPrepared(bytes);
      if (!merged) {
        await this.persistSingleResult(
          candidate,
          this.recordResult(candidate, read, 'index-merge-failed', null, previous),
        );
        return;
      }
    }
    await this.persistSingleResult(
      candidate,
      this.recordResult(candidate, read, error, bytes, previous),
    );
  }

  private async persistSingleResult(
    candidate: LexicalIndexCandidate,
    result: RecordResult,
  ): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    if (result.removeExisting) await engine.remove(candidate.path);
    this.records.set(candidate.path, result.record);
    let delta: DeltaRow | null = null;
    if (result.delta) {
      this.sequence++;
      this.deltaCount++;
      delta = { ...result.delta, seq: this.sequence };
    }
    const db = this.db;
    if (db) {
      await this.writeDatabase('rw', async () => {
        await db.table('files').put(result.record);
        if (delta) await db.table('deltas').put(delta);
      });
    }
  }

  private async indexOne(
    candidate: LexicalIndexCandidate,
    previous: LexicalFileRecord | undefined,
  ): Promise<RecordResult> {
    let read: LexicalIndexReadResult | null = null;
    let error: string | null = null;
    try {
      read = await this.host.readText(candidate.path);
    } catch (caught) {
      error = errorMessage(caught, 'read-failed');
    }
    if (!read || this.disposed || !this.engine) {
      return this.recordResult(candidate, read, error, null, previous);
    }
    const bytes = await this.engine.addFile(
      candidate.path,
      read.text,
      candidateMetadata(candidate),
      this.maxPassageChars,
    );
    return this.recordResult(candidate, read, null, bytes, previous);
  }

  private recordResult(
    candidate: LexicalIndexCandidate,
    read: LexicalIndexReadResult | null,
    error: string | null,
    bytes: Uint8Array | null,
    previous: LexicalFileRecord | undefined,
  ): RecordResult {
    const now = Date.now();
    const scripts = read ? (scriptProfileRust(read.text) ?? undefined) : undefined;
    const base: LexicalFileRecord = {
      path: candidate.path,
      mtime: candidate.mtime,
      size: candidate.size,
      contentHash: null,
      status: 'ok',
      title: candidate.title,
      headings: [...candidate.headings],
      tags: [...candidate.tags],
      aliases: [...candidate.aliases],
      updatedAt: now,
      ...(scripts ? { scripts } : {}),
    };
    if (!read) {
      return {
        record: { ...base, status: 'failed', reason: error ?? 'read-failed' },
        delta: previous
          ? { path: candidate.path, seq: 0, updatedAt: now, removed: true }
          : null,
        removeExisting: Boolean(previous),
      };
    }
    if (!bytes) {
      return {
        record: {
          ...base,
          contentHash: read.contentHash,
          status: 'failed',
          reason: error ?? 'index-failed',
        },
        delta: previous
          ? { path: candidate.path, seq: 0, updatedAt: now, removed: true }
          : null,
        removeExisting: Boolean(previous),
      };
    }
    const status: LexicalFileRecord['status'] =
      read.status === 'partial' ? 'partial' : read.text.length === 0 ? 'empty' : 'ok';
    const record: LexicalFileRecord = {
      ...base,
      contentHash: read.contentHash,
      status,
      ...(read.reason ? { reason: read.reason } : {}),
    };
    return {
      record,
      delta: { path: candidate.path, seq: 0, updatedAt: now, removed: false, bytes },
      removeExisting: false,
    };
  }

  private async compact(): Promise<void> {
    if (this.disposed || !this.engine || !this.db) return;
    const bytes = await this.engine.exportSnapshot();
    if (!bytes) {
      this.reportError(new Error('lexical-snapshot-export-failed'));
      return;
    }
    const snapshot: SnapshotRow = {
      key: 'snapshot',
      schema: INDEX_SCHEMA_VERSION,
      tokenizerVersion: this.tokenizerVersion,
      bytes,
      updatedAt: Date.now(),
    };
    const db = this.db;
    if (!db) return;
    await this.writeDatabase('rw', async () => {
      await db.table('meta').put(snapshot);
      await db.table('deltas').clear();
    });
    this.deltaCount = 0;
    this.compactedSinceBuild = true;
  }

  private async writeDatabase(
    mode: 'r' | 'rw',
    operation: () => Promise<void>,
  ): Promise<void> {
    const db = this.db;
    if (!db) return;
    if (!db.isOpen()) await db.open();
    if (mode === 'r') {
      await operation();
      return;
    }
    await db.transaction('rw', db.meta, db.files, db.deltas, operation);
  }

  private fail(message: string, stage: SearchIndexingFailureStage): void {
    this.lastError = message;
    this.lastErrorStage = stage;
    this.state = 'failed';
    this.emitStatus();
  }

  private reportError(error: unknown): void {
    this.lastError = error instanceof Error ? error.message : String(error);
    this.emitStatus();
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }
}

function candidateMetadata(candidate: LexicalIndexCandidate): RustLexicalFileMetadata {
  return {
    title: candidate.title,
    headings: [...candidate.headings],
    tags: [...candidate.tags],
    aliases: [...candidate.aliases],
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function sameMetadata(record: LexicalFileRecord, candidate: LexicalIndexCandidate): boolean {
  if (
    record.scripts === undefined ||
    record.title !== candidate.title ||
    record.headings.length !== candidate.headings.length ||
    record.tags.length !== candidate.tags.length ||
    record.aliases.length !== candidate.aliases.length
  ) {
    return false;
  }
  for (let index = 0; index < record.headings.length; index++) {
    if (record.headings[index] !== candidate.headings[index]) return false;
  }
  for (let index = 0; index < record.tags.length; index++) {
    if (record.tags[index] !== candidate.tags[index]) return false;
  }
  for (let index = 0; index < record.aliases.length; index++) {
    if (record.aliases[index] !== candidate.aliases[index]) return false;
  }
  return true;
}

function yieldToHost(): Promise<void> {
  const timerHost = globalThis.window ?? globalThis;
  return new Promise((resolve) => {
    timerHost.setTimeout(resolve, 0);
  });
}
