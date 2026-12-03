from __future__ import annotations

EXPECTED_PATHS = {
    "/v1/info",
    "/v1/health",
    "/v1/roots",
    "/v1/fs/{root}/list",
    "/v1/fs/{root}/stat",
    "/v1/fs/{root}/file",
    "/v1/fs/{root}/mkdir",
    "/v1/fs/{root}/rename",
    "/v1/fs/{root}/hash",
    "/v1/fs/{root}/search",
    "/v1/fs/{root}/thumb",
    "/v1/uploads",
    "/v1/uploads/{id}",
    "/v1/uploads/{id}/finish",
    "/v1/jobs",
    "/v1/jobs/{id}",
    "/v1/trash",
    "/v1/trash/restore",
    "/v1/devices",
    "/v1/devices/self",
}

EXPECTED_SCHEMAS = {
    "Info",
    "Health",
    "Root",
    "RootsResponse",
    "Entry",
    "ListResponse",
    "Error",
    "MkdirRequest",
    "RenameRequest",
    "HashResponse",
    "SearchResponse",
    "UploadCreateRequest",
    "UploadCreateResponse",
    "UploadStatus",
    "UploadFinishRequest",
    "JobCreateRequest",
    "JobCreateResponse",
    "Job",
    "TrashListResponse",
    "TrashRestoreRequest",
    "DevicesResponse",
}


def _refs(node):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref" and isinstance(value, str) and value.startswith("#/"):
                yield value
            yield from _refs(value)
    elif isinstance(node, list):
        for item in node:
            yield from _refs(item)


def test_version(openapi) -> None:
    assert openapi["openapi"] == "3.1.0"
    assert openapi["info"]["version"] == "0.8.0"


def test_expected_paths(openapi) -> None:
    assert set(openapi["paths"]) == EXPECTED_PATHS


def test_expected_schemas(openapi) -> None:
    schemas = openapi["components"]["schemas"]
    assert EXPECTED_SCHEMAS <= set(schemas)


def test_local_refs_resolve(openapi) -> None:
    for ref in _refs(openapi):
        target = openapi
        for part in ref[2:].split("/"):
            assert part in target, f"unresolved ref {ref}"
            target = target[part]
