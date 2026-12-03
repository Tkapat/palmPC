//! TLS HTTP server glue.

use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::http::Request as HttpRequest;
use axum::response::IntoResponse;
use axum::Json;
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tower::ServiceExt;

use crate::audit::AuditLog;
use crate::routes::{router, AppState, Auth};
use crate::tls::{accept_loop, AuthorizedConnection, TrustedDevices};

const REQUESTS_PER_SECOND: f64 = 100.0;
const REQUEST_BURST: f64 = 200.0;

#[derive(Default)]
struct RequestLimiter {
    buckets: Mutex<HashMap<String, Bucket>>,
}

struct Bucket {
    tokens: f64,
    updated: Instant,
}

impl RequestLimiter {
    fn allow(&self, device_id: &str) -> bool {
        let now = Instant::now();
        let mut buckets = self.buckets.lock().expect("request limiter");
        let bucket = buckets.entry(device_id.to_owned()).or_insert(Bucket {
            tokens: REQUEST_BURST,
            updated: now,
        });
        let elapsed = now.duration_since(bucket.updated).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * REQUESTS_PER_SECOND).min(REQUEST_BURST);
        bucket.updated = now;
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

pub async fn serve(
    listener: TcpListener,
    tls: Arc<rustls::ServerConfig>,
    registry: Arc<dyn TrustedDevices>,
    state: AppState,
) -> io::Result<()> {
    let acceptor = TlsAcceptor::from(tls);
    let audit = state.audit.clone();
    let limiter = Arc::new(RequestLimiter::default());
    let app = router(state);
    accept_loop(listener, acceptor, registry.clone(), move |connection| {
        let app = app.clone();
        let registry = registry.clone();
        let audit = audit.clone();
        let limiter = limiter.clone();
        async move {
            if let Err(err) = serve_connection(connection, app, registry, audit, limiter).await {
                if err.kind() != io::ErrorKind::UnexpectedEof {
                    eprintln!("connection error: {err}");
                }
            }
        }
    })
    .await
}

async fn serve_connection(
    connection: AuthorizedConnection,
    app: axum::Router,
    registry: Arc<dyn TrustedDevices>,
    audit: Option<Arc<AuditLog>>,
    limiter: Arc<RequestLimiter>,
) -> io::Result<()> {
    let auth = Auth {
        device_id: connection.device_id().to_string(),
        fingerprint: *connection.fingerprint(),
    };
    let io = TokioIo::new(connection.into_stream());
    let service = service_fn(move |mut request: HttpRequest<Incoming>| {
        let app = app.clone();
        let auth = auth.clone();
        let registry = registry.clone();
        let audit = audit.clone();
        let limiter = limiter.clone();
        async move {
            let method = request.method().as_str().to_owned();
            let path = request.uri().path().to_owned();
            if !registry.is_trusted(&auth.fingerprint) {
                // Revocation must cut a live connection immediately. Returning an
                // HTTP error would invent a wire code the spec does not define, so
                // surface a service error and let hyper drop the connection.
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "device is not trusted",
                ));
            }
            let device_id = auth.device_id.clone();
            if !limiter.allow(&device_id) {
                let mut response = (
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({"error": {
                        "code": "rate_limited",
                        "message": "request rate exceeded",
                        "request_id": "rate",
                    }})),
                )
                    .into_response();
                response.headers_mut().insert(
                    axum::http::header::RETRY_AFTER,
                    axum::http::HeaderValue::from_static("1"),
                );
                return Ok(response);
            }
            request.extensions_mut().insert(auth);
            let response = match app.oneshot(request).await {
                Ok(response) => response,
                Err(_) => axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            };
            if let Some(audit) = audit {
                audit.record(json!({
                    "ts": now_ms(),
                    "device_id": device_id,
                    "method": method,
                    "path": path,
                    "status": response.status().as_u16(),
                }));
            }
            Ok(response)
        }
    });
    http1::Builder::new()
        .serve_connection(io, service)
        .await
        .map_err(io::Error::other)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
