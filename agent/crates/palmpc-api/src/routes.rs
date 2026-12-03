//! HTTP surface for the palmPC protocol.

use std::io;
use std::os::unix::fs::FileExt;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::{
    DefaultBodyLimit, FromRequest, FromRequestParts, Path as AxumPath, Query, Request, State,
};
use axum::http::header::{
    ACCEPT_RANGES, CONNECTION, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
    ETAG, RANGE,
};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use base64::Engine;
use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, ReadBuf};
use tokio_util::io::ReaderStream;

use palmpc_core::download::{DownloadFile, DownloadPlan, RangeError};
use palmpc_core::fsops::{self, ConflictPolicy, Entry, ListOptions, SortKey, SortOrder};
use palmpc_core::jobs::{CreateJob, Job, JobError, JobManager};
use palmpc_core::path::{SafeName, SafeRel};
use palmpc_core::roots::{RootHandle, RootMap};
use palmpc_core::upload::{CreateUpload, UploadError, UploadManager, UploadState, UploadStatus};

use crate::audit::AuditLog;
use crate::registry::{DeviceRegistry, DeviceView};
use crate::tls::Fingerprint;

static REQUEST_COUNTER: AtomicU64 = AtomicU64::new(0);

const JSON_BODY_LIMIT: usize = 1024 * 1024;
const JOB_BODY_LIMIT: usize = 4 * 1024 * 1024;
const UPLOAD_PATCH_LIMIT: usize = 32 * 1024 * 1024;

const FILENAME_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'%')
    .add(b'\'')
    .add(b'(')
    .add(b')')
    .add(b'*')
    .add(b',')
    .add(b'/')
    .add(b':')
    .add(b';')
    .add(b'<')
    .add(b'=')
    .add(b'>')
    .add(b'?')
    .add(b'@')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(b'^')
    .add(b'`')
    .add(b'{')
    .add(b'|')
    .add(b'}')
    .add(b'\x7f');

#[derive(Clone)]
pub struct AppState {
    pub agent_id: String,
    pub agent_name: String,
    pub roots: RootMap,
    /// Root ids in `config.toml` declaration order, so `/v1/roots` is stable.
    pub root_order: Vec<String>,
    pub uploads: Arc<UploadManager>,
    pub jobs: Arc<JobManager>,
    pub registry: Arc<DeviceRegistry>,
    pub audit: Option<Arc<AuditLog>>,
}

