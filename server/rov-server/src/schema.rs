//! Response-model helpers: keep a schema's fields in its declared order, with defaults for missing ones.

use rov_db::Obj;
use serde_json::{Map, Value};

/// `Model.model_validate(row).model_dump()` for flat models: the listed fields in order; a missing field takes
/// its default (`Some(v)`), or null when it has none.
pub fn pick(row: &Obj, fields: &[(&str, Option<Value>)]) -> Value {
    let mut out = Map::new();
    for (name, default) in fields {
        let v = row.get(*name).cloned().or_else(|| default.clone()).unwrap_or(Value::Null);
        out.insert((*name).to_string(), v);
    }
    Value::Object(out)
}
