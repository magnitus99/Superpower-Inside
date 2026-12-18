import { collectLexicalSearchSource } from '../../src/search/lexical-search-source.ts';
import { reviewIndexedVault } from '../../src/agent/indexed-vault-review.ts';
import { appLogger } from '../../src/utils/logger.ts';

function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ß/gu, 'ss')
    .replace(/ς/gu, 'σ')
    .replace(/[’']/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function hasCriterion(criterion, evidence) {
  if (evidence === null) return null;
  return criterion.alternatives.some(({ path, phrases }) =>
    evidence.some((item) => {
      if (item.path !== path) return false;
      const fields = [item.contextBefore, item.quote, item.contextAfter].map(
        (value) => ` ${normalizeText(value)} `,
      );
      let field = 0;
      let end = 0;
      for (const phrase of phrases) {
        const term = ` ${normalizeText(phrase)} `;
        let start = fields[field].indexOf(term, end);
        while (start < 0 && field + 1 < fields.length) {
          field++;
          start = fields[field].indexOf(term);
        }
        if (start < 0) return false;
        end = start + term.length - 1;
      }
      return true;
    }),
  );
}

export function criteriaResults(criteria, selected, verified) {
  return criteria.map((criterion) => {
    const checked = hasCriterion(criterion, verified);
    const chosen = hasCriterion(criterion, selected);
    let firstMissing = null;
    if (checked !== true) {
      if (chosen === false) firstMissing = 'selection';
      else if (checked === false && chosen) firstMissing = 'source-verification';
      else if (checked === false) firstMissing = 'verification-or-earlier';
      else firstMissing = 'unobserved';
    }
    return { id: criterion.id, kind: criterion.kind, selected: chosen, verified: checked, firstMissing };
  });
}

export function evidenceSummary(evidence) {
  if (evidence === null) return { count: null, utf8Bytes: null };
  const encoder = new TextEncoder();
  return {
    count: evidence.length,
    utf8Bytes: evidence.reduce(
      (sum, item) =>
        sum +
        [item.contextBefore, item.quote, item.contextAfter].reduce((bytes, text) => {
          if (typeof text !== 'string') return bytes;
          return bytes + encoder.encode(text).length;
        }, 0),
      0,
    ),
  };
}

export function classifyReview(result) {
  const known = ['supported', 'incomplete', 'budget-exhausted'];
  const coverage = known.includes(result.coverage?.status) ? result.coverage.status : null;
  if (['evidence-only', 'no-evidence'].includes(result.outcome) && Array.isArray(result.evidence)) {
    return { status: 'measured', outcome: result.outcome, coverage, evidence: result.evidence };
  }
  const outcome = ['indexing', 'engine-unavailable'].includes(result.outcome)
    ? result.outcome
    : 'unexpected-outcome';
  return { status: 'unmeasured', outcome, coverage, evidence: null };
}

function normalizeScopes(scopes) {
  return [
    ...new Set(
      (scopes ?? [])
        .map((scope) => (typeof scope === 'string' ? scope.trim().replace(/\/+$/u, '') : ''))
        .filter(Boolean),
    ),
  ];
}

const identifier = (value) => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$/iu.test(value);
const relative = (value) =>
  typeof value === 'string' &&
  value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..' && !/[\\\u0000-\u001f]/u.test(part));
const scopeContains = (scope, path) => path === scope || path.startsWith(`${scope}/`);

export function validPlan(plan) {
  if (!Array.isArray(plan?.rows) || plan.rows.length === 0) return false;
  const distinct = (rows) => new Set(rows.map(({ id }) => id)).size === rows.length;
  return (
    plan.rows.every((row) => {
      const scopes = row?.scopes?.map?.((scope) =>
        typeof scope === 'string' ? scope.trim().replace(/\/+$/u, '') : '',
      );
      return (
        identifier(row?.id) &&
        typeof row.question === 'string' &&
        Boolean(normalizeText(row.question)) &&
        Array.isArray(scopes) &&
        scopes.length > 0 &&
        scopes.every(relative) &&
        Array.isArray(row.criteria) &&
        row.criteria.length > 0 &&
        row.criteria.every(
          (criterion) =>
            identifier(criterion?.id) &&
            identifier(criterion.kind) &&
            Array.isArray(criterion.alternatives) &&
            criterion.alternatives.length > 0 &&
            criterion.alternatives.every(
              (alternative) =>
                relative(alternative?.path) &&
                scopes.some((scope) => scopeContains(scope, alternative.path)) &&
                Array.isArray(alternative.phrases) &&
                alternative.phrases.length > 0 &&
                alternative.phrases.every(
                  (phrase) => typeof phrase === 'string' && Boolean(normalizeText(phrase)),
                ),
            ),
        ) &&
        distinct(row.criteria)
      );
    }) && distinct(plan.rows)
  );
}

function average(values) {
  const measured = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return measured.length ? measured.reduce((sum, value) => sum + value, 0) / measured.length : null;
}

function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
}

