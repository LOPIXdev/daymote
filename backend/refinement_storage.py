"""Durable AI refinement requests (schema version 8) and the proposal lifecycle.

A request row records identity, source selection, state and safe provenance only. Candidate text lives in an
immutable `ai_proposal` revision row, which is never part of the accepted head. Only explicit acceptance writes
an `accepted` revision through the shared revision path.
"""

import json
import logging
import sqlite3
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Literal
from uuid import UUID, uuid4

from backend.ai_editor import MAX_SOURCE_CHARS, OutputRejected, parse_candidate
from backend.ai_provider import ProviderFailure, Refiner
from backend.memory import RevisionWrite
from backend.memory_storage import RevisionConflict, insert_revision, memory_record, revision_record
from backend.time_values import utc_stamp

logger = logging.getLogger("uvicorn.error")

PROPOSAL_PROVENANCE = "ai_editor"
LEASE_MARGIN_SECONDS = 30
Source = Literal["original", "current"]


class RefinementIdConflict(ValueError):
    """The request ID is already bound to a different memory, version or source."""


class RefinementBusy(RuntimeError):
    """Another provider call is still within its lease."""


class NotRefinable(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class RefinementStateConflict(ValueError):
    """The request is not in a state that allows this decision."""


@dataclass(frozen=True)
class Started:
    record: dict
    source_text: str
    note: str | None


def now_stamp() -> str:
    return utc_stamp(datetime.now(UTC))


def request_fingerprint(memory_id: str, expected_version: int, source: str) -> bytes:
    binding = json.dumps([memory_id, expected_version, source], separators=(",", ":"))
    return sha256(b"daymote-refinement-v1\0" + binding.encode("ascii")).digest()


def select_source(memory: dict, source: Source) -> tuple[str | None, str | None]:
    """Return the text sent to the editor and the note a proposal carries forward."""
    original = memory["original_text"] if memory["original_text"] is not None else memory["original_transcript"]
    head = memory["current_revision"]
    note = head["note"] if head is not None else memory["original_note"]
    if source == "current" and head is not None and head["text"] is not None:
        return head["text"], note
    return original, note


class RefinementStore:
    def __init__(self, storage, lease_seconds: float) -> None:
        self.storage = storage
        self.lease = timedelta(seconds=lease_seconds + LEASE_MARGIN_SECONDS)

    def interrupt_pending(self) -> int:
        """At startup no call can still be running. Pending work becomes an honest terminal state."""
        with self.storage.connection(write=True) as db:
            return db.execute(
                "UPDATE refinement_requests SET state = 'interrupted', finished_at = ? WHERE state = 'pending'",
                (now_stamp(),),
            ).rowcount

    def get(self, owner_id: str, memory_id: UUID, request_id: UUID) -> dict | None:
        with self.storage.connection() as db:
            return request_view(db, owner_id, str(request_id), str(memory_id))

    def begin(
        self, owner_id: str, memory_id: UUID, request_id: UUID, expected_version: int, source: Source,
        refiner: Refiner | None,
    ) -> dict | Started:
        """Return a stored request for a replay, or record a new pending request before any outbound call."""
        identity = (owner_id, str(memory_id))
        fingerprint = request_fingerprint(str(memory_id), expected_version, source)
        with self.storage.connection(write=True) as db:
            existing = db.execute(
                "SELECT memory_id, request_hash FROM refinement_requests WHERE owner_id = ? AND id = ?",
                (owner_id, str(request_id)),
            ).fetchone()
            if existing is not None:
                if existing["request_hash"] != fingerprint:
                    raise RefinementIdConflict("Request ID is bound to another refinement.")
                return request_view(db, owner_id, str(request_id), str(memory_id))
            if refiner is None:
                raise NotRefinable("ai_disabled")
            memory = memory_record(db, identity, include_pending=False)
            if memory is None:
                raise LookupError("Ready memory does not exist.")
            if memory["version"] != expected_version:
                raise RevisionConflict("Memory version has changed.")
            text, note = select_source(memory, source)
            if text is None:
                raise NotRefinable("not_refinable")
            if len(text) > MAX_SOURCE_CHARS:
                raise NotRefinable("source_too_large")
            started = datetime.now(UTC)
            db.execute(
                "UPDATE refinement_requests SET state = 'interrupted', finished_at = ? "
                "WHERE owner_id = ? AND state = 'pending' AND started_at < ?",
                (utc_stamp(started), owner_id, utc_stamp(started - self.lease)),
            )
            if db.execute(
                "SELECT 1 FROM refinement_requests WHERE owner_id = ? AND state = 'pending'", (owner_id,)
            ).fetchone():
                raise RefinementBusy("Another refinement is running.")
            db.execute("""
                INSERT INTO refinement_requests (
                    owner_id, id, memory_id, request_hash, source, input_version, source_revision_id,
                    provider, model, prompt_version, state, started_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                """, (
                    owner_id, str(request_id), str(memory_id), fingerprint, source, memory["version"],
                    memory["current_revision_id"], refiner.provider, refiner.model, refiner.prompt_version,
                    utc_stamp(started),
                ))
            return Started(request_view(db, owner_id, str(request_id), str(memory_id)), text, note)

    def run(
        self, owner_id: str, memory_id: UUID, request_id: UUID, expected_version: int, source: Source,
        refiner: Refiner | None,
    ) -> tuple[bool, dict]:
        """Run one bounded synchronous refinement. Returns (created, request view)."""
        started = self.begin(owner_id, memory_id, request_id, expected_version, source, refiner)
        if not isinstance(started, Started):
            return False, started
        clock = time.monotonic()
        candidate: str | None = None
        failure: str | None = None
        usage: tuple[int | None, int | None] = (None, None)
        try:
            result = refiner.refine(started.source_text)
            usage = (result.input_tokens, result.output_tokens)
            candidate = parse_candidate(result.content, started.source_text)
        except (ProviderFailure, OutputRejected) as error:
            failure = error.code
        except Exception as error:  # noqa: BLE001 - an adapter defect must still end the request honestly.
            logger.error("AI refinement adapter failed with %s.", type(error).__name__)
            failure = "internal_error"
        latency = int((time.monotonic() - clock) * 1000)
        if failure is not None:
            logger.warning("AI refinement %s ended with %s.", request_id, failure)
        record = self.finish(owner_id, memory_id, request_id, started, candidate, failure, latency, usage)
        return True, record

    def finish(
        self, owner_id: str, memory_id: UUID, request_id: UUID, started: Started, candidate: str | None,
        failure: str | None, latency: int, usage: tuple[int | None, int | None],
    ) -> dict:
        identity = (owner_id, str(memory_id))
        with self.storage.connection(write=True) as db:
            row = db.execute(
                "SELECT state, input_version, source_revision_id FROM refinement_requests WHERE owner_id = ? AND id = ?",
                (owner_id, str(request_id)),
            ).fetchone()
            memory = memory_record(db, identity, include_pending=False)
            if row is None or memory is None:
                # Deleting the memory cascades its requests and proposals. Nothing may be stored.
                raise LookupError("Ready memory does not exist.")
            if row["state"] != "pending":
                return request_view(db, owner_id, str(request_id), str(memory_id))
            if failure is None and (memory["version"], memory["current_revision_id"]) != (
                row["input_version"], row["source_revision_id"],
            ):
                failure = "source_changed"
            state, proposal_id = "failed", None
            if failure is None and candidate is None:
                state = "unchanged"
            elif failure is None:
                proposal_id = str(uuid4())
                insert_revision(db, identity, RevisionWrite(
                    id=proposal_id, kind="ai_proposal", expected_version=row["input_version"],
                    text=candidate, note=started.note, provenance=PROPOSAL_PROVENANCE,
                ))
                state = "proposed"
            db.execute("""
                UPDATE refinement_requests
                SET state = ?, failure = ?, proposal_id = ?, finished_at = ?, latency_ms = ?,
                    input_tokens = ?, output_tokens = ?
                WHERE owner_id = ? AND id = ?
                """, (
                    state, failure if state == "failed" else None, proposal_id, now_stamp(), latency, *usage,
                    owner_id, str(request_id),
                ))
            return request_view(db, owner_id, str(request_id), str(memory_id))

    def accept(
        self, owner_id: str, memory_id: UUID, request_id: UUID, revision_id: UUID, expected_version: int,
    ) -> tuple[bool, dict]:
        """Explicit owner acceptance through the shared revision path. Returns (created, revision)."""
        identity = (owner_id, str(memory_id))
        with self.storage.connection(write=True) as db:
            row = db.execute(
                "SELECT state, proposal_id, accepted_revision_id FROM refinement_requests "
                "WHERE owner_id = ? AND id = ? AND memory_id = ?",
                (owner_id, str(request_id), str(memory_id)),
            ).fetchone()
            if row is None:
                raise LookupError("Refinement request does not exist.")
            if row["state"] == "accepted":
                if row["accepted_revision_id"] != str(revision_id):
                    raise RefinementStateConflict("The proposal was accepted with another revision ID.")
                return False, dict(revision_record(db, identity, str(revision_id)))
            if row["state"] != "proposed":
                raise RefinementStateConflict("Only a proposed refinement can be accepted.")
            revision = insert_revision(db, identity, RevisionWrite(
                id=revision_id, kind="accepted", expected_version=expected_version, proposal_id=row["proposal_id"],
            ))
            db.execute(
                "UPDATE refinement_requests SET state = 'accepted', accepted_revision_id = ?, decided_at = ? "
                "WHERE owner_id = ? AND id = ?",
                (str(revision_id), now_stamp(), owner_id, str(request_id)),
            )
            return True, revision

    def reject(self, owner_id: str, memory_id: UUID, request_id: UUID) -> dict:
        with self.storage.connection(write=True) as db:
            row = db.execute(
                "SELECT state FROM refinement_requests WHERE owner_id = ? AND id = ? AND memory_id = ?",
                (owner_id, str(request_id), str(memory_id)),
            ).fetchone()
            if row is None:
                raise LookupError("Refinement request does not exist.")
            if row["state"] == "proposed":
                db.execute(
                    "UPDATE refinement_requests SET state = 'rejected', decided_at = ? WHERE owner_id = ? AND id = ?",
                    (now_stamp(), owner_id, str(request_id)),
                )
            elif row["state"] != "rejected":
                raise RefinementStateConflict("Only a proposed refinement can be rejected.")
            return request_view(db, owner_id, str(request_id), str(memory_id))


def request_view(db: sqlite3.Connection, owner_id: str, request_id: str, memory_id: str) -> dict | None:
    row = db.execute(
        "SELECT * FROM refinement_requests WHERE owner_id = ? AND id = ? AND memory_id = ?",
        (owner_id, request_id, memory_id),
    ).fetchone()
    if row is None:
        return None
    record = dict(row)
    del record["request_hash"], record["owner_id"]
    proposal = None
    if record["proposal_id"] is not None:
        stored = revision_record(db, (owner_id, memory_id), record["proposal_id"])
        proposal = {"id": stored["id"], "text": stored["text"], "note": stored["note"]}
    version = db.execute(
        "SELECT version FROM memories WHERE owner_id = ? AND id = ? AND state = 'ready'", (owner_id, memory_id),
    ).fetchone()
    record["proposal"] = proposal
    record["acceptable"] = record["state"] == "proposed" and version is not None and version[0] == record["input_version"]
    return record
