import { CORE_WASM_BASE64 } from '../../.local/generated/core-wasm-bytes';
import { LEXICAL_WORKER_SOURCE } from '../../.local/generated/lexical-worker-source';
import {
  parseLexicalSearchResponseJson,
  RustLexicalVaultIndex,
  type RustLexicalFileMetadata,
  type RustLexicalSearchRequest,
  type RustLexicalSearchResponse,
} from './rust-core';

export interface LexicalWorkerStats {
  documents: number;
  passages: number;
}

export type LexicalIndexWorkerRequest =
  | { id: number; op: 'init'; wasmBase64: string; tokenizerVersion: number }
  | { id: number; op: 'reset'; tokenizerVersion: number }
  | { id: number; op: 'importSnapshot'; bytes: Uint8Array | ArrayBuffer }
  | { id: number; op: 'exportSnapshot' }
  | {
      id: number;
      op: 'addFile';
      path: string;
      text: string;
      metadata?: RustLexicalFileMetadata;
      maxPassageChars: number;
    }
  | {
      id: number;
      op: 'prepareFile';
      path: string;
      text: string;
      metadata?: RustLexicalFileMetadata;
      maxPassageChars: number;
    }
  | { id: number; op: 'addPrepared'; bytes: Uint8Array | ArrayBuffer }
  | { id: number; op: 'remove'; path: string }
  | { id: number; op: 'search'; request: RustLexicalSearchRequest }
  | { id: number; op: 'dispose' };

export type LexicalIndexWorkerResponse =
  | { id: number; ok: true; result: unknown; stats: LexicalWorkerStats }
  | { id: number; ok: false; error: string; stats: LexicalWorkerStats };

export interface LexicalIndexEngine {
  importSnapshot(bytes: Uint8Array): Promise<boolean>;
  exportSnapshot(): Promise<Uint8Array | null>;
  addFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null>;
  prepareFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null>;
  addPrepared(bytes: Uint8Array): Promise<boolean>;
  remove(path: string): Promise<boolean>;
  search(request: RustLexicalSearchRequest): Promise<RustLexicalSearchResponse | null>;
  reset(tokenizerVersion: number): Promise<void>;
  stats(): LexicalWorkerStats;
  dispose(): void;
}

export function canUseLexicalWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof Blob !== 'undefined';
}

export function createLexicalIndexEngine(tokenizerVersion: number): LexicalIndexEngine {
  if (canUseLexicalWorker()) {
    try {
      return new WorkerLexicalIndexEngine(tokenizerVersion);
    } catch {
      // Worker를 만들 수 없으면 같은 WASM 계약을 메인 스레드에서 실행합니다.
    }
  }
  return new InlineLexicalIndexEngine(tokenizerVersion);
}

class InlineLexicalIndexEngine implements LexicalIndexEngine {
  private index: RustLexicalVaultIndex | null;

  constructor(private readonly tokenizerVersion: number) {
    this.index = RustLexicalVaultIndex.empty(tokenizerVersion);
    if (!this.index) throw new Error('lexical-index-unavailable');
  }

  importSnapshot(bytes: Uint8Array): Promise<boolean> {
    return Promise.resolve(this.index?.importSnapshot(bytes) ?? false);
  }

  exportSnapshot(): Promise<Uint8Array | null> {
    return Promise.resolve(this.index?.exportSnapshot() ?? null);
  }

  addFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null> {
    return Promise.resolve(this.index?.addFileText(path, text, metadata, maxPassageChars) ?? null);
  }

  prepareFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null> {
    const scratch = RustLexicalVaultIndex.empty(this.tokenizerVersion);
    if (!scratch) return Promise.resolve(null);
    try {
      return Promise.resolve(scratch.addFileText(path, text, metadata, maxPassageChars));
    } finally {
      scratch.dispose();
    }
  }

  addPrepared(bytes: Uint8Array): Promise<boolean> {
    return Promise.resolve(this.index?.addPreparedFile(bytes) ?? false);
  }

  remove(path: string): Promise<boolean> {
    return Promise.resolve(this.index?.removeSource(path) ?? false);
  }

  search(request: RustLexicalSearchRequest): Promise<RustLexicalSearchResponse | null> {
    return Promise.resolve(this.index?.search(request) ?? null);
  }

  reset(tokenizerVersion: number): Promise<void> {
    this.index?.dispose();
    this.index = RustLexicalVaultIndex.empty(tokenizerVersion);
    if (!this.index) return Promise.reject(new Error('lexical-index-unavailable'));
    return Promise.resolve();
  }

