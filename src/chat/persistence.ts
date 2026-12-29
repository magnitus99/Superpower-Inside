import { TFile, type FileManager, type Vault } from 'obsidian';
import { t } from '../i18n';
import type { ChatMessage } from '../llm/providers';
import {
  boundMatchInventory,
  fitMatchInventoryWithinBytes,
  MAX_PERSISTED_MATCH_INVENTORY_BYTES,
} from '../search/match-inventory';
import type {
  ChatMessageWithMeta,
  ChatSession,
  ChatSessionMeta,
  ContextAttachment,
  SourceCitation,
  SourceValidationWarning,
  AssistantQuestion,
  ToolCallRecord,
} from './types';
import { isAutoSearchReason } from './types';
import { appLogger } from '../utils/logger';
import {
  planChatMessagesRust,
  planChatMetaRust,
  planChatSaveMetadataRust,
  planFolderMentionFilesRust,
  type RustChatMessagePlan,
} from '../core/rust-core';
import { selectByRustIndices } from '../utils/rust-index-plan';
import { getToolReinjectionPayload } from './tool-execution';
import {
  buildChatDebugTrace,
  formatChatDebugTraceSection,
  shouldRecordChatTrace,
  type ChatTraceConfigSnapshot,
} from '../debug/chat-trace';
import type { ChatTraceRuntimeSnapshot } from '../debug/chat-trace-runtime';

export type { ChatMessage } from '../llm/providers';

const MESSAGE_PREFIX = 'superpower-inside';
const MESSAGE_COMMENT_OPEN = `<!-- ${MESSAGE_PREFIX}-message`;
const MESSAGE_COMMENT_CLOSE = `<!-- /${MESSAGE_PREFIX}-message -->`;
const ENCODED_BLOCK_ATTR = 'encoding="base64"';
const CHAT_SESSION_SCHEMA_VERSION = 2;
const MAX_PERSISTED_TOOL_RESULT_SUMMARY_CHARS = 1_000;
export const MAX_MESSAGE_META_BYTES = 64 * 1024;
export const CHAT_SESSION_COMPACTION_THRESHOLD_BYTES = 256 * 1024;
const MESSAGE_COMMENT_PATTERN = /<!-- superpower-inside-message\s*\r?\n([\s\S]*?)\r?\n-->/g;

interface MessagePersistMeta {
  id: string;
  schemaVersion: number;
  role: ChatMessage['role'];
  timestamp: number;
  createdAt: string;
  updatedAt: string;
  providerKey?: string;
  providerLabel?: string;
  model?: string;
  status: ChatMessageWithMeta['status'];
  errorMessage?: string;
  toolCalls?: ToolCallRecord[];
  citations?: SourceCitation[];
  sourceWarnings?: SourceValidationWarning[];
  contextAttachments?: ContextAttachment[];
  assistantQuestion?: AssistantQuestion;
  branchOf?: string;
  branchRoot?: string;
  variantOf?: string;
  stopReason?: ChatMessageWithMeta['stopReason'];
  providerCapability?: ChatMessageWithMeta['providerCapability'];
  turnStage?: ChatMessageWithMeta['turnStage'];
  toolRound?: number;
  toolRoundLogs?: ChatMessageWithMeta['toolRoundLogs'];
  contextBudgetSnapshot?: ChatMessageWithMeta['contextBudgetSnapshot'];
  dataBoundarySnapshot?: ChatMessageWithMeta['dataBoundarySnapshot'];
  usageSnapshot?: ChatMessageWithMeta['usageSnapshot'];
  indexedReviewDiagnostics?: ChatMessageWithMeta['indexedReviewDiagnostics'];
  indexedReviewNotice?: string;
  indexedMatchInventory?: ChatMessageWithMeta['indexedMatchInventory'];
  errorKind?: ChatMessageWithMeta['errorKind'];
  errorRetryAt?: string;
  actionHistory?: ChatMessageWithMeta['actionHistory'];
}

interface ParsedFrontmatter {
  body: string;
  values: Record<string, string>;
  raw?: string;
}

export interface SaveChatOptions {
  filePath?: string;
  title?: string;
  /** 켜져 있고 배포 빌드가 아니면 각 답변에 검색·도구·근거 추적을 함께 기록합니다. */
  debugTrace?: {
    enabled: boolean;
    config: ChatTraceConfigSnapshot;
    runtime?: ChatTraceRuntimeSnapshot;
  };
}

