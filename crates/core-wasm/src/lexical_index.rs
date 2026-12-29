//! passage 단위 lexical 색인과 단일 순회 검색입니다.

use crate::{normalize_search_text, tokenize};
use serde_json::{Map as JsonMap, Number as JsonNumber, Value as JsonValue, json};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, btree_map::Entry};
use std::io::Write;
use wasm_bindgen::prelude::wasm_bindgen;

/// 준비된 파일 binary의 magic이며 마지막 byte는 schema version입니다.
const MAGIC: &[u8] = b"LEXP\x01";
/// 스냅샷 비압축 payload의 magic이며 마지막 byte는 schema version입니다.
const SNAPSHOT_PAYLOAD_MAGIC: &[u8] = b"LEXS\x01";
/// 스냅샷 압축 컨테이너의 magic이며 마지막 byte는 schema version입니다.
const SNAPSHOT_CONTAINER_MAGIC: &[u8] = b"LEXZ\x01";
/// 스냅샷 비압축 payload의 최대 byte 길이입니다(512 MiB).
const MAX_SNAPSHOT_BYTES: usize = 512 * 1024 * 1024;
/// 스냅샷 압축 해제에 쓰는 출력 buffer byte 길이입니다.
const SNAPSHOT_INFLATE_CHUNK: usize = 8 * 1024;
/// `FNV-1a` 32비트 오프셋 기준값입니다.
const FNV_OFFSET_BASIS: u32 = 0x811c_9dc5;
/// `FNV-1a` 32비트 소수입니다.
const FNV_PRIME: u32 = 0x0100_0193;
/// 한 파일 본문의 최대 UTF-8 byte 길이입니다(32 MiB).
const MAX_TEXT_BYTES: usize = 32 * 1024 * 1024;
/// 준비된 파일 binary의 최대 byte 길이입니다(128 MiB).
const MAX_PREPARED_BYTES: usize = 128 * 1024 * 1024;
/// `max_passage_chars`가 0일 때 쓰는 기본 passage 문자 수입니다.
const DEFAULT_MAX_PASSAGE_CHARS: usize = 2000;
/// `max_passage_chars` 하한입니다.
const MIN_MAX_PASSAGE_CHARS: usize = 256;
/// `max_passage_chars` 상한입니다.
const MAX_MAX_PASSAGE_CHARS: usize = 16384;
/// 빈 줄에서 passage를 끊기 위한 최소 누적 문자 수입니다.
const MIN_BLANK_SPLIT_CHARS: usize = 400;
/// `ATX` heading이 허용하는 최대 선행 공백 수입니다.
const ATX_MAX_INDENT: usize = 3;
/// `ATX` heading의 최대 `#` 개수입니다.
const ATX_MAX_LEVEL: usize = 6;
/// code fence로 인정하는 최소 marker 길이입니다.
const FENCE_MIN_LENGTH: usize = 3;
/// 요청 facet 수 상한입니다.
const MAX_FACETS: usize = 16;
/// facet 하나의 term 배열 길이 상한입니다.
const MAX_FACET_TERMS: usize = 64;
/// facet 하나의 phrase 배열 길이 상한입니다.
const MAX_FACET_PHRASES: usize = 16;
/// `allowedPaths` 배열 길이 상한입니다.
const MAX_ALLOWED_PATHS: usize = 100_000;
/// `limit` 기본값입니다.
const DEFAULT_LIMIT: u32 = 50;
/// `limit` 상한입니다.
const MAX_LIMIT: u32 = 500;
/// term별 응답에 전달하는 대표 일치 경로 상한입니다. 전체 문서 수는 별도 보존합니다.
const MAX_TERM_INVENTORY_SOURCES: usize = 8;
/// facet weight 기본값입니다.
const DEFAULT_FACET_WEIGHT: f64 = 1.0;
/// 기본 term weight입니다.
const DEFAULT_TERM_WEIGHT: f64 = 1.0;
/// 확장 term의 기본 weight입니다.
const EXPANDED_TERM_WEIGHT: f64 = 0.6;
/// `BM25` `k1` 상수입니다.
const BM25_K1: f64 = 1.2;
/// `BM25` `b` 상수입니다.
const BM25_B: f64 = 0.75;
/// facet coverage bonus 계수입니다.
const FACET_COVERAGE_BONUS: f64 = 0.15;
/// phrase 일치 가산 계수입니다.
const PHRASE_MATCH_BONUS: f64 = 0.5;
/// metadata 필드 일치 가산 계수입니다.
const FIELD_BONUS: f64 = 0.25;
/// passage preview의 최대 `Unicode` 문자 수입니다.
const PREVIEW_CHARS: usize = 240;
/// 검색 응답 `JSON`의 schema version입니다.
const RESPONSE_VERSION: u32 = 1;
/// 준비된 passage 하나가 wire에서 최소로 차지하는 byte 수입니다.
const MIN_PASSAGE_BYTES: usize = 4 * 3 + 4 + 4;
/// 준비된 term 하나가 wire에서 최소로 차지하는 byte 수입니다(최소 posting 포함).
const MIN_TERM_BYTES: usize = 16;
/// 큰 count 선언만으로 과도한 사전 할당을 하지 않기 위한 초기 용량 상한입니다.
const MAX_PREALLOC: usize = 1024;
/// `u64` 상위 32비트를 `f64`로 확장할 때 곱하는 2의 32승입니다.
const TWO_POW_32: f64 = 4_294_967_296.0;

/// 살아 있는 vault 파일 하나의 메타데이터와 passage 구간입니다.
struct LexicalFile {
    /// vault 원문 경로입니다.
    path: String,
    /// 파일 제목입니다.
    title: String,
    /// heading 텍스트입니다.
    headings: String,
    /// 태그 텍스트입니다.
    tags: String,
    /// 별칭 텍스트입니다.
    aliases: String,
    /// `passages` 안의 첫 passage 위치입니다.
    passage_start: u32,
    /// 이 파일이 소유한 passage 수입니다.
    passage_count: u32,
    /// 이 파일 passage들의 token 수 합입니다.
    token_total: u64,
    /// 삭제로 제외되었는지 여부입니다.
    removed: bool,
}

/// 정규화 본문과 절대 행 범위를 가진 passage 하나입니다.
struct LexicalPassage {
    /// 소유 파일의 `files` index입니다.
    file_index: u32,
    /// 1 기반 시작 행 번호입니다.
    start_line: u32,
    /// 1 기반 종료 행 번호입니다.
    end_line: u32,
    /// 이 passage에 마지막으로 적용된 heading 텍스트입니다.
    heading: String,
    /// `NFKC` 정규화·소문자 본문입니다.
    text: String,
    /// 이 passage의 token 수입니다.
    token_count: u32,
}

/// term 하나가 특정 passage에서 나타난 횟수입니다.
struct LexicalPosting {
    /// global passage index입니다.
    passage_id: u32,
    /// passage 안 term 발생 횟수입니다.
    tf: u32,
}

/// passage 단위 lexical 색인입니다.
#[wasm_bindgen]
pub struct LexicalVaultIndex {
    /// 색인이 따르는 tokenizer 계약 version입니다.
    tokenizer_version: u32,
    /// 파일별 메타데이터와 passage 구간입니다.
    files: Vec<LexicalFile>,
    /// 정규화 본문 passage 목록입니다.
    passages: Vec<LexicalPassage>,
    /// term별 passage posting 목록이며 `passage_id` 오름차순입니다.
    postings: BTreeMap<String, Vec<LexicalPosting>>,
    /// term별 이 term을 포함한 live 파일 수입니다.
    term_file_counts: BTreeMap<String, u32>,
    /// live 경로에서 `files` index로 가는 map입니다.
    path_to_file: BTreeMap<String, usize>,
    /// live 파일 수입니다.
    live_documents: u32,
    /// live passage 수입니다.
    live_passages: u64,
    /// live passage들의 token 수 합입니다.
    total_passage_tokens: u64,
}

#[wasm_bindgen]
impl LexicalVaultIndex {
    /// 빈 lexical 색인을 만든다.
    #[must_use]
    #[wasm_bindgen(constructor)]
    pub fn new(tokenizer_version: u32) -> Self {
        Self {
            tokenizer_version,
            files: Vec::new(),
            passages: Vec::new(),
            postings: BTreeMap::default(),
            term_file_counts: BTreeMap::default(),
            path_to_file: BTreeMap::default(),
            live_documents: 0,
            live_passages: 0,
            total_passage_tokens: 0,
        }
    }

    /// 텍스트 한 파일을 passage로 나눠 추가·교체하고 준비된 binary를 반환한다.
    ///
    /// 실패하면 빈 vector를 반환하고 색인을 바꾸지 않는다.
    #[must_use]
    pub fn add_file_text_json(
        &mut self,
        path: &str,
        text: &str,
        metadata_json: &str,
        max_passage_chars: u32,
    ) -> Vec<u8> {
        let Some(prepared) = prepare_file(path, text, metadata_json, max_passage_chars) else {
            return Vec::new();
        };
        let Some(slot) = validate_capacity(self, &prepared) else {
            return Vec::new();
        };
        let Some(bytes) = encode_prepared(self.tokenizer_version, &prepared) else {
            return Vec::new();
        };
        self.commit_prepared(prepared, slot);
        bytes
    }

    /// 색인 상태를 바꾸지 않고 파일 본문을 prepared binary로 준비한다.
    #[must_use]
    pub fn prepare_file_bytes(
        &self,
        path: &str,
        text: &str,
        metadata_json: &str,
        max_passage_chars: u32,
    ) -> Vec<u8> {
        let Some(prepared) = prepare_file(path, text, metadata_json, max_passage_chars) else {
            return Vec::new();
        };
        encode_prepared(self.tokenizer_version, &prepared).unwrap_or_default()
    }

    /// 준비된 파일 binary를 검증해 추가·교체한다.
    ///
    /// 검증 실패 시 `false`를 반환하고 색인을 바꾸지 않는다.
    pub fn add_prepared_file_bytes(&mut self, bytes: &[u8]) -> bool {
        let Some(prepared) = decode_prepared(bytes, self.tokenizer_version) else {
            return false;
        };
        let Some(slot) = validate_capacity(self, &prepared) else {
            return false;
        };
        self.commit_prepared(prepared, slot);
        true
    }

    /// 지정한 경로의 live 파일을 제거한다. live가 아니면 `false`입니다.
    pub fn remove_source(&mut self, path: &str) -> bool {
        remove_live_file(self, path)
    }

    /// 검색 요청 `JSON`을 실행하고 응답 `JSON`을 반환한다. 요청이 잘못되면 빈 문자열입니다.
    #[must_use]
    pub fn search_json(&self, request_json: &str) -> String {
        let Some(request) = self.parse_request(request_json) else {
            return String::new();
        };
        self.run_search(&request).unwrap_or_default()
    }

    /// 현재 live 색인 상태를 압축 스냅샷 binary로 내보낸다.
    ///
    /// 실패하면 빈 vector를 반환한다.
    #[must_use]
    pub fn export_snapshot_bytes(&self) -> Vec<u8> {
        encode_snapshot(self).unwrap_or_default()
    }

    /// 압축 스냅샷 binary를 검증해 색인 상태를 통째로 교체한다.
    ///
    /// 실패하면 `false`를 반환하고 색인을 바꾸지 않는다.
    pub fn import_snapshot_bytes(&mut self, bytes: &[u8]) -> bool {
        let Some(imported) = decode_snapshot(bytes, self.tokenizer_version) else {
            return false;
        };
        *self = imported;
        true
    }

    /// live 문서 수를 반환한다.
    #[must_use]
    #[expect(
        clippy::missing_const_for_fn,
        reason = "wasm_bindgen은 const fn 내보내기를 지원하지 않습니다"
    )]
    pub fn total_documents(&self) -> u32 {
        self.live_documents
    }

    /// live passage 수를 반환한다.
    #[must_use]
    pub fn total_passages(&self) -> u32 {
        u32::try_from(self.live_passages).unwrap_or(u32::MAX)
    }

    /// tokenizer 계약 version을 반환한다.
    #[must_use]
    #[expect(
        clippy::missing_const_for_fn,
        reason = "wasm_bindgen은 const fn 내보내기를 지원하지 않습니다"
    )]
    pub fn tokenizer_version(&self) -> u32 {
        self.tokenizer_version
    }
}

/// 상한 안에서 byte를 append한다.
fn put(out: &mut Vec<u8>, bytes: &[u8]) -> Option<()> {
    if bytes.len() > MAX_PREPARED_BYTES.saturating_sub(out.len()) {
        return None;
    }
    out.extend_from_slice(bytes);
    Some(())
}

/// little-endian `u32`를 append한다.
fn put_number(out: &mut Vec<u8>, value: u32) -> Option<()> {
    put(out, &value.to_le_bytes())
}

/// 길이 prefix가 붙은 `UTF-8` 문자열을 append한다.
fn put_string(out: &mut Vec<u8>, text: &str) -> Option<()> {
    put_number(out, u32::try_from(text.len()).ok()?)?;
    put(out, text.as_bytes())
}

/// `FNV-1a` 32비트 hash를 계산한다.
fn fnv1a32(bytes: &[u8]) -> u32 {
    let mut hash = FNV_OFFSET_BASIS;
    for byte in bytes {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

/// 요청한 passage 문자 수를 허용 범위로 맞춘다.
fn clamp_passage_chars(value: u32) -> usize {
    if value == 0 {
        return DEFAULT_MAX_PASSAGE_CHARS;
    }
    usize::try_from(value)
        .unwrap_or(MAX_MAX_PASSAGE_CHARS)
        .clamp(MIN_MAX_PASSAGE_CHARS, MAX_MAX_PASSAGE_CHARS)
}

/// 열린 code fence의 marker와 길이입니다.
#[derive(Clone, Copy)]
struct Fence {
    /// fence를 연 반복 문자입니다.
    marker: char,
    /// fence를 연 반복 길이입니다.
    length: usize,
}

/// `ATX` heading이면 정리한 heading 텍스트를 반환한다.
fn atx_heading(line: &str) -> Option<String> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let rest = line.trim_start_matches(' ');
    let indent = line.len().saturating_sub(rest.len());
    if indent > ATX_MAX_INDENT {
        return None;
    }
    let hashes = rest
        .chars()
        .take_while(|character| *character == '#')
        .count();
    if hashes == 0 || hashes > ATX_MAX_LEVEL {
        return None;
    }
    let (_, after) = rest.split_at_checked(hashes)?;
    if !after.is_empty() && !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let content = after.trim();
    Some(content.trim_end_matches('#').trim_end().to_owned())
}

/// code fence를 여는 줄이면 marker와 길이를 반환한다.
fn opening_fence(line: &str) -> Option<Fence> {
    let rest = line.trim_start_matches(' ');
    let marker = rest.chars().next()?;
    if marker != '`' && marker != '~' {
        return None;
    }
    let length = rest
        .chars()
        .take_while(|character| *character == marker)
        .count();
    if length < FENCE_MIN_LENGTH {
        return None;
    }
    Some(Fence { marker, length })
}

/// 열린 fence를 닫는 줄인지 반환한다.
fn closes_fence(line: &str, open: Fence) -> bool {
    let rest = line.trim_start_matches(' ');
    if !rest.starts_with(open.marker) {
        return false;
    }
    let run = rest
        .chars()
        .take_while(|character| *character == open.marker)
        .count();
    if run < open.length {
        return false;
    }
    rest.get(run..).is_some_and(|tail| tail.trim().is_empty())
}

/// 조립 중인 passage 하나입니다.
struct PassageDraft {
    /// 1 기반 시작 행 번호입니다.
    start_line: u32,
    /// 마지막으로 추가한 1 기반 행 번호입니다.
    end_line: u32,
    /// 이 passage에 적용되는 마지막 heading 텍스트입니다.
    heading: String,
    /// 아직 정규화하지 않은 원문 행을 줄바꿈으로 이은 문자열입니다.
    raw: String,
    /// `raw`의 `Unicode` 문자 수입니다.
    chars: usize,
    /// 추가한 행 수입니다.
    line_count: u32,
}

impl PassageDraft {
    /// 지정한 행에서 새 passage를 시작한다.
    #[expect(
        clippy::missing_const_for_fn,
        reason = "소유 String 인자를 받는 생성자는 const fn으로 승격하지 않는다"
    )]
    fn new(start_line: u32, heading: String) -> Self {
        Self {
            start_line,
            end_line: start_line,
            heading,
            raw: String::new(),
            chars: 0,
            line_count: 0,
        }
    }

    /// 다음 행을 원문에 추가한다.
    fn push(&mut self, line: &str, line_number: u32) {
        if self.line_count > 0 {
            self.raw.push('\n');
            self.chars = self.chars.saturating_add(1);
        }
        self.raw.push_str(line);
        self.chars = self.chars.saturating_add(line.chars().count());
        self.line_count = self.line_count.saturating_add(1);
        self.end_line = line_number;
    }
}

