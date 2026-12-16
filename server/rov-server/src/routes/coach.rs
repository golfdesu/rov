//! `/draft/coach-brief` (`routes/predict.py`), its fact bundle and the Gemini provider (`game_plan.py`).

use std::sync::{Arc, LazyLock};

use axum::body::Bytes;
use axum::extract::State;
use regex::Regex;
use rov_core::game_plan::types::GamePlanRequest;
use rov_db::{COACH_BRIEF_COOLDOWN_SECONDS, CoachBriefAdmission, coach_brief_quota_window};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use crate::auth::required_user;
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model;
use crate::routes::auth::verify_expected_user;
use crate::routes::predict::coach_daily_limit;
use crate::schemas::predict::GAME_PLAN_REQ;
use crate::state::{AppState, blocking};
use crate::validate::read_body;

const COACH_PROMPT_VERSION: i64 = 4;
const HEADLINE_MAX: usize = 160;
const FIELD_MAX: usize = 500;
const BRIEF_FIELDS: [&str; 6] =
    ["headline", "win_condition", "early_game", "mid_late_game", "teamfight_plan", "counter_items"];
const COUNTER_ITEM_HINTS: [(&str, [&str; 2]); 2] = [
    ("anti_heal", ["Curse of Death", "Soul Scroll"]),
    ("cleanse", ["Support Cleanse item (team cleanse)", "Purify (self cleanse)"]),
];
/// `CoachBrief.model_json_schema()`.
const BRIEF_SCHEMA: &str = r#"{"additionalProperties": false, "properties": {"headline": {"maxLength": 160, "minLength": 1, "title": "Headline", "type": "string"}, "win_condition": {"maxLength": 500, "minLength": 1, "title": "Win Condition", "type": "string"}, "early_game": {"maxLength": 500, "minLength": 1, "title": "Early Game", "type": "string"}, "mid_late_game": {"maxLength": 500, "minLength": 1, "title": "Mid Late Game", "type": "string"}, "teamfight_plan": {"maxLength": 500, "minLength": 1, "title": "Teamfight Plan", "type": "string"}, "counter_items": {"maxLength": 500, "minLength": 1, "title": "Counter Items", "type": "string"}}, "required": ["headline", "win_condition", "early_game", "mid_late_game", "teamfight_plan", "counter_items"], "title": "CoachBrief", "type": "object"}"#;

/// `coach_brief_facts`: the cache key and the facts sent to the provider.
pub fn coach_brief_facts(st: &AppState, payload: &Value) -> ApiResult<(String, Value)> {
    let invalid = || ApiError::new(422, "Invalid hero or lane in the finalized draft");
    let mut req: GamePlanRequest = serde_json::from_value(payload.clone()).map_err(|_| invalid())?;
    let mut blue = st.predictor.resolve_heroes(&req.blue_picks).map_err(|_| invalid())?;
    let mut red = st.predictor.resolve_heroes(&req.red_picks).map_err(|_| invalid())?;
    blue.sort();
    red.sort();
    req.blue_picks = blue.clone();
    req.red_picks = red.clone();
    let tables = st.plan_tables()?;
    let plan = rov_core::game_plan::plan::build_game_plan(&req, &st.predictor, &tables.facts, &tables.knowledge)
        .map_err(|_| invalid())?;
    let mut facts = serde_json::to_value(&plan).map_err(|e| ApiError::new(500, e.to_string()))?;
    let (allies, enemies) = if req.perspective == "blue" { (blue, red) } else { (red, blue) };
    let mut hints = Map::new();
    for alert in facts["alerts"].as_array().into_iter().flatten() {
        let kind = alert["kind"].as_str().unwrap_or_default();
        if let Some((_, items)) = COUNTER_ITEM_HINTS.iter().find(|(k, _)| *k == kind) {
            hints.insert(kind.to_string(), json!(items));
        }
    }
    facts["ally_heroes"] = json!(allies);
    facts["enemy_heroes"] = json!(enemies);
    facts["counter_item_hints"] = Value::Object(hints);
    // The facts are included so a corrected lane or updated data cannot reuse an obsolete brief.
    let identity = json!([COACH_PROMPT_VERSION, st.config.gemini_model, req.lang, facts]);
    let key = hex::encode(Sha256::digest(rov_core::pyjson::dumps_ascii(&identity).as_bytes()));
    Ok((key, facts))
}