export function aggregateDecision(evaluations, metricPaths, unmeasured) {
  const gatePassed = evaluations.filter((row) => row.gate?.ok).length;
  const gateFailed = evaluations.length - gatePassed;
  const bySet = {};
  for (const row of evaluations) {
    const set = row.set ?? 'unknown';
    const bucket = (bySet[set] ??= { total: 0, gatePassed: 0, measurements: {}, gateRate: 0 });
    bucket.total++;
    if (row.gate?.ok) bucket.gatePassed++;
    for (const [key, path] of Object.entries(metricPaths)) {
      const value = path(row);
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      (bucket.values ??= {})[key] ??= [];
      bucket.values[key].push(value);
    }
  }
  for (const bucket of Object.values(bySet)) {
    bucket.gateRate = bucket.total ? bucket.gatePassed / bucket.total : 0;
    bucket.measurements = Object.fromEntries(
      Object.entries(bucket.values ?? {}).map(([key, values]) => [key, average(values)]),
    );
    delete bucket.values;
    bucket.unmeasured = Object.keys(metricPaths).filter(
      (key) => bucket.measurements[key] === null || bucket.measurements[key] === undefined,
    );
  }
  const blocked = evaluations.filter((row) => row.errorKind);
  const byReason = {};
  for (const row of blocked) byReason[row.errorKind] = (byReason[row.errorKind] ?? 0) + 1;
  const latency = {};
  for (const [key, getter] of Object.entries(metricPaths)) {
    if (!key.endsWith('Ms')) continue;
    const values = evaluations.map(getter).filter((value) => typeof value === 'number' && Number.isFinite(value));
    if (values.length) latency[key] = { count: values.length, p50: quantile(values, 0.5), p95: quantile(values, 0.95) };
  }
  const failures = evaluations
    .filter((row) => !row.gate?.ok)
    .map((row) => ({
      id: row.id,
      model: row.model ?? null,
      repeat: row.repeat ?? 0,
      checks: (row.gate?.checks ?? []).filter((check) => !check.pass).map((check) => check.name),
    }));
  const blockedBySet = {};
  for (const row of blocked) {
    const set = row.set ?? 'unknown';
    const bucket = (blockedBySet[set] ??= {});
    bucket[row.errorKind] = (bucket[row.errorKind] ?? 0) + 1;
  }
  return {
    total: evaluations.length,
    gatePassed,
    gateFailed,
    gateRate: evaluations.length ? gatePassed / evaluations.length : 0,
    bySet,
    byDataset: {},
    byModel: {},
    latency,
    unmeasured,
    ok: gateFailed === 0,
    gate: { ok: gateFailed === 0, minGateRate: 1, failures },
    blocked: { count: blocked.length, byReason, bySet: blockedBySet },
    targets: { ok: true, rows: [], enforced: false },
    comparison: null,
    verdict: null,
  };
}

