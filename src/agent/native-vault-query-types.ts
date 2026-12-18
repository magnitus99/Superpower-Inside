import type { VectorEntry } from '../rag/corpus-types';
import type { RustSourceSelectionReason } from '../rag/rust-core';

/** native vault port가 소비하는 구 검색 결과 형태입니다. */
export interface QueryResult {
  entry: VectorEntry;
  score: number;
  vectorScore: number;
  bm25Score: number;
  combinedScore: number;
  retrievalSources?: string[];
  sourceEvidenceScore?: number;
  bestEvidenceRank?: number;
  hasStructuralEvidence?: boolean;
  hasStrongStructuralEvidence?: boolean;
  selectionReason?: RustSourceSelectionReason;
  sourcePath: string;
  chunkRange: {
    startLine: number;
    endLine?: number;
  };
  keywordMatches: number;
}
