import hmac
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from time import time
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, Response

SESSION_COOKIE = "daymote_session"
SESSION_SECONDS = 12 * 60 * 60
API_PREFIX = "/api/v1"
SECRET_PATTERN = re.compile(r"[A-Za-z0-9_-]{43,128}")


@dataclass(frozen=True)
class Settings:
    db_path: Path
    web_origin: str
    secure_cookie: bool
    owner_secret: str = field(repr=False)
    device_token: str = field(repr=False)

    @classmethod
    def from_environment(cls) -> "Settings":
        owner = required_secret("DAYMOTE_OWNER_SECRET")
        device = required_secret("DAYMOTE_DEVICE_TOKEN")
        if secret_matches(owner, device):
            raise RuntimeError("Daymote owner and device credentials must be distinct.")
        cookie_mode = os.environ.get("DAYMOTE_SECURE_COOKIE", "true")
        if cookie_mode not in {"true", "false"}:
            raise RuntimeError("DAYMOTE_SECURE_COOKIE must be true or false.")
        secure = cookie_mode == "true"
        origin = os.environ.get("DAYMOTE_WEB_ORIGIN", "" if secure else "http://127.0.0.1:18471")
        if not valid_origin(origin, secure):
            raise RuntimeError("DAYMOTE_WEB_ORIGIN must be an HTTPS origin or an HTTP loopback origin in local mode.")
        db_path = os.environ.get("DAYMOTE_DB_PATH", "./data/daymote.sqlite3")
        if not db_path.strip() or db_path == ":memory:":
            raise RuntimeError("DAYMOTE_DB_PATH must identify a persistent SQLite file.")
        return cls(Path(db_path), origin, secure, owner, device)


def required_secret(name: str) -> str:
    secret = os.environ.get(name, "")
    if not SECRET_PATTERN.fullmatch(secret):
        raise RuntimeError(f"{name} must be a generated URL-safe secret (43 to 128 characters).")
    return secret


def valid_origin(origin: str, secure: bool) -> bool:
    try:
        url = urlsplit(origin)
        if url.port is not None and not 0 < url.port <= 65535:
            return False
    except ValueError:
        return False
    if not re.fullmatch(r"https?://(?:[a-z0-9.-]+|\[::1\])(?::[0-9]+)?", origin):
        return False
    if secure:
        return url.scheme == "https"
    return url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost", "::1"}


def secret_matches(provided: str, expected: str) -> bool:
    return hmac.compare_digest(provided.encode("utf-8", errors="surrogatepass"), expected.encode("ascii"))


def require_origin(request: Request) -> None:
    if request.headers.get("origin") != request.app.state.settings.web_origin:
        raise HTTPException(403, "origin_not_allowed")


def session_hash(settings: Settings, token: str) -> bytes:
    return hmac.digest(settings.owner_secret.encode("ascii"), token.encode("ascii"), "sha256")


def csrf_token(session: str) -> str:
    return hmac.digest(session.encode("ascii"), b"daymote-csrf-v1", "sha256").hex()


def cookie_token(request: Request) -> str | None:
    token = request.cookies.get(SESSION_COOKIE, "")
    return token if SECRET_PATTERN.fullmatch(token) else None


def unauthorized() -> HTTPException:
    return HTTPException(401, "unauthorized", headers={"WWW-Authenticate": "Bearer"})


def require_session(request: Request) -> bytes:
    token = cookie_token(request)
    if token is None:
        raise unauthorized()
    digest = session_hash(request.app.state.settings, token)
    if not request.app.state.storage.has_session(digest, int(time())):
        raise unauthorized()
    if request.method != "GET":
        require_origin(request)
        if not secret_matches(request.headers.get("x-csrf-token", ""), csrf_token(token)):
            raise HTTPException(403, "invalid_csrf_token")
    return digest


def require_capture_access(request: Request) -> None:
    authorization = request.headers.get("authorization")
    if authorization is None:
        require_session(request)
        return
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not secret_matches(token, request.app.state.settings.device_token):
        raise unauthorized()


def login(request: Request, response: Response, credential: str) -> dict[str, str]:
    settings = request.app.state.settings
    if not secret_matches(credential, settings.owner_secret):
        raise unauthorized()
    token = secrets.token_urlsafe(32)
    previous = cookie_token(request)
    now = int(time())
    request.app.state.storage.put_session(
        session_hash(settings, token),
        now + SESSION_SECONDS,
        now,
        session_hash(settings, previous) if previous else None,
    )
    response.set_cookie(
        SESSION_COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
        secure=settings.secure_cookie, samesite="strict", path=API_PREFIX,
    )
    return {"csrf_token": csrf_token(token)}


def logout(request: Request) -> Response:
    digest = require_session(request)
    request.app.state.storage.delete_session(digest)
    response = Response(status_code=204)
    response.delete_cookie(
        SESSION_COOKIE, httponly=True, secure=request.app.state.settings.secure_cookie,
        samesite="strict", path=API_PREFIX,
    )
    return response
