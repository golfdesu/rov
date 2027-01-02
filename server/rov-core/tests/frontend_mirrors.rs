//! Tables the frontend keeps its own copy of must match the Rust ones.

use std::path::Path;

use rov_core::catalog::HERO_OTHER_NAMES;
use rov_core::draft_steps::DRAFT_STEPS;
use rov_core::matchup_reasons::REASON_CATALOG;
use rov_core::seo::pages::TIER_MODE_TABS;

fn frontend(file: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/frontend/src").join(file);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The body of `const <name> ... = <open> ... <close>;` in a TypeScript file.
fn ts_block<'a>(src: &'a str, name: &str, open: char, close: char) -> &'a str {
    let start = src.find(&format!("const {name}")).unwrap_or_else(|| panic!("{name} not found"));
    let body = &src[start..];
    let begin = body.find(" = ").map(|i| i + 3).unwrap();
    assert!(body[begin..].starts_with(open), "{name} must start with {open}");
    let end = body[begin..].find(&format!("\n{close}")).unwrap_or_else(|| panic!("{name} has no closing {close}"));
    &body[begin + 1..begin + end]
}

#[test]
fn hero_search_aliases_match_the_server_list() {
    let src = frontend("utils/heroNames.ts");
    let block = ts_block(&src, "GLOBAL_ALIASES", '{', '}');
    let pairs: Vec<(String, String)> = block
        .lines()
        .filter_map(|line| {
            let (key, value) = line.trim().trim_end_matches(',').split_once(':')?;
            Some((key.trim().to_string(), value.trim().trim_matches('"').to_string()))
        })
        .collect();
    let expected: Vec<(String, String)> =
        HERO_OTHER_NAMES.iter().map(|(c, o)| (c.to_string(), o.to_string())).collect();
    assert_eq!(pairs, expected);
}

#[test]
fn frontend_draft_steps_match_the_server_order() {
    let src = frontend("types/draft.ts");
    let block = ts_block(&src, "CANONICAL_DRAFT_STEPS", '[', ']');
    let field = |line: &str, key: &str| -> String {
        let rest = &line
            [line.find(&format!("{key}: ")).unwrap_or_else(|| panic!("{key} missing in {line}")) + key.len() + 2..];
        rest.split([',', ' ']).next().unwrap().trim_matches('"').to_string()
    };
    let steps: Vec<(usize, u8, u8, u8)> = block
        .lines()
        .filter(|l| l.contains("step:"))
        .map(|l| {
            let action = u8::from(field(l, "action") == "pick");
            let side = u8::from(field(l, "side") == "red");
            (field(l, "step").parse().unwrap(), field(l, "phase").parse().unwrap(), action, side)
        })
        .collect();
    let expected: Vec<(usize, u8, u8, u8)> = DRAFT_STEPS.iter().map(|s| (s.idx, s.phase, s.action, s.side)).collect();
    assert_eq!(steps, expected);
}

