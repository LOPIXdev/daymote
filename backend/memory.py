"""Validated inputs and journal time rules for the memory store."""

import re
from datetime import UTC, date, datetime, time, timedelta
from functools import cache
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, available_timezones

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from backend.time_values import utc_stamp

DEFAULT_JOURNAL_ZONE = "Europe/Istanbul"
MAX_ASSETS = 8
MAX_DAY_PAGE = 100
MAX_RANGE_DAYS = 31
CAPTURE_TIME = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])"
)
ASSET_MIME_TYPES = {
    "image": {"image/jpeg", "image/png", "image/webp"},
    "audio": {"audio/aac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"},
    "video": {"video/mp4", "video/webm"},
}


@cache
def iana_names() -> set[str]:
    return available_timezones()


def iana_zone(name: str) -> ZoneInfo:
    if name not in iana_names():
        raise ValueError("Use a valid IANA time zone name.")
    return ZoneInfo(name)


def journal_day_windows(day: date, zone: ZoneInfo) -> list[tuple[str, str]]:
    try:
        start, start_rollback = midnight(day, zone)
        end, end_rollback = midnight(day + timedelta(days=1), zone)
        windows = [(start, end)]
        if start_rollback is not None:
            rewind_at, second_midnight = start_rollback
            windows = [(start, rewind_at), (second_midnight, end)]
        if end_rollback is not None:
            windows.append(end_rollback)
        return [(utc_stamp(low), utc_stamp(high)) for low, high in windows if low < high]
    except (OverflowError, ValueError):
        raise ValueError("Journal day is outside the supported range.") from None


def midnight(day: date, zone: ZoneInfo) -> tuple[datetime, tuple[datetime, datetime] | None]:
    wall = datetime.combine(day, time.min)
    first = wall.replace(tzinfo=zone, fold=0).astimezone(UTC)
    alternate = wall.replace(tzinfo=zone, fold=1).astimezone(UTC)
    if first == alternate:
        return first, None
    if first.astimezone(zone).replace(tzinfo=None) != wall:
        # A forward jump skipped midnight. The next real instant starts the day.
        return date_transition(alternate, first, day, zone, entering=True), None
    before_alternate = alternate - timedelta(seconds=1)
    if before_alternate.astimezone(zone).date() < day:
        # A backward jump re-entered the previous date after the first midnight.
        return first, (date_transition(first, before_alternate, day, zone, entering=False), alternate)
    return first, None


def date_transition(low: datetime, high: datetime, day: date, zone: ZoneInfo, *, entering: bool) -> datetime:
    while high - low > timedelta(seconds=1):
        middle = low + timedelta(seconds=(high - low) // timedelta(seconds=2))
        if (middle.astimezone(zone).date() >= day) == entering:
            high = middle
        else:
            low = middle
    return high


def preserve_text(value: str) -> str:
    if not value.strip():
        raise ValueError("Text must contain a non-whitespace character.")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Text must be valid Unicode.") from None
    return value


def display_filename(value: str) -> str:
    preserve_text(value)
    if value in {".", ".."} or any(char in "/\\:" or not char.isprintable() for char in value):
        raise ValueError("Use a display filename without path components or control characters.")
    return value


Text = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=40_000), AfterValidator(preserve_text)]
Metadata = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128), AfterValidator(preserve_text)]
Filename = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=255), AfterValidator(display_filename)]
Digest = Annotated[str, StringConstraints(strict=True, pattern=r"^[a-f0-9]{64}$")]
ByteCount = Annotated[int, Field(strict=True, ge=1, le=2**63 - 1)]
Version = Annotated[int, Field(strict=True, ge=0, lt=2**63 - 1)]


class AssetManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    kind: Literal["image", "audio", "video"]
    display_filename: Filename
    mime_type: Metadata
    size_bytes: ByteCount
    sha256: Digest
    media_timestamp: Metadata | None = None

    @model_validator(mode="after")
    def check_mime(self):
        if self.mime_type not in ASSET_MIME_TYPES[self.kind]:
            raise ValueError("MIME type is unsupported for this attachment kind.")
        return self


class MemoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    capture_method: Literal["text", "dictation", "media_import", "audio_recording"]
    source: Literal["web", "android", "wear", "ios_shortcut", "windows"]
    captured_at: Metadata
    capture_offset_minutes: Annotated[int, Field(strict=True, ge=-1439, le=1439)] | None = None
    capture_zone: Metadata | None = None
    original_text: Text | None = None
    original_transcript: Text | None = None
    transcript_segments: Annotated[tuple[Text, ...], Field(max_length=40)] = ()
    original_note: Text | None = None
    original_audio_asset_id: UUID | None = None
    assets: Annotated[tuple[AssetManifest, ...], Field(max_length=MAX_ASSETS)] = ()

    @model_validator(mode="after")
    def check_create(self):
        self.capture_time()
        transcript = self.transcript()
        if len(transcript or "") > 40_000 or (
            self.original_transcript is not None and self.original_transcript != transcript
        ):
            raise ValueError("Transcript must match the accepted segments and fit the text limit.")
        if self.capture_method == "text" and self.original_text is None:
            raise ValueError("Text capture requires original text.")
        if self.capture_method == "dictation" and transcript is None:
            raise ValueError("Dictation requires an original transcript.")
        if self.capture_method in {"media_import", "audio_recording"} and not self.assets:
            raise ValueError("Media capture requires an attachment manifest.")
        if len({asset.id for asset in self.assets}) != len(self.assets):
            raise ValueError("Attachment IDs must be distinct within a memory.")
        if self.original_audio_asset_id is not None and not any(
            asset.id == self.original_audio_asset_id and asset.kind == "audio" for asset in self.assets
        ):
            raise ValueError("Original audio must reference an audio attachment in this memory.")
        if self.capture_method == "audio_recording" and self.original_audio_asset_id is None:
            raise ValueError("An audio recording requires an original audio attachment.")
        return self

    def transcript(self) -> str | None:
        if self.transcript_segments:
            return "\n".join(self.transcript_segments)
        return self.original_transcript

    def capture_time(self) -> tuple[str, int | None]:
        if not CAPTURE_TIME.fullmatch(self.captured_at):
            raise ValueError("Capture time requires an explicit UTC offset and at most six fractional digits.")
        instant = datetime.fromisoformat(self.captured_at)
        minutes = self.capture_offset_minutes
        if not self.captured_at.endswith(("Z", "-00:00")):
            supplied = instant.utcoffset() // timedelta(minutes=1)
            if minutes is not None and minutes != supplied:
                raise ValueError("Capture offset disagrees with the timestamp.")
            minutes = supplied
        try:
            canonical = utc_stamp(instant)
            if self.capture_zone is not None:
                offset = instant.astimezone(iana_zone(self.capture_zone)).utcoffset()
                if minutes is not None and offset != timedelta(minutes=minutes):
                    raise ValueError("Capture offset disagrees with the capture time zone.")
        except OverflowError:
            raise ValueError("Capture time is outside the supported range.") from None
        return canonical, minutes

    def snapshot(self) -> dict:
        data = self.model_dump(mode="json")
        data["captured_at"], data["capture_offset_minutes"] = self.capture_time()
        data["original_transcript"] = self.transcript()
        data["assets"].sort(key=lambda asset: asset["id"])
        return data


class RevisionWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    kind: Literal["manual", "ai_proposal", "accepted"]
    expected_version: Version
    text: Text | None = None
    note: Text | None = None
    proposal_id: UUID | None = None
    provenance: Metadata | None = None

    @model_validator(mode="after")
    def check_revision(self):
        if self.kind == "accepted":
            if self.proposal_id is None or any(value is not None for value in (self.text, self.note, self.provenance)):
                raise ValueError("Acceptance takes a proposal ID and uses that proposal's exact content.")
        elif self.proposal_id is not None or (self.text is None and self.note is None):
            raise ValueError("A manual revision or proposal requires text or a note.")
        elif (self.kind == "ai_proposal") != (self.provenance is not None):
            raise ValueError("Supply generator provenance for AI proposals.")
        return self


class InitialReview(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    text: Text | None = None
    note: Text | None = None

    @model_validator(mode="after")
    def check_content(self):
        if self.text is None and self.note is None:
            raise ValueError("A review requires text or a note.")
        return self
