import { describe, expect, it } from 'vitest';
import type { LLMProvider } from '../llm/providers';
import type { RustIndexedSearchFacet } from '../core/rust-core';
import {
  clearQueryExpansionCache,
  expandVaultSearchQuery,
  parseExpansionResponse,
} from './query-expansion';

const facets: RustIndexedSearchFacet[] = [
  { id: 'question', kind: 'question', query: 'alpha topic', queryIndex: 0, terms: ['alpha', 'topic'] },
];

function providerReturning(content: string): Pick<LLMProvider, 'streamChat'> {
  return {
    streamChat: (_messages, onChunk) => {
      onChunk({ content, done: true });
      return Promise.resolve();
    },
  };
}

describe('query expansion', () => {
  it('parses facet translations, strips code fences, and bounds terms', () => {
    const parsed = parseExpansionResponse(
      '```json\n{"facets":[{"id":"question","terms":["베타 주제","β","베타 주제","","x"],"translations":["gamma"]}]}\n```',
      ['question'],
    );
    expect(parsed).toEqual({ question: ['베타 주제', 'β', 'x', 'gamma'] });
  });

  it('rejects malformed or unknown responses', () => {
    expect(parseExpansionResponse('not json', ['question'])).toBeNull();
    expect(parseExpansionResponse('{"facets":[{"id":"other","terms":["x"]}]}', ['question'])).toBeNull();
    expect(parseExpansionResponse('{"facets":[{"id":"question","terms":[]}]}', ['question'])).toBeNull();
  });

  it('calls the model with question and facet data only and returns the expansion map', async () => {
    let seenMessages = '';
    const provider: Pick<LLMProvider, 'streamChat'> = {
      streamChat: (messages, onChunk) => {
        seenMessages = messages.map((message) => message.content).join('\n');
        onChunk({ content: '{"facets":[{"id":"question","terms":["translated term"]}]}', done: true });
        return Promise.resolve();
      },
    };
    const expansion = await expandVaultSearchQuery({ provider, question: '원래 질문', facets });
    expect(expansion).toEqual({ question: ['translated term'] });
    expect(seenMessages).toContain('원래 질문');
    expect(seenMessages).toContain('"id":"question"');
  });

  it('returns null on provider failure', async () => {
    const provider: Pick<LLMProvider, 'streamChat'> = {
      streamChat: () => Promise.reject(new Error('provider-failed')),
    };
    await expect(expandVaultSearchQuery({ provider, question: '질문', facets })).resolves.toBeNull();
  });

  it('caches successful expansions for repeated questions', async () => {
    clearQueryExpansionCache();
    let calls = 0;
    const provider: Pick<LLMProvider, 'streamChat'> = {
      streamChat: (_messages, onChunk) => {
        calls++;
        onChunk({ content: '{"facets":[{"id":"question","terms":["cached term"]}]}', done: true });
        return Promise.resolve();
      },
    };
    const first = await expandVaultSearchQuery({ provider, question: '반복 질문', facets });
    const second = await expandVaultSearchQuery({ provider, question: '반복 질문', facets });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it('parses a flat terms array into the question facet', async () => {
    const provider = providerReturning('{"terms":["one","two"]}');
    await expect(expandVaultSearchQuery({ provider, question: 'q', facets })).resolves.toEqual({
      question: ['one', 'two'],
    });
  });
});
