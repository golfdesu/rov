//! Leave the owner's own testing out of admin figures (port of `analytics.exclude_owner_activity`).

use std::collections::HashSet;
use std::sync::Arc;

use rusqlite::functions::FunctionFlags;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, params_from_iter};

/// Admin usernames: stripped, lowercased, de-duplicated and sorted (Python `sorted({...})`).
pub(crate) fn admin_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = names
        .into_iter()
        .map(|u| crate::py_strip(u).to_lowercase())
        .filter(|u| !u.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    out.sort();
    out
}

/// Define SQL `is_owner(user_id)` and `is_owner_client(client_id)` on `conn` and return the matching ids.
/// A browser an owner ever signed in on counts as theirs, so their guest testing is left out as well.
pub(crate) fn exclude_owner_activity<'a>(
    conn: &Connection,
    admin_usernames: impl IntoIterator<Item = &'a str>,
) -> rusqlite::Result<(HashSet<i64>, HashSet<String>)> {
    let names = admin_names(admin_usernames);
    let mut owners = HashSet::new();
    if !names.is_empty() {
        let marks = vec!["?"; names.len()].join(",");
        let mut stmt = conn.prepare(&format!("SELECT id FROM users WHERE username IN ({marks})"))?;
        owners = stmt.query_map(params_from_iter(&names), |r| r.get::<_, i64>(0))?.collect::<Result<_, _>>()?;
    }
    let mut clients = HashSet::new();
    if !owners.is_empty() {
        let ids: Vec<i64> = owners.iter().copied().collect();
        let marks = vec!["?"; ids.len()].join(",");
        let mut stmt = conn.prepare(&format!(
            "
                SELECT client_id FROM daily_visits WHERE user_id IN ({marks})
                UNION SELECT client_id FROM page_visits_daily WHERE user_id IN ({marks})
                "
        ))?;
        let both: Vec<i64> = ids.iter().chain(&ids).copied().collect();
        clients = stmt.query_map(params_from_iter(&both), |r| r.get::<_, String>(0))?.collect::<Result<_, _>>()?;
    }
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;
    let o = Arc::new(owners.clone());
    conn.create_scalar_function("is_owner", 1, flags, move |ctx| {
        Ok(matches!(ctx.get_raw(0), ValueRef::Integer(id) if o.contains(&id)))
    })?;
    let c = Arc::new(clients.clone());
    conn.create_scalar_function("is_owner_client", 1, flags, move |ctx| {
        Ok(matches!(ctx.get_raw(0), ValueRef::Text(t) if std::str::from_utf8(t).is_ok_and(|s| c.contains(s))))
    })?;
    Ok((owners, clients))
}
