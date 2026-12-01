"""Private original media storage with an explicit, recoverable upload lifecycle.

SQLite is the source of truth. Files live under one bound private root:

    <root>/.daymote-media          format and owner binding
    <root>/staging/<key>.part      one in-progress upload attempt, keyed by a random staging key
    <root>/objects/<k2>/<key>      one immutable verified original, keyed by the asset's opaque storage key

Every path is derived from a validated 32-hex server key. Client filenames never reach the filesystem.
"""

import json
import os
import re
import shutil
import sqlite3
import stat
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from typing import BinaryIO
from uuid import UUID, uuid4

from backend.media_policy import SNIFF_BYTES, MediaPolicy, is_link, signature_matches
from backend.memory_storage import delete_memory_rows, mark_ready
from backend.time_values import utc_stamp

KEY = re.compile(r"[0-9a-f]{32}")
MARKER = ".daymote-media"
FORMAT = 1
NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
BINARY = getattr(os, "O_BINARY", 0)


class MediaError(Exception):
    """A typed storage outcome. `code` is stable and safe to return to an authorized caller."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class StoreResult:
    status: str  # "stored" for a new verified original, "existing" for an identical replay
    memory_state: str
    size: int
    digest: str


@dataclass
class ReconcileReport:
    promoted: list[str] = field(default_factory=list)
    interrupted: list[str] = field(default_factory=list)
    discarded_objects: list[str] = field(default_factory=list)
    missing_ready: list[str] = field(default_factory=list)
    unreadable_pending: int = 0
    removed_staging: int = 0
    removed_orphans: int = 0
    ignored_entries: int = 0


class MediaRoot:
    """A private directory bound to exactly one Daymote installation (owner ID)."""

    def __init__(self, path: Path, owner_id: str, *, create: bool = True) -> None:
        self.path = path
        if create:
            path.mkdir(mode=0o700, parents=True, exist_ok=True)
        if is_link(path) or not path.is_dir():
            raise RuntimeError("The media root must be a real directory.")
        entries = set(os.listdir(path))
        marker = path / MARKER
        if MARKER in entries:
            try:
                if is_link(marker) or not marker.is_file():
                    raise OSError("Invalid media marker.")
                binding = json.loads(marker.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raise RuntimeError("The media root marker is unreadable.") from None
            if binding != {"format": FORMAT, "owner_id": owner_id}:
                raise RuntimeError("The media root belongs to another Daymote installation or format.")
        elif entries or not create:
            raise RuntimeError("The media root must be empty or an existing Daymote media root.")
        else:
            descriptor = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | BINARY, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump({"format": FORMAT, "owner_id": owner_id}, handle)
                handle.flush()
                os.fsync(handle.fileno())
        if entries - {MARKER, "staging", "objects"}:
            raise RuntimeError("The media root contains unexpected entries.")
        for name in ("staging", "objects"):
            directory = path / name
            if create:
                directory.mkdir(mode=0o700, exist_ok=True)
            if is_link(directory) or not directory.is_dir():
                raise RuntimeError("Media storage directories must be real directories.")
        if create:
            sync_directory(path)

    def staging_path(self, key: str) -> Path:
        return self._inside(self.path / "staging", key, ".part")

    def object_path(self, key: str, *, create_parent: bool = False) -> Path:
        if not KEY.fullmatch(key):
            raise ValueError("Invalid storage key.")
        parent = self.path / "objects" / key[:2]
        if create_parent:
            parent.mkdir(mode=0o700, exist_ok=True)
        if is_link(parent):
            raise MediaError("original_unavailable")
        return self._inside(parent, key, "")

    @staticmethod
    def _inside(directory: Path, key: str, suffix: str) -> Path:
        if not KEY.fullmatch(key):
            raise ValueError("Invalid storage key.")
        path = directory / (key + suffix)
        if is_link(path):
            raise MediaError("original_unavailable")
        return path


class OriginalFile:
    """An open, verified handle on a ready original. Stream it with `chunks()` and close it."""

    def __init__(
        self, handle: BinaryIO, size: int, mime_type: str, digest: str, chunk_bytes: int, display_filename: str = "",
    ) -> None:
        self.handle, self.size, self.mime_type, self.sha256 = handle, size, mime_type, digest
        self.display_filename = display_filename
        self._chunk_bytes = chunk_bytes

    def chunks(self, start: int = 0, end: int | None = None) -> Iterator[bytes]:
        """Yield bytes from `start` through `end` inclusive (default: to the end)."""
        remaining = (self.size if end is None else end + 1) - start
        self.handle.seek(start)
        while remaining > 0 and (chunk := self.handle.read(min(self._chunk_bytes, remaining))):
            remaining -= len(chunk)
            yield chunk

    def close(self) -> None:
        self.handle.close()

    def __enter__(self) -> "OriginalFile":
        return self

    def __exit__(self, *_exc) -> None:
        self.close()


class MediaStore:
    def __init__(
        self, storage, root: MediaRoot, policy: MediaPolicy | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.storage, self.root, self.policy, self.clock = storage, root, policy or MediaPolicy(), clock

    # -- status and reads ----------------------------------------------------------------------------------------

    def status(self, owner_id: str, memory_id: UUID, asset_id: UUID) -> dict | None:
        """Internal lifecycle view: pending, staging, failed or ready, with a failure code when failed."""
        with self.storage.connection() as db:
            row = asset_row(db, (owner_id, str(memory_id), str(asset_id)))
        if row is None:
            return None
        if row["state"] == "ready":
            return {"state": "ready", "failure": None}
        return {"state": row["upload_state"] or "pending", "failure": row["failure"]}

    def open_original(self, owner_id: str, memory_id: UUID, asset_id: UUID) -> OriginalFile:
        """Open a ready original of a ready memory. Pending, staging and failed assets are never readable."""
        with self.storage.connection() as db:
            row = db.execute("""
                SELECT a.storage_key, a.size_bytes, a.mime_type, a.sha256, a.display_filename, a.state,
                       m.state AS memory_state
                FROM memory_assets a JOIN memories m ON m.owner_id = a.owner_id AND m.id = a.memory_id
                WHERE a.owner_id = ? AND a.memory_id = ? AND a.id = ?
                """, (owner_id, str(memory_id), str(asset_id))).fetchone()
        if row is None or row["state"] != "ready" or row["memory_state"] != "ready":
            raise MediaError("asset_not_found")
        try:
            handle = open_verified(self.root.object_path(row["storage_key"]), row["size_bytes"],
                                   row["sha256"], row["mime_type"], self.policy.chunk_bytes)
        except (OSError, MediaError):
            raise MediaError("original_unavailable") from None
        return OriginalFile(handle, row["size_bytes"], row["mime_type"], row["sha256"], self.policy.chunk_bytes,
                            row["display_filename"])

    def receipt(
        self, owner_id: str, memory_id: UUID, *, uploader: str | None = None, read_ready: bool = False,
        verify_ready: bool = False,
    ) -> dict | None:
        """A content-free media status receipt: identity, times, memory state and each asset's lifecycle state."""
        parent = (owner_id, str(memory_id))
        with self.storage.connection() as db:
            db.execute("BEGIN")
            memory = db.execute(
                "SELECT id, captured_at, received_at, state FROM memories WHERE owner_id = ? AND id = ?", parent,
            ).fetchone()
            if memory is None:
                return None
            if not (read_ready and memory["state"] == "ready") and not uploader_allowed(db, parent, uploader):
                raise MediaError("upload_not_authorized")
            assets = db.execute("""
                SELECT a.id, a.state, a.size_bytes, a.sha256, a.storage_key, a.mime_type,
                       u.state AS upload_state, u.failure
                FROM memory_assets a LEFT JOIN asset_uploads u ON u.owner_id = a.owner_id AND u.asset_id = a.id
                WHERE a.owner_id = ? AND a.memory_id = ? ORDER BY a.id
                """, parent).fetchall()
        if verify_ready and memory["state"] == "ready":
            for row in assets:
                if not self._verified_object(row):
                    raise MediaError("original_unavailable")
        return {
            **dict(memory),
            "assets": [{
                "id": row["id"], "state": "ready" if row["state"] == "ready" else row["upload_state"] or "pending",
                "failure": row["failure"], "size_bytes": row["size_bytes"], "sha256": row["sha256"],
            } for row in assets],
        }

    # -- writes --------------------------------------------------------------------------------------------------

    def store_original(
        self, owner_id: str, memory_id: UUID, asset_id: UUID, chunks: Iterable[bytes], *,
        uploader: str | None = None, declared_length: int | None = None, content_type: str | None = None,
    ) -> StoreResult:
        """Stream one original into staging, verify it against the manifest and promote it atomically.

        `uploader` is the authenticated device ID, or None for the owner session. `declared_length` and
        `content_type` are the request's framing claims, checked before any byte is read. The caller supplies bounded
        chunks; at most the declared size plus one chunk is read before rejection.
        """
        identity = (owner_id, str(memory_id), str(asset_id))
        previous = None
        with self.storage.connection(write=True) as db:
            row = asset_row(db, identity)
            if row is None:
                raise MediaError("asset_not_found")
            if not uploader_allowed(db, identity[:2], uploader):
                raise MediaError("upload_not_authorized")
            if content_type is not None and content_type != row["mime_type"]:
                raise MediaError("unsupported_media_type")
            if declared_length is not None and declared_length != row["size_bytes"]:
                raise MediaError("asset_conflict" if row["state"] == "ready" else "size_mismatch")
            if row["state"] != "ready":
                if row["upload_state"] == "staging" and not self._stale(row["started_at"]):
                    raise MediaError("upload_in_progress")
                self._check_capacity(db, row)
                previous = row["staging_key"]
                staging_key = uuid4().hex
                db.execute("""
                    INSERT INTO asset_uploads (owner_id, asset_id, staging_key, state, started_at, failure)
                    VALUES (?, ?, ?, 'staging', ?, NULL)
                    ON CONFLICT (owner_id, asset_id) DO UPDATE SET
                        staging_key = excluded.staging_key, state = 'staging', started_at = excluded.started_at, failure = NULL
                    """, (owner_id, identity[2], staging_key, utc_stamp(self.clock())))
        if row["state"] == "ready":
            return self._replay(db_row=row, chunks=chunks)

        staging = None
        try:
            if previous is not None:
                self._remove_key(self.root.staging_path, previous)
            staging = self.root.staging_path(staging_key)
            size, digest = self._write_verified(staging, row, chunks)
            # The same write transaction fences deletion, takeover and recovery through promotion.
            # A crash after rename rolls back metadata and leaves a verifiable final for reconciliation.
            with self.storage.connection(write=True) as db:
                current = asset_row(db, identity)
                if current is None:
                    raise MediaError("asset_not_found")
                if (current["upload_state"], current["staging_key"]) != ("staging", staging_key):
                    raise MediaError("upload_superseded")
                final = self.root.object_path(current["storage_key"], create_parent=True)
                os.replace(staging, final)
                sync_object_directory(final)
                db.execute("DELETE FROM asset_uploads WHERE owner_id = ? AND asset_id = ?", identity[::2])
                state = mark_ready(db, identity, size, digest)
        except MediaError as error:
            if staging is not None:
                remove(staging)
            self._fail(owner_id, identity[2], staging_key, error.code)
            raise
        except Exception:
            if staging is not None:
                remove(staging)
            self._fail(owner_id, identity[2], staging_key, "write_failed")
            raise MediaError("write_failed") from None
        return StoreResult("stored", state, size, digest)

    def delete_memory(self, owner_id: str, memory_id: UUID) -> None:
        """Tombstone a memory, then remove its staged and final files. Reconciliation removes any leftovers."""
        parent = (owner_id, str(memory_id))
        with self.storage.connection(write=True) as db:
            objects = [row[0] for row in db.execute(
                "SELECT storage_key FROM memory_assets WHERE owner_id = ? AND memory_id = ?", parent)]
            staged = [row[0] for row in db.execute("""
                SELECT u.staging_key FROM asset_uploads u
                JOIN memory_assets a ON a.owner_id = u.owner_id AND a.id = u.asset_id
                WHERE a.owner_id = ? AND a.memory_id = ?
                """, parent)]
            delete_memory_rows(db, parent)
        for key in objects:
            self._remove_key(self.root.object_path, key)
        for key in staged:
            self._remove_key(self.root.staging_path, key)

    # -- recovery ------------------------------------------------------------------------------------------------

    def reconcile(self, *, active_after: datetime | None = None) -> ReconcileReport:
        """Bring files and metadata back to a defined state after a crash or an interrupted request.

        Startup and maintenance hold the storage locks before interrupting all staging attempts.
        A cutoff protects staged attempts registered at or after that instant.
        """
        report = ReconcileReport()
        cutoff = active_after
        with self.storage.connection(write=True) as db:
            staged_files, object_files = self._listing(report)
            rows = db.execute("""
                SELECT a.owner_id, a.memory_id, a.id, a.storage_key, a.size_bytes, a.sha256, a.mime_type, a.state,
                       u.staging_key, u.state AS upload_state, u.started_at
                FROM memory_assets a LEFT JOIN asset_uploads u ON u.owner_id = a.owner_id AND u.asset_id = a.id
                """).fetchall()
            active = set()
            for row in rows:
                identity = (row["owner_id"], row["memory_id"], row["id"])
                staging = row["upload_state"] == "staging"
                if staging and cutoff is not None and datetime.fromisoformat(row["started_at"]) >= cutoff:
                    active.add(row["staging_key"])
                    continue
                if row["state"] == "ready":
                    if not self._verified_object(row):
                        report.missing_ready.append(row["id"])
                    continue
                if row["storage_key"] in object_files:
                    path = self.root.object_path(row["storage_key"])
                    try:
                        with open_verified(path, row["size_bytes"], row["sha256"], row["mime_type"], self.policy.chunk_bytes):
                            pass
                    except MediaError:
                        if self._remove_key(self.root.object_path, row["storage_key"]):
                            report.discarded_objects.append(row["id"])
                    except OSError:
                        # A read error is not evidence of a digest mismatch.
                        report.unreadable_pending += 1
                    else:
                        sync_object_directory(path)
                        db.execute("DELETE FROM asset_uploads WHERE owner_id = ? AND asset_id = ?", identity[::2])
                        mark_ready(db, identity, row["size_bytes"], row["sha256"])
                        report.promoted.append(row["id"])
                        continue
                if staging:
                    db.execute("""
                        UPDATE asset_uploads SET state = 'failed', failure = 'interrupted'
                        WHERE owner_id = ? AND asset_id = ?
                        """, identity[::2])
                    report.interrupted.append(row["id"])
            live = {row["storage_key"] for row in rows}
            for key in staged_files - active:
                report.removed_staging += self._remove_key(self.root.staging_path, key)
            for key in object_files - live:
                report.removed_orphans += self._remove_key(self.root.object_path, key)
        return report

    # -- internals -----------------------------------------------------------------------------------------------

    def _listing(self, report: ReconcileReport) -> tuple[set[str], set[str]]:
        staged, objects = set(), set()
        for name in os.listdir(self.root.path / "staging"):
            key = name.removesuffix(".part")
            if name.endswith(".part") and KEY.fullmatch(key) and regular_path(self.root.path / "staging" / name):
                staged.add(key)
            else:
                report.ignored_entries += 1
        for prefix in os.listdir(self.root.path / "objects"):
            directory = self.root.path / "objects" / prefix
            if not re.fullmatch(r"[0-9a-f]{2}", prefix) or is_link(directory) or not directory.is_dir():
                report.ignored_entries += 1
                continue
            for name in os.listdir(directory):
                if KEY.fullmatch(name) and name.startswith(prefix) and regular_path(directory / name):
                    objects.add(name)
                else:
                    report.ignored_entries += 1
        return staged, objects

    def _stale(self, started_at: str) -> bool:
        return datetime.fromisoformat(started_at) < self.clock() - timedelta(seconds=self.policy.stale_staging_seconds)

    def _check_capacity(self, db: sqlite3.Connection, row: sqlite3.Row) -> None:
        size = row["size_bytes"]
        if size > self.policy.kind_limits[row["kind"]]:
            raise MediaError("too_large")
        staged, ready = db.execute("""
            SELECT
                COALESCE(SUM(CASE WHEN u.state = 'staging' AND a.id <> ? THEN a.size_bytes END), 0),
                COALESCE(SUM(CASE WHEN a.state = 'ready' THEN a.size_bytes END), 0)
            FROM memory_assets a LEFT JOIN asset_uploads u ON u.owner_id = a.owner_id AND u.asset_id = a.id
            """, (row["id"],)).fetchone()
        if staged + size > self.policy.staging_quota_bytes or ready + staged + size > self.policy.quota_bytes:
            raise MediaError("quota_exceeded")
        if shutil.disk_usage(self.root.path).free < size + self.policy.free_space_reserve_bytes:
            raise MediaError("insufficient_storage")

    def _write_verified(self, path: Path, row: sqlite3.Row, chunks: Iterable[bytes]) -> tuple[int, str]:
        declared, expected, mime_type = row["size_bytes"], row["sha256"], row["mime_type"]
        hasher, total, head, checked = sha256(), 0, bytearray(), False
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | BINARY | NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            for chunk in chunks:
                if not isinstance(chunk, bytes | bytearray | memoryview):
                    raise TypeError("Media chunks must be bytes.")
                total += len(chunk)
                if total > declared:
                    raise MediaError("size_mismatch")
                if not checked:
                    head += bytes(chunk[:SNIFF_BYTES - len(head)])
                    if len(head) >= SNIFF_BYTES:
                        if not signature_matches(mime_type, bytes(head)):
                            raise MediaError("type_mismatch")
                        checked = True
                hasher.update(chunk)
                handle.write(chunk)
            handle.flush()
            os.fsync(handle.fileno())
        if total != declared:
            raise MediaError("size_mismatch")
        if not checked and not signature_matches(mime_type, bytes(head)):
            raise MediaError("type_mismatch")
        digest = hasher.hexdigest()
        if digest != expected:
            raise MediaError("digest_mismatch")
        return total, digest

    def _replay(self, *, db_row: sqlite3.Row, chunks: Iterable[bytes]) -> StoreResult:
        """Compare a repeated upload of a ready asset without touching the stored original."""
        hasher, total = sha256(), 0
        for chunk in chunks:
            total += len(chunk)
            if total > db_row["size_bytes"]:
                raise MediaError("asset_conflict")
            hasher.update(chunk)
        if total != db_row["size_bytes"] or hasher.hexdigest() != db_row["sha256"]:
            raise MediaError("asset_conflict")
        verified = self._verified_object(db_row)
        with self.storage.connection() as db:
            state = memory_state(db, (db_row["owner_id"], db_row["memory_id"], db_row["id"]))
        if state == "deleted":
            raise MediaError("asset_not_found")
        if not verified:
            raise MediaError("original_unavailable")
        return StoreResult("existing", state, total, db_row["sha256"])

    def _fail(self, owner_id: str, asset_id: str, staging_key: str, code: str) -> None:
        if code == "upload_superseded":
            return
        failure = {"upload_timeout": "interrupted"}.get(code, code)
        if failure not in {"size_mismatch", "digest_mismatch", "type_mismatch", "too_large", "interrupted"}:
            failure = "write_failed"
        with self.storage.connection(write=True) as db:
            db.execute("""
                UPDATE asset_uploads SET state = 'failed', failure = ?
                WHERE owner_id = ? AND asset_id = ? AND staging_key = ?
                """, (failure, owner_id, asset_id, staging_key))

    def _verified_object(self, row: sqlite3.Row) -> bool:
        try:
            return verify_file(self.root.object_path(row["storage_key"]), row["size_bytes"],
                               row["sha256"], row["mime_type"], self.policy.chunk_bytes)
        except (OSError, MediaError):
            return False

    @staticmethod
    def _remove_key(path: Callable[[str], Path], key: str) -> int:
        try:
            return remove(path(key))
        except MediaError:
            return 0


