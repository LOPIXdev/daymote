import hmac
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from backend.legacy_storage import migrate_legacy_captures
from backend.memory_schema import (
    TABLES as MEMORY_TABLES, create_media_schema, create_memory_schema, create_refinement_schema, create_uploader_schema,
)

SCHEMA_VERSION = 8
V7_TABLES = MEMORY_TABLES | {"owner", "sessions", "devices", "asset_uploads", "media_uploaders"}
CORE_TABLES = V7_TABLES | {"refinement_requests"}
V5_TABLES = MEMORY_TABLES | {"owner", "sessions", "devices"}

BRIDGE_COLUMNS = {
    "owner": ("singleton", "id", "session_key_id"),
    "captures": ("owner_id", "id", "raw_text", "text", "captured_at", "received_at", "source", "input_type", "create_hash"),
    "deleted_captures": ("owner_id", "id"),
    "sessions": ("token_hash", "owner_id", "expires_at"),
    "devices": ("id", "owner_id", "role", "token_hash", "expires_at", "revoked_at"),
}


class Storage:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def connection(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.path, isolation_level="IMMEDIATE")) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            with db:
                if write:
                    db.execute("PRAGMA secure_delete = ON")
                    db.execute("BEGIN IMMEDIATE")
                yield db

    def initialize(self, *, migrate_sp1: bool = False) -> None:
        if migrate_sp1 and not self.path.is_file():
            raise RuntimeError("Choose an existing isolated Daymote SP1 database.")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection(write=True) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version == 1 and not migrate_sp1:
                raise RuntimeError("Explicit migrate-sp1 is required for isolated Daymote SP1 databases.")
            if version not in (0, 1, 2, 3, 4, 5, 6, 7, SCHEMA_VERSION):
                raise RuntimeError("Unsupported Daymote database schema version.")
            # A schema version alone cannot establish provenance. Require an explicit
            # migration and accept only the expected baseline table/column layout.
            objects = {(row["type"], row["name"]) for row in db.execute(
                "SELECT type, name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'"
            )}
            tables = {name for kind, name in objects if kind == "table"}
            if version == SCHEMA_VERSION:
                if not CORE_TABLES <= tables:
                    raise RuntimeError("Incomplete Daymote database schema.")
                self._owner_id(db)
                return
            if version == 7:
                # SP6.2 adds durable AI refinement requests.
                if not V7_TABLES <= tables or "refinement_requests" in tables:
                    raise RuntimeError("Incomplete Daymote database schema.")
                self._owner_id(db)
                create_refinement_schema(db)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            if version == 6:
                # SP3.2 adds pending-upload authority.
                if not V5_TABLES | {"asset_uploads"} <= tables or tables & {"media_uploaders", "refinement_requests"}:
                    raise RuntimeError("Incomplete Daymote database schema.")
                self._owner_id(db)
                create_uploader_schema(db)
                create_refinement_schema(db)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            if version in (4, 5):
                # SP2.4 retires the capture bridge sidecar. SP3.1 adds attachment upload tracking.
                required = V5_TABLES | ({"legacy_capture_replays"} if version == 4 else set())
                if not required <= tables or tables & {"asset_uploads", "refinement_requests"}:
                    raise RuntimeError("Incomplete Daymote database schema.")
                self._owner_id(db)
                if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                    raise RuntimeError("Invalid ownership references in Daymote database.")
                if version == 4:
                    db.execute("DROP TABLE legacy_capture_replays")
                create_media_schema(db)
                create_uploader_schema(db)
                create_refinement_schema(db)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            if version in (2, 3):
                expected_objects = {("table", table) for table in BRIDGE_COLUMNS} | {("index", "captures_by_owner")}
                expected_layout = objects == expected_objects if version == 2 else (
                    expected_objects | {("table", table) for table in MEMORY_TABLES}
                ) <= objects
                if not expected_layout or not has_columns(db, BRIDGE_COLUMNS):
                    raise RuntimeError("Unexpected Daymote capture database layout.")
                self._owner_id(db)
                if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                    raise RuntimeError("Invalid ownership references in Daymote database.")
                if version == 2:
                    create_memory_schema(db)
                migrate_legacy_captures(db)
                create_media_schema(db)
                create_uploader_schema(db)
                create_refinement_schema(db)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            if version == 1:
                expected = {
                    "captures": ("id", "raw_text", "text", "captured_at", "received_at", "source", "input_type", "create_hash"),
                    "deleted_captures": ("id",),
                    "sessions": ("token_hash", "expires_at"),
                }
                expected_objects = {("table", table) for table in expected} | {("index", "captures_order")}
                if objects != expected_objects or not has_columns(db, expected):
                    raise RuntimeError("Unexpected Daymote SP1 database layout.")
                db.execute("ALTER TABLE captures RENAME TO sp1_captures")
                db.execute("ALTER TABLE deleted_captures RENAME TO sp1_deleted_captures")
                db.execute("DROP TABLE sessions")
            elif migrate_sp1 or objects:
                raise RuntimeError("Expected an empty database for Daymote initialization.")
            owner_id = uuid4().hex
            db.execute("""
                CREATE TABLE owner (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                    id TEXT UNIQUE NOT NULL,
                    session_key_id BLOB
                )
                """)
            db.execute("INSERT INTO owner (singleton, id) VALUES (1, ?)", (owner_id,))
            db.execute("""
                CREATE TABLE captures (
                    owner_id TEXT NOT NULL REFERENCES owner(id),
                    id TEXT NOT NULL,
                    raw_text TEXT NOT NULL,
                    text TEXT NOT NULL,
                    captured_at TEXT NOT NULL,
                    received_at TEXT NOT NULL,
                    source TEXT NOT NULL,
                    input_type TEXT NOT NULL,
                    create_hash BLOB NOT NULL,
                    PRIMARY KEY (owner_id, id)
                )
                """)
            db.execute("CREATE INDEX captures_by_owner ON captures (owner_id, captured_at DESC, id ASC)")
            db.execute("""
                CREATE TABLE deleted_captures (
                    owner_id TEXT NOT NULL REFERENCES owner(id),
                    id TEXT NOT NULL,
                    PRIMARY KEY (owner_id, id)
                )
                """)
            db.execute("""
                CREATE TABLE sessions (
                    token_hash BLOB PRIMARY KEY NOT NULL,
                    owner_id TEXT NOT NULL REFERENCES owner(id),
                    expires_at INTEGER NOT NULL
                )
                """)
            db.execute("""
                CREATE TABLE devices (
                    id TEXT PRIMARY KEY NOT NULL,
                    owner_id TEXT NOT NULL REFERENCES owner(id),
                    role TEXT NOT NULL CHECK (role IN ('capture', 'phone')),
                    token_hash BLOB UNIQUE NOT NULL,
                    expires_at INTEGER NOT NULL,
                    revoked_at INTEGER
                )
                """)
            if version == 1:
                db.execute("INSERT INTO captures SELECT ?, sp1_captures.* FROM sp1_captures", (owner_id,))
                db.execute("INSERT INTO deleted_captures SELECT ?, id FROM sp1_deleted_captures", (owner_id,))
                db.execute("DROP TABLE sp1_captures")
                db.execute("DROP TABLE sp1_deleted_captures")
            create_memory_schema(db)
            migrate_legacy_captures(db)
            create_media_schema(db)
            create_uploader_schema(db)
            create_refinement_schema(db)
            db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @staticmethod
    def _owner_id(db: sqlite3.Connection) -> str:
        row = db.execute("SELECT id FROM owner WHERE singleton = 1").fetchone()
        if row is None:
            raise RuntimeError("Daymote database has no owner.")
        return row["id"]

    def owner_id(self) -> str:
        with self.connection() as db:
            return self._owner_id(db)

    def activate_session_key(self, key_id: bytes) -> None:
        with self.connection(write=True) as db:
            stored = db.execute("SELECT session_key_id FROM owner WHERE singleton = 1").fetchone()[0]
            if stored is None or not hmac.compare_digest(stored, key_id):
                db.execute("DELETE FROM sessions")
                db.execute("UPDATE owner SET session_key_id = ? WHERE singleton = 1", (key_id,))

    def put_session(
        self, token_hash: bytes, expires_at: int, now: int, previous_hash: bytes | None
    ) -> str:
        with self.connection(write=True) as db:
            owner_id = self._owner_id(db)
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            if previous_hash is not None:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (previous_hash,))
            db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token_hash, owner_id, expires_at))
            return owner_id

    def session_owner(self, token_hash: bytes, now: int) -> str | None:
        with self.connection() as db:
            row = db.execute(
                """SELECT owner.id FROM owner JOIN sessions ON sessions.owner_id = owner.id
                   WHERE token_hash = ? AND expires_at > ?""",
                (token_hash, now),
            ).fetchone()
            return row["id"] if row is not None else None

    def delete_session(self, owner_id: str, token_hash: bytes) -> None:
        with self.connection(write=True) as db:
            db.execute("DELETE FROM sessions WHERE owner_id = ? AND token_hash = ?", (owner_id, token_hash))

    def add_device(self, owner_id: str, device_id: str, role: str, token_hash: bytes, expires_at: int) -> None:
        with self.connection(write=True) as db:
            db.execute("INSERT INTO devices VALUES (?, ?, ?, ?, ?, NULL)",
                       (device_id, owner_id, role, token_hash, expires_at))

    def active_device(self, owner_id: str, device_id: str, now: int) -> sqlite3.Row | None:
        with self.connection() as db:
            return db.execute(
                """SELECT role, token_hash FROM devices JOIN owner ON devices.owner_id = owner.id
                   WHERE owner.id = ? AND devices.id = ? AND expires_at > ? AND revoked_at IS NULL""",
                (owner_id, device_id, now),
            ).fetchone()

    def list_devices(self) -> list[dict]:
        with self.connection() as db:
            return [dict(row) for row in db.execute(
                "SELECT id, role, expires_at, revoked_at FROM devices ORDER BY id"
            )]

    def revoke_device(self, device_id: str, now: int) -> bool:
        with self.connection(write=True) as db:
            return db.execute(
                "UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", (now, device_id)
            ).rowcount == 1


def has_columns(db: sqlite3.Connection, expected: dict[str, tuple[str, ...]]) -> bool:
    return all(
        tuple(column["name"] for column in db.execute(f"PRAGMA table_info({table})")) == columns
        for table, columns in expected.items()
    )
