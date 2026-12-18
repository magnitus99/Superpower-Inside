//! 프로바이더 연결 상태와 채팅 모델 선택 정책.
//!
//! 호스트는 저장된 연결·모델 스냅샷만 전달한다. 이 모듈은 실제 사용 가능한
//! 채팅 모델과 기본 선택을 결정하며 네트워크나 저장소에는 접근하지 않는다.

use std::collections::BTreeSet;

use serde_json::{Value as JsonValue, json};
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Clone, Copy)]
/// 설정 화면과 실행 경계에서 공유하는 프로바이더 준비 상태.
enum ProviderTone {
    /// 지원 모델의 연결 검증이 하나 이상 성공한 상태.
    Ready,
    /// 필수 연결 정보와 모델은 있지만 아직 검증하지 않은 상태.
    Configured,
    /// 실행에 필요한 API 키가 없는 상태.
    NeedsKey,
    /// `OpenAI` 호환 endpoint URL이 없는 상태.
    NeedsUrl,
    /// 현재 strategy가 지원하는 모델이 없는 상태.
    NeedsModels,
    /// 지원 모델을 모두 검증했지만 전부 실패한 상태.
    Failed,
    /// 사용자가 연결을 꺼 둔 상태.
    Disabled,
}

impl ProviderTone {
    /// TypeScript wire contract에서 사용하는 상태 문자열을 반환한다.
    const fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Configured => "configured",
            Self::NeedsKey => "needs-key",
            Self::NeedsUrl => "needs-url",
            Self::NeedsModels => "needs-models",
            Self::Failed => "failed",
            Self::Disabled => "disabled",
        }
    }
}

/// 호스트가 전달한 모델 한 개의 검증 스냅샷.
struct ProviderModelInput<'a> {
    /// 프로바이더와 모델을 함께 식별하는 canonical 참조.
    value: &'a str,
    /// 모델 선택 UI에 표시할 이름.
    label: &'a str,
    /// 마지막 연결 검증 상태.
    verification_status: &'a str,
}

/// 호스트가 판정한 API 키 상태.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ApiKeyState {
    /// 이 연결은 API 키를 요구하지 않는다.
    NotRequired,
    /// API 키가 필요하지만 아직 설정되지 않았다.
    Missing,
    /// API 키가 설정됐다.
    Present,
}

/// 상태 판정에 필요한 프로바이더 입력 스냅샷.
struct ProviderInput<'a> {
    /// provider transport 전략 식별자.
    strategy: &'a str,
    /// 사용자가 연결을 활성화했는지 여부.
    enabled: bool,
    /// 호스트가 base URL까지 고려해 판정한 API 키 상태.
    api_key: ApiKeyState,
    /// 비어 있지 않은 endpoint URL이 설정됐는지 여부.
    base_url_configured: bool,
    /// 프로바이더에 등록된 모델 스냅샷.
    models: Vec<ProviderModelInput<'a>>,
}

/// 프로바이더 한 개의 표시 상태와 채팅 모델 사용 가능 여부를 계산한다.
///
/// 잘못된 입력은 빈 문자열을 반환해 호스트가 실패 닫힘으로 처리하도록 한다.
#[must_use]
#[wasm_bindgen]
pub fn plan_provider_profile_state_json(provider_json: &str) -> String {
    let Ok(value) = serde_json::from_str::<JsonValue>(provider_json) else {
        return String::new();
    };
    let Some(provider) = parse_provider(&value) else {
        return String::new();
    };
    let tone = provider_tone(&provider);
    let connection_usable = is_connection_usable(&provider);
    let chat_model_values = usable_model_values(&provider, connection_usable);
    let chat_usable = !chat_model_values.is_empty();

    json!({
        "tone": tone.as_str(),
        "chatSupported": true,
        "chatUsable": chat_usable,
        "chatModelValues": chat_model_values,
    })
    .to_string()
}

