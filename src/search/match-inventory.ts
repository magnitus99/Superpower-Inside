import type { IndexedMatchCount } from '../agent/indexed-vault-review';

export const MAX_MATCH_INVENTORY_DOCUMENTS_PER_TERM = 8;
export const MAX_PERSISTED_MATCH_INVENTORY_BYTES = 64 * 1024;

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function boundMatchInventory(
  inventory: readonly IndexedMatchCount[] | undefined,
  maxDocumentsPerTerm = MAX_MATCH_INVENTORY_DOCUMENTS_PER_TERM,
): IndexedMatchCount[] | undefined {
  if (!inventory) return undefined;
  return inventory.map((entry) => ({
    ...entry,
    documents: entry.documents.slice(0, Math.max(0, maxDocumentsPerTerm)),
  }));
}

export function fitMatchInventoryWithinBytes(
  inventory: readonly IndexedMatchCount[] | undefined,
  byteBudget = MAX_PERSISTED_MATCH_INVENTORY_BYTES,
): IndexedMatchCount[] | undefined {
  if (!inventory) return undefined;
  for (const cap of [MAX_MATCH_INVENTORY_DOCUMENTS_PER_TERM, 4, 2, 1, 0]) {
    const bounded = boundMatchInventory(inventory, cap) ?? [];
    if (utf8Bytes(JSON.stringify(bounded)) <= byteBudget) return bounded;
  }
  return inventory.map((entry) => ({ ...entry, documents: [] }));
}
