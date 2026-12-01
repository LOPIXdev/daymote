import errno
import json
import os
import secrets
import sqlite3
import stat
import unittest
from contextlib import closing
from dataclasses import replace
from types import SimpleNamespace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.auth import issue_device
from backend.main import app
from backend.media_policy import (
    MIB, REPOSITORY, MediaPolicy, check_media_root, default_media_root, media_root_from_environment, signature_matches,
)
from backend.media_storage import MARKER, MediaError, MediaRoot, MediaStore
from backend.memory import AssetManifest, MemoryCreate
from backend.memory_storage import MemoryStore
from backend.storage import Storage

# Synthetic container prefixes. They satisfy the signature check only; they are not playable media.
PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(56)) + b"synthetic png body"
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00" + bytes(80)
WEBP = b"RIFF\x40\x00\x00\x00WEBPVP8 " + bytes(60)
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + bytes(70)
AAC = b"\xff\xf1\x50\x80" + bytes(70)
OGG = b"OggS\x00\x02" + bytes(70)
WAV = b"RIFF\x24\x00\x00\x00WAVEfmt " + bytes(60)
MP4 = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + bytes(60)
M4A = b"\x00\x00\x00\x18ftypM4A \x00\x00\x02\x00M4A isom" + bytes(60)
WEBM = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04\x42\xf3\x81\x08\x42\x82\x84webm" + bytes(60)
POLICY = MediaPolicy(
    kind_limits={"image": 4096, "audio": 4096, "video": 8192}, max_bytes_per_memory=16384, quota_bytes=32768,
    staging_quota_bytes=8192, free_space_reserve_bytes=0, stale_staging_seconds=60, upload_deadline_seconds=30,
    chunk_bytes=16,
)


class Crash(BaseException):
    """Simulates the process stopping at an exact point. Ordinary exception handlers do not catch it."""


def chunked(data: bytes, size: int = 16):
    for index in range(0, len(data), size):
        yield data[index:index + size]


def crash_after(data: bytes, size: int = 16):
    yield data[:size]
    raise Crash


def manifest(data: bytes, kind="image", mime="image/png", **fields) -> AssetManifest:
    return AssetManifest(id=uuid4(), kind=kind, display_filename="Photo ü.png",
                         mime_type=mime, size_bytes=len(data), sha256=sha256(data).hexdigest(), **fields)