fn ts_const_usize(file: &str, name: &str) -> usize {
    let src = frontend(file);
    let prefix = format!("const {name} = ");
    let start = src.find(&prefix).unwrap_or_else(|| panic!("{name} not found in {file}")) + prefix.len();
    let digits: String = src[start..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().unwrap_or_else(|e| panic!("{name} in {file} is not an integer: {e}"))
}

#[test]
fn frontend_input_limits_match_openapi() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/rust_parity/openapi.json");
    let spec: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let prop = |schema: &str, field: &str| &spec["components"]["schemas"][schema]["properties"][field];
    let num = |v: &serde_json::Value| v.as_u64().unwrap_or_else(|| panic!("expected integer, got {v}")) as usize;
    let opt_str_max = |v: &serde_json::Value| {
        v["maxLength"]
            .as_u64()
            .or_else(|| v["anyOf"].as_array().and_then(|arr| arr.iter().find_map(|s| s["maxLength"].as_u64())))
            .unwrap_or_else(|| panic!("no maxLength in {v}")) as usize
    };

    assert_eq!(
        ts_const_usize("utils/telemetry.ts", "MAX_EVENT_KEYS"),
        num(&prop("TelemetryEventRequest", "events")["maxProperties"])
    );
    // The per-key validator runs after decoding, so OpenAPI only exposes the key limit.
    let schema = Path::new(env!("CARGO_MANIFEST_DIR")).join("../rov-server/src/schemas/admin.rs");
    let validator = std::fs::read_to_string(schema).unwrap();
    let max_count = ts_const_usize("utils/telemetry.ts", "MAX_EVENT_COUNT");
    let telemetry_req_block =
        validator.split_once("impl Validate for TelemetryEventRequest").unwrap().1.split_once("\n}").unwrap().0;
    assert!(telemetry_req_block.contains(&format!("(1..={max_count}).contains(&n)")));
    let team_name = ts_const_usize("utils/draftSeries.ts", "TEAM_NAME_MAX_LENGTH");
    assert_eq!(team_name, num(&prop("HeroPoolUpsertRequest", "team_name")["maxLength"]));
    assert_eq!(team_name, num(&prop("CreateLiveRoomRequest", "team_a_name")["maxLength"]));

    let history_name = ts_const_usize("utils/draftSeries.ts", "HISTORY_NAME_MAX_LENGTH");
    assert_eq!(history_name, opt_str_max(prop("TeamHistoryRename", "name")));
    assert_eq!(history_name, num(&prop("TournamentRefSchema", "name")["maxLength"]));

    assert_eq!(
        ts_const_usize("utils/gameNotes.ts", "MAX_GAME_NOTE_LENGTH"),
        opt_str_max(prop("RecordedDraftGameSchema", "notes"))
    );
    assert_eq!(
        ts_const_usize("utils/gameNotes.ts", "MAX_GAME_TAG_LENGTH"),
        num(&prop("RecordedDraftGameSchema", "tags")["items"]["maxLength"])
    );
    assert_eq!(
        ts_const_usize("utils/gameNotes.ts", "MAX_GAME_TAGS"),
        num(&prop("RecordedDraftGameSchema", "tags")["maxItems"])
    );
    assert_eq!(
        ts_const_usize("utils/draftSeries.ts", "MAX_SERIES_ANCHOR_LENGTH"),
        opt_str_max(prop("RecordedDraftGameSchema", "seriesName"))
    );
    assert_eq!(
        ts_const_usize("utils/customTierList.ts", "MAX_TIER_LISTS"),
        num(&prop("TierListsSaveRequest", "lists")["maxItems"])
    );
    assert_eq!(
        ts_const_usize("utils/customTierList.ts", "MAX_TIER_ROWS"),
        num(&prop("CustomTierListSchema", "rows")["maxItems"])
    );
    assert_eq!(
        ts_const_usize("components/RankAssistantView.tsx", "MAX_HIDDEN"),
        num(&prop("RankedPredictRequest", "excluded_heroes")["maxItems"])
    );
    assert_eq!(
        ts_const_usize("api/gameLanes.ts", "GAMES_PER_REQUEST"),
        num(&prop("GameLanesRequest", "games")["maxItems"])
    );
}

#[test]
fn tier_mode_tabs_match_seo_prerender() {
    let src = frontend("components/TierListView.tsx");
    let block = ts_block(&src, "TIER_MODE_TABS", '[', ']');
    let field = |line: &str, key: &str| -> String {
        let rest = &line
            [line.find(&format!("{key}: ")).unwrap_or_else(|| panic!("{key} missing in {line}")) + key.len() + 2..];
        rest.split('"').nth(1).unwrap_or_else(|| panic!("{key} not quoted in {line}")).to_string()
    };
    let tabs: Vec<(String, String)> =
        block.lines().filter(|l| l.contains("value:")).map(|l| (field(l, "value"), field(l, "label"))).collect();
    let expected: Vec<(String, String)> = TIER_MODE_TABS.iter().map(|&(v, l)| (v.to_string(), l.to_string())).collect();
    assert_eq!(tabs, expected);
}

fn quoted_strings(block: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = block;
    while let Some(start) = rest.find('"') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('"') else { break };
        out.push(after[..end].to_string());
        rest = &after[end + 1..];
    }
    out
}

