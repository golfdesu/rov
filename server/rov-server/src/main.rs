//! `rov-server`: serve the API, the SEO pages and the built UI.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use rov_server::config::Config;
use rov_server::state::AppState;

/// Load `KEY=VALUE` lines from `<base>/.env` without overriding variables already set (as python-dotenv).
fn load_dotenv(base: &std::path::Path) {
    let Ok(text) = std::fs::read_to_string(base.join(".env")) else { return };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        if let Some((k, v)) = line.split_once('=') {
            let (k, v) = (k.trim(), v.trim().trim_matches(|c| c == '"' || c == '\''));
            if std::env::var_os(k).is_none() {
                // SAFETY: called once at start-up before any other thread exists.
                unsafe { std::env::set_var(k, v) };
            }
        }
    }
}

#[tokio::main]
async fn main() {
    // `rov-server --openapi`: print the OpenAPI spec (for `npm run gen:api`) and exit.
    if std::env::args().nth(1).as_deref() == Some("--openapi") {
        println!("{}", rov_server::openapi::spec());
        return;
    }
    let base = std::env::var("ROV_BASE_DIR").map(PathBuf::from).unwrap_or_else(|_| std::env::current_dir().unwrap());
    // Tests start the server with ROV_DOTENV_DISABLED so the developer's .env secrets never apply.
    if std::env::var_os("ROV_DOTENV_DISABLED").is_none() {
        load_dotenv(&base);
    }
    let config = Config::from_env(&base);
    let db = rov_db::UserDatabase::new(&config.app_db_path);
    let state = match AppState::load(config, db) {
        Ok(s) => Arc::new(s),
        Err(e) => {
            eprintln!("start-up failed: {e}");
            std::process::exit(1);
        }
    };
    let host = std::env::var("ROV_HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let port = std::env::var("ROV_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8000u16);
    let addr: SocketAddr = format!("{host}:{port}").parse().expect("ROV_HOST/ROV_PORT");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    eprintln!("rov-server listening on http://{addr}");
    let app = rov_server::build_app(state).into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, app).await.expect("server");
}