def asset_row(db: sqlite3.Connection, identity: tuple[str, str, str]) -> sqlite3.Row | None:
    return db.execute("""
        SELECT a.*, u.staging_key, u.state AS upload_state, u.started_at, u.failure
        FROM memory_assets a LEFT JOIN asset_uploads u ON u.owner_id = a.owner_id AND u.asset_id = a.id
        WHERE a.owner_id = ? AND a.memory_id = ? AND a.id = ?
        """, identity).fetchone()


def uploader_allowed(db: sqlite3.Connection, parent: tuple[str, str], uploader: str | None) -> bool:
    if uploader is None:
        return True
    row = db.execute("SELECT device_id FROM media_uploaders WHERE owner_id = ? AND memory_id = ?", parent).fetchone()
    return row is not None and row["device_id"] == uploader


def memory_state(db: sqlite3.Connection, identity: tuple[str, str, str]) -> str:
    row = db.execute("SELECT state FROM memories WHERE owner_id = ? AND id = ?", identity[:2]).fetchone()
    return row["state"] if row else "deleted"


def regular_path(path: Path) -> bool:
    try:
        return not is_link(path) and stat.S_ISREG(path.lstat().st_mode)
    except FileNotFoundError:
        return False


def open_verified(path: Path, size: int, digest: str, mime_type: str, chunk_bytes: int) -> BinaryIO:
    if not regular_path(path):
        raise MediaError("original_unavailable")
    descriptor = os.open(path, os.O_RDONLY | BINARY | NOFOLLOW | getattr(os, "O_NONBLOCK", 0))
    handle = os.fdopen(descriptor, "rb")
    hasher, total, head = sha256(), 0, b""
    try:
        file_state = os.fstat(descriptor)
        if not stat.S_ISREG(file_state.st_mode) or file_state.st_size != size:
            raise MediaError("original_unavailable")
        while chunk := handle.read(chunk_bytes):
            if not head:
                head = chunk[:SNIFF_BYTES]
            total += len(chunk)
            if total > size:
                raise MediaError("original_unavailable")
            hasher.update(chunk)
        if total != size or hasher.hexdigest() != digest or not signature_matches(mime_type, head):
            raise MediaError("original_unavailable")
        handle.seek(0)
        return handle
    except BaseException:
        handle.close()
        raise


def verify_file(path: Path, size: int, digest: str, mime_type: str, chunk_bytes: int) -> bool:
    try:
        with open_verified(path, size, digest, mime_type, chunk_bytes):
            return True
    except (OSError, MediaError):
        return False


def sync_object_directory(path: Path) -> None:
    sync_directory(path.parent)
    sync_directory(path.parent.parent)


def remove(path: Path) -> int:
    """Best-effort unlink. A failure leaves the file for the next reconciliation."""
    try:
        os.unlink(path)
        return 1
    except FileNotFoundError:
        return 0
    except OSError:
        return 0


def sync_directory(path: Path) -> None:
    """Persist a rename or creation in its directory where the platform supports directory fsync."""
    if os.name == "nt":
        return
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
