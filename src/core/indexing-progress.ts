import type { IndexingEtaConfidence, IndexingEtaReason } from './indexing-eta';

export type SearchIndexingActivity = 'preparing' | 'indexing' | 'paused' | 'failed';

export type SearchIndexingFailureStage = 'preparing' | 'indexing';

/** 채팅·검색 화면이 진행 상황을 보여 줄 때 쓰는 색인 요약입니다. */
export interface SearchIndexingProgressSummary {
  activity: SearchIndexingActivity;
  completedFiles: number;
  totalFiles: number;
  totalFilesKnown: boolean;
  failedFiles: number;
  unreadableFiles: number;
  /** 기존 색인으로 검색할 수 있는지 여부입니다. */
  searchAvailable: boolean;
  error: string | null;
  failureStage: SearchIndexingFailureStage | null;
  elapsedMs?: number | null;
  etaRemainingMs?: number | null;
  etaConfidence?: IndexingEtaConfidence | null;
  etaReason?: IndexingEtaReason | null;
  filesPerSecond?: number | null;
}