  stats(): LexicalWorkerStats {
    return {
      documents: this.index?.totalDocuments() ?? 0,
      passages: this.index?.totalPassages() ?? 0,
    };
  }

  dispose(): void {
    this.index?.dispose();
    this.index = null;
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type LexicalWorkerRequestPayload = DistributiveOmit<LexicalIndexWorkerRequest, 'id'>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

class WorkerLexicalIndexEngine implements LexicalIndexEngine {
  private readonly worker: Worker;
  private readonly workerUrl: string;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private currentStats: LexicalWorkerStats = { documents: 0, passages: 0 };
  private initialized: Promise<void>;
  private disposed = false;

  constructor(tokenizerVersion: number) {
    this.workerUrl = URL.createObjectURL(new Blob([LEXICAL_WORKER_SOURCE], { type: 'text/javascript' }));
    try {
      this.worker = new Worker(this.workerUrl);
    } catch (error) {
      URL.revokeObjectURL(this.workerUrl);
      throw error;
    }
    this.worker.onmessage = (event: MessageEvent<LexicalIndexWorkerResponse>) => {
      const response = event.data;
      this.currentStats = response.stats;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      if (response.ok) pending.resolve(response.result);
      else pending.reject(new Error(response.error));
    };
    this.worker.onerror = () => {
      this.failPending('lexical-worker-error');
    };
    this.initialized = this.request<void>({
      op: 'init',
      wasmBase64: CORE_WASM_BASE64,
      tokenizerVersion,
    }).catch((error: unknown) => {
      this.failPending(error instanceof Error ? error.message : String(error));
      throw error;
    });
  }

  async importSnapshot(bytes: Uint8Array): Promise<boolean> {
    await this.initialized;
    const transfer = transferableBytes(bytes);
    return this.request<boolean>(
      { op: 'importSnapshot', bytes },
      transfer,
    );
  }

  async exportSnapshot(): Promise<Uint8Array | null> {
    await this.initialized;
    const result = await this.request<Uint8Array | ArrayBuffer | null>({ op: 'exportSnapshot' });
    if (result === null) return null;
    return result instanceof Uint8Array ? result : new Uint8Array(result);
  }

  async addFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null> {
    await this.initialized;
    const result = await this.request<Uint8Array | ArrayBuffer | null>({
      op: 'addFile',
      path,
      text,
      ...(metadata ? { metadata } : {}),
      maxPassageChars,
    });
    if (result === null) return null;
    return result instanceof Uint8Array ? result : new Uint8Array(result);
  }

  async prepareFile(
    path: string,
    text: string,
    metadata: RustLexicalFileMetadata | undefined,
    maxPassageChars: number,
  ): Promise<Uint8Array | null> {
    await this.initialized;
    const result = await this.request<Uint8Array | ArrayBuffer | null>({
      op: 'prepareFile',
      path,
      text,
      ...(metadata ? { metadata } : {}),
      maxPassageChars,
    });
    if (result === null) return null;
    return result instanceof Uint8Array ? result : new Uint8Array(result);
  }

  async addPrepared(bytes: Uint8Array): Promise<boolean> {
    await this.initialized;
    return this.request<boolean>({ op: 'addPrepared', bytes });
  }

  async remove(path: string): Promise<boolean> {
    await this.initialized;
    return this.request<boolean>({ op: 'remove', path });
  }

  async search(request: RustLexicalSearchRequest): Promise<RustLexicalSearchResponse | null> {
    await this.initialized;
    const raw = await this.request<string | null>({ op: 'search', request });
    return raw ? parseLexicalSearchResponseJson(raw) : null;
  }

  async reset(tokenizerVersion: number): Promise<void> {
    await this.initialized.catch(() => undefined);
    await this.request<void>({ op: 'reset', tokenizerVersion });
  }

  stats(): LexicalWorkerStats {
    return this.currentStats;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failPending('lexical-index-disposed');
    this.worker.terminate();
    URL.revokeObjectURL(this.workerUrl);
  }

  private request<T>(payload: LexicalWorkerRequestPayload, transfer: Transferable[] = []): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('lexical-index-disposed'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage({ ...payload, id }, transfer);
    });
  }

  private failPending(message: string): void {
    const error = new Error(message);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

function transferableBytes(bytes: Uint8Array): Transferable[] {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return [bytes.buffer as ArrayBuffer];
  }
  return [];
}
