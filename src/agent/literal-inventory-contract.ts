export interface LiteralInventoryReceipt {
  version: 1;
  incarnation: string;
  mutation: string | number;
}

export interface LiteralNeedleCounts {
  needle: string;
  normalizedNeedle: string;
  documents: number;
  matchingLines: number;
  occurrences: number;
}

export interface LiteralReference {
  path: string;
  contentHash: string;
  sourceMetadataHash: string;
  sourceMtime: number;
  sourceSize: number;
  needleIndex: number;
  line: number;
  byteStart: number;
  byteEnd: number;
  utf16Start: number;
  utf16End: number;
  normalizedStart: number;
  normalizedEnd: number;
  sourceSegments: number[];
}

export interface LiteralInventorySummary {
  matchMode: 'nfkc-unicode-lower-line-substring-v1';
  generationId: string;
  receipt: LiteralInventoryReceipt;
  sources: number;
  needles: LiteralNeedleCounts[];
  pageCount: number;
}

export interface LiteralInventoryPage {
  pageIndex: number;
  nextPage: number | null;
  references: LiteralReference[];
}

export interface LiteralInventoryHandle {
  getSummary(): Promise<LiteralInventorySummary>;
  readPage(index: number): Promise<LiteralInventoryPage | null>;
  close(): Promise<void>;
}

export class LiteralInventoryError extends Error {
  constructor(readonly reason: string) {
    super(`rag-literal-${reason}`);
    this.name = 'LiteralInventoryError';
  }
}
