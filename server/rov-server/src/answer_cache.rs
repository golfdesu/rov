//! Bounded LRU of model answers for `/predict` and `/predict/ranked` (the Python predictor's
//! `_predict_cache` / `_ranked_cache`). The draft model and the ranked scorer are pure functions of the
//! validated request and are loaded once per process, so an answer can be reused until it is evicted.

use indexmap::IndexMap;
use serde_json::Value;
use std::sync::Mutex;

/// `/predict` keeps 512 answers and `/predict/ranked` 256, as the Python backend did.
pub const PREDICT_CAPACITY: usize = 512;
pub const RANKED_CAPACITY: usize = 256;

pub struct AnswerCache {
    capacity: usize,
    entries: Mutex<IndexMap<String, Value>>,
}

impl AnswerCache {
    pub fn new(capacity: usize) -> Self {
        Self { capacity, entries: Mutex::new(IndexMap::new()) }
    }

    /// A copy of the cached answer, marked as most recently used.
    pub fn get(&self, key: &str) -> Option<Value> {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let index = entries.get_index_of(key)?;
        let last = entries.len() - 1;
        entries.move_index(index, last);
        entries.get_index(last).map(|(_, v)| v.clone())
    }

    /// Store an answer, dropping the least recently used ones past the capacity.
    pub fn put(&self, key: String, value: Value) {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        entries.shift_remove(&key);
        entries.insert(key, value);
        while entries.len() > self.capacity {
            entries.shift_remove_index(0);
        }
    }

    /// Return the cached answer for `request`, or compute, store and return it. Errors are not cached.
    pub fn get_or_compute<E>(&self, request: &Value, compute: impl FnOnce() -> Result<Value, E>) -> Result<Value, E> {
        let key = cache_key(request);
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

/// The request as JSON with object keys sorted, so the same board always gives the same key
/// whatever order the client sent the fields or lane maps in. List order is kept: it is part of the board.
pub fn cache_key(request: &Value) -> String {
    fn canonical(v: &Value) -> Value {
        match v {
            Value::Object(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                Value::Object(keys.into_iter().map(|k| (k.clone(), canonical(&map[k]))).collect())
            }
            Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
            other => other.clone(),
        }
    }
    canonical(request).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn evicts_least_recently_used() {
        let cache = AnswerCache::new(2);
        cache.put("a".into(), json!(1));
        cache.put("b".into(), json!(2));
        assert_eq!(cache.get("a"), Some(json!(1)));
        cache.put("c".into(), json!(3));
        assert_eq!(cache.get("b"), None);
        assert_eq!(cache.get("a"), Some(json!(1)));
        assert_eq!(cache.get("c"), Some(json!(3)));
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn key_ignores_field_order_but_not_list_order() {
        let a = json!({"side": "blue", "lanes": {"Mid": "Krixi", "Roam": "Toro"}, "picks": ["A", "B"]});
        let b = json!({"picks": ["A", "B"], "lanes": {"Roam": "Toro", "Mid": "Krixi"}, "side": "blue"});
        let c = json!({"picks": ["B", "A"], "lanes": {"Roam": "Toro", "Mid": "Krixi"}, "side": "blue"});
        assert_eq!(cache_key(&a), cache_key(&b));
        assert_ne!(cache_key(&a), cache_key(&c));
    }

    #[test]
    fn errors_are_not_cached() {
        let cache = AnswerCache::new(4);
        let req = json!({"x": 1});
        assert!(cache.get_or_compute(&req, || Err::<Value, _>("boom")).is_err());
        assert!(cache.is_empty());
        assert_eq!(cache.get_or_compute(&req, || Ok::<_, ()>(json!(7))), Ok(json!(7)));
        assert_eq!(cache.get_or_compute(&req, || Ok::<_, ()>(json!(8))), Ok(json!(7)));
    }
}