/** 답변과 출처를 함께 내보내며 기존 노트는 덮어쓰지 않습니다. */
export async function saveAnswerNote(
  vault: Vault,
  message: ChatMessageWithMeta,
  folder: string,
  title: string,
): Promise<TFile> {
  await ensureFolder(vault, folder);
  const path = await buildUniqueFilename(vault, folder, new Date(), sanitizeFilename(title));
  return vault.create(path, `# ${title}\n\n${formatAnswerNoteContent(message)}\n`);
}

/** 새 노트와 기존 노트 삽입에서 답변·출처·확인 한계를 같은 형식으로 유지합니다. */
export function formatAnswerNoteContent(message: ChatMessageWithMeta): string {
  const lines = [message.content];
  if (message.stopReason === 'cancelled') lines.push('', t('chatGenerationStopped'));
  if (message.sourceWarnings?.length) {
    lines.push('', t('answerNoteLimitations'), '');
    for (const warning of message.sourceWarnings)
      lines.push(`- ${warning.label}: ${warning.detail}`);
  }
  if (message.citations?.length) {
    lines.push('', t('answerNoteSources'), '');
    for (const citation of message.citations) lines.push(formatCitation(citation, true));
  }
  return lines.join('\n');
}

export async function saveChat(
  vault: Vault,
  messages: ChatMessageWithMeta[],
  folderPath: string,
  sessionSystemPrompt?: string,
  options?: SaveChatOptions,
): Promise<TFile> {
  const folder = folderPath.replace(/\/$/, '');
  await ensureFolder(vault, folder);

  const existingFile = options?.filePath ? vault.getAbstractFileByPath(options.filePath) : null;
  const existingContent = existingFile instanceof TFile ? await vault.cachedRead(existingFile) : '';
  const existingFrontmatter = parseFrontmatter(existingContent);
  const now = new Date().toISOString();
  const existingCreated = parseFrontmatterString(existingFrontmatter.values.created);
  const metadataPlan = planChatSaveMetadataRust(
    messages,
    existingCreated ? normalizeDateValue(existingCreated) : undefined,
    options?.title,
    now,
  ) ?? {
    title: '',
    created: now,
    sourceCount: 0,
    provider: undefined,
    model: undefined,
    summary: undefined,
  };
  const created = metadataPlan.created;
  const updated = now;
  const { title, sourceCount, summary } = metadataPlan;
  const provider = metadataPlan.provider;
  const model = metadataPlan.model;

  const fmLines = [
    `title: ${formatFrontmatterValue(title || t('defaultChatTitle'))}`,
    `created: ${formatFrontmatterValue(created)}`,
    `updated: ${formatFrontmatterValue(updated)}`,
    `messages: ${messages.length}`,
    'tags: ["superpower-inside-chat"]',
    'pinned: false',
    `sourceCount: ${sourceCount}`,
  ];
  if (provider) {
    fmLines.push(`provider: ${formatFrontmatterValue(provider)}`);
  }
  if (model) {
    fmLines.push(`model: ${formatFrontmatterValue(model)}`);
    fmLines.push(`lastModel: ${formatFrontmatterValue(model)}`);
  }
  if (summary) {
    fmLines.push(`summary: ${formatFrontmatterValue(summary)}`);
  }
  if (sessionSystemPrompt && sessionSystemPrompt.trim()) {
    fmLines.push(`systemPrompt: ${formatFrontmatterValue(sessionSystemPrompt.trim())}`);
  }

  const frontmatter = `---\n${fmLines.join('\n')}\n---\n\n`;
  const body = [
    '# Chat Session',
    '',
    '## Session Metadata',
    '',
    buildMarkdownTable([
      ['Title', title || t('defaultChatTitle')],
      ['Created', formatDisplayDate(created)],
      ['Updated', formatDisplayDate(updated)],
      ['Messages', String(messages.length)],
      ['Sources', String(sourceCount)],
      ['Provider', provider ?? '-'],
      ['Model', model ?? '-'],
      ['System Prompt', sessionSystemPrompt?.trim() ? 'Configured' : '-'],
      ['Summary', summary || '-'],
    ]),
    ...(sessionSystemPrompt?.trim()
      ? ['', '### System Prompt', '', sessionSystemPrompt.trim()]
      : []),
    '',
    '## Messages',
    '',
    messages
      .map((message, index) =>
        formatMessage(message, index + 1, buildFormatContext(message, messages, index, options)),
      )
      .join('\n\n---\n\n'),
  ].join('\n');

  // 빈 content를 가진 메시지가 있으면 경고
  for (const message of messages) {
    if (
      message.role === 'assistant' &&
      !message.content?.trim() &&
      !message.originalContent?.trim()
    ) {
      appLogger.warn(t('chatSaveEmptyAssistantWarning', { id: message.id }), {
        source: 'chat.persistence',
        data: { messageId: message.id },
      });
    }
  }
  const content = frontmatter + body.trimEnd() + '\n';

  if (existingFile instanceof TFile) {
    if (comparableChatContent(existingContent) === comparableChatContent(content)) {
      return existingFile;
    }
    await vault.modify(existingFile, content);
    return existingFile;
  }

  const filename = await buildUniqueFilename(vault, folder, new Date());
  return vault.create(filename, content);
}

