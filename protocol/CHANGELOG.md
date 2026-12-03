# palmPC protocol changelog

All changes to the phone↔laptop contract. Breaking changes are a minor bump while
the spec is < 1.0 and are announced to the agent, app and ops teams.
`openapi.yaml` and `SPEC.md` are versioned together.

## v0.8 — 2026-12-01

Expose the write/transfer surface. No design decision was changed. Test-vector values are unchanged; only the version marker moved to 0.8.

### Added
- SPEC §7.4: single-component new names, destination-directory rules, and the
  `reject`/`rename`/`overwrite` conflict policies.
- SPEC §8.8 `POST /v1/fs/{root}/mkdir` (idempotent for an existing directory).
- SPEC §8.9 `POST /v1/fs/{root}/rename` (same directory; no move).
- SPEC §8.10 `GET /v1/fs/{root}/hash` (streaming SHA-256; `conflict` if the file
  changes while hashing).
- SPEC §8.11 `GET /v1/fs/{root}/search` (bounded, case-insensitive substring;
  `truncated`).
- SPEC §8.12 optional `GET /v1/fs/{root}/thumb`; `not_implemented` (501) when absent.
- SPEC §8.13 resumable uploads: create, HEAD/GET, PATCH with `Upload-Offset`, finish
  with SHA-256 verification, DELETE, 24 h tombstones, crash/restart reconciliation.
- SPEC §8.14 background copy/move/delete jobs: `expect`, per-item states/errors,
  cooperative cancel, trash by default, in-memory state.
- SPEC §8.15 per-root trash: list, restore, empty; metadata and `deleted_by`.
- SPEC §8.16 trusted devices: list and self-revoke.
- §9: `not_implemented` 501; `offset_mismatch` carries the real `Upload-Offset`.
- §10: search/trash limits, upload tombstone, job limits, PATCH/thumbnail body sizes.
- §11: upload/job/trash/device audit fields; never log uploaded bytes or thumbnails.
- §12: `thumb` is optional (`x-palmpc-optional`); all other endpoints are required.
- `openapi.yaml` 0.8.0 with 20 paths, new schemas/parameters/headers/responses.
- Vectors version marker 0.8; values unchanged.

### Affected
- **Agent:** implement §8.8–§8.16, durable offset ordering, finish atomicity, job
  semantics, trash metadata, device self-revoke, and optional thumb/501. Keep the
  §7.4 conflict rules and 24 h tombstones.
- **App:** wire uploads with resume via HEAD, handle `offset_mismatch` by
  re-reading, use jobs for move/copy, add trash/device screens, and treat 501 on
  `thumb` as "not supported" (fall back to file download).
- **Ops:** regenerate conformance from `openapi.yaml` 0.8.0; add upload resume,
  checksum, job, trash and device cases; keep vectors passing.

## v0.7 — 2026-12-01

New Android platform requirement from the O-1 result. No wire-protocol change;
no design decision was changed. Test-vector values are unchanged.

### Added
- SPEC §6.4: on Android versions that gate local-network access (Android 17+ in
  testing), the app MUST declare and request
  `android.permission.ACCESS_LOCAL_NETWORK` at runtime before discovery/connecting.
  Without it, local UDP `sendto` fails with `EPERM` and mDNS fails; denial must be a
  distinct UI state, never a fallback that skips the pin.
- `openapi.yaml` 0.7.0 (no API shape change; version kept in lockstep with SPEC).

### Affected
- **App:** add the manifest permission, runtime request and denial UX before
  discovery; this is required on Android 17 devices.
- **Ops:** keep the O-1 evidence; O-1(e) throughput remains pending.
- **Maintainer:** mirror this in the Android requirements if desired.

## v0.6 — 2026-12-01

Clarifications from the agent's review. No design decision was changed.
Test-vector values are unchanged.

### Changed
- §7.3 deny-list: expanded built-in defaults with `.pki` and browser profile dirs
  (`.mozilla`, `.config/google-chrome`, `.config/chromium`,
  `.config/BraveSoftware`, `.config/microsoft-edge`, `.config/vivaldi`,
  `.config/opera`). Built-in entries are not removable; config may add more.
