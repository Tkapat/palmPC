from __future__ import annotations

import socket
import ssl
import threading

import pytest

from palmpc_ref.client import PinnedHTTPSConnection, PinMismatch, make_context
from palmpc_ref.crypto import cert_fingerprint
from palmpc_ref.identity import Identity


def _start_server(tmp_path):
    identity = Identity.load_or_create(tmp_path, "server")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.load_cert_chain(str(tmp_path / "device.crt"), str(tmp_path / "device.key"))
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]

    def serve() -> None:
        try:
            raw, _ = listener.accept()
            try:
                tls = context.wrap_socket(raw, server_side=True)
                tls.recv(1)
                tls.close()
            except OSError:
                raw.close()
        finally:
            listener.close()

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    return port, cert_fingerprint(identity.cert_der), thread


def test_pin_mismatch_is_rejected_before_request(tmp_path) -> None:
    port, _, thread = _start_server(tmp_path)
    connection = PinnedHTTPSConnection(
        "127.0.0.1", port, make_context(), "A" * 43, timeout=5
    )
    with pytest.raises(PinMismatch):
        connection.connect()
    connection.close()
    thread.join(timeout=5)


def test_matching_pin_is_accepted(tmp_path) -> None:
    port, fingerprint, thread = _start_server(tmp_path)
    connection = PinnedHTTPSConnection(
        "127.0.0.1", port, make_context(), fingerprint, timeout=5
    )
    connection.connect()
    assert connection.peer_fp == fingerprint
    connection.close()
    thread.join(timeout=5)