/// 모든 연결에서 등록된 채팅 모델을 정렬하고 저장된 기본 모델을 검증한다.
///
/// 검증 결과는 표시 상태에만 반영한다. 연결이 사용 가능하면 검증에 실패한
/// 모델도 선택할 수 있고, 저장된 기본 모델이 사라졌거나 연결이 해제됐을 때만
/// 다른 프로바이더로 조용히 전환하지 않고 빈 선택을 반환한다.
/// 잘못된 입력은 빈 문자열을 반환한다.
#[must_use]
#[wasm_bindgen]
pub fn plan_chat_model_state_json(providers_json: &str, configured_default: &str) -> String {
    let Ok(value) = serde_json::from_str::<JsonValue>(providers_json) else {
        return String::new();
    };
    let Some(provider_values) = value.as_array() else {
        return String::new();
    };

    let mut enabled_provider_count = 0_usize;
    let mut seen_values = BTreeSet::new();
    let mut options = Vec::<(String, String)>::new();
    for provider_value in provider_values {
        let Some(provider) = parse_provider(provider_value) else {
            return String::new();
        };
        if !is_connection_usable(&provider) || provider.models.is_empty() {
            continue;
        }
        enabled_provider_count = enabled_provider_count.saturating_add(1);
        for model in &provider.models {
            if seen_values.insert(model.value.to_owned()) {
                options.push((model.value.to_owned(), model.label.to_owned()));
            }
        }
    }
    options.sort_by(|left, right| left.1.cmp(&right.1).then_with(|| left.0.cmp(&right.0)));

    let selected_model = options
        .iter()
        .find(|(value, _label)| value == configured_default)
        .map_or("", |(value, _label)| value.as_str());
    let option_values = options
        .iter()
        .map(|(value, label)| json!({ "value": value, "label": label }))
        .collect::<Vec<_>>();

    json!({
        "options": option_values,
        "selectedModel": selected_model,
        "enabledProviderCount": enabled_provider_count,
        "availableModelCount": options.len(),
    })
    .to_string()
}

/// 연결 정보 변경 후 저장된 모델 검증 상태를 안전한 미확인 상태로 되돌린다.
///
/// 입력 상태가 wire contract를 벗어나면 빈 문자열을 반환한다.
#[must_use]
#[wasm_bindgen]
pub fn plan_provider_verification_reset_json(models_json: &str) -> String {
    let Ok(value) = serde_json::from_str::<JsonValue>(models_json) else {
        return String::new();
    };
    let Some(models) = value.as_array() else {
        return String::new();
    };
    let mut reset = Vec::with_capacity(models.len());
    for model in models {
        let Some(object) = model.as_object() else {
            return String::new();
        };
        let Some(chat_status) = object.get("chatStatus").and_then(JsonValue::as_str) else {
            return String::new();
        };
        if !is_verification_status(chat_status) {
            return String::new();
        }
        reset.push(json!({ "chatStatus": "unknown" }));
    }
    JsonValue::Array(reset).to_string()
}

/// JSON 값을 검증된 내부 프로바이더 입력으로 변환한다.
fn parse_provider(value: &JsonValue) -> Option<ProviderInput<'_>> {
    let object = value.as_object()?;
    let strategy = object.get("strategy")?.as_str()?;
    let enabled = object.get("enabled")?.as_bool()?;
    let api_key_configured = object.get("apiKeyConfigured")?.as_bool()?;
    let api_key_required = object
        .get("apiKeyRequired")
        .and_then(JsonValue::as_bool)
        .unwrap_or_else(|| requires_api_key(strategy));
    let api_key = if !api_key_required {
        ApiKeyState::NotRequired
    } else if api_key_configured {
        ApiKeyState::Present
    } else {
        ApiKeyState::Missing
    };
    let base_url_configured = object.get("baseUrlConfigured")?.as_bool()?;
    let model_values = object.get("models")?.as_array()?;
    if strategy.trim().is_empty() {
        return None;
    }
    let mut models = Vec::with_capacity(model_values.len());
    for model_value in model_values {
        let model = model_value.as_object()?;
        let value = model.get("value")?.as_str()?;
        let label = model.get("label")?.as_str()?;
        let verification_status = model.get("verificationStatus")?.as_str()?;
        if value.trim().is_empty()
            || label.trim().is_empty()
            || !is_verification_status(verification_status)
        {
            return None;
        }
        models.push(ProviderModelInput {
            value,
            label,
            verification_status,
        });
    }
    Some(ProviderInput {
        strategy,
        enabled,
        api_key,
        base_url_configured,
        models,
    })
}

/// 연결 필수값과 모델 검증 결과를 조합해 표시 상태를 계산한다.
fn provider_tone(provider: &ProviderInput<'_>) -> ProviderTone {
    if !provider.enabled {
        return ProviderTone::Disabled;
    }
    if provider.api_key == ApiKeyState::Missing {
        return ProviderTone::NeedsKey;
    }
    if requires_base_url(provider.strategy) && !provider.base_url_configured {
        return ProviderTone::NeedsUrl;
    }
    if provider.models.is_empty() {
        return ProviderTone::NeedsModels;
    }
    if provider
        .models
        .iter()
        .any(|model| model.verification_status == "success")
    {
        return ProviderTone::Ready;
    }
    if provider
        .models
        .iter()
        .any(|model| model.verification_status == "unknown")
    {
        return ProviderTone::Configured;
    }
    ProviderTone::Failed
}

