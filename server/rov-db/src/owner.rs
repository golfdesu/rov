//! Leave the owner's own testing out of admin figures without registering SQLite UDFs on pooled connections.

use std::collections::HashSet;

use rusqlite::{Connection, params_from_iter};

/// Resolved owner/test account IDs and their browser client IDs, pre-serialized as JSON arrays for `json_each(?)`.
pub(crate) struct OwnerFilter {
    pub user_ids: HashSet<i64>,
    pub client_ids: HashSet<String>,
    pub user_ids_json: String,
    pub client_ids_json: String,
}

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

/// Load owner user IDs and every browser client ID an owner ever signed in on, so pure SQL `json_each(?)`
/// filters can exclude their testing without attaching stateful UDF closures to pooled connections.
pub(crate) fn load_owner_filter<'a>(
    conn: &Connection,
    admin_usernames: impl IntoIterator<Item = &'a str>,
) -> rusqlite::Result<OwnerFilter> {
    let names = admin_names(admin_usernames);
    let mut owners = HashSet::new();
    if !names.is_empty() {
        let marks = vec!["?"; names.len()].join(",");
        let mut stmt = conn.prepare(&format!("SELECT id FROM users WHERE username IN ({marks})"))?;
        owners = stmt.query_map(params_from_iter(&names), |r| r.get::<_, i64>(0))?.collect::<Result<_, _>>()?;
    }
    let mut clients = HashSet::new();
    if !owners.is_empty() {
        let mut ids: Vec<i64> = owners.iter().copied().collect();
        ids.sort_unstable();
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
    let mut sorted_ids: Vec<i64> = owners.iter().copied().collect();
    sorted_ids.sort_unstable();
    let mut sorted_clients: Vec<&str> = clients.iter().map(String::as_str).collect();
    sorted_clients.sort_unstable();
    let user_ids_json = serde_json::to_string(&sorted_ids).unwrap_or_else(|_| "[]".to_string());
    let client_ids_json = serde_json::to_string(&sorted_clients).unwrap_or_else(|_| "[]".to_string());
    Ok(OwnerFilter { user_ids: owners, client_ids: clients, user_ids_json, client_ids_json })
}
