//! 결정적인 볼트별 저장소 생명주기 정책입니다.
//!
//! 호스트가 제공한 식별자와 스냅샷으로 이름·유지보수 대상을 계산합니다.
//! 데이터베이스를 열거나 호스트 API를 호출하지 않습니다.

use std::collections::BTreeSet;

use serde_json::{Value as JsonValue, json};
use wasm_bindgen::prelude::wasm_bindgen;

/// 현재 저장소 계약입니다. 버전이 바뀌면 새로운 데이터베이스 세대를 사용합니다.
const STORAGE_CONTRACT_VERSION: u32 = 2;
/// First stable 64-bit FNV-1a offset used for storage identities.
const STORAGE_HASH_LEFT_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
/// Independent second offset used to widen storage identities to 128 bits.
const STORAGE_HASH_RIGHT_OFFSET: u64 = 0x8422_2325_cbf2_9ce4;
/// Stable 64-bit FNV-1a prime.
const STORAGE_HASH_PRIME: u64 = 0x0000_0100_0000_01b3;

/// Builds vault-owned database prefixes and legacy database names to retire.
#[must_use]
#[wasm_bindgen]
pub fn plan_indexed_db_storage_layout_json(
    plugin_id: &str,
    vault_identity: &str,
    legacy_vault_name: &str,
) -> String {
    let plugin = sanitize_database_component(plugin_id);
    let legacy_vault = sanitize_database_component(legacy_vault_name);
    if plugin.is_empty() || vault_identity.trim().is_empty() || legacy_vault.is_empty() {
        return String::new();
    }
    let vault_hash = storage_key(&["vault", vault_identity.trim()]);
    let current_vault_prefix = format!("{plugin}:rag-v{STORAGE_CONTRACT_VERSION}:{vault_hash}:");
    let owned_vault_prefixes = [
        current_vault_prefix,
        format!("{plugin}:rag-v3:{vault_hash}:"),
    ];
    let cleanup_legacy_names = [
        format!("{plugin}:{legacy_vault}:VectorStore"),
        format!("{plugin}:{legacy_vault}:BM25Index"),
    ];
    json!({
        "ownedVaultPrefixes": owned_vault_prefixes,
        "cleanupLegacyNames": cleanup_legacy_names,
    })
    .to_string()
}

/// Plans bounded cleanup for files whose names prove that this plugin owns them.
#[must_use]
#[wasm_bindgen]
pub fn plan_plugin_owned_file_maintenance_json(input_json: &str) -> String {
    let Ok(input) = serde_json::from_str::<JsonValue>(input_json) else {
        return String::new();
    };
    let Some(input) = input.as_object() else {
        return String::new();
    };
    let Some(input) = parse_plugin_file_maintenance_input(input) else {
        return String::new();
    };
    build_plugin_file_maintenance_plan(&input)
}

/// Validated borrowed input for one plugin-file maintenance planning pass.
struct PluginFileMaintenanceInput<'a> {
    /// Host file snapshots from plugin-owned directories.
    records: &'a [JsonValue],
    /// Current plugin installation directory.
    plugin_directory: String,
    /// Legacy derived-data directory in the vault.
    legacy_data_directory: String,
    /// Current detailed diagnostics event log path.
    event_log_path: &'a str,
    /// Current host timestamp in milliseconds.
    now: f64,
    /// Minimum age before an interrupted temp file is stale.
    stale_temp_age_ms: f64,
    /// Maximum retained detailed diagnostics log size.
    max_event_log_bytes: u64,
    /// Whether health-gated legacy derived files may be retired.
    allow_legacy_cleanup: bool,
    /// Maximum number of files selected in one pass.
    max_deletions: usize,
}

/// Parses and validates the maintenance policy envelope.
fn parse_plugin_file_maintenance_input(
    input: &serde_json::Map<String, JsonValue>,
) -> Option<PluginFileMaintenanceInput<'_>> {
    let records = input.get("records").and_then(JsonValue::as_array)?;
    let plugin_directory = input
        .get("pluginDirectory")
        .and_then(JsonValue::as_str)
        .and_then(normalize_directory)?;
    let legacy_data_directory = input
        .get("legacyDataDirectory")
        .and_then(JsonValue::as_str)
        .and_then(normalize_directory)?;
    let event_log_path = input
        .get("eventLogPath")
        .and_then(JsonValue::as_str)
        .unwrap_or_default();
    let now = input.get("now").and_then(JsonValue::as_f64)?;
    let stale_temp_age_ms = input.get("staleTempAgeMs").and_then(JsonValue::as_f64)?;
    let max_event_log_bytes = input.get("maxEventLogBytes").and_then(JsonValue::as_u64)?;
    let allow_legacy_cleanup = input
        .get("allowLegacyCleanup")
        .and_then(JsonValue::as_bool)?;
    let max_deletions = input
        .get("maxDeletions")
        .and_then(JsonValue::as_u64)
        .and_then(|value| usize::try_from(value).ok())?;
    if !now.is_finite() || !stale_temp_age_ms.is_finite() || now < 0.0 || stale_temp_age_ms < 0.0 {
        return None;
    }
    Some(PluginFileMaintenanceInput {
        records,
        plugin_directory,
        legacy_data_directory,
        event_log_path,
        now,
        stale_temp_age_ms,
        max_event_log_bytes,
        allow_legacy_cleanup,
        max_deletions,
    })
}