export async function loadChat(vault: Vault, filePath: string): Promise<ChatSession> {
  const file = vault.getAbstractFileByPath(filePath);
  if (!(file instanceof TFile) || file.extension !== 'md') {
    return { messages: [] };
  }

  const content = await vault.cachedRead(file);
  const parsed = parseFrontmatter(content);
  const messages = loadPersistedMessages(parsed.body);
  if (messages.length > 0) {
    return {
      messages,
      systemPrompt: parseFrontmatterString(parsed.values.systemPrompt),
      title: parseFrontmatterString(parsed.values.title),
    };
  }

  return parseLegacyChat(content);
}

export function listChats(vault: Vault, folderPath: string): TFile[] {
  const folder = folderPath.replace(/\/$/, '');
  const markdownFiles = vault.getMarkdownFiles();
  const filePlan = planFolderMentionFilesRust(
    folder,
    markdownFiles.map((file) => file.path),
    markdownFiles.length,
  );
  const files = selectByRustIndices(markdownFiles, filePlan?.indices, { dedupe: true });
  return files;
}

export async function listChatMetasAsync(
  vault: Vault,
  folderPath: string,
): Promise<ChatSessionMeta[]> {
  const files = listChats(vault, folderPath);
  const metas: ChatSessionMeta[] = [];

  for (const file of files) {
    try {
      const content = await vault.cachedRead(file);
      const metaPlan = planChatMetaRust(content, file.basename, file.stat.mtime);
      if (!metaPlan) {
        throw new Error('Invalid chat metadata plan');
      }

      metas.push({
        filePath: file.path,
        ...metaPlan,
      });
    } catch {
      metas.push({
        filePath: file.path,
        title: file.basename,
        created: new Date(file.stat.mtime).toISOString(),
        messageCount: 0,
      });
    }
  }

  metas.sort((a, b) => {
    const dateA = a.updated ?? a.created;
    const dateB = b.updated ?? b.created;
    return dateB.localeCompare(dateA);
  });
  return metas;
}

export async function renameChat(vault: Vault, oldPath: string, newTitle: string): Promise<string> {
  const file = vault.getAbstractFileByPath(oldPath);
  if (!(file instanceof TFile)) throw new Error(t('fileNotFoundError', { path: oldPath }));

  const content = await vault.cachedRead(file);
  const parsed = parseFrontmatter(content);
  let updatedContent: string;

  if (parsed.raw !== undefined) {
    let frontmatter = parsed.raw;
    const titleLine = `title: ${formatFrontmatterValue(newTitle)}`;
    if (/^title:\s*.+$/m.test(frontmatter)) {
      frontmatter = frontmatter.replace(/^title:\s*.+$/m, titleLine);
    } else {
      frontmatter += '\n' + titleLine;
    }
    updatedContent = content.replace(/^---\n[\s\S]*?\n---\n\n?/, `---\n${frontmatter}\n---\n\n`);
  } else {
    const frontmatter = `---\ncreated: ${formatFrontmatterValue(new Date().toISOString())}\nmessages: 0\ntitle: ${formatFrontmatterValue(newTitle)}\n---\n\n`;
    updatedContent = frontmatter + content;
  }

  await vault.modify(file, updatedContent);

  const folder = oldPath.substring(0, oldPath.lastIndexOf('/') + 1);
  const sanitizedName = sanitizeFilename(newTitle).slice(0, 100);
  const newPath = `${folder}${sanitizedName}.md`;

  if (newPath !== oldPath) {
    await vault.rename(file, newPath);
    return newPath;
  }

  return oldPath;
}

export async function deleteChat(
  fileManager: FileManager,
  vault: Vault,
  filePath: string,
): Promise<void> {
  const file = vault.getAbstractFileByPath(filePath);
  if (!file) throw new Error(t('fileNotFoundError', { path: filePath }));
  await fileManager.trashFile(file);
}

