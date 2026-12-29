// 합성 문서를 고정 시드로 생성하고 제품 lexical index의 전수 일치 원장을
// 독립 Ctrl+F oracle과 문서·라인·발생·정규화 바이트 주소 단위로 대조합니다.
import { auditLiteralInventory, lexicalOracle } from './quality-oracle.mjs';

const LATIN_WORDS = ['amber', 'frost', 'valve', 'reservoir', 'alpha', 'beta', 'quartz', 'lattice', 'relay', 'signal', 'intake', 'cooling'];
const KOREAN_WORDS = ['저장소', '유입구', '냉각', '결빙', '점검', '기록', '압력', '센서', '한도', '재개'];
const NEAR_MISS = ['zynthar', 'quorom', 'gammadelta', 'radianse'];

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const normalize = (text) => text.normalize('NFKC').toLowerCase();

function fullwidth(text) {
  let result = '';
  for (const character of text) {
    const code = character.codePointAt(0);
    if (code >= 0x21 && code <= 0x7e) result += String.fromCodePoint(code + 0xfee0);
    else if (character === ' ') result += '\u3000';
    else result += character;
  }
  return result;
}

function needleVariants(raw, random) {
  const normalized = normalize(raw);
  if (normalized.length < 2 || normalized.includes('\n')) return [];
  const variants = new Set([raw]);
  const upper = raw.toUpperCase();
  if (upper !== raw) variants.add(upper);
  const decomposed = normalized.normalize('NFD');
  if (decomposed !== normalized) variants.add(decomposed);
  if (/^[\x20-\x7e]+$/.test(normalized)) variants.add(fullwidth(normalized));
  const latin = normalized.replace(/[^a-z]+/g, '');
  if (latin.length >= 3) {
    const word = LATIN_WORDS[Math.floor(random() * LATIN_WORDS.length)];
    if (word.includes(latin.slice(0, 2))) variants.add(word.toUpperCase());
  }
  return [...variants].filter((variant) => variant.length > 0 && normalize(variant) === normalized);
}

function makeLine(random, lineNumber) {
  const word = LATIN_WORDS[Math.floor(random() * LATIN_WORDS.length)];
  const second = LATIN_WORDS[Math.floor(random() * LATIN_WORDS.length)];
  const korean = KOREAN_WORDS[Math.floor(random() * KOREAN_WORDS.length)];
  const mode = Math.floor(random() * 8);
  switch (mode) {
    case 0:
      return `${word.toUpperCase()} ${second} ${korean} ${lineNumber}`;
    case 1:
      return `${word} does not open ${second} during frost`;
    case 2:
      return `${word} restarts only after two ${second} cycles`;
    case 3:
      return `${korean}은 결빙 중 ${second} 유입구를 닫아 둔다`;
    case 4:
      return `aaaaa ${word} ${second} aaaaa`;
    case 5:
      return `ＲＡＤＩＡＮＣＥ ${word} ${normalize(`${word}`).normalize('NFD')} ${second}`;
    case 6:
      return `ﬃx ${word} ${korean} ${second} \(${lineNumber}\)`;
    default:
      return `${word}-${lineNumber} exception keeps ${korean} ${second} closed`;
  }
}

