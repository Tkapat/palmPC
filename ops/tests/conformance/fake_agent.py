from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import stat
import struct
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "refclient"))

from palmpc_ref.crypto import cert_agent_id, cert_fingerprint, path_ok, validate_path
from palmpc_ref.identity import Identity
from support import seed_root

class QuietHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ssl.SSLError, OSError)):
            return
        super().handle_error(request, client_address)


DENY_SEQUENCES = [
    tuple(item.split("/"))
    for item in (
        ".palmpc",
        ".ssh",
        ".gnupg",
        ".pki",
        ".password-store",
        ".mozilla",
        ".config/google-chrome",
        ".config/chromium",
        ".config/BraveSoftware",
        ".config/microsoft-edge",
        ".config/vivaldi",
        ".config/opera",
        ".local/share/keyrings",
        ".config/palmpc",
        ".local/share/palmpc",
    )
]


@dataclass
class FakeConfig:
    root: Path
    root_id: str
    agent_id: str
    agent_name: str
    writable: bool
    device_id: str = ""
    device_name: str = "fake-client"
    paired_ms: int = 0


@dataclass
class FakeAgent:
    host: str
    port: int
    fp: str
    agent_id: str
    cert_path: Path
    key_path: Path
    root_id: str
    root: Path
    server: ThreadingHTTPServer

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class ApiProblem(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        headers: dict[str, str] | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.headers = headers or {}


def denied(parts: list[str]) -> bool:
    for sequence in DENY_SEQUENCES:
        width = len(sequence)
        for index in range(len(parts) - width + 1):
            if tuple(parts[index : index + width]) == sequence:
                return True
    return False


def root_denied(path: Path) -> bool:
    return denied(list(path.resolve().parts))


def _parse_bool(query: dict[str, list[str]], name: str, default: bool) -> bool:
    if name not in query:
        return default
    value = query[name][-1].lower()
    if value in ("true", "1"):
        return True
    if value in ("false", "0"):
        return False
    raise ApiProblem(400, "invalid_request", f"invalid {name}")


def _parse_int(query: dict[str, list[str]], name: str, default: int) -> int:
    if name not in query:
        return default
    try:
        return int(query[name][-1])
    except ValueError:
        raise ApiProblem(400, "invalid_request", f"invalid {name}")


def _now_ms() -> int:
    return time.time_ns() // 1_000_000


def _new_id() -> str:
    return secrets.token_urlsafe(18)


def _single_name(name: str) -> None:
    if not isinstance(name, str) or "/" in name or name in (".", ".."):
        raise ApiProblem(400, "invalid_request", "invalid name")
    try:
        raw = name.encode("utf-8")
    except UnicodeEncodeError:
        raise ApiProblem(400, "invalid_request", "invalid name")
    if not raw or b"\x00" in raw or len(raw) > 255:
        raise ApiProblem(400, "invalid_request", "invalid name")


def _target(cfg: FakeConfig, path: str, *, allow_empty: bool = False) -> tuple[list[str], Path]:
    try:
        validate_path(path, allow_empty=allow_empty)
    except ValueError:
        raise ApiProblem(400, "invalid_request", "invalid path")
    parts = path.split("/") if path else []
    if denied(parts):
        raise ApiProblem(403, "forbidden_path", "forbidden path")
    return parts, _resolve(cfg, parts)


def _entry_for(candidate: Path, relative: str) -> dict:
    try:
        return _entry(candidate, relative.split("/")[-1], relative)
    except FileNotFoundError:
        raise ApiProblem(404, "not_found", "no such file")


def _unique_name(directory: Path, name: str) -> str:
    stem, suffix = os.path.splitext(name)
    if not stem:
        stem, suffix = name, ""
    for index in range(1, 10_000):
        candidate = f"{stem} ({index}){suffix}"
        if not os.path.lexists(directory / candidate):
            return candidate
    raise ApiProblem(409, "exists", "no free name")


def _conflict_target(directory: Path, name: str, conflict: str) -> Path:
    if conflict not in ("reject", "rename", "overwrite"):
        raise ApiProblem(400, "invalid_request", "invalid conflict")
    target = directory / name
    if not os.path.lexists(target):
        return target
    if conflict == "reject":
        raise ApiProblem(409, "exists", "target exists")
    if conflict == "rename":
        return directory / _unique_name(directory, name)
    if target.is_dir() and not target.is_symlink():
        raise ApiProblem(409, "conflict", "target is a directory")
    return target


def _remove_path(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink()


def _copy_path(source: Path, target: Path) -> None:
    if source.is_symlink():
        os.symlink(os.readlink(source), target)
    elif source.is_dir():
        shutil.copytree(source, target, symlinks=True)
    else:
        shutil.copy2(source, target)


def _trash_root(cfg: FakeConfig) -> Path:
    root = cfg.root / ".palmpc" / "trash"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _trash_path(cfg: FakeConfig, source: Path, relative: str, device_id: str) -> dict:
    trash_id = _new_id()
    directory = _trash_root(cfg)
    st = source.lstat()
    metadata = {
        "trash_id": trash_id,
        "root": cfg.root_id,
        "original_path": relative,
        "name": relative.split("/")[-1],
        "kind": _entry(source, relative.split("/")[-1], relative)["kind"],
        "size": st.st_size,
        "mtime_ms": st.st_mtime_ns // 1_000_000,
        "deleted_ms": _now_ms(),
        "deleted_by": device_id,
    }
    shutil.move(str(source), str(directory / trash_id))
    record = directory / f"{trash_id}.json"
    record.write_text(json.dumps(metadata, separators=(",", ":")))
    record.chmod(0o600)
    return metadata


def _read_trash(cfg: FakeConfig) -> list[dict]:
    directory = _trash_root(cfg)
    items = []
    for record in directory.glob("*.json"):
        try:
            metadata = json.loads(record.read_text())
        except (OSError, ValueError):
            continue
        if not (directory / metadata.get("trash_id", "")).exists():
            continue
        items.append(metadata)
    items.sort(key=lambda item: (-item["deleted_ms"], item["trash_id"]))
    return items


def _entry(candidate: Path, name: str, relative: str) -> dict:
    st = candidate.lstat()
    if stat.S_ISREG(st.st_mode):
        kind = "file"
        size = st.st_size
    elif stat.S_ISDIR(st.st_mode):
        kind = "dir"
        size = 0
    elif stat.S_ISLNK(st.st_mode):
        kind = "symlink"
        size = st.st_size
    else:
        kind = "other"
        size = st.st_size
    return {
        "name": name,
        "path": relative,
        "kind": kind,
        "size": size,
        "mtime_ms": st.st_mtime_ns // 1_000_000,
    }


def _resolve(cfg: FakeConfig, parts: list[str]) -> Path:
    root = cfg.root.resolve()
    candidate = cfg.root.joinpath(*parts) if parts else cfg.root
    if parts:
        parent = candidate.parent.resolve(strict=False)
        if parent != root and root not in parent.parents:
            raise ApiProblem(400, "invalid_request", "path escapes root")
    return candidate


def _etag(st: os.stat_result) -> str:
    digest = hashlib.sha256(
        b"palmpc-etag-v1"
        + struct.pack(">Q", st.st_dev)
        + struct.pack(">Q", st.st_ino)
        + struct.pack(">Q", st.st_size)
        + struct.pack(">q", st.st_mtime_ns)
        + struct.pack(">q", st.st_ctime_ns)
    ).hexdigest()
    return f'"{digest}"'


def _bad_range(size: int) -> ApiProblem:
    return ApiProblem(
        416, "bad_range", "range not satisfiable", {"Content-Range": f"bytes */{size}"}
    )


def _parse_range(value: str, size: int) -> tuple[int, int]:
    if "," in value:
        raise _bad_range(size)
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", value)
    if not match or (match.group(1) == "" and match.group(2) == ""):
        raise _bad_range(size)
    if match.group(1) == "":
        suffix = int(match.group(2))
        if suffix <= 0:
            raise _bad_range(size)
        start = max(0, size - suffix)
        end = size - 1
    else:
        start = int(match.group(1))
        end = int(match.group(2)) if match.group(2) else size - 1
        if start > end or start >= size:
            raise _bad_range(size)
        end = min(end, size - 1)
    return start, end


class Handler(BaseHTTPRequestHandler):
    server_version = "palmpc-fake/0.1"

    def log_message(self, format: str, *args) -> None:
        return

    def _send_json(
        self,
        status: int,
        payload,
        request_id: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Request-Id", request_id)
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _send_error(
        self,
        status: int,
        code: str,
        message: str,
        request_id: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        payload = {
            "error": {"code": code, "message": message, "request_id": request_id}
        }
        self._send_json(status, payload, request_id, extra_headers)

    def _send_no_content(
        self,
        status: int,
        request_id: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("X-Request-Id", request_id)
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()

    def _read_body(self) -> bytes:
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            raise ApiProblem(400, "invalid_request", "invalid content length")
        if length < 0 or length > 1_048_576:
            raise ApiProblem(400, "invalid_request", "invalid content length")
        return self.rfile.read(length)

    def _read_json(self) -> dict:
        try:
            value = json.loads(self._read_body())
        except (ValueError, UnicodeDecodeError):
            raise ApiProblem(400, "invalid_request", "invalid json")
        if not isinstance(value, dict):
            raise ApiProblem(400, "invalid_request", "json object required")
        return value

    def _writable(self, cfg: FakeConfig) -> None:
        if not cfg.writable:
            raise ApiProblem(403, "readonly_root", "root is read-only")

    def _upload(self, upload_id: str) -> dict:
        uploads = self.server.uploads
        if upload_id not in uploads:
            raise ApiProblem(404, "not_found", "no such upload")
        return uploads[upload_id]

    def do_HEAD(self) -> None:
        request_id = "req_" + secrets.token_hex(8)
        cfg: FakeConfig = self.server.config
        try:
            route = unquote(urlsplit(self.path).path)
            if route.startswith("/v1/uploads/") and not route.endswith("/finish"):
                self._upload_status(cfg, route[len("/v1/uploads/") :], request_id, head=True)
            else:
                raise ApiProblem(404, "not_found", "no such route")
        except ApiProblem as problem:
            self._send_error(
                problem.status,
                problem.code,
                problem.message,
                request_id,
                problem.headers,
            )
        except Exception:
            self._send_error(500, "internal", "internal error", request_id)

    def do_POST(self) -> None:
        request_id = "req_" + secrets.token_hex(8)
        cfg: FakeConfig = self.server.config
        try:
            route = unquote(urlsplit(self.path).path)
            if route.startswith("/v1/fs/"):
                rest = route[len("/v1/fs/") :]
                if "/" not in rest:
                    raise ApiProblem(404, "not_found", "no such route")
                root_id, endpoint = rest.split("/", 1)
                if root_id != cfg.root_id:
                    raise ApiProblem(404, "not_found", "no such root")
                if endpoint == "mkdir":
                    self._mkdir(cfg, request_id)
                elif endpoint == "rename":
                    self._rename(cfg, request_id)
                else:
                    raise ApiProblem(404, "not_found", "no such route")
            elif route == "/v1/uploads":
                self._upload_create(cfg, request_id)
            elif route.startswith("/v1/uploads/") and route.endswith("/finish"):
                upload_id = route[len("/v1/uploads/") : -len("/finish")]
                self._upload_finish(cfg, upload_id, request_id)
            elif route == "/v1/jobs":
                self._job_create(cfg, request_id)
            elif route == "/v1/trash/restore":
                self._trash_restore(cfg, request_id)
            else:
                raise ApiProblem(404, "not_found", "no such route")
        except ApiProblem as problem:
            self._send_error(
                problem.status,
                problem.code,
                problem.message,
                request_id,
                problem.headers,
            )
        except Exception:
            self._send_error(500, "internal", "internal error", request_id)

    def do_PATCH(self) -> None:
        request_id = "req_" + secrets.token_hex(8)
        cfg: FakeConfig = self.server.config
        try:
            route = unquote(urlsplit(self.path).path)
            if route.startswith("/v1/uploads/"):
                upload_id = route[len("/v1/uploads/") :]
                self._upload_patch(cfg, upload_id, request_id)
            else:
                raise ApiProblem(404, "not_found", "no such route")
        except ApiProblem as problem:
            self._send_error(
                problem.status,
                problem.code,
                problem.message,
                request_id,
                problem.headers,
            )
        except Exception:
            self._send_error(500, "internal", "internal error", request_id)

    def do_DELETE(self) -> None:
        request_id = "req_" + secrets.token_hex(8)
        cfg: FakeConfig = self.server.config
        try:
            route = unquote(urlsplit(self.path).path)
            query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
            if route.startswith("/v1/uploads/"):
                self._upload_delete(route[len("/v1/uploads/") :], request_id)
            elif route.startswith("/v1/jobs/"):
                self._job_cancel(route[len("/v1/jobs/") :], request_id)
            elif route == "/v1/trash":
                self._trash_empty(cfg, query, request_id)
            elif route == "/v1/devices/self":
                self._send_no_content(204, request_id)
            else:
                raise ApiProblem(404, "not_found", "no such route")
        except ApiProblem as problem:
            self._send_error(
                problem.status,
                problem.code,
                problem.message,
                request_id,
                problem.headers,
            )
        except Exception:
            self._send_error(500, "internal", "internal error", request_id)

    def do_GET(self) -> None:
        request_id = "req_" + secrets.token_hex(8)
        cfg: FakeConfig = self.server.config
        try:
            parsed = urlsplit(self.path)
            route = unquote(parsed.path)
            query = parse_qs(parsed.query, keep_blank_values=True)
            if route == "/v1/info":
                self._send_json(
                    200,
                    {
                        "agent_id": cfg.agent_id,
                        "agent_name": cfg.agent_name,
                        "proto": "1",
                        "server_time": datetime.now(timezone.utc)
                        .isoformat(timespec="milliseconds")
                        .replace("+00:00", "Z"),
                    },
                    request_id,
                )
            elif route == "/v1/health":
                self._send_json(200, {"status": "ok"}, request_id)
            elif route == "/v1/roots":
                usage = shutil.disk_usage(cfg.root)
                self._send_json(
                    200,
                    {
                        "roots": [
                            {
                                "id": cfg.root_id,
                                "name": "Home",
                                "writable": cfg.writable,
                                "free_bytes": usage.free,
                                "total_bytes": usage.total,
                            }
                        ]
                    },
                    request_id,
                )
            elif route.startswith("/v1/fs/"):
                rest = route[len("/v1/fs/") :]
                if "/" not in rest:
                    raise ApiProblem(404, "not_found", "no such route")
                root_id, endpoint = rest.split("/", 1)
                if root_id != cfg.root_id:
                    raise ApiProblem(404, "not_found", "no such root")
                if endpoint == "list":
                    self._list(cfg, query, request_id)
                elif endpoint == "stat":
                    self._stat(cfg, query, request_id)
                elif endpoint == "file":
                    self._file(cfg, query, request_id)
                elif endpoint == "hash":
                    self._hash(cfg, query, request_id)
                elif endpoint == "search":
                    self._search(cfg, query, request_id)
                elif endpoint == "thumb":
                    self._thumb(cfg, query, request_id)
                else:
                    raise ApiProblem(404, "not_found", "no such route")
            elif route.startswith("/v1/uploads/"):
                self._upload_status(cfg, route[len("/v1/uploads/") :], request_id, head=False)
            elif route.startswith("/v1/jobs/"):
                self._job_get(route[len("/v1/jobs/") :], request_id)
            elif route == "/v1/trash":
                self._trash_list(cfg, query, request_id)
            elif route == "/v1/devices":
                self._devices(cfg, request_id)
            else:
                raise ApiProblem(404, "not_found", "no such route")
        except ApiProblem as problem:
            self._send_error(
                problem.status,
                problem.code,
                problem.message,
                request_id,
                problem.headers,
            )
        except Exception:
            self._send_error(500, "internal", "internal error", request_id)

    def _list(
        self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str
    ) -> None:
        path = query.get("path", [""])[-1]
        if not path_ok(path, allow_empty=True):
            raise ApiProblem(400, "invalid_request", "invalid path")
        parts = path.split("/") if path else []
        if denied(parts):
            raise ApiProblem(403, "forbidden_path", "forbidden path")
        candidate = _resolve(cfg, parts)
        if candidate.is_symlink() or not candidate.is_dir():
            raise ApiProblem(400, "invalid_request", "not a directory")
        show_hidden = _parse_bool(query, "show_hidden", False)
        dirs_first = _parse_bool(query, "dirs_first", True)
        sort = query.get("sort", ["name"])[-1]
        if sort not in ("name", "size", "mtime"):
            raise ApiProblem(400, "invalid_request", "invalid sort")
        order = query.get("order", ["asc"])[-1]
        if order not in ("asc", "desc"):
            raise ApiProblem(400, "invalid_request", "invalid order")
        limit = _parse_int(query, "limit", 500)
        if not 1 <= limit <= 1000:
            raise ApiProblem(400, "invalid_request", "invalid limit")
        offset = 0
        cursor = query.get("cursor", [None])[-1]
        if cursor:
            try:
                offset = int(
                    base64.urlsafe_b64decode(
                        cursor + "=" * (-len(cursor) % 4)
                    ).decode()
                )
                if offset < 0:
                    raise ValueError
            except (ValueError, UnicodeDecodeError):
                raise ApiProblem(400, "invalid_request", "invalid cursor")

        entries = []
        skipped = 0
        for item in os.scandir(candidate):
            name = item.name
            try:
                name.encode("utf-8")
            except UnicodeEncodeError:
                skipped += 1
                continue
            entry_parts = parts + [name]
            if not show_hidden and name.startswith("."):
                continue
            if denied(entry_parts):
                continue
            entries.append(_entry(Path(item.path), name, "/".join(entry_parts)))

        entries.sort(key=lambda entry: entry["name"].encode("utf-8"))
        if sort == "name":
            entries.sort(
                key=lambda entry: entry["name"].encode("utf-8"),
                reverse=(order == "desc"),
            )
        else:
            entries.sort(key=lambda entry: entry[sort], reverse=(order == "desc"))
        if dirs_first:
            entries = [entry for entry in entries if entry["kind"] == "dir"] + [
                entry for entry in entries if entry["kind"] != "dir"
            ]

        page = entries[offset : offset + limit]
        next_offset = offset + limit
        next_cursor = (
            base64.urlsafe_b64encode(str(next_offset).encode())
            .rstrip(b"=")
            .decode()
            if next_offset < len(entries)
            else None
        )
        self._send_json(
            200,
            {
                "entries": page,
                "next_cursor": next_cursor,
                "skipped_count": skipped,
            },
            request_id,
        )

    def _stat(
        self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str
    ) -> None:
        if "path" not in query:
            raise ApiProblem(400, "invalid_request", "missing path")
        path = query["path"][-1]
        try:
            validate_path(path, allow_empty=False)
        except ValueError:
            raise ApiProblem(400, "invalid_request", "invalid path")
        parts = path.split("/")
        if denied(parts):
            raise ApiProblem(403, "forbidden_path", "forbidden path")
        candidate = _resolve(cfg, parts)
        try:
            entry = _entry(candidate, parts[-1], path)
        except FileNotFoundError:
            raise ApiProblem(404, "not_found", "no such file")
        self._send_json(200, entry, request_id)

    def _file(
        self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str
    ) -> None:
        if "path" not in query:
            raise ApiProblem(400, "invalid_request", "missing path")
        path = query["path"][-1]
        try:
            validate_path(path, allow_empty=False)
        except ValueError:
            raise ApiProblem(400, "invalid_request", "invalid path")
        parts = path.split("/")
        if denied(parts):
            raise ApiProblem(403, "forbidden_path", "forbidden path")
        candidate = _resolve(cfg, parts)
        try:
            st = candidate.lstat()
        except FileNotFoundError:
            raise ApiProblem(404, "not_found", "no such file")
        if not stat.S_ISREG(st.st_mode):
            raise ApiProblem(400, "invalid_request", "not a regular file")

        etag = _etag(st)
        range_header = self.headers.get("Range")
        if_range = self.headers.get("If-Range")
        if range_header and if_range is not None and if_range != etag:
            range_header = None

        if range_header is None:
            status = 200
            start = 0
            length = st.st_size
            extra: dict[str, str] = {}
        else:
            if st.st_size == 0:
                raise _bad_range(0)
            start, end = _parse_range(range_header, st.st_size)
            status = 206
            length = end - start + 1
            extra = {"Content-Range": f"bytes {start}-{end}/{st.st_size}"}

        self.send_response(status)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(length))
        self.send_header("X-Request-Id", request_id)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", etag)
        self.send_header(
            "Content-Disposition",
            "attachment; filename*=UTF-8''" + quote(parts[-1], safe=""),
        )
        for key, value in extra.items():
            self.send_header(key, value)
        self.end_headers()

        remaining = length
        with candidate.open("rb") as source:
            source.seek(start)
            while remaining > 0:
                chunk = source.read(min(65536, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


    def _mkdir(self, cfg: FakeConfig, request_id: str) -> None:
        self._writable(cfg)
        body = self._read_json()
        path = body.get("path")
        if not isinstance(path, str) or not path:
            raise ApiProblem(400, "invalid_request", "invalid path")
        parts, target = _target(cfg, path)
        parent = target.parent
        if not parent.exists():
            raise ApiProblem(404, "not_found", "missing parent")
        if not parent.is_dir():
            raise ApiProblem(409, "conflict", "parent is not a directory")
        if os.path.lexists(target):
            if target.is_dir() and not target.is_symlink():
                self._send_json(200, _entry_for(target, path), request_id)
                return
            raise ApiProblem(409, "exists", "target exists")
        try:
            target.mkdir(mode=0o700)
        except FileExistsError:
            raise ApiProblem(409, "exists", "target exists")
        self._send_json(201, _entry_for(target, path), request_id)

    def _rename(self, cfg: FakeConfig, request_id: str) -> None:
        self._writable(cfg)
        body = self._read_json()
        path = body.get("path")
        new_name = body.get("new_name")
        conflict = body.get("conflict", "reject")
        if not isinstance(path, str) or not path:
            raise ApiProblem(400, "invalid_request", "invalid path")
        _single_name(new_name)
        parts, source = _target(cfg, path)
        if not os.path.lexists(source):
            raise ApiProblem(404, "not_found", "no such file")
        if new_name == source.name:
            self._send_json(200, _entry_for(source, path), request_id)
            return
        target_parts = parts[:-1] + [new_name]
        if denied(target_parts):
            raise ApiProblem(403, "forbidden_path", "forbidden path")
        target = _conflict_target(source.parent, new_name, conflict)
        if os.path.lexists(target):
            _remove_path(target)
        os.rename(source, target)
        relative = "/".join(parts[:-1] + [target.name])
        self._send_json(200, _entry_for(target, relative), request_id)

    def _hash(self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str) -> None:
        if "path" not in query:
            raise ApiProblem(400, "invalid_request", "missing path")
        path = query["path"][-1]
        _, target = _target(cfg, path)
        try:
            before = target.lstat()
        except FileNotFoundError:
            raise ApiProblem(404, "not_found", "no such file")
        if not stat.S_ISREG(before.st_mode):
            raise ApiProblem(400, "invalid_request", "not a regular file")
        digest = hashlib.sha256()
        with target.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
            after = os.fstat(source.fileno())
        if (
            before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
            or before.st_ctime_ns != after.st_ctime_ns
        ):
            raise ApiProblem(409, "conflict", "file changed while hashing")
        self._send_json(
            200,
            {
                "sha256": digest.hexdigest(),
                "size": after.st_size,
                "mtime_ms": after.st_mtime_ns // 1_000_000,
            },
            request_id,
        )

    def _search(self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str) -> None:
        path = query.get("path", [""])[-1]
        q = query.get("q", [None])[-1]
        if not isinstance(q, str) or not 1 <= len(q.encode("utf-8")) <= 256:
            raise ApiProblem(400, "invalid_request", "invalid q")
        limit = _parse_int(query, "limit", 100)
        if not 1 <= limit <= 500:
            raise ApiProblem(400, "invalid_request", "invalid limit")
        parts, directory = _target(cfg, path, allow_empty=True)
        if not directory.is_dir() or directory.is_symlink():
            raise ApiProblem(400, "invalid_request", "not a directory")
        needle = q.casefold()
        matches: list[dict] = []
        skipped = 0

        def walk(current: Path, relative: list[str]) -> None:
            nonlocal skipped
            for item in os.scandir(current):
                name = item.name
                try:
                    name.encode("utf-8")
                except UnicodeEncodeError:
                    skipped += 1
                    continue
                entry_parts = relative + [name]
                if name.startswith(".") or denied(entry_parts):
                    continue
                entry = _entry(Path(item.path), name, "/".join(entry_parts))
                if needle in name.casefold():
                    matches.append(entry)
                if item.is_dir(follow_symlinks=False):
                    walk(Path(item.path), entry_parts)

        walk(directory, parts)
        matches.sort(key=lambda entry: entry["path"].encode("utf-8"))
        self._send_json(
            200,
            {
                "entries": matches[:limit],
                "truncated": False,
                "skipped_count": skipped,
            },
            request_id,
        )

    def _thumb(self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str) -> None:
        if "path" not in query:
            raise ApiProblem(400, "invalid_request", "missing path")
        _, target = _target(cfg, query["path"][-1])
        if not os.path.lexists(target):
            raise ApiProblem(404, "not_found", "no such file")
        raise ApiProblem(501, "not_implemented", "thumbnails are not implemented")

    def _upload_create(self, cfg: FakeConfig, request_id: str) -> None:
        self._writable(cfg)
        body = self._read_json()
        root = body.get("root")
        directory = body.get("dir")
        name = body.get("name")
        size = body.get("size")
        conflict = body.get("conflict", "reject")
        mtime_ms = body.get("mtime_ms")
        if root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such root")
        if not isinstance(directory, str):
            raise ApiProblem(400, "invalid_request", "invalid dir")
        _single_name(name)
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            raise ApiProblem(400, "invalid_request", "invalid size")
        if mtime_ms is not None and (not isinstance(mtime_ms, int) or isinstance(mtime_ms, bool)):
            raise ApiProblem(400, "invalid_request", "invalid mtime_ms")
        if conflict not in ("reject", "rename", "overwrite"):
            raise ApiProblem(400, "invalid_request", "invalid conflict")
        _, directory_path = _target(cfg, directory, allow_empty=True)
        if not directory_path.is_dir():
            raise ApiProblem(404, "not_found", "no such directory")
        relative = f"{directory}/{name}" if directory else name
        _, target = _target(cfg, relative)
        if os.path.lexists(target) and conflict == "reject":
            raise ApiProblem(409, "exists", "target exists")
        upload_id = _new_id()
        temp_dir = cfg.root / ".palmpc" / "tmp"
        temp_dir.mkdir(parents=True, exist_ok=True)
        temp_path = temp_dir / f"{upload_id}.part"
        temp_path.write_bytes(b"")
        temp_path.chmod(0o600)
        self.server.uploads[upload_id] = {
            "upload_id": upload_id,
            "root": cfg.root_id,
            "dir": directory,
            "name": name,
            "size": size,
            "offset": 0,
            "chunk_size": 8 * 1024 * 1024,
            "conflict": conflict,
            "mtime_ms": mtime_ms,
            "device_id": cfg.device_id,
            "state": "active",
            "temp": temp_path,
        }
        self._send_json(
            201,
            {
                "upload_id": upload_id,
                "offset": 0,
                "chunk_size": 8 * 1024 * 1024,
            },
            request_id,
        )

    def _upload_status(
        self, cfg: FakeConfig, upload_id: str, request_id: str, *, head: bool
    ) -> None:
        upload = self._upload(upload_id)
        if head:
            self._send_no_content(
                200,
                request_id,
                {
                    "Upload-Offset": str(upload["offset"]),
                    "Upload-Length": str(upload["size"]),
                    "Upload-Complete": "true" if upload["state"] == "completed" else "false",
                },
            )
            return
        self._send_json(
            200,
            {
                "upload_id": upload_id,
                "offset": upload["offset"],
                "size": upload["size"],
                "chunk_size": upload["chunk_size"],
                "state": upload["state"],
            },
            request_id,
        )

    def _upload_patch(self, cfg: FakeConfig, upload_id: str, request_id: str) -> None:
        upload = self._upload(upload_id)
        if upload["state"] == "completed":
            raise ApiProblem(409, "conflict", "upload is complete")
        raw_offset = self.headers.get("Upload-Offset")
        try:
            offset = int(raw_offset)
        except (TypeError, ValueError):
            raise ApiProblem(400, "invalid_request", "invalid Upload-Offset")
        if offset != upload["offset"]:
            raise ApiProblem(
                409,
                "offset_mismatch",
                "offset mismatch",
                {"Upload-Offset": str(upload["offset"])},
            )
        body = self._read_body()
        if not body or len(body) > upload["chunk_size"]:
            raise ApiProblem(400, "invalid_request", "invalid chunk size")
        if offset + len(body) > upload["size"]:
            raise ApiProblem(400, "invalid_request", "chunk exceeds declared size")
        with upload["temp"].open("ab") as target:
            target.write(body)
            target.flush()
            os.fsync(target.fileno())
        upload["offset"] += len(body)
        self._send_no_content(
            204, request_id, {"Upload-Offset": str(upload["offset"])}
        )

    def _upload_finish(self, cfg: FakeConfig, upload_id: str, request_id: str) -> None:
        body = self._read_json()
        sha256 = body.get("sha256")
        if not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256):
            raise ApiProblem(400, "invalid_request", "invalid sha256")
        upload = self._upload(upload_id)
        if upload["state"] == "completed":
            if upload.get("sha256") == sha256:
                self._send_json(200, upload["entry"], request_id)
            else:
                raise ApiProblem(409, "conflict", "different sha256")
            return
        if upload["offset"] != upload["size"]:
            raise ApiProblem(409, "conflict", "upload is incomplete")
        digest = hashlib.sha256()
        with upload["temp"].open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != sha256:
            upload["temp"].unlink(missing_ok=True)
            self.server.uploads.pop(upload_id, None)
            raise ApiProblem(422, "checksum_mismatch", "checksum mismatch")
        directory = cfg.root / upload["dir"] if upload["dir"] else cfg.root
        target = _conflict_target(directory, upload["name"], upload["conflict"])
        existed = os.path.lexists(target)
        if existed:
            _remove_path(target)
        os.replace(upload["temp"], target)
        if not existed:
            target.chmod(0o600)
        if upload["mtime_ms"] is not None:
            ns = upload["mtime_ms"] * 1_000_000
            os.utime(target, ns=(ns, ns))
        relative = f"{upload['dir']}/{target.name}" if upload["dir"] else target.name
        entry = _entry_for(target, relative)
        upload["state"] = "completed"
        upload["sha256"] = sha256
        upload["entry"] = entry
        self._send_json(201, entry, request_id)

    def _upload_delete(self, upload_id: str, request_id: str) -> None:
        if not re.fullmatch(r"[A-Za-z0-9_-]{22,64}", upload_id):
            raise ApiProblem(400, "invalid_request", "invalid upload id")
        upload = self.server.uploads.pop(upload_id, None)
        if upload is not None:
            upload["temp"].unlink(missing_ok=True)
        self._send_no_content(204, request_id)

    def _job_create(self, cfg: FakeConfig, request_id: str) -> None:
        self._writable(cfg)
        body = self._read_json()
        op = body.get("op")
        root = body.get("root")
        items = body.get("items")
        if op not in ("copy", "move", "delete"):
            raise ApiProblem(400, "invalid_request", "invalid op")
        if root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such root")
        if not isinstance(items, list) or not 1 <= len(items) <= 1000:
            raise ApiProblem(400, "invalid_request", "invalid items")
        dest_root = body.get("dest_root", root)
        dest_dir = body.get("dest_dir", "")
        conflict = body.get("conflict", "reject")
        permanent = body.get("permanent", False)
        if dest_root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such destination root")
        if op == "delete":
            if "dest_root" in body or "dest_dir" in body:
                raise ApiProblem(400, "invalid_request", "delete has no destination")
        else:
            if not isinstance(dest_dir, str):
                raise ApiProblem(400, "invalid_request", "invalid dest_dir")
            _, dest_path = _target(cfg, dest_dir, allow_empty=True)
            if not dest_path.is_dir():
                raise ApiProblem(404, "not_found", "no such destination directory")
        if conflict not in ("reject", "rename", "overwrite"):
            raise ApiProblem(400, "invalid_request", "invalid conflict")
        paths = []
        for item in items:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                raise ApiProblem(400, "invalid_request", "invalid item")
            _, source = _target(cfg, item["path"])
            if not os.path.lexists(source):
                raise ApiProblem(404, "not_found", "no such source")
            paths.append(item)
        job_id = _new_id()
        now = _now_ms()
        job = {
            "job_id": job_id,
            "op": op,
            "state": "queued",
            "created_ms": now,
            "started_ms": None,
            "finished_ms": None,
            "progress": {
                "files_total": len(items),
                "files_done": 0,
                "bytes_total": 0,
                "bytes_done": 0,
            },
            "items": [{"path": item["path"], "state": "pending"} for item in items],
            "request": {
                "op": op,
                "root": root,
                "dest_root": dest_root,
                "dest_dir": dest_dir,
                "conflict": conflict,
                "permanent": permanent,
                "items": items,
            },
        }
        self.server.jobs[job_id] = job
        threading.Thread(target=self._run_job, args=(cfg, job), daemon=True).start()
        self._send_json(202, {"job_id": job_id, "state": "queued"}, request_id)

    def _run_job(self, cfg: FakeConfig, job: dict) -> None:
        job["state"] = "running"
        job["started_ms"] = _now_ms()
        request = job["request"]
        for index, item in enumerate(request["items"]):
            entry = job["items"][index]
            if job["state"] == "cancelled":
                entry["state"] = "skipped"
                continue
            entry["state"] = "running"
            try:
                _, source = _target(cfg, item["path"])
                st = source.lstat()
                expect = item.get("expect")
                if expect is not None:
                    if (
                        expect.get("size") != st.st_size
                        or expect.get("mtime_ms") != st.st_mtime_ns // 1_000_000
                    ):
                        raise ApiProblem(409, "conflict", "source changed")
                size = st.st_size if stat.S_ISREG(st.st_mode) else 0
                job["progress"]["bytes_total"] += size
                if request["op"] == "delete":
                    if request["permanent"]:
                        _remove_path(source)
                    else:
                        _trash_path(cfg, source, item["path"], cfg.device_id)
                else:
                    directory = (
                        cfg.root / request["dest_dir"] if request["dest_dir"] else cfg.root
                    )
                    target = _conflict_target(
                        directory, source.name, request["conflict"]
                    )
                    if os.path.lexists(target):
                        _remove_path(target)
                    _copy_path(source, target)
                    if request["op"] == "move":
                        _remove_path(source)
                entry["state"] = "done"
                job["progress"]["bytes_done"] += size
            except ApiProblem as problem:
                entry["state"] = "failed"
                entry["error"] = {"code": problem.code, "message": problem.message}
            except Exception:
                entry["state"] = "failed"
                entry["error"] = {"code": "internal", "message": "internal error"}
            job["progress"]["files_done"] += 1
        if job["state"] != "cancelled":
            failed = any(item["state"] == "failed" for item in job["items"])
            job["state"] = "failed" if failed else "done"
        job["finished_ms"] = _now_ms()

    def _job_get(self, job_id: str, request_id: str) -> None:
        job = self.server.jobs.get(job_id)
        if job is None:
            raise ApiProblem(404, "not_found", "no such job")
        self._send_json(200, job, request_id)

    def _job_cancel(self, job_id: str, request_id: str) -> None:
        job = self.server.jobs.get(job_id)
        if job is None:
            raise ApiProblem(404, "not_found", "no such job")
        if job["state"] not in ("done", "failed", "cancelled"):
            job["state"] = "cancelled"
            for item in job["items"]:
                if item["state"] == "pending":
                    item["state"] = "skipped"
        self._send_json(
            202, {"job_id": job_id, "state": job["state"]}, request_id
        )

    def _trash_list(self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str) -> None:
        root = query.get("root", [None])[-1]
        if root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such root")
        limit = _parse_int(query, "limit", 100)
        if not 1 <= limit <= 1000:
            raise ApiProblem(400, "invalid_request", "invalid limit")
        offset = 0
        cursor = query.get("cursor", [None])[-1]
        if cursor:
            try:
                offset = int(
                    base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
                )
                if offset < 0:
                    raise ValueError
            except (ValueError, UnicodeDecodeError):
                raise ApiProblem(400, "invalid_request", "invalid cursor")
        items = _read_trash(cfg)
        page = items[offset : offset + limit]
        next_cursor = None
        if offset + limit < len(items):
            next_cursor = (
                base64.urlsafe_b64encode(str(offset + limit).encode())
                .rstrip(b"=")
                .decode()
            )
        self._send_json(
            200, {"items": page, "next_cursor": next_cursor}, request_id
        )

    def _trash_restore(self, cfg: FakeConfig, request_id: str) -> None:
        self._writable(cfg)
        body = self._read_json()
        root = body.get("root")
        trash_id = body.get("trash_id")
        conflict = body.get("conflict", "reject")
        if root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such root")
        if not isinstance(trash_id, str):
            raise ApiProblem(400, "invalid_request", "invalid trash_id")
        directory = _trash_root(cfg)
        payload = directory / trash_id
        record = directory / f"{trash_id}.json"
        if not payload.exists() or not record.exists():
            raise ApiProblem(404, "not_found", "no such trash item")
        metadata = json.loads(record.read_text())
        parts, target = _target(cfg, metadata["original_path"])
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        destination = _conflict_target(target.parent, target.name, conflict)
        if os.path.lexists(destination):
            _remove_path(destination)
        shutil.move(str(payload), str(destination))
        record.unlink(missing_ok=True)
        self._send_json(
            200, _entry_for(destination, "/".join(parts)), request_id
        )

    def _trash_empty(self, cfg: FakeConfig, query: dict[str, list[str]], request_id: str) -> None:
        root = query.get("root", [None])[-1]
        if root != cfg.root_id:
            raise ApiProblem(404, "not_found", "no such root")
        directory = _trash_root(cfg)
        for item in directory.iterdir():
            if item.is_dir() and not item.is_symlink():
                shutil.rmtree(item)
            else:
                item.unlink()
        self._send_no_content(204, request_id)

    def _devices(self, cfg: FakeConfig, request_id: str) -> None:
        now = _now_ms()
        self._send_json(
            200,
            {
                "devices": [
                    {
                        "device_id": cfg.device_id,
                        "name": cfg.device_name,
                        "paired_ms": cfg.paired_ms or now,
                        "last_seen_ms": now,
                        "current": True,
                    }
                ]
            },
            request_id,
        )


def start_fake_agent(base: Path, *, writable: bool = True) -> FakeAgent:
    server_dir = base / "server"
    client_dir = base / "client"
    root = base / "root"
    seed_root(root)

    server_identity = Identity.load_or_create(server_dir, "fake-agent")
    client_identity = Identity.load_or_create(client_dir, "fake-client")
    config = FakeConfig(
        root=root,
        root_id="home",
        agent_id=cert_agent_id(server_identity.cert_der),
        agent_name="fake-fedora",
        writable=writable,
        device_id=cert_agent_id(client_identity.cert_der),
        device_name="fake-client",
        paired_ms=_now_ms(),
    )

    server = QuietHTTPServer(("127.0.0.1", 0), Handler)
    server.config = config
    server.uploads = {}
    server.jobs = {}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.load_cert_chain(
        str(server_dir / "device.crt"), str(server_dir / "device.key")
    )
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(cadata=client_identity.cert_pem.decode())
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return FakeAgent(
        host="127.0.0.1",
        port=server.server_address[1],
        fp=cert_fingerprint(server_identity.cert_der),
        agent_id=config.agent_id,
        cert_path=client_dir / "device.crt",
        key_path=client_dir / "device.key",
        root_id=config.root_id,
        root=root,
        server=server,
    )
