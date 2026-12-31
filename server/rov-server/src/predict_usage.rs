//! Bounded, process-local deduplication of successfully recorded prediction usage.

use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::answer_cache::hash_canonical_json;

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
/// Guest Draft vs AI games per IP each quota week, so clearing browser storage cannot reset the limit
/// without end; set well above the per-browser limit because many people can share one address.
pub(crate) const GUEST_PRACTICE_IP_LIMIT: i64 = 30;
const IP_CAPACITY: usize = 50_000;

#[derive(Default)]
struct IpCounts {
    reset_at: i64,
    counts: HashMap<String, i64>,
}

/// Process-local guest counters per IP for one window (`reset_at`); a new window clears them.
#[derive(Default)]
pub(crate) struct IpCounter(Mutex<IpCounts>);

impl IpCounter {
    fn window(&self, reset_at: i64) -> std::sync::MutexGuard<'_, IpCounts> {
        let mut ips = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if ips.reset_at != reset_at {
            ips.reset_at = reset_at;
            ips.counts.clear();
        }
        ips
    }

    pub(crate) fn used(&self, ip: &str, reset_at: i64) -> i64 {
        self.window(reset_at).counts.get(ip).copied().unwrap_or_default()
    }

    pub(crate) fn count(&self, ip: &str, reset_at: i64) -> i64 {
        let mut ips = self.window(reset_at);
        if ips.counts.len() >= IP_CAPACITY && !ips.counts.contains_key(ip) {
            // Keep existing counters while allowing untracked addresses through.
            return 0;
        }
        let used = ips.counts.entry(ip.to_owned()).or_default();
        *used += 1;
        *used
    }
}

pub(crate) struct PredictUsageCache {
    entries: Mutex<Entries>,
    actors: [Mutex<()>; LOCK_STRIPES],
    ips: IpCounter,
    /// Guest Draft vs AI games per IP for the current quota week.
    pub(crate) practice_ips: IpCounter,
}

impl Default for PredictUsageCache {
    fn default() -> Self {
        Self {
            entries: Default::default(),
            actors: std::array::from_fn(|_| Mutex::new(())),
            ips: Default::default(),
            practice_ips: Default::default(),
        }
    }
}

impl PredictUsageCache {
    /// Serialize bookkeeping for a client and its shared IP guard. Lock stripes in order so a
    /// client changing IPs cannot race the quota, and release both before computing the answer.
    pub(crate) fn with_board<T, E>(
        &self,
        identity: (&str, Option<&str>),
        practice: bool,
        request: &Value,
        check: impl FnOnce(bool) -> Result<(), E>,
        compute: impl FnOnce() -> Result<T, E>,
        record: impl FnOnce(bool, T) -> Result<(T, bool), E>,
    ) -> Result<T, E> {
        let (actor, ip) = identity;
        let stripe = |key: &str| {
            let mut hash = DefaultHasher::new();
            key.hash(&mut hash);
            hash.finish() as usize % LOCK_STRIPES
        };
        let actor_stripe = stripe(actor);
        let ip_stripe = ip.map_or(actor_stripe, stripe);
        let lock = || {
            let first = self.actors[actor_stripe.min(ip_stripe)].lock().unwrap_or_else(|p| p.into_inner());
            let second = (actor_stripe != ip_stripe)
                .then(|| self.actors[actor_stripe.max(ip_stripe)].lock().unwrap_or_else(|p| p.into_inner()));
            (first, second)
        };
        let mut hash = Sha256::new();
        hash.update(actor.as_bytes());
        hash.update([u8::from(practice)]);
        hash_canonical_json(&mut hash, request);
        let key: Key = hash.finalize().into();
        let already_counted = || {
            let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
            entries.prune(Instant::now());
            entries.counted.contains(&key)
        };
        let counted = {
            let _guards = lock();
            let counted = already_counted();
            check(counted)?;
            counted
        };
        let result = compute()?;
        let _guards = lock();
        // A concurrent request can have charged the same board while this one was computing.
        let counted = counted || already_counted();
        let (result, recorded) = record(counted, result)?;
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

    pub(crate) fn ip_used(&self, ip: &str, reset_at: i64) -> i64 {
        self.ips.used(ip, reset_at)
    }

    pub(crate) fn count_ip(&self, ip: &str, reset_at: i64) -> i64 {
        self.ips.count(ip, reset_at)
    }

    /// Serialize check-and-increment for a single IP key on its lock stripe.
    pub(crate) fn with_ip_lock<T>(&self, ip: &str, f: impl FnOnce() -> T) -> T {
        let mut hash = DefaultHasher::new();
        ip.hash(&mut hash);
        let stripe = hash.finish() as usize % LOCK_STRIPES;
        let _guard = self.actors[stripe].lock().unwrap_or_else(|p| p.into_inner());
        f()
    }
}

/// IPv6 privacy addresses within one /64 share the guard. Treat IPv4-mapped addresses as IPv4.
pub(crate) fn ip_key(ip: &str) -> String {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(addr)) => addr.to_ipv4_mapped().map_or_else(
            || std::net::Ipv6Addr::from(u128::from(addr) & (u128::MAX << 64)).to_string(),
            |v4| v4.to_string(),
        ),
        Ok(addr) => addr.to_string(),
        Err(_) => ip.to_owned(),
    }
}

