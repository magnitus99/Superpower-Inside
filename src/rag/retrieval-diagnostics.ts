/** 검색 단계가 답변 진단에 남기는 공급자 상태 계약입니다. */
export type RetrievalCandidateSource = 'vector' | 'bm25' | 'ann' | 'structural';
export type RetrievalDiagnosticSource = RetrievalCandidateSource | 'embedding' | 'reranker';
export type RetrievalProviderStatus = 'ok' | 'timeout' | 'error' | 'skipped';
export type RetrievalProviderCircuitStatus = RetrievalProviderStatus | 'idle';
export type RetrievalReadiness = 'cold' | 'partial' | 'ready' | 'stale' | 'degraded';
export type RetrievalEstimatedCost = 'free' | 'low' | 'medium' | 'high';

export interface RetrievalProviderReadiness {
  readiness: RetrievalReadiness;
  estimatedCost: RetrievalEstimatedCost;
  reason?: string;
  enabled?: boolean;
}

export interface RetrievalProviderDiagnostic {
  providerId: string;
  source: RetrievalDiagnosticSource;
  status: RetrievalProviderStatus;
  durationMs: number;
  candidateCount: number;
  readiness: RetrievalReadiness;
  estimatedCost: RetrievalEstimatedCost;
  skippedReason?: string;
  error?: string;
  consecutiveTimeouts?: number;
  cooldownRemainingMs?: number;
  lastStatus?: RetrievalProviderCircuitStatus;
  receivedCandidateCount?: number;
  revisionRejectedCount?: number;
  ranking?: {
    mergedCandidates: number;
    scopeRejected: number;
    invalidScoreRejected: number;
    scoredCandidates: number;
    scoreRejected: number;
    policyRejected: number;
    diversityRejected: number;
    returnedCandidates: number;
  };
}
