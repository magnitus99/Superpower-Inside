/* tslint:disable */

/**
 * passage 단위 lexical 색인입니다.
 */
export class LexicalVaultIndex {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 텍스트 한 파일을 passage로 나눠 추가·교체하고 준비된 binary를 반환한다.
     *
     * 실패하면 빈 vector를 반환하고 색인을 바꾸지 않는다.
     */
    add_file_text_json(path: string, text: string, metadata_json: string, max_passage_chars: number): Uint8Array;
    /**
     * 준비된 파일 binary를 검증해 추가·교체한다.
     *
     * 검증 실패 시 `false`를 반환하고 색인을 바꾸지 않는다.
     */
    add_prepared_file_bytes(bytes: Uint8Array | number[]): boolean;
    /**
     * 현재 live 색인 상태를 압축 스냅샷 binary로 내보낸다.
     *
     * 실패하면 빈 vector를 반환한다.
     */
    export_snapshot_bytes(): Uint8Array;
    /**
     * 압축 스냅샷 binary를 검증해 색인 상태를 통째로 교체한다.
     *
     * 실패하면 `false`를 반환하고 색인을 바꾸지 않는다.
     */
    import_snapshot_bytes(bytes: Uint8Array | number[]): boolean;
    /**
     * 빈 lexical 색인을 만든다.
     */
    constructor(tokenizer_version: number);
    /**
     * 색인 상태를 바꾸지 않고 파일 본문을 prepared binary로 준비한다.
     */
    prepare_file_bytes(path: string, text: string, metadata_json: string, max_passage_chars: number): Uint8Array;
    /**
     * 지정한 경로의 live 파일을 제거한다. live가 아니면 `false`입니다.
     */
    remove_source(path: string): boolean;
    /**
     * 검색 요청 `JSON`을 실행하고 응답 `JSON`을 반환한다. 요청이 잘못되면 빈 문자열입니다.
     */
    search_json(request_json: string): string;
    /**
     * tokenizer 계약 version을 반환한다.
     */
    tokenizer_version(): number;
    /**
     * live 문서 수를 반환한다.
     */
    total_documents(): number;
    /**
     * live passage 수를 반환한다.
     */
    total_passages(): number;
}

/**
 * 완전한 source summary만 받는 작은 checked reducer입니다.
 */
export class LiteralInventoryTotals {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 완전 summary를 UTF-16 path 오름차순으로 한 번만 수락합니다.
     */
    append_source_json(summary_json: string): boolean;
    /**
     * expectedSources와 수락한 수가 같을 때만 완전 총계입니다.
     */
    finish_json(): string;
    /**
     * needle identity와 expectedSources를 고정합니다.
     */
    constructor(input_json: string);
}

/**
 * 개별 source의 fail-closed literal scanner이며 reference는 verified citation이 아닙니다.
 */
export class LiteralSourceScanner {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 순서·주소·codepoint 경계가 연속하는 원문 블록만 추가합니다.
     */
    append_block_json(input_json: string): boolean;
    /**
     * v1 header와 needle을 검사하고 원문 하나를 예약합니다.
     */
    constructor(input_json: string);
    /**
     * 최대 256건·1MiB 페이지이며 미수록 reference의 cursor는 전진하지 않습니다.
     */
    next_page_json(max_matches: number, max_bytes: number): string;
    /**
     * 모든 블록·실제 길이·hash·charge가 맞아야 scan을 허용합니다.
     */
    seal_input(): boolean;
    /**
     * 완전히 배출한 source에만 집계 성공을 반환합니다.
     */
    summary_json(): string;
}

/**
 * JSON 본문 복사 없이 UTF-8 버퍼를 워커에 전달하는 XLSX 추출 결과입니다.
 */
export class XlsxSourceText {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * 본문 없는 part 원장은 인용 구간과 별도로 전달합니다.
     */
    metadata_parts_json(): string;
    /**
     * ZIP XML을 순차적으로 읽어 전체 본문을 만들거나 명시적인 실패를 반환합니다.
     */
    constructor(bytes: Uint8Array | number[]);
    /**
     * 빈 문자열은 전체 추출 성공이며 나머지는 안정적인 실패 코드입니다.
     */
    reason(): string;
    /**
     * 작은 구간 메타데이터만 JSON으로 전달합니다.
     */
    segments_json(): string;
    /**
     * UTF-8 본문을 한 번만 이동하며 WASM 내부에 복사본을 남기지 않습니다.
     */
    take_text_bytes(): Uint8Array;
}

/**
 * Markdown을 heading/code block/paragraph 경계 기준으로 chunk JSON으로 만든다.
 */
export function chunk_markdown_json(content: string, max_chunk_size: number, overlap_chars: number): string;

/**
 * 일반 텍스트와 코드 파일을 줄/빈 줄 경계 기준으로 chunk JSON으로 만든다.
 */
export function chunk_plain_text_json(content: string, max_chunk_size: number, overlap_chars: number): string;

/**
 * MCP 에러 메시지를 분류해 TS i18n 렌더링에 필요한 키 계약을 만든다.
 */
export function classify_mcp_tool_error_json(raw_msg: string): string;

/**
 * `TypeScript` 호스트에 노출할 `Rust` 코어 버전을 반환한다.
 */
export function core_version(): string;

/**
 * 파일 확장자 목록 기준 카운트를 계산한다.
 */
export function count_files_by_extensions_json(file_extensions_json: string, extension_keys_json: string): string;

/**
 * query token 목록과 텍스트에서 substring 매칭 수를 계산한다.
 */
export function count_keyword_matches(query_tokens: string, text: string): number;

/**
 * 현재 `TypeScript` 경로와 같은 32비트 `FNV-1a` 콘텐츠 해시를 만든다.
 */
export function create_content_hash(content: string): string;

/**
 * context source preview를 만든다.
 */
export function create_context_preview(text: string): string;

/**
 * Creates a collision-resistant deterministic key for one namespaced `IndexedDB` record.
 */
export function create_indexed_db_record_key(namespace: string, value: string): string;

/**
 * 바이트를 검증하며 probe에서는 본문을 wire에 복제하지 않는다.
 * 빈 바이트와 실제 크기를 넘기면 호스트 I/O 전에 메모리 예산을 확인할 수 있다.
 */
