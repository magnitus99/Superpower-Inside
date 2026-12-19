// dossier 준비 지연 측정 정책:
// 경계는 검색 요청 수신(collectLexicalSearchSource 시작)부터 engine-only dossier 반환까지다.
// 초기 색인·모델 확장/후속/답변·UI 렌더는 제외하고, warm-up은 폐기하며 이상치를 자르지 않는다.
import { latencySummary } from './metrics.mjs';
import { qualityFixture } from './quality-fixture.mjs';

export const DOSSIER_LATENCY_BOUNDARY = 'search-request-to-dossier';
export const DOSSIER_LATENCY_BUDGET_MS = 1000;
export const DOSSIER_LATENCY_WARMUP = 3;
export const DOSSIER_LATENCY_SAMPLES = 20;

export async function measureLatency({
  run,
  warmup = DOSSIER_LATENCY_WARMUP,
  samples = DOSSIER_LATENCY_SAMPLES,
  budgetMs = DOSSIER_LATENCY_BUDGET_MS,
  now = () => performance.now(),
} = {}) {
  if (typeof run !== 'function' || !Number.isInteger(warmup) || warmup < 0 ||
      !Number.isInteger(samples) || samples < 1 || !Number.isFinite(budgetMs) || budgetMs <= 0) {
    throw new Error('invalid-latency-policy');
  }
  for (let index = 0; index < warmup; index += 1) await run(index, true);
  const values = [];
  for (let index = 0; index < samples; index += 1) {
    const startedAt = now();
    await run(index, false);
    values.push(now() - startedAt);
  }
  const stats = latencySummary(values);
  return {
    boundary: DOSSIER_LATENCY_BOUNDARY,
    warmup,
    samples: stats.count,
    p50Ms: stats.p50Ms,
    p95Ms: stats.p95Ms,
    maxMs: stats.maxMs,
    budgetMs,
    passed: stats.count >= samples && stats.p95Ms !== null && stats.p95Ms <= budgetMs,
  };
}

function syntheticCorpus() {
  const filler = Array.from({ length: 48 }, (_, index) => {
    const topic = ['amber', 'frost', 'relay', 'intake'][index % 4];
    const lines = [`# Synthetic dossier note ${index}`, `This note records ${topic} observations for group ${index}.`];
    for (let line = 0; line < 60; line += 1) {
      lines.push(`Maintenance note ${index}-${line} keeps routine inspections and ordinary labels in the shared archive.`);
    }
    return { path: `synthetic/latency-${String(index).padStart(2, '0')}.md`, text: lines.join('\n') };
  });
  return [...qualityFixture.documents, ...filler];
}

export async function runSyntheticLatency(runtime, ledger, options = {}) {
  const product = await runtime.createSyntheticProduct(syntheticCorpus(), ledger);
  const questions = ['Quartz', 'SOLSTICE', 'MERIDIAN', '항구시험'];
  try {
    await product.syncNow();
    return await measureLatency({
      warmup: options.warmup ?? DOSSIER_LATENCY_WARMUP,
      samples: options.samples ?? DOSSIER_LATENCY_SAMPLES,
      budgetMs: options.budgetMs ?? DOSSIER_LATENCY_BUDGET_MS,
      run: async (index) => {
        await runtime.measureDossier(product.host, questions[index % questions.length], undefined, ledger);
      },
    });
  } finally {
    product.close();
  }
}
