//! 제외 경로 항목 하나의 팝오버 메타데이터를 결정적으로 계산하는 정책.

use serde_json::{Value as JsonValue, json};
use wasm_bindgen::prelude::wasm_bindgen;

use crate::{is_vault_path_excluded, normalize_exclude_path};

/// 폴더 아래 규칙 일치 파일 집계 입력 하나의 통계.
struct ExcludePathFileInput {
    /// 볼트 기준 상대 파일 경로.
    path: String,
    /// 파일 크기(바이트).
    size_bytes: f64,
    /// 최종 수정 시각(ms).
    mtime_ms: f64,
}

/// 제외 경로 메타데이터 계산 입력 전체.
struct ExcludePathMetadataInput {
    /// 저장된 원본 값.
    entry: String,
    /// 볼트 폴더 경로 목록.
    folders: Vec<String>,
    /// 볼트 파일 통계 목록.
    files: Vec<ExcludePathFileInput>,
}

/// 폴더 하나 아래 규칙 일치 파일 집계 결과.
struct ExcludePathMatchStats {
    /// 규칙과 일치하는 파일 수.
    file_count: usize,
    /// 일치 파일 크기 합(바이트).
    size_bytes: f64,
    /// 일치 파일 중 최신 수정 시각(ms).
    latest_mtime_ms: Option<f64>,
}

/// 제외 확장자 메타데이터 계산 입력 전체.
struct ExcludeExtensionMetadataInput {
    /// 저장된 원본 확장자 값.
    extension: String,
    /// 볼트 제외 경로 목록.
    exclude_paths: Vec<String>,
    /// 볼트 파일 통계 목록.
    files: Vec<ExcludePathFileInput>,
}

/// 팝오버에 돌려줄 일치 파일 표본 상한.
const EXCLUDE_METADATA_MATCH_SAMPLE_LIMIT: usize = 3;

/// 설정의 제외 경로 항목 하나에 대한 팝오버 메타데이터를 계산한다.
#[must_use]
#[wasm_bindgen]
pub fn plan_exclude_path_metadata_json(input_json: &str) -> String {
    let Some(input) = parse_input_json(input_json) else {
        return String::new();
    };
    plan_metadata(&input).to_string()
}

/// 설정의 제외 확장자 항목 하나에 대한 팝오버 메타데이터를 계산한다.
#[must_use]
#[wasm_bindgen]
pub fn plan_exclude_extension_metadata_json(input_json: &str) -> String {
    let Some(input) = parse_extension_input_json(input_json) else {
        return String::new();
    };
    plan_extension_metadata(&input).to_string()
}

/// 확장자 메타데이터 입력 `JSON` object를 파싱한다. 유한하지 않은 수는 거절한다.
fn parse_extension_input_json(payload: &str) -> Option<ExcludeExtensionMetadataInput> {
    let value = serde_json::from_str::<JsonValue>(payload).ok()?;
    let object = value.as_object()?;
    let extension = object.get("extension")?.as_str()?.to_owned();
    let exclude_paths = object
        .get("excludePaths")?
        .as_array()?
        .iter()
        .map(|path| path.as_str().map(ToOwned::to_owned))
        .collect::<Option<Vec<String>>>()?;
    let files = object
        .get("files")?
        .as_array()?
        .iter()
        .map(parse_file_input)
        .collect::<Option<Vec<ExcludePathFileInput>>>()?;

    Some(ExcludeExtensionMetadataInput {
        extension,
        exclude_paths,
        files,
    })
}

/// 입력 `JSON` object를 파싱한다. 유한하지 않은 수는 계산에서 제외한다.
fn parse_input_json(payload: &str) -> Option<ExcludePathMetadataInput> {
    let value = serde_json::from_str::<JsonValue>(payload).ok()?;
    let object = value.as_object()?;
    let entry = object.get("entry")?.as_str()?.to_owned();
    let folders = object
        .get("folders")?
        .as_array()?
        .iter()
        .map(|folder| folder.as_str().map(ToOwned::to_owned))
        .collect::<Option<Vec<String>>>()?;
    let files = object
        .get("files")?
        .as_array()?
        .iter()
        .map(parse_file_input)
        .collect::<Option<Vec<ExcludePathFileInput>>>()?;

    Some(ExcludePathMetadataInput {
        entry,
        folders,
        files,
    })
}

