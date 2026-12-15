//! Free Pro promo, PromptPay orders, pass status and history/practice limits (port of `userdb/billing.py`).

const DAY: i64 = 24 * 60 * 60;

/// Pass after a payment at `now`: (tier, expires_at, paid_until).
pub(crate) fn extended_pass(
    current_tier: Option<&str>,
    current_end: i64,
    tier: &str,
    days: i64,
    now: i64,
) -> (String, i64, i64) {
    let mut expires_at = now + days * DAY;
    let Some(cur) = current_tier.filter(|_| current_end > now) else {
        return (tier.to_string(), expires_at, expires_at);
    };
    let remaining_days = (current_end - now).div_euclid(DAY);
    if cur == tier {
        expires_at = current_end + days * DAY;
    } else if cur == "pro" && tier == "duo" {
        expires_at += remaining_days.div_euclid(2) * DAY;
    } else if tier == "team_pro" {
        expires_at += remaining_days.div_euclid(3) * DAY;
    } else {
        // A higher-tier pass appeared after checkout (e.g. granted by hand). The payment is already taken, so
        // never fail settlement: keep the higher tier and make it last at least as long as the paid pass would.
        return (cur.to_string(), current_end.max(expires_at), expires_at);
    }
    (tier.to_string(), expires_at, expires_at)
}
