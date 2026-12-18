import { describe, expect, it } from 'vitest';
import { buildChatTraceRuntimeSnapshot } from './chat-trace-runtime';

describe('buildChatTraceRuntimeSnapshot', () => {
  it('플러그인 버전과 MCP 연결 상태를 축약한다', () => {
    const snapshot = buildChatTraceRuntimeSnapshot({
      manifest: { version: '3.3.1' },
      settings: { mcpServers: [{ name: 'files' }, { name: 'web' }] },
      mcpRegistry: { getConnectionStatus: (name) => (name === 'files' ? 'ready' : 'error') },
    });
    expect(snapshot).toEqual({
      pluginVersion: '3.3.1',
      mcp: [
        { name: 'files', status: 'ready' },
        { name: 'web', status: 'error' },
      ],
    });
  });

  it('상태가 없으면 빈 MCP 목록을 남긴다', () => {
    expect(buildChatTraceRuntimeSnapshot({})).toEqual({ pluginVersion: undefined, mcp: [] });
  });

  it('MCP 서버는 20개까지만 기록한다', () => {
    const servers = Array.from({ length: 25 }, (_, index) => ({ name: `server-${index}` }));
    const snapshot = buildChatTraceRuntimeSnapshot({ settings: { mcpServers: servers } });
    expect(snapshot.mcp).toHaveLength(20);
  });
});