/// 파일 통계 입력 하나를 파싱한다.
fn parse_file_input(value: &JsonValue) -> Option<ExcludePathFileInput> {
    let object = value.as_object()?;
    let size_bytes = object.get("sizeBytes")?.as_f64()?;
    let mtime_ms = object.get("mtimeMs")?.as_f64()?;
    if !size_bytes.is_finite() || !mtime_ms.is_finite() {
        return None;
    }

    Some(ExcludePathFileInput {
        path: object.get("path")?.as_str()?.to_owned(),
        size_bytes,
        mtime_ms,
    })
}

/// 정규화 확장자와 일치하는 파일 통계를 집계한다.
fn plan_extension_metadata(input: &ExcludeExtensionMetadataInput) -> JsonValue {
    let normalized = normalize_extension_value(&input.extension);
    let display_extension = if normalized.is_empty() {
        input.extension.trim().to_owned()
    } else {
        format!("*.{normalized}")
    };
    let mut matched_files = input
        .files
        .iter()
        .filter(|file| {
            !is_vault_path_excluded(&file.path, input.exclude_paths.iter().map(String::as_str))
                && path_extension_lower(&file.path) == normalized
        })
        .collect::<Vec<&ExcludePathFileInput>>();
    matched_files.sort_by(|left, right| left.path.cmp(&right.path));

    let match_count = matched_files.len();
    let total_size_bytes = matched_files
        .iter()
        .map(|file| file.size_bytes)
        .sum::<f64>();
    let latest_mtime_ms = matched_files
        .iter()
        .map(|file| file.mtime_ms)
        .reduce(f64::max);
    let sample = matched_files
        .iter()
        .take(EXCLUDE_METADATA_MATCH_SAMPLE_LIMIT)
        .map(|file| {
            json!({
                "path": file.path,
                "sizeBytes": file.size_bytes,
                "mtimeMs": file.mtime_ms,
            })
        })
        .collect::<Vec<JsonValue>>();

    json!({
        "entry": input.extension,
        "extension": normalized,
        "displayExtension": display_extension,
        "matchCount": match_count,
        "totalSizeBytes": total_size_bytes,
        "latestMtimeMs": latest_mtime_ms,
        "matches": sample,
    })
}

/// 제외 확장자 값을 trim·소문자·선행 점 제거로 정규화한다.
fn normalize_extension_value(extension: &str) -> String {
    let trimmed = extension.trim().to_lowercase();
    trimmed.trim_start_matches('.').to_owned()
}

/// 파일 경로 basename의 마지막 확장자를 소문자로 구한다. 확장자가 없으면 빈 문자열이다.
fn path_extension_lower(file_path: &str) -> String {
    let file_name = file_path.rsplit('/').next().unwrap_or(file_path);
    if !file_name.contains('.')
        || (file_name.starts_with('.')
            && !file_name.get(1..).is_some_and(|tail| tail.contains('.')))
    {
        return String::new();
    }
    file_name
        .rsplit_once('.')
        .map_or_else(String::new, |(_stem, extension)| extension.to_lowercase())
}

/// 표시용 정규화 경로를 기준으로 항목 하나의 메타데이터를 계산한다.
fn plan_metadata(input: &ExcludePathMetadataInput) -> JsonValue {
    let display_path = normalize_display_path(&input.entry);
    let is_pattern = display_path.contains(['*', '?']);
    let matched_folders = if is_pattern {
        matching_pattern_folders(&display_path, &input.folders)
    } else {
        lookup_folder(&display_path, &input.folders)
            .into_iter()
            .collect::<Vec<String>>()
    };

    let mut matches = Vec::with_capacity(matched_folders.len());
    let mut total_file_count = 0_usize;
    let mut total_size_bytes = 0.0_f64;
    let mut latest_mtime_ms = None::<f64>;
    for folder_path in matched_folders {
        let stats = collect_match_stats(&folder_path, &display_path, &input.files);
        total_file_count = total_file_count.saturating_add(stats.file_count);
        total_size_bytes += stats.size_bytes;
        latest_mtime_ms = latest_of(latest_mtime_ms, stats.latest_mtime_ms);
        matches.push(json!({
            "path": folder_path,
            "fileCount": stats.file_count,
            "sizeBytes": stats.size_bytes,
            "latestMtimeMs": stats.latest_mtime_ms,
        }));
    }

    let match_count = matches.len();
    json!({
        "entry": input.entry,
        "kind": if is_pattern { "pattern" } else { "folder" },
        "displayPath": display_path,
        "exists": match_count > 0,
        "matches": matches,
        "matchCount": match_count,
        "totalFileCount": total_file_count,
        "totalSizeBytes": total_size_bytes,
        "latestMtimeMs": latest_mtime_ms,
    })
}

