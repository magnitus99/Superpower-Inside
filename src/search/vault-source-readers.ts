import { TFile, type App } from 'obsidian';
import { createContentHash } from '../rag/hash';
import { isFastTextFile } from '../rag/obsidian-lexical-index-host';
import { readSourceText } from '../rag/source-access';
import { appLogger } from '../utils/logger';
import { beginRagPreparedSourceProbe } from '../utils/vault';
import type { IndexedEvidenceSourceSnapshot } from './engine-adapter';

export interface SourceReadChunkConfig {
  chunkSize: number;
  overlap: number;
}

/** 색인 사본과 현재 원문 리비전(mtime:size)을 대조하는 reader. */
export function createVaultRevisionReader(app: App): (path: string) => Promise<string | null> {
  return async (path) => {
    const file = app.vault.getAbstractFileByPath?.(path);
    if (file instanceof TFile) return `${file.stat.mtime}:${file.stat.size}`;
    const stat = await app.vault.adapter.stat(path);
    return stat ? `${stat.mtime}:${stat.size}` : null;
  };
}

/** 답변 전에 채택 문서의 현재 원문과 revision을 읽는 로컬 vault reader를 만듭니다. */
export function createVaultSourceReader(
  app: App,
  forceRefresh = true,
  chunkConfig?: SourceReadChunkConfig,
): (path: string, signal?: AbortSignal) => Promise<IndexedEvidenceSourceSnapshot> {
  return async (path, signal) => {
    try {
      signal?.throwIfAborted();
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return { revision: null, text: null };
      const before = await app.vault.adapter.stat(path);
      if (!before) return { revision: null, text: null };
      if (!chunkConfig && isFastTextFile(file)) {
        const text = await app.vault.cachedRead(file);
        signal?.throwIfAborted();
        const after = await app.vault.adapter.stat(path);
        signal?.throwIfAborted();
        if (
          !after ||
          before.mtime !== after.mtime ||
          before.size !== after.size ||
          app.vault.getAbstractFileByPath(path) !== file ||
          file.path !== path ||
          file.stat.mtime !== after.mtime ||
          file.stat.size !== after.size
        ) {
          return { revision: null, text: null, failure: 'changed-during-read' };
        }
        return {
          revision: `${after.mtime}:${after.size}`,
          text,
          contentHash: createContentHash(text),
          sourceMetadata: { segments: [] },
        };
      }
      const publish =
        chunkConfig && forceRefresh ? beginRagPreparedSourceProbe(app.vault, file) : undefined;
      const source = await readSourceText(app.vault, file, {
        signal,
        forceRefresh,
        priority: 'foreground',
        ...(chunkConfig ? { preparation: { path, ...chunkConfig } } : {}),
      });
      signal?.throwIfAborted();
      const after = await app.vault.adapter.stat(path);
      signal?.throwIfAborted();
      if (
        !after ||
        before.mtime !== after.mtime ||
        before.size !== after.size ||
        app.vault.getAbstractFileByPath(path) !== file ||
        file.path !== path ||
        file.stat.mtime !== after.mtime ||
        file.stat.size !== after.size
      ) {
        return { revision: null, text: null, failure: 'changed-during-read' };
      }
      const { prepared } = source;
      if (prepared)
        publish?.({
          text: source.text,
          contentHash: prepared.contentHash,
          sourceMetadataHash: prepared.sourceMetadataHash,
        });
      return {
        revision: `${after.mtime}:${after.size}`,
        text: source.text,
        contentHash: prepared?.contentHash ?? createContentHash(source.text),
        ...(chunkConfig
          ? {
              chunks:
                prepared?.chunks?.map(({ text, metadata }) => ({
                  text,
                  startLine: metadata.startLine,
                  endLine: metadata.endLine,
                })) ?? [],
            }
          : {}),
        sourceMetadata: {
          segments: source.segments,
          ...(source.metadataParts ? { metadataParts: source.metadataParts } : {}),
          ...(source.completeness ? { completeness: source.completeness } : {}),
        },
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      appLogger.debug('Vault source read failed; treating the document as stale.', {
        source: 'search.source-read',
      });
      return { revision: null, text: null, failure: 'read-failed' };
    }
  };
}
