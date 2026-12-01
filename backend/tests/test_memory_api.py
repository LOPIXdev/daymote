import json
import os
import secrets
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from datetime import datetime
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from backend.auth import issue_device
from backend.legacy_storage import legacy_memory
from backend.main import app
from backend.memory import InitialReview, MemoryCreate, RevisionWrite
from backend.storage import Storage
from backend.time_values import utc_stamp

CONVERSION_FIXTURE = Path(__file__).resolve().parents[2] / "docs" / "contracts" / "legacy-queue-conversion.json"

API = "/api/v1/memories"
DAY = {"day": "2026-11-29"}
ORIGIN = "http://127.0.0.1:18471"
RECEIPT_KEYS = {"id", "captured_at", "received_at"}
UTC_WIRE = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$"
ORIGINAL = "  Original 🧪\r\ncombining e\u0301\t "


def payload(**fields):
    return {
        "id": str(uuid4()), "capture_method": "text", "source": "android",
        "captured_at": "2026-11-29T00:00:00+03:00", "original_text": ORIGINAL,
        **fields,
    }


class MemoryApiTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.storage = Storage(root / "api.sqlite3")
        self.owner_secret = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.storage.path), "DAYMOTE_OWNER_SECRET": self.owner_secret,
            "DAYMOTE_WEB_ORIGIN": ORIGIN, "DAYMOTE_SECURE_COOKIE": "false",
            "DAYMOTE_JOURNAL_ZONE": "Europe/Istanbul",
        }))

    def device(self, role="phone", storage=None):
        _, token = issue_device(storage or self.storage, role, 4_000_000_000)
        return {"Authorization": f"Bearer {token}"}

    def login(self, client):
        response = client.post("/api/v1/auth/login", headers={"Origin": ORIGIN}, json={"credential": self.owner_secret})
        self.assertEqual(response.status_code, 200)
        return {"Origin": ORIGIN, "X-CSRF-Token": response.json()["csrf_token"]}

    def expect(self, response, status, detail=None):
        self.assertEqual(response.status_code, status)
        self.assertEqual(response.headers.get("cache-control"), "no-store")
        if detail is not None:
            self.assertEqual(response.json(), {"detail": detail})
        if status == 204:
            self.assertEqual(response.content, b"")
            return None
        return response.json()

    def test_text_create_current_revision_read_and_lost_reply_replay_across_restart(self):
        item = payload(initial_review={"text": "Reviewed before submission"}, original_note="Original note")
        path = f"{API}/{item['id']}"
        revision_id = str(uuid4())
        with TestClient(app) as client:
            phone = self.device()
            # The request commits. Simulate the client losing this acknowledgement by reading it back separately.
            self.assertEqual(client.post(API, headers=phone, json=item).status_code, 201)
            before = self.expect(client.get(path, headers=phone), 200)
            self.assertEqual(before["id"], item["id"])
            self.assertEqual((before["captured_at"], before["capture_offset_minutes"]),
                             ("2026-11-28T21:00:00.000000Z", 180))
            self.assertRegex(before["received_at"], UTC_WIRE)
            self.assertEqual(before["original_text"], ORIGINAL)
            self.assertEqual(before["original_note"], "Original note")
            self.assertEqual((before["version"], before["current_revision"]["text"]), (1, item["initial_review"]["text"]))
            for private_field in ("owner_id", "create_hash", "storage_key"):
                self.assertNotIn(private_field, before)
            self.expect(client.post(f"{path}/revisions", headers=phone, json={
                "id": revision_id, "expected_version": 1, "text": " Later edit ", "note": "Revision note",
            }), 201)
        with TestClient(app) as client:
            read = self.expect(client.get(path, headers=phone), 200)
            equivalent = {**item, "captured_at": before["captured_at"], "capture_offset_minutes": 180}
            replay = self.expect(client.post(API, headers=phone, json=equivalent), 200)
            self.assertEqual(replay, read)
            self.assertEqual((replay["received_at"], replay["original_text"]), (before["received_at"], ORIGINAL))
            self.assertEqual(replay["current_revision"], self.expect(client.get(f"{path}/revisions/{revision_id}", headers=phone), 200))
            self.assertEqual((read["version"], read["current_revision"]["text"], read["current_revision"]["note"]),
                             (2, " Later edit ", "Revision note"))
            self.assertEqual(read["current_revision"]["source_revision_id"], before["current_revision"]["id"])
            self.assertEqual(self.expect(client.get(API, headers=phone, params=DAY), 200)["items"], [replay])
            for change in ({"original_text": "Changed"}, {"initial_review": None}, {"initial_review": {"text": "Later edit"}}):
                self.expect(client.post(API, headers=phone, json={**item, **change}), 409, "memory_id_conflict")

    def test_phone_delete_tombstones_and_capture_only_stays_denied(self):
        item = payload()
        path = f"{API}/{item['id']}"
        with TestClient(app) as client:
            phone = self.device()
            capture = self.device("capture")
            self.expect(client.post(API, json=item, headers=phone), 201)
            self.expect(client.delete(path, headers=capture), 403, "insufficient_scope")
            self.expect(client.get(path, headers=phone), 200)
            self.expect(client.request("DELETE", path, headers=phone, content=b"{}"), 400, "unexpected_request_body")
            self.expect(client.delete(path, headers=phone), 204)
            self.expect(client.delete(path, headers=phone), 204)
            self.expect(client.get(path, headers=phone), 404, "memory_not_found")
            self.expect(client.post(API, json=item, headers=phone), 409, "memory_deleted")

    def test_stale_revision_and_owner_delete_keep_id_tombstoned(self):
        item = payload()
        path = f"{API}/{item['id']}"
        draft = {"id": str(uuid4()), "expected_version": 0, "text": "Revision"}
        with TestClient(app) as client:
            phone = self.device()
            owner = self.login(client)
            self.expect(client.post(API, json=item, headers=phone), 201)
            revised = self.expect(client.post(path + "/revisions", headers=phone, json=draft), 201)
            self.assertEqual(revised["result_version"], 1)
            self.assertRegex(revised["created_at"], UTC_WIRE)
            self.expect(client.post(path + "/revisions", headers=phone, json={**draft, "id": str(uuid4())}), 409, "revision_conflict")
            self.expect(client.post(path + "/revisions", headers=phone, json={**draft, "expected_version": 1}), 409, "revision_conflict")
            self.expect(client.delete(path, headers=self.device("capture")), 403, "insufficient_scope")
            self.expect(client.request("DELETE", path, headers=owner, content=b"{}"), 400, "unexpected_request_body")
            self.expect(client.request("DELETE", path, headers=owner, content=iter((b"x" * 200_000, b"x" * 100_000))),
                        413, "request_too_large")
            self.expect(client.get(path, headers=phone), 200)
            self.expect(client.delete(path, headers=owner), 204)
            self.expect(client.delete(path, headers=owner), 204)
            self.expect(client.get(path, headers=phone), 404, "memory_not_found")
            self.expect(client.get(path + "/revisions/" + draft["id"], headers=phone), 404, "revision_not_found")
            self.expect(client.post(path + "/revisions", headers=phone, json=draft), 404, "memory_not_found")
            self.expect(client.post(API, headers=phone, json=item), 409, "memory_deleted")
            stale = payload()
            self.expect(client.delete(f"{API}/{stale['id']}", headers=owner), 204)
            self.expect(client.post(API, headers=phone, json=stale), 409, "memory_deleted")
            self.assertEqual(self.expect(client.get(API, headers=phone, params=DAY), 200)["items"], [])

    def test_capture_only_acknowledgements_and_conflicts_hide_private_content(self):
        with TestClient(app) as client:
            phone = self.device()
            owner = self.login(client)
            for source in ("wear", "ios_shortcut"):
                with self.subTest(source=source):
                    limited = self.device("capture")
                    item = payload(
                        capture_method="dictation", source=source, original_text=None,
                        transcript_segments=[" First ", " Second "], initial_review={"text": "Initial review"},
                    )
                    path = f"{API}/{item['id']}"
                    receipt = self.expect(client.post(API, headers=limited, json=item), 201)
                    self.assertEqual(set(receipt), RECEIPT_KEYS)
                    self.assertEqual(receipt["id"], item["id"])
                    draft = {"id": str(uuid4()), "expected_version": 1, "text": "Private display edit"}
                    self.expect(client.post(path + "/revisions", headers=phone, json=draft), 201)
                    owner_view = self.expect(client.get(path, headers=owner), 200)
                    self.assertEqual(owner_view["original_transcript"], "\n".join(item["transcript_segments"]))
                    self.assertEqual(owner_view["transcript_segments"], item["transcript_segments"])
                    self.assertIsNone(owner_view["original_audio_asset_id"])
                    self.assertEqual(receipt, {key: owner_view[key] for key in RECEIPT_KEYS})
                    self.assertEqual(self.expect(client.post(API, headers=limited, json=item), 200), receipt)
                    for denied in (
                        client.get(API, headers=limited, params=DAY),
                        client.get(path, headers=limited),
                        client.get(path + "/revisions/" + draft["id"], headers=limited),
                        client.post(path + "/revisions", headers=limited, json=draft),
                        client.delete(path, headers=limited),
                    ):
                        self.expect(denied, 403, "insufficient_scope")
                    conflict = client.post(API, headers=limited, json={**item, "transcript_segments": ["Different"]})
                    self.expect(conflict, 409, "memory_id_conflict")
                    self.expect(client.delete(path, headers=owner), 204)
                    deleted = client.post(API, headers=limited, json=item)
                    self.expect(deleted, 409, "memory_id_conflict")
                    self.assertEqual(deleted.content, conflict.content)

    def test_private_routes_require_authenticated_scope_and_owner_csrf(self):
        item = payload()
        path = f"{API}/{item['id']}"
        draft = {"id": str(uuid4()), "expected_version": 0, "text": "Revision"}
        with TestClient(app) as client:
            for response in (
                client.post(API, json=item), client.get(API, params=DAY), client.get(path),
                client.get(path + "/revisions/" + draft["id"]),
                client.post(path + "/revisions", json=draft), client.delete(path),
            ):
                self.expect(response, 401, "unauthorized")
            owner = self.login(client)
            self.expect(client.post(API, headers={"Origin": ORIGIN}, json=item), 403, "invalid_csrf_token")
            self.expect(client.post(API, headers={**owner, "Origin": "https://other.invalid"}, json=item), 403, "origin_not_allowed")
            self.expect(client.get(path, headers={"Authorization": "Bearer invalid"}), 401, "unauthorized")
            self.expect(client.get(API, params=DAY), 403, "invalid_csrf_token")
            self.expect(client.post(API, headers=owner, json=item), 201)

    def test_foreign_device_cannot_read_or_change_another_installation(self):
        second = Storage(self.storage.path.with_name("other.sqlite3"))
        second.initialize()
        foreign = self.device(storage=second)
        item = payload()
        path = f"{API}/{item['id']}"
        with TestClient(app) as client:
            phone = self.device()
            self.expect(client.post(API, headers=phone, json=item), 201)
            self.expect(client.get(path, headers=foreign), 401, "unauthorized")
            self.expect(client.post(API, headers=foreign, json=item), 401, "unauthorized")
        with patch.dict(os.environ, {"DAYMOTE_DB_PATH": str(second.path)}), TestClient(app) as client:
            self.expect(client.get(path, headers=phone), 401, "unauthorized")
            self.expect(client.get(path, headers=foreign), 404, "memory_not_found")
            self.expect(client.post(API, headers=foreign, json={**item, "original_text": "Second installation"}), 201)
        with TestClient(app) as client:
            self.assertEqual(self.expect(client.get(path, headers=phone), 200)["original_text"], ORIGINAL)

    def test_daily_and_inclusive_range_pagination_uses_capture_day_and_uuid(self):
        ids = [str(UUID(int=number)) for number in (1, 2, 3, 4)]
        with TestClient(app) as client:
            phone = self.device()
            for id_text, stamp in (
                (ids[1], "2026-11-29T00:00:00+03:00"),
                (ids[0], "2026-11-28T21:00:00Z"),
                (ids[2], "2026-11-29T21:00:00Z"),
                (ids[3], "2026-11-28T20:59:59.999999Z"),
            ):
                self.expect(client.post(API, headers=phone, json=payload(id=id_text, captured_at=stamp)), 201)
            first = self.expect(client.get(API, headers=phone, params={**DAY, "limit": 1}), 200)
            self.assertEqual(first["journal_zone"], "Europe/Istanbul")
            self.assertEqual((first["from_day"], first["to_day"]), ("2026-11-29", "2026-11-29"))
            self.assertEqual([row["id"] for row in first["items"]], [ids[0]])
            cursor = first["next_cursor"]
            following = self.expect(client.get(API, headers=phone, params={**DAY, "cursor": cursor}), 200)
            self.assertEqual([row["id"] for row in following["items"]], [ids[1]])
            self.assertIsNone(following["next_cursor"])
            bounds = {"from_day": "2026-11-28", "to_day": "2026-11-30", "limit": 2}
            page = self.expect(client.get(API, headers=phone, params=bounds), 200)
            self.assertEqual([row["id"] for row in page["items"]], [ids[3], ids[0]])
            later = self.expect(client.get(API, headers=phone, params={**bounds, "cursor": page["next_cursor"]}), 200)
            self.assertEqual([row["id"] for row in later["items"]], [ids[1], ids[2]])
            self.assertIsNone(later["next_cursor"])
            changed = cursor[:-1] + ("0" if cursor[-1] != "0" else "1")
            for params in ({**DAY, "cursor": changed}, {**bounds, "cursor": cursor}, {**DAY, "cursor": "invalid"}):
                self.expect(client.get(API, headers=phone, params=params), 422, "invalid_cursor")

    def test_accepted_projection_keeps_dst_order_and_original_when_a_late_capture_arrives(self):
        first, tie, repeated_hour, late = [str(UUID(int=n)) for n in range(1, 5)]
        with patch.dict(os.environ, {"DAYMOTE_JOURNAL_ZONE": "America/New_York"}), TestClient(app) as client:
            phone = self.device()
            owner = self.login(client)
            day = {"day": "2026-11-01", "limit": 1}
            for id_text, instant in ((tie, "2026-11-01T01:30:00-04:00"), (first, "2026-11-01T05:30:00Z"),
                                     (repeated_hour, "2026-11-01T01:30:00-05:00")):
                self.expect(client.post(API, headers=phone, json=payload(id=id_text, captured_at=instant)), 201)
            before = self.expect(client.get(API, headers=owner, params=day), 200)
            original = before["items"][0]
            self.assertEqual((original["id"], before["journal_zone"]), (first, "America/New_York"))
            path = f"{API}/{first}/revisions"
            account = self.storage.owner_id()
            proposal = uuid4()
            app.state.memories.write_revision(account, UUID(first), RevisionWrite(
                id=proposal, kind="ai_proposal", expected_version=0, text="Synthetic proposal fixture", provenance="fixture"))
            self.expect(client.get(f"{path}/{proposal}", headers=owner), 404, "revision_not_found")
            self.assertEqual(self.expect(client.get(API, headers=owner, params=day), 200), before)
            accepted = uuid4()
            app.state.memories.write_revision(account, UUID(first), RevisionWrite(
                id=accepted, kind="accepted", expected_version=0, proposal_id=proposal))
            after = self.expect(client.get(API, headers=owner, params=day), 200)
            ready = after["items"][0]
            self.assertEqual(ready["current_revision"], self.expect(client.get(f"{path}/{accepted}", headers=phone), 200))
            self.assertEqual((ready["current_revision"]["kind"], ready["version"]), ("accepted", 1))
            self.assertEqual({k: v for k, v in ready.items() if k not in {"version", "current_revision"}},
                             {k: v for k, v in original.items() if k not in {"version", "current_revision"}})
            self.assertEqual(after["next_cursor"], before["next_cursor"])
            second = self.expect(client.get(API, headers=owner, params={**day, "cursor": after["next_cursor"]}), 200)
            third = self.expect(client.get(API, headers=owner, params={**day, "cursor": second["next_cursor"]}), 200)
            self.assertEqual([second["items"][0]["id"], third["items"][0]["id"]], [tie, repeated_hour])
            self.expect(client.post(API, headers=phone, json=payload(id=late, captured_at="2026-11-01T04:00:00Z")), 201)
            refreshed = self.expect(client.get(API, headers=owner, params={**day, "limit": 4}), 200)
            self.assertEqual([item["id"] for item in refreshed["items"]], [late, first, tie, repeated_hour])
            self.assertEqual(refreshed["items"][1], ready)

    def test_invalid_payload_path_query_and_limits_are_redacted(self):
        with TestClient(app) as client:
            phone = self.device()
            altered = payload()
            for change in (
                {"id": "invalid"}, {"owner_id": "private fixture"}, {"original_text": "  "},
                {"original_text": "\ud800"}, {"captured_at": "2026-11-29T00:00:00"},
                {"capture_offset_minutes": 60}, {"initial_review": {}},
            ):
                response = client.post(API, content=json.dumps({**altered, **change}), headers={**phone, "Content-Type": "application/json"})
                self.expect(response, 422, "invalid_request")
            self.expect(client.post(API, content=b"{", headers={**phone, "Content-Type": "application/json"}), 422, "invalid_request")
            self.expect(client.post(API, content=b'{"original_text":"\xff"}',
                                    headers={**phone, "Content-Type": "application/json"}), 422, "invalid_request")
            self.expect(client.post(API, content=b"{}", headers={**phone, "Content-Type": "text/plain"}), 415, "unsupported_media_type")
            self.expect(client.post(API, content=b" " * 262_145, headers={**phone, "Content-Type": "application/json"}),
                        413, "request_too_large")
            self.expect(client.get(API + "/not-a-uuid", headers=phone), 422, "invalid_request")
            self.expect(client.get(f"{API}/{altered['id']}/revisions/invalid", headers=phone), 422, "invalid_request")
            self.expect(client.post(f"{API}/{altered['id']}/revisions", headers=phone, json={
                "id": str(uuid4()), "expected_version": 0, "kind": "ai_proposal", "text": "Denied",
            }), 422, "invalid_request")
            for params in (
                {}, {"day": "2026-02-30"}, {"day": "2026-11-29", "from_day": "2026-11-29"},
                {"from_day": "2026-11-30", "to_day": "2026-11-29"},
                {"from_day": "2026-01-01", "to_day": "2026-02-01"}, {**DAY, "limit": 0},
                {**DAY, "limit": 101}, {**DAY, "owner_id": "foreign"},
            ):
                self.expect(client.get(API, headers=phone, params=params), 422, "invalid_request")
            self.assertEqual(self.expect(client.get(API, headers=phone, params=DAY), 200)["items"], [])

    def test_media_manifest_declares_a_pending_memory_that_is_not_public(self):
        asset = {"id": str(uuid4()), "kind": "image", "display_filename": "fixture.png",
                 "mime_type": "image/png", "size_bytes": 4, "sha256": "a" * 64}
        item = payload(capture_method="media_import", original_text=None, assets=[asset])
        path = f"{API}/{item['id']}"
        with TestClient(app) as client:
            phone = self.device()
            owner = self.login(client)
            self.expect(client.post(API, headers=phone, json={**item, "assets": []}), 422, "invalid_request")
            self.expect(client.post(API, headers=phone, json={**item, "assets": [{**asset, "size_bytes": 15 * 2**20 + 1}]}),
                        422, "media_limit_exceeded")
            self.expect(client.post(API, headers=phone, json={**item, "initial_review": {"text": "Not allowed"}}),
                        422, "invalid_request")
            self.assertIsNone(app.state.memories.get_memory(self.storage.owner_id(), UUID(item["id"]), include_pending=True))
            declared = self.expect(client.post(API, headers=phone, json=item), 201)
            self.assertEqual((declared["id"], declared["state"]), (item["id"], "pending"))
            self.assertEqual(declared["assets"], [{"id": asset["id"], "state": "pending", "failure": None,
                                                   "size_bytes": 4, "sha256": "a" * 64}])
            self.assertEqual(self.expect(client.post(API, headers=phone, json=item), 200), declared)
            self.expect(client.get(path, headers=phone), 404, "memory_not_found")
            self.assertEqual(self.expect(client.get(API, headers=phone, params=DAY), 200)["items"], [])
            self.expect(client.delete(path, headers=owner), 204)
            self.assertEqual(app.state.memories.create_memory(self.storage.owner_id(), MemoryCreate.model_validate(item)),
                             ("memory_deleted", None))

    def test_converted_legacy_queue_rows_replay_bridge_receipts_and_flag_import_conflicts(self):
        fixture = json.loads(CONVERSION_FIXTURE.read_text(encoding="utf-8"))
        with TestClient(app) as client:
            phone, capture = self.device(), self.device("capture")
            owner_id = self.storage.owner_id()
            store = app.state.memories
            for case in fixture["valid"]:
                with self.subTest(case=case["name"]):
                    legacy = case["legacy"]
                    fields = {**legacy, "captured_at": utc_stamp(datetime.fromisoformat(legacy["captured_at"]))}
                    review = legacy.get("text")
                    review = InitialReview(text=review) if review is not None and review != legacy["raw_text"] else None
                    # SP2.3 bridge creates used exactly this canonical fingerprint before an acknowledgement was lost.
                    result, first = store.create_memory(owner_id, legacy_memory(fields), review=review)
                    self.assertEqual(result, "created")
                    replay = self.expect(client.post(API, headers=phone, json=case["canonical"]), 200)
                    self.assertEqual((replay["id"], replay["received_at"], replay["version"]),
                                     (first["id"], first["received_at"], first["version"]))
                    self.assertEqual(replay["original_text"], case["canonical"].get("original_text"))
                    self.assertEqual(replay["original_transcript"], case["canonical"].get("original_transcript"))
                    receipt = self.expect(client.post(API, headers=capture, json=case["canonical"]), 200)
                    self.assertEqual(receipt, {key: replay[key] for key in RECEIPT_KEYS})
            # A pre-SP2.3 import fingerprints only reconstructable originals. A reviewed queue row conflicts
            # and stays with the client for explicit recovery instead of being acknowledged.
            reviewed = next(case for case in fixture["valid"] if "initial_review" in case["canonical"])
            imported = {**reviewed["canonical"], "id": str(uuid4())}
            store.create_memory(owner_id, MemoryCreate.model_validate({
                key: value for key, value in imported.items() if key != "initial_review"
            }))
            self.expect(client.post(API, headers=phone, json=imported), 409, "memory_id_conflict")
            self.expect(client.post(API, headers=capture, json=imported), 409, "memory_id_conflict")
            for case in fixture["invalid"]:
                self.expect(client.post(API, headers=phone, json=case["legacy"]), 422, "invalid_request")