#[derive(Clone, Debug)]
pub struct Auth {
    pub device_id: String,
    pub fingerprint: Fingerprint,
}

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    headers: Vec<(HeaderName, HeaderValue)>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            headers: Vec::new(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", message)
    }

    fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden_path", message)
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "conflict", message)
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
    }

    fn with_header(mut self, name: HeaderName, value: impl AsRef<str>) -> Self {
        if let Ok(value) = HeaderValue::from_str(value.as_ref()) {
            self.headers.push((name, value));
        }
        self
    }

    fn from_io(err: io::Error) -> Self {
        match err.kind() {
            io::ErrorKind::NotFound => Self::not_found(err.to_string()),
            io::ErrorKind::PermissionDenied => Self::forbidden(err.to_string()),
            io::ErrorKind::AlreadyExists => {
                Self::new(StatusCode::CONFLICT, "exists", err.to_string())
            }
            io::ErrorKind::InvalidInput => Self::invalid(err.to_string()),
            io::ErrorKind::InvalidData => Self::conflict(err.to_string()),
            _ if err.raw_os_error() == Some(40) => Self::invalid("symbolic links are not followed"),
            _ if err.raw_os_error() == Some(28) => Self::new(
                StatusCode::INSUFFICIENT_STORAGE,
                "no_space",
                err.to_string(),
            ),
            _ => Self::internal(err.to_string()),
        }
    }

    fn from_upload(err: UploadError) -> Self {
        match err {
            UploadError::Io(err) => Self::from_io(err),
            UploadError::Invalid(message) => Self::invalid(message),
            UploadError::Forbidden => Self::forbidden("path is forbidden"),
            UploadError::ReadOnlyRoot => {
                Self::new(StatusCode::FORBIDDEN, "readonly_root", "root is read-only")
            }
            UploadError::NotFound => Self::not_found("upload not found"),
            UploadError::Exists => Self::new(StatusCode::CONFLICT, "exists", "destination exists"),
            UploadError::Conflict(message) => Self::conflict(message),
            UploadError::OffsetMismatch { actual } => Self::new(
                StatusCode::CONFLICT,
                "offset_mismatch",
                "upload offset mismatch",
            )
            .with_header(HeaderName::from_static("upload-offset"), actual.to_string()),
            UploadError::ChecksumMismatch => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "checksum_mismatch",
                "checksum mismatch",
            ),
            UploadError::NoSpace => Self::new(
                StatusCode::INSUFFICIENT_STORAGE,
                "no_space",
                "insufficient space",
            ),
            UploadError::TooManySessions => Self::new(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                "too many uploads",
            ),
        }
    }

    fn from_job(err: JobError) -> Self {
        match err {
            JobError::Invalid(message) => Self::invalid(message),
            JobError::Forbidden => Self::forbidden("path is forbidden"),
            JobError::ReadOnlyRoot => {
                Self::new(StatusCode::FORBIDDEN, "readonly_root", "root is read-only")
            }
            JobError::NotFound => Self::not_found("source or destination not found"),
            JobError::Exists => Self::new(StatusCode::CONFLICT, "exists", "destination exists"),
            JobError::Conflict(message) => Self::conflict(message),
            JobError::TooManyItems => Self::invalid("too many items"),
            JobError::TooManyJobs => Self::new(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                "too many jobs",
            ),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let request_id = request_id();
        let body = json!({
            "error": {
                "code": self.code,
                "message": self.message,
                "request_id": request_id,
            }
        });
        let mut response = (self.status, Json(body)).into_response();
        if let Ok(value) = HeaderValue::from_str(&request_id) {
            response
                .headers_mut()
                .insert(HeaderName::from_static("x-request-id"), value);
        }
        for (name, value) in self.headers {
            response.headers_mut().insert(name, value);
        }
        response
    }
}

pub struct Q<T>(pub T);

impl<S, T> FromRequestParts<S> for Q<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Query::<T>::try_from_uri(&parts.uri)
            .map(|Query(value)| Q(value))
            .map_err(|err| ApiError::invalid(err.body_text()))
    }
}

pub struct J<T>(pub T);

impl<S, T> FromRequest<S> for J<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| J(value))
            .map_err(|err| ApiError::invalid(err.body_text()))
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/v1/info", get(info))
        .route("/v1/health", get(health))
        .route("/v1/roots", get(roots))
        .route("/v1/fs/{root}/list", get(list_dir))
        .route("/v1/fs/{root}/stat", get(stat))
        .route("/v1/fs/{root}/file", get(download))
        .route("/v1/fs/{root}/mkdir", post(mkdir))
        .route("/v1/fs/{root}/rename", post(rename))
        .route("/v1/fs/{root}/hash", get(hash))
        .route("/v1/fs/{root}/search", get(search))
        .route("/v1/fs/{root}/thumb", get(thumb))
        .route("/v1/uploads", post(create_upload))
        .route(
            "/v1/uploads/{id}",
            get(get_upload)
                .head(head_upload)
                .patch(patch_upload)
                .delete(abort_upload),
        )
        .route("/v1/uploads/{id}/finish", post(finish_upload))
        .route(
            "/v1/jobs",
            post(create_job).layer(DefaultBodyLimit::max(JOB_BODY_LIMIT)),
        )
        .route("/v1/jobs/{id}", get(get_job).delete(cancel_job))
        .route("/v1/trash", get(list_trash).delete(empty_trash))
        .route("/v1/trash/restore", post(restore_trash))
        .route("/v1/devices", get(list_devices))
        .route("/v1/devices/self", delete(revoke_self))
        .layer(DefaultBodyLimit::max(JSON_BODY_LIMIT))
        .with_state(state)
}

