import { TFile, TFolder, type App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { MCPRegistry } from '../mcp/registry';
import { expandVaultSearchPlan } from './vault-query-expansion';
import { buildChatContext } from './context';

vi.mock('obsidian', () => {
  class MockTFile {
    path = '';
    name = '';
    basename = '';
    extension = '';
    stat = { ctime: 0, mtime: 0, size: 0 };
  }
  class MockTFolder {}
  return {
    TFile: MockTFile,
    TFolder: MockTFolder,
    getAllTags: (cache: { tags?: { tag: string }[]; frontmatter?: { tags?: string[] } }) => [
      ...(cache.tags ?? []).map((tag) => tag.tag),
      ...(cache.frontmatter?.tags ?? []).map((tag) => `#${tag}`),
    ],
  };
});

describe('buildChatContext RAG 출처 검증', () => {
  it('제외된 확장자를 직접 지정하면 명시 읽기로 첨부하고 읽을 수 없는 파일과 구분한다', async () => {
    const log = createFile('monithub 개요.log', '합성 추출 본문', 1000, 'log');
    const secret = createFile('Secrets/.env', 'TOKEN=secret', 1000, 'env');
    const app = createApp(
      new Map([
        [log.path, log],
        [secret.path, secret],
      ]),
    );

    const context = await buildChatContext('[[monithub%20개요.log]] 요약해줘 @[Secrets/.env]', {
      app,
      candidatePaths: new Set<string>(),
      isExplicitReadAllowed: (file) => Promise.resolve(file.path === log.path),
    });

    expect(context.systemPrompt).toContain('합성 추출 본문');
    expect(context.attachments).toContainEqual(
      expect.objectContaining({ id: 'file:monithub 개요.log', status: 'attached' }),
    );
    expect(context.attachments).toContainEqual(
      expect.objectContaining({
        id: 'file:Secrets/.env',
        status: 'missing',
        detail: '읽을 수 없는 파일: Secrets/.env',
      }),
    );
  });

  it('플러그인 코드 질문은 명시한 자료만 읽고 자동 검색과 질의 확장을 건너뛴다', async () => {
    const explicit = createFile(
      'Example.md',
      '명시적으로 제공한 합성 자료 [[archive/Other]]',
      1000,
    );
    const unrelated = createFile('archive/Other.md', '자동 첨부되면 안 되는 합성 자료', 1000);
    const app = createApp(
      new Map([
        [explicit.path, explicit],
        [unrelated.path, unrelated],
      ]),
    );
    const queryExpander = vi.fn(() => Promise.resolve('archive'));
    const context = await buildChatContext('Sample Query로 archive 쿼리를 작성해줘 @Example.md', {
      app,
      queryExpander,
      explicitContextOnly: true,
    });
    expect(context.citations.map((citation) => citation.filePath)).toEqual(['Example.md']);
    expect(context.vaultSearchEnabled).toBe(false);
    expect(context.systemPrompt).toContain('명시적으로 제공한 합성 자료');
    expect(context.systemPrompt).not.toContain('자동 첨부되면 안 되는 합성 자료');
    expect(queryExpander).not.toHaveBeenCalled();
    const empty = await buildChatContext('Sample Query로 archive 쿼리를 작성해줘', {
      app,
      queryExpander,
      explicitContextOnly: true,
    });
    expect(empty.citations).toEqual([]);
    expect(empty.vaultSearchEnabled).toBe(false);
    expect(empty.attachments.some((item) => item.id.startsWith('folder:auto:'))).toBe(false);
    expect(queryExpander).not.toHaveBeenCalled();
  });
  it('태그의 본문·속성·하위 태그 문서만 첨부하고 중복·제외·범위 밖 자료를 막는다', async () => {
    const files = [
      createFile('Alpha.md', '합성 태그 본문 근거', 1000),
      createFile('Beta.md', '합성 속성 태그 근거', 1000),
      createFile('Gamma.md', '범위 밖 자료', 1000),
      createFile('Hidden.md', '---\nsuperpower-inside-exclude: true\n---\n제외 자료', 1000),
    ];
    const metadata = new Map([
      ['Alpha.md', { tags: [{ tag: '#Research/설계' }] }],
      ['Beta.md', { frontmatter: { tags: ['research'] } }],
      ['Gamma.md', { tags: [{ tag: '#researcher' }] }],
      [
        'Hidden.md',
        { tags: [{ tag: '#research' }], frontmatter: { 'superpower-inside-exclude': true } },
      ],
    ]);
    const app = createApp(
      new Map(files.map((file) => [file.path, file])),
      new Map(),
      new Set(),
      metadata,
    );
    const context = await buildChatContext('@#RESEARCH @#research @Alpha.md', {
      app,
    });
    expect(context.systemPrompt).toContain('합성 태그 본문 근거');
    expect(context.systemPrompt).toContain('합성 속성 태그 근거');
    expect(context.systemPrompt).not.toContain('범위 밖 자료');
    expect(context.systemPrompt).not.toContain('제외 자료');
    expect(context.citations.map((citation) => citation.filePath)).toEqual(['Alpha.md', 'Beta.md']);
    expect(context.attachments.filter((item) => item.type === 'tag')).toHaveLength(1);
    const bounded = await buildChatContext('@#research', { app, maxFolderFiles: 1 });
    expect(bounded.attachments[0]).toMatchObject({
      type: 'tag',
      status: 'partial',
      fileCount: 1,
      filteredCount: 1,
    });
    const restricted = await buildChatContext('@#research', {
      app,
      candidatePaths: new Set(['Beta.md']),
    });
    expect(restricted.citations.map((citation) => citation.filePath)).toEqual(['Beta.md']);
    const empty = await buildChatContext('@#missing', { app });
    expect(empty.citations).toEqual([]);
    expect(empty.attachments[0]).toMatchObject({ type: 'tag', status: 'missing', excluded: true });
    metadata.set('Beta.md', { frontmatter: { tags: ['other'] } });
    const changed = await buildChatContext('@#research', { app });
    expect(changed.citations.map((citation) => citation.filePath)).toEqual(['Alpha.md']);
  });

  it('태그 첨부의 읽기 실패와 분량 제한을 부분 첨부로 표시한다', async () => {
    const files = [
      createFile('A.md', '합성 근거'.repeat(1000), 1000),
      createFile('B.md', '합성 근거', 1000),
    ];
    const metadata = new Map(files.map((file) => [file.path, { tags: [{ tag: '#topic' }] }]));
    const app = createApp(
      new Map(files.map((file) => [file.path, file])),
      new Map(),
      new Set(['B.md']),
      metadata,
    );
    const context = await buildChatContext('@#topic', { app, maxContextChars: 300 });
    expect(context.attachments[0]).toMatchObject({ type: 'tag', status: 'partial' });
    expect(context.contextBudgetSnapshot?.usedChars).toBeLessThanOrEqual(300);
  });
  it('도구가 활성화된 큰 폴더는 검색 범위만 전달한다', async () => {
    const files = Array.from({ length: 15 }, (_, index) =>
      createFile('fixtures/' + index + '.md', '합성 부품 설명'.repeat(1000), 1000),
    );
    const folder = createFolder('fixtures');
    const context = await buildChatContext('@[fixtures] 교체할 케이블을 찾아줘', {
      app: createApp(
        new Map(files.map((file) => [file.path, file])),
        new Map([[folder.path, folder]]),
      ),
      deferImplicitFolderEvidenceToTools: true,
    });
    expect(context.citations).toEqual([]);
    expect(context.attachments[0]).toMatchObject({
      name: 'fixtures',
      fileCount: 15,
      sourceIds: [],
      excluded: false,
    });
    expect(context.systemPrompt).toContain('fixtures');
  });

  it('현재 문서와 열린 문서의 원문을 함께 컨텍스트에 전달한다', async () => {
    const first = createFile('Notes/현재.md', '현재 문서의 근거', 1000);
    const second = createFile('Notes/다른.md', '다른 문서의 근거', 1000);
    const context = await buildChatContext('@current @tabs', {
      app: createApp(
        new Map([
          [first.path, first],
          [second.path, second],
        ]),
      ),
      workspaceFiles: { current: [first.path], tabs: [first.path, second.path] },
    });
    expect(context.systemPrompt).toContain('현재 문서의 근거');
    expect(context.systemPrompt).toContain('다른 문서의 근거');
    expect(context.attachments).toHaveLength(2);
  });
  it('전송 시 문서 스냅샷을 읽어 열린 문서의 중복 첨부와 검색 범위 밖 유출을 막는다', async () => {
    const first = createFile('Notes/현재.md', '현재 문서의 근거', 1000);
    const second = createFile('Notes/다른.md', '다른 문서의 근거', 1000);
    const context = await buildChatContext('@current @tabs @[Notes/현재.md]', {
      app: createApp(
        new Map([
          [first.path, first],
          [second.path, second],
        ]),
      ),
      workspaceFiles: { current: [first.path], tabs: [first.path, second.path] },
      candidatePaths: new Set([first.path]),
    });
    expect(context.systemPrompt).toContain('현재 문서의 근거');
    expect(context.systemPrompt).not.toContain('다른 문서의 근거');
    expect(context.attachments.filter((item) => item.name === first.path)).toHaveLength(1);
  });
  it('긴 명시 파일과 폴더를 함께 지정하면 양쪽 근거를 먼저 예약한다', async () => {
    const first = createFile(
      'A.md',
      `# Background\n${'Unrelated.\n'.repeat(150)}# Deployment\nA deployment owner is Mina.`,
      1000,
    );
    const second = createFile('docs/B.md', 'B deployment owner is Joon.', 1000);
    const folder = createFolder('docs');
    const context = await buildChatContext('@[A.md] @[docs] deployment owner를 비교해줘.', {
      app: createApp(
        new Map([
          [first.path, first],
          [second.path, second],
        ]),
        new Map([[folder.path, folder]]),
      ),
      maxContextChars: 650,
    });
    expect(context.systemPrompt).toContain('owner is Mina');
    expect(context.systemPrompt).toContain('owner is Joon');
  });

  it('폴더의 긴 첫 파일이 부분 첨부되어도 다음 파일의 근거를 전달한다', async () => {
    const first = createFile(
      'docs/A.md',
      `# Background\n${'Unrelated.\n'.repeat(150)}# Deployment\nA deployment owner is Mina.`,
      1000,
    );
    const second = createFile('docs/B.md', 'B deployment owner is Joon.', 1000);
    const folder = createFolder('docs');
    const context = await buildChatContext('@[docs] deployment owner를 비교해줘.', {
      app: createApp(
        new Map([
          [first.path, first],
          [second.path, second],
        ]),
        new Map([[folder.path, folder]]),
      ),
      maxContextChars: 650,
    });
    expect(context.systemPrompt).toContain('owner is Mina');
    expect(context.systemPrompt).toContain('owner is Joon');
  });

  it('폴더 검색 결과의 순서를 유지하고 범위 밖 결과와 최대 파일 수를 제한한다', async () => {
    const files = [
      createFile('docs/A.md', '첫 파일', 1000),
      createFile('docs/B.md', '관련 파일', 1000),
      createFile('outside.md', '범위 밖', 1000),
    ];
    const folder = createFolder('docs');
    const context = await buildChatContext('@[docs] 관련 파일을 찾아줘.', {
      app: createApp(
        new Map(files.map((file) => [file.path, file])),
        new Map([[folder.path, folder]]),
      ),
      maxFolderFiles: 1,
    });
    expect(
      context.citations
        .filter((citation) => citation.status === 'verified')
        .map((citation) => citation.filePath),
    ).toEqual(['docs/B.md']);
    expect(context.systemPrompt).not.toContain('범위 밖');
    expect(context.systemPrompt).not.toContain('첫 파일');
    expect(context.attachments[0]).toMatchObject({
      fileCount: 1,
      filteredCount: 1,
      status: 'partial',
    });
  });
  it('폴더 멘션과 원문 링크 확장에도 동일한 검색 대상 목록을 적용한다', async () => {
    const visible = createFile('notes/visible.md', '공개 근거 [[hidden]]', 1000);
    const hidden = createFile('notes/hidden.md', '제외된 문서의 근거', 1000);
    const folder = createFolder('notes');
    const app = createApp(
      new Map([
        [visible.path, visible],
        [hidden.path, hidden],
      ]),
      new Map([[folder.path, folder]]),
    );
    for (const question of ['@[notes]', '@[notes/visible.md]', '@[notes/hidden.md]']) {
      const context = await buildChatContext(question, {
        app,
        candidatePaths: new Set([visible.path]),
      });
      expect(context.systemPrompt ?? '').not.toContain('제외된 문서의 근거');
      expect(context.citations.some((citation) => citation.filePath === hidden.path)).toBe(false);
    }
  });
  it('검색 범위에서 제외된 파일은 검증된 RAG 결과여도 답변에 넣지 않는다', async () => {
    const file = createFile('note.md', '현재 내용', 1000);
    const context = await buildChatContext('질문', {
      app: createApp(new Map([['note.md', file]])),
      candidatePaths: new Set(),
    });
    expect(context.systemPrompt).toBeNull();
    expect(context.citations).toEqual([]);
  });

  it.each(['압력 센서 교체 기록', '青い配線の点検'])(
    '검토에 위임한 질의는 번역 없이 로컬 계획만 사용한다: %s',
    async (question) => {
        const previous = ['copper relay inspection'];
      const plan = expandVaultSearchPlan(question, previous);
      const context = await buildChatContext(question, {
        app: createApp(new Map()),
          deferAutoSearchToReview: true,
        queryExpander: (text) => expandVaultSearchPlan(text, previous),
      });
      expect(context.searchQueries).toEqual([plan.query, ...plan.variants]);
      expect(context.scoringQuestion).toBe(plan.variants[0] ?? plan.query);
      expect(context.scoringQuestion).not.toContain('["');
      },
  );

  it('엔진 검토에 위임해도 검색 활성 상태와 확장 질의를 보존하며 초기 검색은 반복하지 않는다', async () => {
    const queryExpander = vi.fn(() =>
      Promise.resolve({ query: 'expanded question', variants: ['alternative evidence'] }),
    );
    const context = await buildChatContext('synthetic query', {
      app: createApp(new Map()),
      queryExpander,
      deferAutoSearchToReview: true,
    });
    expect(queryExpander).toHaveBeenCalledOnce();
    expect(context.vaultSearchEnabled).toBe(true);
    expect(context.searchQueries).toEqual(['expanded question', 'alternative evidence']);
    expect(context.scoringQuestion).toBe('alternative evidence');
    expect(context.attachments).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'rag:auto', status: 'missing' })]),
    );
  });

  it('자연어의 한글 표기와 가까운 영문 폴더에서 확장된 키워드로 원문을 직접 찾는다', async () => {
    const archive = createFile('archive/overview.md', '지난 프로젝트 개요', 1000);
    const aurora = createFile('aurora/migration.txt', 'Aurora migration plan', 1000, 'txt');
    const app = createApp(
      new Map([
        [archive.path, archive],
        [aurora.path, aurora],
      ]),
    );
    const context = await buildChatContext('오로라 프로젝트의 마이그레이션 계획은?', {
      app,
      queryExpander: () => Promise.resolve('Aurora migration plan'),
    });

    expect(context.citations.map((citation) => citation.filePath)).toEqual([
      'aurora/migration.txt',
    ]);
    expect(context.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'folder:auto:aurora',
          status: 'attached',
          sourceIds: ['folder-auto-1'],
        }),
      ]),
    );
  });

  it('명시 파일 둘을 참조 확장보다 먼저 전달하고 제외한 참조를 검증 출처로 등록하지 않는다', async () => {
    const first = createFile('a.md', '[[reference]]', 1000);
    const second = createFile('b.md', '비교할 두 번째 근거', 1000);
    const reference = createFile('reference.md', '참조 자료 '.repeat(100), 1000);
    const context = await buildChatContext('@[a.md] @[b.md] 비교해줘', {
      app: createApp(new Map([first, second, reference].map((file) => [file.path, file]))),
      maxContextChars: 180,
    });
    expect(context.systemPrompt).toContain(second.content);
    expect(
      context.citations
        .filter((citation) => citation.status === 'verified')
        .map((citation) => citation.filePath),
    ).toEqual(['a.md', 'b.md']);
    expect(context.attachments.find((attachment) => attachment.type === 'reference')).toMatchObject(
      { actualChars: 0, sourceIds: [], excluded: true },
    );
  });

  it('예산을 초과한 긴 문서의 후반부에서 질문과 관련된 완전한 구간을 전달한다', async () => {
    const file = createFile(
      'decision.md',
      '# 배경\n' +
        '배경 기록입니다.\n'.repeat(150) +
        '\n# 배포 결정\n배포는 금요일에 진행하며 담당자는 민수입니다.',
      1000,
    );
    const context = await buildChatContext('@[decision.md] 배포 담당자는 누구야?', {
      app: createApp(new Map([[file.path, file]])),
      maxContextChars: 300,
    });
    expect(context.systemPrompt).toContain('담당자는 민수');
    expect(context.attachments[0]).toMatchObject({ status: 'partial' });
    expect(context.attachments[0]?.actualChars).toBeLessThanOrEqual(300);
    expect(context.citations[0]?.line).toBeGreaterThan(100);
    expect(context.citations[0]?.preview).toContain('민수');
  });

  it('한정된 폴더 내용 질문은 열거 순서보다 범위 안의 관련 문서를 우선한다', async () => {
    const folder = createFolder('docs');
    const unrelated = createFile('docs/a.md', '장보기 목록', 1000);
    const relevant = createFile('docs/z.md', '배포 담당자는 민수입니다.', 1000);
    const context = await buildChatContext('@[docs] 배포 담당자를 찾아줘', {
      app: createApp(
        new Map([unrelated, relevant].map((file) => [file.path, file])),
        new Map([[folder.path, folder]]),
      ),
      maxFolderFiles: 1,
    });
    expect(context.systemPrompt).toContain(relevant.content);
    expect(context.systemPrompt).not.toContain(unrelated.content);
  });

  it('폴더 멘션 파일 선택과 partial 여부는 Rust folder plan을 따른다', async () => {
    const folder = createFolder('제품문서');
    const first = createFile('제품문서/a.md', '첫 문서', 1000);
    const second = createFile('제품문서/nested/b.md', '둘째 문서', 1000);
    const outside = createFile('제품문서-extra/c.md', '외부 문서', 1000);
    const app = createApp(
      new Map([
        [first.path, first],
        [second.path, second],
        [outside.path, outside],
      ]),
      new Map([[folder.path, folder]]),
    );

    const context = await buildChatContext('@[제품문서] 정리', {
      app,
      maxFolderFiles: 1,
    });

    expect(context.systemPrompt).toContain('[Folder File: 제품문서/a.md]');
    expect(context.systemPrompt).toContain('첫 문서');
    expect(context.systemPrompt).not.toContain('둘째 문서');
    expect(context.systemPrompt).not.toContain('외부 문서');
    expect(context.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'folder',
          name: '제품문서',
          status: 'partial',
          sourceIds: ['folder-1'],
        }),
      ]),
    );
  });

  it('명시 파일 안의 wikilink 참조 문서를 Vault Context에 포함한다', async () => {
    const source = createFile(
      '제품문서/고객 입장에서의 제품/데모 및 제품 기획.md',
      '핵심 기획입니다.\n[[제품 개념 정리]]',
      1000,
    );
    const reference = createFile(
      '제품문서/고객 입장에서의 제품/제품 개념 정리.md',
      '제품 개념 참조 내용',
      1000,
    );
    const app = createApp(
      new Map([
        [source.path, source],
        [reference.path, reference],
      ]),
    );

    const context = await buildChatContext(
      '@[제품문서/고객 입장에서의 제품/데모 및 제품 기획.md] 이 파일에 따라 도와줘',
      { app },
    );

    expect(context.systemPrompt).toContain(
      '[File: 제품문서/고객 입장에서의 제품/데모 및 제품 기획.md]',
    );
    expect(context.systemPrompt).toContain(
      '[Reference File: 제품문서/고객 입장에서의 제품/제품 개념 정리.md]',
    );
    expect(context.systemPrompt).toContain('제품 개념 참조 내용');
    expect(context.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'reference',
          name: reference.path,
          status: 'attached',
        }),
      ]),
    );
  });

  it('참조 문서가 컨텍스트 예산 때문에 잘리면 partial attachment로 표시한다', async () => {
    const source = createFile('제품문서/데모 및 제품 기획.md', '[[제품 개념 정리]]', 1000);
    const reference = createFile('제품문서/제품 개념 정리.md', '참조 내용이 매우 깁니다.', 1000);
    const app = createApp(
      new Map([
        [source.path, source],
        [reference.path, reference],
      ]),
    );

    const context = await buildChatContext('@[제품문서/데모 및 제품 기획.md] 질문', {
      app,
      maxContextChars: 42,
    });

    expect(context.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'reference',
          name: reference.path,
          status: 'partial',
        }),
      ]),
    );
  });
});

