import { TFile, getAllTags, type App } from 'obsidian';
import type { SuperpowerInsideSettings } from '../settings';
import { getSearchMetadataEligibleFiles, getSearchPreparedContentVerdict } from '../utils/vault';
import { createContentHash } from './hash';
import type {
  LexicalIndexCandidate,
  LexicalIndexHost,
  LexicalIndexReadResult,
} from './lexical-index-service';
import { readSourceFileSnapshot } from './source-snapshot';

const FAST_TEXT_EXTENSIONS = new Set([
  'md',
  'markdown',
  'mdx',
  'txt',
  'text',
  'json',
  'jsonc',
  'jsonl',
  'csv',
  'tsv',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'config',
  'cfg',
  'cnf',
  'properties',
  'log',
  'tex',
  'rst',
  'org',
  'mdx',
  'vue',
  'svelte',
  'py',
  'pyi',
  'java',
  'go',
  'rs',
  'rb',
  'erb',
  'php',
  'cs',
  'fs',
  'fsi',
  'fsx',
  'vb',
  'cpp',
  'cxx',
  'cc',
  'c',
  'h',
  'hpp',
  'hxx',
  'm',
  'mm',
  'swift',
  'kt',
  'kts',
  'scala',
  'sbt',
  'groovy',
  'gradle',
  'clj',
  'cljs',
  'cljc',
  'edn',
  'ex',
  'exs',
  'erl',
  'hrl',
  'hs',
  'lhs',
  'ml',
  'mli',
  'r',
  'jl',
  'lua',
  'pl',
  'pm',
  'tcl',
  'awk',
  'sed',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'psm1',
  'psd1',
  'bat',
  'cmd',
  'vbs',
  'sql',
  'zig',
  'nim',
  'v',
  'd',
  'dart',
  'sol',
  'move',
  'cairo',
  'wgsl',
  'glsl',
  'hlsl',
  'vert',
  'frag',
  'shader',
  'asm',
  's',
  'nix',
  'cmake',
  'mk',
  'makefile',
  'kdl',
  'ron',
  'cue',
  'dhall',
  'hcl',
  'tf',
  'tfvars',
  'bicep',
  'mermaid',
  'mmd',
  'puml',
  'plantuml',
  'dot',
  'gv',
  'patch',
  'diff',
  'snapshot',
  'lock',
  'sum',
  'mod',
  'dockerfile',
  'containerfile',
  'gitignore',
  'dockerignore',
  'npmignore',
  'eslintignore',
  'prettierignore',
  'editorconfig',
  'gitattributes',
  'gitmodules',
  'mailmap',
  'nvmrc',
  'browserslistrc',
  'prettierrc',
  'eslintrc',
  'babelrc',
  'stylelintrc',
  'flake8',
  'pylintrc',
  'tpl',
  'template',
  'example',
  'sample',
  'bak',
  'canvas',
  'excalidraw',
  'ipynb',
  'eml',
  'srt',
  'vtt',
]);

/**
 * Obsidian vault 후보 목록과 원문 읽기를 lexical index 서비스에 연결합니다.
 * 텍스트 형식은 빠른 읽기 경로를 쓰고, 추출 문서는 기존 source worker·캐시를 재사용합니다.
 */
export class ObsidianLexicalIndexHost implements LexicalIndexHost {
  constructor(
    private readonly app: App,
    private readonly getSettings: () => Pick<SuperpowerInsideSettings, 'rag' | 'chat'>,
    readonly dbName: string,
  ) {}

  async listCandidates(): Promise<readonly LexicalIndexCandidate[]> {
    if (this.app.workspace && !this.app.workspace.layoutReady) {
      await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(() => resolve()));
    }
    const settings = this.getSettings();
    const candidates: LexicalIndexCandidate[] = [];
    const files = getSearchMetadataEligibleFiles(
      this.app.vault,
      this.app.vault.getFiles(),
      settings.rag,
      settings.chat,
    );
    for (const file of files) {
      candidates.push(this.toCandidate(file));
    }
    return candidates;
  }

  async readText(path: string): Promise<LexicalIndexReadResult> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error('missing-file');
    const settings = this.getSettings();
    if (isFastTextFile(file)) {
      const beforeMtime = file.stat.mtime;
      const beforeSize = file.stat.size;
      const cached = await this.app.vault.cachedRead(file);
      const current = this.app.vault.getAbstractFileByPath(path);
      if (!(current instanceof TFile)) throw new Error('missing-file');
      let text = cached;
      if (current.stat.mtime !== beforeMtime || current.stat.size !== beforeSize) {
        text = await this.app.vault.read(current);
      }
      assertCandidateContent(this.app.vault, current, text, settings);
      return { text, contentHash: createContentHash(text) };
    }
    const snapshot = await readSourceFileSnapshot(this.app.vault, file, { priority: 'background' });
    if (!snapshot) throw new Error('source-unavailable');
    assertCandidateContent(this.app.vault, file, snapshot.content, settings);
    const partial = snapshot.sourceMetadata.completeness?.status === 'partial';
    return {
      text: snapshot.content,
      contentHash: snapshot.revision.contentHash,
      ...(partial ? { status: 'partial' as const } : {}),
    };
  }

  private toCandidate(file: TFile): LexicalIndexCandidate {
    const cache = this.app.metadataCache?.getFileCache?.(file) ?? null;
    const headings = Array.isArray(cache?.headings)
      ? cache.headings.map((heading) => heading.heading).filter((heading) => heading.length > 0)
      : [];
    const tags = cache ? (getAllTags(cache) ?? []).map((tag) => tag.replace(/^#/, '')) : [];
    const frontmatter = cache?.frontmatter;
    return {
      path: file.path,
      mtime: file.stat.mtime,
      size: file.stat.size,
      title: file.basename,
      headings,
      tags,
      aliases: normalizeAliases(frontmatter?.aliases ?? frontmatter?.alias),
      ...(isExtractableDocumentFile(file) ? { deferred: true } : {}),
    };
  }
}

export function isFastTextFile(file: { extension?: string }): boolean {
  return file.extension === '' || FAST_TEXT_EXTENSIONS.has((file.extension ?? '').toLowerCase());
}

const EXTRACTABLE_EXTENSIONS = new Set([
  'pdf',
  'epub',
  'docx',
  'dotx',
  'odt',
  'odp',
  'ods',
  'pptx',
  'potx',
  'ppsx',
  'xlsx',
  'xltx',
  'hwpx',
]);

export function isExtractableDocumentFile(file: { extension?: string }): boolean {
  return EXTRACTABLE_EXTENSIONS.has((file.extension ?? '').toLowerCase());
}

function assertCandidateContent(
  vault: App['vault'],
  file: TFile,
  text: string,
  settings: Pick<SuperpowerInsideSettings, 'rag' | 'chat'>,
): void {
  const verdict = getSearchPreparedContentVerdict(vault, file, text, settings.rag, settings.chat);
  if (verdict.kind === 'candidate') return;
  throw new Error(
    verdict.kind === 'policy-excluded'
      ? 'policy-excluded'
      : (verdict.reason ?? 'source-policy-unverified'),
  );
}

function normalizeAliases(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