/// 표시용 경로를 정규화한다. 와일드카드 문자는 그대로 보존한다.
fn normalize_display_path(value: &str) -> String {
    value
        .trim()
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// folder 항목에 해당하는 실제 폴더 경로를 정확 일치 우선으로 찾는다.
fn lookup_folder(display_path: &str, folders: &[String]) -> Option<String> {
    if display_path.is_empty() {
        return None;
    }
    if let Some(exact) = folders
        .iter()
        .find(|folder| folder.as_str() == display_path)
    {
        return Some(exact.clone());
    }

    let normalized_target = normalize_exclude_path(display_path);
    if normalized_target.is_empty() {
        return None;
    }

    folders
        .iter()
        .filter(|folder| normalize_exclude_path(folder) == normalized_target)
        .min()
        .cloned()
}

/// pattern 항목과 일치하는 폴더를 부모 기준으로 고른 뒤 경로 오름차순으로 정렬한다.
fn matching_pattern_folders(pattern: &str, folders: &[String]) -> Vec<String> {
    let matching = folders
        .iter()
        .filter(|folder| is_vault_path_excluded(folder.as_str(), [pattern]))
        .map(|folder| (normalize_exclude_path(folder), folder.clone()))
        .filter(|(normalized, _)| !normalized.is_empty())
        .collect::<Vec<(String, String)>>();
    // 부모 폴더가 이미 일치하면 하위 폴더는 중복 집계를 막기 위해 제외한다.
    let mut selected = matching
        .iter()
        .filter(|(normalized, _)| {
            !matching.iter().any(|(ancestor, _)| {
                normalized
                    .strip_prefix(ancestor.as_str())
                    .is_some_and(|suffix| suffix.starts_with('/'))
            })
        })
        .map(|(_, path)| path.clone())
        .collect::<Vec<String>>();
    selected.sort();

    selected
}

/// 폴더 하나 아래에서 규칙과 일치하는 파일만 집계한다.
fn collect_match_stats(
    folder_path: &str,
    rule: &str,
    files: &[ExcludePathFileInput],
) -> ExcludePathMatchStats {
    let mut stats = ExcludePathMatchStats {
        file_count: 0,
        size_bytes: 0.0,
        latest_mtime_ms: None,
    };
    let normalized_folder = normalize_exclude_path(folder_path);
    for file in files {
        if !is_under_folder(&file.path, &normalized_folder) {
            continue;
        }
        if !is_vault_path_excluded(&file.path, [rule]) {
            continue;
        }
        stats.file_count = stats.file_count.saturating_add(1);
        stats.size_bytes += file.size_bytes;
        stats.latest_mtime_ms = Some(
            stats
                .latest_mtime_ms
                .map_or(file.mtime_ms, |current| current.max(file.mtime_ms)),
        );
    }

    stats
}

/// 파일 경로가 정규화된 폴더 경로 아래에 있는지 확인한다.
fn is_under_folder(file_path: &str, normalized_folder: &str) -> bool {
    if normalized_folder.is_empty() {
        return false;
    }

    normalize_exclude_path(file_path)
        .strip_prefix(normalized_folder)
        .is_some_and(|suffix| suffix.starts_with('/'))
}

/// 두 최신 mtime 후보 중 더 큰 값을 고른다.
const fn latest_of(current: Option<f64>, candidate: Option<f64>) -> Option<f64> {
    match (current, candidate) {
        (Some(left), Some(right)) => Some(left.max(right)),
        (Some(value), None) | (None, Some(value)) => Some(value),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value as JsonValue;

    use super::{plan_exclude_extension_metadata_json, plan_exclude_path_metadata_json};

    /// 잘못된 JSON을 panic 뒤에 숨기지 않고 테스트 결과를 파싱한다.
    fn parse_json(raw: &str) -> JsonValue {
        serde_json::from_str::<JsonValue>(raw)
            .unwrap_or_else(|error| JsonValue::String(format!("invalid JSON: {error}")))
    }

    /// folder 항목은 실제 폴더 표기와 그 아래 일치 파일 집계를 돌려준다.
    #[test]
    fn folder_entry_aggregates_matching_files() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":" ./Archive/ ","folders":["Archive","Notes"],"files":[{"path":"Archive/a.md","sizeBytes":10,"mtimeMs":100},{"path":"Archive/Sub/b.md","sizeBytes":20,"mtimeMs":200},{"path":"Archive.md","sizeBytes":30,"mtimeMs":300},{"path":"Notes/c.md","sizeBytes":40,"mtimeMs":400}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": " ./Archive/ ",
                "kind": "folder",
                "displayPath": "Archive",
                "exists": true,
                "matches": [
                    {"path":"Archive","fileCount":2,"sizeBytes":30.0,"latestMtimeMs":200.0}
                ],
                "matchCount": 1,
                "totalFileCount": 2,
                "totalSizeBytes": 30.0,
                "latestMtimeMs": 200.0
            })
        );
    }

    /// folder 항목은 대소문자가 다르면 실제 표기 폴더 경로로 폴백한다.
    #[test]
    fn folder_entry_falls_back_to_actual_case() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":"archive","folders":["Archive"],"files":[{"path":"Archive/a.md","sizeBytes":10,"mtimeMs":100}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "archive",
                "kind": "folder",
                "displayPath": "archive",
                "exists": true,
                "matches": [
                    {"path":"Archive","fileCount":1,"sizeBytes":10.0,"latestMtimeMs":100.0}
                ],
                "matchCount": 1,
                "totalFileCount": 1,
                "totalSizeBytes": 10.0,
                "latestMtimeMs": 100.0
            })
        );
    }

    /// pattern 항목은 부모 폴더만 고르고 경로 오름차순으로 정렬한다.
    #[test]
    fn pattern_entry_selects_sorted_parent_folders() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":"**/drafts/**","folders":["Projects/Zeta/drafts","Projects/Atlas/drafts/nested","Projects/Atlas/notes","Projects/Atlas/drafts","Projects/Zeta/drafts/2024"],"files":[{"path":"Projects/Zeta/drafts/z.md","sizeBytes":10,"mtimeMs":100},{"path":"Projects/Atlas/drafts/a.md","sizeBytes":20,"mtimeMs":200},{"path":"Projects/Atlas/drafts/nested/b.md","sizeBytes":30,"mtimeMs":300},{"path":"Projects/Atlas/notes/c.md","sizeBytes":40,"mtimeMs":400}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "**/drafts/**",
                "kind": "pattern",
                "displayPath": "**/drafts/**",
                "exists": true,
                "matches": [
                    {"path":"Projects/Atlas/drafts","fileCount":2,"sizeBytes":50.0,"latestMtimeMs":300.0},
                    {"path":"Projects/Zeta/drafts","fileCount":1,"sizeBytes":10.0,"latestMtimeMs":100.0}
                ],
                "matchCount": 2,
                "totalFileCount": 3,
                "totalSizeBytes": 60.0,
                "latestMtimeMs": 300.0
            })
        );
    }

    /// 일치가 없으면 예외 없이 빈 메타데이터를 돌려준다.
    #[test]
    fn missing_entry_returns_empty_metadata() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":"Missing","folders":["Notes"],"files":[{"path":"Notes/a.md","sizeBytes":10,"mtimeMs":100}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "Missing",
                "kind": "folder",
                "displayPath": "Missing",
                "exists": false,
                "matches": [],
                "matchCount": 0,
                "totalFileCount": 0,
                "totalSizeBytes": 0.0,
                "latestMtimeMs": null
            })
        );
    }

    /// 볼트 루트("")는 상대 폴더 경로가 아니므로 일치 대상에서 제외한다.
    #[test]
    fn root_folder_path_is_ignored() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":"*","folders":["","Notes"],"files":[{"path":"Notes/a.md","sizeBytes":10,"mtimeMs":100}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "*",
                "kind": "pattern",
                "displayPath": "*",
                "exists": true,
                "matches": [
                    {"path":"Notes","fileCount":1,"sizeBytes":10.0,"latestMtimeMs":100.0}
                ],
                "matchCount": 1,
                "totalFileCount": 1,
                "totalSizeBytes": 10.0,
                "latestMtimeMs": 100.0
            })
        );
    }

    /// 일치 폴더에 파일이 없어도 존재로 보고 0 집계를 돌려준다.
    #[test]
    fn empty_matching_folder_is_reported_as_existing() {
        let raw = plan_exclude_path_metadata_json(
            r#"{"entry":"**/drafts/**","folders":["Projects/Atlas/drafts"],"files":[]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "**/drafts/**",
                "kind": "pattern",
                "displayPath": "**/drafts/**",
                "exists": true,
                "matches": [
                    {"path":"Projects/Atlas/drafts","fileCount":0,"sizeBytes":0.0,"latestMtimeMs":null}
                ],
                "matchCount": 1,
                "totalFileCount": 0,
                "totalSizeBytes": 0.0,
                "latestMtimeMs": null
            })
        );
    }

    /// 볼트가 비어 있으면 빈 메타데이터를 돌려준다.
    #[test]
    fn empty_vault_returns_empty_metadata() {
        let raw =
            plan_exclude_path_metadata_json(r#"{"entry":"**/drafts/**","folders":[],"files":[]}"#);

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "**/drafts/**",
                "kind": "pattern",
                "displayPath": "**/drafts/**",
                "exists": false,
                "matches": [],
                "matchCount": 0,
                "totalFileCount": 0,
                "totalSizeBytes": 0.0,
                "latestMtimeMs": null
            })
        );
    }

    /// 계약을 어긴 입력은 계산 없이 빈 문자열로 돌려준다.
    #[test]
    fn invalid_input_returns_empty_string() {
        assert_eq!(plan_exclude_path_metadata_json("not-json"), "");
        assert_eq!(
            plan_exclude_path_metadata_json(r#"{"entry":"Archive","folders":[]}"#),
            ""
        );
        assert_eq!(
            plan_exclude_path_metadata_json(
                r#"{"entry":"Archive","folders":[],"files":[{"path":"a.md","sizeBytes":1,"mtimeMs":null}]}"#
            ),
            ""
        );
    }

    /// 확장자 항목은 일치 파일 전체를 집계하고 경로순 표본 3개만 돌려준다.
    #[test]
    fn extension_entry_aggregates_matching_files_and_limits_sample() {
        let raw = plan_exclude_extension_metadata_json(
            r#"{"extension":"PNG","excludePaths":[],"files":[{"path":"z/5.png","sizeBytes":50,"mtimeMs":500},{"path":"a/1.PNG","sizeBytes":10,"mtimeMs":100},{"path":"m/3.png","sizeBytes":30,"mtimeMs":300},{"path":"b/2.png","sizeBytes":20,"mtimeMs":200},{"path":"d/4.png","sizeBytes":40,"mtimeMs":400},{"path":"notes/readme.md","sizeBytes":200,"mtimeMs":900}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "PNG",
                "extension": "png",
                "displayExtension": "*.png",
                "matchCount": 5,
                "totalSizeBytes": 150.0,
                "latestMtimeMs": 500.0,
                "matches": [
                    {"path":"a/1.PNG","sizeBytes":10.0,"mtimeMs":100.0},
                    {"path":"b/2.png","sizeBytes":20.0,"mtimeMs":200.0},
                    {"path":"d/4.png","sizeBytes":40.0,"mtimeMs":400.0}
                ]
            })
        );
    }

    /// 제외 경로와 일치하는 파일은 확장자 집계와 표본에서 빠진다.
    #[test]
    fn extension_entry_filters_excluded_paths() {
        let raw = plan_exclude_extension_metadata_json(
            r#"{"extension":"log","excludePaths":["Archive","**/drafts/**"],"files":[{"path":"Archive/app.log","sizeBytes":10,"mtimeMs":100},{"path":"archive/old.log","sizeBytes":15,"mtimeMs":150},{"path":"Projects/Atlas/drafts/debug.log","sizeBytes":20,"mtimeMs":200},{"path":"src/main.log","sizeBytes":30,"mtimeMs":300},{"path":"docs/readme.md","sizeBytes":40,"mtimeMs":400}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "log",
                "extension": "log",
                "displayExtension": "*.log",
                "matchCount": 1,
                "totalSizeBytes": 30.0,
                "latestMtimeMs": 300.0,
                "matches": [
                    {"path":"src/main.log","sizeBytes":30.0,"mtimeMs":300.0}
                ]
            })
        );
    }

    /// 확장자는 트림·소문자·선행 점 제거로 정규화하고 원본 입력은 보존한다.
    #[test]
    fn extension_entry_normalizes_case_and_leading_dots() {
        let raw = plan_exclude_extension_metadata_json(
            r#"{"extension":" ..TxT ","excludePaths":[],"files":[{"path":"notes/readme.TXT","sizeBytes":10,"mtimeMs":100},{"path":"src/other.txt","sizeBytes":20,"mtimeMs":200},{"path":"src/other.TxT.bak","sizeBytes":30,"mtimeMs":300},{"path":"notes/image.png","sizeBytes":40,"mtimeMs":400}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": " ..TxT ",
                "extension": "txt",
                "displayExtension": "*.txt",
                "matchCount": 2,
                "totalSizeBytes": 30.0,
                "latestMtimeMs": 200.0,
                "matches": [
                    {"path":"notes/readme.TXT","sizeBytes":10.0,"mtimeMs":100.0},
                    {"path":"src/other.txt","sizeBytes":20.0,"mtimeMs":200.0}
                ]
            })
        );
    }

    /// 빈 확장자는 점 확장자가 없는 파일만 일치시킨다.
    #[test]
    fn empty_extension_entry_matches_files_without_extension() {
        let raw = plan_exclude_extension_metadata_json(
            r#"{"extension":"","excludePaths":[],"files":[{"path":"README","sizeBytes":10,"mtimeMs":100},{"path":"notes/config","sizeBytes":20,"mtimeMs":200},{"path":"LICENSE","sizeBytes":30,"mtimeMs":300},{"path":"notes/note.md","sizeBytes":40,"mtimeMs":400}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "",
                "extension": "",
                "displayExtension": "",
                "matchCount": 3,
                "totalSizeBytes": 60.0,
                "latestMtimeMs": 300.0,
                "matches": [
                    {"path":"LICENSE","sizeBytes":30.0,"mtimeMs":300.0},
                    {"path":"README","sizeBytes":10.0,"mtimeMs":100.0},
                    {"path":"notes/config","sizeBytes":20.0,"mtimeMs":200.0}
                ]
            })
        );
    }

    /// 일치 파일이 없으면 예외 없이 빈 집계를 돌려준다.
    #[test]
    fn extension_entry_without_matches_returns_empty_metadata() {
        let raw = plan_exclude_extension_metadata_json(
            r#"{"extension":"pdf","excludePaths":[],"files":[{"path":"notes/note.md","sizeBytes":10,"mtimeMs":100}]}"#,
        );

        assert_eq!(
            parse_json(&raw),
            serde_json::json!({
                "entry": "pdf",
                "extension": "pdf",
                "displayExtension": "*.pdf",
                "matchCount": 0,
                "totalSizeBytes": 0.0,
                "latestMtimeMs": null,
                "matches": []
            })
        );
    }

    /// 확장자 입력 계약을 어기면 계산 없이 빈 문자열을 돌려준다.
    #[test]
    fn extension_entry_invalid_input_returns_empty_string() {
        assert_eq!(plan_exclude_extension_metadata_json("not-json"), "");
        assert_eq!(
            plan_exclude_extension_metadata_json(r#"{"extension":"png","excludePaths":[]}"#),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(r#"{"extension":"png","files":[]}"#),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(r#"{"excludePaths":[],"files":[]}"#),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(r#"{"extension":1,"excludePaths":[],"files":[]}"#),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":["Archive"],"files":{}}"#
            ),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[1],"files":[]}"#
            ),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[],"files":[{"sizeBytes":1,"mtimeMs":2}]}"#
            ),
            ""
        );
    }

    /// 유한하지 않거나 숫자가 아닌 파일 통계 입력은 거절한다.
    #[test]
    fn extension_entry_invalid_numbers_return_empty_string() {
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[],"files":[{"path":"a.png","sizeBytes":1,"mtimeMs":null}]}"#
            ),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[],"files":[{"path":"a.png","sizeBytes":"1","mtimeMs":2}]}"#
            ),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[],"files":[{"path":"a.png","sizeBytes":1,"mtimeMs":1e400}]}"#
            ),
            ""
        );
        assert_eq!(
            plan_exclude_extension_metadata_json(
                r#"{"extension":"png","excludePaths":[],"files":[{"path":"a.png","sizeBytes":1}]}"#
            ),
            ""
        );
    }
}
