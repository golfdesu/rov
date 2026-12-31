//! Bounded LRU of model answers for `/predict` and `/predict/ranked` (the Python predictor's
//! `_predict_cache` / `_ranked_cache`). The draft model and the ranked scorer are pure functions of the
//! validated request and are loaded once per process, so an answer can be reused until it is evicted.

use indexmap::IndexMap;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::Mutex;

/// `/predict` keeps 512 answers and `/predict/ranked` 256, as the Python backend did.
pub const PREDICT_CAPACITY: usize = 512;
pub const RANKED_CAPACITY: usize = 256;

pub type CacheDigest = [u8; 32];

pub struct AnswerCache {
    capacity: usize,
    entries: Mutex<IndexMap<CacheDigest, Value>>,
}

impl AnswerCache {
    pub fn new(capacity: usize) -> Self {
        Self { capacity, entries: Mutex::new(IndexMap::new()) }
    }

    /// A copy of the cached answer, marked as most recently used.
    pub fn get(&self, key: &CacheDigest) -> Option<Value> {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let index = entries.get_index_of(key)?;
        let last = entries.len() - 1;
        entries.move_index(index, last);
        entries.get_index(last).map(|(_, v)| v.clone())
    }

    /// Store an answer, dropping the least recently used ones past the capacity.
    pub fn put(&self, key: CacheDigest, value: Value) {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        entries.shift_remove(&key);
        entries.insert(key, value);
        while entries.len() > self.capacity {
            entries.shift_remove_index(0);
        }
    }

    /// Return the cached answer for `request`, or compute, store and return it. Errors are not cached.
    pub fn get_or_compute<E>(&self, request: &Value, compute: impl FnOnce() -> Result<Value, E>) -> Result<Value, E> {
        let key = cache_key_hash(request);
        if let Some(hit) = self.get(&key) {
            return Ok(hit);
        }
        let value = compute()?;
        self.put(key, value.clone());
        Ok(value)
    }

    pub fn len(&self) -> usize {
        self.entries.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Stream a borrowed JSON value in canonical key-sorted order directly into `hasher`
/// (zero intermediate `Value` tree clone, preserving list order and JSON value types).
pub fn hash_canonical_json(hasher: &mut Sha256, v: &Value) {
    match v {
        Value::Null => hasher.update(b"N;"),
        Value::Bool(b) => hasher.update(if *b { b"B1;" } else { b"B0;" }),
        Value::Number(n) => {
            hasher.update(b"U");
            let s = n.to_string();
            hasher.update((s.len() as u64).to_le_bytes());
            hasher.update(s.as_bytes());
        }
        Value::String(s) => {
            hasher.update(b"S");
            hasher.update((s.len() as u64).to_le_bytes());
            hasher.update(s.as_bytes());
        }
        Value::Array(items) => {
            hasher.update(b"A");
            hasher.update((items.len() as u64).to_le_bytes());
            for item in items {
                hash_canonical_json(hasher, item);
            }
            hasher.update(b"]");
        }
        Value::Object(map) => {
            let mut keys: Vec<&str> = map.keys().map(String::as_str).collect();
            keys.sort_unstable();
            hasher.update(b"O");
            hasher.update((keys.len() as u64).to_le_bytes());
            for k in keys {
                hasher.update((k.len() as u64).to_le_bytes());
                hasher.update(k.as_bytes());
                hash_canonical_json(hasher, &map[k]);
            }
            hasher.update(b"}");
        }
    }
}

/// SHA-256 digest of the canonicalized request, so the same board always produces the same
/// fixed 32-byte key whatever order the client sent fields or lane maps in.
pub fn cache_key_hash(request: &Value) -> CacheDigest {
    let mut hasher = Sha256::new();
    hash_canonical_json(&mut hasher, request);
    hasher.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn evicts_least_recently_used() {
        let cache = AnswerCache::new(2);
        let ka = cache_key_hash(&json!("a"));
        let kb = cache_key_hash(&json!("b"));
        let kc = cache_key_hash(&json!("c"));
        cache.put(ka, json!(1));
        cache.put(kb, json!(2));
        assert_eq!(cache.get(&ka), Some(json!(1)));
        cache.put(kc, json!(3));
        assert_eq!(cache.get(&kb), None);
        assert_eq!(cache.get(&ka), Some(json!(1)));
        assert_eq!(cache.get(&kc), Some(json!(3)));
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn key_ignores_field_order_but_not_list_order_or_types() {
        let a = json!({"side": "blue", "lanes": {"Mid": "Krixi", "Roam": "Toro"}, "picks": ["A", "B"]});
        let b = json!({"picks": ["A", "B"], "lanes": {"Roam": "Toro", "Mid": "Krixi"}, "side": "blue"});
        let c = json!({"picks": ["B", "A"], "lanes": {"Roam": "Toro", "Mid": "Krixi"}, "side": "blue"});
        assert_eq!(cache_key_hash(&a), cache_key_hash(&b));
        assert_ne!(cache_key_hash(&a), cache_key_hash(&c));
        assert_ne!(cache_key_hash(&json!(1)), cache_key_hash(&json!("1")));
        assert_ne!(cache_key_hash(&json!(true)), cache_key_hash(&json!("true")));
    }

    #[test]
    fn errors_are_not_cached() {
        let cache = AnswerCache::new(4);
        let req = json!({"x": 1});
        assert!(cache.get_or_compute(&req, || Err::<Value, _>("boom")).is_err());
        assert_eq!(cache.len(), 0);
        assert_eq!(cache.get_or_compute(&req, || Ok::<Value, &str>(json!({"ok": true}))).unwrap(), json!({"ok": true}));
        assert_eq!(cache.len(), 1);
    }
}
