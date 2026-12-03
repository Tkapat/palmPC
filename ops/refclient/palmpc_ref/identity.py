from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import serialization

from .crypto import (
    cert_agent_id,
    cert_der,
    cert_pem,
    generate_identity,
    private_key_pem,
)


def write_atomic(path: Path, data: bytes, mode: int = 0o600) -> None:
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


@dataclass(frozen=True)
class Identity:
    cert_der: bytes
    cert_pem: bytes
    key_pem: bytes
    device_id: str

    @classmethod
    def load_or_create(cls, state_dir: Path, common_name: str) -> "Identity":
        cert_path = state_dir / "device.crt"
        key_path = state_dir / "device.key"
        if cert_path.exists() and key_path.exists():
            cert_bytes = cert_path.read_bytes()
            key_bytes = key_path.read_bytes()
            der = x509.load_pem_x509_certificate(cert_bytes).public_bytes(
                serialization.Encoding.DER
            )
            return cls(der, cert_bytes, key_bytes, cert_agent_id(der))
        if cert_path.exists() != key_path.exists():
            raise RuntimeError("device.crt and device.key must both exist or both be absent")
        state_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(state_dir, 0o700)
        key, cert = generate_identity(common_name)
        der = cert_der(cert)
        key_bytes = private_key_pem(key)
        cert_bytes = cert_pem(cert)
        write_atomic(key_path, key_bytes, 0o600)
        write_atomic(cert_path, cert_bytes, 0o644)
        return cls(der, cert_bytes, key_bytes, cert_agent_id(der))
