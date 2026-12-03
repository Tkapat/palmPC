#!/usr/bin/env python3
"""Real-agent resilience checks over a lossy/latent link, without sudo.

Re-execs itself under `unshare -rn` (unprivileged user + network namespace),
brings loopback up and attaches a netem qdisc to `lo`, then drives the real
`palmpcd` with the reference client:

  * upload a 1 MiB file at 5% loss / 50 ms delay, verify SHA-256;
  * download a 1 MiB file with an interruption + Range resume over the same link;
  * SIGSTOP the daemon mid-download for 1 s, then SIGCONT and verify the transfer
    still completes.

Hotspot drop, laptop suspend and a real IP change stay manual (TEST-CHECKLIST).

Usage:
    python3 ops/tools/run_real_agent_resilience.py
    python3 ops/tools/run_real_agent_resilience.py --loss 10 --delay 100
    python3 ops/tools/run_real_agent_resilience.py --no-netns   # debug only
"""
from __future__ import annotations

import argparse
import hashlib
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path

OPS = Path(__file__).resolve().parents[1]
PROJECT = OPS.parent
sys.path.insert(0, str(OPS / "refclient"))
sys.path.insert(0, str(OPS / "tests" / "conformance"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from run_real_agent_security import client_for, daemon_env  # noqa: E402
from support import file_url  # noqa: E402


def setup_netem(loss: float, delay_ms: int) -> None:
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    subprocess.run(
        ["tc", "qdisc", "del", "dev", "lo", "root"],
        check=False,
        stderr=subprocess.DEVNULL,
    )
    command = ["tc", "qdisc", "add", "dev", "lo", "root", "netem"]
    if loss > 0:
        command += ["loss", f"{loss}%"]
    if delay_ms > 0:
        command += ["delay", f"{delay_ms}ms"]
    subprocess.run(command, check=True)
    shown = subprocess.run(
        ["tc", "qdisc", "show", "dev", "lo"], capture_output=True, text=True
    )
    print(f"      link: {shown.stdout.strip()}")


def upload_chunks(client, data: bytes, chunk: int = 64 * 1024) -> str:
    created = client.upload_create("home", "sub", "resilient.bin", len(data))
    upload_id = created["upload_id"]
    offset = 0
    while offset < len(data):
        response = client.upload_patch(upload_id, offset, data[offset : offset + chunk])
        assert response.status == 204, response.status
        offset = int(response.headers["upload-offset"])
    return client.upload_finish(upload_id, hashlib.sha256(data).hexdigest())["path"]


def check_upload_lossy(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        data = os.urandom(1024 * 1024)
        started = time.time()
        path = upload_chunks(client, data)
        elapsed = time.time() - started
        assert path == "sub/resilient.bin"
        assert (shared / "sub" / "resilient.bin").read_bytes() == data
        print(f"      1 MiB upload ok in {elapsed:.2f}s")


def check_download_resume_lossy(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        data = os.urandom(1024 * 1024)
        (shared / "sub" / "download.bin").write_bytes(data)
        half = len(data) // 2
        destination = tmp / "download.part"

        etag = client.file_etag("home", "sub/download.bin")
        partial = client.request_full(
            "GET",
            file_url("home", "sub/download.bin"),
            headers={"Range": f"bytes=0-{half - 1}"},
        )
        assert partial.status == 206, partial.status
        assert len(partial.body) == half
        destination.write_bytes(partial.body)

        started = time.time()
        digest = client.download(
            "home", "sub/download.bin", destination, resume=True, etag=etag
        )
        elapsed = time.time() - started
        assert digest == hashlib.sha256(data).hexdigest()
        assert destination.read_bytes() == data
        print(f"      1 MiB resume download ok in {elapsed:.2f}s")


def check_daemon_pause(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        data = os.urandom(2 * 1024 * 1024)
        (shared / "sub" / "pause.bin").write_bytes(data)
        destination = tmp / "pause.part"
        outcome: dict[str, object] = {}

        def worker() -> None:
            try:
                outcome["sha"] = client.download(
                    "home", "sub/pause.bin", destination, resume=True
                )
            except Exception as error:  # noqa: BLE001 - surfaced below
                outcome["error"] = error

        thread = threading.Thread(target=worker)
        thread.start()
        time.sleep(0.2)
        os.kill(daemon.proc.pid, signal.SIGSTOP)
        time.sleep(1.0)
        os.kill(daemon.proc.pid, signal.SIGCONT)
        thread.join(timeout=90)
        assert not thread.is_alive(), "download hung after the daemon pause"
        assert "error" not in outcome, outcome.get("error")
        assert outcome.get("sha") == hashlib.sha256(data).hexdigest()
        assert destination.read_bytes() == data
        print("      2 MiB download survived a 1 s daemon freeze")


CHECKS = [
    ("upload over 5% loss / 50 ms", check_upload_lossy),
    ("download resume over 5% loss / 50 ms", check_download_resume_lossy),
    ("daemon freeze mid-download", check_daemon_pause),
]


def run_checks(binary: str, keep: bool) -> int:
    passed = 0
    failed = 0
    root = Path(tempfile.mkdtemp(prefix="palmpc-res-"))
    try:
        for index, (name, check) in enumerate(CHECKS):
            tmp = root / f"{index:02d}"
            tmp.mkdir(parents=True)
            try:
                check(tmp, binary)
            except Exception:  # noqa: BLE001 - report and continue
                failed += 1
                print(f"FAIL  {name}")
                traceback.print_exc()
            else:
                passed += 1
                print(f"PASS  {name}")
    finally:
        if keep:
            print(f"temp dir kept: {root}")
        else:
            import shutil

            shutil.rmtree(root, ignore_errors=True)
    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--daemon", default=str(PROJECT / "agent/target/release/palmpcd"))
    parser.add_argument("--loss", type=float, default=5.0)
    parser.add_argument("--delay", type=int, default=50)
    parser.add_argument("--keep", action="store_true", help="keep temp dirs")
    parser.add_argument("--no-netns", action="store_true", help="run without netem")
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if not Path(args.daemon).exists():
        print(f"missing binary: {args.daemon}", file=sys.stderr)
        return 2

    if not args.no_netns and not args.inside:
        # Re-exec in a throwaway user+network namespace so netem needs no root.
        child_args = [arg for arg in sys.argv[1:] if arg != "--inside"]
        command = [
            "unshare",
            "-rn",
            "--",
            sys.executable,
            str(Path(__file__).resolve()),
            "--inside",
            *child_args,
        ]
        return subprocess.call(command)

    if args.inside:
        setup_netem(args.loss, args.delay)
    else:
        print("note: --no-netns, running without packet loss/delay")

    return run_checks(args.daemon, args.keep)


if __name__ == "__main__":
    raise SystemExit(main())
