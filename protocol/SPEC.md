# palmPC Protocol & Security Specification

**Version:** 0.8
**Owner:** palmPC protocol team
**Status:** read + write + transfer surface (M1–M3 scope)
**Applies to:** `palmpcd` (laptop), `palmpcctl` (laptop CLI), the Android app, and the ops reference client.

Normative words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119.
If this document and `openapi.yaml` disagree, that is a defect: stop and message the protocol owner.
`openapi.yaml` v0.8 describes the main-API endpoints in §8 only; pairing (§5) is
normatively described here and is not part of the OpenAPI document.

---

## 1. Scope and non-goals

v0.8 specifies: constants, identity and crypto, pairing, discovery, path handling,
HTTP conventions, the read endpoints (`/info`, `/health`, `/roots`, `list`, `stat`,
`file`), the write endpoints (`mkdir`, `rename`, `hash`, `search`, optional `thumb`),
resumable uploads (`/uploads*`), background jobs (`/jobs*`), trash (`/trash*`),
trusted devices (`/devices*`), errors, limits, and logging. No endpoint outside this
document and `openapi.yaml` may be exposed. Thumbnails are the only optional
endpoint; a server that does not implement them returns `not_implemented`.

The protocol is local-network only. It does not provide internet access, relaying,
multi-user accounts, or in-place file-content editing. File contents are written
only through uploads; other write operations move, rename, copy, delete, or create
directories.

### 1.1 What this protocol does NOT protect against

- A compromised or malicious laptop OS/root user. The agent trusts the laptop it runs on.
- A stolen, unlocked phone, or malware with the phone's app/Keystore privileges.
- Malware already running as the laptop user (it can read the same files directly).
- Traffic analysis of encrypted traffic, or denial of service by a network attacker.
- A user who approves the wrong pairing/SAS out of inattention. The human is the
  root of trust for pairing.

There is no "skip verification" or "trust all" mode, in any build, ever.

---

## 2. Encoding and versioning rules

- **base64url**: RFC 4648 §5 alphabet, **no padding**. Used for `fp`, QR `sec`,
  ETags and cursors.
- **base64**: RFC 4648 §4 standard alphabet, **with padding**. Used for every JSON
  field whose name ends in `_b64`.
- **hex**: lowercase, no `0x`.
- **`sha256`**: lowercase hex, exactly 64 characters.
- **Opaque ids**: `upload_id`, `job_id` and `trash_id` are base64url-no-pad strings
  of 22–64 characters. Clients MUST treat them as opaque and MUST NOT parse them.
- Integers are JSON numbers, big-endian when serialized to bytes. Byte offsets and
  sizes are non-negative JSON integers; `mtime_ms` and other timestamps are signed.
- JSON is UTF-8. Unknown response fields MUST be ignored by clients. Unknown request
  fields MUST be rejected with `invalid_request` (no silent acceptance).
- The upload chunk body is raw bytes with `Content-Type: application/offset+octet-stream`,
  not JSON. All other request bodies are JSON.
- Wire protocol version is the string `"1"` (`proto` field). It changes only on a
  breaking wire change. Spec version (this file) is independent.

---

## 3. Constants

| Thing | Value |
|---|---|
| Main API | TCP **47820**, mTLS, HTTPS, `/v1/...` |
| Pairing listener | TCP **47822**, only while a pairing window is open |
| Beacon | UDP **47821**, laptop → default gateway, phone listens |
| mDNS service | `_palmpc._tcp.local.` |
| TLS | TLS 1.3 only |
| Certificate/key | ECDSA P-256, self-signed |
| `fp` | `base64url(SHA-256(SPKI DER))`, 43 chars |
| `agent_id` / `device_id` | first 16 lowercase hex chars of `SHA-256(SPKI DER)` |
| Pairing window | 120 s default, one successful pairing closes it |
| Pairing attempts | max 3 failed proofs per window |
| Laptop state | `~/.local/share/palmpc/` |
| Laptop config | `~/.config/palmpc/config.toml` |
| Per-root hidden dir | `<root>/.palmpc/{tmp,trash}` |
| Upload temp file | `<root>/.palmpc/tmp/<upload_id>.part` |
| Upload session state | `~/.local/share/palmpc/uploads/<upload_id>.json` |
| Trash item | `<root>/.palmpc/trash/<trash_id>` + `<trash_id>.json` |
| Default upload chunk | 8 MiB (4–32 MiB allowed) |
| Job state | in memory only; lost on agent restart |
| Beacon interval | 5 s while on an allowed network |

---

## 4. Identity and cryptography

### 4.1 Key and certificate

- Each side generates one ECDSA P-256 key and a self-signed X.509 certificate.
- The private key never leaves the Android Keystore (phone) or the laptop key file
  (mode 0600 in the state dir). No key, `sec`, nonce, proof or file content is ever
  logged or placed in a commit.
- The identity is the **SPKI**, never the whole certificate and never the IP.

### 4.2 Fingerprint and IDs

Given `SPKI DER` (SubjectPublicKeyInfo, DER-encoded):

```
digest   = SHA-256(SPKI DER)          // 32 bytes
fp       = base64url-no-pad(digest)   // 43 ASCII chars
agent_id = lowercase_hex(digest)[0..16]   // 16 ASCII chars
device_id = same rule over the phone's SPKI
```

Test vectors: `vectors/fingerprint.json` (4 cases). Implementations MUST match
`fp`, `agent_id` and the raw digest.

### 4.3 TLS and authentication

