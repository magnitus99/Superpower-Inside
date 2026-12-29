import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { desktopFetch } from '../utils/desktop-stream';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { Buffer } from 'node:buffer';
import { t } from '../i18n';
import { formatMcpConnectionErrorRust } from '../core/rust-core';
import { redactLogValue } from '../utils/logger';

// 원격 응답과 stderr에는 자격 증명이 있을 수 있어 원래 오류를 cause로 노출하지 않습니다.
function sanitizedConnectionError(message: string): Error {
  return new Error(String(redactLogValue(message)));
}

export interface MCPServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  transport?: 'stdio' | 'http' | 'sse';
  authTokenSecret?: string;
}

export interface MCPClientManagerOptions {
  connectTimeoutMs?: number;
  toolsListTimeoutMs?: number;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15000;
const DEFAULT_TOOLS_LIST_TIMEOUT_MS = 15000;
const MAX_TOOL_LIST_PAGES = 64;
const MAX_LISTED_TOOLS = 4096;
const MAX_STARTUP_STDERR_BYTES = 16384;

export type MCPListedTool = Pick<Tool, 'name' | 'description' | 'inputSchema'>;

export class MCPClientManager {
  private client: Client | null;
  private transport: Transport | null;
  private readonly connectTimeoutMs: number;
  private readonly toolsListTimeoutMs: number;
  private toolsCache: readonly MCPListedTool[] | null = null;
  private toolsRequest: Promise<readonly MCPListedTool[]> | null = null;
  private toolsCacheGeneration = 0;
  private connectionGeneration = 0;

  constructor(options: MCPClientManagerOptions = {}) {
    this.client = null;
    this.transport = null;
    this.connectTimeoutMs = normalizeTimeoutMs(options.connectTimeoutMs);
    this.toolsListTimeoutMs = normalizeTimeoutMs(
      options.toolsListTimeoutMs,
      DEFAULT_TOOLS_LIST_TIMEOUT_MS,
    );
  }

  isConnected(): boolean {
    return this.client !== null && this.transport !== null;
  }

  async testConnection(
    config: MCPServerConfig,
    token?: string,
  ): Promise<{ success: boolean; error?: string }> {
    if (!config.command && !config.url) {
      return { success: false, error: 'Command is required' };
    }
    const tempClient = new MCPClientManager();
    try {
      await tempClient.connect(config, token);
      await tempClient.disconnect();
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, error: msg };
    }
  }

