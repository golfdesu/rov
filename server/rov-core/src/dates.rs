//! Match dates and hero rework cut-offs (port of `HERO_REWORKS` and `_match_date` in `src/backend/seo_data.py`).

use chrono::NaiveDate;

/// Mirror of `src/ml/hero_releases.HERO_REWORKS`: games before these dates use the old kit.
pub const HERO_REWORKS: [(&str, (i32, u32, u32)); 3] =
    [("Astrid", (2026, 3, 31)), ("Preyta", (2026, 9, 24)), ("Zanis", (2026, 10, 23))];

pub fn rework_date(hero: &str) -> Option<NaiveDate> {
    HERO_REWORKS.iter().find(|(h, _)| *h == hero).and_then(|(_, (y, m, d))| NaiveDate::from_ymd_opt(*y, *m, *d))
}

/// `"2025-08-14..."` or `"August 14, 2025 - 13:30"` to a date.
pub fn match_date(raw: &str) -> Option<NaiveDate> {
    let text = raw.trim();
    // `date.fromisoformat(text[:10])` for the common `YYYY-MM-DD` form.
    if let Some(head) = text.get(..10)
        && let Ok(d) = NaiveDate::parse_from_str(head, "%Y-%m-%d")
    {
        return Some(d);
    }
    let first = text.split(" - ").next().unwrap_or("").trim();
    NaiveDate::parse_from_str(first, "%B %d, %Y").ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_both_formats() {
        assert_eq!(match_date("2025-08-14"), NaiveDate::from_ymd_opt(2025, 8, 14));
        assert_eq!(match_date("August 14, 2025 - 13:30"), NaiveDate::from_ymd_opt(2025, 8, 14));
        assert_eq!(match_date("TBD"), None);
    }
}