/// `_trim_brief_text`: cut at a sentence end, else a word break, else before combining marks; counted in
/// code points.
fn trim_brief_text(text: &str, limit: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= limit {
        return text.to_string();
    }
    let prefix: String = chars[..limit - 1].iter().collect();
    let char_at = |byte: usize| prefix[..byte].chars().count();
    let take = |n: usize| -> String { chars[..n].iter().collect() };
    static SENTENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[!?。！？]|[.]\s|\n").unwrap());
    let sentence = &*SENTENCE;
    let sentence_end = sentence.find_iter(&prefix).map(|m| char_at(m.end())).max().unwrap_or(0);
    if sentence_end >= limit / 2 {
        return py_rstrip(&take(sentence_end));
    }
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
    let word = &*WORD;
    let word_end = word.find_iter(&prefix).map(|m| char_at(m.start())).max().unwrap_or(0);
    if word_end >= limit / 2 {
        return py_rstrip(&take(word_end)) + "…";
    }
    // A line in Thai may have no explicit word breaks. Keep the final combining marks with their base.
    let mut end = limit - 1;
    while end > 1 && chars[end].general_category_group() == GeneralCategoryGroup::Mark {
        end -= 1;
    }
    py_rstrip(&take(end)) + "…"
}

fn py_rstrip(s: &str) -> String {
    s.trim_end_matches(|c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c)).to_string()
}

fn py_strip(s: &str) -> &str {
    rov_db::py_strip(s)
}

/// `CoachBriefDraft.model_validate_json` then the trimmed `CoachBrief`; None when the text does not fit.
fn parse_brief(content: &str) -> Option<Value> {
    let draft: Map<String, Value> = serde_json::from_str::<Value>(content).ok()?.as_object()?.clone();
    if draft.keys().any(|k| !BRIEF_FIELDS.contains(&k.as_str())) {
        return None;
    }
    let mut brief = Map::new();
    for field in BRIEF_FIELDS {
        let text = py_strip(draft.get(field)?.as_str()?);
        if text.is_empty() {
            return None;
        }
        let limit = if field == "headline" { HEADLINE_MAX } else { FIELD_MAX };
        let trimmed = trim_brief_text(text, limit);
        let trimmed = py_strip(&trimmed).to_string();
        let n = trimmed.chars().count();
        if n == 0 || n > limit {
            return None;
        }
        brief.insert(field.to_string(), Value::String(trimmed));
    }
    Some(Value::Object(brief))
}

