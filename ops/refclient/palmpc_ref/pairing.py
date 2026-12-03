from __future__ import annotations

import json
import secrets
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .client import ApiError, PinnedHTTPSConnection, make_context
from .crypto import (
    b64_std,
    cert_agent_id,
    constant_time_eq,
    pair_proof_b64,
    sas_code,
)
from .identity import Identity
from .state import KnownAgent, State


def parse_qr(uri: str) -> dict[str, str]:
    parsed = urlparse(uri)
    if parsed.scheme != "palmpc" or parsed.netloc != "pair":
        raise ValueError("not a palmpc://pair URI")
    values = {key: item[0] for key, item in parse_qs(parsed.query).items()}
    for key in ("ip", "port", "fp", "sec", "name", "exp"):
        if key not in values:
            raise ValueError(f"QR URI missing {key}")
    return values


def pair(
    state_dir: Path,
    *,
    host: str | None = None,
    port: int | None = None,
    fp: str | None = None,
    sec: str | None = None,
    qr: str | None = None,
    device_name: str | None = None,
) -> dict:
    if qr:
        values = parse_qr(qr)
        host = host or values["ip"]
        port = port or int(values["port"])
        fp = fp or values["fp"]
        sec = sec or values["sec"]
    if not host or not fp or not sec:
        raise ValueError("need host, fp and sec (or a QR URI)")

    state = State(state_dir)
    identity = Identity.load_or_create(state_dir, device_name or "palmpc-ref")
    nonce = secrets.token_bytes(32)
    proof = pair_proof_b64(sec, nonce, identity.cert_der)
    body = {
        "device_name": device_name or "palmpc-ref",
        "cert_der_b64": b64_std(identity.cert_der),
        "nonce_b64": b64_std(nonce),
        "proof_b64": proof,
    }

    connection = PinnedHTTPSConnection(
        host,
        port or 47822,
        make_context(None),
        fp,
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
        content_type = response.getheader("Content-Type", "")
    finally:
        connection.close()

    if status >= 400:
        code = "http_error"
        message = raw.decode("utf-8", "replace")[:500]
        if "json" in content_type:
            try:
                error = json.loads(raw)["error"]
                code = error.get("code", code)
                message = error.get("message", message)
            except (KeyError, ValueError, TypeError):
                pass
        raise ApiError(status, code, message)

    data = json.loads(raw)
    agent_id = data["agent_id"]
    if connection.peer_cert_der is None:
        raise ApiError(0, "internal", "missing peer certificate after pairing")
    expected_agent_id = cert_agent_id(connection.peer_cert_der)
    if not constant_time_eq(agent_id, expected_agent_id):
        raise ApiError(0, "internal", "agent_id does not match pinned certificate")

    state.add(
        KnownAgent(
            agent_id=agent_id,
            fp=fp,
            name=data.get("agent_name", ""),
            host=host,
            port=47820,
        )
    )
    return {
        "agent_id": agent_id,
        "agent_name": data.get("agent_name", ""),
        "proto": data.get("proto"),
        "device_id": identity.device_id,
        "sas": sas_code(fp, identity.device_id, nonce),
    }
