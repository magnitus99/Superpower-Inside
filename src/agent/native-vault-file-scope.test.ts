import type { App, TFile, Vault } from 'obsidian';
import { describe, expect, it } from 'vitest';
import type { ChatConfig, SearchConfig } from '../settings';
import { SearchNativeVaultFileScope } from './native-vault-file-scope';

const chatConfig: ChatConfig = {
  saveFolder: 'CustomChats',
  defaultModel: '',
  promptLibrary: [],
  mcpToolExecutionPolicy: 'mentioned-auto',
  autoSaveEnabled: true,
  autoSaveDebounceMs: 1000,
  mcpMentionOnly: false,
};

const baseSearchConfig: SearchConfig = {
  excludePaths: ['Archive'],
  excludeExts: ['log'],
  excludeChatFolder: true,
};

describe('RAG 기반 네이티브 Vault 파일 범위', () => {
  it('YAML 제외는 목록·개별 읽기 정책에 즉시 반영되고 제거하면 다시 포함된다', async () => {
    const hidden = createFile('Hidden.md');
    const visible = createFile('Visible.md');
    let content = '---\nsuperpower-inside-exclude: true\n---\nsecret';
    const app = createApp([hidden, visible]);
    app.vault.readBinary = (file) =>
      Promise.resolve(
        new TextEncoder().encode(file.path === hidden.path ? content : 'public').buffer,
      );
    const scope = new SearchNativeVaultFileScope(
      app,
      () => baseSearchConfig,
      () => chatConfig,
    );
    await expect(scope.listCandidateFiles()).resolves.toEqual([visible]);
    await expect(scope.isCandidateFile(hidden)).resolves.toBe(false);
    content = 'public';
    await expect(scope.listCandidateFiles()).resolves.toEqual([hidden, visible]);
    await expect(scope.isCandidateFile(hidden)).resolves.toBe(true);
  });
  it('전체 목록과 단일 파일 판정에 현재 RAG 설정을 동일하게 적용한다', async () => {
    const note = createFile('Notes/Overview.md');
    const source = createFile('src/main.ts');
    const excludedExtension = createFile('Logs/debug.log');
    const sensitive = createFile('secrets.json');
    const archived = createFile('Archive/old.txt');
    const savedChat = createFile('CustomChats/session.md');
    const app = createApp([note, source, excludedExtension, sensitive, archived, savedChat]);
    let searchConfig = baseSearchConfig;
    const scope = new SearchNativeVaultFileScope(
      app,
      () => searchConfig,
      () => chatConfig,
    );

    await expect(scope.listCandidateFiles()).resolves.toEqual([note, source]);
    await expect(scope.isCandidateFile(source)).resolves.toBe(true);
    await expect(scope.isCandidateFile(excludedExtension)).resolves.toBe(false);
    await expect(scope.isCandidateFile(sensitive)).resolves.toBe(false);
    expect(scope.isPathVisible('CustomChats')).toBe(false);
    expect(scope.isPathVisible('.obsidian/plugins/example/data.json')).toBe(false);

    searchConfig = { ...baseSearchConfig, excludeExts: ['log', 'ts'] };

    await expect(scope.listCandidateFiles()).resolves.toEqual([note]);
    await expect(scope.isCandidateFile(source)).resolves.toBe(false);
  });
  it('명시적으로 지정한 파일은 확장자·경로 제외를 건너뛰지 않는다', async () => {
    const note = createFile('Notes/Overview.md');
    const excludedExtension = createFile('Logs/debug.log');
    const excludedPath = createFile('Archive/old.txt');
    const sensitive = createFile('secrets.json');
    const app = createApp([note, excludedExtension, excludedPath, sensitive]);
    const scope = new SearchNativeVaultFileScope(
      app,
      () => baseSearchConfig,
      () => chatConfig,
    );

    await expect(scope.isCandidateFile(excludedExtension)).resolves.toBe(false);
    await expect(scope.isExplicitReadAllowed(excludedExtension)).resolves.toBe(true);
    await expect(scope.isExplicitReadAllowed(note)).resolves.toBe(true);
    await expect(scope.isExplicitReadAllowed(excludedPath)).resolves.toBe(false);
    await expect(scope.isExplicitReadAllowed(sensitive)).resolves.toBe(false);
  });
});

function createFile(path: string): TFile {
  const name = path.split('/').at(-1) ?? path;
  const extension = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  return {
    path,
    name,
    basename: extension ? name.slice(0, -(extension.length + 1)) : name,
    extension,
    stat: { ctime: 1, mtime: 2, size: 16 },
  } as unknown as TFile;
}

function createApp(files: readonly TFile[]): App {
  const vault = {
    configDir: '.obsidian',
    getFiles: () => [...files],
    readBinary: () => Promise.resolve(new TextEncoder().encode('text').buffer),
  } as unknown as Vault;
  return { vault } as unknown as App;
}
