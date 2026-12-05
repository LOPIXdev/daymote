import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from datetime import date
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import UUID, uuid4

from pydantic import ValidationError

from backend.backup import copy_database
from backend.legacy_storage import legacy_memory
from backend.memory import AssetManifest, InitialReview, MemoryCreate, RevisionWrite, iana_zone, journal_day_windows
from backend.memory_schema import create_memory_schema
from backend.memory_storage import MemoryStore, RevisionConflict
from backend.storage import Storage

SP21_SCHEMA = """
    CREATE TABLE owner (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT UNIQUE NOT NULL, session_key_id BLOB);
    CREATE TABLE captures (
        owner_id TEXT NOT NULL REFERENCES owner(id), id TEXT NOT NULL, raw_text TEXT NOT NULL, text TEXT NOT NULL,
        captured_at TEXT NOT NULL, received_at TEXT NOT NULL, source TEXT NOT NULL, input_type TEXT NOT NULL,
        create_hash BLOB NOT NULL, PRIMARY KEY (owner_id, id)
    );
    CREATE INDEX captures_by_owner ON captures (owner_id, captured_at DESC, id ASC);
    CREATE TABLE deleted_captures (
        owner_id TEXT NOT NULL REFERENCES owner(id), id TEXT NOT NULL, PRIMARY KEY (owner_id, id)
    );
    CREATE TABLE sessions (
        token_hash BLOB PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES owner(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE devices (
        id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES owner(id),
        role TEXT NOT NULL CHECK (role IN ('capture', 'phone')), token_hash BLOB UNIQUE NOT NULL,
        expires_at INTEGER NOT NULL, revoked_at INTEGER
    );
    PRAGMA user_version = 2;
"""

CAPTURE_TIME = "2024-06-01T01:10:00.321+03:00"
ORIGINAL = "\x00  Original İ 🧪\r\nCombining e\u0301\t "


def memory(**overrides) -> MemoryCreate:
    return MemoryCreate(**{
        "id": uuid4(), "capture_method": "text", "source": "android",
        "captured_at": CAPTURE_TIME, "original_text": ORIGINAL,
        **overrides,
    })


def asset(**overrides) -> AssetManifest:
    return AssetManifest(**{
        "id": uuid4(), "kind": "image", "display_filename": "Photo ü.png", "mime_type": "image/png",
        "size_bytes": 5, "sha256": sha256(b"probe").hexdigest(),
        **overrides,
    })


def revision(kind: str, expected_version: int, **values) -> RevisionWrite:
    return RevisionWrite(id=uuid4(), kind=kind, expected_version=expected_version, **values)


