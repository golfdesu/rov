//! Time and random tokens behind the database, injectable so parity tests can replay the Python backend exactly.

use std::sync::Mutex;

use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngExt;

/// Wall clock (Python `time.time()`, `time.time_ns()`, `datetime.now(timezone.utc)`).
pub trait Clock: Send + Sync {
    /// Seconds since the epoch as a float.
    fn time(&self) -> f64;
    fn time_ns(&self) -> i64;
    fn now_utc(&self) -> DateTime<Utc>;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn time(&self) -> f64 {
        Utc::now().timestamp_micros() as f64 / 1e6
    }

    fn time_ns(&self) -> i64 {
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    }

    fn now_utc(&self) -> DateTime<Utc> {
        Utc::now()
    }
}

/// A settable clock for tests: every reading returns the current value until `set` moves it.
pub struct TestClock {
    seconds: Mutex<f64>,
}

impl TestClock {
    pub fn new(seconds: f64) -> Self {
        Self { seconds: Mutex::new(seconds) }
    }

    pub fn set(&self, seconds: f64) {
        *self.seconds.lock().unwrap() = seconds;
    }
}

impl Clock for TestClock {
    fn time(&self) -> f64 {
        *self.seconds.lock().unwrap()
    }

    fn time_ns(&self) -> i64 {
        (self.time() * 1e9) as i64
    }

    fn now_utc(&self) -> DateTime<Utc> {
        let micros = (self.time() * 1e6).round() as i64;
        DateTime::from_timestamp_micros(micros).unwrap()
    }
}

/// Random values (Python `secrets.token_urlsafe`, `token_hex`, `token_bytes`).
pub trait TokenSource: Send + Sync {
    fn token_bytes(&self, n: usize) -> Vec<u8>;

    fn token_hex(&self, n: usize) -> String {
        hex::encode(self.token_bytes(n))
    }

    fn token_urlsafe(&self, n: usize) -> String {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(self.token_bytes(n))
    }
}

pub struct SystemTokens;

impl TokenSource for SystemTokens {
    fn token_bytes(&self, n: usize) -> Vec<u8> {
        let mut out = vec![0u8; n];
        rand::rng().fill(&mut out[..]);
        out
    }
}

/// Deterministic tokens for tests: the k-th call (from 1) returns bytes `k, k+1, ...` (mod 256), so the Python
/// harness can patch `secrets` with the same sequence.
#[derive(Default)]
pub struct FixedTokens {
    counter: Mutex<u64>,
}

impl TokenSource for FixedTokens {
    fn token_bytes(&self, n: usize) -> Vec<u8> {
        let mut c = self.counter.lock().unwrap();
        *c += 1;
        (0..n).map(|i| ((*c + i as u64) % 256) as u8).collect()
    }
}
