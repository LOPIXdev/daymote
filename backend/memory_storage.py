"""Owner-scoped persistence for the canonical memory domain."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import UTC, date, datetime
from hashlib import sha256
from uuid import UUID, uuid4

from backend.memory import DEFAULT_JOURNAL_ZONE, MAX_DAY_PAGE, MemoryCreate, RevisionWrite, iana_zone, journal_day_windows
from backend.storage import Storage, utc_stamp

MEMORY_VIEW = """
    SELECT memories.*,
        (SELECT id FROM memory_assets
         WHERE owner_id = memories.owner_id AND memory_id = memories.id AND original_audio = 1) AS original_audio_asset_id,
        (SELECT id FROM memory_revisions
         WHERE owner_id = memories.owner_id AND memory_id = memories.id AND result_version = memories.version) AS current_revision_id
    FROM memories
"""


class RevisionConflict(ValueError):
    """The accepted version or proposal input no longer matches the write."""


@dataclass(frozen=True)
class DayCursor:
    owner_id: str
    day: date
    zone: str
    captured_at: str
    id: UUID


@dataclass(frozen=True)
class DayPage:
    items: list[dict]
    next_cursor: DayCursor | None


class MemoryStore:
    def __init__(self, storage: Storage, journal_zone: str = DEFAULT_JOURNAL_ZONE) -> None:
        self.storage = storage
        self.journal_zone = iana_zone(journal_zone)

    def create_memory(self, owner_id: str, memory: MemoryCreate) -> tuple[str, dict | None]:
        initial = memory.snapshot()
        payload = json.dumps(initial, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
        fingerprint = sha256(payload.encode("ascii")).digest()
        identity = (owner_id, str(memory.id))
        with self.storage.connection(write=True) as db:
            if db.execute("SELECT 1 FROM deleted_memories WHERE owner_id = ? AND id = ?", identity).fetchone():
                return "memory_deleted", None
            existing = db.execute("SELECT create_hash FROM memories WHERE owner_id = ? AND id = ?", identity).fetchone()
            if existing is not None:
                if existing["create_hash"] != fingerprint:
                    return "memory_id_conflict", None
                return "existing", memory_record(db, identity)

            assets = initial["assets"]
            if assets:
                placeholders = ", ".join("?" for _ in assets)
                asset_ids = [asset["id"] for asset in assets]
                if db.execute(
                    f"SELECT 1 FROM memory_assets WHERE owner_id = ? AND id IN ({placeholders})",
                    (owner_id, *asset_ids),
                ).fetchone():
                    return "asset_id_conflict", None
            db.execute("""
                INSERT INTO memories (
                    owner_id, id, capture_method, source, captured_at, received_at, capture_offset_minutes, capture_zone,
                    original_text, original_transcript, transcript_segments, original_note, create_hash, state
                ) VALUES (
                    :owner_id, :id, :capture_method, :source, :captured_at, :received_at, :capture_offset_minutes,
                    :capture_zone, :original_text, :original_transcript, :transcript_segments, :original_note,
                    :create_hash, :state
                )
                """, {
                    **initial, "owner_id": owner_id, "received_at": utc_stamp(datetime.now(UTC)),
                    "transcript_segments": json.dumps(initial["transcript_segments"], ensure_ascii=True),
                    "create_hash": fingerprint, "state": "pending" if assets else "ready",
                })
            for asset in assets:
                db.execute("""
                    INSERT INTO memory_assets (
                        owner_id, memory_id, id, kind, display_filename, mime_type, size_bytes, sha256,
                        media_timestamp, original_audio, storage_key, state
                    ) VALUES (
                        :owner_id, :memory_id, :id, :kind, :display_filename, :mime_type, :size_bytes, :sha256,
                        :media_timestamp, :original_audio, :storage_key, 'pending'
                    )
                    """, {
                        **asset, "owner_id": owner_id, "memory_id": str(memory.id), "storage_key": uuid4().hex,
                        "original_audio": int(asset["id"] == initial["original_audio_asset_id"]),
                    })
            return "created", memory_record(db, identity)

    def get_memory(self, owner_id: str, memory_id: UUID, *, include_pending: bool = False) -> dict | None:
        with self.storage.connection() as db:
            return memory_record(db, (owner_id, str(memory_id)), include_pending=include_pending)

    def get_assets(self, owner_id: str, memory_id: UUID) -> list[dict]:
        """Read the internal manifest, including pending states and private keys."""
        with self.storage.connection() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM memory_assets WHERE owner_id = ? AND memory_id = ? ORDER BY id",
                (owner_id, str(memory_id)),
            )]

    def mark_asset_ready(
        self, owner_id: str, memory_id: UUID, asset_id: UUID, *, verified_size: int, verified_sha256: str
    ) -> str:
        """Record verified promotion by a trusted storage caller and return the memory state."""
        parent = (owner_id, str(memory_id))
        identity = (*parent, str(asset_id))
        with self.storage.connection(write=True) as db:
            declared = db.execute("""
                SELECT size_bytes, sha256 FROM memory_assets WHERE owner_id = ? AND memory_id = ? AND id = ?
                """, identity).fetchone()
            if declared is None:
                raise LookupError("Attachment does not exist.")
            if (declared["size_bytes"], declared["sha256"]) != (verified_size, verified_sha256):
                raise ValueError("Verified attachment integrity does not match the manifest.")
            db.execute(
                "UPDATE memory_assets SET state = 'ready' WHERE owner_id = ? AND memory_id = ? AND id = ?", identity
            )
            pending = db.execute("""
                SELECT 1 FROM memory_assets WHERE owner_id = ? AND memory_id = ? AND state = 'pending' LIMIT 1
                """, parent).fetchone()
            if pending is not None:
                return "pending"
            db.execute("UPDATE memories SET state = 'ready' WHERE owner_id = ? AND id = ?", parent)
            return "ready"

    def delete_memory(self, owner_id: str, memory_id: UUID) -> None:
        identity = (owner_id, str(memory_id))
        with self.storage.connection(write=True) as db:
            db.execute("INSERT INTO deleted_memories VALUES (?, ?) ON CONFLICT DO NOTHING", identity)
            db.execute("DELETE FROM memories WHERE owner_id = ? AND id = ?", identity)

    def get_revision(self, owner_id: str, memory_id: UUID, revision_id: UUID) -> dict | None:
        with self.storage.connection() as db:
            row = revision_record(db, (owner_id, str(memory_id)), str(revision_id))
            return dict(row) if row is not None else None

    def write_revision(self, owner_id: str, memory_id: UUID, revision: RevisionWrite) -> dict:
        parent = (owner_id, str(memory_id))
        with self.storage.connection(write=True) as db:
            current = memory_record(db, parent, include_pending=False)
            if current is None:
                raise LookupError("Ready memory does not exist.")
            if current["version"] != revision.expected_version:
                raise RevisionConflict("Memory version has changed.")
            if revision_record(db, parent, str(revision.id)) is not None:
                raise RevisionConflict("Revision ID is already in use.")

            source_id = current["current_revision_id"]
            proposal_id = None
            text, note = revision.text, revision.note
            provenance = revision.provenance or "owner_manual"
            if revision.kind == "accepted":
                proposal_id = str(revision.proposal_id)
                proposal = revision_record(db, parent, proposal_id)
                if proposal is None or proposal["kind"] != "ai_proposal":
                    raise LookupError("Proposal does not exist.")
                if (proposal["input_version"], proposal["source_revision_id"]) != (revision.expected_version, source_id):
                    raise RevisionConflict("Proposal was generated from a different version.")
                text, note, provenance = proposal["text"], proposal["note"], "owner_acceptance"

            version = None if revision.kind == "ai_proposal" else revision.expected_version + 1
            row = db.execute("""
                INSERT INTO memory_revisions (
                    owner_id, memory_id, id, kind, provenance, input_version, source_revision_id, proposal_id,
                    result_version, created_at, text, note
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
                """, (
                    *parent, str(revision.id), revision.kind, provenance, revision.expected_version, source_id,
                    proposal_id, version, utc_stamp(datetime.now(UTC)), text, note,
                )).fetchone()
            if version is not None:
                db.execute("UPDATE memories SET version = ? WHERE owner_id = ? AND id = ?", (version, *parent))
            return dict(row)

    def list_day(
        self, owner_id: str, day: date, *, limit: int = 50, after: DayCursor | None = None
    ) -> DayPage:
        if type(limit) is not int or not 1 <= limit <= MAX_DAY_PAGE:
            raise ValueError(f"Day page limit must be between 1 and {MAX_DAY_PAGE}.")
        if type(day) is not date:
            raise ValueError("Provide a calendar date.")
        windows = journal_day_windows(day, self.journal_zone)
        position = ""
        position_params = ()
        if after is not None:
            if (after.owner_id, after.day, after.zone) != (owner_id, day, self.journal_zone.key):
                raise ValueError("Cursor does not match the journal query.")
            if not isinstance(after.id, UUID) or not any(
                valid_day_position(after.captured_at, start, end) for start, end in windows
            ):
                raise ValueError("Cursor is outside the journal day.")
            position = "AND (captured_at, id) > (?, ?)"
            position_params = (after.captured_at, str(after.id))
        rows = []
        with self.storage.connection() as db:
            db.execute("BEGIN")
            for start, end in windows:
                rows.extend(db.execute(
                    f"""{MEMORY_VIEW}
                        WHERE owner_id = ? AND state = 'ready' AND captured_at >= ? AND captured_at < ?
                        {position} ORDER BY captured_at ASC, id ASC LIMIT ?""",
                    (owner_id, start, end, *position_params, limit + 1 - len(rows)),
                ).fetchall())
                if len(rows) > limit:
                    break
        next_cursor = None
        if len(rows) > limit:
            last = rows[limit - 1]
            next_cursor = DayCursor(owner_id, day, self.journal_zone.key, last["captured_at"], UUID(last["id"]))
        return DayPage([decode_memory(row) for row in rows[:limit]], next_cursor)


def valid_day_position(value: str, start: str, end: str) -> bool:
    if not isinstance(value, str) or not start <= value < end or not value.endswith("Z"):
        return False
    try:
        return utc_stamp(datetime.fromisoformat(value)) == value
    except (ValueError, OverflowError):
        return False


def decode_memory(row: sqlite3.Row) -> dict:
    result = dict(row)
    del result["create_hash"]
    result["transcript_segments"] = json.loads(result["transcript_segments"])
    return result


def memory_record(
    db: sqlite3.Connection, identity: tuple[str, str], *, include_pending: bool = True
) -> dict | None:
    visibility = "" if include_pending else "AND state = 'ready'"
    row = db.execute(f"{MEMORY_VIEW} WHERE owner_id = ? AND id = ? {visibility}", identity).fetchone()
    return decode_memory(row) if row is not None else None


def revision_record(db: sqlite3.Connection, parent: tuple[str, str], revision_id: str) -> sqlite3.Row | None:
    return db.execute(
        "SELECT * FROM memory_revisions WHERE owner_id = ? AND memory_id = ? AND id = ?", (*parent, revision_id)
    ).fetchone()