/// 파일에 넣기 전 정규화·토큰화를 마친 passage 하나입니다.
struct PendingPassage {
    /// 1 기반 시작 행 번호입니다.
    start_line: u32,
    /// 1 기반 종료 행 번호입니다.
    end_line: u32,
    /// 이 passage에 적용된 heading 텍스트입니다.
    heading: String,
    /// `NFKC` 정규화·소문자 본문입니다.
    text: String,
    /// 이 passage의 token 수입니다.
    token_count: u32,
}

/// 파일 안 passage를 가리키는 posting입니다.
struct LocalPosting {
    /// 파일 안 passage index입니다.
    local: u32,
    /// passage 안 term 발생 횟수입니다.
    tf: u32,
}

/// 색인에 넣기 전 파일 하나의 완성된 표현입니다.
struct PreparedFile {
    /// vault 원문 경로입니다.
    path: String,
    /// 파일 제목입니다.
    title: String,
    /// heading 텍스트입니다.
    headings: String,
    /// 태그 텍스트입니다.
    tags: String,
    /// 별칭 텍스트입니다.
    aliases: String,
    /// passage 목록입니다.
    passages: Vec<PendingPassage>,
    /// term별 파일 안 posting 목록이며 `local` 오름차순입니다.
    terms: BTreeMap<String, Vec<LocalPosting>>,
    /// 파일 전체 token 수 합입니다.
    token_total: u64,
}

/// 현재 passage를 정규화·토큰화해 목록에 넣는다.
fn finish_passage(
    current: &mut Option<PassageDraft>,
    passages: &mut Vec<PendingPassage>,
    terms: &mut BTreeMap<String, Vec<LocalPosting>>,
    token_total: &mut u64,
) -> Option<()> {
    let Some(draft) = current.take() else {
        return Some(());
    };
    let text = normalize_search_text(&draft.raw).to_lowercase();
    let mut tokens = tokenize(&text);
    let token_count = u32::try_from(tokens.len()).ok()?;
    *token_total = token_total.checked_add(u64::from(token_count))?;
    tokens.sort_unstable();
    let local = u32::try_from(passages.len()).ok()?;
    for group in tokens.chunk_by(|left, right| left == right) {
        let Some(term) = group.first() else {
            continue;
        };
        let tf = u32::try_from(group.len()).ok()?;
        if !term.is_empty() {
            terms
                .entry(term.clone())
                .or_default()
                .push(LocalPosting { local, tf });
        }
    }
    passages.push(PendingPassage {
        start_line: draft.start_line,
        end_line: draft.end_line,
        heading: draft.heading,
        text,
        token_count,
    });
    Some(())
}

/// 본문을 줄 경계만 지키는 비중첩 passage 목록으로 나눈다.
fn split_passages(
    text: &str,
    max_chars: usize,
    terms: &mut BTreeMap<String, Vec<LocalPosting>>,
) -> Option<(Vec<PendingPassage>, u64)> {
    let mut passages = Vec::new();
    let mut current: Option<PassageDraft> = None;
    let mut fence: Option<Fence> = None;
    let mut last_heading = String::new();
    let mut token_total = 0_u64;
    for (offset, line) in text.split('\n').enumerate() {
        let line_number = u32::try_from(offset).ok()?.checked_add(1)?;
        if let Some(open) = fence {
            if closes_fence(line, open) {
                fence = None;
            }
            let draft =
                current.get_or_insert_with(|| PassageDraft::new(line_number, last_heading.clone()));
            draft.push(line, line_number);
            continue;
        }
        if line.trim().is_empty() {
            if current
                .as_ref()
                .is_some_and(|draft| draft.chars >= MIN_BLANK_SPLIT_CHARS)
            {
                finish_passage(&mut current, &mut passages, terms, &mut token_total)?;
            } else if let Some(draft) = &mut current {
                draft.push("", line_number);
            }
            continue;
        }
        if let Some(heading) = atx_heading(line) {
            finish_passage(&mut current, &mut passages, terms, &mut token_total)?;
            last_heading = heading;
            let mut draft = PassageDraft::new(line_number, last_heading.clone());
            draft.push(line, line_number);
            current = Some(draft);
            continue;
        }
        if let Some(draft) = &current
            && draft
                .chars
                .saturating_add(line.chars().count())
                .saturating_add(1)
                > max_chars
        {
            finish_passage(&mut current, &mut passages, terms, &mut token_total)?;
        }
        let draft =
            current.get_or_insert_with(|| PassageDraft::new(line_number, last_heading.clone()));
        draft.push(line, line_number);
        if let Some(open) = opening_fence(line) {
            fence = Some(open);
        }
    }
    finish_passage(&mut current, &mut passages, terms, &mut token_total)?;
    Some((passages, token_total))
}

/// 파일의 선택 메타데이터 입력입니다.
#[derive(Default)]
struct DocumentMetadata {
    /// 문서 제목입니다.
    title: String,
    /// 줄바꿈으로 이은 heading 텍스트입니다.
    headings: String,
    /// 줄바꿈으로 이은 태그 텍스트입니다.
    tags: String,
    /// 줄바꿈으로 이은 별칭 텍스트입니다.
    aliases: String,
}

/// 메타데이터 필드 하나를 문자열 또는 문자열 배열에서 읽는다.
fn metadata_text(value: Option<&JsonValue>) -> Option<String> {
    let Some(value) = value else {
        return Some(String::new());
    };
    match value {
        JsonValue::Null => Some(String::new()),
        JsonValue::String(text) => Some(text.clone()),
        JsonValue::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for item in items {
                parts.push(item.as_str()?.to_owned());
            }
            Some(parts.join("\n"))
        }
        _ => None,
    }
}

/// 선택 메타데이터 `JSON`을 해석한다. 빈 문자열은 모두 빈 값입니다.
fn parse_metadata_json(metadata_json: &str) -> Option<DocumentMetadata> {
    if metadata_json.trim().is_empty() {
        return Some(DocumentMetadata::default());
    }
    let value = serde_json::from_str::<JsonValue>(metadata_json).ok()?;
    let object = value.as_object()?;
    Some(DocumentMetadata {
        title: metadata_text(object.get("title"))?,
        headings: metadata_text(object.get("headings"))?,
        tags: metadata_text(object.get("tags"))?,
        aliases: metadata_text(object.get("aliases"))?,
    })
}

/// 새 파일의 passage와 term posting을 계산한다.
fn prepare_file(
    path: &str,
    text: &str,
    metadata_json: &str,
    max_passage_chars: u32,
) -> Option<PreparedFile> {
    if path.is_empty() || text.len() > MAX_TEXT_BYTES {
        return None;
    }
    u32::try_from(path.len()).ok()?;
    let metadata = parse_metadata_json(metadata_json)?;
    let mut terms = BTreeMap::new();
    let (passages, token_total) =
        split_passages(text, clamp_passage_chars(max_passage_chars), &mut terms)?;
    Some(PreparedFile {
        path: path.to_owned(),
        title: metadata.title,
        headings: metadata.headings,
        tags: metadata.tags,
        aliases: metadata.aliases,
        passages,
        terms,
        token_total,
    })
}

/// commit 전에 확정한 새 파일의 색인 좌표입니다.
#[derive(Clone, Copy)]
struct CommitSlot {
    /// `files`에 배정할 file index입니다.
    file_index: usize,
    /// passage의 `file_index` 필드에 넣을 `u32` 표현입니다.
    file_index_u32: u32,
    /// `passages`에 배정할 첫 global passage id입니다.
    passage_start: u32,
    /// 이 파일의 passage 수입니다.
    passage_count: u32,
}

/// 새 파일을 색인에 반영할 수 있는지 검증하고 좌표를 확정한다.
fn validate_capacity(index: &LexicalVaultIndex, prepared: &PreparedFile) -> Option<CommitSlot> {
    let file_index = index.files.len();
    let file_index_u32 = u32::try_from(file_index).ok()?;
    u32::try_from(file_index.checked_add(1)?).ok()?;
    let passage_start = u32::try_from(index.passages.len()).ok()?;
    let passage_count = u32::try_from(prepared.passages.len()).ok()?;
    passage_start.checked_add(passage_count)?;
    index.live_documents.checked_add(1)?;
    index.live_passages.checked_add(u64::from(passage_count))?;
    index
        .total_passage_tokens
        .checked_add(prepared.token_total)?;
    for passage in &prepared.passages {
        if passage.start_line == 0 || passage.end_line < passage.start_line {
            return None;
        }
    }
    for (term, postings) in &prepared.terms {
        if term.is_empty() || postings.is_empty() {
            return None;
        }
        index
            .term_file_counts
            .get(term)
            .copied()
            .unwrap_or(0)
            .checked_add(1)?;
        let mut previous: Option<u32> = None;
        for posting in postings {
            if posting.tf == 0 || posting.local >= passage_count {
                return None;
            }
            if previous.is_some_and(|last| last >= posting.local) {
                return None;
            }
            previous = Some(posting.local);
        }
    }
    Some(CommitSlot {
        file_index,
        file_index_u32,
        passage_start,
        passage_count,
    })
}

/// 준비된 파일을 binary로 encode한다. 상한을 넘거나 변환할 수 없으면 `None`입니다.
fn encode_prepared(tokenizer_version: u32, prepared: &PreparedFile) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    put(&mut out, MAGIC)?;
    put_number(&mut out, tokenizer_version)?;
    put_string(&mut out, &prepared.path)?;
    put_string(&mut out, &prepared.title)?;
    put_string(&mut out, &prepared.headings)?;
    put_string(&mut out, &prepared.tags)?;
    put_string(&mut out, &prepared.aliases)?;
    put_number(&mut out, u32::try_from(prepared.passages.len()).ok()?)?;
    for passage in &prepared.passages {
        put_number(&mut out, passage.start_line)?;
        put_number(&mut out, passage.end_line)?;
        put_number(&mut out, passage.token_count)?;
        put_string(&mut out, &passage.heading)?;
        put_string(&mut out, &passage.text)?;
    }
    put_number(&mut out, u32::try_from(prepared.terms.len()).ok()?)?;
    for (term, postings) in &prepared.terms {
        put_string(&mut out, term)?;
        put_number(&mut out, u32::try_from(postings.len()).ok()?)?;
        for posting in postings {
            put_number(&mut out, posting.local)?;
            put_number(&mut out, posting.tf)?;
        }
    }
    let checksum = fnv1a32(&out);
    put(&mut out, &checksum.to_le_bytes())?;
    Some(out)
}

/// 경계를 확인하며 binary를 읽는 reader입니다.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    /// `count` byte를 꺼낸다. 남은 byte가 부족하면 `None`입니다.
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (read, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(read)
    }

    /// little-endian `u32`를 읽는다.
    fn number(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    /// byte 하나를 꺼낸다. 남은 byte가 없으면 `None`입니다.
    fn byte(&mut self) -> Option<u8> {
        self.take(1)?.first().copied()
    }

    /// 길이 prefix가 붙은 `UTF-8` 문자열을 읽는다. 남은 byte보다 길면 거절한다.
    fn string(&mut self) -> Option<String> {
        let count = usize::try_from(self.number()?).ok()?;
        if count > self.0.len() {
            return None;
        }
        let bytes = self.take(count)?;
        let text = core::str::from_utf8(bytes).ok()?;
        Some(text.to_owned())
    }
}

/// 준비된 passage 목록을 검증하며 읽는다.
fn decode_passages(reader: &mut Reader<'_>) -> Option<(Vec<PendingPassage>, u64)> {
    let count = usize::try_from(reader.number()?).ok()?;
    if count.checked_mul(MIN_PASSAGE_BYTES)? > reader.0.len() {
        return None;
    }
    let mut passages = Vec::with_capacity(count.min(MAX_PREALLOC));
    let mut token_total = 0_u64;
    for _ in 0..count {
        let start_line = reader.number()?;
        let end_line = reader.number()?;
        let token_count = reader.number()?;
        if start_line == 0 || end_line < start_line {
            return None;
        }
        let heading = reader.string()?;
        let text = reader.string()?;
        token_total = token_total.checked_add(u64::from(token_count))?;
        passages.push(PendingPassage {
            start_line,
            end_line,
            heading,
            text,
            token_count,
        });
    }
    Some((passages, token_total))
}

/// 준비된 term posting을 검증하며 읽는다.
fn decode_terms(
    reader: &mut Reader<'_>,
    passage_count: usize,
) -> Option<BTreeMap<String, Vec<LocalPosting>>> {
    let count = usize::try_from(reader.number()?).ok()?;
    if count.checked_mul(MIN_TERM_BYTES)? > reader.0.len() {
        return None;
    }
    let mut terms = BTreeMap::new();
    let mut previous_term: Option<String> = None;
    for _ in 0..count {
        let term = reader.string()?;
        if term.is_empty()
            || previous_term
                .as_deref()
                .is_some_and(|last| last >= term.as_str())
        {
            return None;
        }
        let posting_count = usize::try_from(reader.number()?).ok()?;
        if posting_count == 0 || posting_count.checked_mul(8)? > reader.0.len() {
            return None;
        }
        let mut postings = Vec::with_capacity(posting_count.min(MAX_PREALLOC));
        let mut previous_local: Option<u32> = None;
        for _ in 0..posting_count {
            let local = reader.number()?;
            let tf = reader.number()?;
            let local_index = usize::try_from(local).ok()?;
            if local_index >= passage_count
                || tf == 0
                || previous_local.is_some_and(|last| last >= local)
            {
                return None;
            }
            previous_local = Some(local);
            postings.push(LocalPosting { local, tf });
        }
        previous_term = Some(term.clone());
        terms.insert(term, postings);
    }
    Some(terms)
}

/// 준비된 파일 binary 하나를 검증해 decode한다.
fn decode_prepared(bytes: &[u8], tokenizer_version: u32) -> Option<PreparedFile> {
    if bytes.len() > MAX_PREPARED_BYTES {
        return None;
    }
    let (body, checksum_bytes) = bytes.split_at_checked(bytes.len().checked_sub(4)?)?;
    let checksum = u32::from_le_bytes(checksum_bytes.try_into().ok()?);
    if fnv1a32(body) != checksum {
        return None;
    }
    let mut reader = Reader(body);
    if reader.take(MAGIC.len())? != MAGIC {
        return None;
    }
    if reader.number()? != tokenizer_version {
        return None;
    }
    let path = reader.string()?;
    if path.is_empty() {
        return None;
    }
    let title = reader.string()?;
    let headings = reader.string()?;
    let tags = reader.string()?;
    let aliases = reader.string()?;
    let (passages, token_total) = decode_passages(&mut reader)?;
    let terms = decode_terms(&mut reader, passages.len())?;
    if !reader.0.is_empty() {
        return None;
    }
    Some(PreparedFile {
        path,
        title,
        headings,
        tags,
        aliases,
        passages,
        terms,
        token_total,
    })
}

/// 스냅샷에서 복원한 term posting과 파일 빈도입니다.
struct SnapshotTerms {
    /// term별 passage posting 목록입니다.
    postings: BTreeMap<String, Vec<LexicalPosting>>,
    /// term별 live 파일 수입니다.
    term_file_counts: BTreeMap<String, u32>,
}

/// 스냅샷 `payload` 상한 안에서 byte를 append한다.
fn snapshot_put(out: &mut Vec<u8>, bytes: &[u8]) -> Option<()> {
    if bytes.len() > MAX_SNAPSHOT_BYTES.saturating_sub(out.len()) {
        return None;
    }
    out.extend_from_slice(bytes);
    Some(())
}

/// 스냅샷 `payload`에 little-endian `u32`를 append한다.
fn snapshot_put_number(out: &mut Vec<u8>, value: u32) -> Option<()> {
    snapshot_put(out, &value.to_le_bytes())
}

/// 스냅샷 `payload`에 길이 prefix가 붙은 `UTF-8` 문자열을 append한다.
fn snapshot_put_string(out: &mut Vec<u8>, text: &str) -> Option<()> {
    snapshot_put_number(out, u32::try_from(text.len()).ok()?)?;
    snapshot_put(out, text.as_bytes())
}

/// 스냅샷 `payload`에 unsigned `LEB128` varint를 append한다.
fn snapshot_put_varint(out: &mut Vec<u8>, mut value: u32) -> Option<()> {
    loop {
        let low = u8::try_from(value & 0x7f).ok()?;
        value >>= 7;
        if value == 0 {
            snapshot_put(out, &[low])?;
            return Some(());
        }
        snapshot_put(out, &[low | 0x80])?;
    }
}

/// unsigned `LEB128` varint 하나를 읽는다. 최대 5 byte이며 `u32`를 넘으면 `None`입니다.
fn read_snapshot_varint(reader: &mut Reader<'_>) -> Option<u32> {
    let mut value: u32 = 0;
    let mut shift: u32 = 0;
    for index in 0..5_u32 {
        let byte = reader.byte()?;
        let low = u32::from(byte & 0x7f);
        if index == 4 && ((byte & 0x80) != 0 || low > 0x0f) {
            return None;
        }
        value |= low.checked_shl(shift)?;
        if (byte & 0x80) == 0 {
            return Some(value);
        }
        shift = shift.checked_add(7)?;
    }
    None
}

