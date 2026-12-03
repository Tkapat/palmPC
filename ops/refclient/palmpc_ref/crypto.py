from __future__ import annotations

import base64
import hashlib
import hmac
import re
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

PAIR_PROOF_PREFIX = b"palmpc-pair-v1"
SAS_PREFIX = b"palmpc-sas-v1"
AGENT_ID_RE = re.compile(r"^[0-9a-f]{16}$")


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64u_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def b64_std(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def b64_std_decode(value: str) -> bytes:
    return base64.b64decode(value, validate=True)


def spki_der_from_cert(cert_der_bytes: bytes) -> bytes:
    cert = x509.load_der_x509_certificate(cert_der_bytes)
    return cert.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )


def fingerprint_from_spki(spki_der_bytes: bytes) -> str:
    return b64u(hashlib.sha256(spki_der_bytes).digest())


def agent_id_from_spki(spki_der_bytes: bytes) -> str:
    return hashlib.sha256(spki_der_bytes).hexdigest()[:16]


def cert_fingerprint(cert_der_bytes: bytes) -> str:
    return fingerprint_from_spki(spki_der_from_cert(cert_der_bytes))


def cert_agent_id(cert_der_bytes: bytes) -> str:
    return agent_id_from_spki(spki_der_from_cert(cert_der_bytes))


def generate_identity(common_name: str) -> tuple[ec.EllipticCurvePrivateKey, x509.Certificate]:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    return key, cert


def private_key_pem(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )


def cert_pem(cert: x509.Certificate) -> bytes:
    return cert.public_bytes(serialization.Encoding.PEM)


def cert_der(cert: x509.Certificate) -> bytes:
    return cert.public_bytes(serialization.Encoding.DER)


def pair_proof_bytes(sec: bytes, nonce: bytes, cert_der_bytes: bytes) -> bytes:
    message = PAIR_PROOF_PREFIX + nonce + hashlib.sha256(cert_der_bytes).digest()
    return hmac.new(sec, message, hashlib.sha256).digest()


def pair_proof_b64(sec_b64url: str, nonce: bytes, cert_der_bytes: bytes) -> str:
    return b64_std(pair_proof_bytes(b64u_decode(sec_b64url), nonce, cert_der_bytes))


def sas_code(server_fp: str, device_id: str, nonce: bytes) -> str:
    message = SAS_PREFIX + server_fp.encode("ascii") + device_id.encode("ascii") + nonce
    digest = hashlib.sha256(message).digest()
    return f"{int.from_bytes(digest, 'big') % 1_000_000:06d}"


def beacon_bytes(agent_id: str, port: int, ts: int) -> bytes:
    if not AGENT_ID_RE.fullmatch(agent_id):
        raise ValueError("agent_id must be 16 lowercase hex chars")
    if not 1 <= port <= 65535:
        raise ValueError("port must be in 1..65535")
    if not isinstance(ts, int) or ts < 0:
        raise ValueError("ts must be a non-negative integer")
    return (
        f'{{"p":"palmpc","v":1,"id":"{agent_id}",'
        f'"port":{port},"ts":{ts}}}'
    ).encode("utf-8")


def path_ok(value: str, *, allow_empty: bool = True) -> bool:
    raw = value.encode("utf-8")
    if len(raw) > 4096 or b"\x00" in raw:
        return False
    if value == "":
        return allow_empty
    if value.startswith("/") or value.endswith("/"):
        return False
    for component in value.split("/"):
        if component in ("", ".", ".."):
            return False
        if len(component.encode("utf-8")) > 255:
            return False
    return True


def validate_path(value: str, *, allow_empty: bool = True) -> None:
    if not path_ok(value, allow_empty=allow_empty):
        raise ValueError("invalid relative path")


def constant_time_eq(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode("ascii"), right.encode("ascii"))
