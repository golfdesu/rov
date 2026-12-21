//! A signed-in account's own usage for its profile: all-time totals, the last eight Bangkok weeks and this
//! week's Game Plan count. Reads the same tables as the admin users report, for one user only.

use chrono::NaiveDate;
use rusqlite::params;
use serde::Serialize;

use crate::billing::{practice_weekly_window, weekly_window};
use crate::util::scalar_i64;
use crate::{DbResult, UserDatabase};

/// Weeks of history the profile shows, this week included.
pub const USAGE_WEEKS: usize = 8;

/// Counts of the tracked actions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct UsageCounts {
    /// AI draft predictions.
    pub predict: i64,
    /// Draft Board saves.
    pub draft_saves: i64,
    /// Practice drafts finished.
    pub practice: i64,
    /// Ranked Helper games.
    pub ranked_games: i64,
}

/// One Bangkok week (Monday start) of usage.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UsageWeek {
    pub week_start: String,
    #[serde(flatten)]
    pub counts: UsageCounts,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UserUsage {
    pub totals: UsageCounts,
    /// Oldest first; the last entry is the current week. Weeks without use are zero.
    pub weeks: Vec<UsageWeek>,
    pub game_plan_week_used: i64,
    /// Next Monday midnight in Bangkok, when the weekly counts restart.
    pub reset_at: i64,
}

const COUNTS_SQL: &str = "COALESCE(SUM(predict_count), 0), COALESCE(SUM(draft_save_count), 0), \
    COALESCE(SUM(practice_complete_count), 0), COALESCE(SUM(rank_game_count), 0)";

fn counts(row: &rusqlite::Row<'_>, offset: usize) -> rusqlite::Result<UsageCounts> {
    Ok(UsageCounts {
        predict: row.get(offset)?,
        draft_saves: row.get(offset + 1)?,
        practice: row.get(offset + 2)?,
        ranked_games: row.get(offset + 3)?,
    })
}

impl UserDatabase {
    pub fn user_usage(&self, user_id: i64) -> DbResult<UserUsage> {
        self.ensure_schema()?;
        let now = self.now();
        let (this_week, reset_at) = weekly_window(now, "");
        let this_monday = NaiveDate::parse_from_str(&this_week, "%Y-%m-%d").expect("weekly_window gives a date");
        let first_monday = this_monday - chrono::Duration::weeks(USAGE_WEEKS as i64 - 1);
        self.deferred_tx(|conn| {
            let totals = conn.query_row(
                &format!("SELECT {COUNTS_SQL} FROM user_usage_daily WHERE user_id = ?"),
                [user_id],
                |row| counts(row, 0),
            )?;
            let mut weeks: Vec<UsageWeek> = (0..USAGE_WEEKS)
                .map(|i| UsageWeek {
                    week_start: (first_monday + chrono::Duration::weeks(i as i64)).format("%Y-%m-%d").to_string(),
                    counts: UsageCounts::default(),
                })
                .collect();
            let mut stmt = conn.prepare(&format!(
                "SELECT usage_date, {COUNTS_SQL} FROM user_usage_daily \
                 WHERE user_id = ? AND usage_date >= ? GROUP BY usage_date"
            ))?;
            let rows = stmt.query_map(params![user_id, first_monday.format("%Y-%m-%d").to_string()], |row| {
                Ok((row.get::<_, String>(0)?, counts(row, 1)?))
            })?;
            for row in rows {
                let (date, day) = row?;
                let Ok(date) = NaiveDate::parse_from_str(&date, "%Y-%m-%d") else { continue };
                let Some(week) =
                    usize::try_from((date - first_monday).num_days() / 7).ok().and_then(|i| weeks.get_mut(i))
                else {
                    continue;
                };
                let c = &mut week.counts;
                c.predict += day.predict;
                c.draft_saves += day.draft_saves;
                c.practice += day.practice;
                c.ranked_games += day.ranked_games;
            }
            let game_plan_week_used = scalar_i64(
                conn,
                "SELECT COUNT(*) FROM game_plan_quota WHERE user_id = ? AND week_start = ?",
                params![user_id, practice_weekly_window(now).0],
            )?;
            Ok(UserUsage { totals, weeks, game_plan_week_used, reset_at })
        })
    }
}
