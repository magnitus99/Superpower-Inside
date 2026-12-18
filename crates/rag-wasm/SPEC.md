---
id: deterministic-core
type: module-design
status: draft
title: 결정적 계산과 WASM 계약
parent: superpower-architecture
references: [vault-evidence, superpower-architecture, retrieval-index]
---

# 결정적 계산과 WASM 계약

## LexicalVaultIndex

`lexical_index.rs`의 `LexicalVaultIndex`는 passage 단위 lexical 색인이다. 임베딩·벡터·토큰 위치 배열을 저장하지 않는다.

- `add_file_text_json(path, text, metadata_json, max_passage_chars) -> Vec<u8>`: 텍스트를 헤딩·충분히 누적된 빈 줄(≥400자)·최대 문자 수(기본 2048자) 경계의 비중첩 passage로 나누고, NFKC+소문자 정규화·토큰화(v4)·term frequency posting을 만든다. 같은 경로는 교체한다. 파일별 prepared binary(`LEXP\x01`)를 반환하며 실패 시 빈 vector를 반환하고 색인을 바꾸지 않는다.
- `prepare_file_bytes(path, text, metadata_json, max_passage_chars) -> Vec<u8>`: 색인 상태를 바꾸지 않고 같은 passage·`LEXP\x01` prepared binary를 준비한다. 같은 경로·metadata·본문·상한 검증 실패 시 빈 vector를 반환한다. 병렬 worker가 준비한 결과는 `add_prepared_file_bytes`로 검증·추가한다.
- `add_prepared_file_bytes(bytes) -> bool`: `LEXP\x01`을 검증·추가·교체한다. magic/version/tokenizer version/정렬/범위/체크섬/꼬리 byte 실패는 색인을 바꾸지 않는다.
- `remove_source(path) -> bool`: live 파일을 제거하고 term 파일 빈도·총계를 갱신한다. 남은 stale posting은 모든 검색에서 제외한다.
- `export_snapshot_bytes() -> Vec<u8>` / `import_snapshot_bytes(bytes) -> bool`: 전역 compact snapshot(`LEXS\x01` payload + `LEXZ\x01` raw-deflate container, 최대 512MiB 해제)으로 재로드용 압축 bytes를 내보내고 검증 후 교체한다. snapshot은 용어 사전을 한 번만 저장하고 posting을 varint delta로 인코딩한다. 검증 실패 시 상태를 바꾸지 않는다.
- `search_json(request_json) -> String`: facet별 토큰화된 term(가중치·확장 여부)·구문·허용 경로(`allowedPaths`)를 받아 단일 순회로 전수 inventory(문서·passage·발생·term·phrase·facet)와 일치한 모든 문서, 상위 limit passage(점수·facet·matchedTerms·phraseMatches·preview)를 반환한다. 점수는 BM25 + facet coverage + phrase + metadata 필드 가산이며 결정적으로 정렬한다. 잘못된 요청은 빈 문자열이다.
- 토큰화기는 한국어/유니코드 단어를 n-gram 여러 토큰으로 확장하므로 검색 API의 `term`은 이미 토큰화된 문자열이어야 한다.

`plan_query_expansion_json(facet_ids_json, response_json) -> String`: 허용 facet ID(최대 3개)와 모델 응답 JSON을 검증해 facet별 `terms`·`translations`를 합치고 제어문자 정리·소문자 중복 제거·용어당 80자·facet당 8개 상한을 적용한다. 응답 8,192자 초과·허용되지 않은 facet·빈 결과는 빈 문자열이며 성공 결과는 `{"facets":[{"id":"...","terms":[...]}]}`다.

