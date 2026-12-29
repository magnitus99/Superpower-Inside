import { describe, expect, it, vi } from 'vitest';
import { fetchModelContext, withModelContext } from './model-context';
import { planModelContextRust } from '../core/rust-core';
import {
  fetchProviderModelsForStrategy,
  fetchAnthropicModelInfo,
  fetchOllamaModelInfo,
} from './validation';
import type { LLMProvider } from './providers';

vi.mock('./validation', () => ({
  fetchProviderModelsForStrategy: vi.fn(),
  fetchAnthropicModelInfo: vi.fn(),
  fetchOllamaModelInfo: vi.fn(),
}));

describe('모델 정보와 실제 전송 예산', () => {
  it('Claude와 Ollama는 목록 대신 선택 모델의 상세 정보를 사용한다', async () => {
    const config = { apiKey: '', models: [], enabled: true };
    vi.mocked(fetchAnthropicModelInfo).mockResolvedValue({
      id: 'selected',
      maxInputTokens: 200000,
      maxOutputTokens: 8192,
    });
    expect((await fetchModelContext('claude', config, 'selected')).contextTokens).toBe(200000);
    expect((await fetchModelContext('claude', config, 'selected')).outputTokens).toBe(8192);
    expect(fetchAnthropicModelInfo).toHaveBeenLastCalledWith(config, 'selected');
    vi.mocked(fetchOllamaModelInfo).mockResolvedValue({ id: 'local', contextLength: 8192 });
    expect((await fetchModelContext('ollama', config, 'local')).contextTokens).toBe(8192);
    expect(fetchOllamaModelInfo).toHaveBeenLastCalledWith('ollama', config, 'local');
  });
  it('모델 조회가 응답하지 않으면 12초 뒤 기본 예산을 사용한다', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetchProviderModelsForStrategy).mockImplementation(() => new Promise(() => {}));
      const pending = fetchModelContext(
        'openRouter',
        { apiKey: '', models: [], enabled: true },
        'a',
      );
      await vi.advanceTimersByTimeAsync(12000);
      expect(await pending).toMatchObject({ contextTokens: 50000, source: 'fallback' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('선택 모델의 정확한 ID만 사용하고 조회 실패와 누락은 50,000토큰으로 처리한다', async () => {
    const config = { apiKey: '', models: [], enabled: true };
    vi.mocked(fetchProviderModelsForStrategy).mockResolvedValue({
      valid: true,
      models: ['a', 'ab'],
      modelDetails: [
        { id: 'a', contextLength: 8192 },
        { id: 'ab', contextLength: 128000 },
      ],
    });
    expect((await fetchModelContext('openRouter', config, 'a')).contextTokens).toBe(8192);
    expect((await fetchModelContext('openRouter', config, 'missing')).contextTokens).toBe(50000);
    vi.mocked(fetchProviderModelsForStrategy).mockRejectedValue(new Error('offline'));
    expect((await fetchModelContext('openRouter', config, 'a')).source).toBe('fallback');
  });

  it('메타데이터가 커지면 입력도 늘고 출력·여유 공간은 입력과 분리한다', () => {
    const small = planModelContextRust({ contextLength: 8192, maxOutputTokens: 1024 });
    const large = planModelContextRust({ contextLength: 128000 });
    expect(small?.outputTokens).toBe(1024);
    expect(large!.inputBytes).toBeGreaterThan(small!.inputBytes);
    expect(small!.marginTokens).toBe(0);
    for (const contextLength of [1, 2, 32, 1024]) {
      const budget = planModelContextRust({ contextLength })!;
      expect(budget.inputBytes + budget.outputTokens + budget.marginTokens).toBe(contextLength);
    }
    for (const value of [0, -1, 1.5, '128000', null]) {
      expect(planModelContextRust({ contextLength: value })?.contextTokens).toBe(50000);
    }
  });

  it('공급자 출력 한도는 4,096이나 컨텍스트의 ¼로 줄이지 않고 누락 항목만 기본값을 쓴다', () => {
    expect(planModelContextRust({ contextLength: 128_000, maxOutputTokens: 65_536 })).toMatchObject(
      {
        outputTokens: 65_536,
        outputSource: 'provider',
        inputBytes: 127_999,
      },
    );
    expect(planModelContextRust({ contextLength: 128_000 })).toMatchObject({
      contextTokens: 128_000,
      outputTokens: 4096,
      outputSource: 'fallback',
      source: 'provider',
    });
    expect(planModelContextRust({ maxOutputTokens: 65_536 })).toMatchObject({
      contextTokens: 50_000,
      outputTokens: 65_536,
      outputSource: 'provider',
      source: 'fallback',
    });
    expect(
      planModelContextRust({ maxInputTokens: 200_000, maxOutputTokens: 64_000 }),
    ).toMatchObject({
      inputBytes: 200_000,
      outputTokens: 64_000,
      source: 'provider',
    });
  });

  it('공유 컨텍스트는 실제 요청 크기만큼만 출력 공간을 조정하고 별도 입력 한도에서는 빼지 않는다', async () => {
    const chat = vi.fn<LLMProvider['chat']>().mockResolvedValue('answer');
    const streamChat = vi.fn<LLMProvider['streamChat']>().mockResolvedValue(undefined);
    const underlying = { chat, streamChat, capability: {} } as unknown as LLMProvider;
    const provider = withModelContext(
      underlying,
      planModelContextRust({ contextLength: 8192, maxOutputTokens: 8192 })!,
    );
    await provider.chat([{ role: 'user', content: 'a'.repeat(5000) }]);
    const options = chat.mock.calls[0]?.[3];
    expect(options?.maxOutputTokens).toBeGreaterThan(0);
    expect(options?.maxOutputTokens).toBeLessThan(3192);
    await provider.streamChat([{ role: 'user', content: 'a'.repeat(5000) }], vi.fn());
    expect(streamChat.mock.calls[0]?.[4]?.maxOutputTokens).toBe(options?.maxOutputTokens);
    const independent = withModelContext(
      underlying,
      planModelContextRust({ maxInputTokens: 8192, maxOutputTokens: 8192 })!,
    );
    await independent.chat([{ role: 'user', content: 'a'.repeat(5000) }]);
    expect(chat.mock.calls[1]?.[3]?.maxOutputTokens).toBe(8192);
  });

  it('ChatGPT 연결은 모델 기본 출력을 유지하고 임의 출력 옵션을 보내지 않는다', async () => {
    vi.mocked(fetchProviderModelsForStrategy).mockResolvedValue({
      valid: true,
      models: ['selected'],
      modelDetails: [{ id: 'selected', contextLength: 128_000 }],
    });
    const budget = await fetchModelContext(
      'openAIChatGPT',
      { apiKey: '', models: [], enabled: true },
      'selected',
    );
    expect(budget.nativeOutput).toBe(true);
    const chat = vi.fn<LLMProvider['chat']>().mockResolvedValue('answer');
    const streamChat = vi.fn<LLMProvider['streamChat']>().mockResolvedValue(undefined);
    const provider = withModelContext(
      { chat, streamChat, capability: {} } as unknown as LLMProvider,
      budget,
    );
    await provider.chat([{ role: 'user', content: '질문' }]);
    await provider.streamChat([{ role: 'user', content: '질문' }], vi.fn());
    expect(chat.mock.calls[0]?.[3]?.maxOutputTokens).toBeUndefined();
    expect(streamChat.mock.calls[0]?.[4]?.maxOutputTokens).toBeUndefined();
  });

  it('출력 한도를 모르면 임의 캡을 보내지 않고 필수 입력 초과를 네트워크 전에 막는다', async () => {
    const chat = vi.fn<LLMProvider['chat']>().mockResolvedValue('answer');
    const streamChat = vi.fn<LLMProvider['streamChat']>().mockResolvedValue(undefined);
    const underlying = { chat, streamChat, capability: {} } as unknown as LLMProvider;
    const budget = planModelContextRust({ contextLength: 8192 })!;
    const provider = withModelContext(underlying, budget);
    await provider.chat([{ role: 'user', content: '질문' }]);
    expect(chat.mock.calls[0]?.[3]).toMatchObject({
      inputBudgetBytes: budget.inputBytes,
      contextTokens: 8192,
    });
    expect(chat.mock.calls[0]?.[3]?.maxOutputTokens).toBeUndefined();
    await expect(provider.chat([{ role: 'user', content: 'a'.repeat(8192) }])).rejects.toThrow();
    expect(chat).toHaveBeenCalledTimes(1);
    await provider.streamChat([{ role: 'user', content: '질문' }], vi.fn());
    expect(streamChat.mock.calls[0]?.[4]).toMatchObject({ inputBudgetBytes: budget.inputBytes });
    expect(streamChat.mock.calls[0]?.[4]?.maxOutputTokens).toBeUndefined();
  });

  it('출력 한도를 공개하지 않은 Ollama 계열만 계산된 캡을 유지한다', async () => {
    const chat = vi.fn<LLMProvider['chat']>().mockResolvedValue('answer');
    const streamChat = vi.fn<LLMProvider['streamChat']>().mockResolvedValue(undefined);
    const budget = planModelContextRust({ contextLength: 8192 })!;
    expect(budget.outputSource).toBe('fallback');
    const wrap = (providerKey: string) =>
      withModelContext(
        { chat, streamChat, capability: { providerKey } } as unknown as LLMProvider,
        budget,
      );
    await wrap('ollama').chat([{ role: 'user', content: '질문' }]);
    await wrap('ollamaCloud').chat([{ role: 'user', content: '질문' }]);
    await wrap('customOpenAI:synthetic').chat([{ role: 'user', content: '질문' }]);
    expect(chat.mock.calls[0]?.[3]?.maxOutputTokens).toBe(budget.outputTokens);
    expect(chat.mock.calls[1]?.[3]?.maxOutputTokens).toBe(budget.outputTokens);
    expect(chat.mock.calls[2]?.[3]?.maxOutputTokens).toBeUndefined();
  });
});
