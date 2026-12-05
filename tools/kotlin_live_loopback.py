"""Run the Kotlin LiveLoopbackTest against a disposable loopback Daymote API.

Usage from the repository root, with the Android toolchain configured for Gradle:

    .venv\\Scripts\\python.exe tools\\kotlin_live_loopback.py <gradle> <gradle args...>

The driver creates a temporary SQLite database, synthetic owner and device credentials, and one entry through the
same owner-session API surface the web client uses. Gradle receives only an exchange directory path. Afterwards the
driver checks, as the owner, that the Kotlin capture-only and phone writes appear in the owner's journal day.
Everything is deleted on exit. It never reads a configured or predecessor database.

The API runs from `backend.tests.ai_harness:app`: the production app with a scripted in-process provider
transport, so the owner can request and accept one AI proposal over real HTTP without any external call. The
Kotlin phone then reads that accepted revision through its existing queries (SP6.3).

SP7.1 adds the cross-client scenario (`CrossClientLiveLoopbackTest`): an independent second phone credential, a
revoked and an expired phone credential, a replacement credential for the same owner and URL, a phone credential
of a separate disposable owner database, and an unused loopback URL for a changed destination. The production
native outbox drains run over real HTTP; the driver then checks the owner's day, receipts and bytes.
"""

import hashlib
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.auth import issue_device  # noqa: E402
from backend.storage import Storage  # noqa: E402

PORT = int(os.environ.get("DAYMOTE_LIVE_PORT", "18475"))
ORIGIN = "http://127.0.0.1:18471"
DAY = "2026-11-29"
INTEGRATION_DAY = "2026-11-30"
WEB_TEXT = "  Web entry for Kotlin İ 🧪\r\n"
AI_TEXT = "  kotlin reads the accepted proposal from the web owner\r\n"
AI_ACCEPTED = "Kotlin reads the accepted proposal from the web owner."


