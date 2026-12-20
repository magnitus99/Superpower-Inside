import { t } from '../i18n';
import type { LexicalUnreadableDocument } from './lexical-index-service';

const reasonLabelKeys = {
  binary: 'unreadableReasonBinary',
  corrupt: 'unreadableReasonCorrupt',
  empty: 'unreadableReasonEmpty',
  'memory-budget': 'unreadableReasonMemoryBudget',
  'xml-token-budget': 'unreadableReasonXmlTokenBudget',
  'too-large': 'unreadableReasonTooLarge',
  'invalid-text': 'unreadableReasonInvalidText',
  'ambiguous-encoding': 'unreadableReasonAmbiguousEncoding',
  'corrupt-encoding': 'unreadableReasonCorruptEncoding',
  'frontmatter-unreadable': 'unreadableReasonFrontmatterUnreadable',
  'frontmatter-unavailable': 'unreadableReasonFrontmatterUnavailable',
  encrypted: 'unreadableReasonEncrypted',
  unsupported: 'unreadableReasonUnsupported',
  'invalid-source': 'unreadableReasonInvalidSource',
  'invalid-pdf-wire': 'unreadableReasonInvalidPdf',
  'source-policy-unverified': 'unreadableReasonSourcePolicyUnverified',
  'probe-unavailable': 'unreadableReasonProbeUnavailable',
  'index-failed': 'unreadableReasonIndexFailed',
  'index-merge-failed': 'unreadableReasonIndexMergeFailed',
  'invalid-preparation': 'unreadableReasonInvalidPreparation',
  'time-budget': 'unreadableReasonTimeBudget',
  unreadable: 'unreadableReasonUnknown',
} as const satisfies Record<string, Parameters<typeof t>[0]>;

/** 내부 실패 코드를 사용자가 납득할 짧은 이유 라벨로 매핑합니다. */
export function getUnreadableReasonLabel(reason: string): string {
  const key = reason.trim().toLowerCase();
  const labelKey = (reasonLabelKeys as Record<string, Parameters<typeof t>[0] | undefined>)[key];
  return t(labelKey ?? 'unreadableReasonUnknown');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 파일 목록은 경로 순서로 고정해 같은 입력에서 같은 보고서를 만듭니다. */
export function sortUnreadableDocuments(
  documents: readonly LexicalUnreadableDocument[],
): LexicalUnreadableDocument[] {
  return [...documents].sort(
    (left, right) =>
      compareText(left.path, right.path) || compareText(left.reason ?? '', right.reason ?? ''),
  );
}

function inlineCode(text: string): string {
  const normalized = text.replace(/[\r\n]+/gu, ' ').trim();
  const maxRun = Math.max(0, ...(normalized.match(/`+/gu) ?? []).map((run) => run.length));
  const fence = '`'.repeat(maxRun + 1);
  const pad = normalized.startsWith('`') || normalized.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${normalized}${pad}${fence}`;
}

function reasonSummary(
  documents: readonly LexicalUnreadableDocument[],
): readonly { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const document of documents) {
    const label = getUnreadableReasonLabel(document.reason);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || compareText(left.label, right.label));
}

/** 원문 내용이나 민감값 없이 경로와 이유 라벨만 담은 Markdown 보고서를 만듭니다. */
export function buildUnreadableReport(
  documents: readonly LexicalUnreadableDocument[],
): string {
  const sorted = sortUnreadableDocuments(documents);
  const count = sorted.length;
  const lines: string[] = [
    `# ${t('unreadableReportTitle', { count })}`,
    '',
    t('unreadableReportIntro'),
  ];
  if (count > 0) {
    lines.push('', `## ${t('unreadableReportSummaryHeading')}`, '');
    for (const entry of reasonSummary(sorted)) {
      lines.push(
        `- ${t('unreadableReportReasonCount', { label: entry.label, count: entry.count })}`,
      );
    }
    lines.push('', `## ${t('unreadableReportListHeading')}`, '');
    for (const document of sorted) {
      lines.push(`- ${inlineCode(document.path)} — ${getUnreadableReasonLabel(document.reason)}`);
    }
  }
  return lines.join('\n');
}

export interface UnreadableReportVault<TFile> {
  getAbstractFileByPath(path: string): unknown;
  create(path: string, data: string): Promise<TFile>;
}

function reportPathExists(vault: UnreadableReportVault<unknown>, path: string): boolean {
  const existing = vault.getAbstractFileByPath(path);
  return existing !== null && existing !== undefined;
}

function uniqueReportPath(vault: UnreadableReportVault<unknown>, baseName: string): string {
  const first = `${baseName}.md`;
  if (!reportPathExists(vault, first)) return first;
  let attempt = 2;
  let candidate = `${baseName} (${attempt}).md`;
  while (reportPathExists(vault, candidate)) {
    attempt += 1;
    candidate = `${baseName} (${attempt}).md`;
  }
  return candidate;
}

/** 기존 사용자 파일을 덮어쓰지 않도록 충돌 시 접미사를 붙여 볼트 루트에 보고서를 만듭니다. */
export async function createUnreadableReportFile<TFile>(
  vault: UnreadableReportVault<TFile>,
  documents: readonly LexicalUnreadableDocument[],
): Promise<{ file: TFile; path: string }> {
  const baseName = t('unreadableReportFileName', { count: documents.length });
  const path = uniqueReportPath(vault, baseName);
  const content = buildUnreadableReport(documents);
  const file = await vault.create(path, content);
  return { file, path };
}
