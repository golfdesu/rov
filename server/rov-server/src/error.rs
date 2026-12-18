//! JSON responses written as Starlette's `JSONResponse` writes them, and `HTTPException`-style errors.

use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rov_core::pyjson::dumps_compact;
use rov_db::DbError;
use serde_json::{Value, json};

/// A JSON body serialized byte for byte as `JSONResponse` does (compact, UTF-8, Python float repr).
pub struct PyJson(pub StatusCode, pub Value);

impl PyJson {
    pub fn ok(v: Value) -> Self {
        PyJson(StatusCode::OK, v)
    }
}

impl IntoResponse for PyJson {
    fn into_response(self) -> Response {
        let mut r = (self.0, dumps_compact(&self.1)).into_response();
        r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        r
    }
}

/// `raise HTTPException(status_code, detail, headers)`: the body is `{"detail": detail}`.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub detail: Value,
    pub headers: Vec<(HeaderName, HeaderValue)>,
    pub extra: Option<Box<Value>>,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: u16, detail: impl Into<Value>) -> Self {
        ApiError {
            status: StatusCode::from_u16(status).unwrap(),
            detail: detail.into(),
            headers: Vec::new(),
            extra: Default::default(),
        }
    }

    pub fn with_extra(mut self, extra: Value) -> Self {
        self.extra = Some(Box::new(extra));
        self
    }

    pub fn not_found() -> Self {
        Self::new(404, "Not Found")
    }

    pub fn with_header(mut self, name: &'static str, value: &str) -> Self {
        if let Ok(v) = HeaderValue::from_str(value) {
            self.headers.push((HeaderName::from_static(name), v));
        }
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "detail": self.detail });
        if let Some(extra) = self.extra
            && let Value::Object(fields) = *extra
        {
            body.as_object_mut().unwrap().extend(fields);
        }
        let mut r = PyJson(self.status, body).into_response();
        let h: &mut HeaderMap = r.headers_mut();
        for (k, v) in self.headers {
            h.insert(k, v);
        }
        r
    }
}

/// Unhandled database errors become a plain 500, as an uncaught exception does under Starlette.
impl From<DbError> for ApiError {
    fn from(e: DbError) -> Self {
        eprintln!("database error: {e:?}");
        ApiError::new(500, "Internal Server Error")
    }
}

/// A route declared with `status_code=204`: empty body, but FastAPI still labels it JSON.
pub fn no_content() -> Response {
    let mut r = StatusCode::NO_CONTENT.into_response();
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    r
}
