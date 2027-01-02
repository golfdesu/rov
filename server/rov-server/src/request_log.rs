//! Daily request log that survives a new container: time, account id, client build, status and duration.
//! It never holds an IP address, cookie, request body or query string (OAuth codes travel in the query).

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::Response;
use chrono::Utc;

use crate::state::AppState;

const LOG_DAYS: usize = 14;
const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
const SKIP_PREFIXES: [&str; 3] = ["/health", "/telemetry/", "/assets/"];

pub struct RequestLog {
    dir: PathBuf,
    file: Mutex<(String, Option<File>)>,
}

impl RequestLog {
    /// A log writing to `dir`, or None when it cannot be written: logging must never stop the site.
    pub fn open(dir: &Path) -> Option<Self> {
        if let Err(e) = std::fs::create_dir_all(dir) {
            eprintln!("Request log is off: {e}");
            return None;
        }
        Some(RequestLog { dir: dir.to_path_buf(), file: Mutex::new((String::new(), None)) })
    }

    /// Append one line; rotate at Bangkok midnight to `requests.log.YYYY-MM-DD`, keeping 14 days.
    fn write(&self, line: &str) {
        let today = Utc::now().with_timezone(&rov_db::thailand_tz()).format("%Y-%m-%d").to_string();
        let mut guard = self.file.lock().unwrap();
        let path = self.dir.join("requests.log");
        if guard.0 != today {
            if !guard.0.is_empty() {
                guard.1 = None;
                let _ = std::fs::rename(&path, self.dir.join(format!("requests.log.{}", guard.0)));
                self.prune();
            }
            guard.0 = today;
        }
        if guard.1.is_none() {
            guard.1 = OpenOptions::new().create(true).append(true).open(&path).ok();
        }
        if let Some(f) = guard.1.as_mut() {
            // Stop writing for the rest of the day once the file is full, so a flood cannot fill the disk.
            if f.metadata().map(|m| m.len()).unwrap_or(0) < MAX_FILE_BYTES {
                let _ = writeln!(f, "{line}");
            }
        }
    }

    fn prune(&self) {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return };
        let mut old: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("requests.log.")))
            .collect();
        old.sort();
        while old.len() > LOG_DAYS {
            let _ = std::fs::remove_file(old.remove(0));
        }
    }
}

/// Account id for this request's log line; the auth helpers fill it in through `Ctx`.
#[derive(Clone, Default)]
pub struct UserSlot(pub Arc<Mutex<Option<i64>>>);

pub async fn log_requests(State(st): State<Arc<AppState>>, mut req: Request, next: Next) -> Response {
    let Some(log) = st.request_log.as_ref().map(Arc::clone) else { return next.run(req).await };
    // The ASGI `path`: percent-decoded, invalid UTF-8 replaced (so an encoded newline is caught below).
    let path = percent_encoding::percent_decode_str(req.uri().path()).decode_utf8_lossy().into_owned();
    let method = req.method().clone();
    // Static files end in an extension and say nothing about an account.
    let is_file = matches!(method.as_str(), "GET" | "HEAD") && path.rsplit('/').next().unwrap_or("").contains('.');
    if is_file || SKIP_PREFIXES.iter().any(|p| path.starts_with(p)) {
        return next.run(req).await;
    }
    let slot = UserSlot::default();
    req.extensions_mut().insert(slot.clone());
    let build = req.headers().get("x-client-build").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let started = Instant::now();
    let resp = next.run(req).await;
    let safe_build =
        (1..=32).contains(&build.len()) && build.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let safe_path: String =
        path.chars().map(|c| if c.is_control() || c.is_whitespace() { '?' } else { c }).take(200).collect();
    let user = slot.0.lock().unwrap().map_or_else(|| "-".to_string(), |id| id.to_string());
    let now = Utc::now().with_timezone(&rov_db::thailand_tz()).format("%Y-%m-%dT%H:%M:%S%:z");
    let line = format!(
        "{now} {method} {safe_path} {} {}ms user={user} build={}",
        resp.status().as_u16(),
        started.elapsed().as_millis(),
        if safe_build { build.as_str() } else { "-" },
    );
    let _ = tokio::task::spawn_blocking(move || log.write(&line)).await;
    resp
}