- Main port 47820: TLS 1.3 only, **mutual** authentication.
  - The phone verifies the laptop's leaf certificate SPKI against the pinned `fp`
    stored for that `agent_id`. Hostname verification is skipped **only** because
    the pin is verified. Pin mismatch = abort, no fallback.
  - The laptop requires a client certificate whose SPKI is in the trusted-device
    registry. Missing/unknown client cert → TLS handshake fails. There is no
    HTTP-level unauthenticated path (invariant I1).
  - The server MUST pin/compare the **leaf** SPKI; it MUST NOT accept a CA chain
    as a substitute for the pinned leaf.
- Pairing port 47822: TLS 1.3, server certificate pinned to the `fp` from the QR;
  the pairing listener MUST NOT request a client certificate (the phone is not yet
  registered).
- ALPN: if offered, `http/1.1`. HTTP/1.1 is the wire framing for this revision.

---

## 5. Pairing (TCP 47822)

Physical access to the laptop is required. The human starts the window:

```
palmpcctl pair
```

The agent generates `sec` = 32 random bytes, opens the pairing listener, and prints
a QR. The window is 120 s by default and closes on: one successful pairing, the
`exp` time, or 3 failed proofs (whichever comes first). `sec` is single-use.

### 5.1 QR URI

```
palmpc://pair?v=1&ip=<ip>&port=47822&fp=<server fp>&sec=<b64url>&name=<hostname>&exp=<unix>
```

- `fp` and `sec` are base64url-no-pad.
- `name` is the laptop display name, percent-encoded UTF-8 (RFC 3986).
- `ip` is a hint: IPv4 literal or compressed IPv6 literal, percent-encoded as needed.
  It is never trusted; the pin is.
- `exp` is Unix seconds; `exp = start + 120` by default. `sec` is invalid at
  `now >= exp`.
- The whole URI MUST be ≤ 1024 bytes.

### 5.2 Pairing request

`POST /v1/pair` (on 47822, JSON):

```json
{
  "device_name": "Pixel",
  "cert_der_b64": "<standard base64 of the phone cert DER>",
  "nonce_b64": "<standard base64, exactly 32 random bytes>",
  "proof_b64": "<standard base64, 32 bytes>"
}
```

- `device_name`: UTF-8, 1..64 bytes after decoding the JSON string.
- `cert_der_b64`: DER of the phone's self-signed ECDSA P-256 certificate, ≤ 4096 bytes.
  The agent MUST parse it and require an EC P-256 SPKI. It need not validate the
  self-signature; the private key is proven later by mTLS.
- `nonce_b64`: exactly 32 bytes, freshly random on the phone for this attempt.
- Total request body ≤ 16 KiB.

### 5.3 Proof (HMAC)

```
cert_hash = SHA-256(cert_der)                       // 32 bytes
message   = ASCII("palmpc-pair-v1") || nonce || cert_hash
proof     = HMAC-SHA256(key = sec, message = message)   // 32 bytes
```

`ASCII("palmpc-pair-v1")` is 14 bytes (`70 61 6c 6d 70 63 2d 70 61 69 72 2d 76 31`).
The agent compares `proof` to the received value in constant time. Failure:
increment the attempt counter, return `pairing_bad_proof`; on the 3rd failure close
the window and burn `sec`.

Test vectors: `vectors/pairing_hmac.json` (3 cases; includes full `hmac_message_hex`).

### 5.4 SAS confirmation code

Both sides compute the same 6-digit code from values the phone already knows plus
the device identity:

```
message = ASCII("palmpc-sas-v1") || ASCII(server_fp) || ASCII(device_id) || nonce
digest  = SHA-256(message)                                  // 32 bytes
code    = decimal6(digest)
decimal6(d) = (big_endian_uint256(d) mod 1_000_000) formatted as 6 digits, zero-padded
```

`server_fp` is the 43-char fingerprint string, `device_id` is the 16-char hex ID,
`nonce` is the raw 32 bytes. Display as `NNN NNN` (e.g. `482 913`).

Test vectors: `vectors/sas.json` (3 cases).

### 5.5 Flow and responses

1. Phone connects to `ip:47822`, pins the server cert to `fp`.
2. Phone sends `POST /v1/pair`.
3. Agent verifies `exp`, that `sec` is unused, the attempt count, cert parsing and
   the proof (in that order; all failures are constant-time where a secret is
   compared).
4. Agent shows on the laptop:
   `Pair "<device_name>"? code 482 913 [y/N]`
   The phone shows the same code. The human compares them.
5. On `y`: store the device (SPKI + name + paired time) in the registry, respond
   `200 {"agent_id","agent_name","proto"}`, burn `sec`, close 47822.
   On `N`: respond `403 pairing_rejected`, burn `sec`, close the window.
6. The phone stores `{agent_id, fp, name, last_host, last_port}`. `fp` is the pin.

Pairing errors use the §9 envelope with these codes: `invalid_request` 400,
`pairing_bad_cert` 400, `pairing_bad_proof` 403, `pairing_rejected` 403,
`pairing_expired` 410, `pairing_locked` 429.

### 5.6 Abuse cases the agent MUST handle

- **Second client races**: only one pairing request is processed at a time; the
  listener accepts one connection at a time, and a successful pairing immediately
  closes the listener. A concurrent request gets `pairing_locked`.
- **Wrong secret ×3**: close the window, burn `sec`.
- **Expired `exp`**: `pairing_expired`, no proof check.
- **Replayed proof**: `sec` is single-use and bound to one window; a replay after
  success has no listener. Within a window, a replayed proof still needs a fresh
  human approval and is rate-limited by the 3-attempt rule.
- **Unknown/oversized/malformed cert**: `pairing_bad_cert`, counts as a failure.
- The pairing port is never open outside a window.

### 5.7 Revocation

Revocation removes the device's SPKI from the registry and drops its live
connections immediately (invariant I7). A device MAY revoke only itself via the
API (`DELETE /v1/devices/self`, v0.8). Revoking any other device is `palmpcctl`
only. Re-pairing is required after revocation.