function gateFor(ok, checks = []) {
  const allChecks = [{ name: 'status-complete', pass: ok, detail: ok ? 'complete' : 'incomplete' }, { name: 'no-error', pass: ok, detail: '' }, ...checks];
  return { ok: allChecks.every((check) => check.pass), checks: allChecks };
}

function metricKeyCoverage(results, kind = null) {
  const selected = kind ? results.filter((result) => result.kind === kind) : results;
  return selected.length
    ? selected.filter((result) => result.verified === true).length / selected.length
    : null;
}

async function runReviewCase({ app, service, settings, question, scopes, filters, getFollowupPaths, signal, lease, providerCounter }) {
  const source = await collectLexicalSearchSource({
    app,
    service,
    settings,
    getCurrentSettings: () => settings,
    question,
    query: question,
    signal,
    ...(scopes.length || filters ? { restriction: { scopes, ...(filters ? { filters } : {}) } } : {}),
  });
  if (!source) throw new Error('source-unavailable');
  if (source.candidatesState === 'unavailable') throw new Error('search-unavailable');
  const indexedPaths = await source.getIndexedPaths();
  const reviewPaths = source.reviewPaths ?? indexedPaths;
  const followupPaths = getFollowupPaths ?? (async () => indexedPaths);
  const provider = {
    streamChat: async () => {
      providerCounter.calls++;
      throw new Error('engine-only-provider-blocked');
    },
  };
  const result = await reviewIndexedVault({
    question,
    indexedPaths: reviewPaths,
    scopes,
    ...(filters ? { filters } : {}),
    corpus: source.corpus,
    candidates: source.candidates,
    discoveryCandidates: source.discoveryCandidates,
    discoveryPaths: indexedPaths,
    rankFollowup: source.rankFollowup,
    getFollowupPaths: followupPaths,
    candidatesState: source.candidatesState,
    inventory: source.inventory,
    matchInventory: source.matchInventory,
    searchPlan: source.searchPlan,
    queryVariants: source.queryVariants,
    exhaustiveReview: source.exhaustiveReview,
    revisionReader: source.revisionReader,
    sourceReader: source.sourceReader,
    provider,
    executionMode: 'engine-only',
    documentScope: 'all',
    isCurrent: () => !signal.aborted && lease.isCurrent(),
    signal,
  });
  return { source, result };
}

async function evaluateUser({ rows, context }) {
  const evaluations = [];
  let providerCalls = 0;
  const kindMetrics = ['condition', 'exception', 'qualification'];
  for (const row of rows) {
    const started = performance.now();
    let result = null;
    let errorKind = null;
    try {
      const scopes = normalizeScopes(row.scopes);
      const review = await runReviewCase({
        ...context,
        question: row.question,
        scopes,
        filters: undefined,
        signal: context.makeSignal(),
        providerCounter: { get calls() { return providerCalls; }, set calls(value) { providerCalls = value; } },
      });
      result = review.result;
    } catch {
      errorKind = 'error';
    }
    const elapsedMs = Math.round(performance.now() - started);
    const classified = result ? classifyReview(result) : { status: 'unmeasured', outcome: 'error', coverage: null, evidence: null };
    const verifiedEvidence = classified.evidence;
    const criteriaTypeResults = criteriaResults(row.criteria ?? [], null, verifiedEvidence);
    const matched = criteriaTypeResults.filter((criterion) => criterion.verified === true).length;
    const totalCriteria = criteriaTypeResults.length;
    const measurements = {
      retrievalMs: elapsedMs,
      evidenceUtf8Bytes: evidenceSummary(verifiedEvidence).utf8Bytes,
      evidenceCoverage: totalCriteria ? matched / totalCriteria : null,
      ...Object.fromEntries(
        kindMetrics.map((kind) => [`${kind}Coverage`, metricKeyCoverage(criteriaTypeResults, kind)]),
      ),
      factCoverage: null,
    };
    const providerCalled = providerCalls > 0;
    if (providerCalled) errorKind = 'provider-called';
    const ok = errorKind === null && classified.status === 'measured';
    evaluations.push({
      id: row.id,
      set: 'user',
      dataset: null,
      split: null,
      model: null,
      repeat: 0,
      measurements,
      targets: [],
      unmeasured: ['fact-coverage'],
      evidenceCriteria: criteriaTypeResults.map((criterion) => ({
        id: criterion.id,
        kind: criterion.kind,
        matched: criterion.verified === true,
      })),
      errorKind,
      searchPreparation: null,
      gate: gateFor(ok),
      ms: elapsedMs,
      factHits: [],
      citations: null,
      chars: null,
      answerOutcome: { status: 'unmeasured', origin: 'engine-only' },
    });
  }
  const metricPaths = {
    retrievalMs: (row) => row.measurements.retrievalMs,
    evidenceUtf8Bytes: (row) => row.measurements.evidenceUtf8Bytes,
    evidenceCoverage: (row) => row.measurements.evidenceCoverage,
    conditionCoverage: (row) => row.measurements.conditionCoverage,
    exceptionCoverage: (row) => row.measurements.exceptionCoverage,
    qualificationCoverage: (row) => row.measurements.qualificationCoverage,
  };
  const decision = aggregateDecision(evaluations, metricPaths, [
    'citation-precision',
    'citation-recall',
    'fact-coverage',
    'answer-evaluation',
  ]);
  return { evaluations, decision, providerCalls };
}