describe('buildChatContext UX reason metadata', () => {
  it('server-only mentions skip auto RAG with an explicit reason', async () => {
    const app = createApp(new Map());
    const context = await buildChatContext('@web search latest docs', {
      app,
      mcpRegistry: createMcpRegistry('web'),
    });

    const autoSearchAttachment = context.attachments.find(
      (attachment) => attachment.id === 'rag:auto',
    );
    expect(context.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'rag:auto',
          type: 'rag',
          status: 'missing',
          autoSearchReason: 'server-only',
        }),
        expect.objectContaining({
          id: 'mcp:web',
          type: 'mcp-server',
          status: 'attached',
        }),
      ]),
    );
    expect(typeof autoSearchAttachment?.detail).toBe('string');
  });

  it('folder mention exposes max-files as the partial attachment reason', async () => {
    const folder = createFolder('docs');
    const first = createFile('docs/a.md', 'first', 1000);
    const second = createFile('docs/b.md', 'second', 1000);
    const app = createApp(
      new Map([
        [first.path, first],
        [second.path, second],
      ]),
      new Map([[folder.path, folder]]),
    );

    const context = await buildChatContext('@[docs] summarize', {
      app,
      maxFolderFiles: 1,
    });

    const folderAttachment = context.attachments.find(
      (attachment) => attachment.type === 'folder' && attachment.name === 'docs',
    );
    expect(folderAttachment).toEqual(
      expect.objectContaining({
        type: 'folder',
        name: 'docs',
        status: 'partial',
        filteredCount: 1,
        folderLimitReason: 'max-files',
      }),
    );
    expect(typeof folderAttachment?.detail).toBe('string');
  });

  it('folder mention은 RAG가 인덱싱하는 txt 파일도 첨부한다', async () => {
    const folder = createFolder('research');
    const textFile = createFile('research/lecture.txt', 'Research lecture', 1000, 'txt');
    const app = createApp(new Map([[textFile.path, textFile]]), new Map([[folder.path, folder]]));

    const context = await buildChatContext('@research 요약', { app });

    expect(context.citations).toEqual([
      expect.objectContaining({ filePath: 'research/lecture.txt', status: 'verified' }),
    ]);
    expect(context.attachments).toEqual([
      expect.objectContaining({ id: 'folder:research', status: 'attached', fileCount: 1 }),
    ]);
  });

  it('folder mention exposes budget as the partial attachment reason', async () => {
    const folder = createFolder('docs');
    const first = createFile(
      'docs/a.md',
      'This document is intentionally longer than the budget.',
      1000,
    );
    const app = createApp(new Map([[first.path, first]]), new Map([[folder.path, folder]]));

    const context = await buildChatContext('@[docs] summarize', {
      app,
      maxContextChars: 12,
    });

    const folderAttachment = context.attachments.find(
      (attachment) => attachment.type === 'folder' && attachment.name === 'docs',
    );
    expect(folderAttachment).toEqual(
      expect.objectContaining({
        type: 'folder',
        name: 'docs',
        status: 'partial',
        folderLimitReason: 'budget',
      }),
    );
    expect(typeof folderAttachment?.detail).toBe('string');
  });

  it('folder mention exposes read errors as the partial attachment reason', async () => {
    const folder = createFolder('docs');
    const unreadable = createFile('docs/a.md', 'unreadable', 1000);
    const readable = createFile('docs/b.md', 'readable', 1000);
    const app = createApp(
      new Map([
        [unreadable.path, unreadable],
        [readable.path, readable],
      ]),
      new Map([[folder.path, folder]]),
      new Set([unreadable.path]),
    );
    const readBinary = app.vault.readBinary.bind(app.vault);
    let policyRead = true;
    app.vault.readBinary = (file) => {
      if (file.path === unreadable.path && policyRead) {
        policyRead = false;
        return Promise.resolve(new TextEncoder().encode('unreadable').buffer);
      }
      return readBinary(file);
    };

    const context = await buildChatContext('@[docs] summarize', {
      app,
      // 후보 확인 후 본문 읽기에서 실패하는 상황을 검증합니다.
      candidatePaths: new Set([unreadable.path, readable.path]),
    });

    const folderAttachment = context.attachments.find(
      (attachment) => attachment.type === 'folder' && attachment.name === 'docs',
    );
    expect(folderAttachment).toEqual(
      expect.objectContaining({
        type: 'folder',
        name: 'docs',
        status: 'partial',
        folderLimitReason: 'read-error',
      }),
    );
    expect(typeof folderAttachment?.detail).toBe('string');
  });
});



