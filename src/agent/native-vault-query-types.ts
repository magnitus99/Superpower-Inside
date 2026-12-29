import type { PassageEntry } from '../core/corpus-types';
import type { RustSourceSelectionReason } from '../core/rust-core';

/** native vault port가 소비하는 검색 결과 형태입니다. */
export interface QueryResult {
  entry: PassageEntry;
  retrievalSources?: string[];
  selectionReason?: RustSourceSelectionReason;
  sourcePath: string;
  chunkRange: {
    startLine: number;
    endLine?: number;
  };
}
