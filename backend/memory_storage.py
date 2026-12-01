"""Owner-scoped persistence for the canonical memory domain."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from backend.memory import (
    DEFAULT_JOURNAL_ZONE, MAX_DAY_PAGE, MAX_RANGE_DAYS, InitialReview, MemoryCreate, RevisionWrite,
    iana_zone, journal_day_windows,
)
from backend.time_values import utc_stamp

if TYPE_CHECKING:
    from backend.storage import Storage

MEMORY_VIEW = """
    SELECT memories.*,
        (SELECT id FROM memory_assets
         WHERE owner_id = memories.owner_id AND memory_id = memories.id AND original_audio = 1) AS original_audio_asset_id,
        (SELECT json_object(
            'id', id, 'kind', kind, 'provenance', provenance, 'input_version', input_version,
            'source_revision_id', source_revision_id, 'result_version', result_version,
            'created_at', created_at, 'text', text, 'note', note
         ) FROM memory_revisions
         WHERE owner_id = memories.owner_id AND memory_id = memories.id AND result_version = memories.version) AS current_revision,
        (SELECT json_group_array(json_object(
            'id', id, 'kind', kind, 'display_filename', display_filename, 'mime_type', mime_type,
            'size_bytes', size_bytes, 'media_timestamp', media_timestamp, 'state', state
         ) ORDER BY id) FROM memory_assets
         WHERE owner_id = memories.owner_id AND memory_id = memories.id) AS assets
    FROM memories
