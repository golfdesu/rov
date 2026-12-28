//! `rov-server`: serve the API, the SEO pages and the built UI.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use rov_server::config::Config;
use rov_server::state::AppState;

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
        rov_server::config::load_dotenv(&base);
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
    // The bound address, so ROV_PORT=0 (a free port from the OS, used by the parallel tests) can be read back.
    let bound = listener.local_addr().unwrap_or(addr);
    eprintln!("rov-server listening on http://{bound}");
    let sweep_state = Arc::clone(&state);
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(600));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker.tick().await; // Skip immediate startup tick.
        loop {
            ticker.tick().await;
            sweep_state.rooms.sweep_memory().await;
            if let Err(err) = rov_server::state::blocking(&sweep_state, |st| {
                st.db.purge_expired_live_rooms().map_err(|e| e.to_string())
            })
            .await
            {
                eprintln!("periodic live room sweep failed: {err}");
            }
        }
    });
    let app = rov_server::build_app(state).into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, app).await.expect("server");
}
