import { describe, expect, it } from 'vitest';
import { createRagStorageLayout } from './storage-lifecycle';

describe('RAG IndexedDB storage layout', () => {
  it('derives current vault prefixes and legacy database names through Rust', () => {
    const layout = createRagStorageLayout({
      pluginId: 'superpower-inside',
      vaultIdentity: 'C:/Vaults/Example',
      legacyVaultName: 'Example',
    });

    expect(layout.ownedVaultPrefixes).toEqual([
      expect.stringMatching(/^superpower-inside:rag-v2:[a-f0-9]{32}:$/),
      expect.stringMatching(/^superpower-inside:rag-v3:[a-f0-9]{32}:$/),
    ]);
    expect(layout.cleanupLegacyNames).toContain('superpower-inside:Example:VectorStore');
  });

  it('keeps prefixes stable for the same vault identity', () => {
    const input = {
      pluginId: 'superpower-inside',
      vaultIdentity: '/synthetic/vault',
      legacyVaultName: 'synthetic',
    };
    const first = createRagStorageLayout(input);
    const next = createRagStorageLayout({ ...input, vaultIdentity: '/synthetic/other' });

    expect(createRagStorageLayout(input).ownedVaultPrefixes).toEqual(first.ownedVaultPrefixes);
    expect(next.ownedVaultPrefixes).not.toEqual(first.ownedVaultPrefixes);
  });
});
