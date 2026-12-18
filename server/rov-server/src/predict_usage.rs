//! Bounded, process-local deduplication of successfully recorded prediction usage.

use std::collections::{HashSet, VecDeque};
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

#[derive(Default)]
pub(crate) struct PredictUsageCache {
    entries: Mutex<Entries>,
}

impl PredictUsageCache {
    pub(crate) fn record_once<E>(
        &self,
        actor: &str,
        practice: bool,
        request: &Value,
        record: impl FnOnce() -> Result<(), E>,
    ) -> Result<(), E> {
        let mut hash = Sha256::new();
        hash.update(actor.as_bytes());
        hash.update([u8::from(practice)]);
        hash.update(cache_key(request).as_bytes());
        let key: Key = hash.finalize().into();

        // Keep the check and database write atomic across requests. A failed write leaves no cache entry.
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        entries.prune(Instant::now());
        if entries.counted.contains(&key) {
            return Ok(());
        }
        record()?;
        if entries.counted.len() >= CAPACITY {
            entries.remove_oldest();
        }
        entries.counted.insert(key);
        entries.by_time.push_back((Instant::now(), key));
        Ok(())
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
        assert!(cache.record_once("user:1", false, &board, || Err("write failed")).is_err());
        cache.record_once("user:1", false, &board, || Ok::<_, ()>(())).unwrap();
        cache.record_once::<()>("user:1", false, &board, || panic!("duplicate write")).unwrap();
        cache.entries.lock().unwrap().prune(Instant::now() + WINDOW);
        let mut recorded = false;
        cache
            .record_once("user:1", false, &board, || {
                recorded = true;
                Ok::<_, ()>(())
            })
            .unwrap();
        assert!(recorded);
    }
}