/// 오래된 global passage id를 live 스냅샷 id로 바꾼다.
fn snapshot_live_id(live_map: &[Option<u32>], passage_id: u32) -> Option<u32> {
    usize::try_from(passage_id)
        .ok()
        .and_then(|position| live_map.get(position).copied().flatten())
}

/// 스냅샷 `payload`를 raw deflate로 압축해 컨테이너를 만든다.
fn compress_snapshot(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let size = u32::try_from(payload.len()).ok()?;
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(payload).ok()?;
    let compressed = encoder.finish().ok()?;
    let capacity = SNAPSHOT_CONTAINER_MAGIC
        .len()
        .saturating_add(4)
        .saturating_add(compressed.len());
    let mut out = Vec::with_capacity(capacity);
    out.extend_from_slice(SNAPSHOT_CONTAINER_MAGIC);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&compressed);
    Some(out)
}

/// raw deflate byte를 선언한 크기 안에서 풀고 꼬리 byte를 거절한다.
fn inflate_snapshot(compressed: &[u8], declared: usize) -> Option<Vec<u8>> {
    if declared > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let mut decompressor = flate2::Decompress::new(false);
    let mut payload = Vec::new();
    let mut buffer = [0_u8; SNAPSHOT_INFLATE_CHUNK];
    let mut offset: usize = 0;
    loop {
        let before_in = decompressor.total_in();
        let before_out = decompressor.total_out();
        let status = decompressor
            .decompress(
                compressed.get(offset..)?,
                &mut buffer,
                flate2::FlushDecompress::None,
            )
            .ok()?;
        let consumed = usize::try_from(decompressor.total_in().checked_sub(before_in)?).ok()?;
        let produced = usize::try_from(decompressor.total_out().checked_sub(before_out)?).ok()?;
        offset = offset.checked_add(consumed)?;
        let chunk = buffer.get(..produced)?;
        if chunk.len() > declared.saturating_sub(payload.len()) {
            return None;
        }
        payload.extend_from_slice(chunk);
        match status {
            flate2::Status::StreamEnd => break,
            flate2::Status::Ok | flate2::Status::BufError => {
                if consumed == 0 && produced == 0 {
                    return None;
                }
            }
        }
    }
    if offset != compressed.len() || payload.len() != declared {
        return None;
    }
    Some(payload)
}

/// 질의 확장을 허용하는 최대 facet 수입니다.
const MAX_EXPANSION_FACETS: usize = 3;
/// facet 하나에 허용하는 최대 확장 용어 수입니다.
const MAX_EXPANSION_TERMS: usize = 8;
/// 확장 용어 하나의 최대 Unicode scalar 수입니다.
const MAX_EXPANSION_TERM_CHARS: usize = 80;
/// 모델 응답 문자열의 최대 문자 수입니다.
const MAX_EXPANSION_RESPONSE_CHARS: usize = 8_192;

/// 허용 facet ID 배열을 검증하고 중복 없는 집합으로 만든다.
fn validate_query_expansion_facet_ids(facet_ids_json: &str) -> Option<BTreeSet<String>> {
    let facet_ids = serde_json::from_str::<Vec<String>>(facet_ids_json).ok()?;
    if facet_ids.is_empty()
        || facet_ids.len() > MAX_EXPANSION_FACETS
        || facet_ids.iter().any(|id| {
            id.trim().is_empty()
                || id.chars().count() > MAX_EXPANSION_TERM_CHARS
                || id.chars().any(char::is_control)
        })
    {
        return None;
    }
    Some(facet_ids.into_iter().collect())
}

/// 확장 용어 배열을 정리·중복 제거하고 개수와 길이 상한을 적용한다.
fn sanitize_query_expansion_terms(values: &[JsonValue]) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for value in values {
        let Some(raw) = value.as_str() else {
            continue;
        };
        let cleaned: String = raw
            .chars()
            .map(|character| {
                let code = u32::from(character);
                if code < 0x20 || code == 0x7f {
                    ' '
                } else {
                    character
                }
            })
            .collect();
        let term = cleaned.trim();
        if term.is_empty() || term.chars().count() > MAX_EXPANSION_TERM_CHARS {
            continue;
        }
        if !seen.insert(term.to_lowercase()) {
            continue;
        }
        terms.push(term.to_owned());
        if terms.len() >= MAX_EXPANSION_TERMS {
            break;
        }
    }
    terms
}

/// 같은 facet ID의 확장 용어를 중복 없이 병합하고 상한을 지킨다.
fn merge_query_expansion_terms(
    collected: &mut Vec<(String, Vec<String>)>,
    id: &str,
    terms: Vec<String>,
) {
    if let Some(existing) = collected.iter_mut().find(|(facet_id, _)| facet_id == id) {
        let mut seen: BTreeSet<String> =
            existing.1.iter().map(|term| term.to_lowercase()).collect();
        for term in terms {
            if existing.1.len() >= MAX_EXPANSION_TERMS {
                break;
            }
            if seen.insert(term.to_lowercase()) {
                existing.1.push(term);
            }
        }
    } else {
        collected.push((id.to_owned(), terms));
    }
}

/// 모델이 제안한 facet별 질의 확장을 검증·상한 적용해 정규화한다.
///
/// `facet_ids_json`은 로컬 검색 계획의 facet ID 배열(최대 3개), `response_json`은
/// 모델 응답 JSON 문자열이다. 허용된 facet과 제한 안의 용어만 반환하며 실패 시 빈 문자열이다.
#[must_use]
#[wasm_bindgen]
pub fn plan_query_expansion_json(facet_ids_json: &str, response_json: &str) -> String {
    let Some(allowed) = validate_query_expansion_facet_ids(facet_ids_json) else {
        return String::new();
    };
    if response_json.chars().count() > MAX_EXPANSION_RESPONSE_CHARS {
        return String::new();
    }
    let Ok(parsed) = serde_json::from_str::<JsonValue>(response_json.trim()) else {
        return String::new();
    };
    let Some(object) = parsed.as_object() else {
        return String::new();
    };
    let mut collected: Vec<(String, Vec<String>)> = Vec::new();
    if let Some(entries) = object.get("facets").and_then(JsonValue::as_array) {
        for entry in entries {
            let Some(facet) = entry.as_object() else {
                continue;
            };
            let Some(id) = facet.get("id").and_then(JsonValue::as_str) else {
                continue;
            };
            if !allowed.contains(id) {
                continue;
            }
            let mut raw_values: Vec<JsonValue> = Vec::new();
            for key in ["terms", "translations"] {
                if let Some(values) = facet.get(key).and_then(JsonValue::as_array) {
                    raw_values.extend(values.iter().cloned());
                }
            }
            let terms = sanitize_query_expansion_terms(&raw_values);
            if !terms.is_empty() {
                merge_query_expansion_terms(&mut collected, id, terms);
            }
        }
    } else if allowed.contains("question") {
        let values = object
            .get("terms")
            .and_then(JsonValue::as_array)
            .map_or(&[][..], Vec::as_slice);
        let terms = sanitize_query_expansion_terms(values);
        if !terms.is_empty() {
            collected.push(("question".to_owned(), terms));
        }
    }
    if collected.is_empty() {
        return String::new();
    }
    let facets = collected
        .into_iter()
        .map(|(id, terms)| {
            let mut facet = JsonMap::new();
            facet.insert("id".to_owned(), JsonValue::String(id));
            facet.insert(
                "terms".to_owned(),
                JsonValue::Array(terms.into_iter().map(JsonValue::String).collect()),
            );
            JsonValue::Object(facet)
        })
        .collect::<Vec<_>>();
    let mut output = JsonMap::new();
    output.insert("facets".to_owned(), JsonValue::Array(facets));
    JsonValue::Object(output).to_string()
}

/// 텍스트에 등장하는 문자권을 문서 단위 불리언으로 보고합니다.
#[must_use]
#[wasm_bindgen]
pub fn script_profile_json(text: &str) -> String {
    let mut latin = false;
    let mut hangul = false;
    let mut han = false;
    let mut other = false;
    for character in text.chars().filter(|character| character.is_alphabetic()) {
        let code = u32::from(character);
        if character.is_ascii_alphabetic()
            || (0x00c0..=0x024f).contains(&code)
            || (0x1e00..=0x1eff).contains(&code)
        {
            latin = true;
        } else if (0x1100..=0x11ff).contains(&code)
            || (0x3130..=0x318f).contains(&code)
            || (0xac00..=0xd7af).contains(&code)
        {
            hangul = true;
        } else if (0x3400..=0x4dbf).contains(&code)
            || (0x4e00..=0x9fff).contains(&code)
            || (0xf900..=0xfaff).contains(&code)
        {
            han = true;
        } else {
            other = true;
        }
    }
    json!({"latin": latin, "hangul": hangul, "han": han, "other": other}).to_string()
}

/// 현재 색인 상태를 압축 스냅샷으로 encode한다.
fn encode_snapshot(index: &LexicalVaultIndex) -> Option<Vec<u8>> {
    let payload = encode_snapshot_payload(index)?;
    compress_snapshot(&payload)
}

/// 현재 색인의 live 상태를 스냅샷 `payload`로 encode한다.
fn encode_snapshot_payload(index: &LexicalVaultIndex) -> Option<Vec<u8>> {
    let mut payload = Vec::new();
    snapshot_put(&mut payload, SNAPSHOT_PAYLOAD_MAGIC)?;
    snapshot_put_number(&mut payload, index.tokenizer_version)?;
    let mut live_map: Vec<Option<u32>> = vec![None; index.passages.len()];
    let mut next_id: u32 = 0;
    let mut live_files: Vec<&LexicalFile> = Vec::new();
    for file in &index.files {
        if file.removed {
            continue;
        }
        live_files.push(file);
        let start = usize::try_from(file.passage_start).ok()?;
        let count = usize::try_from(file.passage_count).ok()?;
        let end = start.checked_add(count)?;
        let passages = index.passages.get(start..end)?;
        for (offset, _) in passages.iter().enumerate() {
            let old_id = start.checked_add(offset)?;
            let slot = live_map.get_mut(old_id)?;
            if slot.is_some() {
                return None;
            }
            *slot = Some(next_id);
            next_id = next_id.checked_add(1)?;
        }
    }
    snapshot_put_number(&mut payload, u32::try_from(live_files.len()).ok()?)?;
    for file in &live_files {
        snapshot_put_string(&mut payload, &file.path)?;
        snapshot_put_string(&mut payload, &file.title)?;
        snapshot_put_string(&mut payload, &file.headings)?;
        snapshot_put_string(&mut payload, &file.tags)?;
        snapshot_put_string(&mut payload, &file.aliases)?;
        snapshot_put_number(&mut payload, file.passage_count)?;
        let start = usize::try_from(file.passage_start).ok()?;
        let count = usize::try_from(file.passage_count).ok()?;
        let end = start.checked_add(count)?;
        let passages = index.passages.get(start..end)?;
        for passage in passages {
            snapshot_put_number(&mut payload, passage.start_line)?;
            snapshot_put_number(&mut payload, passage.end_line)?;
            snapshot_put_number(&mut payload, passage.token_count)?;
            snapshot_put_string(&mut payload, &passage.heading)?;
            snapshot_put_string(&mut payload, &passage.text)?;
        }
    }
    let term_count = count_snapshot_terms(index, &live_map)?;
    snapshot_put_number(&mut payload, term_count)?;
    write_snapshot_terms(&mut payload, index, &live_map)?;
    let checksum = fnv1a32(&payload);
    snapshot_put(&mut payload, &checksum.to_le_bytes())?;
    Some(payload)
}

/// live posting이 남는 term 수를 센다.
fn count_snapshot_terms(index: &LexicalVaultIndex, live_map: &[Option<u32>]) -> Option<u32> {
    let mut count: u32 = 0;
    for (term, postings) in &index.postings {
        if term.is_empty() {
            return None;
        }
        let mut last: Option<u32> = None;
        let mut has_live = false;
        for posting in postings {
            let Some(passage_id) = snapshot_live_id(live_map, posting.passage_id) else {
                continue;
            };
            if posting.tf == 0 {
                return None;
            }
            if last.is_some_and(|previous| previous >= passage_id) {
                return None;
            }
            last = Some(passage_id);
            has_live = true;
        }
        if has_live {
            count = count.checked_add(1)?;
        }
    }
    Some(count)
}

/// live posting이 있는 term들을 스냅샷 `payload`에 기록한다.
fn write_snapshot_terms(
    payload: &mut Vec<u8>,
    index: &LexicalVaultIndex,
    live_map: &[Option<u32>],
) -> Option<()> {
    for (term, postings) in &index.postings {
        let mut live_count: usize = 0;
        for posting in postings {
            if snapshot_live_id(live_map, posting.passage_id).is_some() {
                live_count = live_count.checked_add(1)?;
            }
        }
        if live_count == 0 {
            continue;
        }
        snapshot_put_string(payload, term)?;
        snapshot_put_number(payload, u32::try_from(live_count).ok()?)?;
        let mut previous: Option<u32> = None;
        for posting in postings {
            let Some(passage_id) = snapshot_live_id(live_map, posting.passage_id) else {
                continue;
            };
            if posting.tf == 0 {
                return None;
            }
            let delta = if let Some(previous_id) = previous {
                if passage_id <= previous_id {
                    return None;
                }
                passage_id.checked_sub(previous_id)?
            } else {
                passage_id
            };
            snapshot_put_varint(payload, delta)?;
            snapshot_put_varint(payload, posting.tf)?;
            previous = Some(passage_id);
        }
    }
    Some(())
}

/// 압축 스냅샷 컨테이너를 검증해 새 색인 상태로 decode한다.
fn decode_snapshot(bytes: &[u8], tokenizer_version: u32) -> Option<LexicalVaultIndex> {
    let mut container = Reader(bytes);
    if container.take(SNAPSHOT_CONTAINER_MAGIC.len())? != SNAPSHOT_CONTAINER_MAGIC {
        return None;
    }
    let declared = usize::try_from(container.number()?).ok()?;
    if declared > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let payload = inflate_snapshot(container.0, declared)?;
    let (body, checksum_bytes) = payload.split_at_checked(payload.len().checked_sub(4)?)?;
    let checksum = u32::from_le_bytes(checksum_bytes.try_into().ok()?);
    if fnv1a32(body) != checksum {
        return None;
    }
    decode_snapshot_payload(body, tokenizer_version)
}

/// 검증한 스냅샷 `payload`를 새 색인 상태로 decode한다.
fn decode_snapshot_payload(body: &[u8], tokenizer_version: u32) -> Option<LexicalVaultIndex> {
    let mut reader = Reader(body);
    if reader.take(SNAPSHOT_PAYLOAD_MAGIC.len())? != SNAPSHOT_PAYLOAD_MAGIC {
        return None;
    }
    if reader.number()? != tokenizer_version {
        return None;
    }
    let file_count = usize::try_from(reader.number()?).ok()?;
    let mut files = Vec::with_capacity(file_count.min(MAX_PREALLOC));
    let mut passages: Vec<LexicalPassage> = Vec::new();
    let mut path_to_file: BTreeMap<String, usize> = BTreeMap::new();
    let mut live_passages: u64 = 0;
    let mut total_passage_tokens: u64 = 0;
    for file_index in 0..file_count {
        let path = reader.string()?;
        if path.is_empty() || path_to_file.insert(path.clone(), file_index).is_some() {
            return None;
        }
        let title = reader.string()?;
        let headings = reader.string()?;
        let tags = reader.string()?;
        let aliases = reader.string()?;
        let passage_count = reader.number()?;
        let passage_start = u32::try_from(passages.len()).ok()?;
        passage_start.checked_add(passage_count)?;
        let file_index_u32 = u32::try_from(file_index).ok()?;
        let mut file_token_total: u64 = 0;
        for _ in 0..passage_count {
            let start_line = reader.number()?;
            let end_line = reader.number()?;
            let token_count = reader.number()?;
            if start_line == 0 || end_line < start_line {
                return None;
            }
            let heading = reader.string()?;
            let text = reader.string()?;
            file_token_total = file_token_total.checked_add(u64::from(token_count))?;
            passages.push(LexicalPassage {
                file_index: file_index_u32,
                start_line,
                end_line,
                heading,
                text,
                token_count,
            });
        }
        files.push(LexicalFile {
            path,
            title,
            headings,
            tags,
            aliases,
            passage_start,
            passage_count,
            token_total: file_token_total,
            removed: false,
        });
        live_passages = live_passages.checked_add(u64::from(passage_count))?;
        total_passage_tokens = total_passage_tokens.checked_add(file_token_total)?;
    }
    let terms = decode_snapshot_terms(&mut reader, &passages)?;
    if !reader.0.is_empty() {
        return None;
    }
    Some(LexicalVaultIndex {
        tokenizer_version,
        files,
        passages,
        postings: terms.postings,
        term_file_counts: terms.term_file_counts,
        path_to_file,
        live_documents: u32::try_from(file_count).ok()?,
        live_passages,
        total_passage_tokens,
    })
}

