import type { VectorEntry } from '../rag/corpus-types';
import type { RustSourceSelectionReason } from '../rag/rust-core';

/** native vault port가 소비하는 검색 결과 형태입니다. */
export interface QueryResult {
  entry: VectorEntry;
  retrievalSources?: string[];
  selectionReason?: RustSourceSelectionReason;
  sourcePath: string;
  chunkRange: {
    startLine: number;
    endLine?: number;
  };
}