기존 `Bm25RuntimeIndex`·벡터(`VectorRuntimeIndex`·`IvfRuntimeIndex`)·`local_embedding` export와 `bm25_checkpoint.rs`·`bm25_packed.rs`·`bm25_query.rs`, BM25/vector runtime·planning export는 제거됐다. 최종 결정적 코어 범위는 `LexicalVaultIndex`와 `plan_query_expansion_json`, source 추출·준비·처리·literal inventory, indexed discovery·search planning·evidence·review 검증 계획, tokenize/normalize, context/chat·MCP·provider·code 정책, native vault 읽기·검색 도구 계획, 저장소 생명주기·복구·상태·ETA 계획이다.

## 책임과 의도

검색·토큰화·정규화·청킹·랭킹·근거 구절 검증·집계와 결정적 계획을 입력에 대한 계산으로 수행한다. DOM·파일·네트워크·프로세스·자격증명 I/O를 소유하지 않는다. 선택 모델이나 볼트의 특정 문서·질의·정답을 계산 규칙으로 하드코딩하지 않는다.

TypeScript와의 경계는 `src/rag/rust-core.ts`의 입출력 매핑이며 WASM wire 형식·범위·타입 검증을 유지한다. 기본 발견·집계의 실행 횟수 목표와 현 구현의 차이는 `vault-evidence`가 소유한다.

공식 제공자의 한도 응답 정규화·최소 잔여 창 선택과 전역 조회 간격의 정상 입력 기본값·범위 제한은 `provider_quota.rs`의 `plan_provider_quota_json`이 소유한다. 창은 실제 응답에 존재하는 가변 목록이며 요금제 이름에 따른 고정 창·미제공의 0/100% 대체를 만들지 않는다. 요약의 표시 기간 단위도 반환된 초가 정확히 나누어지는 주·일·시간·분만 계산하며, 실제 초가 없으면 기간 길이를 만들지 않는다. 제공자 인증·endpoint·주기 수명과 결제 정책의 소유자는 `provider-boundary`다.

## 검색 비교와 원문 주소

명시적인 비교 표지와 연결사가 같은 문장에 있으면 독립 대상 분리는 그 문장에만 적용한다. 영숫자 사이의 내부 점(`Node.js`, 버전 번호 등), 일반 약어(`St. Louis`, `e.g.` 등)의 점, 큰따옴표 안의 구두점은 문장 종결부가 아니다. 전체 질문은 요청·조건 및 기본 질의로 남기며, 다른 문장의 지시를 비교 피연산자로 이어 붙이지 않는다. 비교 계획은 NFKC 뒤 영숫자 또는 `-`·`_`가 이어지는 범위로 단어를 자르고 소문자화한다. 현재 원문 facet의 힌트와 구절 지지에는 같은 경계를 적용하며 BM25의 부분 토큰이나 ngram을 지지로 쓰지 않는다.

검색 토큰·질의·비교용 문자열은 NFKC로 정규화하고 대소문자 비교 규칙을 일치시킨다. 이는 저장 원문·추출·hash·인용을 호환 문자로 다시 쓰는 지시가 아니다. 정규화로 길이가 바뀐 일치와 하이라이트는 원문의 byte·UTF-16 위치로 대응시키고 절대 행·원문 인용 검증을 유지한다. native auto/phrase의 근거 구간 원장도 같은 검색 정규화를 사용하며 명시적인 exact/word 모드의 기존 의미는 바꾸지 않는다.

토큰 규칙이 바뀐 nonempty 색인에 일부 새 문서를 추가·교체·제거했다고 전체 색인을 새 버전으로 표시하지 않는다. 빈 색인·명시적 전체 재구성만 새 토큰 계약을 채택할 수 있다. 기존 직렬화의 버전·문서와 제한 읽기를 보존하며 버전 불일치를 데이터 삭제 권한으로 해석하지 않는다.

lexical `search_json`의 `allowedPaths`는 정확한 source path 집합이다. 생략·null은 무제한, 빈 배열은 빈 범위다. 문서·passage·발생·term·facet 집계와 점수·순위·limit 모두 같은 허용 범위에서 계산하며 허용 집합만 색인한 것과 같은 결과를 낸다. 문서 집합은 발견 세계를 제한하지 않고 상위 `limit`은 반환 passage에만 적용한다. 점수 동률은 결정적 경로·구간 순서로 정렬한다.

