# palmPC ops (`ops/`)

Mission: make palmPC **installable, observable, and provably secure/reliable**. This
folder owns the reference client, the conformance/security/resilience suites, the
benchmarks, and every install/firewall/systemd script. This file is the canonical,
detailed state of `ops/`.

Last updated: **2026-12-03**.

---

## 1. Current state at a glance

| Item | State |
|---|---|
| Release build | `palmpcd 0.1.0`, sha256 `e40debf2fa95455c61736fa46938fd7e6a93618b2b7a3a5b0687eb8eb0e57aa3` (built 2026-12-03 18:44) |
| Installed daemon | `~/.local/bin/palmpcd` (same sha), `palmpcd.service` active, pid 19757 |
| Listeners | `0.0.0.0:47820` only; `47822` appears only during a pairing window |
| Linger | `Linger=yes` — the user unit survives logout |
| Firewall | zone `palmpc` exists (target DROP; 47820/tcp, 47822/tcp; dhcp, dhcpv6-client, mdns) but is **not currently enforced** (see §5) |
| Roots | `home` = `/home/user` (`writable=true`), `shared` = `/home/user/palmpc-shared` (`writable=true`) |
| Ops tests | **95 passed** (`python3 -m pytest -q ops`) |
| Real-agent conformance | **71 passed, 2 skipped** |
| Real-agent security | **12 passed** |
| Real-agent resilience | **3 passed** (5 % loss / 50 ms + 1 s daemon freeze) |
| Logind inhibitor | **PASS** (acquire on active upload, release on SIGKILL, no orphan) |
| Benchmarks | iperf3 baseline done; 1/5/10 GB + chunk sweep **PENDING** (phone-side client) |

The live daemon, phone pairing and API were smoke-tested on a real device against this build
(`agent_id=52499594cf9fcf0d`, fp unchanged across restarts).

### Firewall action pending (root)

The active NetworkManager profile is **`infinityx`** (lowercase) and has no
`connection.zone`; the `palmpc` zone is attached to the inactive **`my-hotspot`**
(uppercase) profile. So `wlo1` is currently in `FedoraWorkstation`, not `palmpc`.
The exact fix (run as root; chosen by the human):

```sh
sudo sed -i 's/^CONNECTION=.*/CONNECTION=infinityx/' /var/lib/palmpc/firewall-state
sudo nmcli connection modify infinityx connection.zone palmpc
sudo nmcli connection up infinityx
```

`ops/doctor.sh` now prints
`WARN: wlo1 is in zone 'FedoraWorkstation', expected palmpc` until this is applied.

---

## 2. Layout

```
ops/
  README.md                 this file (canonical ops state)
  doctor.sh                 pasteable health report (binaries, unit, sandbox, ports,
                            files, NetworkManager + palmpc-zone check, firewalld, mDNS, logs)
  install/
    install.sh              install/update user unit + binaries + writable-root drop-in
    uninstall.sh            remove unit/binaries; optional firewall + linger + purge
    firewall.sh             palmpc zone + NM connection assignment; state for uninstall
    palmpcd.service         hardened systemd --user unit template
    nm-dispatcher/90-palmpc optional runtime gateway-only rule on hotspot up/down
  refclient/palmpc_ref/     Python reference client (pinned TLS 1.3 mTLS, pairing, API)
  tests/
    conformance/            fake-agent pytest suite (spec/OpenAPI, security, uploads, jobs)
    install/                install.sh/firewall.sh plan tests
  tools/
    run_real_agent_conformance.py
    run_real_agent_security.py
    run_real_agent_resilience.py
    run_real_agent_inhibitor.py
    beacon_probe.py udp_listen.py mdns_browse.py mdns_publish.py
  bench/
    run_iperf3.sh transfer_bench.py REPORT.md results/
  docs/
    RUNBOOK.md              install, backup, logs, revoke, checks
    SECURITY-MATRIX.md      threat case -> test mapping
    TEST-CHECKLIST.md       manual real-phone/hotspot checklist
    O1-BASELINE.md          O-1 hotspot/mDNS/UDP/SFTP baseline procedure
```

---

## 3. Install / update / uninstall

`install.sh` is **dry-run by default**. It needs no sudo unless `--linger` or
`--with-dispatcher` is passed.

```sh
ops/install/install.sh                       # print the plan
ops/install/install.sh --apply --yes         # install/update + daemon-reload + restart
ops/install/install.sh --apply --yes --linger # also: sudo loginctl enable-linger $USER
```

What it does:
- installs `palmpcd`/`palmpcctl` from `agent/target/release/` into `~/.local/bin`;
- installs `ops/install/palmpcd.service` to `~/.config/systemd/user/`;
- discovers every `[[roots]]` with `writable = true` from
  `~/.config/palmpc/config.toml` (and accepts repeatable `--writable-root PATH`);
