import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path


def utc_stamp(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


class Storage:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def connection(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.path, isolation_level="IMMEDIATE")) as db:
            db.row_factory = sqlite3.Row
            with db:
                if write:
                    db.execute("PRAGMA secure_delete = ON")
                    db.execute("BEGIN IMMEDIATE")
                yield db

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection(write=True) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version == 1:
                return
            if version != 0:
                raise RuntimeError("Unsupported Daymote database schema version.")
            db.execute("""
                CREATE TABLE captures (
                    id TEXT PRIMARY KEY NOT NULL,
                    raw_text TEXT NOT NULL,
                    text TEXT NOT NULL,
                    captured_at TEXT NOT NULL,
                    received_at TEXT NOT NULL,
                    source TEXT NOT NULL,
                    input_type TEXT NOT NULL,
                    create_hash BLOB NOT NULL
                )
                """)
            db.execute("CREATE INDEX captures_order ON captures (captured_at DESC, id ASC)")
            db.execute("CREATE TABLE deleted_captures (id TEXT PRIMARY KEY NOT NULL)")
            db.execute("""
                CREATE TABLE sessions (
                    token_hash BLOB PRIMARY KEY NOT NULL,
                    expires_at INTEGER NOT NULL
                )
                """)
            db.execute("PRAGMA user_version = 1")

    def create_capture(
        self, fields: dict[str, str], create_hash: bytes
    ) -> tuple[str, dict[str, str] | None]:
        with self.connection(write=True) as db:
            params = {"id": fields["id"]}
            if db.execute("SELECT 1 FROM deleted_captures WHERE id = :id", params).fetchone():
                return "capture_deleted", None

            existing = db.execute("SELECT * FROM captures WHERE id = :id", params).fetchone()
            if existing is not None:
                if existing["create_hash"] != create_hash:
                    return "capture_id_conflict", None
                return "existing", public_capture(existing)

            record = {**fields, "received_at": utc_stamp(datetime.now(UTC))}
            db.execute("""
                INSERT INTO captures
                    (id, raw_text, text, captured_at, received_at, source, input_type, create_hash)
                VALUES
                    (:id, :raw_text, :text, :captured_at, :received_at, :source, :input_type, :create_hash)
                """, {**record, "create_hash": create_hash})
            return "created", record

    def list_captures(self) -> list[dict[str, str]]:
        with self.connection() as db:
            rows = db.execute("SELECT * FROM captures ORDER BY captured_at DESC, id ASC")
            return [public_capture(row) for row in rows]

    def edit_capture(self, capture_id: str, text: str) -> dict[str, str] | None:
        with self.connection(write=True) as db:
            row = db.execute(
                "UPDATE captures SET text = ? WHERE id = ? RETURNING *", (text, capture_id)
            ).fetchone()
            return public_capture(row) if row is not None else None

    def delete_capture(self, capture_id: str) -> None:
        with self.connection(write=True) as db:
            db.execute("INSERT OR IGNORE INTO deleted_captures (id) VALUES (?)", (capture_id,))
            db.execute("DELETE FROM captures WHERE id = ?", (capture_id,))

    def put_session(
        self, token_hash: bytes, expires_at: int, now: int, previous_hash: bytes | None
    ) -> None:
        with self.connection(write=True) as db:
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            if previous_hash is not None:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (previous_hash,))
            db.execute("INSERT INTO sessions VALUES (?, ?)", (token_hash, expires_at))

    def has_session(self, token_hash: bytes, now: int) -> bool:
        with self.connection() as db:
            return db.execute(
                "SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?",
                (token_hash, now),
            ).fetchone() is not None

    def delete_session(self, token_hash: bytes) -> None:
        with self.connection(write=True) as db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))


def public_capture(row: sqlite3.Row) -> dict[str, str]:
    record = dict(row)
    del record["create_hash"]
    return record
