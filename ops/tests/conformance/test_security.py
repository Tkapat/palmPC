from __future__ import annotations

import ssl
from pathlib import Path

import pytest

from fake_agent import start_fake_agent
from palmpc_ref.client import ApiError, PalmpcClient, PinMismatch
from palmpc_ref.identity import Identity
from support import file_url


def test_unpaired_client_cert_fails_handshake(agent) -> None:
    unpaired = PalmpcClient(agent.host, agent.port, agent.fp)
    with pytest.raises((ssl.SSLError, OSError)):
        unpaired.info()


def test_unknown_client_cert_fails_handshake(agent, tmp_path) -> None:
    state = tmp_path / "unknown"
    identity = Identity.load_or_create(state, "unknown-client")
    unknown = PalmpcClient(
        agent.host,
        agent.port,
        agent.fp,
        state / "device.crt",
        state / "device.key",
    )
    assert identity.device_id
    with pytest.raises((ssl.SSLError, OSError)):
        unknown.info()


def test_wrong_server_pin_aborts(agent) -> None:
    if agent.cert_path is None or agent.key_path is None:
        pytest.skip("no client identity")
    wrong = PalmpcClient(
        agent.host, agent.port, "A" * 43, agent.cert_path, agent.key_path
    )
    with pytest.raises(PinMismatch):
        wrong.info()


def test_readonly_root_rejects_writes(tmp_path) -> None:
    read_only = start_fake_agent(tmp_path / "readonly", writable=False)
    try:
        client = PalmpcClient(
            read_only.host,
            read_only.port,
            read_only.fp,
            read_only.cert_path,
            read_only.key_path,
        )
        with pytest.raises(ApiError) as mkdir:
            client.mkdir(read_only.root_id, "new")
        assert mkdir.value.code == "readonly_root"
        with pytest.raises(ApiError) as upload:
            client.upload_create(read_only.root_id, "", "new.bin", 1)
        assert upload.value.code == "readonly_root"
    finally:
        read_only.close()


def test_symlink_is_not_followed(client, agent) -> None:
    if agent.fake is None or agent.root is None:
        pytest.skip("needs a writable fake root")
    link = agent.root / "escape-link"
    link.unlink(missing_ok=True)
    link.symlink_to("/etc/passwd")
    try:
        entry = client.stat("home", "escape-link")
        assert entry["kind"] == "symlink"
        response = client.request_full("GET", file_url("home", "escape-link"))
        assert response.status == 400
        with pytest.raises(ApiError) as hashed:
            client.hash("home", "escape-link")
        assert hashed.value.status == 400
    finally:
        link.unlink(missing_ok=True)


@pytest.mark.parametrize(
    "path",
    ["../etc/passwd", "a/../../etc", "/etc/passwd", "a//b", "a/", "x\x00y"],
)
def test_traversal_paths_rejected(client, path: str) -> None:
    with pytest.raises(ApiError) as error:
        client.stat("home", path)
    assert error.value.status == 400


def test_encoded_traversal_rejected(client) -> None:
    response = client.request_full("GET", "/v1/fs/home/stat?path=%2e%2e")
    assert response.status == 400


def test_no_private_keys_in_ops_or_inbox() -> None:
    root = Path(__file__).resolve().parents[3]
    markers = [
        b"BEGIN " + b"PRIVATE KEY",
        b"BEGIN " + b"EC PRIVATE KEY",
        b"BEGIN " + b"RSA PRIVATE KEY",
        b"BEGIN " + b"OPENSSH PRIVATE KEY",
    ]
    for base in (root / "ops", root / "inbox"):
        if not base.exists():
            continue
        for path in base.rglob("*"):
            if not path.is_file():
                continue
            if "__pycache__" in path.parts or ".pytest_cache" in path.parts:
                continue
            data = path.read_bytes()
            for marker in markers:
                assert marker not in data, f"private key material in {path}"
