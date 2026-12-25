//! Fail-safe helpers that record in-app admin notifications for key site events.

use chrono::TimeZone;
use rov_db::{AdminNotificationInput, AuthUser, SettledBillingOrder, pass_tier_name, thailand_tz};

use crate::state::AppState;

const FEEDBACK_PREVIEW_CHARS: usize = 140;

fn record(st: &AppState, input: &AdminNotificationInput<'_>) {
    if let Err(err) = st.db.record_admin_notification(input) {
        eprintln!("Failed to record admin notification ({}): {err:?}", input.kind);
    }
}

fn is_unreported_username(st: &AppState, username: &str) -> bool {
    let norm = username.trim().to_lowercase();
    !norm.is_empty() && st.config.unreported_usernames().iter().any(|name| *name == norm)
}

fn preview(raw: &str, max_chars: usize) -> String {
    let compact: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = compact.chars().take(max_chars).collect();
    if compact.chars().count() > max_chars {
        out.push('…');
    }
    out
}

fn format_bangkok_time(ts: i64) -> String {
    thailand_tz()
        .timestamp_opt(ts, 0)
        .single()
        .map_or_else(|| ts.to_string(), |dt| dt.format("%Y-%m-%d %H:%M").to_string())
}

fn format_amount(amount: i64, currency: &str) -> (String, String) {
    let major = amount / 100;
    let minor = (amount % 100).abs();
    if currency.eq_ignore_ascii_case("usd") {
        let s = format!("${major}.{minor:02}");
        (s.clone(), s)
    } else if minor == 0 {
        (format!("{major} THB"), format!("{major} บาท"))
    } else {
        (format!("{major}.{minor:02} THB"), format!("{major}.{minor:02} บาท"))
    }
}

pub fn notify_feedback(
    st: &AppState,
    user: Option<&AuthUser>,
    client_id: Option<&str>,
    feedback_id: i64,
    message: &str,
    page_context: Option<&str>,
) {
    if st.is_admin_activity(user, client_id) {
        return;
    }
    let actor_en = user.map_or_else(|| "Guest".to_string(), |u| format!("@{}", u.username));
    let actor_th = user.map_or_else(|| "ผู้เยี่ยมชม".to_string(), |u| format!("@{}", u.username));
    let ctx_suffix =
        page_context.map(str::trim).filter(|s| !s.is_empty()).map_or_else(String::new, |ctx| format!(" ({ctx})"));
    let snippet = preview(message, FEEDBACK_PREVIEW_CHARS);
    let dedupe = format!("feedback:{feedback_id}");
    record(
        st,
        &AdminNotificationInput {
            kind: "feedback",
            title: "New feedback",
            body: &format!("{actor_en}{ctx_suffix}: {snippet}"),
            title_th: "มีฟีดแบ็กใหม่",
            body_th: &format!("{actor_th}{ctx_suffix}: {snippet}"),
            actor_username: user.map(|u| u.username.as_str()),
            target_section: "messages",
            dedupe_key: Some(&dedupe),
        },
    );
}

pub fn notify_subscription(st: &AppState, order: &SettledBillingOrder) {
    if is_unreported_username(st, &order.username) {
        return;
    }
    let tier_name = pass_tier_name(&order.tier).unwrap_or(order.tier.as_str());
    let (amount_en, amount_th) = format_amount(order.amount, &order.currency);
    let (method_en, method_th) = match order.payment_method.as_str() {
        "card" => ("Card", "บัตร"),
        _ => ("PromptPay", "PromptPay"),
    };
    let actor =
        if order.username.is_empty() { format!("user #{}", order.user_id) } else { format!("@{}", order.username) };
    let dedupe = format!("subscription:{}", order.order_id);
    record(
        st,
        &AdminNotificationInput {
            kind: "subscription",
            title: &format!("New {tier_name} subscription"),
            body: &format!("{actor} paid {amount_en} ({method_en}) for {}-day {tier_name}.", order.days),
            title_th: &format!("มีคนสมัครแพ็ก {tier_name}"),
            body_th: &format!("{actor} ชำระ {amount_th} ({method_th}) แพ็ก {tier_name} {} วัน", order.days),
            actor_username: (!order.username.is_empty()).then_some(order.username.as_str()),
            target_section: "revenue",
            dedupe_key: Some(&dedupe),
        },
    );
}

