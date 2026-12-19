import { initSync, LexicalVaultIndex } from '../../.local/generated/core-wasm/core_wasm';
import type {
  LexicalIndexWorkerRequest,
  LexicalIndexWorkerResponse,
  LexicalWorkerStats,
} from './lexical-index-engine';

const LIST_KEYS = ['headings', 'tags', 'aliases'] as const;

let wasmReady = false;
let index: LexicalVaultIndex | null = null;

function stats(): LexicalWorkerStats {
  return {
    documents: index?.total_documents() ?? 0,
    passages: index?.total_passages() ?? 0,
  };
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let position = 0; position < binary.length; position++) {
    bytes[position] = binary.charCodeAt(position);
  }
  return bytes;
}

function serializeMetadata(metadata: unknown): string {
  if (metadata === undefined) return '{}';
  if (!metadata || typeof metadata !== 'object') throw new Error('invalid-lexical-metadata');
  const source = metadata as Record<string, unknown>;
  const serialized: Record<string, string | string[]> = {};
  if (source.title !== undefined) {
    if (typeof source.title !== 'string') throw new Error('invalid-lexical-metadata');
    serialized.title = source.title;
  }
  for (const key of LIST_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    if (typeof value === 'string') {
      serialized[key] = value;
      continue;
    }
    if (!Array.isArray(value)) throw new Error('invalid-lexical-metadata');
    const list: string[] = [];
    for (const item of value as unknown[]) {
      if (typeof item !== 'string') throw new Error('invalid-lexical-metadata');
      list.push(item);
    }
    serialized[key] = list;
  }
  return JSON.stringify(serialized);
}

function requireIndex(): LexicalVaultIndex {
  if (!index) throw new Error('lexical-index-not-initialized');
  return index;
}

function handleRequest(request: LexicalIndexWorkerRequest): {
  result: unknown;
  transfer?: Transferable[];
} {
  switch (request.op) {
    case 'init': {
      if (!wasmReady) {
        initSync({ module: decodeBase64(request.wasmBase64) });
        wasmReady = true;
      }
      index?.free();
      index = new LexicalVaultIndex(request.tokenizerVersion);
      return { result: null };
    }
    case 'reset': {
      index?.free();
      index = new LexicalVaultIndex(request.tokenizerVersion);
      return { result: null };
    }
    case 'importSnapshot': {
      const target = requireIndex();
      const bytes = request.bytes instanceof Uint8Array ? request.bytes : new Uint8Array(request.bytes);
      return { result: target.import_snapshot_bytes(bytes) };
    }
    case 'exportSnapshot': {
      const bytes = requireIndex().export_snapshot_bytes();
      if (bytes.length === 0) return { result: null };
      const copy =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      return { result: copy, transfer: [copy.buffer as ArrayBuffer] };
    }
    case 'addFile': {
      const bytes = requireIndex().add_file_text_json(
        request.path,
        request.text,
        serializeMetadata(request.metadata),
        request.maxPassageChars,
      );
      if (bytes.length === 0) return { result: null };
      const copy =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      return { result: copy, transfer: [copy.buffer as ArrayBuffer] };
    }
    case 'prepareFile': {
      const bytes = requireIndex().prepare_file_bytes(
        request.path,
        request.text,
        serializeMetadata(request.metadata),
        request.maxPassageChars,
      );
      if (bytes.length === 0) return { result: null };
      const copy =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      return { result: copy, transfer: [copy.buffer as ArrayBuffer] };
    }
    case 'addPrepared': {
      const bytes = request.bytes instanceof Uint8Array ? request.bytes : new Uint8Array(request.bytes);
      return { result: requireIndex().add_prepared_file_bytes(bytes) };
    }
    case 'remove': {
      return { result: requireIndex().remove_source(request.path) };
    }
    case 'search': {
      const raw = requireIndex().search_json(JSON.stringify(request.request));
      return { result: raw.length > 0 ? raw : null };
    }
    case 'dispose': {
      index?.free();
      index = null;
      return { result: null };
    }
  }
}

self.onmessage = (event: MessageEvent<LexicalIndexWorkerRequest>): void => {
  const request = event.data;
  try {
    const { result, transfer } = handleRequest(request);
    const response: LexicalIndexWorkerResponse = {
      id: request.id,
      ok: true,
      result,
      stats: stats(),
    };
    self.postMessage(response, { transfer: transfer ?? [] });
  } catch (error) {
    const response: LexicalIndexWorkerResponse = {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      stats: stats(),
    };
    self.postMessage(response);
  }
};
