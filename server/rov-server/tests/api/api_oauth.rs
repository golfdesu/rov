//! Discord sign-in against a local Discord stand-in (moved from the old tests/test_api.py). The Google flow needs an RS256
//! ID token signed at test time, so it stays in tests/test_server_smoke.py with tests/oauth_stand_in.py.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::common::{Client, TestApp};
use crate::stripe::parse_pairs;

/// Discord's token endpoint and `/users/@me`, answering with `profile`.
struct Discord {
    base: String,
    profile: Arc<Mutex<Value>>,
}

impl Discord {
    fn start() -> Self {
        let profile = Arc::new(Mutex::new(json!({})));
        let shared = profile.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                tx.send(listener.local_addr().unwrap()).unwrap();
                let app = axum::Router::new().fallback(move |method: axum::http::Method, uri: axum::http::Uri| {
                    let profile = shared.clone();
                    async move {
                        let body = match (method.as_str(), uri.path()) {
                            ("POST", "/discord/oauth2/token") => {
                                json!({"access_token": "disc-tok-1", "token_type": "Bearer"})
                            }
                            ("GET", "/discord/users/@me") => profile.lock().unwrap().clone(),
                            _ => json!({"error": "not_found"}),
                        };
                        ([("content-type", "application/json")], body.to_string())
                    }
                });
                axum::serve(listener, app).await.unwrap();
            });
        });
        Self { base: format!("http://{}", rx.recv().unwrap()), profile }
    }
}

/// (host, query pairs) of a redirect's Location.
fn location(resp: &crate::common::Resp) -> (String, Vec<(String, String)>) {
    let loc = resp.header("location").unwrap();
    let rest = loc.split_once("://").map(|(_, r)| r).unwrap_or(loc);
    let host = rest.split(['/', '?']).next().unwrap().to_string();
    let query = loc.split_once('?').map(|(_, q)| q).unwrap_or("");
    (host, parse_pairs(query))
}

fn param<'a>(pairs: &'a [(String, String)], key: &str) -> &'a str {
    &pairs.iter().find(|(k, _)| k == key).unwrap().1
}

fn login_state(client: &mut Client) -> String {
    let login = client.get("/auth/discord/login");
    param(&location(&login).1, "state").to_string()
}

#[test]
fn test_discord_oauth_flow() {
    // 1. Without Discord settings, sign-in reports disabled and the login route is a 503.
    let off = TestApp::new();
    let mut client = off.client();
    assert_eq!(client.get("/auth/me").json()["discord_login_enabled"], json!(false));
    assert_eq!(client.get("/auth/discord/login").status, 503);

    // 2. Discord set up against the stand-in, with an existing Google user to check email linking.
    let discord = Discord::start();
    let base = format!("{}/discord", discord.base);
    let app = TestApp::with(move |c| {
        c.discord_client_id = "123456789012345678".into();
        c.discord_client_secret = "discord-test-secret-xyz".into();
        c.discord_redirect_uri = "http://testserver/auth/discord/callback".into();
        c.discord_api_base = base;
    });
    let google_user = app.call(
        "upsert_google_user",
        json!({"google_sub": "google-sub-seed", "email": "shared.player@gmail.com", "display_name": "Shared Player"}),
    );
    let mut client = app.client();

    // 3. The authorize redirect and PKCE.
    assert_eq!(client.get("/auth/me").json()["discord_login_enabled"], json!(true));
    let login = client.get("/auth/discord/login");
    assert_eq!(login.status, 302);
    let (host, qs) = location(&login);
    assert_eq!(host, "discord.com");
    assert_eq!(param(&qs, "client_id"), "123456789012345678");
    assert_eq!(param(&qs, "code_challenge_method"), "S256");
    assert_eq!(param(&qs, "scope"), "identify email");
    let state_1 = param(&qs, "state").to_string();

    // A tampered state fails.
    let bad = client.get("/auth/discord/callback?code=abc&state=bad");
    assert_eq!(bad.status, 302);
    assert!(bad.header("location").unwrap().contains("auth_error=discord_invalid_state"));

    // An unverified Discord email must not take over the existing Google account.
    *discord.profile.lock().unwrap() = json!({
        "id": "discord-uid-unverified", "username": "RoV.ScrimLead", "global_name": "Scrim Lead",
        "email": "shared.player@gmail.com", "verified": false,
    });
    let state_2 = login_state(&mut client);
    let cb = client.get(&format!("/auth/discord/callback?code=disc-code&state={state_2}"));
    assert_eq!(cb.status, 302);
    assert_eq!(cb.header("location"), Some("/"));
    let me = client.get("/auth/me").json();
    assert_eq!(me["authenticated"], json!(true));
    assert_ne!(me["user"]["id"], google_user["id"]);
    assert_eq!((&me["user"]["username"], &me["user"]["display_name"]), (&json!("rov.scrimlead"), &json!("Scrim Lead")));
    assert!(me["user"]["email"].is_null());
    assert_eq!(me["user"]["auth_provider"], "discord");

    // A verified matching email links to the existing Google user.
    let mut client2 = app.client();
    *discord.profile.lock().unwrap() = json!({
        "id": "discord-uid-verified", "username": "shared_disc", "global_name": "Shared Player",
        "email": "shared.player@gmail.com", "verified": true,
    });
    let state_3 = login_state(&mut client2);
    let linked = client2.get(&format!("/auth/discord/callback?code=disc-code-2&state={state_3}"));
    assert_eq!(linked.status, 302);
    assert_eq!(linked.header("location"), Some("/"));
    let me2 = client2.get("/auth/me").json();
    assert_eq!(me2["user"]["id"], google_user["id"]);
    assert_eq!(me2["user"]["auth_provider"], "discord");
    assert_ne!(state_1, state_2);
}
