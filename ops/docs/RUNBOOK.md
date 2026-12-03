# palmPC ops runbook

## Install / update

```sh
ops/install/install.sh --apply
sudo ops/install/firewall.sh --connection <hotspot-connection> --activate --apply
ops/doctor.sh
```

`install.sh` copies `palmpcd`/`palmpcctl`, installs the user unit, adds writable
roots, and optionally enables linger. `firewall.sh` creates the `palmpc` zone with
target DROP and only 47820/tcp, 47822/tcp, DHCP/DHCPv6 and optional mDNS.

## Revoke a device

- Phone self-revoke: `DELETE /v1/devices/self` (the app should re-pair afterwards).
- Another device: use the local `palmpcctl` revoke command once it is available;
  there is no remote API for revoking a different device.
- After revocation, confirm the old cert fails the TLS handshake and restart the
  unit if the agent is still holding a live connection.

## Backup / restore

Stop the unit first, then copy the state and config with permissions preserved:

```sh
systemctl --user stop palmpcd
tar -C "$HOME" -cpf palmpc-backup.tar .local/share/palmpc .config/palmpc
systemctl --user start palmpcd
```

The state dir contains the 0600 identity key, device registry, upload state and
trash metadata. Keep backups at least as private as the originals.

## Logs and rotation

The user unit logs to the journal. Check with:

```sh
journalctl --user -u palmpcd -n 100 --no-pager
journalctl --user -u palmpcd --since today
```

journald handles rotation; there are no palmPC log files. Do not paste secrets,
`sec`, nonces, proofs or absolute paths into messages.

## Security / conformance checks

These scripts start their own temporary daemon, need no sudo, and leave the real
state untouched:

```sh
python3 ops/tools/run_real_agent_conformance.py            # API conformance, 71 passed, 2 skipped
python3 ops/tools/run_real_agent_conformance.py --self-revoke
python3 ops/tools/run_real_agent_security.py               # pairing, floods, crash/resume, 12 checks
python3 ops/tools/run_real_agent_resilience.py             # 5% loss / 50 ms + daemon freeze, 3 checks
python3 ops/tools/run_real_agent_inhibitor.py              # logind sleep inhibitor acquire/release
```

`run_real_agent_inhibitor.py` opens an active upload, waits for the daemon to
take a logind `sleep:block` inhibitor, then SIGKILLs it and checks that logind
releases the lock with no orphaned `systemd-inhibit` process.

`run_real_agent_resilience.py` re-execs under `unshare -rn`, attaches a `netem`
qdisc to loopback, and needs no sudo. Use `--loss`/`--delay` to vary the link and
`--no-netns` only for debugging. Hotspot drop, suspend/resume and real IP changes
stay in `ops/docs/TEST-CHECKLIST.md`.

`run_real_agent_security.py` drives the real pairing window with `palmpcctl pair`
(feeding `y`/`n` on stdin), SIGKILLs the daemon mid-upload to test resume, and
checks the request/handshake rate limits. A non-zero exit means a security case
regressed; report it to the owning AI, never weaken the check.

## Firewall / pairing checks

```sh
firewall-cmd --zone=palmpc --list-all
ss -ltnp '( sport = :47820 or sport = :47822 )'
ss -lunp '( sport = :47821 )'
```

47822 should only be listening during the 120 s pairing window. 47821 is outbound
beacon traffic, not an inbound service.
