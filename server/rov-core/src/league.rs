//! Regional league conditioning (port of `src/backend/league_utils.py`).

pub const LEAGUE_NAMES: [&str; 4] = ["RPL", "AOG", "GCS", "INTL"];
pub const PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS: [f64; 4] = [0.32, 0.20, 0.30, 0.18];
pub const LEAGUE_SAMPLE_WEIGHTS: [f64; 4] = [1.05, 0.75, 1.35, 1.15];

/// Map a tournament or league string to 0 = RPL, 1 = AOG, 2 = GCS, 3 = INTL.
pub fn encode_league_id(league: &str) -> usize {
    let s = league.trim().to_uppercase();
    if s.contains("RPL") || s.contains("ROV PRO LEAGUE") {
        0
    } else if s.contains("AOG") || s.contains("ARENA OF GLORY") {
        1
    } else if s.contains("GCS") || s.contains("GARENA CHALLENGER") {
        2
    } else {
        3
    }
}

/// The 4-dim regional vector `(RPL, AOG, GCS, INTL)`.
pub fn league_vector(mode: &str) -> [f64; 4] {
    let m = mode.trim().to_uppercase();
    let m = if m.is_empty() { "GLOBAL".to_string() } else { m };
    match m.as_str() {
        "RPL" | "TH" | "ROV PRO LEAGUE" => [1.0, 0.0, 0.0, 0.0],
        "AOG" | "VN" | "ARENA OF GLORY" => [0.0, 1.0, 0.0, 0.0],
        "GCS" | "TW" | "GARENA CHALLENGER SERIES" => [0.0, 0.0, 1.0, 0.0],
        "INTL" | "APL" | "AIC" => [0.0, 0.0, 0.0, 1.0],
        _ => PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
    }
}
