//! Game plan copy exported from Python (`data/game_plan_text.json`): `[thai, english]` pairs.

use serde_json::Value;
use std::sync::LazyLock;

pub static TEXT: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../data/game_plan_text.json")).expect("game_plan_text.json")
});

/// `TABLE[key][lang]` for a table of `[th, en]` pairs, or `TABLE[key][sub][lang]` with `sub`.
pub fn text(table: &str, path: &[&str], lang: usize) -> String {
    let mut v = &TEXT[table];
    for p in path {
        v = &v[*p];
    }
    v[lang].as_str().unwrap_or_default().to_string()
}