export function decode_source_bytes_json(bytes: Uint8Array | number[], include_text: boolean, source_size: number): string;

/**
 * Derives a conservative coverage receipt from successful native-vault tool result payloads.
 *
 * Only an untruncated search that scanned without unreadable files can support a scoped exact
 * negative claim. Native tool results never prove that every inventory document was read.
 */
export function derive_native_tool_coverage_receipt_json(results_json: string): string;

/**
 * Derives auditable whole-vault and selected-evidence coverage booleans.
 *
 * Invalid JSON returns an empty string. Semantic inconsistencies produce a receipt with reason
 * codes and conservative `false` decisions.
 */
export function derive_research_coverage_receipt_json(input_json: string): string;

/**
 * 확장자에 맞는 추출기를 실행하고 결과를 JSON으로 반환합니다.
 */
export function extract_source_text_json(extension: string, bytes: Uint8Array | number[]): string;

/**
 * `delta` 객체의 구조화 reasoning 필드를 추출한다.
 */
export function extract_structured_reasoning(delta_json: string): string;

/**
 * vault 내부 참조 링크를 추출하고 `JSON` 문자열로 반환한다.
 */
export function extract_vault_links_json(content: string): string;

/**
 * 같은 본문의 기존 프롬프트 위치를 반환해 항목 중복을 방지합니다.
 */
export function find_reusable_prompt(entries_json: string, content: string): number;

/**
 * MCP 시작 오류와 stderr를 합치고 환경 변수 값을 숨긴 뒤 표시 길이를 제한한다.
 */
export function format_mcp_connection_error(message: string, stderr: string, secrets_json: string): string;

/**
 * MCP JSON 설정을 검증 가능한 JSON 문자열로 다시 포맷한다.
 */
export function format_mcp_json(mcp_json_text: string): string;

/**
 * MCP 연결 상태를 계산한다.
 */
export function get_mcp_connection_state_rust(total_count: number, connected_count: number, failed_count: number, is_connecting: boolean): string;

/**
 * 파일·문서 목록이나 개수를 요구하는 질문을 결정적으로 감지합니다.
 */
export function has_vault_inventory_intent(question: string): boolean;

/**
 * 파일 경로 확장자가 제외 대상 목록에 있으면 `true`를 반환한다.
 */
export function is_excluded_ext_json(file_path: string, extension_keys_json: string): boolean;

/**
 * vault path가 제외 pattern 목록에 매칭되는지 확인한다.
 */
export function is_excluded_path(file_path: string, patterns: string): boolean;

/**
 * 소문자 확장자가 추출 대상인지 확인합니다.
 *
 * 이 함수는 RAG 색인 후보 판정에 쓰이는 계약입니다. PDF는 본문을 전용 TS worker가
 * 만들지만 후보 판정은 같은 규칙을 따라야 하므로 여기에 함께 둡니다.
 */
export function is_extractable_source_extension(extension: string): boolean;

/**
 * 연결의 실제 주소가 로컬 처리 대상인지 판정합니다.
 */
export function is_local_settings_provider(strategy: string, base_url: string): boolean;

/**
 * MCP tool 목록에 요청 tool name이 있는지 Rust에서 판정한다.
 */
export function is_mcp_tool_name_available(tool_name: string, tool_names_json: string): boolean;

/**
 * MCP tool 결과가 빈 응답으로 간주되는지 계산한다.
 */
export function is_mcp_tool_result_empty_json(result_json: string, display_text: string, model_text: string): boolean;

/**
 * Markdown 문서 확장자 제외를 막는지 확인한다.
 */
export function is_protected_rag_document_extension_json(extension: string): boolean;

/**
 * 최상위 YAML 속성이 있으면 false 외에는 제외한다.
 */
export function is_rag_frontmatter_excluded_json(frontmatter_json: string): boolean;

/**
 * RAG 제외 가능한 확장자인지 확인한다.
 */
export function is_recommendable_exclude_extension_json(extension: string): boolean;

/**
 * 명시 폴더의 개념 비교와 종합은 인용문 한 곳을 찾는 요청과 구분한다.
 */
export function is_scoped_vault_research_intent(question: string): boolean;

/**
 * 새 대화 저장 폴더가 볼트 안의 상대 경로인지 확인합니다.
 */
export function is_valid_settings_folder(input: string): boolean;

/**
 * Detects explicit requests that require whole-vault coverage instead of top-k retrieval.
 */
export function is_whole_vault_research_intent(question: string): boolean;

/**
 * 여러 배치 계획을 배치 내부 순위 `RRF`·`path` stable 순으로 병합합니다.
 *
 * 배치 순서와 무관하게 같은 결과를 내며, 원문 구절은 다시 할당하지 않고
 * 계획 JSON의 증거 행만 재정렬·중복 제거해 전체 corpus 메모리 축적을 피합니다.
 */
export function merge_indexed_evidence_plans_json(input: string): string;

/**
 * 저장된 MCP 설정을 로컬·원격 공통 내부 형식으로 마이그레이션한다.
 */
export function migrate_stored_mcp_servers_json(input: string): string;

/**
 * 확장자 문자열을 RAG 제외 설정 계약에 맞게 정규화한다.
 */
export function normalize_exclude_extension_json(extension: string): string;

/**
 * MCP tool 실행 결과에서 표시/모델 텍스트 추출 계약을 계산한다.
 */
export function normalize_mcp_tool_result_json(result_json: string): string;

/**
 * 공급자가 실제로 제공한 안전한 정수 토큰만 공통 형식으로 옮깁니다.
 */
export function normalize_provider_usage_json(format: string, payload_json: string): string;

/**
 * 구조화 reasoning과 태그 reasoning을 병합해 content/reasoning을 만들고 JSON으로 반환한다.
 */
export function normalize_reasoning_chunk_json(content: string, reasoning: string): string;

/**
 * 스트림 간 미완성 태그만 보관하며 공백과 Unicode를 그대로 전달한다.
 */
export function normalize_reasoning_stream_json(state: string, content: string, reasoning: string, done: boolean): string;

/**
 * 도구 입력 경로에서 `[[...]]` 표기와 별칭·heading·URL 인코딩을 벗겨낸 `JSON` 문자열을 반환한다.
 *
 * 모델과 사용자가 넘기는 경로는 Obsidian 링크 표기, `%20` 인코딩, 별칭이 섞여 들어온다.
 */
