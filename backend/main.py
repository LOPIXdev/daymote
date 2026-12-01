import json
import os
import re
from contextlib import asynccontextmanager
from datetime import datetime
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints, field_validator
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import Message, Receive, Scope, Send

from backend.auth import (
    API_PREFIX, Permission, Principal, Settings, login, logout, require_access, require_origin, verify_device,
)
from backend.legacy_storage import CaptureBridgeStore, capture_record
from backend.memory import DEFAULT_JOURNAL_ZONE, RevisionWrite
from backend.memory_api import require_empty_body, require_json, router as memories_router
from backend.memory_storage import MemoryStore, RevisionConflict
from backend.storage import Storage
from backend.time_values import utc_stamp

MAX_REQUEST_BYTES = 256 * 1024
CAPTURE_DATE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])"
)


def preserve_text(text: str) -> str:
    if not text.strip():
        raise ValueError("Capture text must include a non-whitespace character.")
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Capture text must be valid Unicode.") from None
    return text


CaptureText = Annotated[
    str, StringConstraints(strict=True, min_length=1, max_length=10_000), AfterValidator(preserve_text)
]
Credential = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128)]


class CaptureCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    raw_text: CaptureText
    text: CaptureText | None = None
    captured_at: str
    source: Literal["web", "android", "wear", "ios_shortcut", "windows"]
    input_type: Literal["text", "voice"]

    @field_validator("captured_at")
    @classmethod
    def normalize_date(cls, value: str) -> str:
        if not CAPTURE_DATE.fullmatch(value):
            raise ValueError("Use a timestamp with an explicit UTC offset.")
        try:
            return utc_stamp(datetime.fromisoformat(value))
        except (ValueError, OverflowError):
            raise ValueError("Invalid capture timestamp.") from None

    @field_validator("text")
    @classmethod
    def reject_null_text(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("Omit text to use raw_text.")
        return value


class CaptureEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: CaptureText


class LoginBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credential: Credential


@asynccontextmanager
async def lifespan(application: FastAPI):
    settings = Settings.from_environment()
    bridge_mode = os.environ.get("DAYMOTE_ENABLE_CAPTURE_BRIDGE", "false")
    if bridge_mode not in {"true", "false"}:
        raise RuntimeError("DAYMOTE_ENABLE_CAPTURE_BRIDGE must be true or false.")
    if bridge_mode == "true" and settings.secure_cookie:
        raise RuntimeError("The capture bridge requires loopback HTTP development mode.")
    storage = Storage(settings.db_path)
    memories = MemoryStore(storage, os.environ.get("DAYMOTE_JOURNAL_ZONE", DEFAULT_JOURNAL_ZONE))
    storage.initialize()
    storage.activate_session_key(settings.session_key_id())
    application.state.settings = settings
    application.state.storage = storage
    application.state.memories = memories
    application.state.capture_bridge = CaptureBridgeStore(storage) if bridge_mode == "true" else None
    yield


class DaymoteApp(FastAPI):
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or (path != API_PREFIX and not path.startswith(API_PREFIX + "/")):
            await super().__call__(scope, receive, send)
            return

        # FastAPI's app-level size limiter can reply before user middleware runs.
        too_large = False
        body = b'{"detail":"request_too_large"}'

        async def send_private(message: Message) -> None:
            nonlocal too_large
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                too_large = message["status"] == 413
                if too_large:
                    headers["Content-Type"] = "application/json"
                    headers["Content-Length"] = str(len(body))
            if too_large and message["type"] == "http.response.body":
                if message.get("more_body", False):
                    return
                message = {"type": "http.response.body", "body": body}
            await send(message)

        await super().__call__(scope, receive, send_private)


app = DaymoteApp(
    title="Daymote", lifespan=lifespan, max_body_size=MAX_REQUEST_BYTES,
    openapi_url=None, redirect_slashes=False,
)
api = APIRouter(prefix=API_PREFIX, redirect_slashes=False)
def require_capture_bridge(request: Request) -> None:
    if request.app.state.capture_bridge is None:
        raise HTTPException(404, "capture_bridge_disabled")


# Loopback-only compatibility projection. Remove in SP2.4.
captures = APIRouter(prefix="/captures", dependencies=[Depends(require_capture_bridge)])
CaptureWriter = Annotated[Principal, Depends(require_access(Permission.CREATE))]
CaptureReader = Annotated[Principal, Depends(require_access(Permission.READ))]
CaptureEditor = Annotated[Principal, Depends(require_access(Permission.EDIT))]
CaptureDeleter = Annotated[Principal, Depends(require_access(Permission.DELETE))]


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _error: RequestValidationError) -> JSONResponse:
    # Validation errors can include submitted credentials or private capture content.
    return JSONResponse(status_code=422, content={"detail": "invalid_request"})