function compactToolCallRecord(toolCall: ToolCallRecord): ToolCallRecord {
  const summarySource = [toolCall.resultSummary, toolCall.result, toolCall.normalizedResult].find(
    (value): value is string => value !== undefined && value.trim().length > 0,
  );
  const compacted: ToolCallRecord = {
    id: toolCall.id,
    name: toolCall.name,
    arguments: redactSensitiveText(toolCall.arguments),
    status: toolCall.status,
  };
  if (summarySource !== undefined) {
    compacted.resultSummary = compactToolResultSummary(redactSensitiveText(summarySource));
    compacted.resumePayloadSource = 'resultSummary';
  }
  if (toolCall.serverName !== undefined) compacted.serverName = toolCall.serverName;
  if (toolCall.actualToolName !== undefined) compacted.actualToolName = toolCall.actualToolName;
  if (toolCall.mcpBindingSource !== undefined) {
    compacted.mcpBindingSource = toolCall.mcpBindingSource;
  }
  if (toolCall.approved !== undefined) compacted.approved = toolCall.approved;
  if (toolCall.executionKind !== undefined) compacted.executionKind = toolCall.executionKind;
  if (toolCall.citations !== undefined) compacted.citations = toolCall.citations;
  if (toolCall.thoughtSignature !== undefined) {
    compacted.thoughtSignature = toolCall.thoughtSignature;
  }
  return compacted;
}

function compactToolResultSummary(value: string): string {
  if (value.length <= MAX_PERSISTED_TOOL_RESULT_SUMMARY_CHARS) return value;
  return `${value.slice(0, MAX_PERSISTED_TOOL_RESULT_SUMMARY_CHARS - 1)}…`;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(
      /("(?:api[_-]?key|token|secret|password|authorization)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"[REDACTED]"',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(api[_-]?key|token|secret|password)\b\s*[:=]\s*([^\s,;}]+)/gi, '$1=[REDACTED]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g,
      '[REDACTED]',
    );
}

/** 메시지별 추적 컨텍스트를 만듭니다. 추적이 꺼져 있으면 undefined입니다. */
function buildFormatContext(
  message: ChatMessageWithMeta,
  messages: readonly ChatMessageWithMeta[],
  index: number,
  options?: SaveChatOptions,
): FormatMessageContext | undefined {
  const debugTrace = options?.debugTrace;
  if (!debugTrace || !shouldRecordChatTrace(debugTrace.enabled)) return undefined;
  if (message.role !== 'assistant') return undefined;
  let previousUserMessage: ChatMessageWithMeta | undefined;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = messages[cursor];
    if (candidate?.role === 'user') {
      previousUserMessage = candidate;
      break;
    }
  }
  return {
    previousUserMessage,
    session: { filePath: options?.filePath, title: options?.title },
    trace: { config: debugTrace.config, runtime: debugTrace.runtime },
  };
}

interface FormatMessageContext {
  /** 같은 세션에서 직전 사용자 질의입니다. */
  previousUserMessage?: ChatMessageWithMeta;
  session?: { filePath?: string; title?: string };
  trace?: { config: ChatTraceConfigSnapshot; runtime?: ChatTraceRuntimeSnapshot };
}