/// 스냅샷의 term posting 구간을 검증하며 읽는다.
fn decode_snapshot_terms(
    reader: &mut Reader<'_>,
    passages: &[LexicalPassage],
) -> Option<SnapshotTerms> {
    let term_count = usize::try_from(reader.number()?).ok()?;
    let mut postings = BTreeMap::new();
    let mut term_file_counts = BTreeMap::new();
    let mut previous_term: Option<String> = None;
    for _ in 0..term_count {
        let term = reader.string()?;
        if term.is_empty()
            || previous_term
                .as_deref()
                .is_some_and(|last| last >= term.as_str())
        {
            return None;
        }
        let posting_count = reader.number()?;
        if posting_count == 0 {
            return None;
        }
        let posting_count_usize = usize::try_from(posting_count).ok()?;
        if posting_count_usize.checked_mul(2)? > reader.0.len() {
            return None;
        }
        let mut term_postings = Vec::with_capacity(posting_count_usize.min(MAX_PREALLOC));
        let mut previous_id: Option<u32> = None;
        let mut previous_file: Option<u32> = None;
        let mut file_count: u32 = 0;
        for _ in 0..posting_count_usize {
            let delta = read_snapshot_varint(reader)?;
            let tf = read_snapshot_varint(reader)?;
            if tf == 0 {
                return None;
            }
            let passage_id = if let Some(previous) = previous_id {
                if delta == 0 {
                    return None;
                }
                previous.checked_add(delta)?
            } else {
                delta
            };
            let passage = passages.get(usize::try_from(passage_id).ok()?)?;
            let file_index = passage.file_index;
            if previous_file != Some(file_index) {
                file_count = file_count.checked_add(1)?;
                previous_file = Some(file_index);
            }
            term_postings.push(LexicalPosting { passage_id, tf });
            previous_id = Some(passage_id);
        }
        previous_term = Some(term.clone());
        term_file_counts.insert(term.clone(), file_count);
        postings.insert(term, term_postings);
    }
    Some(SnapshotTerms {
        postings,
        term_file_counts,
    })
}

/// live 파일 하나를 제거하고 집계를 갱신한다. live가 아니면 `false`입니다.
fn remove_live_file(index: &mut LexicalVaultIndex, path: &str) -> bool {
    remove_live_inner(index, path).is_some()
}

/// live 파일 제거의 검증과 mutation을 순서대로 수행한다.
fn remove_live_inner(index: &mut LexicalVaultIndex, path: &str) -> Option<()> {
    let file_index = *index.path_to_file.get(path)?;
    let file = index.files.get(file_index)?;
    if file.removed {
        return None;
    }
    let start = usize::try_from(file.passage_start).ok()?;
    let count = usize::try_from(file.passage_count).ok()?;
    let end = start.checked_add(count)?;
    let token_total = file.token_total;
    let passages = index.passages.get(start..end)?;
    let mut unique_terms = BTreeSet::new();
    for entry in passages {
        for term in tokenize(&entry.text) {
            if !term.is_empty() {
                unique_terms.insert(term);
            }
        }
    }
    index.path_to_file.remove(path);
    let file = index.files.get_mut(file_index)?;
    file.removed = true;
    index.live_documents = index.live_documents.saturating_sub(1);
    index.live_passages = index
        .live_passages
        .saturating_sub(u64::from(file.passage_count));
    index.total_passage_tokens = index.total_passage_tokens.saturating_sub(token_total);
    for term in unique_terms {
        let next = index
            .term_file_counts
            .get(&term)
            .map_or(0, |value| value.saturating_sub(1));
        if next == 0 {
            index.term_file_counts.remove(&term);
        } else {
            index.term_file_counts.insert(term, next);
        }
    }
    Some(())
}

/// `u64`를 `as` 변환 없이 `f64`로 바꾼다.
fn count_to_f64(value: u64) -> f64 {
    let high = u32::try_from(value >> 32).unwrap_or(u32::MAX);
    let low = u32::try_from(value & 0xffff_ffff).unwrap_or(u32::MAX);
    f64::mul_add(f64::from(high), TWO_POW_32, f64::from(low))
}

/// `BM25` `idf`를 계산한다. 비정상 비율은 0으로 닫는다.
fn inverse_document_frequency(live_documents: u32, document_frequency: u32) -> f64 {
    let total = f64::from(live_documents);
    let frequency = f64::from(document_frequency);
    let ratio = (total - frequency + 0.5) / (frequency + 0.5) + 1.0;
    if ratio > 1.0 { ratio.ln() } else { 0.0 }
}

/// passage 하나의 `BM25` term frequency 점수를 계산한다.
fn bm25_term_score(tf: u32, document_length: u32, average_length: f64) -> f64 {
    let frequency = f64::from(tf);
    let length = f64::from(document_length);
    let normalization = BM25_K1 * (1.0 - BM25_B + BM25_B * length / average_length);
    frequency * (BM25_K1 + 1.0) / (frequency + normalization)
}

/// 검증을 마친 검색 facet입니다.
struct QueryFacet {
    /// facet 식별자입니다.
    id: String,
    /// facet 가중치입니다.
    weight: f64,
    /// 중복 term을 최대 가중치로 병합한 term map입니다.
    terms: BTreeMap<String, f64>,
    /// 정규화된 구문 목록입니다.
    phrases: Vec<String>,
}

/// `allowedPaths` 해석 결과입니다.
enum AllowedPaths {
    /// 필드가 없거나 null이라 모든 live 파일이 허용됩니다.
    Unrestricted,
    /// 정확한 경로 목록만 허용됩니다.
    Restricted(Vec<String>),
}

/// 검증을 마친 검색 요청입니다.
struct SearchRequest {
    /// 요청 순서를 보존한 facet 목록입니다.
    facets: Vec<QueryFacet>,
    /// 허용 파일 flag입니다. `None`은 모든 live 파일 허용입니다.
    allowed: Option<Vec<bool>>,
    /// 반환할 최대 passage 수입니다.
    limit: u32,
}

/// 선택 weight를 읽는다. 없거나 null이면 기본값이며 잘못된 값은 `None`입니다.
fn optional_weight(object: &JsonMap<String, JsonValue>, key: &str, default: f64) -> Option<f64> {
    let Some(value) = object.get(key) else {
        return Some(default);
    };
    if value.is_null() {
        return Some(default);
    }
    value
        .as_f64()
        .filter(|weight| weight.is_finite() && *weight > 0.0)
}

/// facet의 term 목록을 읽어 중복을 최대 weight로 병합한다.
fn parse_facet_terms(object: &JsonMap<String, JsonValue>) -> Option<BTreeMap<String, f64>> {
    let mut merged = BTreeMap::new();
    let Some(field) = object.get("terms").filter(|value| !value.is_null()) else {
        return Some(merged);
    };
    let entries = field.as_array()?;
    if entries.len() > MAX_FACET_TERMS {
        return None;
    }
    for entry in entries {
        let term_object = entry.as_object()?;
        let term = term_object.get("term")?.as_str()?;
        if term.is_empty() {
            return None;
        }
        let expanded = term_object
            .get("expanded")
            .filter(|value| !value.is_null())
            .map_or(Some(false), JsonValue::as_bool)?;
        let default_weight = if expanded {
            EXPANDED_TERM_WEIGHT
        } else {
            DEFAULT_TERM_WEIGHT
        };
        let weight = optional_weight(term_object, "weight", default_weight)?;
        let merged_weight = merged
            .get(term)
            .copied()
            .map_or(weight, |existing| existing.max(weight));
        merged.insert(term.to_owned(), merged_weight);
    }
    Some(merged)
}

/// facet의 phrase 목록을 정규화해 읽는다.
fn parse_facet_phrases(object: &JsonMap<String, JsonValue>) -> Option<Vec<String>> {
    let Some(field) = object.get("phrases").filter(|value| !value.is_null()) else {
        return Some(Vec::new());
    };
    let entries = field.as_array()?;
    if entries.len() > MAX_FACET_PHRASES {
        return None;
    }
    let mut phrases = Vec::with_capacity(entries.len());
    for entry in entries {
        let phrase = entry.as_str()?;
        if phrase.is_empty() {
            return None;
        }
        phrases.push(normalize_search_text(phrase).to_lowercase());
    }
    Some(phrases)
}

/// 요청의 facet 배열을 검증해 읽는다.
fn parse_facets(object: &JsonMap<String, JsonValue>) -> Option<Vec<QueryFacet>> {
    let entries = object.get("facets")?.as_array()?;
    if entries.is_empty() || entries.len() > MAX_FACETS {
        return None;
    }
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut facets = Vec::with_capacity(entries.len());
    for entry in entries {
        let facet = entry.as_object()?;
        let id = facet.get("id")?.as_str()?;
        if id.is_empty() || !seen.insert(id) {
            return None;
        }
        let weight = optional_weight(facet, "weight", DEFAULT_FACET_WEIGHT)?;
        let terms = parse_facet_terms(facet)?;
        let phrases = parse_facet_phrases(facet)?;
        facets.push(QueryFacet {
            id: id.to_owned(),
            weight,
            terms,
            phrases,
        });
    }
    Some(facets)
}

/// `allowedPaths` 필드를 검증해 읽는다.
fn parse_allowed_paths(object: &JsonMap<String, JsonValue>) -> Option<AllowedPaths> {
    let Some(field) = object.get("allowedPaths").filter(|value| !value.is_null()) else {
        return Some(AllowedPaths::Unrestricted);
    };
    let entries = field.as_array()?;
    if entries.len() > MAX_ALLOWED_PATHS {
        return None;
    }
    let mut paths = Vec::with_capacity(entries.len());
    for entry in entries {
        paths.push(entry.as_str()?.to_owned());
    }
    Some(AllowedPaths::Restricted(paths))
}

/// `limit` 필드를 검증해 읽는다.
fn parse_limit(object: &JsonMap<String, JsonValue>) -> Option<u32> {
    let Some(field) = object.get("limit").filter(|value| !value.is_null()) else {
        return Some(DEFAULT_LIMIT);
    };
    let limit = u32::try_from(field.as_u64()?).ok()?;
    if limit == 0 || limit > MAX_LIMIT {
        return None;
    }
    Some(limit)
}

/// 겹치지 않는 부분 문자열 발생 횟수를 센다.
fn count_occurrences(text: &str, needle: &str) -> u64 {
    if needle.is_empty() {
        return 0;
    }
    u64::try_from(text.matches(needle).count()).unwrap_or(u64::MAX)
}

/// 문서·passage·발생 횟수 집계입니다.
#[derive(Clone, Copy, Default)]
struct InventoryCounts {
    /// 고유 문서 수입니다.
    documents: u64,
    /// 고유 passage 수입니다.
    passages: u64,
    /// 발생 횟수 합입니다.
    occurrences: u64,
}

/// term 하나가 일치한 문서 경로와 발생 횟수입니다.
struct TermSourceCount {
    /// 볼트 상대 경로입니다.
    path: String,
    /// 문서 안 term 발생 횟수입니다.
    occurrences: u64,
}

/// term 하나의 집계와 일치 문서 목록입니다.
struct TermInventory {
    /// term 집계입니다.
    counts: InventoryCounts,
    /// 결정적 순서로 정렬한 일치 문서 목록입니다.
    sources: Vec<TermSourceCount>,
}

/// passage 하나에 누적한 점수와 일치 정보입니다.
#[derive(Default)]
struct PassageScore {
    /// 합산 점수입니다.
    score: f64,
    /// 일치한 facet id 집합입니다.
    facets: BTreeSet<String>,
    /// 일치한 term 집합입니다.
    matched_terms: BTreeSet<String>,
    /// 일치한 phrase 집합입니다.
    matched_phrases: BTreeSet<String>,
    /// facet index별 term 일치 누적입니다.
    facet_accums: BTreeMap<usize, FacetAccum>,
}

/// passage 하나와 facet 하나의 term 일치 누적입니다.
#[derive(Default)]
struct FacetAccum {
    /// 일치한 term weight 합입니다.
    matched_weight: f64,
    /// 일치한 term의 `idf * weight` 합입니다.
    matched_idf_weight: f64,
}

/// passage 점수 항목에 facet id를 기록한다.
fn record_facet(entry: &mut PassageScore, facet_id: &str) {
    if !entry.facets.contains(facet_id) {
        entry.facets.insert(facet_id.to_owned());
    }
}

/// passage 점수 항목에 term을 기록한다.
fn record_term(entry: &mut PassageScore, term: &str) {
    if !entry.matched_terms.contains(term) {
        entry.matched_terms.insert(term.to_owned());
    }
}

/// passage 점수 항목에 phrase를 기록한다.
fn record_phrase(entry: &mut PassageScore, phrase: &str) {
    if !entry.matched_phrases.contains(phrase) {
        entry.matched_phrases.insert(phrase.to_owned());
    }
}

/// 정규화된 구문 하나와 그 구문을 가진 facet·집계입니다.
struct PhraseEntry {
    /// 정규화된 구문입니다.
    phrase: String,
    /// 이 구문을 포함한 facet index 목록입니다.
    facet_indices: Vec<usize>,
    /// 구문 일치 집계입니다.
    counts: InventoryCounts,
    /// 마지막으로 문서를 센 file index입니다.
    last_file: Option<usize>,
}

/// 요청 facet들에서 유일한 정규화 구문 목록을 만든다.
fn phrase_entries(facets: &[QueryFacet]) -> Vec<PhraseEntry> {
    let mut grouped: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (facet_index, facet) in facets.iter().enumerate() {
        for phrase in &facet.phrases {
            let indices = grouped.entry(phrase.clone()).or_default();
            if !indices.contains(&facet_index) {
                indices.push(facet_index);
            }
        }
    }
    grouped
        .into_iter()
        .map(|(phrase, facet_indices)| PhraseEntry {
            phrase,
            facet_indices,
            counts: InventoryCounts::default(),
            last_file: None,
        })
        .collect()
}

/// facet별 term 일치 누적에 coverage bonus를 적용한다.
fn apply_facet_coverage(facets: &[QueryFacet], scores: &mut BTreeMap<u32, PassageScore>) {
    let totals = facets
        .iter()
        .map(|facet| facet.terms.values().copied().sum::<f64>())
        .collect::<Vec<_>>();
    for entry in scores.values_mut() {
        let mut bonus = 0.0;
        for (facet_index, accumulation) in &entry.facet_accums {
            let Some(facet) = facets.get(*facet_index) else {
                continue;
            };
            let Some(total) = totals.get(*facet_index) else {
                continue;
            };
            if *total <= 0.0 || accumulation.matched_weight <= 0.0 {
                continue;
            }
            let coefficient =
                FACET_COVERAGE_BONUS * facet.weight * (accumulation.matched_weight / *total);
            bonus = coefficient.mul_add(accumulation.matched_idf_weight, bonus);
        }
        entry.score += bonus;
    }
}

/// 파일 하나로 집계한 검색 결과입니다.
struct DocumentAggregate {
    /// vault 경로입니다.
    path: String,
    /// passage 중 가장 높은 점수입니다.
    score: f64,
    /// 일치한 facet id 집합입니다.
    facets: BTreeSet<String>,
    /// 일치한 passage 수입니다.
    passage_count: u32,
    /// 최고 점수 passage의 시작 행입니다.
    start_line: u32,
    /// 최고 점수 passage의 종료 행입니다.
    end_line: u32,
}

/// 검색 응답에 필요한 모든 집계입니다.
struct SearchResults {
    /// term별 집계와 일치 문서 목록입니다.
    term_inventories: BTreeMap<String, TermInventory>,
    /// 구문별 집계입니다.
    phrases: Vec<PhraseEntry>,
    /// facet별 집계이며 요청 순서입니다.
    facet_inventories: Vec<InventoryCounts>,
    /// 점수 내림차순 문서 집계입니다.
    documents: Vec<DocumentAggregate>,
    /// 점수 내림차순 passage id 목록입니다.
    ranked_passages: Vec<u32>,
    /// passage별 점수입니다.
    scores: BTreeMap<u32, PassageScore>,
    /// 전체 발생 횟수입니다.
    ///
    /// 유일한 query term들의 발생 합과 유일한 query phrase들의 비중첩 발생 합을 더한 값입니다.
    total_occurrences: u64,
}

impl LexicalVaultIndex {
    /// global passage id에 해당하는 passage를 반환한다.
    fn passage(&self, passage_id: u32) -> Option<&LexicalPassage> {
        usize::try_from(passage_id)
            .ok()
            .and_then(|index| self.passages.get(index))
    }

    /// file index가 live이고 허용 범위인지 반환한다.
    fn allowed_live_file(&self, allowed: Option<&[bool]>, file_index: usize) -> bool {
        if self.files.get(file_index).is_none_or(|file| file.removed) {
            return false;
        }
        allowed.is_none_or(|flags| flags.get(file_index).copied().unwrap_or(false))
    }

