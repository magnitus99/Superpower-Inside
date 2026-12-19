import { describe, expect, it } from 'vitest';
import { parseMentions, shouldUseAutoSearchForMentions, type MentionResolver } from './mention-parser';

function resolver(): MentionResolver {
  const servers = new Set(['browser', 'filesystem']);
  const files = new Set(['Notes/today.md', 'Project Plan.md']);
  const folders = new Set(['Notes', 'Projects/Alpha']);
  return {
    isServer: (name) => servers.has(name),
    isFile: (name) => files.has(name),
    isFolder: (name) => folders.has(name),
  };
}

describe('parseMentions', () => {
  it('태그는 경로·서버와 구분하고 존재하지 않는 태그도 빈 범위로 보존한다', () => {
    expect(
      parseMentions('@#연구/설계 @#RESEARCH @#research @#missing @[#literal.md]', {
        ...resolver(),
        isFile: (name) => name === '#literal.md',
      }),
    ).toEqual([
      { raw: '@[#literal.md]', type: 'file', name: '#literal.md' },
      { raw: '@#연구/설계', type: 'tag', name: '#연구/설계' },
      { raw: '@#RESEARCH', type: 'tag', name: '#research' },
      { raw: '@#missing', type: 'tag', name: '#missing' },
    ]);
  });
  it('현재 문서와 열린 탭을 실제 파일 참조로 확장하고 브래킷 경로를 보존한다', () => {
    const host = {
      ...resolver(),
      workspaceFiles: { current: ['Notes/today.md'], tabs: ['Notes/today.md', 'Project Plan.md'] },
    };
    expect(parseMentions('@current @tabs', host)).toEqual([
      { raw: '@current', type: 'file', name: 'Notes/today.md' },
      { raw: '@tabs', type: 'file', name: 'Notes/today.md' },
      { raw: '@tabs', type: 'file', name: 'Project Plan.md' },
    ]);
    expect(
      parseMentions('@current @tabs', { ...resolver(), workspaceFiles: { current: [], tabs: [] } }),
    ).toEqual([]);
  });
  it('일반 파일, 폴더, MCP 서버 멘션을 분류한다', () => {
    expect(parseMentions('@browser @Notes/today.md @Notes', resolver())).toEqual([
      { raw: '@browser', type: 'server', name: 'browser' },
      { raw: '@Notes/today.md', type: 'file', name: 'Notes/today.md' },
      { raw: '@Notes', type: 'folder', name: 'Notes' },
    ]);
  });

  it('공백이 있는 경로는 브래킷 표기법으로 파싱한다', () => {
    expect(parseMentions('검토해줘 @[Project Plan.md]', resolver())).toEqual([
      { raw: '@[Project Plan.md]', type: 'file', name: 'Project Plan.md' },
    ]);
  });

  it('Obsidian [[링크]]는 실제 경로로 해석해 파일·폴더 멘션으로 만든다', () => {
    const links: Record<string, { type: 'file' | 'folder'; path: string }> = {
      'Project Plan': { type: 'file', path: 'Project Plan.md' },
      'Projects/Alpha/': { type: 'folder', path: 'Projects/Alpha' },
    };
    expect(
      parseMentions('[[Project Plan#요약|별칭]] ![[Projects/Alpha/]] [[없는 문서]]', {
        ...resolver(),
        resolveLink: (target) => links[target] ?? null,
      }),
    ).toEqual([
      { raw: '[[Project Plan#요약|별칭]]', type: 'file', name: 'Project Plan.md' },
      { raw: '![[Projects/Alpha/]]', type: 'folder', name: 'Projects/Alpha' },
    ]);
  });

  it('링크 해석기가 없으면 [[링크]]는 첨부로 만들지 않는다', () => {
    expect(parseMentions('[[Project Plan]]', resolver())).toEqual([]);
  });

  it('같은 대상은 표기법이 달라도 한 번만 반환한다', () => {
    expect(parseMentions('@[Project Plan.md] @[Project Plan.md]', resolver())).toEqual([
      { raw: '@[Project Plan.md]', type: 'file', name: 'Project Plan.md' },
    ]);
  });

  it('알 수 없는 멘션은 버린다', () => {
    expect(parseMentions('@missing @filesystem', resolver())).toEqual([
      { raw: '@filesystem', type: 'server', name: 'filesystem' },
    ]);
  });

  it('MCP 서버만 멘션한 검색형 질문에서는 자동 RAG를 건너뛴다', () => {
    expect(shouldUseAutoSearchForMentions([{ raw: '@serper', type: 'server', name: 'serper' }])).toBe(
      false,
    );
  });

  it('파일이나 폴더 멘션이 함께 있으면 자동 RAG를 유지한다', () => {
    expect(
      shouldUseAutoSearchForMentions([
        { raw: '@serper', type: 'server', name: 'serper' },
        { raw: '@Notes/today.md', type: 'file', name: 'Notes/today.md' },
      ]),
    ).toBe(true);
  });
});
