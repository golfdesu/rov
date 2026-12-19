//! Per-account gifts that activate as manual grants only when claimed.

use rusqlite::{Connection, params};
use serde_json::json;

use crate::billing::extended_pass;
use crate::conn::Begin;
use crate::util::{all_obj, get_i64, get_str, one_obj};
use crate::{DbResult, Obj, UserDatabase, normalize_username, pass_tier_name, value_err};

const CLAIM_WINDOW: i64 = 30 * 24 * 60 * 60;

impl UserDatabase {
    pub fn create_pass_gift(
        &self,
        created_by_user_id: Option<i64>,
        target_user_id: Option<i64>,
        target_username: Option<&str>,
        tier: &str,
        days: i64,
        reason: Option<&str>,
    ) -> DbResult<Obj> {
        if target_user_id.is_some() == target_username.is_some() {
            return value_err("Specify a single recipient");
        }
        let Some(name) = pass_tier_name(tier).filter(|_| (1..=90).contains(&days)) else {
            return value_err("Invalid gift tier or duration");
        };
        if reason.is_some_and(|r| r.chars().count() > 200) {
            return value_err("Gift reason exceeds 200 characters");
        }
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let target = if let Some(name) = target_username {
                let name = normalize_username(name.strip_prefix('@').unwrap_or(name))?;
                one_obj(conn, "SELECT id FROM users WHERE username = ?", [name])?
            } else {
                one_obj(conn, "SELECT id FROM users WHERE id = ?", [target_user_id])?
            };
            let Some(target) = target else { return value_err("gift_recipient_not_found") };
            let user_id = get_i64(&target, "id");
            let now = self.now();
            if let Some(pass) = Self::user_pass_status_in(conn, user_id, now)? {
                if pass.source == "team_member" {
                    return value_err("recipient_group_member");
                }
                let (new_tier, _, _) = extended_pass(Some(&pass.tier), pass.expires_at, tier, days, now);
                if new_tier != tier {
                    return value_err("recipient_has_higher_tier");
                }
            }
            let claim_by = now + CLAIM_WINDOW;
            conn.execute(
                "INSERT INTO pass_gifts (user_id, tier, days, reason, created_by_user_id, created_at, claim_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![user_id, tier, days, reason, created_by_user_id, now, claim_by],
            )?;
            let gift_id = conn.last_insert_rowid();
            let deadline = Self::inbox_expiry_label(claim_by);
            Self::insert_system_inbox_message(
                conn,
                user_id,
                "billing",
                &format!("pass_gift:{gift_id}"),
                now,
                (
                    "You have a gift from the MiniDraft team",
                    &format!("You received a {days}-day {name} gift. Check your claim status in Profile or Plans before {deadline}."),
                ),
                (
                    "คุณได้รับของขวัญจากทีมงาน",
                    &format!("คุณได้รับแพ็ก {name} ฟรี {days} วัน ตรวจสอบสิทธิ์และกดรับได้ที่หน้าโปรไฟล์หรือแพ็กเกจ ก่อน {deadline}"),
                ),
            )?;
            Ok(json!({
                "id": gift_id, "user_id": user_id, "tier": tier, "days": days,
                "reason": reason, "created_by_user_id": created_by_user_id, "created_at": now,
                "claim_by": claim_by, "claimed_at": null,
            })
            .as_object()
            .unwrap()
            .clone())
        })
    }

    pub fn pending_pass_gift(&self, user_id: i64, now: i64) -> DbResult<Option<Obj>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Ok(Self::pending_pass_gift_in(conn, user_id, now)?))
    }

    pub(crate) fn pending_pass_gift_in(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<Obj>> {
        let mut gifts = all_obj(
            conn,
            "SELECT id, tier, days, claim_by FROM pass_gifts
             WHERE user_id = ? AND claimed_at IS NULL AND claim_by > ? ORDER BY created_at, id",
            params![user_id, now],
        )?;
        if gifts.is_empty() {
            return Ok(None);
        }
        let pass = Self::user_pass_status_in(conn, user_id, now)?;
        let (index, blocked_reason, blocked_until) = match pass {
            None => (0, None, None),
            Some(p) if p.source == "team_member" => (0, Some("group_member"), Some(p.expires_at)),
            Some(p) => {
                let claimable = gifts.iter().position(|gift| {
                    let tier = get_str(gift, "tier");
                    let (new_tier, _, _) = extended_pass(Some(&p.tier), p.expires_at, tier, get_i64(gift, "days"), now);
                    new_tier == tier
                });
                match claimable {
                    Some(index) => (index, None, None),
                    None => (0, Some("higher_tier_active"), Some(p.expires_at)),
                }
            }
        };
        let mut gift = gifts.swap_remove(index);
        gift.insert("blocked_reason".into(), json!(blocked_reason));
        gift.insert("blocked_until".into(), json!(blocked_until));
        Ok(Some(gift))
    }

    pub fn claim_pass_gift(&self, user_id: i64, gift_id: i64) -> DbResult<Obj> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let Some(gift) = one_obj(
                conn,
                "SELECT tier, days, claim_by, claimed_at FROM pass_gifts WHERE id = ? AND user_id = ?",
                params![gift_id, user_id],
            )?
            else {
                return value_err("gift_not_found");
            };
            let now = self.now();
            if !gift["claimed_at"].is_null() {
                return value_err("gift_already_claimed");
            }
            if get_i64(&gift, "claim_by") <= now {
                return value_err("gift_expired");
            }
            let tier = get_str(&gift, "tier");
            let expires_at = Self::grant_pass_in(conn, user_id, tier, get_i64(&gift, "days"), now)?;
            conn.execute("UPDATE pass_gifts SET claimed_at = ? WHERE id = ?", params![now, gift_id])?;
            let source = Self::user_pass_status_in(conn, user_id, now)?.map_or("manual".into(), |p| p.source);
            Ok(json!({"tier": tier, "expires_at": expires_at, "source": source}).as_object().unwrap().clone())
        })
    }
}
