"""Quiesced Daymote database and original-media snapshots."""

import argparse
import json
import os
import re
import shutil
import sqlite3
import sys
from contextlib import closing, contextmanager
from hashlib import file_digest
from pathlib import Path

from backend.maintenance import database_lock_path, exclusive_file
from backend.media_policy import MediaPolicy, check_media_root, check_private_path
from backend.media_storage import (
    KEY, MARKER, MediaError, MediaRoot, MediaStore, ReconcileReport, open_verified, regular_path, sync_directory,
    sync_object_directory,
)
from backend.storage import SCHEMA_VERSION, Storage

DATABASE = "daymote.sqlite3"
MEDIA = "media"
COMPLETE = "snapshot.json"
CHUNK = 64 * 1024


@contextmanager
def read_database(source: Path):
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        yield db


def check_database(db: sqlite3.Connection, *, thorough: bool = False) -> None:
    check = "integrity_check" if thorough else "quick_check"
    if [row[0] for row in db.execute(f"PRAGMA {check}")] != ["ok"]:
        raise RuntimeError("SQLite integrity check failed.")
    if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise RuntimeError("SQLite foreign key check failed.")


def copy_database(source: Path, destination: Path) -> None:
    """Legacy metadata-only copy. Keep the exclusive-create behavior for existing callers."""
    source = check_private_path(source, "Database")
    destination = check_private_path(destination, "Destination")
    if not regular_path(source):
        raise RuntimeError("Choose an existing private database.")
    with read_database(source) as original:
        os.close(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            with closing(sqlite3.connect(destination)) as copy:
                original.backup(copy)
                check_database(copy)
        except BaseException:
            destination.unlink()
            raise


@contextmanager
def stopped_store(database: Path, media: Path):
    database = check_private_path(database, "Database")
    if not regular_path(database):
        raise RuntimeError("Choose an existing private Daymote database.")
    media = check_media_root(media, database)
    with exclusive_file(database_lock_path(database), create=True):
        with read_database(database) as db:
            owner = current_owner(db)
        root = MediaRoot(media, owner, create=False)
        with exclusive_file(media / MARKER):
            yield database, root, owner


def current_owner(db: sqlite3.Connection) -> str:
    if db.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
        raise RuntimeError("Snapshot maintenance requires the current Daymote schema.")
    owner = Storage._owner_id(db)
    if not KEY.fullmatch(owner):
        raise RuntimeError("Invalid Daymote owner binding.")
    return owner


def reconcile_store(database: Path, media: Path) -> ReconcileReport:
    with stopped_store(database, media) as (database, root, _):
        return MediaStore(Storage(database), root, MediaPolicy.from_environment()).reconcile()


def inventory(database: Path) -> tuple[str, list[sqlite3.Row]]:
    with read_database(database) as db:
        check_database(db, thorough=True)
        owner = current_owner(db)
        rows = db.execute(
            "SELECT owner_id, storage_key, size_bytes, sha256, mime_type, kind, state FROM memory_assets ORDER BY storage_key"
        ).fetchall()
        if db.execute("""
            SELECT 1 FROM memories m WHERE (m.state = 'pending') <> EXISTS (
                SELECT 1 FROM memory_assets a
                WHERE a.owner_id = m.owner_id AND a.memory_id = m.id AND a.state = 'pending'
            ) LIMIT 1
            """).fetchone():
            raise RuntimeError("Snapshot memory readiness does not match its attachment manifest.")
    policy = MediaPolicy()
    keys = set()
    for row in rows:
        key = row["storage_key"]
        if (row["owner_id"] != owner or not KEY.fullmatch(key) or key in keys
            or not re.fullmatch(r"[0-9a-f]{64}", row["sha256"])
            or not 0 < row["size_bytes"] <= policy.kind_limits.get(row["kind"], 0)):
            raise RuntimeError("Snapshot contains an invalid asset manifest.")
        keys.add(key)
    return owner, rows


def fingerprint(path: Path) -> str:
    with path.open("rb") as handle:
        return file_digest(handle, "sha256").hexdigest()


def transfer_objects(source: MediaRoot, rows: list[sqlite3.Row], target: MediaRoot | None = None) -> set[str]:
    copied = set()
    for row in rows:
        key = row["storage_key"]
        path = source.object_path(key)
        if row["state"] != "ready":
            if path.exists():
                raise RuntimeError("An uncommitted final exists. Run quiesced reconciliation before creating a snapshot.")
            continue
        with open_verified(path, row["size_bytes"], row["sha256"], row["mime_type"], CHUNK) as original:
            if target is not None:
                destination = target.object_path(key, create_parent=True)
                descriptor = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(descriptor, "wb") as copy:
                    shutil.copyfileobj(original, copy, CHUNK)
                    copy.flush()
                    os.fsync(copy.fileno())
                sync_object_directory(destination)
            copied.add(key)
    return copied


def validate_bundle(bundle: Path) -> tuple[Path, MediaRoot, list[sqlite3.Row], str]:
    bundle = check_private_path(bundle, "Snapshot")
    if not bundle.is_dir() or {path.name for path in bundle.iterdir()} != {DATABASE, MEDIA, COMPLETE}:
        raise RuntimeError("Snapshot layout is incomplete or contains unexpected entries.")
    database, marker = bundle / DATABASE, bundle / COMPLETE
    if not regular_path(database) or not regular_path(marker) or marker.stat().st_size > 1024:
        raise RuntimeError("Snapshot database or completion marker is unsafe.")
    digest = fingerprint(database)
    if json.loads(marker.read_text(encoding="utf-8")) != {"format": 1, "database_sha256": digest}:
        raise RuntimeError("Snapshot database digest does not match.")
    owner, rows = inventory(database)
    root = MediaRoot(bundle / MEDIA, owner, create=False)
    expected = {row["storage_key"] for row in rows if row["state"] == "ready"}
    prefixes = {key[:2] for key in expected}
    actual = set()
    for prefix in (root.path / "objects").iterdir():
        if prefix.name not in prefixes or is_linked_directory(prefix):
            raise RuntimeError("Unexpected snapshot object directory.")
        for original in prefix.iterdir():
            if not original.name.startswith(prefix.name) or not regular_path(original):
                raise RuntimeError("Unsafe snapshot object.")
            actual.add(original.name)
    if actual != expected or any((root.path / "staging").iterdir()):
        raise RuntimeError("Snapshot originals do not match the SQLite manifest.")
    with read_database(database) as db:
        if db.execute("SELECT 1 FROM asset_uploads WHERE state = 'staging'").fetchone():
            raise RuntimeError("Snapshot contains an active upload reservation.")
    return database, root, rows, digest


def is_linked_directory(path: Path) -> bool:
    return path.is_symlink() or path.is_junction() or not path.is_dir()


@contextmanager
def new_directory(destination: Path, *sources: Path):
    destination = check_private_path(destination, "Destination")
    if any(destination.is_relative_to(source) or source.is_relative_to(destination) for source in sources):
        raise RuntimeError("Destination must be separate from the source.")
    destination.mkdir(mode=0o700)
    try:
        yield destination
    except BaseException:
        shutil.rmtree(destination)
        raise


def finish_bundle(directory: Path) -> None:
    database = directory / DATABASE
    with database.open("rb+") as db:
        os.fsync(db.fileno())
    marker = directory / COMPLETE
    fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump({"format": 1, "database_sha256": fingerprint(database)}, handle)
        handle.flush()
        os.fsync(handle.fileno())
    sync_directory(directory)
    sync_directory(directory.parent)


def create_snapshot(database: Path, media: Path, destination: Path) -> int:
    with stopped_store(database, media) as (database, source, owner):
        with new_directory(destination, database, source.path) as target:
            copy = target / DATABASE
            copy_database(database, copy)
            with Storage(copy).connection(write=True) as db:
                db.execute("DELETE FROM sessions")
                db.execute("UPDATE asset_uploads SET state = 'failed', failure = 'interrupted' WHERE state = 'staging'")
            _, rows = inventory(copy)
            copied = transfer_objects(source, rows, MediaRoot(target / MEDIA, owner))
            finish_bundle(target)
            verify_snapshot(target)
            return len(copied)


def verify_snapshot(bundle: Path) -> int:
    _, root, rows, _ = validate_bundle(bundle)
    return len(transfer_objects(root, rows))


def restore_snapshot(bundle: Path, destination: Path) -> int:
    database, root, _, expected = validate_bundle(bundle)
    with new_directory(destination, database.parent) as target:
        # Copy the exact checked SQLite bytes. This checksum brackets the copy of the verified immutable bundle.
        copy = target / DATABASE
        fd = os.open(copy, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "wb") as handle, database.open("rb") as original:
            shutil.copyfileobj(original, handle, CHUNK)
        if fingerprint(copy) != expected:
            raise RuntimeError("Snapshot changed during restore.")
        owner, rows = inventory(copy)
        transfer_objects(root, rows, MediaRoot(target / MEDIA, owner))
        finish_bundle(target)
        return verify_snapshot(target)


def main() -> None:
    parser = argparse.ArgumentParser(description="Create, verify, or restore a private Daymote media snapshot.")
    subcommands = parser.add_subparsers(dest="operation", required=True)
    for name in ("create", "reconcile"):
        command = subcommands.add_parser(name)
        command.add_argument("database", type=Path)
        command.add_argument("media_root", type=Path)
        if name == "create":
            command.add_argument("destination", type=Path)
    for name in ("verify", "restore"):
        command = subcommands.add_parser(name)
        command.add_argument("snapshot", type=Path)
        if name == "restore":
            command.add_argument("destination", type=Path)
    metadata = subcommands.add_parser("metadata-only")
    metadata.add_argument("database", type=Path)
    metadata.add_argument("destination", type=Path)
    argv = sys.argv[1:]
    if len(argv) == 2 and argv[0] not in subcommands.choices and not argv[0].startswith("-"):
        argv.insert(0, "metadata-only")
    args = parser.parse_args(argv)
    try:
        if args.operation == "metadata-only":
            copy_database(args.database, args.destination)
            print("SQLite copy passed its integrity check. This copy contains metadata only.")
            return
        if args.operation == "reconcile":
            report = reconcile_store(args.database, args.media_root)
            print(f"Promoted {len(report.promoted)}, interrupted {len(report.interrupted)}, "
                  f"removed {report.removed_staging + report.removed_orphans + len(report.discarded_objects)} files, "
                  f"ignored {report.ignored_entries}, unavailable ready originals {len(report.missing_ready)}, "
                  f"unreadable pending finals {report.unreadable_pending}.")
            if report.missing_ready or report.unreadable_pending:
                parser.exit(1)
            return
        if args.operation == "create":
            count = create_snapshot(args.database, args.media_root, args.destination)
        elif args.operation == "restore":
            count = restore_snapshot(args.snapshot, args.destination)
        else:
            count = verify_snapshot(args.snapshot)
        print(f"Daymote snapshot passed SQLite and original integrity checks for {count} files.")
    except (OSError, ValueError, sqlite3.Error, MediaError, RuntimeError) as error:
        if isinstance(error, RuntimeError):
            detail = str(error)
        elif isinstance(error, MediaError):
            detail = error.code
        else:
            detail = type(error).__name__
        parser.exit(1, f"Daymote snapshot operation failed. {detail}\n")


if __name__ == "__main__":
    main()