class MediaStorageTest(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.storage = Storage(self.directory / "media.sqlite3")
        self.storage.initialize()
        self.owner = self.storage.owner_id()
        self.memories = MemoryStore(self.storage)
        self.now = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
        self.root_path = default_media_root(self.storage.path)
        self.media = MediaStore(self.storage, MediaRoot(self.root_path, self.owner), POLICY, clock=lambda: self.now)

    def declare(self, *assets: AssetManifest, method="media_import"):
        item = MemoryCreate(id=uuid4(), capture_method=method, source="android", captured_at="2026-12-01T09:00:00Z",
                            assets=assets)
        self.assertEqual(self.memories.create_memory(self.owner, item)[0], "created")
        return item

    def files(self, area: str) -> list[Path]:
        return sorted(path for path in (self.root_path / area).rglob("*") if path.is_file())

    def upload_row(self, asset_id):
        with self.storage.connection() as db:
            return db.execute("SELECT * FROM asset_uploads WHERE owner_id = ? AND asset_id = ?",
                              (self.owner, str(asset_id))).fetchone()

    def read(self, memory_id, asset_id) -> bytes:
        with self.media.open_original(self.owner, memory_id, asset_id) as original:
            return b"".join(original.chunks())

    def test_root_configuration_refuses_unsafe_locations_and_binds_one_installation(self) -> None:
        database = self.storage.path
        self.assertEqual(default_media_root(Path("data/daymote.sqlite3")), Path("data/daymote-media"))
        for unsafe in (
            Path(self.directory.anchor), REPOSITORY / "web" / "dist", REPOSITORY / "web" / "public" / "media",
            REPOSITORY / "backend" / "media", REPOSITORY, self.directory / "dropI" / "media",
            self.directory / "DropI-data", self.directory,
        ):
            with self.subTest(root=str(unsafe)), self.assertRaises(RuntimeError):
                check_media_root(unsafe, database)
        target = self.directory / "real"
        target.mkdir()
        link = self.directory / "linked"
        try:
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(target), str(link))
            else:
                link.symlink_to(target, target_is_directory=True)
        except OSError:
            self.skipTest("Cannot create a directory link on this host.")
        for unsafe in (link, link / "media"):
            with self.assertRaisesRegex(RuntimeError, "symbolic link or junction"):
                check_media_root(unsafe, database)
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_ROOT": " "}), self.assertRaises(RuntimeError):
            media_root_from_environment(database)
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(media_root_from_environment(database), self.root_path.resolve())

        marker = json.loads((self.root_path / MARKER).read_text(encoding="utf-8"))
        self.assertEqual(marker, {"format": 1, "owner_id": self.owner})
        MediaRoot(self.root_path, self.owner)
        with self.assertRaisesRegex(RuntimeError, "another Daymote installation"):
            MediaRoot(self.root_path, uuid4().hex)
        occupied = self.directory / "occupied"
        occupied.mkdir()
        (occupied / "personal.txt").write_bytes(b"not Daymote")
        with self.assertRaisesRegex(RuntimeError, "empty"):
            MediaRoot(occupied, self.owner)
        self.assertEqual(sorted(os.listdir(occupied)), ["personal.txt"])
        (self.root_path / "unexpected").mkdir()
        with self.assertRaisesRegex(RuntimeError, "unexpected"):
            MediaRoot(self.root_path, self.owner)

    def test_policy_defaults_environment_and_manifest_limits(self) -> None:
        defaults = MediaPolicy()
        self.assertEqual(defaults.kind_limits, {"image": 15 * MIB, "audio": 25 * MIB, "video": 80 * MIB})
        self.assertEqual((defaults.max_assets_per_memory, defaults.max_bytes_per_memory), (8, 160 * MIB))
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_QUOTA_BYTES": str(4 * 1024 * MIB)}):
            self.assertEqual(MediaPolicy.from_environment().quota_bytes, 4 * 1024 * MIB)
        for name, value in (("DAYMOTE_MEDIA_QUOTA_BYTES", "-1"), ("DAYMOTE_MEDIA_QUOTA_BYTES", "1e9"),
                            ("DAYMOTE_MEDIA_STAGING_QUOTA_BYTES", str(10 * MIB)), ("DAYMOTE_MEDIA_QUOTA_BYTES", str(100 * MIB))):
            with self.subTest(name=name, value=value), patch.dict(os.environ, {name: value}), self.assertRaises(RuntimeError):
                MediaPolicy.from_environment()
        big = manifest(PNG).model_copy(update={"size_bytes": 4097})
        for assets in ([big], [manifest(PNG)] * 9, [manifest(MP4, "video", "video/mp4").model_copy(update={"size_bytes": 8192})] * 3):
            with self.assertRaises(ValueError):
                POLICY.check_manifest(assets)
        POLICY.check_manifest([manifest(PNG), manifest(MP4, "video", "video/mp4")])
        for mime in ("image/heic", "image/svg+xml", "text/html", "video/quicktime", "application/octet-stream"):
            with self.assertRaises(ValidationError):
                manifest(PNG, mime=mime)

    def test_signature_allowlist_accepts_declared_containers_and_rejects_dangerous_types(self) -> None:
        accepted = {
            "image/png": PNG, "image/jpeg": JPEG, "image/webp": WEBP, "audio/mpeg": MP3, "audio/aac": AAC,
            "audio/ogg": OGG, "audio/wav": WAV, "audio/mp4": M4A, "audio/webm": WEBM, "video/mp4": MP4, "video/webm": WEBM,
        }
        for mime, data in accepted.items():
            self.assertTrue(signature_matches(mime, data), mime)
        rejected = [
            ("image/png", b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>" + bytes(20)),
            ("image/jpeg", b"<!DOCTYPE html><html><script>x</script></html>" + bytes(20)),
            ("video/mp4", b"MZ\x90\x00" + bytes(80)), ("audio/mpeg", b"\x7fELF" + bytes(80)),
            ("image/webp", b"%PDF-1.7" + bytes(80)), ("video/webm", b"PK\x03\x04" + bytes(80)),
            ("video/webm", WEBM.replace(b"webm", b"matr")), ("video/mp4", MP4.replace(b"isom", b"heic")),
            ("video/mp4", MP4.replace(b"isom", b"qt  ")), ("image/png", PNG[:11]), ("audio/wav", WEBP),
            ("image/webp", WAV), ("audio/aac", MP3[3:]), ("image/png", JPEG),
        ]
        for mime, data in rejected:
            self.assertFalse(signature_matches(mime, data), (mime, data[:12]))

    def test_store_preserves_exact_bytes_and_exposes_only_a_completely_ready_memory(self) -> None:
        photo, audio = manifest(PNG), manifest(MP3, "audio", "audio/mpeg")
        item = self.declare(photo, audio)
        self.assertEqual(self.media.status(self.owner, item.id, photo.id), {"state": "pending", "failure": None})
        first = self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
        self.assertEqual((first.status, first.memory_state), ("stored", "pending"))
        self.assertEqual(self.media.status(self.owner, item.id, photo.id), {"state": "ready", "failure": None})
        with self.assertRaises(MediaError) as hidden:
            self.media.open_original(self.owner, item.id, photo.id)
        self.assertEqual(hidden.exception.code, "asset_not_found")
        self.assertIsNone(self.memories.get_memory(self.owner, item.id))
        self.assertEqual(self.media.store_original(self.owner, item.id, audio.id, chunked(MP3)).memory_state, "ready")
        self.assertTrue(self.read(item.id, photo.id) == PNG and self.read(item.id, audio.id) == MP3)
        self.assertEqual([asset["state"] for asset in self.memories.get_memory(self.owner, item.id)["assets"]], ["ready", "ready"])
        keys = {asset["storage_key"] for asset in self.memories.get_assets(self.owner, item.id)}
        stored = self.files("objects")
        self.assertEqual({path.name for path in stored}, keys)
        for path in stored:
            self.assertEqual(path.parent.name, path.name[:2])
            self.assertNotIn("Photo", str(path))
        self.assertEqual(self.files("staging"), [])
        self.assertIsNone(self.upload_row(photo.id))
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(stored[0].stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(self.root_path.stat().st_mode), 0o700)

    def test_owner_and_parent_scope_every_operation(self) -> None:
        photo = manifest(PNG)
        item, other = self.declare(photo), self.declare(manifest(JPEG, mime="image/jpeg"))
        for owner, memory_id in ((uuid4().hex, item.id), (self.owner, other.id), (self.owner, uuid4())):
            with self.assertRaises(MediaError) as denied:
                self.media.store_original(owner, memory_id, photo.id, chunked(PNG))
            self.assertEqual(denied.exception.code, "asset_not_found")
            self.assertIsNone(self.media.status(owner, memory_id, photo.id))
        self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
        for owner, memory_id in ((uuid4().hex, item.id), (self.owner, other.id)):
            with self.assertRaises(MediaError):
                self.media.open_original(owner, memory_id, photo.id)
        self.assertEqual(self.read(item.id, photo.id), PNG)

    def test_rejected_uploads_are_bounded_leave_no_files_and_can_be_retried(self) -> None:
        photo = manifest(PNG)
        item = self.declare(photo)
        consumed = []

        def counting(data):
            for chunk in chunked(data):
                consumed.append(chunk)
                yield chunk

        cases = [
            (PNG[:-1], "size_mismatch"),
            (PNG + b"x" * 4000, "size_mismatch"),
            (PNG[:-1] + b"!", "digest_mismatch"),
            ((b"<svg xmlns='http://www.w3.org/2000/svg'>" + bytes(len(PNG)))[:len(PNG)], "type_mismatch"),
            ((b"<!DOCTYPE html><script>" + bytes(len(PNG)))[:len(PNG)], "type_mismatch"),
        ]
        for data, code in cases:
            consumed.clear()
            with self.subTest(code=code), self.assertRaises(MediaError) as rejected:
                self.media.store_original(self.owner, item.id, photo.id, counting(data))
            self.assertEqual(rejected.exception.code, code)
            self.assertEqual(self.media.status(self.owner, item.id, photo.id), {"state": "failed", "failure": code})
            self.assertLessEqual(sum(map(len, consumed)), len(PNG) + POLICY.chunk_bytes)
            self.assertEqual((self.files("staging"), self.files("objects")), ([], []))
            self.assertIsNone(self.memories.get_memory(self.owner, item.id))
        self.assertEqual(self.media.store_original(self.owner, item.id, photo.id, chunked(PNG)).memory_state, "ready")
        self.assertEqual(self.read(item.id, photo.id), PNG)

    def test_identical_replay_is_idempotent_and_different_content_conflicts(self) -> None:
        clip = manifest(MP4, "video", "video/mp4")
        item = self.declare(clip)
        self.media.store_original(self.owner, item.id, clip.id, chunked(MP4))
        [path] = self.files("objects")
        before = path.stat().st_mtime_ns
        self.assertEqual(self.media.store_original(self.owner, item.id, clip.id, chunked(MP4)).status, "existing")
        for different in (MP4[:-1] + b"!", MP4 + b"!" * 100, MP4[:-1]):
            with self.assertRaises(MediaError) as conflict:
                self.media.store_original(self.owner, item.id, clip.id, chunked(different))
            self.assertEqual(conflict.exception.code, "asset_conflict")
        self.assertEqual((path.stat().st_mtime_ns, self.read(item.id, clip.id)), (before, MP4))
        self.assertEqual(self.files("staging"), [])

    def test_concurrent_attempt_is_refused_and_a_stale_attempt_is_taken_over(self) -> None:
        photo, audio = manifest(PNG), manifest(OGG, "audio", "audio/ogg")
        item = self.declare(photo, audio)
        nested = []

        def interleaved():
            yield PNG[:16]
            with self.assertRaises(MediaError) as busy:
                self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
            nested.append(busy.exception.code)
            yield PNG[16:]

        self.assertEqual(self.media.store_original(self.owner, item.id, photo.id, interleaved()).status, "stored")
        self.assertEqual(nested, ["upload_in_progress"])

        def crashing():
            yield OGG[:16]
            raise Crash

        with self.assertRaises(Crash):
            self.media.store_original(self.owner, item.id, audio.id, crashing())
        [abandoned] = self.files("staging")
        with self.assertRaises(MediaError) as busy:
            self.media.store_original(self.owner, item.id, audio.id, chunked(OGG))
        self.assertEqual(busy.exception.code, "upload_in_progress")
        self.now += timedelta(seconds=POLICY.stale_staging_seconds + 1)
        self.assertEqual(self.media.store_original(self.owner, item.id, audio.id, chunked(OGG)).memory_state, "ready")
        self.assertFalse(abandoned.exists())
        self.assertEqual(self.read(item.id, audio.id), OGG)

    def test_an_older_attempt_resuming_after_takeover_can_never_claim_the_asset(self) -> None:
        photo, audio = manifest(PNG), manifest(MP3, "audio", "audio/mpeg")
        item = self.declare(photo, audio)
        outcome = []

        def resumes_after_takeover():
            yield PNG[:16]
            self.now += timedelta(seconds=POLICY.stale_staging_seconds + 1)
            outcome.append(self.media.store_original(self.owner, item.id, photo.id, chunked(PNG)).status)
            yield PNG[16:]

        with self.assertRaises(MediaError) as superseded:
            self.media.store_original(self.owner, item.id, photo.id, resumes_after_takeover())
        self.assertEqual((superseded.exception.code, outcome), ("upload_superseded", ["stored"]))
        self.assertEqual(self.media.status(self.owner, item.id, photo.id), {"state": "ready", "failure": None})
        self.assertEqual(self.files("staging"), [])

        # The rename and ready transition now share the same database write lock.
        def assert_reserved(_path):
            with closing(sqlite3.connect(self.storage.path, timeout=0)) as competing:
                with self.assertRaisesRegex(sqlite3.OperationalError, "locked"):
                    competing.execute("BEGIN IMMEDIATE")
            raise Crash

        with patch("backend.media_storage.sync_object_directory", side_effect=assert_reserved), self.assertRaises(Crash):
            self.media.store_original(self.owner, item.id, audio.id, chunked(MP3))
        self.assertEqual(self.media.status(self.owner, item.id, audio.id)["state"], "staging")
        self.assertIsNone(self.memories.get_memory(self.owner, item.id))
        # The renamed file holds verified manifest bytes, so recovery completes the asset without new input.
        self.assertEqual(self.media.reconcile().promoted, [str(audio.id)])
        self.assertTrue(self.read(item.id, photo.id) == PNG and self.read(item.id, audio.id) == MP3)

    def test_upload_deadline_is_shorter_than_the_takeover_threshold(self) -> None:
        for deadline, stale in ((900, 900), (901, 900), (0, 900)):
            with self.assertRaises(RuntimeError):
                MediaPolicy(upload_deadline_seconds=deadline, stale_staging_seconds=stale)
        self.assertLess(MediaPolicy().upload_deadline_seconds, MediaPolicy().stale_staging_seconds)

    def test_reconcile_recovers_each_crash_window(self) -> None:
        interrupted, promoted, corrupt, active = (manifest(data) for data in (PNG, PNG[:-1] + b"a", PNG[:-1] + b"b", PNG[:-1] + b"c"))
        payloads = {interrupted.id: PNG, promoted.id: PNG[:-1] + b"a", corrupt.id: PNG[:-1] + b"b", active.id: PNG[:-1] + b"c"}
        memories = {asset.id: self.declare(asset) for asset in (interrupted, promoted, corrupt, active)}

        def crash_midway(data):
            yield data[:16]
            raise Crash

        # Window 1: the process stops while staging. Metadata says staging; a partial file exists.
        with self.assertRaises(Crash):
            self.media.store_original(self.owner, memories[interrupted.id].id, interrupted.id, crash_midway(PNG))
        # Window 2: the verified file was renamed into place, then the metadata commit never happened.
        with patch("backend.media_storage.mark_ready", side_effect=Crash), self.assertRaises(Crash):
            self.media.store_original(self.owner, memories[promoted.id].id, promoted.id, chunked(payloads[promoted.id]))
        self.assertEqual(self.media.status(self.owner, memories[promoted.id].id, promoted.id)["state"], "staging")
        # Window 2 with a damaged final file: it must never become ready.
        with patch("backend.media_storage.mark_ready", side_effect=Crash), self.assertRaises(Crash):
            self.media.store_original(self.owner, memories[corrupt.id].id, corrupt.id, chunked(payloads[corrupt.id]))
        corrupt_key = self.memories.get_assets(self.owner, memories[corrupt.id].id)[0]["storage_key"]
        (self.root_path / "objects" / corrupt_key[:2] / corrupt_key).write_bytes(b"\x89PNG damaged")
        # An attempt still in progress, plus leftovers and an unrelated file in the private tree.
        self.now += timedelta(minutes=5)
        with self.assertRaises(Crash):
            self.media.store_original(self.owner, memories[active.id].id, active.id, crash_midway(payloads[active.id]))
        orphan = self.root_path / "objects" / "ab" / ("ab" + "0" * 30)
        orphan.parent.mkdir()
        orphan.write_bytes(PNG)
        stray = self.root_path / "staging" / (uuid4().hex + ".part")
        stray.write_bytes(b"partial")
        unknown = self.root_path / "staging" / "operator-notes.txt"
        unknown.write_bytes(b"left alone")

        report = self.media.reconcile(active_after=self.now - timedelta(seconds=1))
        self.assertEqual(report.promoted, [str(promoted.id)])
        self.assertCountEqual(report.interrupted, [str(interrupted.id), str(corrupt.id)])
        self.assertEqual(report.discarded_objects, [str(corrupt.id)])
        self.assertEqual((report.removed_orphans, report.ignored_entries, report.missing_ready), (1, 1, []))
        self.assertEqual(report.removed_staging, 2)
        self.assertEqual(self.read(memories[promoted.id].id, promoted.id), payloads[promoted.id])
        for asset in (interrupted, corrupt):
            self.assertEqual(self.media.status(self.owner, memories[asset.id].id, asset.id), {"state": "failed", "failure": "interrupted"})
        self.assertEqual(self.media.status(self.owner, memories[active.id].id, active.id)["state"], "staging")
        self.assertFalse(orphan.exists() or stray.exists())
        self.assertTrue(unknown.exists())
        self.assertEqual(len(self.files("staging")), 2)  # the active attempt's partial file and the unknown file

        # Startup treats every remaining attempt as interrupted. Clients retry with the same IDs.
        startup = self.media.reconcile()
        self.assertEqual(startup.interrupted, [str(active.id)])
        for asset in (interrupted, corrupt, active):
            self.media.store_original(self.owner, memories[asset.id].id, asset.id, chunked(payloads[asset.id]))
            self.assertEqual(self.read(memories[asset.id].id, asset.id), payloads[asset.id])
        repeated = self.media.reconcile()
        self.assertEqual((repeated.promoted, repeated.interrupted, repeated.discarded_objects), ([], [], []))
        self.assertEqual((repeated.removed_staging, repeated.removed_orphans), (0, 0))
        self.assertTrue(unknown.exists())

        ready_key = self.memories.get_assets(self.owner, memories[active.id].id)[0]["storage_key"]
        (self.root_path / "objects" / ready_key[:2] / ready_key).unlink()
        missing = self.media.reconcile()
        self.assertEqual(missing.missing_ready, [str(active.id)])
        self.assertEqual(self.media.status(self.owner, memories[active.id].id, active.id)["state"], "ready")
        with self.assertRaises(MediaError) as unavailable:
            self.media.open_original(self.owner, memories[active.id].id, active.id)
        self.assertEqual(unavailable.exception.code, "original_unavailable")

    def test_deletion_tombstones_removes_files_and_blocks_stale_uploads(self) -> None:
        photo, audio = manifest(PNG), manifest(WAV, "audio", "audio/wav")
        item = self.declare(photo, audio)
        self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
        with self.assertRaises(Crash):
            self.media.store_original(self.owner, item.id, audio.id, crash_after(WAV))
        self.assertEqual((len(self.files("objects")), len(self.files("staging"))), (1, 1))
        self.media.delete_memory(self.owner, item.id)
        self.assertEqual((self.files("objects"), self.files("staging")), ([], []))
        with self.assertRaises(MediaError) as stale:
            self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
        self.assertEqual(stale.exception.code, "asset_not_found")
        self.assertEqual(self.memories.create_memory(self.owner, item), ("memory_deleted", None))

        # Deleted while an upload is streaming: the upload finishes writing but must not resurrect anything.
        clip = manifest(WEBM, "video", "video/webm")
        during = self.declare(clip)

        def delete_midway():
            yield WEBM[:16]
            self.media.delete_memory(self.owner, during.id)
            yield WEBM[16:]

        with self.assertRaises(MediaError) as gone:
            self.media.store_original(self.owner, during.id, clip.id, delete_midway())
        self.assertEqual(gone.exception.code, "asset_not_found")
        self.assertEqual((self.files("objects"), self.files("staging")), ([], []))
        self.assertIsNone(self.memories.get_memory(self.owner, during.id, include_pending=True))

        # A file that cannot be removed after the metadata commit is cleaned by the next reconciliation.
        kept = manifest(JPEG, mime="image/jpeg")
        later = self.declare(kept)
        self.media.store_original(self.owner, later.id, kept.id, chunked(JPEG))
        with patch("backend.media_storage.os.unlink", side_effect=PermissionError):
            self.media.delete_memory(self.owner, later.id)
        self.assertEqual(len(self.files("objects")), 1)
        self.assertEqual(self.media.reconcile().removed_orphans, 1)
        self.assertEqual(self.files("objects"), [])

    def test_reconcile_preserves_an_unreadable_pending_final_until_verification_can_run(self) -> None:
        photo = manifest(PNG)
        memory = self.declare(photo)
        with patch("backend.media_storage.mark_ready", side_effect=Crash), self.assertRaises(Crash):
            self.media.store_original(self.owner, memory.id, photo.id, chunked(PNG))
        [original] = self.files("objects")
        with patch("backend.media_storage.open_verified", side_effect=PermissionError):
            report = self.media.reconcile()
        self.assertEqual((report.unreadable_pending, report.promoted, report.discarded_objects), (1, [], []))
        self.assertEqual(original.read_bytes(), PNG)
        self.assertEqual(self.media.reconcile().promoted, [str(photo.id)])
        self.assertEqual(self.read(memory.id, photo.id), PNG)

    def test_quota_disk_and_write_failures_never_produce_ready_state(self) -> None:
        video = MP4 + bytes(8192 - len(MP4))
        media = MediaStore(self.storage, self.media.root, replace(POLICY, quota_bytes=24576), clock=lambda: self.now)
        items = [manifest(video, "video", "video/mp4") for _ in range(5)]
        memory_items = [self.declare(asset) for asset in items]
        with self.assertRaises(Crash):
            media.store_original(self.owner, memory_items[0].id, items[0].id, crash_after(video))
        with self.assertRaises(MediaError) as staging_full:
            media.store_original(self.owner, memory_items[1].id, items[1].id, chunked(video))
        self.assertEqual(staging_full.exception.code, "quota_exceeded")
        self.assertIsNone(self.upload_row(items[1].id))
        self.assertEqual(media.reconcile().interrupted, [str(items[0].id)])
        for item, asset in zip(memory_items[:3], items[:3]):
            media.store_original(self.owner, item.id, asset.id, chunked(video, 4096))
        with self.assertRaises(MediaError) as full:
            media.store_original(self.owner, memory_items[3].id, items[3].id, chunked(video))
        self.assertEqual(full.exception.code, "quota_exceeded")
        self.assertIsNone(self.upload_row(items[3].id))
        self.assertEqual(self.files("staging"), [])
        self.media.delete_memory(self.owner, memory_items[0].id)

        big = manifest(PNG + bytes(4096 - len(PNG)))
        photo = self.declare(big)
        with patch("backend.media_storage.shutil.disk_usage", return_value=SimpleNamespace(free=10)):
            with self.assertRaises(MediaError) as disk:
                self.media.store_original(self.owner, photo.id, big.id, chunked(PNG))
        self.assertEqual(disk.exception.code, "insufficient_storage")
        data = PNG + bytes(4096 - len(PNG))
        for target, error in (("backend.media_storage.os.fsync", OSError(errno.ENOSPC, "No space left")),
                              ("backend.media_storage.os.replace", OSError(errno.EIO, "I/O error"))):
            with self.subTest(target=target), patch(target, side_effect=error), self.assertRaises(MediaError) as failed:
                self.media.store_original(self.owner, photo.id, big.id, chunked(data, 512))
            self.assertEqual(failed.exception.code, "write_failed")
            self.assertEqual(self.media.status(self.owner, photo.id, big.id), {"state": "failed", "failure": "write_failed"})
            self.assertEqual(self.files("staging"), [])
        self.assertEqual(len(self.files("objects")), 2)

        def broken_source():
            yield data[:64]
            raise OSError(errno.ECONNRESET, "client went away")

        with self.assertRaises(MediaError) as source:
            self.media.store_original(self.owner, photo.id, big.id, broken_source())
        self.assertEqual(source.exception.code, "write_failed")
        self.assertEqual(self.media.store_original(self.owner, photo.id, big.id, chunked(data, 512)).memory_state, "ready")

        oversized = AssetManifest(id=uuid4(), kind="image", display_filename="large.png", mime_type="image/png",
                                  size_bytes=5000, sha256="0" * 64)
        too_large = self.declare(oversized)
        with self.assertRaises(MediaError) as limit:
            self.media.store_original(self.owner, too_large.id, oversized.id, chunked(PNG))
        self.assertEqual(limit.exception.code, "too_large")

    def test_schema_guards_upload_rows(self) -> None:
        photo = manifest(PNG)
        item = self.declare(photo)
        self.media.store_original(self.owner, item.id, photo.id, chunked(PNG))
        statements = (
            ("INSERT INTO asset_uploads VALUES (?, ?, ?, 'staging', '2026-12-01T09:00:00.000000Z', NULL)", (self.owner, str(photo.id), uuid4().hex)),
            ("INSERT INTO asset_uploads VALUES (?, ?, ?, 'staging', '2026-12-01T09:00:00.000000Z', NULL)", (self.owner, str(uuid4()), uuid4().hex)),
        )
        for statement, values in statements:
            with self.assertRaises(sqlite3.IntegrityError), self.storage.connection(write=True) as db:
                db.execute(statement, values)
        pending = manifest(JPEG, mime="image/jpeg")
        other = self.declare(pending)
        for row in ((self.owner, str(pending.id), uuid4().hex, "failed", "2026-12-01T09:00:00.000000Z", None),
                    (self.owner, str(pending.id), uuid4().hex, "failed", "2026-12-01T09:00:00.000000Z", "unknown"),
                    (self.owner, str(pending.id), "../escape", "staging", "2026-12-01T09:00:00.000000Z", None)):
            with self.assertRaises(sqlite3.IntegrityError), self.storage.connection(write=True) as db:
                db.execute("INSERT INTO asset_uploads VALUES (?, ?, ?, ?, ?, ?)", row)
        with self.assertRaises(ValueError):
            self.media.root.staging_path("../" + "a" * 29)
        with self.assertRaises(ValueError):
            self.media.root.object_path("A" * 32)
        self.assertIsNone(self.memories.get_memory(self.owner, other.id))


class MediaStartupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.db_path = self.directory / "api.sqlite3"
        self.owner_secret = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.db_path), "DAYMOTE_OWNER_SECRET": self.owner_secret,
            "DAYMOTE_WEB_ORIGIN": "http://127.0.0.1:18471", "DAYMOTE_SECURE_COOKIE": "false",
        }))

    def test_startup_binds_the_root_reconciles_and_owner_delete_removes_files(self) -> None:
        with TestClient(app) as client:
            media = app.state.media
            root = default_media_root(self.db_path)
            self.assertEqual(media.root.path, root.resolve())
            self.assertEqual(sorted(os.listdir(root)), [MARKER, "objects", "staging"])
            storage = app.state.storage
            owner = storage.owner_id()
            photo = manifest(PNG)
            item = MemoryCreate(id=uuid4(), capture_method="media_import", source="web",
                                captured_at="2026-12-01T09:00:00Z", assets=(photo,))
            app.state.memories.create_memory(owner, item)
            with self.assertRaises(Crash):
                media.store_original(owner, item.id, photo.id, crash_after(PNG))
        with TestClient(app) as client:
            media = app.state.media
            self.assertEqual(media.status(owner, item.id, photo.id), {"state": "failed", "failure": "interrupted"})
            self.assertEqual(os.listdir(root / "staging"), [])
            media.store_original(owner, item.id, photo.id, chunked(PNG))
            _, token = issue_device(storage, "phone", 4_000_000_000)
            path = f"/api/v1/memories/{item.id}"
            self.assertEqual(client.get(path, headers={"Authorization": f"Bearer {token}"}).json()["assets"][0]["state"], "ready")
            for probe in (f"{path}/assets/{photo.id}", f"/media/{photo.id}", f"/api/v1/media/{photo.id}"):
                self.assertEqual(client.get(probe, headers={"Authorization": f"Bearer {token}"}).status_code, 404)
            login = client.post("/api/v1/auth/login", headers={"Origin": "http://127.0.0.1:18471"}, json={"credential": self.owner_secret})
            owner_headers = {"Origin": "http://127.0.0.1:18471", "X-CSRF-Token": login.json()["csrf_token"]}
            self.assertEqual(client.delete(path, headers=owner_headers).status_code, 204)
            self.assertEqual([p for p in (root / "objects").rglob("*") if p.is_file()], [])

    def test_startup_refuses_unsafe_or_foreign_media_roots(self) -> None:
        for root in (REPOSITORY / "web" / "dist", self.directory, self.directory / "dropi-media"):
            with self.subTest(root=str(root)), patch.dict(os.environ, {"DAYMOTE_MEDIA_ROOT": str(root)}):
                with self.assertRaisesRegex(RuntimeError, "DAYMOTE_MEDIA_ROOT"), TestClient(app):
                    self.fail("Startup should refuse the media root")
        foreign = self.directory / "foreign-media"
        foreign.mkdir()
        (foreign / MARKER).write_text(json.dumps({"format": 1, "owner_id": "f" * 32}), encoding="utf-8")
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_ROOT": str(foreign)}):
            with self.assertRaisesRegex(RuntimeError, "another Daymote installation"), TestClient(app):
                self.fail("Startup should refuse another installation's media root")
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_QUOTA_BYTES": "nope"}):
            with self.assertRaisesRegex(RuntimeError, "DAYMOTE_MEDIA_QUOTA_BYTES"), TestClient(app):
                self.fail("Startup should refuse an invalid quota")