---

## 6. Discovery

All discovery results are **hints**. A connection is accepted only after the TLS
pin matches the stored `fp` for that `agent_id`.

### 6.1 UDP beacon

- Laptop → IPv4 default-gateway address on the active interface, UDP port 47821,
  every 5 s while on an allowed network (`config.networks`; empty = any).
- Payload (≤ 256 bytes), exactly:

```json
{"p":"palmpc","v":1,"id":"<agent_id>","port":47820,"ts":<unix>}
```

- Serialization: UTF-8, no whitespace, keys in the order `p,v,id,port,ts`, decimal
  integers without leading zeros, no trailing newline.
- Unauthenticated. A phone MUST ignore payloads with `p != "palmpc"`, `v != 1`,
  `id` not 16 lowercase hex chars, `port` outside 1..65535, or `ts` more than
  300 s away from its own clock.
- Spoofing is harmless because the pin is always checked.

Test vectors: `vectors/beacon.json` (3 cases, exact bytes).

### 6.2 mDNS

Advertise `_palmpc._tcp.local.` with TXT `v=1` and `id=<agent_id>`; SRV carries
the main port. Primary discovery on normal Wi-Fi. The laptop MUST NOT advertise
while off an allowed network.

### 6.3 Manual

The user may enter `host[:port]`. Default port is 47820. The pin check is identical.

### 6.4 Android local-network permission (normative client requirement)

On Android versions where local-network access is gated (Android 17+ in testing),
the app MUST declare and request at runtime
`android.permission.ACCESS_LOCAL_NETWORK` before discovery or connecting.

- Without it, local UDP `sendto` fails with `EPERM` and mDNS fails, so beacon
  discovery, mDNS discovery and phone→laptop LAN traffic break. Receiving may also
  be blocked.
- The app MUST treat denial as a distinct "local network permission needed" state
  with a clear action to open system settings; it MUST NOT silently fall back to a
  different transport or skip the pin.
- This is a client platform requirement; it does not change the wire protocol.

---

## 7. Paths and names

Every filesystem endpoint addresses `{root_id}` + `path`.

### 7.1 Path syntax (strict, reject — do not normalize)

A valid path is a relative, UTF-8, `/`-separated sequence of components:

- Empty path `""` addresses the root and is allowed only where stated (list).
- MUST NOT start or end with `/`.
- Components MUST NOT be empty, `.` or `..`.
- MUST NOT contain NUL (`0x00`).
- `\` is a literal byte inside a component, never a separator.
- Total encoded length ≤ 4096 bytes; each component ≤ 255 bytes.
- Unicode NFC/NFD normalization is NOT performed; compare bytes as stored.
- Invalid syntax → `invalid_request` 400 (not `not_found`).

Test vectors: `vectors/paths.json`.

### 7.2 Confinement and symlinks

- All operations go through a confined directory handle (`openat2` with
  `BENEATH | NO_SYMLINKS | NO_MAGICLINKS | NO_XDEV`), never by joining an absolute
  path for a syscall (invariant I2).
- Symlinks are never followed. They are listed as `kind:"symlink"` and operations
  act on the link itself. Downloading a symlink is not a regular-file download.
- Mount points inside a root are not crossed.

### 7.3 Visibility and deny-list

- Names starting with `.` are hidden unless `show_hidden=true`.
- The following are always invisible and return `forbidden_path` when addressed,
  even with `show_hidden=true`. Matching is case-sensitive and component-wise: a
  deny prefix matches when its exact component sequence starts at any component
  boundary at any depth (so `.ssh` matches `a/.ssh/id`, but `.sshfoo` is not
  denied). Symlinks are not resolved for this check.
- Built-in default deny prefixes (the laptop config MAY add more; built-in entries
  MUST NOT be removable, especially not from the phone):
  `.palmpc`, `.ssh`, `.gnupg`, `.pki`, `.password-store`, `.mozilla`,
  `.config/google-chrome`, `.config/chromium`, `.config/BraveSoftware`,
  `.config/microsoft-edge`, `.config/vivaldi`, `.config/opera`,
  `.local/share/keyrings`, `.config/palmpc`, `.local/share/palmpc`.
- The agent MUST refuse to configure or open a root whose canonical path is itself
  inside a deny-listed directory (for example a root of `~/.ssh`), otherwise the
  deny-list could be bypassed by choosing that directory as a root.
- Non-UTF-8 names cannot be represented in JSON: they are omitted from listings and
  counted in `skipped_count`. They cannot be addressed.

### 7.4 Names and conflict policies for write operations

- A **new name** (`new_name` in rename, `name` in upload create) is exactly one path
  component: no `/`, not empty, not `.` or `..`, no NUL, ≤ 255 bytes, UTF-8.
- A **destination directory** (`dir`, `dest_dir`) is a valid path per §7.1 and may be
  empty to mean the root. It MUST already exist and be a directory.
- The full target path is validated by §7.1 and §7.3 before any change. The deny-list
  applies to the target path as well as to the source path.
- `rename` cannot move an entry between directories; use a job for that.
- Conflict policies are `reject` (default), `rename` and `overwrite`:
  - `reject`: target exists → `exists` 409, nothing changes.
  - `rename`: pick the first free name of the form `stem (N).ext` with `N` starting
    at 1, preserving the final suffix; the server reports the chosen `Entry`. The
    final suffix starts at the last `.` that is neither the first nor the last
    character; a leading dot is part of the stem (`.bashrc` → `.bashrc (1)`).
  - `overwrite`: replace a non-directory target; a directory target → `conflict` 409.
    Overwrite never recursively deletes a directory.

---

## 8. HTTP conventions and endpoints (v0.8)

### 8.1 Common

- Base URL: `https://<host>:47820`, paths under `/v1`.
- All endpoints require mTLS (§4.3). Handshake failure happens before HTTP, so there
  is no `401` response.