def call(base, method, path, headers=None, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(base + path, data=data, method=method, headers={
        **({"Content-Type": "application/json"} if body is not None else {}), **(headers or {}),
    })
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.headers, json.loads(response.read() or b"null")
    except urllib.error.HTTPError as error:
        return error.code, error.headers, json.loads(error.read() or b"null")


def wait_ready(base):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            if call(base, "GET", "/health")[0] == 200:
                return
        except OSError:
            time.sleep(0.2)
    raise RuntimeError(f"Live API did not start on port {PORT}.")


def stop_server(server: subprocess.Popen) -> None:
    if server.poll() is None:
        if os.name == "nt":
            # A Windows venv launcher can leave its child interpreter running after terminate().
            subprocess.run(
                ["taskkill.exe", "/PID", str(server.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=True,
            )
        else:
            server.terminate()
    server.wait(10)


def main(gradle_command: list[str]) -> int:
    if not gradle_command:
        print(__doc__)
        return 2
    with tempfile.TemporaryDirectory(prefix="daymote-live-") as directory:
        database = Path(directory) / "live.sqlite3"
        storage = Storage(database)
        storage.initialize()
        expires_at = int(time.time()) + 3600
        _, phone_token = issue_device(storage, "phone", expires_at)
        _, capture_token = issue_device(storage, "capture", expires_at)
        # SP7.1 scoped credentials. The revoked and expired ones belong to this owner; the foreign one does not.
        _, phone_b_token = issue_device(storage, "phone", expires_at)
        _, replacement_token = issue_device(storage, "phone", expires_at)
        revoked_id, revoked_token = issue_device(storage, "phone", expires_at)
        storage.revoke_device(revoked_id, int(time.time()))
        _, expired_token = issue_device(storage, "phone", int(time.time()) - 60)
        foreign = Storage(Path(directory) / "foreign.sqlite3")
        foreign.initialize()
        _, foreign_token = issue_device(foreign, "phone", expires_at)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            unreachable = f"http://127.0.0.1:{probe.getsockname()[1]}/api/v1"
        owner_secret = secrets.token_urlsafe(32)
        environment = {
            **os.environ, "DAYMOTE_DB_PATH": str(database), "DAYMOTE_OWNER_SECRET": owner_secret,
            "DAYMOTE_MEDIA_ROOT": str(database.with_name("live-media")),
            "DAYMOTE_SECURE_COOKIE": "false", "DAYMOTE_WEB_ORIGIN": ORIGIN, "DAYMOTE_JOURNAL_ZONE": "Europe/Istanbul",
        }
        server = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "backend.tests.ai_harness:app", "--host", "127.0.0.1", "--port", str(PORT), "--no-access-log"],
            cwd=ROOT, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        try:
            base = f"http://127.0.0.1:{PORT}"
            wait_ready(base)
            status, headers, login = call(base, "POST", "/api/v1/auth/login", {"Origin": ORIGIN}, {"credential": owner_secret})
            assert status == 200, status
            cookie = headers.get("set-cookie").split(";", 1)[0]
            owner = {"Origin": ORIGIN, "X-CSRF-Token": login["csrf_token"], "Cookie": cookie}
            item = {"id": str(uuid4()), "capture_method": "text", "source": "web",
                    "captured_at": "2026-11-29T10:00:00.000Z", "original_text": WEB_TEXT}
            status, _, web_memory = call(base, "POST", "/api/v1/memories", owner, item)
            assert status == 201, status
            # The owner session requests and accepts one proposal. Device tokens may not refine.
            ai_item = {"id": str(uuid4()), "capture_method": "text", "source": "web",
                       "captured_at": "2026-11-29T10:30:00.000Z", "original_text": AI_TEXT}
            assert call(base, "POST", "/api/v1/memories", owner, ai_item)[0] == 201
            refine_body = {"id": str(uuid4()), "expected_version": 0, "source": "current"}
            refine_path = f"/api/v1/memories/{ai_item['id']}/refinements"
            for token in (phone_token, capture_token):
                denied = call(base, "POST", refine_path, {"Authorization": f"Bearer {token}"}, refine_body)[0]
                assert denied == 403, denied
            status, _, proposal = call(base, "POST", refine_path, owner, refine_body)
            assert (status, proposal["state"], proposal["proposal"]["text"]) == (201, "proposed", AI_ACCEPTED), status
            status, _, accepted = call(base, "POST", f"{refine_path}/{refine_body['id']}/accept", owner,
                                       {"revision_id": str(uuid4()), "expected_version": 0})
            assert (status, accepted["kind"], accepted["provenance"]) == (201, "accepted", "owner_acceptance"), status
            integration_web = {"id": str(uuid4()), "capture_method": "text", "source": "web",
                               "captured_at": f"{INTEGRATION_DAY}T07:00:00.000000Z", "original_text": "  SP7.1 web owner entry\r\n"}
            status, _, integration_web = call(base, "POST", "/api/v1/memories", owner, integration_web)
            assert status == 201, status
            exchange = Path(directory) / "exchange"
            exchange.mkdir()
            original = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 800
            (exchange / "photo.png").write_bytes(original)
            shutil.copyfile(ROOT / "backend/tests/fixtures/sp34/photo.png", exchange / "camera.png")
            shutil.copyfile(ROOT / "android/mobile/src/androidTest/assets/tone.m4a", exchange / "tone.m4a")
            shutil.copyfile(ROOT / "backend/tests/fixtures/sp34/clip.mp4", exchange / "clip.mp4")
            shutil.copyfile(ROOT / "backend/tests/fixtures/sp34/tone.wav", exchange / "tone.wav")
            (exchange / "input.json").write_text(json.dumps({
                "api": base + "/api/v1", "phone_token": phone_token, "capture_token": capture_token, "day": DAY,
                "web_memory": web_memory, "ai_memory": ai_item, "ai_accepted_text": AI_ACCEPTED, "capture_at": "2026-11-29T09:15:00.123456Z", "phone_at": "2026-11-29T09:20:00.654321Z",
                "phone_b_token": phone_b_token, "replacement_phone_token": replacement_token,
                "revoked_phone_token": revoked_token, "expired_phone_token": expired_token,
                "foreign_phone_token": foreign_token, "unreachable_api": unreachable,
                "integration_day": INTEGRATION_DAY, "integration_web_memory": integration_web,
            }), encoding="utf-8")
            result = subprocess.run(gradle_command, cwd=ROOT, env={**os.environ, "DAYMOTE_LIVE_EXCHANGE": str(exchange)})
            if result.returncode:
                return result.returncode
            output_file = exchange / "output.json"
            if not output_file.is_file():
                print("FAIL LiveLoopbackTest did not run. Check that DAYMOTE_LIVE_EXCHANGE reached the test JVM.")
                return 1
            output = json.loads(output_file.read_text(encoding="utf-8"))
            status, _, page = call(base, "GET", f"/api/v1/memories?day={DAY}", owner)
            assert status == 200, status
            rows = {row["id"]: row for row in page["items"]}
            assert rows[web_memory["id"]]["original_text"] == WEB_TEXT
            captured = rows[output["capture_id"]]
            assert (captured["source"], captured["capture_method"]) == ("wear", "dictation"), captured["source"]
            assert captured["transcript_segments"] == ["Watch segment one", "  segment two 💡\n"]
            assert captured["original_transcript"] == "Watch segment one\n  segment two 💡\n"
            assert captured["current_revision"]["text"] == "Watch reviewed"
            assert captured["received_at"] == output["capture_received_at"]
            typed = rows[output["phone_id"]]
            assert (typed["original_text"], typed["version"], typed["current_revision"]["text"]) == (
                "  Phone original\r\n", 2, "Phone revision")
            assert [row["id"] for row in page["items"]] == sorted(rows, key=lambda key: (rows[key]["captured_at"], key))
            denied = call(base, "GET", f"/api/v1/memories?day={DAY}", {"Authorization": f"Bearer {capture_token}"})[0]
            assert denied == 403, denied
            media_file = exchange / "media-output.json"
            if not media_file.is_file():
                print("FAIL Kotlin live media test did not run.")
                return 1
            media = json.loads(media_file.read_text(encoding="utf-8"))
            assert media["memory_id"] in rows
            path = f"/api/v1/memories/{media['memory_id']}/assets/{media['asset_id']}/content"
            with urllib.request.urlopen(urllib.request.Request(base + path, headers=owner), timeout=15) as response:
                retrieved = response.read()
            assert retrieved == original
            assert hashlib.sha256(retrieved).hexdigest() == media["sha256"]
            phone_media = json.loads((exchange / "phone-media-output.json").read_text(encoding="utf-8"))
            for entry in phone_media:
                memory_id, asset_id, original_name = (entry[key] for key in ("memory_id", "asset_id", "fixture"))
                row = rows[memory_id]
                assert row["original_text"] is None and row["original_transcript"] is None
                if original_name == "tone.m4a":
                    assert row["capture_method"] == "audio_recording" and row["original_audio_asset_id"] == asset_id
                else:
                    assert row["capture_method"] == "media_import" and row["original_note"] == "Synthetic camera note"
                path = f"/api/v1/memories/{memory_id}/assets/{asset_id}/content"
                with urllib.request.urlopen(urllib.request.Request(base + path, headers=owner), timeout=15) as response:
                    assert response.read() == (exchange / original_name).read_bytes()
            if not (exchange / "ai-output.json").is_file():
                print("FAIL Kotlin accepted AI revision read did not run.")
                return 1
            ai_row = rows[ai_item["id"]]
            assert (ai_row["original_text"], ai_row["version"], ai_row["current_revision"]["text"]) == (
                AI_TEXT, 1, AI_ACCEPTED)
            print("PASS Kotlin phone read a web-accepted AI revision and the unchanged original through existing "
                  "queries; phone and capture-only tokens were denied refinement and capture-only was denied the read.")
            print("PASS phone photo and AAC/MP4 originals with owner byte equality.")
            deleted = json.loads((exchange / "phone-delete-output.json").read_text(encoding="utf-8"))["memory_id"]
            assert call(base, "GET", f"/api/v1/memories/{deleted}", owner)[0] == 404
            assert deleted not in rows
            print("PASS phone delete grant tombstoned a memory, confirmed by the owner session.")
            native_file = exchange / "native-media-output.json"
            if not native_file.is_file():
                print("FAIL phone capture-to-outbox chain did not run. Include MediaCaptureLiveTest before "
                      "MediaLiveLoopbackTest in the Gradle command.")
                return 1
            native_media = json.loads(native_file.read_text(encoding="utf-8"))
            assert len(native_media) == 4, native_media
            # fixture: (capture method, note, kind, MIME, references original audio)
            expected = {
                "camera.png": ("media_import", "Synthetic camera note", "image", "image/png", False),
                "tone.m4a": ("audio_recording", None, "audio", "audio/mp4", True),
                "clip.mp4": ("media_import", None, "video", "video/mp4", False),
                "tone.wav": ("media_import", "Imported audio note", "audio", "audio/wav", False),
            }
            seen = set()
            for entry in native_media:
                status, _, row = call(base, "GET", f"/api/v1/memories/{entry['memory_id']}", owner)
                assert status == 200, status
                assert (row["state"], row["source"]) == ("ready", "android"), (row["state"], row["source"])
                assert row["original_text"] is None and row["original_transcript"] is None
                assert row["transcript_segments"] == []
                handoff = Path(entry["handoff"]).read_bytes()
                name = next(candidate for candidate in expected if (exchange / candidate).read_bytes() == handoff)
                method, note, kind, mime, references_audio = expected[name]
                assert (row["capture_method"], row["original_note"]) == (method, note), (name, row["capture_method"])
                assert row["original_audio_asset_id"] == (entry["asset_id"] if references_audio else None), name
                [asset] = row["assets"]
                assert (asset["id"], asset["kind"], asset["mime_type"]) == (entry["asset_id"], kind, mime), (name, asset)
                fixture = exchange / name
                seen.add(name)
                path = f"/api/v1/memories/{entry['memory_id']}/assets/{entry['asset_id']}/content"
                with urllib.request.urlopen(urllib.request.Request(base + path, headers=owner), timeout=15) as response:
                    retrieved = response.read()
                assert retrieved == fixture.read_bytes()
                assert hashlib.sha256(retrieved).hexdigest() == entry["sha256"]
            assert seen == set(expected), seen
            print("PASS phone MediaCapture handed camera photo, recording, camera video and an imported WAV to the outbox "
                  "contract; shared MediaFiles staging and drainMedia finalized all four with owner byte equality.")
            integration_file = exchange / "integration-output.json"
            if not integration_file.is_file():
                print("FAIL SP7.1 CrossClientLiveLoopbackTest did not run. Include it in the Gradle command.")
                return 1
            integration = json.loads(integration_file.read_text(encoding="utf-8"))
            status, _, day_page = call(base, "GET", f"/api/v1/memories?day={INTEGRATION_DAY}", owner)
            assert status == 200, status
            day_rows = {row["id"]: row for row in day_page["items"]}
            assert list(day_rows) == integration["order"], "SP7.1 owner day order differs from the Kotlin view"
            assert len(day_page["items"]) == len(set(day_rows)), "Duplicate records after replay"
            assert day_rows[integration_web["id"]]["original_text"] == integration_web["original_text"]
            dictation = day_rows[integration["dictation_id"]]
            assert dictation["transcript_segments"] == ["Native dictation one", "  two ü\n"]
            assert datetime.fromisoformat(dictation["received_at"]) == datetime.fromisoformat(
                integration["dictation_received_at"].replace("Z", "+00:00"))
            assert (dictation["version"], dictation["current_revision"]["id"]) == (1, integration["revision_id"])
            for hidden in ("blocked_id", "foreign_id", "elsewhere_id"):
                assert integration[hidden] not in day_rows, hidden
            assert call(base, "GET", f"/api/v1/memories/{integration['blocked_id']}", owner)[0] == 404
            assert call(base, "GET", f"/api/v1/memories/{integration['foreign_id']}", owner)[0] == 404
            for entry in integration["media"]:
                path = f"/api/v1/memories/{entry['memory_id']}/assets/{entry['asset_id']}/content"
                with urllib.request.urlopen(urllib.request.Request(base + path, headers=owner), timeout=15) as response:
                    retrieved = response.read()
                assert retrieved == (exchange / entry["fixture"]).read_bytes()
                assert hashlib.sha256(retrieved).hexdigest() == entry["sha256"]
            print("PASS SP7.1 cross-client: native outbox lost-ack replay kept one record, its receipt and the "
                  "independent phone's revision; capture-only text, web entry and native media share the owner's "
                  "day in capture order; a conflicting item, revoked/expired/foreign credentials, another destination "
                  "and a rejected upload never blocked unrelated work or reached the journal.")
            print("PASS live loopback: Kotlin phone read the web entry, capture-only write reached the owner's day "
                  "without read access, and media streamed and finalized with byte-identical owner retrieval over "
                  "real HTTP, SQLite and private filesystem storage.")
            return 0
        finally:
            stop_server(server)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
