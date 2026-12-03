from __future__ import annotations

import json

import pytest

from palmpc_ref.client import ApiError
from support import agent_id_from_fp, file_url, validate_schema


def _read(agent, relative: str) -> bytes:
    if agent.root is None:
        pytest.skip("no PALMPC_ROOT_DIR for content comparison")
    return (agent.root / relative).read_bytes()


def _file(client, agent, path: str, headers: dict[str, str] | None = None):
    merged = {"Accept": "application/octet-stream"}
    if headers:
        merged.update(headers)
    return client.request_full("GET", file_url(agent.root_id, path), headers=merged)


def test_info(client, agent, openapi) -> None:
    info = client.info()
    validate_schema(openapi, "Info", info)
    assert info["agent_id"] == agent_id_from_fp(agent.fp)
    assert info["proto"] == "1"
    assert info["server_time"].endswith("Z")


def test_health(client, openapi) -> None:
    health = client.health()
    validate_schema(openapi, "Health", health)
    assert health == {"status": "ok"}


def test_roots(client, openapi) -> None:
    roots = client.roots()
    validate_schema(openapi, "RootsResponse", roots)
    for root in roots["roots"]:
        validate_schema(openapi, "Root", root)
        assert root["free_bytes"] >= 0
        assert root["total_bytes"] >= 0


def test_list_root(client, agent, openapi) -> None:
    result = client.list(agent.root_id)
    validate_schema(openapi, "ListResponse", result)
    for entry in result["entries"]:
        validate_schema(openapi, "Entry", entry)
        assert not entry["path"].startswith("/")
        assert "/" not in entry["name"]
    if agent.root is not None:
        names = {entry["name"] for entry in result["entries"]}
        assert {"hello.txt", "sub", "link.txt"} <= names
        assert ".hidden" not in names
        assert result["entries"][0]["kind"] == "dir"


def test_list_show_hidden(client, agent) -> None:
    if agent.root is None:
        pytest.skip("no PALMPC_ROOT_DIR")
    result = client.list(agent.root_id, show_hidden=True)
    names = {entry["name"] for entry in result["entries"]}
    assert ".hidden" in names
    assert ".ssh" not in names


def test_list_pagination(client, agent) -> None:
    if agent.root is None:
        pytest.skip("no PALMPC_ROOT_DIR")
    first = client.list(agent.root_id, limit=2)
    assert len(first["entries"]) == 2
    assert first["next_cursor"]
    second = client.list(agent.root_id, limit=2, cursor=first["next_cursor"])
    first_paths = {entry["path"] for entry in first["entries"]}
    second_paths = {entry["path"] for entry in second["entries"]}
    assert first_paths.isdisjoint(second_paths)


def test_list_invalid_path(client, agent) -> None:
    with pytest.raises(ApiError) as error:
        client.list(agent.root_id, "../")
    assert error.value.status == 400
    assert error.value.code == "invalid_request"


def test_list_denied_path(client, agent) -> None:
    with pytest.raises(ApiError) as error:
        client.list(agent.root_id, ".ssh")
    assert error.value.status == 403
    assert error.value.code == "forbidden_path"


def test_stat_file(client, agent, openapi) -> None:
    entry = client.stat(agent.root_id, "hello.txt")
    validate_schema(openapi, "Entry", entry)
    assert entry["kind"] == "file"
    assert entry["path"] == "hello.txt"
    if agent.root is not None:
        assert entry["size"] == len(_read(agent, "hello.txt"))


def test_stat_symlink(client, agent, openapi) -> None:
    entry = client.stat(agent.root_id, "link.txt")
    validate_schema(openapi, "Entry", entry)
    assert entry["kind"] == "symlink"


def test_stat_missing(client, agent) -> None:
    with pytest.raises(ApiError) as error:
        client.stat(agent.root_id, "missing.txt")
    assert error.value.status == 404
    assert error.value.code == "not_found"


def test_stat_invalid_path(client, agent) -> None:
    with pytest.raises(ApiError) as error:
        client.stat(agent.root_id, "../etc/passwd")
    assert error.value.status == 400
    assert error.value.code == "invalid_request"


def test_file_full(client, agent) -> None:
    expected = _read(agent, "hello.txt")
    response = _file(client, agent, "hello.txt")
    assert response.status == 200
    assert response.body == expected
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["etag"].startswith('"')
    assert response.headers["etag"].endswith('"')
    assert "filename*=UTF-8''hello.txt" in response.headers["content-disposition"]
    assert response.headers["content-type"] == "application/octet-stream"


