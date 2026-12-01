import http.client
import json
import os
import secrets
import socket
import threading
import time
import unittest
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import uvicorn
from fastapi.testclient import TestClient

from backend.auth import issue_device
from backend.main import app
from backend.media_policy import default_media_root
from backend.tests.test_media_storage import JPEG, MP3, MP4, PNG, WEBM

ORIGIN = "http://127.0.0.1:18471"
API = "/api/v1/memories"
# Synthetic signature-valid payloads. The video exceeds the 256 KiB JSON body limit on purpose.
PHOTO = PNG + secrets.token_bytes(20_000)
AUDIO = MP3 + secrets.token_bytes(64_000)
VIDEO = MP4 + secrets.token_bytes(300_000)
CLIP = WEBM + secrets.token_bytes(40_000)
SVG = (b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>" + bytes(len(PNG)))[:len(PNG)]


def asset(data: bytes, kind="image", mime="image/png", name="Photo \"one\"; ü.png") -> dict:
    return {"id": str(uuid4()), "kind": kind, "display_filename": name, "mime_type": mime,
            "size_bytes": len(data), "sha256": sha256(data).hexdigest()}


def declaration(*assets: dict, source="android") -> dict:
    return {"id": str(uuid4()), "capture_method": "media_import", "source": source,
            "captured_at": "2026-12-01T09:00:00Z", "assets": list(assets)}


def content(memory: dict, item: dict) -> str:
    return f"{API}/{memory['id']}/assets/{item['id']}/content"


class MediaApiBase(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.db_path = self.directory / "media-api.sqlite3"
        self.owner_secret = secrets.token_urlsafe(32)
        self.enterContext(patch.dict(os.environ, {
            "DAYMOTE_DB_PATH": str(self.db_path), "DAYMOTE_OWNER_SECRET": self.owner_secret,
            "DAYMOTE_MEDIA_ROOT": str(default_media_root(self.db_path)),
            "DAYMOTE_WEB_ORIGIN": ORIGIN, "DAYMOTE_SECURE_COOKIE": "false",
        }))

    def device(self, role="phone") -> tuple[str, dict]:
        device_id, token = issue_device(app.state.storage, role, 4_000_000_000)
        return device_id, {"Authorization": f"Bearer {token}"}

    def objects(self) -> list[Path]:
        return [path for path in (default_media_root(self.db_path) / "objects").rglob("*") if path.is_file()]


class MediaApiTest(MediaApiBase):
    def put(self, client, memory, item, data, headers, mime=None, **extra):
        return client.put(content(memory, item), content=data,
                          headers={**headers, "Content-Type": mime or item["mime_type"], **extra})

    def expect(self, response, status, detail=None):
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(response.headers.get("cache-control"), "no-store")
        if detail is not None:
            self.assertEqual(response.json(), {"detail": detail})
        return response

    def login(self, client) -> dict:
        response = client.post("/api/v1/auth/login", headers={"Origin": ORIGIN}, json={"credential": self.owner_secret})
        return {"Origin": ORIGIN, "X-CSRF-Token": response.json()["csrf_token"]}

    def test_journal_revision_needs_ready_assets_and_preserves_mixed_original_bytes(self):
        photo, audio = asset(PHOTO), asset(AUDIO, "audio", "audio/mpeg", "tone.mp3")
        memory = declaration(photo, audio)
        url = f"{API}/{memory['id']}"
        write = {"id": str(uuid4()), "expected_version": 0, "note": " Reviewed media note \n"}
        with TestClient(app) as client:
            _, phone = self.device()
            _, capture = self.device("capture")
            owner = self.login(client)
            self.expect(client.post(API, headers=phone, json=memory), 201)
            self.expect(self.put(client, memory, photo, PHOTO, phone), 201)
            self.expect(self.put(client, memory, audio, AUDIO[:-1], phone), 422, "size_mismatch")
            self.expect(client.post(url + "/revisions", headers=owner, json=write), 404, "memory_not_found")
            self.expect(client.post(url + "/finalize", headers=phone), 409, "media_incomplete")
            self.assertEqual(self.expect(client.get(API, headers=owner, params={"day": "2026-12-01"}), 200).json()["items"], [])
            self.expect(self.put(client, memory, audio, AUDIO, phone), 201)
            self.expect(client.post(url + "/finalize", headers=phone), 200)
            before = self.expect(client.get(url, headers=owner), 200).json()
            revision = self.expect(client.post(url + "/revisions", headers=owner, json=write), 201).json()
            after = self.expect(client.get(url, headers=phone), 200).json()
            self.assertEqual(after.pop("current_revision"), revision)
            self.assertEqual(after.pop("version"), 1)
            self.assertIsNone(before.pop("current_revision"))
            self.assertEqual(before.pop("version"), 0)
            self.assertEqual(after, before)
            self.assertIsNone(revision["text"])
            self.assertEqual(revision["note"], write["note"])
            for item, body in ((photo, PHOTO), (audio, AUDIO)):
                full = self.expect(client.get(content(memory, item), headers=phone), 200)
                self.assertEqual(full.content, body)
                ranged = self.expect(client.get(content(memory, item), headers={**owner, "Range": "bytes=0-7"}), 206)
                self.assertEqual(ranged.content, body[:8])
                self.expect(client.get(content(memory, item), headers=capture), 403, "insufficient_scope")
            self.expect(client.post(url + "/revisions", headers=capture, json=write), 403, "insufficient_scope")
            self.expect(client.post(url + "/revisions", headers=owner, json=write), 409, "revision_conflict")
            self.expect(client.delete(url, headers=owner), 204)
            self.expect(client.get(url + "/revisions/" + write["id"], headers=owner), 404, "revision_not_found")
            self.expect(client.post(url + "/revisions", headers=owner, json=write), 404, "memory_not_found")

    def test_finalize_refuses_to_acknowledge_missing_or_corrupt_ready_originals(self) -> None:
        image = asset(PHOTO)
        memory = declaration(image)
        finalize_path = f"{API}/{memory['id']}/finalize"
        with TestClient(app) as client:
            _, phone = self.device()
            self.expect(client.post(API, json=memory, headers=phone), 201)
            self.expect(self.put(client, memory, image, PHOTO, phone), 201)
            self.expect(client.post(finalize_path, headers=phone), 200)
            saved = self.objects()[0]
            url = content(memory, image)
            for damage in ("same-size corruption", "missing"):
                with self.subTest(damage=damage):
                    if damage == "missing":
                        saved.unlink()
                    else:
                        saved.write_bytes(PHOTO[:-1] + bytes([PHOTO[-1] ^ 1]))
                    self.expect(client.get(url, headers=phone), 500, "original_unavailable")
                    self.expect(client.get(url, headers={**phone, "Range": "bytes=0-7"}), 500, "original_unavailable")
                    self.assertEqual(self.expect(client.head(url, headers=phone), 500).content, b"")
                    self.expect(self.put(client, memory, image, PHOTO, phone), 500, "original_unavailable")
                    self.expect(client.post(finalize_path, headers=phone), 500, "original_unavailable")
            saved.write_bytes(PHOTO)
            self.expect(client.post(finalize_path, headers=phone), 200)

    def test_photo_audio_video_round_trip_with_verified_receipts_and_lost_reply_replay(self) -> None:
        photo, audio, video = asset(PHOTO), asset(AUDIO, "audio", "audio/mpeg", "voice.mp3"), asset(VIDEO, "video", "video/mp4", "clip.mp4")
        memory = declaration(photo, audio, video)
        with TestClient(app) as client:
            _, phone = self.device()
            declared = self.expect(client.post(API, headers=phone, json=memory), 201).json()
            self.assertEqual((declared["state"], [a["state"] for a in declared["assets"]]), ("pending", ["pending"] * 3))
            self.expect(client.get(f"{API}/{memory['id']}", headers=phone), 404, "memory_not_found")
            self.assertEqual(client.get(API, headers=phone, params={"day": "2026-12-01"}).json()["items"], [])
            self.expect(client.post(f"{API}/{memory['id']}/finalize", headers=phone), 409, "media_incomplete")

            first = self.expect(self.put(client, memory, photo, PHOTO, phone), 201).json()
            self.assertEqual(first, {"memory_id": memory["id"], "asset_id": photo["id"], "state": "ready",
                                     "size_bytes": len(PHOTO), "sha256": sha256(PHOTO).hexdigest(), "memory_state": "pending"})
            self.expect(client.get(content(memory, photo), headers=phone), 404, "asset_not_found")
            status = self.expect(client.get(f"{API}/{memory['id']}/status", headers=phone), 200).json()
            self.assertEqual({a["id"]: a["state"] for a in status["assets"]}, {photo["id"]: "ready", audio["id"]: "pending", video["id"]: "pending"})
            self.expect(self.put(client, memory, audio, AUDIO, phone), 201)
            last = self.expect(self.put(client, memory, video, VIDEO, phone), 201).json()
            self.assertEqual(last["memory_state"], "ready")
            # The reply was lost: the identical bytes replay to the same verified receipt.
            self.assertEqual(self.expect(self.put(client, memory, video, VIDEO, phone), 200).json(), last)
            receipt = self.expect(client.post(f"{API}/{memory['id']}/finalize", headers=phone), 200).json()
            self.assertEqual(receipt["state"], "ready")
            self.assertEqual({a["id"]: (a["state"], a["size_bytes"], a["sha256"]) for a in receipt["assets"]},
                             {item["id"]: ("ready", item["size_bytes"], item["sha256"]) for item in (photo, audio, video)})
            self.assertEqual(self.expect(client.post(f"{API}/{memory['id']}/finalize", headers=phone), 200).json(), receipt)
            record = self.expect(client.get(f"{API}/{memory['id']}", headers=phone), 200).json()
            self.assertEqual([a["state"] for a in record["assets"]], ["ready"] * 3)
            self.assertEqual(self.expect(client.post(API, headers=phone, json=memory), 200).json(), record)
            keys = [a["storage_key"] for a in app.state.memories.get_assets(app.state.storage.owner_id(), UUID(memory["id"]))]
            for item, data in ((photo, PHOTO), (audio, AUDIO), (video, VIDEO)):
                response = self.expect(client.get(content(memory, item), headers=phone), 200)
                self.assertTrue(response.content == data, item["mime_type"])
                headers = response.headers
                self.assertEqual((headers["content-type"], headers["content-length"], headers["accept-ranges"]),
                                 (item["mime_type"], str(len(data)), "bytes"))
                self.assertEqual(headers["x-content-type-options"], "nosniff")
                self.assertIn("sandbox", headers["content-security-policy"])
                exposed = str(headers)
                self.assertFalse(any(key in exposed for key in keys) or str(self.directory) in exposed)
            disposition = client.get(content(memory, photo), headers=phone).headers["content-disposition"]
            self.assertEqual(disposition, "inline; filename=\"Photo _one__ _.png\"; filename*=UTF-8''Photo%20%22one%22%3B%20%C3%BC.png")
            for body in (declared, first, status, receipt, record):
                self.assertFalse(any(key in json.dumps(body) for key in keys))

    def test_single_byte_ranges_and_head(self) -> None:
        video = asset(VIDEO, "video", "video/mp4", "clip.mp4")
        memory = declaration(video)
        size = len(VIDEO)
        with TestClient(app) as client:
            _, phone = self.device()
            client.post(API, headers=phone, json=memory)
            self.put(client, memory, video, VIDEO, phone)
            url = content(memory, video)
            for header, start, end in (("bytes=0-99", 0, 99), ("bytes=100-", 100, size - 1), ("bytes=-50", size - 50, size - 1),
                                       ("bytes=10-999999999", 10, size - 1), ("bytes=-999999999", 0, size - 1), ("bytes=7-7", 7, 7)):
                response = self.expect(client.get(url, headers={**phone, "Range": header}), 206)
                self.assertEqual(response.headers["content-range"], f"bytes {start}-{end}/{size}")
                self.assertEqual(response.headers["content-length"], str(end - start + 1))
                self.assertTrue(response.content == VIDEO[start:end + 1], header)
            for header in (f"bytes={size}-", "bytes=50-10", "bytes=0-1,5-6", "bytes=abc", "bytes=-0", "bytes=-", "bytes=1-2-3"):
                response = self.expect(client.get(url, headers={**phone, "Range": header}), 416)
                self.assertEqual((response.headers["content-range"], response.content), (f"bytes */{size}", b""))
            self.assertTrue(self.expect(client.get(url, headers={**phone, "Range": "items=0-1"}), 200).content == VIDEO)
            head = self.expect(client.head(url, headers=phone), 200)
            self.assertEqual((head.headers["content-length"], head.content), (str(size), b""))
            ranged = self.expect(client.head(url, headers={**phone, "Range": "bytes=0-9"}), 206)
            self.assertEqual((ranged.headers["content-range"], ranged.headers["content-length"]), (f"bytes 0-9/{size}", "10"))

    def test_rejected_uploads_keep_the_memory_pending_and_retry_cleanly(self) -> None:
        photo, other = asset(PHOTO), asset(JPEG, mime="image/jpeg", name="other.jpg")
        memory, unrelated = declaration(photo), declaration(other)
        with TestClient(app) as client:
            _, phone = self.device()
            client.post(API, headers=phone, json=memory)
            client.post(API, headers=phone, json=unrelated)
            status = lambda: client.get(f"{API}/{memory['id']}/status", headers=phone).json()["assets"][0]
            self.expect(client.put(content(memory, photo), content=PHOTO, headers=phone), 415, "unsupported_media_type")
            self.expect(self.put(client, memory, photo, PHOTO, phone, mime="image/jpeg"), 415, "unsupported_media_type")
            self.expect(self.put(client, memory, photo, PHOTO + b"x", phone), 422, "size_mismatch")
            self.assertEqual(status()["state"], "pending")  # framing claims are checked before any attempt exists
            self.expect(client.put(f"{API}/{memory['id']}/assets/not-a-uuid/content", content=PHOTO,
                                   headers={**phone, "Content-Type": "image/png"}), 422, "invalid_request")
            self.expect(client.put(f"{API}/{memory['id']}/assets/{other['id']}/content", content=JPEG,
                                   headers={**phone, "Content-Type": "image/jpeg"}), 404, "asset_not_found")
            self.expect(client.put(f"{API}/{memory['id']}/assets/{uuid4()}/content", content=PHOTO,
                                   headers={**phone, "Content-Type": "image/png"}), 404, "asset_not_found")
            # Chunked bodies carry no Content-Length; the service enforces the actual bytes.
            for chunks, detail, failure in (
                ([PHOTO, b"extra" * 1000], "size_mismatch", "size_mismatch"), ([PHOTO[:-10]], "size_mismatch", "size_mismatch"),
                ([PHOTO[:-1] + b"!"], "digest_mismatch", "digest_mismatch"),
            ):
                self.expect(client.put(content(memory, photo), content=iter(chunks), headers={**phone, "Content-Type": "image/png"}), 422, detail)
                self.assertEqual((status()["state"], status()["failure"]), ("failed", failure))
            svg = asset(SVG, name="fake.png")
            disguised = declaration(svg)
            client.post(API, headers=phone, json=disguised)
            self.expect(self.put(client, disguised, svg, SVG, phone), 415, "type_mismatch")
            with patch("backend.media_storage.os.replace", side_effect=OSError(5, "I/O error")):
                self.expect(self.put(client, memory, photo, PHOTO, phone), 503, "write_failed")
            self.assertEqual((status()["state"], status()["failure"]), ("failed", "write_failed"))
            self.expect(client.get(f"{API}/{memory['id']}", headers=phone), 404, "memory_not_found")
            self.assertEqual(self.objects(), [])
            with patch("backend.media_storage.shutil.disk_usage", return_value=SimpleNamespace(free=1)):
                self.expect(self.put(client, memory, photo, PHOTO, phone), 507, "insufficient_storage")
            self.expect(self.put(client, memory, photo, PHOTO, phone), 201)
            self.expect(self.put(client, memory, photo, PHOTO[:-1] + b"!", phone), 409, "asset_conflict")
            self.expect(self.put(client, memory, photo, PHOTO + b"!", phone), 409, "asset_conflict")
            self.assertTrue(client.get(content(memory, photo), headers=phone).content == PHOTO)

            small = replace(app.state.media.policy, kind_limits={"image": 4096, "audio": 4096, "video": 8192},
                            staging_quota_bytes=8192, quota_bytes=len(PHOTO) + 8192, max_bytes_per_memory=8192)
            with patch.object(app.state.media, "policy", small):
                photos = [asset(PNG + bytes(4000 - len(PNG)), name=f"{n}.png") for n in range(3)]
                memories = [declaration(item) for item in photos]
                for item, record in zip(photos, memories):
                    client.post(API, headers=phone, json=record)
                for item, record in zip(photos[:2], memories[:2]):
                    self.expect(self.put(client, record, item, PNG + bytes(4000 - len(PNG)), phone), 201)
                self.expect(self.put(client, memories[2], photos[2], PNG + bytes(4000 - len(PNG)), phone), 507, "quota_exceeded")
                self.expect(client.post(API, headers=phone, json=declaration(asset(PHOTO))), 422, "media_limit_exceeded")

    def test_authorization_binds_pending_uploads_to_the_declaring_principal(self) -> None:
        own, second = asset(PHOTO), asset(AUDIO, "audio", "audio/mpeg", "voice.mp3")
        capture_memory = declaration(own, second, source="wear")
        phone_item = asset(JPEG, mime="image/jpeg", name="phone.jpg")
        phone_memory = declaration(phone_item)
        owner_item = asset(CLIP, "video", "video/webm", "owner.webm")
        owner_memory = declaration(owner_item, source="web")
        anonymous = {}
        with TestClient(app) as client:
            capture_id, capture = self.device("capture")
            _, other_capture = self.device("capture")
            _, phone = self.device()
            for method, url in (("PUT", content(capture_memory, own)), ("GET", content(capture_memory, own)),
                                ("HEAD", content(capture_memory, own)), ("GET", f"{API}/{capture_memory['id']}/status"),
                                ("POST", f"{API}/{capture_memory['id']}/finalize")):
                response = client.request(method, url, headers={**anonymous, "Content-Type": "image/png"}, content=b"" if method != "PUT" else PHOTO)
                self.assertEqual(response.status_code, 401, (method, url))
            owner = self.login(client)  # after the anonymous checks, which must not carry a session cookie

            declared = self.expect(client.post(API, headers=capture, json=capture_memory), 201).json()
            self.assertEqual(set(declared), {"id", "captured_at", "received_at", "state", "assets"})
            self.expect(client.post(API, headers=phone, json=phone_memory), 201)
            self.expect(client.post(API, headers=owner, json=owner_memory), 201)

            # Known memory and asset IDs give an unrelated capture device nothing.
            self.expect(self.put(client, capture_memory, own, PHOTO, other_capture), 404, "asset_not_found")
            self.expect(client.get(f"{API}/{capture_memory['id']}/status", headers=other_capture), 404, "memory_not_found")
            self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=other_capture), 404, "memory_not_found")
            self.expect(self.put(client, phone_memory, phone_item, JPEG, capture), 404, "asset_not_found")
            self.expect(self.put(client, owner_memory, owner_item, CLIP, capture), 404, "asset_not_found")
            self.expect(self.put(client, capture_memory, own, PHOTO, phone), 403, "upload_not_authorized")
            self.expect(client.get(f"{API}/{capture_memory['id']}/status", headers=phone), 403, "upload_not_authorized")
            self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=phone), 403, "upload_not_authorized")
            self.expect(client.post(API, headers=other_capture, json=capture_memory), 403, "upload_not_authorized")
            self.expect(client.post(API, headers=phone, json=capture_memory), 403, "upload_not_authorized")
            self.expect(client.post(API, headers=owner, json=capture_memory), 200)
            self.expect(client.post(API, headers=other_capture, json=owner_memory), 403, "upload_not_authorized")

            self.expect(self.put(client, capture_memory, own, PHOTO, capture), 201)
            self.expect(client.get(f"{API}/{capture_memory['id']}/status", headers=capture), 200)
            self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=capture), 409, "media_incomplete")

            # Revocation stops the device; a re-enrolled device must replay the exact declaration to continue.
            self.assertTrue(app.state.storage.revoke_device(capture_id, int(time.time())))
            self.expect(self.put(client, capture_memory, second, AUDIO, capture), 401, "unauthorized")
            replacement_id, replacement = self.device("capture")
            self.expect(client.post(API, headers=phone, json=capture_memory), 403, "upload_not_authorized")
            self.expect(self.put(client, capture_memory, second, AUDIO, replacement), 404, "asset_not_found")
            altered = {**capture_memory, "assets": [own, {**second, "sha256": "0" * 64}]}
            self.expect(client.post(API, headers=replacement, json=altered), 409, "memory_id_conflict")
            self.expect(self.put(client, capture_memory, second, AUDIO, replacement), 404, "asset_not_found")
            self.assertEqual(self.expect(client.post(API, headers=replacement, json=capture_memory), 200).json()["state"], "pending")
            self.expect(self.put(client, capture_memory, second, AUDIO, replacement), 201)
            done = self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=replacement), 200).json()
            self.assertEqual(set(done), {"id", "captured_at", "received_at", "state", "assets"})
            self.assertEqual(self.expect(client.post(API, headers=replacement, json=capture_memory), 200).json(), done)
            for headers in (replacement, other_capture):
                for extra in ({}, {"Range": "bytes=0-9"}):
                    self.expect(client.get(content(capture_memory, own), headers={**headers, **extra}), 403, "insufficient_scope")
                self.expect(client.head(content(capture_memory, own), headers=headers), 403)
            self.expect(client.get(f"{API}/{capture_memory['id']}", headers=replacement), 403, "insufficient_scope")
            self.assertTrue(app.state.storage.revoke_device(replacement_id, int(time.time())))
            _, renewed = self.device("capture")
            self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=renewed), 404, "memory_not_found")
            self.assertEqual(self.expect(client.post(API, headers=renewed, json=capture_memory), 200).json(), done)
            self.assertEqual(self.expect(client.post(f"{API}/{capture_memory['id']}/finalize", headers=renewed), 200).json(), done)

            self.assertTrue(self.expect(client.get(content(capture_memory, own), headers=phone), 200).content == PHOTO)
            self.expect(client.get(content(capture_memory, own)), 403, "invalid_csrf_token")
            self.assertTrue(self.expect(client.get(content(capture_memory, own), headers={"X-CSRF-Token": owner["X-CSRF-Token"]}), 200).content == PHOTO)
            self.expect(client.put(content(owner_memory, owner_item), content=CLIP, headers={"X-CSRF-Token": owner["X-CSRF-Token"], "Content-Type": "video/webm"}),
                        403, "origin_not_allowed")
            # The owner session may complete any pending memory of the installation.
            self.expect(self.put(client, phone_memory, phone_item, JPEG, owner), 201)
            self.expect(self.put(client, owner_memory, owner_item, CLIP, owner), 201)

            other_db = self.directory / "foreign.sqlite3"
            from backend.storage import Storage
            foreign_storage = Storage(other_db)
            foreign_storage.initialize()
            _, foreign_token = issue_device(foreign_storage, "phone", 4_000_000_000)
            self.expect(client.get(content(capture_memory, own), headers={"Authorization": f"Bearer {foreign_token}"}), 401, "unauthorized")

    def test_deletion_cancels_pending_uploads_and_retrieval_after_delete(self) -> None:
        photo, audio = asset(PHOTO), asset(AUDIO, "audio", "audio/mpeg", "voice.mp3")
        ready, pending = declaration(photo), declaration(audio)
        with TestClient(app) as client:
            _, phone = self.device()
            owner = self.login(client)
            client.post(API, headers=phone, json=ready)
            client.post(API, headers=phone, json=pending)
            self.put(client, ready, photo, PHOTO, phone)
            self.put(client, pending, audio, AUDIO[:-1] + b"!", phone)
            self.assertEqual(len(self.objects()), 1)
            _, capture = self.device("capture")
            self.expect(client.delete(f"{API}/{ready['id']}", headers=capture), 403, "insufficient_scope")
            self.assertEqual(len(self.objects()), 1)
            # The phone holds the delete grant; the owner session deletes the other memory.
            self.expect(client.delete(f"{API}/{ready['id']}", headers=phone), 204)
            self.expect(client.delete(f"{API}/{pending['id']}", headers=owner), 204)
            self.assertEqual(self.objects(), [])
            self.expect(client.get(content(ready, photo), headers=phone), 404, "asset_not_found")
            self.expect(client.head(content(ready, photo), headers=phone), 404)
            self.expect(client.get(f"{API}/{ready['id']}/status", headers=phone), 404, "memory_not_found")
            self.expect(self.put(client, pending, audio, AUDIO, phone), 404, "asset_not_found")
            self.expect(client.post(API, headers=phone, json=pending), 409, "memory_deleted")
            self.assertEqual(self.objects(), [])


