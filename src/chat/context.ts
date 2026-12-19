import { TFile, TFolder, type App } from 'obsidian';
import { t } from '../i18n';
import type { MCPRegistry } from '../mcp/registry';
import { readSourceText } from '../core/source-access';
import {
  planChatContextMentionsRust,
  planTagMentionsRust,
  planChatEvidenceRust,
  planFolderLexicalEvidenceIndicesRust,
  planFolderMentionFilesRust,
  planImplicitFolderQueryPathsRust,
  planModelContextRust,
  type RustAutoSearchReason,
  type RustContextSourceInput,
} from '../core/rust-core';
import type { ContextAttachment, FolderLimitReason, SourceCitation } from './types';
import { createContextBudget, type ContextBlock } from './context-budget';
import { createContextBudgetSnapshot } from './context-composer';
import { expandReferencedVaultFiles } from './context-expansion';
import { parseMentions, type MentionResolver } from './mention-parser';
import { appLogger } from '../utils/logger';
import { selectByRustIndices } from '../utils/rust-index-plan';
import { isSearchIndexableFile } from '../utils/vault';
import { captureWorkspaceMentionFiles, type WorkspaceMentionFiles } from './workspace-mentions';
import { collectTagMentionFiles, resolveTagMentionFiles } from './tag-mentions';
export {
  parseMentions,
  shouldUseAutoSearchForMentions,
  type MentionResolver,
  type ParsedMention,
} from './mention-parser';

export interface ContextBuildResult {
  vaultSearchEnabled?: boolean;
  searchQueries?: readonly string[];
  scoringQuestion?: string;
  preparedMcpServerNames?: string[];
  pluginDocumentationFailure?: string;
  systemPrompt: string | null;
  attachments: ContextAttachment[];
  citations: SourceCitation[];
  warnings: string[];
  contextBudgetSnapshot?: import('./types').ContextBudgetSnapshot;
}

interface BuildContextOptions {
  app: App;
  signal?: AbortSignal;
  workspaceFiles?: WorkspaceMentionFiles;
  candidatePaths?: ReadonlySet<string>;
  /** 사용자가 직접 지정한 파일을 읽을 수 있는지 확인합니다(확장자 제외는 허용). */
  isExplicitReadAllowed?: (file: TFile) => Promise<boolean>;
  mcpRegistry?: MCPRegistry | null;
  maxFolderFiles?: number;
  maxContextChars?: number;
  maxReferenceFiles?: number;
  queryExpander?: (
    question: string,
  ) =>
    | string
    | { query: string; variants: string[] }
    | Promise<string | { query: string; variants: string[] }>;
  /** 활성 도구 루프가 후보 검색·읽기를 맡을 때 비싼 암시적 폴더 전체 선별을 건너뜁니다. */
  deferImplicitFolderEvidenceToTools?: boolean;
  /** 플러그인 전용 생성에서는 명시한 자료만 읽고 자동 검색을 하지 않습니다. */
  explicitContextOnly?: boolean;
  enableVaultSearch?: boolean;
  /** 후속 엔진 검토에서 같은 질의 계획을 한 번만 실행합니다. */
  deferAutoSearchToReview?: boolean;
}

const DEFAULT_MAX_FOLDER_FILES = 12;
const DEFAULT_MAX_CONTEXT_CHARS = planModelContextRust({})?.evidenceChars ?? 0;
const DEFAULT_MAX_REFERENCE_FILES = 6;
function getVaultContextRules(): string {
  return [
    t('contextRuleNoSourceOutsideVault'),
    t('contextRuleSeparateSuggestions'),
    t('contextRuleNoEvidence'),
  ].join('\n');
}

interface AppendedEvidence {
  complete: boolean;
  actualChars: number;
  sourceIds: string[];
}

type AppendEvidence = (
  source: RustContextSourceInput,
  prefix: string,
  label: string,
  remainingSources?: number,
) => AppendedEvidence;

