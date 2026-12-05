"""SP7.2 production-like local check of the real `python -m backend.run` entry point.

It uses a fresh temporary database and media root, a generated owner secret, Secure cookies with an HTTPS
origin placeholder, and loopback requests carrying the headers a same-origin TLS proxy would add. No TLS
terminator, external host or real credential is involved. The script checks startup, the single-process lock,
a forced stop and restart, and that server output never contains the generated secrets or private text.
"""

import json
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

REPOSITORY = Path(__file__).resolve().parents[1]
PYTHON = sys.executable
BASE = "http://127.0.0.1:18470"
ORIGIN = "https://daymote.example.invalid"
PROXY = {"X-Forwarded-Proto": "https", "X-Forwarded-For": "192.0.2.10", "Host": "daymote.example.invalid"}


def request(method: str, path: str, headers: dict | None = None, body: dict | None = None):
    data = None if body is None else json.dumps(body).encode()
    merged = {**PROXY, **(headers or {}), **({"Content-Type": "application/json"} if body is not None else {})}
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + path, data=data, headers=merged, method=method),
                                    timeout=10) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read()


def start(environment: dict, log: Path) -> subprocess.Popen:
    handle = log.open("ab")
    process = subprocess.Popen([PYTHON, "-m", "backend.run"], cwd=REPOSITORY, env=environment,
                               stdout=handle, stderr=subprocess.STDOUT)
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise SystemExit(f"API exited during startup with {process.returncode}.")
        try:
            if request("GET", "/health")[0] == 200:
                return process
        except OSError:
            time.sleep(0.2)
    raise SystemExit("API did not become ready.")


def stop(process: subprocess.Popen) -> None:
    # A forced stop is the harder case: no graceful shutdown, then a restart against the same files.
    subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
    process.wait(timeout=20)


def check(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit("FAIL " + message)
    print("PASS " + message)


def main() -> int:
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", 18470)) == 0:
            raise SystemExit("Port 18470 is already in use. Stop the other API first.")
    with TemporaryDirectory(prefix="daymote-prodlike-") as directory:
        root = Path(directory)
        secret = secrets.token_urlsafe(32)
        environment = {key: value for key, value in os.environ.items() if not key.startswith("DAYMOTE_")}
        environment.update(
            DAYMOTE_DB_PATH=str(root / "store" / "daymote.sqlite3"), DAYMOTE_MEDIA_ROOT=str(root / "store-media"),
            DAYMOTE_OWNER_SECRET=secret, DAYMOTE_SECURE_COOKIE="true", DAYMOTE_WEB_ORIGIN=ORIGIN,
            DAYMOTE_JOURNAL_ZONE="Europe/Istanbul", DAYMOTE_MEDIA_QUOTA_BYTES=str(256 * 1024 * 1024),
            DAYMOTE_MEDIA_STAGING_QUOTA_BYTES=str(128 * 1024 * 1024),
        )
        log = root / "api.log"
        process = start(environment, log)
        try:
            status, headers, body = request("POST", "/api/v1/auth/login", {"Origin": ORIGIN}, {"credential": secret})
            cookie = headers.get("set-cookie", "")
            check(status == 200 and all(part in cookie.lower() for part in ("httponly", "secure", "samesite=strict",
                                                                            "path=/api/v1")),
                  "owner login sets an HttpOnly, Secure, SameSite=Strict session cookie scoped to /api/v1")
            session = {"Origin": ORIGIN, "X-CSRF-Token": json.loads(body)["csrf_token"],
                       "Cookie": cookie.split(";", 1)[0]}
            check(request("POST", "/api/v1/auth/login", {"Origin": "https://attacker.invalid"},
                          {"credential": secret})[0] == 403, "login from another origin is refused")
            issued = subprocess.run([PYTHON, "-m", "backend.admin", "--db", environment["DAYMOTE_DB_PATH"],
                                     "issue-device", "phone", "--days", "1"], cwd=REPOSITORY, env=environment,
                                    capture_output=True, text=True, timeout=20)
            check(issued.returncode == 0, "the administrator CLI issues a device token while the API runs")
            token = json.loads(issued.stdout)["token"]
            phone = {"Authorization": f"Bearer {token}"}
            memory_id, private_text = str(uuid4()), "Production-like private text " + secrets.token_hex(4)
            memory = {"id": memory_id, "capture_method": "text", "source": "android",
                      "captured_at": "2026-12-05T09:00:00.000000Z", "original_text": private_text}
            check(request("POST", "/api/v1/memories", phone, memory)[0] == 201, "phone token creates a memory")
            status, headers, _ = request("GET", f"/api/v1/memories/{memory_id}", session)
            check(status == 200 and headers.get("cache-control") == "no-store", "owner session reads it with no-store")
            second = subprocess.run([PYTHON, "-m", "backend.run"], cwd=REPOSITORY, env=environment,
                                    capture_output=True, text=True, timeout=30)
            check(second.returncode != 0 and "Daymote storage is in use" in second.stdout + second.stderr,
                  "a second API process against the same store is refused by the storage lock")
        finally:
            stop(process)
        process = start(environment, log)
        try:
            status, _, body = request("GET", f"/api/v1/memories/{memory_id}", phone)
            check(status == 200 and json.loads(body)["original_text"] == private_text,
                  "after a forced stop and restart the record and device token are intact")
            check(request("GET", f"/api/v1/memories/{memory_id}", session)[0] == 200,
                  "the unexpired owner session survives a restart with the same secret")
        finally:
            stop(process)
        environment["DAYMOTE_OWNER_SECRET"] = secrets.token_urlsafe(32)
        process = start(environment, log)
        try:
            check(request("GET", f"/api/v1/memories/{memory_id}", session)[0] == 401,
                  "restarting with a rotated owner secret invalidates earlier sessions")
        finally:
            stop(process)
        output = log.read_text(encoding="utf-8", errors="replace") + second.stdout + second.stderr
        check(all(value not in output for value in (secret, token, private_text, environment["DAYMOTE_OWNER_SECRET"])),
              "server output contains no owner secret, device token or private text")
    return 0


if __name__ == "__main__":
    sys.exit(main())