/// A persistent quota identity for clients that omit a valid header, without storing the raw address.
pub(crate) fn no_client_key(ip: &str) -> String {
    let digest = Sha256::digest(ip.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("noclient:{hex}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn expired_boards_and_failed_writes_can_be_counted_again() {
        let cache = PredictUsageCache::default();
        let identity = ("user:1", None);
        let board = json!({"ally_bans": ["Florentino"]});
        assert!(cache.with_board(identity, false, &board, |_| Ok(()), || Ok(()), |_, _| Err("write failed")).is_err());
        let charge = |counted: bool, (): ()| Ok::<_, ()>(((), !counted));
        cache.with_board(identity, false, &board, |_| Ok(()), || Ok(()), charge).unwrap();
        cache
            .with_board(
                identity,
                false,
                &board,
                |counted| {
                    assert!(counted);
                    Ok(())
                },
                || Ok(()),
                charge,
            )
            .unwrap();
        cache.entries.lock().unwrap().prune(Instant::now() + WINDOW);
        cache
            .with_board(
                identity,
                false,
                &board,
                |counted| {
                    assert!(!counted);
                    Ok(())
                },
                || Ok(()),
                charge,
            )
            .unwrap();
    }

    #[test]
    fn shared_ip_computes_concurrently_and_duplicate_boards_charge_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;
        let cache = PredictUsageCache::default();
        let board = json!({"ally_bans": ["Florentino"]});
        let charges = AtomicUsize::new(0);
        let (first_tx, first_rx) = mpsc::channel();
        let (second_tx, second_rx) = mpsc::channel();
        let run = |entered: mpsc::Sender<()>, other: mpsc::Receiver<()>| {
            cache
                .with_board(
                    ("client:guest", Some("test-ip")),
                    false,
                    &board,
                    |counted| {
                        assert!(!counted);
                        Ok(())
                    },
                    || {
                        entered.send(()).unwrap();
                        other.recv_timeout(Duration::from_secs(5)).expect("compute must run outside stripes");
                        Ok(())
                    },
                    |counted, ()| {
                        if !counted {
                            charges.fetch_add(1, Ordering::Relaxed);
                        }
                        Ok::<_, ()>(((), !counted))
                    },
                )
                .unwrap();
        };
        std::thread::scope(|scope| {
            let first = scope.spawn(|| run(first_tx, second_rx));
            run(second_tx, first_rx);
            first.join().unwrap();
        });
        assert_eq!(charges.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn ip_guard_only_tracks_charges_and_fails_open_at_capacity() {
        let cache = PredictUsageCache::default();
        assert_eq!(cache.ip_used("not-charged", 1), 0);
        assert!(cache.ips.0.lock().unwrap().counts.is_empty());
        for n in 0..IP_CAPACITY {
            assert_eq!(cache.count_ip(&n.to_string(), 1), 1);
        }
        assert_eq!(cache.ip_used("new", 1), 0);
        assert_eq!(cache.count_ip("new", 1), 0);
        assert_eq!(cache.ips.0.lock().unwrap().counts.len(), IP_CAPACITY);
        assert_eq!(cache.count_ip("1", 1), 2);
        assert_eq!(cache.ip_used("1", 1), 2);
        assert_eq!(cache.ip_used("1", 2), 0);
        assert_eq!(cache.count_ip("new", 2), 1);
    }

    #[test]
    fn ipv6_keys_share_a_prefix_but_ipv4_keys_keep_the_address() {
        assert_eq!(ip_key("2001:db8:1:2:3:4:5:6"), ip_key("2001:db8:1:2:ffff::"));
        assert_ne!(ip_key("2001:db8:1:2::"), ip_key("2001:db8:1:3::"));
        assert_eq!(ip_key("::ffff:192.0.2.1"), "192.0.2.1");
        assert_ne!(ip_key("192.0.2.1"), ip_key("192.0.2.2"));
    }
}
