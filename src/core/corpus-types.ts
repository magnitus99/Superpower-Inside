import type { SourceMetadata } from './source-access';

/** 색인된 출처 구절 하나의 저장 표현입니다. */
export interface PassageEntry {
  id: string;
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
  hasCompleteMetadata?: boolean;
  passageCount: number;
  updated: number;
}