    /// passage 평균 token 수를 반환한다. 계산할 수 없으면 1.0입니다.
    fn average_passage_length(&self) -> f64 {
        if self.live_passages == 0 {
            return 1.0;
        }
        let average = count_to_f64(self.total_passage_tokens) / count_to_f64(self.live_passages);
        if average > 0.0 { average } else { 1.0 }
    }

    /// 검색 요청 `JSON`을 검증해 해석한다.
    fn parse_request(&self, request_json: &str) -> Option<SearchRequest> {
        let value = serde_json::from_str::<JsonValue>(request_json).ok()?;
        let object = value.as_object()?;
        let facets = parse_facets(object)?;
        if facets
            .iter()
            .all(|facet| facet.terms.is_empty() && facet.phrases.is_empty())
        {
            return None;
        }
        let allowed = match parse_allowed_paths(object)? {
            AllowedPaths::Unrestricted => None,
            AllowedPaths::Restricted(paths) => Some(self.allowed_flags(&paths)),
        };
        let limit = parse_limit(object)?;
        Some(SearchRequest {
            facets,
            allowed,
            limit,
        })
    }

    /// 정확한 경로 목록에서 파일별 허용 flag를 만든다.
    fn allowed_flags(&self, paths: &[String]) -> Vec<bool> {
        let mut flags = vec![false; self.files.len()];
        for path in paths {
            if let Some(file_index) = self.path_to_file.get(path.as_str()).copied()
                && let Some(slot) = flags.get_mut(file_index)
            {
                *slot = true;
            }
        }
        flags
    }

    /// 검증한 파일을 색인에 반영한다.
    fn commit_prepared(&mut self, prepared: PreparedFile, slot: CommitSlot) {
        if self.path_to_file.contains_key(&prepared.path) {
            remove_live_file(self, &prepared.path);
        }
        let PreparedFile {
            path,
            title,
            headings,
            tags,
            aliases,
            passages,
            terms,
            token_total,
        } = prepared;
        for passage in passages {
            self.passages.push(LexicalPassage {
                file_index: slot.file_index_u32,
                start_line: passage.start_line,
                end_line: passage.end_line,
                heading: passage.heading,
                text: passage.text,
                token_count: passage.token_count,
            });
        }
        for (term, postings) in terms {
            let entry = self.postings.entry(term.clone()).or_default();
            for posting in postings {
                entry.push(LexicalPosting {
                    passage_id: slot.passage_start.saturating_add(posting.local),
                    tf: posting.tf,
                });
            }
            let counter = self.term_file_counts.entry(term).or_insert(0);
            *counter = counter.saturating_add(1);
        }
        self.files.push(LexicalFile {
            path: path.clone(),
            title,
            headings,
            tags,
            aliases,
            passage_start: slot.passage_start,
            passage_count: slot.passage_count,
            token_total,
            removed: false,
        });
        self.path_to_file.insert(path, slot.file_index);
        self.live_documents = self.live_documents.saturating_add(1);
        self.live_passages = self
            .live_passages
            .saturating_add(u64::from(slot.passage_count));
        self.total_passage_tokens = self.total_passage_tokens.saturating_add(token_total);
    }

    /// query term별 문서·passage·발생 집계를 만든다.
    ///
    /// 발생 수는 허용된 live posting의 `tf` 합이며, 문서 수는 그 term을 가진 허용 live 파일 수입니다.
    fn build_term_inventory(
        &self,
        facets: &[QueryFacet],
        allowed: Option<&[bool]>,
    ) -> BTreeMap<String, TermInventory> {
        let mut inventories: BTreeMap<String, TermInventory> = BTreeMap::new();
        for facet in facets {
            for term in facet.terms.keys() {
                inventories
                    .entry(term.clone())
                    .or_insert_with(|| TermInventory {
                        counts: InventoryCounts::default(),
                        sources: Vec::new(),
                    });
            }
        }
        for (term, inventory) in &mut inventories {
            let Some(postings) = self.postings.get(term) else {
                continue;
            };
            let mut by_file: BTreeMap<usize, u64> = BTreeMap::new();
            for posting in postings {
                let Some(passage) = self.passage(posting.passage_id) else {
                    continue;
                };
                let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                    continue;
                };
                if !self.allowed_live_file(allowed, file_index) {
                    continue;
                }
                inventory.counts.passages = inventory.counts.passages.saturating_add(1);
                inventory.counts.occurrences = inventory
                    .counts
                    .occurrences
                    .saturating_add(u64::from(posting.tf));
                let count = by_file.entry(file_index).or_default();
                *count = count.saturating_add(u64::from(posting.tf));
            }
            inventory.counts.documents = u64::try_from(by_file.len()).unwrap_or(u64::MAX);
            let mut sources = by_file
                .into_iter()
                .filter_map(|(file_index, occurrences)| {
                    let file = self.files.get(file_index)?;
                    Some(TermSourceCount {
                        path: file.path.clone(),
                        occurrences,
                    })
                })
                .collect::<Vec<_>>();
            sources.sort_by(|left, right| {
                right
                    .occurrences
                    .cmp(&left.occurrences)
                    .then_with(|| left.path.cmp(&right.path))
            });
            sources.truncate(MAX_TERM_INVENTORY_SOURCES);
            inventory.sources = sources;
        }
        inventories
    }

    /// facet term의 `BM25` 점수와 coverage 누적을 계산한다.
    fn score_terms(
        &self,
        facets: &[QueryFacet],
        allowed: Option<&[bool]>,
        average_length: f64,
        scores: &mut BTreeMap<u32, PassageScore>,
    ) {
        for (facet_index, facet) in facets.iter().enumerate() {
            for (term, term_weight) in &facet.terms {
                let document_frequency = self.term_file_counts.get(term).copied().unwrap_or(0);
                if document_frequency == 0 {
                    continue;
                }
                let idf = inverse_document_frequency(self.live_documents, document_frequency);
                let Some(postings) = self.postings.get(term) else {
                    continue;
                };
                for posting in postings {
                    let Some(passage) = self.passage(posting.passage_id) else {
                        continue;
                    };
                    let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                        continue;
                    };
                    if !self.allowed_live_file(allowed, file_index) {
                        continue;
                    }
                    let contribution = facet.weight
                        * term_weight
                        * idf
                        * bm25_term_score(posting.tf, passage.token_count, average_length);
                    let entry = scores.entry(posting.passage_id).or_default();
                    entry.score += contribution;
                    record_facet(entry, &facet.id);
                    record_term(entry, term);
                    let accumulation = entry.facet_accums.entry(facet_index).or_default();
                    accumulation.matched_weight += term_weight;
                    accumulation.matched_idf_weight += idf * term_weight;
                }
            }
        }
    }

    /// 허용된 live passage 전체에서 구문 일치를 찾아 점수와 집계를 갱신한다.
    fn score_phrases(
        &self,
        facets: &[QueryFacet],
        allowed: Option<&[bool]>,
        scores: &mut BTreeMap<u32, PassageScore>,
        phrases: &mut [PhraseEntry],
    ) {
        if phrases.is_empty() {
            return;
        }
        for (index, passage) in self.passages.iter().enumerate() {
            let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                continue;
            };
            if !self.allowed_live_file(allowed, file_index) {
                continue;
            }
            let Some(passage_id) = u32::try_from(index).ok() else {
                continue;
            };
            for entry in phrases.iter_mut() {
                if !passage.text.contains(entry.phrase.as_str()) {
                    continue;
                }
                entry.counts.passages = entry.counts.passages.saturating_add(1);
                entry.counts.occurrences = entry
                    .counts
                    .occurrences
                    .saturating_add(count_occurrences(&passage.text, entry.phrase.as_str()));
                if entry.last_file != Some(file_index) {
                    entry.counts.documents = entry.counts.documents.saturating_add(1);
                    entry.last_file = Some(file_index);
                }
                let score_entry = scores.entry(passage_id).or_default();
                for facet_index in &entry.facet_indices {
                    let Some(facet) = facets.get(*facet_index) else {
                        continue;
                    };
                    score_entry.score = PHRASE_MATCH_BONUS.mul_add(facet.weight, score_entry.score);
                    record_facet(score_entry, &facet.id);
                }
                record_phrase(score_entry, &entry.phrase);
            }
        }
    }

    /// 이미 일치한 passage들에 metadata 필드 보너스를 더한다.
    ///
    /// metadata token만으로 passage를 새로 일치시키지 않으며 일치 term·facet 기록도 바꾸지 않는다.
    /// 본문 색인에 없는 term도 metadata에 있으면 `idf` 공식 값으로 보너스를 계산한다.
    fn apply_field_bonus(&self, facets: &[QueryFacet], scores: &mut BTreeMap<u32, PassageScore>) {
        let mut grouped: BTreeMap<usize, Vec<u32>> = BTreeMap::new();
        for passage_id in scores.keys() {
            let Some(passage) = self.passage(*passage_id) else {
                continue;
            };
            let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                continue;
            };
            grouped.entry(file_index).or_default().push(*passage_id);
        }
        for (file_index, matched) in grouped {
            let Some(file) = self.files.get(file_index) else {
                continue;
            };
            let (path, title, headings, tags, aliases) = (
                &file.path,
                &file.title,
                &file.headings,
                &file.tags,
                &file.aliases,
            );
            let metadata = format!("{path}\n{title}\n{headings}\n{tags}\n{aliases}");
            let metadata_tokens = tokenize(&metadata).into_iter().collect::<BTreeSet<_>>();
            for facet in facets {
                for (term, term_weight) in &facet.terms {
                    if !metadata_tokens.contains(term.as_str()) {
                        continue;
                    }
                    let document_frequency = self.term_file_counts.get(term).copied().unwrap_or(0);
                    let idf = inverse_document_frequency(self.live_documents, document_frequency);
                    let bonus = FIELD_BONUS * facet.weight * term_weight * idf;
                    for passage_id in &matched {
                        if let Some(entry) = scores.get_mut(passage_id) {
                            entry.score += bonus;
                        }
                    }
                }
            }
        }
    }

    /// facet별 고유 문서·passage 수와 term 발생 합계를 계산한다.
    ///
    /// facet `occurrences`는 그 facet term들의 term 발생 합이며, 문서·passage는 term 또는 구문으로
    /// 일치한 고유 개수입니다.
    fn facet_inventories(
        &self,
        facets: &[QueryFacet],
        scores: &BTreeMap<u32, PassageScore>,
        term_inventories: &BTreeMap<String, TermInventory>,
    ) -> Vec<InventoryCounts> {
        let mut inventories = facets
            .iter()
            .map(|facet| InventoryCounts {
                documents: 0,
                passages: 0,
                occurrences: facet
                    .terms
                    .keys()
                    .map(|term| {
                        term_inventories
                            .get(term)
                            .map_or(0, |inventory| inventory.counts.occurrences)
                    })
                    .fold(0_u64, u64::saturating_add),
            })
            .collect::<Vec<_>>();
        let mut last_files: Vec<Option<usize>> = vec![None; facets.len()];
        let facet_indices = facets
            .iter()
            .enumerate()
            .map(|(index, facet)| (facet.id.as_str(), index))
            .collect::<BTreeMap<_, _>>();
        for (passage_id, entry) in scores {
            let Some(passage) = self.passage(*passage_id) else {
                continue;
            };
            let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                continue;
            };
            for facet_id in &entry.facets {
                let Some(facet_index) = facet_indices.get(facet_id.as_str()).copied() else {
                    continue;
                };
                let Some(counts) = inventories.get_mut(facet_index) else {
                    continue;
                };
                counts.passages = counts.passages.saturating_add(1);
                let is_new_document = last_files
                    .get(facet_index)
                    .is_some_and(|last| *last != Some(file_index));
                if is_new_document {
                    counts.documents = counts.documents.saturating_add(1);
                    if let Some(slot) = last_files.get_mut(facet_index) {
                        *slot = Some(file_index);
                    }
                }
            }
        }
        inventories
    }

    /// 일치한 passage들을 파일별 문서 집계로 묶는다.
    fn aggregate_documents(&self, scores: &BTreeMap<u32, PassageScore>) -> Vec<DocumentAggregate> {
        let mut aggregates: BTreeMap<usize, DocumentAggregate> = BTreeMap::new();
        for (passage_id, entry) in scores {
            let Some(passage) = self.passage(*passage_id) else {
                continue;
            };
            let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                continue;
            };
            let Some(file) = self.files.get(file_index) else {
                continue;
            };
            match aggregates.entry(file_index) {
                Entry::Vacant(slot) => {
                    slot.insert(DocumentAggregate {
                        path: file.path.clone(),
                        score: entry.score,
                        facets: entry.facets.clone(),
                        passage_count: 1,
                        start_line: passage.start_line,
                        end_line: passage.end_line,
                    });
                }
                Entry::Occupied(mut slot) => {
                    let aggregate = slot.get_mut();
                    aggregate.passage_count = aggregate.passage_count.saturating_add(1);
                    aggregate.facets.extend(entry.facets.iter().cloned());
                    if entry.score.total_cmp(&aggregate.score) == Ordering::Greater {
                        aggregate.score = entry.score;
                        aggregate.start_line = passage.start_line;
                        aggregate.end_line = passage.end_line;
                    }
                }
            }
        }
        let mut documents = aggregates.into_values().collect::<Vec<_>>();
        documents.sort_by(|left, right| {
            right
                .score
                .total_cmp(&left.score)
                .then_with(|| left.path.cmp(&right.path))
        });
        documents
    }

    /// passage를 점수 내림차순·경로/행 오름차순으로 정렬한다.
    fn rank_passages(&self, scores: &BTreeMap<u32, PassageScore>) -> Vec<u32> {
        let mut ranked = scores.keys().copied().collect::<Vec<_>>();
        ranked.sort_by(|left, right| self.compare_passages(scores, *left, *right));
        ranked
    }

    /// 두 passage의 정렬 순서를 비교한다.
    fn compare_passages(
        &self,
        scores: &BTreeMap<u32, PassageScore>,
        left: u32,
        right: u32,
    ) -> Ordering {
        let left_score = scores.get(&left).map_or(0.0, |entry| entry.score);
        let right_score = scores.get(&right).map_or(0.0, |entry| entry.score);
        let score_order = right_score.total_cmp(&left_score);
        if score_order != Ordering::Equal {
            return score_order;
        }
        self.passage_position(left)
            .cmp(&self.passage_position(right))
    }

    /// 정렬 비교용 `(경로, 시작 행, 종료 행)`을 반환한다.
    fn passage_position(&self, passage_id: u32) -> (&str, u32, u32) {
        let Some(passage) = self.passage(passage_id) else {
            return ("", u32::MAX, u32::MAX);
        };
        let Some(file) = usize::try_from(passage.file_index)
            .ok()
            .and_then(|index| self.files.get(index))
        else {
            return ("", passage.start_line, passage.end_line);
        };
        (file.path.as_str(), passage.start_line, passage.end_line)
    }

    /// 점수 상위 passage들을 응답 `JSON` 배열로 만든다.
    fn passages_json(&self, limit: u32, results: &SearchResults) -> JsonValue {
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        let mut items = Vec::new();
        for passage_id in results.ranked_passages.iter().take(limit) {
            let Some(entry) = results.scores.get(passage_id) else {
                continue;
            };
            let Some(passage) = self.passage(*passage_id) else {
                continue;
            };
            let Some(file_index) = usize::try_from(passage.file_index).ok() else {
                continue;
            };
            let Some(file) = self.files.get(file_index) else {
                continue;
            };
            let mut object = JsonMap::new();
            object.insert("path".to_owned(), JsonValue::String(file.path.clone()));
            object.insert("startLine".to_owned(), u32_json(passage.start_line));
            object.insert("endLine".to_owned(), u32_json(passage.end_line));
            object.insert(
                "heading".to_owned(),
                JsonValue::String(passage.heading.clone()),
            );
            object.insert("score".to_owned(), json_number(entry.score));
            object.insert("facets".to_owned(), string_set_json(&entry.facets));
            object.insert(
                "matchedTerms".to_owned(),
                string_set_json(&entry.matched_terms),
            );
            object.insert(
                "phraseMatches".to_owned(),
                string_set_json(&entry.matched_phrases),
            );
            object.insert(
                "preview".to_owned(),
                JsonValue::String(passage.text.chars().take(PREVIEW_CHARS).collect::<String>()),
            );
            items.push(JsonValue::Object(object));
        }
        JsonValue::Array(items)
    }

    /// 검색 결과를 응답 `JSON` 문자열로 만든다.
    fn serialize_results(
        &self,
        request: &SearchRequest,
        results: &SearchResults,
    ) -> Option<String> {
        let mut root = JsonMap::new();
        root.insert("version".to_owned(), u32_json(RESPONSE_VERSION));
        root.insert(
            "tokenizerVersion".to_owned(),
            u32_json(self.tokenizer_version),
        );
        root.insert("inventory".to_owned(), inventory_json(request, results));
        root.insert("documents".to_owned(), documents_json(&results.documents));
        root.insert(
            "passages".to_owned(),
            self.passages_json(request.limit, results),
        );
        serde_json::to_string(&JsonValue::Object(root)).ok()
    }

    /// 검색 요청 전체를 실행한다.
    fn run_search(&self, request: &SearchRequest) -> Option<String> {
        let allowed = request.allowed.as_deref();
        let term_inventories = self.build_term_inventory(&request.facets, allowed);
        let average_length = self.average_passage_length();
        let mut scores: BTreeMap<u32, PassageScore> = BTreeMap::new();
        self.score_terms(&request.facets, allowed, average_length, &mut scores);
        apply_facet_coverage(&request.facets, &mut scores);
        let mut phrases = phrase_entries(&request.facets);
        self.score_phrases(&request.facets, allowed, &mut scores, &mut phrases);
        self.apply_field_bonus(&request.facets, &mut scores);
        let facet_inventories = self.facet_inventories(&request.facets, &scores, &term_inventories);
        let documents = self.aggregate_documents(&scores);
        let ranked_passages = self.rank_passages(&scores);
        let total_occurrences = term_inventories
            .values()
            .fold(0_u64, |sum, inventory| {
                sum.saturating_add(inventory.counts.occurrences)
            })
            .saturating_add(phrases.iter().fold(0_u64, |sum, entry| {
                sum.saturating_add(entry.counts.occurrences)
            }));
        let results = SearchResults {
            term_inventories,
            phrases,
            facet_inventories,
            documents,
            ranked_passages,
            scores,
            total_occurrences,
        };
        self.serialize_results(request, &results)
    }
}

