import { describe, expect, it, vi } from 'vitest';

const getAllTags = vi.hoisted(() => vi.fn());
vi.mock('obsidian', () => ({
  getAllTags,
}));

import type { App, TFile } from 'obsidian';
import { collectTagMentionFiles, resolveTagMentionFiles } from './tag-mentions';

function file(path: string): TFile {
  return { path } as TFile;
}

describe('태그 멘션 파일 범위', () => {
  it('본문·속성 태그를 모으고 검색 제외 frontmatter·캐시 누락 문서를 건너뛴다', () => {
    const included = file('Notes/Included.md');
    const nested = file('Notes/Nested.md');
    const excluded = file('Notes/Excluded.md');
    const uncached = file('Notes/Uncached.md');
    const caches = new Map<string, unknown>([
      [included.path, { tags: [{ tag: '#research' }] }],
      [nested.path, { tags: [{ tag: '#research/ml' }], frontmatter: {} }],
      [excluded.path, { frontmatter: { 'superpower-inside-exclude': true } }],
    ]);
    getAllTags.mockImplementation(
      (cache: { tags?: Array<{ tag: string }>; frontmatter?: { tags?: string[] } }) => [
        ...(cache.tags ?? []).map((tag) => tag.tag),
        ...(cache.frontmatter?.tags ?? []).map((tag) => `#${tag}`),
      ],
    );
    const app = {
      vault: { getMarkdownFiles: () => [included, nested, excluded, uncached] },
      metadataCache: { getFileCache: (target: TFile) => caches.get(target.path) },
    } as unknown as App;

    const collected = collectTagMentionFiles(app);

    expect(collected.files).toEqual([included, nested]);
    expect(collected.tags).toEqual([['#research'], ['#research/ml']]);
  });

  it('선택 태그와 하위 태그 문서를 중복 없이 경로로 반환하고 없는 태그는 빈 결과다', () => {
    const parent = file('Notes/Parent.md');
    const child = file('Notes/Child.md');
    const childAgain = file('Notes/Child.md');
    const other = file('Other/Grandchild.md');
    const excluded = file('Notes/Excluded.md');
    const caches = new Map<string, unknown>([
      [parent.path, { tags: [{ tag: '#Research' }] }],
      [child.path, { tags: [{ tag: '#research/ML' }] }],
      [childAgain.path, { tags: [{ tag: '#research/ML' }] }],
      [other.path, { tags: [{ tag: '#research/deep/child' }] }],
      [excluded.path, { frontmatter: { 'superpower-inside-exclude': true } }],
    ]);
    getAllTags.mockImplementation((cache: { tags?: Array<{ tag: string }> }) =>
      (cache.tags ?? []).map((tag) => tag.tag),
    );
    const app = {
      vault: {
        getMarkdownFiles: () => [parent, child, childAgain, other, excluded],
      },
      metadataCache: { getFileCache: (target: TFile) => caches.get(target.path) },
    } as unknown as App;

    expect(resolveTagMentionFiles(app, '#research')).toEqual([
      'Notes/Parent.md',
      'Notes/Child.md',
      'Notes/Child.md',
      'Other/Grandchild.md',
    ]);
    expect(resolveTagMentionFiles(app, '#missing')).toEqual([]);
    expect(resolveTagMentionFiles(app, '#1984')).toEqual([]);
  });
});
