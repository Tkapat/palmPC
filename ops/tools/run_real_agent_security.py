#!/usr/bin/env python3
"""Real-agent security checks that need the actual daemon / pairing listener.

The in-process fake agent cannot model TLS handshake floods, the pairing window,
or a daemon crash, so those security cases run here against the real
release binaries. Every check starts from a fresh temp state/root.

Usage:
    python3 ops/tools/run_real_agent_security.py
    python3 ops/tools/run_real_agent_security.py --keep   # keep temp dirs

Exit code is non-zero if any check fails. Nothing needs sudo.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import secrets
import select
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlparse

OPS = Path(__file__).resolve().parents[1]
PROJECT = OPS.parent
sys.path.insert(0, str(OPS / "refclient"))
sys.path.insert(0, str(OPS / "tests" / "conformance"))

from palmpc_ref.client import PinnedHTTPSConnection, PalmpcClient, make_context
from palmpc_ref.crypto import (
    b64_std,
    b64u_decode,
    cert_agent_id,
    cert_fingerprint,
    constant_time_eq,
    pair_proof_b64,
    sas_code,
)
from palmpc_ref.identity import Identity
from support import seed_root

JSON_BODY_LIMIT = 1024 * 1024
HANDSHAKE_FLOOD = 25
REQUEST_FLOOD = 500


# --------------------------------------------------------------------------- #
# process helpers
# --------------------------------------------------------------------------- #
def write_devices(state: Path, identity: Identity) -> None:
    fp = cert_fingerprint(identity.cert_der)
    device_id = cert_agent_id(identity.cert_der)
    devices = state / "devices.json"
    devices.write_text(
        json.dumps(
            [
                {
                    "device_id": device_id,
                    "name": "ops-security",
                    "fp": fp,
                    "paired_ms": int(time.time() * 1000),
                    "last_seen_ms": None,
                }
            ]
        )
    )
    devices.chmod(0o600)


def write_config(
    base: Path, shared: Path, *, writable: bool = True, name: str = "config.toml"
) -> Path:
    config = base / name
    config.write_text(
        f"""[network]
listen = "127.0.0.1:0"
networks = ["127.0.0.1/32"]