/// Builds a deterministic bounded deletion and log-rotation plan.
fn build_plugin_file_maintenance_plan(input: &PluginFileMaintenanceInput<'_>) -> String {
    let mut stale_paths = BTreeSet::new();
    let mut rotate_event_log_path = None;
    for record in input.records {
        let Some(record) = record.as_object() else {
            return String::new();
        };
        let Some(path) = record.get("path").and_then(JsonValue::as_str) else {
            return String::new();
        };
        let Some(mtime) = record.get("mtime").and_then(JsonValue::as_f64) else {
            return String::new();
        };
        let Some(size) = record.get("size").and_then(JsonValue::as_u64) else {
            return String::new();
        };
        if path.trim().is_empty() || !mtime.is_finite() || mtime < 0.0 {
            return String::new();
        }
        if !input.event_log_path.is_empty()
            && path == input.event_log_path
            && size > input.max_event_log_bytes
        {
            rotate_event_log_path = Some(path.to_owned());
        }
        let stale = input.now - mtime >= input.stale_temp_age_ms;
        if let Some(file_name) = direct_child_name(path, &input.plugin_directory) {
            if stale && is_owned_plugin_temporary_file(file_name) {
                stale_paths.insert(path.to_owned());
            }
            continue;
        }
        if let Some(file_name) = direct_child_name(path, &input.legacy_data_directory)
            && ((stale && is_owned_legacy_temporary_file(file_name))
                || (input.allow_legacy_cleanup && is_owned_legacy_derived_file(file_name)))
        {
            stale_paths.insert(path.to_owned());
        }
    }

    let delete_paths = stale_paths
        .iter()
        .take(input.max_deletions)
        .cloned()
        .collect::<Vec<_>>();
    json!({
        "deletePaths": delete_paths,
        "remainingDeleteCount": stale_paths.len().saturating_sub(delete_paths.len()),
        "rotateEventLogPath": rotate_event_log_path,
    })
    .to_string()
}

/// Normalizes a non-empty directory without accepting a root-like empty value.
fn normalize_directory(path: &str) -> Option<String> {
    let normalized = path.trim().trim_end_matches('/');
    if normalized.is_empty() {
        return None;
    }
    Some(normalized.to_owned())
}

/// Returns a direct child name while rejecting nested or unrelated paths.
fn direct_child_name<'a>(path: &'a str, directory: &str) -> Option<&'a str> {
    let file_name = path.strip_prefix(directory)?.strip_prefix('/')?;
    if file_name.is_empty() || file_name.contains('/') {
        return None;
    }
    Some(file_name)
}

/// Recognizes interrupted writes owned by the current plugin installation.
fn is_owned_plugin_temporary_file(file_name: &str) -> bool {
    is_atomic_json_temporary_file(file_name, "agent-diagnostics.json")
        || is_atomic_json_temporary_file(file_name, "agent-diagnostics-safe-mode.json")
        || (file_name.starts_with("tern_engine_bg.wasm.download-")
            && file_name
                .rsplit_once('.')
                .is_some_and(|(_, extension)| extension.eq_ignore_ascii_case("tmp")))
}

/// Recognizes interrupted atomic writes in the legacy derived-data directory.
fn is_owned_legacy_temporary_file(file_name: &str) -> bool {
    is_atomic_json_temporary_file(file_name, "vectors.json")
        || is_atomic_json_temporary_file(file_name, "bm25-index.json")
}

/// Recognizes the temp suffixes used by current and earlier atomic JSON writers.
fn is_atomic_json_temporary_file(file_name: &str, base_name: &str) -> bool {
    file_name
        .strip_prefix(base_name)
        .is_some_and(|suffix| suffix.starts_with(".tmp.") || suffix.starts_with(".tmp-"))
}

/// Recognizes rebuildable legacy index files after the active-store health gate.
fn is_owned_legacy_derived_file(file_name: &str) -> bool {
    matches!(file_name, "vectors.json" | "bm25-index.json")
}