export async function buildChatContext(
  question: string,
  options: BuildContextOptions,
): Promise<ContextBuildResult> {
  const maxFolderFiles = options.maxFolderFiles ?? DEFAULT_MAX_FOLDER_FILES;
  const maxContextChars = options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
  const maxReferenceFiles = options.maxReferenceFiles ?? DEFAULT_MAX_REFERENCE_FILES;
  const budget = createContextBudget(maxContextChars);
  const attachments: ContextAttachment[] = [];
  const citations: SourceCitation[] = [];
  const attachedPaths = new Set<string>();
  const warnings: string[] = [];
  const resolver = createAppMentionResolver(
    options.app,
    options.mcpRegistry,
    options.workspaceFiles,
  );
  const mentions = parseMentions(question, resolver);
  const mentionPlan = planChatContextMentionsRust(mentions.map((mention) => mention.type)) ?? {
    fileIndices: [],
    folderIndices: [],
    tagIndices: [],
    serverIndices: [],
    useAutoSearch: false,
    autoSearchReason: 'disabled',
  };
  // 명시 태그는 해당 문서의 원문을 첨부하며 전체 볼트 RAG로 범위를 넓히지 않는다.
  const shouldUseAutoSearch = mentionPlan.useAutoSearch && options.explicitContextOnly !== true;
  const expansion =
    options.queryExpander &&
    options.explicitContextOnly !== true &&
    (shouldUseAutoSearch || mentionPlan.folderIndices.length > 0)
      ? await Promise.resolve(options.queryExpander(question)).catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') throw error;
          return question;
        })
      : question;
  const queryPlan = typeof expansion === 'string' ? { query: expansion, variants: [] } : expansion;
  const queries = [queryPlan.query, ...queryPlan.variants];
  const expandedQuery = queryPlan.variants[0] ?? queryPlan.query;

  const appendBlock = (block: ContextBlock): boolean => {
    return budget.append({
      ...block,
      text: `${budget.getBlocks().length > 0 ? '\n\n---\n\n' : ''}${block.text}`,
    });
  };
  const appendEvidence: AppendEvidence = (source, prefix, label, remainingSources = 1) => {
    const plan = planChatEvidenceRust({
      question: expandedQuery,
      source,
      sourceId: `${prefix}-${citations.length + 1}`,
      label,
      remainingSources,
      maxChars: budget.getRemainingChars(),
    });
    const sourceIds: string[] = [];
    const before = budget.getRemainingChars();
    for (const block of plan?.blocks ?? []) {
      if (!appendBlock({ text: block.text })) break;
      const citation = plan?.citations.find((item) => item.id === block.sourceId);
      if (citation) {
        citations.push(citation);
        sourceIds.push(citation.id);
        attachedPaths.add(citation.filePath);
      }
    }
    return {
      complete: plan?.complete === true && sourceIds.length === plan.sourceIds.length,
      actualChars: before - budget.getRemainingChars(),
      sourceIds,
    };
  };

  const explicitFiles = selectByRustIndices(mentions, mentionPlan.fileIndices, { dedupe: true });
  const explicitFolders = selectByRustIndices(mentions, mentionPlan.folderIndices, {
    dedupe: true,
  });
  const explicitTags = selectByRustIndices(mentions, mentionPlan.tagIndices, { dedupe: true });
  const fileResults: Array<{ file: TFile; content: string }> = [];
  const requestedPaths = new Set<string>();
  for (const [index, mention] of explicitFiles.entries()) {
    if (requestedPaths.has(mention.name)) continue;
    requestedPaths.add(mention.name);
    const fileResult = await appendFileMention(
      mention.name,
      options.app,
      appendEvidence,
      attachments,
      options.candidatePaths,
      explicitFiles.length - index + explicitFolders.length + explicitTags.length,
      options.isExplicitReadAllowed,
    );
    if (!fileResult) continue;
    fileResults.push(fileResult);
  }

  for (const [index, mention] of explicitFolders.entries()) {
    await appendFolderMention(
      mention.name,
      options.app,
      appendEvidence,
      attachments,
      maxFolderFiles,
      options.candidatePaths,
      expandedQuery,
      explicitFolders.length - index - 1,
      options.deferImplicitFolderEvidenceToTools,
    );
  }

  for (const [index, mention] of explicitTags.entries()) {
    await appendTagMention(
      mention.name,
      options,
      appendEvidence,
      attachments,
      citations,
      attachedPaths,
      maxFolderFiles,
      explicitTags.length - index - 1,
    );
  }

  for (const fileResult of options.explicitContextOnly ? [] : fileResults) {
    const expansion = await expandReferencedVaultFiles(
      fileResult.file,
      fileResult.content,
      options.app,
      maxReferenceFiles,
      options.candidatePaths,
    );
    warnings.push(...expansion.warnings);
    for (const reference of expansion.references) {
      if (attachedPaths.has(reference.file.path)) continue;
      appendReferenceFile(reference.file, reference.content, appendEvidence, attachments);
      attachedPaths.add(reference.file.path);
    }
  }

  const explicitFolderPaths = new Set(
    selectByRustIndices(mentions, mentionPlan.folderIndices, { dedupe: true }).map(
      (mention) => mention.name,
    ),
  );
  const implicitFolderPaths =
    shouldUseAutoSearch && options.deferImplicitFolderEvidenceToTools !== true
      ? (
          planImplicitFolderQueryPathsRust(question, collectTopLevelFolderPaths(options.app)) ?? []
        ).filter((path) => !explicitFolderPaths.has(path))
      : [];
  if (implicitFolderPaths.length > 0) {
    for (const folderPath of implicitFolderPaths) {
      await appendImplicitFolderEvidence(
        folderPath,
        expandedQuery,
        options.app,
        appendEvidence,
        attachments,
        Math.min(3, maxFolderFiles),
        options.candidatePaths,
      );
    }
  }
  const hasImplicitFolderEvidence = attachments.some(
    (attachment) =>
      attachment.id.startsWith('folder:auto:') && (attachment.sourceIds?.length ?? 0) > 0,
  );

  const deferredFolder = attachments.some((attachment) => attachment.scopeOnly);
  if (
    shouldUseAutoSearch &&
    options.deferAutoSearchToReview &&
    !hasImplicitFolderEvidence &&
    !deferredFolder &&
    mentionPlan.tagIndices.length === 0
  ) {
    attachments.push({
      id: 'rag:auto',
      type: 'rag',
      name: 'auto',
      label: t('contextAutoSearchTitle'),
      status: 'missing',
      detail: formatAutoSearchReason(mentionPlan.autoSearchReason),
      reason: t('contextAutoSearchTitle'),
      autoSearchReason: mentionPlan.autoSearchReason,
    });
  }

  if (
    !shouldUseAutoSearch &&
    mentionPlan.autoSearchReason === 'server-only' &&
    mentionPlan.tagIndices.length === 0
  ) {
    attachments.push({
      id: 'rag:auto',
      type: 'rag',
      name: 'auto',
      label: t('contextAutoSearchTitle'),
      status: 'missing',
      detail: formatAutoSearchReason(mentionPlan.autoSearchReason),
      reason: t('contextAutoSearchTitle'),
      autoSearchReason: mentionPlan.autoSearchReason,
    });
  }

  for (const mention of selectByRustIndices(mentions, mentionPlan.serverIndices, {
    dedupe: true,
  })) {
    await appendServerMention(mention.name, options.mcpRegistry, appendBlock, attachments);
  }

  const contextText = budget
    .getBlocks()
    .map((block) => block.text)
    .filter(Boolean)
    .join('');
  const warningText = warnings.length > 0 ? `\n\n[Context Warnings]\n${warnings.join('\n')}` : '';
  const scopeText = explicitFolders.length
    ? t('contextFolderScopePrompt', {
        paths: JSON.stringify(explicitFolders.map((folder) => folder.name)),
      })
    : '';
  const tagScopeText = explicitTags.length
    ? t('contextTagScopePrompt', { tags: JSON.stringify(explicitTags.map((tag) => tag.name)) })
    : '';
  return {
    vaultSearchEnabled: shouldUseAutoSearch && options.enableVaultSearch !== false,
    searchQueries: queries,
    scoringQuestion: expandedQuery,
    systemPrompt:
      [
        scopeText,
        tagScopeText,
        contextText
          ? `[Vault Context Rules]\n${getVaultContextRules()}\n\n[Vault Context]\n${contextText}${warningText}`
          : warningText.trim(),
      ]
        .filter(Boolean)
        .join('\n\n') || null,
    attachments,
    citations,
    warnings,
    contextBudgetSnapshot: createContextBudgetSnapshot({
      maxChars: maxContextChars,
      usedChars: maxContextChars - budget.getRemainingChars(),
      attachments,
      citations,
    }),
  };
}