@app.exception_handler(StarletteHTTPException)
async def private_http_error(request: Request, error: StarletteHTTPException) -> Response:
    if request.url.path.startswith(API_PREFIX + "/") and error.status_code == 400 and error.detail != "unexpected_request_body":
        return JSONResponse(status_code=422, content={"detail": "invalid_request"})
    return await http_exception_handler(request, error)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@api.post("/auth/login")
def web_login(request: Request, response: Response, body: LoginBody) -> dict[str, str]:
    require_origin(request)
    require_json(request)
    return login(request, response, body.credential)


@api.post("/auth/logout", status_code=204, dependencies=[Depends(require_empty_body)])
def web_logout(request: Request) -> Response:
    return logout(request)


@api.get("/auth/device")
def device_enrollment(request: Request) -> dict[str, str | None]:
    return verify_device(request)


@captures.post("", status_code=201)
def create_capture(request: Request, response: Response, principal: CaptureWriter, body: CaptureCreate) -> dict[str, str]:
    fields = {
        "id": str(body.id),
        "raw_text": body.raw_text,
        "text": body.raw_text if body.text is None else body.text,
        "captured_at": body.captured_at,
        "source": body.source,
        "input_type": body.input_type,
    }
    original = json.dumps(fields, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    result, record = request.app.state.capture_bridge.create(
        principal.owner_id, fields, sha256(original.encode("ascii")).digest(),
    )
    can_read = Permission.READ in principal.permissions
    if record is None:
        raise HTTPException(409, result if can_read else "capture_id_conflict")
    if result == "existing":
        response.status_code = 200
    if can_read:
        return record
    return {key: record[key] for key in ("id", "captured_at", "received_at")}


@captures.get("")
def list_captures(request: Request, principal: CaptureReader) -> list[dict[str, str]]:
    return request.app.state.capture_bridge.list(principal.owner_id)


@captures.patch("/{capture_id}")
def edit_capture(request: Request, principal: CaptureEditor, capture_id: UUID, body: CaptureEdit) -> dict[str, str]:
    store = request.app.state.memories
    memory = store.get_memory(principal.owner_id, capture_id)
    if capture_record(memory) is None:
        raise HTTPException(404, "capture_not_found")
    current = memory["current_revision"]
    try:
        revision = store.write_revision(principal.owner_id, capture_id, RevisionWrite(
            id=uuid4(), kind="manual", expected_version=memory["version"], text=body.text,
            note=current["note"] if current else memory["original_note"],
        ))
    except LookupError:
        raise HTTPException(404, "capture_not_found") from None
    except RevisionConflict:
        raise HTTPException(409, "capture_version_conflict") from None
    return capture_record({**memory, "current_revision": revision})


@captures.delete("/{capture_id}", status_code=204)
async def delete_capture(request: Request, principal: CaptureDeleter, capture_id: UUID) -> Response:
    await require_empty_body(request)
    if not await run_in_threadpool(request.app.state.capture_bridge.delete, principal.owner_id, str(capture_id)):
        raise HTTPException(404, "capture_not_found")
    return Response(status_code=204)


api.include_router(captures)
api.include_router(memories_router)
app.include_router(api)