/// Replaces characters unsupported by the existing database-name contract.
fn sanitize_database_component(value: &str) -> String {
    value
        .trim()
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, ':' | '_' | '-') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// Hashes length-delimited UTF-8 parts into two independent 64-bit lanes.
pub fn storage_key(parts: &[&str]) -> String {
    let mut left = STORAGE_HASH_LEFT_OFFSET;
    let mut right = STORAGE_HASH_RIGHT_OFFSET;
    for part in parts {
        let part_length = u64::try_from(part.len()).unwrap_or(u64::MAX);
        for byte in part_length.to_le_bytes().iter().chain(part.as_bytes()) {
            left ^= u64::from(*byte);
            left = left.wrapping_mul(STORAGE_HASH_PRIME);
            right ^= u64::from(*byte);
            right = right.wrapping_mul(STORAGE_HASH_PRIME).rotate_left(7);
        }
    }
    format!("{left:016x}{right:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value as JsonValue;

    #[test]
    fn layout_derives_vault_prefixes_and_legacy_names() {
        let layout = plan_indexed_db_storage_layout_json("plugin", "C:/Vaults/Example", "Example");
        let document = serde_json::from_str::<JsonValue>(&layout).unwrap_or_default();
        let prefixes = document
            .get("ownedVaultPrefixes")
            .and_then(JsonValue::as_array)
            .cloned()
            .unwrap_or_default();
        assert_eq!(prefixes.len(), 2);
        assert!(document.to_string().contains("rag-v2:"));
        assert!(document.to_string().contains("rag-v3:"));
        assert_eq!(
            document.get("cleanupLegacyNames"),
            Some(&json!([
                "plugin:Example:VectorStore",
                "plugin:Example:BM25Index"
            ]))
        );
    }

    #[test]
    fn layout_rejects_empty_identity() {
        assert_eq!(
            plan_indexed_db_storage_layout_json("plugin", " ", "Example"),
            ""
        );
        assert_eq!(
            plan_indexed_db_storage_layout_json(" ", "vault", "Example"),
            ""
        );
    }

    #[test]
    fn plugin_file_maintenance_deletes_only_owned_stale_artifacts() {
        let input = r#"{
          "records": [
            {"path":".obsidian/plugins/superpower-inside/agent-diagnostics.json.tmp-1","mtime":1,"size":10},
            {"path":".obsidian/plugins/superpower-inside/tern_engine_bg.wasm.download-1.tmp","mtime":1,"size":10},
            {"path":".obsidian/plugins/superpower-inside/data.json.tmp-user","mtime":1,"size":10},
            {"path":".superpower-inside/vectors.json.tmp-1","mtime":1,"size":10},
            {"path":".superpower-inside/vectors.json","mtime":1,"size":10},
            {"path":"notes/user.md","mtime":1,"size":10}
          ],
          "pluginDirectory":".obsidian/plugins/superpower-inside",
          "legacyDataDirectory":".superpower-inside",
          "eventLogPath":".obsidian/plugins/superpower-inside/agent-diagnostics.ndjson",
          "now":10000,
          "staleTempAgeMs":1000,
          "maxEventLogBytes":1024,
          "allowLegacyCleanup":true,
          "maxDeletions":16
        }"#;

        let plan = plan_plugin_owned_file_maintenance_json(input);

        assert!(plan.contains("agent-diagnostics.json.tmp-1"));
        assert!(plan.contains("tern_engine_bg.wasm.download-1.tmp"));
        assert!(plan.contains("vectors.json.tmp-1"));
        assert!(plan.contains("vectors.json"));
        assert!(!plan.contains("data.json.tmp-user"));
        assert!(!plan.contains("notes/user.md"));
    }

    #[test]
    fn plugin_file_maintenance_preserves_recent_temps_and_bounds_diagnostics_log() {
        let input = r#"{
          "records": [
            {"path":".obsidian/plugins/superpower-inside/agent-diagnostics.json.tmp-recent","mtime":9500,"size":10},
            {"path":".obsidian/plugins/superpower-inside/agent-diagnostics.ndjson","mtime":9500,"size":2048},
            {"path":".superpower-inside/bm25-index.json","mtime":1,"size":10}
          ],
          "pluginDirectory":".obsidian/plugins/superpower-inside",
          "legacyDataDirectory":".superpower-inside",
          "eventLogPath":".obsidian/plugins/superpower-inside/agent-diagnostics.ndjson",
          "now":10000,
          "staleTempAgeMs":1000,
          "maxEventLogBytes":1024,
          "allowLegacyCleanup":false,
          "maxDeletions":16
        }"#;

        let plan: JsonValue = serde_json::from_str(&plan_plugin_owned_file_maintenance_json(input))
            .unwrap_or_default();

        assert_eq!(
            plan.get("deletePaths")
                .and_then(JsonValue::as_array)
                .map(Vec::len),
            Some(0)
        );
        assert_eq!(
            plan.get("rotateEventLogPath").and_then(JsonValue::as_str),
            Some(".obsidian/plugins/superpower-inside/agent-diagnostics.ndjson")
        );
    }
}