/// `generate_coach_brief`; the error is the code the route reports (`provider_timeout`, `provider_unavailable`).
async fn generate_coach_brief(st: &AppState, facts: &Value, lang: &str) -> Result<Value, &'static str> {
    let cfg = &st.config;
    let language = if lang == "th" { "Thai" } else { "English" };
    let instruction = format!(
        "You are an Arena of Valor coach. Write a 30-second spoken brief in {language}. \
         Keep the headline within 80 characters and each other field within 220 characters and one or two short sentences. \
         Use only the provided fact JSON. Do not invent hero skills, patch notes, item names, timing, \
         numbers or lane assignments that are absent from the facts. Use short, actionable sentences. \
         Use the counter-item hints only for the matching alert. \
         For early_game, use the early_macro calls to prioritize the first rotation, jungle defense or invade, \
         and the opening objective. Keep their conditions and uncertainty. \
         If a field has no supporting facts, say briefly that there is no specific advice for it. \
         Return a JSON object matching the schema."
    );
    let mut generation = json!({
        "candidateCount": 1,
        "maxOutputTokens": 1024,
        "responseMimeType": "application/json",
        "responseJsonSchema": serde_json::from_str::<Value>(BRIEF_SCHEMA).unwrap(),
    });
    let model = &cfg.gemini_model;
    if model.starts_with("gemini-2.5-flash") {
        generation["thinkingConfig"] = json!({"thinkingBudget": 0});
    } else if model == "gemini-3.5-flash-lite" {
        generation["thinkingConfig"] = json!({"thinkingLevel": "minimal"});
    }
    let body = json!({
        "systemInstruction": {"parts": [{"text": instruction}]},
        "contents": [{"role": "user", "parts": [{"text": rov_core::pyjson::dumps_compact(facts)}]}],
        "generationConfig": generation,
    });
    let url = format!("{}/v1beta/models/{model}:generateContent", cfg.gemini_base_url.trim_end_matches('/'));
    let call = async {
        let client = reqwest::Client::builder()
            .timeout(cfg.coach_provider_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "provider_unavailable")?;
        let resp = client
            .post(url)
            .header("x-goog-api-key", &cfg.gemini_api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| if e.is_timeout() { "provider_timeout" } else { "provider_unavailable" })?;
        if !resp.status().is_success() {
            return Err("provider_unavailable");
        }
        let data: Value =
            resp.json().await.map_err(|e| if e.is_timeout() { "provider_timeout" } else { "provider_unavailable" })?;
        let candidate = data.get("candidates").and_then(|c| c.get(0)).ok_or("provider_unavailable")?;
        let finish = candidate.get("finishReason").ok_or("provider_unavailable")?;
        if !matches!(finish.as_str(), Some("STOP" | "MAX_TOKENS")) {
            return Err("provider_unavailable");
        }
        let parts = candidate.get("content").and_then(|c| c.get("parts")).and_then(Value::as_array);
        let mut content = String::new();
        for part in parts.ok_or("provider_unavailable")? {
            let thought = part.get("thought").is_some_and(truthy);
            if let Some(text) = part.get("text")
                && !thought
            {
                content.push_str(text.as_str().ok_or("provider_unavailable")?);
            }
        }
        parse_brief(&content).ok_or("provider_unavailable")
    };
    tokio::time::timeout(cfg.coach_provider_timeout, call).await.unwrap_or(Err("provider_timeout"))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn coach_error(
    status: u16,
    code: &str,
    remaining: i64,
    reset_at: i64,
    limit: i64,
    retry_after: Option<i64>,
) -> ApiError {
    let err = ApiError::new(
        status,
        json!({
            "code": code, "remaining_today": remaining, "daily_limit": limit, "reset_at": reset_at,
            "retry_after_seconds": retry_after,
        }),
    );
    match retry_after.filter(|r| *r != 0) {
        Some(r) => err.with_header("retry-after", &r.to_string()),
        None => err,
    }
}

fn response(limit: i64, remaining: i64, reset_at: i64, brief: Value, cached: bool) -> PyJson {
    PyJson::ok(json!({
        "daily_limit": limit, "remaining_today": remaining, "reset_at": reset_at, "brief": brief, "cached": cached,
    }))
}

/// Releases the cache lease if the request is dropped while the provider is working (the client went away), so the
/// next request for the same draft is not held off until the lease expires.
struct LeaseGuard {
    st: Arc<AppState>,
    key: String,
    reserved_at: i64,
    armed: bool,
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let (st, key, reserved_at) = (self.st.clone(), std::mem::take(&mut self.key), self.reserved_at);
        let release = move || {
            let _ = st.db.finish_coach_brief(&key, reserved_at, None);
        };
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => drop(handle.spawn_blocking(release)),
            Err(_) => release(),
        }
    }
}

