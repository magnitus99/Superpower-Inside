---
id: retrieval-index
type: module-design
status: draft
title: 원문 lexical 색인과 동기화
parent: superpower-architecture
references: [vault-evidence, deterministic-core]
---

# 원문 lexical 색인과 동기화

## 책임과 경계

접근 가능한 vault 파일의 원문 lexical 색인을 준비한다. 검색 순위는 조사 신호이지 최종 답변 근거 자격이 아니다. 원문 검증·답변 심사는 `vault-evidence`가 소유한다. **임베딩·벡터·의미 검색은 제품에 존재하지 않는다.** 단어 검색과 교차언어 회수는 아래 lexical index와 제품 주도 질의 확장으로 처리한다.

제외 정책은 `getRagCandidateFiles`와 Rust indexability 계획에서 적용한다. 경로·확장자·채팅 폴더·파일별 YAML 제외는 플러그인 설정을 기준으로 한다. 하드 제외 자료는 색인·후보·점수·집계·결과 어디에도 들어가지 않는다. 평문은 알려진 확장자 목록만으로 한정하지 않는다. 확장자가 없거나 낯선 파일도 실제 byte를 strict decode하여 판정하고 UTF-16/32·legacy codec을 지원한다. 잘못된 바이트·binary magic을 대체문자로 덮어 평문 성공으로 만들지 않는다. PDF·EPUB·DOCX·ODT·PPTX·XLSX·HWPX 등 추출 문서는 기존 추출 파이프라인(`source-access.ts`, `source-worker-runtime.ts`, PDF OCR/XLSX 캐시)을 재사용하고 내용 해시 기반 지연 캐시로 한 번만 추출한다. 추출 실패·부분·미지원은 reason과 함께 명시하며, 누락된 세계로 바꾸지 않는다.

## 단일 LexicalVaultIndex

IndexedDB **하나의 DB**에 다음만 저장한다.

- 파일 레코드: path, mtime, size, contentHash, title/headings/tags/aliases 메타데이터, 상태(ok/empty/partial/failed+reason), 구간/page locator 요약.
- 정규화 본문: NFKC→Unicode lowercase 검색 본문과 절대 행 매핑을 가진 **비중첩 passage**(헤딩 경계, 충분히 누적된 빈 줄(≥400자), 최대 문자 수(기본 2048자) 경계, 코드펜스 내부는 유지, 줄을 쪼개지 않음). 기존 overlap 청크 모델과 chunk 생성 계약은 없다.
- term postings: passage 단위 term frequency. **토큰 위치 배열을 영속·상주시키지 않는다.** 구문·원문 부분문자열 판정은 저장된 정규화 본문 스캔으로 수행한다.
- 전역 compact snapshot(`LEXZ` v1, raw deflate)과 변경 파일별 prepared delta(`LEXP` v1): 전역 snapshot은 용어 사전을 한 번만 저장하고 posting을 delta/varint로 압축해 재로드 시 메모리 index를 빠르게 복원한다. 파일 변경은 해당 파일 prepared delta로 기록하고 reload 때 snapshot 위에 적용하며, idle/임계 도달 시 새 snapshot으로 compaction한다. 재로드는 원문 재읽기·재토큰화·3중 저장소 대조 proof를 수행하지 않는다.

계산 경계: 정규화·토크나이저(v4)·passage 분할·postings·랭킹·구문/원문 부분문자열 검사·질의 확장 검증은 Rust/WASM(`lexical_index.rs`)이 소유한다. TS 호스트는 Obsidian I/O, IndexedDB, worker 조율, 스코프 계산만 담당한다.

복구는 단순하다: manifest/schema 불일치나 손상 prepared record가 있으면 해당 파일을 다시 준비하거나 전체를 재구축한다(`≤60초` 대상). 이전 3저장소 generation/owner/lease/receipt/durability 증명·per-reload 전체 proof·분할 posting checkpoint 교차검증은 제품 경로에서 제거한다.

## 구축·동기화 예산

현재 참조 테스트 볼트(후보 13,865개, 색인 13,789문서·145,552구절, 실패 76, 지연 추출 별도) 기준으로 다음을 만족해야 한다.

- 콜드 구축: **≤60초**(목표 ≤20초). 텍스트 문서를 우선 배치 처리하고, 추출 비용이 큰 바이너리 문서는 기존 추출 파이프라인으로 지연 준비한다.
- 무변경 재로드: 색인 검색 준비 **≤5초**. 파일 재읽기·재추출·proof 없음.
- 단일 파일 이벤트 갱신: **≤1초**. 변경·추가·삭제·이름변경·메타데이터 변경만 incremental 반영한다.
- 변경이 없으면 재동기화 횟수는 0이다. 주기적 자동 전체 업데이트·임베딩/모델 계약 재구축은 없다. 토크나이저·index schema 변경이나 사용자 명시 재구축만 전체 재구축을 유발한다.

