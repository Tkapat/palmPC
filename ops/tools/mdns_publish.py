#!/usr/bin/env python3
from __future__ import annotations

import argparse
import socket
import time

try:
    from zeroconf import ServiceInfo, Zeroconf
except ImportError:
    raise SystemExit("install zeroconf first: python -m pip install zeroconf")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--service", default="_palmpc._tcp.local.")
    parser.add_argument("--name", default="palmpc-test")
    parser.add_argument("--address", required=True)
    parser.add_argument("--port", type=int, default=47820)
    parser.add_argument("--id", default="test-device")
    args = parser.parse_args()

    zeroconf = Zeroconf()
    info = ServiceInfo(
        args.service,
        f"{args.name}.{args.service}",
        addresses=[socket.inet_aton(args.address)],
        port=args.port,
        properties={"v": "1", "id": args.id},
    )
    zeroconf.register_service(info)
    print(
        f"published {args.name} {args.service} {args.address}:{args.port} id={args.id}; Ctrl-C to stop",
        flush=True,
    )
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        zeroconf.unregister_service(info)
        zeroconf.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