[[roots]]
id = "home"
name = "Home"
path = "{shared}"
writable = {"true" if writable else "false"}
"""
    )
    return config


class Daemon:
    def __init__(self, proc: subprocess.Popen, host: str, port: int, fp: str):
        self.proc = proc
        self.host = host
        self.port = port
        self.fp = fp

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        if self.proc.stdout is not None:
            self.proc.stdout.close()
        if self.proc.stderr is not None:
            self.proc.stderr.close()


def start_daemon(binary: str, config: Path, state: Path, timeout: float = 10.0) -> Daemon:
    env = os.environ.copy()
    env["PALMPC_STATE_DIR"] = str(state)
    proc = subprocess.Popen(
        [binary, "--config", str(config)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdout is not None
    ready, _, _ = select.select([proc.stdout], [], [], timeout)
    line = proc.stdout.readline().strip() if ready else ""
    match = re.search(r"https://([^:]+):(\d+) fp=([^ ]+)", line)
    if not match:
        proc.kill()
        stderr = proc.stderr.read() if proc.stderr is not None else ""
        raise RuntimeError(f"agent did not start: {line!r} {stderr!r}")
    return Daemon(proc, match.group(1), int(match.group(2)), match.group(3))


@contextmanager
def daemon_env(tmp: Path, binary: str, *, writable: bool = True):
    shared = tmp / "shared"
    seed_root(shared)
    state = tmp / "state"
    state.mkdir(mode=0o700)
    client_state = tmp / "client"
    identity = Identity.load_or_create(client_state, "ops-security")
    write_devices(state, identity)
    config = write_config(tmp, shared, writable=writable)
    daemon = start_daemon(binary, config, state)
    try:
        yield daemon, shared, state, identity
    finally:
        daemon.stop()


def client_for(daemon: Daemon, identity: Identity, tmp: Path) -> PalmpcClient:
    return PalmpcClient(
        daemon.host,
        daemon.port,
        daemon.fp,
        tmp / "client" / "device.crt",
        tmp / "client" / "device.key",
    )


# --------------------------------------------------------------------------- #
# checks
# --------------------------------------------------------------------------- #
def check_request_flood(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, _shared, _state, identity):
        client = client_for(daemon, identity, tmp)

        def one(_index: int) -> int:
            try:
                return client.request_full("GET", "/v1/info").status
            except (ssl.SSLError, OSError):
                return -1

        with concurrent.futures.ThreadPoolExecutor(max_workers=64) as pool:
            statuses = list(pool.map(one, range(REQUEST_FLOOD)))
        limited = [status for status in statuses if status == 429]
        assert limited, f"no 429 among {len(statuses)} responses: {sorted(set(statuses))}"
        # A rate-limited response must use the documented envelope.
        while True:
            try:
                response = client.request_full("GET", "/v1/info")
            except (ssl.SSLError, OSError):
                continue
            if response.status == 429:
                body = json.loads(response.body)
                assert body["error"]["code"] == "rate_limited"
                assert response.headers.get("retry-after") == "1"
                break
            if response.status == 200:
                # Tokens refilled before we caught one; that is fine, we already saw 429.
                break


def check_handshake_flood(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, _shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        assert client.info()  # trusted client works before the flood

        for _ in range(HANDSHAKE_FLOOD):
            raw = socket.create_connection((daemon.host, daemon.port), timeout=2)
            raw.close()
            time.sleep(0.01)
        time.sleep(0.75)  # let the accept tasks record the failures

        try:
            client.info()
        except (ssl.SSLError, OSError):
            return
        raise AssertionError("trusted client still connected after handshake flood")


def check_oversized_json_body(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, _shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        body = b"x" * (JSON_BODY_LIMIT + 4096)
        response = client.request_full(
            "POST",
            "/v1/uploads",
            body=body,
            headers={"Content-Type": "application/json"},
        )
        assert response.status in (400, 413), response.status
        # The daemon must stay healthy after rejecting the body.
        assert client.info()["proto"] == "1"


def check_upload_crash_resume(tmp: Path, binary: str) -> None:
    data = os.urandom(256 * 1024)
    half = len(data) // 2
    shared = tmp / "shared"
    seed_root(shared)
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-security")
    write_devices(state, identity)
    config = write_config(tmp, shared)

    daemon = start_daemon(binary, config, state)
    try:
        client = client_for(daemon, identity, tmp)
        created = client.upload_create("home", "sub", "resume.bin", len(data))
        upload_id = created["upload_id"]
        first = client.upload_patch(upload_id, 0, data[:half])
        assert first.status == 204
        assert int(first.headers["upload-offset"]) == half
    finally:
        # Hard kill simulates a crash, not a clean shutdown.
        daemon.proc.kill()
        daemon.proc.wait(timeout=5)
        daemon.stop()

    daemon = start_daemon(binary, config, state)
    try:
        client = client_for(daemon, identity, tmp)
        head = client.upload_head(upload_id)
        assert head.status == 200
        assert int(head.headers["upload-offset"]) == half, head.headers
        rest = client.upload_patch(upload_id, half, data[half:])
        assert rest.status == 204
        sha = hashlib.sha256(data).hexdigest()
        entry = client.upload_finish(upload_id, sha)
        assert entry["path"] == "sub/resume.bin"
        assert entry["size"] == len(data)
        assert (shared / "sub" / "resume.bin").read_bytes() == data
    finally:
        daemon.stop()


def check_thumb_is_safe(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        (shared / "bomb.png").write_bytes(os.urandom(4 * 1024 * 1024))
        response = client.thumb("home", "bomb.png")
        # The agent does not implement thumbnails yet: the safe answer is 501.
        assert response.status == 501, response.status
        assert json.loads(response.body)["error"]["code"] == "not_implemented"
        assert client.info()["proto"] == "1"


def expect_daemon_refused(binary: str, config: Path, state: Path) -> None:
    env = os.environ.copy()
    env["PALMPC_STATE_DIR"] = str(state)
    result = subprocess.run(
        [binary, "--config", str(config)],
        capture_output=True,
        text=True,
        env=env,
        timeout=10,
    )
    assert "listening" not in result.stdout, result.stdout
    assert result.returncode != 0, (result.returncode, result.stdout, result.stderr)


def check_denylisted_root_refused(tmp: Path, binary: str) -> None:
    home = tmp / "home"
    home.mkdir()
    ssh = home / ".ssh"
    ssh.mkdir()
    (ssh / "id_ed25519").write_text("x")
    state = tmp / "state"
    state.mkdir(mode=0o700)

    # A deny-listed directory cannot be configured as a root...
    expect_daemon_refused(binary, write_config(tmp, ssh, name="direct.toml"), state)
    # ...and neither can a symlink whose canonical target is deny-listed.
    link = home / "link"
    link.symlink_to(ssh)
    expect_daemon_refused(binary, write_config(tmp, link, name="link.toml"), state)


def raw_tls_info(
    host: str, port: int, context: ssl.SSLContext, session=None
) -> tuple[int | None, bool, object]:
    raw = socket.create_connection((host, port), timeout=10)
    sock = context.wrap_socket(raw, server_hostname=None, session=session)
    reused = sock.session_reused
    try:
        sock.sendall(b"GET /v1/info HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        data = b""
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            data += chunk
        new_session = sock.session
    finally:
        sock.close()
    status = None
    if data.startswith(b"HTTP/1.1 "):
        try:
            status = int(data.split(b" ", 2)[1])
        except (IndexError, ValueError):
            status = None
    return status, reused, new_session


def check_revocation_blocks_resumption(tmp: Path, binary: str) -> None:
    with daemon_env(tmp, binary) as (daemon, _shared, _state, identity):
        client = client_for(daemon, identity, tmp)
        context = make_context((tmp / "client" / "device.crt", tmp / "client" / "device.key"))

        status, _reused, session = raw_tls_info(daemon.host, daemon.port, context)
        assert status == 200, status

        client.revoke_self()

        # A fresh handshake must already be refused after revocation.
        try:
            fresh_status, _, _ = raw_tls_info(daemon.host, daemon.port, context)
        except (ssl.SSLError, OSError):
            fresh_status = None
        assert fresh_status != 200, "revoked device still gets API access"

        # A resumed TLS session must not bypass the per-request registry check.
        if session is None:
            print("      note: server issued no TLS session ticket; resumption not exercised")
            return
        try:
            resumed_status, resumed, _ = raw_tls_info(
                daemon.host, daemon.port, context, session=session
            )
        except (ssl.SSLError, OSError):
            resumed_status, resumed = None, False
        assert resumed_status != 200, "resumed session bypassed revocation"
        print(f"      note: resumed={resumed}, status={resumed_status}")


# --------------------------------------------------------------------------- #
# pairing window
# --------------------------------------------------------------------------- #
class PairingWindow:
    def __init__(self, proc: subprocess.Popen, uri: str):
        self.proc = proc
        self.uri = uri
        values = {key: item[0] for key, item in parse_qs(urlparse(uri).query).items()}
        self.port = int(values["port"])
        self.fp = values["fp"]
        self.sec = values["sec"]
        self.exp = int(values["exp"])

    def answer(self, value: str) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(value + "\n")
        self.proc.stdin.flush()

    def wait(self, timeout: float = 5.0) -> int:
        return self.proc.wait(timeout=timeout)

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=5)
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            if stream is not None:
                stream.close()


def start_pairing(binary: str, state: Path, *, window: int = 30) -> PairingWindow:
    env = os.environ.copy()
    proc = subprocess.Popen(
        [
            binary,
            "pair",
            "--listen",
            "127.0.0.1:0",
            "--window",
            str(window),
            "--state-dir",
            str(state),
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdout is not None
    found: dict[str, str] = {}
    ready = threading.Event()

    def drain() -> None:
        for line in proc.stdout:  # type: ignore[union-attr]
            line = line.strip()
            if line.startswith("palmpc://pair?") and "uri" not in found:
                found["uri"] = line
                ready.set()

    threading.Thread(target=drain, daemon=True).start()
    if ready.wait(timeout=10) and "uri" in found:
        return PairingWindow(proc, found["uri"])
    proc.kill()
    stderr = proc.stderr.read() if proc.stderr is not None else ""
    raise RuntimeError(f"pairing window did not open: {stderr!r}")


def pair_request(
    window: PairingWindow,
    identity: Identity,
    *,
    proof: str | None = None,
    device_name: str = "ops-pair",
    timeout: float = 10.0,
):
    nonce = secrets.token_bytes(32)
    if proof is None:
        proof = pair_proof_b64(window.sec, nonce, identity.cert_der)
    body = {
        "device_name": device_name,
        "cert_der_b64": b64_std(identity.cert_der),
        "nonce_b64": b64_std(nonce),
        "proof_b64": proof,
    }
    connection = PinnedHTTPSConnection(
        "127.0.0.1", window.port, make_context(None), window.fp, timeout=timeout
    )
    try:
        connection.request(
            "POST",
            "/v1/pair",
            body=json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "Connection": "close"},
        )
        response = connection.getresponse()
        raw = response.read()
        status = response.status
    finally:
        connection.close()
    return status, raw, nonce


def error_code(raw: bytes) -> str:
    try:
        return json.loads(raw)["error"]["code"]
    except (KeyError, ValueError, TypeError):
        return ""


def pairing_port_closed(window: PairingWindow) -> bool:
    try:
        raw = socket.create_connection(("127.0.0.1", window.port), timeout=1)
    except (ConnectionRefusedError, OSError):
        return True
    raw.close()
    return False


def registry_ids(state: Path) -> set[str]:
    path = state / "devices.json"
    if not path.exists():
        return set()
    return {entry["device_id"] for entry in json.loads(path.read_text())}


def check_pairing_wrong_proof(tmp: Path, binary: str) -> None:
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-pair")
    window = start_pairing(binary, state)
    try:
        bad = b64_std(b"\x00" * 32)
        status, raw, _ = pair_request(window, identity, proof=bad)
        assert status == 403, status
        assert error_code(raw) == "pairing_bad_proof", raw
        # A wrong proof never reaches human approval, so the window is still open.
        assert not pairing_port_closed(window)
    finally:
        window.close()


def check_pairing_three_failures(tmp: Path, binary: str) -> None:
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-pair")
    window = start_pairing(binary, state)
    try:
        bad = b64_std(b"\x00" * 32)
        for attempt in range(3):
            status, raw, _ = pair_request(window, identity, proof=bad)
            assert status == 403, (attempt, status)
            assert error_code(raw) == "pairing_bad_proof", raw
        window.wait(timeout=5)
        assert pairing_port_closed(window), "pairing port stayed open after 3 failures"
        assert registry_ids(state) == set()
    finally:
        window.close()


def check_pairing_expiry(tmp: Path, binary: str) -> None:
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-pair")
    window = start_pairing(binary, state, window=1)
    try:
        time.sleep(2.0)
        try:
            status, raw, _ = pair_request(window, identity, timeout=2)
        except (ConnectionError, OSError):
            status, raw = None, b""
        if status is not None:
            assert status == 410, status
            assert error_code(raw) == "pairing_expired", raw
        window.wait(timeout=5)
        assert pairing_port_closed(window)
        assert registry_ids(state) == set()
    finally:
        window.close()


def check_pairing_reject(tmp: Path, binary: str) -> None:
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-pair")
    window = start_pairing(binary, state)
    try:
        window.answer("n")
        status, raw, _ = pair_request(window, identity)
        assert status == 403, (status, raw)
        assert error_code(raw) == "pairing_rejected", raw
        window.wait(timeout=5)
        assert pairing_port_closed(window)
        assert registry_ids(state) == set()
    finally:
        window.close()


def check_pairing_success_and_replay(tmp: Path, binary: str) -> None:
    state = tmp / "state"
    state.mkdir(mode=0o700)
    identity = Identity.load_or_create(tmp / "client", "ops-pair")
    window = start_pairing(binary, state)
    try:
        window.answer("y")
        status, raw, nonce = pair_request(window, identity)
        assert status == 200, (status, raw)
        body = json.loads(raw)
        # The response agent_id is the laptop's id, derived from the pinned fp digest.
        expected_agent_id = b64u_decode(window.fp)[:8].hex()
        assert constant_time_eq(body["agent_id"], expected_agent_id)
        device_id = identity.device_id
        expected_sas = sas_code(window.fp, device_id, nonce)
        assert len(expected_sas) == 6 and expected_sas.isdigit()
        window.wait(timeout=5)
        assert pairing_port_closed(window), "pairing port stayed open after success"
        assert device_id in registry_ids(state), registry_ids(state)
        # Replaying the same window must find no listener.
        try:
            pair_request(window, identity, timeout=2)
        except (ConnectionError, OSError):
            pass
        else:
            raise AssertionError("pairing replay was accepted after the window closed")
    finally:
        window.close()


CHECKS = [
    ("request flood -> 429", check_request_flood),
    ("handshake flood -> IP block", check_handshake_flood),
    ("oversized JSON body rejected", check_oversized_json_body),
    ("upload crash/resume", check_upload_crash_resume),
    ("thumb is optional/safe (501)", check_thumb_is_safe),
    ("deny-listed root refused", check_denylisted_root_refused),
    ("revocation blocks resumption", check_revocation_blocks_resumption),
    ("pairing wrong proof -> 403", check_pairing_wrong_proof),
    ("pairing 3 failures -> closed", check_pairing_three_failures),
    ("pairing expiry -> closed", check_pairing_expiry),
    ("pairing reject -> no device", check_pairing_reject),
    ("pairing success + replay refused", check_pairing_success_and_replay),
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--daemon", default=str(PROJECT / "agent/target/release/palmpcd"))
    parser.add_argument("--ctl", default=str(PROJECT / "agent/target/release/palmpcctl"))
    parser.add_argument("--keep", action="store_true", help="keep temp dirs")
    args = parser.parse_args()

    for binary in (args.daemon, args.ctl):
        if not Path(binary).exists():
            print(f"missing binary: {binary}", file=sys.stderr)
            return 2

    passed = 0
    failed = 0
    root = Path(tempfile.mkdtemp(prefix="palmpc-sec-"))
    try:
        for index, (name, check) in enumerate(CHECKS):
            tmp = root / f"{index:02d}"
            tmp.mkdir(parents=True)
            try:
                if check in (check_pairing_wrong_proof, check_pairing_three_failures,
                             check_pairing_expiry, check_pairing_reject,
                             check_pairing_success_and_replay):
                    check(tmp, args.ctl)
                else:
                    check(tmp, args.daemon)
            except Exception:  # noqa: BLE001 - report and continue
                failed += 1
                print(f"FAIL  {name}")
                traceback.print_exc()
            else:
                passed += 1
                print(f"PASS  {name}")
    finally:
        if args.keep:
            print(f"temp dir kept: {root}")
        else:
            import shutil

            shutil.rmtree(root, ignore_errors=True)

    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