- JSON responses: `Content-Type: application/json; charset=utf-8`.
- Every response carries `X-Request-Id` (opaque, also in error bodies).
- Errors use the §9 envelope. Success responses use the schemas in `openapi.yaml`.
- `GET` endpoints are safe and idempotent. Responses SHOULD be `Cache-Control: no-store`.
- Times are Unix milliseconds (`*_ms`) or RFC 3339 UTC with milliseconds and `Z`.
- Sizes are bytes as JSON integers.
- Request bodies are JSON (`application/json`) and ≤ 1 MiB unless stated; unknown
  fields are rejected. The upload PATCH body is raw bytes, up to `chunk_size`.
- Success status codes: `200` for reads and idempotent repeats, `201` for a created
  resource, `202` for an accepted background job, `204` for a state change with no
  body. `HEAD` returns the same status and headers as `GET` with no body.
- Upload sessions and jobs are private to the device that created them; another
  trusted device gets `not_found`. Trash is per root and visible to every trusted
  device that can access that root.
- Write operations are not transactional across items. A job reports per-item
  outcomes; a single-file endpoint either completes or returns an error.
- Idempotency summary: `GET`/`HEAD` are safe; `mkdir` is idempotent for an existing
  directory; `DELETE` upload/trash/job is idempotent; `finish` is idempotent for the
  same SHA-256; `POST` upload/job/restore is not idempotent.

### 8.2 `GET /v1/info`

Returns identity and liveness basics. Auth required.

```json
{"agent_id":"0c5f0f252720b93e","agent_name":"fedora","proto":"1","server_time":"2026-11-30T23:59:59.123Z"}
```

- `agent_id`: 16 hex chars; `agent_name`: UTF-8 ≤ 64 bytes; `proto`: `"1"`.
- Errors: `rate_limited`, `internal`. Idempotent. Logs: device_id, request_id, status.

### 8.3 `GET /v1/health`

Cheap liveness. Auth required. `200 {"status":"ok"}`. No filesystem access.
Errors: `rate_limited`, `internal`. Idempotent.

### 8.4 `GET /v1/roots`

```json
{"roots":[{"id":"home","name":"Home","writable":true,"free_bytes":123456789,"total_bytes":987654321}]}
```

- `id`: stable `^[a-z0-9][a-z0-9_-]{0,31}$`; `name`: display UTF-8 ≤ 64 bytes.
- `writable`: whether write ops are allowed (v0.8+). `free_bytes`/`total_bytes`:
  non-negative integers from `statvfs`; use `0` if unavailable.
- Roots are configured only on the laptop (invariant I7).
- Errors: `rate_limited`, `internal`. Idempotent.

### 8.5 `GET /v1/fs/{root}/list`

Query parameters:

| Param | Default | Rules |
|---|---|---|
| `path` | `""` | valid relative path (§7); must be a directory |
| `cursor` | none | opaque base64url from a previous `next_cursor` |
| `limit` | `500` | integer 1..1000 |
| `sort` | `name` | `name`, `size`, `mtime` |
| `order` | `asc` | `asc`, `desc` |
| `dirs_first` | `true` | boolean |
| `show_hidden` | `false` | boolean |

Response:

```json
{"entries":[{"name":"a.txt","path":"docs/a.txt","kind":"file","size":12,"mtime_ms":1764547200123}],
 "next_cursor":null,"skipped_count":0}
```

`Entry` fields: `name` (no `/`), `path` (relative to root, `/`-separated),
`kind` ∈ `file|dir|symlink|other`, `size` (lstat size; `0` for directories),
`mtime_ms` (lstat, floored to ms).

Ordering:
- `sort=name` compares the UTF-8 bytes of `name` (memcmp), not locale.
- `sort=size|mtime` is numeric; ties break by name bytes ascending.
- `dirs_first=true` puts all `dir` entries before others regardless of `order`;
  `order` applies within each group.
- Hidden and deny-listed entries are filtered before pagination.
- `next_cursor` is opaque and `null` at the end. Clients MUST NOT parse it.
  An offset-based cursor wrapped as base64url is permitted. Directory changes
  between pages may cause duplicates/misses; clients dedupe by `path`.
- `skipped_count` = entries skipped in this response because their names are not
  valid UTF-8.
- Missing directory → `not_found`; path not a directory → `invalid_request`; bad
  cursor/limit/sort/order → `invalid_request`.
- Errors: `invalid_request`, `forbidden_path`, `not_found`, `rate_limited`, `internal`.
- Idempotent. Logs: device_id, root_id, relative path, status (never absolute paths).

### 8.6 `GET /v1/fs/{root}/stat`

Query: `path` (required, non-empty, valid §7). Returns one `Entry` (same schema as
list). `stat` acts on the link itself (`lstat`), so a symlink returns
`kind:"symlink"`. Errors: `invalid_request`, `forbidden_path`, `not_found`,
`rate_limited`, `internal`. Idempotent.

### 8.7 `GET /v1/fs/{root}/file` (download)

Query: `path` (required, non-empty, valid §7; MUST be a regular file).
Response body is the file bytes.

- Always send `Accept-Ranges: bytes`.
- `Content-Type: application/octet-stream` (never sniffed).
- `Content-Disposition: attachment; filename*=UTF-8''<percent-encoded name>`.
  This is the only filename parameter; no ASCII `filename` fallback is sent.
- `ETag`: strong, quoted. Defined as
  `"` + lowercase_hex(SHA-256(ASCII("palmpc-etag-v1") || u64be(st_dev) || u64be(st_ino) || u64be(size) || i64be(mtime_ns) || i64be(ctime_ns))) + `"`
  from the opened fd's `fstat` (including ctime). `u64be` fields are unsigned;
  `i64be` fields are two's-complement signed, so pre-1970 times are well-defined.
  It MUST be stable across restarts and change when content or metadata changes.
