from __future__ import annotations

import hashlib
import http.client
import json
import os
import ssl
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlencode

from .crypto import cert_fingerprint, constant_time_eq


class PinMismatch(Exception):
    pass


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message


@dataclass
class Response:
    status: int
    headers: dict[str, str]
    body: bytes
    content_type: str


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(
        self,
        host: str,
        port: int,
        context: ssl.SSLContext,
        expected_fp: str,
        timeout: float = 30.0,
    ):
        super().__init__(host, port, context=context, timeout=timeout)
        self.expected_fp = expected_fp
        self.peer_fp: str | None = None
        self.peer_cert_der: bytes | None = None

    def connect(self) -> None:
        super().connect()
        der = self.sock.getpeercert(binary_form=True)
        if der is None:
            self.close()
            raise PinMismatch("server presented no certificate")
        fp = cert_fingerprint(der)
        if not constant_time_eq(fp, self.expected_fp):
            self.close()
            raise PinMismatch(f"pin mismatch: expected {self.expected_fp}, got {fp}")
        self.peer_fp = fp
        self.peer_cert_der = der


def make_context(identity: tuple[Path, Path] | None = None) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    if identity is not None:
        cert_path, key_path = identity
        context.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    return context


def _query(**params) -> str:
    clean: dict[str, str] = {}
    for key, value in params.items():
        if value is None:
            continue
        if isinstance(value, bool):
            value = "true" if value else "false"
        clean[key] = str(value)
    return ("?" + urlencode(clean)) if clean else ""


def _api_error(status: int, data: bytes, content_type: str) -> ApiError:
    code = "http_error"
    message = data.decode("utf-8", "replace")[:500]
    if "json" in content_type:
        try:
            error = json.loads(data)["error"]
            code = error.get("code", code)
            message = error.get("message", message)
        except (KeyError, ValueError, TypeError):
            pass
    return ApiError(status, code, message)


