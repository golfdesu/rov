//! Tables the frontend keeps its own copy of must match the Rust ones.

use std::path::Path;

use rov_core::catalog::HERO_OTHER_NAMES;
use rov_core::draft_steps::DRAFT_STEPS;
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
