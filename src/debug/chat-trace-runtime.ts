/** 추적에 남기는 런타임 스냅샷입니다. */
export interface ChatTraceRuntimeSnapshot {
  pluginVersion?: string;
  mcp: { name: string; status: string }[];
}

/** 플러그인이 노출하는 런타임 상태만 읽습니다. 없으면 해당 항목을 비웁니다. */
export interface ChatTraceRuntimePluginLike {
  manifest?: { version?: string };
  settings?: { mcpServers?: readonly { name: string }[] } | null;
  mcpRegistry?: { getConnectionStatus?: (name: string) => string } | null;
}

const MAX_MCP_SERVERS = 20;

/** 저장 시점의 연결 상태를 추적용으로 축약합니다. */
export function buildChatTraceRuntimeSnapshot(
  plugin: ChatTraceRuntimePluginLike,
): ChatTraceRuntimeSnapshot {
  const servers = (plugin.settings?.mcpServers ?? []).slice(0, MAX_MCP_SERVERS);
  return {
    pluginVersion: plugin.manifest?.version,
    mcp: servers.map((server) => ({
      name: server.name,
      status: plugin.mcpRegistry?.getConnectionStatus?.(server.name) ?? 'unknown',
    })),
  };
}
