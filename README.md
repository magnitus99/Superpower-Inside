# Superpower Inside

Ask your vault a question. See the answer with its sources, then keep going — right inside Obsidian. From your material to your next step.

[English](#english) | [한국어](#한국어)

[![Obsidian desktop 1.11.4+](https://img.shields.io/badge/Obsidian-desktop%201.11.4%2B-7c3aed)](https://obsidian.md/plugins?id=superpower-inside)
[![MIT license](https://img.shields.io/badge/license-MIT-16a34a)](LICENSE)

![Superpower Inside — From your material to your next step](media/superpower-inside-community-thumbnail.png)

## English

### Your notes already know the answer

Superpower Inside brings AI into Obsidian, grounded in what you already wrote. Ask in plain language; it finds the passages, compares them, and answers with sources you can open. Free and open source for desktop Obsidian 1.11.4 or later.

**[Install in Obsidian](https://obsidian.md/plugins?id=superpower-inside)** · **[Download the latest release](https://github.com/magnitus99/Superpower-Inside/releases/latest)**

No plugin account or subscription. You choose the AI connection; your provider's account, plan, and usage costs stay separate.

https://github.com/user-attachments/assets/b737eff2-d3e1-40a3-8c54-eaf0e714751c

### The answer is in there somewhere

Your answers are buried across years of Markdown, PDFs, and spreadsheets. Hunting for the right filename can take longer than rereading it, and a general AI chat sounds certain without showing where it got the answer. Superpower Inside starts from what you already wrote.

### From question to answer in three steps

1. **Connect your AI.** Open Settings → AI connections → Add connection. ChatGPT browser sign-in is the default choice; Gemini, Claude, OpenCode, Ollama, OpenRouter, OpenAI API, Command Code, and custom endpoints are also built in. Add a model and select it in chat.
2. **Ask like you would ask a colleague.** Open AI Chat and describe the outcome you need. When scope matters, type `[[` to pick a file, or use `@current`, `@tabs`, or `@#research`.
3. **Check the source, then continue.** Citations record the file, heading, or line behind the answer. Open the source file, copy the link, or insert the passage, then save the answer as a note or keep going.

### Answers that show their work

- **Evidence checked before the answer is written.** With vault search on, it searches the local index, reviews candidate documents within a per-answer review limit, and re-checks every adopted quotation against the current file. If the review cannot finish or coverage is incomplete, it says so instead of padding the answer with general knowledge.
- **Comparisons need evidence on both sides.** Ask where sources agree or disagree; missing support on either side is called out.
- **Your documents, not only your notes.** Read PDF, EPUB, Word, PowerPoint, Excel, OpenDocument, and HWPX files alongside Markdown, text, code, JSON, and CSV. Scanned PDFs use on-device Korean and English OCR. Large files are prepared in the background.
- **Search without an embedding model.** The Vault search panel runs on a local keyword index—nothing to download, no model calls. Filter by folder, extension, tag, or modified time and jump to the exact line. Pause indexing anytime; the existing index stays searchable. Unreadable files are listed with reasons and can be exported to Markdown.
- **Results that move with you.** Edit and resend, regenerate, compare versions, or branch a conversation. Chats save as Markdown notes in your vault by default; find, rename, or delete them from History. Copy an answer, save it to a note, or insert a cited passage.
- **Use the AI you already prefer.** Connect ChatGPT, Gemini, Claude, OpenCode, Ollama, OpenRouter, OpenAI API, Command Code, or a custom endpoint. Where your provider reports quota or credits, the remaining amount shows next to the connection and the chat model picker.
- **Local where it counts.** Search, indexing, and OCR run on your device. Keys and sign-in credentials stay in Obsidian's secret storage on each device, not in vault-synced settings. Query expansion sends only the question, search terms, and language/count hints—never note text or paths. Vault answers send verified excerpts, paths, and line references, not every document's full text.

### Start with a real question

| Try asking | What you get |
| --- | --- |
| What did we decide about the launch, and what is still open? Show sources. | A project recap with checked quotes |
| Compare these sources. Where do they agree, and which side lacks evidence? | A comparison with evidence on both sides or the gap flagged |
| Using @tabs, outline an article and link the material behind each section. | An outline tied to the notes open in your tabs |
| Explain the ideas in @current, then make review questions. | A study guide from the current document |

### Quick answers

**Is it free?** The plugin is free and open source (MIT). You bring your own AI connection, so your provider's plan, limits, and usage costs still apply.

**Do I need an API key?** Not always. ChatGPT browser sign-in is the default connection choice, and Gemini accepts a Google account. Ollama runs locally with no account.

**Does it work offline?** Search, indexing, and PDF OCR run on your device without a connection. AI answers need a reachable provider; Ollama keeps chat local too.

**Is my vault uploaded?** Not as a whole. A remote provider receives your question and the material needed for that answer: references, verified excerpts and paths, and tool results. Use Ollama and local tools, and remove or disable the default Context7 server, for on-device chat. The details below cover each data path.

**Can the AI still be wrong?** Yes. Quotes and sources are checked against current files, but a model can still misread evidence. Verify important claims against the original.

**What do I need?** Desktop Obsidian 1.11.4 or later. It does not run on mobile.

### Details

<details>
<summary><strong>References, connections, and manual install</strong></summary>

**References in chat**

| Reference | Brings in |
| --- | --- |
| `[[Reading/Article.pdf]]` | A specific supported document |
| `[[Projects/Launch/]]` | A folder as the research scope |
| `@current` | Current document |
| `@tabs` | Files open in Obsidian tabs |
| `@note.md` or `@[Projects/Launch]` | A file or folder |
| `@#research` | Notes with that tag, including nested tags |
| `@server` | A connected external tool server |

The composer checks references before sending and marks ones it cannot resolve. Read failures appear as a warning after you send.

**Connections**

- **ChatGPT** (default choice in Add connection): browser sign-in; uses a fixed ChatGPT connection.
- **Gemini**: Google AI Studio API key or Google account sign-in (Cloud Code Assist; may need a linked Google Cloud project).
- **OpenCode**: API key and a plan, Zen / Console or Go / Go Plus. The plan sets the endpoint.
- **Claude, OpenRouter, OpenAI API, Command Code, Ollama**: API keys; Ollama needs one only for a remote endpoint. Local default `http://localhost:11434`; Ollama Cloud uses `https://ollama.com`.
- **Custom endpoint**: enter an API root. The API format is inferred from the endpoint or model metadata, defaulting to Chat Completions (Responses API, Anthropic Messages, and Gemini API are also supported).
- Each model is routed automatically to a supported API format from the endpoint or model metadata. API-key connections accept a custom root for proxies or compatible servers; subscription sign-in and plan endpoints stay fixed.

**Manual install**

Copy all runtime files from the [latest release](https://github.com/magnitus99/Superpower-Inside/releases/latest) into `.obsidian/plugins/superpower-inside/`: `main.js`, `manifest.json`, `styles.css`, `pdf-worker.js`, `pdf-ocr-worker.js`, and `THIRD_PARTY_NOTICES.md`. Reload Obsidian and enable the plugin. Missing PDF worker files download automatically when needed and require internet access.

</details>

<details>
<summary><strong>Local search, privacy, and data controls</strong></summary>

- **Local index:** one lexical keyword index in this vault's local browser storage (IndexedDB). Text files are indexed first; extractable documents are prepared in the background, one file at a time. No embedding model or vector store is involved. The Vault search panel makes no model calls.
- **Query expansion:** in chat, the selected model may suggest translations and related search terms. It receives the question, search terms, language hints, and document counts by script—not vault text or paths. If it fails or times out, a local query plan is used.
- **Vault answers:** review starts from a ranked candidate set within a per-answer limit, re-reads adopted files, and verifies quotes, paths, lines, scope, and revision. Verified excerpts, source paths and lines, and coverage counts go to the chat provider; a follow-up planning call may also send discovery metadata (path, line range, verification state), query terms, and script counts. The full text of every allowed document is never sent. Excluded, unreadable, and not-yet-indexed files stay outside review; coverage limits are reported with the answer.
- **Other chat and tools:** messages, references, citation previews, and tool results go to the chosen provider or MCP server. Without vault review, a model can answer from general knowledge or draft new text with no vault sources.
- **Exclusions:** exclude a note with top-level YAML `superpower-inside-exclude: true` or the toggle exclusion command. Path and extension exclusions and sensitive-file safeguards also apply; the chat save folder is excluded from search by default. Extension exclusions affect search and indexing, while a direct reference can still read a supported file within path, YAML exclusion, sensitive-file, and size limits.
- **Storage and devices:** API keys, ChatGPT credentials, and Gemini account credentials stay in Obsidian's secret storage per device, separate from vault-synced settings. Chat sessions are Markdown notes in your vault, saved to a configurable folder, and follow vault sync. The index and PDF OCR cache stay local and rebuild as needed.
- **Stopping and checks:** indexed-vault answers appear after review and source checks; other chat can stream. Stop closes the active connection, though the provider may keep processing or charging. Quota checks call the provider endpoint; update alerts check GitHub at most once a day. Neither blocks chat.
- **Limits:** checked quotes and source IDs do not prove the model read the evidence correctly. Comparisons need support on each side, and searches can be incomplete when review budgets or source checks fail. A missing result does not prove a topic is absent from your vault.

</details>

<details>
<summary><strong>File support and extraction limits</strong></summary>

- **Formats:** PDF, EPUB, DOCX, DOTX, ODT, ODP, ODS, PPTX, POTX, PPSX, XLSX, XLTX, HWPX, plus Markdown, plain text, code, JSON, CSV, and other files that decode as text. Images and audio are not converted to text.
- **PDF:** text layer first; pages without reliable text use on-device Korean and English OCR. Encrypted, damaged, oversized, or low-confidence pages can fail. Readable pages may be kept while failed pages are reported and coverage is marked incomplete.
- **Office and HWPX:** extracted in the background, one file at a time. Text is kept; layout, table formatting, and visuals are not preserved. Failed Office or XLSX extraction does not use partial text.
- **Unreadable files:** encrypted, damaged, oversized, or unsupported files are marked unreadable with a reason, skipped until they change, and listed in Note search; you can create a Markdown report of them.

</details>

<details>
<summary><strong>External tools and other plugins</strong></summary>

Connect an MCP server in **External tools → Servers → Add server**, or edit the list in **Advanced JSON editor** under `mcpServers`. Local stdio servers use `command`, optional `args`, and string `env` values. Remote servers use `url` and `transport: "http"` or `"sse"`. Store bearer tokens in Obsidian Secret Storage and reference the name with `authTokenSecret`. Applying the editor replaces the server list, so keep entries you still need.

**MCP tool execution policy** controls approval: **Always auto-run** (default), **Auto-run mentioned servers**, or **Always require approval**. Tools with risky names, such as write, delete, send, or exec, always need **Approve run**, even under the default policy. Mentioning an external server alone skips vault search; add a vault reference to search both. A default Context7 entry runs `npx -y @upstash/context7-mcp` at startup; it needs Node/npx on your PATH and network access. Remove or replace it if you do not want it.

To ask about another Obsidian plugin, enable **Answers informed by installed plugins** (off by default) and name the active plugin in your question. With Context7 available, its documentation can inform the answer for up to three plugins per request; enabling this sends plugin names, installed versions, and the question to the Context7 server. If the documentation cannot be fetched, plugin-specific output is withheld. Installed version and execution results are not verified; check them separately.

</details>

### Try it with your own notes

Install Superpower Inside in Obsidian, connect your AI, and ask a question you already care about.

**[Install in Obsidian](https://obsidian.md/plugins?id=superpower-inside)** · **[Download the latest release](https://github.com/magnitus99/Superpower-Inside/releases/latest)**

[MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

---

## 한국어

### 답은 이미 노트 안에 있습니다

Superpower Inside는 이미 써 둔 자료를 바탕으로 Obsidian에 AI를 들여옵니다. 평범한 말로 물어보면 관련 구간을 찾아 비교하고, 열어 확인할 수 있는 출처와 함께 답합니다. Obsidian 데스크톱 1.11.4 이상에서 쓰는 무료 오픈소스 플러그인입니다.

**[Obsidian에서 설치](https://obsidian.md/plugins?id=superpower-inside)** · **[최신 릴리스 다운로드](https://github.com/magnitus99/Superpower-Inside/releases/latest)**

플러그인 계정이나 구독은 필요 없습니다. AI 연결은 직접 고르며, 제공자의 계정·요금제·사용료는 별도입니다.

https://github.com/user-attachments/assets/c73dac24-3e09-4ec2-9c82-1d71b8d182a6

### 필요한 답은 어딘가에 묻혀 있습니다

몇 년치 Markdown, PDF, 스프레드시트에 답이 묻혀 있습니다. 알맞은 파일명을 찾느라 원문을 다시 읽는 것보다 오래 걸릴 때도 많고, 일반 AI 채팅은 어디서 답을 얻었는지 보여 주지 않고 자신 있게 말합니다. Superpower Inside는 이미 쓴 자료에서 출발합니다.

### 질문에서 답까지 세 단계

1. **AI를 연결하세요.** 설정 → AI 연결 → 연결 추가를 엽니다. ChatGPT 브라우저 로그인이 기본 선택이고, Gemini·Claude·OpenCode·Ollama·OpenRouter·OpenAI API·Command Code·사용자 지정 엔드포인트도 들어 있습니다. 모델을 추가한 뒤 채팅에서 선택하세요.
2. **동료에게 묻듯 물어보세요.** AI 채팅을 열고 원하는 결과를 말하세요. 범위가 중요하면 `[[`를 입력해 파일을 고르거나 `@current`, `@tabs`, `@#research`를 사용합니다.
3. **출처를 확인하고 이어 가세요.** 인용은 답변의 근거가 된 파일·제목·줄을 기록합니다. 원문 파일을 열거나 링크를 복사하거나 인용 구간을 삽입하고, 답변을 노트로 저장하거나 대화를 이어 가세요.

### 근거를 보여 주는 답

- **답을 쓰기 전에 근거를 확인합니다.** 볼트 검색이 켜져 있으면 로컬 색인을 검색하고, 답변마다 정해진 검토 한도 안에서 후보 문서를 검토하며, 채택한 인용은 현재 파일과 다시 대조합니다. 검토를 끝내지 못하거나 검토 범위가 불완전하면 일반 지식으로 빈칸을 채우지 않고 그 사실을 알립니다.
- **비교에는 양쪽 근거가 필요합니다.** 자료가 어디서 동의하고 갈리는지 물어보세요. 한쪽 근거가 빠져 있으면 답변이 짚어 줍니다.
- **노트만이 아니라 문서까지.** PDF·EPUB·Word·PowerPoint·Excel·OpenDocument·HWPX 파일을 Markdown·텍스트·코드·JSON·CSV와 함께 읽습니다. 스캔 PDF는 기기 안에서 한국어·영어 OCR로 읽습니다. 큰 파일은 백그라운드에서 준비됩니다.
- **임베딩 모델 없이 검색합니다.** 볼트 검색 패널은 로컬 키워드 색인으로만 동작하며, 내려받을 모델도 모델 호출도 없습니다. 폴더·확장자·태그·수정 시간으로 걸러 원문 줄로 바로 이동하세요. 색인은 언제든 일시정지할 수 있고 기존 색인은 계속 검색됩니다. 읽을 수 없는 파일은 이유와 함께 표시되며 Markdown 보고서로 내보낼 수 있습니다.
- **결과가 다음 작업으로 이어집니다.** 질문을 수정해 다시 보내거나, 답변을 재생성하고, 버전을 비교하거나, 대화를 브랜치할 수 있습니다. 대화는 기본적으로 볼트에 Markdown 노트로 자동 저장되며 기록에서 찾거나 이름을 바꾸거나 삭제할 수 있습니다. 답변을 복사하거나 노트로 저장하고, 인용 구간을 노트에 넣으세요.
- **쓰던 AI를 그대로.** ChatGPT·Gemini·Claude·OpenCode·Ollama·OpenRouter·OpenAI API·Command Code·사용자 지정 엔드포인트를 연결하세요. 제공자가 한도나 크레딧을 알려 주면 남은 양이 연결과 채팅 모델 선택 옆에 표시됩니다.
- **필요한 곳에서는 로컬로.** 검색·색인·OCR은 기기 안에서 실행됩니다. 키와 로그인 자격 증명은 볼트와 동기화되는 설정이 아닌 기기별 Obsidian 보안 저장소에 보관합니다. 질의 확장은 질문·검색어·언어/개수 힌트만 보내며 노트 본문이나 경로는 보내지 않습니다. 볼트 답변은 검증된 발췌·경로·줄을 보내며 모든 문서의 전체 본문을 보내지 않습니다.

### 이런 질문으로 시작해 보세요

| 질문 | 얻는 것 |
| --- | --- |
| 출시 때 결정한 것과 아직 남은 질문을 정리해 줘. 근거도 보여 줘. | 확인된 인용이 붙은 프로젝트 요약 |
| 이 자료들을 비교해 줘. 어디서 동의하고 어느 쪽 근거가 부족한지 알려 줘. | 양쪽 근거가 갖춰지거나 빠진 쪽을 짚은 비교 |
| @tabs로 글 개요를 만들고 각 절에 활용한 자료를 연결해 줘. | 열린 탭의 노트에 연결된 개요 |
| @current 내용을 설명하고 복습 질문을 만들어 줘. | 현재 문서로 만든 학습 정리 |

### 먼저 확인하는 질문

**무료인가요?** 플러그인은 MIT 라이선스의 무료 오픈소스입니다. AI 연결은 직접 준비하므로 제공자의 요금제·한도·사용료는 따로 적용됩니다.

**API 키가 꼭 필요한가요?** 항상 그렇지는 않습니다. ChatGPT 브라우저 로그인이 연결 추가의 기본 선택이고, Gemini는 Google 계정으로도 연결합니다. Ollama는 계정 없이 로컬에서 동작합니다.

**오프라인에서도 되나요?** 검색·색인·PDF OCR은 연결 없이 기기 안에서 실행됩니다. AI 답변에는 닿을 수 있는 제공자가 필요하고, Ollama를 쓰면 채팅도 로컬로 유지할 수 있습니다.

**볼트가 통째로 업로드되나요?** 그렇지 않습니다. 원격 제공자는 질문과 답변에 필요한 자료, 즉 참조·검증된 발췌와 경로·도구 결과를 받습니다. 기기 안에서 채팅하려면 Ollama와 로컬 도구를 쓰고, 기본 Context7 서버는 삭제하거나 끄세요. 데이터가 거치는 경로는 아래 세부 항목에 정리했습니다.

**AI가 틀릴 수도 있나요?** 그렇습니다. 인용과 출처는 현재 파일과 대조하지만 모델이 근거를 잘못 해석할 수 있습니다. 중요한 주장은 원문에서 확인하세요.

**무엇이 필요한가요?** Obsidian 데스크톱 1.11.4 이상입니다. 모바일에서는 실행되지 않습니다.

### 세부 항목

<details>
<summary><strong>참조, 연결, 수동 설치</strong></summary>

**채팅 참조**

| 참조 | 가져오는 자료 |
| --- | --- |
| `[[Reading/Article.pdf]]` | 지정한 지원 문서 |
| `[[Projects/Launch/]]` | 조사 범위로 지정한 폴더 |
| `@current` | 현재 문서 |
| `@tabs` | Obsidian 탭에 열린 파일 |
| `@note.md` 또는 `@[Projects/Launch]` | 파일이나 폴더 |
| `@#research` | 해당 태그와 하위 태그가 붙은 노트 |
| `@server` | 연결한 외부 도구 서버 |

입력창은 보내기 전에 참조를 확인해 찾지 못한 참조를 표시합니다. 보낸 뒤 읽기에 실패하면 경고가 표시됩니다.

**연결**

- **ChatGPT**(연결 추가의 기본 선택): 브라우저 로그인을 사용하며 고정된 ChatGPT 연결입니다.
- **Gemini**: Google AI Studio API 키 또는 Google 계정 로그인(Cloud Code Assist, 연결된 Google Cloud 프로젝트가 필요할 수 있음).
- **OpenCode**: API 키와 플랜(Zen / Console 또는 Go / Go Plus). 플랜이 엔드포인트를 정합니다.
- **Claude·OpenRouter·OpenAI API·Command Code·Ollama**: API 키를 사용하며, Ollama는 원격 엔드포인트일 때만 키가 필요합니다. 로컬 기본값은 `http://localhost:11434`, Ollama Cloud는 `https://ollama.com`입니다.
- **사용자 지정 엔드포인트**: API 루트를 넣습니다. API 형식은 엔드포인트나 모델 메타데이터에서 추론하며 기본값은 Chat Completions입니다(Responses API·Anthropic Messages·Gemini API도 지원).
- 모델마다 엔드포인트나 모델 메타데이터를 바탕으로 지원하는 API 형식에 자동 연결됩니다. API 키 연결은 프록시나 호환 서버를 위해 API 루트를 바꿀 수 있고, 구독 로그인과 플랜 엔드포인트는 고정입니다.

**수동 설치**

[최신 릴리스](https://github.com/magnitus99/Superpower-Inside/releases/latest)의 런타임 파일 전체를 `.obsidian/plugins/superpower-inside/`에 복사합니다: `main.js`, `manifest.json`, `styles.css`, `pdf-worker.js`, `pdf-ocr-worker.js`, `THIRD_PARTY_NOTICES.md`. Obsidian을 다시 불러오고 플러그인을 활성화하세요. PDF 작업 파일이 없으면 필요할 때 자동으로 내려받으며 인터넷 연결이 필요합니다.

</details>

<details>
<summary><strong>로컬 검색, 개인정보, 데이터 제어</strong></summary>

- **로컬 색인:** 해당 볼트의 로컬 브라우저 저장소(IndexedDB)에 있는 단일 lexical 키워드 색인입니다. 텍스트 파일을 먼저 색인하고 추출 문서는 백그라운드에서 한 파일씩 준비합니다. 임베딩 모델이나 벡터 저장소는 쓰지 않습니다. 볼트 검색 패널은 모델을 호출하지 않습니다.
- **질의 확장:** 채팅에서는 선택한 모델이 번역어와 관련 검색어를 제안할 수 있습니다. 모델은 질문·검색어·언어 힌트·문자권별 문서 수만 받으며 볼트 본문이나 경로는 받지 않습니다. 실패하거나 시간이 초과되면 로컬 질의 계획을 사용합니다.
- **볼트 답변:** 검토는 답변마다 정해진 한도 안의 순위 후보 집합에서 시작해 채택한 파일을 다시 읽고, 인용·경로·줄·범위·리비전을 검증합니다. 검증된 발췌·출처 경로와 줄·검토 집계가 채팅 제공자로 갑니다. 후속 계획 호출은 발견 정보(경로, 줄 범위, 검증 상태), 검색어, 문자권 집계를 추가로 보낼 수 있습니다. 허용된 모든 문서의 전체 본문을 보내지는 않습니다. 제외·읽을 수 없음·아직 색인 전인 문서는 검토 대상이 아니며, 검토 범위의 한계는 답변과 함께 알립니다.
- **기타 채팅과 도구:** 메시지·참조·출처 미리보기·도구 결과는 선택한 제공자나 MCP 서버로 전달됩니다. 볼트 검토를 거치지 않는 답변은 볼트 출처 없이 일반 지식이나 새 초안으로 작성될 수 있습니다.
- **제외:** 노트 맨 위 YAML에 `superpower-inside-exclude: true`를 넣거나 제외 전환 명령을 사용하세요. 경로·확장자 제외와 민감 파일 보호도 적용되며, 채팅 저장 폴더는 기본적으로 검색에서 제외됩니다. 확장자 제외는 검색·색인에 적용되고, 직접 참조하면 경로·YAML 제외·민감 파일·크기 제한 안에서 지원 파일을 읽을 수 있습니다.
- **저장과 기기:** API 키·ChatGPT 자격 증명·Gemini 계정 자격 증명은 볼트와 동기화되는 설정과 분리해 기기별 Obsidian 보안 저장소에 보관합니다. 채팅 세션은 볼트 안의 설정 가능한 폴더에 Markdown 노트로 저장되며 볼트 동기화를 따릅니다. 색인과 PDF OCR 캐시는 로컬에 남고 필요할 때 다시 만들어집니다.
- **중단과 확인:** 볼트 답변은 검토와 출처 검사가 끝난 뒤 표시되고, 다른 채팅 답변은 스트리밍될 수 있습니다. 중단하면 진행 중인 연결을 닫지만 제공자는 연결이 끊긴 뒤에도 처리하거나 과금할 수 있습니다. 한도 조회는 제공자 엔드포인트를 호출하고, 업데이트 알림은 하루에 한 번만 GitHub를 확인합니다. 둘 다 채팅을 막지 않습니다.
- **한도:** 인용과 출처 ID를 확인해도 모델이 근거를 올바르게 읽었다는 보장은 없습니다. 비교에는 양쪽 지지 근거가 필요하며, 검토 한도나 출처 검사가 실패하면 검색이 불완전할 수 있습니다. 결과가 없다고 해서 볼트에 해당 주제가 없다는 뜻은 아닙니다.

</details>

<details>
<summary><strong>파일 지원과 추출 한도</strong></summary>

- **형식:** PDF, EPUB, DOCX, DOTX, ODT, ODP, ODS, PPTX, POTX, PPSX, XLSX, XLTX, HWPX와 Markdown·일반 텍스트·코드·JSON·CSV, 그리고 텍스트로 해석되는 기타 파일을 읽습니다. 이미지와 음성은 텍스트로 바꾸지 않습니다.
- **PDF:** 본문 텍스트층을 먼저 쓰고, 신뢰할 텍스트가 없는 페이지는 기기 안 OCR로 한국어·영어를 읽습니다. 암호화·손상·용량 초과·신뢰도가 낮은 페이지는 실패할 수 있습니다. 읽을 수 있는 페이지는 남기고 실패한 페이지는 알리며, 검토 범위를 불완전으로 표시합니다.
- **Office와 HWPX:** 백그라운드에서 한 파일씩 추출합니다. 텍스트는 보존하지만 배치, 표 서식, 시각 자료는 보존하지 않습니다. 실패한 Office·XLSX 추출은 일부 본문을 사용하지 않습니다.
- **읽을 수 없는 파일:** 암호화·손상·용량 초과·지원하지 않는 파일은 이유와 함께 읽을 수 없는 파일로 표시하고 파일이 바뀔 때까지 건너뜁니다. 노트 검색에서 목록을 보고 Markdown 보고서를 만들 수 있습니다.

</details>

<details>
<summary><strong>외부 도구와 다른 플러그인</strong></summary>

**외부 도구 → 서버 → 서버 추가**에서 MCP 서버를 연결하거나 **고급 JSON 편집**의 `mcpServers` 목록을 고치세요. 로컬 stdio 서버는 `command`, 선택 항목 `args`, 문자열 `env` 값을 씁니다. 원격 서버는 `url`과 `transport: "http"` 또는 `"sse"`를 씁니다. Bearer 토큰은 Obsidian 보안 저장소에 넣고 `authTokenSecret`으로 이름을 참조하세요. 편집한 내용을 적용하면 서버 목록이 바뀌므로 계속 쓸 항목도 남겨 두세요.

**MCP 도구 실행 정책**은 승인 방식을 정합니다: **항상 자동 실행**(기본값), **멘션 서버 자동 실행**, **항상 수동 승인**. write·delete·send·exec 같은 위험한 이름의 도구는 기본 정책에서도 항상 **실행 승인**이 필요합니다. 외부 서버 이름만 멘션하면 볼트 검색을 건너뛰고, 볼트 참조를 함께 넣으면 둘 다 검색합니다. 기본 Context7 항목은 시작할 때 `npx -y @upstash/context7-mcp`를 실행하며 PATH의 Node/npx와 네트워크 연결이 필요합니다. 원하지 않으면 삭제하거나 바꾸세요.

다른 Obsidian 플러그인에 대해 묻는 질문은 **설치된 플러그인에 맞춘 답변**(기본 꺼짐)을 켜고 질문에 활성 플러그인 이름을 적으세요. Context7을 쓸 수 있으면 해당 문서가 답변에 활용되며 요청당 최대 세 플러그인까지 다룹니다. 이 기능을 켜면 플러그인 이름·설치 버전·질문이 Context7 서버로 전달됩니다. 문서를 가져오지 못하면 플러그인 관련 답변을 만들지 않습니다. 설치 버전과 실행 결과는 검증하지 않으니 따로 확인하세요.

</details>

### 내 노트로 직접 써 보세요

Superpower Inside를 Obsidian에 설치하고 AI를 연결한 뒤, 평소 궁금했던 질문을 던져 보세요.

**[Obsidian에서 설치](https://obsidian.md/plugins?id=superpower-inside)** · **[최신 릴리스 다운로드](https://github.com/magnitus99/Superpower-Inside/releases/latest)**

[MIT 라이선스](LICENSE) · [서드파티 고지](THIRD_PARTY_NOTICES.md)
