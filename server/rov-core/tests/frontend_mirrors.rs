//! Tables the frontend keeps its own copy of must match the Rust ones.

use std::path::Path;

use rov_core::catalog::HERO_OTHER_NAMES;
use rov_core::draft_steps::DRAFT_STEPS;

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
