"""SP7.1 cross-client integration over real loopback HTTP against one disposable backend.

One uvicorn subprocess serves `backend.tests.ai_harness:app` (the production app with the scripted in-process
provider transport) from a fresh temporary SQLite database, media root and synthetic owner secret, on an unused
loopback port. Every request crosses a real socket. Clients are labelled by the credential they use:

- "web owner": the owner browser session (cookie, CSRF and Origin) the React client uses;
- "phone A" / "phone B": two independently issued phone credentials (native-style raw HTTP, not an APK);
- "capture-only": a capture credential (wearable-style raw HTTP, not a watch).

The Kotlin `CaptureApi`, the native outbox drains and Chromium exercise the same flows in their own gates
(`tools/kotlin_live_loopback.py`, `web/tests/browser.mjs`). This module never reads a configured database and
removes everything it created. Media fixtures are real generated PNG, PCM WAV, H.264 MP4 and AAC/MP4 files.
"""

import hashlib
import http.client
import json
import os
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import wave
import zlib
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from backend.auth import issue_device
from backend.storage import Storage
from backend.tests.test_media_storage import MP4

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).with_name("fixtures") / "sp34"
ORIGIN = "http://127.0.0.1:18471"
API = "/api/v1/memories"
ZONE = "Europe/Istanbul"
MIB = 1024 * 1024


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Reply:
    def __init__(self, status: int, headers: dict[str, str], body: bytes) -> None:
        self.status, self.headers, self.body = status, headers, body

    def json(self):
        return json.loads(self.body)


class Backend:
    """A disposable API subprocess. Credentials are issued directly into its private database."""

    def __init__(self, directory: Path, **environment: str) -> None:
        self.directory = directory
        self.db = directory / "integration.sqlite3"
        self.media = directory / "integration-media"
        self.secret = secrets.token_urlsafe(32)
        self.port = free_port()
        self.storage = Storage(self.db)
        self.storage.initialize()
        self.log = (directory / "api.log").open("wb")
        self.process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "backend.tests.ai_harness:app", "--host", "127.0.0.1",
             "--port", str(self.port), "--no-access-log"],
            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=self.log,
            env={**{key: value for key, value in os.environ.items() if not key.startswith("DAYMOTE_")},
                 "DAYMOTE_DB_PATH": str(self.db), "DAYMOTE_MEDIA_ROOT": str(self.media),
                 "DAYMOTE_OWNER_SECRET": self.secret, "DAYMOTE_SECURE_COOKIE": "false",
                 "DAYMOTE_WEB_ORIGIN": ORIGIN, "DAYMOTE_JOURNAL_ZONE": ZONE, **environment},
        )
        deadline = time.monotonic() + 30
        while True:
            try:
                if self.call("GET", "/health").status == 200:
                    break
            except OSError:
                pass
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.stop()
                raise RuntimeError("The disposable integration API did not start.")
            time.sleep(0.1)

    def stop(self) -> None:
        if self.process.poll() is None:
            if os.name == "nt":
                # A Windows venv launcher can leave its child interpreter running after terminate().
                subprocess.run(["taskkill.exe", "/PID", str(self.process.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, check=False)
            else:
                self.process.terminate()
        self.process.wait(15)
        self.log.close()

    def device(self, role: str, expires_in: int = 3600) -> tuple[str, dict]:
        device_id, token = issue_device(self.storage, role, int(time.time()) + expires_in)
        return device_id, {"Authorization": f"Bearer {token}"}

    def call(self, method: str, path: str, headers: dict | None = None, body: bytes | None = None) -> Reply:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return Reply(response.status, {k.lower(): v for k, v in response.getheaders()}, response.read())
        finally:
            connection.close()

    def open(self, method: str, path: str, headers: dict) -> socket.socket:
        """Send only the request head and return the socket for a manually streamed body."""
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=15)
        head = f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items())
        sock.sendall((head + "\r\n").encode("latin-1"))
        return sock


