import os
import secrets
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.auth import Settings
from backend.main import app

ORIGIN = "http://127.0.0.1:18471"
CAPTURES = "/api/v1/captures"
LOGIN = "/api/v1/auth/login"
LOGOUT = "/api/v1/auth/logout"


def capture(**overrides):
    return {
        "id": str(uuid4()),
        "raw_text": "  Write down the idea.\n",
        "captured_at": "2026-11-28T15:20:00+03:00",
        "source": "web",
        "input_type": "text",
        **overrides,
    }


class ApiTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(directory) / "nested" / "test.sqlite3"
        self.owner = secrets.token_urlsafe(32)
        self.device = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.db_path),
            "DAYMOTE_OWNER_SECRET": self.owner,
            "DAYMOTE_DEVICE_TOKEN": self.device,
            "DAYMOTE_WEB_ORIGIN": ORIGIN,
            "DAYMOTE_SECURE_COOKIE": "false",
        }))
        self.device_headers = {"Authorization": f"Bearer {self.device}"}

    def login(self, client):
        return client.post(LOGIN, json={"credential": self.owner}, headers={"Origin": ORIGIN})

    def test_health_returns_ok_without_authentication(self) -> None:
        with TestClient(app) as client:
            response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_missing_credentials_prevent_startup(self) -> None:
        for name in ("DAYMOTE_OWNER_SECRET", "DAYMOTE_DEVICE_TOKEN"):
            with self.subTest(name=name), patch.dict(os.environ, {name: ""}):
                with self.assertRaisesRegex(RuntimeError, name), TestClient(app):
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
            "DROPI_DEVICE_TOKEN": self.device,
        }, clear=True):
            with self.assertRaisesRegex(RuntimeError, "DAYMOTE_OWNER_SECRET"):
                Settings.from_environment()
            os.environ.update(DAYMOTE_OWNER_SECRET=self.owner, DAYMOTE_DEVICE_TOKEN=self.device,
                              DAYMOTE_SECURE_COOKIE="false")
            settings = Settings.from_environment()
        self.assertEqual(settings.db_path, Path("data/daymote.sqlite3"))
        self.assertEqual(settings.web_origin, ORIGIN)
        self.assertFalse(legacy_path.exists())

    def test_capture_routes_and_logout_are_private(self) -> None:
        item = capture()
        url = f"{CAPTURES}/{item['id']}"
        with TestClient(app) as client:
            for response in (
                client.get(CAPTURES), client.post(CAPTURES, json=item),
                client.patch(url, json={"text": "edit"}), client.delete(url),
                client.post(LOGOUT, headers=self.device_headers),
                client.get(CAPTURES, headers={"Authorization": f"Bearer {self.owner}"}),
                client.get(CAPTURES, headers={"Cookie": f"daymote_session={secrets.token_urlsafe(32)}"}),
            ):
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json(), {"detail": "unauthorized"})
            self.assertEqual(client.get(CAPTURES, headers=self.device_headers).json(), [])

    def test_login_requires_origin_and_redacts_invalid_input(self) -> None:
        with TestClient(app) as client:
            for origin in (None, "https://other.example.test"):
                headers = {} if origin is None else {"Origin": origin}
                self.assertEqual(client.post(LOGIN, json={"credential": self.owner}, headers=headers).status_code, 403)
            headers = {"Origin": ORIGIN}
            self.assertEqual(client.post(LOGIN, json={"credential": self.device}, headers=headers).status_code, 401)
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
        item = capture()
        url = f"{CAPTURES}/{item['id']}"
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
            self.assertEqual(client.get(CAPTURES).status_code, 200)
            old_cookie = replay_cookie.replace("daymote_session=", "dropi_session=", 1)
            self.assertEqual(client.get(CAPTURES, headers={"Cookie": old_cookie}).status_code, 401)
            self.assertEqual(client.get(CAPTURES, headers={"Authorization": "Bearer bad"}).status_code, 401)
            self.assertEqual(client.post(CAPTURES, json=item, headers={"Origin": ORIGIN}).status_code, 403)
            self.assertEqual(client.post(CAPTURES, json=item, headers={"X-CSRF-Token": csrf}).status_code, 403)
            self.assertEqual(client.post(CAPTURES, json=item, headers=good).status_code, 201)
            self.assertEqual(client.patch(url, json={"text": "edit"}, headers=good).status_code, 200)
            self.assertEqual(client.delete(url, headers={**good, "X-CSRF-Token": "wrong"}).status_code, 403)
            self.assertEqual(client.delete(url, headers=good).status_code, 204)
            self.assertEqual(client.post(LOGOUT, headers={"Origin": ORIGIN}).status_code, 403)
            logout = client.post(LOGOUT, headers=good)
            self.assertEqual(logout.status_code, 204)
            self.assertIn("max-age=0", logout.headers["set-cookie"].lower())
            self.assertEqual(client.get(CAPTURES, headers={"Cookie": replay_cookie}).status_code, 401)

    def test_https_default_and_session_expiry(self) -> None:
        origin = "https://daymote.example.test"
        with patch.dict(os.environ, {"DAYMOTE_WEB_ORIGIN": origin}):
            del os.environ["DAYMOTE_SECURE_COOKIE"]
            with TestClient(app, base_url=origin) as client:
                with patch("backend.auth.time", return_value=100_000):
                    response = client.post(LOGIN, json={"credential": self.owner}, headers={"Origin": origin})
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("; secure", response.headers["set-cookie"].lower())
                    self.assertEqual(client.get(CAPTURES).status_code, 200)
                with patch("backend.auth.time", return_value=143_200):
                    self.assertEqual(client.get(CAPTURES).status_code, 401)

    def test_create_and_edit_preserve_raw_text_and_metadata(self) -> None:
        item = capture(raw_text=" \r\nİdea 🧠\t", text="Initial display")
        with TestClient(app) as client:
            created = client.post(CAPTURES, json=item, headers=self.device_headers)
            self.assertEqual(created.status_code, 201)
            record = created.json()
            self.assertEqual(record["captured_at"], "2026-11-28T12:20:00.000000Z")
            self.assertRegex(record["received_at"], r"T\d\d:\d\d:\d\d\.\d{6}Z$")
            self.assertEqual(record["raw_text"], item["raw_text"])
            self.assertEqual(record["text"], item["text"])
            url = f"{CAPTURES}/{item['id']}"
            edited = client.patch(url, json={"text": " Revised! "}, headers=self.device_headers)
            self.assertEqual(edited.status_code, 200)
            self.assertEqual(edited.json(), {**record, "text": " Revised! "})
            self.assertEqual(client.get(CAPTURES, headers=self.device_headers).json(), [edited.json()])

    def test_list_sorts_by_capture_time_then_uuid(self) -> None:
        items = [
            capture(id="00000000-0000-4000-8000-000000000002"),
            capture(id="00000000-0000-4000-8000-000000000001", captured_at="2026-11-28T12:20:00Z"),
            capture(captured_at="2026-11-28T12:20:00.000001Z"),
            capture(captured_at="2026-11-28T15:19:59.999999+03:00"),
        ]
        with TestClient(app) as client:
            for item in items:
                self.assertEqual(client.post(CAPTURES, json=item, headers=self.device_headers).status_code, 201)
            found = client.get(CAPTURES, headers=self.device_headers).json()
        self.assertEqual([row["id"] for row in found], [items[i]["id"] for i in (2, 1, 0, 3)])

    def test_retry_preserves_edit_and_conflicts_use_original_payload(self) -> None:
        item = capture()
        with TestClient(app) as client:
            created = client.post(CAPTURES, json=item, headers=self.device_headers).json()
            self.assertEqual(created["text"], item["raw_text"])
            url = f"{CAPTURES}/{item['id']}"
            self.assertEqual(client.patch(url, json={"text": "Edited"}, headers=self.device_headers).status_code, 200)
            equivalent = {**item, "text": item["raw_text"], "captured_at": "2026-11-28T12:20:00Z"}
            retry = client.post(CAPTURES, json=equivalent, headers=self.device_headers)
            self.assertEqual(retry.status_code, 200)
            self.assertEqual(retry.json(), {**created, "text": "Edited"})
            for change in ({"text": "Edited"}, {"raw_text": "New raw"}, {"source": "wear"}):
                conflict = client.post(CAPTURES, json={**item, **change}, headers=self.device_headers)
                self.assertEqual(conflict.status_code, 409)
                self.assertEqual(conflict.json(), {"detail": "capture_id_conflict"})
            self.assertEqual(client.get(CAPTURES, headers=self.device_headers).json(), [retry.json()])

    def test_persistence_and_id_only_tombstones_across_restart(self) -> None:
        item, survivor, early_delete = capture(), capture(), capture()
        url = f"{CAPTURES}/{item['id']}"
        with TestClient(app) as client:
            self.assertEqual(client.post(CAPTURES, json=item, headers=self.device_headers).status_code, 201)
            saved = client.post(CAPTURES, json=survivor, headers=self.device_headers).json()
            for path in (url, url, f"{CAPTURES}/{early_delete['id']}"):
                self.assertEqual(client.delete(path, headers=self.device_headers).status_code, 204)
        with TestClient(app) as client:
            self.assertEqual(client.get(CAPTURES, headers=self.device_headers).json(), [saved])
            self.assertEqual(client.patch(url, json={"text": "try"}, headers=self.device_headers).status_code, 404)
            for payload in (item, early_delete):
                retry = client.post(CAPTURES, json=payload, headers=self.device_headers)
                self.assertEqual(retry.status_code, 409)
                self.assertEqual(retry.json(), {"detail": "capture_deleted"})
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertCountEqual(db.execute("SELECT * FROM deleted_captures").fetchall(),
                                  [(item["id"],), (early_delete["id"],)])
            self.assertEqual(db.execute("SELECT id FROM captures").fetchall(), [(survivor["id"],)])
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (1,))

    def test_invalid_fields_and_oversized_requests(self) -> None:
        item = capture()
        with TestClient(app) as client:
            for change in (
                {"raw_text": " \n\t"}, {"raw_text": "x" * 10_001}, {"text": None},
                {"captured_at": "2026-11-28T12:20:00"}, {"captured_at": 0},
                {"captured_at": "0001-01-01T00:00:00+01:00"}, {"id": "invalid"},
                {"source": "unknown"}, {"input_type": "unknown"}, {"received_at": "client value"},
            ):
                with self.subTest(field=next(iter(change))):
                    response = client.post(CAPTURES, json={**item, **change}, headers=self.device_headers)
                    self.assertEqual(response.status_code, 422)
                    self.assertEqual(response.json(), {"detail": "invalid_request"})
            oversized = client.post(CAPTURES, content=b"x" * 262_145, headers=self.device_headers)
            self.assertEqual(oversized.status_code, 413)
            self.assertEqual(client.post(CAPTURES, json=item, headers=self.device_headers).status_code, 201)
            url = f"{CAPTURES}/{item['id']}"
            for field in ("id", "raw_text", "source", "captured_at", "received_at", "input_type"):
                response = client.patch(url, json={"text": "try", field: "forbidden"}, headers=self.device_headers)
                self.assertEqual(response.status_code, 422)
            self.assertEqual(client.patch(url, json={"text": " "}, headers=self.device_headers).status_code, 422)

    def test_requests_with_rejected_bodies_do_not_delete(self) -> None:
        item = capture()
        url = f"{CAPTURES}/{item['id']}"
        with TestClient(app) as client:
            self.assertEqual(client.post(CAPTURES, json=item, headers=self.device_headers).status_code, 201)
            for content, expected_status in (
                (b"{}", 400),
                (b"x" * 262_145, 413),
                (iter((b"x" * 200_000, b"x" * 100_000)), 413),
            ):
                response = client.request("DELETE", url, content=content, headers=self.device_headers)
                self.assertEqual(response.status_code, expected_status)
            self.assertEqual(len(client.get(CAPTURES, headers=self.device_headers).json()), 1)
