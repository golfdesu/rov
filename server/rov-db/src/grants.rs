//! The grant ledger (`pass_gifts`): every pass given for free, as a claimed gift (`gift`), a support grant
//! (`manual`) or a Free Pro campaign claim (`promo`), and the rules they share with purchases. Gifts waiting to
//! be claimed are in `gifts.rs`.

use rusqlite::{Connection, params};

use crate::billing::extended_pass;
use crate::conn::Begin;
use crate::util::{Obj, all_obj, exists, get_i64, get_str, one_obj, scalar_i64};
use crate::{DbResult, PassStatus, UserDatabase, billing_purchase_block, value_err};

/// Where a user's own pass comes from right now: `paid` while a bought part lasts, then the free grant that
/// extended it last (`promo_free`, `gift`, `manual`); a pass without a recorded grant counts as `manual`.
pub fn pass_source(paid_until: i64, grant_source: Option<&str>, now: i64) -> &'static str {
    if paid_until > now {
        return "paid";
    }
    match grant_source {
        Some("promo") => "promo_free",
        Some("gift") => "gift",
        _ => "manual",
    }
}

/// The ledger key of a Free Pro campaign that ends at `until`.
pub fn campaign_key(until: i64) -> String {
    format!("free_pro_{until}")
}

/// A pass given for free: `promo`, `gift` or `manual`, as written to the grant ledger.
#[derive(Clone, Debug, Default)]
pub(crate) struct FreeGrant<'a> {
    pub kind: &'a str,
    pub tier: &'a str,
    pub days: i64,
    pub reason: Option<&'a str>,
    pub created_by: Option<i64>,
}

