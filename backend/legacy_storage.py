"""One-way import of retained Daymote capture rows into the canonical memory store."""

import sqlite3
from datetime import datetime
from uuid import NAMESPACE_URL, uuid5

from backend.memory import InitialReview, MemoryCreate
from backend.memory_storage import initial_payload, insert_memory, seed_revision
from backend.time_values import utc_stamp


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
    db.execute("DROP TABLE captures")
    db.execute("DROP TABLE deleted_captures")
