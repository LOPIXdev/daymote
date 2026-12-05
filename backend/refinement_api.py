"""Owner-only AI refinement endpoints. Authentication, CSRF and ownership are checked before any outbound call."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict

from backend.ai_editor import PROMPT_VERSION
from backend.auth import Permission, Principal, require_access
from backend.memory import Version
from backend.memory_api import RevisionResponse, UtcStamp, require_empty_body, require_json
from backend.memory_storage import RevisionConflict
from backend.refinement_storage import NotRefinable, RefinementBusy, RefinementIdConflict, RefinementStateConflict

router = APIRouter()
Refiner = Annotated[Principal, Depends(require_access(Permission.REFINE))]
State = Literal["pending", "proposed", "unchanged", "failed", "rejected", "accepted", "interrupted"]


class AiStatus(BaseModel):
    enabled: bool
    reason: Literal["configured", "not_configured", "invalid_configuration"]
    provider: str | None
    model: str | None
    prompt_version: str


class RefineBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    expected_version: Version
    source: Literal["original", "current"] = "original"


class AcceptBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision_id: UUID
    expected_version: Version


class Proposal(BaseModel):
    id: UUID
    text: str | None
    note: str | None


class RefinementResponse(BaseModel):
    id: UUID
    memory_id: UUID
    state: State
    source: Literal["original", "current"]
    input_version: int
    source_revision_id: UUID | None
    provider: str
    model: str
    prompt_version: str
    started_at: UtcStamp
    finished_at: UtcStamp | None
    decided_at: UtcStamp | None
    failure: str | None
    proposal: Proposal | None
    acceptable: bool
    accepted_revision_id: UUID | None
    latency_ms: int | None
    input_tokens: int | None
    output_tokens: int | None


@router.get("/ai/status")
def ai_status(request: Request, _principal: Refiner) -> AiStatus:
    refiner = request.app.state.refiner
    if refiner is None:
        reason = request.app.state.ai_reason
        return AiStatus(enabled=False, reason=reason, provider=None, model=None, prompt_version=PROMPT_VERSION)
    return AiStatus(enabled=True, reason="configured", provider=refiner.provider, model=refiner.model,
                    prompt_version=refiner.prompt_version)


@router.post("/memories/{memory_id}/refinements", status_code=201, dependencies=[Depends(require_json)])
def refine_memory(
    request: Request, response: Response, principal: Refiner, memory_id: UUID, body: RefineBody,
) -> RefinementResponse:
    try:
        created, record = request.app.state.refinements.run(
            principal.owner_id, memory_id, body.id, body.expected_version, body.source, request.app.state.refiner,
        )
    except RefinementIdConflict:
        raise HTTPException(409, "refinement_id_conflict") from None
    except NotRefinable as error:
        raise HTTPException(503 if error.code == "ai_disabled" else 422, error.code) from None
    except LookupError:
        raise HTTPException(404, "memory_not_found") from None
    except RevisionConflict:
        raise HTTPException(409, "revision_conflict") from None
    except RefinementBusy:
        raise HTTPException(409, "refinement_busy") from None
    if not created:
        response.status_code = 202 if record["state"] == "pending" else 200
    return RefinementResponse.model_validate(record)


@router.get("/memories/{memory_id}/refinements/{request_id}")
def read_refinement(request: Request, principal: Refiner, memory_id: UUID, request_id: UUID) -> RefinementResponse:
    record = request.app.state.refinements.get(principal.owner_id, memory_id, request_id)
    if record is None:
        raise HTTPException(404, "refinement_not_found")
    return RefinementResponse.model_validate(record)


@router.post("/memories/{memory_id}/refinements/{request_id}/accept", status_code=201,
             dependencies=[Depends(require_json)])
def accept_refinement(
    request: Request, response: Response, principal: Refiner, memory_id: UUID, request_id: UUID, body: AcceptBody,
) -> RevisionResponse:
    try:
        created, revision = request.app.state.refinements.accept(
            principal.owner_id, memory_id, request_id, body.revision_id, body.expected_version,
        )
    except LookupError:
        raise HTTPException(404, "refinement_not_found") from None
    except RevisionConflict:
        raise HTTPException(409, "revision_conflict") from None
    except RefinementStateConflict:
        raise HTTPException(409, "refinement_not_acceptable") from None
    if not created:
        response.status_code = 200
    return RevisionResponse.model_validate(revision)


@router.post("/memories/{memory_id}/refinements/{request_id}/reject", dependencies=[Depends(require_empty_body)])
def reject_refinement(request: Request, principal: Refiner, memory_id: UUID, request_id: UUID) -> RefinementResponse:
    try:
        record = request.app.state.refinements.reject(principal.owner_id, memory_id, request_id)
    except LookupError:
        raise HTTPException(404, "refinement_not_found") from None
    except RefinementStateConflict:
        raise HTTPException(409, "refinement_not_acceptable") from None
    return RefinementResponse.model_validate(record)
