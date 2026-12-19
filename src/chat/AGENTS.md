# 채팅 모듈 작업 지침

루트 AGENTS와 [architecture.md](../../architecture.md)의 제품·런타임 계약을 적용합니다. 제품 계약은 이 파일에 복제하지 않고 다음 문서에서 확인합니다.

## 작업별 시작점

| 대상 | 정본 | 주요 진입점 |
| --- | --- | --- |
| 대화 실행·세션·취소·저장·재개 | [architecture.md](../../architecture.md) / 이 모듈 | `view.ts`, `run-ownership.ts`, `retrieval-wait.ts`, `persistence.ts` |
| 발견·현재 원문 검증·dossier·인용 | [architecture.md](../../architecture.md) | `../search/indexed-search-deps.ts`, `../agent/indexed-vault-review.ts` |
| 검색 품질·종료 기준 | [architecture.md](../../architecture.md#품질-요구) / [CONTRIBUTING.md](../../CONTRIBUTING.md) | 검증은 `CONTRIBUTING.md#명령과-검증` |
| 화면·스크롤·스트리밍 표현 | [design.md](../../design.md) | `assistant-response-layout.ts`, `source-panel.ts`, `markdown.ts` |
| 프롬프트·컨텍스트·멘션 | [architecture.md](../../architecture.md) / 이 모듈 | `context.ts`, `mention-parser.ts`, `context-expansion.ts`, `prompt-library.ts` |
| 외부 도구·승인·재개 | [architecture.md](../../architecture.md#제공자·한도·외부-도구) | `tool-execution.ts`, `mcp-tool-execution.ts`, `tool-approval-resume.ts` |
| 구현·i18n·데이터 보호·검증 | [CONTRIBUTING.md](../../CONTRIBUTING.md) | `../i18n.ts`, `../settings.ts`, `types.ts` |

## 변경 계약

근거·비교 facet·집계·실패·교정·후속 조사 요구는 `architecture.md`의 근거 파이프라인, 실행·준비 대기·mixed·저장 계약은 같은 문서의 실행 구조와 공통 런타임 규약을 따릅니다. 기본 ChatMessage는 `../llm/providers.ts`에서 가져오고 저장/표시 메타는 기존 `types.ts`를 확인합니다.

`view.ts`에 큰 기능을 누적하지 않습니다. UI·호스트 조율은 전용 모듈, 결정적 파싱·선택·정규화는 Rust/WASM에 둡니다. 메시지·도구 변경에는 취소 후 늦은 결과·세션 전환·중복 실행·스트리밍 종료/오류·스크롤을, 저장 변경에는 legacy load·round-trip을 함께 검토합니다. 실제 사용자 세션을 테스트로 덮어쓰지 않습니다. 화면 변경의 구조·i18n·UX·리뷰·실제 스크린샷 의무는 [CONTRIBUTING.md](../../CONTRIBUTING.md)를 따릅니다.