async function evaluateMultilingual({ rows, context }) {
  const evaluations = [];
  let providerCalls = 0;
  const languageKeys = ['korean', 'english', 'latin'];
  for (const row of rows) {
    const started = performance.now();
    let result = null;
    let errorKind = null;
    const languages = row.expect?.languages ?? {};
    const expectedPaths = [...new Set(languageKeys.flatMap((language) => languages[language] ?? []))];
    const filters = { pathPrefixes: expectedPaths };
    try {
      const review = await runReviewCase({
        ...context,
        question: row.text,
        scopes: [],
        filters,
        signal: context.makeSignal(),
        providerCounter: { get calls() { return providerCalls; }, set calls(value) { providerCalls = value; } },
      });
      result = review.result;
    } catch {
      errorKind = 'error';
    }
    const elapsedMs = Math.round(performance.now() - started);
    const classified = result ? classifyReview(result) : { status: 'unmeasured', outcome: 'error', coverage: null, evidence: null };
    const evidence = classified.evidence;
    const hits = Object.fromEntries(
      languageKeys.map((language) => [
        `${language}Hit`,
        evidence
          ? evidence.some((item) => (languages[language] ?? []).includes(item.path))
            ? 1
            : 0
          : null,
      ]),
    );
    const hitValues = languageKeys.map((language) => hits[`${language}Hit`]);
    const languageCoverage = hitValues.every((value) => value !== null)
      ? hitValues.reduce((sum, value) => sum + value, 0) / languageKeys.length
      : null;
    if (providerCalls > 0) errorKind = 'provider-called';
    evaluations.push({
      id: row.id,
      set: 'multilingual',
      dataset: null,
      split: null,
      model: null,
      repeat: 0,
      evidenceCriteria: [],
      measurements: {
        retrievalMs: elapsedMs,
        evidenceUtf8Bytes: evidenceSummary(evidence).utf8Bytes,
        ...hits,
        languageCoverage,
      },
      targets: [],
      unmeasured: [],
      errorKind,
      searchPreparation: null,
      gate: gateFor(errorKind === null && classified.status === 'measured'),
    });
  }
  const metricPaths = {
    retrievalMs: (row) => row.measurements.retrievalMs,
    evidenceUtf8Bytes: (row) => row.measurements.evidenceUtf8Bytes,
    koreanHit: (row) => row.measurements.koreanHit,
    englishHit: (row) => row.measurements.englishHit,
    latinHit: (row) => row.measurements.latinHit,
    languageCoverage: (row) => row.measurements.languageCoverage,
  };
  const decision = aggregateDecision(evaluations, metricPaths, []);
  return { evaluations, decision, providerCalls };
}