export function normalize_vault_link_target_json(raw: string): string;

/**
 * 호출 시점의 허용 범위로 페이지를 재계산하여 오래된 커서로 권한을 넓히지 않습니다.
 */
export function page_indexed_discovery_json(input: string): string;

/**
 * MCP tool 실행 인자 문자열을 TypeScript 호스트 경계 계약으로 정규화한다.
 */
export function parse_mcp_tool_arguments_json(arguments_text: string): string;

/**
 * 채팅 입력의 raw mention 후보를 추출하고 `JSON` 문자열로 반환한다.
 */
export function parse_mention_candidates_json(content: string): string;

/**
 * 설정의 편집 중 문자열을 검증하고 잘못된 값이면 `NaN`을 반환합니다.
 */
export function parse_settings_number(input: string, min: number, max: number, integer: boolean): number;

/**
 * Plans the next provider turn without relying on provider- or model-specific behavior.
 */
export function plan_agentic_tool_turn_json(input_json: string): string;

/**
 * assistant 응답을 일반 답변 또는 사용자 질문 plan으로 분류한다.
 */
export function plan_assistant_response_classification_json(content: string, reasoning: string): string;

/**
 * Chat context mention type별 index와 auto-RAG policy를 계산한다.
 */
export function plan_chat_context_mentions_json(mention_types_json: string): string;

/**
 * 현재 원문에서 질문에 맞는 완전한 Markdown 구간만 전달 근거로 선택합니다.
 */
export function plan_chat_evidence_json(input_json: string): string;

/**
 * 저장된 chat session markdown body에서 current-format message plan을 만든다.
 */
export function plan_chat_messages_json(body: string, now_timestamp: number, now_iso: string, decode_failure_label: string): string;

/**
 * 저장된 chat session markdown에서 list metadata plan을 만든다.
 */
export function plan_chat_meta_json(content: string, fallback_title: string, fallback_created_iso: string): string;

/**
 * 모든 연결에서 사용 가능한 채팅 모델을 정렬하고 저장된 기본 모델을 검증한다.
 *
 * 저장된 기본 모델이 사라졌거나 사용할 수 없으면 다른 프로바이더로 조용히
 * 전환하지 않는다. 호스트가 사용자의 명시적 선택을 받도록 빈 선택을 반환한다.
 * 잘못된 입력은 빈 문자열을 반환한다.
 */
export function plan_chat_model_state_json(providers_json: string, configured_default: string): string;

/**
 * 시스템 지침·최신 요청을 보존하며 오래된 완전한 턴만 예산에 따라 제외합니다.
 */
export function plan_chat_request_json(input_json: string): string;

/**
 * 저장할 chat session metadata plan을 만든다.
 */
export function plan_chat_save_metadata_json(messages_json: string, existing_created: string, option_title: string, now_iso: string): string;

/**
 * 검증된 첨부 구간이 완전히 포함하는 검색 후보만 제외한다.
 */
export function plan_chat_unique_result_indices_json(sources_json: string, citations_json: string): string;

/**
 * 호스트 I/O에 필요한 결정적 결과를 생성한다. 잘못된 입력은 빈 결과로 닫는다.
 */
export function plan_chatgpt_json(input_json: string): string;

/**
 * Extracts bounded JSON tool calls from the compatibility protocol.
 *
 * Text tool-call dialects that some models emit instead of the canonical block (for
 * example the DSML-style `<｜｜DSML｜｜ invoke …>` markup) are normalized first, and a
 * canonical block truncated before its closing tag is recovered when its body is still
 * one complete, valid call.
 */
export function plan_compatibility_tool_calls_json(content: string): string;

/**
 * Context budget append 결과를 Rust에서 계산한다.
 */
export function plan_context_budget_append_json(remaining_chars: number, text: string): string;

/**
 * RAG context source citation/block/source id plan을 만든다.
 */
export function plan_context_sources_json(results_json: string, verifications_json: string, first_index: number, prefix: string): string;

/**
 * 원문 수집의 다음 읽기 전용 호출을 결정합니다.
 */
export function plan_evidence_collection_json(input: string): string;

/**
 * 설정의 제외 경로 항목 하나에 대한 팝오버 메타데이터를 계산한다.
 */
export function plan_exclude_path_metadata_json(input_json: string): string;

/**
 * 확장 query keyword가 많이 나타나는 folder file sample index를 관련도 순으로 고른다.
 */
export function plan_folder_lexical_evidence_indices_json(query: string, samples_json: string, top_k: number, match_mode: string): string;

/**
 * folder mention에 포함할 markdown file index와 partial 여부를 `JSON` 문자열로 반환한다.
 */
export function plan_folder_mention_file_indices_json(folder_path: string, file_paths_json: string, max_files: number): string;

/**
 * 요청 본문을 공개 Gemini API 또는 Cloud Code Assist envelope으로 만든다.
 */
export function plan_gemini_json(input_json: string): string;

/**
 * 자연어 질문에서 직접 또는 한글 로마자 표기와 가까운 vault folder path를 고른다.
 */
export function plan_implicit_folder_query_paths_json(question: string, folder_paths_json: string): string;

/**
 * Tracks plugin-owned databases across vaults and retires generations unseen past a grace age.
 */
export function plan_inactive_indexed_db_cleanup_json(input_json: string): string;

/**
 * indexPending이 처리할 file index와 skip count plan을 만든다.
 */
export function plan_index_pending_files_json(file_paths_json: string, update_paths_json: string): string;

/**
 * Selects a bounded page of inactive databases owned by the current vault.
 */
export function plan_indexed_db_bounded_cleanup_json(database_names_json: string, active_names_json: string, owned_vault_prefixes_json: string, legacy_names_json: string, max_deletions: number): string;

/**
 * Plans one oldest-first bounded cache retention batch from a paged access snapshot.
 */
export function plan_indexed_db_bounded_retention_json(oldest_records_json: string, total_record_count: number, max_records: number, now: number, max_age_ms: number, max_deletions: number): string;