class PalmpcClient:
    def __init__(
        self,
        host: str,
        port: int,
        expected_fp: str,
        cert_path: Path | None = None,
        key_path: Path | None = None,
        timeout: float = 30.0,
    ):
        self.host = host
        self.port = port
        self.expected_fp = expected_fp
        self.timeout = timeout
        self.identity = (cert_path, key_path) if cert_path and key_path else None

    def _connect(self) -> PinnedHTTPSConnection:
        return PinnedHTTPSConnection(
            self.host,
            self.port,
            make_context(self.identity),
            self.expected_fp,
            self.timeout,
        )

    def request_full(
        self,
        method: str,
        path: str,
        *,
        json_body=None,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> Response:
        request_headers = {"Connection": "close", "Accept": "application/json"}
        if headers:
            request_headers.update(headers)
        if json_body is not None:
            if body is not None:
                raise ValueError("pass json_body or body, not both")
            body = json.dumps(json_body).encode()
            request_headers["Content-Type"] = "application/json"
        connection = self._connect()
        try:
            connection.request(method, path, body=body, headers=request_headers)
            response = connection.getresponse()
            data = response.read()
            status = response.status
            response_headers = {
                key.lower(): value for key, value in response.getheaders()
            }
            content_type = response_headers.get("content-type", "")
        finally:
            connection.close()
        return Response(status, response_headers, data, content_type)

    def request(
        self,
        method: str,
        path: str,
        *,
        json_body=None,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ):
        response = self.request_full(
            method, path, json_body=json_body, body=body, headers=headers
        )
        if response.status >= 400:
            raise _api_error(response.status, response.body, response.content_type)
        if not response.body:
            return None
        if "json" in response.content_type:
            return json.loads(response.body)
        return response.body

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)

    def info(self):
        return self.get("/v1/info")

    def health(self):
        return self.get("/v1/health")

    def roots(self):
        return self.get("/v1/roots")

    def list(
        self,
        root: str,
        path: str = "",
        *,
        cursor: str | None = None,
        limit: int | None = None,
        sort: str | None = None,
        order: str | None = None,
        dirs_first: bool | None = None,
        show_hidden: bool | None = None,
    ):
        query = _query(
            path=path,
            cursor=cursor,
            limit=limit,
            sort=sort,
            order=order,
            dirs_first=dirs_first,
            show_hidden=show_hidden,
        )
        return self.get(f"/v1/fs/{quote(root, safe='')}/list{query}")

    def stat(self, root: str, path: str):
        return self.get(f"/v1/fs/{quote(root, safe='')}/stat{_query(path=path)}")

    def file_etag(self, root: str, path: str) -> str:
        url = f"/v1/fs/{quote(root, safe='')}/file{_query(path=path)}"
        headers = {"Accept": "application/octet-stream"}
        response = self.request_full(
            "GET", url, headers={**headers, "Range": "bytes=0-0"}
        )
        if response.status == 416:
            response = self.request_full("GET", url, headers=headers)
        if response.status not in (200, 206):
            raise _api_error(response.status, response.body, response.content_type)
        etag = response.headers.get("etag")
        if not etag:
            raise ApiError(response.status, "internal", "missing ETag")
        return etag

    def mkdir(self, root: str, path: str):
        return self.request(
            "POST",
            f"/v1/fs/{quote(root, safe='')}/mkdir",
            json_body={"path": path},
        )

    def rename(self, root: str, path: str, new_name: str, conflict: str = "reject"):
        body = {"path": path, "new_name": new_name}
        if conflict != "reject":
            body["conflict"] = conflict
        return self.request(
            "POST", f"/v1/fs/{quote(root, safe='')}/rename", json_body=body
        )

    def hash(self, root: str, path: str):
        return self.get(f"/v1/fs/{quote(root, safe='')}/hash{_query(path=path)}")

    def search(self, root: str, path: str = "", q: str = "", limit: int | None = None):
        return self.get(
            f"/v1/fs/{quote(root, safe='')}/search"
            f"{_query(path=path, q=q, limit=limit)}"
        )

    def thumb(self, root: str, path: str, size: int | None = None) -> Response:
        return self.request_full(
            "GET",
            f"/v1/fs/{quote(root, safe='')}/thumb{_query(path=path, size=size)}",
            headers={"Accept": "image/jpeg"},
        )

    def upload_create(
        self,
        root: str,
        directory: str,
        name: str,
        size: int,
        *,
        mtime_ms: int | None = None,
        conflict: str | None = None,
    ):
        body = {"root": root, "dir": directory, "name": name, "size": size}
        if mtime_ms is not None:
            body["mtime_ms"] = mtime_ms
        if conflict is not None:
            body["conflict"] = conflict
        return self.request("POST", "/v1/uploads", json_body=body)

    def upload_status(self, upload_id: str):
        return self.get(f"/v1/uploads/{quote(upload_id, safe='')}")

    def upload_head(self, upload_id: str) -> Response:
        return self.request_full(
            "HEAD", f"/v1/uploads/{quote(upload_id, safe='')}"
        )

    def upload_patch(self, upload_id: str, offset: int, data: bytes) -> Response:
        return self.request_full(
            "PATCH",
            f"/v1/uploads/{quote(upload_id, safe='')}",
            body=data,
            headers={
                "Upload-Offset": str(offset),
                "Content-Type": "application/offset+octet-stream",
            },
        )

    def upload_finish(self, upload_id: str, sha256: str):
        return self.request(
            "POST",
            f"/v1/uploads/{quote(upload_id, safe='')}/finish",
            json_body={"sha256": sha256},
        )

    def upload_delete(self, upload_id: str):
        return self.request(
            "DELETE", f"/v1/uploads/{quote(upload_id, safe='')}"
        )

    def job_create(
        self,
        op: str,
        root: str,
        items: list[dict],
        *,
        dest_root: str | None = None,
        dest_dir: str | None = None,
        conflict: str | None = None,
        permanent: bool | None = None,
    ):
        body = {"op": op, "root": root, "items": items}
        if dest_root is not None:
            body["dest_root"] = dest_root
        if dest_dir is not None:
            body["dest_dir"] = dest_dir
        if conflict is not None:
            body["conflict"] = conflict
        if permanent is not None:
            body["permanent"] = permanent
        return self.request("POST", "/v1/jobs", json_body=body)

    def job_get(self, job_id: str):
        return self.get(f"/v1/jobs/{quote(job_id, safe='')}")

    def job_cancel(self, job_id: str):
        return self.request("DELETE", f"/v1/jobs/{quote(job_id, safe='')}")

    def trash_list(self, root: str, cursor: str | None = None, limit: int | None = None):
        return self.get(f"/v1/trash{_query(root=root, cursor=cursor, limit=limit)}")

    def trash_restore(
        self, root: str, trash_id: str, conflict: str | None = None
    ):
        body = {"root": root, "trash_id": trash_id}
        if conflict is not None:
            body["conflict"] = conflict
        return self.request("POST", "/v1/trash/restore", json_body=body)

    def trash_empty(self, root: str):
        return self.request("DELETE", f"/v1/trash{_query(root=root)}")

    def devices(self):
        return self.get("/v1/devices")

    def revoke_self(self):
        return self.request("DELETE", "/v1/devices/self")

    def download(
        self,
        root: str,
        path: str,
        dest: str | Path,
        *,
        resume: bool = True,
        etag: str | None = None,
        expected_sha256: str | None = None,
    ) -> str:
        destination = Path(dest)
        offset = destination.stat().st_size if resume and destination.exists() else 0
        headers = {"Accept": "application/octet-stream", "Connection": "close"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
            if etag:
                headers["If-Range"] = etag
        connection = self._connect()
        try:
            connection.request(
                "GET",
                f"/v1/fs/{quote(root, safe='')}/file{_query(path=path)}",
                headers=headers,
            )
            response = connection.getresponse()
            if response.status == 416 and offset:
                response.read()
                connection.close()
                destination.unlink()
                return self.download(
                    root,
                    path,
                    destination,
                    resume=False,
                    expected_sha256=expected_sha256,
                )
            if response.status not in (200, 206):
                data = response.read()
                raise _api_error(
                    response.status,
                    data,
                    response.getheader("Content-Type", ""),
                )
            append = bool(offset and response.status == 206)
            digest = hashlib.sha256()
            if append:
                with destination.open("rb") as existing:
                    for chunk in iter(lambda: existing.read(1024 * 1024), b""):
                        digest.update(chunk)
            with destination.open("ab" if append else "wb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    digest.update(chunk)
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
        finally:
            connection.close()
        actual = digest.hexdigest()
        if expected_sha256 and actual != expected_sha256:
            raise ApiError(422, "checksum_mismatch", f"got {actual}")
        return actual
