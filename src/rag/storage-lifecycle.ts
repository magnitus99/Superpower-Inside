import { planIndexedDbStorageLayoutRust, type RustIndexedDbStorageLayout } from './rust-core';

export type RagStorageLayout = RustIndexedDbStorageLayout;

export function createRagStorageLayout(input: {
  pluginId: string;
  vaultIdentity: string;
  legacyVaultName: string;
}): RagStorageLayout {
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
