#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import re
import select
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path

OPS = Path(__file__).resolve().parents[1]
PROJECT = OPS.parent
sys.path.insert(0, str(OPS / "refclient"))
sys.path.insert(0, str(OPS / "tests" / "conformance"))

from palmpc_ref.client import PalmpcClient
from palmpc_ref.crypto import cert_agent_id, cert_fingerprint
from palmpc_ref.identity import Identity
from support import seed_root


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", default=str(PROJECT / "agent/target/release/palmpcd"))
    parser.add_argument("--pytest", default="tests/conformance")
    parser.add_argument("--self-revoke", action="store_true")
    parser.add_argument("pytest_args", nargs=argparse.REMAINDER)
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="palmpc-real-") as tmp:
        base = Path(tmp)
        shared = base / "shared"
        seed_root(shared)
        state = base / "state"
        state.mkdir(mode=0o700)
        client_state = base / "client"
        identity = Identity.load_or_create(client_state, "real-conformance")
        fp = cert_fingerprint(identity.cert_der)
        device_id = cert_agent_id(identity.cert_der)
        devices = state / "devices.json"
        devices.write_text(
            json.dumps(
                [
                    {
                        "device_id": device_id,
                        "name": "real-conformance",
                        "fp": fp,
                        "paired_ms": int(time.time() * 1000),
                        "last_seen_ms": None,
                    }
                ]
            )
        )
        devices.chmod(0o600)
        config = base / "config.toml"
        config.write_text(
            f"""[network]
listen = "127.0.0.1:0"
networks = ["127.0.0.1/32"]

[[roots]]
id = "home"
name = "Home"
path = "{shared}"
writable = true
"""
        )
        env = os.environ.copy()
        env["PALMPC_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [args.binary, "--config", str(config)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        assert proc.stdout is not None
        ready, _, _ = select.select([proc.stdout], [], [], 10)
        line = proc.stdout.readline().strip() if ready else ""
        match = re.search(r"https://([^ ]+) fp=([^ ]+)", line)
        if not match:
            proc.kill()
            print(f"agent did not start: {line}", file=sys.stderr)
            if proc.stderr is not None:
                print(proc.stderr.read(), file=sys.stderr)
            return 1
        print(line)
        env.update(
            {
                "PALMPC_BASE_URL": "https://" + match.group(1),
                "PALMPC_FP": match.group(2),
                "PALMPC_CERT": str(client_state / "device.crt"),
                "PALMPC_KEY": str(client_state / "device.key"),
                "PALMPC_ROOT_ID": "home",
                "PALMPC_ROOT_DIR": str(shared),
            }
        )
        pytest_args = args.pytest_args
        if pytest_args and pytest_args[0] == "--":
            pytest_args = pytest_args[1:]
        command = [sys.executable, "-m", "pytest", args.pytest, "-q"]
        command.extend(pytest_args)
        try:
            rc = subprocess.call(command, cwd=OPS, env=env)
            if args.self_revoke:
                client = PalmpcClient(
                    env["PALMPC_BASE_URL"].split("//", 1)[1].split(":")[0],
                    int(env["PALMPC_BASE_URL"].rsplit(":", 1)[1]),
                    env["PALMPC_FP"],
                    env["PALMPC_CERT"],
                    env["PALMPC_KEY"],
                )
                client.revoke_self()
                try:
                    PalmpcClient(
                        env["PALMPC_BASE_URL"].split("//", 1)[1].split(":")[0],
                        int(env["PALMPC_BASE_URL"].rsplit(":", 1)[1]),
                        env["PALMPC_FP"],
                        env["PALMPC_CERT"],
                        env["PALMPC_KEY"],
                    ).info()
                except (ssl.SSLError, OSError):
                    print("self-revoke: reconnect rejected")
                else:
                    print("self-revoke: reconnect unexpectedly succeeded", file=sys.stderr)
                    rc = 1
            return rc
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            if proc.stderr is not None:
                err = proc.stderr.read()
                if err.strip():
                    print(err, file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
