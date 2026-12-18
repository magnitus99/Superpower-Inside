import type { FileIndexRecord } from './corpus-types';

export type SourceProcessingState = 'ready' | 'pending' | 'stale' | 'failed' | 'disabled';

export interface SourceFileProcessingState {
  filePath: string;
  source: SourceProcessingState;
  bm25: SourceProcessingState;
  embedding: SourceProcessingState;
  chat: 'ready' | 'pending';
}

export interface SourceProcessingSummary {
  totalFiles: number;
  chatReadyFiles: number;
  completeFiles: number;
  truncated: boolean;
  files: SourceFileProcessingState[];
}

export interface SourceProcessingInput {
  files: {
    filePath: string;
    sourceMtime: number;
    sourceSize: number;
    readFailed: boolean;
    readPending: boolean;
  }[];
  documents: {
    id: string;
    sourcePath: string;
    sourceMtime: number;
    sourceSize: number;
    contentHash: string;
    chunkHash: string;
  }[];
  bm25: {
    id: string;
    sourcePath: string;
    sourceMtime: number;
    sourceSize: number;
    contentHash: string;
  }[];
  vectors: FileIndexRecord[];
  failedEmbeddingPaths: string[];
  config: {
    bm25Enabled: boolean;
    embeddingEnabled: boolean;
    embeddingProvider: string;
    embeddingModel: string;
  };
  limit: number;
}
