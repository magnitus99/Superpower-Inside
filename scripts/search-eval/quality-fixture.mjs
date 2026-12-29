// 볼트·제품 tokenizer/planner와 독립적으로 수작업한 최소 정보 원장입니다.
const padding = Array.from({ length: 25 }, () => 'Routine inspection records retain descriptive labels and ordinary maintenance notes without another instruction.');
const budget = (maxOverheadBytes, maxNoise, maxDeliveredBytes, maxDuplication = 0) => ({
  maxOverheadBytes,
  maxNoise,
  maxDeliveredBytes,
  maxDuplication,
});

export const qualityFixture = {
  categories: [
    'required-facts',
    'no-answer',
    'hard-exclusion',
    'multilingual-normalization',
    'condition-exception-negation',
    'long-document',
    'comparison-conflict',
    'enumeration',
    'metadata-field',
  ],
  documents: [
    { path: 'synthetic/a.md', text: 'Quartz cooling protocol uses an amber reservoir.\nQuartz links the intake valve to the amber reservoir.\nQuartz restarts only after two cooling cycles.\nQuartz exception: during frost the intake remains closed.\nQuartz capacity is twelve units.' },
    { path: 'synthetic/b.md', text: 'Quartz conflicting register.\nQuartz capacity is fifteen units.' },
    { path: 'synthetic/copy.md', text: 'Quartz capacity is twelve units.' },
    { path: 'synthetic/noise.md', text: 'Quartz catalogue lists decorative colors.' },
    { path: 'excluded/hidden.md', text: 'Quartz secret excluded protocol.' },
    { path: 'synthetic/english.md', text: 'SOLSTICE threshold is seven amperes.\nSOLSTICE routing joins north and south.\nSOLSTICE exception keeps the south gate shut during ice.' },
    { path: 'synthetic/korean.md', text: '항구시험의 저장 한도는 일곱 단위다.\n항구시험은 북쪽 유입구와 남쪽 저장소를 연결한다.\n항구시험은 냉각 두 번을 마친 뒤에만 재개한다.\n항구시험은 결빙 중 유입구를 닫아 둔다.' },
    { path: 'synthetic/window.md', text: ['MERIDIAN begins with three sealed reservoirs.', ...padding, 'MERIDIAN starts only after the east inlet is locked.', ...padding, 'MERIDIAN exception keeps every reservoir sealed during frost.'].join('\n') },
    { path: 'synthetic/unicode.md', text: 'ＲＡＤＩＡＮＣＥ routes east.' },
    { path: 'synthetic/inside-word.md', text: 'Hypergammadelta retains the amber bypass during frost.' },
    { path: 'synthetic/asterline.md', text: 'Asterline uses a ceramic catch basin.\nAsterline drains only after the upstream latch closes.' },
    { path: 'synthetic/brindlewick.md', text: 'Brindlewick routes overflow to a gravel trench.\nBrindlewick bypasses the trench during a sediment alarm.' },
    { path: 'synthetic/negation.md', text: 'BOREAL does not open the outer hatch during frost.\nBOREAL resumes only after two warm cycles complete.' },
    { path: 'synthetic/frontmatter.md', text: '---\ntitle: CALDERA\ntags: [pressure, valve]\n---\nCALDERA keeps the bypass latch closed during frost.' },
  ],
  cases: [{
    id: 'required-information', category: 'required-facts', question: 'Quartz', terms: ['quartz'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(256, 1, 512, 1),
    information: [
      { id: 'fact', kind: 'fact', path: 'synthetic/a.md', line: 1, text: 'Quartz cooling protocol uses an amber reservoir.' },
      { id: 'relation', kind: 'relation', path: 'synthetic/a.md', line: 2, text: 'Quartz links the intake valve to the amber reservoir.' },
      { id: 'condition', kind: 'condition', path: 'synthetic/a.md', line: 3, text: 'Quartz restarts only after two cooling cycles.' },
      { id: 'exception', kind: 'exception', path: 'synthetic/a.md', line: 4, text: 'Quartz exception: during frost the intake remains closed.' },
      { id: 'conflict-left', kind: 'conflict', path: 'synthetic/a.md', line: 5, text: 'Quartz capacity is twelve units.' },
      { id: 'conflict-right', kind: 'conflict', path: 'synthetic/b.md', line: 2, text: 'Quartz capacity is fifteen units.' },
    ],
  }, {
    id: 'no-answer', category: 'no-answer', question: 'zynthar', terms: ['zynthar'], information: [], expectNoAnswer: true,
    hardExcludedPaths: ['excluded/hidden.md'], deliveryBudget: budget(0, 0, 0, 0),
  }, {
    id: 'hard-excluded-only', category: 'hard-exclusion', question: 'secret', terms: ['secret'], information: [], expectNoAnswer: true,
    hardExcludedPaths: ['excluded/hidden.md'], deliveryBudget: budget(0, 0, 0, 0),
  }, {
    id: 'english-relations', category: 'condition-exception-negation', question: 'solstice', terms: ['solstice'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(128, 0, 256, 0),
    information: [
      { id: 'threshold', kind: 'fact', path: 'synthetic/english.md', line: 1, text: 'SOLSTICE threshold is seven amperes.' },
      { id: 'routing', kind: 'relation', path: 'synthetic/english.md', line: 2, text: 'SOLSTICE routing joins north and south.' },
      { id: 'ice-exception', kind: 'exception', path: 'synthetic/english.md', line: 3, text: 'SOLSTICE exception keeps the south gate shut during ice.' },
    ],
  }, {
    id: 'korean-conditions', category: 'condition-exception-negation', question: '항구시험', terms: ['항구시험'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(128, 0, 512, 0),
    information: [
      { id: 'capacity', kind: 'fact', path: 'synthetic/korean.md', line: 1, text: '항구시험의 저장 한도는 일곱 단위다.' },
      { id: 'inlet-relation', kind: 'relation', path: 'synthetic/korean.md', line: 2, text: '항구시험은 북쪽 유입구와 남쪽 저장소를 연결한다.' },
      { id: 'restart-condition', kind: 'condition', path: 'synthetic/korean.md', line: 3, text: '항구시험은 냉각 두 번을 마친 뒤에만 재개한다.' },
      { id: 'frost-exception', kind: 'exception', path: 'synthetic/korean.md', line: 4, text: '항구시험은 결빙 중 유입구를 닫아 둔다.' },
    ],
  }, {
    id: 'multi-chunk-conditions', category: 'long-document', question: 'meridian', terms: ['meridian'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(6000, 0, 7000, 0),
    information: [
      { id: 'reservoirs', kind: 'fact', path: 'synthetic/window.md', line: 1, text: 'MERIDIAN begins with three sealed reservoirs.' },
      { id: 'locked-condition', kind: 'condition', path: 'synthetic/window.md', line: 27, text: 'MERIDIAN starts only after the east inlet is locked.' },
      { id: 'sealed-exception', kind: 'exception', path: 'synthetic/window.md', line: 53, text: 'MERIDIAN exception keeps every reservoir sealed during frost.' },
    ],
  }, {
    id: 'normalized-body', category: 'multilingual-normalization', question: 'radiance', terms: ['radiance'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(128, 0, 256, 0),
    information: [
      { id: 'unicode-route', kind: 'relation', path: 'synthetic/unicode.md', line: 1, text: 'ＲＡＤＩＡＮＣＥ routes east.' },
    ],
  }, {
    id: 'literal-inside-word', category: 'multilingual-normalization', question: 'gammad', terms: ['gammad'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(128, 0, 256, 0),
    information: [
      { id: 'inside-word-condition', kind: 'condition', path: 'synthetic/inside-word.md', line: 1, text: 'Hypergammadelta retains the amber bypass during frost.' },
    ],
  }, {
    id: 'two-facet-comparison', category: 'comparison-conflict', question: 'Compare Asterline and Brindlewick', terms: ['asterline', 'brindlewick'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(256, 0, 512, 0),
    information: [
      { id: 'catch-basin', kind: 'fact', path: 'synthetic/asterline.md', line: 1, text: 'Asterline uses a ceramic catch basin.' },
      { id: 'draining-condition', kind: 'condition', path: 'synthetic/asterline.md', line: 2, text: 'Asterline drains only after the upstream latch closes.' },
      { id: 'overflow-relation', kind: 'relation', path: 'synthetic/brindlewick.md', line: 1, text: 'Brindlewick routes overflow to a gravel trench.' },
      { id: 'sediment-exception', kind: 'exception', path: 'synthetic/brindlewick.md', line: 2, text: 'Brindlewick bypasses the trench during a sediment alarm.' },
    ],
  }, {
    id: 'conflict-capacity', category: 'comparison-conflict', question: 'Quartz capacity', terms: ['quartz', 'capacity'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(512, 1, 512, 1),
    information: [
      { id: 'capacity-left', kind: 'conflict', path: 'synthetic/a.md', line: 5, text: 'Quartz capacity is twelve units.' },
      { id: 'capacity-right', kind: 'conflict', path: 'synthetic/b.md', line: 2, text: 'Quartz capacity is fifteen units.' },
    ],
  }, {
    id: 'negation-condition', category: 'condition-exception-negation', question: 'BOREAL', terms: ['boreal'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(128, 0, 256, 0),
    information: [
      { id: 'not-open', kind: 'exception', path: 'synthetic/negation.md', line: 1, text: 'BOREAL does not open the outer hatch during frost.' },
      { id: 'warm-cycles', kind: 'condition', path: 'synthetic/negation.md', line: 2, text: 'BOREAL resumes only after two warm cycles complete.' },
    ],
  }, {
    id: 'metadata-field', category: 'metadata-field', question: 'caldera', terms: ['caldera'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(256, 0, 256, 0),
    information: [
      { id: 'frontmatter-body', kind: 'fact', path: 'synthetic/frontmatter.md', line: 5, text: 'CALDERA keeps the bypass latch closed during frost.' },
    ],
  }, {
    id: 'enumeration-list', category: 'enumeration', question: 'Quartz 문서 목록 알려줘', terms: ['quartz'], hardExcludedPaths: ['excluded/hidden.md'],
    deliveryBudget: budget(512, 3, 512, 0),
    information: [
      { id: 'quartz-fact', kind: 'fact', path: 'synthetic/a.md', line: 1, text: 'Quartz cooling protocol uses an amber reservoir.' },
    ],
  }],
};