  async connect(config: MCPServerConfig, token?: string): Promise<void> {
    await this.disconnect();
    if (!config.url) {
      await this.connectStdio(config);
      return;
    }
    const url = new URL(config.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Invalid MCP HTTP endpoint');
    if (
      token &&
      url.protocol !== 'https:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      throw new Error('MCP authentication requires HTTPS');
    const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
    const transport =
      config.transport === 'sse'
        ? new SSEClientTransport(url, { fetch: desktopFetch, requestInit: { headers } })
        : new StreamableHTTPClientTransport(url, { fetch: desktopFetch, requestInit: { headers } });
    const client = new Client(
      { name: 'superpower-inside', version: '1.0.0' },
      {
        listChanged: {
          tools: {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: () => {
              if (this.client === client) this.invalidateToolsCache();
            },
          },
        },
      },
    );
    this.client = client;
    this.transport = transport;
    client.onclose = () => {
      if (this.client === client) {
        this.client = null;
        this.transport = null;
        this.invalidateToolsCache();
      }
    };
    try {
      await withTimeout(
        client.connect(transport),
        this.connectTimeoutMs,
        `MCP HTTP connection timed out after ${this.connectTimeoutMs}ms`,
      );
    } catch (error) {
      if (this.client === client) await this.disconnect().catch(() => {});
      // 원격 서버가 응답에 인증 정보를 반사해도 사용자 화면에 노출하지 않는다.
      const message = error instanceof Error ? error.message : String(error);
      throw sanitizedConnectionError(token ? message.split(token).join('[REDACTED]') : message);
    }
  }

  async connectStdio(config: MCPServerConfig): Promise<void> {
    const connectionGeneration = this.connectionGeneration + 1;
    this.connectionGeneration = connectionGeneration;
    this.invalidateToolsCache();
    const transport = new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: config.env,
      stderr: 'pipe',
    });
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    const collectStderr = (chunk: Buffer): void => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_STARTUP_STDERR_BYTES) {
        // 한도를 넘긴 출력은 부분 credential이 남지 않게 통째로 버린다.
        stderrChunks.length = 0;
        return;
      }
      stderrChunks.push(chunk);
    };
    transport.stderr?.on('data', collectStderr);
    const client = new Client(
      { name: 'superpower-inside', version: '1.0.0' },
      {
        listChanged: {
          tools: {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: () => {
              if (this.connectionGeneration === connectionGeneration) {
                this.invalidateToolsCache();
              }
            },
          },
        },
      },
    );
    this.transport = transport;
    this.client = client;
    try {
      await withTimeout(
        client.connect(transport),
        this.connectTimeoutMs,
        `MCP stdio connection timed out after ${this.connectTimeoutMs}ms`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const diagnostic = formatMcpConnectionErrorRust(
        message,
        Buffer.concat(stderrChunks).toString('utf8'),
        config.env,
      );
      try {
        await this.disconnect();
      } catch {
        // 연결 실패 후 정리 실패가 원래 연결 오류를 덮지 않게 한다.
      }
      throw sanitizedConnectionError(diagnostic ?? t('mcpConnectionFailed'));
    } finally {
      transport.stderr?.removeListener('data', collectStderr);
    }
  }

  async listTools(signal?: AbortSignal): Promise<MCPListedTool[]> {
    const cached = this.toolsCache;
    if (cached) return copyListedTools(cached);
    const pending = this.toolsRequest ?? this.startToolsRequest();
    return copyListedTools(await withAbortSignal(pending, signal));
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.client) throw new Error('MCP client not connected');
    const params = { name, arguments: args };
    const result = signal
      ? await this.client.callTool(params, undefined, { signal })
      : await this.client.callTool(params);
    return result;
  }

  async disconnect(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.connectionGeneration++;
    this.invalidateToolsCache();
    this.client = null;
    this.transport = null;
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      try {
        await withTimeout(
          transport.terminateSession(),
          this.connectTimeoutMs,
          'MCP session termination timed out',
        );
      } catch {
        // 서버의 종료 실패와 관계없이 아래에서 로컬 연결과 대기 요청을 해제한다.
      }
    }
    if (client) {
      await client.close();
      return;
    }
    if (transport) {
      await transport.close();
    }
  }

  private startToolsRequest(): Promise<readonly MCPListedTool[]> {
    const client = this.client;
    if (!client) throw new Error('MCP client not connected');
    const cacheGeneration = this.toolsCacheGeneration;
    const request = this.fetchAllTools(client).then((tools) => {
      if (this.client === client && this.toolsCacheGeneration === cacheGeneration) {
        this.toolsCache = tools;
      }
      return tools;
    });
    this.toolsRequest = request;
    const clearRequest = (): void => {
      if (this.toolsRequest === request) this.toolsRequest = null;
    };
    void request.then(clearRequest, clearRequest);
    return request;
  }

  private async fetchAllTools(client: Client): Promise<readonly MCPListedTool[]> {
    const tools: MCPListedTool[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page++) {
      const operation = cursor ? client.listTools({ cursor }) : client.listTools();
      const result = await withTimeout(
        operation,
        this.toolsListTimeoutMs,
        `MCP tools/list timed out after ${this.toolsListTimeoutMs}ms`,
      );
      for (const tool of result.tools) {
        if (tools.length >= MAX_LISTED_TOOLS) {
          throw new Error(`MCP tools/list exceeded ${MAX_LISTED_TOOLS} tools`);
        }
        tools.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        });
      }

      const nextCursor = result.nextCursor;
      if (!nextCursor) return tools;
      if (seenCursors.has(nextCursor)) {
        throw new Error('MCP tools/list returned a repeated nextCursor');
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    throw new Error(`MCP tools/list exceeded ${MAX_TOOL_LIST_PAGES} pages`);
  }

  private invalidateToolsCache(): void {
    this.toolsCacheGeneration++;
    this.toolsCache = null;
    this.toolsRequest = null;
  }
}

function normalizeTimeoutMs(
  value: number | undefined,
  defaultValue = DEFAULT_CONNECT_TIMEOUT_MS,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultValue;
  return Math.max(1, Math.floor(value));
}

function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  let timeoutId: number | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  });
}

function withAbortSignal<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    return Promise.reject(new DOMException('MCP tools/list cancelled', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new DOMException('MCP tools/list cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function copyListedTools(tools: readonly MCPListedTool[]): MCPListedTool[] {
  return tools.map((tool) => ({ ...tool }));
}