function formatMessage(
  message: ChatMessageWithMeta,
  index: number,
  context?: FormatMessageContext,
): string {
  const toolCalls = message.toolCalls?.map(compactToolCallRecord);
  const meta: MessagePersistMeta = {
    id: message.id,
    schemaVersion: CHAT_SESSION_SCHEMA_VERSION,
    role: message.role,
    timestamp: message.timestamp,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
    providerKey: message.providerKey,
    providerLabel: message.providerLabel,
    model: message.model,
    status: message.status,
    toolCalls,
    citations: message.citations,
    sourceWarnings: message.sourceWarnings,
    contextAttachments: message.contextAttachments,
    assistantQuestion: message.assistantQuestion,
    branchOf: message.branchOf,
    branchRoot: message.branchRoot,
    variantOf: message.variantOf,
    stopReason: message.stopReason,
    providerCapability: message.providerCapability,
    turnStage: message.turnStage,
    toolRound: message.toolRound,
    toolRoundLogs: message.toolRoundLogs,
    contextBudgetSnapshot: message.contextBudgetSnapshot,
    dataBoundarySnapshot: message.dataBoundarySnapshot,
    usageSnapshot: message.usageSnapshot,
    indexedReviewDiagnostics: message.indexedReviewDiagnostics,
    indexedReviewNotice: message.indexedReviewNotice,
    indexedMatchInventory: message.indexedMatchInventory,
    errorKind: message.errorKind,
    errorRetryAt: message.errorRetryAt,
    actionHistory: message.actionHistory,
  };
  const lines = [
    `${MESSAGE_COMMENT_OPEN}`,
    serializeMessageMeta(meta),
    '-->',
    `### ${index}. ${formatRoleLabel(message.role)}`,
    '',
    '#### Metadata',
    '',
    buildMarkdownTable([
      ['Message ID', message.id],
      ['Role', formatRoleLabel(message.role)],
      ['Created', formatDisplayDate(message.createdAt)],
      ['Updated', formatDisplayDate(message.updatedAt)],
      ['Provider', message.providerLabel ?? message.providerKey ?? '-'],
      ['Model', message.model ?? '-'],
      ['Status', message.status],
      ['Stop Reason', message.stopReason ?? '-'],
      ['Sources', String(message.citations?.length ?? 0)],
      ['Error', message.errorMessage ?? '-'],
    ]),
  ];

  if (message.role === 'assistant') {
    if (message.reasoning) {
      lines.push('', '#### Reasoning', '', ...formatNamedBlock('reasoning', message.reasoning));
    }
    if (toolCalls && toolCalls.length > 0) {
      lines.push('', '#### Tool Calls', '');
      for (const toolCall of toolCalls) {
        lines.push(formatToolCall(toolCall));
      }
    }
    if (message.citations && message.citations.length > 0) {
      lines.push('', '#### Sources', '');
      for (const citation of message.citations) {
        lines.push(formatCitation(citation));
      }
    }
    lines.push('', '#### Answer', '');
  } else if (message.role === 'tool') {
    lines.push('', '#### Tool Result', '');
  } else {
    lines.push('', '#### Content', '');
  }

  // 원본 content 보존: classifyAssistantResponse 등으로 인해 content가 비었을 때 복원
  const contentToSave = message.content || message.originalContent || '';
  lines.push(...formatNamedBlock('content', contentToSave));

  if (message.errorMessage) {
    lines.push('', '#### Error', '', ...formatNamedBlock('error', message.errorMessage));
  }

  if (message.role === 'assistant' && context?.trace) {
    lines.push(
      ...formatChatDebugTraceSection(
        buildChatDebugTrace({
          message,
          previousUserMessage: context.previousUserMessage,
          config: context.trace.config,
          session: context.session,
          runtime: context.trace.runtime,
        }),
      ),
    );
  }

  lines.push(MESSAGE_COMMENT_CLOSE);
  return lines.join('\n');
}

