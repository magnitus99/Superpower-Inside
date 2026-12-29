import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import {
  buildUnreadableReport,
  createUnreadableReportFile,
  getUnreadableReasonLabel,
  sortUnreadableDocuments,
} from './unreadable-report';

afterEach(() => setLanguage('ko'));

describe('읽을 수 없는 파일 이유 라벨', () => {
  it.each([
    'binary',
    'corrupt',
    'empty',
    'memory-budget',
    'xml-token-budget',
    'too-large',
    'invalid-text',
    'ambiguous-encoding',
    'corrupt-encoding',
    'frontmatter-unreadable',
    'frontmatter-unavailable',
    'encrypted',
    'unsupported',
    'invalid-source',
    'invalid-pdf-wire',
    'source-policy-unverified',
    'probe-unavailable',
    'index-failed',
    'index-merge-failed',
    'invalid-preparation',
    'time-budget',
  ])('내부 코드 %s를 사람이 읽는 라벨로 바꾸고 코드를 그대로 노출하지 않는다', (code) => {
    for (const lang of ['ko', 'en'] as const) {
      setLanguage(lang);
      const label = getUnreadableReasonLabel(code);
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).not.toBe(code);
      expect(label).not.toContain('-');
    }
  });

  it('알 수 없는 코드는 무난한 기본 라벨로 처리하고 대소문자를 구분하지 않는다', () => {
    expect(getUnreadableReasonLabel('SYNTHETIC-NEW-CODE')).toBe(t('unreadableReasonUnknown'));
    expect(getUnreadableReasonLabel('  Binary  ')).toBe(t('unreadableReasonBinary'));
    setLanguage('en');
    expect(getUnreadableReasonLabel('synthetic-new-code')).toBe('Unreadable');
  });
});

describe('색인하지 못한 파일 Markdown 보고서', () => {
  it.each(['ko', 'en'] as const)('원문 없이 경로와 이유 라벨만 정렬해 만든다 (%s)', (lang) => {
    setLanguage(lang);
    const documents = [
      { path: 'Unknown/weird.md', reason: 'brand-new-code' },
      { path: 'Archive/corrupt.md', reason: 'corrupt' },
      { path: 'Notes/`quoted`.md', reason: 'binary' },
      { path: 'Archive/another.md', reason: 'corrupt' },
    ];
    const report = buildUnreadableReport(documents);
    expect(report).toContain(`# ${t('unreadableReportTitle', { count: 4 })}`);
    expect(report).toContain(t('unreadableReportIntro'));
    expect(report).toContain(`## ${t('unreadableReportSummaryHeading')}`);
    expect(report).toContain(
      `- ${t('unreadableReportReasonCount', {
        label: t('unreadableReasonCorrupt'),
        count: 2,
      })}`,
    );
    expect(report).toContain(`## ${t('unreadableReportListHeading')}`);
    expect(report).toContain(t('unreadableReasonBinary'));
    expect(report).toContain(t('unreadableReasonUnknown'));
    expect(report).not.toContain('brand-new-code');
    expect(report).toContain('``Notes/`quoted`.md``');
    const first = report.indexOf('Archive/another.md');
    const second = report.indexOf('Archive/corrupt.md');
    const third = report.indexOf('Notes/');
    const fourth = report.indexOf('Unknown/weird.md');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(third);
    expect(third).toBeLessThan(fourth);
  });

  it('경로의 백틱을 안전하게 감싸고 입력에 섞인 민감값은 출력하지 않는다', () => {
    const documents = [
      {
        path: '`leading-backtick.md',
        reason: 'encrypted',
        content: 'synthetic-private-content',
      },
      { path: 'Notes/plain.md', reason: 'binary', content: 'synthetic-secret-token' },
    ];
    const report = buildUnreadableReport(documents);
    expect(report).toContain('- `` `leading-backtick.md `` — ' + t('unreadableReasonEncrypted'));
    expect(report).not.toContain('synthetic-private-content');
    expect(report).not.toContain('synthetic-secret-token');
    expect(sortUnreadableDocuments(documents).map((item) => item.path)).toEqual([
      'Notes/plain.md',
      '`leading-backtick.md',
    ]);
  });
});

describe('색인하지 못한 파일 보고서 파일 생성', () => {
  function createVault(existing: readonly string[] = []) {
    const paths = new Set(existing);
    const created: { path: string; data: string }[] = [];
    const vault = {
      getAbstractFileByPath: (path: string) => (paths.has(path) ? { path } : null),
      create: (path: string, data: string) => {
        paths.add(path);
        created.push({ path, data });
        return Promise.resolve({ path });
      },
    };
    return { vault, paths, created };
  }

  it('볼트 루트에 고유한 이름으로 만들고 같은 이름이 있으면 덮어쓰지 않는다', async () => {
    const documents = [
      { path: 'Synthetic/Broken.md', reason: 'corrupt' },
      { path: 'Synthetic/Photo.png', reason: 'binary' },
    ];
    const base = t('unreadableReportFileName', { count: 2 });
    const { vault, created } = createVault();
    const first = await createUnreadableReportFile(vault, documents);
    expect(first.path).toBe(`${base}.md`);
    expect(created[0]).toEqual({
      path: `${base}.md`,
      data: buildUnreadableReport(documents),
    });

    const colliding = createVault([`${base}.md`, `${base} (2).md`]);
    const second = await createUnreadableReportFile(colliding.vault, documents);
    expect(second.path).toBe(`${base} (3).md`);
    expect(colliding.paths.has(`${base}.md`)).toBe(true);
    expect(colliding.paths.has(`${base} (2).md`)).toBe(true);
    expect(colliding.created[0]?.path).toBe(`${base} (3).md`);
  });

  it('영어에서는 자연스러운 동등 파일 이름을 사용한다', async () => {
    setLanguage('en');
    const { vault } = createVault();
    const result = await createUnreadableReportFile(vault, [
      { path: 'Synthetic/Broken.md', reason: 'corrupt' },
    ]);
    expect(result.path).toBe('Unreadable files 1.md');
  });
});
