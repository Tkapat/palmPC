# palmPC security matrix

Tests live in `ops/tests/conformance/` and run against the in-process
fake agent by default. Cases that need the real daemon, the pairing listener or a
crash run in `ops/tools/run_real_agent_security.py` (12 checks, no sudo):

```sh
python3 ops/tools/run_real_agent_conformance.py   # 71 passed, 2 skipped
python3 ops/tools/run_real_agent_security.py      # 12 passed
```

| Case | Test / status |
|---|---|
| Unpaired or unknown client cert | `test_security.py::test_unpaired_client_cert_fails_handshake`, `test_unknown_client_cert_fails_handshake` |
| Wrong server pin | `test_security.py::test_wrong_server_pin_aborts`; `ops/refclient/tests/test_pinning.py` |
| Replayed pairing proof | `run_real_agent_security.py` pairing success + replay: listener is gone after success |
| Three failed proofs / expired window | `run_real_agent_security.py`: 3 bad proofs close the port; expiry closes it; registry unchanged |
| Second pairing client races | Single accept loop processes one request at a time; success closes the listener (covered by replay case) |
| Spoofed beacon/mDNS | Beacon vectors + pin tests; a spoofed beacon is harmless because the pin is always checked |
| Absolute path, `..`, NUL, over-long path | `test_security.py::test_traversal_paths_rejected`, `test_encoded_traversal_rejected` |
| Symlink escape / magic link | `test_security.py::test_symlink_is_not_followed`; real agent returns 400 `invalid_request` (fixed in the agent) |
| `.ssh` at any depth / `.sshfoo` | `test_endpoints.py::test_file_denied_any_depth`, `test_sshfoo_is_not_denied` |
| Root inside `.ssh` | `test_denylist.py` unit cases; `run_real_agent_security.py` proves the real daemon refuses a deny-listed root directly and via a symlink |
| Write to read-only root | `test_security.py::test_readonly_root_rejects_writes` |
| Upload offset mismatch | `test_uploads.py::test_upload_offset_mismatch_keeps_offset`, `test_upload_resume_and_idempotent_finish` |
| Upload checksum mismatch | `test_uploads.py::test_upload_checksum_mismatch_aborts` |
| Upload interrupted/crash | `run_real_agent_security.py`: SIGKILL mid-PATCH, restart, HEAD resumes at the acknowledged offset, finish verifies SHA-256 |
| Move with changed source (`expect`) | `test_jobs_trash.py::test_job_expect_mismatch` |
| Self-revoke then reconnect | `run_real_agent_conformance.py --self-revoke`; real agent rejects the reconnect |
| TLS resumption after revoke | `run_real_agent_security.py` requests a ticket, revokes, then reconnects with the saved session: no 200 observed. rustls declined to reuse the ticket in testing, so a true resumed handshake is still unproven; the per-request registry check is the backstop |
| Thumbnail decompression bomb | `run_real_agent_security.py`: agent returns 501 `not_implemented`, so no decoder exists to bomb |
| Secret scan of logs/git | `test_security.py::test_no_private_keys_in_ops_or_inbox`; add `gitleaks` in CI |
| Rate/handshake flood | `run_real_agent_security.py`: request flood -> 429 `rate_limited` + `Retry-After`; 20+ failed handshakes block the IP |
| Oversized request body | `run_real_agent_security.py`: >1 MiB JSON body -> 400/413, daemon stays healthy |
| Android local-network denial | app-side; app tests |
| JS receives file bytes/keys/sockets | app-side; app tests |

## Still open (needs the agent or the real phone)

- Prove a *reused* TLS 1.3 session after revoke (the agent declined to resume in
  testing; need a config or client that forces ticket reuse).
- Hotspot/client-to-client runs of both real-agent suites (O-1 second client pending).