def asset(data: bytes, kind: str, mime: str, name: str) -> dict:
    return {"id": str(uuid4()), "kind": kind, "display_filename": name, "mime_type": mime,
            "size_bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def png_pixels(data: bytes) -> tuple[int, int]:
    """Parses and inflates a non-interlaced 8-bit PNG and checks every scanline length (stdlib, no codec)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    offset, idat, header = 8, b"", None
    while offset < len(data):
        length, kind = struct.unpack(">I4s", data[offset:offset + 8])
        chunk = data[offset + 8:offset + 8 + length]
        assert zlib.crc32(kind + chunk) == struct.unpack(">I", data[offset + 8 + length:offset + 12 + length])[0]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", chunk)
        elif kind == b"IDAT":
            idat += chunk
        offset += 12 + length
    width, height, depth, color, _, _, interlace = header
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
    assert depth == 8 and interlace == 0
    assert len(zlib.decompress(idat)) == height * (1 + width * channels)
    return width, height


def mp4_boxes(data: bytes) -> list[bytes]:
    """Walks top-level ISO BMFF boxes and requires them to cover the file exactly (structure only)."""
    offset, kinds = 0, []
    while offset < len(data):
        size, kind = struct.unpack(">I4s", data[offset:offset + 8])
        assert size >= 8 and offset + size <= len(data), "Truncated MP4 box"
        kinds.append(kind)
        offset += size
    assert offset == len(data)
    return kinds


class IntegrationTest(unittest.TestCase):
    """All scenarios share one backend. Each scenario uses its own journal day so they stay independent."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.temp = tempfile.TemporaryDirectory(prefix="daymote-sp71-")
        # The smallest valid quota: the per-memory limit (160 MiB) and staging covering one largest video.
        cls.api = Backend(Path(cls.temp.name), DAYMOTE_MEDIA_QUOTA_BYTES=str(160 * MIB),
                          DAYMOTE_MEDIA_STAGING_QUOTA_BYTES=str(80 * MIB))
        cls.phone_a_id, cls.phone_a = cls.api.device("phone")
        cls.phone_b_id, cls.phone_b = cls.api.device("phone")
        cls.capture_id, cls.capture = cls.api.device("capture")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.api.stop()
        shutil.rmtree(cls.temp.name, ignore_errors=True)
        cls.temp.cleanup()

    def setUp(self) -> None:
        self.owner = self.login()
        self.call("POST", "/test-harness/ai/reset")

    # ----- helpers

    def login(self) -> dict:
        reply = self.api.call("POST", "/api/v1/auth/login", {"Origin": ORIGIN, "Content-Type": "application/json"},
                              json.dumps({"credential": self.api.secret}).encode())
        self.assertEqual(reply.status, 200)
        cookie = reply.headers["set-cookie"].split(";", 1)[0]
        return {"Origin": ORIGIN, "X-CSRF-Token": reply.json()["csrf_token"], "Cookie": cookie}

    def call(self, method, path, headers=None, payload=None, raw=None, status=None, detail=None) -> Reply:
        headers = dict(headers or {})
        body = raw
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        reply = self.api.call(method, path, headers, body)
        if path.startswith("/api/v1"):
            # Every private response, including errors and media, must stay out of shared and browser caches.
            self.assertEqual(reply.headers.get("cache-control"), "no-store", path)
        if status is not None:
            self.assertEqual(reply.status, status, (method, path, reply.body[:300]))
        if detail is not None:
            self.assertEqual(reply.json(), {"detail": detail})
        return reply

    def day(self, day: str, headers: dict, **query) -> list[dict]:
        params = "&".join(f"{key}={value}" for key, value in {"day": day, **query}.items())
        return self.call("GET", f"{API}?{params}", headers, status=200).json()["items"]

    def text(self, source: str, at: str, original: str, **extra) -> dict:
        return {"id": str(uuid4()), "capture_method": "text", "source": source, "captured_at": at,
                "original_text": original, **extra}

    def upload(self, memory: dict, item: dict, data: bytes, headers: dict, status=201, detail=None, mime=None):
        return self.call("PUT", f"{API}/{memory['id']}/assets/{item['id']}/content",
                         {**headers, "Content-Type": mime or item["mime_type"]}, raw=data, status=status, detail=detail)

    def wait_asset(self, memory: dict, headers: dict, asset_id: str, states: set[str]) -> dict:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            receipt = self.call("GET", f"{API}/{memory['id']}/status", headers, status=200).json()
            row = next(item for item in receipt["assets"] if item["id"] == asset_id)
            if row["state"] in states:
                return row
            time.sleep(0.05)
        self.fail(f"Asset never reached {states}")

    def media_files(self) -> list[Path]:
        return [path for path in self.api.media.rglob("*") if path.is_file()]

    # ----- scenarios

    def test_cross_client_captures_share_one_journal_day_in_capture_order(self) -> None:
        day = "2026-12-02"
        web = self.text("web", "2026-12-02T07:00:00.000000Z", "  Web owner thought İı 🧪\r\n")
        dictation = {"id": str(uuid4()), "capture_method": "dictation", "source": "android",
                     "captured_at": "2026-12-02T09:30:00.000000+03:00",
                     "transcript_segments": ["Phone segment one", "  segment two ğüş\n"]}
        wearable = self.text("wear", "2026-12-02T06:45:00.250000Z", "Capture-only text record")
        created = self.call("POST", API, self.owner, web, status=201).json()
        self.assertEqual(created["original_text"], web["original_text"])
        phone_record = self.call("POST", API, self.phone_a, dictation, status=201).json()
        self.assertEqual(phone_record["original_transcript"], "Phone segment one\n  segment two ğüş\n")
        self.assertEqual((phone_record["captured_at"], phone_record["capture_offset_minutes"]),
                         ("2026-12-02T06:30:00.000000Z", 180))
        receipt = self.call("POST", API, self.capture, wearable, status=201).json()
        self.assertEqual(sorted(receipt), ["captured_at", "id", "received_at"])

        # An independent phone credential sees all three, in capture order, with exact originals.
        expected = [dictation["id"], wearable["id"], web["id"]]
        independent = self.day(day, self.phone_b)
        self.assertEqual([row["id"] for row in independent], expected)
        self.assertEqual([row["source"] for row in independent], ["android", "wear", "web"])
        self.assertEqual(independent[1]["original_text"], wearable["original_text"])
        self.assertEqual(independent[2]["original_text"], web["original_text"])
        self.assertEqual(independent[0]["transcript_segments"], dictation["transcript_segments"])
        self.assertEqual(independent, self.day(day, self.owner))

        # Capture-only writes but cannot read the archive, revisions, media or AI.
        revision = {"id": str(uuid4()), "expected_version": 0, "text": "Not allowed"}
        for method, path, body in (
            ("GET", f"{API}?day={day}", None), ("GET", f"{API}/{web['id']}", None),
            ("GET", f"{API}/{wearable['id']}", None), ("POST", f"{API}/{web['id']}/revisions", revision),
            ("GET", f"{API}/{web['id']}/revisions/{uuid4()}", None), ("DELETE", f"{API}/{web['id']}", None),
            ("GET", "/api/v1/ai/status", None),
            ("POST", f"{API}/{web['id']}/refinements", {"id": str(uuid4()), "expected_version": 0}),
        ):
            self.call(method, path, self.capture, body, status=403, detail="insufficient_scope")

        # A late (offline) capture sorts before entries already read once the first page is refreshed.
        late = self.text("android", "2026-12-02T05:00:00.000001Z", "Offline phone capture sent later")
        self.call("POST", API, self.phone_a, late, status=201)
        # Journal-zone boundaries: 23:59:59.999999 Istanbul stays on this day, midnight moves to the next.
        before_midnight = self.text("wear", "2026-12-02T20:59:59.999999Z", "Before Istanbul midnight")
        after_midnight = self.text("wear", "2026-12-02T21:00:00.000000Z", "After Istanbul midnight")
        for item in (before_midnight, after_midnight):
            self.call("POST", API, self.capture, item, status=201)
        full = [row["id"] for row in self.day(day, self.phone_b)]
        self.assertEqual(full, [late["id"], *expected, before_midnight["id"]])
        self.assertEqual([row["id"] for row in self.day("2026-12-03", self.owner)], [after_midnight["id"]])

        # Bounded pagination is stable and cursor-bound to its dates.
        pages, cursor = [], None
        while True:
            query = f"{API}?day={day}&limit=2" + (f"&cursor={cursor}" if cursor else "")
            page = self.call("GET", query, self.owner, status=200).json()
            pages += [row["id"] for row in page["items"]]
            cursor = page["next_cursor"]
            if cursor is None:
                break
            self.call("GET", f"{API}?day=2026-12-03&limit=2&cursor={cursor}", self.owner, status=422,
                      detail="invalid_cursor")
        self.assertEqual(pages, full)
        ranged = self.call("GET", f"{API}?from_day=2026-12-01&to_day=2026-12-03", self.phone_b, status=200).json()
        self.assertEqual([row["id"] for row in ranged["items"]], [*full, after_midnight["id"]])
        self.assertEqual(ranged["journal_zone"], ZONE)
        self.call("GET", f"{API}?from_day=2026-11-01&to_day=2026-12-03", self.owner, status=422)

    def test_lost_acknowledgement_replay_keeps_one_record_receipt_and_accepted_revision(self) -> None:
        day = "2026-12-05"
        dictation = {"id": str(uuid4()), "capture_method": "dictation", "source": "android",
                     "captured_at": "2026-12-05T08:00:00.123456Z", "transcript_segments": ["  replay me exactly\n"]}
        first = self.call("POST", API, self.phone_a, dictation, status=201).json()
        wearable = self.text("wear", "2026-12-05T08:05:00.000000Z", "Capture-only replay")
        first_receipt = self.call("POST", API, self.capture, wearable, status=201).json()

        # Phone B revises; the owner accepts an AI proposal on top. Then both lost replies are replayed.
        manual = {"id": str(uuid4()), "expected_version": 0, "text": "Phone B revision"}
        self.call("POST", f"{API}/{dictation['id']}/revisions", self.phone_b, manual, status=201)
        request = {"id": str(uuid4()), "expected_version": 1, "source": "current"}
        refine = f"{API}/{dictation['id']}/refinements"
        proposal = self.call("POST", refine, self.owner, request, status=201).json()
        self.assertEqual(proposal["state"], "proposed")
        accepted = self.call("POST", f"{refine}/{request['id']}/accept", self.owner,
                             {"revision_id": str(uuid4()), "expected_version": 1}, status=201).json()

        replay = self.call("POST", API, self.phone_a, dictation, status=200).json()
        self.assertEqual((replay["received_at"], replay["captured_at"]), (first["received_at"], first["captured_at"]))
        self.assertEqual((replay["version"], replay["current_revision"]), (2, accepted))
        self.assertEqual((replay["original_transcript"], replay["transcript_segments"]),
                         (first["original_transcript"], dictation["transcript_segments"]))
        self.assertEqual(self.call("POST", API, self.capture, wearable, status=200).json(), first_receipt)
        # A changed payload under the same UUID never overwrites; capture-only gets the generic code.
        self.call("POST", API, self.phone_a, {**dictation, "transcript_segments": ["changed"]}, status=409,
                  detail="memory_id_conflict")
        self.call("POST", API, self.capture, {**wearable, "original_text": "changed"}, status=409,
                  detail="memory_id_conflict")
        rows = self.day(day, self.owner)
        self.assertEqual([row["id"] for row in rows].count(dictation["id"]), 1)
        self.assertEqual([row["id"] for row in rows].count(wearable["id"]), 1)
        # The accepted head survives a replayed stale manual write.
        self.call("POST", f"{API}/{dictation['id']}/revisions", self.phone_b, manual, status=409,
                  detail="revision_conflict")
        self.assertEqual(self.call("GET", f"{API}/{dictation['id']}", self.phone_b, status=200).json()["current_revision"],
                         accepted)

    def test_expired_revoked_foreign_and_replaced_credentials(self) -> None:
        day = "2026-12-06"
        _, expired = self.api.device("phone", expires_in=-60)
        other = Storage(Path(self.temp.name) / "foreign.sqlite3")
        other.initialize()
        _, foreign_token = issue_device(other, "phone", int(time.time()) + 3600)
        foreign = {"Authorization": f"Bearer {foreign_token}"}
        own_owner = self.call("GET", "/api/v1/auth/device", self.phone_a, status=200).json()["owner_id"]
        self.assertNotEqual(own_owner, foreign_token.split(".")[1])
        token = self.phone_a["Authorization"]
        tampered = {"Authorization": token[:-1] + ("A" if token[-1] != "A" else "B")}
        refused = self.text("android", "2026-12-06T09:00:00.000000Z", "Must not be stored")
        for headers in (expired, foreign, tampered):
            self.call("POST", API, headers, refused, status=401, detail="unauthorized")
            self.call("GET", f"{API}?day={day}", headers, status=401, detail="unauthorized")
        self.call("GET", f"{API}/{refused['id']}", self.owner, status=404)

        # A revoked phone loses read, write and delete; a replacement credential for the same owner replays its
        # lost payload to the original record and receipt.
        old_id, old = self.api.device("phone")
        sent = self.text("android", "2026-12-06T09:05:00.000000Z", "Sent before revocation, reply lost")
        first = self.call("POST", API, old, sent, status=201).json()
        self.assertTrue(self.api.storage.revoke_device(old_id, int(time.time())))
        for method, path, body in (("POST", API, sent), ("GET", f"{API}/{sent['id']}", None),
                                   ("DELETE", f"{API}/{sent['id']}", None)):
            self.call(method, path, old, body, status=401, detail="unauthorized")
        _, replacement = self.api.device("phone")
        self.assertEqual(self.call("GET", "/api/v1/auth/device", replacement, status=200).json(),
                         {"owner_id": own_owner, "role": "phone"})
        replay = self.call("POST", API, replacement, sent, status=200).json()
        self.assertEqual(replay["received_at"], first["received_at"])

        # A pending upload bound to a device: an active replacement is refused, a post-revocation one resumes.
        photo = (FIXTURES / "photo.png").read_bytes()
        image = asset(photo, "image", "image/png", "photo.png")
        media = {"id": str(uuid4()), "capture_method": "media_import", "source": "wear",
                 "captured_at": "2026-12-06T09:10:00.000000Z", "assets": [image]}
        bound_id, bound = self.api.device("capture")
        _, other_capture = self.api.device("capture")
        self.call("POST", API, bound, media, status=201)
        self.call("POST", API, other_capture, media, status=403, detail="upload_not_authorized")
        self.call("GET", f"{API}/{media['id']}/status", other_capture, status=404)
        self.assertTrue(self.api.storage.revoke_device(bound_id, int(time.time())))
        self.call("POST", API, other_capture, media, status=200)
        self.upload(media, image, photo, other_capture)
        self.call("POST", f"{API}/{media['id']}/finalize", other_capture, status=200)
        self.assertEqual(self.call("GET", f"{API}/{media['id']}", self.owner, status=200).json()["state"], "ready")

        # Owner session expiry by logout: the old cookie and CSRF pair stop working.
        session = self.login()
        self.call("POST", "/api/v1/auth/logout", session, status=204)
        self.call("GET", f"{API}?day={day}", session, status=401, detail="unauthorized")
        self.assertEqual([row["id"] for row in self.day(day, self.owner)], [sent["id"], media["id"]])

    def test_real_media_fixtures_round_trip_through_private_endpoints(self) -> None:
        day = "2026-12-07"
        png, wav, mp4 = ((FIXTURES / name).read_bytes() for name in ("photo.png", "tone.wav", "clip.mp4"))
        m4a = (ROOT / "android/mobile/src/androidTest/assets/tone.m4a").read_bytes()
        # Fixture sanity: real containers, parsed with the standard library (not codec decoding).
        self.assertGreater(min(png_pixels(png)), 0)
        with wave.open(BytesIO(wav)) as tone:
            self.assertGreater(tone.getnframes(), 0)
        self.assertTrue({b"ftyp", b"moov", b"mdat"} <= set(mp4_boxes(mp4)))
        self.assertTrue({b"ftyp", b"moov", b"mdat"} <= set(mp4_boxes(m4a)))

        photo, video = asset(png, "image", "image/png", "photo.png"), asset(mp4, "video", "video/mp4", "clip.mp4")
        media_only = {"id": str(uuid4()), "capture_method": "media_import", "source": "android",
                      "captured_at": "2026-12-07T08:00:00.000000Z", "assets": [photo, video]}
        tone = asset(wav, "audio", "audio/wav", "tone.wav")
        with_text = {"id": str(uuid4()), "capture_method": "media_import", "source": "web",
                     "captured_at": "2026-12-07T08:10:00.000000Z", "original_note": " Note with the tone \n",
                     "assets": [tone]}
        recording = asset(m4a, "audio", "audio/mp4", "tone.m4a")
        recorded = {"id": str(uuid4()), "capture_method": "audio_recording", "source": "android",
                    "captured_at": "2026-12-07T08:20:00.000000Z", "original_audio_asset_id": recording["id"],
                    "assets": [recording]}

        pending = self.call("POST", API, self.phone_a, media_only, status=201).json()
        self.assertEqual((pending["state"], {row["state"] for row in pending["assets"]}), ("pending", {"pending"}))
        self.call("POST", API, self.owner, with_text, status=201)
        self.call("POST", API, self.phone_a, recorded, status=201)
        # Not-ready memories never masquerade as synced: absent from reads, finalize refuses.
        self.assertEqual(self.day(day, self.owner), [])
        self.call("GET", f"{API}/{media_only['id']}", self.phone_b, status=404, detail="memory_not_found")
        self.call("POST", f"{API}/{media_only['id']}/finalize", self.phone_a, status=409, detail="media_incomplete")
        self.call("GET", f"{API}/{media_only['id']}/status", self.phone_b, status=403, detail="upload_not_authorized")

        # Interrupted transfer: the asset becomes retryable and the next complete upload stores it.
        sock = self.api.open("PUT", f"{API}/{media_only['id']}/assets/{video['id']}/content",
                             {**self.phone_a, "Content-Type": "video/mp4", "Content-Length": str(len(mp4))})
        sock.sendall(mp4[: len(mp4) // 2])
        self.wait_asset(media_only, self.phone_a, video["id"], {"staging"})
        sock.shutdown(socket.SHUT_RDWR)
        sock.close()
        # A dropped client stream is the documented source stream failure (`write_failed`), still retryable.
        self.assertEqual(self.wait_asset(media_only, self.phone_a, video["id"], {"failed"})["failure"], "write_failed")
        # Rejected bytes leave the asset retryable: wrong type header, wrong size, wrong digest.
        self.upload(media_only, photo, png, self.phone_a, status=415, detail="unsupported_media_type", mime="image/jpeg")
        self.upload(media_only, photo, png[:-1], self.phone_a, status=422, detail="size_mismatch")
        self.upload(media_only, photo, png[:-1] + bytes([png[-1] ^ 1]), self.phone_a, status=422, detail="digest_mismatch")
        stored = self.upload(media_only, photo, png, self.phone_a).json()
        self.assertEqual((stored["sha256"], stored["memory_state"]), (photo["sha256"], "pending"))
        self.upload(media_only, video, mp4, self.phone_a)
        self.upload(media_only, video, mp4, self.phone_a, status=200)
        self.upload(media_only, video, mp4[:-1] + b"\x01", self.phone_a, status=409, detail="asset_conflict")
        self.upload(with_text, tone, wav, self.owner)
        self.upload(recorded, recording, m4a, self.phone_a)

        # Response loss after finalize: repeating finalize and the declaration confirms the same ready memory.
        receipt = self.call("POST", f"{API}/{media_only['id']}/finalize", self.phone_a, status=200)
        self.assertEqual(self.call("POST", f"{API}/{media_only['id']}/finalize", self.phone_a, status=200).body, receipt.body)
        self.assertEqual(receipt.json()["state"], "ready")
        self.assertEqual(self.call("POST", API, self.phone_a, media_only, status=200).json()["state"], "ready")
        for memory in (with_text, recorded):
            self.call("POST", f"{API}/{memory['id']}/finalize", self.owner, status=200)

        rows = {row["id"]: row for row in self.day(day, self.phone_b)}
        self.assertEqual(list(rows), [media_only["id"], with_text["id"], recorded["id"]])
        self.assertIsNone(rows[media_only["id"]]["original_text"])
        self.assertEqual(rows[with_text["id"]]["original_note"], with_text["original_note"])
        self.assertEqual(rows[recorded["id"]]["original_audio_asset_id"], recording["id"])
        for memory, item, data in ((media_only, photo, png), (media_only, video, mp4), (with_text, tone, wav),
                                   (recorded, recording, m4a)):
            path = f"{API}/{memory['id']}/assets/{item['id']}/content"
            for reader in (self.owner, self.phone_b):
                full = self.call("GET", path, reader, status=200)
                self.assertEqual(hashlib.sha256(full.body).hexdigest(), item["sha256"])
                self.assertEqual(full.body, data)
                self.assertEqual((full.headers["content-type"], full.headers["accept-ranges"]), (item["mime_type"], "bytes"))
                self.assertEqual(full.headers["x-content-type-options"], "nosniff")
                self.assertEqual(full.headers["cross-origin-resource-policy"], "same-origin")
                self.assertEqual(full.headers["content-security-policy"], "default-src 'none'; sandbox")
                self.assertTrue(full.headers["content-disposition"].startswith("inline"))
            if item["kind"] in {"audio", "video"}:
                middle = self.call("GET", path, {**self.phone_b, "Range": "bytes=100-199"}, status=206)
                self.assertEqual((middle.body, middle.headers["content-range"]), (data[100:200], f"bytes 100-199/{len(data)}"))
                tail = self.call("GET", path, {**self.owner, "Range": "bytes=-64"}, status=206)
                self.assertEqual(tail.body, data[-64:])
                self.call("GET", path, {**self.owner, "Range": f"bytes={len(data)}-"}, status=416)
                head = self.call("HEAD", path, {**self.phone_b, "Range": "bytes=0-9"}, status=206)
                self.assertEqual((head.body, head.headers["content-length"]), (b"", "10"))
            self.call("GET", path, self.capture, status=403, detail="insufficient_scope")

        # Rejected manifests, a reused asset ID and a declared type mismatch never block unrelated work.
        self.call("POST", API, self.phone_a, {**media_only, "id": str(uuid4())}, status=409, detail="asset_id_conflict")
        oversized = {**asset(png, "image", "image/png", "big.png"), "size_bytes": 16 * MIB}
        self.call("POST", API, self.phone_a, {**media_only, "id": str(uuid4()), "assets": [oversized]}, status=422,
                  detail="media_limit_exceeded")
        self.call("POST", API, self.phone_a, {**media_only, "id": str(uuid4()),
                                               "assets": [{**asset(png, "image", "image/gif", "x.gif")}]}, status=422)
        mislabeled = asset(wav, "image", "image/png", "not-a-photo.png")
        bad = {**media_only, "id": str(uuid4()), "assets": [mislabeled]}
        self.call("POST", API, self.phone_a, bad, status=201)
        self.upload(bad, mislabeled, wav, self.phone_a, status=415, detail="type_mismatch")
        self.assertEqual(self.wait_asset(bad, self.phone_a, mislabeled["id"], {"failed"})["failure"], "type_mismatch")
        unrelated = asset(png, "image", "image/png", "unrelated.png")
        fine = {**media_only, "id": str(uuid4()), "captured_at": "2026-12-07T08:30:00.000000Z", "assets": [unrelated]}
        self.call("POST", API, self.phone_a, fine, status=201)
        self.upload(fine, unrelated, png, self.phone_a)
        self.call("POST", f"{API}/{fine['id']}/finalize", self.phone_a, status=200)
        self.assertNotIn(bad["id"], [row["id"] for row in self.day(day, self.owner)])

        # Deletion tombstones the memory, removes its originals and refuses replay, upload and reads.
        before = len(self.media_files())
        self.call("DELETE", f"{API}/{media_only['id']}", self.phone_b, status=204)
        self.call("DELETE", f"{API}/{media_only['id']}", self.owner, status=204)
        self.assertEqual(len(self.media_files()), before - 2)
        self.call("GET", f"{API}/{media_only['id']}/assets/{photo['id']}/content", self.owner, status=404,
                  detail="asset_not_found")
        self.call("POST", API, self.phone_a, media_only, status=409, detail="memory_deleted")
        self.call("PUT", f"{API}/{media_only['id']}/assets/{photo['id']}/content",
                  {**self.phone_a, "Content-Type": "image/png"}, raw=png, status=404)
        self.assertEqual([row["id"] for row in self.day(day, self.phone_b)], [with_text["id"], recorded["id"], fine["id"]])

    def test_quota_rejection_recovers_after_deletion_without_blocking_unrelated_work(self) -> None:
        day = "2026-12-08"
        big = [MP4 + os.urandom(79 * MIB - len(MP4)) for _ in range(2)]
        memories = []
        for index, data in enumerate(big):
            item = asset(data, "video", "video/mp4", f"large-{index}.mp4")
            memory = {"id": str(uuid4()), "capture_method": "media_import", "source": "android",
                      "captured_at": f"2026-12-08T08:0{index}:00.000000Z", "assets": [item]}
            self.call("POST", API, self.phone_a, memory, status=201)
            self.upload(memory, item, data, self.phone_a)
            self.call("POST", f"{API}/{memory['id']}/finalize", self.phone_a, status=200)
            memories.append(memory)
        del big
        photo = os.urandom(3 * MIB)
        photo = (FIXTURES / "photo.png").read_bytes()[:8] + photo[8:]
        item = asset(photo, "image", "image/png", "over-quota.png")
        blocked = {"id": str(uuid4()), "capture_method": "media_import", "source": "android",
                   "captured_at": "2026-12-08T09:00:00.000000Z", "assets": [item]}
        self.call("POST", API, self.phone_a, blocked, status=201)
        self.upload(blocked, item, photo, self.phone_a, status=507, detail="quota_exceeded")
        # Text capture and retrieval are unaffected while media is over quota.
        note = self.text("android", "2026-12-08T09:05:00.000000Z", "Text while media is full")
        self.call("POST", API, self.phone_a, note, status=201)
        self.assertEqual([row["id"] for row in self.day(day, self.owner)], [memories[0]["id"], memories[1]["id"], note["id"]])
        self.call("DELETE", f"{API}/{memories[0]['id']}", self.owner, status=204)
        self.upload(blocked, item, photo, self.phone_a)
        self.call("POST", f"{API}/{blocked['id']}/finalize", self.phone_a, status=200)
        self.assertEqual([row["id"] for row in self.day(day, self.owner)], [memories[1]["id"], blocked["id"], note["id"]])
        self.call("DELETE", f"{API}/{memories[1]['id']}", self.owner, status=204)

    def test_mixed_media_journal_revisions_ai_decisions_and_post_delete_replay(self) -> None:
        day = "2026-12-09"
        png = (FIXTURES / "photo.png").read_bytes()
        web = self.text("web", "2026-12-09T07:00:00.000000Z", "  web journal text\n")
        dictation = {"id": str(uuid4()), "capture_method": "dictation", "source": "android",
                     "captured_at": "2026-12-09T07:10:00.000000Z", "transcript_segments": ["  phone said this\n"]}
        image = asset(png, "image", "image/png", "photo.png")
        photo = {"id": str(uuid4()), "capture_method": "media_import", "source": "android",
                 "captured_at": "2026-12-09T07:20:00.000000Z", "assets": [image]}
        self.call("POST", API, self.owner, web, status=201)
        self.call("POST", API, self.phone_a, dictation, status=201)
        self.call("POST", API, self.phone_a, photo, status=201)
        self.upload(photo, image, png, self.phone_a)
        self.call("POST", f"{API}/{photo['id']}/finalize", self.phone_a, status=200)
        originals = {row["id"]: {key: row[key] for key in ("original_text", "original_transcript", "transcript_segments",
                                                              "original_note", "captured_at", "received_at", "assets")}
                     for row in self.day(day, self.owner)}

        def unchanged_originals():
            for row in self.day(day, self.phone_b):
                if row["id"] in originals:
                    self.assertEqual({key: row[key] for key in originals[row["id"]]}, originals[row["id"]])

        # Manual revision by the web owner, read back by the independent phone.
        manual = {"id": str(uuid4()), "expected_version": 0, "text": "Web journal text, revised.", "note": "owner note"}
        self.call("POST", f"{API}/{web['id']}/revisions", self.owner, manual, status=201)
        self.assertEqual(self.call("GET", f"{API}/{web['id']}", self.phone_b, status=200).json()["current_revision"]["text"],
                         manual["text"])

        # Fake-provider proposal: reject leaves Refined unchanged; a concurrent phone edit makes accept conflict.
        refine = f"{API}/{dictation['id']}/refinements"
        rejected = {"id": str(uuid4()), "expected_version": 0, "source": "current"}
        self.assertEqual(self.call("POST", refine, self.owner, rejected, status=201).json()["state"], "proposed")
        self.assertEqual(self.call("POST", f"{refine}/{rejected['id']}/reject", self.owner, status=200).json()["state"],
                         "rejected")
        self.assertIsNone(self.call("GET", f"{API}/{dictation['id']}", self.owner, status=200).json()["current_revision"])
        stale = {"id": str(uuid4()), "expected_version": 0, "source": "current"}
        self.call("POST", refine, self.owner, stale, status=201)
        phone_edit = {"id": str(uuid4()), "expected_version": 0, "text": "Phone wins the race"}
        self.call("POST", f"{API}/{dictation['id']}/revisions", self.phone_a, phone_edit, status=201)
        self.call("POST", f"{refine}/{stale['id']}/accept", self.owner, {"revision_id": str(uuid4()), "expected_version": 0},
                  status=409, detail="revision_conflict")
        self.call("POST", f"{refine}/{stale['id']}/accept", self.owner, {"revision_id": str(uuid4()), "expected_version": 1},
                  status=409)
        self.assertEqual(self.call("GET", f"{API}/{dictation['id']}", self.phone_b, status=200).json()["current_revision"]["text"],
                         phone_edit["text"])
        fresh = {"id": str(uuid4()), "expected_version": 1, "source": "current"}
        proposed = self.call("POST", refine, self.owner, fresh, status=201).json()
        self.assertEqual(proposed["proposal"]["text"], "Phone wins the race.")
        accepted = self.call("POST", f"{refine}/{fresh['id']}/accept", self.owner,
                             {"revision_id": str(uuid4()), "expected_version": 1}, status=201).json()
        self.assertEqual((accepted["kind"], accepted["provenance"], accepted["result_version"]),
                         ("accepted", "owner_acceptance", 2))
        refreshed = {row["id"]: row for row in self.day(day, self.phone_b)}
        self.assertEqual(refreshed[dictation["id"]]["current_revision"], accepted)
        self.call("POST", f"{API}/{photo['id']}/refinements", self.owner,
                  {"id": str(uuid4()), "expected_version": 0}, status=422, detail="not_refinable")
        unchanged_originals()

        # A failing provider records a failed request and touches nothing; capture still works.
        self.call("POST", "/test-harness/ai/script", payload={"actions": [{"kind": "status", "status": 500}]}, status=200)
        failing = {"id": str(uuid4()), "expected_version": 1, "source": "current"}
        failed = self.call("POST", f"{API}/{web['id']}/refinements", self.owner, failing, status=201).json()
        self.assertEqual((failed["state"], failed["proposal"]), ("failed", None))
        during_failure = self.text("android", "2026-12-09T07:30:00.000000Z", "Captured after a provider failure")
        self.call("POST", API, self.phone_a, during_failure, status=201)

        # AI disabled: refinement is refused without a record; capture, reads and media still work.
        self.call("POST", "/test-harness/ai/enabled", payload={"enabled": False}, status=200)
        self.assertEqual(self.call("GET", "/api/v1/ai/status", self.owner, status=200).json()["enabled"], False)
        self.call("POST", f"{API}/{web['id']}/refinements", self.owner, {"id": str(uuid4()), "expected_version": 1},
                  status=503, detail="ai_disabled")
        while_disabled = self.text("web", "2026-12-09T07:40:00.000000Z", "Captured while AI is disabled")
        self.call("POST", API, self.owner, while_disabled, status=201)
        self.assertEqual(self.call("GET", f"{API}/{photo['id']}/assets/{image['id']}/content", self.phone_b, status=200).body, png)
        self.call("POST", "/test-harness/ai/enabled", payload={"enabled": True}, status=200)
        unchanged_originals()

        # Deletion: the day drops the entry, replay and late writes cannot resurrect it.
        self.call("DELETE", f"{API}/{web['id']}", self.owner, status=204)
        self.call("POST", API, self.owner, web, status=409, detail="memory_deleted")
        self.call("POST", API, self.capture, {**web, "source": "wear"}, status=409, detail="memory_id_conflict")
        self.call("POST", f"{API}/{web['id']}/revisions", self.phone_b,
                  {"id": str(uuid4()), "expected_version": 1, "text": "late"}, status=404, detail="memory_not_found")
        self.call("GET", f"{API}/{web['id']}/revisions/{manual['id']}", self.owner, status=404)
        self.call("POST", f"{API}/{web['id']}/refinements", self.owner, {"id": str(uuid4()), "expected_version": 1},
                  status=404)
        self.assertEqual([row["id"] for row in self.day(day, self.phone_b)],
                         [dictation["id"], photo["id"], during_failure["id"], while_disabled["id"]])
        self.assertEqual(len(self.call("GET", "/test-harness/ai/requests", status=200).json()["requests"]), 4)


if __name__ == "__main__":
    unittest.main()