fn get_root<'a>(state: &'a AppState, id: &str) -> Result<&'a RootHandle, ApiError> {
    state
        .roots
        .get(id)
        .ok_or_else(|| ApiError::not_found("unknown root"))
}

fn require_writable(handle: &RootHandle) -> Result<(), ApiError> {
    if handle.writable {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "readonly_root",
            "root is read-only",
        ))
    }
}

fn parse_path(path: Option<&str>) -> Result<SafeRel, ApiError> {
    SafeRel::parse(path.unwrap_or("")).map_err(|err| ApiError::invalid(err.to_string()))
}

async fn info(State(state): State<AppState>, Extension(_auth): Extension<Auth>) -> Json<Value> {
    Json(json!({
        "agent_id": state.agent_id,
        "agent_name": state.agent_name,
        "proto": "1",
        "server_time": rfc3339_now(),
    }))
}

async fn health() -> Json<Value> {
    Json(json!({"status": "ok"}))
}

async fn roots(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let mut ids: Vec<&str> = state
        .root_order
        .iter()
        .map(String::as_str)
        .filter(|id| state.roots.contains_key(*id))
        .collect();
    // Defensive: never hide a root that is missing from the order list.
    let mut extras: Vec<&str> = state
        .roots
        .keys()
        .map(String::as_str)
        .filter(|id| !state.root_order.iter().any(|ordered| ordered == id))
        .collect();
    extras.sort_unstable();
    ids.extend(extras);

    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let handle = &state.roots[id];
        let (free_bytes, total_bytes) = fsops::capacity(&handle.root).map_err(ApiError::from_io)?;
        out.push(json!({
            "id": id,
            "name": if handle.name.is_empty() { id } else { &handle.name },
            "writable": handle.writable,
            "free_bytes": free_bytes,
            "total_bytes": total_bytes,
        }));
    }
    Ok(Json(json!({"roots": out})))
}

#[derive(Debug, Deserialize)]
struct ListQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    order: Option<String>,
    #[serde(default)]
    dirs_first: Option<bool>,
    #[serde(default)]
    show_hidden: Option<bool>,
}

async fn list_dir(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(query): Q<ListQuery>,
) -> Result<Json<Value>, ApiError> {
    let handle = get_root(&state, &root_id)?;
    let rel = parse_path(query.path.as_deref())?;
    let sort = match query.sort.as_deref().unwrap_or("name") {
        "name" => SortKey::Name,
        "size" => SortKey::Size,
        "mtime" => SortKey::Mtime,
        other => return Err(ApiError::invalid(format!("unknown sort: {other}"))),
    };
    let order = match query.order.as_deref().unwrap_or("asc") {
        "asc" => SortOrder::Asc,
        "desc" => SortOrder::Desc,
        other => return Err(ApiError::invalid(format!("unknown order: {other}"))),
    };
    let opts = ListOptions {
        sort,
        order,
        dirs_first: query.dirs_first.unwrap_or(false),
        show_hidden: query.show_hidden.unwrap_or(false),
        cursor: query.cursor,
        limit: query.limit.unwrap_or(500),
    };
    let page = fsops::list(&handle.root, &rel, &opts).map_err(ApiError::from_io)?;
    Ok(Json(json!({
        "entries": page.entries,
        "next_cursor": page.next_cursor,
        "skipped_count": page.skipped_count,
    })))
}

#[derive(Debug, Deserialize)]
struct PathQuery {
    path: String,
}

async fn stat(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(query): Q<PathQuery>,
) -> Result<Json<Entry>, ApiError> {
    let handle = get_root(&state, &root_id)?;
    let rel = SafeRel::parse(&query.path).map_err(|err| ApiError::invalid(err.to_string()))?;
    let entry = fsops::stat(&handle.root, &rel).map_err(ApiError::from_io)?;
    Ok(Json(entry))
}

