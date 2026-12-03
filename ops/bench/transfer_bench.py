#!/usr/bin/env python3
"""Measure palmPC upload/download throughput with the reference client.

Point it at a running daemon. For a real hotspot number, run this on the phone
(or from a second client) so the bytes cross Wi-Fi; loopback only measures the
agent's own overhead. One CSV row per run; SHA-256 is verified on every transfer.

Example (loopback against the installed daemon needs a paired cert/key):
    python3 ops/bench/transfer_bench.py \
        --url https://127.0.0.1:47820 --fp <fp> \
        --cert device.crt --key device.key --root home \
        --bytes 1073741824 --runs 3 --chunk 8388608 \
        --csv ops/bench/results/palmpc-loopback.csv
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlparse

OPS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(OPS / "refclient"))

from palmpc_ref.client import PalmpcClient  # noqa: E402


def make_client(args) -> PalmpcClient:
    parsed = urlparse(args.url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 47820
    return PalmpcClient(host, port, args.fp, Path(args.cert), Path(args.key))


def upload(client, root: str, directory: str, name: str, data: bytes, chunk: int) -> None:
    created = client.upload_create(root, directory, name, len(data))
    upload_id = created["upload_id"]
    offset = 0
    while offset < len(data):
        response = client.upload_patch(upload_id, offset, data[offset : offset + chunk])
        assert response.status == 204, response.status
        offset = int(response.headers["upload-offset"])
    entry = client.upload_finish(upload_id, hashlib.sha256(data).hexdigest())
    assert entry["size"] == len(data), entry


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True, help="https://host:port")
    parser.add_argument("--fp", required=True, help="pinned server fingerprint")
    parser.add_argument("--cert", required=True)
    parser.add_argument("--key", required=True)
    parser.add_argument("--root", default="home")
    parser.add_argument("--dir", default="bench", help="directory inside the root")
    parser.add_argument("--bytes", type=int, default=1024 * 1024)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--chunk", type=int, default=8 * 1024 * 1024)
    parser.add_argument("--direction", choices=["upload", "download", "both"], default="both")
    parser.add_argument("--csv", help="append results to this CSV file")
    args = parser.parse_args()

    client = make_client(args)
    data = os.urandom(args.bytes)
    digest = hashlib.sha256(data).hexdigest()
    client.mkdir(args.root, args.dir) if args.dir else None
    stamp = int(time.time())
    rows: list[list[object]] = []

    with tempfile.TemporaryDirectory(prefix="palmpc-bench-") as tmp:
        for run in range(args.runs):
            name = f"bench-{stamp}-{run}.bin"
            remote = f"{args.dir}/{name}" if args.dir else name

            if args.direction in ("upload", "both"):
                started = time.perf_counter()
                upload(client, args.root, args.dir, name, data, args.chunk)
                seconds = time.perf_counter() - started
                rows.append(["upload", run, args.bytes, seconds, args.bytes / seconds / 1e6])

            if args.direction in ("download", "both"):
                destination = Path(tmp) / name
                started = time.perf_counter()
                got = client.download(args.root, remote, destination, resume=False)
                seconds = time.perf_counter() - started
                assert got == digest, got
                rows.append(["download", run, args.bytes, seconds, args.bytes / seconds / 1e6])

            print(
                f"run {run + 1}/{args.runs}: "
                + ", ".join(f"{row[0]} {row[4]:.1f} MB/s" for row in rows[-2:])
            )

    for row in rows:
        print(
            f"{row[0]:8} run={row[1]} bytes={row[2]} "
            f"seconds={row[3]:.3f} MBps={row[4]:.2f}"
        )

    if args.csv:
        path = Path(args.csv)
        path.parent.mkdir(parents=True, exist_ok=True)
        new = not path.exists()
        with path.open("a", newline="") as handle:
            writer = csv.writer(handle)
            if new:
                writer.writerow(["direction", "run", "bytes", "seconds", "mbps"])
            writer.writerows(rows)
        print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
