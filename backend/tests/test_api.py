import hmac
import json
import logging
import os
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from base64 import urlsafe_b64decode
from contextlib import closing, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from time import time
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.auth import Settings, issue_device
from backend.main import app
from backend.run import main as run_api
from backend.storage import Storage

ORIGIN = "http://127.0.0.1:18471"
RETIRED_CAPTURES = "/api/v1/captures"
MEMORIES = "/api/v1/memories"
DAY = {"day": "2026-11-28"}
LOGIN = "/api/v1/auth/login"
LOGOUT = "/api/v1/auth/logout"
ENROLLMENT = "/api/v1/auth/device"


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def session_headers(login, origin=ORIGIN):
    return {"Origin": origin, "X-CSRF-Token": login.json()["csrf_token"]}


def memory(**overrides):
    return {
        "id": str(uuid4()),
        "capture_method": "text",
        "source": "web",
        "captured_at": "2026-11-28T15:20:00+03:00",
        "original_text": "  Write down the idea.\n",
        **overrides,
    }


def revision(expected_version, text="edit", **overrides):
    return {"id": str(uuid4()), "expected_version": expected_version, "text": text, **overrides}


class ApiTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(directory) / "nested" / "test.sqlite3"
        self.owner = secrets.token_urlsafe(32)
        self.legacy_device = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.db_path),
            "DAYMOTE_OWNER_SECRET": self.owner,
            "DAYMOTE_DEVICE_TOKEN": self.legacy_device,
            "DAYMOTE_WEB_ORIGIN": ORIGIN,
            "DAYMOTE_SECURE_COOKIE": "false",
        }))
        self.storage = Storage(self.db_path)

    def provision(self, role="phone", expires_at=None, storage=None):
        storage = storage or self.storage
        return issue_device(storage, role, int(time()) + 600 if expires_at is None else expires_at)

    @property
    def device_headers(self):
        if not hasattr(self, "device"):
            _, self.device = self.provision()
        return bearer(self.device)

    def login(self, client):
        return client.post(LOGIN, json={"credential": self.owner}, headers={"Origin": ORIGIN})

    def day(self, client, headers, **params):
        return client.get(MEMORIES, params={**DAY, **params}, headers=headers)

    def test_health_returns_ok_without_authentication(self) -> None:
        with TestClient(app) as client:
            response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_missing_or_malformed_owner_credential_prevents_startup(self) -> None:
        for value in ("", "too-short", "!" * 43):
            with patch.dict(os.environ, {"DAYMOTE_OWNER_SECRET": value}):
                with self.assertRaisesRegex(RuntimeError, "DAYMOTE_OWNER_SECRET"), TestClient(app):
                    self.fail("Startup should fail")
                self.assertFalse(self.db_path.exists())

    def test_local_cookie_mode_requires_loopback(self) -> None:
        with patch.dict(os.environ, {"DAYMOTE_WEB_ORIGIN": "http://daymote.example.test"}):
            with self.assertRaisesRegex(RuntimeError, "DAYMOTE_WEB_ORIGIN"), TestClient(app):
                self.fail("Startup should fail")

    def test_runtime_defaults_ignore_predecessor_environment(self) -> None:
        legacy_path = self.db_path.with_name("predecessor.sqlite3")
        with patch.dict(os.environ, {
            "DROPI_DB_PATH": str(legacy_path),
            "DROPI_WEB_ORIGIN": "https://predecessor.example.test",
            "DROPI_OWNER_SECRET": self.owner,
            "DROPI_DEVICE_TOKEN": self.legacy_device,
        }, clear=True):
            with self.assertRaisesRegex(RuntimeError, "DAYMOTE_OWNER_SECRET"):
                Settings.from_environment()
            os.environ.update(DAYMOTE_OWNER_SECRET=self.owner, DAYMOTE_SECURE_COOKIE="false")
            settings = Settings.from_environment()
        self.assertEqual(settings.db_path, Path("data/daymote.sqlite3"))
        self.assertEqual(settings.web_origin, ORIGIN)
        self.assertFalse(legacy_path.exists())

    def test_memory_routes_and_logout_are_private(self) -> None:
        item = memory()
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            for response in (
                client.get(MEMORIES, params=DAY), client.post(MEMORIES, json=item), client.get(url),
                client.post(url + "/revisions", json=revision(0)), client.delete(url),
                client.post(LOGOUT, headers=self.device_headers),
                client.get(ENROLLMENT),
                client.get(MEMORIES, params=DAY, headers={"Authorization": f"Bearer {self.owner}"}),
                client.get(MEMORIES, params=DAY, headers={"Cookie": f"daymote_session={secrets.token_urlsafe(32)}"}),
            ):
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json(), {"detail": "unauthorized"})
            self.assertEqual(self.day(client, self.device_headers).json()["items"], [])

    def test_retired_capture_routes_stay_unavailable_even_with_the_old_flag(self) -> None:
        item = memory()
        with patch.dict(os.environ, {"DAYMOTE_ENABLE_CAPTURE_BRIDGE": "true"}), TestClient(app) as client:
            owner = session_headers(self.login(client))
            legacy = {"id": item["id"], "raw_text": "Legacy", "captured_at": item["captured_at"],
                      "source": "web", "input_type": "text"}
            for headers in (owner, self.device_headers, {}):
                for method, path, body in (
                    ("GET", RETIRED_CAPTURES, None), ("POST", RETIRED_CAPTURES, legacy),
                    ("PATCH", f"{RETIRED_CAPTURES}/{item['id']}", {"text": "edit"}),
                    ("DELETE", f"{RETIRED_CAPTURES}/{item['id']}", None),
                ):
                    response = client.request(method, path, json=body, headers=headers)
                    self.assertEqual(response.status_code, 404)
                    self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual(self.day(client, owner).json()["items"], [])
        self.assertFalse(hasattr(app.state, "capture_bridge"))

    def test_login_requires_origin_and_redacts_invalid_input(self) -> None:
        with TestClient(app) as client:
            for origin in (None, "https://other.example.test", "http://127.0.0.1:18472", ORIGIN + "/"):
                headers = {} if origin is None else {"Origin": origin}
                self.assertEqual(client.post(LOGIN, json={"credential": self.owner}, headers=headers).status_code, 403)
            duplicate = client.post(LOGIN, json={"credential": self.owner}, headers=[
                ("Origin", ORIGIN), ("Origin", "https://other.example.test"),
            ])
            self.assertEqual(duplicate.status_code, 403)
            headers = {"Origin": ORIGIN}
            _, device = self.provision()
            self.assertEqual(client.post(LOGIN, json={"credential": device}, headers=headers).status_code, 401)
            self.assertEqual(client.post(LOGIN, json={"credential": self.legacy_device}, headers=headers).status_code, 401)
            response = client.post(
                LOGIN, json={"credential": self.owner},
                headers={**headers, "Content-Type": "application/vnd.daymote+json"},
            )
            self.assertEqual(response.status_code, 415)
            response = client.post(LOGIN, json={"credential": {"submitted": self.owner}}, headers=headers)
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json(), {"detail": "invalid_request"})
            self.assertNotIn("set-cookie", response.headers)
            self.assertEqual(response.headers["cache-control"], "no-store")
            preflight = client.options(LOGIN, headers={
                "Origin": "https://other.example.test", "Access-Control-Request-Method": "POST",
            })
            self.assertNotIn("access-control-allow-origin", preflight.headers)

    def test_cookie_session_csrf_and_server_side_logout(self) -> None:
        item = memory()
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            login = self.login(client)
            self.assertEqual(login.status_code, 200)
            cookie = login.headers["set-cookie"]
            self.assertTrue(cookie.startswith("daymote_session="))
            for attribute in ("httponly", "samesite=strict", "path=/api/v1", "max-age=43200"):
                self.assertIn(attribute, cookie.lower())
            self.assertNotIn("; secure", cookie.lower())
            self.assertEqual(login.headers["cache-control"], "no-store")
            csrf = login.json()["csrf_token"]
            replay_cookie = cookie.split(";", 1)[0]
            good = {"Origin": ORIGIN, "X-CSRF-Token": csrf}
            self.assertEqual(client.get(MEMORIES, params=DAY).status_code, 403)
            self.assertEqual(self.day(client, good).status_code, 200)
            old_cookie = replay_cookie.replace("daymote_session=", "dropi_session=", 1)
            self.assertEqual(self.day(client, {"Cookie": old_cookie}).status_code, 401)
            self.assertEqual(self.day(client, {"Authorization": "Bearer bad"}).status_code, 401)
            self.assertEqual(client.post(MEMORIES, json=item, headers={"Origin": ORIGIN}).status_code, 403)
            self.assertEqual(client.post(MEMORIES, json=item, headers={"X-CSRF-Token": csrf}).status_code, 403)
            self.assertEqual(client.post(MEMORIES, json=item, headers=good).status_code, 201)
            self.assertEqual(client.post(url + "/revisions", json=revision(0), headers={"X-CSRF-Token": csrf}).status_code, 403)
            self.assertEqual(client.post(url + "/revisions", json=revision(0), headers=good).status_code, 201)
            self.assertEqual(client.delete(url, headers={**good, "X-CSRF-Token": "wrong"}).status_code, 403)
            self.assertEqual(client.delete(url, headers=good).status_code, 204)
            self.assertEqual(client.post(LOGOUT, headers={"Origin": ORIGIN}).status_code, 403)
            logout = client.post(LOGOUT, headers=good)
            self.assertEqual(logout.status_code, 204)
            self.assertIn("max-age=0", logout.headers["set-cookie"].lower())
            self.assertEqual(self.day(client, {"Cookie": replay_cookie}).status_code, 401)

    def test_https_default_and_session_expiry(self) -> None:
        origin = "https://daymote.example.test"
        with patch.dict(os.environ, {"DAYMOTE_WEB_ORIGIN": origin}):
            del os.environ["DAYMOTE_SECURE_COOKIE"]
            with TestClient(app, base_url=origin) as client:
                with patch("backend.auth.time", return_value=100_000):
                    response = client.post(LOGIN, json={"credential": self.owner}, headers={"Origin": origin})
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("; secure", response.headers["set-cookie"].lower())
                    self.assertEqual(client.get(MEMORIES + "?day=2026-11-28", headers=session_headers(response, origin)).status_code, 200)
                with patch("backend.auth.time", return_value=143_200):
                    self.assertEqual(client.get(MEMORIES + "?day=2026-11-28").status_code, 401)

    def test_create_and_revise_preserve_original_text_and_metadata(self) -> None:
        item = memory(original_text=" \r\nİdea 🧠\t", initial_review={"text": "Initial display"})
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            created = client.post(MEMORIES, json=item, headers=self.device_headers)
            self.assertEqual(created.status_code, 201)
            record = created.json()
            self.assertEqual((record["captured_at"], record["capture_offset_minutes"]), ("2026-11-28T12:20:00.000000Z", 180))
            self.assertRegex(record["received_at"], r"T\d\d:\d\d:\d\d\.\d{6}Z$")
            self.assertEqual(record["original_text"], item["original_text"])
            self.assertEqual((record["version"], record["current_revision"]["text"]), (1, "Initial display"))
            edited = client.post(url + "/revisions", json=revision(1, " Revised! "), headers=self.device_headers)
            self.assertEqual(edited.status_code, 201)
            current = client.get(url, headers=self.device_headers).json()
            self.assertEqual(current, {**record, "version": 2, "current_revision": edited.json()})
            self.assertEqual(self.day(client, self.device_headers).json()["items"], [current])

    def test_day_lists_sort_by_capture_time_then_uuid(self) -> None:
        items = [
            memory(id="00000000-0000-4000-8000-000000000002"),
            memory(id="00000000-0000-4000-8000-000000000001", captured_at="2026-11-28T12:20:00Z"),
            memory(captured_at="2026-11-28T12:20:00.000001Z"),
            memory(captured_at="2026-11-28T15:19:59.999999+03:00"),
        ]
        with TestClient(app) as client:
            for item in items:
                self.assertEqual(client.post(MEMORIES, json=item, headers=self.device_headers).status_code, 201)
            found = self.day(client, self.device_headers).json()["items"]
        self.assertEqual([row["id"] for row in found], [items[i]["id"] for i in (3, 1, 0, 2)])

    def test_retry_preserves_revision_and_conflicts_use_original_payload(self) -> None:
        item = memory()
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            created = client.post(MEMORIES, json=item, headers=self.device_headers).json()
            self.assertEqual((created["version"], created["current_revision"]), (0, None))
            edited = client.post(url + "/revisions", json=revision(0, "Edited"), headers=self.device_headers)
            self.assertEqual(edited.status_code, 201)
            equivalent = {**item, "captured_at": "2026-11-28T12:20:00Z", "capture_offset_minutes": 180}
            retry = client.post(MEMORIES, json=equivalent, headers=self.device_headers)
            self.assertEqual(retry.status_code, 200)
            self.assertEqual(retry.json(), {**created, "version": 1, "current_revision": edited.json()})
            for change in (
                {"initial_review": {"text": "Edited"}}, {"original_text": "New raw"}, {"source": "wear"},
                {"capture_method": "dictation", "original_text": None, "original_transcript": item["original_text"]},
                {"captured_at": "2026-11-28T12:20:00Z"},
            ):
                conflict = client.post(MEMORIES, json={**item, **change}, headers=self.device_headers)
                self.assertEqual(conflict.status_code, 409)
                self.assertEqual(conflict.json(), {"detail": "memory_id_conflict"})
            self.assertEqual(self.day(client, self.device_headers).json()["items"], [retry.json()])

    def test_persistence_and_id_only_tombstones_across_restart(self) -> None:
        item, survivor, early_delete = memory(), memory(), memory()
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            owner_headers = session_headers(self.login(client))
            self.assertEqual(client.post(MEMORIES, json=item, headers=self.device_headers).status_code, 201)
            saved = client.post(MEMORIES, json=survivor, headers=self.device_headers).json()
            for path in (url, url, f"{MEMORIES}/{early_delete['id']}"):
                self.assertEqual(client.delete(path, headers=owner_headers).status_code, 204)
        with TestClient(app) as client:
            self.assertEqual(self.day(client, self.device_headers).json()["items"], [saved])
            self.assertEqual(client.post(url + "/revisions", json=revision(0), headers=self.device_headers).status_code, 404)
            for payload in (item, early_delete):
                retry = client.post(MEMORIES, json=payload, headers=self.device_headers)
                self.assertEqual(retry.status_code, 409)
                self.assertEqual(retry.json(), {"detail": "memory_deleted"})
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertCountEqual(db.execute("SELECT id FROM deleted_memories").fetchall(),
                                  [(item["id"],), (early_delete["id"],)])
            self.assertEqual(db.execute("SELECT id FROM memories").fetchall(), [(survivor["id"],)])
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (7,))

    def test_invalid_fields_and_oversized_requests(self) -> None:
        item = memory()
        with TestClient(app) as client:
            for change in (
                {"original_text": " \n\t"}, {"original_text": "x" * 40_001}, {"original_text": None},
                {"captured_at": "2026-11-28T12:20:00"}, {"captured_at": 0},
                {"captured_at": "0001-01-01T00:00:00+01:00"}, {"id": "invalid"},
                {"source": "unknown"}, {"capture_method": "unknown"}, {"received_at": "client value"},
                {"raw_text": "legacy field"}, {"input_type": "text"},
            ):
                with self.subTest(field=next(iter(change))):
                    response = client.post(MEMORIES, json={**item, **change}, headers=self.device_headers)
                    self.assertEqual(response.status_code, 422)
                    self.assertEqual(response.json(), {"detail": "invalid_request"})
            oversized = client.post(MEMORIES, content=b"x" * 262_145,
                                    headers={**self.device_headers, "Content-Type": "application/json"})
            self.assertEqual(oversized.status_code, 413)
            self.assertEqual(client.post(MEMORIES, json=item, headers=self.device_headers).status_code, 201)
            url = f"{MEMORIES}/{item['id']}/revisions"
            for field in ("owner_id", "original_text", "source", "captured_at", "received_at", "kind"):
                response = client.post(url, json=revision(0, **{field: "forbidden"}), headers=self.device_headers)
                self.assertEqual(response.status_code, 422)
            self.assertEqual(client.post(url, json=revision(0, " "), headers=self.device_headers).status_code, 422)
            self.assertEqual(client.post(url, json={"id": str(uuid4()), "text": "No version"},
                                         headers=self.device_headers).status_code, 422)

    def test_requests_with_rejected_bodies_do_not_delete(self) -> None:
        item = memory()
        url = f"{MEMORIES}/{item['id']}"
        with TestClient(app) as client:
            owner_headers = session_headers(self.login(client))
            self.assertEqual(client.post(MEMORIES, json=item, headers=self.device_headers).status_code, 201)
            for content, expected_status in (
                (b"{}", 400),
                (b"x" * 262_145, 413),
                (iter((b"x" * 200_000, b"x" * 100_000)), 413),
            ):
                response = client.request("DELETE", url, content=content, headers=owner_headers)
                self.assertEqual(response.status_code, expected_status)
            self.assertEqual(len(self.day(client, self.device_headers).json()["items"]), 1)

    def test_least_privilege_and_private_replay(self) -> None:
        with TestClient(app) as client:
            owner_headers = session_headers(self.login(client))
            self.assertEqual(client.get(ENROLLMENT, headers=owner_headers).status_code, 401)
            for source in ("wear", "ios_shortcut"):
                with self.subTest(source=source):
                    _, token = self.provision("capture")
                    limited = bearer(token)
                    item = memory(source=source)
                    url = f"{MEMORIES}/{item['id']}"
                    enrolled = client.get(ENROLLMENT, headers=limited)
                    self.assertEqual(enrolled.json(), {"owner_id": self.storage.owner_id(), "role": "capture"})
                    self.assertEqual(enrolled.headers["cache-control"], "no-store")
                    created = client.post(MEMORIES, json=item, headers=limited)
                    self.assertEqual(created.status_code, 201)
                    for response in (
                        self.day(client, limited),
                        client.get(url, headers=limited),
                        client.post(url + "/revisions", json=revision(0, "denied"), headers=limited),
                        client.delete(url, headers=limited),
                        client.delete(url, headers=self.device_headers),
                    ):
                        self.assertEqual(response.status_code, 403)
                        self.assertEqual(response.json(), {"detail": "insufficient_scope"})
                        self.assertEqual(response.headers["cache-control"], "no-store")
                    edited = client.post(url + "/revisions", json=revision(0, "Private display edit"),
                                         headers=self.device_headers)
                    self.assertEqual(edited.status_code, 201)
                    current = client.get(url, headers=self.device_headers).json()
                    self.assertEqual(current["current_revision"]["text"], "Private display edit")
                    self.assertEqual(current["original_text"], item["original_text"])
                    receipt = {key: current[key] for key in ("id", "captured_at", "received_at")}
                    self.assertEqual(receipt["id"], item["id"])
                    self.assertEqual(created.json(), receipt)
                    replay = client.post(MEMORIES, json=item, headers=limited)
                    self.assertEqual((replay.status_code, replay.json()), (200, receipt))
                    conflict = client.post(MEMORIES, json={**item, "original_text": "Different payload"}, headers=limited)
                    self.assertEqual(client.delete(url, headers=owner_headers).status_code, 204)
                    deleted = client.post(MEMORIES, json=item, headers=limited)
                    self.assertEqual(conflict.content, deleted.content)
                    for response in (conflict, deleted):
                        self.assertEqual((response.status_code, response.json()), (409, {"detail": "memory_id_conflict"}))
                    for response in (created, replay, conflict, deleted):
                        self.assertEqual(response.headers["cache-control"], "no-store")
                    self.assertEqual(self.day(client, owner_headers).json()["items"], [])

    def test_invalid_expired_revoked_and_foreign_tokens_fail_independently(self) -> None:
        other = Storage(self.db_path.with_name("other.sqlite3"))
        other.initialize()
        _, foreign = self.provision(storage=other)
        with TestClient(app) as client:
            device_id, token = self.provision("capture")
            _, survivor = self.provision("capture")
            _, expiring = self.provision("capture", 1_000)
            self.assertTrue(self.storage.revoke_device(device_id, 999))
            changed = token.split(".")
            changed[2] = "phone"
            for invalid in (token, expiring, foreign, self.legacy_device, self.owner, ".".join(changed),
                            survivor[:-4] + "!!!!", survivor.rsplit(".", 1)[0] + "." + secrets.token_urlsafe(32)):
                with patch("backend.auth.time", return_value=1_000):
                    for response in (
                        client.get(ENROLLMENT, headers=bearer(invalid)),
                        self.day(client, bearer(invalid)),
                        client.post(MEMORIES, json=memory(), headers=bearer(invalid)),
                    ):
                        self.assertEqual(response.json(), {"detail": "unauthorized"})
                        self.assertEqual(response.status_code, 401)
            self.assertEqual(client.get(ENROLLMENT, headers=bearer(survivor)).status_code, 200)
            self.assertEqual(self.day(client, self.device_headers).json()["items"], [])
            self.assertEqual(client.post(MEMORIES, json=memory(), headers=bearer(survivor)).status_code, 201)
        with patch.dict(os.environ, {"DAYMOTE_DB_PATH": str(other.path)}), TestClient(app) as client:
            self.assertEqual(self.day(client, self.device_headers).status_code, 401)
            self.assertEqual(self.day(client, bearer(foreign)).json()["items"], [])

    def test_login_replacement_and_owner_rotation_invalidate_sessions(self) -> None:
        with TestClient(app) as client:
            first = self.login(client)
            cookie = first.headers["set-cookie"].split(";", 1)[0]
            second = self.login(client)
            self.assertEqual(self.day(client, {**session_headers(first), "Cookie": cookie}).status_code, 401)
            self.assertEqual(self.day(client, session_headers(first)).status_code, 403)
            active_cookie = second.headers["set-cookie"].split(";", 1)[0]
            device = self.device_headers
        replacement = secrets.token_urlsafe(32)
        with patch.dict(os.environ, {"DAYMOTE_OWNER_SECRET": replacement}), TestClient(app) as client:
            self.assertEqual(self.day(client, {**session_headers(second), "Cookie": active_cookie}).status_code, 401)
            current = client.post(LOGIN, json={"credential": replacement}, headers={"Origin": ORIGIN})
            self.assertEqual(current.json()["owner_id"], first.json()["owner_id"])
            self.assertEqual(self.login(client).status_code, 401)
            self.assertEqual(self.day(client, device).status_code, 200)
        with TestClient(app) as client:
            self.assertEqual(self.day(client, {**session_headers(second), "Cookie": active_cookie}).status_code, 401)

    def test_cli_provision_list_and_revoke_without_secret_disclosure(self) -> None:
        def command(*args):
            return subprocess.run([sys.executable, "-m", "backend.admin", "--db", str(self.db_path), *args],
                                  capture_output=True, text=True, check=False)

        issued = command("issue-device", "capture", "--days", "1")
        self.assertEqual(issued.returncode, 0)
        values = json.loads(issued.stdout)
        token, device_id = values["token"], values["id"]
        raw_token = token.encode("ascii")
        secret = raw_token.rsplit(b".", 1)[1]
        self.assertEqual(len(urlsafe_b64decode(secret + b"=")), 32)
        expected_digest = hmac.digest(b"daymote-device-v1", raw_token, "sha256")
        with closing(sqlite3.connect(self.db_path)) as db:
            digest, kind = db.execute(
                "SELECT token_hash, typeof(token_hash) FROM devices WHERE id = ?", (device_id,)
            ).fetchone()
        self.assertEqual(kind, "blob")
        self.assertTrue(digest == expected_digest, "Stored credential is not the expected digest")
        listed = command("list-devices")
        self.assertEqual(listed.returncode, 0)
        self.assertEqual(json.loads(listed.stdout), [{
            "id": device_id, "role": "capture", "expires_at": values["expires_at"], "revoked_at": None,
        }])
        with TestClient(app) as client:
            self.assertEqual(client.get(ENROLLMENT, headers=bearer(token)).status_code, 200)
            revoked = command("revoke-device", device_id)
            self.assertEqual(revoked.returncode, 0)
            self.assertEqual(client.get(ENROLLMENT, headers=bearer(token)).status_code, 401)
            self.assertEqual(command("revoke-device", uuid4().hex).returncode, 2)
        for path in self.db_path.parent.glob(self.db_path.name + "*"):
            stored = path.read_bytes()
            self.assertFalse(raw_token in stored or secret in stored, "Plaintext device credential in SQLite files")
        outputs = (listed.stdout, listed.stderr, issued.stderr, revoked.stdout, revoked.stderr)
        self.assertFalse(any(secret.decode("ascii") in output for output in outputs),
                         "Device secret in unexpected administrative output")

    def test_auth_failures_do_not_log_submitted_secrets_or_capture_text(self) -> None:
        captured = StringIO()
        logger = logging.getLogger()
        handler = logging.StreamHandler(captured)
        self.addCleanup(logger.setLevel, logger.level)
        logger.setLevel(logging.DEBUG)
        logger.addHandler(handler)
        self.addCleanup(logger.removeHandler, handler)
        private_text = secrets.token_urlsafe(32)
        with TestClient(app) as client:
            _, token = self.provision("capture")
            headers = bearer(token)
            item = memory(source="wear")
            accepted = (
                client.get(ENROLLMENT, headers=headers),
                client.post(MEMORIES, json=item, headers=headers),
                client.post(MEMORIES, json=item, headers=headers),
            )
            denied = (
                client.post(LOGIN, json={"credential": [self.owner]}, headers={"Origin": ORIGIN}),
                client.post(MEMORIES, json=memory(original_text=private_text), headers=bearer(token + "!")),
                client.post(f"{MEMORIES}/{uuid4()}/revisions", json=revision(0, private_text), headers=bearer(token)),
                client.post(MEMORIES, json=memory(original_text=private_text, source=[private_text]), headers=headers),
            )
        self.assertEqual([response.status_code for response in accepted + denied], [200, 201, 200, 422, 401, 403, 422])
        output = captured.getvalue() + "".join(response.text + str(response.headers) for response in accepted + denied)
        secret = token.rsplit(".", 1)[1]
        self.assertFalse(any(value in output for value in (self.owner, token, secret, private_text)), "Private value disclosed")

    def test_explicit_sp1_migration_preserves_rows_and_discards_legacy_sessions(self) -> None:
        item, deleted = memory(captured_at="2026-11-28T12:20:00.000000Z"), memory()
        legacy_text = "  Write down the idea.\n"
        self.db_path.parent.mkdir()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.executescript("""
                CREATE TABLE captures (id TEXT PRIMARY KEY NOT NULL, raw_text TEXT NOT NULL, text TEXT NOT NULL,
                    captured_at TEXT NOT NULL, received_at TEXT NOT NULL, source TEXT NOT NULL,
                    input_type TEXT NOT NULL, create_hash BLOB NOT NULL);
                CREATE INDEX captures_order ON captures (captured_at DESC, id ASC);
                CREATE TABLE deleted_captures (id TEXT PRIMARY KEY NOT NULL);
                CREATE TABLE sessions (token_hash BLOB PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL);
                PRAGMA user_version = 1;
            """)
            db.execute("INSERT INTO captures VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (
                item["id"], legacy_text, "edited", "2026-11-28T12:20:00.000000Z",
                "2026-11-28T12:21:00.000000Z", item["source"], "text", b"fixture-digest",
            ))
            db.execute("INSERT INTO deleted_captures VALUES (?)", (deleted["id"],))
            db.execute("INSERT INTO sessions VALUES (?, ?)", (b"fixture-session", int(time()) + 600))
        before = self.db_path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "migrate-sp1"), TestClient(app):
            self.fail("A legacy database requires explicit migration")
        self.assertEqual(before == self.db_path.read_bytes(), True)
        migrated = subprocess.run([sys.executable, "-m", "backend.admin", "--db", str(self.db_path), "migrate-sp1"],
                                  capture_output=True, text=True, check=False)
        self.assertEqual(migrated.returncode, 0)
        owner = self.storage.owner_id()
        self.storage.initialize(migrate_sp1=True)
        self.assertEqual(owner, self.storage.owner_id())
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone(), (0,))
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (7,))
            self.assertEqual(db.execute(
                "SELECT name FROM sqlite_schema WHERE name IN ('captures', 'deleted_captures', 'legacy_capture_replays')"
            ).fetchall(), [])
        with TestClient(app) as client:
            response = self.login(client)
            self.assertEqual(response.json()["owner_id"], owner)
            record = self.day(client, session_headers(response)).json()["items"][0]
            current = client.get(f"{MEMORIES}/{item['id']}", headers=session_headers(response)).json()
            self.assertEqual(record, current)
            self.assertEqual((current["original_text"], current["current_revision"]["text"]), (legacy_text, "edited"))
            self.assertEqual(current["received_at"], "2026-11-28T12:21:00.000000Z")
            # The import fingerprint covers reconstructable originals, so a canonical original-only replay matches.
            replay = client.post(MEMORIES, headers=self.device_headers, json=item)
            self.assertEqual((replay.status_code, replay.json()), (200, current))
            reviewed = client.post(MEMORIES, headers=self.device_headers, json={**item, "initial_review": {"text": "edited"}})
            self.assertEqual((reviewed.status_code, reviewed.json()), (409, {"detail": "memory_id_conflict"}))
            removed = client.post(MEMORIES, headers=self.device_headers, json=deleted)
            self.assertEqual((removed.status_code, removed.json()), (409, {"detail": "memory_deleted"}))

    def test_malformed_sp1_layout_fails_without_partial_migration(self) -> None:
        self.db_path.parent.mkdir()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.executescript("CREATE TABLE unrelated (id INTEGER); PRAGMA user_version = 1;")
        before = self.db_path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "Unexpected Daymote SP1"):
            self.storage.initialize(migrate_sp1=True)
        self.assertTrue(before == self.db_path.read_bytes())

    def test_journal_zone_is_configured_and_invalid_zone_fails_before_initialization(self) -> None:
        with patch.dict(os.environ, {"DAYMOTE_JOURNAL_ZONE": "Invalid/Daymote"}):
            with self.assertRaisesRegex(ValueError, "valid IANA"), TestClient(app):
                self.fail("An invalid journal zone must prevent startup")
        self.assertFalse(self.db_path.exists())
        with patch.dict(os.environ, {"DAYMOTE_JOURNAL_ZONE": "America/New_York"}), TestClient(app) as client:
            self.assertEqual(app.state.memories.journal_zone.key, "America/New_York")
            self.assertEqual(client.get("/health").status_code, 200)
            headers = session_headers(self.login(client))
            queried = client.get(MEMORIES + "?day=2026-11-28", headers=headers)
            self.assertEqual(queried.status_code, 200)
            self.assertEqual(queried.json()["journal_zone"], "America/New_York")

    def test_lan_provisioning_requires_explicit_private_debug_and_uses_disposable_data(self) -> None:
        for args in (["--lan-debug", "192.168.56.7"],
                     ["--lan-debug", "203.0.113.7", "--lan-provision", "capture"],
                     ["--lan-provision", "capture"]):
            stdout = StringIO()
            with patch.object(sys, "argv", ["backend.run", *args]), patch("backend.run.serve") as serve:
                with redirect_stdout(stdout), redirect_stderr(StringIO()), self.assertRaises(SystemExit) as failure:
                    run_api()
                self.assertEqual(failure.exception.code, 2)
                serve.assert_not_called()
                self.assertEqual(stdout.getvalue(), "")

        stdout, stderr = StringIO(), StringIO()
        disposable = None

        def inspect_lan(host, *, lan_debug):
            nonlocal disposable
            self.assertEqual((host, lan_debug), ("192.168.56.7", True))
            settings = Settings.from_environment()
            disposable = settings.db_path
            self.assertNotEqual(disposable, self.db_path)
            self.assertTrue(settings.secure_cookie)
            enrollment = json.loads(stdout.getvalue())
            self.assertEqual(enrollment["role"], "capture")
            self.assertTrue(0 < enrollment["expires_at"] - int(time()) <= 3600)
            credentials = bearer(enrollment["token"])
            with TestClient(app) as client:
                self.assertEqual(client.post(MEMORIES, headers=credentials, json={
                    "id": str(uuid4()), "capture_method": "text", "source": "wear",
                    "captured_at": "2026-11-28T12:20:00Z", "original_text": "Synthetic LAN capture",
                }).status_code, 201)
                self.assertEqual(client.get(MEMORIES + "?day=2026-11-28", headers=credentials).status_code, 403)
                self.assertEqual(client.get(RETIRED_CAPTURES, headers=credentials).status_code, 404)
                self.assertEqual(self.login(client).status_code, 403)

        args = ["backend.run", "--lan-debug", "192.168.56.7", "--lan-provision", "capture"]
        with patch.dict(os.environ), patch.object(sys, "argv", args), patch("backend.run.serve", side_effect=inspect_lan):
            with redirect_stdout(stdout), redirect_stderr(stderr):
                run_api()
        secret = json.loads(stdout.getvalue())["token"].rsplit(".", 1)[1]
        self.assertFalse(secret in stderr.getvalue(), "Device secret in debug stderr")
        self.assertIsNotNone(disposable)
        self.assertFalse(disposable.exists())
        self.assertFalse(self.db_path.exists())