class LiveServer:
    """A real uvicorn server on a free loopback port, serving the application in this process."""

    def __init__(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error", access_log=False))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self) -> "LiveServer":
        self.thread.start()
        deadline = time.monotonic() + 15
        while not self.server.started:
            if time.monotonic() > deadline or not self.thread.is_alive():
                raise RuntimeError("Live test server did not start.")
            time.sleep(0.02)
        return self

    def __exit__(self, *_exc) -> None:
        self.server.should_exit = True
        self.thread.join(15)

    def call(self, method: str, path: str, headers: dict | None = None, body: bytes | None = None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def open(self, method: str, path: str, headers: dict) -> socket.socket:
        """Send only the request head and return the socket for a manually streamed body."""
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=15)
        head = f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n"
        sock.sendall(head.encode("latin-1"))
        return sock


def read_response(sock: socket.socket) -> tuple[int, bytes]:
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(65536)
        if not chunk:
            break
        data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    status = int(head.split(b" ", 2)[1])
    length = next((int(line.split(b":", 1)[1]) for line in head.split(b"\r\n") if line.lower().startswith(b"content-length:")), 0)
    while len(body) < length:
        chunk = sock.recv(65536)
        if not chunk:
            break
        body += chunk
    return status, body


def chunked(*parts: bytes) -> bytes:
    return b"".join(f"{len(part):x}\r\n".encode() + part + b"\r\n" for part in parts) + b"0\r\n\r\n"


class LiveMediaHttpTest(MediaApiBase):
    def wait_for(self, live, path, headers, state, asset_id=None) -> None:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            status, _, body = live.call("GET", path, headers)
            if status == 200:
                assets = json.loads(body)["assets"]
                if asset_id is None:
                    assets = assets[:1]
                if any((asset_id is None or row["id"] == asset_id) and row["state"] == state for row in assets):
                    return
            time.sleep(0.02)
        self.fail(f"Asset never reached {state}")

    def test_phase_journey_stream_retry_finalize_order_and_delete(self) -> None:
        fixtures = Path(__file__).with_name("fixtures") / "sp34"
        inputs = [(kind, mime, name, (fixtures / name).read_bytes()) for kind, mime, name in (
            ("image", "image/png", "photo.png"), ("audio", "audio/wav", "tone.wav"),
            ("video", "video/mp4", "clip.mp4"),
        )]
        declaration_items = [asset(data, kind, mime, name) for kind, mime, name, data in inputs]
        media = declaration(*declaration_items)
        media["captured_at"] = "2026-11-29T09:08:00.123456Z"
        text = {"id": str(uuid4()), "captured_at": "2026-11-29T09:10:00.654321Z",
                "source": "web", "capture_method": "text", "original_text": "Synthetic phase fixture"}
        during = {**text, "id": str(uuid4()), "captured_at": "2026-11-29T09:09:00.654321Z"}
        with LiveServer() as live:
            device_id, phone = self.device()
            _, separate = self.device("capture")
            cookie, csrf = live_login(live, self.owner_secret)
            owner = {"Origin": ORIGIN, "X-CSRF-Token": csrf, "Cookie": cookie}

            def post(payload, auth):
                return live.call("POST", API, {**auth, "Content-Type": "application/json"}, json.dumps(payload).encode())

            def stream(item, data, *, read=True):
                with live.open("PUT", content(media, item), {
                    **phone, "Content-Type": item["mime_type"], "Transfer-Encoding": "chunked",
                }) as connection:
                    connection.sendall(chunked(*(data[index:index+257] for index in range(0, len(data), 257))))
                    if read:
                        status, body = read_response(connection)
                        self.assertEqual(status, 201)
                        self.assertEqual(json.loads(body)["sha256"], item["sha256"])
                    else:
                        # Let the server commit without consuming the upload response.
                        self.wait_for(live, status_path, phone, "ready", item["id"])

            self.assertEqual(post(text, owner)[0], 201)
            self.assertEqual(post(media, phone)[0], 201)
            status_path = f"{API}/{media['id']}/status"
            finalize_path = f"{API}/{media['id']}/finalize"
            self.assertEqual(live.call("GET", status_path, separate)[0], 404)
            self.assertEqual(live.call("POST", finalize_path, phone)[0], 409)
            self.assertEqual(live.call("GET", f"{API}/{media['id']}", owner)[0], 404)
            photo, audio, video = declaration_items
            data = inputs[0][3]
            with live.open("PUT", content(media, photo), {
                **phone, "Content-Type": photo["mime_type"], "Content-Length": str(len(data)),
            }) as interrupted:
                interrupted.sendall(data[:16])
                self.wait_for(live, status_path, phone, "staging", photo["id"])
                self.assertEqual(post(during, owner)[0], 201)
                interrupted.shutdown(socket.SHUT_RDWR)
            self.wait_for(live, status_path, phone, "failed", photo["id"])
            stream(photo, data)
            stream(audio, inputs[1][3])
            stream(video, inputs[2][3], read=False)
            self.assertEqual(post(media, phone)[0], 200)
            status, _, body = live.call("POST", finalize_path, phone)
            self.assertEqual(status, 200)
            receipt = json.loads(body)
            self.assertEqual((receipt["captured_at"], receipt["state"]), (media["captured_at"], "ready"))
            self.assertEqual({row["id"]: row["sha256"] for row in receipt["assets"]},
                             {row["id"]: row["sha256"] for row in declaration_items})
            self.assertEqual(live.call("POST", finalize_path, phone)[2], body)
            for item, (_, _, _, original) in zip(declaration_items, inputs):
                path = content(media, item)
                status, headers, raw = live.call("GET", path, owner)
                self.assertEqual((status, headers["cache-control"], raw), (200, "no-store", original))
                self.assertEqual(sha256(raw).hexdigest(), item["sha256"])
                self.assertEqual(live.call("GET", path, separate)[0], 403)
                self.assertEqual(live.call("GET", path)[0], 401)
                self.assertEqual(live.call("GET", f"/media/{item['display_filename']}")[0], 404)
            self.assertEqual(live.call("GET", content(media, video), {**phone, "Range": "bytes=0-15"})[2], inputs[2][3][:16])
            self.assertEqual(post(text, owner)[0], 200)
            self.assertEqual(post({**media, "captured_at": text["captured_at"]}, phone)[0], 409)
            page = json.loads(live.call("GET", API + "?day=2026-11-29", owner)[2])
            self.assertEqual([item["id"] for item in page["items"]], [media["id"], during["id"], text["id"]])
            self.assertEqual(page["items"][2]["original_text"], text["original_text"])
            self.assertTrue(app.state.storage.revoke_device(device_id, int(time.time())))
            self.assertEqual(live.call("GET", content(media, photo), phone)[0], 401)
            self.assertEqual(live.call("DELETE", f"{API}/{media['id']}", owner)[0], 204)
            self.assertEqual(live.call("GET", content(media, photo), owner)[0], 404)
            self.assertEqual(post(media, owner)[0], 409)
            self.assertEqual(self.objects(), [])

    def test_real_http_streaming_concurrency_deletion_deadline_and_ranges(self) -> None:
        with TestClient(app):
            pass  # initialize the database and media root once
        with LiveServer() as live:
            _, phone = self.device()
            cookie, csrf = live_login(live, self.owner_secret)
            video = asset(VIDEO, "video", "video/mp4", "clip.mp4")
            memory = declaration(video)
            json_headers = {**phone, "Content-Type": "application/json"}
            self.assertEqual(live.call("POST", API, json_headers, json.dumps(memory).encode())[0], 201)
            url = content(memory, video)
            status_url = f"{API}/{memory['id']}/status"

            # Chunked transfer without Content-Length that runs past the declared size is cut off and rejected.
            sock = live.open("PUT", url, {**phone, "Content-Type": "video/mp4", "Transfer-Encoding": "chunked"})
            sock.sendall(chunked(VIDEO[:200_000], VIDEO[200_000:], b"overflow" * 10_000))
            self.assertEqual(read_response(sock), (422, b'{"detail":"size_mismatch"}'))
            sock.close()

            # A concurrent attempt is refused while another one is streaming.
            first = live.open("PUT", url, {**phone, "Content-Type": "video/mp4", "Content-Length": str(len(VIDEO))})
            first.sendall(VIDEO[:150_000])
            self.wait_for(live, status_url, phone, "staging")
            self.assertEqual(live.call("PUT", url, {**phone, "Content-Type": "video/mp4"}, VIDEO)[:1], (409,))
            first.sendall(VIDEO[150_000:])
            status, body = read_response(first)
            first.close()
            self.assertEqual((status, json.loads(body)["sha256"]), (201, video["sha256"]))

            # Real HTTP byte-range retrieval returns the exact original bytes.
            status, headers, body = live.call("GET", url, {**phone, "Range": "bytes=1000-1999"})
            self.assertEqual((status, headers["content-range"], body), (206, f"bytes 1000-1999/{len(VIDEO)}", VIDEO[1000:2000]))
            status, headers, body = live.call("GET", url, phone)
            self.assertTrue(status == 200 and body == VIDEO)

            # The owner deletes a memory while its upload is still streaming: no resurrection, no leftover bytes.
            audio = asset(AUDIO, "audio", "audio/mpeg", "voice.mp3")
            doomed = declaration(audio)
            live.call("POST", API, json_headers, json.dumps(doomed).encode())
            owner = {"Origin": ORIGIN, "X-CSRF-Token": csrf, "Cookie": cookie}
            streaming = live.open("PUT", content(doomed, audio), {**phone, "Content-Type": "audio/mpeg", "Content-Length": str(len(AUDIO))})
            streaming.sendall(AUDIO[:30_000])
            self.wait_for(live, f"{API}/{doomed['id']}/status", phone, "staging")
            self.assertEqual(live.call("DELETE", f"{API}/{doomed['id']}", owner)[0], 204)
            streaming.sendall(AUDIO[30_000:])
            self.assertEqual(read_response(streaming), (404, b'{"detail":"asset_not_found"}'))
            streaming.close()
            self.assertEqual(live.call("GET", f"{API}/{doomed['id']}/status", phone)[0], 404)
            self.assertEqual(live.call("POST", API, json_headers, json.dumps(doomed).encode())[0], 409)
            self.assertEqual(len(self.objects()), 1)

            # A stalled upload hits its deadline, is recorded as interrupted, and a retry succeeds.
            photo = asset(PHOTO)
            slow = declaration(photo)
            live.call("POST", API, json_headers, json.dumps(slow).encode())
            fast = replace(app.state.media.policy, upload_deadline_seconds=1, stale_staging_seconds=2)
            with patch.object(app.state.media, "policy", fast):
                stalled = live.open("PUT", content(slow, photo), {**phone, "Content-Type": "image/png", "Content-Length": str(len(PHOTO))})
                stalled.sendall(PHOTO[:1000])
                self.assertEqual(read_response(stalled), (408, b'{"detail":"upload_timeout"}'))
                stalled.close()
            status, _, body = live.call("GET", f"{API}/{slow['id']}/status", phone)
            self.assertEqual(json.loads(body)["assets"][0]["failure"], "interrupted")
            self.assertEqual(live.call("PUT", content(slow, photo), {**phone, "Content-Type": "image/png"}, PHOTO)[0], 201)
            self.assertEqual(live.call("POST", f"{API}/{slow['id']}/finalize", phone)[0], 200)
            self.assertEqual([p.name for p in (default_media_root(self.db_path) / "staging").iterdir()], [])


def live_login(live: LiveServer, secret: str) -> tuple[str, str]:
    connection = http.client.HTTPConnection("127.0.0.1", live.port, timeout=15)
    try:
        connection.request("POST", "/api/v1/auth/login", body=json.dumps({"credential": secret}),
                           headers={"Origin": ORIGIN, "Content-Type": "application/json"})
        response = connection.getresponse()
        csrf = json.loads(response.read())["csrf_token"]
        return response.getheader("set-cookie").split(";", 1)[0], csrf
    finally:
        connection.close()
