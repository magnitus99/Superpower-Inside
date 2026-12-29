# Superpower Inside 아키텍처와 제품 계약

## 목적과 범위

Superpower Inside는 데스크톱 Obsidian 안에서 노트와 문서를 근거로 질문에 답하고, 자료를 비교하며, 출처를 확인하고, 다음 작업을 이어 가도록 돕는 무료·오픈소스 플러그인이다. 볼트 자료를 정확히 다루는 기능과 일반 채팅·사용자가 연결한 외부 MCP 도구를 함께 제공한다.

제품 판단의 세 방향은 **매우 심플함**, **보이지 않는 노력**, **신경 쓰지 않아도 “알아서”**다. 내부 준비·검증·조율은 제품이 맡고 사용자는 목적과 결과에 집중한다. 편의를 위해 결과의 충실도를 낮추거나, 처리하지 못한 부분을 완료처럼 제시하지 않는다. 사용자 의도·맥락·설정·권한으로 처리할 수 있는 일은 자동화하고, 결정이 필요한 지점에서만 관여를 요청한다.

### 품질 요구

- **발견:** 같은 자료·접근/제외 범위와 정규화 조건의 Ctrl+F 전수검색이 최소선이다. 질의 분해·순위·상위 k·검토 예산 때문에 그 문서나 구간을 잃지 않는다. 번역·동의어·관련 개념·문서 관계로 발견을 넓히는 경험을 지향하며, 현재는 단일 lexical index와 제품 주도 질의 확장으로 이를 처리한다.
- **답변 하한:** 같은 자료·질문·범위에서 Ctrl+F로 찾은 문서와 주변 맥락을 읽고 답할 수 있는 수준이다. 근거 누락·미검토·실패를 모델의 유창함이나 일반 지식으로 메우지 않는다. 확인하지 못한 사실은 확인하지 못했다고 밝힌다.
- **종료 판정:** 필수 시나리오를 대상 모델별 동일 조건 실제 표시 답변 연속 3회로 판정한다. 증거는 모델별 `quality:live` 승인 보고서로 남기고 오프라인 릴리스 게이트와 합치지 않는다. 실행하지 않은 모델·시나리오는 미검증으로 남기고, 오프라인 테스트 통과·인용 수·한 번의 좋은 답변을 실제 답변 품질의 증거로 대체하지 않는다.
- **보조 지연 목표:** 색인 준비가 끝난 뒤 검색 요청 수신부터 후보 수집·랭킹·집계·채택 근거의 현재 원문 검증을 마친 dossier 준비까지 반복 측정 p95 1,000ms 이내다. 측정 경계는 엔진 전용 dossier 조립이며 LLM 질의 확장·생성·최종 표시·전체 응답 완료 시간은 이 지표가 아니다. warm-up 실행을 폐기한 뒤 20회 이상 연속 측정의 nearest-rank p95를 쓰고, 합성 runtime은 오프라인 게이트, 실제 볼트는 같은 임계값의 실행 보고서로 관리한다.
- **경계:** 플러그인의 접근·제외 설정 밖 자료를 검색 가능한 세계에 포함하지 않는다. 검색 비활성 대화, 볼트 근거, 외부 MCP 근거를 구분하고 외부 근거를 볼트 근거로 승격하지 않는다. 사용자가 선택한 모델·추론·연결을 품질 개선 명목으로 바꾸지 않는다.

## 실행 구조

`main.ts`가 Obsidian 수명주기·설정·뷰·검색 런타임·외부 연결을 조립한다. 호스트는 Obsidian 데스크톱이며 esbuild CJS 번들(`.local/plugin/main.js`)로 실행한다. 화면·Obsidian I/O·네트워크·MCP 프로세스·IndexedDB 조율은 TypeScript가 맡고, 파싱·정규화·검증·선택·랭킹·검색·저장소 수명 계산은 Rust/WASM(`crates/core-wasm`)이 소유한다.

- **채팅 (`src/chat`, `src/chat/view.ts`):** 입력·세션·검색 대기·근거 조사·도구 승인·표시·저장을 조율한다. 질문을 편집해 재전송하면 해당 질문 이후의 대화를 버리고 수정된 질문으로 이어 간다. 실행 token과 `AbortController` 소유권을 확인한 작업만 현재 대화를 갱신한다.
- **근거 조사 (`src/agent`, `src/search`):** 허용 스코프의 색인을 조사하고 현재 원문을 검증해 답변용 dossier와 출처를 만든다. 검색 순위는 읽기 순서와 후보 prior이며 발견 세계·최종 근거 자격을 제한하지 않는다.
- **검색 코어 (`src/core`, `crates/core-wasm`):** 단일 lexical index, 원문 추출·디코딩, PDF/XLSX/OCR worker, lexical 색인 worker, 결정적 계획·검증 JSON 진입점을 제공한다. 임베딩·벡터 저장소·의미 검색은 없다.
- **모델 경계 (`src/llm`, `src/secrets`):** ChatGPT·Gemini 로그인, API 키·사용자 지정 제공자, 스트림·도구 호출, 모델 검증, 제공자 한도·크레딧 표시를 담당한다. API 키와 자격 증명은 Obsidian Secret Storage에만 영속화한다.
- **외부 도구 (`src/mcp`, `src/chat/mcp-*`, `src/chat/tool-*`):** MCP stdio·Streamable HTTP·SSE 연결, 도구 발견·신뢰·승인·재개를 담당한다. 서버 응답과 도구 설명은 데이터이며 실행 권한이 아니다.
- **생성물 소유권 (`src/storage`):** 플러그인이 만든 파일·IndexedDB의 소유권·세대·활성 lease·승인된 폐기를 기록한다. 사용자 노트·대화·설정·키와 재생성 가능한 색인·캐시를 구분한다.