function createFile(
  path: string,
  content: string,
  mtime: number,
  extension = 'md',
): TFile & { content: string } {
  return Object.assign(Object.create(TFile.prototype), {
    path,
    name: path.split('/').pop() ?? path,
    basename: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
    extension,
    content,
    stat: {
      ctime: mtime,
      mtime,
      size: content.length,
    },
  }) as TFile & { content: string };
}

function createFolder(path: string): TFolder & { path: string } {
  return Object.assign(Object.create(TFolder.prototype), {
    path,
    name: path.split('/').pop() ?? path,
  }) as TFolder & { path: string };
}

function createApp(
  files: Map<string, TFile & { content: string }>,
  folders = new Map<string, TFolder & { path: string }>(),
  readErrors = new Set<string>(),
  tagMetadata = new Map<
    string,
    { tags?: { tag: string }[]; frontmatter?: Record<string, unknown> }
  >(),
): App {
  return {
    workspace: { getActiveFile: () => null, iterateAllLeaves: () => undefined },
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path) ?? folders.get(path) ?? null,
      readBinary: (file: TFile & { content: string }) =>
        readErrors.has(file.path)
          ? Promise.reject(new Error(`read failed: ${file.path}`))
          : Promise.resolve(new TextEncoder().encode(file.content).buffer),
      getMarkdownFiles: () => [...files.values()],
      getFiles: () => [...files.values()],
    },
    metadataCache: {
      getFileCache: (file: TFile) => tagMetadata.get(file.path) ?? null,
      getFirstLinkpathDest: (linkpath: string, sourcePath: string) => {
        const sourceFolder = sourcePath.split('/').slice(0, -1).join('/');
        const candidates = [
          linkpath,
          linkpath.endsWith('.md') ? linkpath : `${linkpath}.md`,
          sourceFolder ? `${sourceFolder}/${linkpath}` : linkpath,
          sourceFolder && !linkpath.endsWith('.md') ? `${sourceFolder}/${linkpath}.md` : '',
        ].filter(Boolean);
        for (const candidate of candidates) {
          const file = files.get(candidate);
          if (file) return file;
        }
        return null;
      },
    },
  } as unknown as App;
}

function createMcpRegistry(...serverNames: string[]): MCPRegistry {
  return {
    getEnabledServers: () => serverNames.map((name) => ({ name })),
    getClient: (name: string) =>
      serverNames.includes(name)
        ? {
            listTools: () => Promise.resolve([]),
          }
        : null,
  } as unknown as MCPRegistry;
}
