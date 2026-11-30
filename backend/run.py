import argparse
import os
import secrets
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from backend.auth import required_secret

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
    args = parser.parse_args()
    if args.lan_debug is None:
        serve("127.0.0.1")
        return
    if not any(args.lan_debug in network for network in LAN_NETWORKS):
        parser.error("--lan-debug needs a private IPv4 address assigned to this machine.")
    try:
        token = required_secret("DAYMOTE_LAN_DEVICE_TOKEN")
    except RuntimeError as error:
        parser.error(str(error))
    if token in (os.environ.get("DAYMOTE_DEVICE_TOKEN"), os.environ.get("DAYMOTE_OWNER_SECRET")):
        parser.error("Use a fresh LAN token.")

    print("LAN DEBUG: unencrypted HTTP. Use only disposable data on a trusted private network.", flush=True)
    with TemporaryDirectory(prefix="daymote-lan-") as directory:
        os.environ.update(
            DAYMOTE_DB_PATH=str(Path(directory) / "debug.sqlite3"),
            DAYMOTE_OWNER_SECRET=secrets.token_urlsafe(32),
            DAYMOTE_DEVICE_TOKEN=token,
            DAYMOTE_SECURE_COOKIE="true",
            DAYMOTE_WEB_ORIGIN="https://daymote-lan.invalid",
        )
        serve(str(args.lan_debug), lan_debug=True)


if __name__ == "__main__":
    main()