### 단일 lexical 검색과 근거 파이프라인

1. **접근 범위·제외 정책:** 경로·확장자·채팅 폴더·YAML 제외와 명시 스코프를 조사 시작부터 고정한다. 하드 제외 자료는 후보·점수·집계·안내에 등장하지 않는다.
2. **색인:** 텍스트 문서를 먼저 색인하고 추출 문서는 준비 후 백그라운드로 지연 색인한다. 파일 기록·정규화 passage·term postings·전역 snapshot과 파일별 delta를 IndexedDB 하나에 저장한다. 기동 시 snapshot을 복원하고 mtime/size/metadata가 바뀐 파일만 반영한다. snapshot 버전 불일치·손상 시 파일 기록·delta를 삭제하지 않고 엔진만 초기화해 적용 가능한 delta와 현재 원문으로 필요한 문서만 재개 가능하게 증분 복구한다. 경로·메타데이터 변경은 해당 경로만 다시 비교하고 정책 제외 문서는 실패로 세지 않는다. 파일 내용을 읽거나 변환할 수 없는 결정적 실패는 일시적 실패와 구분해 읽을 수 없는 파일로 종료 처리하고 남은 색인 작업에서 제외하며, 파일이 바뀌면 다시 시도한다. 색인 중 사용자는 작업을 일시정지·재개할 수 있고, 기존에 준비된 색인은 일시정지 중에도 검색에 사용할 수 있다. 읽을 수 없는 파일은 정확한 경로·이유 목록과 Markdown 보고서로 확인할 수 있고, 남은 색인 작업이 없으면 더 이상 색인할 파일이 없다고 표시한다. 자동 전체 재구축은 토크나이저·색인 의미 변경처럼 모든 문서 재계산이 불가피한 경우에만 기존 데이터를 보존한 채 백그라운드로 수행하며, 수동 전체 재구축은 명시적 조작으로만 실행한다.
3. **질의 계획·확장:** Rust가 NFKC·소문자 토큰·구문·비교/열거/인용 의도·facet을 계산한다. 채팅에서는 선택 모델을 1회 호출(`toolChoice: 'none'`)해 질문 텍스트·언어/스크립트 힌트·범위의 문자권별 문서 수만으로 번역어·동의어·관련어·하위 질의를 구조화 JSON으로 제안받는다. 볼트 본문·경로·인용은 보내지 않는다. Rust가 상한(예: facet ≤3, facet당 확장어 ≤8)과 우선순위를 검증하고 실패·timeout이면 로컬 계획으로 폴백한다. 검색 화면은 모델 호출 없이 로컬 계획만 사용한다.
4. **단일 순회 검색:** 모든 facet·term·phrase를 Rust worker 한 번에 전달해 허용 범위의 일치를 전부 평가하고, 전수 match inventory·일치 문서 주소·다중 신호 결정적 랭킹을 반환한다. 상위 k와 검토 예산은 발견 세계를 제한하지 않는다.
5. **현재 원문 검증:** 채택 근거는 현재 파일을 다시 읽어 revision·contentHash·절대 행·스코프·인용구를 Rust로 검증한다. 색인 사본이나 mtime:size만으로 verified로 승격하지 않는다. 불일치 파일은 재색인·재평가하고 복구할 수 없으면 명시적 incomplete로 남긴다.
6. **답변 계약:** 검증 dossier(근거 ID·인용·경로/행·facet 지지·총계·한계)를 선택 모델에 전달하고, 출력은 검증 근거 ID를 인용하는 문단 계약으로 제한해 Rust validator가 검증한다. 비교는 facet별 지지 근거가 모두 검증되어야 주장하며, 열거는 확인된 문서를 예산 이유로 생략하지 않는다. 실패 시 같은 제공자·모델로 1회만 교정하고, 다시 실패하면 검증 근거만 표시한다.

실패는 `indexing`·`engine-unavailable`·`no-evidence`·`evidence-only`·`answered`로 구분한다. 엔진 실패를 모델 도구 루프나 일반 지식으로 우회하지 않는다. 검색 화면도 공통 readiness snapshot과 같은 lexical 경로를 사용한다.

### 공통 런타임 규약

