from __future__ import annotations

from pathlib import Path
from urllib.parse import quote, urlencode

import jsonschema

from palmpc_ref.crypto import b64u_decode


def validate_schema(openapi: dict, name: str, instance) -> None:
    schema = dict(openapi)
    schema["$ref"] = f"#/components/schemas/{name}"
    jsonschema.Draft202012Validator(schema).validate(instance)


def agent_id_from_fp(fp: str) -> str:
    return b64u_decode(fp).hex()[:16]


def file_url(root: str, path: str) -> str:
    return f"/v1/fs/{quote(root, safe='')}/file?{urlencode({'path': path})}"


def stat_url(root: str, path: str) -> str:
    return f"/v1/fs/{quote(root, safe='')}/stat?{urlencode({'path': path})}"


def seed_root(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "hello.txt").write_bytes(b"hello palmPC\n")
    (root / "empty.bin").write_bytes(b"")
    (root / "big.bin").write_bytes(bytes(range(256)) * 4)
    (root / "sub").mkdir()
    (root / "sub" / "nested.txt").write_bytes(b"nested\n")
    (root / ".hidden").write_bytes(b"hidden")
    (root / ".ssh").mkdir()
    (root / ".ssh" / "id_test").write_bytes(b"x")
    (root / ".sshfoo").write_bytes(b"not denied")
    (root / ".pki").mkdir()
    (root / ".pki" / "key.pem").write_bytes(b"x")
    (root / "a").mkdir()
    (root / "a" / ".ssh").mkdir()
    (root / "a" / ".ssh" / "id").write_bytes(b"x")
    (root / ".config").mkdir()
    (root / ".config" / "keep.txt").write_bytes(b"keep")
    (root / ".config" / "google-chrome").mkdir()
    (root / ".config" / "google-chrome" / "Preferences").write_bytes(b"x")
    (root / ".config" / "chromium").mkdir()
    (root / ".mozilla").mkdir()
    (root / "link.txt").symlink_to("hello.txt")
    (root / ".palmpc" / "tmp").mkdir(parents=True)
    (root / ".palmpc" / "trash").mkdir(parents=True)
