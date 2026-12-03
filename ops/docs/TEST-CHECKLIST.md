# palmPC manual test checklist (real Galaxy A26 + Fedora laptop)

Run these on the real phone/hotspot before a milestone gate. The
automated suites (`run_real_agent_conformance.py`, `run_real_agent_security.py`,
`run_real_agent_resilience.py`, `run_real_agent_inhibitor.py`) cover the laptop
side; the items below need a second device, a suspend, or the app UI.

Record for each run: date, laptop kernel, `palmpcd --version`, app build, hotspot
band/channel, signal, distance, battery-saver state, and the result.

## Discovery and pairing
- [ ] Laptop `palmpcd` is active and advertising on the hotspot (`_palmpc._tcp` + UDP 47821 beacon).
- [ ] Phone discovers the laptop without typing an IP; manual host:port fallback works.
- [ ] `palmpcctl pair` shows a QR; the phone shows the same 6-digit SAS; typing `y` pairs.
- [ ] Typing `n` (or a wrong SAS) rejects and burns `sec`; the window cannot be reused.
- [ ] With the pairing window closed, `ss -ltn` shows no listener on 47822.

## Firewall / exposure
- [ ] From a second hotspot client, `nmap -p- <laptop>` shows only 47820 (and no 47822 outside pairing).
- [ ] `openssl s_client -connect <laptop>:47820` without a client cert fails the handshake.
- [ ] A revoked device cannot reconnect (fresh and, if possible, resumed TLS session).

## Transfers (real hotspot, 5 GHz)
- [ ] Upload 1 GB, 5 GB, 10 GB; SHA-256 matches on the laptop; UI progress is accurate.
- [ ] Download 1 GB, 5 GB, 10 GB; SHA-256 matches on the phone.
- [ ] Kill the hotspot mid-transfer; restore it; the transfer resumes and the SHA still matches.
- [ ] Kill/restart `palmpcd` mid-transfer; the app reconnects and resumes.
- [ ] Suspend/resume the laptop mid-transfer; the transfer resumes.
- [ ] Laptop IP changes (leave/rejoin hotspot); manual reconnect works without a stale pin.
- [ ] Battery-saver on the phone does not kill the foreground transfer service.

## File operations
- [ ] Browse, open/download, upload, copy, move, rename, delete (to trash), new folder, search.
- [ ] Delete-to-trash then restore; permanent delete needs the explicit flag + hold-to-confirm.
- [ ] Move never deletes a source on failure; a changed source is skipped (`expect`).
- [ ] Drag a file from another Android app (split-screen) onto a laptop folder.
- [ ] Deny-list paths (`.ssh`, keyrings) are invisible and rejected at any depth.

## Benchmarks (O-6)
- [ ] `iperf3` laptop↔phone 5 GHz, 60 s, 1 and 4 streams (baseline).
- [ ] SFTP baseline vs palmPC for 1/5/10 GB, upload and download, 3 runs each.
- [ ] Vary chunk 4/8/16/32 MiB and parallel files 1/2/4; record MB/s, CPU, RSS, resume time.
- [ ] Write results to `ops/bench/results/*.csv` and update `ops/bench/REPORT.md`.
