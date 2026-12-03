#!/usr/bin/env python3
from __future__ import annotations

import argparse
import socket
import time

try:
    from zeroconf import ServiceBrowser, Zeroconf
except ImportError:
    raise SystemExit("install zeroconf first: python -m pip install zeroconf")


class Listener:
    def __init__(self) -> None:
        self.found: dict[str, str] = {}

    def add_service(self, zeroconf: Zeroconf, service_type: str, name: str) -> None:
        info = zeroconf.get_service_info(service_type, name)
        if info is None:
            return
        addresses = ", ".join(socket.inet_ntoa(addr) for addr in info.addresses)
        props = {
            key.decode("utf-8", "replace"): value.decode("utf-8", "replace")
            for key, value in (info.properties or {}).items()
            if value is not None
        }
        line = f"{name} {addresses}:{info.port} {props}"
        self.found[name] = line
        print(f"ADD {line}", flush=True)

    def update_service(self, zeroconf: Zeroconf, service_type: str, name: str) -> None:
        print(f"UPDATE {name}", flush=True)

    def remove_service(self, zeroconf: Zeroconf, service_type: str, name: str) -> None:
        print(f"REMOVE {name}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--service", default="_palmpc._tcp.local.")
    parser.add_argument("--timeout", type=float, default=20.0)
    args = parser.parse_args()

    zeroconf = Zeroconf()
    listener = Listener()
    ServiceBrowser(zeroconf, args.service, listener)
    print(f"browsing {args.service} for {args.timeout:.0f}s", flush=True)
    try:
        time.sleep(args.timeout)
    finally:
        zeroconf.close()
    if not listener.found:
        print("no services found", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
