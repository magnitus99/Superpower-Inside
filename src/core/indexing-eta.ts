export type IndexingEtaConfidence = 'initial' | 'recent';

export type IndexingEtaReason = 'unknown-total' | 'collecting' | 'no-recent-progress' | 'complete';

export interface IndexingEtaSample {
  atMs: number;
  completed: number;
}

export interface IndexingEtaInput {
  startedAtMs: number;
  nowMs: number;
  totalFilesKnown: boolean;
  totalFiles: number;
  completedFiles: number;
  samples: readonly IndexingEtaSample[];
}

export interface IndexingEtaResult {
  elapsedMs: number | null;
  filesPerSecond: number | null;
  etaRemainingMs: number | null;
  etaConfidence: IndexingEtaConfidence | null;
  etaReason: IndexingEtaReason | null;
}

export const INDEXING_ETA_WINDOW_MS = 15_000;
export const INDEXING_ETA_MIN_OBSERVATION_MS = 3_000;
export const INDEXING_ETA_MIN_SAMPLES = 3;
export const INDEXING_ETA_INITIAL_CONFIDENCE_MS = 10_000;
const INDEXING_ETA_SAMPLE_MIN_GAP_MS = 250;
const INDEXING_ETA_MAX_SAMPLES = 40;

export function appendIndexingEtaSample(
  samples: readonly IndexingEtaSample[],
  sample: IndexingEtaSample,
  maxSamples = INDEXING_ETA_MAX_SAMPLES,
): IndexingEtaSample[] {
  const next = samples.slice(-maxSamples);
  const last = next[next.length - 1];
  if (last && sample.atMs - last.atMs < INDEXING_ETA_SAMPLE_MIN_GAP_MS) {
    next[next.length - 1] = {
      atMs: Math.max(last.atMs, sample.atMs),
      completed: sample.completed,
    };
    return next;
  }
  next.push(sample);
  return next.slice(-maxSamples);
}

export function estimateIndexingEta(input: IndexingEtaInput): IndexingEtaResult {
  const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : 0;
  const startedAtMs = Number.isFinite(input.startedAtMs) ? input.startedAtMs : nowMs;
  const elapsedMs = Math.max(0, Math.round(nowMs - startedAtMs));
  if (!input.totalFilesKnown || !Number.isFinite(input.totalFiles) || input.totalFiles < 0) {
    return {
      elapsedMs,
      filesPerSecond: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'unknown-total',
    };
  }
  const completed = Number.isFinite(input.completedFiles) ? Math.max(0, input.completedFiles) : 0;
  const remaining = Math.max(0, input.totalFiles - completed);
  if (remaining === 0) {
    return {
      elapsedMs,
      filesPerSecond: 0,
      etaRemainingMs: 0,
      etaConfidence: null,
      etaReason: 'complete',
    };
  }
  const points = input.samples
    .filter((sample) => Number.isFinite(sample.atMs) && Number.isFinite(sample.completed))
    .map((sample) => ({ atMs: sample.atMs, completed: Math.max(0, sample.completed) }))
    .sort((left, right) => left.atMs - right.atMs);
  const last = points[points.length - 1];
  if (!last || last.atMs < nowMs || last.completed !== completed) {
    points.push({ atMs: nowMs, completed });
  }
  const window = points.filter(
    (sample) => sample.atMs >= nowMs - INDEXING_ETA_WINDOW_MS && sample.atMs <= nowMs,
  );
  if (window.length < INDEXING_ETA_MIN_SAMPLES) {
    return {
      elapsedMs,
      filesPerSecond: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'collecting',
    };
  }
  const first = window[0];
  const latest = window[window.length - 1];
  const spanMs = latest.atMs - first.atMs;
  if (spanMs < INDEXING_ETA_MIN_OBSERVATION_MS) {
    return {
      elapsedMs,
      filesPerSecond: null,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'collecting',
    };
  }
  const deltaCompleted = latest.completed - first.completed;
  if (deltaCompleted <= 0) {
    return {
      elapsedMs,
      filesPerSecond: 0,
      etaRemainingMs: null,
      etaConfidence: null,
      etaReason: 'no-recent-progress',
    };
  }
  const filesPerSecond = deltaCompleted / (spanMs / 1000);
  return {
    elapsedMs,
    filesPerSecond,
    etaRemainingMs: Math.max(0, Math.round((remaining / filesPerSecond) * 1000)),
    etaConfidence: elapsedMs >= INDEXING_ETA_INITIAL_CONFIDENCE_MS ? 'recent' : 'initial',
    etaReason: null,
  };
}
