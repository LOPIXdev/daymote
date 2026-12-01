import json
import os
import re
from contextlib import asynccontextmanager
from datetime import datetime
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints, field_validator
from starlette.concurrency import run_in_threadpool

from backend.auth import (
    API_PREFIX, Permission, Principal, Settings, login, logout, require_access, require_origin, verify_device,
)
from backend.memory import DEFAULT_JOURNAL_ZONE
from backend.memory_storage import MemoryStore
from backend.storage import Storage, utc_stamp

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
    storage = Storage(settings.db_path)
    memories = MemoryStore(storage, os.environ.get("DAYMOTE_JOURNAL_ZONE", DEFAULT_JOURNAL_ZONE))
    storage.initialize()
    storage.activate_session_key(settings.session_key_id())
    application.state.settings = settings
    application.state.storage = storage
    application.state.memories = memories
    yield


app = FastAPI(
    title="Daymote", lifespan=lifespan, max_body_size=MAX_REQUEST_BYTES,
    openapi_url=None, redirect_slashes=False,
)
api = APIRouter(prefix=API_PREFIX, redirect_slashes=False)
# Temporary authenticated bridge for the inherited text clients, through SP2.3.
captures = APIRouter(prefix="/captures")
CaptureWriter = Annotated[Principal, Depends(require_access(Permission.CREATE))]
CaptureReader = Annotated[Principal, Depends(require_access(Permission.READ))]
CaptureEditor = Annotated[Principal, Depends(require_access(Permission.EDIT))]
CaptureDeleter = Annotated[Principal, Depends(require_access(Permission.DELETE))]


@app.middleware("http")
async def prevent_private_response_caching(request: Request, call_next):
    response = await call_next(request)
    if request.url.path == API_PREFIX or request.url.path.startswith(API_PREFIX + "/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _error: RequestValidationError) -> JSONResponse:
    # Validation errors can include submitted credentials or private capture content.
    return JSONResponse(status_code=422, content={"detail": "invalid_request"})


async def require_empty_body(request: Request) -> None:
    if await request.body():
        raise HTTPException(400, "unexpected_request_body")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@api.post("/auth/login")
def web_login(request: Request, response: Response, body: LoginBody) -> dict[str, str]:
    require_origin(request)
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HTTPException(415, "unsupported_media_type")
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
    result, record = request.app.state.storage.create_capture(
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
    return request.app.state.storage.list_captures(principal.owner_id)


@captures.patch("/{capture_id}")
def edit_capture(request: Request, principal: CaptureEditor, capture_id: UUID, body: CaptureEdit) -> dict[str, str]:
    record = request.app.state.storage.edit_capture(principal.owner_id, str(capture_id), body.text)
    if record is None:
        raise HTTPException(404, "capture_not_found")
    return record


@captures.delete("/{capture_id}", status_code=204)
async def delete_capture(request: Request, principal: CaptureDeleter, capture_id: UUID) -> Response:
    await require_empty_body(request)
    await run_in_threadpool(request.app.state.storage.delete_capture, principal.owner_id, str(capture_id))
    return Response(status_code=204)


api.include_router(captures)
app.include_router(api)