async fn download(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(query): Q<PathQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let handle = get_root(&state, &root_id)?;
    let rel = SafeRel::parse(&query.path).map_err(|err| ApiError::invalid(err.to_string()))?;
    let file = DownloadFile::open(&handle.root, &rel).map_err(ApiError::from_io)?;
    let range = headers.get(RANGE).and_then(|value| value.to_str().ok());
    let if_range = headers
        .get(HeaderName::from_static("if-range"))
        .and_then(|value| value.to_str().ok());
    let plan = file.plan(range, if_range).map_err(|err| match err {
        RangeError::MultipleRanges => ApiError::new(
            StatusCode::RANGE_NOT_SATISFIABLE,
            "bad_range",
            err.to_string(),
        )
        .with_header(CONTENT_RANGE, format!("bytes */{}", file.size())),
        _ => ApiError::invalid(err.to_string()),
    })?;
    if let DownloadPlan::NotSatisfiable { size } = plan {
        return Err(ApiError::new(
            StatusCode::RANGE_NOT_SATISFIABLE,
            "bad_range",
            "range is not satisfiable",
        )
        .with_header(CONTENT_RANGE, format!("bytes */{size}")));
    }
    let etag = file.etag().to_owned();
    let size = file.size();
    let name = rel.file_name().unwrap_or("download");
    let disposition = format!(
        "attachment; filename*=UTF-8''{}",
        utf8_percent_encode(name, FILENAME_ENCODE_SET)
    );
    let offset = plan.offset();
    let length = plan.length();
    let reader = RangeReader {
        file: file.into_file(),
        offset,
        remaining: length,
    };
    let body = Body::from_stream(ReaderStream::new(reader));
    let status = if matches!(plan, DownloadPlan::Partial { .. }) {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let mut response = (status, body).into_response();
    let out = response.headers_mut();
    out.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    out.insert(
        ETAG,
        HeaderValue::from_str(&etag).map_err(|_| ApiError::internal("bad etag"))?,
    );
    out.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    out.insert(
        CONTENT_LENGTH,
        HeaderValue::from_str(&length.to_string()).unwrap(),
    );
    if let Ok(value) = HeaderValue::from_str(&disposition) {
        out.insert(CONTENT_DISPOSITION, value);
    }
    if let DownloadPlan::Partial { range, .. } = plan {
        out.insert(
            CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {}-{}/{}", range.start, range.end, size))
                .unwrap(),
        );
    }
    Ok(response)
}

struct RangeReader {
    file: std::fs::File,
    offset: u64,
    remaining: u64,
}

impl AsyncRead for RangeReader {
    fn poll_read(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.remaining == 0 || buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        let max =
            usize::try_from(this.remaining.min(buf.remaining() as u64)).unwrap_or(buf.remaining());
        let unfilled = buf.initialize_unfilled();
        match this.file.read_at(&mut unfilled[..max], this.offset) {
            Ok(0) => Poll::Ready(Ok(())),
            Ok(read) => {
                this.offset += read as u64;
                this.remaining -= read as u64;
                buf.advance(read);
                Poll::Ready(Ok(()))
            }
            Err(err) => Poll::Ready(Err(err)),
        }
    }
}

#[derive(Debug, Deserialize)]
struct MkdirRequest {
    path: String,
}

async fn mkdir(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    J(request): J<MkdirRequest>,
) -> Result<Response, ApiError> {
    let handle = get_root(&state, &root_id)?;
    require_writable(handle)?;
    let rel = SafeRel::parse(&request.path).map_err(|err| ApiError::invalid(err.to_string()))?;
    let existed = handle.root.stat(&rel).is_ok();
    let entry = fsops::mkdir(&handle.root, &rel).map_err(ApiError::from_io)?;
    let status = if existed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(entry)).into_response())
}

#[derive(Debug, Deserialize)]
struct RenameRequest {
    path: String,
    new_name: String,
    #[serde(default)]
    conflict: ConflictPolicy,
}

async fn rename(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    J(request): J<RenameRequest>,
) -> Result<Json<Entry>, ApiError> {
    let handle = get_root(&state, &root_id)?;
    require_writable(handle)?;
    let src = SafeRel::parse(&request.path).map_err(|err| ApiError::invalid(err.to_string()))?;
    let name =
        SafeName::parse(&request.new_name).map_err(|err| ApiError::invalid(err.to_string()))?;
    let entry =
        fsops::rename(&handle.root, &src, &name, request.conflict).map_err(ApiError::from_io)?;
    Ok(Json(entry))
}