기동 시 manifest와 파일 레코드를 불러온 뒤, 후보 목록을 메타데이터(mtime/size/path)로만 비교해 변경분만 큐잉한다. 초기 구축은 백그라운드로 진행하며 일반 채팅은 가능하다. 색인 미완료·실패 파일을 검색에서 조용히 제외하지 않는다. 스코프에 포함된 미색인·실패 후보는 질의 시 원문 읽기·스캔으로 보완하거나 명시적 incomplete로 표기한다. 볼트 검색이 필요한 채팅은 준비 대기 상한(65초) 안에서 ready를 기다려 한 번 이어가며, 초과·실패 시 명시적 상태로 끝낸다. 이전의 10분 준비 대기는 폐지한다.

## 질의 검색 계약

1. **스코프**: `RagNativeVaultFileScope`와 동일한 하드 제외·확장자·YAML 제외·명시 스코프를 검색 시작부터 적용한다. `allowedPaths`가 비면 빈 결과다.
2. **로컬 질의 계획(Rust)**: NFKC·소문자 토큰·구문·비교/열거/인용 의도·facet·하위질문을 계산한다. 토크나이저가 한국어/유니코드 단어를 n-gram 여러 토큰으로 확장하므로 검색 API에는 **이미 토큰화된 term**을 전달한다.
3. **제품 주도 질의 확장**: 선택된 채팅 모델을 1회 호출해 원문 언어/라틴어 번역어, 동의어·관련어, 개체 변형, 하위 질의를 구조화 JSON으로 받는다. 질문 텍스트와 언어/스크립트 힌트·스코프 문자권별 문서 수 외에는 볼트 본문·경로를 보내지 않는다. Rust가 검증·상한(facet ≤3, facet당 확장어 ≤8 등)을 적용하며 원 질문 term 우선순위가 확장 term보다 높다. 제공자 미지원·실패·timeout이면 로컬 계획으로 조용히 폴백하고, 검색 화면은 모델 호출 없이 로컬 계획만 쓴다. 이는 삭제된 임베딩 기반 교차언어 회수를 대체하는 제품 주도 수단이다.
4. **단일 순회 광역 검색**: 모든 facet·term·phrase 요청을 Rust worker 1회에 전달한다. 허용 범위의 모든 일치를 평가해 (a) 전수 match inventory(문서·passage·발생·term별/facet별 총계, 원문 부분문자열 집계), (b) 일치한 **모든 문서**와 주소, (c) 다중 신호 결정적 랭킹(term/facet coverage·균형, 구문/근접, index 통계 BM25, path/title/heading/tags/aliases 필드 가중, 확장 term 낮은 가중)을 반환한다. 상위 k·문서 예산은 발견 세계를 제한하지 않는다. 순위는 읽기 순서만 정한다.
5. **현재 원문 보장**: 색인은 검색 가속 캐시다. 채택 근거는 현재 원문을 다시 읽어 revision/contentHash/절대 행/스코프/인용구를 Rust로 검증한다. 색인-원문 불일치 시 해당 파일을 재색인하고 재평가한다. 조용한 제외·누락 없이 실패를 명시한다.

## 검색 품질·평가

- 같은 자료·접근/제외 범위와 정규화 조건의 Ctrl+F 전수검색이 최소선이고, 번역·동의어·관련 개념 회수는 질의 확장과 랭킹으로 넓힌다.
- 품질 판정은 결정적 기계 검수로 하며 MiniCheck/HHEM 같은 별도 ML 판정 모델이나 추가 모델 다운로드를 도입하지 않는다.
- 기존 평가 하네스와 지표를 유지한다: `search:quality-gate`, `search:eval`/`search:bench`, `quality:loop`(합성·볼트), 100문항 benchmark, 사용자 Q&A·facts·evidence-plan, 다국어, `chat:quality-eval`, `test:e2e`, `run-vault` 계약, `rag:perf-gate`, 사람 `history-review`, `preview:verify`, 신규 구축/재로드/갱신/질의 지연. 임베딩 의미 회수 전제만 질의 확장 게이트로 교체하며 실패 엄격도를 약화하지 않는다.
- `search:eval`의 기존 실패(`field-path`, 엔진의 `field-title`)는 새 index·랭킹에서 게이트 통과 상태로 복구한다.

## 현재 구현 상태

이 계약은 단일 lexical index 경로로 구현되어 제품 기본 경로다. `crates/rag-wasm/src/lexical_index.rs`의 `LexicalVaultIndex`(passage posting·snapshot/delta·단일 순회 검색·전이 검증), `src/rag/lexical-index-service.ts`의 worker 기반 snapshot/delta IndexedDB 서비스, `src/rag/obsidian-lexical-index-host.ts`의 후보/I/O 어댑터, `src/search/lexical-search-source.ts`의 검색 소스 수집기와 `src/agent/query-expansion.ts`+Rust `plan_query_expansion_json` 질의 확장 검증을 사용한다. 텍스트 문서를 먼저 색인하고 추출 문서는 준비 완료 후 백그라운드로 지연 색인하며, 기동 시에는 snapshot을 복원하고 mtime/size/metadata만 비교해 변경분만 반영한다. 임베딩·벡터·구 BM25/3중 저장소/인덱서 모듈과 의존성·worker 자산은 삭제했다. 콜드 준비·재로드·단일 파일 갱신·질의 지연 실측과 남은 한계는 [engineering-contract.md](../../engineering-contract.md#검증-상태와-이력)가 소유한다.
