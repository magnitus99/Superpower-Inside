# Contributing

제품 목적·아키텍처는 [architecture.md](architecture.md), 화면 계약은 [design.md](design.md)를 따릅니다. 이 문서는 브랜치·릴리스·개발·검증 명령과 데이터 보호 경계를 정합니다.

## 브랜치

- `main`: 릴리스 전용. 직접 커밋·push하지 않고 `dev`에서 올린 PR만 squash merge합니다. `main`에는 버전 태그와 GitHub Release만 남깁니다.
- `dev`: 개발 허브. 변경 범위 검증과 독립 리뷰를 거친 뒤 직접 작업하거나 로컬 작업 브랜치를 `dev`에 통합할 수 있고 사용자 요청 범위에서 push합니다. `main`을 `dev`로 merge하지 않습니다.
- 작업 브랜치를 사용하면 `<type>/<short-slug>`(예: `feat/search-dossier`, `fix/window-close`)를 따릅니다. 원격 push는 필수가 아니며 PR은 원격 협업 등에 선택합니다.
- `scripts/check-branch-policy.mjs`가 PR base/head와 릴리스 태그의 `main`·`dev` 일치를 검증하고, pre-push 훅은 `main` 직접 push를 차단합니다.

## 릴리스

SemVer `MAJOR.MINOR.PATCH`를 사용합니다. 기능 추가는 minor, 버그·호환성 수정은 patch, 비호환 변경은 major입니다. 게시한 버전·태그는 보존합니다. `manifest.json`·`package.json`·`package-lock.json`·`versions.json`을 함께 맞춥니다.

```text
# dev에서
npm run release:check
npm run release:bump -- patch   # 또는 minor / major

# dev -> main PR을 squash merge한 뒤 main에서
git pull
npm run release:tag
git push origin <방금 생성한 버전 태그>
```

`release:check`는 `security:full` → `build` → `review -- --tag <버전> --built` 순으로 실행하고 첫 실패에서 멈춥니다. `release:tag`는 `dev`와 `main` 내용 일치·버전·태그 위치를 확인하며, Release workflow는 같은 조건과 커밋된 `.local/plugin/` 자산을 다시 검증한 뒤 초안 Release를 만듭니다. 태그는 `v` 접두어 없는 정확한 버전입니다.

Release 노트는 직전 태그부터 현재 태그의 실제 이력을 사용자 체감 변화로 풀이합니다. 커밋 문구 복사·버전 범프·재빌드 같은 내부 작업을 나열하지 않습니다. 첫 릴리스는 전체 이력을 봅니다. 본문은 `## English` → `---` → `## 한국어` 순서로 같은 내용을 완성하고 별도 노트 파일을 커밋하지 않습니다. 게시 전 `gh release view <tag> --json body`로 비어 있지 않은 한영 본문을 확인합니다.

업데이트 알림은 최신 릴리스 확인을 하루 한 번으로 제한하며, 설정 상단과 일반 알림 토글(기본 켬)을 사용합니다. 버전 번호를 전면에 세우지 않고 확인·알림 상태 저장에 별도 파일 I/O나 복잡한 상태 기계를 추가하지 않습니다. 확인 실패는 조용히 넘기고 작업을 막지 않습니다.

## 개발 환경

- Windows·macOS·Linux 공통 Node/npm 경로를 우선합니다. Windows 확인 환경은 Node.js 26.15.0 · npm 12.2.3이며 CI는 `node-version: 26`을 사용합니다. 의존성 설치 명령은 `npm ci --ignore-scripts`입니다.
- Rust 검사·WASM 빌드에는 프로젝트 고정 toolchain(`rust-toolchain.toml`), `wasm-bindgen-cli`(crate와 같은 버전), `binaryen`의 `wasm-opt`가 필요합니다. `npm run wasm:build`는 `crates/core-wasm`을 빌드해 `.local/generated/core-wasm/`과 worker 자산을 재생성합니다. Rust 로컬 검사는 `--frozen`을 사용합니다.
- Windows Rust 빌드는 호스트 MSVC C++ Build Tools·Windows SDK와 고정 rustup MSVC toolchain을 사용합니다. WSL로 대체하거나 전역 rustup 기본값에 의존하지 않습니다. `wasm-bindgen` 버전 불일치·도구 누락 시 컴파일 전에 중단합니다.
- 외부 라이브러리는 개념을 참고해 자체 구현하는 쪽을 우선합니다. 동작을 보증할 수 없는 직렬 의존 체인을 만들지 않습니다. 의존성 변경은 `package-lock.json`도 함께 맞춥니다.
- 사용자 셸 설정은 바꾸지 않으며 별도 요청 없이 Python을 도입하지 않습니다.