async fn hash(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(query): Q<PathQuery>,
) -> Result<Json<Value>, ApiError> {
    let handle = get_root(&state, &root_id)?;
    let rel = SafeRel::parse(&query.path).map_err(|err| ApiError::invalid(err.to_string()))?;
    let result = fsops::hash_file_checked(&handle.root, &rel).map_err(ApiError::from_io)?;
    Ok(Json(json!({
        "sha256": result.sha256,
        "size": result.size,
        "mtime_ms": result.mtime_ms,
    })))
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    #[serde(default)]
    path: Option<String>,
    q: String,
    #[serde(default)]
    limit: Option<usize>,
}

async fn search(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(query): Q<SearchQuery>,
) -> Result<Json<Value>, ApiError> {
    let handle = get_root(&state, &root_id)?;
    let rel = parse_path(query.path.as_deref())?;
    let page = fsops::search(&handle.root, &rel, &query.q, query.limit.unwrap_or(100))
        .map_err(ApiError::from_io)?;
    Ok(Json(json!({
        "entries": page.entries,
        "truncated": page.truncated,
        "skipped_count": page.skipped_count,
    })))
}

async fn thumb(
    State(state): State<AppState>,
    AxumPath(root_id): AxumPath<String>,
    Q(_query): Q<PathQuery>,
) -> Result<Response, ApiError> {
    let _ = get_root(&state, &root_id)?;
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "not_implemented",
        "thumbnails are not implemented",
    ))
}

async fn create_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    J(request): J<CreateUpload>,
) -> Result<Response, ApiError> {
    let session = state
        .uploads
        .create(&auth.device_id, request)
        .map_err(ApiError::from_upload)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "upload_id": session.upload_id,
            "offset": session.offset,
            "chunk_size": session.chunk_size,
        })),
    )
        .into_response())
}

async fn head_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(upload_id): AxumPath<String>,
) -> Result<Response, ApiError> {
    let session = state
        .uploads
        .head(&auth.device_id, &upload_id)
        .map_err(ApiError::from_upload)?;
    let complete = session.state == UploadState::Completed;
    let mut response = StatusCode::OK.into_response();
    let headers = response.headers_mut();
    headers.insert(
        HeaderName::from_static("upload-offset"),
        HeaderValue::from_str(&session.offset.to_string()).unwrap(),
    );
    headers.insert(
        HeaderName::from_static("upload-length"),
        HeaderValue::from_str(&session.size.to_string()).unwrap(),
    );
    headers.insert(
        HeaderName::from_static("upload-complete"),
        HeaderValue::from_static(if complete { "true" } else { "false" }),
    );
    Ok(response)
}

async fn get_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(upload_id): AxumPath<String>,
) -> Result<Json<UploadStatus>, ApiError> {
    let session = state
        .uploads
        .head(&auth.device_id, &upload_id)
        .map_err(ApiError::from_upload)?;
    Ok(Json(UploadStatus::from_session(&session)))
}

async fn patch_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(upload_id): AxumPath<String>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    let offset = headers
        .get(HeaderName::from_static("upload-offset"))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| ApiError::invalid("missing or invalid Upload-Offset"))?;
    let body = axum::body::to_bytes(request.into_body(), UPLOAD_PATCH_LIMIT)
        .await
        .map_err(|_| ApiError::invalid("upload chunk exceeds the maximum body size"))?;
    let new_offset = state
        .uploads
        .append(&auth.device_id, &upload_id, offset, &body)
        .map_err(ApiError::from_upload)?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().insert(
        HeaderName::from_static("upload-offset"),
        HeaderValue::from_str(&new_offset.to_string()).unwrap(),
    );
    Ok(response)
}

#[derive(Debug, Deserialize)]
struct FinishUploadRequest {
    sha256: String,
}

async fn finish_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(upload_id): AxumPath<String>,
    J(request): J<FinishUploadRequest>,
) -> Result<Response, ApiError> {
    let outcome = state
        .uploads
        .finish(&auth.device_id, &upload_id, &request.sha256)
        .map_err(ApiError::from_upload)?;
    let status = if outcome.repeated {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(outcome.entry)).into_response())
}

