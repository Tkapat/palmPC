#!/usr/bin/env python3
"""Real-agent logind sleep-inhibitor lifecycle check, without sudo.

Drives the real `palmpcd` with the reference client:

  * open an active upload session so `has_active()` is true;
  * wait for the daemon to take a logind `sleep:block` inhibitor (held as an fd);
  * SIGKILL the daemon and confirm logind releases the lock (no orphan), i.e.
    `systemd-inhibit --list` no longer shows the daemon's PID and no
    `systemd-inhibit` child process is left behind.

Usage:
    python3 ops/tools/run_real_agent_inhibitor.py
    python3 ops/tools/run_real_agent_inhibitor.py --binary agent/target/release/palmpcd
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
import time
from pathlib import Path

OPS = Path(__file__).resolve().parents[1]
PROJECT = OPS.parent
sys.path.insert(0, str(OPS / "refclient"))
sys.path.insert(0, str(OPS / "tests" / "conformance"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from run_real_agent_security import client_for, daemon_env


def inhibitors() -> list[tuple[str, str, str, str]]:
    result = subprocess.run(
        ["systemd-inhibit", "--list", "--no-pager"],
        capture_output=True,
        text=True,
        check=True,
    )
    rows = []
    for line in result.stdout.splitlines()[1:]:
        parts = line.split()
        if len(parts) < 8 or not parts[3].isdigit():
            continue
        rows.append((parts[3], parts[4], parts[5], " ".join(parts[6:-1])))
    return rows


def inhibitor_for(pid: int) -> tuple[str, str, str, str] | None:
    for row in inhibitors():
        if row[0] == str(pid):
            return row
    return None


def systemd_inhibit_children() -> str:
    result = subprocess.run(
        ["pgrep", "-a", "-x", "systemd-inhibit"],
        capture_output=True,
        text=True,
        check=False,
    )
    return result.stdout.strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--binary",
        default=str(PROJECT / "agent" / "target" / "release" / "palmpcd"),
    )
    parser.add_argument("--timeout", type=float, default=25.0)
    args = parser.parse_args()

    if systemd_inhibit_children():
        print(f"pre-existing systemd-inhibit children:\n{systemd_inhibit_children()}")

    with tempfile.TemporaryDirectory(prefix="palmpc-inhibitor-") as tmp_name:
        tmp = Path(tmp_name)
        with daemon_env(tmp, args.binary) as (daemon, _shared, _state, identity):
            client = client_for(daemon, identity, tmp)
            created = client.upload_create("home", "sub", "inhibit.bin", 4096)
            assert "upload_id" in created, created
            pid = daemon.proc.pid
            print(f"daemon pid {pid}, upload session {created['upload_id']} active")

            deadline = time.time() + args.timeout
            row = None
            while time.time() < deadline:
                row = inhibitor_for(pid)
                if row is not None:
                    break
                time.sleep(0.5)
            assert row is not None, "daemon never took a logind sleep inhibitor"
            print(f"inhibitor held: pid={row[0]} comm={row[1]} what={row[2]} why={row[3]}")

            daemon.proc.kill()
            daemon.proc.wait(timeout=10)

            deadline = time.time() + 10.0
            while time.time() < deadline and inhibitor_for(pid) is not None:
                time.sleep(0.2)
            assert inhibitor_for(pid) is None, "inhibitor survived SIGKILL (orphaned lock)"

            children = systemd_inhibit_children()
            assert not children, f"orphaned systemd-inhibit child: {children}"
            print("inhibitor released on SIGKILL; no systemd-inhibit child left behind")

    print("PASS: logind inhibitor lifecycle (acquire on activity, release on death)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
