"""SP7.2 reliability and security baseline: cross-cutting authorization, failure and recovery checks.

Everything here runs against disposable temporary databases and media roots with synthetic credentials.
Focused contracts (media lifecycle, AI adapter, backup refusals) keep their own suites; this file covers the
route matrix as a whole, fail-closed startup, a full snapshot round trip, a dense day and log redaction.
"""

import errno
import io
import logging
import os
import re
import secrets
import sqlite3
import stat
import sys
import time
import unittest
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.auth import issue_device
from backend.backup import DATABASE, MEDIA, create_snapshot, fingerprint, restore_snapshot
from backend.main import app
from backend.media_policy import default_media_root
from backend.memory import MAX_DAY_PAGE, MemoryCreate
from backend.memory_storage import MemoryStore
from backend.storage import Storage
from backend.tests.test_media_storage import MP3, PNG, manifest
from backend.tests.test_refinement import FakeRefiner

ORIGIN = "http://127.0.0.1:18471"
API = "/api/v1"
MEMORIES = API + "/memories"
DAY = "2026-11-28"
STAMP = "2026-11-28T09:00:00.000000Z"
CODE = re.compile(r"[a-z_]{3,40}")

# Every registered route except /health and /auth/login, which are public by design.
# Placeholders: {m} memory, {r} revision, {a} asset, {q} refinement request.
MATRIX = [
    ("POST", API + "/auth/logout"),
    ("GET", API + "/auth/device"),
    ("POST", MEMORIES),
    ("GET", MEMORIES),
    ("GET", MEMORIES + "/{m}"),
    ("GET", MEMORIES + "/{m}/revisions/{r}"),
    ("POST", MEMORIES + "/{m}/revisions"),
    ("DELETE", MEMORIES + "/{m}"),
    ("PUT", MEMORIES + "/{m}/assets/{a}/content"),
    ("GET", MEMORIES + "/{m}/status"),
    ("POST", MEMORIES + "/{m}/finalize"),
    ("GET", MEMORIES + "/{m}/assets/{a}/content"),
    ("HEAD", MEMORIES + "/{m}/assets/{a}/content"),
    ("GET", API + "/ai/status"),
    ("POST", MEMORIES + "/{m}/refinements"),
    ("GET", MEMORIES + "/{m}/refinements/{q}"),
    ("POST", MEMORIES + "/{m}/refinements/{q}/accept"),
    ("POST", MEMORIES + "/{m}/refinements/{q}/reject"),
]
PUBLIC = {("GET", "/health"), ("POST", API + "/auth/login")}
# Capture-only devices may declare, upload, check and finalize their own records and verify enrollment.
# Another principal's pending or ready memory is hidden from them (404) rather than disclosed.
CAPTURE = {
    ("POST", MEMORIES): 201,
    ("GET", API + "/auth/device"): 200,
    ("PUT", MEMORIES + "/{m}/assets/{a}/content"): 404,
    ("GET", MEMORIES + "/{m}/status"): 404,
    ("POST", MEMORIES + "/{m}/finalize"): 404,
    ("POST", API + "/auth/logout"): 401,
}


PLACEHOLDERS = {"memory_id": "m", "revision_id": "r", "asset_id": "a", "request_id": "q"}


def registered_routes() -> set[tuple[str, str]]:
    found = set()

    def walk(routes, prefix="") -> None:
        for route in routes:
            if hasattr(route, "path"):
                path = prefix + route.path
                for name, short in PLACEHOLDERS.items():
                    path = path.replace("{" + name + "}", "{" + short + "}")
                found.update((method, path) for method in getattr(route, "methods", None) or ())
            else:
                walk(route.original_router.routes, prefix + (getattr(route.include_context, "prefix", "") or ""))

    walk(app.routes)
    return found


def text_memory(memory_id=None, text="  Private security fixture text\n", captured_at=STAMP):
    return {"id": str(memory_id or uuid4()), "capture_method": "text", "source": "web",
            "captured_at": captured_at, "original_text": text}


