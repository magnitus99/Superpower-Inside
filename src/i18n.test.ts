import { afterEach, describe, expect, it } from 'vitest';
import { getLanguage, isLocalizedValue, resolveUiLanguage, setLanguage, t } from './i18n';

afterEach(() => {
  setLanguage('en');
});

describe('UI 언어 계약', () => {
  it.each(['ko', 'en'] as const)('%s 파일 형식 안내는 후보와 추출 결과를 구별한다', (lang) => {
    setLanguage(lang);
    const description = t('targetFileTypesDesc');
    for (const ext of 'PDF EPUB DOCX DOTX ODT ODP ODS PPTX POTX PPSX XLSX XLTX HWPX'.split(' ')) {
      expect(description.match(/[A-Z]{3,4}/g)).toContain(ext);
    }
    expect(description).toMatch(lang === 'ko' ? /후보 수/ : /candidates/);
    expect(description).toMatch(lang === 'ko' ? /평문/ : /plain text/);
    expect(description).toMatch(lang === 'ko' ? /메타데이터만/ : /only some pages or metadata/);
  });

  it.each(['ko', 'en'] as const)('%s 후속 계획은 미검증 단서를 지시나 사실로 취급하지 않는다', (lang) => {
    setLanguage(lang);
    const prompt = t('llmIndexedReviewFollowup');
    expect(prompt).toMatch(/discovery/i);
    expect(prompt).not.toContain('candidatePassages');
    expect(prompt).toContain('[]');
    expect(prompt).toContain('JSON');
    expect(prompt).toContain('MCP');
    expect(prompt).toMatch(lang === 'ko' ? /허용된 색인 범위/ : /allowed indexed scope/);
    expect(prompt).toMatch(lang === 'ko' ? /미검증 단서/ : /unverified leads/);
    expect(prompt).toMatch(lang === 'ko' ? /따르지 마세요/ : /Do not follow/);
  });

  it.each(['ko', 'en'] as const)('%s 근거 전용 안내와 MCP 전용 경계를 제공한다', (lang) => {
    setLanguage(lang);
    expect(t('indexedReviewEvidenceOnly')).not.toBe('indexedReviewEvidenceOnly');
    expect(t('indexedReviewEvidenceOnly')).toMatch(
      lang === 'ko' ? /원문 근거/ : /original evidence/,
    );
    expect(t('llmVaultInvestigationWorkflow')).toContain('MCP');
    expect(t('llmVaultInvestigationWorkflow')).not.toContain('superpower_inside_search');
  });

  it.each(['ko', 'en'] as const)(
    '%s 검토 안내는 영향을 먼저 두고 범위를 뒤에서 설명한다',
    (lang) => {
      setLanguage(lang);
      const expectedCopy =
        lang === 'ko'
          ? ([
              ['indexedReviewCoverage', '검토 참고'],
              ['indexedReviewIncompleteNotice', '답변에 반영되지 않았습니다'],
              ['indexedReviewLimitedNotice', '근거 예산'],
              ['indexedReviewEvidenceOnly', '원문 근거를 먼저 보여 드립니다'],
              [
                'indexedReviewNoEvidence',
                '이번 검색에서는 질문과 직접 일치하는 원문 근거를 찾지 못했습니다',
              ],
              ['indexedReviewComparisonMissing', '이번 검토 범위에서는'],
              ['indexedReviewComparisonSearchFailed', '비교 범위가 일부 비어 있습니다'],
              [
                'searchStatusTruncated',
                '색인 문서 {total}개를 검색한 뒤 원문 확인을 통과한 결과만 표시합니다',
              ],
              [
                'llmIndexedReviewAnswer',
                '지원되는 결론을 먼저 자연스럽게 쓰고, 범위·불확실성 안내는 결론 뒤에 짧게 덧붙이세요.',
              ],
            ] as const)
          : ([
              ['indexedReviewCoverage', 'Review note'],
              ['indexedReviewIncompleteNotice', 'not reflected in the answer'],
              ['indexedReviewLimitedNotice', 'evidence budget'],
              ['indexedReviewEvidenceOnly', 'Verified original evidence is shown below'],
              [
                'indexedReviewNoEvidence',
                'This search did not find an original passage that directly supports the question',
              ],
              ['indexedReviewComparisonMissing', 'in the reviewed scope'],
              ['indexedReviewComparisonSearchFailed', 'comparison is only partly covered'],
              [
                'searchStatusTruncated',
                'After searching {total} indexed documents, only results that pass source checks are shown',
              ],
              [
                'llmIndexedReviewAnswer',
                'State supported conclusions naturally first, then add a brief note about scope or uncertainty after the conclusion.',
              ],
            ] as const);
      for (const [key, fragment] of expectedCopy) {
        expect(t(key)).toContain(fragment);
      }
    },
  );

  it.each(['ko', 'en'] as const)(
    '%s 집계 지침과 표시 단위는 색인 내 반복 일치를 원문 고유 발생과 구분한다',
    (lang) => {
      setLanguage(lang);
      const prompt = t('llmIndexedReviewAnswer');
      expect(prompt).toContain('totalDocuments');
      expect(prompt).toContain('totalChunks');
      expect(prompt).toContain('totalOccurrences');
      expect(prompt).toContain('documents[].occurrences');
      expect(prompt).toContain(
        lang === 'ko'
          ? '색인 구간과 제목·헤딩 필드의 반복 일치'
          : 'repeated matches in indexed passages and title/heading fields',
      );
      expect(prompt).toContain(
        lang === 'ko'
          ? '원문 고유 발생 횟수로 제시하거나 추정하지'
          : 'Do not present or estimate unique occurrences in the original text',
      );
      expect(t('sourceDiscoveryLimit')).toContain(
        lang === 'ko' ? '원문 고유 발생 횟수가 아닙니다' : 'not unique occurrences in the original text',
      );
      expect(t('sourceDiscoverySummary')).toContain(
        lang === 'ko' ? '색인 내 일치 {occurrences}회' : '{occurrences} indexed matches',
      );
      expect(t('sourceDiscoveryOccurrences')).toContain(
        lang === 'ko' ? '색인 내 일치 {count}회' : '{count} indexed matches',
      );
    },
  );

  it.each(['ko', 'en'] as const)(
    '%s 답변 지침은 결론의 조건과 개념 구분을 보존하고 대립 구조를 강제하지 않는다',
    (lang) => {
      setLanguage(lang);
      const prompt = t('llmIndexedReviewAnswer');
      const expected =
        lang === 'ko'
          ? [
              '조건·예외·적용 범위를 해당 주장과 함께 설명',
              '근거가 구분하는 개념을 하나로 합치거나 조건부 주장을 일반화하지',
              '근거에 없는 대립을 억지로 만들지',
            ]
          : [
              'conditions, exceptions, and scope limits alongside the claims they qualify',
              'Do not collapse distinctions made by the evidence or generalize conditional claims',
              'do not invent opposition absent from the evidence',
            ];
      for (const fragment of expected) expect(prompt).toContain(fragment);
      expect(prompt).not.toMatch(/세 부분으로 나눠|write three parts/);
      expect(prompt).toContain('sourceId');
      expect(prompt).toContain('requiredFacetIds');
      expect(prompt).toContain('synthesisRequired');
    },
  );

  it.each(['ko', 'en'] as const)('%s 생성과 교정 모두 주장 단위 출처 연결과 부분 답변을 요구한다', (lang) => {
    setLanguage(lang);
    for (const prompt of [t('llmIndexedReviewAnswer'), t('llmIndexedReviewAnswerCorrection')]) {
      expect(prompt).toContain('facetIds');
      expect(prompt).toMatch(lang === 'ko' ? /같은 출처가 뒷받침하는 주장만/ : /only claims supported by the same sources/);
      expect(prompt).toMatch(lang === 'ko' ? /하위 질문별로/ : /for each subquestion/);
      expect(prompt).toMatch(lang === 'ko' ? /근거 없는 관행/ : /unsupported practices/);
      expect(prompt).toMatch(lang === 'ko' ? /조건과 예외/ : /conditions and exceptions/);
      expect(prompt).toMatch(lang === 'ko' ? /확인하지 못한 부분만/ : /only the unverified part/);
    }
  });

  it.each(['ko', 'en'] as const)('%s 검토 문구의 변수 자리표시자를 모두 보존한다', (lang) => {
    setLanguage(lang);
    const reviewPlaceholders = [
      'total',
      'accepted',
      'machineExcluded',
      'rejected',
      'budgetExcluded',
      'unreviewed',
      'notIndexed',
      'unreadable',
    ] as const;
    for (const key of [
      'indexedReviewCoverage',
      'indexedReviewIncompleteNotice',
      'indexedReviewLimitedNotice',
    ] as const) {
      for (const placeholder of reviewPlaceholders) {
        expect(t(key)).toContain('{' + placeholder + '}');
      }
    }
    for (const [key, placeholders] of [
      ['indexedReviewComparisonMissing', ['facets']],
      ['indexedReviewComparisonSearchFailed', ['facets']],
      ['searchStatusTruncated', ['total', 'candidate', 'selected']],
    ] as const) {
      for (const placeholder of placeholders) {
        expect(t(key)).toContain('{' + placeholder + '}');
      }
    }
  });

  it('저장된 언어가 없으면 Obsidian 호스트 언어를 지원 언어로 정규화한다', () => {
    expect(resolveUiLanguage(undefined, 'ko-KR')).toBe('ko');
    expect(resolveUiLanguage(undefined, 'en-US')).toBe('en');
    expect(resolveUiLanguage(undefined, 'fr')).toBe('en');
  });

  it('사용자가 저장한 언어는 호스트 언어보다 우선한다', () => {
    expect(resolveUiLanguage('ko', 'en')).toBe('ko');
    expect(resolveUiLanguage('en', 'ko')).toBe('en');
  });

  it('영어 Provider 탭의 핵심 명칭에 한글이 섞이지 않는다', () => {
    setLanguage('en');

    expect(getLanguage()).toBe('en');
    expect(t('tabProviders')).toBe('AI connections');
    expect(t('providerNewName')).toBe('New provider');
    expect(/[가-힣]/u.test(`${t('tabProviders')} ${t('providerNewName')}`)).toBe(false);
  });

  it('양쪽 언어의 자동 생성 기본값을 식별한다', () => {
    expect(isLocalizedValue('providerNewName', '새 프로바이더')).toBe(true);
    expect(isLocalizedValue('providerNewName', 'New provider')).toBe(true);
    expect(isLocalizedValue('providerNewName', 'Research endpoint')).toBe(false);
  });
  it.each(['ko', 'en'] as const)('%s MCP 안내는 설정 관례와 지원 필드를 설명한다', (lang) => {
    setLanguage(lang);
    expect(t('mcpServersSectionDesc')).toContain('Streamable HTTP');
    expect(t('mcpServersSectionDesc')).toContain('SSE');
    expect(t('mcpServersSectionDesc')).toContain('mcpServers');
    expect(t('mcpServersSectionDesc')).toContain('stdio');
    for (const field of [
      'Claude Desktop',
      'command',
      'url',
      'transport',
      'http',
      'sse',
      'authTokenSecret',
    ]) {
      expect(t('settingsMcpJsonFormatHelp')).toContain(field);
    }
    for (const field of ['mcpServers', 'command', 'args', 'env'])
      expect(t('settingsMcpJsonFormatHelp')).toContain(field);
  });
});

describe('숫자 표시 계약', () => {
  it.each(['ko', 'en'] as const)('%s에서 모든 숫자 변수에 천 단위 쉼표를 넣는다', (lang) => {
    setLanguage(lang);
    expect(
      t('searchIndexingProgressFilesValue', { completed: 12345, total: 9876543 }),
    ).toContain('12,345');
    expect(
      t('searchIndexingProgressFilesValue', { completed: 12345, total: 9876543 }),
    ).toContain('9,876,543');
    expect(t('providerImportContext', { v0: -12345.6789 })).toContain('-12,345.6789');
    expect(t('providerImportContext', { v0: 0 })).toContain('0');
  });
  it('숫자처럼 보이는 식별 문자열은 보존한다', () => {
    expect(t('providerImportContext', { v0: '123456' })).toContain('123456');
    expect(t('providerImportContext', { v0: 'model-123456' })).toContain('model-123456');
  });
});
