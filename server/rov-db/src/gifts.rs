//! Per-account gifts that activate only when claimed. They share the grant ledger (`pass_gifts`, kind `gift`)
//! and the grant rules (`free_grant_block`, `grant_pass_in`) with support grants and Free Pro campaigns.

use rusqlite::{Connection, params};
use serde_json::json;

use crate::conn::Begin;
use crate::grants::FreeGrant;
use crate::util::{all_obj, get_i64, get_str, one_obj, scalar_i64};
use crate::{DbResult, Obj, PassStatus, UserDatabase, normalize_username, pass_tier_name, value_err};

const CLAIM_WINDOW: i64 = 30 * 24 * 60 * 60;

/// Optional time-boxed gift campaign automatically issued to newly registered accounts (password & OAuth).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignupGiftCampaign {
    pub campaign_key: String,
    pub days: i64,
    pub claim_until: i64,
    pub reason: String,
    pub title_en: String,
    pub title_th: String,
}

impl SignupGiftCampaign {
    pub fn is_valid_key(key: &str) -> bool {
        (3..=80).contains(&key.len())
            && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':'))
            && !key.starts_with("free_pro_")
    }
}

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
        if reason.is_some_and(|r| r.chars().count() > 300) {
            return value_err("Gift reason exceeds 300 characters");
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
            match Self::free_grant_block(conn, user_id, tier, days, now)? {
                Some(("group_member", _)) => return value_err("recipient_group_member"),
                Some(("duo_transition", _)) => return value_err("recipient_duo_transition"),
                Some(("higher_tier_active", _)) => return value_err("recipient_has_higher_tier"),
                Some(("paid_pass_active", _)) => return value_err("recipient_paid_pass_active"),
                _ => {}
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
             WHERE user_id = ? AND kind = 'gift' AND claimed_at IS NULL AND claim_by > ?
             ORDER BY claim_by ASC, created_at ASC, id ASC",
            params![user_id, now],
        )?;
        if gifts.is_empty() {
            return Ok(None);
        }
        // Fetch current pass status and paid horizon once instead of repeating queries for every pending gift.
        let pass = Self::user_pass_status_in(conn, user_id, now)?;
        let paid_until = if pass.as_ref().is_some_and(|p| p.source != "team_member") {
            scalar_i64(
                conn,
                "SELECT COALESCE((SELECT paid_until FROM billing_passes WHERE user_id = ?), 0)",
                [user_id],
            )?
        } else {
            0
        };
        // The first gift that can be claimed now, else the first one with why it has to wait.
        let mut first_block = None;
        let mut claimable = None;
        for (index, gift) in gifts.iter().enumerate() {
            match Self::free_grant_block_for_pass(
                pass.as_ref(),
                paid_until,
                get_str(gift, "tier"),
                get_i64(gift, "days"),
                now,
            ) {
                None => {
                    claimable = Some(index);
                    break;
                }
                Some(block) => {
                    first_block.get_or_insert(block);
                }
            }
        }
        let (index, blocked_reason, blocked_until) = match (claimable, first_block) {
            (Some(index), _) => (index, None, None),
            (None, block) => (0, block.map(|b| b.0), block.map(|b| b.1)),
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
                "SELECT tier, days, claim_by, claimed_at, campaign_key FROM pass_gifts WHERE id = ? AND user_id = ? AND kind = 'gift'",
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
            let days = get_i64(&gift, "days");
            if let Some((reason, _)) = Self::free_grant_block(conn, user_id, tier, days, now)? {
                return value_err(reason);
            }
            let grant = FreeGrant { kind: "gift", tier, days, ..FreeGrant::default() };
            let expires_at = Self::grant_pass_in(conn, user_id, &grant, now)?;
            conn.execute("UPDATE pass_gifts SET claimed_at = ? WHERE id = ?", params![now, gift_id])?;
            let source = Self::user_pass_status_in(conn, user_id, now)?.map_or("manual".into(), |p| p.source);
            let campaign_key = gift.get("campaign_key").cloned().unwrap_or(serde_json::Value::Null);
            Ok(json!({
                "tier": tier,
                "expires_at": expires_at,
                "source": source,
                "campaign_key": campaign_key,
            })
            .as_object()
            .unwrap()
            .clone())
        })
    }

    /// Issue a one-shot campaign gift to every eligible existing account (anti-smurf: reruns with the same
    /// `campaign_key` return early with `already_executed: true` and never gift accounts registered later).
    /// Active own-pass holders receive their current tier so claiming extends `expires_at` while preserving
    /// `paid_until`; active team members are skipped because extending their owner extends the whole team.
    pub fn create_campaign_pass_gifts(
        &self,
        campaign_key: &str,
        days: i64,
        claim_until: i64,
        reason: &str,
        title_en: Option<&str>,
        title_th: Option<&str>,
    ) -> DbResult<Obj> {
        let key = campaign_key.trim();
        if !SignupGiftCampaign::is_valid_key(key) {
            return value_err("Invalid campaign key");
        }
        if !(1..=90).contains(&days) {
            return value_err("Invalid gift duration");
        }
        let reason = reason.trim();
        if !(3..=300).contains(&reason.chars().count()) {
            return value_err("Gift reason must be 3 to 300 characters");
        }
        let title_en =
            title_en.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("You have a gift from the MiniDraft team");
        let title_th = title_th.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("คุณได้รับของขวัญจากทีมงาน");
        if title_en.chars().count() > 160 || title_th.chars().count() > 160 {
            return value_err("Gift inbox title exceeds 160 characters");
        }
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            let max_claim = now.checked_add(90 * 24 * 60 * 60).unwrap_or(i64::MAX);
            if claim_until <= now || claim_until > max_claim {
                return value_err("Invalid campaign claim deadline");
            }
            let existing: i64 =
                conn.query_row("SELECT COUNT(*) FROM pass_gifts WHERE campaign_key = ?", [key], |r| r.get(0))?;
            if existing > 0 {
                return Ok(json!({
                    "campaign_key": key,
                    "days": days,
                    "claim_by": claim_until,
                    "already_executed": true,
                    "changed": false,
                    "existing_gifts": existing,
                    "total_users": 0,
                    "total_gifted": 0,
                    "pro_gifted": 0,
                    "duo_gifted": 0,
                    "business_gifted": 0,
                    "new_pro_count": 0,
                    "extended_count": 0,
                    "skipped_team_member": 0,
                    "skipped_blocked": 0,
                    "inbox_inserted": 0,
                })
                .as_object()
                .unwrap()
                .clone());
            }
            let user_ids: Vec<i64> = {
                let mut stmt = conn.prepare("SELECT id FROM users ORDER BY id ASC")?;
                stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?
            };
            // Preload active own passes and active team seats in 2 bulk queries (avoiding 5 SQL queries per user).
            let mut own_passes: std::collections::HashMap<i64, (String, i64, i64)> = std::collections::HashMap::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT user_id, tier, expires_at, COALESCE(paid_until, 0) FROM billing_passes WHERE expires_at > ?",
                )?;
                let mut rows = stmt.query([now])?;
                while let Some(r) = rows.next()? {
                    own_passes.insert(r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?));
                }
            }
            let mut active_team_members: std::collections::HashSet<i64> = std::collections::HashSet::new();
            {
                let mut stmt = conn.prepare(concat!(
                    "SELECT tm.user_id FROM ",
                    team_seat_pass_join!(),
                    " WHERE bp.expires_at > ?"
                ))?;
                let mut rows = stmt.query([now])?;
                while let Some(r) = rows.next()? {
                    active_team_members.insert(r.get(0)?);
                }
            }
            let deadline = Self::inbox_expiry_label(claim_until);
            let mut pro_gifted: i64 = 0;
            let mut duo_gifted: i64 = 0;
            let mut business_gifted: i64 = 0;
            let mut new_pro_count: i64 = 0;
            let mut extended_count: i64 = 0;
            let mut skipped_team_member: i64 = 0;
            let mut skipped_blocked: i64 = 0;
            let mut inbox_inserted: i64 = 0;

            for &user_id in &user_ids {
                // Active team members (who are not themselves active team owners) are skipped.
                let own = own_passes.get(&user_id);
                let is_active_team_owner = own.is_some_and(|(t, _, _)| matches!(t.as_str(), "duo" | "business"));
                if !is_active_team_owner && active_team_members.contains(&user_id) {
                    skipped_team_member += 1;
                    continue;
                }
                let (tier, is_extension, pass_status, paid_until) = match own {
                    Some((t, exp, pu)) => (
                        t.as_str(),
                        true,
                        Some(PassStatus { tier: t.clone(), expires_at: *exp, source: "own".into() }),
                        *pu,
                    ),
                    None => ("pro", false, None, 0),
                };
                let Some(name) = pass_tier_name(tier) else {
                    skipped_blocked += 1;
                    continue;
                };
                if Self::free_grant_block_for_pass(pass_status.as_ref(), paid_until, tier, days, now).is_some() {
                    skipped_blocked += 1;
                    continue;
                }
                Self::insert_campaign_gift_for_user(
                    conn,
                    user_id,
                    tier,
                    name,
                    is_extension,
                    days,
                    claim_until,
                    key,
                    reason,
                    title_en,
                    title_th,
                    &deadline,
                    now,
                )?;
                match tier {
                    "pro" => pro_gifted += 1,
                    "duo" => duo_gifted += 1,
                    "business" => business_gifted += 1,
                    _ => {}
                }
                if is_extension {
                    extended_count += 1;
                } else {
                    new_pro_count += 1;
                }
                inbox_inserted += 1;
            }
            let total_gifted = pro_gifted + duo_gifted + business_gifted;
            Ok(json!({
                "campaign_key": key,
                "days": days,
                "claim_by": claim_until,
                "already_executed": false,
                "changed": total_gifted > 0,
                "existing_gifts": 0,
                "total_users": user_ids.len() as i64,
                "total_gifted": total_gifted,
                "pro_gifted": pro_gifted,
                "duo_gifted": duo_gifted,
                "business_gifted": business_gifted,
                "new_pro_count": new_pro_count,
                "extended_count": extended_count,
                "skipped_team_member": skipped_team_member,
                "skipped_blocked": skipped_blocked,
                "inbox_inserted": inbox_inserted,
            })
            .as_object()
            .unwrap()
            .clone())
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_campaign_gift_for_user(
        conn: &Connection,
        user_id: i64,
        tier: &str,
        tier_name: &str,
        is_extension: bool,
        days: i64,
        claim_until: i64,
        campaign_key: &str,
        reason: &str,
        title_en: &str,
        title_th: &str,
        deadline: &str,
        now: i64,
    ) -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO pass_gifts
                (user_id, kind, tier, days, reason, campaign_key, created_by_user_id, created_at, claim_by, claimed_at)
             VALUES (?, 'gift', ?, ?, ?, ?, NULL, ?, ?, NULL)",
            params![user_id, tier, days, reason, campaign_key, now, claim_until],
        )?;
        let (body_en, body_th) = if is_extension {
            (
                format!(
                    "You received a +{days}-day {tier_name} extension gift. Claim it in Profile or Plans before {deadline} to add {days} days to your current pass."
                ),
                format!(
                    "คุณได้รับของขวัญต่ออายุแพ็ก {tier_name} ฟรีอีก {days} วัน กดรับได้ที่หน้าโปรไฟล์หรือแพ็กเกจก่อน {deadline} เพื่อบวกเพิ่มจากวันหมดอายุเดิม"
                ),
            )
        } else {
            (
                format!("You received a {days}-day {tier_name} gift. Claim it in Profile or Plans before {deadline}."),
                format!("คุณได้รับแพ็ก {tier_name} ฟรี {days} วัน กดรับได้ที่หน้าโปรไฟล์หรือแพ็กเกจก่อน {deadline}"),
            )
        };
        Self::insert_system_inbox_message(
            conn,
            user_id,
            "billing",
            &format!("pass_gift_campaign:{campaign_key}:{user_id}"),
            now,
            (title_en, &body_en),
            (title_th, &body_th),
        )?;
        Ok(())
    }

    /// Issue the configured signup gift to a newly created account while the campaign window is active.
    pub(crate) fn maybe_grant_signup_gift(&self, conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<()> {
        let Some(cfg) = self.signup_gift_campaign.as_ref().filter(|c| now < c.claim_until) else {
            return Ok(());
        };
        if !SignupGiftCampaign::is_valid_key(&cfg.campaign_key) || !(1..=90).contains(&cfg.days) {
            return Ok(());
        }
        let deadline = Self::inbox_expiry_label(cfg.claim_until);
        Self::insert_campaign_gift_for_user(
            conn,
            user_id,
            "pro",
            "Pro",
            false,
            cfg.days,
            cfg.claim_until,
            &cfg.campaign_key,
            &cfg.reason,
            &cfg.title_en,
            &cfg.title_th,
            &deadline,
            now,
        )
    }
}
