from __future__ import annotations

import hashlib
import json

import pytest

from palmpc_ref.client import ApiError
from support import validate_schema


def patch_all(client, upload_id: str, data: bytes, chunk: int = 5, start: int = 0) -> int:
    offset = start
    while offset < len(data):
        response = client.upload_patch(upload_id, offset, data[offset : offset + chunk])
        assert response.status == 204
        offset = int(response.headers["upload-offset"])
    return offset


def test_upload_resume_and_idempotent_finish(client, openapi) -> None:
    data = b"hello resumable upload\n"
    created = client.upload_create("home", "sub", "upload-a.bin", len(data))
    validate_schema(openapi, "UploadCreateResponse", created)
    upload_id = created["upload_id"]
    assert created["offset"] == 0
    head = client.upload_head(upload_id)
    assert head.status == 200
    assert head.headers["upload-offset"] == "0"
    assert head.headers["upload-length"] == str(len(data))
    assert head.headers["upload-complete"] == "false"
    status = client.upload_status(upload_id)
    validate_schema(openapi, "UploadStatus", status)
    assert status["state"] == "active"

    mismatch = client.upload_patch(upload_id, 3, data[:3])
    assert mismatch.status == 409
    assert mismatch.headers["upload-offset"] == "0"
    assert json.loads(mismatch.body)["error"]["code"] == "offset_mismatch"

    patch_all(client, upload_id, data[:7], chunk=3)
    assert client.upload_status(upload_id)["offset"] == 7
    patch_all(client, upload_id, data, chunk=4, start=7)

    sha = hashlib.sha256(data).hexdigest()
    finished = client.request_full(
        "POST", f"/v1/uploads/{upload_id}/finish", json_body={"sha256": sha}
    )
    assert finished.status == 201
    entry = json.loads(finished.body)
    validate_schema(openapi, "Entry", entry)
    assert entry["path"] == "sub/upload-a.bin"
    assert entry["size"] == len(data)

    again = client.upload_finish(upload_id, sha)
    assert again["path"] == entry["path"]
    with pytest.raises(ApiError) as conflict:
        client.upload_finish(upload_id, "0" * 64)
    assert conflict.value.status == 409
    assert conflict.value.code == "conflict"

    assert client.upload_delete(upload_id) is None
    with pytest.raises(ApiError) as missing:
        client.upload_status(upload_id)
    assert missing.value.status == 404


def test_upload_checksum_mismatch_aborts(client) -> None:
    data = b"bad checksum"
    upload_id = client.upload_create("home", "sub", "upload-b.bin", len(data))["upload_id"]
    patch_all(client, upload_id, data)
    response = client.request_full(
        "POST", f"/v1/uploads/{upload_id}/finish", json_body={"sha256": "0" * 64}
    )
    assert response.status == 422
    assert json.loads(response.body)["error"]["code"] == "checksum_mismatch"
    with pytest.raises(ApiError) as missing:
        client.upload_status(upload_id)
    assert missing.value.status == 404


def test_upload_conflict_rename(client) -> None:
    first = b"first\n"
    upload_id = client.upload_create("home", "sub", "upload-target.txt", len(first))["upload_id"]
    patch_all(client, upload_id, first)
    client.upload_finish(upload_id, hashlib.sha256(first).hexdigest())

    second = b"second\n"
    created = client.upload_create(
        "home", "sub", "upload-target.txt", len(second), conflict="rename"
    )
    patch_all(client, created["upload_id"], second)
    entry = client.upload_finish(created["upload_id"], hashlib.sha256(second).hexdigest())
    assert entry["name"].startswith("upload-target (")
    assert entry["name"].endswith(".txt")


def test_upload_offset_mismatch_keeps_offset(client) -> None:
    data = b"abcdef"
    upload_id = client.upload_create("home", "sub", "upload-c.bin", len(data))["upload_id"]
    assert client.upload_patch(upload_id, 0, data[:2]).status == 204
    retry = client.upload_patch(upload_id, 0, data[2:4])
    assert retry.status == 409
    assert retry.headers["upload-offset"] == "2"
    assert client.upload_status(upload_id)["offset"] == 2


def test_upload_zero_size_and_mtime(client, openapi) -> None:
    created = client.upload_create(
        "home", "sub", "upload-empty.bin", 0, mtime_ms=1_600_000_000_000
    )
    entry = client.upload_finish(created["upload_id"], hashlib.sha256(b"").hexdigest())
    validate_schema(openapi, "Entry", entry)
    assert entry["size"] == 0
    assert entry["mtime_ms"] == 1_600_000_000_000


def test_upload_delete_unknown_id(client) -> None:
    assert client.upload_delete("A" * 22) is None
    with pytest.raises(ApiError) as missing:
        client.upload_status("A" * 22)
    assert missing.value.status == 404