/// What the route does after the database admission.
enum Next {
    Done(PyJson),
    Generate { user_id: i64, limit: i64, key: String, facts: Value, lang: String, admission: CoachBriefAdmission },
}

pub async fn coach_brief(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    let next = blocking(&st, move |st| -> ApiResult<Next> {
        let user = required_user(st, &ctx)?;
        let payload = model::body(&GAME_PLAN_REQ, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        if !st.limiters.game_plan.check_and_record(&ctx.client_ip(&st.config)) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let limit = coach_daily_limit(st, &user)?;
        if limit == 0 {
            return Err(ApiError::new(403, json!({"code": "pro_required"})));
        }
        if !st.config.coach_brief_enabled() {
            return Err(ApiError::new(503, json!({"code": "coach_disabled"})));
        }
        let (key, facts) = coach_brief_facts(st, &payload)?;
        let cap = st.config.coach_brief_global_daily_cap;
        let admission = st.db.reserve_coach_brief(user.id, &key, limit, cap, st.db.now())?;
        if let Some(brief_json) = &admission.brief_json {
            let brief: Value = serde_json::from_str(brief_json).map_err(|e| ApiError::new(500, e.to_string()))?;
            return Ok(Next::Done(response(limit, admission.remaining, admission.reset_at, brief, true)));
        }
        if admission.reserved_at.is_none() {
            let status = if admission.status == "global_limit" { 503 } else { 429 };
            let a = &admission;
            return Err(coach_error(status, a.status, a.remaining, a.reset_at, limit, a.retry_after));
        }
        let lang = payload["lang"].as_str().unwrap_or("th").to_string();
        Ok(Next::Generate { user_id: user.id, limit, key, facts, lang, admission })
    })
    .await?;
    let Next::Generate { user_id, limit, key, facts, lang, admission } = next else {
        let Next::Done(resp) = next else { unreachable!() };
        return Ok(resp);
    };
    let mut lease =
        LeaseGuard { st: st.clone(), key: key.clone(), reserved_at: admission.reserved_at.unwrap_or(0), armed: true };
    let result = generate_coach_brief(&st, &facts, &lang).await;
    lease.armed = false;
    blocking(&st, move |st| {
        let reserved_at = admission.reserved_at.unwrap_or(0);
        let outcome = match &result {
            Ok(brief) => Ok(response(limit, admission.remaining, admission.reset_at, brief.clone(), false)),
            Err(code) => {
                let (day, _) = coach_brief_quota_window(reserved_at);
                st.db.refund_coach_brief(user_id, &day)?;
                let now = st.db.now();
                let (remaining, reset_at) = st.db.get_coach_brief_quota(user_id, limit, now)?;
                let retry_after = 0.max(reserved_at + COACH_BRIEF_COOLDOWN_SECONDS - now);
                let retry = (retry_after != 0).then_some(retry_after);
                Err(coach_error(503, code, remaining, reset_at, limit, retry))
            }
        };
        let brief_json = result.as_ref().ok().map(rov_core::pyjson::dumps_compact);
        st.db.finish_coach_brief(&key, reserved_at, brief_json.as_deref())?;
        outcome
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_like_python() {
        // _trim_brief_text("Short. " + "word " * 20, 30) -> "Short. word word word word…"
        assert_eq!(trim_brief_text(&format!("Short. {}", "word ".repeat(20)), 30), "Short. word word word word…");
        assert_eq!(trim_brief_text("One sentence here. Then more text follows", 30), "One sentence here.");
        assert_eq!(trim_brief_text("abc", 30), "abc");
        // A Thai line with no breaks backs off before the combining mark at the cut.
        let thai = format!("{}\u{0e31}{}", "\u{0e01}".repeat(10), "\u{0e02}".repeat(30));
        assert_eq!(trim_brief_text(&thai, 11), format!("{}…", "\u{0e01}".repeat(9)));
    }
}