export function ndcgAt10(ranked, gold) {
  const maxGrade = Math.max(1, ...gold.values());
  const dcg = ranked.slice(0, 10).reduce((sum, path, index) => {
    const grade = gold.get(path) ?? 0;
    return sum + grade / Math.log2(index + 2);
  }, 0);
  const ideal = [...gold.values()].sort((left, right) => right - left).slice(0, 10)
    .reduce((sum, grade, index) => sum + Math.max(0, grade) / Math.log2(index + 2), 0);
  return ideal > 0 ? dcg / ideal : 0;
}

function benchmarkMetrics(rankedPaths, goldRows) {
  const gold = new Map(goldRows.map((row) => [row.path, Number.isFinite(row.grade) ? row.grade : 1]));
  const top = rankedPaths.slice(0, 10);
  const recall10 = gold.size ? top.filter((path) => gold.has(path)).length / gold.size : 0;
  const first = top.findIndex((path) => gold.has(path));
  const mrr10 = first >= 0 ? 1 / (first + 1) : 0;
  return {
    ndcg10: ndcgAt10(top, gold),
    recall10,
    mrr10,
    top1: top[0] !== undefined && gold.has(top[0]) ? 1 : 0,
  };
}

async function evaluateBenchmark({ rows, context }) {
  const evaluations = [];
  for (const row of rows) {
    const started = performance.now();
    let rankedPaths = [];
    let errorKind = null;
    try {
      const scopes = normalizeScopes(row.expect?.scope ?? []);
      const source = await collectLexicalSearchSource({
        app: context.app,
        service: context.service,
        settings: context.settings,
        getCurrentSettings: () => context.settings,
        question: row.text,
        query: row.text,
        signal: context.makeSignal(),
        ...(scopes.length ? { restriction: { scopes } } : {}),
      });
      if (!source || source.candidatesState === 'unavailable') throw new Error('search-unavailable');
      const ordered = source.discoveryCandidates ?? source.candidates ?? [];
      rankedPaths = [...new Set(ordered.map((candidate) => candidate.path))];
    } catch {
      errorKind = 'error';
    }
    const metrics = benchmarkMetrics(rankedPaths, row.expect?.gold ?? []);
    const thresholds = row.expect?.thresholds ?? {};
    const elapsedMs = Math.round(performance.now() - started);
    evaluations.push({
      id: row.id,
      set: 'benchmark',
      dataset: row.dataset,
      split: row.split,
      model: null,
      repeat: 0,
      measurements: { ...metrics, retrievalMs: elapsedMs },
      thresholds: {
        ndcg10: thresholds.ndcg10,
        recall10: thresholds.recall10,
        mrr10: thresholds.mrr10,
      },
      targets: [],
      unmeasured: [],
      errorKind,
      searchPreparation: null,
      gate: gateFor(errorKind === null),
    });
  }
  const groups = {};
  for (const row of evaluations) {
    const key = `${row.dataset}/${row.split}`;
    const bucket = (groups[key] ??= { dataset: row.dataset, split: row.split, count: 0, thresholds: row.thresholds, values: {} });
    bucket.count++;
    for (const metric of ['ndcg10', 'recall10', 'mrr10', 'top1', 'retrievalMs']) {
      (bucket.values[metric] ??= []).push(row.measurements[metric]);
    }
  }
  const benchmarkGroups = {};
  for (const [key, bucket] of Object.entries(groups)) {
    const aggregate = Object.fromEntries(
      Object.entries(bucket.values).map(([metric, values]) => [metric, average(values)]),
    );
    const checks = ['ndcg10', 'recall10', 'mrr10'].map((metric) => ({
      name: `${metric}-threshold`,
      pass:
        typeof bucket.thresholds[metric] !== 'number' ||
        (aggregate[metric] !== null && aggregate[metric] + 1e-9 >= bucket.thresholds[metric]),
      detail: `${aggregate[metric] ?? 'unknown'} / ${bucket.thresholds[metric] ?? 'none'}`,
    }));
    benchmarkGroups[key] = {
      count: bucket.count,
      dataset: bucket.dataset,
      split: bucket.split,
      thresholds: bucket.thresholds,
      measurements: aggregate,
      ok: checks.every((check) => check.pass),
      checks,
    };
  }
  const metricPaths = {
    retrievalMs: (row) => row.measurements.retrievalMs,
    ndcg10: (row) => row.measurements.ndcg10,
    recall10: (row) => row.measurements.recall10,
    mrr10: (row) => row.measurements.mrr10,
    top1: (row) => row.measurements.top1,
  };
  const decision = aggregateDecision(evaluations, metricPaths, []);
  decision.byDataset = benchmarkGroups;
  decision.benchmarkGate = {
    ok: Object.values(benchmarkGroups).every((group) => group.ok),
    groups: benchmarkGroups,
  };
  decision.ok = decision.ok && decision.benchmarkGate.ok;
  decision.gate.ok = decision.ok;
  if (!decision.benchmarkGate.ok) {
    for (const [key, group] of Object.entries(benchmarkGroups)) {
      if (!group.ok) {
        decision.gate.failures.push({
          id: key,
          model: null,
          repeat: 0,
          checks: group.checks.filter((check) => !check.pass).map((check) => check.name),
        });
      }
    }
  }
  return { evaluations, decision };
}

