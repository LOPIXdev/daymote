import hmac
import os
import re
import secrets
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from time import time
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import HTTPException, Request, Response

from backend.storage import Storage

SESSION_COOKIE = "daymote_session"
SESSION_SECONDS = 12 * 60 * 60
API_PREFIX = "/api/v1"
SECRET_PATTERN = re.compile(r"[A-Za-z0-9_-]{43,128}")
DEVICE_PATTERN = re.compile(r"dm1\.([a-f0-9]{32})\.(capture|phone)\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})")


class Permission(Enum):
    CREATE = "create"
    READ = "read"
    EDIT = "edit"
    DELETE = "delete"
    READ_MEDIA = "read_media"
    REFINE = "refine"  # AI refinement, proposals and decisions. Owner browser session only.


DEVICE_PERMISSIONS = {
    "capture": frozenset({Permission.CREATE}),
    "phone": frozenset({Permission.CREATE, Permission.READ, Permission.EDIT, Permission.DELETE, Permission.READ_MEDIA}),
}


@dataclass(frozen=True)
class Principal:
    owner_id: str
    permissions: frozenset[Permission]
    device_role: str | None = None
    device_id: str | None = None  # None for the owner browser session


def device_digest(token: str) -> bytes:
    return hmac.digest(b"daymote-device-v1", token.encode("ascii"), "sha256")


def issue_device(storage: Storage, role: str, expires_at: int) -> tuple[str, str]:
    owner_id = storage.owner_id()
    device_id = uuid4().hex
    token = f"dm1.{owner_id}.{role}.{device_id}.{secrets.token_urlsafe(32)}"
    storage.add_device(owner_id, device_id, role, device_digest(token), expires_at)
    return device_id, token


@dataclass(frozen=True)
class Settings:
    db_path: Path
    web_origin: str
    secure_cookie: bool
    owner_secret: str = field(repr=False)

    @classmethod
    def from_environment(cls) -> "Settings":
        owner = required_secret("DAYMOTE_OWNER_SECRET")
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
        return cls(Path(db_path), origin, secure, owner)

    def session_key_id(self) -> bytes:
        return hmac.digest(self.owner_secret.encode("ascii"), b"daymote-session-key-v2", "sha256")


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
    if request.headers.getlist("origin") != [request.app.state.settings.web_origin]:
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


def require_session(request: Request) -> tuple[str, bytes]:
    token = cookie_token(request)
    if token is None:
        raise unauthorized()
    digest = session_hash(request.app.state.settings, token)
    owner_id = request.app.state.storage.session_owner(digest, int(time()))
    if owner_id is None:
        raise unauthorized()
    if request.method not in ("GET", "HEAD"):
        require_origin(request)
    csrf = request.headers.getlist("x-csrf-token")
    if len(csrf) != 1 or not secret_matches(csrf[0], csrf_token(token)):
        raise HTTPException(403, "invalid_csrf_token")
    return owner_id, digest


def device_principal(request: Request, authorization: list[str]) -> Principal:
    if len(authorization) != 1:
        raise unauthorized()
    scheme, _, token = authorization[0].partition(" ")
    match = DEVICE_PATTERN.fullmatch(token) if scheme.lower() == "bearer" else None
    if match is None:
        raise unauthorized()
    owner_id, role, device_id, _ = match.groups()
    device = request.app.state.storage.active_device(owner_id, device_id, int(time()))
    if device is None or device["role"] != role or not hmac.compare_digest(device["token_hash"], device_digest(token)):
        raise unauthorized()
    return Principal(owner_id, DEVICE_PERMISSIONS[role], role, device_id)


def verify_device(request: Request) -> dict[str, str | None]:
    principal = device_principal(request, request.headers.getlist("authorization"))
    return {"owner_id": principal.owner_id, "role": principal.device_role}


def require_access(permission: Permission):
    def check(request: Request) -> Principal:
        authorization = request.headers.getlist("authorization")
        if authorization:
            principal = device_principal(request, authorization)
        else:
            owner_id, _ = require_session(request)
            principal = Principal(owner_id, frozenset(Permission))
        if permission not in principal.permissions:
            raise HTTPException(403, "insufficient_scope")
        return principal
    return check


def login(request: Request, response: Response, credential: str) -> dict[str, str]:
    settings = request.app.state.settings
    if not secret_matches(credential, settings.owner_secret):
        raise unauthorized()
    token = secrets.token_urlsafe(32)
    previous = cookie_token(request)
    now = int(time())
    owner_id = request.app.state.storage.put_session(
        session_hash(settings, token),
        now + SESSION_SECONDS,
        now,
        session_hash(settings, previous) if previous else None,
    )
    response.set_cookie(
        SESSION_COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
        secure=settings.secure_cookie, samesite="strict", path=API_PREFIX,
    )
    return {"csrf_token": csrf_token(token), "owner_id": owner_id}


def logout(request: Request) -> Response:
    if request.headers.getlist("authorization"):
        raise unauthorized()
    owner_id, digest = require_session(request)
    request.app.state.storage.delete_session(owner_id, digest)
    response = Response(status_code=204)
    response.delete_cookie(
        SESSION_COOKIE, httponly=True, secure=request.app.state.settings.secure_cookie,
        samesite="strict", path=API_PREFIX,
    )
    return response
