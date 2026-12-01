"""The canonical owner-scoped memory HTTP API."""

import hmac
import re
from base64 import urlsafe_b64decode, urlsafe_b64encode
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator
from starlette.concurrency import run_in_threadpool

from backend.auth import Permission, Principal, require_access
from backend.memory import MAX_DAY_PAGE, MAX_RANGE_DAYS, InitialReview, MemoryCreate, RevisionWrite, Version
from backend.memory_storage import MemoryCursor, RevisionConflict

router = APIRouter(prefix="/memories")
Writer = Annotated[Principal, Depends(require_access(Permission.CREATE))]
Reader = Annotated[Principal, Depends(require_access(Permission.READ))]
Editor = Annotated[Principal, Depends(require_access(Permission.EDIT))]
Deleter = Annotated[Principal, Depends(require_access(Permission.DELETE))]
UtcStamp = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$")]


class CreateMemory(MemoryCreate):
    initial_review: InitialReview | None = Field(default=None, exclude=True)


class CaptureReceipt(BaseModel):
    id: UUID
    captured_at: UtcStamp
    received_at: UtcStamp


class AssetStatus(BaseModel):
    id: UUID
    state: Literal["pending", "staging", "failed", "ready"]
    failure: str | None
    size_bytes: int
    sha256: str


class MediaReceipt(CaptureReceipt):
    """Content-free receipt for attachment-bearing memories, safe for the capture-only uploader."""

    state: Literal["pending", "ready"]
    assets: list[AssetStatus]


class RevisionResponse(BaseModel):
    id: UUID
    kind: Literal["manual", "accepted"]
    provenance: str
    input_version: int
    source_revision_id: UUID | None
    result_version: int
    created_at: UtcStamp
    text: str | None
    note: str | None


class AssetMetadata(BaseModel):
    id: UUID
    kind: Literal["image", "audio", "video"]
    display_filename: str
    mime_type: str
    size_bytes: int
    media_timestamp: str | None
    state: Literal["ready"]


class MemoryResponse(CaptureReceipt):
    capture_method: Literal["text", "dictation", "media_import", "audio_recording"]
    source: Literal["web", "android", "wear", "ios_shortcut", "windows"]
    capture_offset_minutes: int | None
    capture_zone: str | None
    original_text: str | None
    original_transcript: str | None
    transcript_segments: list[str]
    original_note: str | None
    original_audio_asset_id: UUID | None
    assets: list[AssetMetadata]
    state: Literal["ready"]
    version: int
    current_revision: RevisionResponse | None


class ManualRevision(InitialReview):
    id: UUID
    expected_version: Version


def calendar_date(value: str) -> date:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Use a calendar date in YYYY-MM-DD format.")
    return date.fromisoformat(value)


CalendarDate = Annotated[date, BeforeValidator(calendar_date)]


class MemoryQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    day: CalendarDate | None = None
    from_day: CalendarDate | None = None
    to_day: CalendarDate | None = None
    limit: int = Field(default=50, ge=1, le=MAX_DAY_PAGE)
    cursor: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def check_range(self):
        if self.day is not None and self.from_day is None and self.to_day is None:
            return self
        if self.day is None and self.from_day is not None and self.to_day is not None:
            if 0 <= (self.to_day - self.from_day).days < MAX_RANGE_DAYS:
                return self
        raise ValueError("Use one day or an inclusive range of at most 31 days.")

    def bounds(self) -> tuple[date, date]:
        if self.day is not None:
            return self.day, self.day
        return self.from_day, self.to_day


class MemoryList(BaseModel):
    journal_zone: str
    from_day: date
    to_day: date
    items: list[MemoryResponse]
    next_cursor: str | None


def require_json(request: Request) -> None:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HTTPException(415, "unsupported_media_type")


async def require_empty_body(request: Request) -> None:
    if await request.body():
        raise HTTPException(400, "unexpected_request_body")


def cursor_signature(key: bytes, owner: str, zone: str, first: date, last: date, payload: str) -> str:
    binding = f"daymote-memory-page-v1\0{owner}\0{zone}\0{first}\0{last}\0{payload}".encode("utf-8")
    return hmac.digest(key, binding, "sha256").hex()


def encode_cursor(key: bytes, cursor: MemoryCursor) -> str:
    value = f"{cursor.captured_at}|{cursor.id}".encode("ascii")
    payload = urlsafe_b64encode(value).decode("ascii").rstrip("=")
    return payload + "." + cursor_signature(key, cursor.owner_id, cursor.zone, cursor.first_day, cursor.last_day, payload)