export function generateFuzzFixture({ seed = 20261219, cases = 8, documents = 8 } = {}) {
  if (!Number.isInteger(seed) || !Number.isInteger(cases) || cases < 1 || !Number.isInteger(documents) || documents < 3) {
    throw new Error('invalid-fuzz-options');
  }
  const random = mulberry32(seed);
  const specs = [];
  const allowedCount = Math.max(3, documents - 2);
  for (let index = 0; index < documents; index += 1) {
    const excluded = index >= allowedCount;
    const path = `${excluded ? 'excluded' : 'synthetic'}/fuzz-${String(index).padStart(2, '0')}.md`;
    const title = LATIN_WORDS[Math.floor(random() * LATIN_WORDS.length)];
    const lines = [
      '---',
      `title: ${title}`,
      `tags: [fuzz, ${KOREAN_WORDS[Math.floor(random() * KOREAN_WORDS.length)]}]`,
      '---',
      `# ${title} heading`,
      makeLine(random, 6),
      makeLine(random, 7),
      makeLine(random, 8),
      makeLine(random, 9),
      'aaａ ffi ffi ffi',
    ];
    specs.push({ path, text: lines.join('\n') });
  }
  const excludedPaths = specs.filter((document) => document.path.startsWith('excluded/')).map((document) => document.path);
  const casesOut = [];
  for (let caseIndex = 0; caseIndex < cases; caseIndex += 1) {
    const doc = specs[Math.floor(random() * specs.length)];
    const lines = doc.text.split('\n');
    const line = lines[5 + Math.floor(random() * Math.min(5, lines.length - 5))];
    const normalizedLine = normalize(line);
    const needles = [];
    const words = normalizedLine.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2);
    if (words.length) {
      const word = words[Math.floor(random() * words.length)];
      needles.push(...needleVariants(word, random));
    }
    const start = Math.floor(random() * Math.max(1, normalizedLine.length - 3));
    const rawSlice = line.slice(Math.min(start, Math.max(0, line.length - 2)), Math.min(line.length, Math.min(start, Math.max(0, line.length - 2)) + 2 + Math.floor(random() * 4)));
    if (rawSlice) needles.push(...needleVariants(rawSlice, random));
    if (normalizedLine.includes(' ')) {
      const parts = normalizedLine.split(' ');
      if (parts.length >= 2) {
        const phraseIndex = Math.floor(random() * (parts.length - 1));
        const phrase = `${parts[phraseIndex]} ${parts[phraseIndex + 1]}`.trim();
        if (phrase.length >= 3) needles.push(phrase.toUpperCase(), fullwidth(phrase));
      }
    }
    if (normalizedLine.includes('aaaaa')) needles.push('aa', 'aaa', 'aaaa');
    needles.push(NEAR_MISS[Math.floor(random() * NEAR_MISS.length)]);
    const uniqueNeedles = [...new Set(needles.filter((needle) => typeof needle === 'string' && needle.trim().length > 0))];
    const discoveryTerms = [...new Set(words.filter((word) => !/^[0-9]+$/.test(word) && word.length >= 2))].slice(0, 3);
    casesOut.push({
      id: caseIndex,
      needles: uniqueNeedles,
      terms: uniqueNeedles,
      discoveryTerms,
      discoveryQuestion: discoveryTerms.join(' '),
      hardExcludedPaths: excludedPaths,
    });
  }
  return { seed, documents: specs, cases: casesOut, excludedPaths };
}

export async function runFuzzQuality(runtime, ledger, options = {}) {
  const fixture = generateFuzzFixture(options);
  const product = await runtime.createSyntheticProduct(fixture.documents, ledger);
  let checks = 0;
  let failures = 0;
  let oracleDocuments = 0;
  let oraclePassages = 0;
  let oracleOccurrences = 0;
  let discoveryMissing = 0;
  try {
    const allowedPaths = await product.host.getCandidatePaths();
    for (const testCase of fixture.cases) {
      const oracle = lexicalOracle(fixture.documents, testCase.needles, testCase.hardExcludedPaths);
      oracleDocuments += oracle.documents;
      oraclePassages += oracle.passages;
      oracleOccurrences += oracle.occurrences;
      const handle = await product.host.openLiteralInventory(testCase.needles, undefined, allowedPaths);
      const summary = await handle.getSummary();
      const audit = await auditLiteralInventory(
        testCase,
        { status: 'complete', summary },
        (index) => handle.readPage(index),
        fixture.documents,
        allowedPaths,
        lexicalOracle,
        oracle,
      );
      await handle.close();
      checks += 1;
      if (!audit.passed || audit.discoveryMissing !== 0) failures += 1;
      if (testCase.discoveryQuestion) {
        const discoveryOracle = lexicalOracle(fixture.documents, testCase.discoveryTerms, testCase.hardExcludedPaths);
        const source = await runtime.collectIndexedSearchSource(product.host, testCase.discoveryQuestion);
        const discovered = new Set((source?.discoveryCandidates ?? []).map((item) => item.path));
        const missing = discoveryOracle.rows.filter((row) => !discovered.has(row.path)).length;
        const leaked = fixture.excludedPaths.some((path) => discovered.has(path));
        await source?.release?.();
        checks += 1;
        discoveryMissing += missing;
        if (missing > 0 || leaked) failures += 1;
      }
    }
    return {
      passed: failures === 0 && checks > 0,
      cases: fixture.cases.length,
      documents: fixture.documents.length,
      checks,
      failures,
      oracleDocuments,
      oraclePassages,
      oracleOccurrences,
      discoveryMissing,
      seed: fixture.seed,
    };
  } finally {
    product.close();
  }
}
