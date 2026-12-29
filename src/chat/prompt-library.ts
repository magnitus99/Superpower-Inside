import { t } from '../i18n';
import type { SuperpowerInsideSettings } from '../settings';

export type PromptLibrarySource = 'default' | 'user' | 'generated';

export interface PromptLibraryEntry {
  id: string;
  title: string;
  description?: string;
  content: string;
  source: PromptLibrarySource;
  model?: string;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_OBSIDIAN_PROMPT_ID = 'default-obsidian-knowledge-work';

const LEGACY_BUILTIN_DEFAULT_PROMPTS = [
  { hash: 'f8ef435e', length: 747 },
  { hash: '4bd094cf', length: 1571 },
] as const;

function promptFingerprint(value: string): { hash: string; length: number } {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return { hash: (hash >>> 0).toString(16), length: value.length };
}

function isLegacyBuiltinDefaultPrompt(value: string): boolean {
  const normalized = value.trim().replace(/\r\n/g, '\n');
  const fingerprint = promptFingerprint(normalized);
  return LEGACY_BUILTIN_DEFAULT_PROMPTS.some(
    (entry) => entry.hash === fingerprint.hash && entry.length === fingerprint.length,
  );
}

export function createDefaultPromptEntry(now = new Date().toISOString()): PromptLibraryEntry {
  return {
    id: DEFAULT_OBSIDIAN_PROMPT_ID,
    title: t('promptDefaultTitle'),
    description: t('promptDefaultDescription'),
    content: '',
    source: 'default',
    createdAt: now,
    updatedAt: now,
  };
}

export function createPromptEntry(input: {
  title: string;
  description?: string;
  content: string;
  source: PromptLibrarySource;
  model?: string;
  now?: string;
}): PromptLibraryEntry {
  const now = input.now ?? new Date().toISOString();
  return {
    id: `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: input.title.trim() || t('promptNewSystemPromptTitle'),
    description: input.description?.trim() || undefined,
    content: input.content.trim(),
    source: input.source,
    model: input.model || undefined,
    createdAt: now,
    updatedAt: now,
  };
}

export function normalizePromptLibrary(
  entries: unknown,
  activePromptId: unknown,
  legacySystemPrompt?: string,
): { promptLibrary: PromptLibraryEntry[]; activePromptId: string } {
  const now = new Date().toISOString();
  const normalized: PromptLibraryEntry[] = [];
  const seen = new Set<string>();
  let hasCanonicalPromptState = false;

  const pushEntry = (entry: PromptLibraryEntry): void => {
    if (seen.has(entry.id)) return;
    normalized.push(entry);
    seen.add(entry.id);
  };

  if (Array.isArray(entries)) {
    for (const item of entries) {
      const entry = normalizePromptEntry(item);
      if (!entry) continue;
      hasCanonicalPromptState = true;
      if (entry.id === DEFAULT_OBSIDIAN_PROMPT_ID && entry.source === 'default') {
        pushEntry({
          ...createDefaultPromptEntry(now),
          createdAt: entry.createdAt,
        });
        continue;
      }
      pushEntry(entry);
    }
  }

  if (!seen.has(DEFAULT_OBSIDIAN_PROMPT_ID)) {
    pushEntry(createDefaultPromptEntry(now));
  }

  const legacyPrompt = legacySystemPrompt?.trim();
  let legacyEntryId: string | null = null;
  if (!hasCanonicalPromptState && legacyPrompt && !isLegacyBuiltinDefaultPrompt(legacyPrompt)) {
    legacyEntryId = 'legacy-user-system-prompt';
    pushEntry({
      id: legacyEntryId,
      title: t('promptLegacyTitle'),
      description: t('promptLegacyDescription'),
      content: legacyPrompt,
      source: 'user',
      createdAt: now,
      updatedAt: now,
    });
  }

  const activeId = typeof activePromptId === 'string' ? activePromptId : '';
  const fallbackActiveId =
    legacyEntryId && seen.has(legacyEntryId) ? legacyEntryId : DEFAULT_OBSIDIAN_PROMPT_ID;
  return {
    promptLibrary: normalized,
    activePromptId: seen.has(activeId) ? activeId : fallbackActiveId,
  };
}

export function getActivePromptEntry(settings: SuperpowerInsideSettings): PromptLibraryEntry {
  const normalized = normalizePromptLibrary(
    settings.chat.promptLibrary,
    settings.chat.activePromptId,
    settings.chat.systemPrompt,
  );
  const active =
    normalized.promptLibrary.find((entry) => entry.id === normalized.activePromptId) ??
    normalized.promptLibrary[0];
  return active ?? createDefaultPromptEntry();
}

export function setActivePromptEntry(
  settings: SuperpowerInsideSettings,
  entry: PromptLibraryEntry,
): void {
  settings.chat.activePromptId = entry.id;
  settings.chat.systemPrompt =
    entry.id === DEFAULT_OBSIDIAN_PROMPT_ID && entry.source === 'default' ? '' : entry.content;
}

export function updateActivePromptContent(
  settings: SuperpowerInsideSettings,
  content: string,
  now = new Date().toISOString(),
): void {
  const storedActive = settings.chat.promptLibrary.find(
    (entry) => entry.id === settings.chat.activePromptId,
  );
  const active = storedActive ?? getActivePromptEntry(settings);
  const nextEntry: PromptLibraryEntry = {
    ...active,
    content,
    source: active.source === 'default' ? 'user' : active.source,
    updatedAt: now,
  };
  const existingIndex = settings.chat.promptLibrary.findIndex((entry) => entry.id === active.id);
  if (existingIndex >= 0) {
    settings.chat.promptLibrary[existingIndex] = nextEntry;
  } else {
    settings.chat.promptLibrary = [nextEntry, ...settings.chat.promptLibrary];
  }
  setActivePromptEntry(settings, nextEntry);
}

export function resetActivePromptToDefault(
  settings: SuperpowerInsideSettings,
  now = new Date().toISOString(),
): void {
  settings.chat.promptLibrary = [
    createDefaultPromptEntry(now),
    ...settings.chat.promptLibrary.filter((entry) => entry.id !== DEFAULT_OBSIDIAN_PROMPT_ID),
  ];
  const defaultEntry = settings.chat.promptLibrary[0];
  if (defaultEntry) setActivePromptEntry(settings, defaultEntry);
}

export function getEffectiveSystemPrompt(
  settings: SuperpowerInsideSettings,
  sessionSystemPrompt?: string | null,
): string {
  const sessionPrompt = sessionSystemPrompt?.trim();
  if (sessionPrompt) return sessionPrompt;
  return getActivePromptEntry(settings).content.trim();
}

function normalizePromptEntry(value: unknown): PromptLibraryEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const rawContent = item.content;
  const source = item.source;
  if (!id || !title || typeof rawContent !== 'string') return null;
  const content = rawContent.trim();
  return {
    id,
    title,
    description: typeof item.description === 'string' ? item.description.trim() : undefined,
    content,
    source: source === 'default' || source === 'generated' || source === 'user' ? source : 'user',
    model: typeof item.model === 'string' ? item.model.trim() : undefined,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
  };
}
