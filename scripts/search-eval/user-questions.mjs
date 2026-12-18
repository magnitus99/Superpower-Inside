const SESSION_PATTERN = /^##\s+Session\s+(\d+)\s*$/gm;
const QUESTION_PATTERN = /###\s+Question\s*\r?\n+```[^\r\n]*\r?\n([\s\S]*?)\r?\n```/;
const ANSWER_PATTERN = /###\s+Answer\s*\r?\n+```[^\r\n]*\r?\n([\s\S]*?)\r?\n```/;

/**
 * 사용자 제공 질문·참조 답안 Markdown에서 세션별 질문과 답안을 추출합니다.
 * 형식이 맞지 않는 세션은 추측으로 채우지 않고 오류로 남깁니다.
 */
export function parseUserQuestions(markdown) {
  const questions = [];
  const errors = [];
  const starts = [...markdown.matchAll(SESSION_PATTERN)];
  for (const [index, match] of starts.entries()) {
    const start = match.index + match[0].length;
    const end = starts[index + 1]?.index ?? markdown.length;
    const body = markdown.slice(start, end);
    const sessionNumber = Number(match[1]);
    const question = QUESTION_PATTERN.exec(body)?.[1]?.trim();
    const answer = ANSWER_PATTERN.exec(body)?.[1]?.trim();
    if (!Number.isSafeInteger(sessionNumber) || sessionNumber < 1 || !question || !answer) {
      errors.push({ session: match[1], reason: 'invalid-session' });
      continue;
    }
    questions.push({ id: `user-${sessionNumber}`, text: question, answer });
  }
  if (questions.length === 0) errors.push({ session: null, reason: 'no-questions' });
  return { questions, errors };
}