function writeJson(path, value) {
  const fs = require('node:fs');
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const pending = `${path}.pending`;
  fs.writeFileSync(pending, text);
  fs.renameSync(pending, path);
}

export async function runLocalEvaluation(app, options) {
  const fs = require('node:fs');
  const startedAt = new Date().toISOString();
  const writeStatus = (value) => {
    try {
      writeJson(options.statusPath, value);
    } catch {
      // 상태 파일 실패는 원문 없는 실패 보고로 닫습니다.
    }
  };
  let lease = null;
  let released = false;
  try {
    appLogger.configure({ mirrorToConsole: false, minLevel: 'fatal', maxEntries: 1 });
    const job = JSON.parse(fs.readFileSync(options.jobPath, 'utf8'));
    const plugin = app.plugins?.plugins?.['superpower-inside'];
    if (!plugin || typeof plugin.acquireRagEngineOnlySnapshot !== 'function') {
      writeJson(options.outputPath, { status: 'blocked', reason: 'engine-only-snapshot-required' });
      writeStatus({ completed: true, status: 'blocked' });
      return;
    }
    lease = await plugin.acquireRagEngineOnlySnapshot();
    if (!lease?.lexicalIndexService) {
      writeJson(options.outputPath, { status: 'blocked', reason: 'engine-only-snapshot-unavailable' });
      writeStatus({ completed: true, status: 'blocked' });
      return;
    }
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), job.timeoutMs ?? 600_000);
    const context = {
      app,
      service: lease.lexicalIndexService,
      settings: plugin.settings,
      lease,
      makeSignal: () => controller.signal,
    };
    const sets = Array.isArray(job.sets) ? job.sets : [];
    const evaluations = [];
    let providerCalls = 0;
    let unmeasured = [];
    let decision = null;
    try {
      if (sets.includes('user')) {
        if (!validPlan(job.evidencePlan)) throw new Error('invalid-plan');
        const result = await evaluateUser({ rows: job.evidencePlan.rows, context });
        evaluations.push(...result.evaluations);
        providerCalls += result.providerCalls;
        unmeasured = [...new Set([...unmeasured, ...result.decision.unmeasured])];
      }
      if (sets.includes('multilingual')) {
        const result = await evaluateMultilingual({ rows: job.questions?.multilingual ?? [], context });
        evaluations.push(...result.evaluations);
        providerCalls += result.providerCalls;
        unmeasured = [...new Set([...unmeasured, ...result.decision.unmeasured])];
      }
      if (sets.includes('benchmark')) {
        const result = await evaluateBenchmark({ rows: job.questions?.benchmark ?? [], context });
        evaluations.push(...result.evaluations);
        unmeasured = [...new Set([...unmeasured, ...result.decision.unmeasured])];
        decision = result.decision;
      }
      if (sets.includes('user') || sets.includes('multilingual')) {
        const combined = aggregateDecision(
          evaluations.filter((row) => row.set !== 'benchmark'),
          {
            retrievalMs: (row) => row.measurements.retrievalMs,
            evidenceUtf8Bytes: (row) => row.measurements.evidenceUtf8Bytes,
            evidenceCoverage: (row) => row.measurements.evidenceCoverage,
            conditionCoverage: (row) => row.measurements.conditionCoverage,
            exceptionCoverage: (row) => row.measurements.exceptionCoverage,
            qualificationCoverage: (row) => row.measurements.qualificationCoverage,
            koreanHit: (row) => row.measurements.koreanHit,
            englishHit: (row) => row.measurements.englishHit,
            latinHit: (row) => row.measurements.latinHit,
            languageCoverage: (row) => row.measurements.languageCoverage,
          },
          unmeasured,
        );
        decision = decision
          ? {
              ...decision,
              total: evaluations.length,
              gatePassed: evaluations.filter((row) => row.gate?.ok).length,
              gateFailed: evaluations.filter((row) => !row.gate?.ok).length,
              gateRate: evaluations.length
                ? evaluations.filter((row) => row.gate?.ok).length / evaluations.length
                : 0,
              bySet: { ...decision.bySet, ...combined.bySet },
              latency: { ...decision.latency, ...combined.latency },
              unmeasured: [...new Set([...unmeasured, ...(decision.unmeasured ?? [])])],
              blocked: {
                count: evaluations.filter((row) => row.errorKind).length,
                byReason: Object.fromEntries(
                  Object.entries(
                    evaluations
                      .filter((row) => row.errorKind)
                      .reduce((counts, row) => {
                        counts[row.errorKind] = (counts[row.errorKind] ?? 0) + 1;
                        return counts;
                      }, {}),
                  ),
                ),
                bySet: combined.blocked.bySet,
              },
            }
          : combined;
        if (!decision.gate) decision.gate = { ok: true, minGateRate: 1, failures: [] };
        decision.gate.ok = decision.gateFailed === 0;
        decision.ok = decision.gateFailed === 0;
        if (decision.benchmarkGate) {
          decision.ok = decision.ok && decision.benchmarkGate.ok;
          decision.gate.ok = decision.ok;
        }
      }
      const report = {
        schemaVersion: 6,
        measurementMode: 'search-only-engine-only',
        startedAt,
        finishedAt: new Date().toISOString(),
        pluginVersion: plugin.manifest?.version ?? null,
        sets,
        results: [],
        evaluations,
        decision,
        unmeasured,
        status: { running: false, completed: true, stage: 'done', reason: null },
        modelEvaluation: { status: 'blocked', reason: 'provider-not-configured' },
        ledger: { provider: providerCalls, embedding: 0, network: 0, releases: 1 },
        lease: { released: true },
      };
      released = true;
      lease.release();
      writeJson(options.outputPath, report);
      writeStatus({ completed: true, status: 'complete', cases: evaluations.length });
    } finally {
      clearTimeout(deadline);
    }
  } catch {
    if (lease && !released) {
      try { lease.release(); } catch { /* 정리 실패는 상태로만 남깁니다. */ }
    }
    try { writeJson(options.outputPath, { status: 'failed', reason: 'local-eval-failed' }); } catch { /* 무시 */ }
    writeStatus({ completed: true, status: 'failed' });
  }
}