## 명령과 검증

| 목적 | 명령 |
| --- | --- |
| 개발 watch | `npm run dev` |
| 프로덕션 빌드 | `npm run build` (`wasm:build` → esbuild production) |
| 디버그 추적 빌드 | `npm run build:dev` |
| 정적 검사 | `npm run lint`, `npm run typecheck`, `npm run format` |
| 제품 단위·통합 | `npm run test:unit` (`vitest.config.mts`, `src/**/*.test.ts`·`main.test.ts`) |
| 스크립트·하네스 | `npm run test:scripts` (`vitest.scripts.config.mts`, `scripts/**/*.test.{mjs,ts}`) |
| 계약 검사 | `npm run test:contracts` (`check:i18n` → 오프라인 `chat:quality-eval`) |
| 제품 여정 | `npm run test:e2e` |
| 합성 검색 품질 | `npm run quality:loop` |
| 실제 볼트 gold 품질 | `npm run quality:loop:vault -- --vault <이름> --obsidian-cli <경로> --gold-file <gitignored 절대경로>` |
| 볼트 gold 준비 | `npm run gold:prepare -- --vault <이름> --input <로컬 markdown> --output <gitignored JSON>` |
| 실모델 3회 승인 | `npm run quality:live -- --settings <gitignored 로컬 설정>` |
| 검색·벤치 평가 | `npm run search:eval`, `npm run search:bench` |
| 검색 성능 게이트 | `npm run core:perf-gate` |
| Rust 검사 | `npm run rust:check` (fmt·clippy·tests, frozen) |
| 전체 릴리스 게이트 | `npm run security:full` (lint·typecheck·test·quality:loop·core:perf-gate·rust:security) |
| 변경 범위 검사 | `npm run quality:local -- --base <커밋>` |
| 릴리스 검사 | `npm run release:check` |
| 볼트 유출 검사 | `npm run vault:leak-check` |
| Obsidian review 게이트 | `npm run review` |
| UI 프리뷰 | `npm run preview:prepare`, `preview:build`, `preview`, `preview:verify` |
| 수동 문구 검사 | `npm run copy:check` (오프라인) |

- `npm test`는 `test:unit` → `test:scripts` → `test:contracts` → `vault:leak-check`를 실행합니다.
- 기능·버그 수정·리팩터링은 회귀 테스트를 먼저 추가하거나 확장합니다. lint 비활성·타입 검사 무시·`as any`·clippy allow·prettier-ignore로 실패를 우회하지 않습니다.
- 설치된 의존성·생성물로 오프라인 검증하며 네트워크·모델 호출로 조용히 대체하지 않습니다. 실행하지 않았거나 실패·차단된 검사를 통과로 기록하지 않습니다.
- `npm run build`는 WASM·worker 생성과 esbuild 번들만 수행합니다. 검색 품질 테스트는 빌드가 아니라 테스트 단계에서 실행합니다.
- `security:full`의 Rust 경로에는 toolchain 준비·비-frozen 명령·외부 보안 검사(`cargo-deny`·`cargo-audit`·`cargo-geiger`·`cargo-vet`, `npm audit`)가 포함되므로 frozen 로컬 검사와 같은 명령으로 취급하지 않습니다. 권한·도구 설치·네트워크 전제 없이 자동 실행하거나 통과로 기록하지 않습니다.

`quality:local`은 HEAD 대비 스테이징·작업 파일·새 파일을 기준으로 필요한 검사를 고릅니다. CI는 `--base`로 실제 비교 커밋을 전달합니다. TS·product 변경은 lint → typecheck → `test:unit`을, 스크립트 변경은 `test:scripts`를, 채팅·검색 UI·설정·i18n·CSS 변경은 `test:contracts`와 UI 프리뷰 안내를, 검색·에이전트·색인 코어·평가 스크립트 변경은 `quality:loop`를, Rust/WASM 변경은 TS·Rust 검사를 선택합니다. 문서·메타데이터만 바뀌면 review·볼트 유출·diff를 확인하고 변경 없는 Rust·성능·온라인 보안 검사를 강제하지 않습니다.

UI/DOM/CSS/카피 배치·상태·모션·접근성 변경은 구조 테스트와 review 외에 `npm run preview:verify`로 헤드리스 Chrome 고정 뷰포트 스크린샷과 DOM 계약을 확인합니다. 정상·빈 상태·접기/펼치기·오류·disabled·진행·좁은 폭·테마·focus·계산된 텍스트 대비·200% 확대·동작 줄이기를 포함합니다. 시나리오 정본은 `scripts/obsidian-preview/scenarios.mjs`이며 `--only`·`--list`로 반복 검수를 좁힙니다. 결과 PNG는 Git 제외 `.local/cache/preview/screens/obsidian-preview/`에 남습니다. 제품 코드 변경 뒤 `preview:build`로 갱신합니다. 기본 테마를 수제 CSS로 대체하지 않으며 네이티브 앱의 마우스·타이핑 자동화는 금지합니다. 촬영 불가는 미완료로 명시합니다.