"""


class RevisionConflict(ValueError):
    """The accepted version or proposal input no longer matches the write."""


@dataclass(frozen=True)
class MemoryCursor:
    owner_id: str
    first_day: date
    last_day: date
    zone: str
    captured_at: str
    id: UUID


@dataclass(frozen=True)
class MemoryPage:
    items: list[dict]
    next_cursor: MemoryCursor | None


class MemoryStore:
    def __init__(self, storage: "Storage", journal_zone: str = DEFAULT_JOURNAL_ZONE) -> None:
        self.storage = storage
        self.journal_zone = iana_zone(journal_zone)

    def create_memory(
        self, owner_id: str, memory: MemoryCreate, *, review: InitialReview | None = None, uploader: str | None = None,
    ) -> tuple[str, dict | None]:
        """Create or replay a memory. For an attachment-bearing memory, `uploader` (a device ID, or None for the
        owner session) becomes the principal allowed to upload. An identical device replay can replace an
        inactive device of the same role, including after the last upload if the finalize reply was lost."""
        if review is not None and memory.assets:
            raise ValueError("An initial review requires a ready memory.")
        initial, fingerprint = initial_payload(memory, review)
        identity = (owner_id, str(memory.id))
        with self.storage.connection(write=True) as db:
            if db.execute("SELECT 1 FROM deleted_memories WHERE owner_id = ? AND id = ?", identity).fetchone():
                return "memory_deleted", None
            existing = db.execute("SELECT create_hash FROM memories WHERE owner_id = ? AND id = ?", identity).fetchone()
            if existing is not None:
                if existing["create_hash"] != fingerprint:
                    return "memory_id_conflict", None
                record = memory_record(db, identity)
                if initial["assets"] and uploader is not None and not replay_uploader(db, identity, uploader):
                    return "upload_not_authorized", None
                return "existing", record

            assets = initial["assets"]
            if assets:
                placeholders = ", ".join("?" for _ in assets)
                asset_ids = [asset["id"] for asset in assets]
                if db.execute(
                    f"SELECT 1 FROM memory_assets WHERE owner_id = ? AND id IN ({placeholders})",
                    (owner_id, *asset_ids),
                ).fetchone():
                    return "asset_id_conflict", None
            received_at = utc_stamp(datetime.now(UTC))
            insert_memory(db, owner_id, initial, fingerprint, received_at)
            if review is not None:
                seed_revision(db, identity, review, received_at, str(uuid4()), "owner_manual")
            if assets:
                bind_uploader(db, identity, uploader)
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
        with self.storage.connection(write=True) as db:
            return mark_ready(db, (owner_id, str(memory_id), str(asset_id)), verified_size, verified_sha256)

    def delete_memory(self, owner_id: str, memory_id: UUID) -> None:
        with self.storage.connection(write=True) as db:
            delete_memory_rows(db, (owner_id, str(memory_id)))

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
        self, owner_id: str, day: date, *, limit: int = 50, after: MemoryCursor | None = None
    ) -> MemoryPage:
        return self.list_range(owner_id, day, day, limit=limit, after=after)

    def list_range(
        self, owner_id: str, first_day: date, last_day: date, *, limit: int = 50, after: MemoryCursor | None = None,
    ) -> MemoryPage:
        if type(limit) is not int or not 1 <= limit <= MAX_DAY_PAGE:
            raise ValueError(f"Day page limit must be between 1 and {MAX_DAY_PAGE}.")
        if type(first_day) is not date or type(last_day) is not date:
            raise ValueError("Provide calendar dates.")
        days = (last_day - first_day).days + 1
        if not 1 <= days <= MAX_RANGE_DAYS:
            raise ValueError("Journal range is invalid.")
        windows = sorted(
            window for offset in range(days)
            for window in journal_day_windows(first_day + timedelta(days=offset), self.journal_zone)
        )
        merged: list[tuple[str, str]] = []
        for low, high in windows:
            if merged and low <= merged[-1][1]:
                start, end = merged[-1]
                merged[-1] = start, max(end, high)
            else:
                merged.append((low, high))
        position = ""
        position_params = ()
        if after is not None:
            if (after.owner_id, after.first_day, after.last_day, after.zone) != (
                owner_id, first_day, last_day, self.journal_zone.key,
            ):
                raise ValueError("Cursor does not match the journal query.")
            if not isinstance(after.id, UUID) or not any(
                valid_day_position(after.captured_at, start, end) for start, end in merged
            ):
                raise ValueError("Cursor is outside the journal day.")
            position = "AND (captured_at, id) > (?, ?)"
            position_params = (after.captured_at, str(after.id))
        rows = []
        with self.storage.connection() as db:
            db.execute("BEGIN")
            for start, end in merged:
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
            next_cursor = MemoryCursor(
                owner_id, first_day, last_day, self.journal_zone.key, last["captured_at"], UUID(last["id"]),
            )
        return MemoryPage([decode_memory(row) for row in rows[:limit]], next_cursor)


def initial_payload(memory: MemoryCreate, review: InitialReview | None = None) -> tuple[dict, bytes]:
    initial = memory.snapshot()
    if review is not None:
        initial["initial_review"] = review.model_dump(mode="json")
    payload = json.dumps(initial, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    return initial, sha256(payload.encode("ascii")).digest()


def insert_memory(
    db: sqlite3.Connection, owner_id: str, initial: dict, fingerprint: bytes, received_at: str,
) -> None:
    assets = initial["assets"]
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
            **initial, "owner_id": owner_id, "received_at": received_at,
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
                **asset, "owner_id": owner_id, "memory_id": initial["id"], "storage_key": uuid4().hex,
                "original_audio": int(asset["id"] == initial["original_audio_asset_id"]),
            })


def seed_revision(
    db: sqlite3.Connection, identity: tuple[str, str], review: InitialReview,
    created_at: str, revision_id: str, provenance: str,
) -> None:
    db.execute("""
        INSERT INTO memory_revisions (
            owner_id, memory_id, id, kind, provenance, input_version, result_version, created_at, text, note
        ) VALUES (?, ?, ?, 'manual', ?, 0, 1, ?, ?, ?)
        """, (*identity, revision_id, provenance, created_at, review.text, review.note))
    db.execute("UPDATE memories SET version = 1 WHERE owner_id = ? AND id = ?", identity)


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
    result["assets"] = json.loads(result["assets"])
    result["current_revision"] = json.loads(result["current_revision"]) if result["current_revision"] else None
    result["current_revision_id"] = result["current_revision"]["id"] if result["current_revision"] else None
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


def bind_uploader(db: sqlite3.Connection, identity: tuple[str, str], device_id: str | None) -> None:
    db.execute("""
        INSERT INTO media_uploaders (owner_id, memory_id, device_id) VALUES (?, ?, ?)
        ON CONFLICT (owner_id, memory_id) DO UPDATE SET device_id = excluded.device_id
        """, (*identity, device_id))


def replay_uploader(db: sqlite3.Connection, identity: tuple[str, str], uploader: str) -> bool:
    binding = db.execute("""
        SELECT b.device_id, old.role, old.expires_at, old.revoked_at, replacement.role AS replacement_role
        FROM media_uploaders b
        JOIN devices old ON old.id = b.device_id AND old.owner_id = b.owner_id
        JOIN devices replacement ON replacement.id = ? AND replacement.owner_id = b.owner_id
        WHERE b.owner_id = ? AND b.memory_id = ?
          AND replacement.revoked_at IS NULL AND replacement.expires_at > unixepoch()
        """, (uploader, *identity)).fetchone()
    if binding is None:
        return False
    if binding["device_id"] == uploader:
        return True
    if binding["role"] != binding["replacement_role"] or (
        binding["revoked_at"] is None and binding["expires_at"] > int(datetime.now(UTC).timestamp())
    ):
        return False
    bind_uploader(db, identity, uploader)
    return True


def mark_ready(db: sqlite3.Connection, identity: tuple[str, str, str], size: int, sha256_hex: str) -> str:
    """Mark one verified attachment ready in the caller's transaction and promote the memory when complete."""
    parent = identity[:2]
    declared = db.execute(
        "SELECT size_bytes, sha256 FROM memory_assets WHERE owner_id = ? AND memory_id = ? AND id = ?", identity,
    ).fetchone()
    if declared is None:
        raise LookupError("Attachment does not exist.")
    if (declared["size_bytes"], declared["sha256"]) != (size, sha256_hex):
        raise ValueError("Verified attachment integrity does not match the manifest.")
    db.execute("UPDATE memory_assets SET state = 'ready' WHERE owner_id = ? AND memory_id = ? AND id = ?", identity)
    pending = db.execute(
        "SELECT 1 FROM memory_assets WHERE owner_id = ? AND memory_id = ? AND state = 'pending' LIMIT 1", parent,
    ).fetchone()
    if pending is not None:
        return "pending"
    db.execute("UPDATE memories SET state = 'ready' WHERE owner_id = ? AND id = ?", parent)
    return "ready"


def delete_memory_rows(db: sqlite3.Connection, identity: tuple[str, str]) -> None:
    db.execute("INSERT INTO deleted_memories VALUES (?, ?) ON CONFLICT DO NOTHING", identity)
    db.execute("DELETE FROM memories WHERE owner_id = ? AND id = ?", identity)