#[test]
fn telemetry_and_page_allowlists_match_server() {
    let admin_schema =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../rov-server/src/schemas/admin.rs"))
            .unwrap();
    let server_keys_block =
        admin_schema.split_once("pub const TELEMETRY_KEYS: &[&str] = &[").unwrap().1.split_once("];").unwrap().0;
    let server_keys = quoted_strings(server_keys_block);

    let fe_telemetry = frontend("utils/telemetry.ts");
    let fe_keys_block =
        fe_telemetry.split_once("export type TelemetryMetricKey =").unwrap().1.split_once(';').unwrap().0;
    let fe_keys = quoted_strings(fe_keys_block);
    assert_eq!(fe_keys, server_keys, "Frontend TelemetryMetricKey drifted from server TELEMETRY_KEYS");

    let common_schema =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../rov-server/src/schemas/common.rs"))
            .unwrap();
    let server_pages_block = common_schema
        .split_once("pub const TRACKED_PAGES:")
        .unwrap()
        .1
        .split_once('[')
        .unwrap()
        .1
        .split_once("];")
        .unwrap()
        .0;
    let server_pages = quoted_strings(server_pages_block);

    let fe_pages_src = frontend("utils/pageUsage.ts");
    let fe_pages_block = fe_pages_src
        .split_once("const TRACKED_PAGES: ReadonlySet<string> = new Set<TrackedPage>([")
        .unwrap()
        .1
        .split_once("]);")
        .unwrap()
        .0;
    let fe_pages = quoted_strings(fe_pages_block);
    assert_eq!(fe_pages, server_pages, "Frontend TRACKED_PAGES drifted from server PAGE_VISIT_REQ");
}

#[test]
fn frontend_themes_match_server_valid_themes() {
    let db_lib = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../rov-db/src/lib.rs")).unwrap();
    let server_block = db_lib
        .split_once("pub const VALID_THEMES:")
        .unwrap()
        .1
        .split_once('=')
        .unwrap()
        .1
        .split_once('[')
        .unwrap()
        .1
        .split_once("];")
        .unwrap()
        .0;
    let server_themes = quoted_strings(server_block);

    let fe_theme = frontend("utils/theme.ts");
    let fe_block = fe_theme.split_once("export type AppTheme =").unwrap().1.split_once(';').unwrap().0;
    let fe_themes = quoted_strings(fe_block);
    assert_eq!(fe_themes, server_themes, "Frontend AppTheme drifted from rov-db VALID_THEMES");
}

#[test]
fn frontend_global_ban_limits_match_server() {
    let common =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../rov-server/src/schemas/common.rs"))
            .unwrap();
    let rust_const = |name: &str| -> usize {
        let prefix = format!("pub const {name}: usize = ");
        let start = common.find(&prefix).unwrap_or_else(|| panic!("{name} not found")) + prefix.len();
        let digits: String = common[start..].chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse().unwrap()
    };
    assert_eq!(ts_const_usize("utils/draft.ts", "MAX_TEAM_GLOBAL_BANS"), rust_const("MAX_TEAM_GLOBAL_BANS"));
    assert_eq!(ts_const_usize("utils/draft.ts", "MAX_UNIVERSAL_GLOBAL_BANS"), rust_const("MAX_UNIVERSAL_GLOBAL_BANS"));
    assert_eq!(ts_const_usize("utils/draft.ts", "MAX_EFFECTIVE_MASKED_BANS"), rust_const("MAX_EFFECTIVE_GLOBAL_BANS"));
}

#[test]
fn frontend_matchup_reason_labels_match_server_catalog() {
    let src = frontend("utils/matchupReasons.ts");
    let block = ts_block(&src, "MATCHUP_REASON_LABELS", '{', '}');
    let pairs: Vec<(String, String)> = block
        .lines()
        .filter_map(|line| {
            let (key, value) = line.trim().trim_end_matches(',').split_once(':')?;
            Some((key.trim().to_string(), value.trim().trim_matches('"').to_string()))
        })
        .collect();
    let expected: Vec<(String, String)> =
        REASON_CATALOG.iter().map(|(_, code, th, _)| ((*code).to_string(), (*th).to_string())).collect();
    assert_eq!(pairs, expected, "Frontend MATCHUP_REASON_LABELS drifted from rov-core REASON_CATALOG");
}