pub fn notify_signup(st: &AppState, user: &AuthUser, provider: &str) {
    if st.is_admin_activity(Some(user), None) {
        return;
    }
    let (provider_en, provider_th) = match provider {
        "google" => ("Google", "Google"),
        "discord" => ("Discord", "Discord"),
        _ => ("Password", "รหัสผ่าน"),
    };
    let disp = user.display_name.trim();
    let name_extra = if !disp.is_empty() && !disp.eq_ignore_ascii_case(&user.username) {
        format!(" ({disp})")
    } else {
        String::new()
    };
    let dedupe = format!("signup:{}", user.id);
    record(
        st,
        &AdminNotificationInput {
            kind: "signup",
            title: "New account registered",
            body: &format!("@{}{name_extra} signed up via {provider_en}.", user.username),
            title_th: "มีสมาชิกใหม่สมัครใช้งาน",
            body_th: &format!("@{}{name_extra} สมัครสมาชิกผ่าน {provider_th}", user.username),
            actor_username: Some(user.username.as_str()),
            target_section: "members",
            dedupe_key: Some(&dedupe),
        },
    );
}

pub fn notify_promo_claim(st: &AppState, user: &AuthUser, expires_at: i64) {
    if st.is_admin_activity(Some(user), None) {
        return;
    }
    let expiry = format_bangkok_time(expires_at);
    let dedupe = format!("promo:{}:{expires_at}", user.id);
    record(
        st,
        &AdminNotificationInput {
            kind: "promo",
            title: "Free Pro promo claimed",
            body: &format!("@{} claimed the free Pro promo (until {expiry}).", user.username),
            title_th: "มีคนรับสิทธิ์โปร Pro ฟรี",
            body_th: &format!("@{} กดรับสิทธิ์ Pro ฟรีแล้ว (ถึง {expiry})", user.username),
            actor_username: Some(user.username.as_str()),
            target_section: "revenue",
            dedupe_key: Some(&dedupe),
        },
    );
}

pub fn notify_gift_claim(st: &AppState, user: &AuthUser, gift_id: i64, tier: &str, expires_at: i64) {
    if st.is_admin_activity(Some(user), None) {
        return;
    }
    let tier_name = pass_tier_name(tier).unwrap_or(tier);
    let expiry = format_bangkok_time(expires_at);
    let dedupe = format!("gift:{gift_id}");
    record(
        st,
        &AdminNotificationInput {
            kind: "gift",
            title: &format!("{tier_name} gift pass claimed"),
            body: &format!("@{} claimed a {tier_name} gift pass (expires {expiry}).", user.username),
            title_th: &format!("มีคนรับแพ็กของขวัญ {tier_name}"),
            body_th: &format!("@{} กดรับแพ็กของขวัญ {tier_name} แล้ว (หมดอายุ {expiry})", user.username),
            actor_username: Some(user.username.as_str()),
            target_section: "revenue",
            dedupe_key: Some(&dedupe),
        },
    );
}

pub fn notify_pricing_survey(st: &AppState, user: Option<&AuthUser>, client_id: Option<&str>, choice: &str) {
    if st.is_admin_activity(user, client_id) {
        return;
    }
    let actor_en = user.map_or_else(|| "Guest".to_string(), |u| format!("@{}", u.username));
    let actor_th = user.map_or_else(|| "ผู้เยี่ยมชม".to_string(), |u| format!("@{}", u.username));
    let (choice_en, choice_th) = if choice == "willing" {
        ("Willing to pay", "สนใจจ่าย")
    } else {
        ("Not ready yet", "ยังไม่พร้อมจ่าย")
    };
    record(
        st,
        &AdminNotificationInput {
            kind: "survey",
            title: "Pricing survey response",
            body: &format!("{actor_en} answered: {choice_en}."),
            title_th: "มีคนตอบแบบสำรวจราคา",
            body_th: &format!("{actor_th} ตอบว่า: {choice_th}"),
            actor_username: user.map(|u| u.username.as_str()),
            target_section: "revenue",
            dedupe_key: None,
        },
    );
}