class MemoryStorageTest(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.storage = Storage(self.directory / "daymote.sqlite3")
        self.storage.initialize()
        self.owner = self.storage.owner_id()
        self.memories = MemoryStore(self.storage)

    def create(self, item: MemoryCreate) -> dict:
        outcome, record = self.memories.create_memory(self.owner, item)
        self.assertEqual(outcome, "created")
        self.assertIsNotNone(record)
        return record

    def ready(self, item: MemoryCreate, attachment: AssetManifest) -> str:
        return self.memories.mark_asset_ready(
            self.owner, item.id, attachment.id, verified_size=attachment.size_bytes, verified_sha256=attachment.sha256,
        )

    def test_exact_original_and_first_receipt_survive_edit_replay_and_reopen(self) -> None:
        item = memory(capture_zone="Europe/Istanbul", original_note="User note separate from original")
        created = self.create(item)
        self.assertEqual(created["original_text"], ORIGINAL)
        self.assertEqual(created["original_note"], item.original_note)
        self.assertIsNone(created["original_transcript"])
        self.assertIsNone(created["original_audio_asset_id"])
        self.assertEqual(created["captured_at"], "2024-05-31T22:10:00.321000Z")
        self.assertEqual(created["capture_offset_minutes"], 180)
        self.assertEqual(created["capture_zone"], "Europe/Istanbul")
        self.assertRegex(created["received_at"], r"T\d{2}:\d{2}:\d{2}\.\d{6}Z$")
        self.assertEqual((created["state"], created["version"]), ("ready", 0))
        self.assertNotIn("create_hash", created)
        edit = revision("manual", 0, text="Edited snapshot")
        accepted = self.memories.write_revision(self.owner, item.id, edit)

        reopened = Storage(self.storage.path)
        reopened.initialize()
        store = MemoryStore(reopened)
        self.assertEqual(reopened.owner_id(), self.owner)
        normalized = memory(**{
            **item.model_dump(), "captured_at": created["captured_at"], "capture_offset_minutes": 180,
        })
        outcome, replay = store.create_memory(self.owner, normalized)
        self.assertEqual(outcome, "existing")
        projection = {key: value for key, value in accepted.items() if key not in {"owner_id", "memory_id", "proposal_id"}}
        self.assertEqual(replay, {
            **created, "version": 1, "current_revision_id": str(edit.id), "current_revision": projection,
        })
        for change in ({"original_text": "different"}, {"original_note": None}, {"capture_zone": None}):
            altered = memory(**{**item.model_dump(), **change})
            self.assertEqual(store.create_memory(self.owner, altered), ("memory_id_conflict", None))
        self.assertEqual(store.get_memory(self.owner, item.id), replay)

    def test_capture_time_validation_and_unknown_offset(self) -> None:
        for change in (
            {"captured_at": "2024-06-01T01:10:00"},
            {"captured_at": "2024-02-30T01:10:00Z"},
            {"captured_at": "0001-01-01T00:00:00+01:00"},
            {"capture_offset_minutes": 120},
            {"capture_zone": "America/New_York"},
            {"capture_zone": "../invalid"},
        ):
            with self.subTest(field=next(iter(change))), self.assertRaises(ValidationError):
                memory(**change)
        for stamp, expected_offset in (
            ("2024-06-01T00:00:00Z", None), ("2024-06-01T00:00:00-00:00", None), ("2024-06-01T00:00:00+00:00", 0),
        ):
            record = self.create(memory(captured_at=stamp))
            self.assertEqual((record["captured_at"], record["capture_offset_minutes"]),
                             ("2024-06-01T00:00:00.000000Z", expected_offset))

    def test_multiround_dictation_preserves_segments_and_has_no_implicit_audio(self) -> None:
        segments = ("  first segment 🧪", "second\r\nsegment  ", " third e\u0301\t")
        item = memory(capture_method="dictation", original_text=None, transcript_segments=segments, original_note="Note")
        record = self.create(item)
        self.assertEqual(record["transcript_segments"], list(segments))
        self.assertEqual(record["original_transcript"], "\n".join(segments))
        self.assertIsNone(record["original_text"])
        self.assertIsNone(record["original_audio_asset_id"])
        self.assertEqual(record["original_note"], "Note")
        self.memories.write_revision(self.owner, item.id, revision("manual", 0, text="Reviewed"))
        self.assertEqual(self.memories.get_memory(self.owner, item.id)["transcript_segments"], list(segments))
        for change in ({"transcript_segments": ()}, {"original_transcript": "Different"}, {"transcript_segments": ("  ",)}):
            with self.assertRaises(ValidationError):
                memory(**{**item.model_dump(), **change})

    def test_media_only_manifest_is_atomic_and_stays_hidden_until_every_asset_is_verified(self) -> None:
        photo = asset(media_timestamp="1999:01:01 12:00:00")
        audio = asset(kind="audio", display_filename="Clip.m4a", mime_type="audio/mp4")
        item = memory(capture_method="media_import", original_text=None, assets=(photo, audio), original_audio_asset_id=audio.id)
        record = self.create(item)
        self.assertEqual(record["state"], "pending")
        self.assertEqual(record["original_audio_asset_id"], str(audio.id))
        for column in ("original_text", "original_transcript", "original_note"):
            self.assertIsNone(record[column])
        manifest = {row["id"]: row for row in self.memories.get_assets(self.owner, item.id)}
        self.assertEqual(manifest[str(photo.id)]["media_timestamp"], photo.media_timestamp)
        self.assertEqual(manifest[str(photo.id)]["display_filename"], photo.display_filename)
        self.assertRegex(manifest[str(photo.id)]["storage_key"], r"^[0-9a-f]{32}$")
        self.assertNotEqual(manifest[str(photo.id)]["storage_key"], manifest[str(audio.id)]["storage_key"])
        reversed_item = memory(**{**item.model_dump(), "assets": (audio, photo)})
        self.assertEqual(self.memories.create_memory(self.owner, reversed_item), ("existing", record))
        changed_photo = asset(**{**photo.model_dump(), "display_filename": "Another.png"})
        changed_item = memory(**{**item.model_dump(), "assets": (audio, changed_photo)})
        self.assertEqual(self.memories.create_memory(self.owner, changed_item), ("memory_id_conflict", None))

        journal_day = date(2024, 6, 1)
        self.assertIsNone(self.memories.get_memory(self.owner, item.id))
        self.assertEqual(self.memories.get_memory(self.owner, item.id, include_pending=True), record)
        self.assertEqual(self.memories.list_day(self.owner, journal_day).items, [])
        with self.assertRaisesRegex(sqlite3.IntegrityError, "verified attachment manifest"), self.storage.connection(write=True) as db:
            db.execute("UPDATE memories SET state = 'ready' WHERE owner_id = ? AND id = ?", (self.owner, str(item.id)))
        with self.assertRaises(LookupError):
            self.memories.write_revision(self.owner, item.id, revision("manual", 0, note="Pending edit"))
        with self.assertRaisesRegex(ValueError, "integrity"):
            self.memories.mark_asset_ready(self.owner, item.id, photo.id, verified_size=6, verified_sha256=photo.sha256)
        with self.assertRaisesRegex(ValueError, "integrity"):
            self.memories.mark_asset_ready(self.owner, item.id, photo.id, verified_size=5, verified_sha256="0" * 64)
        self.assertEqual(self.ready(item, photo), "pending")
        self.assertEqual(self.memories.list_day(self.owner, journal_day).items, [])
        self.assertEqual(self.ready(item, audio), "ready")
        self.assertEqual(self.ready(item, audio), "ready")
        ready = {**record, "state": "ready", "assets": [{**entry, "state": "ready"} for entry in record["assets"]]}
        self.assertEqual(self.memories.list_day(self.owner, journal_day).items, [ready])
        self.assertEqual(self.memories.create_memory(self.owner, item), ("existing", ready))
        self.assertEqual(self.memories.list_day(self.owner, date(1999, 1, 1)).items, [])

    def test_empty_media_placeholders_and_invalid_asset_metadata_are_rejected(self) -> None:
        photo = asset()
        for change in (
            {"mime_type": "text/html"}, {"mime_type": "image/svg+xml"}, {"mime_type": "audio/mp4"},
            {"display_filename": "../../file.png"}, {"display_filename": "C:drive.png"},
            {"display_filename": "fake\nname"}, {"size_bytes": 0}, {"size_bytes": True}, {"sha256": "d" * 63},
        ):
            with self.subTest(field=next(iter(change))), self.assertRaises(ValidationError):
                asset(**change)
        for change in (
            {"original_text": None}, {"capture_method": "media_import"}, {"capture_method": "audio_recording"},
            {"assets": (photo, photo)}, {"assets": tuple(asset() for _ in range(9))},
            {"assets": (photo,), "original_audio_asset_id": photo.id},
        ):
            with self.subTest(field=next(iter(change))), self.assertRaises(ValidationError):
                memory(**change)
        audio = asset(kind="audio", mime_type="audio/mpeg", display_filename="Audio.mp3")
        recording = memory(capture_method="audio_recording", original_text=None, assets=(audio,), original_audio_asset_id=audio.id)
        self.assertEqual(self.create(recording)["original_audio_asset_id"], str(audio.id))

    def test_asset_collision_fails_without_partial_memory_or_manifest(self) -> None:
        claimed = asset()
        original = memory(assets=(claimed,))
        self.create(original)
        rejected = memory(assets=(asset(), claimed))
        self.assertEqual(self.memories.create_memory(self.owner, rejected), ("asset_id_conflict", None))
        self.assertIsNone(self.memories.get_memory(self.owner, rejected.id, include_pending=True))
        self.assertEqual(self.memories.get_assets(self.owner, rejected.id), [])
        with self.assertRaises(LookupError):
            self.ready(rejected, claimed)

    def test_owner_bound_memories_revisions_assets_and_tombstones(self) -> None:
        other_storage = Storage(self.directory / "other.sqlite3")
        other_storage.initialize()
        other_owner = other_storage.owner_id()
        self.assertNotEqual(self.owner, other_owner)
        other_memories = MemoryStore(other_storage)
        photo = asset()
        item = memory(assets=(photo,))
        self.create(item)
        self.ready(item, photo)
        edit = revision("manual", 0, text="Private change")
        self.memories.write_revision(self.owner, item.id, edit)

        self.assertIsNone(self.memories.get_memory(other_owner, item.id, include_pending=True))
        self.assertIsNone(self.memories.get_revision(other_owner, item.id, edit.id))
        self.assertEqual(self.memories.get_assets(other_owner, item.id), [])
        self.assertEqual(self.memories.list_day(other_owner, date(2024, 6, 1)).items, [])
        with self.assertRaises(LookupError):
            self.memories.write_revision(other_owner, item.id, revision("manual", 1, text="Denied"))
        with self.assertRaises(LookupError):
            self.memories.mark_asset_ready(other_owner, item.id, photo.id, verified_size=5, verified_sha256=photo.sha256)
        with self.assertRaises(sqlite3.IntegrityError):
            self.memories.delete_memory(other_owner, item.id)
        with self.assertRaises(sqlite3.IntegrityError):
            self.memories.create_memory(other_owner, memory())

        self.memories.delete_memory(self.owner, item.id)
        self.memories.delete_memory(self.owner, item.id)
        self.assertIsNone(self.memories.get_memory(self.owner, item.id, include_pending=True))
        self.assertEqual(self.memories.get_assets(self.owner, item.id), [])
        self.assertIsNone(self.memories.get_revision(self.owner, item.id, edit.id))
        self.assertEqual(self.memories.create_memory(self.owner, item), ("memory_deleted", None))
        self.assertEqual(other_memories.create_memory(other_owner, item)[0], "created")
        with self.assertRaises(LookupError):
            self.ready(item, photo)

    def test_delete_before_create_prevents_late_replay(self) -> None:
        item = memory()
        self.memories.delete_memory(self.owner, item.id)
        self.assertEqual(self.memories.create_memory(self.owner, item), ("memory_deleted", None))
        self.assertIsNone(self.memories.get_memory(self.owner, item.id, include_pending=True))

    def test_manual_proposal_and_accepted_revisions_keep_provenance_and_check_versions(self) -> None:
        item = memory(original_note="Original note")
        self.create(item)
        manual = revision("manual", 0, text="Display form")
        saved = self.memories.write_revision(self.owner, item.id, manual)
        self.assertEqual((saved["input_version"], saved["result_version"], saved["source_revision_id"]), (0, 1, None))
        self.assertEqual(saved["provenance"], "owner_manual")
        proposal = revision("ai_proposal", 1, text="Suggested display", note="Suggested note", provenance="Synthetic model")
        proposed = self.memories.write_revision(self.owner, item.id, proposal)
        self.assertEqual((proposed["source_revision_id"], proposed["input_version"], proposed["result_version"]),
                         (str(manual.id), 1, None))
        self.assertEqual(proposed["provenance"], "Synthetic model")
        self.assertEqual(self.memories.get_memory(self.owner, item.id)["current_revision_id"], str(manual.id))
        with self.assertRaises(RevisionConflict):
            self.memories.write_revision(self.owner, item.id, revision("manual", 0, text="Stale"))
        with self.assertRaises(RevisionConflict):
            self.memories.write_revision(self.owner, item.id, RevisionWrite(
                id=manual.id, kind="manual", expected_version=1, text="Duplicate ID",
            ))
        unrelated = memory()
        self.create(unrelated)
        with self.assertRaises(LookupError):
            self.memories.write_revision(self.owner, unrelated.id, revision("accepted", 0, proposal_id=proposal.id))
        other_proposal = revision("ai_proposal", 1, text="Stale proposal", provenance="Synthetic model")
        self.memories.write_revision(self.owner, item.id, other_proposal)
        accept = revision("accepted", 1, proposal_id=proposal.id)
        accepted = self.memories.write_revision(self.owner, item.id, accept)
        self.assertEqual((accepted["text"], accepted["note"]), (proposed["text"], proposed["note"]))
        self.assertEqual((accepted["source_revision_id"], accepted["proposal_id"], accepted["result_version"]),
                         (str(manual.id), str(proposal.id), 2))
        self.assertEqual(accepted["provenance"], "owner_acceptance")
        self.assertRegex(accepted["created_at"], r"\.\d{6}Z$")
        current = self.memories.get_memory(self.owner, item.id)
        self.assertEqual((current["original_text"], current["original_note"], current["current_revision_id"]),
                         (ORIGINAL, "Original note", str(accept.id)))
        with self.assertRaises(RevisionConflict):
            self.memories.write_revision(self.owner, item.id, revision("accepted", 2, proposal_id=other_proposal.id))
        self.assertEqual(self.memories.get_revision(self.owner, item.id, manual.id), saved)
        self.assertEqual(self.memories.get_revision(self.owner, item.id, proposal.id), proposed)
        self.memories.delete_memory(self.owner, item.id)
        self.assertIsNone(self.memories.get_revision(self.owner, item.id, accept.id))
        self.assertIsNone(self.memories.get_revision(self.owner, item.id, proposal.id))

    def test_two_writes_from_one_version_accept_at_most_one(self) -> None:
        item = memory()
        self.create(item)

        def submit(text: str) -> bool:
            try:
                self.memories.write_revision(self.owner, item.id, revision("manual", 0, text=text))
            except RevisionConflict:
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertCountEqual(executor.map(submit, ["First write", "Second write"]), [True, False])
        self.assertEqual(self.memories.get_memory(self.owner, item.id)["version"], 1)

    def test_journal_day_uses_captured_time_and_cursor_orders_equal_instants(self) -> None:
        journal_day = date(2024, 6, 1)
        ids = [UUID(int=value) for value in (1, 2, 3, 4, 5)]
        for item in (
            memory(id=ids[1], captured_at="2024-05-31T21:00:00Z"),
            memory(id=ids[0], captured_at="2024-06-01T00:00:00+03:00"),
            memory(id=ids[2], captured_at="2024-06-01T23:59:59.999999+03:00"),
            memory(id=ids[3], captured_at="2024-06-02T00:00:00+03:00"),
            memory(id=ids[4], captured_at="2024-05-31T23:59:59.999999+03:00"),
        ):
            self.create(item)
        first = self.memories.list_day(self.owner, journal_day, limit=2)
        self.assertEqual([row["id"] for row in first.items], list(map(str, ids[:2])))
        self.assertNotEqual(first.items[0]["received_at"][:10], journal_day.isoformat())
        self.assertIsNotNone(first.next_cursor)
        second = self.memories.list_day(self.owner, journal_day, limit=2, after=first.next_cursor)
        self.assertEqual([row["id"] for row in second.items], [str(ids[2])])
        self.assertIsNone(second.next_cursor)
        self.assertEqual(len(self.memories.list_day(self.owner, journal_day, limit=100).items), 3)
        for limit in (0, 101, True):
            with self.assertRaises(ValueError):
                self.memories.list_day(self.owner, journal_day, limit=limit)
        for invalid in (
            replace(first.next_cursor, owner_id=uuid4().hex),
            replace(first.next_cursor, zone="UTC"), replace(first.next_cursor, first_day=date(2024, 6, 2)),
            replace(first.next_cursor, captured_at="2024-05-31T20:00:00.000000Z"),
            replace(first.next_cursor, captured_at="2024-06-01Tab:cd:ef.000000Z"),
        ):
            with self.assertRaises(ValueError):
                self.memories.list_day(self.owner, journal_day, after=invalid)

    def test_dst_spring_and_fall_queries_follow_iana_zone(self) -> None:
        new_york = MemoryStore(self.storage, "America/New_York")
        spring = date(2024, 3, 10)
        fall = date(2024, 11, 3)
        self.assertEqual(journal_day_windows(spring, new_york.journal_zone),
                         [("2024-03-10T05:00:00.000000Z", "2024-03-11T04:00:00.000000Z")])
        self.assertEqual(journal_day_windows(fall, new_york.journal_zone),
                         [("2024-11-03T04:00:00.000000Z", "2024-11-04T05:00:00.000000Z")])
        before_spring = memory(captured_at="2024-03-10T04:59:59.999999Z")
        start_spring = memory(captured_at="2024-03-10T05:00:00Z")
        outside_spring = memory(captured_at="2024-03-11T04:00:00Z")
        first_fold = memory(captured_at="2024-11-03T01:30:00-04:00", capture_zone="America/New_York")
        second_fold = memory(captured_at="2024-11-03T01:30:00-05:00", capture_zone="America/New_York")
        for item in (outside_spring, second_fold, start_spring, before_spring, first_fold):
            self.create(item)
        self.assertEqual([row["id"] for row in new_york.list_day(self.owner, spring).items], [str(start_spring.id)])
        self.assertEqual([row["id"] for row in new_york.list_day(self.owner, fall).items], [str(first_fold.id), str(second_fold.id)])
        self.assertEqual(journal_day_windows(date(2018, 11, 4), iana_zone("America/Sao_Paulo"))[0][0],
                         "2018-11-04T03:00:00.000000Z")
        apia = MemoryStore(self.storage, "Pacific/Apia")
        skipped = date(2011, 12, 30)
        self.assertEqual(journal_day_windows(skipped, apia.journal_zone), [])
        self.assertEqual(apia.list_day(self.owner, skipped).items, [])

    def test_date_rollback_across_midnight_uses_disjoint_windows_and_pages_across_them(self) -> None:
        newfoundland = MemoryStore(self.storage, "America/St_Johns")
        first_day, second_day = date(2009, 10, 31), date(2009, 11, 1)
        before = memory(captured_at="2009-11-01T02:29:59.999999Z")
        first_midnight = memory(captured_at="2009-11-01T02:30:00Z")
        rollback = memory(captured_at="2009-11-01T02:31:00Z")
        second_midnight = memory(captured_at="2009-11-01T03:30:00Z")
        for item in (rollback, second_midnight, before, first_midnight):
            self.create(item)
        first = newfoundland.list_day(self.owner, first_day, limit=1)
        self.assertEqual([row["id"] for row in first.items], [str(before.id)])
        self.assertIsNotNone(first.next_cursor)
        next_page = newfoundland.list_day(self.owner, first_day, limit=1, after=first.next_cursor)
        self.assertEqual([row["id"] for row in next_page.items], [str(rollback.id)])
        self.assertIsNone(next_page.next_cursor)
        self.assertEqual([row["id"] for row in newfoundland.list_day(self.owner, second_day).items],
                         [str(first_midnight.id), str(second_midnight.id)])

    def test_sqlite_enforces_ownership_and_immutable_fields(self) -> None:
        photo = asset()
        item = memory(assets=(photo,))
        self.create(item)
        self.ready(item, photo)
        self.memories.write_revision(self.owner, item.id, revision("manual", 0, text="Revision"))
        with self.storage.connection() as db:
            self.assertEqual(db.execute("PRAGMA foreign_keys").fetchone()[0], 1)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 8)
        for statement in (
            "UPDATE memories SET original_text = 'changed'",
            "UPDATE memory_assets SET display_filename = 'changed'",
            "UPDATE memory_revisions SET text = 'changed'",
            "INSERT INTO deleted_memories VALUES ('other owner', 'missing')",
        ):
            with self.assertRaises(sqlite3.IntegrityError), self.storage.connection(write=True) as db:
                db.execute(statement)

    def test_v2_upgrade_preserves_auth_captures_receipts_and_tombstones_in_one_store(self) -> None:
        legacy = Storage(self.directory / "sp21.sqlite3")
        with closing(sqlite3.connect(legacy.path)) as db, db:
            db.executescript(SP21_SCHEMA)
            db.execute("INSERT INTO owner VALUES (1, ?, ?)", (self.owner, b"session key verifier"))
        item = memory()
        bridge = {
            "id": str(item.id), "raw_text": ORIGINAL, "text": "Reviewed bridge text",
            "captured_at": item.capture_time()[0], "received_at": "2024-06-01T03:00:00.000000Z",
            "source": "web", "input_type": "text",
        }
        digest = sha256(b"bridge fingerprint").digest()
        removed = str(uuid4())
        with legacy.connection(write=True) as db:
            db.execute("""
                INSERT INTO captures (owner_id, id, raw_text, text, captured_at, received_at, source, input_type, create_hash)
                VALUES (:owner_id, :id, :raw_text, :text, :captured_at, :received_at, :source, :input_type, :create_hash)
                """, {**bridge, "owner_id": self.owner, "create_hash": digest})
            db.execute("INSERT INTO deleted_captures VALUES (?, ?)", (self.owner, removed))
        legacy.put_session(b"session digest", 1000, 0, None)
        legacy.add_device(self.owner, "synthetic-device", "capture", b"device digest", 1000)

        legacy.initialize()
        legacy.initialize()
        self.assertEqual(legacy.owner_id(), self.owner)
        self.assertEqual(legacy.session_owner(b"session digest", 0), self.owner)
        self.assertEqual(legacy.active_device(self.owner, "synthetic-device", 0)["token_hash"], b"device digest")
        store = MemoryStore(legacy)
        imported = store.list_day(self.owner, date(2024, 6, 1)).items[0]
        self.assertEqual(imported["original_text"], ORIGINAL)
        self.assertEqual(imported["received_at"], bridge["received_at"])
        self.assertEqual(imported["current_revision"]["text"], bridge["text"])
        self.assertEqual(imported["current_revision"]["provenance"], "legacy_capture_import")
        original_only = legacy_memory(bridge)
        self.assertEqual(store.create_memory(self.owner, original_only), ("existing", imported))
        self.assertEqual(store.create_memory(self.owner, original_only, review=InitialReview(text=bridge["text"])),
                         ("memory_id_conflict", None))
        self.assertEqual(store.create_memory(self.owner, memory(id=UUID(removed))), ("memory_deleted", None))
        with legacy.connection() as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 8)
            self.assertEqual(db.execute(
                "SELECT name FROM sqlite_schema WHERE name IN ('captures', 'deleted_captures', 'legacy_capture_replays')"
            ).fetchall(), [])

    def test_v4_upgrade_retires_the_bridge_replay_sidecar_without_touching_memories(self) -> None:
        legacy = Storage(self.directory / "sp23.sqlite3")
        legacy.initialize()
        store = MemoryStore(legacy)
        owner = legacy.owner_id()
        kept, removed = memory(), memory()
        reviewed = store.create_memory(owner, kept, review=InitialReview(text="Reviewed"))[1]
        store.create_memory(owner, removed)
        store.delete_memory(owner, removed.id)
        with legacy.connection(write=True) as db:
            # A real version 4 file has the bridge sidecar and no SP3.1/SP3.2 tables.
            db.execute("DROP TABLE asset_uploads")
            db.execute("DROP TABLE media_uploaders")
            db.execute("DROP TABLE refinement_requests")
            db.execute("""
                CREATE TABLE legacy_capture_replays (
                    owner_id TEXT NOT NULL, id TEXT NOT NULL, create_hash BLOB NOT NULL,
                    PRIMARY KEY (owner_id, id),
                    FOREIGN KEY (owner_id, id) REFERENCES memories(owner_id, id) ON DELETE CASCADE
                ) STRICT
                """)
            db.execute("INSERT INTO legacy_capture_replays VALUES (?, ?, ?)", (owner, str(kept.id), b"bridge digest"))
            db.execute("PRAGMA user_version = 4")
        legacy.initialize()
        legacy.initialize()
        self.assertEqual(legacy.owner_id(), owner)
        self.assertEqual(store.get_memory(owner, kept.id), reviewed)
        self.assertEqual(store.create_memory(owner, kept, review=InitialReview(text="Reviewed")), ("existing", reviewed))
        self.assertEqual(store.create_memory(owner, removed), ("memory_deleted", None))
        with legacy.connection() as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 8)
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_schema WHERE name = 'legacy_capture_replays'").fetchone())
            self.assertIsNotNone(db.execute("SELECT 1 FROM sqlite_schema WHERE name = 'asset_uploads'").fetchone())

        incomplete = Storage(self.directory / "sp23-incomplete.sqlite3")
        incomplete.initialize()
        with incomplete.connection(write=True) as db:
            db.execute("DROP TABLE asset_uploads")
            db.execute("DROP TABLE media_uploaders")
            db.execute("DROP TABLE refinement_requests")
            db.execute("PRAGMA user_version = 4")
        before = incomplete.path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "Incomplete"):
            incomplete.initialize()
        self.assertTrue(before == incomplete.path.read_bytes())

    def test_v3_upgrade_is_atomic_when_legacy_identity_collides(self) -> None:
        legacy = Storage(self.directory / "sp22.sqlite3")
        with legacy.connection(write=True) as db:
            # executescript is only used for fixture creation outside the migration.
            db.executescript(SP21_SCHEMA)
        with legacy.connection(write=True) as db:
            db.execute("INSERT INTO owner VALUES (1, ?, NULL)", (self.owner,))
            create_memory_schema(db)
            db.execute("PRAGMA user_version = 3")
        memory_id = uuid4()
        store = MemoryStore(legacy)
        canonical = memory(id=memory_id)
        self.assertEqual(store.create_memory(self.owner, canonical)[0], "created")
        with legacy.connection(write=True) as db:
            db.execute("INSERT INTO deleted_captures VALUES (?, ?)", (self.owner, str(memory_id)))
        before = legacy.path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "Legacy capture IDs conflict"):
            legacy.initialize()
        self.assertTrue(before == legacy.path.read_bytes())
        with legacy.connection(write=True) as db:
            db.execute("DELETE FROM deleted_captures")
        legacy.initialize()
        self.assertEqual(store.create_memory(self.owner, canonical)[0], "existing")

    def test_unknown_schema_and_invalid_ownership_are_left_intact(self) -> None:
        for version in (0, 2, 4, 5, 6, 7, 8):
            legacy = Storage(self.directory / f"unknown-{version}.sqlite3")
            with closing(sqlite3.connect(legacy.path)) as db, db:
                db.executescript(f"CREATE TABLE unrelated (id INTEGER); PRAGMA user_version = {version};")
            before = legacy.path.read_bytes()
            with self.assertRaises(RuntimeError):
                legacy.initialize()
            self.assertTrue(before == legacy.path.read_bytes())

        broken = Storage(self.directory / "broken-owner.sqlite3")
        with closing(sqlite3.connect(broken.path)) as db, db:
            db.executescript(SP21_SCHEMA)
            db.execute("INSERT INTO owner VALUES (1, ?, NULL)", (self.owner,))
            db.execute("INSERT INTO deleted_captures VALUES ('foreign', 'unbound')")
        before = broken.path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "Invalid ownership"):
            broken.initialize()
        self.assertTrue(before == broken.path.read_bytes())

    def test_failed_memory_migration_rolls_back_ddl_and_version(self) -> None:
        legacy = Storage(self.directory / "rollback.sqlite3")
        with closing(sqlite3.connect(legacy.path)) as db, db:
            db.executescript(SP21_SCHEMA)
            db.execute("INSERT INTO owner VALUES (1, ?, NULL)", (self.owner,))
        before = legacy.path.read_bytes()

        def interrupted(db):
            db.execute("CREATE TABLE memories (id INTEGER)")
            raise RuntimeError("Synthetic migration interruption")

        with patch("backend.storage.create_memory_schema", side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, "migration interruption"):
                legacy.initialize()
        self.assertTrue(before == legacy.path.read_bytes())
        legacy.initialize()
        self.assertEqual(MemoryStore(legacy).list_day(self.owner, date(2024, 6, 1)).items, [])

    def test_metadata_backup_restore_preserves_ownership_pending_state_and_tombstones(self) -> None:
        item, removed = memory(assets=(asset(),)), memory()
        expected = self.create(item)
        self.create(removed)
        self.memories.delete_memory(self.owner, removed.id)
        destination = self.directory / "restore.sqlite3"
        source = self.storage.path.read_bytes()
        copy_database(self.storage.path, destination)
        restored = Storage(destination)
        restored.initialize()
        store = MemoryStore(restored)
        self.assertEqual(restored.owner_id(), self.owner)
        self.assertEqual(store.get_memory(self.owner, item.id, include_pending=True), expected)
        self.assertEqual(store.get_assets(self.owner, item.id), self.memories.get_assets(self.owner, item.id))
        self.assertEqual(store.create_memory(self.owner, removed), ("memory_deleted", None))
        self.assertTrue(source == self.storage.path.read_bytes())
        with self.assertRaises(FileExistsError):
            copy_database(self.storage.path, destination)

    def test_backup_refuses_broken_foreign_keys_and_removes_failed_copy(self) -> None:
        with closing(sqlite3.connect(self.storage.path)) as db, db:
            db.execute("PRAGMA foreign_keys = OFF")
            db.execute("INSERT INTO deleted_memories VALUES ('invalid owner', 'synthetic')")
        destination = self.directory / "invalid.sqlite3"
        with self.assertRaisesRegex(RuntimeError, "foreign key"):
            copy_database(self.storage.path, destination)
        self.assertFalse(destination.exists())