async function appendImplicitFolderEvidence(
  folderPath: string,
  expandedQuery: string,
  app: App,
  appendEvidence: AppendEvidence,
  attachments: ContextAttachment[],
  topK: number,
  candidatePaths?: ReadonlySet<string>,
): Promise<void> {
  const prefix = `${folderPath}/`;
  const folderFiles = app.vault
    .getFiles()
    .filter(
      (file) => file.path.startsWith(prefix) && (!candidatePaths || candidatePaths.has(file.path)),
    );
  const indexableFlags = await Promise.all(
    folderFiles.map((file) => isSearchIndexableFile(app.vault, file)),
  );
  const indexableFiles = folderFiles.filter((_file, index) => indexableFlags[index] === true);
  const readable = (
    await Promise.all(
      indexableFiles.map(async (file) => {
        try {
          return { file, content: (await readSourceText(app.vault, file)).text };
        } catch {
          return null;
        }
      }),
    )
  ).filter((item): item is { file: TFile; content: string } => item !== null);
  const selected = selectByRustIndices(
    readable,
    planFolderLexicalEvidenceIndicesRust(
      expandedQuery,
      readable.map(({ file, content }) => `${file.path}\n${content}`),
      topK,
      'any',
    ) ?? undefined,
    { dedupe: true },
  );
  const sourceIds: string[] = [];
  let attachedChars = 0;
  let partial = false;

  for (const [index, { file, content }] of selected.entries()) {
    const result = appendEvidence(
      { filePath: file.path, text: content },
      'folder-auto',
      'Automatically selected vault file',
      selected.length - index,
    );
    sourceIds.push(...result.sourceIds);
    attachedChars += result.actualChars;
    partial ||= !result.complete;
  }

  attachments.push({
    id: `folder:auto:${folderPath}`,
    type: 'folder',
    name: folderPath,
    label: t('contextImplicitFolderDetail', { name: folderPath, count: sourceIds.length }),
    status: partial ? 'partial' : sourceIds.length === 0 ? 'missing' : 'attached',
    detail:
      sourceIds.length === 0
        ? t('contextImplicitFolderNoMatch', { name: folderPath })
        : t('contextImplicitFolderReason', { name: folderPath }),
    reason: t('contextAutoSearchTitle'),
    estimatedChars: selected.reduce((total, item) => total + item.content.length, 0),
    actualChars: attachedChars,
    excluded: partial && sourceIds.length === 0,
    fileCount: sourceIds.length,
    filteredCount: Math.max(0, indexableFiles.length - selected.length),
    sourceIds,
    folderLimitReason: partial ? 'budget' : undefined,
  });
}

