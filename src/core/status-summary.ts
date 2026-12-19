/** 현행 lexical 색인의 파일 단위 현황입니다. */
export interface SearchStatusSummary {
  totalCandidates: number;
  indexedDocuments: number;
  failedDocuments: number;
  excludedDocuments: number;
  lastCalculatedAt: number;
}
