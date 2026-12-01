"""Local administration of the single-owner Daymote database."""

import argparse
import json
import re
from pathlib import Path
from time import time

from backend.auth import DEVICE_PERMISSIONS, issue_device
from backend.storage import Storage

DAY = 86_400


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path, help="Explicit path to the private Daymote SQLite database.")
    commands = parser.add_subparsers(dest="command", required=True)
    issue = commands.add_parser("issue-device", help="Print a new device credential once to private stdout.")
    issue.add_argument("role", choices=DEVICE_PERMISSIONS)
    issue.add_argument("--days", type=int, default=90, choices=range(1, 366), metavar="1–365")
    commands.add_parser("list-devices", help="List IDs, roles, expiries and revocations.")
    revoke = commands.add_parser("revoke-device", help="Revoke one device by its public ID.")
    revoke.add_argument("device_id")
    commands.add_parser("migrate-sp1", help="Migrate an explicitly selected isolated Daymote SP1 fixture.")
    args = parser.parse_args()
    if args.command != "issue-device" and not args.db.is_file():
        parser.error("Choose an existing Daymote database.")
    storage = Storage(args.db)
    try:
        storage.initialize(migrate_sp1=args.command == "migrate-sp1")
        if args.command == "issue-device":
            expires_at = int(time()) + args.days * DAY
            device_id, token = issue_device(storage, args.role, expires_at)
            print(json.dumps({"id": device_id, "role": args.role, "expires_at": expires_at, "token": token}))
        elif args.command == "list-devices":
            print(json.dumps(storage.list_devices()))
        elif args.command == "revoke-device":
            if not re.fullmatch(r"[a-f0-9]{32}", args.device_id):
                parser.error("Use the public device ID.")
            if not storage.revoke_device(args.device_id, int(time())):
                parser.error("Device ID was not found.")
    except RuntimeError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