function collectTopLevelFolderPaths(app: App): string[] {
  const folders = new Set<string>();
  for (const file of app.vault.getFiles()) {
    const topLevel = file.path.split('/')[0]?.trim();
    if (topLevel && file.path.includes('/')) folders.add(topLevel);
  }
  return [...folders].sort();
}

export function createAppMentionResolver(
  app: App,
  registry?: MCPRegistry | null,
  workspaceFiles?: WorkspaceMentionFiles,
): MentionResolver {
  return {
    workspaceFiles: workspaceFiles ?? captureWorkspaceMentionFiles(app),
    tagFiles: (tag) => resolveTagMentionFiles(app, tag),
    isServer: (name: string) =>
      registry ? registry.getEnabledServers().some((server) => server.name === name) : false,
    isFile: (name: string) => app.vault.getAbstractFileByPath(name) instanceof TFile,
    isFolder: (name: string) => app.vault.getAbstractFileByPath(name) instanceof TFolder,
    resolveLink: (target: string) => {
      // Obsidian 링크는 파일만 해석하므로 폴더는 `[[폴더/]]` 꼬리 슬래시로 구분합니다.
      const folderPath = target.replace(/\/+$/, '');
      if (folderPath !== target) {
        const folder = app.vault.getAbstractFileByPath(folderPath);
        return folder instanceof TFolder ? { type: 'folder', path: folder.path } : null;
      }
      const file = app.metadataCache.getFirstLinkpathDest(target, '');
      return file instanceof TFile ? { type: 'file', path: file.path } : null;
    },
  };
}