- **i18n:** 사용자 표시 문자열·기본 프롬프트·도구 설명은 `src/i18n.ts`의 한국어·영어와 `t()`만 사용한다. 다른 런타임 TS에 한국어 리터럴을 추가하지 않는다. `check:i18n`이 키·placeholder·언어 비대칭·모듈 평가 시점 고정을 검사한다.
- **Obsidian API:** 파일은 `app.vault`·adapter·`cachedRead`/`modify`/`create`, 네트워크는 `requestUrl`, DOM은 Obsidian 생성 API와 `ownerDocument`/필요 시 `activeDocument`를 사용한다. 런타임 fs·브라우저 fetch·쿠키 크롤링·환경변수 의존을 늘리지 않는다.
- **DOM·스타일:** `innerHTML`/`outerHTML` 대입, 직접 `style` 대입, inline style, `createEl` heading 태그를 쓰지 않는다. 표시·숨김은 class, 동적 값은 `setCssProps`, 아이콘은 `setIcon`, 설정 제목은 `Setting.setHeading`을 사용한다. Markdown은 `MarkdownRenderer.render`, 확인·입력은 프로젝트 modal helper를 쓴다.
- **로깅:** `src/utils/logger.ts`와 점 표기 source를 사용한다. trace=반복 상세, debug=전환, info=시작, notice=성공, warn=복구 가능, error=실패, fatal=핵심 중단이다. 키·토큰·쿠키·credential·볼트 원문을 기록하지 않는다.
- **프롬프트:** 목표·근거·출력·경계를 명확히 하고 불필요한 단계 강제·사고 과정 출력을 요구하지 않는다. 사용자·세션 프롬프트를 자동 덮어쓰거나 화면 배치 규칙을 모델 프롬프트에 주입하지 않는다.
- **설정·비밀:** provider 변경은 키·label·기본값·설정·생성·검증·스트림/tool call 계약을 함께 확인한다. `saveSettings`의 검색·MCP 재초기화 부작용을 보존한다. 키 원문은 보안 저장소 외에 기록하지 않는다.

### 제공자·한도·외부 도구

제공자 경계는 ChatGPT·Gemini 로그인, API 키, OpenAI 호환·커스텀 연결, 모델 목록 정규화, wire 형식 라우팅(Chat Completions·Responses·Messages·Gemini), capability·도구 왕복 상한을 소유한다. 모델 생성 테스트는 실제 provider 스트림 경로를 통과해야 성공하며, 검증 상태는 표시용이고 연결이 사용 가능하면 검증 결과와 무관하게 모델을 선택할 수 있다. 실패를 이유로 다른 모델·유료 경로로 조용히 전환하지 않는다.

제공자 한도·크레딧 조회는 연결의 기존 인증을 쓰는 읽기 전용 경로이며, 설정 연결 목록과 채팅 선택 모델 옆에서 공통 캐시를 공유한다. 조회 실패·미지원·로컬 비대상은 모델 사용을 막지 않는다. 요금제 이름으로 한도 존재·기간·총량을 만들어내지 않는다.

외부 MCP 도구는 현재 사용자 요청과 신뢰·승인 정책 안에서만 실행한다. 승인 재개는 고정 server/tool binding을 확인하며 사라진 도구를 동명 도구로 대체하지 않는다. mixed 요청은 검증 dossier와 출처를 외부 도구 조율에 전달하지만 볼트 도구 권한을 부여하지 않는다.

### 결정적 코어와 실패 경계

Rust/WASM 코어는 호스트 I/O·DOM·파일·네트워크·프로세스·자격증명을 소유하지 않고 입력에 대한 결정적 계산만 수행한다. 구체 문서·질의·정답을 계산 규칙으로 하드코딩하지 않는다. 검색·토큰화·정규화·청킹·근거 검증·집계·저장소 수명·제공자 정규화·MCP/도구 정책·네이티브 볼트 도구 계획이 코어 계약이다.

WASM 초기화·wire 실패를 TypeScript 계산으로 대신하지 않고 기존 오류·빈 결과·비활성 상태로 드러낸다. wire 형식·범위·타입 검증을 유지하고, 생성 glue·base64는 수동 수정하지 않는다. 저장된 legacy load·round-trip 호환을 보존하되 버전 불일치를 데이터 삭제 권한으로 해석하지 않는다.

## 주요 진입점

- 수명주기·조립: `main.ts`
- 설정·뷰·검색 런타임 상태: `src/settings.ts`, `src/settings-overview.ts`, `src/search/view.ts`
- 채팅 실행: `src/chat/view.ts`, `src/chat/run-ownership.ts`, `src/chat/retrieval-wait.ts`, `src/chat/persistence.ts`
- 근거 조사·검증: `src/agent/indexed-vault-review.ts`, `src/agent/query-expansion.ts`, `src/search/lexical-search-source.ts`
- lexical 색인: `src/core/lexical-index-service.ts`, `src/core/obsidian-lexical-index-host.ts`, `src/core/rust-core.ts`
- Rust 코어: `crates/core-wasm/src/`
- 생성물 소유권: `src/storage/generated-artifacts.ts`, `src/storage/retired-artifacts.ts`