/// 활성화와 strategy별 필수 연결 정보가 모두 충족됐는지 확인한다.
fn is_connection_usable(provider: &ProviderInput<'_>) -> bool {
    provider.enabled
        && provider.api_key != ApiKeyState::Missing
        && (!requires_base_url(provider.strategy) || provider.base_url_configured)
}

/// 연결이 사용 가능한 프로바이더의 모든 canonical 모델 참조를 반환한다.
/// 개별 검증 실패는 사용 가능 여부를 막지 않는다.
fn usable_model_values<'a>(
    provider: &'a ProviderInput<'a>,
    connection_usable: bool,
) -> Vec<&'a str> {
    if !connection_usable {
        return Vec::new();
    }
    provider.models.iter().map(|model| model.value).collect()
}

/// provider strategy의 기본 API 키 요구 여부. 호스트가 더 구체적인 값을 보내면 그 값을 쓴다.
fn requires_api_key(strategy: &str) -> bool {
    !matches!(strategy, "ollama" | "openAICompatible")
}

/// provider strategy가 명시적 endpoint URL을 요구하는지 확인한다.
fn requires_base_url(strategy: &str) -> bool {
    strategy == "openAICompatible"
}

/// wire 입력의 모델 검증 상태가 허용된 값인지 확인한다.
fn is_verification_status(status: &str) -> bool {
    matches!(status, "success" | "failed" | "unknown")
}

#[cfg(test)]
mod tests {
    use serde_json::{Value as JsonValue, json};

    use super::{
        plan_chat_model_state_json, plan_provider_profile_state_json,
        plan_provider_verification_reset_json,
    };

    #[test]
    fn chatgpt_requires_oauth_connection() {
        let mut provider = json!({
            "strategy": "openAIChatGPT", "enabled": true,
            "apiKeyConfigured": true, "baseUrlConfigured": false,
            "models": [
                {"value": "profile:subscription:model", "label": "ChatGPT / model", "verificationStatus": "success"}
            ]
        });
        let output = plan_provider_profile_state_json(&provider.to_string());
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();
        assert_eq!(parsed.get("tone"), Some(&json!("ready")));
        assert_eq!(parsed.get("chatUsable"), Some(&json!(true)));
        if let Some(configured) = provider.get_mut("apiKeyConfigured") {
            *configured = json!(false);
        }
        let output = plan_provider_profile_state_json(&provider.to_string());
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();
        assert_eq!(parsed.get("tone"), Some(&json!("needs-key")));
        assert_eq!(parsed.get("chatUsable"), Some(&json!(false)));
    }

    #[test]
    fn provider_state_requires_openai_compatible_url() {
        let output = plan_provider_profile_state_json(
            r#"{"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":false,"models":[{"value":"profile:local:auto","label":"Local / auto","verificationStatus":"unknown"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("tone").and_then(JsonValue::as_str),
            Some("needs-url")
        );
    }

    #[test]
    fn provider_state_distinguishes_verified_connection() {
        let output = plan_provider_profile_state_json(
            r#"{"strategy":"openRouter","enabled":true,"apiKeyConfigured":true,"baseUrlConfigured":true,"models":[{"value":"profile:remote:model","label":"Remote / model","verificationStatus":"success"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("tone").and_then(JsonValue::as_str),
            Some("ready")
        );
    }

    #[test]
    fn provider_state_keeps_partial_success_ready() {
        let output = plan_provider_profile_state_json(
            r#"{"strategy":"openRouter","enabled":true,"apiKeyConfigured":true,"baseUrlConfigured":true,"models":[{"value":"profile:remote:working","label":"Remote / working","verificationStatus":"success"},{"value":"profile:remote:broken","label":"Remote / broken","verificationStatus":"failed"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("tone").and_then(JsonValue::as_str),
            Some("ready")
        );
        assert_eq!(
            parsed.get("chatUsable").and_then(JsonValue::as_bool),
            Some(true)
        );
    }