function formatAutoSearchReason(reason: RustAutoSearchReason): string {
  switch (reason) {
    case 'server-only':
      return t('contextAutoSearchReasonServerOnly');
    case 'server-and-vault':
      return t('contextAutoSearchReasonServerAndVault');
    case 'vault-mention':
      return t('contextAutoSearchReasonVaultMention');
    case 'no-mentions':
      return t('contextAutoSearchReasonNoMentions');
    case 'implicit':
      return t('contextAutoSearchReasonImplicit');
    case 'disabled':
      return t('contextAutoSearchReasonDisabled');
  }
}

/** 파일 mention을 붙이지 못한 이유를 남기는 chip을 만든다. */
function createMissingFileAttachment(path: string, detail: string): ContextAttachment {
  return { id: `file:${path}`, type: 'file', name: path, label: path, status: 'missing', detail };
}

async function appendFileMention(
  path: string,
  app: App,
  appendEvidence: AppendEvidence,
  attachments: ContextAttachment[],
  candidatePaths?: ReadonlySet<string>,
  remainingSources = 1,
  isExplicitReadAllowed?: (file: TFile) => Promise<boolean>,
): Promise<{ file: TFile; content: string } | null> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) {
    attachments.push(createMissingFileAttachment(path, t('fileNotFoundError', { path })));
    return null;
  }
  const outsideCandidateScope = candidatePaths !== undefined && !candidatePaths.has(file.path);
  if (
    outsideCandidateScope &&
    !(isExplicitReadAllowed !== undefined && (await isExplicitReadAllowed(file)))
  ) {
    attachments.push(createMissingFileAttachment(path, t('fileUnreadableError', { path })));
    return null;
  }

  try {
    const content = (await readSourceText(app.vault, file)).text;
    const result = appendEvidence(
      { filePath: file.path, text: content },
      'file',
      'File',
      remainingSources,
    );
    attachments.push({
      id: `file:${file.path}`,
      type: 'file',
      name: file.path,
      label: file.path,
      status: result.complete ? 'attached' : 'partial',
      detail: result.complete ? undefined : t('contextPartialBudget'),
      reason: t('chatFileMentionChip', { name: file.path }),
      estimatedChars: content.length,
      actualChars: result.actualChars,
      pinned: true,
      sourceIds: result.sourceIds,
      excluded: result.sourceIds.length === 0,
    });
    return { file, content };
  } catch (err) {
    appLogger.warn('File context attachment failed.', {
      source: 'chat.context',
      data: { path },
      error: err,
    });
    attachments.push({
      id: `file:${path}`,
      type: 'file',
      name: path,
      label: path,
      status: 'error',
      detail: stringifyError(err),
    });
    return null;
  }
}

function appendReferenceFile(
  file: TFile,
  content: string,
  appendEvidence: AppendEvidence,
  attachments: ContextAttachment[],
): void {
  const result = appendEvidence(
    { filePath: file.path, text: content },
    'reference',
    'Reference File',
  );
  attachments.push({
    id: `reference:${file.path}`,
    type: 'reference',
    name: file.path,
    label: file.path,
    status: result.complete ? 'attached' : 'partial',
    detail: result.complete ? undefined : t('contextPartialBudget'),
    reason: t('chatFileMentionChip', { name: file.path }),
    estimatedChars: content.length,
    actualChars: result.actualChars,
    sourceIds: result.sourceIds,
    excluded: result.sourceIds.length === 0,
  });
}