def test_file_range(client, agent) -> None:
    expected = _read(agent, "hello.txt")
    response = _file(client, agent, "hello.txt", {"Range": "bytes=0-4"})
    assert response.status == 206
    assert response.body == expected[:5]
    assert response.headers["content-range"] == f"bytes 0-4/{len(expected)}"
    assert response.headers["content-length"] == "5"


def test_file_suffix_range(client, agent) -> None:
    expected = _read(agent, "hello.txt")
    response = _file(client, agent, "hello.txt", {"Range": "bytes=-5"})
    assert response.status == 206
    assert response.body == expected[-5:]


def test_file_unsatisfiable_range(client, agent) -> None:
    response = _file(client, agent, "hello.txt", {"Range": "bytes=99-"})
    assert response.status == 416
    assert response.headers["content-range"].startswith("bytes */")
    error = json.loads(response.body)["error"]
    assert error["code"] == "bad_range"
    assert error["request_id"] == response.headers["x-request-id"]


def test_file_multiple_ranges_rejected(client, agent) -> None:
    response = _file(client, agent, "hello.txt", {"Range": "bytes=0-1,3-4"})
    assert response.status == 416
    assert json.loads(response.body)["error"]["code"] == "bad_range"


def test_file_if_range(client, agent) -> None:
    etag = client.file_etag(agent.root_id, "hello.txt")
    expected = _read(agent, "hello.txt")
    matching = _file(
        client, agent, "hello.txt", {"Range": "bytes=0-4", "If-Range": etag}
    )
    assert matching.status == 206
    assert matching.body == expected[:5]
    stale = _file(
        client, agent, "hello.txt", {"Range": "bytes=0-4", "If-Range": '"stale"'}
    )
    assert stale.status == 200
    assert stale.body == expected


def test_file_zero_length(client, agent) -> None:
    full = _file(client, agent, "empty.bin")
    assert full.status == 200
    assert full.body == b""
    ranged = _file(client, agent, "empty.bin", {"Range": "bytes=0-0"})
    assert ranged.status == 416


def test_file_directory_rejected(client, agent) -> None:
    response = _file(client, agent, "sub")
    assert response.status == 400
    assert json.loads(response.body)["error"]["code"] == "invalid_request"


def test_file_symlink_rejected(client, agent) -> None:
    response = _file(client, agent, "link.txt")
    assert response.status == 400
    assert json.loads(response.body)["error"]["code"] == "invalid_request"


def test_file_denied_path(client, agent) -> None:
    response = _file(client, agent, ".ssh/id_test")
    assert response.status == 403
    assert json.loads(response.body)["error"]["code"] == "forbidden_path"


def test_error_envelope(client, agent, openapi) -> None:
    response = _file(client, agent, "missing.txt")
    assert response.status == 404
    body = json.loads(response.body)
    validate_schema(openapi, "Error", body)
    error = body["error"]
    assert error["request_id"] == response.headers["x-request-id"]
    assert error["message"]
    if agent.root is not None:
        assert str(agent.root) not in error["message"]


@pytest.mark.parametrize(
    "path",
    [
        ".pki/key.pem",
        "a/.ssh/id",
        ".config/google-chrome/Preferences",
        ".config/chromium",
        ".mozilla",
    ],
)
def test_file_denied_any_depth(client, agent, path: str) -> None:
    response = _file(client, agent, path)
    assert response.status == 403
    assert json.loads(response.body)["error"]["code"] == "forbidden_path"


def test_sshfoo_is_not_denied(client, agent) -> None:
    if agent.root is None:
        pytest.skip("no PALMPC_ROOT_DIR")
    entry = client.stat(agent.root_id, ".sshfoo")
    assert entry["kind"] == "file"
    response = _file(client, agent, ".sshfoo")
    assert response.status == 200
    assert response.body == b"not denied"


def test_config_listing_filters_denied_children(client, agent) -> None:
    if agent.root is None:
        pytest.skip("no PALMPC_ROOT_DIR")
    result = client.list(agent.root_id, ".config", show_hidden=True)
    names = {entry["name"] for entry in result["entries"]}
    assert "keep.txt" in names
    assert "google-chrome" not in names
    assert "chromium" not in names