async fn abort_upload(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(upload_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    state
        .uploads
        .delete(&auth.device_id, &upload_id)
        .map_err(ApiError::from_upload)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn create_job(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    J(request): J<CreateJob>,
) -> Result<Response, ApiError> {
    let job = state
        .jobs
        .create(&auth.device_id, request)
        .map_err(ApiError::from_job)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"job_id": job.job_id, "state": job.state})),
    )
        .into_response())
}

async fn get_job(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<Json<Job>, ApiError> {
    let job = state
        .jobs
        .get(&auth.device_id, &job_id)
        .ok_or_else(|| ApiError::not_found("job not found"))?;
    Ok(Json(job))
}

async fn cancel_job(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<Response, ApiError> {
    let job = state
        .jobs
        .cancel(&auth.device_id, &job_id)
        .ok_or_else(|| ApiError::not_found("job not found"))?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"job_id": job.job_id, "state": job.state})),
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
struct TrashQuery {
    root: String,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

async fn list_trash(
    State(state): State<AppState>,
    Q(query): Q<TrashQuery>,
) -> Result<Json<Value>, ApiError> {
    let handle = get_root(&state, &query.root)?;
    let mut items = fsops::list_trash(&handle.root).map_err(ApiError::from_io)?;
    items.sort_by(|a, b| {
        b.deleted_ms
            .cmp(&a.deleted_ms)
            .then_with(|| a.trash_id.cmp(&b.trash_id))
    });
    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    let start = decode_cursor(query.cursor.as_deref())?.min(items.len());
    let end = start.saturating_add(limit).min(items.len());
    let page = items[start..end].to_vec();
    let next_cursor = if end < items.len() {
        Some(encode_cursor(end))
    } else {
        None
    };
    Ok(Json(json!({"items": page, "next_cursor": next_cursor})))
}

#[derive(Debug, Deserialize)]
struct TrashRootQuery {
    root: String,
}

async fn empty_trash(
    State(state): State<AppState>,
    Q(query): Q<TrashRootQuery>,
) -> Result<StatusCode, ApiError> {
    let handle = get_root(&state, &query.root)?;
    require_writable(handle)?;
    fsops::empty_trash(&handle.root).map_err(ApiError::from_io)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct RestoreRequest {
    root: String,
    trash_id: String,
    #[serde(default)]
    conflict: ConflictPolicy,
}

async fn restore_trash(
    State(state): State<AppState>,
    J(request): J<RestoreRequest>,
) -> Result<Json<Entry>, ApiError> {
    let handle = get_root(&state, &request.root)?;
    require_writable(handle)?;
    let entry = fsops::restore(&handle.root, &request.trash_id, request.conflict)
        .map_err(ApiError::from_io)?;
    Ok(Json(entry))
}

async fn list_devices(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
) -> Json<Value> {
    let devices: Vec<DeviceView> = state.registry.list(&auth.fingerprint);
    Json(json!({"devices": devices}))
}

async fn revoke_self(
    State(state): State<AppState>,
    Extension(auth): Extension<Auth>,
) -> Result<Response, ApiError> {
    state
        .registry
        .revoke_self(&auth.fingerprint)
        .map_err(|err| ApiError::internal(err.to_string()))?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(CONNECTION, HeaderValue::from_static("close"));
    Ok(response)
}

fn decode_cursor(cursor: Option<&str>) -> Result<usize, ApiError> {
    let Some(cursor) = cursor else {
        return Ok(0);
    };
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(cursor)
        .map_err(|_| ApiError::invalid("invalid cursor"))?;
    let text = String::from_utf8(raw).map_err(|_| ApiError::invalid("invalid cursor"))?;
    text.parse::<usize>()
        .map_err(|_| ApiError::invalid("invalid cursor"))
}

fn encode_cursor(offset: usize) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(offset.to_string().as_bytes())
}

fn request_id() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let count = REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("req_{now:x}{count:x}")
}

