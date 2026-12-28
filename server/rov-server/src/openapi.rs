//! The OpenAPI 3.1 spec, built the way FastAPI and pydantic build it: one operation per route in
//! `openapi_ops.rs`, and a JSON schema per model reached from them. `npm run gen:api` turns it into the
//! frontend's `generated.ts`; `tests/openapi.rs` compares it with the recorded FastAPI spec.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::model::{Extra, Model, Ty};
pub use crate::openapi_ops::all_ops;

pub enum Loc {
    Query,
    Path,
    Header,
    Cookie,
}

/// A query, path, header or cookie parameter.
pub struct Param {
    pub loc: Loc,
    pub name: &'static str,
    pub ty: &'static Ty,
    pub required: bool,
    pub default: Option<fn() -> Value>,
    pub doc: Option<&'static str>,
}

/// The success response of an operation.
pub enum Resp {
    /// No `response_model`: any JSON.
    Any,
    /// No body (204).
    Empty,
    /// A plain text response of this media type.
    Text(&'static str),
    Model(&'static Model),
    List(&'static Model),
}

pub struct Op {
    pub method: &'static str,
    pub path: &'static str,
    /// The endpoint function's name, which gives the operation id and summary.
    pub func: &'static str,
    pub params: &'static [Param],
    pub body: Option<&'static Model>,
    pub resp: Resp,
    pub status: u16,
    /// The endpoint's docstring.
    pub doc: Option<&'static str>,
}

/// Model docstrings, which pydantic puts in the schema's `description`.
const MODEL_DOCS: [(&str, &str); 7] = [
    (
        "AdminGrowthResponse",
        "Owner growth report: daily trend, member funnel, expired-promo win-back list and Ranked usage.",
    ),
    ("ArchivedDraftGameSchema", "A saved snapshot whose pick and ban slots are preserved for history sync."),
    ("DeletedGame", "A deleted saved game as the trash lists it. ``lost`` means no button explains why it is gone."),
    ("HeroCountersResponse", "The facts of the public /counter/{slug} page, for the Tier List inside the app."),
    ("HistoryEventsResponse", "Owner view of saved-game changes; ``unknown_7d`` counts losses no button explains."),
    ("RankedEnemyMatchup", "Pro 1v1 Lv.4/10/15 verdicts against one enemy on the board, selectable in the UI."),
    (
        "RestoreGamesResponse",
        "Ids of the games that are back, how many were skipped, and the new session for the personal history.",
    ),
];

/// Python's `str.title()`: a letter is upper case after a non-letter, lower case after a letter.
pub fn py_title(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut after_letter = false;
    for c in s.chars() {
        if after_letter {
            out.extend(c.to_lowercase());
        } else {
            out.extend(c.to_uppercase());
        }
        after_letter = c.is_alphabetic();
    }
    out
}

fn title(name: &str) -> String {
    py_title(&name.replace('_', " "))
}

#[derive(Default)]
struct Gen {
    defs: BTreeMap<&'static str, Value>,
}

impl Gen {
    fn model_ref(&mut self, m: &'static Model) -> Value {
        if !self.defs.contains_key(m.name) {
            self.defs.insert(m.name, Value::Null);
            let schema = self.model(m);
            self.defs.insert(m.name, schema);
        }
        json!({"$ref": format!("#/components/schemas/{}", m.name)})
    }

    fn model(&mut self, m: &'static Model) -> Value {
        let mut props = Map::new();
        let mut required = Vec::new();
        for f in m.fields {
            let mut s = self.ty(&f.ty);
            if !is_ref(&s) {
                s.insert("title".into(), json!(title(f.name)));
            }
            match f.default.map(|d| d()) {
                // FastAPI leaves out None and `default_factory` defaults (every list, dict or model default
                // here except fixed tuples).
                Some(Value::Null | Value::Object(_)) => {}
                Some(Value::Array(a)) if a.is_empty() => {}
                Some(d) => {
                    s.insert("default".into(), d);
                }
                None => required.push(json!(f.name)),
            }
            if let Some(doc) = f.doc {
                s.insert("description".into(), json!(doc));
            }
            props.insert(f.name.into(), Value::Object(s));
        }
        let mut out = Map::new();
        out.insert("properties".into(), Value::Object(props));
        out.insert("title".into(), json!(m.name));
        out.insert("type".into(), json!("object"));
        if !required.is_empty() {
            out.insert("required".into(), Value::Array(required));
        }
        match m.extra {
            Extra::Forbid => {
                out.insert("additionalProperties".into(), json!(false));
            }
            Extra::Allow => {
                out.insert("additionalProperties".into(), json!(true));
            }
            Extra::Ignore => {}
        }
        if let Some((_, doc)) = MODEL_DOCS.iter().find(|(n, _)| *n == m.name) {
            out.insert("description".into(), json!(doc));
        }
        Value::Object(out)
    }

    fn ty(&mut self, ty: &'static Ty) -> Map<String, Value> {
        let mut s = Map::new();
        let put = |s: &mut Map<String, Value>, k: &str, v: Option<Value>| {
            if let Some(v) = v {
                s.insert(k.into(), v);
            }
        };
        match ty {
            Ty::Any => {}
            Ty::Str(c) => {
                put(&mut s, "minLength", c.min.map(|v| json!(v)));
                put(&mut s, "maxLength", c.max.map(|v| json!(v)));
                put(&mut s, "pattern", c.pattern.map(|v| json!(v)));
                s.insert("type".into(), json!("string"));
            }
            Ty::Int(c) => {
                put(&mut s, "exclusiveMinimum", c.gt.map(|v| json!(v)));
                put(&mut s, "minimum", c.ge.map(|v| json!(v)));
                put(&mut s, "exclusiveMaximum", c.lt.map(|v| json!(v)));
                put(&mut s, "maximum", c.le.map(|v| json!(v)));
                s.insert("type".into(), json!("integer"));
            }
            Ty::Float(c) => {
                put(&mut s, "exclusiveMinimum", c.gt.map(|v| json!(v)));
                put(&mut s, "minimum", c.ge.map(|v| json!(v)));
                put(&mut s, "exclusiveMaximum", c.lt.map(|v| json!(v)));
                put(&mut s, "maximum", c.le.map(|v| json!(v)));
                s.insert("type".into(), json!("number"));
            }
            Ty::Bool => {
                s.insert("type".into(), json!("boolean"));
            }
            Ty::StrLit(v) => {
                literal(&mut s, v.iter().map(|x| json!(x)).collect(), "string");
            }
            Ty::IntLit(v) => {
                literal(&mut s, v.iter().map(|x| json!(x)).collect(), "integer");
            }
            Ty::Opt(inner) => {
                let inner = self.ty(inner);
                s.insert("anyOf".into(), json!([inner, {"type": "null"}]));
            }
            Ty::List { item, min, max } => {
                s.insert("items".into(), Value::Object(self.ty(item)));
                put(&mut s, "minItems", min.map(|v| json!(v)));
                put(&mut s, "maxItems", max.filter(|v| *v != usize::MAX).map(|v| json!(v)));
                s.insert("type".into(), json!("array"));
            }
            Ty::Dict { key, val, max } => {
                let v = self.ty(val);
                s.insert("additionalProperties".into(), if v.is_empty() { json!(true) } else { Value::Object(v) });
                let mut k = self.ty(key);
                k.remove("type");
                if !k.is_empty() {
                    s.insert("propertyNames".into(), Value::Object(k));
                }
                put(&mut s, "maxProperties", max.map(|v| json!(v)));
                s.insert("type".into(), json!("object"));
            }
            Ty::Model(m) => {
                let r = self.model_ref(m);
                return r.as_object().cloned().unwrap_or_default();
            }
            Ty::Ref(inner) | Ty::After(inner, _) | Ty::Before(_, inner) => return self.ty(inner),
            Ty::Tuple(items) => {
                let items: Vec<Value> = items.iter().map(|t| Value::Object(self.ty(t))).collect();
                let n = items.len();
                s.insert("prefixItems".into(), Value::Array(items));
                s.insert("minItems".into(), json!(n));
                s.insert("maxItems".into(), json!(n));
                s.insert("type".into(), json!("array"));
            }
        }
        s
    }

    fn param(&mut self, p: &'static Param) -> Value {
        let mut s = self.ty(p.ty);
        s.insert("title".into(), json!(title(p.name)));
        if let Some(d) = p.default {
            s.insert("default".into(), d());
        }
        let loc = match p.loc {
            Loc::Query => "query",
            Loc::Path => "path",
            Loc::Header => "header",
            Loc::Cookie => "cookie",
        };
        let mut out = json!({"in": loc, "name": p.name, "required": p.required});
        if let Some(doc) = p.doc {
            s.insert("description".into(), json!(doc));
            out["description"] = json!(doc);
        }
        out["schema"] = Value::Object(s);
        out
    }

    fn op(&mut self, op: &'static Op) -> Value {
        let op_id =
            format!("{}{}_{}", op.func, op.path.replace(|c: char| !c.is_alphanumeric() && c != '_', "_"), op.method);
        let mut out = json!({"operationId": op_id, "summary": title(op.func)});
        if let Some(doc) = op.doc {
            out["description"] = json!(doc);
        }
        if !op.params.is_empty() {
            out["parameters"] = Value::Array(op.params.iter().map(|p| self.param(p)).collect());
        }
        if let Some(m) = op.body {
            let r = self.model_ref(m);
            out["requestBody"] = json!({"content": {"application/json": {"schema": r}}, "required": true});
        }
        let ok = "Successful Response";
        let resp = match &op.resp {
            Resp::Empty => json!({"description": ok}),
            Resp::Text(mime) => json!({"content": {*mime: {"schema": {"type": "string"}}}, "description": ok}),
            Resp::Any => json!({"content": {"application/json": {"schema": {}}}, "description": ok}),
            Resp::Model(m) => {
                let r = self.model_ref(m);
                json!({"content": {"application/json": {"schema": r}}, "description": ok})
            }
            Resp::List(m) => {
                let r = self.model_ref(m);
                let schema = json!({"items": r, "title": title(&format!("Response_{op_id}")), "type": "array"});
                json!({"content": {"application/json": {"schema": schema}}, "description": ok})
            }
        };
        let mut responses = Map::new();
        responses.insert(op.status.to_string(), resp);
        if !op.params.is_empty() || op.body.is_some() {
            let schema = json!({"$ref": "#/components/schemas/HTTPValidationError"});
            responses.insert(
                "422".into(),
                json!({"content": {"application/json": {"schema": schema}}, "description": "Validation Error"}),
            );
        }
        out["responses"] = Value::Object(responses);
        out
    }
}

fn literal(s: &mut Map<String, Value>, values: Vec<Value>, kind: &str) {
    if values.len() == 1 {
        s.insert("const".into(), values[0].clone());
    } else {
        s.insert("enum".into(), Value::Array(values));
    }
    s.insert("type".into(), json!(kind));
}

/// pydantic leaves the title off a field that is a model reference (optional or not).
fn is_ref(s: &Map<String, Value>) -> bool {
    s.contains_key("$ref")
        || s.get("anyOf").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x.get("$ref").is_some()))
}

fn validation_error_schemas() -> [(&'static str, Value); 2] {
    [
        (
            "HTTPValidationError",
            json!({
                "properties": {"detail": {
                    "items": {"$ref": "#/components/schemas/ValidationError"}, "title": "Detail", "type": "array"
                }},
                "title": "HTTPValidationError",
                "type": "object"
            }),
        ),
        (
            "ValidationError",
            json!({
                "properties": {
                    "ctx": {"title": "Context", "type": "object"},
                    "input": {"title": "Input"},
                    "loc": {"items": {"anyOf": [{"type": "string"}, {"type": "integer"}]}, "title": "Location", "type": "array"},
                    "msg": {"title": "Message", "type": "string"},
                    "type": {"title": "Error Type", "type": "string"}
                },
                "required": ["loc", "msg", "type"],
                "title": "ValidationError",
                "type": "object"
            }),
        ),
    ]
}

/// `app.openapi()`.
pub fn spec() -> Value {
    let mut g = Gen::default();
    let mut paths = Map::new();
    for op in all_ops() {
        let item = g.op(op);
        let entry = paths.entry(op.path).or_insert_with(|| json!({}));
        entry[op.method] = item;
    }
    let mut schemas: Map<String, Value> = g.defs.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    for (k, v) in validation_error_schemas() {
        schemas.insert(k.into(), v);
    }
    json!({
        "openapi": "3.1.0",
        "info": {
            "title": "RoV SOTA Draft Intelligence API",
            "description": "Production-grade MOBA Draft Pick/Ban Recommendation & Win-Probability Serving Engine.",
            "version": "2.0.0"
        },
        "paths": paths,
        "components": {"schemas": schemas}
    })
}

#[cfg(test)]
mod tests {
    use super::py_title;

    #[test]
    fn title_follows_python() {
        assert_eq!(py_title("x-expected-user"), "X-Expected-User");
        assert_eq!(py_title("blueWinRate"), "Bluewinrate");
        assert_eq!(py_title("lv4 dmg"), "Lv4 Dmg");
    }
}