/// 유한한 `f64`를 `JSON` number로 만든다. 유한하지 않으면 0으로 닫는다.
fn json_number(value: f64) -> JsonValue {
    let number = JsonNumber::from_f64(value).unwrap_or_else(|| JsonNumber::from(0));
    JsonValue::Number(number)
}

/// `u64`를 `JSON` number로 만든다.
fn count_json(value: u64) -> JsonValue {
    JsonValue::Number(JsonNumber::from(value))
}

/// `u32`를 `JSON` number로 만든다.
fn u32_json(value: u32) -> JsonValue {
    count_json(u64::from(value))
}

/// `usize`를 `JSON` number로 만든다. 범위를 넘으면 `u64::MAX`로 닫는다.
fn usize_json(value: usize) -> JsonValue {
    count_json(u64::try_from(value).unwrap_or(u64::MAX))
}

/// 정렬된 문자열 집합을 `JSON` 배열로 만든다.
fn string_set_json(values: &BTreeSet<String>) -> JsonValue {
    JsonValue::Array(values.iter().cloned().map(JsonValue::String).collect())
}

/// 집계 하나를 label이 붙은 `JSON` object로 만든다.
fn labeled_inventory_json(key: &str, label: &str, counts: InventoryCounts) -> JsonValue {
    let mut object = JsonMap::new();
    object.insert(key.to_owned(), JsonValue::String(label.to_owned()));
    object.insert("documents".to_owned(), count_json(counts.documents));
    object.insert("passages".to_owned(), count_json(counts.passages));
    object.insert("occurrences".to_owned(), count_json(counts.occurrences));
    JsonValue::Object(object)
}

/// 응답 `inventory` object를 만든다.
fn inventory_json(request: &SearchRequest, results: &SearchResults) -> JsonValue {
    let mut inventory = JsonMap::new();
    inventory.insert("documents".to_owned(), usize_json(results.documents.len()));
    inventory.insert("passages".to_owned(), usize_json(results.scores.len()));
    inventory.insert(
        "occurrences".to_owned(),
        count_json(results.total_occurrences),
    );
    let terms = results
        .term_inventories
        .iter()
        .map(|(term, inventory)| {
            let mut object = JsonMap::new();
            object.insert("term".to_owned(), JsonValue::String(term.clone()));
            object.insert(
                "documents".to_owned(),
                count_json(inventory.counts.documents),
            );
            object.insert("passages".to_owned(), count_json(inventory.counts.passages));
            object.insert(
                "occurrences".to_owned(),
                count_json(inventory.counts.occurrences),
            );
            object.insert(
                "sources".to_owned(),
                JsonValue::Array(
                    inventory
                        .sources
                        .iter()
                        .map(|source| {
                            json!({"path": source.path.as_str(), "occurrences": source.occurrences})
                        })
                        .collect(),
                ),
            );
            JsonValue::Object(object)
        })
        .collect::<Vec<_>>();
    inventory.insert("terms".to_owned(), JsonValue::Array(terms));
    let phrases = results
        .phrases
        .iter()
        .map(|entry| labeled_inventory_json("phrase", &entry.phrase, entry.counts))
        .collect::<Vec<_>>();
    inventory.insert("phrases".to_owned(), JsonValue::Array(phrases));
    let facets = request
        .facets
        .iter()
        .zip(results.facet_inventories.iter())
        .map(|(facet, counts)| labeled_inventory_json("id", &facet.id, *counts))
        .collect::<Vec<_>>();
    inventory.insert("facets".to_owned(), JsonValue::Array(facets));
    JsonValue::Object(inventory)
}

/// 문서 집계 목록을 `JSON` 배열로 만든다.
fn documents_json(documents: &[DocumentAggregate]) -> JsonValue {
    let items = documents
        .iter()
        .map(|document| {
            let mut object = JsonMap::new();
            object.insert("path".to_owned(), JsonValue::String(document.path.clone()));
            object.insert("score".to_owned(), json_number(document.score));
            object.insert("facets".to_owned(), string_set_json(&document.facets));
            object.insert("passageCount".to_owned(), u32_json(document.passage_count));
            object.insert("startLine".to_owned(), u32_json(document.start_line));
            object.insert("endLine".to_owned(), u32_json(document.end_line));
            JsonValue::Object(object)
        })
        .collect::<Vec<_>>();
    JsonValue::Array(items)
}

#[cfg(test)]
mod tests {
    //! `LexicalVaultIndex` 단위 테스트입니다.

    use super::*;
    use serde_json::json;