- §7.3 matching is explicit: exact component sequence at any depth; `.sshfoo` is
  not denied. A root whose canonical path is itself inside a deny-listed dir is
  refused (prevents choosing `~/.ssh` as a root to bypass the list).
- §8.5 cursor: offset-based base64url cursors are explicitly allowed; still opaque.
- §8.7 ETag: `u64be` fields unsigned, `i64be` fields two's-complement signed
  (pre-1970 well-defined), ctime taken from the opened fd's `fstat`.
- §8.7 Content-Disposition: `filename*` only, no ASCII `filename` fallback.
- §1: "reserved for v0.8" means no wire route/field; internal core code may exist
  but MUST NOT be exposed.
- `openapi.yaml` 0.6.0 with the corresponding description updates.

### Affected
- **Agent:** apply §7.3 defaults/any-depth/root check, signed ETag encoding, and
  keep trash/jobs/uploads internal-only until v0.8.
- **App:** cursor stays opaque; If-Range uses the strong ETag; parse `filename*`.
- **Ops:** bump the pinned spec version; vectors unchanged and still pass; add
  deny-list/root cases to conformance if useful.

## v0.5 — 2026-11-30

First published revision. No design decision was changed;
this revision pins implementation detail that was previously implicit.

### Added
- `SPEC.md`: constants, identity/crypto, pairing, discovery, paths/names, HTTP
  conventions, the six v0.5 endpoints, errors, limits, logging, non-protections.
- `openapi.yaml`: `/v1/info`, `/v1/health`, `/v1/roots`, `/v1/fs/{root}/list`,
  `/v1/fs/{root}/stat`, `/v1/fs/{root}/file` (Range/If-Range/ETag), error envelope,
  mTLS security scheme. Lints clean with `@redocly/cli` recommended rules.
- `vectors/fingerprint.json` (4 cases): `fp` and `agent_id` from SPKI DER.
- `vectors/pairing_hmac.json` (3 cases): full HMAC message + proof.
- `vectors/sas.json` (3 cases): SAS message, digest and 6-digit code.
- `vectors/beacon.json` (3 cases): exact beacon bytes.
- `vectors/paths.json` (15 cases): path accept/reject corpus.
- `vectors/verify.py`: stdlib-only recomputation of every vector.

### Clarified / pinned (previously implicit)
- `decimal6` is the full 32-byte SHA-256 digest as a big-endian integer mod
  1,000,000, zero-padded to 6 digits; displayed `NNN NNN`.
- JSON binary fields named `*_b64` use standard base64 **with** padding; `fp`, QR
  `sec`, ETags and cursors use base64url **without** padding.
- `ETag` formula: strong, quoted, SHA-256 over a version tag plus device, inode,
  size, mtime and ctime.
- `If-Range` is ETag-only; HTTP-date is treated as a mismatch (full 200).
- Beacon canonical JSON: fixed key order, no whitespace, no trailing newline.
- List ordering tie-breaks, cursor opacity, `dirs_first` interaction with `order`,
  and `skipped_count` scope.
- Pairing-scope error codes: `pairing_bad_cert`, `pairing_bad_proof`,
  `pairing_rejected`, `pairing_expired`, `pairing_locked`.

### Scope notes
- Pairing is normatively in `SPEC.md` §5; it is not yet in `openapi.yaml` (separate
  listener, no client cert). It will be machine-described in a later revision.
- Uploads, jobs, trash, devices, search and thumbnails remain reserved for v0.8.

### Affected
- **Agent:** implement identity/fingerprint, pairing HMAC+SAS, beacon bytes,
  path validation and the six endpoints; report any spec gap.
- **App:** implement SPKI pinning, pairing proof/SAS against vectors,
  beacon parsing and the six endpoint clients; report any spec gap.
- **Ops:** reference client + conformance for the six endpoints; vector
  checks; beacon sender must match `vectors/beacon.json` exactly.
