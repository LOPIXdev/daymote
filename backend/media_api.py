"""Authenticated attachment transfer and retrieval over the SP3.1 private media store.

Flow: declare the memory and its asset manifest with `POST /api/v1/memories`, upload each original with
`PUT /api/v1/memories/{memory_id}/assets/{asset_id}/content` as a raw body, then confirm with
`POST /api/v1/memories/{memory_id}/finalize`. Reads use `GET`/`HEAD .../content` with optional single byte ranges.
"""

import re
import time
from collections.abc import Iterator
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

import anyio
import anyio.from_thread
import anyio.to_thread
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from backend.auth import Permission, Principal, require_access
from backend.media_policy import MAX_MEDIA_BODY
from backend.media_storage import MediaError, OriginalFile
from backend.memory_api import MediaReceipt, require_empty_body

router = APIRouter(prefix="/memories")
Uploader = Annotated[Principal, Depends(require_access(Permission.CREATE))]
MediaReader = Annotated[Principal, Depends(require_access(Permission.READ_MEDIA))]
RANGE = re.compile(r"bytes=(\d*)-(\d*)")

ERRORS = {
    "asset_not_found": (404, "asset_not_found"),
    "upload_in_progress": (409, "upload_in_progress"),
    "upload_superseded": (409, "upload_superseded"),
    "asset_conflict": (409, "asset_conflict"),
    "size_mismatch": (422, "size_mismatch"),
    "digest_mismatch": (422, "digest_mismatch"),
    "type_mismatch": (415, "type_mismatch"),
    "unsupported_media_type": (415, "unsupported_media_type"),
    "too_large": (413, "media_too_large"),
    "quota_exceeded": (507, "quota_exceeded"),
    "insufficient_storage": (507, "insufficient_storage"),
    "upload_timeout": (408, "upload_timeout"),
    "write_failed": (503, "write_failed"),
    "original_unavailable": (500, "original_unavailable"),
}


class UploadReceipt(BaseModel):
    memory_id: UUID
    asset_id: UUID
    state: str
    size_bytes: int
    sha256: str
    memory_state: str


def media_error(error: MediaError, principal: Principal) -> HTTPException:
    if error.code == "upload_not_authorized":
        # A principal without read access must not learn whether an unrelated memory exists.
        if Permission.READ in principal.permissions:
            return HTTPException(403, "upload_not_authorized")
        return HTTPException(404, "asset_not_found")
    status, detail = ERRORS.get(error.code, (500, "media_error"))
    return HTTPException(status, detail)


def content_type(request: Request) -> str | None:
    value = request.headers.get("content-type")
    return None if value is None else value.split(";", 1)[0].strip().lower()


def content_length(request: Request) -> int | None:
    values = request.headers.getlist("content-length")
    if not values:
        return None
    if len(values) != 1 or not re.fullmatch(r"[0-9]{1,15}", values[0]):
        raise HTTPException(422, "invalid_request")
    return int(values[0])


def request_chunks(request: Request, deadline: float) -> Iterator[bytes]:
    """Bridge the async request stream into the blocking store from a worker thread, under one deadline."""
    stream = request.stream()

    async def next_chunk() -> bytes:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise MediaError("upload_timeout")
        try:
            with anyio.fail_after(remaining):
                return await stream.__anext__()
        except TimeoutError:
            raise MediaError("upload_timeout") from None

    while True:
        try:
            chunk = anyio.from_thread.run(next_chunk)
        except StopAsyncIteration:
            return
        if chunk:
            yield chunk


def receipt_for(request: Request, principal: Principal, memory_id: UUID, *, verify_ready: bool = False) -> dict:
    """The owner and bound uploader can see pending manifests. Phones can also read ready receipts."""
    media = request.app.state.media
    try:
        receipt = media.receipt(
            principal.owner_id, memory_id, uploader=principal.device_id,
            read_ready=Permission.READ in principal.permissions, verify_ready=verify_ready,
        )
    except MediaError as error:
        if error.code == "upload_not_authorized" and Permission.READ not in principal.permissions:
            raise HTTPException(404, "memory_not_found") from None
        raise media_error(error, principal) from None
    if receipt is None:
        raise HTTPException(404, "memory_not_found")
    return receipt