async function appendTagMention(
  tag: string,
  options: BuildContextOptions,
  appendEvidence: AppendEvidence,
  attachments: ContextAttachment[],
  citations: SourceCitation[],
  attachedPaths: ReadonlySet<string>,
  maxFiles: number,
  remainingTags: number,
): Promise<void> {
  const snapshot = collectTagMentionFiles(options.app);
  const allMatches = planTagMentionsRust(snapshot.tags, tag);
  const matches = selectByRustIndices(
    snapshot.files.map((file, index) => ({ file, tags: snapshot.tags[index] ?? [] })),
    allMatches?.fileIndices,
    { dedupe: true },
  );
  const eligible = await Promise.all(
    matches.map(
      async ({ file }) =>
        (!options.candidatePaths || options.candidatePaths.has(file.path)) &&
        (await isSearchIndexableFile(options.app.vault, file)),
    ),
  );
  const files = matches.filter((_file, index) => eligible[index]);
  const plan = planTagMentionsRust(
    files.map((row) => row.tags),
    tag,
    maxFiles,
  );
  const selected = selectByRustIndices(files, plan?.fileIndices, { dedupe: true });
  const fileAttachments: ContextAttachment[] = [];
  const sourceIds: string[] = [];
  for (const [index, { file }] of selected.entries()) {
    if (attachedPaths.has(file.path)) {
      sourceIds.push(
        ...citations
          .filter((citation) => citation.filePath === file.path)
          .map((citation) => citation.id),
      );
      continue;
    }
    await appendFileMention(
      file.path,
      options.app,
      appendEvidence,
      fileAttachments,
      options.candidatePaths,
      selected.length - index + remainingTags,
      options.isExplicitReadAllowed,
    );
  }
  sourceIds.push(...fileAttachments.flatMap((attachment) => attachment.sourceIds ?? []));
  const partial =
    (plan?.matchedCount ?? 0) > selected.length ||
    fileAttachments.some((attachment) => attachment.status !== 'attached');
  attachments.push({
    id: `tag:${tag}`,
    type: 'tag',
    name: tag,
    label: `@${tag}`,
    status: partial ? 'partial' : sourceIds.length ? 'attached' : 'missing',
    reason: t('chatTagMentionCount', { count: files.length }),
    detail: partial
      ? t('chatTagMentionPartial', { total: files.length, count: maxFiles })
      : files.length
        ? undefined
        : t('chatTagMentionEmpty'),
    fileCount: selected.length,
    filteredCount: files.length - selected.length,
    sourceIds,
    actualChars: fileAttachments.reduce(
      (sum, attachment) => sum + (attachment.actualChars ?? 0),
      0,
    ),
    excluded: sourceIds.length === 0,
  });
}

async function appendFolderMention(
  path: string,
  app: App,
  appendEvidence: AppendEvidence,
  attachments: ContextAttachment[],
  maxFolderFiles: number,
  candidatePaths?: ReadonlySet<string>,
  question = '',
  remainingFolders = 0,
  deferEvidenceToTools = false,
): Promise<void> {
  const folder = app.vault.getAbstractFileByPath(path);
  if (!(folder instanceof TFolder)) {
    attachments.push({
      id: `folder:${path}`,
      type: 'folder',
      name: path,
      label: path,
      status: 'missing',
      detail: t('contextFolderNotFound'),
    });
    return;
  }

  const folderPrefix = `${path}/`;
  const folderFiles = app.vault
    .getFiles()
    .filter(
      (file) =>
        file.path.startsWith(folderPrefix) && (!candidatePaths || candidatePaths.has(file.path)),
    );
  const indexableFlags = await Promise.all(
    folderFiles.map((file) => isSearchIndexableFile(app.vault, file)),
  );
  const indexableFiles = folderFiles.filter((_file, index) => indexableFlags[index] === true);
  const filePlan = planFolderMentionFilesRust(
    path,
    indexableFiles.map((file) => file.path),
    maxFolderFiles,
  );
  if (filePlan?.partial && deferEvidenceToTools) {
    attachments.push({
      id: `folder:${path}`,
      type: 'folder',
      name: path,
      label: path,
      status: 'attached',
      scopeOnly: true,
      reason: t('contextFolderSearchScope'),
      detail: t('contextFolderSearchScopeDetail', { count: indexableFiles.length }),
      fileCount: indexableFiles.length,
      filteredCount: 0,
      sourceIds: [],
      actualChars: 0,
      excluded: false,
    });
    return;
  }
  let files = selectByRustIndices(indexableFiles, filePlan?.indices, { dedupe: true });
  // 작은 폴더는 그대로 첨부하고, 제한된 폴더는 기존 검색으로 질문에 맞는 원문을 우선합니다.
  if (filePlan?.partial && question) {
    {
      const samples: string[] = [];
      for (let offset = 0; offset < indexableFiles.length; offset += 8) {
        samples.push(
          ...(await Promise.all(
            indexableFiles.slice(offset, offset + 8).map(
              async (file) =>
                `${file.path}\n${await readSourceText(app.vault, file)
                  .then((source) => source.text)
                  .catch(() => '')}`,
            ),
          )),
        );
      }
      const indices =
        planFolderLexicalEvidenceIndicesRust(question, samples, maxFolderFiles, 'any') ?? [];
      if (indices.length > 0)
        files = selectByRustIndices(indexableFiles, indices, { dedupe: true });
    }
  }
  const sourceIds: string[] = [];
  let partial = filePlan?.partial ?? false;
  let folderLimitReason: FolderLimitReason | undefined =
    filePlan?.limitReason === 'max-files' ? 'max-files' : undefined;
  let readErrorCount = 0;
  let actualChars = 0;

  for (const [index, file] of files.entries()) {
    try {
      const content = (await readSourceText(app.vault, file)).text;
      const result = appendEvidence(
        { filePath: file.path, text: content },
        'folder',
        'Folder File',
        files.length - index + remainingFolders + (filePlan?.partial ? 5 : 0),
      );
      sourceIds.push(...result.sourceIds);
      actualChars += result.actualChars;
      if (!result.complete) {
        partial = true;
        folderLimitReason = 'budget';
      }
    } catch {
      partial = true;
      readErrorCount += 1;
      folderLimitReason = 'read-error';
    }
  }

  attachments.push({
    id: `folder:${path}`,
    type: 'folder',
    name: path,
    label: path,
    status: partial ? 'partial' : sourceIds.length === 0 ? 'missing' : 'attached',
    detail: partial
      ? formatFolderPartialDetail(folderLimitReason, maxFolderFiles, readErrorCount)
      : undefined,
    reason: t('chatFolderMentionChip', { name: path }),
    fileCount: files.length,
    filteredCount: filePlan?.matchedCount ? Math.max(0, filePlan.matchedCount - files.length) : 0,
    sourceIds,
    actualChars,
    excluded: sourceIds.length === 0,
    folderLimitReason,
  });
}