/**
 * Builds database names isolated by vault, storage contract, and embedding generation.
 *
 * `index_namespace`가 비어 있으면 기존 세대를 유지한다. 값이 있으면 청킹 계약이 바뀐 것이므로
 * 공통 원문·vector·BM25를 새 세대로 옮기고 임베딩 캐시는 재사용합니다.
 */
export function plan_indexed_db_storage_layout_json(plugin_id: string, vault_identity: string, legacy_vault_name: string, embedding_namespace: string, index_namespace: string): string;

/**
 * 질의 관련 원문 구절·진단 계획을 결정적으로 계산합니다.
 */
export function plan_indexed_evidence_json(input: string): string;

/**
 * 후속 조사 계획에서 검색 질의와 전체 열거 의도를 분리합니다.
 */
export function plan_indexed_followup_json(input: string): string;

/**
 * 비교 답변의 보존 대상 facet과 출처 상태를 계산합니다.
 */
export function plan_indexed_review_answer_plan_json(input: string): string;

/**
 * 이름·검색 순위로 자료를 제거하지 않고 색인과 허용 범위의 교집합을 반환합니다.
 */
export function plan_indexed_review_inventory_json(input: string): string;

/**
 * 긴 한 줄도 생략하지 않고 모델의 요청 예산 안에 들어가는 원문 조각으로 나눕니다.
 */
export function plan_indexed_review_segments_json(input: string, max_chars: number): string;

/**
 * 질문을 단일 검색 또는 비교 대상별 검색 facet으로 계획합니다.
 */
export function plan_indexed_search_queries_json(input: string): string;

/**
 * 다음 로컬 BG 배치와 추론 중 source 한 개의 추가 admission만 계산한다.
 * baseline 실행의 중단·물리 슬롯 해제·작업자 증설 권한은 반환하지 않는다.
 */
export function plan_local_rag_admission_json(input_json: string): string;

/**
 * MCP server 후보 순서를 Rust에서 계산한다.
 */
export function plan_mcp_server_candidates_json(preferred_server_names_json: string, enabled_server_names_json: string, connection_statuses_json: string): string;

/**
 * 토크나이저가 공개되지 않은 모델은 UTF-8 바이트를 보수적인 입력 토큰 상한으로 사용한다.
 */
export function plan_model_context_json(metadata: string): string;

/**
 * Plans whether one failed native-tool request may retry with the text compatibility protocol.
 */
export function plan_native_tool_compatibility_fallback_json(input_json: string): string;

/**
 * Obsidian이 제공한 메타데이터에서 모든 조건이 일치하는 파일 index를 선택한다.
 */
export function plan_native_vault_filtered_indices_json(files_json: string, filters_json: string): string;

/**
 * 이전 상위 후보와 최대 8개 본문을 결합한다. 본문은 다음 묶음으로 넘기지 않는다.
 */
export function plan_native_vault_lexical_batch_json(request_json: string, samples_json: string, previous_json: string): string;

/**
 * 파일 단위 lexical 일치 결과에서 가장 관련 있는 실제 행과 검증 상태를 반환한다.
 */
export function plan_native_vault_lexical_hit_json(query: string, content: string, match_mode: string): string;

/**
 * 구조 링크 그래프 한쪽의 경로를 정렬하고 중복 제거한 뒤 상한을 적용한다.
 */
export function plan_native_vault_link_paths_json(paths_json: string, limit: number): string;

/**
 * 정확한 파일 또는 폴더 prefix 범위의 허용 경로를 안정된 한 페이지로 선택한다.
 */
export function plan_native_vault_list_json(file_paths_json: string, path_prefix: string, cursor: number, limit: number): string;

/**
 * 1부터 시작하는 포함 범위 읽기를 문서 길이와 호출별 줄 예산에 맞게 제한한다.
 */
export function plan_native_vault_read_range_json(total_lines: number, start_line: number, end_line: number | null | undefined, max_lines: number): string;

/**
 * 여러 검색 변형의 후보를 문서별 reciprocal rank fusion 결과로 결합한다.
 */
export function plan_native_vault_search_rrf_json(candidates_json: string, query_count: number, limit: number): string;

/**
 * 잘림 후 남아 있는 검색 구간·메타데이터만 출처로 남기고 중복 ID는 검증된 값을 우선한다.
 */
export function plan_native_vault_source_citation_indices_json(hits: string, citations: string): string;

/**
 * 읽기 전용 볼트 통계 응답을 위해 Markdown 파일 크기를 집계한다.
 */
export function plan_native_vault_stats_json(file_sizes_json: string): string;

/**
 * 내장 읽기 전용 볼트 도구에 대한 모델 생성 요청 하나를 검증한다.
 */
export function plan_native_vault_tool_request_json(arguments_json: string): string;

/**
 * 현재 요청에 관련된 인덱스를 반환하며 네 번째 항목으로 조회 상한 초과를 알린다.
 */
export function plan_plugin_aware_indices_json(prompt: string, previous_json: string, plugins_json: string): string;

/**
 * Plans bounded cleanup for files whose names prove that this plugin owns them.
 */
export function plan_plugin_owned_file_maintenance_json(input_json: string): string;

/**
 * Vault prompt 생성용 summary를 `JSON` 계획 형태로 계산한다.
 */
export function plan_prompt_library_summary_json(entries_json: string): string;

/**
 * 모델 이름으로 한도를 추측하지 않는다. 없는 정보는 호스트에 생략해서 반환한다.
 */
export function plan_provider_model_details_json(provider: string, payload: string): string;

/**
 * 프로바이더 한 개의 표시 상태와 기능별 사용 가능 여부를 계산한다.
 *
 * 잘못된 입력은 빈 문자열을 반환해 호스트가 실패 닫힘으로 처리하도록 한다.
 */
export function plan_provider_profile_state_json(provider_json: string): string;

/**
 * 제공자 한도를 정규화·요약하거나 갱신 간격을 제한합니다.
 *
 * 잘못된 요청·지원하지 않는 형식은 JSON null이며 I/O를 수행하지 않습니다.
 */
export function plan_provider_quota_json(input_json: string): string;

/**
 * 연결 정보 변경 후 저장된 모델 검증 상태를 안전한 미확인 상태로 되돌린다.
 *
 * 입력 상태가 wire contract를 벗어나면 빈 문자열을 반환한다.
 */