- `Range: bytes=a-b | bytes=a- | bytes=-n`: single range only.
  - Valid and satisfiable → `206` with `Content-Range: bytes a-b/size`,
    `Content-Length: b-a+1`.
  - Valid but unsatisfiable → `416 bad_range` with `Content-Range: bytes */size`.
  - Multiple ranges or syntactically invalid header → `416 bad_range` (this revision does
    not implement multipart ranges).
- `If-Range`: if it equals the current ETag (strong comparison), honor `Range`;
  otherwise ignore `Range` and return `200` with the full body. HTTP-date
  `If-Range` is treated as a mismatch.
- Zero-length file: `200` with `Content-Length: 0`; any `Range` is `416`.
- The file is opened once and served from that fd (`fstat` before streaming).
  If it is truncated mid-stream, the connection ends short; the client MUST detect
  the length mismatch and retry.
- Non-regular file (dir/symlink/other) → `invalid_request`. Missing → `not_found`.
- Errors: `invalid_request`, `forbidden_path`, `not_found`, `bad_range`,
  `rate_limited`, `internal`.
- Idempotent (conditional GET semantics aside). Logs: device_id, root_id, relative
  path, status, bytes served, range (never absolute paths).

### 8.8 `POST /v1/fs/{root}/mkdir`

Body: `{"path":"new/dir"}`.

- `path` is required, non-empty and valid per §7; the parent MUST already exist and
  be a directory. The server does not create parents.
- Creates one directory with mode `0700` before umask. Idempotent when the target
  already exists as a directory: returns `200` with its `Entry`; a new directory
  returns `201` with its `Entry`.
- A target that exists as a non-directory → `exists`; a missing parent → `not_found`;
  a non-directory parent → `conflict`.
- Deny-list/hidden checks apply to the target path. Read-only root → `readonly_root`.
- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `conflict`, `no_space`, `rate_limited`, `internal`.
- Logs: device_id, root_id, relative path, status.

### 8.9 `POST /v1/fs/{root}/rename`

Body: `{"path":"a/old.txt","new_name":"new.txt","conflict":"reject"}`.

- Renames the entry at `path` to `new_name` in the same directory. `new_name` is a
  single component per §7.4; `path` is valid per §7 and non-empty.
- `conflict` defaults to `reject` (§7.4).
- Renaming to the current name is a no-op returning `200` with the current `Entry`.
- Symlinks are renamed as links; the target is never followed.
- Returns `200` with the `Entry` at the new path.
- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `conflict`, `no_space`, `rate_limited`, `internal`.
- Not idempotent in general: repeating after success returns `not_found` unless the
  name was unchanged.

### 8.10 `GET /v1/fs/{root}/hash`

Query: `path` (required, non-empty, valid §7; MUST be a regular file).

Response: `{"sha256":"<64 hex>","size":123,"mtime_ms":1760000000000}`.

- Streams the file through SHA-256; the server MAY cache the digest keyed by
  `(st_dev, st_ino, size, mtime_ns, ctime_ns)`.
- `fstat` before and after hashing. If size, `mtime_ns` or `ctime_ns` changed, return
  `conflict`; the client should retry.
- Directories and symlinks → `invalid_request`; missing → `not_found`.
- Errors: `invalid_request`, `forbidden_path`, `not_found`, `conflict`, `rate_limited`,
  `internal`.
- Idempotent. Logs: bytes hashed, status.

### 8.11 `GET /v1/fs/{root}/search`

Query: `path` (optional, default `""`, valid §7; MUST be a directory), `q`
(required, 1–256 UTF-8 bytes), `limit` (default 100, max 500).

Response:

```json
{"entries":[],"truncated":false,"skipped_count":0}
```

- Recursive walk under `path`. Hidden and deny-listed entries are neither returned
  nor descended into, regardless of any listing flag.
- Matching is a case-insensitive substring on `name` using Unicode simple case
  folding (no locale, no normalization). The query is not a glob or regex.
- Results are sorted by relative `path` in ascending UTF-8 byte order, then `limit`
  is applied. `truncated` is true if the walk stopped at a bound before exhausting
  the tree; matches found before the bound are still returned.
- Bounds: at most 50,000 visited entries or 5 seconds of wall time.
- Non-UTF-8 names are skipped and counted in `skipped_count`.
- Missing `path`/not a directory → `not_found`/`invalid_request`; bad `q`/`limit` →
  `invalid_request`.
- Errors: `invalid_request`, `forbidden_path`, `not_found`, `rate_limited`, `internal`.
- Idempotent. Logs: visited count, match count, truncated.

### 8.12 `GET /v1/fs/{root}/thumb` (optional)

Query: `path` (required, regular image), `size` (optional, 32–256, default 256).

- Optional endpoint. Decodes JPEG, PNG, WebP or the first frame of GIF; returns
  `image/jpeg` (quality 80) whose longest edge is at most `size`, preserving aspect
  ratio and never upscaling. EXIF orientation is applied.
- Inputs larger than 50 MiB or images that fail to decode → `invalid_request`.
- The response carries the source file's strong `ETag` (same formula as §8.7) and
  `Cache-Control: private, max-age=3600`. The ETag is the source file's, so a changed
  source changes the ETag.
- A server that does not implement thumbnails returns `not_implemented` (501).
- Errors: `invalid_request`, `forbidden_path`, `not_found`, `not_implemented`,
  `rate_limited`, `internal`.
- Idempotent.

### 8.13 Resumable uploads