    #[test]
    fn chat_model_state_filters_unusable_without_switching_provider() {
        let providers = r#"[
          {"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":false,"models":[{"value":"profile:missing:auto","label":"Missing / auto","verificationStatus":"unknown"}]},
          {"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":true,"models":[{"value":"profile:free:auto","label":"Free / auto","verificationStatus":"unknown"}]}
        ]"#;
        let output = plan_chat_model_state_json(providers, "profile:missing:auto");
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("selectedModel").and_then(JsonValue::as_str),
            Some("")
        );
    }

    #[test]
    fn chat_model_state_preserves_available_configured_default() {
        let providers = r#"[
          {"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":true,"models":[
            {"value":"profile:free:b","label":"Free / B","verificationStatus":"unknown"},
            {"value":"profile:free:a","label":"Free / A","verificationStatus":"unknown"}
          ]}
        ]"#;
        let output = plan_chat_model_state_json(providers, "profile:free:b");
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("selectedModel").and_then(JsonValue::as_str),
            Some("profile:free:b")
        );
    }

    #[test]
    fn provider_state_keeps_failed_models_usable_with_failure_tone() {
        let output = plan_provider_profile_state_json(
            r#"{"strategy":"openRouter","enabled":true,"apiKeyConfigured":true,"baseUrlConfigured":true,"models":[{"value":"profile:remote:broken","label":"Remote / broken","verificationStatus":"failed"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(parsed.get("tone"), Some(&json!("failed")));
        assert_eq!(parsed.get("chatUsable"), Some(&json!(true)));
        assert_eq!(
            parsed.get("chatModelValues"),
            Some(&json!(["profile:remote:broken"]))
        );
    }

    #[test]
    fn chat_model_state_keeps_failed_models_selectable() {
        let providers = r#"[
          {"strategy":"openRouter","enabled":true,"apiKeyConfigured":true,"baseUrlConfigured":true,"models":[
            {"value":"profile:remote:broken","label":"Remote / broken","verificationStatus":"failed"}
          ]},
          {"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":true,"models":[
            {"value":"profile:free:auto","label":"Free / auto","verificationStatus":"unknown"}
          ]}
        ]"#;
        let output = plan_chat_model_state_json(providers, "profile:remote:broken");
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed
                .get("enabledProviderCount")
                .and_then(JsonValue::as_u64),
            Some(2)
        );
        assert_eq!(
            parsed
                .get("availableModelCount")
                .and_then(JsonValue::as_u64),
            Some(2)
        );
        assert_eq!(
            parsed.get("selectedModel").and_then(JsonValue::as_str),
            Some("profile:remote:broken")
        );
    }

    #[test]
    fn chat_model_state_requires_explicit_initial_selection() {
        let providers = r#"[
          {"strategy":"openAICompatible","enabled":true,"apiKeyConfigured":false,"baseUrlConfigured":true,"models":[
            {"value":"profile:free:auto","label":"Free / auto","verificationStatus":"unknown"}
          ]}
        ]"#;
        let output = plan_chat_model_state_json(providers, "");
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed.get("selectedModel").and_then(JsonValue::as_str),
            Some("")
        );
        assert_eq!(
            parsed
                .get("availableModelCount")
                .and_then(JsonValue::as_u64),
            Some(1)
        );
    }

    #[test]
    fn provider_verification_reset_removes_stale_success_and_error_details() {
        let output = plan_provider_verification_reset_json(
            r#"[{"chatStatus":"success"},{"chatStatus":"unknown"}]"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();

        assert_eq!(
            parsed,
            json!([
                {"chatStatus":"unknown"},
                {"chatStatus":"unknown"}
            ])
        );
    }

    #[test]
    fn provider_state_uses_host_api_key_requirement() {
        let output = plan_provider_profile_state_json(
            r#"{"strategy":"ollama","enabled":true,"apiKeyConfigured":false,"apiKeyRequired":true,"baseUrlConfigured":true,"models":[{"value":"profile:ollama:cloud","label":"Ollama / cloud","verificationStatus":"unknown"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&output).unwrap_or_default();
        assert_eq!(
            parsed.get("tone").and_then(JsonValue::as_str),
            Some("needs-key")
        );

        let local = plan_provider_profile_state_json(
            r#"{"strategy":"ollama","enabled":true,"apiKeyConfigured":false,"apiKeyRequired":false,"baseUrlConfigured":true,"models":[{"value":"profile:ollama:local","label":"Ollama / local","verificationStatus":"unknown"}]}"#,
        );
        let parsed = serde_json::from_str::<JsonValue>(&local).unwrap_or_default();
        assert_eq!(
            parsed.get("tone").and_then(JsonValue::as_str),
            Some("configured")
        );
    }
}