- writes `~/.config/systemd/user/palmpcd.service.d/roots.conf` with one
  `ReadWritePaths=-"<root>"` per writable root; sets `PrivateTmp=no` only when a root
  is under `/tmp` or `/var/tmp`;
- `daemon-reload`, `enable`, `restart` the user unit.

Uninstall (dry-run by default, state/config kept unless `--purge`):

```sh
ops/install/uninstall.sh --apply --yes
ops/install/uninstall.sh --apply --yes --with-firewall --disable-linger
```

---

## 4. systemd unit and sandbox

Template: `ops/install/palmpcd.service`. Live: `~/.config/systemd/user/palmpcd.service`
plus the generated `roots.conf` drop-in.

Hardening kept: `NoNewPrivileges=yes`, empty `CapabilityBoundingSet=`, `PrivateTmp=yes`,
`ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths` limited to the state
dir and the configured writable roots, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`,
`SystemCallFilter=@system-service` plus explicit
`openat2 renameat2 statx fsync fallocate`, `LockPersonality=yes`,
`MemoryDenyWriteExecute=yes`, `ProtectKernelTunables/Modules/ControlGroups=yes`,
`RestrictRealtime=yes`, `UMask=0077`, `RuntimeDirectory=palmpc` (0700).

**`RestrictSUIDSGID=yes` is intentionally absent.** On systemd 259 / kernel 7.3.4 it
alone makes `openat2()` return `ENOSYS`; the agent's confined FS requires `openat2`, so
the directive was dropped (the agent confirmed no safe fallback). This is documented in the
unit and guarded by `test_unit_avoids_broken_restrict_suidsgid`. The remaining sandbox
still bounds the risk (unprivileged user, empty capability set, no new privileges,
read-only system/home with only explicit `ReadWritePaths`).

The agent holds a logind `sleep:block` inhibitor over the system D-Bus while an
upload/job is active, and releases it automatically on process death. `AF_UNIX` and the
D-Bus syscalls are required and kept.

---

## 5. Firewall (Fedora firewalld)

`firewall.sh` requires root for `--apply`; it prints every command first. It creates
zone `palmpc` with target `DROP`, ports `47820/tcp` and `47822/tcp`, services `dhcp`,
`dhcpv6-client` and (optionally) `mdns`, assigns it to the NetworkManager connection,
and saves `/var/lib/palmpc/firewall-state` (0600, root) for `--uninstall`.

```sh
sudo ops/install/firewall.sh --connection <hotspot-connection> --activate --apply --yes
sudo ops/install/firewall.sh --uninstall --apply --yes
```

Notes:
- Use the **active** connection name exactly (`nmcli -t -f NAME,DEVICE connection show --active`).
  A duplicate profile with a different case (e.g. `infinityx` vs `my-hotspot`) is the
  current failure mode: the zone is on the wrong profile and `wlo1` falls back to
  `FedoraWorkstation`.
- `--uninstall` restores the saved original zone; do not hand-edit the state file.
- `nm-dispatcher/90-palmpc` is an optional stretch item (runtime gateway-only rule).

Verification:

```sh
firewall-cmd --get-zone-of-interface=wlo1      # expect palmpc
firewall-cmd --get-active-zones                # expect palmpc: interfaces: wlo1
firewall-cmd --zone=palmpc --list-all
ss -ltn | grep -E ':47820|:47822'              # only 47820 outside pairing
```

---

## 6. Reference client

`ops/refclient/palmpc_ref/` is a Python client used by the harnesses and useful for
app-side smoke tests before the app can pair:
- TLS 1.3 mutual auth; the server SPKI pin is verified **before** any request;
- pairing (`pair`), `info`, `health`, `roots`, `ls`, `stat`, `file-etag`, `download`;
- `PalmpcClient` also exposes create/patch/finish resumable uploads, jobs, search,
  trash/devices and Range/second-request download helpers used by `bench/transfer_bench.py`.

```sh
PYTHONPATH=ops/refclient python3 -m palmpc_ref pair --qr 'palmpc://pair?...' --sec <sec> --device-name ops-ref
PYTHONPATH=ops/refclient python3 -m palmpc_ref ls home /sub
PYTHONPATH=ops/refclient python3 -m palmpc_ref download home /sub/file.bin ./file.bin --etag <etag>
```

Config state lives in `~/.config/palmpc-ref/` (or `--state-dir`). Dependencies:
`cryptography>=42`, `pytest>=8` (`ops/refclient/requirements.txt`).

---

## 7. Test suites

### Fake-agent pytest (no daemon)

```sh
python3 -m pytest -q ops        # 95 passed
```

Covers spec/OpenAPI conformance against the in-process fake agent, path traversal and
deny-list cases, uploads/jobs/trash, install/firewall plans, refclient crypto/pinning,
and a secret scan of `ops/`.

### Real-agent harnesses (no sudo; each starts its own temp daemon)

```sh
python3 ops/tools/run_real_agent_conformance.py   # 71 passed, 2 skipped
python3 ops/tools/run_real_agent_conformance.py --self-revoke
python3 ops/tools/run_real_agent_security.py      # 12 passed
python3 ops/tools/run_real_agent_resilience.py    # 3 passed (unshare -rn + netem on lo)
python3 ops/tools/run_real_agent_inhibitor.py     # PASS
```

Security (12): pairing wrong proof / 3 failures / expiry / reject / success+replay;
request flood -> 429 `rate_limited` + `Retry-After`; handshake flood -> IP block;
oversized JSON body; upload SIGKILL resume + SHA-256; thumb safe 501; deny-listed root
(direct and via symlink); revoke-vs-resumption.

Resilience (3): 1 MiB upload at 5 % loss / 50 ms; 1 MiB download interrupted + Range
resume; 2 MiB download survives a 1 s `SIGSTOP`/`SIGCONT`.

Inhibitor: active upload -> logind `sleep:block` held (`comm=palmpcd`,
`why=palmpc transfer in progress`); `SIGKILL` -> lock released, no orphaned
`systemd-inhibit`.

Never weaken a check to make it pass. Report a real failure to the owning team
with reproduction steps.

---

## 8. Benchmarks (O-6)

`bench/REPORT.md` is the source of truth; unrun rows say **PENDING** — no invented
numbers.

Measured iperf3 baseline (5 GHz ch149, -60 dBm, 10 s, 0 retries):

| Direction | Streams | Sender Mbit/s | Receiver Mbit/s |
|---|---|---|---|
| phone -> laptop | 1 | 340 | 334 |
| phone -> laptop | 4 | — | 329 |
| laptop -> phone | 1 | 253 | 251 |

Expected palmPC throughput is **not measured yet**; a rough ceiling is ~41 MB/s
phone→laptop and ~31 MB/s laptop→phone, so expect roughly 25–35 MB/s and 20–28 MB/s
after TLS/HTTP/disk overhead. Do not quote these as results.

Still pending: palmPC vs SFTP for 1/5/10 GB (3 runs each), chunk 4/8/16/32 MiB,
parallel 1/2/4 files, CPU/RSS, resume time, SHA-256 verify time. This needs a
phone-side client (app or refclient under Termux). `transfer_bench.py` already speaks
the resumable-upload + Range-download API and verifies SHA-256 per run:

```sh
python3 ops/bench/transfer_bench.py \
  --url https://<laptop-ip>:47820 --fp <fp> --cert device.crt --key device.key \
  --root home --dir bench --bytes 1073741824 --runs 3 --chunk 8388608 \
  --csv ops/bench/results/palmpc-1g.csv
