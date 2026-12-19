import type { LLMProvider } from '../llm/providers';
import { planQueryExpansionRust, type RustIndexedSearchFacet } from '../core/rust-core';
import { t } from '../i18n';

const MAX_EXPANSION_TERMS_PER_FACET = 8;
const MAX_EXPANSION_TERM_CHARS = 80;
const EXPANSION_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_CHARS = 8_192;
const MAX_CACHED_EXPANSIONS = 64;

export type QueryExpansionMap = Readonly<Record<string, readonly string[]>>;

export interface QueryExpansionScope {
  languageHints: readonly string[];
  documentCount: number;
  documentCounts: Readonly<Record<'latin' | 'hangul' | 'han' | 'other', number>>;
}

const expansionCache = new Map<string, QueryExpansionMap>();

export function clearQueryExpansionCache(): void {
  expansionCache.clear();
}

function expansionCacheKey(
  question: string,
  facets: readonly RustIndexedSearchFacet[],
): string {
  return [
    question.trim(),
    facets.map((facet) => `${facet.id}:${facet.query}:${facet.terms.join(',')}`).join('|'),
  ].join('\u0000');
}

/**
 * 선택된 채팅 모델로 원문 언어 번역어·동의어·관련어를 제안받습니다.
 * 질문 텍스트와 facet 목록만 전송하며 볼트 본문·경로는 포함하지 않습니다.
 * 실패·timeout·형식 오류는 null로 닫고 호출자가 로컬 계획으로 폴백합니다.
 */
export async function expandVaultSearchQuery(options: {
  provider: Pick<LLMProvider, 'streamChat'>;
  question: string;
  facets: readonly RustIndexedSearchFacet[];
  scope?: QueryExpansionScope;
  signal?: AbortSignal;
}): Promise<QueryExpansionMap | null> {
  const facets = options.facets.slice(0, 3).map((facet) => ({
    id: facet.id,
    query: facet.query,
    terms: [...facet.terms],
  }));
  if (facets.length === 0) return null;
  const cacheKey = expansionCacheKey(options.question, options.facets);
  const cached = expansionCache.get(cacheKey);
  if (cached) return cached;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timerHost = globalThis.window ?? globalThis;
  const timer = timerHost.setTimeout(() => controller.abort(), EXPANSION_TIMEOUT_MS);
  let content = '';
  try {
    const scope = options.scope ?? {
      languageHints: [],
      documentCount: 0,
      documentCounts: { latin: 0, hangul: 0, han: 0, other: 0 },
    };
    const messages = [
      { role: 'system' as const, content: t('llmQueryExpansionSystem') },
      {
        role: 'user' as const,
        content: t('llmQueryExpansionUser', {
          question: options.question.slice(0, 4_000),
          facets: JSON.stringify(facets),
          languageHints: scope.languageHints.join(', '),
          documentCounts: JSON.stringify({
            total: scope.documentCount,
            ...scope.documentCounts,
          }),
        }),
      },
    ];
    await options.provider.streamChat(
      messages,
      (chunk) => {
        if (controller.signal.aborted) return;
        content += chunk.content ?? '';
        if (content.length > MAX_RESPONSE_CHARS) content = content.slice(0, MAX_RESPONSE_CHARS);
      },
      0.2,
      undefined,
      { signal: controller.signal, toolChoice: 'none' },
    );
  } catch {
    return null;
  } finally {
    timerHost.clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
  if (options.signal?.aborted) return null;
  const parsed = parseExpansionResponse(content, facets.map((facet) => facet.id));
  if (parsed) {
    expansionCache.set(cacheKey, parsed);
    if (expansionCache.size > MAX_CACHED_EXPANSIONS) {
      const oldest = expansionCache.keys().next().value;
      if (oldest !== undefined) expansionCache.delete(oldest);
    }
  }
  return parsed;
}

/** 모델 응답에서 facet별 확장 검색어를 검증·정제합니다. */
export function parseExpansionResponse(
  response: string,
  facetIds: readonly string[],
): QueryExpansionMap | null {
  const trimmed = stripCodeFence(response.trim());
  const candidate = trimmed.startsWith('{')
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf('{')), trimmed.lastIndexOf('}') + 1);
  if (!candidate || !candidate.startsWith('{') || !candidate.endsWith('}')) return null;
  const validated = planQueryExpansionRust(facetIds, candidate);
  if (validated !== undefined) {
    if (!validated) return null;
    const result: Record<string, string[]> = {};
    for (const facet of validated) result[facet.id] = [...facet.terms];
    return result;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as { facets?: unknown; terms?: unknown };
  const allowed = new Set(facetIds);
  const result: Record<string, string[]> = {};
  if (Array.isArray(record.facets)) {
    for (const entry of record.facets as unknown[]) {
      if (!entry || typeof entry !== 'object') continue;
      const facet = entry as { id?: unknown; terms?: unknown; translations?: unknown };
      if (typeof facet.id !== 'string' || !allowed.has(facet.id)) continue;
      const rawTerms: unknown[] = [];
      if (Array.isArray(facet.terms)) rawTerms.push(...(facet.terms as unknown[]));
      if (Array.isArray(facet.translations)) {
        rawTerms.push(...(facet.translations as unknown[]));
      }
      const terms = sanitizeTerms(rawTerms);
      if (terms.length > 0) result[facet.id] = terms;
    }
  } else if (Array.isArray(record.terms)) {
    const terms = sanitizeTerms(record.terms as unknown[]);
    if (terms.length > 0) result.question = terms;
  }
  return Object.keys(result).length > 0 ? result : null;
}

function sanitizeTerms(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    let cleaned = '';
    for (const character of value) {
      const code = character.charCodeAt(0);
      cleaned += code < 0x20 || code === 0x7f ? ' ' : character;
    }
    const term = cleaned.trim();
    if (term.length === 0 || term.length > MAX_EXPANSION_TERM_CHARS) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= MAX_EXPANSION_TERMS_PER_FACET) break;
  }
  return result;
}

function stripCodeFence(text: string): string {
  if (!text.startsWith('```')) return text;
  const firstLineEnd = text.indexOf('\n');
  const closing = text.lastIndexOf('```');
  if (firstLineEnd < 0 || closing <= firstLineEnd) return text;
  return text.slice(firstLineEnd + 1, closing).trim();
}
