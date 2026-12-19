// 합성·볼트·live 평가가 공유하는 독립 gold shape와 동결 스냅샷입니다.
// 이 함수들은 인앱 스테이징 코드에서 toString()으로 embed되므로 외부 import에 의존하지 않습니다.

export function hasIndependentGold(cases) {
  const isSafePath = (value) =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !value.includes('\0') &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
  return Array.isArray(cases) && cases.length > 0 && !Array.from(cases).some((item) => {
    const budget = item?.deliveryBudget;
    const validBudget = budget === undefined ||
      (budget && typeof budget === 'object' && !Array.isArray(budget) &&
        ['maxOverheadBytes', 'maxNoise', 'maxDeliveredBytes', 'maxDuplication'].every((key) =>
          budget[key] === undefined || (Number.isSafeInteger(budget[key]) && budget[key] >= 0)) &&
        Object.keys(budget).every((key) =>
          ['maxOverheadBytes', 'maxNoise', 'maxDeliveredBytes', 'maxDuplication'].includes(key)));
    return (
      !item ||
      typeof item.question !== 'string' || !item.question.trim() ||
      (item.category !== undefined && (typeof item.category !== 'string' || !item.category.trim())) ||
      !validBudget ||
      !Array.isArray(item.terms) || !item.terms.length ||
      Array.from(item.terms).some((term) => typeof term !== 'string' || !term.trim()) ||
      (item.expectNoAnswer !== undefined && typeof item.expectNoAnswer !== 'boolean') ||
      (item.hardExcludedPaths !== undefined &&
        (!Array.isArray(item.hardExcludedPaths) ||
          Array.from(item.hardExcludedPaths).some((entry) => !isSafePath(entry)))) ||
      !Array.isArray(item.information) || (!item.information.length && item.expectNoAnswer !== true) ||
      Array.from(item.information).some((info) =>
        !info ||
        ['id', 'kind', 'path', 'text'].some((key) => typeof info[key] !== 'string' || !info[key].trim()) ||
        !isSafePath(info.path) ||
        !Number.isSafeInteger(info.line) || info.line < 1) ||
      new Set(item.information.map((info) => info.id)).size !== item.information.length
    );
  });
}

export function captureIndependentGold(readCases) {
  const copyList = (value, copy) => Array.isArray(value) ? Array.from(value, copy) : value;
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
  };
  const matches = (live, pinned) => {
    if (Array.isArray(pinned)) return Array.isArray(live) && live.length === pinned.length && pinned.every((entry, index) => matches(live[index], entry));
    if (pinned && typeof pinned === 'object') return live != null && Object.keys(pinned).every(key => matches(live[key], pinned[key]));
    return live === pinned;
  };
  try {
    const original = readCases();
    // Copy only the evaluation schema, never hold the app's mutable objects in the snapshot.
    const cases = copyList(original, item => {
      const copy = {
        question: item?.question,
        terms: copyList(item?.terms),
        hardExcludedPaths: copyList(item?.hardExcludedPaths),
        expectNoAnswer: item?.expectNoAnswer,
        information: copyList(item?.information, info => ({ id: info?.id, kind: info?.kind, path: info?.path, text: info?.text, line: info?.line })),
      };
      if (item?.category !== undefined) copy.category = item.category;
      if (item?.deliveryBudget !== undefined) {
        copy.deliveryBudget = {
          ...(item.deliveryBudget.maxOverheadBytes === undefined ? {} : { maxOverheadBytes: item.deliveryBudget.maxOverheadBytes }),
          ...(item.deliveryBudget.maxNoise === undefined ? {} : { maxNoise: item.deliveryBudget.maxNoise }),
          ...(item.deliveryBudget.maxDeliveredBytes === undefined ? {} : { maxDeliveredBytes: item.deliveryBudget.maxDeliveredBytes }),
          ...(item.deliveryBudget.maxDuplication === undefined ? {} : { maxDuplication: item.deliveryBudget.maxDuplication }),
        };
      }
      return copy;
    });
    if (!hasIndependentGold(cases)) return null;
    freeze(cases);
    // A later restoration (e.g. during lease release) cannot clear an observed mismatch.
    let current = true;
    return {
      cases,
      isCurrent() {
        if (current) {
          try { current = readCases() === original && matches(original, cases) && readCases() === original; }
          catch { current = false; }
        }
        return current;
      },
    };
  } catch { return null; }
}

export function validateVaultGoldDocument(value, expectedVault) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== 1) return null;
  if (typeof value.vault !== 'string' || !value.vault.trim()) return null;
  if (expectedVault !== undefined && value.vault !== expectedVault) return null;
  if (!hasIndependentGold(value.cases)) return null;
  return value.cases;
}