lexical 정확 구문 집계는 토큰·구문 단위이며 원문 부분자열 집계와 다른 단위다. `LiteralSourceScanner`는 LF로 나눈 행 전체에 NFKC→Unicode lowercase만 적용한 needle별 비중첩 부분 일치를 소유한다. CR·공백·구두점을 제거하거나 행을 가로질러 일치시키지 않는다. 같은 원문 범위로 확장된 두 발생도 합치지 않으며 고유 문서·일치 원문 행·발생을 별도로 센다. 반환 주소는 원문 전체 byte/UTF-16 exclusive 범위·1기반 행과 행 내부 정규화 UTF-8 범위다. 추출 구간의 0기반 inclusive 좌표는 원장 index로만 연결하며 reference 자체는 verified 인용이 아니다.

scanner는 한 원문·한 정규화 행·한 출력 페이지만 유지한다. 순서 있는 원문 블록의 실제 hash8·길이·charge를 seal한 뒤에만 결과를 배출하고, 페이지에 넣지 못한 발생의 cursor를 소비하지 않는다. `LiteralInventoryTotals`는 완전한 source summary만 UTF-16 경로 순서·중복·needle identity·expected source 수·안전 정수 overflow를 검사해 합산한다. 누락·부분·미완료·한도 실패는 성공 0이나 집계 숫자로 대체하지 않는다. needle 1..128(각 UTF-16 4096·합 65536), header 1MiB, summary 16MiB, 페이지 1..256건·1..1MiB를 보정 없이 검증한다. 같은 일치 조건의 발견·집계 대조와 남은 검증 상태는 `engineering-contract`가 소유한다.

## 파일 분류 wire

metadata-only manifest와 byte probe inventory의 각 입력 index는 candidate·failure·policyExcluded·unsupported·empty 중 정확히 하나에 속한다. 정책 제외가 우선이고, 정책 밖의 0바이트 파일은 `emptyIndices`에만 속한다. 형식 집계 호출 실패의 `null`은 유효한 빈 집계와 다르다.

## 실패·생성물 경계

요구 계약은 WASM 초기화·wire 실패를 TypeScript 계산으로 대신하지 않고 기존 오류·빈 결과·비활성 상태로 드러내는 것이다. indexed-evidence wrapper는 실패 시 null을 반환한다.

현재 차이: 제외 경로·확장자 검증과 MCP 도구 인자 파싱·결과 정규화(`parseToolArguments`·`normalizeToolResult`·`isMcpToolResultEmpty`)는 Rust를 먼저 사용하면서 실패 시 TypeScript 계산으로 닫는 경로가 남아 있다. 같은 파일의 `isRecommendableExcludeExtension`은 Rust 실패 시 추천 불가(false)로 닫으므로 TS 재구현이 없다. `classifyMcpToolError`는 Rust 분류가 실패하면 원문을 그대로 반환할 뿐 분류 계산을 TS로 재구현하지 않는다. 앞의 두 경로는 위 실패 계약과 아직 일치하지 않으므로, WASM을 사용할 수 없을 때 설정 검증과 도구 실행이 TS 결과로 계속 동작한다. 제거 전까지 이 차이를 완료로 해석하지 않는다.

한도 정규화·요약·간격 wrapper는 WASM 초기화·wire 검증 실패에서 null을 반환한다. 호스트는 간격의 null을 기본 30초로 재계산해 사용자 설정에 저장하지 않는다. 로드·저장은 오류로 닫고, 이미 적용된 간격과 타이머를 보존한다. 정상적인 미설정 입력의 기본 30초와 정수 제한은 Rust의 성공 결과로만 얻는다.

