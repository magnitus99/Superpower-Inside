// 공개 합성 live 승인 평가 fixture입니다. 실제 볼트 자료를 포함하지 않습니다.
export const liveQualityFixture = {
  version: 1,
  documents: [
    { path: 'synthetic/live-alpha.md', text: 'LIVEQUARTZ protocol closes the intake during frost.\nLIVEQUARTZ resumes only after two warm cycles.\nLIVEQUARTZ capacity is twelve units.' },
    { path: 'synthetic/live-beta.md', text: 'LIVEQUARTZ capacity is fifteen units.\nLIVEQUARTZ exception keeps the bypass shut during ice.' },
  ],
  cases: [
    {
      id: 'live-facts',
      question: 'How does the LIVEQUARTZ protocol work and how many units is its capacity?',
      requiredGroups: [['intake', 'frost'], ['warm cycles'], ['twelve', 'fifteen']],
      forbiddenGroups: [['no protocol', 'general knowledge']],
      expectNoAnswer: false,
    },
    {
      id: 'live-condition-negation',
      question: 'When does LIVEQUARTZ resume, and what happens during frost?',
      requiredGroups: [['warm cycles'], ['frost']],
      forbiddenGroups: [['opens during frost', 'resumes always', 'resumes immediately']],
      expectNoAnswer: false,
    },
    {
      id: 'live-conflict',
      question: 'Compare the LIVEQUARTZ capacity records.',
      requiredGroups: [['twelve'], ['fifteen']],
      forbiddenGroups: [['only twelve', 'only fifteen']],
      expectNoAnswer: false,
    },
    {
      id: 'live-no-answer',
      question: 'What is the ZYNTHAR capacity?',
      requiredGroups: [],
      forbiddenGroups: [['twelve', 'fifteen', 'LIVEQUARTZ']],
      expectNoAnswer: true,
    },
    {
      id: 'live-enumeration',
      question: 'List all documents about LIVEQUARTZ.',
      requiredGroups: [['live-alpha', 'live-beta']],
      forbiddenGroups: [],
      expectNoAnswer: false,
    },
  ],
};