class SecurityBase(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.db = self.directory / "private" / "daymote.sqlite3"
        self.secret = secrets.token_urlsafe(32)
        self.env = {
            "DAYMOTE_DB_PATH": str(self.db), "DAYMOTE_OWNER_SECRET": self.secret,
            "DAYMOTE_WEB_ORIGIN": ORIGIN, "DAYMOTE_SECURE_COOKIE": "false",
        }
        # patch.dict restores the whole environment afterwards, including the inherited names removed here.
        self.enterContext(patch.dict(os.environ, self.env))
        for name in [name for name in os.environ if name.startswith("DAYMOTE_") and name not in self.env]:
            del os.environ[name]

    def login(self, client: TestClient) -> dict[str, str]:
        response = client.post(API + "/auth/login", headers={"Origin": ORIGIN}, json={"credential": self.secret})
        self.assertEqual(response.status_code, 200)
        return {"Origin": ORIGIN, "X-CSRF-Token": response.json()["csrf_token"]}


class RouteMatrixTest(SecurityBase):
    def fixture(self, client: TestClient, session: dict[str, str]) -> dict[str, str]:
        """One ready memory with a stored photo and a manual revision, owned through the web session."""
        photo = manifest(PNG)
        memory_id = uuid4()
        body = {"id": str(memory_id), "capture_method": "media_import", "source": "web", "captured_at": STAMP,
                "original_note": "Matrix fixture note", "assets": [photo.model_dump(mode="json")]}
        self.assertEqual(client.post(MEMORIES, headers=session, json=body).status_code, 201)
        url = f"{MEMORIES}/{memory_id}/assets/{photo.id}/content"
        self.assertEqual(client.put(url, headers={**session, "Content-Type": "image/png"}, content=PNG).status_code, 201)
        self.assertEqual(client.post(f"{MEMORIES}/{memory_id}/finalize", headers=session).status_code, 200)
        revision = client.post(f"{MEMORIES}/{memory_id}/revisions", headers=session,
                               json={"id": str(uuid4()), "expected_version": 0, "note": "Matrix revision"})
        self.assertEqual(revision.status_code, 201)
        return {"m": str(memory_id), "a": str(photo.id), "r": revision.json()["id"], "q": str(uuid4())}

    def call(self, client: TestClient, method: str, template: str, ids: dict[str, str], headers: dict[str, str]):
        path = template.format(**ids)
        if path == MEMORIES and method == "GET":
            path += f"?day={DAY}"
        kwargs = {}
        if method == "PUT":
            kwargs = {"content": PNG, "headers": {**headers, "Content-Type": "image/png"}}
        elif template == MEMORIES:
            kwargs = {"json": text_memory(), "headers": headers}
        elif template.endswith("/revisions"):
            kwargs = {"json": {"id": str(uuid4()), "expected_version": 1, "text": "Unauthorized edit"}, "headers": headers}
        elif template.endswith("/refinements"):
            kwargs = {"json": {"id": str(uuid4()), "expected_version": 1}, "headers": headers}
        elif template.endswith("/accept"):
            kwargs = {"json": {"revision_id": str(uuid4()), "expected_version": 1}, "headers": headers}
        else:
            kwargs = {"headers": headers}
        response = client.request(method, path, **kwargs)
        # No route may grant cross-origin reads, cache private data or leak an internal error body.
        self.assertNotIn("access-control-allow-origin", response.headers)
        self.assertEqual(response.headers.get("cache-control"), "no-store", path)
        if response.status_code >= 400 and method != "HEAD":
            self.assertRegex(response.json()["detail"], CODE)
        return response

    def test_matrix_names_every_private_route(self) -> None:
        self.assertEqual(registered_routes() - PUBLIC, set(MATRIX))

    def test_every_private_route_rejects_missing_invalid_and_out_of_scope_credentials(self) -> None:
        storage = Storage(self.db)
        storage.initialize()
        owner = storage.owner_id()
        now = int(time.time())
        _, phone = issue_device(storage, "phone", now + 600)
        _, capture = issue_device(storage, "capture", now + 600)
        _, expired = issue_device(storage, "phone", now - 1)
        revoked_id, revoked = issue_device(storage, "phone", now + 600)
        storage.revoke_device(revoked_id, now)
        device, secret = phone.split(".")[3:5]
        foreign = f"dm1.{uuid4().hex}.phone.{device}.{secret}"
        tampered = phone[:-1] + ("A" if phone[-1] != "A" else "B")
        wrong_role = f"dm1.{owner}.capture.{device}.{secret}"
        with TestClient(app) as client:
            session = self.login(client)
            ids = self.fixture(client, session)
            cookie = client.cookies.get("daymote_session")
            rejected = {
                "none": {}, "malformed": {"Authorization": "Bearer not-a-token"}, "basic": {"Authorization": "Basic eA=="},
                "expired": {"Authorization": f"Bearer {expired}"}, "revoked": {"Authorization": f"Bearer {revoked}"},
                "foreign_owner": {"Authorization": f"Bearer {foreign}"}, "tampered": {"Authorization": f"Bearer {tampered}"},
                "wrong_role": {"Authorization": f"Bearer {wrong_role}"},
            }
            client.cookies.clear()
            for label, headers in rejected.items():
                for method, template in MATRIX:
                    with self.subTest(principal=label, route=f"{method} {template}"):
                        self.assertEqual(self.call(client, method, template, ids, headers).status_code, 401)
            # A rejected bearer token never falls back to a valid cookie session sent alongside it.
            client.cookies.set("daymote_session", cookie)
            for method, template in MATRIX:
                with self.subTest(principal="revoked_with_session", route=f"{method} {template}"):
                    headers = {**session, "Authorization": f"Bearer {revoked}"}
                    self.assertEqual(self.call(client, method, template, ids, headers).status_code, 401)
            # The cookie alone is not enough: every session route needs the CSRF header, mutations the exact Origin.
            for method, template in MATRIX:
                expected = 401 if template.endswith("/auth/device") else 403
                with self.subTest(principal="cookie_without_csrf", route=f"{method} {template}"):
                    self.assertEqual(self.call(client, method, template, ids, {"Origin": ORIGIN}).status_code, expected)
                if method in {"POST", "PUT", "DELETE"}:
                    for origin in ("https://attacker.invalid", "null", ORIGIN + "/", ORIGIN.upper()):
                        with self.subTest(principal="foreign_origin", origin=origin, route=f"{method} {template}"):
                            headers = {**session, "Origin": origin}
                            self.assertEqual(self.call(client, method, template, ids, headers).status_code, expected)
            client.cookies.clear()
            for method, template in MATRIX:
                with self.subTest(principal="capture", route=f"{method} {template}"):
                    response = self.call(client, method, template, ids, {"Authorization": f"Bearer {capture}"})
                    self.assertEqual(response.status_code, CAPTURE.get((method, template), 403))
                    if response.status_code == 201:
                        self.assertEqual(set(response.json()), {"id", "captured_at", "received_at"})
            # No rejected or capture-only call changed the owner's record or its history.
            client.cookies.set("daymote_session", cookie)
            record = client.get(f"{MEMORIES}/{ids['m']}", headers=session).json()
            self.assertEqual((record["version"], record["current_revision"]["id"]), (1, ids["r"]))
            client.cookies.clear()
            # The same matrix with a valid phone token reaches every non-owner-only route.
            for method, template in MATRIX:
                with self.subTest(principal="phone", route=f"{method} {template}"):
                    response = self.call(client, method, template, ids, {"Authorization": f"Bearer {phone}"})
                    if template.endswith("/auth/logout"):
                        self.assertEqual(response.status_code, 401)
                    elif "/refinements" in template or template.endswith("/ai/status"):
                        self.assertEqual(response.status_code, 403)
                    else:
                        self.assertNotIn(response.status_code, {401, 403})
            # The phone row ran its revision and DELETE; the owner now sees the tombstone.
            client.cookies.set("daymote_session", cookie)
            self.assertEqual(client.get(f"{MEMORIES}/{ids['m']}", headers=session).status_code, 404)

    def test_no_cors_preflight_and_private_error_bodies(self) -> None:
        with TestClient(app, raise_server_exceptions=False) as client:
            session = self.login(client)
            preflight = client.options(MEMORIES, headers={
                "Origin": "https://attacker.invalid", "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "x-csrf-token, content-type"})
            self.assertGreaterEqual(preflight.status_code, 400)
            self.assertFalse([name for name in preflight.headers if name.startswith("access-control-")])
            sentinel = "SENTINEL-" + secrets.token_hex(8) + " C:\\private\\path"
            with patch("backend.memory_storage.MemoryStore.list_range", side_effect=RuntimeError(sentinel)):
                failure = client.get(MEMORIES, params={"day": DAY}, headers=session)
            self.assertEqual(failure.status_code, 500)
            self.assertNotIn("SENTINEL", failure.text)
            self.assertNotIn("Traceback", failure.text)
            self.assertEqual(failure.headers.get("cache-control"), "no-store")
            self.assertEqual(client.get("/docs").status_code, 404)
            self.assertEqual(client.get("/openapi.json").status_code, 404)


class StartupFailureTest(SecurityBase):
    def assert_startup_fails(self, pattern: str | None = None) -> None:
        with self.assertRaises(Exception) as raised:
            with TestClient(app):
                pass
        if pattern:
            self.assertRegex(str(raised.exception), pattern)
        self.assertNotIn(self.secret, str(raised.exception))

    def test_unsupported_corrupt_and_unwritable_storage_fail_closed_without_changes(self) -> None:
        self.db.parent.mkdir()
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TABLE future (id TEXT)")
            db.execute("PRAGMA user_version = 99")
            db.commit()
        before = fingerprint(self.db)
        self.assert_startup_fails("Unsupported Daymote database schema version")
        self.assertEqual(fingerprint(self.db), before)
        self.assertFalse(default_media_root(self.db).exists())

        with closing(sqlite3.connect(self.db)) as db:
            db.execute("PRAGMA user_version = 8")
            db.commit()
        before = fingerprint(self.db)
        self.assert_startup_fails("Incomplete Daymote database schema")
        self.assertEqual(fingerprint(self.db), before)

        self.db.write_bytes(b"not a database " * 64)
        before = fingerprint(self.db)
        self.assert_startup_fails()
        self.assertEqual(fingerprint(self.db), before)

        # A valid store that becomes read-only refuses to start instead of serving without durable writes.
        self.db.unlink()
        Storage(self.db).initialize()
        os.chmod(self.db, stat.S_IREAD)
        self.addCleanup(os.chmod, self.db, stat.S_IREAD | stat.S_IWRITE)
        before = fingerprint(self.db)
        self.assert_startup_fails()
        self.assertEqual(fingerprint(self.db), before)

    def test_missing_or_unusable_media_root_and_invalid_configuration_fail_closed(self) -> None:
        blocker = self.directory / "not-a-directory"
        blocker.write_text("Synthetic placeholder", encoding="utf-8")
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_ROOT": str(blocker / "media")}):
            self.assert_startup_fails()
        with patch.dict(os.environ, {"DAYMOTE_MEDIA_ROOT": str(blocker)}):
            self.assert_startup_fails()
        for name, value in (
            ("DAYMOTE_MEDIA_QUOTA_BYTES", "abc"), ("DAYMOTE_MEDIA_QUOTA_BYTES", "1048576"),
            ("DAYMOTE_MEDIA_STAGING_QUOTA_BYTES", "-1"), ("DAYMOTE_SECURE_COOKIE", "yes"),
            ("DAYMOTE_WEB_ORIGIN", "http://daymote.example.invalid"), ("DAYMOTE_OWNER_SECRET", "short"),
            ("DAYMOTE_DB_PATH", ":memory:"), ("DAYMOTE_MEDIA_ROOT", " "),
        ):
            with self.subTest(name=name), patch.dict(os.environ, {name: value}):
                self.assert_startup_fails()
        # The failed attempts did not create a usable store or a media root as a side effect.
        self.assertFalse(default_media_root(self.db).exists())


class SnapshotRoundTripTest(SecurityBase):
    TABLES = {
        "memories": "id", "memory_revisions": "memory_id, id", "memory_assets": "id",
        "deleted_memories": "id", "refinement_requests": "id", "devices": "id",
    }

    def rows(self, database: Path) -> dict[str, list[tuple]]:
        with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as db:
            return {table: db.execute(f"SELECT * FROM {table} ORDER BY {order}").fetchall()
                    for table, order in self.TABLES.items()}

    def test_snapshot_restore_into_a_fresh_path_preserves_identity_history_bytes_and_deletion(self) -> None:
        photo, audio, staged = manifest(PNG), manifest(MP3, "audio", "audio/mpeg"), manifest(PNG)
        ids = {name: uuid4() for name in ("text", "media", "pending", "deleted")}
        original = "  bugün: snapshot fixture, 3 items 🧪\r\n"
        with TestClient(app) as client:
            session = self.login(client)
            fake = app.state.refiner = FakeRefiner()
            self.assertEqual(client.post(MEMORIES, headers=session,
                                         json=text_memory(ids["text"], original)).status_code, 201)
            manual = client.post(f"{MEMORIES}/{ids['text']}/revisions", headers=session,
                                 json={"id": str(uuid4()), "expected_version": 0,
                                       "text": "manual snapshot revision about the long walk we took today"})
            self.assertEqual(manual.status_code, 201)
            refined = client.post(f"{MEMORIES}/{ids['text']}/refinements", headers=session,
                                  json={"id": str(uuid4()), "expected_version": 1, "source": "current"})
            self.assertEqual(refined.json()["state"], "proposed")
            accepted = client.post(f"{MEMORIES}/{ids['text']}/refinements/{refined.json()['id']}/accept",
                                   headers=session, json={"revision_id": str(uuid4()),
                                                          "expected_version": 1})
            self.assertEqual(accepted.status_code, 201, accepted.text)
            self.assertEqual(len(fake.sources), 1)
            for key, assets in (("media", [photo, audio]), ("pending", [staged]), ("deleted", [manifest(PNG)])):
                body = {"id": str(ids[key]), "capture_method": "media_import", "source": "android",
                        "captured_at": STAMP, "assets": [item.model_dump(mode="json") for item in assets]}
                self.assertEqual(client.post(MEMORIES, headers=session, json=body).status_code, 201)
            for item, data in ((photo, PNG), (audio, MP3)):
                put = client.put(f"{MEMORIES}/{ids['media']}/assets/{item.id}/content",
                                 headers={**session, "Content-Type": item.mime_type}, content=data)
                self.assertEqual(put.status_code, 201)
            # An interrupted transfer leaves a failed reservation in the source; it must not become ready anywhere.
            with patch("backend.media_storage.MediaStore._write_verified",
                       side_effect=OSError(errno.ECONNRESET, "client went away")):
                self.assertEqual(client.put(f"{MEMORIES}/{ids['pending']}/assets/{staged.id}/content",
                                            headers={**session, "Content-Type": "image/png"},
                                            content=PNG).status_code, 503)
            self.assertEqual(client.delete(f"{MEMORIES}/{ids['deleted']}", headers=session).status_code, 204)
        media_root = default_media_root(self.db)
        source_digest = fingerprint(self.db)
        source_objects = {p.name: fingerprint(p) for p in (media_root / "objects").glob("*/*")}
        snapshot, restored = self.directory / "snapshot", self.directory / "restored"
        self.assertEqual(create_snapshot(self.db, media_root, snapshot), 2)
        self.assertEqual(restore_snapshot(snapshot, restored), 2)
        self.assertEqual(fingerprint(self.db), source_digest)
        self.assertEqual(self.rows(self.db), self.rows(restored / DATABASE))
        restored_objects = {p.name: fingerprint(p) for p in (restored / MEDIA / "objects").glob("*/*")}
        self.assertEqual(restored_objects, source_objects)
        self.assertEqual(list((restored / MEDIA / "staging").iterdir()), [])
        with closing(sqlite3.connect(restored / DATABASE)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 0)
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        # Start the restored copy twice (a restart) and read it back through the API.
        environment = {"DAYMOTE_DB_PATH": str(restored / DATABASE), "DAYMOTE_MEDIA_ROOT": str(restored / MEDIA)}
        for _attempt in range(2):
            with patch.dict(os.environ, environment), TestClient(app) as client:
                session = self.login(client)
                text = client.get(f"{MEMORIES}/{ids['text']}", headers=session).json()
                self.assertEqual(text["original_text"], original)
                self.assertEqual((text["version"], text["current_revision"]["provenance"]), (2, "owner_acceptance"))
                self.assertEqual(text["current_revision"]["text"], accepted.json()["text"])
                for item, data in ((photo, PNG), (audio, MP3)):
                    body = client.get(f"{MEMORIES}/{ids['media']}/assets/{item.id}/content", headers=session).content
                    self.assertEqual(sha256(body).hexdigest(), sha256(data).hexdigest())
                status = client.get(f"{MEMORIES}/{ids['pending']}/status", headers=session).json()
                self.assertEqual((status["state"], status["assets"][0]["state"]), ("pending", "failed"))
                self.assertEqual(client.get(f"{MEMORIES}/{ids['pending']}", headers=session).status_code, 404)
                self.assertEqual(client.get(f"{MEMORIES}/{ids['deleted']}", headers=session).status_code, 404)
                listed = client.get(MEMORIES, params={"day": DAY}, headers=session).json()["items"]
                self.assertEqual({item["id"] for item in listed}, {str(ids["text"]), str(ids["media"])})
        self.assertEqual(fingerprint(self.db), source_digest)


class FailurePathTest(SecurityBase):
    def test_disk_full_during_an_http_upload_never_reports_ready_and_retries_cleanly(self) -> None:
        photo = manifest(PNG)
        memory_id = uuid4()
        with TestClient(app) as client:
            session = self.login(client)
            body = {"id": str(memory_id), "capture_method": "media_import", "source": "web", "captured_at": STAMP,
                    "assets": [photo.model_dump(mode="json")]}
            self.assertEqual(client.post(MEMORIES, headers=session, json=body).status_code, 201)
            url = f"{MEMORIES}/{memory_id}/assets/{photo.id}/content"
            put = {"headers": {**session, "Content-Type": "image/png"}, "content": PNG}
            real_fdopen = os.fdopen

            class FullDisk:
                """A staging file whose writes fail as on a full volume."""

                def __init__(self, handle) -> None:
                    self.handle = handle

                def __enter__(self):
                    return self

                def __exit__(self, *_exc) -> None:
                    self.handle.close()

                def write(self, _data) -> None:
                    raise OSError(errno.ENOSPC, "No space left on device")

                def __getattr__(self, name):
                    return getattr(self.handle, name)

            def full_disk(descriptor, mode="r", *args, **kwargs):
                handle = real_fdopen(descriptor, mode, *args, **kwargs)
                return FullDisk(handle) if "w" in mode else handle

            with patch("backend.media_storage.os.fdopen", side_effect=full_disk):
                failed = client.put(url, **put)
            self.assertEqual((failed.status_code, failed.json()["detail"]), (503, "write_failed"))
            receipt = client.get(f"{MEMORIES}/{memory_id}/status", headers=session).json()
            self.assertEqual((receipt["state"], receipt["assets"][0]["state"]), ("pending", "failed"))
            self.assertEqual(client.post(f"{MEMORIES}/{memory_id}/finalize", headers=session).status_code, 409)
            self.assertEqual(client.get(url, headers=session).status_code, 404)
            self.assertEqual(list((default_media_root(self.db) / "staging").iterdir()), [])
            self.assertEqual(client.get(MEMORIES, params={"day": DAY}, headers=session).json()["items"], [])
            self.assertEqual(client.put(url, **put).status_code, 201)
            self.assertEqual(client.post(f"{MEMORIES}/{memory_id}/finalize", headers=session).status_code, 200)
            self.assertEqual(client.get(url, headers=session).content, PNG)

    def test_dense_day_pages_completely_in_order_with_bounded_pages(self) -> None:
        storage = Storage(self.db)
        storage.initialize()
        owner = storage.owner_id()
        store = MemoryStore(storage)
        count = 1200
        started = time.perf_counter()
        for index in range(count):
            # Many records share one instant so the UUID tie-break and cursor carry the order.
            stamp = f"{DAY}T{10 + index % 3:02d}:00:00.000000Z"
            created = MemoryCreate(id=uuid4(), captured_at=stamp, capture_method="text", source="web",
                                   original_text=f"Dense fixture {index}")
            self.assertEqual(store.create_memory(owner, created)[0], "created")
        inserted = time.perf_counter() - started
        with TestClient(app) as client:
            session = self.login(client)
            started = time.perf_counter()
            seen, cursor, pages = [], None, 0
            while True:
                params = {"day": DAY, "limit": MAX_DAY_PAGE, **({"cursor": cursor} if cursor else {})}
                response = client.get(MEMORIES, params=params, headers=session)
                self.assertEqual(response.status_code, 200)
                page = response.json()
                self.assertLessEqual(len(page["items"]), MAX_DAY_PAGE)
                seen.extend((item["captured_at"], item["id"]) for item in page["items"])
                pages += 1
                cursor = page.get("next_cursor")
                if not cursor:
                    break
            paged = time.perf_counter() - started
            self.assertEqual(len(seen), count)
            self.assertEqual(len(set(seen)), count)
            self.assertEqual(seen, sorted(seen))
            self.assertEqual(client.get(MEMORIES, params={"day": DAY, "limit": MAX_DAY_PAGE + 1},
                                        headers=session).status_code, 422)
        print(f"\nOBSERVED dense day: {count} records, {pages} pages of <= {MAX_DAY_PAGE}, "
              f"insert {inserted:.2f}s, page read {paged:.2f}s (single Windows test host, not a scalability claim)",
              file=sys.stderr)

    def test_logs_never_contain_credentials_tokens_text_filenames_or_provider_errors(self) -> None:
        storage = Storage(self.db)
        storage.initialize()
        _, token = issue_device(storage, "phone", int(time.time()) + 600)
        private_text = "Private diary sentence " + secrets.token_hex(6)
        filename = "private-" + secrets.token_hex(6) + ".png"
        sentinel = "PROVIDER-SECRET-" + secrets.token_hex(6)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setLevel(logging.DEBUG)
        # Capture at the root and on uvicorn's loggers directly: other suites may stop them from propagating.
        for name in ("", "uvicorn", "uvicorn.error", "uvicorn.access"):
            logger = logging.getLogger(name)
            self.addCleanup(logger.setLevel, logger.level)
            self.addCleanup(logger.removeHandler, handler)
            logger.addHandler(handler)
            logger.setLevel(logging.DEBUG)
        with TestClient(app, raise_server_exceptions=False) as client:
            client.post(API + "/auth/login", headers={"Origin": ORIGIN}, json={"credential": self.secret + "x"})
            client.get(MEMORIES, params={"day": DAY}, headers={"Authorization": f"Bearer {token[:-2]}zz"})
            session = self.login(client)
            memory_id = uuid4()
            self.assertEqual(client.post(MEMORIES, headers=session,
                                         json=text_memory(memory_id, private_text)).status_code, 201)
            asset = manifest(PNG).model_copy(update={"display_filename": filename})
            media_id = uuid4()
            body = {"id": str(media_id), "capture_method": "media_import", "source": "web", "captured_at": STAMP,
                    "assets": [asset.model_dump(mode="json")]}
            self.assertEqual(client.post(MEMORIES, headers=session, json=body).status_code, 201)
            client.put(f"{MEMORIES}/{media_id}/assets/{asset.id}/content",
                       headers={**session, "Content-Type": "image/png"}, content=MP3[:len(PNG)])

            def explode(_source):
                raise RuntimeError(sentinel + " " + private_text)

            app.state.refiner = FakeRefiner(explode)
            failed = client.post(f"{MEMORIES}/{memory_id}/refinements", headers=session,
                                 json={"id": str(uuid4()), "expected_version": 0})
            self.assertEqual(failed.json()["state"], "failed")
            client.get(MEMORIES, params={"day": DAY}, headers={"Authorization": f"Bearer {token}"})
        logged = stream.getvalue()
        self.assertIn("AI refinement adapter failed with RuntimeError", logged)
        for value in (self.secret, token, token.rsplit(".", 1)[1], private_text, filename, sentinel):
            self.assertNotIn(value, logged)


if __name__ == "__main__":
    unittest.main()