function formatFolderPartialDetail(
  reason: FolderLimitReason | undefined,
  maxFolderFiles: number,
  readErrorCount: number,
): string {
  switch (reason) {
    case 'max-files':
      return t('contextFolderPartialMaxFiles', { count: maxFolderFiles });
    case 'budget':
      return t('contextFolderPartialBudget');
    case 'read-error':
      return t('contextFolderPartialReadError', { count: readErrorCount });
    default:
      return t('contextFolderAttachedLimited', { count: maxFolderFiles });
  }
}

async function appendServerMention(
  name: string,
  registry: MCPRegistry | null | undefined,
  appendBlock: (block: ContextBlock) => boolean,
  attachments: ContextAttachment[],
): Promise<void> {
  const client = registry?.getClient(name);
  if (!client) {
    attachments.push({
      id: `mcp:${name}`,
      type: 'mcp-server',
      name,
      label: name,
      status: 'missing',
      detail: t('contextMcpDisconnected'),
    });
    return;
  }

  try {
    const tools = await client.listTools();
    const toolList = tools
      .map((tool) => {
        const schemaJson = JSON.stringify(tool.inputSchema ?? {});
        return `- ${tool.name}: ${tool.description ?? ''}\n  Parameters schema: ${schemaJson}`;
      })
      .join('\n');
    const attachedFully = appendBlock({
      text: t('contextMcpServerBlock', {
        name,
        tools: toolList || t('contextMcpNoTools'),
      }),
    });
    attachments.push({
      id: `mcp:${name}`,
      type: 'mcp-server',
      name,
      label: name,
      status: attachedFully ? 'attached' : 'partial',
      detail: attachedFully ? undefined : t('contextPartialBudget'),
      reason: t('mcpMentionServers'),
      estimatedChars: toolList.length,
      actualChars: toolList.length,
    });
  } catch (err) {
    appLogger.warn('MCP context attachment failed.', {
      source: 'chat.context',
      data: { server: name },
      error: err,
    });
    attachments.push({
      id: `mcp:${name}`,
      type: 'mcp-server',
      name,
      label: name,
      status: 'error',
      detail: stringifyError(err),
    });
  }
}

function stringifyError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
