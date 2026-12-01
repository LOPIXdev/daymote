import os
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import Message, Receive, Scope, Send

from backend.auth import API_PREFIX, Settings, login, logout, require_origin, verify_device
from backend.media_policy import MediaPolicy, media_root_from_environment
from backend.media_storage import MediaRoot, MediaStore
from backend.memory import DEFAULT_JOURNAL_ZONE
from backend.media_api import router as media_router
from backend.memory_api import require_empty_body, require_json, router as memories_router
from backend.memory_storage import MemoryStore
from backend.storage import Storage

MAX_REQUEST_BYTES = 256 * 1024
Credential = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128)]


class LoginBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credential: Credential


@asynccontextmanager
async def lifespan(application: FastAPI):
    settings = Settings.from_environment()
    storage = Storage(settings.db_path)
    memories = MemoryStore(storage, os.environ.get("DAYMOTE_JOURNAL_ZONE", DEFAULT_JOURNAL_ZONE))
    media_policy = MediaPolicy.from_environment()
    media_root = media_root_from_environment(settings.db_path)
    storage.initialize()
    storage.activate_session_key(settings.session_key_id())
    media = MediaStore(storage, MediaRoot(media_root, storage.owner_id()), media_policy)
    # No request is in flight yet, so every staging attempt left by a previous process is interrupted.
    media.reconcile()
    application.state.media = media
    application.state.settings = settings
    application.state.storage = storage
    application.state.memories = memories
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


api.include_router(memories_router)
api.include_router(media_router)
app.include_router(api)