function comparableChatContent(content: string): string {
  return content
    .replace(/^updated: .*$/m, 'updated: <timestamp>')
    .replace(/^\| Updated \|.*\|$/m, '| Updated | <timestamp> |');
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function serializeMessageMeta(meta: MessagePersistMeta): string {
  const inventory = meta.indexedMatchInventory;
  if (inventory) {
    for (const cap of [8, 4, 2, 1, 0]) {
      const bounded = boundMatchInventory(inventory, cap);
      const serialized = JSON.stringify({ ...meta, indexedMatchInventory: bounded });
      if (utf8ByteLength(serialized) <= MAX_MESSAGE_META_BYTES) return serialized;
    }
    const rest = { ...meta };
    delete rest.indexedMatchInventory;
    delete rest.indexedReviewDiagnostics;
    const serialized = JSON.stringify(rest);
    if (utf8ByteLength(serialized) <= MAX_MESSAGE_META_BYTES) return serialized;
  }
  const serialized = JSON.stringify(meta);
  if (utf8ByteLength(serialized) <= MAX_MESSAGE_META_BYTES) return serialized;
  const withoutDiagnostics = { ...meta };
  delete withoutDiagnostics.indexedReviewDiagnostics;
  return JSON.stringify(withoutDiagnostics);
}

/**
 * 플러그인이 저장한 메시지 메타 주석만 압축·정규화합니다.
 * 본문·출처 섹션·프런트매터·손상된 메타는 그대로 보존하며 더 작아질 때만 교체합니다.
 */
export function normalizeChatSessionContent(content: string): { content: string; changed: boolean } {
  let changed = false;
  const next = content.replace(
    MESSAGE_COMMENT_PATTERN,
    (block: string, rawJson: string): string => {
      try {
        const meta = JSON.parse(rawJson) as MessagePersistMeta;
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return block;
        if (meta.indexedMatchInventory) {
          meta.indexedMatchInventory = fitMatchInventoryWithinBytes(
            meta.indexedMatchInventory,
            MAX_PERSISTED_MATCH_INVENTORY_BYTES,
          );
        }
        const compacted = `${MESSAGE_COMMENT_OPEN}\n${serializeMessageMeta(meta)}\n-->`;
        if (compacted.length >= block.length) return block;
        changed = true;
        return compacted;
      } catch {
        return block;
      }
    },
  );
  return changed ? { content: next, changed: true } : { content, changed: false };
}

export interface ChatSessionCompactionOptions {
  thresholdBytes?: number;
  isPathOpen?: (filePath: string) => boolean;
}

export interface ChatSessionCompactionResult {
  compacted: number;
  skipped: number;
  failed: number;
}

/** 비대해진 기존 채팅 세션 메타를 한 번 정규화합니다. 실패한 파일은 원본을 유지합니다. */
export async function compactOversizedChatSessions(
  vault: Vault,
  folderPath: string,
  options: ChatSessionCompactionOptions = {},
): Promise<ChatSessionCompactionResult> {
  const threshold = options.thresholdBytes ?? CHAT_SESSION_COMPACTION_THRESHOLD_BYTES;
  const result: ChatSessionCompactionResult = { compacted: 0, skipped: 0, failed: 0 };
  for (const file of listChats(vault, folderPath)) {
    if (file.stat.size < threshold || options.isPathOpen?.(file.path)) {
      result.skipped += 1;
      continue;
    }
    try {
      const content = await vault.cachedRead(file);
      if (!content.includes(MESSAGE_COMMENT_OPEN)) {
        result.skipped += 1;
        continue;
      }
      const normalized = normalizeChatSessionContent(content);
      if (!normalized.changed) {
        result.skipped += 1;
        continue;
      }
      await vault.modify(file, normalized.content);
      result.compacted += 1;
    } catch (error) {
      result.failed += 1;
      appLogger.warn('Chat session metadata compaction failed.', {
        source: 'chat.persistence',
        error,
      });
    }
  }
  return result;
}

function formatToolCall(toolCall: ToolCallRecord): string {
  const MAX_RESULT_SIZE = 10_000;
  const argsBlock = toolCall.arguments
    ? `\n\n**Arguments**\n\n\`\`\`json\n${toolCall.arguments}\n\`\`\``
    : '';
  const rawResult = toolCall.resultSummary ?? toolCall.result ?? null;
  let resultBlock = null;
  if (rawResult !== null) {
    if (rawResult.length > MAX_RESULT_SIZE) {
      resultBlock = `\n\n**Result** (${t('toolResultTruncatedLabel')})\n\n\`\`\`markdown\n${rawResult.slice(0, MAX_RESULT_SIZE)}...\n\`\`\``;
    } else {
      resultBlock = `\n\n**Result**\n\n\`\`\`markdown\n${rawResult}\n\`\`\``;
    }
  }
  const approval = toolCall.approved === false ? t('toolApprovalPendingSuffix') : '';
  const server = toolCall.serverName ? ` @ ${toolCall.serverName}` : '';
  return `##### Tool: ${toolCall.name}${server} [${toolCall.status}]${approval}${argsBlock}${resultBlock ?? ''}\n`;
}

function formatCitation(citation: SourceCitation, linked = false): string {
  const location = [
    linked
      ? `[[${citation.filePath}${citation.heading ? `#${citation.heading}` : ''}]]`
      : citation.filePath,
    !linked && citation.heading ? `# ${citation.heading}` : '',
    citation.line !== undefined ? `line ${citation.line}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const score = citation.score !== undefined ? ` — score ${citation.score.toFixed(3)}` : '';
  const status = citation.status ? ` — ${citation.status}` : '';
  const detail = citation.detail ? ` — ${citation.detail}` : '';
  return `- **${citation.id}** ${location}${score}${status}${detail}\n  ${citation.preview.replace(/\n/g, ' ')}`;
}

function loadPersistedMessages(body: string): ChatMessageWithMeta[] {
  const now = new Date();
  const plans =
    planChatMessagesRust(body, now.getTime(), now.toISOString(), '[decoding failed]') ?? [];
  return plans.map(chatMessageFromRustPlan);
}

function chatMessageFromRustPlan(plan: RustChatMessagePlan): ChatMessageWithMeta {
  const toolCalls = restoreCompactToolResumePayloads(
    plan.toolCalls as ToolCallRecord[] | undefined,
  );
  return {
    id: plan.id,
    schemaVersion: plan.schemaVersion,
    role: plan.role,
    content: plan.content,
    timestamp: plan.timestamp,
    createdAt: normalizeDateValue(plan.createdAt),
    updatedAt: normalizeDateValue(plan.updatedAt),
    providerKey: plan.providerKey,
    providerLabel: plan.providerLabel,
    model: plan.model,
    status: plan.status,
    errorMessage: plan.errorMessage,
    reasoning: plan.reasoning,
    toolCalls,
    citations: plan.citations as SourceCitation[] | undefined,
    sourceWarnings: plan.sourceWarnings as SourceValidationWarning[] | undefined,
    contextAttachments: restoreContextAttachments(plan.contextAttachments),
    assistantQuestion: plan.assistantQuestion as AssistantQuestion | undefined,
    branchOf: plan.branchOf,
    branchRoot: plan.branchRoot,
    variantOf: plan.variantOf,
    stopReason: plan.stopReason as ChatMessageWithMeta['stopReason'],
    providerCapability: plan.providerCapability as ChatMessageWithMeta['providerCapability'],
    turnStage: plan.turnStage as ChatMessageWithMeta['turnStage'],
    toolRound: plan.toolRound,
    toolRoundLogs: plan.toolRoundLogs as ChatMessageWithMeta['toolRoundLogs'],
    contextBudgetSnapshot:
      plan.contextBudgetSnapshot as ChatMessageWithMeta['contextBudgetSnapshot'],
    dataBoundarySnapshot: plan.dataBoundarySnapshot as ChatMessageWithMeta['dataBoundarySnapshot'],
    usageSnapshot: plan.usageSnapshot,
    indexedReviewDiagnostics:
      plan.indexedReviewDiagnostics as ChatMessageWithMeta['indexedReviewDiagnostics'],
    indexedReviewNotice: plan.indexedReviewNotice,
    indexedMatchInventory: boundMatchInventory(plan.indexedMatchInventory),
    errorKind: plan.errorKind as ChatMessageWithMeta['errorKind'],
    errorRetryAt: plan.errorRetryAt,
    actionHistory: plan.actionHistory as ChatMessageWithMeta['actionHistory'],
  };
}

function restoreContextAttachments(raw: unknown): ContextAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry as ContextAttachment;
    }
    const { autoRagReason, ...rest } = entry as Record<string, unknown>;
    if (rest.autoSearchReason === undefined && isAutoSearchReason(autoRagReason)) {
      return { ...rest, autoSearchReason: autoRagReason } as unknown as ContextAttachment;
    }
    return rest as unknown as ContextAttachment;
  });
}

function restoreCompactToolResumePayloads(
  toolCalls: ToolCallRecord[] | undefined,
): ToolCallRecord[] | undefined {
  if (
    !toolCalls?.some((toolCall) => toolCall.status === 'running' && toolCall.approved === false)
  ) {
    return toolCalls;
  }
  return toolCalls.map((toolCall) => {
    if (
      (toolCall.status !== 'success' && toolCall.status !== 'error') ||
      toolCall.normalizedResult !== undefined ||
      toolCall.result !== undefined
    ) {
      return toolCall;
    }
    const providerPayload = getToolReinjectionPayload(toolCall);
    return providerPayload === undefined
      ? toolCall
      : { ...toolCall, normalizedResult: providerPayload };
  });
}

function parseLegacyChat(content: string): ChatSession {
  const parsed = parseFrontmatter(content);
  const body = parsed.body;
  const sections = body.split(/\n---\n?/);
  const messages: ChatMessageWithMeta[] = [];
  const now = new Date().toISOString();

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^##\s*(User|Assistant|System|Tool)\n\n?([\s\S]*)$/);
    if (!match) continue;

    const roleMap: Record<string, ChatMessage['role']> = {
      User: 'user',
      Assistant: 'assistant',
      System: 'system',
      Tool: 'tool',
    };
    const role = roleMap[match[1]] ?? 'assistant';
    const sectionBody = match[2];
    let reasoning: string | undefined;
    let answerContent = sectionBody;
    let toolCalls: ToolCallRecord[] | undefined;

    if (role === 'assistant') {
      const thinkingMatch = sectionBody.match(
        /^### Thinking\n\n([\s\S]*?)(?=\n### (?:Tool Calls|Answer))/,
      );
      const toolCallsMatch = sectionBody.match(/\n### Tool Calls\n\n([\s\S]*?)(?=\n### Answer)/);
      const answerMatch = sectionBody.match(/\n### Answer\n\n([\s\S]*)$/);
      if (thinkingMatch) reasoning = thinkingMatch[1].trim();
      if (toolCallsMatch) toolCalls = parseLegacyToolCalls(toolCallsMatch[1], messages.length);
      if (answerMatch) answerContent = answerMatch[1].trim();
    }

    messages.push({
      id: `msg-${Date.now()}-${messages.length}`,
      role,
      content: answerContent.trim(),
      timestamp: Date.now(),
      createdAt: now,
      updatedAt: now,
      status: 'complete',
      reasoning,
      toolCalls,
    });
  }

  return {
    messages,
    systemPrompt: parseFrontmatterString(parsed.values.systemPrompt),
    title: parseFrontmatterString(parsed.values.title),
  };
}

function parseLegacyToolCalls(raw: string, messageIndex: number): ToolCallRecord[] {
  const toolCalls: ToolCallRecord[] = [];
  const toolBlocks = raw.split(/\n#### Tool: /).filter((section) => section.trim());
  for (const toolBlock of toolBlocks) {
    const nameMatch = toolBlock.match(/^([^[]+)\s*\[(running|success|error)\]/);
    const name = nameMatch ? nameMatch[1].trim() : toolBlock.split('\n')[0].trim();
    const status = nameMatch ? (nameMatch[2] as ToolCallRecord['status']) : 'success';
    const argsMatch = toolBlock.match(/```json\n([\s\S]*?)```/);
    const resultMatch = toolBlock.match(/\*\*Result:\*\*\n```\n([\s\S]*?)```/);
    toolCalls.push({
      id: `tc-${messageIndex}-${toolCalls.length}`,
      name,
      arguments: argsMatch ? argsMatch[1].trim() : '',
      result: resultMatch ? resultMatch[1].trim() : undefined,
      status,
    });
  }
  return toolCalls;
}

function parseFrontmatter(content: string): ParsedFrontmatter {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n\n?/);
  if (!fmMatch) return { body: content, values: {} };

  const values: Record<string, string> = {};
  for (const line of fmMatch[1].split('\n')) {
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    values[match[1].trim()] = match[2].trim();
  }
  return {
    raw: fmMatch[1],
    values,
    body: content.replace(/^---\n[\s\S]*?\n---\n\n?/, ''),
  };
}

function parseFrontmatterString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === 'string' ? parsed : String(parsed);
  } catch {
    return value.trim();
  }
}

function formatNamedBlock(name: string, value: string): string[] {
  return [
    `<!-- ${MESSAGE_PREFIX}-${name}-start ${ENCODED_BLOCK_ATTR} -->`,
    encodeTextBlock(value),
    `<!-- ${MESSAGE_PREFIX}-${name}-end -->`,
  ];
}

function encodeTextBlock(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function formatRoleLabel(role: ChatMessage['role']): string {
  const labels: Record<ChatMessage['role'], string> = {
    system: 'System',
    user: 'User',
    assistant: 'Assistant',
    tool: 'Tool',
  };
  return labels[role];
}

function buildMarkdownTable(rows: Array<[string, string]>): string {
  return [
    '| Field | Value |',
    '| --- | --- |',
    ...rows.map(([field, value]) => `| ${escapeTableCell(field)} | ${escapeTableCell(value)} |`),
  ].join('\n');
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function formatFrontmatterValue(value: string): string {
  return JSON.stringify(value);
}

function formatDateForFilename(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

async function buildUniqueFilename(
  vault: Vault,
  folder: string,
  date: Date,
  name?: string,
): Promise<string> {
  const baseName = name ?? formatDateForFilename(date);
  const prefix = folder ? `${folder}/` : '';
  let candidate = `${prefix}${baseName}.md`;
  let index = 2;
  while (await vault.adapter.exists(candidate)) {
    candidate = `${prefix}${baseName}-${index}.md`;
    index++;
  }
  return candidate;
}

async function ensureFolder(vault: Vault, folder: string): Promise<void> {
  if (!folder || (await vault.adapter.exists(folder))) return;
  const parts = folder.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!(await vault.adapter.exists(current))) {
      await vault.createFolder(current);
    }
  }
}

function sanitizeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_') || 'chat-session';
}

function normalizeDateValue(value: string): string {
  const numeric = Number(value);
  if (!Number.isNaN(numeric) && value.trim() !== '') {
    return new Date(numeric).toISOString();
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) {
    return date.toISOString();
  }
  return value;
}

function formatDisplayDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
