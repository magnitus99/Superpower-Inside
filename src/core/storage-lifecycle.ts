import { planIndexedDbStorageLayoutRust, type RustIndexedDbStorageLayout } from './rust-core';

export type SearchStorageLayout = RustIndexedDbStorageLayout;

export function createSearchStorageLayout(input: {
  pluginId: string;
  vaultIdentity: string;
  legacyVaultName: string;
}): SearchStorageLayout {
  const layout = planIndexedDbStorageLayoutRust(
    input.pluginId,
    input.vaultIdentity,
    input.legacyVaultName,
  );
  if (!layout) {
    throw new Error('Rust storage layout planning failed');
  }
  return layout;
}
