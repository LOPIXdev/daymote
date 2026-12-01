import json
import os
import secrets
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.backup import (
    DATABASE, MEDIA, copy_database, create_snapshot, fingerprint, reconcile_store, restore_snapshot, verify_snapshot,
)
from backend.main import app
from backend.media_policy import default_media_root
from backend.media_storage import MediaError, MediaRoot, MediaStore
from backend.memory import MemoryCreate
from backend.memory_storage import MemoryStore
from backend.storage import Storage
from backend.tests.test_media_storage import Crash, MP3, PNG, chunked, crash_after, manifest

STAMP = "2026-11-29T09:10:01.123456Z"
ORIGIN = "http://127.0.0.1:18471"


class MediaBackupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.db = self.directory / "source.sqlite3"
        self.storage = Storage(self.db)
        self.storage.initialize()
        self.owner = self.storage.owner_id()
        self.root = default_media_root(self.db)
        self.media = MediaStore(self.storage, MediaRoot(self.root, self.owner))
        self.memories = MemoryStore(self.storage)
        self.backup = self.directory / "snapshot"
        self.restored = self.directory / "restored"
        self.secret = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.db), "DAYMOTE_MEDIA_ROOT": str(self.root),
            "DAYMOTE_OWNER_SECRET": self.secret, "DAYMOTE_SECURE_COOKIE": "false", "DAYMOTE_WEB_ORIGIN": ORIGIN,
        }))

    def declare(self, *assets):
        memory = MemoryCreate(id=uuid4(), captured_at=STAMP, capture_method="media_import", source="android", assets=assets)
        self.assertEqual(self.memories.create_memory(self.owner, memory)[0], "created")
        return memory

    def object(self, memory, asset):
        for row in self.memories.get_assets(self.owner, memory.id):
            if row["id"] == str(asset.id):
                return self.media.root.object_path(row["storage_key"])
        self.fail("Asset was not declared")

    def cli(self, *args, expected=0):
        completed = subprocess.run(
            [sys.executable, "-m", "backend.backup", *map(str, args)],
            capture_output=True, text=True, timeout=20,
        )
        self.assertEqual(completed.returncode, expected, completed.stderr)
        return completed.stdout + completed.stderr

    def test_cli_snapshot_restore_preserves_ready_pending_and_tombstone_without_touching_source(self):
        photo = manifest(PNG)
        audio = manifest(MP3, "audio", "audio/mpeg")
        pending = self.declare(photo, audio)
        self.media.store_original(self.owner, pending.id, photo.id, chunked(PNG))
        with self.assertRaises(Crash):
            self.media.store_original(self.owner, pending.id, audio.id, crash_after(MP3))
        complete_asset = manifest(PNG)
        ready = self.declare(complete_asset)
        self.media.store_original(self.owner, ready.id, complete_asset.id, chunked(PNG))
        deleted = self.declare(manifest(PNG))
        self.media.delete_memory(self.owner, deleted.id)
        text = MemoryCreate(id=uuid4(), captured_at=STAMP, capture_method="text", source="web", original_text="Fixture")
        self.assertEqual(self.memories.create_memory(self.owner, text)[0], "created")
        self.storage.activate_session_key(b"x" * 32)
        self.storage.put_session(b"x" * 32, 4_000_000_000, 1, None)
        orphan = self.media.root.object_path(uuid4().hex, create_parent=True)
        orphan.write_bytes(PNG)
        source_before = fingerprint(self.db)
        originals_before = {p.name: fingerprint(p) for p in (self.root / "objects").glob("*/*")}
        [partial] = (self.root / "staging").iterdir()
        unknown = self.root / "staging" / "unrecognized.txt"
        unknown.write_text("Synthetic unrelated fixture", encoding="utf-8")
        self.assertIn("2 files", self.cli("create", self.db, self.root, self.backup))
        self.assertIn("2 files", self.cli("verify", self.backup))
        self.assertIn("2 files", self.cli("restore", self.backup, self.restored))
        self.assertEqual(source_before, fingerprint(self.db))
        self.assertEqual(originals_before, {p.name: fingerprint(p) for p in (self.root / "objects").glob("*/*")})
        self.assertTrue(partial.is_file())
        self.assertTrue(unknown.is_file())
        self.assertEqual(self.media.status(self.owner, pending.id, audio.id)["state"], "staging")
        self.assertEqual(2, verify_snapshot(self.restored))

        db = Storage(self.restored / DATABASE)
        with db.connection() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM sessions").fetchone()[0], 0)
        self.assertEqual(db.owner_id(), self.owner)
        with patch.dict(os.environ, {"DAYMOTE_DB_PATH": str(db.path), "DAYMOTE_MEDIA_ROOT": str(self.restored / MEDIA)}):
            with TestClient(app) as client:
                login = client.post("/api/v1/auth/login", headers={"Origin": ORIGIN}, json={"credential": self.secret})
                self.assertEqual(login.status_code, 200)
                auth = {"Origin": ORIGIN, "X-CSRF-Token": login.json()["csrf_token"]}
                base = "/api/v1/memories"
                self.assertEqual(client.get(f"{base}/{ready.id}/assets/{complete_asset.id}/content", headers=auth).content, PNG)
                receipt = client.get(f"{base}/{pending.id}/status", headers=auth).json()
                self.assertEqual({row["id"]: row["state"] for row in receipt["assets"]},
                                 {str(photo.id): "ready", str(audio.id): "failed"})
                self.assertEqual(client.put(f"{base}/{pending.id}/assets/{audio.id}/content",
                                            headers={**auth, "Content-Type": "audio/mpeg"}, content=MP3).status_code, 201)
                self.assertEqual(client.post(f"{base}/{pending.id}/finalize", headers=auth).status_code, 200)
                self.assertEqual(client.get(f"{base}/{text.id}", headers=auth).json()["original_text"], "Fixture")
                self.assertEqual(client.get(f"{base}/{deleted.id}", headers=auth).status_code, 404)
                self.assertEqual(client.post(base, headers=auth, json=deleted.model_dump(mode="json")).status_code, 409)
        self.assertEqual(source_before, fingerprint(self.db))
        self.assertEqual(2, verify_snapshot(self.backup))

    def test_incomplete_promotion_requires_quiesced_recovery_before_snapshot(self):
        photo = manifest(PNG)
        memory = self.declare(photo)
        with patch("backend.media_storage.mark_ready", side_effect=Crash), self.assertRaises(Crash):
            self.media.store_original(self.owner, memory.id, photo.id, chunked(PNG))
        with self.assertRaisesRegex(RuntimeError, "uncommitted final"):
            create_snapshot(self.db, self.root, self.backup)
        self.assertFalse(self.backup.exists())
        self.assertEqual(reconcile_store(self.db, self.root).promoted, [str(photo.id)])
        self.assertEqual(reconcile_store(self.db, self.root).promoted, [])
        self.assertEqual(create_snapshot(self.db, self.root, self.backup), 1)

    def test_corruption_and_missing_originals_refuse_snapshot_without_mutating_source(self):
        photo = manifest(PNG)
        memory = self.declare(photo)
        self.media.store_original(self.owner, memory.id, photo.id, chunked(PNG))
        path = self.object(memory, photo)
        path.write_bytes(PNG[:-1] + bytes([PNG[-1] ^ 1]))
        before = fingerprint(self.db)
        self.assertEqual(reconcile_store(self.db, self.root).missing_ready, [str(photo.id)])
        for missing in (False, True):
            if missing:
                path.unlink()
            with self.assertRaises(MediaError):
                create_snapshot(self.db, self.root, self.backup)
            self.assertFalse(self.backup.exists())
            self.assertEqual(before, fingerprint(self.db))
        self.assertIn("unavailable ready originals 1", self.cli("reconcile", self.db, self.root, expected=1))

    def test_active_runtime_refuses_snapshot_and_reconcile_in_other_process(self):
        with TestClient(app):
            self.assertIn("storage is in use", self.cli("create", self.db, self.root, self.backup, expected=1))
            self.assertIn("storage is in use", self.cli("reconcile", self.db, self.root, expected=1))
            clone = self.directory / "cloned.sqlite3"
            copy_database(self.db, clone)
            self.assertIn("storage is in use", self.cli("reconcile", clone, self.root, expected=1))
        self.assertFalse(self.backup.exists())
        self.assertEqual(create_snapshot(self.db, self.root, self.backup), 0)

    def test_restore_refuses_existing_destination_and_tampered_bundle(self):
        photo = manifest(PNG)
        memory = self.declare(photo)
        self.media.store_original(self.owner, memory.id, photo.id, chunked(PNG))
        self.assertEqual(create_snapshot(self.db, self.root, self.backup), 1)
        self.restored.mkdir()
        sentinel = self.restored / "existing.txt"
        sentinel.write_text("Existing fixture", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            restore_snapshot(self.backup, self.restored)
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "Existing fixture")
        with self.assertRaises(RuntimeError):
            restore_snapshot(self.backup, self.backup / "nested")
        [copied] = (self.backup / MEDIA / "objects").glob("*/*")
        copied.write_bytes(PNG[:-1] + bytes([PNG[-1] ^ 1]))
        vacant = self.directory / "vacant"
        with self.assertRaisesRegex(MediaError, "original_unavailable"):
            verify_snapshot(self.backup)
        with self.assertRaises(MediaError):
            restore_snapshot(self.backup, vacant)
        self.assertFalse(vacant.exists())

        copied.unlink()
        with self.assertRaisesRegex(RuntimeError, "originals do not match the SQLite manifest"):
            verify_snapshot(self.backup)
        with self.assertRaisesRegex(RuntimeError, "originals do not match the SQLite manifest"):
            restore_snapshot(self.backup, vacant)
        self.assertFalse(vacant.exists())

        copied.write_bytes(PNG)
        extra = copied.with_name(copied.name[:2] + uuid4().hex[2:])
        extra.write_bytes(PNG)
        with self.assertRaisesRegex(RuntimeError, "originals do not match the SQLite manifest"):
            verify_snapshot(self.backup)
        extra.unlink()
        self.assertEqual(verify_snapshot(self.backup), 1)
        marker = self.backup / "snapshot.json"
        metadata = json.loads(marker.read_text(encoding="utf-8"))
        marker.write_text(json.dumps({**metadata, "database_sha256": "0" * 64}), encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "database digest"):
            verify_snapshot(self.backup)