fn rfc3339_now() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = duration.as_secs() as i64;
    let millis = duration.subsec_millis();
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    (year + i64::from(month <= 2), month as u32, day as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tower::ServiceExt;

    fn state(dir: &std::path::Path) -> (AppState, Auth) {
        state_with(dir, true)
    }

    fn state_with(dir: &std::path::Path, writable: bool) -> (AppState, Auth) {
        let root = palmpc_core::confined::Root::open_path(dir.join("root")).unwrap();
        let mut roots = HashMap::new();
        roots.insert("home".to_owned(), RootHandle::named(root, "Home", writable));
        let uploads =
            Arc::new(UploadManager::new(dir.join("state"), roots.clone()).expect("uploads"));
        let jobs = Arc::new(JobManager::new(roots.clone()));
        let registry = Arc::new(DeviceRegistry::load(dir.join("state/devices.json")).unwrap());
        let fingerprint = Fingerprint::from_bytes([7; 32]);
        registry.add(&fingerprint, "test-phone", 1).unwrap();
        let auth = Auth {
            device_id: fingerprint.device_id().as_str().to_owned(),
            fingerprint,
        };
        (
            AppState {
                agent_id: "0123456789abcdef".into(),
                agent_name: "test".into(),
                roots,
                root_order: vec!["home".to_owned()],
                uploads,
                jobs,
                registry,
                audit: None,
            },
            auth,
        )
    }

    async fn send(
        app: Router,
        auth: &Auth,
        request: axum::http::Request<Body>,
    ) -> (StatusCode, Value) {
        let mut request = request;
        request.extensions_mut().insert(auth.clone());
        let response = app.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        };
        (status, value)
    }

    async fn send_raw(app: Router, auth: &Auth, request: axum::http::Request<Body>) -> Response {
        let mut request = request;
        request.extensions_mut().insert(auth.clone());
        app.oneshot(request).await.unwrap()
    }

    fn json_request(method: &str, uri: &str, body: Value) -> axum::http::Request<Body> {
        axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    #[tokio::test]
    async fn roots_follow_configured_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("first")).unwrap();
        std::fs::create_dir(dir.path().join("second")).unwrap();
        let first = palmpc_core::confined::Root::open_path(dir.path().join("first")).unwrap();
        let second = palmpc_core::confined::Root::open_path(dir.path().join("second")).unwrap();
        let mut roots = HashMap::new();
        roots.insert("zeta".to_owned(), RootHandle::named(first, "Zeta", true));
        roots.insert("alpha".to_owned(), RootHandle::named(second, "Alpha", true));
        let uploads =
            Arc::new(UploadManager::new(dir.path().join("state"), roots.clone()).expect("uploads"));
        let jobs = Arc::new(JobManager::new(roots.clone()));
        let registry =
            Arc::new(DeviceRegistry::load(dir.path().join("state/devices.json")).unwrap());
        let fingerprint = Fingerprint::from_bytes([7; 32]);
        registry.add(&fingerprint, "test-phone", 1).unwrap();
        let auth = Auth {
            device_id: fingerprint.device_id().as_str().to_owned(),
            fingerprint,
        };
        let state = AppState {
            agent_id: "0123456789abcdef".into(),
            agent_name: "test".into(),
            roots,
            root_order: vec!["zeta".to_owned(), "alpha".to_owned()],
            uploads,
            jobs,
            registry,
            audit: None,
        };
        let app = router(state);
        let (status, body) = send(
            app,
            &auth,
            axum::http::Request::builder()
                .uri("/v1/roots")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let ids: Vec<&str> = body["roots"]
            .as_array()
            .unwrap()
            .iter()
            .map(|root| root["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["zeta", "alpha"]);
    }

    #[tokio::test]
    async fn info_roots_and_file_write_flow() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("root")).unwrap();
        let (state, auth) = state(dir.path());
        let app = router(state);

        let (status, info) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/info")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(info["agent_id"], "0123456789abcdef");
        assert!(info["server_time"].as_str().unwrap().ends_with('Z'));

        let (status, roots) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/roots")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(roots["roots"][0]["id"], "home");
        assert_eq!(roots["roots"][0]["name"], "Home");

        let (status, _) = send(
            app.clone(),
            &auth,
            json_request("POST", "/v1/fs/home/mkdir", json!({"path": "docs"})),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);

        let (status, entry) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/stat?path=docs")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(entry["kind"], "dir");

        let (status, page) = send(
            app,
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/list?path=")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(page["entries"][0]["name"], "docs");
    }

    #[tokio::test]
    async fn download_headers_ranges_and_symlink_errors() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("root")).unwrap();
        std::fs::write(dir.path().join("root/hello.txt"), b"abc").unwrap();
        std::os::unix::fs::symlink("hello.txt", dir.path().join("root/link.txt")).unwrap();
        let (state, auth) = state(dir.path());
        let app = router(state);

        let response = send_raw(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/file?path=hello.txt")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[CONTENT_DISPOSITION],
            "attachment; filename*=UTF-8''hello.txt"
        );

        let (status, body) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/file?path=hello.txt")
                .header(RANGE, "bytes=99-")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(body["error"]["code"], "bad_range");

        let (status, body) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/file?path=hello.txt")
                .header(RANGE, "bytes=0-1,3-4")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(body["error"]["code"], "bad_range");

        let (status, body) = send(
            app,
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/file?path=link.txt")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "invalid_request");
    }

    #[tokio::test]
    async fn empty_trash_on_read_only_root_is_forbidden() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("root")).unwrap();
        let (state, auth) = state_with(dir.path(), false);
        let app = router(state);

        let (status, body) = send(
            app,
            &auth,
            axum::http::Request::builder()
                .method("DELETE")
                .uri("/v1/trash?root=home")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["error"]["code"], "readonly_root");
    }

    #[tokio::test]
    async fn body_limits_are_per_route() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("root")).unwrap();
        std::fs::write(dir.path().join("root/victim.txt"), b"x").unwrap();
        let (state, auth) = state(dir.path());
        let app = router(state);

        let big_path = "a".repeat(2 * 1024 * 1024);
        let (status, body) = send(
            app.clone(),
            &auth,
            json_request("POST", "/v1/fs/home/mkdir", json!({"path": big_path})),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "invalid_request");

        let pad = "a".repeat(2 * 1024 * 1024);
        let (status, body) = send(
            app.clone(),
            &auth,
            json_request(
                "POST",
                "/v1/jobs",
                json!({
                    "op": "delete",
                    "root": "home",
                    "items": [{"path": "victim.txt"}],
                    "pad": pad,
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "body: {body}");

        let pad = "a".repeat(5 * 1024 * 1024);
        let (status, body) = send(
            app,
            &auth,
            json_request(
                "POST",
                "/v1/jobs",
                json!({
                    "op": "delete",
                    "root": "home",
                    "items": [{"path": "victim.txt"}],
                    "pad": pad,
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "invalid_request");
    }

    #[tokio::test]
    async fn upload_roundtrip_and_search() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("root")).unwrap();
        let (state, auth) = state(dir.path());
        let app = router(state);

        let (status, created) = send(
            app.clone(),
            &auth,
            json_request(
                "POST",
                "/v1/uploads",
                json!({"root": "home", "dir": "", "name": "a.txt", "size": 3}),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let id = created["upload_id"].as_str().unwrap().to_owned();
        let chunk_size = created["chunk_size"].as_u64().unwrap();
        assert!(chunk_size >= 4 * 1024 * 1024);

        let (status, _) = send(
            app.clone(),
            &auth,
            axum::http::Request::builder()
                .method("PATCH")
                .uri(format!("/v1/uploads/{id}"))
                .header("upload-offset", "0")
                .body(Body::from("abc"))
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let (status, _) = send(
            app.clone(),
            &auth,
            json_request(
                "POST",
                &format!("/v1/uploads/{id}/finish"),
                json!({"sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);

        let (status, page) = send(
            app,
            &auth,
            axum::http::Request::builder()
                .uri("/v1/fs/home/search?q=A.TXT")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(page["entries"][0]["path"], "a.txt");
    }
}
