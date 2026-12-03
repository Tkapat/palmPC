from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path

from palmpc_ref.crypto import (
    agent_id_from_spki,
    b64_std,
    b64u,
    beacon_bytes,
    fingerprint_from_spki,
    pair_proof_bytes,
    path_ok,
    sas_code,
)

VECTORS = Path(__file__).resolve().parents[3] / "protocol" / "vectors"


def load(name: str):
    return json.loads((VECTORS / name).read_text())


def test_fingerprint_vectors() -> None:
    for case in load("fingerprint.json")["cases"]:
        spki = base64.b64decode(case["spki_der_b64"])
        assert hashlib.sha256(spki).hexdigest() == case["spki_der_sha256_hex"]
        assert fingerprint_from_spki(spki) == case["fp"]
        assert agent_id_from_spki(spki) == case["agent_id"]


def test_pairing_hmac_vectors() -> None:
    for case in load("pairing_hmac.json")["cases"]:
        sec = bytes.fromhex(case["sec_hex"])
        nonce = bytes.fromhex(case["nonce_hex"])
        cert = base64.b64decode(case["cert_der_b64"])
        proof = pair_proof_bytes(sec, nonce, cert)
        assert b64_std(proof) == case["proof_b64"]
        assert b64u(proof) == case["proof_b64url"]
        assert case["proof_b64"].endswith("=")


def test_sas_vectors() -> None:
    for case in load("sas.json")["cases"]:
        nonce = bytes.fromhex(case["nonce_hex"])
        code = sas_code(case["server_fp"], case["device_id"], nonce)
        assert code == case["code"]
        assert f"{code[:3]} {code[3:]}" == case["code_display"]


def test_beacon_vectors() -> None:
    for case in load("beacon.json")["cases"]:
        fields = case["fields"]
        raw = beacon_bytes(fields["id"], fields["port"], fields["ts"])
        assert raw.decode("utf-8") == case["beacon_json"]
        assert raw.hex() == case["beacon_utf8_hex"]
        assert len(raw) == case["byte_length"]
        assert len(raw) <= 256


def test_path_vectors() -> None:
    for case in load("paths.json")["cases"]:
        assert path_ok(case["input"]) == case["valid"], case["input"]