WASM glue·base64는 수동 편집하지 않고 `npm run wasm:build`로 같은 소스 상태에서 `.local/generated/`에 생성한다. 컴파일·bindgen 중간물은 `engineering-contract`의 저장소 생성물 경계를 따른다. build/dev의 선행 WASM 빌드와 저장 형식의 legacy load·round-trip을 유지한다. PDF worker의 추출·페이지 매핑 예외는 `superpower-architecture`를 따른다.

## 원문 출처 wire

`source_segment_chunks.rs`의 구간 청크는 선택적 `metadata.sourceSegment`로 입력 구간의 0 기반 번호를 참조한다. 라벨 없는 틈에는 번호를 만들지 않으며 파일 수준 locator·metadataParts 원장을 각 청크에 복사하지 않는다. 구간 없는 정상 평문은 기존 planner로 바로 전달해 segment 전용 32MiB 한도를 새로 적용하지 않는다. 본문 hash와 metadata JSON hash는 Rust `create_content_hash`로 별도로 계산한다.

source preparation의 `bodyPlan` v1은 codepoint를 끊지 않는 최대 64KiB UTF-8 비중첩 범위와 byte/UTF-16 전체 길이를 반환한다. 빈 원문은 명시적 0블록이다. 준비 charge는 plan metadata와 raw block I/O의 두 UTF-16 작업 사본을 포함하고, 미래 scan 전체 작업량을 중복 가산하지 않는다. `scanChargeBytes`는 raw와 최장 행 projection/블록 수신의 보수적 논리 peak이며 RSS가 아니다. 같은 runtime의 producer·reader가 같은 식으로 확인하고 페이지 출력은 caller cap 안에 추가 예약한다. wire·객체 표현이 달라지는 변경은 저장된 plan 호환성도 검토한다.

source preparation의 선택적 `maxChargeBytes`·`maxPreparedChunks`는 반환할 prepared 결과의 상한이며 기본 1GiB 안전 한도를 완화하지 않는다. 잘못된 한도는 `invalid-preparation`, 본문·metadata·청크 결과의 초과는 내용 없는 `memory-budget` 실패다. metadata-only 자료도 charge와 원장을 보존한다. 입력 예약을 합친 snapshot 예산과 요청 cap의 운영 worker 검증은 `retrieval-index`가 소유한다.

`plan_rag_status_json`의 record에는 선택적인 `sourceIncomplete`를 받는다. 최신 revision·모델인 부분 원문도 healthy가 아니라 unknown/source-partial이며 decode 실패의 failedDocuments와 구별한다. 기존 wire 입력에 필드가 없으면 legacy 동작을 유지한다. source worker는 기존 decoder·추출 export를 실행할 뿐 새 TS decoder나 추출 알고리즘을 만들지 않는다. 이 wire를 배포하려면 부모가 WASM과 XLSX/PDF worker 자산을 함께 재생성한다.

답변 검증의 `invalid-format`은 기존 `formatIssue`를 유지한다. `invalid-sources`·`invalid-covers`의 배열 형태·개수·원소·마커·중복 실패에는 선택적인 고정 `fieldIssue` 코드를 더한다. 응답 문자열이나 ID를 돌려주지 않으며 유효성 판정 자체는 변하지 않는다.

## 구현·검증 근거

`src/lib.rs`, `src/indexed_evidence.rs`의 계획·검증 JSON 진입점과 TS wrapper가 주요 근거다. 회귀 근거는 Rust 모듈 내 테스트 및 `src/rag/rust-core.test.ts`다. 로컬 회귀 검사는 실제 앱 성능·답변 검증을 대신하지 않는다. 한도 코어의 단위 테스트와 `src/llm/provider-quota-core.test.ts`는 합성 응답·손상 wire·초기화 실패를 검증한다. 해당 소스·glue·base64와 이를 포함한 worker 생성물은 `npm run wasm:build`로 함께 갱신한다. 실제 제공자·계정·과금 상태와 성능은 이 회귀의 검증 범위가 아니다.
