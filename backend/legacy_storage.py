"""One-way capture migration and the temporary loopback bridge projection."""

import sqlite3
from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid4, uuid5

from backend.memory import InitialReview, MemoryCreate
from backend.memory_storage import (
    MEMORY_VIEW, decode_memory, delete_memory_rows, initial_payload, insert_memory, memory_record, seed_revision,
)
from backend.time_values import utc_stamp

if TYPE_CHECKING:
    from backend.storage import Storage


def legacy_memory(fields) -> MemoryCreate:
    voice = fields["input_type"] == "voice"
    return MemoryCreate(
        id=fields["id"], capture_method="dictation" if voice else "text",
        source=fields["source"], captured_at=fields["captured_at"],
        original_text=None if voice else fields["raw_text"],
        original_transcript=fields["raw_text"] if voice else None,
    )


def migrate_legacy_captures(db: sqlite3.Connection) -> None:
    if db.execute("""
        SELECT 1 FROM captures AS legacy
        WHERE EXISTS (SELECT 1 FROM memories WHERE owner_id = legacy.owner_id AND id = legacy.id)
           OR EXISTS (SELECT 1 FROM deleted_memories WHERE owner_id = legacy.owner_id AND id = legacy.id)
           OR EXISTS (SELECT 1 FROM deleted_captures WHERE owner_id = legacy.owner_id AND id = legacy.id)
        UNION ALL
        SELECT 1 FROM deleted_captures AS legacy
        WHERE EXISTS (SELECT 1 FROM memories WHERE owner_id = legacy.owner_id AND id = legacy.id)
        LIMIT 1
        """).fetchone():
        raise RuntimeError("Legacy capture IDs conflict with the canonical memory store.")
    db.execute("""
        CREATE TABLE legacy_capture_replays (
            owner_id TEXT NOT NULL,
            id TEXT NOT NULL,
            create_hash BLOB NOT NULL,
            PRIMARY KEY (owner_id, id),
            FOREIGN KEY (owner_id, id) REFERENCES memories(owner_id, id) ON DELETE CASCADE
        ) STRICT
        """)
    db.execute("INSERT OR IGNORE INTO deleted_memories SELECT owner_id, id FROM deleted_captures")
    for row in db.execute("SELECT * FROM captures ORDER BY owner_id, id"):
        identity = (row["owner_id"], row["id"])
        try:
            if row["input_type"] not in {"text", "voice"}:
                raise ValueError("Unsupported capture type.")
            item = legacy_memory(row)
            initial, fingerprint = initial_payload(item)
            if initial["id"] != row["id"] or initial["captured_at"] != row["captured_at"]:
                raise ValueError("Unexpected legacy identity or capture timestamp.")
            if not row["received_at"].endswith("Z") or utc_stamp(datetime.fromisoformat(row["received_at"])) != row["received_at"]:
                raise ValueError("Unexpected legacy receipt timestamp.")
            insert_memory(db, identity[0], initial, fingerprint, row["received_at"])
            if row["text"] != row["raw_text"]:
                anchor = f"daymote://legacy-capture/{identity[0]}/{identity[1]}"
                seed_revision(
                    db, identity, InitialReview(text=row["text"]), row["received_at"],
                    str(uuid5(NAMESPACE_URL, anchor)), "legacy_capture_import",
                )
        except (ValueError, OverflowError):
            raise RuntimeError("Legacy capture data failed validation.") from None
        db.execute("INSERT INTO legacy_capture_replays VALUES (?, ?, ?)", (*identity, row["create_hash"]))
    db.execute("DROP TABLE captures")
    db.execute("DROP TABLE deleted_captures")


def capture_record(memory: dict | None) -> dict | None:
    if memory is None or memory["state"] != "ready" or memory["assets"]:
        return None
    method = memory["capture_method"]
    if method not in {"text", "dictation"}:
        return None
    original = memory["original_transcript"] if method == "dictation" else memory["original_text"]
    current = memory["current_revision"]
    return {
        "id": memory["id"], "raw_text": original, "text": current["text"] if current and current["text"] is not None else original,
        "captured_at": memory["captured_at"], "received_at": memory["received_at"], "source": memory["source"],
        "input_type": "voice" if method == "dictation" else "text",
    }


class CaptureBridgeStore:
    def __init__(self, storage: "Storage") -> None:
        self.storage = storage

    def create(self, owner_id: str, fields: dict[str, str], create_hash: bytes) -> tuple[str, dict | None]:
        identity = (owner_id, fields["id"])
        with self.storage.connection(write=True) as db:
            if db.execute("SELECT 1 FROM deleted_memories WHERE owner_id = ? AND id = ?", identity).fetchone():
                return "capture_deleted", None
            existing = memory_record(db, identity)
            if existing is not None:
                replay = db.execute(
                    "SELECT create_hash FROM legacy_capture_replays WHERE owner_id = ? AND id = ?", identity,
                ).fetchone()
                if replay is None or replay["create_hash"] != create_hash:
                    return "capture_id_conflict", None
                return "existing", capture_record(existing)
            review = InitialReview(text=fields["text"]) if fields["text"] != fields["raw_text"] else None
            initial, fingerprint = initial_payload(legacy_memory(fields), review)
            received_at = utc_stamp(datetime.now(UTC))
            insert_memory(db, owner_id, initial, fingerprint, received_at)
            if review is not None:
                seed_revision(db, identity, review, received_at, str(uuid4()), "capture_review")
            db.execute("INSERT INTO legacy_capture_replays VALUES (?, ?, ?)", (*identity, create_hash))
            return "created", capture_record(memory_record(db, identity))

    def list(self, owner_id: str) -> list[dict]:
        with self.storage.connection() as db:
            rows = db.execute(f"""
                {MEMORY_VIEW}
                WHERE owner_id = ? AND state = 'ready' AND capture_method IN ('text', 'dictation')
                  AND NOT EXISTS (SELECT 1 FROM memory_assets WHERE owner_id = memories.owner_id AND memory_id = memories.id)
                ORDER BY captured_at DESC, id ASC
                """, (owner_id,))
            return [capture_record(decode_memory(row)) for row in rows]

    def delete(self, owner_id: str, capture_id: str) -> bool:
        identity = (owner_id, capture_id)
        with self.storage.connection(write=True) as db:
            record = memory_record(db, identity)
            if record is not None and capture_record(record) is None:
                return False
            delete_memory_rows(db, identity)
            return True
