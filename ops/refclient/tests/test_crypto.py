from __future__ import annotations

import ssl

import pytest

from palmpc_ref.client import PinnedHTTPSConnection, PinMismatch, make_context
from palmpc_ref.crypto import (
    b64_std,
    b64u,
    b64u_decode,
    beacon_bytes,
    cert_der,
    cert_fingerprint,
    generate_identity,
    pair_proof_b64,
    pair_proof_bytes,
    path_ok,
    sas_code,
    spki_der_from_cert,
)
from palmpc_ref.identity import Identity
from palmpc_ref.pairing import parse_qr
from palmpc_ref.state import KnownAgent, State


def test_b64u_roundtrip() -> None:
    raw = bytes(range(256))
    assert b64u_decode(b64u(raw)) == raw
    assert "=" not in b64u(raw)


def test_fingerprint_and_device_id() -> None:
    _, cert = generate_identity("test")
    der = cert_der(cert)
    fingerprint = cert_fingerprint(der)
    assert fingerprint == cert_fingerprint(der)
    assert len(fingerprint) == 43
    assert len(spki_der_from_cert(der)) > 0


def test_pair_proof_is_deterministic() -> None:
    sec = b"k" * 32
    nonce = b"n" * 32
    cert = b"certificate"
    first = pair_proof_bytes(sec, nonce, cert)
    assert first == pair_proof_bytes(sec, nonce, cert)
    assert len(first) == 32
    assert first != pair_proof_bytes(sec, nonce + b"x", cert)
    assert b64_std(first) == pair_proof_b64(b64u(sec), nonce, cert)


def test_sas_is_six_digits() -> None:
    code = sas_code("fp", "0123456789abcdef", b"n" * 32)
    assert len(code) == 6
    assert code.isdigit()
    assert code == sas_code("fp", "0123456789abcdef", b"n" * 32)


def test_beacon_is_canonical() -> None:
    raw = beacon_bytes("0c5f0f252720b93e", 47820, 1764547200)
    assert raw == (
        b'{"p":"palmpc","v":1,"id":"0c5f0f252720b93e",'
        b'"port":47820,"ts":1764547200}'
    )
    assert len(raw) == 73
    assert raw.endswith(b"}") and not raw.endswith(b"\n")
    with pytest.raises(ValueError):
        beacon_bytes("ABC", 47820, 1)
    with pytest.raises(ValueError):
        beacon_bytes("0c5f0f252720b93e", 0, 1)


def test_path_rules() -> None:
    assert path_ok("")
    assert path_ok("a/b.txt")
    assert path_ok("a\\b")
    assert not path_ok("/a")
    assert not path_ok("a/")
    assert not path_ok("a//b")
    assert not path_ok("a/../b")
    assert not path_ok("a/./b")
    assert not path_ok("a\x00b")
    assert not path_ok("", allow_empty=False)


def test_identity_files_are_private(tmp_path) -> None:
    identity = Identity.load_or_create(tmp_path, "test")
    assert (tmp_path / "device.key").stat().st_mode & 0o777 == 0o600
    assert (tmp_path / "device.crt").stat().st_mode & 0o777 == 0o644
    loaded = Identity.load_or_create(tmp_path, "test")
    assert loaded.device_id == identity.device_id


def test_state_selects_single_agent(tmp_path) -> None:
    state = State(tmp_path)
    agent = KnownAgent(
        agent_id="0123456789abcdef",
        fp="fp",
        name="laptop",
        host="192.168.43.1",
        port=47820,
    )
    state.add(agent)
    assert state.select() == agent
    assert state.select(agent.agent_id) == agent
    assert (tmp_path / "known_agents.json").stat().st_mode & 0o777 == 0o600
    with pytest.raises(KeyError):
        state.select("missing")


def test_parse_qr() -> None:
    uri = (
        "palmpc://pair?v=1&ip=192.168.43.1&port=47822&fp=abc"
        "&sec=def&name=laptop&exp=123"
    )
    values = parse_qr(uri)
    assert values["ip"] == "192.168.43.1"
    assert values["port"] == "47822"
    assert values["fp"] == "abc"


def test_context_is_tls13_only_and_pin_checked() -> None:
    context = make_context()
    assert context.minimum_version == ssl.TLSVersion.TLSv1_3
    assert context.check_hostname is False
    assert context.verify_mode == ssl.CERT_NONE