def decode_cursor(value: str, key: bytes, owner: str, zone: str, first: date, last: date) -> MemoryCursor:
    try:
        payload, _, signature = value.partition(".")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", payload) or not re.fullmatch(r"[a-f0-9]{64}", signature):
            raise ValueError
        if not hmac.compare_digest(signature, cursor_signature(key, owner, zone, first, last, payload)):
            raise ValueError
        text = urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode("ascii")
        stamp, id_text = text.split("|")
        return MemoryCursor(owner, first, last, zone, stamp, UUID(id_text))
    except ValueError:
        raise HTTPException(422, "invalid_cursor") from None


@router.post("", status_code=201, dependencies=[Depends(require_json)])
def create_memory(
    request: Request, response: Response, principal: Writer, body: CreateMemory,
) -> MemoryResponse | MediaReceipt | CaptureReceipt:
    if body.assets:
        try:
            request.app.state.media.policy.check_manifest(body.assets)
        except ValueError:
            raise HTTPException(422, "media_limit_exceeded") from None
        if body.initial_review is not None:
            raise HTTPException(422, "invalid_request")
    result, record = request.app.state.memories.create_memory(
        principal.owner_id, body, review=body.initial_review, uploader=principal.device_id,
    )
    can_read = Permission.READ in principal.permissions
    if record is None:
        if result == "upload_not_authorized":
            raise HTTPException(403, result)
        raise HTTPException(409, result if can_read else "memory_id_conflict")
    if result == "existing":
        response.status_code = 200
    if record["assets"] and (record["state"] == "pending" or not can_read):
        return MediaReceipt.model_validate(request.app.state.media.receipt(principal.owner_id, body.id))
    if can_read:
        return MemoryResponse.model_validate(record)
    return CaptureReceipt(id=record["id"], captured_at=record["captured_at"], received_at=record["received_at"])


@router.get("")
def list_memories(request: Request, principal: Reader, query: Annotated[MemoryQuery, Query()]) -> MemoryList:
    store = request.app.state.memories
    zone = store.journal_zone.key
    first, last = query.bounds()
    key = request.app.state.settings.owner_secret.encode("ascii")
    after = None if query.cursor is None else decode_cursor(query.cursor, key, principal.owner_id, zone, first, last)
    try:
        page = store.list_range(principal.owner_id, first, last, limit=query.limit, after=after)
    except ValueError:
        raise HTTPException(422, "invalid_cursor" if after is not None else "invalid_request") from None
    return MemoryList(
        journal_zone=zone, from_day=first, to_day=last, items=[MemoryResponse.model_validate(row) for row in page.items],
        next_cursor=encode_cursor(key, page.next_cursor) if page.next_cursor else None,
    )


@router.get("/{memory_id}")
def read_memory(request: Request, principal: Reader, memory_id: UUID) -> MemoryResponse:
    record = request.app.state.memories.get_memory(principal.owner_id, memory_id)
    if record is None:
        raise HTTPException(404, "memory_not_found")
    return MemoryResponse.model_validate(record)


@router.get("/{memory_id}/revisions/{revision_id}")
def read_revision(request: Request, principal: Reader, memory_id: UUID, revision_id: UUID) -> RevisionResponse:
    record = request.app.state.memories.get_revision(principal.owner_id, memory_id, revision_id)
    if record is None or record["kind"] == "ai_proposal":
        raise HTTPException(404, "revision_not_found")
    return RevisionResponse.model_validate(record)


@router.post("/{memory_id}/revisions", status_code=201, dependencies=[Depends(require_json)])
def write_revision(request: Request, principal: Editor, memory_id: UUID, body: ManualRevision) -> RevisionResponse:
    revision = RevisionWrite(kind="manual", **body.model_dump())
    try:
        record = request.app.state.memories.write_revision(principal.owner_id, memory_id, revision)
    except LookupError:
        raise HTTPException(404, "memory_not_found") from None
    except RevisionConflict:
        raise HTTPException(409, "revision_conflict") from None
    return RevisionResponse.model_validate(record)


@router.delete("/{memory_id}", status_code=204)
async def delete_memory(request: Request, principal: Deleter, memory_id: UUID) -> Response:
    await require_empty_body(request)
    await run_in_threadpool(request.app.state.media.delete_memory, principal.owner_id, memory_id)
    return Response(status_code=204)
