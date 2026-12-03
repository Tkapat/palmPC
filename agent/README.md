# palmPC laptop agent

Rust daemon (`palmpcd`) and pairing/CLI tool (`palmpcctl`) for palmPC protocol
v0.8. The agent owns the laptop side of the protocol: confined filesystem
access, resumable uploads, background jobs, trash, device trust, discovery,
and mTLS.

Normative contract: `../protocol/SPEC.md` and `../protocol/openapi.yaml` 0.8.0.

## Crates

- `crates/palmpc-core` — protocol-independent core:
  - `path.rs`, `confined.rs`, `roots.rs`: `SafeRel`/`SafeName`, `openat2`
    confinement, deny-list, root handles.
  - `fsops.rs`: list/stat/mkdir/rename/hash/search/trash, conflict policies.
  - `download.rs`: download planning, ranges, ETag/If-Range.
  - `upload.rs`: durable resumable upload sessions, tombstones, reconcile.
  - `jobs.rs`: copy/move/delete jobs, `expect`, cancellation, verified move.
- `crates/palmpc-api` — HTTP/TLS daemon layer:
  - `routes.rs`: all `/v1` routes, error envelope, request IDs, streaming.
  - `server.rs`, `tls.rs`: hyper over tokio-rustls, TLS 1.3 mTLS, SPKI pin,
    per-request registry recheck, handshake limiter.
  - `registry.rs`: persistent trusted-device registry (`devices.json` 0600).
  - `identity.rs`: persistent ECDSA P-256 agent certificate/key.
  - `pairing.rs`, `bin/palmpcctl.rs`: pairing proof, SAS, QR/URI, client.
  - `config.rs`: TOML config and root/open-root validation.
  - `discovery.rs`: UDP beacon and mDNS advertisement.
  - `audit.rs`, `inhibitor.rs`: JSONL audit rotation, logind sleep inhibitor.
  - `bin/palmpcd.rs`: daemon wiring and graceful shutdown.

## Build and test

```sh
cd agent
cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --release
```

Release binaries:

```text
agent/target/release/palmpcd
agent/target/release/palmpcctl
```

Current state (2026-12-03): T1–T13 implemented; 74 workspace tests green;
clippy clean; real-agent conformance `71 passed, 2 skipped`; the ops/security/
resilience/inhibitor validation green. Changes are uncommitted after `698bf0a`.

## Run the daemon

```sh
mkdir -p ~/.config/palmpc ~/.local/share/palmpc
$EDITOR ~/.config/palmpc/config.toml
agent/target/release/palmpcd --config ~/.config/palmpc/config.toml
```

Default config path is `~/.config/palmpc/config.toml`. State defaults to
`~/.local/share/palmpc`; override with `PALMPC_STATE_DIR`.

Example config:

```toml
[network]
listen = "0.0.0.0:47820"
networks = ["192.168.1.0/24"]

[[roots]]
id = "home"
name = "Home"
path = "/home/me"
writable = false

[[roots]]
id = "shared"
name = "Shared"
path = "/home/me/palmpc-shared"
writable = true
```

`networks` entries are CIDRs; discovery/beacon is limited to those networks.
The daemon does not reload on SIGHUP: restart it after config or root changes.
Main API listens on TCP 47820 with TLS 1.3 mTLS. Pairing listens on TCP 47822
only while `palmpcctl pair` is running. Beacon is UDP 47821 outbound; mDNS
service is `_palmpc._tcp.local.` with TXT `v=1,id=<agent_id>`.

State layout:

```text
~/.local/share/palmpc/
  agent.crt              # agent certificate (0644)
  agent.key              # private key (0600; wider permissions are refused)
  devices.json           # trusted devices (0600)
  uploads/               # resumable upload session state
  audit.jsonl            # JSONL audit log, rotated x5 at 10 MiB
```

Per-root internal data lives under `<root>/.palmpc/tmp` and
`<root>/.palmpc/trash`.

## Pair a phone

```sh
PALMPC_STATE_DIR=~/.local/share/palmpc \
  agent/target/release/palmpcctl pair --state-dir ~/.local/share/palmpc
```

The command prints the QR payload/URI and SAS, keeps the 47822 window open for
120 s, and exits after 3 failed proofs. The QR URI is:

```text
palmpc://pair?v=1&ip=<ip>&port=<port>&fp=<server-fp>&sec=<b64url>&name=<hostname>&exp=<unix>
```

The phone posts its cert/nonce/proof to `POST /v1/pair`; proof is
HMAC-SHA256(`sec`, `palmpc-pair-v1` || nonce || SHA256(cert_der)). On success
the phone's SPKI fingerprint is added to `devices.json`.

## Query the daemon

`palmpcctl info|health|roots` uses a paired client identity:

```sh
PALMPC_URL=https://127.0.0.1:47820 \
PALMPC_FP=<server-fp> \
PALMPC_CERT=/path/client.crt \
PALMPC_KEY=/path/client.key \
  agent/target/release/palmpcctl info
```

## Security invariants

- No unauthenticated endpoints on 47820; every request is mTLS + registry
  checked, and revocation is rechecked per request.
- All filesystem syscalls use `openat2` with
  `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_XDEV`.
  Absolute paths are never joined for syscalls.
- Deny-list components are matched at any depth; deny-listed roots are refused.
- Upload offsets are acknowledged only after durable writes; finish verifies
  SHA-256 and atomically publishes.
- Move is copy → per-file SHA-256 verify → delete. Delete defaults to trash.
- Paths, device names, and payloads are never logged in full; audit records
  root-relative paths and status.
- No debug bypasses, test endpoints, or string-built filesystem paths.

## Known operational notes

- The systemd unit must not set `RestrictSUIDSGID=yes` on this host
  (systemd 259 / kernel 7.3.4): it makes `openat2`/`statx` fail with ENOSYS.
- The unit needs `RuntimeDirectory=palmpc` (0700), `UMask=0077`, writable state
  and writable roots, `PrivateTmp=no` for `/tmp` roots, and D-Bus/AF_UNIX for
  the logind sleep inhibitor.
- JSON body limits: 1 MiB general, 4 MiB job create, 32 MiB upload PATCH;
  over-limit bodies return 400 `invalid_request`.
- `scripts/` and ops install files are owned by the ops team; this README describes
  only `agent/`.