@router.put(
    "/{memory_id}/assets/{asset_id}/content", status_code=201, max_body_size=MAX_MEDIA_BODY,
    responses={200: {"description": "Identical replay"}},
)
async def upload_content(
    request: Request, response: Response, principal: Uploader, memory_id: UUID, asset_id: UUID,
) -> UploadReceipt:
    media = request.app.state.media
    declared = content_length(request)
    mime_type = content_type(request)
    if mime_type is None:
        raise HTTPException(415, "unsupported_media_type")
    deadline = time.monotonic() + media.policy.upload_deadline_seconds
    try:
        result = await anyio.to_thread.run_sync(lambda: media.store_original(
            principal.owner_id, memory_id, asset_id, request_chunks(request, deadline),
            uploader=principal.device_id, declared_length=declared, content_type=mime_type,
        ))
    except MediaError as error:
        raise media_error(error, principal) from None
    asset = next(item for item in media.receipt(principal.owner_id, memory_id)["assets"] if item["id"] == str(asset_id))
    if result.status == "existing":
        response.status_code = 200
    return UploadReceipt(
        memory_id=memory_id, asset_id=asset_id, state=asset["state"], size_bytes=asset["size_bytes"],
        sha256=asset["sha256"], memory_state=result.memory_state,
    )


@router.get("/{memory_id}/status")
def media_status(request: Request, principal: Uploader, memory_id: UUID) -> MediaReceipt:
    return MediaReceipt.model_validate(receipt_for(request, principal, memory_id))


@router.post("/{memory_id}/finalize", dependencies=[Depends(require_empty_body)])
def finalize(request: Request, principal: Uploader, memory_id: UUID) -> MediaReceipt:
    """Confirm that every declared original is verified and durable. Idempotent."""
    receipt = receipt_for(request, principal, memory_id, verify_ready=True)
    if receipt["state"] != "ready" or any(asset["state"] != "ready" for asset in receipt["assets"]):
        raise HTTPException(409, "media_incomplete")
    return MediaReceipt.model_validate(receipt)


def byte_range(header: str | None, size: int) -> tuple[int, int] | None:
    """Parse one `bytes=` range. None means no usable Range header; ValueError means unsatisfiable or malformed."""
    if header is None:
        return None
    unit = header.split("=", 1)[0].strip().lower()
    if unit != "bytes":
        return None  # Unknown units are ignored (RFC 9110).
    match = RANGE.fullmatch(header.replace(" ", ""))
    if match is None or (not match[1] and not match[2]):
        raise ValueError("Use one bytes=start-end range.")
    if not match[1]:
        length = int(match[2])
        if length == 0:
            raise ValueError("Empty suffix range.")
        return max(size - length, 0), size - 1
    start = int(match[1])
    end = min(int(match[2]), size - 1) if match[2] else size - 1
    if start >= size or (match[2] and int(match[2]) < start):
        raise ValueError("Range is not satisfiable.")
    return start, end


def disposition(name: str) -> str:
    fallback = re.sub(r"[^A-Za-z0-9._ -]", "_", name)[:150] or "original"
    return f"inline; filename=\"{fallback}\"; filename*=UTF-8''{quote(name, safe='')}"


@router.api_route("/{memory_id}/assets/{asset_id}/content", methods=["GET", "HEAD"])
async def read_content(request: Request, principal: MediaReader, memory_id: UUID, asset_id: UUID) -> Response:
    media = request.app.state.media
    try:
        original: OriginalFile = await run_in_threadpool(media.open_original, principal.owner_id, memory_id, asset_id)
    except MediaError as error:
        raise media_error(error, principal) from None
    headers = {
        "Content-Type": original.mime_type, "Content-Disposition": disposition(original.display_filename),
        "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
    }
    try:
        selected = byte_range(request.headers.get("range"), original.size)
    except ValueError:
        original.close()
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{original.size}"})
    status, (start, end) = (200, (0, original.size - 1)) if selected is None else (206, selected)
    headers["Content-Length"] = str(end - start + 1)
    if status == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{original.size}"
    if request.method == "HEAD":
        original.close()
        return Response(status_code=status, headers=headers)

    def body() -> Iterator[bytes]:
        try:
            yield from original.chunks(start, end)
        finally:
            original.close()

    return StreamingResponse(body(), status_code=status, headers=headers, background=BackgroundTask(original.close))