An upload is a session bound to the authenticated `device_id`, a root, a destination
directory, a final name, a declared size, and an optional `mtime_ms`. Bytes are
appended to `<root>/.palmpc/tmp/<upload_id>.part`; the final entry appears only at
`finish`. Session state is stored atomically in
`~/.local/share/palmpc/uploads/<upload_id>.json` (mode 0600) and contains the root,
dir, name, size, offset, chunk size, conflict policy, mtime, and device_id. It never
contains file bytes.

A device may have at most 4 active sessions. A session expires after 24 h idle
(no successful PATCH, HEAD, GET or finish); expiry removes the temp file and state.
At most one PATCH per session is processed at a time; concurrent PATCHes to the same
session serialize or one returns `offset_mismatch`.

#### 8.13.1 `POST /v1/uploads`

Body:

```json
{"root":"home","dir":"Photos","name":"cat.jpg","size":123456,"mtime_ms":1760000000000,"conflict":"reject"}
```

- `root`, `dir`, `name` and `size` are required; `mtime_ms` and `conflict` are
  optional. `dir` may be `""` for the root. `name` is a single component per §7.4.
- The root MUST be writable; `dir` MUST exist and be a directory; the full target is
  checked against §7.1/§7.3. `size` is the exact final size.
- The server checks free space for `size` (conservatively) and creates the temp file
  and session state. If the target already exists and `conflict` is `reject`, the
  server MAY reject now with `exists`; it MUST re-check at `finish`.
- Response `201`:

```json
{"upload_id":"...","offset":0,"chunk_size":8388608}
```

- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `no_space`, `rate_limited`, `internal`. Not idempotent.

#### 8.13.2 `HEAD`/`GET /v1/uploads/{id}`

- `HEAD` returns `200` with `Upload-Offset`, `Upload-Length` and `Upload-Complete`
  headers and no body.
- `GET` returns `200` with:

```json
{"upload_id":"...","offset":4096,"size":123456,"chunk_size":8388608,"state":"active"}
```

- `state` is `active` until finish succeeds, then `completed` while the idempotency
  record lives.
- Unknown, expired, or other-device ids → `not_found`.
- Errors: `invalid_request`, `not_found`, `rate_limited`, `internal`. Idempotent.

#### 8.13.3 `PATCH /v1/uploads/{id}`

Headers: `Upload-Offset` (required), `Content-Type: application/offset+octet-stream`.

