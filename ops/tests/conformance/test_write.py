from __future__ import annotations

import hashlib
import json

import pytest

from palmpc_ref.client import ApiError
from support import validate_schema


def test_mkdir_create_and_idempotent(client, openapi) -> None:
    first = client.request_full(
        "POST", "/v1/fs/home/mkdir", json_body={"path": "mkdir-test"}
    )
    assert first.status == 201
    entry = json.loads(first.body)
    validate_schema(openapi, "Entry", entry)
    assert entry["kind"] == "dir"
    second = client.request_full(
        "POST", "/v1/fs/home/mkdir", json_body={"path": "mkdir-test"}
    )
    assert second.status == 200
    assert json.loads(second.body)["path"] == "mkdir-test"


def test_mkdir_errors(client) -> None:
    with pytest.raises(ApiError) as missing:
        client.mkdir("home", "no-parent/child")
    assert missing.value.status == 404
    with pytest.raises(ApiError) as exists:
        client.mkdir("home", "hello.txt")
    assert exists.value.status == 409
    assert exists.value.code == "exists"
    with pytest.raises(ApiError) as denied:
        client.mkdir("home", ".ssh/new")
    assert denied.value.status == 403
    assert denied.value.code == "forbidden_path"


def test_rename_noop_conflict_and_deny(client, openapi) -> None:
    client.mkdir("home", "rename-src")
    entry = client.rename("home", "rename-src", "rename-src")
    validate_schema(openapi, "Entry", entry)
    assert entry["path"] == "rename-src"
    moved = client.rename("home", "rename-src", "rename-dst")
    assert moved["path"] == "rename-dst"
    with pytest.raises(ApiError) as exists:
        client.rename("home", "rename-dst", "sub")
    assert exists.value.status == 409
    assert exists.value.code == "exists"
    renamed = client.rename("home", "rename-dst", "sub", conflict="rename")
    assert renamed["name"].startswith("sub (")
    with pytest.raises(ApiError) as denied:
        client.rename("home", renamed["path"], ".ssh")
    assert denied.value.status == 403


def test_hash_matches_file_bytes(client, openapi) -> None:
    result = client.hash("home", "hello.txt")
    validate_schema(openapi, "HashResponse", result)
    assert result["sha256"] == hashlib.sha256(b"hello palmPC\n").hexdigest()
    assert result["size"] == len(b"hello palmPC\n")
    with pytest.raises(ApiError) as directory:
        client.hash("home", "sub")
    assert directory.value.status == 400
    with pytest.raises(ApiError) as missing:
        client.hash("home", "missing.bin")
    assert missing.value.status == 404


def test_search_bounded_and_hidden(client, openapi) -> None:
    result = client.search("home", q="HELLO")
    validate_schema(openapi, "SearchResponse", result)
    paths = {entry["path"] for entry in result["entries"]}
    assert "hello.txt" in paths
    assert ".hidden" not in paths
    assert ".ssh" not in paths
    assert result["truncated"] is False
    nested = client.search("home", path="sub", q="nested")
    assert {entry["path"] for entry in nested["entries"]} == {"sub/nested.txt"}
    with pytest.raises(ApiError) as empty:
        client.search("home", q="")
    assert empty.value.status == 400
    with pytest.raises(ApiError) as limit:
        client.search("home", q="a", limit=0)
    assert limit.value.status == 400


def test_thumb_optional_returns_501(client) -> None:
    response = client.thumb("home", "hello.txt")
    assert response.status == 501
    assert json.loads(response.body)["error"]["code"] == "not_implemented"
    missing = client.thumb("home", "missing.png")
    assert missing.status in (404, 501)
    if missing.status == 501:
        assert json.loads(missing.body)["error"]["code"] == "not_implemented"