export function plan_provider_verification_reset_json(models_json: string): string;

/**
 * 모델이 제안한 facet별 질의 확장을 검증·상한 적용해 정규화한다.
 *
 * `facet_ids_json`은 로컬 검색 계획의 facet ID 배열(최대 3개), `response_json`은
 * 모델 응답 JSON 문자열이다. 허용된 facet과 제한 안의 용어만 반환하며 실패 시 빈 문자열이다.
 */
export function plan_query_expansion_json(facet_ids_json: string, response_json: string): string;

/**
 * Selects the files eligible for quiet recovery and one bounded smallest/oldest-first batch.
 */
export function plan_rag_automatic_recovery_batch_json(files_json: string): string;

/**
 * Plans automatic recovery from a canonical snapshot of eligible vault files.
 *
 * Invalid payloads return an empty string so the host wrapper can fail closed without
 * reimplementing policy in TypeScript.
 */
export function plan_rag_automatic_recovery_json(files_json: string, completed_fingerprint: string, attempt: number, pending_document_count: number): string;

/**
 * RAG 후보 파일 판정 전에 host content read가 필요한 file index를 계산한다.
 */
export function plan_rag_file_content_probe_indices_json(files_json: string, exclude_paths_json: string, exclude_exts_json: string): string;

/**
 * RAG 후보 file index와 file type summary 입력 row를 함께 계산한다.
 */
export function plan_rag_file_indexability_json(files_json: string, exclude_paths_json: string, exclude_exts_json: string, text_probes_json: string): string;

/**
 * RAG file type summary의 집계/정렬 plan을 `JSON` 문자열로 만든다.
 */
export function plan_rag_file_type_summary_json(files_json: string, no_extension_label: string): string;

/**
 * RAG 인덱싱의 예상 남은 시간을 계산합니다.
 */
export function plan_rag_indexing_eta_json(input_json: string): string;

/**
 * 본문 판정 이전의 명시적 색인 계획입니다. 후보를 검증 완료로 해석하지 않습니다.
 */
export function plan_rag_indexing_manifest_json(files_json: string, exclude_paths_json: string, exclude_exts_json: string): string;

/**
 * Plans one performance-guard state transition from deterministic JSON input.
 */
export function plan_rag_performance_guard_json(input_json: string): string;

/**
 * 실제 단위 관측의 단계 ETA이며 미관측 후속 작업을 추정하지 않습니다.
 */
export function plan_rag_runtime_work_eta_json(payload: string): string;

/**
 * RAG index status summary와 update 대상 document plan을 만든다.
 */
export function plan_rag_status_json(input_json: string): string;

/**
 * Applies the storage health gate before reconciliation or generation deletion.
 */
export function plan_rag_storage_health_json(health_json: string): string;

/**
 * 참조 확장 대상으로 사용할 resolved file path index를 계산한다.
 */
export function plan_reference_file_indices_json(source_path: string, file_paths_json: string): string;

/**
 * Plans blocked tool calls after canonicalizing JSON argument object key order.
 */
export function plan_repeated_tool_call_indices_json(history_json: string, candidates_json: string, max_repeats: number, max_native_search_calls: number): string;

/**
 * Validates answer-wide coverage claims against a derived coverage receipt.
 *
 * The returned action is `repair` when the answer claims unverified whole-file reading or an
 * insufficiently scoped negative conclusion.
 */
export function plan_research_answer_contract_json(input_json: string): string;

/**
 * Plans a bounded, stable local candidate selection from questions and inventory evidence.
 *
 * Invalid JSON or mismatched path/sample arrays return an empty string.
 */
export function plan_research_candidate_selection_json(input_json: string): string;

/**
 * Selects citations explicitly referenced by the final answer, or a bounded evidence fallback.
 */
export function plan_research_citation_indices_json(content: string, citation_ids_json: string, citation_paths_json: string, fallback_limit: number): string;

/**
 * Advances the global provider-attempt or retry-wait ledger while reserving future logical calls.
 */
export function plan_research_provider_ledger_transition_json(input_json: string): string;

/**
 * Plans one hard logical provider-request ceiling without changing evidence-batch semantics.
 */
export function plan_research_provider_request_budget_json(input_json: string): string;

/**
 * Classifies a provider failure and returns a bounded retry plan for research requests.
 */
export function plan_research_request_failure_json(message: string, status: number, failed_attempt: number, retry_after_ms: number): string;

/**
 * Groups summary items into stable bounded reduce batches without dropping any item.
 */
export function plan_research_summary_batches_json(item_sizes_json: string, max_items: number, max_chars: number): string;

/**
 * 호스트가 제공한 메타데이터만으로 소유권·현행 데이터 보호·용량을 판정합니다.
 */
export function plan_retired_artifacts_json(raw: string): string;

/**
 * 완료된 대화의 제한된 요약 입력과 한 줄 제목을 반환합니다.
 */
export function plan_session_title_json(messages_json: string, generated_title: string): string;

/**
 * 원문 본문의 비중첩 블록 계획이며 실패에 본문을 넣지 않습니다.
 */
export function plan_source_body_json(text: string): string;

/**
 * 현재 내용 기반 청크 ID와 일치하는 저장 벡터의 이관 인덱스를 반환합니다.
 */
export function plan_source_chunk_import_indices_json(input_json: string): string;

/**
 * 파일 형식별 원문 경계와 내용 기반 청크 ID를 반환합니다.
 */
export function plan_source_chunks_json(path: string, extension: string, content: string, max_size: number, overlap: number): string;

/**
 * 제목·날짜·저자·유형의 원문 행과 날짜 충돌 상태를 반환한다.
 */
export function plan_source_metadata_json(content: string): string;

/**
 * 공통 원문·BM25·임베딩의 준비 상태를 파일별로 반환합니다.
 */
export function plan_source_processing_json(input_json: string): string;

/**
 * assistant 답변에서 출처 참조와 path alias plan을 `JSON` 문자열로 만든다.
 */
export function plan_source_references_json(content: string): string;

/**
 * 0부터 시작하는 비중첩 구간을 검증하고 1부터 시작하는 절대 행 청크를 반환합니다.
 */
export function plan_source_segment_chunks_json(path: string, extension: string, content: string, max_size: number, overlap: number, segments_json: string): string;

