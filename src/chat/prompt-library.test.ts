import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OBSIDIAN_PROMPT_ID,
  createDefaultPromptEntry,
  createPromptEntry,
  getEffectiveSystemPrompt,
  normalizePromptLibrary,
  resetActivePromptToDefault,
  setActivePromptEntry,
  updateActivePromptContent,
} from './prompt-library';
import { setLanguage, t } from '../i18n';

afterEach(() => {
  setLanguage('ko');
});

describe('프롬프트 보관함', () => {
  it.each(['ko', 'en'] as const)(
    '%s 컨텍스트 규칙은 추가 조사와 검색 범위의 한계를 보존한다',
    (language) => {
      setLanguage(language);
      expect(t('contextRuleNoEvidence')).toMatch(
        language === 'ko' ? /도구.*범위.*부재/ : /tools.*scope.*absence/i,
      );
      expect(t('contextRuleNoSourceOutsideVault')).toMatch(
        language === 'ko' ? /성공한 도구/ : /successful tool/i,
      );
    },
  );

  it.each(['ko', 'en'] as const)('%s 기본 시스템 프롬프트는 비어 있다', (language) => {
    setLanguage(language);

    expect(getEffectiveSystemPrompt(createSettings({}))).toBe('');
    expect(createDefaultPromptEntry().content).toBe('');
    expect(getEffectiveSystemPrompt(createSettings({ systemPrompt: '' }))).toBe('');
  });

  it('빈 설정에는 시스템 프롬프트를 사용하지 않는 기본 항목을 보강한다', () => {
    const result = normalizePromptLibrary(undefined, undefined, '');

    expect(result.activePromptId).toBe(DEFAULT_OBSIDIAN_PROMPT_ID);
    expect(result.promptLibrary).toHaveLength(1);
    expect(result.promptLibrary[0]).toMatchObject({
      id: DEFAULT_OBSIDIAN_PROMPT_ID,
      source: 'default',
      content: '',
    });
  });

  it('언어 전환 후에도 빈 기본 항목을 현재 UI 언어로 현지화한다', () => {
    setLanguage('ko');
    const storedDefault = createDefaultPromptEntry('2026-05-16T00:00:00.000Z');

    setLanguage('en');
    const result = normalizePromptLibrary(
      [storedDefault],
      DEFAULT_OBSIDIAN_PROMPT_ID,
      storedDefault.content,
    );

    expect(result.promptLibrary[0]).toMatchObject({
      id: DEFAULT_OBSIDIAN_PROMPT_ID,
      source: 'default',
      title: t('promptDefaultTitle'),
      description: t('promptDefaultDescription'),
      content: '',
      createdAt: storedDefault.createdAt,
    });
    expect(
      /[가-힣]/u.test(
        (result.promptLibrary[0]?.title ?? '') + (result.promptLibrary[0]?.description ?? ''),
      ),
    ).toBe(false);
  });

  it('저장된 기본 항목의 예전 내장 프롬프트 본문은 비운다', () => {
    const storedDefault = {
      ...createDefaultPromptEntry('2026-05-16T00:00:00.000Z'),
      content: '예전 내장 기본 프롬프트',
    };
    const result = normalizePromptLibrary(
      [storedDefault],
      DEFAULT_OBSIDIAN_PROMPT_ID,
      storedDefault.content,
    );

    expect(result.promptLibrary[0]).toMatchObject({
      id: DEFAULT_OBSIDIAN_PROMPT_ID,
      source: 'default',
      content: '',
    });
  });

  it('활성 기본 항목은 legacy systemPrompt mirror로 덮이지 않는다', () => {
    const settings = createSettings({
      activePromptId: DEFAULT_OBSIDIAN_PROMPT_ID,
      promptLibrary: [createDefaultPromptEntry()],
      systemPrompt: '예전 미러 프롬프트',
    });

    expect(getEffectiveSystemPrompt(settings, null)).toBe('');
  });

  it('사용자가 편집한 기본 ID 프롬프트는 언어 전환 후에도 보존한다', () => {
    const editedDefault = {
      ...createDefaultPromptEntry('2026-05-16T00:00:00.000Z'),
      title: 'My vault policy',
      content: 'Always cite my notes.',
      source: 'user' as const,
    };

    setLanguage('en');
    const result = normalizePromptLibrary(
      [editedDefault],
      DEFAULT_OBSIDIAN_PROMPT_ID,
      editedDefault.content,
    );

    expect(result.promptLibrary[0]).toEqual(editedDefault);
  });

  it('기존 systemPrompt를 사용자 프롬프트 항목으로 보존한다', () => {
    const result = normalizePromptLibrary([], undefined, '기존 사용자 프롬프트');

    expect(result.activePromptId).toBe('legacy-user-system-prompt');
    expect(result.promptLibrary.map((entry) => entry.id)).toContain('legacy-user-system-prompt');
    expect(
      result.promptLibrary.find((entry) => entry.id === 'legacy-user-system-prompt')?.content,
    ).toBe('기존 사용자 프롬프트');
  });

  it('canonical 보관함이 있으면 systemPrompt mirror를 새 항목으로 합성하지 않는다', () => {
    const customEntry = {
      id: 'custom',
      title: 'Custom',
      content: '편집한 프롬프트',
      source: 'user' as const,
      createdAt: '2026-05-16T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    };

    const result = normalizePromptLibrary([customEntry], customEntry.id, customEntry.content);

    expect(result.activePromptId).toBe(customEntry.id);
    expect(
      result.promptLibrary.filter((entry) => entry.content === customEntry.content),
    ).toHaveLength(1);
    expect(result.promptLibrary.find((entry) => entry.id === customEntry.id)).toMatchObject(
      customEntry,
    );
    expect(result.promptLibrary.map((entry) => entry.id)).not.toContain(
      'legacy-user-system-prompt',
    );
  });

  it('legacy-only 설정은 한 번 가져온 뒤 재정규화해도 항목을 중복 생성하지 않는다', () => {
    const migrated = normalizePromptLibrary(undefined, undefined, '기존 사용자 프롬프트');
    const reloaded = normalizePromptLibrary(
      migrated.promptLibrary,
      migrated.activePromptId,
      '기존 사용자 프롬프트',
    );

    expect(reloaded.activePromptId).toBe('legacy-user-system-prompt');
    expect(
      reloaded.promptLibrary.filter((entry) => entry.id === 'legacy-user-system-prompt'),
    ).toHaveLength(1);
  });

  it('삭제한 legacy 프롬프트는 남아 있는 systemPrompt mirror로 부활하지 않는다', () => {
    const migrated = normalizePromptLibrary(undefined, undefined, '삭제할 프롬프트');
    const remainingEntries = migrated.promptLibrary.filter(
      (entry) => entry.id !== 'legacy-user-system-prompt',
    );

    const reloaded = normalizePromptLibrary(
      remainingEntries,
      DEFAULT_OBSIDIAN_PROMPT_ID,
      '삭제할 프롬프트',
    );

    expect(reloaded.activePromptId).toBe(DEFAULT_OBSIDIAN_PROMPT_ID);
    expect(reloaded.promptLibrary).toHaveLength(1);
    expect(reloaded.promptLibrary[0]?.id).toBe(DEFAULT_OBSIDIAN_PROMPT_ID);
  });

  it('세션 프롬프트가 전역 보관함보다 우선한다', () => {
    const settings = createSettings({
      activePromptId: 'custom',
      promptLibrary: [
        {
          id: 'custom',
          title: 'Custom',
          content: '전역 프롬프트',
          source: 'user',
          createdAt: '2026-05-16T00:00:00.000Z',
          updatedAt: '2026-05-16T00:00:00.000Z',
        },
      ],
    });

    expect(getEffectiveSystemPrompt(settings, '세션 프롬프트')).toBe('세션 프롬프트');
    expect(getEffectiveSystemPrompt(settings, null)).toBe('전역 프롬프트');
  });

  it('기본 프롬프트를 직접 편집하면 사용자 프롬프트로 보존한다', () => {
    const defaultEntry = createDefaultPromptEntry('2026-05-16T00:00:00.000Z');
    const settings = createSettings({
      activePromptId: DEFAULT_OBSIDIAN_PROMPT_ID,
      promptLibrary: [defaultEntry],
    });

    updateActivePromptContent(settings, '내가 편집한 프롬프트', '2026-08-01T00:00:00.000Z');

    expect(settings.chat.promptLibrary[0]).toMatchObject({
      id: DEFAULT_OBSIDIAN_PROMPT_ID,
      source: 'user',
      content: '내가 편집한 프롬프트',
      updatedAt: '2026-08-01T00:00:00.000Z',
    });
    expect(getEffectiveSystemPrompt(settings, null)).toBe('내가 편집한 프롬프트');
  });

  it('사용자 프롬프트를 모두 지운 뒤 다시 입력해도 같은 항목을 계속 편집한다', () => {
    const entry = createPromptEntry({
      title: 'Custom',
      content: '기존 본문',
      source: 'user',
      now: '2026-08-01T00:00:00.000Z',
    });
    const settings = createSettings({
      activePromptId: entry.id,
      promptLibrary: [createDefaultPromptEntry(), entry],
    });

    updateActivePromptContent(settings, '', '2026-08-01T00:01:00.000Z');
    const reloaded = normalizePromptLibrary(
      settings.chat.promptLibrary,
      settings.chat.activePromptId,
      settings.chat.systemPrompt,
    );
    expect(reloaded.activePromptId).toBe(entry.id);
    expect(reloaded.promptLibrary.find((item) => item.id === entry.id)?.content).toBe('');
    updateActivePromptContent(settings, '새 본문', '2026-08-01T00:02:00.000Z');

    expect(settings.chat.activePromptId).toBe(entry.id);
    expect(settings.chat.promptLibrary.find((item) => item.id === entry.id)?.content).toBe(
      '새 본문',
    );
  });

  it('기본값 초기화는 편집된 기본 항목을 빈 기본값으로 교체한다', () => {
    const otherPrompt = createPromptEntry({
      title: '보관할 프롬프트',
      content: '보관할 사용자 지침',
      source: 'user',
    });
    const settings = createSettings({
      activePromptId: DEFAULT_OBSIDIAN_PROMPT_ID,
      systemPrompt: '내가 편집한 프롬프트',
      promptLibrary: [
        {
          ...createDefaultPromptEntry('2026-05-16T00:00:00.000Z'),
          source: 'user',
          content: '내가 편집한 프롬프트',
        },
        otherPrompt,
      ],
    });

    resetActivePromptToDefault(settings, '2026-08-01T00:00:00.000Z');

    expect(settings.chat.activePromptId).toBe(DEFAULT_OBSIDIAN_PROMPT_ID);
    expect(settings.chat.systemPrompt).toBe('');
    expect(settings.chat.promptLibrary[0]).toMatchObject({
      id: DEFAULT_OBSIDIAN_PROMPT_ID,
      source: 'default',
      title: t('promptDefaultTitle'),
      description: t('promptDefaultDescription'),
      content: '',
      createdAt: '2026-08-01T00:00:00.000Z',
    });
    expect(settings.chat.promptLibrary[1]).toEqual(otherPrompt);
  });

  it('활성 프롬프트 변경은 legacy systemPrompt mirror도 함께 갱신한다', () => {
    const settings = createSettings({});
    const entry = createPromptEntry({
      title: '새 기본값',
      content: '새 전역 프롬프트',
      source: 'user',
      now: '2026-08-01T00:00:00.000Z',
    });
    settings.chat.promptLibrary = [entry, ...settings.chat.promptLibrary];

    setActivePromptEntry(settings, entry);

    expect(settings.chat.activePromptId).toBe(entry.id);
    expect(settings.chat.systemPrompt).toBe(entry.content);
  });
});

function createSettings(
  chat: Record<string, unknown>,
): Parameters<typeof getEffectiveSystemPrompt>[0] {
  return {
    chat: {
      saveFolder: 'Chats',
      defaultModel: 'ollama:llama3.1',
      systemPrompt: '',
      promptLibrary: [],
      mcpToolExecutionPolicy: 'mentioned-auto',
      autoSaveEnabled: true,
      autoSaveDebounceMs: 3000,
      mcpMentionOnly: true,
      ...chat,
    },
  } as unknown as Parameters<typeof getEffectiveSystemPrompt>[0];
}
