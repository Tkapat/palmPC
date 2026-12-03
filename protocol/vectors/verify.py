#!/usr/bin/env python3
"""Recompute and check the palmPC v0.5 test vectors. Stdlib only."""
import base64
import hashlib
import hmac
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def load(name: str):
    with open(HERE / name, "r", encoding="utf-8") as f:
        return json.load(f)


failures = []


def check(cond: bool, label: str) -> None:
    if not cond:
        failures.append(label)


for case in load("fingerprint.json")["cases"]:
    spki = base64.b64decode(case["spki_der_b64"])
    digest = hashlib.sha256(spki).digest()
    check(digest.hex() == case["spki_der_sha256_hex"], f"{case['name']}: sha256")
    check(b64u(digest) == case["fp"], f"{case['name']}: fp")
    check(digest.hex()[:16] == case["agent_id"], f"{case['name']}: agent_id")

for case in load("pairing_hmac.json")["cases"]:
    sec = bytes.fromhex(case["sec_hex"])
    nonce = bytes.fromhex(case["nonce_hex"])
    cert = base64.b64decode(case["cert_der_b64"])
    msg = b"palmpc-pair-v1" + nonce + hashlib.sha256(cert).digest()
    proof = hmac.new(sec, msg, hashlib.sha256).digest()
    check(base64.b64decode(case["nonce_b64"]) == nonce, f"{case['name']}: nonce_b64")
    check(hashlib.sha256(cert).hexdigest() == case["cert_der_sha256_hex"], f"{case['name']}: cert sha256")
    check(msg.hex() == case["hmac_message_hex"], f"{case['name']}: hmac message")
    check(b64(proof) == case["proof_b64"], f"{case['name']}: proof_b64")
    check(b64u(proof) == case["proof_b64url"], f"{case['name']}: proof_b64url")

for case in load("sas.json")["cases"]:
    nonce = bytes.fromhex(case["nonce_hex"])
    msg = b"palmpc-sas-v1" + case["server_fp"].encode("ascii") + case["device_id"].encode("ascii") + nonce
    digest = hashlib.sha256(msg).digest()
    code = int.from_bytes(digest, "big") % 1_000_000
    check(msg.hex() == case["sas_message_hex"], f"{case['name']}: sas message")
    check(digest.hex() == case["sas_digest_hex"], f"{case['name']}: sas digest")
    check(f"{code:06d}" == case["code"], f"{case['name']}: code")
    check(f"{code // 1000:03d} {code % 1000:03d}" == case["code_display"], f"{case['name']}: display")

for case in load("beacon.json")["cases"]:
    f = case["fields"]
    text = '{"p":"palmpc","v":1,"id":"%s","port":%d,"ts":%d}' % (f["id"], f["port"], f["ts"])
    raw = text.encode("utf-8")
    check(text == case["beacon_json"], f"{case['name']}: json")
    check(raw.hex() == case["beacon_utf8_hex"], f"{case['name']}: bytes")
    check(len(raw) == case["byte_length"], f"{case['name']}: length")
    check(len(raw) <= 256, f"{case['name']}: <=256 bytes")


def path_ok(value: str) -> bool:
    raw = value.encode("utf-8")
    if len(raw) > 4096:
        return False
    if value == "":
        return True
    if value.startswith("/") or value.endswith("/"):
        return False
    for part in value.split("/"):
        if part in ("", ".", ".."):
            return False
        if len(part.encode("utf-8")) > 255:
            return False
    return b"\x00" not in raw


for case in load("paths.json")["cases"]:
    check(path_ok(case["input"]) == case["valid"], f"path {case['input']!r}")

if failures:
    print("FAIL")
    for item in failures:
        print(" -", item)
    sys.exit(1)
print("OK: all palmPC vectors verified (spec v0.8)")
