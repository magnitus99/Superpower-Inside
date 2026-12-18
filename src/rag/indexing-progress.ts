export type RagIndexingActivity =
  | 'preparing'
  | 'indexing'
  | 'settling'
  | 'paused'
  | 'partial'
  | 'cancelled'
  | 'failed';

export type RagIndexingPhase = 'preparing' | 'file' | 'pending' | 'all' | 'paused';

export type RagIndexingStage =
  | 'preparing'
  | 'lexical'
  | 'embedding'
  | 'committing'
  | 'settled';

export interface RagRuntimeWorkProgress {
  stage:
    | 'opening-storage'
    | 'restoring-corpus'
    | 'restoring-keyword-snapshot'
    | 'restoring-keyword-documents'
    | 'loading-model'
    | 'planning'
    | 'preparing-source'
    | 'lexical'
    | 'embedding'
    | 'saving-vectors'
    | 'verifying'
    | 'publishing'
    | 'waiting'
    | 'cleanup';
  unit: 'files' | 'documents' | 'bytes' | 'steps';
  processedUnits: number | null;
  totalUnits: number | null;
  elapsedMs: number;
  lastProgressAgeMs: number | null;
  remainingMs: number | null;
  ratePerSecond: number | null;
  confidence: 'calculating' | 'low' | 'medium' | 'high';
  etaReason: string;
}

/** 채팅·검색 화면이 진행 상황을 보여 줄 때 쓰는 색인 요약입니다. */
export interface RagIndexingProgressSummary {
  lastInitError?: string | null;
  lastInitStage?: string | null;
  failure?: { source: 'restore' | 'saved' | 'init'; error: string | null; stage: string | null };
  restoring?: boolean;
  updateRequired?: boolean;
  work?: RagRuntimeWorkProgress | null;
  phase: RagIndexingPhase;
  completedFiles: number;
  totalFiles: number;
  currentFileEmbeddedChunks: number | null;
  currentFileTotalChunks: number | null;
  etaRemainingMs: number | null;
  activity?: RagIndexingActivity;
  pauseReason?: 'user' | 'performance' | 'unknown';
  servingAvailable?: boolean;
  totalFilesKnown?: boolean;
  processedFiles?: number | null;
  failedFiles?: number | null;
  partialFiles?: number | null;
  skippedFiles?: number | null;
  stage?: RagIndexingStage;
  etaConfidence?: 'calculating' | 'low' | 'medium' | 'high';
  etaReason?: string;
  etaLowerRemainingMs?: number | null;
  etaUpperRemainingMs?: number | null;
  pipelineRemainingMs?: number | null;
  inferenceRemainingMs?: number | null;
  pipelineConfidence?: 'calculating' | 'low' | 'medium' | 'high';
  /** 키워드 색인을 IndexedDB에서 다시 읽는 중이면 그 진행입니다. */
  keywordRestore?: { processedDocuments: number; expectedDocuments: number | null } | null;
}

/** 남은 시간을 초·분·시간 단위로 줄여 표시합니다. */
export function formatRagEtaDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}