## 생성물·캐시 경계

원본 코드·자료·설정은 기존 위치를 유지합니다. 재다운로드·재생성 가능한 파일과 폐기 가능한 임시 파일의 기본 저장 경계는 `.local/`입니다.

- `.local/generated/`: 컴파일 glue·내장 WASM payload·worker 소스·생성 코드
- `.local/plugin/`: 설치·배포 파일과 개발 설치 산출물(`main.js`, `pdf-worker.js`, `pdf-ocr-worker.js`, 복사된 manifest·CSS·법적 고지)
- `.local/cache/`: 재사용 가능한 컴파일·검증 캐시와 프리뷰/eval 작업·보고서

다운로드한 모델·라이브러리·실행 자산, worker·런타임·WASM·번들·생성 코드, 컴파일 결과·캐시·진단 출력·검증 중간물은 기존 파일인지 새 파일인지와 무관하게 이 경계를 따릅니다. 위치 통합은 Git 추적 해제와 별개이며, 태그 시 재빌드하지 않는 배포 계약에 필요한 생성물만 `.gitignore`의 정확한 허용 목록으로 추적합니다. 설치용 manifest·CSS·법적 고지는 루트 정본에서 복사하고 캐시·모델 다운로드·플러그인 설정은 추적하지 않습니다.

새 다운로드·생성·캐시 경로를 도입하거나 `.gitignore`에 항목을 추가할 때도 먼저 이 경계 안에 배치합니다. 다른 위치는 외부 도구의 필수 경로·호환성·격리 등 구체적 이유가 있을 때만 허용합니다. `.gitignore` 포함 여부만으로 삭제 가능성을 판정하지 않으며, 원본 자료·비밀·인증정보·개인 상태·기존 볼트·설정·색인·저장 세션은 보존합니다. 현재 예외는 표준 모듈 탐색을 사용하는 `node_modules`, Git·에이전트 도구 관리 경로, 사용자가 제외한 테스트 볼트입니다.

`npm run wasm:build`가 생성하는 `.local/generated/core-wasm/core_wasm.js`, `.d.ts`, `.local/generated/core-wasm-bytes.ts`, worker 소스와 `.local/plugin/` 릴리스 자산은 커밋 상태를 유지합니다. 레거시 저장 형식의 load·round-trip을 보존하고 버전 불일치를 데이터 삭제 권한으로 해석하지 않습니다. generated glue·base64는 수동 수정하지 않습니다.

## 테스트 볼트와 평가 데이터

테스트 볼트(`.test-vault/`)는 언제든 내용이 교체될 수 있는 로컬 자료입니다. 특정 문서·질의·정답을 제품 규칙이나 회귀 fixture로 고정하지 않으며 원문·문서명·경로·질의·기대 답변을 코드·테스트·snapshot·공유 문서·커밋·기억에 복제하지 않습니다. 커밋할 회귀 자료는 볼트와 독립적인 합성 데이터로 만들고 다른 내용·언어에서도 같은 계약을 확인합니다.

공개 검색 연구는 전체 코퍼스의 고정 버전·권리·정답 신뢰도·개발/보류 구분을 기록하고 같은 엔진 경로·질의·조건에서 기준선과 변경 후 품질·누락·지연·자원을 비교합니다. 평가 코드·질의·정답·기록은 Git 제외 벤치마크 공간에 격리합니다. 실제 볼트 검증은 사용자 요청 또는 실제 볼트에서만 재현되는 문제에 필요한 범위로 제한합니다. 임시 스크립트·로그·스크린샷·캐시는 `.local/cache/` 또는 git check-ignore로 확인한 별도 경로에 두고 성공·실패와 무관하게 이번 생성물만 정리합니다. 기존 볼트·설정·색인·저장 세션은 보존합니다.

볼트 유출 검사는 단위 테스트와 별도로 격리하되 `npm test`와 `quality:local`에 항상 포함합니다. 볼트가 없으면 생략하고 내용 없이 파일 위치만 출력합니다. 추적 파일과 미스테이징 새 파일을 검사하며 `src/i18n.ts`의 사용자 정본 문구는 위반으로 간주하지 않습니다. 저장된 채팅 세션 문서(`superpower-inside-chat` 태그)는 볼트 원문이 아닌 대화 기록이므로 유출 비교에서 제외합니다. 이미 공개된 법적 고지와 볼트 자료가 겹쳐 생기는 오탐은 고정 등록한 `THIRD_PARTY_NOTICES.md`의 Git HEAD 기준선에 한해 구분합니다. 검사 통과는 실제 답변 품질의 증거가 아닙니다.

