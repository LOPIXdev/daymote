"""One documented policy for private media: limits, quotas, root safety and the format allowlist."""

import os
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

MIB = 1024 * 1024
GIB = 1024 * MIB
REPOSITORY = Path(__file__).resolve().parents[1]
SNIFF_BYTES = 64
# Route-level ceiling for one raw upload body. The service enforces the exact declared size within it.
MAX_MEDIA_BODY = 80 * MIB


@dataclass(frozen=True)
class MediaPolicy:
    """Server limits. Per-kind limits bound one original; per-memory limits bound one manifest."""

    kind_limits: dict[str, int] = field(default_factory=lambda: {"image": 15 * MIB, "audio": 25 * MIB, "video": 80 * MIB})
    max_assets_per_memory: int = 8
    max_bytes_per_memory: int = 160 * MIB
    quota_bytes: int = 2 * GIB
    staging_quota_bytes: int = 512 * MIB
    free_space_reserve_bytes: int = 64 * MIB
    stale_staging_seconds: int = 15 * 60
    upload_deadline_seconds: int = 10 * 60
    chunk_bytes: int = 64 * 1024

    def __post_init__(self) -> None:
        largest = max(self.kind_limits.values())
        if not 0 < largest <= self.staging_quota_bytes <= self.quota_bytes:
            raise RuntimeError("Media quotas must allow at least one largest original and staging within the total.")
        if largest > MAX_MEDIA_BODY:
            raise RuntimeError("Per-kind limits cannot exceed the upload route body limit.")
        if not 0 < self.upload_deadline_seconds < self.stale_staging_seconds:
            # A takeover is only possible after the previous attempt's own deadline has expired.
            raise RuntimeError("The upload deadline must be shorter than the stale attempt threshold.")
        if not 0 < self.max_bytes_per_memory <= self.quota_bytes or self.max_assets_per_memory < 1:
            raise RuntimeError("Per-memory media limits must be positive and within the total quota.")

    @classmethod
    def from_environment(cls) -> "MediaPolicy":
        values = {}
        for name, key in (("DAYMOTE_MEDIA_QUOTA_BYTES", "quota_bytes"), ("DAYMOTE_MEDIA_STAGING_QUOTA_BYTES", "staging_quota_bytes")):
            raw = os.environ.get(name)
            if raw is not None:
                if not re.fullmatch(r"[1-9][0-9]{0,15}", raw):
                    raise RuntimeError(f"{name} must be a positive whole number of bytes.")
                values[key] = int(raw)
        return cls(**values)

    def check_manifest(self, assets: Iterable) -> None:
        """Reject a declaration that could never be stored. SP3.2 calls this before accepting a manifest."""
        assets = list(assets)
        if len(assets) > self.max_assets_per_memory:
            raise ValueError("Too many attachments for one memory.")
        for asset in assets:
            if asset.size_bytes > self.kind_limits[asset.kind]:
                raise ValueError("Attachment exceeds the size limit for its kind.")
        if sum(asset.size_bytes for asset in assets) > self.max_bytes_per_memory:
            raise ValueError("Attachments exceed the total size limit for one memory.")


def default_media_root(db_path: Path) -> Path:
    """The default keeps each database's originals beside it, e.g. data/daymote.sqlite3 -> data/daymote-media."""
    return db_path.with_name(db_path.stem + "-media")


def media_root_from_environment(db_path: Path) -> Path:
    raw = os.environ.get("DAYMOTE_MEDIA_ROOT")
    if raw is not None and not raw.strip():
        raise RuntimeError("DAYMOTE_MEDIA_ROOT must name a private directory.")
    return check_media_root(Path(raw) if raw else default_media_root(db_path), db_path)


def is_link(path: Path) -> bool:
    return path.is_symlink() or path.is_junction()


def check_media_root(root: Path, db_path: Path) -> Path:
    """Refuse roots that are public, shared with source, predecessor-named, symlinked or a filesystem root."""
    absolute = Path(os.path.abspath(root))
    resolved = absolute.resolve()
    public = [REPOSITORY / "web", REPOSITORY / "backend", REPOSITORY / "android", REPOSITORY / "docs", REPOSITORY / "plan"]
    if absolute.parent == absolute or resolved.parent == resolved:
        raise RuntimeError("DAYMOTE_MEDIA_ROOT cannot be a filesystem root.")
    if any(is_link(component) for component in (absolute, *absolute.parents)):
        raise RuntimeError("DAYMOTE_MEDIA_ROOT cannot be or pass through a symbolic link or junction.")
    if any(part.casefold().startswith("dropi") for part in resolved.parts):
        raise RuntimeError("DAYMOTE_MEDIA_ROOT cannot use a predecessor (DropI) path.")
    if resolved == REPOSITORY.resolve() or any(resolved == base.resolve() or resolved.is_relative_to(base.resolve()) for base in public):
        raise RuntimeError("DAYMOTE_MEDIA_ROOT cannot be inside source, documentation or public web assets.")
    database = Path(os.path.abspath(db_path)).resolve()
    if database.is_relative_to(resolved):
        raise RuntimeError("DAYMOTE_MEDIA_ROOT must be a dedicated directory, not the database location.")
    return resolved


# Container signatures for the declared MIME allowlist. A match proves only the container family, not codec
# playability or content safety. Everything else, including SVG, HTML, PDF, archives and executables, is rejected.
ISO_BRANDS = {
    "video/mp4": {b"isom", b"iso2", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"M4V ", b"dash"},
    "audio/mp4": {b"isom", b"iso2", b"iso5", b"iso6", b"mp41", b"mp42", b"M4A ", b"M4B ", b"dash"},
}


def signature_matches(mime_type: str, header: bytes) -> bool:
    """Bounded container check over the first bytes of an original against its declared MIME type."""
    head = header[:SNIFF_BYTES]
    if len(head) < 12:
        return False
    match mime_type:
        case "image/jpeg":
            return head.startswith(b"\xff\xd8\xff")
        case "image/png":
            return head.startswith(b"\x89PNG\r\n\x1a\n")
        case "image/webp":
            return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
        case "audio/wav":
            return head[:4] == b"RIFF" and head[8:12] == b"WAVE"
        case "audio/ogg":
            return head.startswith(b"OggS")
        case "audio/webm" | "video/webm":
            return head.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in head
        case "audio/mp4" | "video/mp4":
            return head[4:8] == b"ftyp" and head[8:12] in ISO_BRANDS[mime_type]
        case "audio/aac":
            return head.startswith(b"ADIF") or (head[0] == 0xFF and head[1] & 0xF6 == 0xF0)
        case "audio/mpeg":
            return head.startswith(b"ID3") or (head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and head[1] & 0x06 != 0)
    return False