/**
 * source validation에 필요한 verified citation과 vault alias probe 입력을 `JSON` 문자열로 만든다.
 */
export function plan_source_validation_inputs_json(references_json: string, citation_ids_json: string, citation_paths_json: string, citation_statuses_json: string): string;

/**
 * 출처 참조 plan과 host boundary 검증 결과를 warning key plan으로 합친다.
 */
export function plan_source_validation_warnings_json(references_json: string, verified_citation_ids_json: string, verified_paths_json: string, existing_aliases_json: string): string;

/**
 * Plans a bounded set difference between persisted source paths and current vault paths.
 */
export function plan_stale_index_source_paths_json(indexed_paths_json: string, valid_paths_json: string, max_deletions: number): string;

/**
 * 호스트 메타데이터로 자동완성과 정확한 태그·하위 태그 파일 범위를 계산한다.
 */
export function plan_tag_mentions_json(file_tags_json: string, query: string, max_files: number): string;

/**
 * citation 배열에서 본문을 제외한 bounded source reference JSON 배열만 만든다.
 */
export function plan_tool_result_source_references_json(citations_json: string): string;

/**
 * 오래된 도구 결과는 출처·범위·오류와 질문에 맞는 원문 구간을 보존해 축약한다.
 */
export function plan_tool_result_summary_json(content: string, question: string, max_bytes: number): string;

/**
 * 요청 안의 누적 보고는 덮어쓰고 서로 다른 요청의 사용량만 합산합니다.
 */
export function plan_turn_usage_json(input_json: string): string;

/**
 * vault link target의 path candidate와 basename fallback을 `JSON` 문자열로 반환한다.
 */
export function plan_vault_link_candidates_json(source_path: string, raw_target: string): string;

/**
 * vault link basename fallback으로 선택할 markdown file index를 `JSON` 문자열로 반환한다.
 */
export function plan_vault_link_fallback_index_json(fallback_basename: string, basenames_json: string): string;

/**
 * 모델이 제안한 검색어는 제한된 데이터로만 사용하며 원문 질문을 대체하지 않는다.
 */
export function plan_vault_query_expansion_json(question: string, response: string): string;

/**
 * 실제 바이너리는 평문 64MiB 한도를 적용하기 전에 구조 추출기로 보냅니다.
 * PDF의 입력은 worker가 소유한 같은 buffer를 PDF worker에 이동해야 합니다.
 */
export function prepare_source_bytes_json(extension: string, bytes: Uint8Array | number[], preparation_json: string): string;

/**
 * PDF 추출·완전성 및 캐시 결과도 동일한 Rust 준비 계약으로 계산합니다.
 */
export function prepare_source_text_json(extension: string, source_json: string, preparation_json: string): string;

/**
 * Returns the Rust-owned delay for a recovery attempt, or zero when the session is exhausted.
 */
export function rag_automatic_recovery_delay_ms(attempt: number): number;

/**
 * 모든 답변 문단을 검토에서 채택한 실제 출처에 연결한 뒤 Markdown을 만듭니다.
 */
export function render_indexed_review_answer_json(source_ids: string, response: string): string;

/**
 * 검색 가능한 경로를 반환하되 발견·검토·원문 검증 완료로 승격하지 않습니다.
 */
export function scope_indexed_discovery_json(input: string): string;

/**
 * 질문 토큰과 겹치는 비율만 계산하고 임계 판정은 호스트에 맡깁니다.
 */
export function score_indexed_review_segments_json(input: string): string;

/**
 * Context7 검색에서 이름이 일치하는 단일 문서 ID만 선택한다.
 * 동명이거나 모호한 후보는 임의로 첫 결과를 선택하지 않는다.
 */
export function select_plugin_context7_library_id(plugin_json: string, result_json: string): string;

/**
 * MCP 경로 힌트가 필요한지 판정한다.
 */
export function should_append_mcp_path_hint_rust(command: string, error_message: string): boolean;

/**
 * Context7를 암묵적으로 제공할 만큼 programming intent가 분명한지 판정한다.
 */
export function should_offer_context7_for_prompt(prompt: string): boolean;

/**
 * 비동기 처리 결과가 현재 원문 revision에 속하는지 판정합니다.
 */
export function source_revision_matches(expected_path: string, current_path: string, expected_hash: string, current_hash: string, revision_numbers: Float64Array | number[]): boolean;

/**
 * `<think>`류 태그를 reasoning/content로 분할한다.
 */
export function split_reasoning_tags_json(content: string): string;

/**
 * Removes compatibility tool-call markup from visible answer text.
 *
 * Complete `<tool_call>` blocks are always removed, an unterminated block is removed
 * only when it still parses as a valid call, and control markup of the DSML dialect is
 * removed even when it does not form an executable call.
 */
export function strip_compatibility_tool_calls(content: string): string;

/**
 * 텍스트를 토큰화하고 `JavaScript` 호스트 브리지를 위한 `JSON` 문자열로 반환한다.
 */
export function tokenize_json(text: string): string;

/**
 * 현재 검색 토큰 규칙 버전을 반환합니다.
 */
export function tokenizer_version(): number;

/**
 * 생성물 소유권을 검증하고 저장·이동·삭제 기록을 갱신합니다.
 */
export function update_generated_artifact_registry_json(raw: string, change_raw: string, roots_raw: string, remove: boolean): string;

/**
 * RAG 제외 확장자 입력을 정규화하고 유효성 이슈를 JSON으로 반환한다.
 */
export function validate_exclude_extension_input_json(input: string, existing_exts_json: string): string;

/**
 * RAG 제외 경로 입력을 정규화하고 유효성 이슈를 JSON으로 반환한다.
 * `path-missing` 경고는 host(상태 검사 필요)에서 처리한다.
 */
export function validate_exclude_path_input_json(input: string, existing_paths_json: string): string;

/**
 * 답변 문단이 계획한 facet과 실제 출처를 모두 지키는지 검증합니다.
 */
export function validate_indexed_review_answer_json(input: string): string;

/**
 * 모든 원문 조각에 명시적 채택/제외가 있어야 완료하며 채택 구절은 원문과 대조합니다.
 */
export function validate_indexed_review_json(segments_json: string, response: string): string;

