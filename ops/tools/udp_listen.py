#!/usr/bin/env python3
from __future__ import annotations

import argparse
import socket


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=47821)
    parser.add_argument("--count", type=int, default=0, help="0 = run until interrupted")
    parser.add_argument("--timeout", type=float, default=None)
    args = parser.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if args.timeout is not None:
        sock.settimeout(args.timeout)
    sock.bind((args.bind, args.port))
    print(f"listening udp {args.bind}:{args.port}", flush=True)

    seen = 0
    try:
        while args.count == 0 or seen < args.count:
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                print("timeout", flush=True)
                break
            seen += 1
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                text = data.hex()
            print(f"{addr[0]}:{addr[1]} {len(data)}B {text}", flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        sock.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