impl UserDatabase {
    pub fn claim_free_pro_promo(&self, user_id: i64, expires_at: Option<i64>) -> DbResult<Obj> {
        let now = self.now();
        let Some(expires_at) = expires_at.filter(|e| now < *e) else { return value_err("promo_ended") };
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            if Self::promo_claimed(conn, user_id, expires_at)? {
                return value_err("promo_already_claimed");
            }
            if self.is_paid_user(conn, user_id, now)? {
                return value_err("pass_active");
            }
            let grant = FreeGrant { kind: "promo", tier: "pro", days: 0, ..FreeGrant::default() };
            Self::record_free_grant(conn, user_id, &grant, Some(&campaign_key(expires_at)), expires_at, now)?;
            Self::set_free_pass(conn, user_id, "pro", expires_at, "promo")?;
            let mut out = Obj::new();
            out.insert("tier".into(), "pro".into());
            out.insert("expires_at".into(), expires_at.into());
            out.insert("is_owner".into(), true.into());
            out.insert("source".into(), "promo_free".into());
            Ok(out)
        })
    }

    pub(crate) fn promo_claimed(conn: &Connection, user_id: i64, until: i64) -> rusqlite::Result<bool> {
        exists(
            conn,
            "SELECT 1 FROM pass_gifts WHERE user_id = ? AND kind = 'promo' AND campaign_key = ?",
            params![user_id, campaign_key(until)],
        )
    }

    /// Give free days with the same stacking rules as a purchase. They never count as paid.
    /// Support grant without a reason (tests and scripts); see `grant_support_pass`.
    pub fn grant_pass(&self, user_id: i64, tier: &str, days: i64) -> DbResult<()> {
        self.grant_support_pass(user_id, tier, days, None)
    }

    /// Support grant: added at once and written to the grant ledger with its reason.
    pub fn grant_support_pass(&self, user_id: i64, tier: &str, days: i64, reason: Option<&str>) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            let grant = FreeGrant { kind: "manual", tier, days, reason, created_by: None };
            Self::grant_pass_in(conn, user_id, &grant, now)?;
            Self::record_free_grant(conn, user_id, &grant, None, now, now)?;
            Ok(())
        })
    }

    /// Add a free pass (a claimed gift or a support grant) through the same rules as a purchase.
    pub(crate) fn grant_pass_in(conn: &Connection, user_id: i64, grant: &FreeGrant, now: i64) -> DbResult<i64> {
        if let Some(team) = Self::active_team(conn, user_id, now)?
            && get_i64(&team, "is_owner") == 0
        {
            return value_err("group_member");
        }
        let own = one_obj(
            conn,
            "SELECT tier FROM billing_passes WHERE user_id = ? AND expires_at > ?",
            params![user_id, now],
        )?;
        if billing_purchase_block(own.as_ref().map(|r| get_str(r, "tier")), grant.tier) == Some("duo_transition") {
            return value_err("duo_transition");
        }
        let (new_tier, expires_at) = Self::extend_pass(conn, user_id, grant.tier, grant.days, now, Some(grant.kind))?;
        if new_tier != grant.tier {
            return value_err("higher_tier_active");
        }
        Ok(expires_at)
    }

    /// The newest rows of a user's grant ledger: gifts (pending or claimed), support grants and campaign claims.
    pub fn list_pass_grants(&self, user_id: i64, limit: i64) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            Ok(all_obj(
                conn,
                "SELECT id, kind, tier, days, reason, created_at, claim_by, claimed_at FROM pass_gifts
                 WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
                params![user_id, limit],
            )?)
        })
    }

    /// Start a campaign pass that ends at a fixed time; the caller has checked that no pass is active, so no
    /// paid days are left.
    fn set_free_pass(conn: &Connection, user_id: i64, tier: &str, expires_at: i64, kind: &str) -> DbResult<()> {
        conn.execute(
            "
            INSERT INTO billing_passes(user_id, tier, expires_at, paid_until, grant_source) VALUES (?, ?, ?, NULL, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                tier = excluded.tier, expires_at = excluded.expires_at, paid_until = NULL,
                grant_source = excluded.grant_source
            ",
            params![user_id, tier, expires_at, kind],
        )?;
        conn.execute("DELETE FROM team_memberships WHERE user_id = ?", [user_id])?;
        Ok(())
    }

    /// Add a claimed row to the grant ledger (`pass_gifts`); gifts get theirs when created and claimed.
    pub(crate) fn record_free_grant(
        conn: &Connection,
        user_id: i64,
        grant: &FreeGrant,
        campaign: Option<&str>,
        claim_by: i64,
        now: i64,
    ) -> DbResult<i64> {
        conn.execute(
            "INSERT INTO pass_gifts
                (user_id, kind, tier, days, reason, campaign_key, created_by_user_id, created_at, claim_by, claimed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                user_id,
                grant.kind,
                grant.tier,
                grant.days,
                grant.reason,
                campaign,
                grant.created_by,
                now,
                claim_by,
                now
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Pure grant-eligibility check on prefetched `(pass, paid_until)`, shared by single-user and bulk campaign paths.
    pub(crate) fn free_grant_block_for_pass(
        pass: Option<&PassStatus>,
        paid_until: i64,
        tier: &str,
        days: i64,
        now: i64,
    ) -> Option<(&'static str, i64)> {
        let pass = pass?;
        if pass.source == "team_member" {
            return Some(("group_member", pass.expires_at));
        }
        if billing_purchase_block(Some(&pass.tier), tier) == Some("duo_transition") {
            return Some(("duo_transition", pass.expires_at));
        }
        let (new_tier, _, _) = extended_pass(Some(&pass.tier), pass.expires_at, tier, days, now);
        if new_tier != tier {
            return Some(("higher_tier_active", pass.expires_at));
        }
        if pass.tier != tier && paid_until > now {
            return Some(("paid_pass_active", paid_until));
        }
        None
    }

    /// Why a free `tier` pass for `days` cannot be added now, and until when: a seat in someone else's team,
    /// switching a Duo owner off Duo, a higher tier, or a bought pass of another tier, whose paid days a
    /// different tier would convert.
    pub(crate) fn free_grant_block(
        conn: &Connection,
        user_id: i64,
        tier: &str,
        days: i64,
        now: i64,
    ) -> rusqlite::Result<Option<(&'static str, i64)>> {
        let Some(pass) = Self::user_pass_status_in(conn, user_id, now)? else { return Ok(None) };
        let paid_until = if pass.source != "team_member" && pass.tier != tier {
            scalar_i64(
                conn,
                "SELECT COALESCE((SELECT paid_until FROM billing_passes WHERE user_id = ?), 0)",
                [user_id],
            )?
        } else {
            0
        };
        Ok(Self::free_grant_block_for_pass(Some(&pass), paid_until, tier, days, now))
    }
}