/**
 * 화면 단계의 채택/제외 판정을 검증하고 extract가 사용할 판정 순서를 보존합니다.
 */
export function validate_indexed_review_screen_json(segments_json: string, response: string): string;

/**
 * MCP stdio server 설정 JSON을 스키마 기반으로 검증한다.
 */
export function validate_mcp_json(mcp_json_text: string): string;

/**
 * 채택 구절의 원문 존재·위치·리비전·스코프·검토 상태를 결정적으로 검증합니다.
 */
export function verify_indexed_evidence_json(input: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_lexicalvaultindex_free: (a: number, b: number) => void;
    readonly __wbg_literalinventorytotals_free: (a: number, b: number) => void;
    readonly __wbg_literalsourcescanner_free: (a: number, b: number) => void;
    readonly __wbg_xlsxsourcetext_free: (a: number, b: number) => void;
    readonly chunk_markdown_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly chunk_plain_text_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly classify_mcp_tool_error_json: (a: number, b: number) => [number, number];
    readonly core_version: () => [number, number];
    readonly count_files_by_extensions_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly count_keyword_matches: (a: number, b: number, c: number, d: number) => number;
    readonly create_content_hash: (a: number, b: number) => [number, number];
    readonly create_context_preview: (a: number, b: number) => [number, number];
    readonly create_indexed_db_record_key: (a: number, b: number, c: number, d: number) => [number, number];
    readonly decode_source_bytes_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly derive_native_tool_coverage_receipt_json: (a: number, b: number) => [number, number];
    readonly derive_research_coverage_receipt_json: (a: number, b: number) => [number, number];
    readonly extract_source_text_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly extract_structured_reasoning: (a: number, b: number) => [number, number];
    readonly extract_vault_links_json: (a: number, b: number) => [number, number];
    readonly find_reusable_prompt: (a: number, b: number, c: number, d: number) => number;
    readonly format_mcp_connection_error: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly format_mcp_json: (a: number, b: number) => [number, number];
    readonly get_mcp_connection_state_rust: (a: number, b: number, c: number, d: number) => [number, number];
    readonly has_vault_inventory_intent: (a: number, b: number) => number;
    readonly is_excluded_ext_json: (a: number, b: number, c: number, d: number) => number;
    readonly is_excluded_path: (a: number, b: number, c: number, d: number) => number;
    readonly is_extractable_source_extension: (a: number, b: number) => number;
    readonly is_local_settings_provider: (a: number, b: number, c: number, d: number) => number;
    readonly is_mcp_tool_name_available: (a: number, b: number, c: number, d: number) => number;
    readonly is_mcp_tool_result_empty_json: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly is_protected_rag_document_extension_json: (a: number, b: number) => number;
    readonly is_rag_frontmatter_excluded_json: (a: number, b: number) => number;
    readonly is_recommendable_exclude_extension_json: (a: number, b: number) => number;
    readonly is_scoped_vault_research_intent: (a: number, b: number) => number;
    readonly is_valid_settings_folder: (a: number, b: number) => number;
    readonly is_whole_vault_research_intent: (a: number, b: number) => number;
    readonly lexicalvaultindex_add_file_text_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly lexicalvaultindex_add_prepared_file_bytes: (a: number, b: number, c: number) => number;
    readonly lexicalvaultindex_export_snapshot_bytes: (a: number) => [number, number];
    readonly lexicalvaultindex_import_snapshot_bytes: (a: number, b: number, c: number) => number;
    readonly lexicalvaultindex_new: (a: number) => number;
    readonly lexicalvaultindex_prepare_file_bytes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly lexicalvaultindex_remove_source: (a: number, b: number, c: number) => number;
    readonly lexicalvaultindex_search_json: (a: number, b: number, c: number) => [number, number];
    readonly lexicalvaultindex_tokenizer_version: (a: number) => number;
    readonly lexicalvaultindex_total_documents: (a: number) => number;
    readonly lexicalvaultindex_total_passages: (a: number) => number;
    readonly literalinventorytotals_append_source_json: (a: number, b: number, c: number) => number;
    readonly literalinventorytotals_finish_json: (a: number) => [number, number];
    readonly literalinventorytotals_new: (a: number, b: number) => number;
    readonly literalsourcescanner_append_block_json: (a: number, b: number, c: number) => number;
    readonly literalsourcescanner_new: (a: number, b: number) => number;
    readonly literalsourcescanner_next_page_json: (a: number, b: number, c: number) => [number, number];
    readonly literalsourcescanner_seal_input: (a: number) => number;
    readonly literalsourcescanner_summary_json: (a: number) => [number, number];
    readonly merge_indexed_evidence_plans_json: (a: number, b: number) => [number, number];
    readonly migrate_stored_mcp_servers_json: (a: number, b: number) => [number, number];
    readonly normalize_exclude_extension_json: (a: number, b: number) => [number, number];
    readonly normalize_mcp_tool_result_json: (a: number, b: number) => [number, number];
    readonly normalize_provider_usage_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly normalize_reasoning_chunk_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly normalize_reasoning_stream_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly normalize_vault_link_target_json: (a: number, b: number) => [number, number];
    readonly page_indexed_discovery_json: (a: number, b: number) => [number, number];
    readonly parse_mcp_tool_arguments_json: (a: number, b: number) => [number, number];
    readonly parse_mention_candidates_json: (a: number, b: number) => [number, number];
    readonly parse_settings_number: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly plan_agentic_tool_turn_json: (a: number, b: number) => [number, number];
    readonly plan_assistant_response_classification_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_chat_context_mentions_json: (a: number, b: number) => [number, number];
    readonly plan_chat_evidence_json: (a: number, b: number) => [number, number];
    readonly plan_chat_messages_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly plan_chat_meta_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_chat_model_state_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_chat_request_json: (a: number, b: number) => [number, number];
    readonly plan_chat_save_metadata_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly plan_chat_unique_result_indices_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_chatgpt_json: (a: number, b: number) => [number, number];
    readonly plan_compatibility_tool_calls_json: (a: number, b: number) => [number, number];
    readonly plan_context_budget_append_json: (a: number, b: number, c: number) => [number, number];
    readonly plan_context_sources_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly plan_evidence_collection_json: (a: number, b: number) => [number, number];
    readonly plan_exclude_path_metadata_json: (a: number, b: number) => [number, number];
    readonly plan_folder_lexical_evidence_indices_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly plan_folder_mention_file_indices_json: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly plan_gemini_json: (a: number, b: number) => [number, number];
    readonly plan_implicit_folder_query_paths_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_inactive_indexed_db_cleanup_json: (a: number, b: number) => [number, number];
    readonly plan_index_pending_files_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_indexed_db_bounded_cleanup_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly plan_indexed_db_bounded_retention_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly plan_indexed_db_storage_layout_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly plan_indexed_evidence_json: (a: number, b: number) => [number, number];
    readonly plan_indexed_followup_json: (a: number, b: number) => [number, number];
    readonly plan_indexed_review_answer_plan_json: (a: number, b: number) => [number, number];
    readonly plan_indexed_review_inventory_json: (a: number, b: number) => [number, number];
    readonly plan_indexed_review_segments_json: (a: number, b: number, c: number) => [number, number];
    readonly plan_indexed_search_queries_json: (a: number, b: number) => [number, number];
    readonly plan_local_rag_admission_json: (a: number, b: number) => [number, number];
    readonly plan_mcp_server_candidates_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_model_context_json: (a: number, b: number) => [number, number];
    readonly plan_native_tool_compatibility_fallback_json: (a: number, b: number) => [number, number];
    readonly plan_native_vault_filtered_indices_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_native_vault_lexical_batch_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_native_vault_lexical_hit_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_native_vault_link_paths_json: (a: number, b: number, c: number) => [number, number];
    readonly plan_native_vault_list_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_native_vault_read_range_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_native_vault_search_rrf_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_native_vault_source_citation_indices_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_native_vault_stats_json: (a: number, b: number) => [number, number];
    readonly plan_native_vault_tool_request_json: (a: number, b: number) => [number, number];
    readonly plan_plugin_aware_indices_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_plugin_owned_file_maintenance_json: (a: number, b: number) => [number, number];
    readonly plan_prompt_library_summary_json: (a: number, b: number) => [number, number];
    readonly plan_provider_model_details_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_provider_profile_state_json: (a: number, b: number) => [number, number];
    readonly plan_provider_quota_json: (a: number, b: number) => [number, number];
    readonly plan_provider_verification_reset_json: (a: number, b: number) => [number, number];
    readonly plan_query_expansion_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_rag_automatic_recovery_batch_json: (a: number, b: number) => [number, number];
    readonly plan_rag_automatic_recovery_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_rag_file_content_probe_indices_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_rag_file_indexability_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly plan_rag_file_type_summary_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_rag_indexing_eta_json: (a: number, b: number) => [number, number];
    readonly plan_rag_indexing_manifest_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_rag_performance_guard_json: (a: number, b: number) => [number, number];
    readonly plan_rag_runtime_work_eta_json: (a: number, b: number) => [number, number];
    readonly plan_rag_status_json: (a: number, b: number) => [number, number];
    readonly plan_rag_storage_health_json: (a: number, b: number) => [number, number];
    readonly plan_reference_file_indices_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_repeated_tool_call_indices_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly plan_research_answer_contract_json: (a: number, b: number) => [number, number];
    readonly plan_research_candidate_selection_json: (a: number, b: number) => [number, number];
    readonly plan_research_citation_indices_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly plan_research_provider_ledger_transition_json: (a: number, b: number) => [number, number];
    readonly plan_research_provider_request_budget_json: (a: number, b: number) => [number, number];
    readonly plan_research_request_failure_json: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly plan_research_summary_batches_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_retired_artifacts_json: (a: number, b: number) => [number, number];
    readonly plan_session_title_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_source_body_json: (a: number, b: number) => [number, number];
    readonly plan_source_chunk_import_indices_json: (a: number, b: number) => [number, number];
    readonly plan_source_chunks_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly plan_source_metadata_json: (a: number, b: number) => [number, number];
    readonly plan_source_processing_json: (a: number, b: number) => [number, number];
    readonly plan_source_references_json: (a: number, b: number) => [number, number];
    readonly plan_source_segment_chunks_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly plan_source_validation_inputs_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly plan_source_validation_warnings_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly plan_stale_index_source_paths_json: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly plan_tag_mentions_json: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly plan_tool_result_source_references_json: (a: number, b: number) => [number, number];
    readonly plan_tool_result_summary_json: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly plan_turn_usage_json: (a: number, b: number) => [number, number];
    readonly plan_vault_link_candidates_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_vault_link_fallback_index_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly plan_vault_query_expansion_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly prepare_source_bytes_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly prepare_source_text_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly rag_automatic_recovery_delay_ms: (a: number) => number;
    readonly render_indexed_review_answer_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly scope_indexed_discovery_json: (a: number, b: number) => [number, number];
    readonly score_indexed_review_segments_json: (a: number, b: number) => [number, number];
    readonly select_plugin_context7_library_id: (a: number, b: number, c: number, d: number) => [number, number];
    readonly should_append_mcp_path_hint_rust: (a: number, b: number, c: number, d: number) => number;
    readonly should_offer_context7_for_prompt: (a: number, b: number) => number;
    readonly source_revision_matches: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly split_reasoning_tags_json: (a: number, b: number) => [number, number];
    readonly strip_compatibility_tool_calls: (a: number, b: number) => [number, number];
    readonly tokenize_json: (a: number, b: number) => [number, number];
    readonly tokenizer_version: () => number;
    readonly update_generated_artifact_registry_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly validate_exclude_extension_input_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_exclude_path_input_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_indexed_review_answer_json: (a: number, b: number) => [number, number];
    readonly validate_indexed_review_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_indexed_review_screen_json: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_mcp_json: (a: number, b: number) => [number, number];
    readonly verify_indexed_evidence_json: (a: number, b: number) => [number, number];
    readonly xlsxsourcetext_metadata_parts_json: (a: number) => [number, number];
    readonly xlsxsourcetext_new: (a: number, b: number) => number;
    readonly xlsxsourcetext_reason: (a: number) => [number, number];
    readonly xlsxsourcetext_segments_json: (a: number) => [number, number];
    readonly xlsxsourcetext_take_text_bytes: (a: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
