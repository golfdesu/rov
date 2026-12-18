//! Bounded, process-local deduplication of successfully recorded prediction usage.

use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::answer_cache::cache_key;

const WINDOW: Duration = Duration::from_secs(30 * 60);
const CAPACITY: usize = 50_000;
type Key = [u8; 32];

#[derive(Default)]
struct Entries {
    counted: HashSet<Key>,
    by_time: VecDeque<(Instant, Key)>,
}

impl Entries {
    fn remove_oldest(&mut self) {
        if let Some((_, key)) = self.by_time.pop_front() {
            self.counted.remove(&key);
        }
    }

    fn prune(&mut self, now: Instant) {
        while self.by_time.front().is_some_and(|(at, _)| now.duration_since(*at) >= WINDOW) {
            self.remove_oldest();
        }
    }
}

const LOCK_STRIPES: usize = 256;
pub(crate) const GUEST_IP_LIMIT: i64 = 270;
const IP_CAPACITY: usize = 50_000;

#[derive(Default)]
struct IpCounts {
    reset_at: i64,
    counts: HashMap<String, i64>,
}

pub(crate) struct PredictUsageCache {
    entries: Mutex<Entries>,
    actors: [Mutex<()>; LOCK_STRIPES],
    ips: Mutex<IpCounts>,
}

impl Default for PredictUsageCache {
    fn default() -> Self {
        Self { entries: Default::default(), actors: std::array::from_fn(|_| Mutex::new(())), ips: Default::default() }
    }
}

impl PredictUsageCache {
    /// Serialize a client's boards and, for guests, their shared IP guard. Lock stripes in order so
    /// unrelated actors can compute concurrently and clients changing IPs cannot race their quota.
    pub(crate) fn with_board<T, E>(
        &self,
        actor: &str,
        ip: Option<&str>,
        practice: bool,
        request: &Value,
        run: impl FnOnce(bool) -> Result<(T, bool), E>,
    ) -> Result<T, E> {
        let stripe = |key: &str| {
            let mut hash = DefaultHasher::new();
            key.hash(&mut hash);
            hash.finish() as usize % LOCK_STRIPES
        };
        let actor_stripe = stripe(actor);
        let ip_stripe = ip.map_or(actor_stripe, stripe);
        let _first = self.actors[actor_stripe.min(ip_stripe)].lock().unwrap_or_else(|p| p.into_inner());
        let _second = (actor_stripe != ip_stripe)
            .then(|| self.actors[actor_stripe.max(ip_stripe)].lock().unwrap_or_else(|p| p.into_inner()));

        let mut hash = Sha256::new();
        hash.update(actor.as_bytes());
        hash.update([u8::from(practice)]);
        hash.update(cache_key(request).as_bytes());
        let key: Key = hash.finalize().into();
        let counted = {
            let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
            entries.prune(Instant::now());
            entries.counted.contains(&key)
        };
        let (result, recorded) = run(counted)?;
        if recorded && !counted {
            let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
            if entries.counted.len() >= CAPACITY {
                entries.remove_oldest();
            }
            entries.counted.insert(key);
            entries.by_time.push_back((Instant::now(), key));
        }
        Ok(result)
    }

    pub(crate) fn ip_used(&self, ip: &str, reset_at: i64, reserve: bool) -> i64 {
        let mut ips = self.ips.lock().unwrap_or_else(|p| p.into_inner());
        if ips.reset_at != reset_at {
            ips.reset_at = reset_at;
            ips.counts.clear();
        }
        // Never evict a live counter: a flood of distinct IPs cannot reset exhausted addresses.
        if ips.counts.len() >= IP_CAPACITY && !ips.counts.contains_key(ip) {
            return GUEST_IP_LIMIT;
        }
        if reserve {
            *ips.counts.entry(ip.to_owned()).or_default()
        } else {
            ips.counts.get(ip).copied().unwrap_or_default()
        }
    }

    pub(crate) fn count_ip(&self, ip: &str, reset_at: i64) -> i64 {
        let mut ips = self.ips.lock().unwrap_or_else(|p| p.into_inner());
        if ips.reset_at != reset_at {
            ips.reset_at = reset_at;
            ips.counts.clear();
        }
        if ips.counts.len() >= IP_CAPACITY && !ips.counts.contains_key(ip) {
            return GUEST_IP_LIMIT;
        }
        let used = ips.counts.entry(ip.to_owned()).or_default();
        *used += 1;
        *used
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn expired_boards_and_failed_writes_can_be_counted_again() {
        let cache = PredictUsageCache::default();
        let board = json!({"ally_bans": ["Florentino"]});
        assert!(cache.with_board::<(), _>("user:1", None, false, &board, |_| Err("write failed")).is_err());
        cache.with_board("user:1", None, false, &board, |_| Ok::<_, ()>(((), true))).unwrap();
        cache
            .with_board::<(), ()>("user:1", None, false, &board, |counted| {
                assert!(counted);
                Ok(((), false))
            })
            .unwrap();
        cache.entries.lock().unwrap().prune(Instant::now() + WINDOW);
        let mut recorded = false;
        cache
            .with_board("user:1", None, false, &board, |counted| {
                assert!(!counted);
                recorded = true;
                Ok::<_, ()>(((), true))
            })
            .unwrap();
        assert!(recorded);
    }
}
