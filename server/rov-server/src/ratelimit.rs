//! Sliding-window rate limiter with lockout-preserving LRU eviction (port of `db.RateLimiter`).

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Instant;

use indexmap::IndexMap;

pub struct RateLimiter {
    max_attempts: usize,
    window: f64,
    max_keys: usize,
    origin: Instant,
    hits: Mutex<IndexMap<String, VecDeque<f64>>>,
}

impl RateLimiter {
    pub fn new(max_attempts: usize, window_seconds: u64) -> Self {
        Self::with_capacity(max_attempts, window_seconds, 8192)
    }

    pub fn with_capacity(max_attempts: usize, window_seconds: u64, max_keys: usize) -> Self {
        RateLimiter {
            max_attempts,
            window: window_seconds as f64,
            max_keys,
            origin: Instant::now(),
            hits: Mutex::new(IndexMap::new()),
        }
    }

    fn now(&self) -> f64 {
        self.origin.elapsed().as_secs_f64()
    }

    fn evict_if_full(&self, hits: &mut IndexMap<String, VecDeque<f64>>, cutoff: f64) {
        if hits.len() < self.max_keys {
            return;
        }
        // Drop expired keys first so active lockouts are not displaced by spray traffic.
        let mut unlocked: VecDeque<String> = VecDeque::new();
        hits.retain(|k, dq| {
            while dq.front().is_some_and(|t| *t < cutoff) {
                dq.pop_front();
            }
            if dq.len() < self.max_attempts && !dq.is_empty() {
                unlocked.push_back(k.clone());
            }
            !dq.is_empty()
        });
        while hits.len() >= self.max_keys {
            match unlocked.pop_front() {
                Some(k) => {
                    hits.shift_remove(&k);
                }
                None => {
                    hits.shift_remove_index(0);
                }
            }
        }
    }

    /// Whether `key` is below the limit, without recording a hit.
    pub fn check_allowed(&self, key: &str) -> bool {
        let cutoff = self.now() - self.window;
        let mut hits = self.hits.lock().unwrap();
        let Some(q) = hits.get_mut(key) else { return true };
        while q.front().is_some_and(|t| *t < cutoff) {
            q.pop_front();
        }
        if q.is_empty() {
            hits.shift_remove(key);
            return true;
        }
        q.len() < self.max_attempts
    }

    /// Record a hit for `key` unless it is already at the limit; returns whether it was allowed.
    pub fn check_and_record(&self, key: &str) -> bool {
        let now = self.now();
        let cutoff = now - self.window;
        let mut hits = self.hits.lock().unwrap();
        if let Some(i) = hits.get_index_of(key) {
            let last = hits.len() - 1;
            hits.move_index(i, last);
        } else {
            self.evict_if_full(&mut hits, cutoff);
            hits.insert(key.to_string(), VecDeque::new());
        }
        let q = hits.get_mut(key).unwrap();
        while q.front().is_some_and(|t| *t < cutoff) {
            q.pop_front();
        }
        if q.len() >= self.max_attempts {
            return false;
        }
        q.push_back(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_and_evicts_unlocked_keys_first() {
        let rl = RateLimiter::with_capacity(2, 60, 2);
        assert!(rl.check_and_record("a") && rl.check_and_record("a"));
        assert!(!rl.check_and_record("a"));
        assert!(!rl.check_allowed("a"));
        assert!(rl.check_and_record("b"));
        // Full: "b" is below the limit, so it goes before the locked-out "a".
        assert!(rl.check_and_record("c"));
        assert!(!rl.check_allowed("a"));
        assert!(rl.check_allowed("b"));
    }

    /// A spray of new keys must not evict a key that is locked out (`test_security.py`).
    #[test]
    fn spray_keeps_an_active_lockout() {
        let rl = RateLimiter::with_capacity(2, 60, 4);
        assert!(rl.check_and_record("acct:target") && rl.check_and_record("acct:target"));
        assert!(!rl.check_allowed("acct:target"));
        for i in 0..6 {
            assert!(rl.check_and_record(&format!("spray:{i}")));
        }
        assert!(!rl.check_allowed("acct:target"));
    }
}