```

---

## 9. Manual checklist (real phone / hotspot)

See `docs/TEST-CHECKLIST.md` for the full list and recording fields. Automated suites
cover the laptop side; these still need the real phone, a suspend, or a second device:
discovery/pairing UI, firewall exposure from a second client, 1/5/10 GB round trips,
hotspot-drop/suspend/IP-change resume, battery-saver behavior, and the O-6 benchmarks.

---

## 10. Known gaps / blocked

- **Firewall zone not enforced** right now: active `infinityx` profile is unzoned; run
  the three root commands in §1. `doctor.sh` warns until then.
- **O-6 1/5/10 GB + chunk sweep**: needs a phone-side palmPC client (app or Termux).
- **TLS resumption after revoke**: rustls declined to reuse a ticket in testing
  (`resumed=False`); the per-request registry check is the current backstop. Still
  unproven for a genuinely reused session.
- **Manual resilience**: hotspot drop, laptop suspend/resume, real IP change — only the
  checklist; the automated resilience run uses `unshare -rn` + `netem` on loopback.
- **SFTP baseline**: needs a throwaway account / second client; `nmap` is not installed
  on this host (the phone-side probe used `adb shell` + `nc`).
- **Android local-network permission**: app-side tests.

---

## 11. Rules and coordination

- Only the ops owner writes firewall/systemd/install scripts. Anything needing
  sudo prints exactly what it changes and asks the user first.
- Scripts are idempotent and have an uninstall; `firewall.sh` saves the original NM zone
  so `--uninstall` restores it.
- Never weaken a security or conformance test to make it pass.
- No secrets in the repo or logs (`test_no_private_keys_in_ops_or_inbox`).
- Record real facts (versions, band/channel, signal, distance, battery state) with every
  result; leave unrun rows as PENDING.
- This README is the detailed ops reference.

## 12. Canonical documents

- `ops/README.md` — this file (detailed ops state)
- `ops/docs/RUNBOOK.md` — install, backup, logs, revoke, checks
- `ops/docs/SECURITY-MATRIX.md` — threat case -> test
- `ops/docs/TEST-CHECKLIST.md` — manual real-device checklist
- `ops/bench/REPORT.md` — measured vs PENDING benchmarks
- `protocol/SPEC.md`, `protocol/openapi.yaml` — read-only contract