평가 계약은 세 층으로 분리합니다. ① `quality:loop`는 모델·네트워크 없는 합성 제품 runtime에서 어휘 계약(필수 근거·전수 색인 oracle/fuzz·색인 수명주기·질의 확장 stub·답변 계약·열거·dossier 지연)을 검증하는 필수 오프라인 게이트입니다. 전달 품질은 정보성 `density`와 별개로 사례별 문맥 오버헤드·중복·noise·전달 바이트 예산으로 게이트하며, 의미 왜곡(조건·부정·상충 표현)은 결정적 validator 레버가 없으므로 모델 rubric에서 평가합니다. ② `quality:loop:vault`는 실행 중인 Obsidian에서 실제 볼트 lexical 경로와 현재 원문 검증을 확인하는 수동 계층입니다. `--gold-file`은 Git 제외·절대경로만 받으며 내용은 앱 안에서 digest·볼트 이름·schema를 확인한 뒤 메모리로 올리고 보고서에는 집계만 남깁니다. ③ `quality:live`는 공개 합성 fixture를 선택 제공자·모델·동일 설정으로 연속 3회 실행해 근거 누락·조건/부정 왜곡·검증되지 않은 인용·무답 불이행·금지 주장 rubric을 남기는 모델별 릴리스 증거입니다. 오프라인 `security:full`·`release:check`와 합치지 않고 실행하지 않은 모델을 검증됨으로 표시하지 않습니다.

`search:eval`과 `test:e2e:vault`의 집계는 같은 경로의 회귀·진단이며 실제 답변 품질·전수 recall·외부 장애 무발생의 증거가 아닙니다. 포화 진단(`saturation`)은 통과를 품질 증거로 재사용하지 않기 위한 표시입니다. 실제 앱·볼트·모델 검증은 실행 중인 Obsidian, 색인이 준비된 대상 볼트, 사용자가 선택한 제공자 인증·모델이 필요하며, 미완료·차단 사유를 기록합니다.

## README·문구 검사

README는 공개 제품 소개·사용 안내이며 개발 명세나 작업 이력이 아닙니다. 사용자가 명시적으로 전체 재작성을 요청할 때만 변경하고 구현·철학·릴리스 변경이나 검사 실패를 자동 수정 권한으로 사용하지 않습니다. 전체 재작성은 현재 기능·사용 흐름·사용자 가치를 통합하되 changelog·릴리스별 작업 문서로 바꾸지 않습니다.

자동·무료·로컬·안전·지원이라는 약속은 실제 조건·예외에 맞춰 씁니다. 플러그인 무료 제공과 외부 모델 비용, 로컬 검색/OCR과 원격 채팅 전송, 합성 화면과 모델 실행을 구분하고 영어·한국어의 의미와 행동 범위를 일치시킵니다.

`npm run copy:check`는 README.md의 영어·한국어 문구를 Patina CLI의 오프라인 결정적 점수로 검사합니다. 모델 기반 온라인 검사·자동 재작성은 제거했으며 훅·CI·릴리스 자동화에 연결하지 않습니다.

## 훅·CI·PR

- `pre-commit`: 스테이징 diff 형식과 스테이징 파일의 볼트 유출을 확인합니다.
- `pre-push`: `quality:local --base <원격 기준>`으로 변경 범위를 검사하고 `main` 직접 push를 차단합니다.
- `npm run hooks:install` 또는 `npm install`로 훅을 설치합니다. 훅은 파일·인덱스를 재작성하지 않습니다.
- GitHub `Quality` workflow는 `dev` 기능 PR에서 범위 검사를, `main` 릴리스 PR·수동 전체 검사에서 `security:full`을 실행하고 이전 실행은 새 커밋에서 취소합니다. `Release` workflow는 태그 push에서만 동작하며 빌드·테스트를 중복 실행하지 않습니다.
- `.github/pull_request_template.md`의 체크리스트를 변경 범위에 맞게 확인합니다. 문서·명세·법적 고지·테스트 자료·마케팅/릴리스 기록은 문구 검사 대상이 아닙니다.
- 저장소 보호 설정: `main`은 PR 필수·`Quality` 상태 검사·선형 이력·squash merge만 허용하고 force push·직접 push를 금지합니다. `dev`는 PR 강제 없이 로컬 검증·독립 리뷰 후 직접 push를 허용하며 PR을 사용하면 `Quality` 통과를 요구합니다.