    #[test]
    fn inventory_caps_term_sources_without_truncating_document_counts() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        for number in 0..12 {
            let path = format!("synthetic/doc-{number:02}.md");
            let bytes = index.add_file_text_json(&path, "alpha alpha", "", 2000);
            assert_ne!(bytes.len(), 0);
        }
        let response = search(
            &index,
            &json!({"facets":[{"id":"question","terms":[{"term":"alpha"}]}]}),
        );
        let term = response
            .pointer("/inventory/terms/0")
            .cloned()
            .unwrap_or(JsonValue::Null);
        assert_eq!(term.get("documents"), Some(&json!(12)));
        assert_eq!(term.get("occurrences"), Some(&json!(24)));
        assert_eq!(
            term.get("sources")
                .and_then(JsonValue::as_array)
                .map(Vec::len),
            Some(MAX_TERM_INVENTORY_SOURCES)
        );
    }

    #[test]
    fn query_expansion_validation_bounds_terms_and_rejects_unknown_facets() {
        let facets = json!(["question", "subject-0"]).to_string();
        let response = json!({
            "facets": [
                {"id":"unknown","terms":["ignored"]},
                {"id":"question","terms":[" alpha ","alpha",""," beta ","x".repeat(81),"gamma"],"translations":["delta"]},
                {"id":"subject-0","terms":["a","b","c","d","e","f","g","h","i","j"]}
            ]
        })
        .to_string();
        let validated = plan_query_expansion_json(&facets, &response);
        let parsed = parse_wire(&validated);
        assert_eq!(
            at(&parsed, "/facets/0"),
            &json!({"id":"question","terms":["alpha","beta","gamma","delta"]})
        );
        assert_eq!(
            at(&parsed, "/facets/1/terms").as_array().map(Vec::len),
            Some(8)
        );
        assert_eq!(at(&parsed, "/facets").as_array().map(Vec::len), Some(2));
        let flat = parse_wire(&plan_query_expansion_json(
            &facets,
            r#"{"terms":["one","two"]}"#,
        ));
        assert_eq!(
            at(&flat, "/facets/0"),
            &json!({"id":"question","terms":["one","two"]})
        );
        assert_eq!(plan_query_expansion_json(&facets, "not-json"), "");
        assert_eq!(
            plan_query_expansion_json(
                r#"["question","subject-0","subject-1","subject-2"]"#,
                &response
            ),
            ""
        );
        assert_eq!(
            plan_query_expansion_json(&facets, r#"{"facets":[{"id":"unknown","terms":["x"]}]}"#),
            ""
        );
    }

    /// 응답 `JSON` 문자열을 assertion 가능한 value로 parse한다.
    fn parse_wire(wire: &str) -> JsonValue {
        let parsed = serde_json::from_str::<JsonValue>(wire);
        assert!(parsed.is_ok(), "합성 응답은 JSON이어야 합니다");
        parsed.unwrap_or(JsonValue::Null)
    }

    /// `JSON` pointer 값을 null fallback으로 읽는다.
    fn at<'a>(value: &'a JsonValue, pointer: &str) -> &'a JsonValue {
        value.pointer(pointer).unwrap_or(&JsonValue::Null)
    }

    /// 요청 value를 실행해 응답 value를 반환한다.
    fn search(index: &LexicalVaultIndex, request: &JsonValue) -> JsonValue {
        parse_wire(&index.search_json(&request.to_string()))
    }

    /// 문서 결과의 경로 목록을 반환한다.
    fn document_paths(response: &JsonValue) -> Vec<String> {
        response
            .get("documents")
            .and_then(JsonValue::as_array)
            .map_or_else(Vec::new, |documents| {
                documents
                    .iter()
                    .filter_map(|document| {
                        document
                            .get("path")
                            .and_then(JsonValue::as_str)
                            .map(str::to_owned)
                    })
                    .collect()
            })
    }

    /// 색인 passage 하나의 `(시작 행, 종료 행, heading)`을 반환한다.
    fn passage_span(index: &LexicalVaultIndex, position: usize) -> (u32, u32, String) {
        let Some(passage) = index.passages.get(position) else {
            return (0, 0, String::new());
        };
        (
            passage.start_line,
            passage.end_line,
            passage.heading.clone(),
        )
    }

    /// 색인 passage 하나의 정규화 본문을 반환한다.
    fn passage_text(index: &LexicalVaultIndex, position: usize) -> &str {
        index
            .passages
            .get(position)
            .map_or("", |passage| passage.text.as_str())
    }

    /// 새 색인을 만들고 파일 하나를 추가한다.
    fn index_with_file(path: &str, text: &str, metadata: &str) -> LexicalVaultIndex {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes = index.add_file_text_json(path, text, metadata, 2000);
        assert!(!bytes.is_empty(), "합성 파일을 색인해야 합니다: {path}");
        index
    }

    /// 합성 prepared wire를 조립한다. 실패하면 `None`입니다.
    fn build_prepared_wire(passage_count: u32, terms: &[(&str, u32, u32)]) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        put(&mut out, MAGIC)?;
        put_number(&mut out, crate::TOKENIZER_VERSION)?;
        for value in ["a.md", "", "", "", ""] {
            put_string(&mut out, value)?;
        }
        put_number(&mut out, passage_count)?;
        for _ in 0..passage_count {
            put_number(&mut out, 1)?;
            put_number(&mut out, 1)?;
            put_number(&mut out, 1)?;
            put_string(&mut out, "")?;
            put_string(&mut out, "alpha")?;
        }
        put_number(&mut out, u32::try_from(terms.len()).ok()?)?;
        for (term, local, tf) in terms {
            put_string(&mut out, term)?;
            put_number(&mut out, 1)?;
            put_number(&mut out, *local)?;
            put_number(&mut out, *tf)?;
        }
        let checksum = fnv1a32(&out);
        put(&mut out, &checksum.to_le_bytes())?;
        Some(out)
    }

    /// 합성 prepared wire를 조립하고 assertion으로 확인한다.
    fn prepared_wire(passage_count: u32, terms: &[(&str, u32, u32)]) -> Vec<u8> {
        let wire = build_prepared_wire(passage_count, terms);
        assert!(wire.is_some(), "합성 prepared wire를 조립해야 합니다");
        wire.unwrap_or_default()
    }

    /// heading·빈 줄·code fence 경계와 heading 상속을 검증합니다.
    #[test]
    fn passage_split_respects_headings_blank_lines_and_code_fences() {
        let long_a = "alpha ".repeat(70);
        let text = [
            "# Title",
            &long_a,
            "",
            "second paragraph",
            "## Sub ##",
            "gamma delta",
            "",
            "```rust",
            "let value = 1;",
            "",
            "# not a heading",
            "```",
            "after fence",
        ]
        .join("\n");
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes = index.add_file_text_json("split.md", &text, "", 2000);
        assert!(!bytes.is_empty(), "합성 문서를 색인해야 합니다");
        assert_eq!(
            index.passages.len(),
            3,
            "heading·충분히 누적된 빈 줄·fence 경계별 passage 수"
        );
        assert_eq!(
            passage_span(&index, 0),
            (1, 2, "Title".to_owned()),
            "첫 heading passage는 1-2행입니다"
        );
        assert_eq!(
            passage_span(&index, 1),
            (4, 4, "Title".to_owned()),
            "빈 줄 뒤 passage는 heading을 상속합니다"
        );
        assert_eq!(
            passage_span(&index, 2),
            (5, 13, "Sub".to_owned()),
            "짧은 빈 줄은 합치고 fence 안 heading은 경계로 쓰지 않습니다"
        );
        assert_eq!(
            passage_text(&index, 0),
            format!("# title\n{long_a}"),
            "본문은 NFKC와 소문자로 저장됩니다"
        );
        assert!(
            passage_text(&index, 2).contains("# not a heading"),
            "fence 안 heading은 경계로 쓰지 않습니다"
        );
    }

    /// 한도를 넘는 단일 행은 쪼개지 않고 자기 passage가 됩니다.
    #[test]
    fn passage_split_keeps_long_line_as_own_passage() {
        let huge = "x".repeat(400);
        let text = format!("short line\n{huge}\nnext line");
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes = index.add_file_text_json("long.md", &text, "", 256);
        assert!(!bytes.is_empty(), "긴 행 문서를 색인해야 합니다");
        assert_eq!(index.passages.len(), 3, "긴 행은 별도 passage입니다");
        assert_eq!(
            passage_span(&index, 0),
            (1, 1, String::new()),
            "첫 행 passage"
        );
        assert_eq!(
            passage_span(&index, 1),
            (2, 2, String::new()),
            "긴 행 단독 passage"
        );
        assert_eq!(
            passage_span(&index, 2),
            (3, 3, String::new()),
            "마지막 행 passage"
        );
        assert_eq!(passage_text(&index, 1), huge, "한 행은 잘리지 않습니다");
    }

    /// 한국어 n-gram term과 `NFKC`·소문자 구문 일치를 검증합니다.
    #[test]
    fn korean_tokens_and_nfkc_phrases_match() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes =
            index.add_file_text_json("ko.md", "# 한국어\n\n도서관사서 도서관사서", "", 2000);
        assert!(!bytes.is_empty(), "한국어 문서를 색인해야 합니다");
        let wide = index.add_file_text_json("wide.md", "ＡＢＣ Ｄéf", "", 2000);
        assert!(!wide.is_empty(), "전각 문서를 색인해야 합니다");
        let tokens = tokenize("도서관사서");
        assert!(
            tokens.len() > 1,
            "한국어 단어는 여러 n-gram 토큰으로 확장됩니다"
        );
        let term = tokens.first().cloned().unwrap_or_default();
        assert!(!term.is_empty(), "첫 토큰이 있어야 합니다");
        let response = search(
            &index,
            &json!({"facets":[{"id":"f0","terms":[{"term":term}]}]}),
        );
        assert_eq!(
            at(&response, "/documents/0/path"),
            &json!("ko.md"),
            "한국어 term 문서"
        );
        assert_eq!(
            at(&response, "/inventory/documents"),
            &json!(1),
            "한국어 term 문서 수"
        );
        assert_eq!(
            at(&response, "/inventory/terms/0/term").as_str(),
            Some(term.as_str()),
            "term 집계 유지"
        );
        assert_eq!(
            at(&response, "/inventory/terms/0/occurrences"),
            &json!(2),
            "한국어 term 발생 수"
        );
        let phrase_response = search(
            &index,
            &json!({"facets":[{"id":"ph","phrases":["ＡＢＣ\u{3000}ＤÉF"]}]}),
        );
        assert_eq!(
            at(&phrase_response, "/documents/0/path"),
            &json!("wide.md"),
            "NFKC·소문자 구문 일치"
        );
        assert_eq!(
            at(&phrase_response, "/passages/0/phraseMatches"),
            &json!(["abc déf"]),
            "정규화된 구문 기록"
        );
        assert_eq!(
            at(&phrase_response, "/passages/0/matchedTerms"),
            &json!([]),
            "구문만으로는 term을 만들지 않습니다"
        );
    }

    /// metadata 필드 일치가 body-only보다 높고 삽입 순서와 무관하게 결정적입니다.
    #[test]
    fn search_ranks_field_matches_and_is_deterministic() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        for (path, text, metadata) in [
            ("a.md", "alpha beta", ""),
            ("beta-note.md", "alpha beta", ""),
            ("titled.md", "alpha beta", r#"{"title":"beta"}"#),
        ] {
            let bytes = index.add_file_text_json(path, text, metadata, 2000);
            assert!(!bytes.is_empty(), "합성 파일을 색인해야 합니다: {path}");
        }
        let mut reversed = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        for (path, text, metadata) in [
            ("titled.md", "alpha beta", r#"{"title":"beta"}"#),
            ("beta-note.md", "alpha beta", ""),
            ("a.md", "alpha beta", ""),
        ] {
            let bytes = reversed.add_file_text_json(path, text, metadata, 2000);
            assert!(!bytes.is_empty(), "역순 색인도 성공해야 합니다: {path}");
        }
        let request = json!({"facets":[{"id":"f0","terms":[{"term":"beta"}]}]});
        let response = search(&index, &request);
        assert_eq!(
            document_paths(&response),
            vec![
                "beta-note.md".to_owned(),
                "titled.md".to_owned(),
                "a.md".to_owned()
            ],
            "path/title 일치 문서가 body-only보다 먼저입니다"
        );
        let best = at(&response, "/documents/0/score")
            .as_f64()
            .unwrap_or_default();
        let tied = at(&response, "/documents/1/score")
            .as_f64()
            .unwrap_or_default();
        let body_only = at(&response, "/documents/2/score")
            .as_f64()
            .unwrap_or_default();
        assert!(
            (best - tied).abs() < 1e-12,
            "path와 title 보너스는 같습니다"
        );
        assert!(best > body_only, "metadata 보너스가 body-only보다 높습니다");
        let wire = index.search_json(&request.to_string());
        assert_eq!(
            wire,
            index.search_json(&request.to_string()),
            "반복 검색은 같습니다"
        );
        assert_eq!(
            wire,
            reversed.search_json(&request.to_string()),
            "삽입 순서가 달라도 결과가 같아야 합니다"
        );
    }

    /// facet coverage 공식과 확장 term 기본 weight 0.6을 검증합니다.
    #[test]
    fn facet_coverage_and_expanded_default_weight() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes = index.add_file_text_json("q.md", "alpha beta gamma", "", 2000);
        assert!(!bytes.is_empty(), "coverage fixture를 색인해야 합니다");
        let request = json!({
            "facets":[{"id":"f0","weight":1.0,"terms":[
                {"term":"alpha","weight":1.0},
                {"term":"beta","weight":0.5}
            ]}]
        });
        let response = search(&index, &request);
        let expected = 1.725_f64 * (4.0_f64 / 3.0).ln();
        let actual = at(&response, "/passages/0/score")
            .as_f64()
            .unwrap_or_default();
        assert!(
            (actual - expected).abs() < 1e-9,
            "coverage 보너스를 포함한 점수: {actual} != {expected}"
        );
        let expanded_index = index_with_file("e.md", "beta", "");
        let expanded = expanded_index
            .search_json(r#"{"facets":[{"id":"f0","terms":[{"term":"beta","expanded":true}]}]}"#);
        let explicit = expanded_index
            .search_json(r#"{"facets":[{"id":"f0","terms":[{"term":"beta","weight":0.6}]}]}"#);
        assert!(!expanded.is_empty(), "expanded 요청은 유효해야 합니다");
        assert_eq!(
            expanded, explicit,
            "expanded term의 기본 weight는 0.6입니다"
        );
        let plain =
            expanded_index.search_json(r#"{"facets":[{"id":"f0","terms":[{"term":"beta"}]}]}"#);
        let expanded_score = at(&parse_wire(&expanded), "/passages/0/score")
            .as_f64()
            .unwrap_or_default();
        let plain_score = at(&parse_wire(&plain), "/passages/0/score")
            .as_f64()
            .unwrap_or_default();
        assert!(
            plain_score > expanded_score,
            "기본 weight 1.0이 0.6보다 큽니다"
        );
    }

    /// alpha를 공유하는 세 파일 fixture 색인을 만든다.
    fn alpha_three_file_index() -> LexicalVaultIndex {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        for (path, text) in [
            ("a.md", "alpha beta"),
            ("folder/b.md", "alpha gamma"),
            ("c.md", "alpha delta"),
        ] {
            let bytes = index.add_file_text_json(path, text, "", 2000);
            assert!(!bytes.is_empty(), "합성 파일을 색인해야 합니다: {path}");
        }
        index
    }

    /// allowedPaths가 정확한 경로 집합으로만 검색 범위를 제한하는지 검증합니다.
    #[test]
    fn allowed_paths_scope_filtering() {
        let index = alpha_three_file_index();
        let all = search(
            &index,
            &json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}]}),
        );
        assert_eq!(document_paths(&all).len(), 3, "전체 범위는 세 문서입니다");
        let empty = search(
            &index,
            &json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}],"allowedPaths":[]}),
        );
        assert!(
            document_paths(&empty).is_empty(),
            "빈 allowedPaths는 빈 범위입니다"
        );
        assert_eq!(
            at(&empty, "/inventory/terms/0/occurrences"),
            &json!(0),
            "빈 범위는 발생 집계도 0입니다"
        );
        let unknown = search(
            &index,
            &json!({
                "facets":[{"id":"f0","terms":[{"term":"alpha"}]}],
                "allowedPaths":["missing.md","folder/"]
            }),
        );
        assert!(
            document_paths(&unknown).is_empty(),
            "정확한 경로가 아닌 값은 무시합니다"
        );
        let scoped = search(
            &index,
            &json!({
                "facets":[{"id":"f0","terms":[{"term":"alpha"}]}],
                "allowedPaths":["folder/b.md","missing.md"]
            }),
        );
        assert_eq!(
            document_paths(&scoped),
            vec!["folder/b.md".to_owned()],
            "허용 경로만 남습니다"
        );
        let unrestricted = search(
            &index,
            &json!({
                "facets":[{"id":"f0","terms":[{"term":"alpha"}]}],
                "allowedPaths":null
            }),
        );
        assert_eq!(
            document_paths(&unrestricted).len(),
            3,
            "null은 전체 허용입니다"
        );
    }

    /// 삭제가 결과·집계에서 빠지고 같은 경로 교체가 중복을 만들지 않는지 검증합니다.
    #[test]
    fn removal_and_replace_update_inventory() {
        let mut index = alpha_three_file_index();
        assert!(index.remove_source("c.md"), "live 파일을 제거해야 합니다");
        assert!(
            !index.remove_source("c.md"),
            "이미 제거된 파일은 false입니다"
        );
        assert_eq!(index.total_documents(), 2, "제거 후 live 문서 수");
        assert_eq!(index.total_passages(), 2, "제거 후 live passage 수");
        let removed = search(
            &index,
            &json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}]}),
        );
        assert_eq!(
            document_paths(&removed),
            vec!["a.md".to_owned(), "folder/b.md".to_owned()],
            "제거된 문서는 결과에서 빠집니다"
        );
        assert_eq!(
            at(&removed, "/inventory/documents"),
            &json!(2),
            "제거 문서는 집계에서 빠집니다"
        );
        assert_eq!(
            at(&removed, "/inventory/terms/0/occurrences"),
            &json!(2),
            "제거된 문서의 발생은 집계에서 빠집니다"
        );
        let replaced = index.add_file_text_json("a.md", "alpha alpha", "", 2000);
        assert!(!replaced.is_empty(), "같은 경로 교체도 성공해야 합니다");
        assert_eq!(
            index.total_documents(),
            2,
            "교체는 문서 수를 늘리지 않습니다"
        );
        assert_eq!(
            index.total_passages(),
            2,
            "교체는 passage 수를 늘리지 않습니다"
        );
        let after_replace = search(
            &index,
            &json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}]}),
        );
        assert_eq!(
            document_paths(&after_replace),
            vec!["a.md".to_owned(), "folder/b.md".to_owned()],
            "교체 후에도 문서가 중복되지 않습니다"
        );
        assert_eq!(
            at(&after_replace, "/inventory/terms/0/occurrences"),
            &json!(3),
            "교체된 본문만 집계합니다"
        );
        let passages = after_replace.get("passages").and_then(JsonValue::as_array);
        assert_eq!(
            passages.map(Vec::len),
            Some(2),
            "교체 후 passage가 중복되지 않습니다"
        );
        let a_passages = passages.map_or(0, |items| {
            items
                .iter()
                .filter(|item| item.get("path").and_then(JsonValue::as_str) == Some("a.md"))
                .count()
        });
        assert_eq!(a_passages, 1, "a.md passage는 하나만 남습니다");
    }

    /// term·facet별 inventory 총계를 검증합니다.
    #[test]
    fn inventory_totals_terms_and_facets() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let first = index.add_file_text_json("one.md", "alpha beta alpha", "", 2000);
        let second = index.add_file_text_json("two.md", "alpha gamma", "", 2000);
        assert!(
            !first.is_empty() && !second.is_empty(),
            "inventory fixture를 색인해야 합니다"
        );
        let request = json!({"facets":[
            {"id":"f0","terms":[{"term":"alpha"},{"term":"beta"}]},
            {"id":"f1","terms":[{"term":"gamma"}]}
        ]});
        let response = search(&index, &request);
        assert_eq!(
            at(&response, "/inventory/documents"),
            &json!(2),
            "고유 문서 수"
        );
        assert_eq!(
            at(&response, "/inventory/passages"),
            &json!(2),
            "고유 passage 수"
        );
        assert_eq!(
            at(&response, "/inventory/occurrences"),
            &json!(5),
            "전체 발생 수"
        );
        assert_eq!(
            at(&response, "/inventory/terms"),
            &json!([
                {"term":"alpha","documents":2,"passages":2,"occurrences":3,"sources":[{"path":"one.md","occurrences":2},{"path":"two.md","occurrences":1}]},
                {"term":"beta","documents":1,"passages":1,"occurrences":1,"sources":[{"path":"one.md","occurrences":1}]},
                {"term":"gamma","documents":1,"passages":1,"occurrences":1,"sources":[{"path":"two.md","occurrences":1}]}
            ]),
            "term 집계는 term 문자열 순서이고 문서 출처를 포함합니다"
        );
        assert_eq!(
            at(&response, "/inventory/facets"),
            &json!([
                {"id":"f0","documents":2,"passages":2,"occurrences":4},
                {"id":"f1","documents":1,"passages":1,"occurrences":1}
            ]),
            "facet 집계는 요청 순서이고 발생은 facet term 합입니다"
        );
        assert_eq!(at(&response, "/inventory/phrases"), &json!([]), "구문 없음");
        assert_eq!(at(&response, "/version"), &json!(1), "응답 version");
        assert_eq!(
            at(&response, "/tokenizerVersion"),
            &json!(crate::TOKENIZER_VERSION),
            "tokenizer version"
        );
    }

    /// prepared 왕복에 쓸 두 파일 원본 색인과 bytes를 만든다.
    fn round_trip_fixture() -> (LexicalVaultIndex, Vec<u8>, Vec<u8>) {
        let mut source_index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let first = source_index.add_file_text_json(
            "one.md",
            "# Head\nalpha beta\n\ngamma alpha",
            r#"{"title":"Alpha","headings":["Head"],"tags":"tag","aliases":["alias"]}"#,
            2000,
        );
        let second = source_index.add_file_text_json("ko.md", "도서관사서 한국어", "", 2000);
        assert!(
            !first.is_empty() && !second.is_empty(),
            "원본 색인 bytes가 필요합니다"
        );
        (source_index, first, second)
    }

    /// prepared bytes 왕복이 같은 검색 결과를 만드는지 검증합니다.
    #[test]
    fn prepared_bytes_round_trip_matches_search() {
        let (source_index, first, second) = round_trip_fixture();
        let mut restored_index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        assert!(
            restored_index.add_prepared_file_bytes(&first),
            "첫 파일 복원"
        );
        assert!(
            restored_index.add_prepared_file_bytes(&second),
            "둘째 파일 복원"
        );
        assert!(
            restored_index.add_prepared_file_bytes(&first),
            "같은 경로 재적용도 성공해야 합니다"
        );
        assert_eq!(
            restored_index.total_documents(),
            2,
            "prepared 교체는 문서 수를 늘리지 않습니다"
        );
        let requests = [
            json!({"facets":[{"id":"f0","terms":[{"term":"alpha"},{"term":"beta"}]}]}).to_string(),
            json!({"facets":[{"id":"f0","phrases":["alpha beta"]}]}).to_string(),
            json!({"facets":[{"id":"f0","terms":[{"term":"gamma"}],"phrases":["한국어"]}]})
                .to_string(),
        ];
        for request in &requests {
            let original = source_index.search_json(request);
            assert!(
                !original.is_empty(),
                "원본 검색은 유효해야 합니다: {request}"
            );
            assert_eq!(
                original,
                restored_index.search_json(request),
                "복원 검색이 같아야 합니다: {request}"
            );
        }
        assert_eq!(
            source_index.total_documents(),
            restored_index.total_documents(),
            "문서 수"
        );
        assert_eq!(
            source_index.total_passages(),
            restored_index.total_passages(),
            "passage 수"
        );
    }

    /// 손상·비정렬·범위 밖 prepared wire가 색인을 바꾸지 않고 거절되는지 검증합니다.
    #[test]
    fn prepared_corruption_is_rejected_without_mutation() {
        let (mut index, first, _) = round_trip_fixture();
        let request =
            json!({"facets":[{"id":"f0","terms":[{"term":"alpha"},{"term":"beta"}]}]}).to_string();
        let before = index.search_json(&request);
        assert!(!before.is_empty(), "원본 검색은 유효해야 합니다");
        let documents_before = index.total_documents();
        let passages_before = index.total_passages();
        let mut bad_magic = first.clone();
        if let Some(byte) = bad_magic.first_mut() {
            *byte ^= 0x01;
        }
        assert!(
            !index.add_prepared_file_bytes(&bad_magic),
            "magic 불일치 거절"
        );
        let mut bad_checksum = first.clone();
        if let Some(byte) = bad_checksum.last_mut() {
            *byte ^= 0x01;
        }
        assert!(
            !index.add_prepared_file_bytes(&bad_checksum),
            "checksum 불일치 거절"
        );
        let truncated = first
            .get(..first.len().saturating_sub(1))
            .unwrap_or_default();
        assert!(!index.add_prepared_file_bytes(truncated), "잘린 wire 거절");
        let mut trailing = first.clone();
        trailing.push(0);
        assert!(!index.add_prepared_file_bytes(&trailing), "꼬리 byte 거절");
        assert!(
            !index.add_prepared_file_bytes(&prepared_wire(1, &[("beta", 0, 1), ("alpha", 0, 1)])),
            "정렬되지 않은 term 거절"
        );
        assert!(
            !index.add_prepared_file_bytes(&prepared_wire(1, &[("alpha", 1, 1)])),
            "범위 밖 local passage 거절"
        );
        assert_eq!(
            index.total_documents(),
            documents_before,
            "거절된 wire는 색인을 바꾸지 않습니다"
        );
        assert_eq!(
            index.total_passages(),
            passages_before,
            "거절된 wire는 passage를 바꾸지 않습니다"
        );
        assert_eq!(
            index.search_json(&request),
            before,
            "거절 후 검색 결과가 같습니다"
        );
        let mut wrong_version = LexicalVaultIndex::new(crate::TOKENIZER_VERSION.saturating_add(1));
        assert!(
            !wrong_version.add_prepared_file_bytes(&first),
            "tokenizer version 불일치 거절"
        );
        assert_eq!(
            wrong_version.total_documents(),
            0,
            "version 불일치 후 빈 색인 유지"
        );
        let valid_wire = prepared_wire(1, &[("alpha", 0, 1)]);
        let mut synthetic_index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        assert!(
            synthetic_index.add_prepared_file_bytes(&valid_wire),
            "합성 wire 수용"
        );
        assert_eq!(synthetic_index.total_documents(), 1, "합성 wire 문서 수");
    }

    /// 잘못된 요청과 빈 파일 처리를 검증합니다.
    #[test]
    fn invalid_requests_and_empty_file_are_handled() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let empty_bytes = index.add_file_text_json("empty.md", "", "", 2000);
        assert!(
            !empty_bytes.is_empty(),
            "빈 파일도 prepared bytes를 만듭니다"
        );
        assert_eq!(index.total_documents(), 1, "빈 파일은 live 문서입니다");
        assert_eq!(index.total_passages(), 0, "빈 파일은 passage가 없습니다");
        assert_eq!(
            index.tokenizer_version(),
            crate::TOKENIZER_VERSION,
            "tokenizer version"
        );
        let empty_search = index
            .search_json(&json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}]}).to_string());
        assert!(!empty_search.is_empty(), "유효한 요청은 빈 결과 JSON입니다");
        let parsed = parse_wire(&empty_search);
        assert_eq!(at(&parsed, "/documents"), &json!([]), "문서 없음");
        assert_eq!(at(&parsed, "/passages"), &json!([]), "passage 없음");
        assert_eq!(at(&parsed, "/inventory/documents"), &json!(0), "집계 없음");
        for invalid in [
            "",
            "not json",
            "[]",
            "{}",
            r#"{"facets":[]}"#,
            r#"{"facets":[{"id":"f0"}]}"#,
            r#"{"facets":[{"id":"f0","terms":[{"term":""}]}]}"#,
            r#"{"facets":[{"id":"f0","terms":[{"term":"alpha","weight":0}]}]}"#,
            r#"{"facets":[{"id":"f0","terms":[{"term":"alpha"}]},{"id":"f0","terms":[{"term":"beta"}]}]}"#,
            r#"{"facets":[{"id":"f0","terms":[{"term":"alpha"}]}],"limit":0}"#,
            r#"{"facets":[{"id":"f0","terms":[{"term":"alpha"}]}],"limit":501}"#,
        ] {
            assert_eq!(
                index.search_json(invalid),
                "",
                "잘못된 요청은 빈 문자열을 반환해야 합니다: {invalid}"
            );
        }
        assert!(
            index.add_file_text_json("", "alpha", "", 2000).is_empty(),
            "빈 경로 거절"
        );
        assert!(
            index
                .add_file_text_json("bad.md", "alpha", "not json", 2000)
                .is_empty(),
            "잘못된 metadata JSON 거절"
        );
        assert!(
            index
                .add_file_text_json("bad.md", "alpha", "[]", 2000)
                .is_empty(),
            "metadata object 아님 거절"
        );
        assert!(
            index
                .add_file_text_json("bad.md", "alpha", r#"{"tags":[1]}"#, 2000)
                .is_empty(),
            "배열 원소 문자열 아님 거절"
        );
        assert_eq!(
            index.total_documents(),
            1,
            "실패한 추가는 색인을 바꾸지 않습니다"
        );
        assert!(
            index
                .add_file_text_json("huge.md", &"a".repeat(33 * 1024 * 1024), "", 2000)
                .is_empty(),
            "32 MiB 초과 본문 거절"
        );
        assert_eq!(
            index.total_documents(),
            1,
            "본문 상한 거절도 색인을 바꾸지 않습니다"
        );
    }

    #[test]
    fn script_profile_reports_presence_by_script() {
        let profile = |text: &str| -> JsonValue { parse_wire(&script_profile_json(text)) };
        assert_eq!(
            profile("Alpha 한글 漢字"),
            json!({"latin":true,"hangul":true,"han":true,"other":false})
        );
        assert_eq!(
            profile("12345 !!!"),
            json!({"latin":false,"hangul":false,"han":false,"other":false})
        );
        assert_eq!(
            profile("こんにちは"),
            json!({"latin":false,"hangul":false,"han":false,"other":true})
        );
    }

    /// 구문만 있는 facet이 term 없이 passage를 찾는지 검증합니다.
    #[test]
    fn phrase_only_facet_discovers_passages() {
        let mut index = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let bytes =
            index.add_file_text_json("phrase.md", "Alpha beta gamma\n\nOther paragraph", "", 2000);
        assert!(!bytes.is_empty(), "구문 fixture를 색인해야 합니다");
        let response = search(
            &index,
            &json!({"facets":[{"id":"f0","phrases":["Alpha Beta"]}]}),
        );
        assert_eq!(
            at(&response, "/documents/0/path"),
            &json!("phrase.md"),
            "구문 문서 발견"
        );
        assert_eq!(
            at(&response, "/passages/0/phraseMatches"),
            &json!(["alpha beta"]),
            "구문 일치 기록"
        );
        assert_eq!(
            at(&response, "/passages/0/matchedTerms"),
            &json!([]),
            "term 일치 없음"
        );
        assert_eq!(
            at(&response, "/passages/0/facets"),
            &json!(["f0"]),
            "구문 facet 기록"
        );
        let score = at(&response, "/passages/0/score")
            .as_f64()
            .unwrap_or_default();
        assert!(
            (score - 0.5).abs() < 1e-12,
            "phrase 일치 점수는 0.5입니다: {score}"
        );
        assert_eq!(
            at(&response, "/inventory/phrases"),
            &json!([{"phrase":"alpha beta","documents":1,"passages":1,"occurrences":1}]),
            "구문 집계"
        );
        assert_eq!(
            at(&response, "/inventory/facets"),
            &json!([{"id":"f0","documents":1,"passages":1,"occurrences":0}]),
            "구문만 일치한 facet 집계"
        );
        assert_eq!(
            at(&response, "/inventory/documents"),
            &json!(1),
            "문서 총계"
        );
        assert_eq!(
            at(&response, "/inventory/passages"),
            &json!(1),
            "passage 총계"
        );
        assert_eq!(
            at(&response, "/inventory/occurrences"),
            &json!(1),
            "전체 발생은 구문 발생을 포함합니다"
        );
    }

    /// 스냅샷 byte 하나를 XOR mask로 뒤집은 복사본을 만든다.
    fn flip_snapshot_byte(bytes: &[u8], position: usize, mask: u8) -> Vec<u8> {
        let mut out = bytes.to_vec();
        if let Some(byte) = out.get_mut(position) {
            *byte ^= mask;
        }
        out
    }

    /// 스냅샷 컨테이너의 선언 비압축 크기를 바꾼 복사본을 만든다.
    fn snapshot_with_declared_size(bytes: &[u8], size: u32) -> Vec<u8> {
        let mut out = bytes.to_vec();
        let start = SNAPSHOT_CONTAINER_MAGIC.len();
        let end = start.saturating_add(4);
        if let Some(slot) = out.get_mut(start..end) {
            slot.copy_from_slice(&size.to_le_bytes());
        }
        out
    }

    /// 스냅샷 payload의 tokenizer version을 바꾸고 checksum을 다시 계산한다.
    fn snapshot_payload_with_version(payload: &[u8], version: u32) -> Vec<u8> {
        let Some(body) = payload.get(..payload.len().saturating_sub(4)) else {
            return Vec::new();
        };
        let mut out = body.to_vec();
        let start = SNAPSHOT_PAYLOAD_MAGIC.len();
        let end = start.saturating_add(4);
        if let Some(slot) = out.get_mut(start..end) {
            slot.copy_from_slice(&version.to_le_bytes());
        }
        let checksum = fnv1a32(&out);
        out.extend_from_slice(&checksum.to_le_bytes());
        out
    }

    /// 스냅샷 왕복 후 검색이 같고 계속 편집·검색할 수 있는지 검증합니다.
    #[test]
    fn snapshot_round_trip_restores_search_and_allows_edits() {
        let mut source = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let metadata =
            r#"{"title":"Alpha","headings":["Head"],"tags":["tag"],"aliases":["alias"]}"#;
        let first = source.add_file_text_json(
            "alpha.md",
            "# Head\nalpha beta\n\ngamma alpha",
            metadata,
            2000,
        );
        let second = source.add_file_text_json("ko.md", "# 한국어\n도서관사서 한국어", "", 2000);
        let third = source.add_file_text_json("gone.md", "alpha removed-only", "", 2000);
        assert!(
            !first.is_empty() && !second.is_empty() && !third.is_empty(),
            "스냅샷 원본 파일을 색인해야 합니다"
        );
        assert!(
            source.remove_source("gone.md"),
            "원본에서 파일을 제거해야 합니다"
        );
        let snapshot = source.export_snapshot_bytes();
        assert!(!snapshot.is_empty(), "스냅샷을 내보내야 합니다");
        assert_eq!(
            snapshot.get(..SNAPSHOT_CONTAINER_MAGIC.len()),
            Some(SNAPSHOT_CONTAINER_MAGIC),
            "스냅샷 컨테이너 magic"
        );
        let mut restored = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        assert!(
            restored.import_snapshot_bytes(&snapshot),
            "스냅샷을 가져와야 합니다"
        );
        assert_eq!(
            restored.tokenizer_version(),
            source.tokenizer_version(),
            "tokenizer version 유지"
        );
        assert_eq!(
            restored.total_documents(),
            source.total_documents(),
            "live 문서 수"
        );
        assert_eq!(
            restored.total_passages(),
            source.total_passages(),
            "live passage 수"
        );
        assert_eq!(
            restored.total_documents(),
            2,
            "삭제된 파일은 제외한 문서 수"
        );
        let request = json!({
            "facets":[
                {"id":"f0","terms":[{"term":"alpha"},{"term":"beta"}]},
                {"id":"f1","terms":[{"term":"한국어"}],"phrases":["도서관사서"]}
            ]
        });
        let request_text = request.to_string();
        let original_wire = source.search_json(&request_text);
        assert!(!original_wire.is_empty(), "원본 검색이 유효해야 합니다");
        assert_eq!(
            restored.search_json(&request_text),
            original_wire,
            "복원 검색 결과 동일"
        );
        let added = restored.add_file_text_json("extra.md", "alpha epsilon newfile", "", 2000);
        assert!(!added.is_empty(), "복원 색인에 새 파일을 추가해야 합니다");
        assert!(
            restored.remove_source("alpha.md"),
            "복원 색인에서 파일을 제거해야 합니다"
        );
        let updated = parse_wire(&restored.search_json(&request_text));
        let paths = document_paths(&updated);
        assert!(
            paths.iter().any(|path| path == "extra.md"),
            "추가 파일이 검색되어야 합니다"
        );
        assert!(
            !paths.iter().any(|path| path == "alpha.md"),
            "제거 파일은 검색에서 빠져야 합니다"
        );
        assert_eq!(restored.total_documents(), 2, "편집 후 문서 수");
        let extra_search = search(
            &restored,
            &json!({"facets":[{"id":"f0","terms":[{"term":"epsilon"}]}]}),
        );
        assert_eq!(
            at(&extra_search, "/documents/0/path"),
            &json!("extra.md"),
            "새 파일 term 검색"
        );
    }

    /// 손상·오류 스냅샷이 색인을 바꾸지 않고 거절되는지 검증합니다.
    #[test]
    fn snapshot_corruption_is_rejected_without_mutation() {
        let mut index = alpha_three_file_index();
        assert!(
            index.remove_source("c.md"),
            "기준 색인에서 파일을 제거해야 합니다"
        );
        let snapshot = index.export_snapshot_bytes();
        assert!(!snapshot.is_empty(), "기준 스냅샷을 내보내야 합니다");
        let request = json!({"facets":[{"id":"f0","terms":[{"term":"alpha"}]}]}).to_string();
        let before_search = index.search_json(&request);
        assert!(!before_search.is_empty(), "기준 검색이 유효해야 합니다");
        let before_documents = index.total_documents();
        let before_passages = index.total_passages();
        let bad_magic = flip_snapshot_byte(&snapshot, 0, 0x01);
        let too_large = u32::try_from(MAX_SNAPSHOT_BYTES.saturating_add(1)).unwrap_or(u32::MAX);
        let oversized = snapshot_with_declared_size(&snapshot, too_large);
        let truncated = snapshot
            .get(..snapshot.len().saturating_sub(1))
            .unwrap_or_default()
            .to_vec();
        let compressed_start = SNAPSHOT_CONTAINER_MAGIC.len().saturating_add(4);
        let compressed_length = snapshot.len().saturating_sub(compressed_start);
        let flip_position = compressed_start.saturating_add(compressed_length >> 1);
        let flipped = flip_snapshot_byte(&snapshot, flip_position, 0x40);
        let payload = encode_snapshot_payload(&index).unwrap_or_default();
        assert!(!payload.is_empty(), "스냅샷 payload를 만들어야 합니다");
        let short_size = u32::try_from(payload.len().saturating_sub(1)).unwrap_or(u32::MAX);
        let size_mismatch = snapshot_with_declared_size(&snapshot, short_size);
        let bad_checksum_payload =
            flip_snapshot_byte(&payload, payload.len().saturating_sub(1), 0x01);
        let bad_checksum = compress_snapshot(&bad_checksum_payload).unwrap_or_default();
        assert!(
            !bad_checksum.is_empty(),
            "손상 checksum 컨테이너를 만들어야 합니다"
        );
        let wrong_version_payload =
            snapshot_payload_with_version(&payload, crate::TOKENIZER_VERSION.saturating_add(1));
        let wrong_version = compress_snapshot(&wrong_version_payload).unwrap_or_default();
        assert!(
            !wrong_version.is_empty(),
            "잘못된 version 컨테이너를 만들어야 합니다"
        );
        let candidates = [
            ("outer magic", bad_magic),
            ("declared size too large", oversized),
            ("truncated deflate", truncated),
            ("flipped compressed byte", flipped),
            ("declared size mismatch", size_mismatch),
            ("payload checksum", bad_checksum),
            ("payload version", wrong_version),
        ];
        for (label, candidate) in &candidates {
            assert!(
                !index.import_snapshot_bytes(candidate),
                "손상 스냅샷을 거절해야 합니다: {label}"
            );
            assert_eq!(
                index.total_documents(),
                before_documents,
                "실패 후 문서 수 유지: {label}"
            );
            assert_eq!(
                index.total_passages(),
                before_passages,
                "실패 후 passage 수 유지: {label}"
            );
            assert_eq!(
                index.search_json(&request),
                before_search,
                "실패 후 검색 유지: {label}"
            );
        }
        let different = crate::TOKENIZER_VERSION.saturating_add(1);
        let mut wrong_index = LexicalVaultIndex::new(different);
        assert!(
            !wrong_index.import_snapshot_bytes(&snapshot),
            "다른 tokenizer version 색인은 스냅샷을 거절해야 합니다"
        );
        assert_eq!(wrong_index.total_documents(), 0, "거절 후 빈 색인 유지");
        assert_eq!(wrong_index.total_passages(), 0, "거절 후 passage 없음");
        assert_eq!(
            wrong_index.tokenizer_version(),
            different,
            "tokenizer version 유지"
        );
    }

    /// 한국어 본문·heading·구문 집계가 스냅샷 왕복에서 손실 없는지 검증합니다.
    #[test]
    fn snapshot_preserves_korean_text_and_phrase_inventory() {
        let mut source = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        let metadata = r#"{"title":"한국어 문서","headings":["한국어 제목"],"tags":["태그"],"aliases":["별칭"]}"#;
        let bytes = source.add_file_text_json(
            "한국어.md",
            "# 한국어 제목\n도서관사서 도서관사서\n\n두 번째 문단 한국어",
            metadata,
            2000,
        );
        assert!(!bytes.is_empty(), "한국어 문서를 색인해야 합니다");
        let snapshot = source.export_snapshot_bytes();
        assert!(!snapshot.is_empty(), "한국어 스냅샷을 내보내야 합니다");
        let mut restored = LexicalVaultIndex::new(crate::TOKENIZER_VERSION);
        assert!(
            restored.import_snapshot_bytes(&snapshot),
            "한국어 스냅샷을 가져와야 합니다"
        );
        assert_eq!(
            restored.passages.len(),
            source.passages.len(),
            "passage 수 동일"
        );
        for (original, copy) in source.passages.iter().zip(restored.passages.iter()) {
            assert_eq!(copy.file_index, original.file_index, "file index 보존");
            assert_eq!(copy.start_line, original.start_line, "시작 행 보존");
            assert_eq!(copy.end_line, original.end_line, "종료 행 보존");
            assert_eq!(copy.token_count, original.token_count, "token 수 보존");
            assert_eq!(copy.heading, original.heading, "heading 보존");
            assert_eq!(copy.text, original.text, "text 보존");
        }
        for (original, copy) in source.files.iter().zip(restored.files.iter()) {
            assert_eq!(copy.path, original.path, "경로 보존");
            assert_eq!(copy.title, original.title, "제목 보존");
            assert_eq!(copy.headings, original.headings, "heading metadata 보존");
            assert_eq!(copy.tags, original.tags, "태그 보존");
            assert_eq!(copy.aliases, original.aliases, "별칭 보존");
        }
        let request = json!({
            "facets":[
                {"id":"ph","phrases":["도서관사서 도서관사서"]},
                {"id":"ko","terms":[{"term":"한국어"}]}
            ]
        });
        let wire = request.to_string();
        let original = source.search_json(&wire);
        assert!(!original.is_empty(), "한국어 구문 검색이 유효해야 합니다");
        assert_eq!(
            restored.search_json(&wire),
            original,
            "한국어 구문 집계 동일"
        );
        let parsed = parse_wire(&original);
        assert_eq!(
            at(&parsed, "/inventory/phrases/0/phrase"),
            &json!("도서관사서 도서관사서"),
            "구문 inventory 유지"
        );
        assert!(
            at(&parsed, "/inventory/phrases/0/occurrences")
                .as_u64()
                .is_some_and(|count| count > 0),
            "구문 발생 집계"
        );
    }
}
