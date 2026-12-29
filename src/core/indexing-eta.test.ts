import { describe, expect, it } from 'vitest';
import {
  appendIndexingEtaSample,
  estimateIndexingEta,
  type IndexingEtaSample,
} from './indexing-eta';

function sampleSeries(entries: Array<[number, number]>): IndexingEtaSample[] {
  return entries.map(([atMs, completed]) => ({ atMs, completed }));
}

describe('indexing ETA estimation', () => {
  it('reports elapsed time but no numeric ETA when the total is unknown', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 1500,
      totalFilesKnown: false,
      totalFiles: 0,
      completedFiles: 0,
      samples: [],
    });
    expect(result).toMatchObject({
      elapsedMs: 1500,
      filesPerSecond: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'unknown-total',
    });
  });

  it('waits for enough observations before estimating', () => {
    const shortSpan = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 2000,
      totalFilesKnown: true,
      totalFiles: 100,
      completedFiles: 2,
      samples: sampleSeries([
        [1000, 0],
        [1500, 1],
        [2000, 2],
      ]),
    });
    expect(shortSpan.etaReason).toBe('collecting');
    expect(shortSpan.etaRemainingMs).toBeNull();

    const fewSamples = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 5000,
      totalFilesKnown: true,
      totalFiles: 100,
      completedFiles: 2,
      samples: sampleSeries([[1000, 0]]),
    });
    expect(fewSamples.etaReason).toBe('collecting');
    expect(fewSamples.etaRemainingMs).toBeNull();
  });

  it('labels a short observation window as an initial estimate', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 4000,
      totalFilesKnown: true,
      totalFiles: 100,
      completedFiles: 10,
      samples: sampleSeries([
        [1000, 0],
        [2000, 2],
        [3000, 5],
        [4000, 10],
      ]),
    });
    expect(result.etaConfidence).toBe('initial');
    expect(result.filesPerSecond).toBeCloseTo(10 / 3);
    expect(result.etaRemainingMs).toBe(27_000);
    expect(result.etaReason).toBeNull();
  });

  it('uses recent confidence after a longer observation window', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 12_000,
      totalFilesKnown: true,
      totalFiles: 20,
      completedFiles: 12,
      samples: sampleSeries([
        [0, 0],
        [3000, 2],
        [6000, 4],
        [9000, 6],
        [12_000, 12],
      ]),
    });
    expect(result.etaConfidence).toBe('recent');
    expect(result.etaRemainingMs).toBe(8000);
    expect(result.etaReason).toBeNull();
  });

  it('does not invent an ETA when the recent window has no progress', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 8000,
      totalFilesKnown: true,
      totalFiles: 50,
      completedFiles: 5,
      samples: sampleSeries([
        [2000, 5],
        [4000, 5],
        [6000, 5],
        [8000, 5],
      ]),
    });
    expect(result.filesPerSecond).toBe(0);
    expect(result.etaRemainingMs).toBeNull();
    expect(result.etaReason).toBe('no-recent-progress');
  });

  it('ignores progress older than the rolling window', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 20_000,
      totalFilesKnown: true,
      totalFiles: 50,
      completedFiles: 10,
      samples: sampleSeries([
        [1000, 0],
        [2000, 2],
        [3000, 4],
        [16_000, 10],
        [18_000, 10],
        [20_000, 10],
      ]),
    });
    expect(result.etaReason).toBe('no-recent-progress');
    expect(result.etaRemainingMs).toBeNull();
  });

  it('marks completion without a remaining-time estimate', () => {
    const result = estimateIndexingEta({
      startedAtMs: 0,
      nowMs: 9000,
      totalFilesKnown: true,
      totalFiles: 10,
      completedFiles: 10,
      samples: sampleSeries([
        [6000, 8],
        [7500, 9],
        [9000, 10],
      ]),
    });
    expect(result.etaRemainingMs).toBe(0);
    expect(result.etaReason).toBe('complete');
    expect(result.filesPerSecond).toBe(0);
  });

  it('keeps a bounded, monotonic sample series', () => {
    let samples = appendIndexingEtaSample([], { atMs: 1000, completed: 1 });
    samples = appendIndexingEtaSample(samples, { atMs: 1100, completed: 2 });
    expect(samples).toEqual([{ atMs: 1100, completed: 2 }]);
    samples = appendIndexingEtaSample(samples, { atMs: 1500, completed: 3 });
    expect(samples).toEqual([
      { atMs: 1100, completed: 2 },
      { atMs: 1500, completed: 3 },
    ]);
  });
});
