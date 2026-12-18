import type { SuperpowerInsideSettings } from '../settings';
import type { ChatTraceConfigSnapshot } from './chat-trace';

/** 설정에서 추적에 남길 검색·채팅 구성만 뽑아 스냅샷을 만듭니다. */
export function buildChatTraceConfigSnapshot(
  settings: SuperpowerInsideSettings,
): ChatTraceConfigSnapshot {
  return {
    rag: {
      minScore: settings.rag.minScore,
      excludePaths: settings.rag.excludePaths,
      excludeExts: settings.rag.excludeExts,
      excludeChatFolder: settings.rag.excludeChatFolder,
    },
    chat: {
      mcpToolExecutionPolicy: settings.chat.mcpToolExecutionPolicy,
      mcpServerCount: settings.mcpServers.length,
      pluginAwareEnabled: settings.pluginAwareEnabled,
      autoSaveEnabled: settings.chat.autoSaveEnabled,
    },
  };
}
