import json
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

from backend.auth import API_PREFIX, Settings, login, logout, require_capture_access, require_origin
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
    storage.initialize()
    application.state.settings = settings
    application.state.storage = storage
    yield


app = FastAPI(
    title="Daymote", lifespan=lifespan, max_body_size=MAX_REQUEST_BYTES,
    openapi_url=None, redirect_slashes=False,
)
api = APIRouter(prefix=API_PREFIX, redirect_slashes=False)
captures = APIRouter(prefix="/captures", dependencies=[Depends(require_capture_access)])


@app.middleware("http")
async def prevent_private_response_caching(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith(API_PREFIX + "/"):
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


@captures.post("", status_code=201)
def create_capture(request: Request, response: Response, body: CaptureCreate) -> dict[str, str]:
    fields = {
        "id": str(body.id),
        "raw_text": body.raw_text,
        "text": body.raw_text if body.text is None else body.text,
        "captured_at": body.captured_at,
        "source": body.source,
        "input_type": body.input_type,
    }
    original = json.dumps(fields, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    result, record = request.app.state.storage.create_capture(fields, sha256(original.encode("ascii")).digest())
    if record is None:
        raise HTTPException(409, result)
    if result == "existing":
        response.status_code = 200
    return record


@captures.get("")
def list_captures(request: Request) -> list[dict[str, str]]:
    return request.app.state.storage.list_captures()


@captures.patch("/{capture_id}")
def edit_capture(request: Request, capture_id: UUID, body: CaptureEdit) -> dict[str, str]:
    record = request.app.state.storage.edit_capture(str(capture_id), body.text)
    if record is None:
        raise HTTPException(404, "capture_not_found")
    return record


@captures.delete("/{capture_id}", status_code=204, dependencies=[Depends(require_empty_body)])
def delete_capture(request: Request, capture_id: UUID) -> Response:
    request.app.state.storage.delete_capture(str(capture_id))
    return Response(status_code=204)


api.include_router(captures)
app.include_router(api)
