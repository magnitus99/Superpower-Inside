import { describe, expect, it } from 'vitest';
import type { IndexedMatchCount } from '../agent/indexed-vault-review';
import {
  boundMatchInventory,
  fitMatchInventoryWithinBytes,
  MAX_MATCH_INVENTORY_DOCUMENTS_PER_TERM,
  MAX_PERSISTED_MATCH_INVENTORY_BYTES,
} from './match-inventory';

function makeInventory(terms: number, documents: number): IndexedMatchCount[] {
  return Array.from({ length: terms }, (_, termIndex) => ({
    query: `synthetic-term-${termIndex}`,
    totalDocuments: documents + 100,
    totalChunks: documents + 200,
    totalOccurrences: documents + 300,
    documents: Array.from({ length: documents }, (_, documentIndex) => ({
      sourcePath: `Synthetic/Folder-${termIndex % 7}/Document-${documentIndex}-${'x'.repeat(24)}.md`,
      occurrences: documentIndex + 1,
    })),
  }));
}

describe('match inventory bounds', () => {
  it('bounds documents per term while preserving totals and order', () => {
    const inventory = makeInventory(4, 40);
    const bounded = boundMatchInventory(inventory);
    expect(bounded).toHaveLength(4);
    for (const [index, entry] of (bounded ?? []).entries()) {
      expect(entry.totalDocuments).toBe(inventory[index].totalDocuments);
      expect(entry.totalChunks).toBe(inventory[index].totalChunks);
      expect(entry.totalOccurrences).toBe(inventory[index].totalOccurrences);
      expect(entry.documents).toHaveLength(MAX_MATCH_INVENTORY_DOCUMENTS_PER_TERM);
      expect(entry.documents[0]).toEqual(inventory[index].documents[0]);
    }
    expect(boundMatchInventory(undefined)).toBeUndefined();
  });

  it('fits a serialized inventory within the persistence byte budget without losing totals', () => {
    const inventory = makeInventory(96, 60);
    const fitted = fitMatchInventoryWithinBytes(inventory);
    expect(fitted).toHaveLength(96);
    expect(new TextEncoder().encode(JSON.stringify(fitted)).length).toBeLessThanOrEqual(
      MAX_PERSISTED_MATCH_INVENTORY_BYTES,
    );
    for (const [index, entry] of (fitted ?? []).entries()) {
      expect(entry.totalDocuments).toBe(inventory[index].totalDocuments);
      expect(entry.totalChunks).toBe(inventory[index].totalChunks);
      expect(entry.totalOccurrences).toBe(inventory[index].totalOccurrences);
    }
  });

  it('keeps at least one representative path per term when the capped set fits', () => {
    const inventory = makeInventory(8, 30);
    const fitted = fitMatchInventoryWithinBytes(inventory, 2_048);
    expect(fitted?.every((entry) => entry.documents.length <= 1)).toBe(true);
    expect(fitted?.some((entry) => entry.documents.length === 1)).toBe(true);
  });
});
