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
import {
  appendIndexingEtaSample,
  estimateIndexingEta,
  type IndexingEtaConfidence,
  type IndexingEtaReason,
  type IndexingEtaResult,
  type IndexingEtaSample,
} from './indexing-eta';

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
  metadataKnown?: boolean;
}

export interface LexicalIndexReadResult {
  text: string;
  contentHash: string;
  status?: 'partial' | 'excluded';
  reason?: string;
}

export interface LexicalIndexHost {
  dbName: string;
  listCandidates(paths?: ReadonlySet<string>): Promise<readonly LexicalIndexCandidate[]>;
  readText(path: string): Promise<LexicalIndexReadResult>;
}

export interface LexicalFileRecord {
  path: string;
  mtime: number;
  size: number;
  contentHash: string | null;
  status: 'ok' | 'empty' | 'partial' | 'unreadable' | 'failed' | 'excluded';
  reason?: string;
  title: string;
  headings: string[];
  tags: string[];
  aliases: string[];
  updatedAt: number;
  scripts?: RustScriptProfile;
}

export interface LexicalUnreadableDocument {
  path: string;
  reason: string;
}

export type LexicalIndexState = 'idle' | 'loading' | 'building' | 'ready' | 'failed';

export interface LexicalIndexStatus {
  state: LexicalIndexState;
  indexedDocuments: number;
  indexedPassages: number;
  failedDocuments: number;
  unreadableDocuments: number;
  totalCandidates: number;
  lastError: string | null;
  lastErrorStage: SearchIndexingFailureStage | null;
  lastInitializeMs: number | null;
  lastSyncMs: number | null;
  restoreDecision: 'none' | 'snapshot' | 'snapshot-rejected' | 'deltas';
  snapshotBytes: number | null;
  deferredDocuments: number;
  paused: boolean;
  active: boolean;
  elapsedMs: number | null;
  etaRemainingMs: number | null;
  etaConfidence: IndexingEtaConfidence | null;
  etaReason: IndexingEtaReason | null;
  filesPerSecond: number | null;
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
  private pendingFullSync = false;
  private queuedPaths = new Set<string>();
  private pendingPaths = new Set<string>();
  private pendingTimer: number | null = null;
  private totalCandidates = 0;
  private candidatePaths = new Set<string>();
  private enginePaths = new Set<string>();
  private compactedSinceBuild = true;
  private disposed = false;
  private deferredQueue: LexicalIndexCandidate[] = [];
  private deferredPending = new Set<string>();
  private deferredPromise: Promise<void> | null = null;
  private deferredPrepareEngine: LexicalIndexEngine | null = null;
  private readonly tokenizerVersion: number;
  private progressActive = false;
  private progressStartedAt: number | null = null;
  private progressSamples: IndexingEtaSample[] = [];
  private progressTimer: number | null = null;
  private paused = false;
  private pauseWaiters: Array<() => void> = [];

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
    const indexedDocuments = stats?.documents ?? 0;
    const failedDocuments = records.filter((record) => record.status === 'failed').length;
    const unreadableDocuments = records.filter(
      (record) => record.status === 'unreadable',
    ).length;
    const excludedDocuments = records.filter(
      (record) => record.status === 'excluded' && this.candidatePaths.has(record.path),
    ).length;
    const totalCandidates = Math.max(0, this.totalCandidates - excludedDocuments);
    const eta = this.currentEta(
      totalCandidates,
      indexedDocuments + failedDocuments + unreadableDocuments,
    );
    return {
      state: this.state,
      indexedDocuments,
      indexedPassages: stats?.passages ?? 0,
      failedDocuments,
      unreadableDocuments,
      totalCandidates,
      lastError: this.lastError,
      lastErrorStage: this.lastErrorStage,
      lastInitializeMs: this.lastInitializeMs,
      lastSyncMs: this.lastSyncMs,
      restoreDecision: this.restoreDecision,
      snapshotBytes: this.snapshotBytes,
      deferredDocuments: this.deferredPending.size,
      paused: this.paused,
      active: this.computeActive(),
      ...eta,
    };
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** 진행 중이거나 대기 중인 색인 작업을 안전한 파일 경계에서 멈춥니다. */
  pause(): boolean {
    if (this.disposed || this.paused || !this.hasPausableWork()) return false;
    this.paused = true;
    this.emitStatus();
    return true;
  }