- Body length MUST be 1..`chunk_size` bytes. The body is raw bytes, not JSON.
- `Upload-Offset` MUST equal the session's current offset; otherwise `409
  offset_mismatch` with the real offset in `Upload-Offset`, and the client MUST NOT
  resend bytes already acknowledged.
- Appends at the offset, writes the data, `fdatasync`s it, atomically updates the
  persisted offset, then returns `204` with the new `Upload-Offset`.
- If the append would exceed the declared size → `invalid_request`; the session is
  unchanged.
- A `PATCH` to a completed session → `conflict`.
- Errors: `invalid_request`, `not_found`, `offset_mismatch`, `conflict`, `no_space`,
  `rate_limited`, `internal`. Not idempotent; a retry with the old offset after a
  successful append gets `offset_mismatch`.

#### 8.13.4 `POST /v1/uploads/{id}/finish`

Body: `{"sha256":"<64 hex>"}`.

- Requires `offset == size`; otherwise `conflict` (incomplete).
- Streams the temp file through SHA-256 and compares to the body value. Mismatch →
  `422 checksum_mismatch` and the session is aborted (temp and state removed).
- Applies the conflict policy at commit time:
  - `reject`: target exists → `exists`; the session remains until `DELETE`, and the
    client must create a new session to choose a different name.
  - `rename`: choose a free name and commit there; the response `Entry` reports it.
  - `overwrite`: replace a non-directory target; directory target → `conflict`.
- Applies `mtime_ms` when supplied (`futimens` before commit), fsyncs the temp file,
  atomically publishes it into `dir` (no-replace for `reject`, replace for
  `overwrite`), then fsyncs the destination directory.
- New files are mode `0600` before umask; an overwritten file keeps its existing mode.
- Returns `201` with the `Entry`.
- Idempotency: after success the server keeps a tombstone for 24 h mapping
  `(device_id, upload_id)` to `(sha256, Entry)`. Repeating `finish` with the same
  `sha256` returns `200` with the same `Entry`; a different `sha256` → `conflict`.
  A tombstone never allows writing bytes; `PATCH` on a completed session → `conflict`.
- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `conflict`, `checksum_mismatch`, `no_space`, `rate_limited`, `internal`.

#### 8.13.5 `DELETE /v1/uploads/{id}`

- Aborts an active session: closes and removes the temp file and state. Forgets a
  completed session's tombstone. Always `204` for a syntactically valid id, including
  already aborted, already forgotten, or unknown ids.
- Errors: `invalid_request`, `rate_limited`, `internal`. Idempotent.

#### 8.13.6 Resume and restart

- After a dropped connection, the client sends `HEAD` and resumes at `Upload-Offset`.
  It MUST NOT resend bytes at or below that offset.
- On startup the agent loads each session state. If the temp file is shorter than the
  persisted offset, the session is unrecoverable and is removed (the client will get
  `not_found` and restart). If the temp file is longer, the agent truncates it to the
  persisted offset, discarding bytes that were never acknowledged.
- An offset is acknowledged only after its data is durable, so a crash can lose at
  most the in-flight unacknowledged chunk.

### 8.14 Background jobs

A job performs `copy`, `move` or `delete` over 1..1000 items. Jobs are created by one
device and visible only to it. Job state is in memory; a restart loses all jobs and
their progress. The job never blocks the HTTP request that created it.

#### 8.14.1 `POST /v1/jobs`

Body:

```json
{"op":"copy","root":"home","items":[{"path":"a.txt","expect":{"size":10,"mtime_ms":1760000000000}}],"dest_root":"backup","dest_dir":"2026","conflict":"rename"}
```

- `op`, `root` and `items` are required. `items` is 1..1000 unique source paths.
- `copy`/`move` require `dest_dir` (may be `""`); `dest_root` defaults to `root`.
  The destination path for each item is `basename(source)` when `dest_dir` is empty,
  otherwise `dest_dir + "/" + basename(source)`.
- `delete` MUST NOT include `dest_root` or `dest_dir`; `permanent` (default false)
  selects permanent deletion instead of trash.
- `expect` is optional per item; if present, the source's `lstat` size and `mtime_ms`
  MUST match exactly or that item fails with `conflict`.
- The server validates each top-level source and the destination (syntax, deny-list,
  writable destination, source existence) before returning `202`. A request-level
  error returns 4xx and no job is created.
- Response `202`:

```json
{"job_id":"...","state":"queued"}
```

- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `conflict`, `no_space`, `rate_limited`, `internal`. Not idempotent.

#### 8.14.2 `GET /v1/jobs/{id}`

Returns the `Job`:

```json
{"job_id":"...","op":"copy","state":"running","created_ms":1760000000000,"started_ms":1760000000100,"finished_ms":null,"progress":{"files_total":2,"files_done":1,"bytes_total":1000,"bytes_done":400},"items":[{"path":"a.txt","state":"done"},{"path":"b.txt","state":"running"}]}
```

- `state` is `queued`, `running`, `done`, `failed` or `cancelled`.
- Per-item `state` is `pending`, `running`, `done`, `failed` or `skipped`; `error`
  is present only for `failed` and contains a §9 code and a safe message.
- `files_total` is the number of top-level items; `files_done` counts items in a
  terminal state. `bytes_total` is the sum of known regular-file sizes (0 while a
  directory is still being scanned); `bytes_done` counts bytes copied, verified or
  deleted. Progress is best-effort and monotonic.
- Unknown, other-device or evicted jobs → `not_found`.
- Errors: `invalid_request`, `not_found`, `rate_limited`, `internal`. Idempotent.

#### 8.14.3 `DELETE /v1/jobs/{id}`

- Requests cooperative cancellation and returns `202` with `{job_id,state}`. The
  current item may complete; remaining items become `skipped`. Cancelling a terminal
  job returns its terminal state.
- Unknown/other-device/evicted → `not_found`. Idempotent for the same device.
- Errors: `invalid_request`, `not_found`, `rate_limited`, `internal`.

#### 8.14.4 Semantics

- `copy` leaves the source. It copies a directory recursively, preserving relative
  structure, file modes where possible, and `mtime`; symlinks are copied as symlinks,
  never followed. If a top-level source is deny-listed the item fails with
  `forbidden_path`. Deny-listed descendants are not copied; the item still completes
  `done` and the skip is recorded in the log.
- `move` is copy → per-file SHA-256 verification → delete the source. If copy or
  verification fails, the source is kept and the item is `failed`. If the delete
  fails after a verified copy, the item is `failed` and both copies may exist.
- `delete` moves each item to the root's trash unless `permanent` is true. Permanent
  deletion of a directory is recursive.
- Conflict policy applies per item at the destination (§7.4). `overwrite` replaces
  non-directories and is rejected for directories.
- A failure in one item does not stop the job. If cancellation was requested the
  final state is `cancelled`; otherwise it is `done` when no item failed and `failed`
  when any item failed.
- Jobs run with at most 2 concurrent filesystem operations. A job's items are
  processed in request order.
- Logs: job_id, op, item count, per-item status, bytes, error codes (never absolute
  paths).

### 8.15 Trash

Each root has a trash under `<root>/.palmpc/trash/`. Deleting via a job stores the
entry at `<root>/.palmpc/trash/<trash_id>` and metadata at
`<root>/.palmpc/trash/<trash_id>.json` (mode 0600). Metadata contains `trash_id`,
`root`, `original_path`, `name`, `kind`, `size`, `mtime_ms`, `deleted_ms` and
`deleted_by` (the device_id). Trash is per root and visible to every trusted device
that can access the root. The trash directory is deny-listed and cannot be addressed
as a normal path.

#### 8.15.1 `GET /v1/trash`

Query: `root` (required), `cursor` (optional), `limit` (default 100, max 1000).

Response:

```json
{"items":[{"trash_id":"...","root":"home","original_path":"a/b.txt","name":"b.txt","kind":"file","size":10,"mtime_ms":1760000000000,"deleted_ms":1760000001000,"deleted_by":"0c5f0f252720b93e"}],"next_cursor":null}
```

- Order: `deleted_ms` descending, then `trash_id` ascending. Cursor is opaque and
  bound to the root; a cursor from another root/query → `invalid_request`.
- Records whose payload is missing are omitted from the listing.
- Errors: `invalid_request`, `not_found`, `rate_limited`, `internal`. Idempotent.

#### 8.15.2 `POST /v1/trash/restore`

Body: `{"root":"home","trash_id":"...","conflict":"reject"}`.

- Restores the item to `original_path` under `root`, creating missing parent
  directories with mode `0700` before umask. The `conflict` policy applies.
- Restoring never overwrites a directory. On success the payload and metadata are
  removed and the restored `Entry` is returned with `200`.
- Unknown `trash_id` for that root → `not_found`. If the original path is now
  deny-listed or invalid (for example after a config change), return `forbidden_path`
  or `invalid_request` and leave the trash item intact.
- Errors: `invalid_request`, `forbidden_path`, `readonly_root`, `not_found`, `exists`,
  `conflict`, `no_space`, `rate_limited`, `internal`. Not idempotent: repeating
  returns `not_found`.

#### 8.15.3 `DELETE /v1/trash`

Query: `root` (required).

- Permanently deletes every payload and metadata record in the root's trash. This is
  irreversible and does not touch normal entries. Returns `204` even if already empty.
- Errors: `invalid_request`, `not_found`, `readonly_root`, `rate_limited`, `internal`.
  Idempotent.

### 8.16 Trusted devices

The registry is the set of client SPKIs trusted for mTLS. It is stored in
`~/.local/share/palmpc/` (exact format is an implementation detail). Listing never
returns secrets, certificates, or public keys.

#### 8.16.1 `GET /v1/devices`

Response:

```json
{"devices":[{"device_id":"0c5f0f252720b93e","name":"Pixel","paired_ms":1760000000000,"last_seen_ms":1760000001000,"current":true}]}
```

- Order: `paired_ms` ascending, then `device_id` ascending. `name` is UTF-8 ≤ 64
  bytes. `last_seen_ms` is null if the device has not connected since pairing.
- `current` is true for the calling device and false for all others.
- Errors: `rate_limited`, `internal`. Idempotent.

#### 8.16.2 `DELETE /v1/devices/self`

- Removes the calling device's SPKI from the trusted registry, writes an audit entry,
  and closes the connection after the `204` response. All other devices are
  unaffected. The device must pair again to reconnect.
- Errors: `invalid_request`, `rate_limited`, `internal`. Idempotent from the caller's
  perspective; a revoked device cannot authenticate again, so a repeat request fails
  at the TLS handshake.

---

## 9. Errors

Body (all errors):

```json
{"error":{"code":"not_found","message":"no such file","request_id":"req_..."}}
```

`request_id` also appears in `X-Request-Id`. `message` is human-readable, MUST NOT
contain an absolute server path, a secret, a nonce, a proof, or a certificate dump.

| `code` | HTTP | Meaning |
|---|---|---|
| `invalid_request` | 400 | malformed path/query/body/cursor |
| `forbidden_path` | 403 | deny-listed / hidden-by-policy path |
| `readonly_root` | 403 | write attempted on a read-only root |
| `not_found` | 404 | missing root/path/resource |
| `exists` | 409 | target already exists and conflict policy is `reject` |
| `offset_mismatch` | 409 | upload offset differs; include the real `Upload-Offset` |
| `conflict` | 409 | metadata mismatch, incomplete upload, or incompatible target |
| `bad_range` | 416 | invalid/unsatisfiable Range |
| `checksum_mismatch` | 422 | SHA-256 mismatch; the upload session is aborted |
| `rate_limited` | 429 | rate/concurrency limit; include `Retry-After` seconds |
| `not_implemented` | 501 | optional endpoint (thumbnails) not implemented |
| `no_space` | 507 | insufficient space |
| `internal` | 500 | unexpected server error |

`416` also carries `Content-Range: bytes */<size>`. `409 offset_mismatch` carries
`Upload-Offset`. `429` carries `Retry-After`. Pairing-scope codes are listed in §5.5.

---

## 10. Limits and rates (defaults, configurable on the agent)

| Limit | Default |
|---|---|
| List `limit` | 500 (max 1000) |
| Search `limit` | 100 (max 500); walk stops at 50,000 entries or 5 s |
| Trash `limit` | 100 (max 1000) |
| Upload chunk size | 8 MiB default (4–32 MiB allowed) |
| Concurrent upload sessions per device | 4 |
| Upload session idle expiry | 24 h |
| Upload finish idempotency tombstone | 24 h |
| Job items per job | 1000 |
| Concurrent filesystem operations per job | 2 |
| Retained job records per device | 100; oldest terminal jobs evicted first |
| Per-device request rate | 100 req/s sustained, burst 200 |
| Failed TLS handshakes per source IP | 20/min → 5-minute block (47820 and 47822) |
| Pairing window | 120 s; max 3 failed proofs |
| Pairing request body | 16 KiB; cert DER ≤ 4096 bytes |
| Beacon payload | 256 bytes |
| Request/response body (JSON) | 1 MiB |
| Job create body | 4 MiB |
| Upload PATCH body | `chunk_size` bytes (max 32 MiB) |
| Thumbnail input | 50 MiB |
| Path total / component | 4096 / 255 bytes |

Exceeding a rate/concurrency limit → `rate_limited` 429. Exceeding a body size →
`invalid_request` 400 (this revision has no `413` code). Exceeding a search/trash
page limit → `invalid_request`.

---

## 11. Logging and audit

- Every request logs: timestamp, `request_id`, `device_id`, `agent_id` (server),
  method, route template, `root_id`, relative path where applicable, status,
  bytes transferred, duration, and error code.
- Uploads additionally log `upload_id`, committed offset and chunk size. Jobs log
  `job_id`, op, item count, per-item status and error code. Trash and device
  operations log `trash_id`/target `device_id`, root and status.
- MUST NOT log: private keys, `sec`, nonces, proofs, certificate bodies, file
  contents, uploaded bytes, thumbnails, or absolute server paths.
- Audit log is JSONL, rotated (10 MB × 5). Revocation and pairing events are audited
  with `device_id` and outcome (never `sec`/proof).
- Pairing failures are logged with the reason code and source IP only.

---

## 12. Conformance

- `vectors/verify.py` MUST pass.
- Every main-API endpoint in §8 MUST match `openapi.yaml` v0.8.
- `GET /v1/fs/{root}/thumb` is optional and marked `x-palmpc-optional: true` in
  `openapi.yaml`; a conforming server MUST return `not_implemented` (501) if it does
  not implement thumbnails. All other endpoints are required.
- The conformance suite is generated from `openapi.yaml`; pairing/SAS/beacon
  are checked against `vectors/`.
- Freeze v1.0 at M5. Any breaking change is a minor bump while < 1.0 and is
  announced to the agent, app and ops teams.
