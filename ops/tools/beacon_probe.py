#!/usr/bin/env python3
from __future__ import annotations

import argparse
import secrets
import socket
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "refclient"))

from palmpc_ref.crypto import beacon_bytes


def default_gateway() -> str | None:
    try:
        for line in Path("/proc/net/route").read_text().splitlines()[1:]:
            fields = line.split()
            if len(fields) > 2 and fields[1] == "00000000":
                return socket.inet_ntoa(bytes.fromhex(fields[2])[::-1])
    except OSError:
        pass
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", help="target IP; defaults to the default gateway")
    parser.add_argument("--port", type=int, default=47821)
    parser.add_argument("--id", default=secrets.token_hex(8))
    parser.add_argument("--agent-port", type=int, default=47820)
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--interval", type=float, default=1.0)
    args = parser.parse_args()

    host = args.host or default_gateway()
    if not host:
        raise SystemExit("no default gateway found; pass --host")

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        for index in range(args.count):
            data = beacon_bytes(args.id, args.agent_port, int(time.time()))
            sock.sendto(data, (host, args.port))
            print(f"sent {len(data)}B to {host}:{args.port} {data.decode()}", flush=True)
            if index + 1 < args.count:
                time.sleep(args.interval)
    finally:
        sock.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
