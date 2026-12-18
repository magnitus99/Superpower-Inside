import type { SourceMetadata } from './source-access';

/** 색인된 출처 청크 하나의 저장 표현입니다. */
export interface VectorEntry {
  id: string;
  vector: number[];
  metadata: {
    filePath: string;
    heading?: string;
    title?: string;
    headings?: string[];
    tags?: string[];
    aliases?: string[];
    startLine: number;
    endLine?: number;
    text: string;
    sourceMtime?: number;
    sourceSize?: number;
    contentHash?: string;
    chunkHash?: string;
    sourceSegment?: number;
    sourceMetadataHash?: string;
    indexedAt?: number;
    embeddingProvider?: string;
    embeddingModel?: string;
  };
}

/** 파일 단위 색인 기록입니다. 검증 경로가 파일 해시·revision을 대조할 때 씁니다. */
export interface FileIndexRecord {
  sourceMetadata?: SourceMetadata;
  sourceMetadataHash?: string;
  filePath: string;
  sourceMtime?: number;
  sourceSize?: number;
  contentHash?: string;
  indexedAt?: number;
  embeddingProvider?: string;
  embeddingModel?: string;
  hasCompleteMetadata?: boolean;
  vectorCount: number;
  updated: number;
}

/** source-document.ts가 제거된 뒤에도 rust-core 청킹 계약이 공유하는 청크 타입입니다. */
export interface Chunk {
  text: string;
  metadata: {
    filePath: string;
    heading?: string;
    startLine: number;
    endLine: number;
    sourceSegment?: number;
  };
}