  /** 일시정지된 색인 작업을 이어서 진행합니다. */
  resume(): boolean {
    if (this.disposed || !this.paused) return false;
    this.paused = false;
    this.releasePauseWaiters();
    this.emitStatus();
    return true;
  }

  /** 플러그인이 읽거나 변환하지 못한 파일의 정확한 경로와 이유입니다. */
  getUnreadableDocuments(): LexicalUnreadableDocument[] {
    return [...this.records.values()]
      .filter((record) => record.status === 'unreadable')
      .map((record) => ({ path: record.path, reason: normalizeStoredReason(record.reason) }))
      .sort((left, right) => left.path.localeCompare(right.path));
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
    this.candidatePaths.clear();
    this.enginePaths.clear();
    this.totalCandidates = 0;
    this.sequence = 0;
    this.deltaCount = 0;
    this.compactedSinceBuild = false;
    this.finishProgressSession();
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

  /** Obsidian vault 이벤트를 debounce해 변경 경로만 증분 동기화합니다. */
  queuePathChange(path?: string): void {
    if (this.disposed || !path) return;
    this.pendingPaths.add(path);
    if (this.pendingTimer !== null) return;
    const timerHost = globalThis.window ?? globalThis;
    this.pendingTimer = timerHost.setTimeout(() => {
      this.pendingTimer = null;
      if (this.pendingPaths.size === 0) return;
      const paths = new Set(this.pendingPaths);
      this.pendingPaths.clear();
      void this.requestSync(paths).catch(() => undefined);
    }, 50);
  }

  /** 현재 메모리 lexical index에서 단일 순회 검색을 수행합니다. */
  search(request: RustLexicalSearchRequest): Promise<RustLexicalSearchResponse | null> {
    if (!this.engine) return Promise.resolve(null);
    return this.engine.search(request);
  }

  getIndexedPaths(): string[] {
    return [...this.records.values()]
      .filter((record) => isIndexedLexicalRecordStatus(record.status))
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
    this.paused = false;
    this.releasePauseWaiters();
    if (this.pendingTimer !== null) {
      const timerHost = globalThis.window ?? globalThis;
      timerHost.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.finishProgressSession();
    this.engine?.dispose();
    this.engine = null;
    this.enginePaths.clear();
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
      const storedRecords = await db.table<LexicalFileRecord, string>('files').toArray();
      const deltas = await db.table<DeltaRow, string>('deltas').orderBy('seq').toArray();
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
          await engine.reset(this.tokenizerVersion);
        }
      }
      this.records.clear();
      this.enginePaths.clear();
      this.candidatePaths.clear();
      for (const record of storedRecords) {
        this.records.set(record.path, record);
        if (restoredSnapshot) {
          this.candidatePaths.add(record.path);
          if (isEngineRecordStatus(record.status)) this.enginePaths.add(record.path);
        }
      }
      if (restoredSnapshot) this.totalCandidates = this.candidatePaths.size;
      this.sequence = deltas.reduce((max, row) => Math.max(max, row.seq), 0);
      this.deltaCount = deltas.length;
      for (const delta of deltas) await this.applyDelta(engine, delta);
      if (!snapshot) this.restoreDecision = deltas.length > 0 ? 'deltas' : 'none';
      this.compactedSinceBuild = restoredSnapshot;
      this.state = restoredSnapshot ? 'ready' : 'building';
      this.lastInitializeMs = Math.round(performance.now() - startedAt);
      this.emitStatus();
      void this.requestSync().catch((error: unknown) => {
        this.reportError(error);
      });
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error), 'preparing');
    }
  }

  private async applyDelta(engine: LexicalIndexEngine, delta: DeltaRow): Promise<boolean> {
    if (delta.removed) {
      await engine.remove(delta.path);
      this.enginePaths.delete(delta.path);
      return true;
    }
    if (delta.bytes instanceof Uint8Array) {
      const restored = await engine.addPrepared(delta.bytes);
      if (restored) this.enginePaths.add(delta.path);
      else this.enginePaths.delete(delta.path);
      return restored;
    }
    return false;
  }

  private requestSync(paths?: ReadonlySet<string>): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.syncPromise) {
      if (paths && paths.size > 0) {
        if (!this.pendingFullSync) {
          for (const path of paths) this.queuedPaths.add(path);
        }
      } else {
        this.pendingFullSync = true;
        this.queuedPaths.clear();
      }
      return this.syncPromise;
    }
    const run = this.runSync(paths).finally(() => {
      this.syncPromise = null;
      if (this.disposed) return;
      if (this.pendingFullSync) {
        this.pendingFullSync = false;
        this.queuedPaths.clear();
        void this.requestSync().catch(() => undefined);
      } else if (this.queuedPaths.size > 0) {
        const next = new Set(this.queuedPaths);
        this.queuedPaths.clear();
        void this.requestSync(next).catch(() => undefined);
      } else {
        this.emitStatus();
      }
    });
    this.syncPromise = run;
    return run;
  }

  private startSync(): void {
    if (this.syncPromise) return;
    void this.requestSync().catch(() => undefined);
  }

  private async runSync(paths?: ReadonlySet<string>): Promise<void> {
    if (this.disposed || !this.engine || !this.db) return;
    const startedAt = performance.now();
    await this.waitForResume();
    if (this.disposed || !this.engine || !this.db) return;
    if (this.deferredPromise) await this.deferredPromise.catch(() => undefined);
    if (this.disposed || !this.engine || !this.db) return;
    await this.waitForResume();
    if (this.disposed || !this.engine || !this.db) return;
    const scopedPaths = paths && paths.size > 0 ? new Set(paths) : null;
    const wasBuilding = this.state === 'building';
    if (wasBuilding) {
      this.state = 'building';
      this.emitStatus();
    }
    try {
      const rawCandidates = await this.host.listCandidates(scopedPaths ?? undefined);
      if (this.disposed) return;
      await this.waitForResume();
      if (this.disposed) return;
      const candidates = scopedPaths
        ? rawCandidates.filter((candidate) => scopedPaths.has(candidate.path))
        : rawCandidates;
      if (scopedPaths) {
        for (const path of scopedPaths) this.candidatePaths.delete(path);
        for (const candidate of candidates) this.candidatePaths.add(candidate.path);
      } else {
        this.candidatePaths = new Set(candidates.map((candidate) => candidate.path));
      }
      this.totalCandidates = this.candidatePaths.size;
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
        const unchanged =
          existing !== undefined &&
          existing.mtime === candidate.mtime &&
          existing.size === candidate.size;
        const missingFromEngine =
          existing !== undefined &&
          isEngineRecordStatus(existing.status) &&
          !this.enginePaths.has(candidate.path);
        if (
          existing &&
          unchanged &&
          !missingFromEngine &&
          existing.status !== 'failed' &&
          (existing.status === 'unreadable' ||
            existing.status === 'excluded' ||
            sameMetadata(existing, candidate))
        ) {
          continue;
        }
        if (candidate.deferred) deferred.push(candidate);
        else outdated.push(candidate);
      }
      if (
        (wasBuilding || deferred.length > 0 || this.progressActive) &&
        (outdated.length + deferred.length > 0 || this.progressActive)
      ) {
        if (!this.progressActive) this.beginProgressSession();
      }
      const commitResult = async (
        candidate: LexicalIndexCandidate,
        result: RecordResult,
      ): Promise<void> => {
        if (result.removeExisting) {
          await engine.remove(candidate.path);
          this.enginePaths.delete(candidate.path);
        }
        this.records.set(candidate.path, result.record);
        if (isEngineRecordStatus(result.record.status)) this.enginePaths.add(candidate.path);
        else this.enginePaths.delete(candidate.path);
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
                    this.recordResult(
                      item.candidate,
                      item.read,
                      'index-merge-failed',
                      null,
                      previous,
                    ),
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
            await this.waitForResume();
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
                error = readFailureReason(caught, 'read-failed');
              }
              let bytes: Uint8Array | null = null;
              if (read && read.status !== 'excluded' && !this.disposed && prepareEngine) {
                try {
                  bytes = await prepareEngine.prepareFile(
                    candidate.path,
                    read.text,
                    candidateMetadata(candidate),
                    this.maxPassageChars,
                  );
                  if (!bytes) error = error ?? 'index-failed';
                } catch (caught) {
                  error = readFailureReason(caught, 'index-failed');
                }
              } else if (read && read.status === 'excluded') {
                bytes = null;
                error = null;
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
          await this.waitForResume();
          if (this.disposed) return;
          const previous = this.records.get(candidate.path);
          const result = await this.indexOne(candidate, previous);
          await commitResult(candidate, result);
          if (processed % YIELD_EVERY_FILES === 0) await yieldToHost();
        }
      }
      await this.waitForResume();
      if (this.disposed) return;
      // 삭제·이름변경으로 후보에서 사라진 파일을 정리합니다.
      const removedPaths = scopedPaths
        ? [...scopedPaths].filter((path) => !this.candidatePaths.has(path))
        : [...this.records.keys()].filter((path) => !this.candidatePaths.has(path));
      for (const path of removedPaths) {
        if (!this.records.has(path) && !this.enginePaths.has(path)) continue;
        await engine.remove(path);
        this.enginePaths.delete(path);
        this.records.delete(path);
        this.deferredPending.delete(path);
        this.deferredQueue = this.deferredQueue.filter((candidate) => candidate.path !== path);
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
      this.totalCandidates = this.candidatePaths.size;
      this.lastError = null;
      this.lastErrorStage = null;
      await this.waitForResume();
      if (this.disposed) return;
      if (this.deltaCount >= this.compactThreshold || wasBuilding || !this.compactedSinceBuild) {
        await this.compact();
      }
      this.lastSyncMs = Math.round(performance.now() - startedAt);
      this.state = 'ready';
      if (deferred.length > 0) {
        this.startDeferred(deferred);
      } else if (
        this.progressActive &&
        this.deferredPending.size === 0 &&
        this.deferredQueue.length === 0
      ) {
        this.finishProgressSession();
      }
      this.emitStatus();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      if (wasBuilding || this.state === 'building') {
        this.lastErrorStage = 'indexing';
        this.state = 'failed';
        this.finishProgressSession();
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
    if (this.deferredPending.size > 0 && !this.progressActive) this.beginProgressSession();
    this.emitStatus();
    if (this.deferredPromise) return;
    const drain: Promise<void> = this.drainDeferred()
      .then(async () => {
        if (!this.disposed && this.deltaCount > 0) {
          await this.waitForResume();
          if (this.disposed) return;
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
        if (
          this.paused &&
          !this.disposed &&
          this.deferredPending.size === 0 &&
          this.deferredQueue.length === 0
        ) {
          this.paused = false;
          this.releasePauseWaiters();
        }
        if (
          this.progressActive &&
          this.deferredPending.size === 0 &&
          this.deferredQueue.length === 0
        ) {
          this.finishProgressSession();
        }
        this.emitStatus();
      });
    this.deferredPromise = drain;
  }

  private async drainDeferred(): Promise<void> {
    while (!this.disposed && this.deferredQueue.length > 0) {
      await this.waitForResume();
      if (this.disposed) break;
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
    if (this.paused && !this.disposed && this.deferredQueue.length === 0) {
      this.paused = false;
      this.releasePauseWaiters();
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
      error = readFailureReason(caught, 'read-failed');
    }
    let bytes: Uint8Array | null = null;
    if (read && read.status !== 'excluded' && !this.disposed) {
      try {
        bytes = await this.deferredPrepareEngine.prepareFile(
          candidate.path,
          read.text,
          candidateMetadata(candidate),
          this.maxPassageChars,
        );
        if (!bytes) error = error ?? 'index-failed';
      } catch (caught) {
        error = readFailureReason(caught, 'index-failed');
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
    if (result.removeExisting) {
      await engine.remove(candidate.path);
      this.enginePaths.delete(candidate.path);
    }
    this.records.set(candidate.path, result.record);
    if (isEngineRecordStatus(result.record.status)) this.enginePaths.add(candidate.path);
    else this.enginePaths.delete(candidate.path);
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
      error = readFailureReason(caught, 'read-failed');
    }
    if (!read || this.disposed || !this.engine || read.status === 'excluded') {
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
    if (read?.status === 'excluded') {
      const previousIndexable = previous !== undefined && isEngineRecordStatus(previous.status);
      return {
        record: {
          ...base,
          status: 'excluded',
          reason: read.reason ?? 'policy-excluded',
        },
        delta: previousIndexable
          ? { path: candidate.path, seq: 0, updatedAt: now, removed: true }
          : null,
        removeExisting: previousIndexable,
      };
    }
    if (!read) {
      const reason = normalizeFailureReason(error, 'read-failed');
      const previousIndexable = previous !== undefined && isEngineRecordStatus(previous.status);
      return {
        record: { ...base, status: classifyFailureStatus(reason), reason },
        delta: previousIndexable
          ? { path: candidate.path, seq: 0, updatedAt: now, removed: true }
          : null,
        removeExisting: previousIndexable,
      };
    }
    if (!bytes) {
      const reason = normalizeFailureReason(error, 'index-failed');
      const previousIndexable = previous !== undefined && isEngineRecordStatus(previous.status);
      return {
        record: {
          ...base,
          contentHash: read.contentHash,
          status: classifyFailureStatus(reason),
          reason,
        },
        delta: previousIndexable
          ? { path: candidate.path, seq: 0, updatedAt: now, removed: true }
          : null,
        removeExisting: previousIndexable,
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

  private async writeDatabase(mode: 'r' | 'rw', operation: () => Promise<void>): Promise<void> {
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
    this.clearPausedState();
    this.finishProgressSession();
    this.emitStatus();
  }

  private reportError(error: unknown): void {
    this.lastError = error instanceof Error ? error.message : String(error);
    this.emitStatus();
  }

  private beginProgressSession(): void {
    if (this.disposed) return;
    this.progressActive = true;
    this.progressStartedAt = performance.now();
    this.progressSamples = [
      {
        atMs: this.progressStartedAt,
        completed: this.completedFileCount(),
      },
    ];
    if (this.progressTimer !== null) return;
    const timerHost = globalThis.window ?? globalThis;
    const timer = timerHost.setInterval(() => {
      if (!this.disposed && this.progressActive) this.emitStatus();
    }, 1000);
    const unref = (timer as unknown as { unref?: () => void }).unref;
    unref?.call(timer);
    this.progressTimer = timer;
  }

  private finishProgressSession(): void {
    this.progressActive = false;
    this.progressStartedAt = null;
    this.progressSamples = [];
    if (this.progressTimer !== null) {
      const timerHost = globalThis.window ?? globalThis;
      timerHost.clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private completedFileCount(): number {
    const stats = this.engine?.stats();
    const settled = [...this.records.values()].filter(
      (record) => record.status === 'failed' || record.status === 'unreadable',
    ).length;
    return (stats?.documents ?? 0) + settled;
  }

  private currentEta(totalCandidates: number, completedFiles: number): IndexingEtaResult {
    if (!this.progressActive || this.progressStartedAt === null || this.paused) {
      return {
        elapsedMs: null,
        filesPerSecond: null,
        etaRemainingMs: null,
        etaConfidence: null,
        etaReason: null,
      };
    }
    const now = performance.now();
    this.progressSamples = appendIndexingEtaSample(this.progressSamples, {
      atMs: now,
      completed: completedFiles,
    });
    return estimateIndexingEta({
      startedAtMs: this.progressStartedAt,
      nowMs: now,
      totalFilesKnown: true,
      totalFiles: totalCandidates,
      completedFiles,
      samples: this.progressSamples,
    });
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  private hasPausableWork(): boolean {
    if (this.state === 'loading' || this.state === 'building') return true;
    return (
      this.progressActive ||
      this.syncPromise !== null ||
      this.deferredPromise !== null ||
      this.deferredPending.size > 0 ||
      this.deferredQueue.length > 0 ||
      this.pendingFullSync ||
      this.queuedPaths.size > 0 ||
      this.pendingPaths.size > 0
    );
  }

  private computeActive(): boolean {
    if (this.disposed || this.state === 'failed') return false;
    return this.hasPausableWork() || this.pendingTimer !== null;
  }

  private waitForResume(): Promise<void> {
    if (!this.paused || this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      this.pauseWaiters.push(resolve);
    });
  }

  private releasePauseWaiters(): void {
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    for (const resolve of waiters) resolve();
  }

  private clearPausedState(): void {
    this.paused = false;
    this.releasePauseWaiters();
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

const UNREADABLE_FAILURE_REASONS = new Set([
  'binary',
  'corrupt',
  'encrypted',
  'empty',
  'unsupported',
  'too-large',
  'memory-budget',
  'xml-token-budget',
  'time-budget',
  'invalid-text',
  'ambiguous-encoding',
  'corrupt-encoding',
  'frontmatter-unreadable',
  'frontmatter-unavailable',
  'invalid-source',
  'invalid-pdf-wire',
  'source-policy-unverified',
  'probe-unavailable',
  'index-failed',
  'index-merge-failed',
  'invalid-preparation',
  'ocr-required',
  'ocr-low-confidence',
  'ocr-empty',
  'page-error',
]);

function readFailureReason(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const reason = (error as { reason?: unknown }).reason;
    if (typeof reason === 'string' && reason.trim().length > 0) return reason.trim();
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return normalizeFailureReason(message, fallback);
}

function normalizeFailureReason(reason: string | null | undefined, fallback: string): string {
  const trimmed = reason?.trim() ?? '';
  if (!trimmed) return fallback;
  const nested = /\(([a-z][a-z0-9-]+)\)\.?\s*$/i.exec(trimmed);
  const code = nested?.[1]?.toLowerCase();
  if (code && (UNREADABLE_FAILURE_REASONS.has(code) || TRANSIENT_FAILURE_REASONS.has(code))) {
    return code;
  }
  const direct = trimmed.toLowerCase();
  if (UNREADABLE_FAILURE_REASONS.has(direct) || TRANSIENT_FAILURE_REASONS.has(direct)) {
    return direct;
  }
  return trimmed;
}

function normalizeStoredReason(reason: string | undefined): string {
  const normalized = normalizeFailureReason(reason, 'unreadable');
  return UNREADABLE_FAILURE_REASONS.has(normalized) ? normalized : normalized || 'unreadable';
}

function classifyFailureStatus(reason: string): 'unreadable' | 'failed' {
  return UNREADABLE_FAILURE_REASONS.has(reason) ? 'unreadable' : 'failed';
}

const TRANSIENT_FAILURE_REASONS = new Set([
  'read-failed',
  'missing-file',
  'source-unavailable',
  'quota-exceeded',
  'prepare-worker-unavailable',
  'source-worker-failed',
  'aborted',
]);

export function isIndexedLexicalRecordStatus(status: LexicalFileRecord['status']): boolean {
  return status === 'ok' || status === 'empty' || status === 'partial';
}

function isEngineRecordStatus(status: LexicalFileRecord['status']): boolean {
  return isIndexedLexicalRecordStatus(status);
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  for (let index = 0; index < sortedLeft.length; index++) {
    if (sortedLeft[index] !== sortedRight[index]) return false;
  }
  return true;
}

function sameMetadata(record: LexicalFileRecord, candidate: LexicalIndexCandidate): boolean {
  if (candidate.metadataKnown === false) return true;
  if (
    record.title !== candidate.title ||
    record.headings.length !== candidate.headings.length ||
    !sameStringSet(record.tags, candidate.tags) ||
    !sameStringSet(record.aliases, candidate.aliases)
  ) {
    return false;
  }
  for (let index = 0; index < record.headings.length; index++) {
    if (record.headings[index] !== candidate.headings[index]) return false;
  }
  return true;
}

function yieldToHost(): Promise<void> {
  const timerHost = globalThis.window ?? globalThis;
  return new Promise((resolve) => {
    timerHost.setTimeout(resolve, 0);
  });
}
