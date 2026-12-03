from __future__ import annotations

import hashlib
import time

import pytest

from palmpc_ref.client import ApiError
from support import validate_schema


def wait_job(client, job_id: str, timeout: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.job_get(job_id)
        if job["state"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} did not finish")


def upload_file(client, name: str, data: bytes) -> dict:
    created = client.upload_create("home", "sub", name, len(data))
    response = client.upload_patch(created["upload_id"], 0, data)
    assert response.status == 204
    return client.upload_finish(
        created["upload_id"], hashlib.sha256(data).hexdigest()
    )


def test_copy_job(client, openapi) -> None:
    created = client.job_create(
        "copy", "home", [{"path": "hello.txt"}], dest_dir="sub"
    )
    validate_schema(openapi, "JobCreateResponse", created)
    job = wait_job(client, created["job_id"])
    validate_schema(openapi, "Job", job)
    assert job["state"] == "done"
    assert job["items"][0]["state"] == "done"
    copied = client.stat("home", "sub/hello.txt")
    assert copied["kind"] == "file"


def test_move_job(client) -> None:
    client.mkdir("home", "job-move-src")
    created = client.job_create(
        "move", "home", [{"path": "job-move-src"}], dest_dir="sub"
    )
    job = wait_job(client, created["job_id"])
    assert job["state"] == "done"
    with pytest.raises(ApiError) as missing:
        client.stat("home", "job-move-src")
    assert missing.value.status == 404
    assert client.stat("home", "sub/job-move-src")["kind"] == "dir"


def test_delete_trash_restore_empty(client, openapi) -> None:
    entry = upload_file(client, "trash-test.txt", b"trash me\n")
    assert entry["path"] == "sub/trash-test.txt"
    created = client.job_create("delete", "home", [{"path": "sub/trash-test.txt"}])
    job = wait_job(client, created["job_id"])
    assert job["state"] == "done"
    with pytest.raises(ApiError) as missing:
        client.stat("home", "sub/trash-test.txt")
    assert missing.value.status == 404

    listing = client.trash_list("home")
    validate_schema(openapi, "TrashListResponse", listing)
    item = next(item for item in listing["items"] if item["original_path"] == "sub/trash-test.txt")
    validate_schema(openapi, "TrashItem", item)
    assert item["deleted_by"]
    restored = client.trash_restore("home", item["trash_id"])
    validate_schema(openapi, "Entry", restored)
    assert restored["path"] == "sub/trash-test.txt"
    assert client.stat("home", "sub/trash-test.txt")["size"] == len(b"trash me\n")

    assert client.trash_empty("home") is None
    assert client.trash_list("home")["items"] == []


def test_job_expect_mismatch(client) -> None:
    created = client.job_create(
        "copy",
        "home",
        [{"path": "hello.txt", "expect": {"size": 1, "mtime_ms": 0}}],
        dest_dir="sub",
    )
    job = wait_job(client, created["job_id"])
    assert job["state"] == "failed"
    assert job["items"][0]["state"] == "failed"
    assert job["items"][0]["error"]["code"] == "conflict"
    assert client.stat("home", "hello.txt")["kind"] == "file"


def test_job_cancel_terminal_is_idempotent(client, openapi) -> None:
    created = client.job_create(
        "copy", "home", [{"path": "hello.txt"}], dest_dir="sub", conflict="rename"
    )
    wait_job(client, created["job_id"])
    cancelled = client.job_cancel(created["job_id"])
    validate_schema(openapi, "JobCreateResponse", cancelled)
    assert cancelled["job_id"] == created["job_id"]
    assert cancelled["state"] in ("done", "failed", "cancelled")
    with pytest.raises(ApiError) as missing:
        client.job_cancel("A" * 22)
    assert missing.value.status == 404


def test_devices_list_and_revoke_self(client, agent, openapi) -> None:
    if agent.fake is None:
        pytest.skip("self-revoke is destructive on a shared real agent")
    devices = client.devices()
    validate_schema(openapi, "DevicesResponse", devices)
    assert devices["devices"]
    current = [device for device in devices["devices"] if device["current"]]
    assert len(current) == 1
    validate_schema(openapi, "Device", current[0])
    assert client.revoke_self() is None
