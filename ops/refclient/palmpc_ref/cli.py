from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from .client import ApiError, PalmpcClient, PinMismatch
from .pairing import pair
from .state import State


def default_state_dir() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME")
    return (Path(base) if base else Path.home() / ".config") / "palmpc-ref"


def emit(value) -> None:
    if isinstance(value, (dict, list)):
        print(json.dumps(value, indent=2, sort_keys=True))
    elif value is not None:
        print(value)


def build_client(args) -> PalmpcClient:
    state_dir = Path(args.state_dir)
    cert = Path(args.cert) if args.cert else state_dir / "device.crt"
    key = Path(args.key) if args.key else state_dir / "device.key"
    if args.host:
        if not args.fp:
            raise SystemExit("--host requires --fp; pin verification is mandatory")
        return PalmpcClient(args.host, args.port or 47820, args.fp, cert, key)
    agent = State(state_dir).select(args.agent_id)
    return PalmpcClient(agent.host, args.port or agent.port, agent.fp, cert, key)


def common_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--state-dir", default=str(default_state_dir()))
    parser.add_argument("--agent-id")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--fp")
    parser.add_argument("--cert")
    parser.add_argument("--key")
    return parser


def build_parser() -> argparse.ArgumentParser:
    common = common_parser()
    parser = argparse.ArgumentParser(prog="palmpc-ref")
    sub = parser.add_subparsers(dest="command", required=True)

    pair_parser = sub.add_parser("pair", parents=[common])
    pair_parser.add_argument("--qr")
    pair_parser.add_argument("--sec")
    pair_parser.add_argument("--device-name")

    sub.add_parser("info", parents=[common])
    sub.add_parser("health", parents=[common])
    sub.add_parser("roots", parents=[common])

    ls_parser = sub.add_parser("ls", parents=[common])
    ls_parser.add_argument("root")
    ls_parser.add_argument("path", nargs="?", default="")
    ls_parser.add_argument("--cursor")
    ls_parser.add_argument("--limit", type=int)
    ls_parser.add_argument("--sort", choices=["name", "size", "mtime"])
    ls_parser.add_argument("--order", choices=["asc", "desc"])
    ls_parser.add_argument("--dirs-first", action="store_true", default=None)
    ls_parser.add_argument("--show-hidden", action="store_true", default=None)

    stat_parser = sub.add_parser("stat", parents=[common])
    stat_parser.add_argument("root")
    stat_parser.add_argument("path")

    etag_parser = sub.add_parser("file-etag", parents=[common])
    etag_parser.add_argument("root")
    etag_parser.add_argument("path")

    download_parser = sub.add_parser("download", parents=[common])
    download_parser.add_argument("root")
    download_parser.add_argument("path")
    download_parser.add_argument("dest")
    download_parser.add_argument("--etag")
    download_parser.add_argument("--sha256")
    download_parser.add_argument("--no-resume", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "pair":
            result = pair(
                Path(args.state_dir),
                host=args.host,
                port=args.port,
                fp=args.fp,
                sec=args.sec,
                qr=args.qr,
                device_name=args.device_name,
            )
            emit(result)
            print(f"SAS: {result['sas']} (compare with the laptop)", file=sys.stderr)
            return 0

        client = build_client(args)

        if args.command == "info":
            emit(client.info())
        elif args.command == "health":
            emit(client.health())
        elif args.command == "roots":
            emit(client.roots())
        elif args.command == "ls":
            emit(
                client.list(
                    args.root,
                    args.path,
                    cursor=args.cursor,
                    limit=args.limit,
                    sort=args.sort,
                    order=args.order,
                    dirs_first=args.dirs_first,
                    show_hidden=args.show_hidden,
                )
            )
        elif args.command == "stat":
            emit(client.stat(args.root, args.path))
        elif args.command == "file-etag":
            emit(client.file_etag(args.root, args.path))
        elif args.command == "download":
            emit(
                client.download(
                    args.root,
                    args.path,
                    args.dest,
                    resume=not args.no_resume,
                    etag=args.etag,
                    expected_sha256=args.sha256,
                )
            )
        return 0
    except (ApiError, PinMismatch, KeyError, ValueError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
