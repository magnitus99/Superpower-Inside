import { parseUserQuestions } from './user-questions.mjs';
import { validateVaultGoldDocument } from './quality-gold.mjs';

export { validateVaultGoldDocument };

export function buildVaultGoldTemplate({ markdown, vault }) {
  if (typeof markdown !== 'string' || typeof vault !== 'string' || !vault.trim()) {
    throw new Error('gold-template-invalid');
  }
  const parsed = parseUserQuestions(markdown);
  if (parsed.questions.length === 0) throw new Error('gold-template-no-questions');
  return {
    version: 1,
    vault: vault.trim(),
    cases: parsed.questions.map((item) => ({
      id: item.id,
      question: item.text,
      terms: [],
      information: [],
      referenceAnswer: item.answer,
      incomplete: true,
    })),
    parseErrors: parsed.errors,
  };
}

export function validateStagedGold(value, vault) {
  const cases = validateVaultGoldDocument(value, vault);
  if (!cases) throw new Error('gold-invalid');
  return cases;
}
