import argparse
import json
import os
import secrets
import sys
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time

import uvicorn

from backend.auth import DEVICE_PERMISSIONS, issue_device
from backend.storage import Storage

LAN_NETWORKS = tuple(IPv4Network(network) for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def serve(host: str, *, lan_debug: bool = False) -> None:
    uvicorn.run(
        "backend.main:app", host=host, port=18470, workers=1, access_log=False,
        proxy_headers=not lan_debug, forwarded_allow_ips="127.0.0.1",
        timeout_graceful_shutdown=15,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the single-process Daymote API.")
    parser.add_argument("--lan-debug", metavar="PRIVATE_IPV4", type=IPv4Address)
    parser.add_argument("--lan-provision", choices=DEVICE_PERMISSIONS, help="Issue one disposable debug token to private stdout.")
    args = parser.parse_args()
    if args.lan_debug is None:
        if args.lan_provision is not None:
            parser.error("--lan-provision requires --lan-debug.")
        serve("127.0.0.1")
        return
    if not any(args.lan_debug in network for network in LAN_NETWORKS):
        parser.error("--lan-debug needs a private IPv4 address assigned to this machine.")
    if args.lan_provision is None:
        parser.error("--lan-debug requires explicit --lan-provision.")

    print("LAN DEBUG uses unencrypted HTTP and disposable data. Use a trusted private network.", file=sys.stderr)
    with TemporaryDirectory(prefix="daymote-lan-") as directory:
        db_path = Path(directory) / "debug.sqlite3"
        storage = Storage(db_path)
        storage.initialize()
        expires_at = int(time()) + 3600
        device_id, token = issue_device(storage, args.lan_provision, expires_at)
        os.environ.update(
            DAYMOTE_DB_PATH=str(db_path),
            DAYMOTE_OWNER_SECRET=secrets.token_urlsafe(32),
            DAYMOTE_SECURE_COOKIE="true",
            DAYMOTE_ENABLE_CAPTURE_BRIDGE="false",
            DAYMOTE_WEB_ORIGIN="https://daymote-lan.invalid",
        )
        print(json.dumps({"id": device_id, "role": args.lan_provision, "expires_at": expires_at, "token": token}), flush=True)
        serve(str(args.lan_debug), lan_debug=True)


if __name__ == "__main__":
    main()
