"""Canonical memory tables, introduced in schema version 3."""

import sqlite3

VERSION = 3
TABLES = {"memories", "memory_assets", "memory_revisions", "deleted_memories"}


def create_memory_schema(db: sqlite3.Connection) -> None:
    db.execute("""
        CREATE TABLE memories (
            owner_id TEXT NOT NULL REFERENCES owner(id),
            id TEXT NOT NULL,
            capture_method TEXT NOT NULL CHECK (capture_method IN ('text', 'dictation', 'media_import', 'audio_recording')),
            source TEXT NOT NULL CHECK (source IN ('web', 'android', 'wear', 'ios_shortcut', 'windows')),
            captured_at TEXT NOT NULL,
            received_at TEXT NOT NULL,
            capture_offset_minutes INTEGER CHECK (capture_offset_minutes BETWEEN -1439 AND 1439),
            capture_zone TEXT,
            original_text TEXT CHECK (length(CAST(original_text AS BLOB)) > 0),
            original_transcript TEXT CHECK (length(CAST(original_transcript AS BLOB)) > 0),
            transcript_segments TEXT NOT NULL CHECK (json_valid(transcript_segments) AND json_type(transcript_segments) = 'array'),
            original_note TEXT CHECK (length(CAST(original_note AS BLOB)) > 0),
            create_hash BLOB NOT NULL CHECK (length(create_hash) = 32),
            state TEXT NOT NULL CHECK (state IN ('pending', 'ready')),
            version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
            PRIMARY KEY (owner_id, id),
            CHECK (capture_method <> 'text' OR original_text IS NOT NULL),
            CHECK (capture_method <> 'dictation' OR original_transcript IS NOT NULL),
            CHECK (state = 'ready' OR version = 0)
        ) STRICT
        """)
    db.execute("CREATE INDEX ready_memories_by_day ON memories (owner_id, captured_at, id) WHERE state = 'ready'")
    db.execute("""
        CREATE TABLE memory_assets (
            owner_id TEXT NOT NULL,
            memory_id TEXT NOT NULL,
            id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('image', 'audio', 'video')),
            display_filename TEXT NOT NULL CHECK (length(display_filename) BETWEEN 1 AND 255),
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
            sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
            media_timestamp TEXT,
            original_audio INTEGER NOT NULL CHECK (original_audio IN (0, 1)),
            storage_key TEXT NOT NULL UNIQUE CHECK (length(storage_key) = 32 AND storage_key NOT GLOB '*[^0-9a-f]*'),
            state TEXT NOT NULL CHECK (state IN ('pending', 'ready')),
            PRIMARY KEY (owner_id, id),
            FOREIGN KEY (owner_id, memory_id) REFERENCES memories(owner_id, id) ON DELETE CASCADE,
            CHECK (original_audio = 0 OR kind = 'audio')
        ) STRICT
        """)
    db.execute("CREATE INDEX memory_assets_by_parent ON memory_assets (owner_id, memory_id, id)")
    db.execute("CREATE UNIQUE INDEX memory_original_audio ON memory_assets (owner_id, memory_id) WHERE original_audio = 1")
    db.execute("""
        CREATE TABLE memory_revisions (
            owner_id TEXT NOT NULL,
            memory_id TEXT NOT NULL,
            id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('manual', 'ai_proposal', 'accepted')),
            provenance TEXT NOT NULL,
            input_version INTEGER NOT NULL CHECK (input_version >= 0),
            source_revision_id TEXT,
            proposal_id TEXT,
            result_version INTEGER,
            created_at TEXT NOT NULL,
            text TEXT CHECK (length(CAST(text AS BLOB)) > 0),
            note TEXT CHECK (length(CAST(note AS BLOB)) > 0),
            PRIMARY KEY (owner_id, memory_id, id),
            UNIQUE (owner_id, memory_id, result_version),
            FOREIGN KEY (owner_id, memory_id) REFERENCES memories(owner_id, id) ON DELETE CASCADE,
            FOREIGN KEY (owner_id, memory_id, source_revision_id) REFERENCES memory_revisions(owner_id, memory_id, id),
            FOREIGN KEY (owner_id, memory_id, proposal_id) REFERENCES memory_revisions(owner_id, memory_id, id),
            CHECK (text IS NOT NULL OR note IS NOT NULL),
            CHECK ((input_version = 0 AND source_revision_id IS NULL)
                OR (input_version > 0 AND source_revision_id IS NOT NULL)),
            CHECK ((kind = 'accepted' AND proposal_id IS NOT NULL)
                OR (kind <> 'accepted' AND proposal_id IS NULL)),
            CHECK ((kind = 'ai_proposal' AND result_version IS NULL)
                OR (kind <> 'ai_proposal' AND result_version IS NOT NULL AND result_version = input_version + 1))
        ) STRICT
        """)
    db.execute("""
        CREATE TABLE deleted_memories (
            owner_id TEXT NOT NULL REFERENCES owner(id),
            id TEXT NOT NULL,
            PRIMARY KEY (owner_id, id)
        ) STRICT
        """)
    db.execute("""
        CREATE TRIGGER memory_tombstone_guard BEFORE INSERT ON memories
        WHEN EXISTS (SELECT 1 FROM deleted_memories WHERE owner_id = NEW.owner_id AND id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'Memory identifier is tombstoned'); END
        """)
    db.execute("""
        CREATE TRIGGER memory_media_starts_pending BEFORE INSERT ON memories
        WHEN NEW.capture_method IN ('media_import', 'audio_recording') AND NEW.state <> 'pending'
        BEGIN SELECT RAISE(ABORT, 'Media memory must start pending'); END
        """)
    db.execute("""
        CREATE TRIGGER memory_ready_requires_manifest BEFORE UPDATE OF state ON memories
        WHEN OLD.state = 'pending' AND NEW.state = 'ready' AND (
            NOT EXISTS (SELECT 1 FROM memory_assets WHERE owner_id = NEW.owner_id AND memory_id = NEW.id)
            OR EXISTS (SELECT 1 FROM memory_assets WHERE owner_id = NEW.owner_id AND memory_id = NEW.id AND state = 'pending')
            OR (NEW.capture_method = 'audio_recording' AND NOT EXISTS (
                SELECT 1 FROM memory_assets WHERE owner_id = NEW.owner_id AND memory_id = NEW.id AND original_audio = 1
            ))
        )
        BEGIN SELECT RAISE(ABORT, 'Memory requires a verified attachment manifest'); END
        """)
    db.execute("""
        CREATE TRIGGER memory_original_immutable BEFORE UPDATE OF
            owner_id, id, capture_method, source, captured_at, received_at, capture_offset_minutes,
            capture_zone, original_text, original_transcript, transcript_segments, original_note, create_hash ON memories
        BEGIN SELECT RAISE(ABORT, 'Original memory is immutable'); END
        """)
    db.execute("""
        CREATE TRIGGER memory_asset_manifest_immutable BEFORE UPDATE OF
            owner_id, memory_id, id, kind, display_filename, mime_type, size_bytes,
            sha256, media_timestamp, original_audio, storage_key ON memory_assets
        BEGIN SELECT RAISE(ABORT, 'Original attachment manifest is immutable'); END
        """)
    db.execute("""
        CREATE TRIGGER memory_revision_immutable BEFORE UPDATE ON memory_revisions
        BEGIN SELECT RAISE(ABORT, 'Memory revision is immutable'); END
        """)


UPLOAD_FAILURES = ("size_mismatch", "digest_mismatch", "type_mismatch", "too_large", "write_failed", "interrupted")


def create_media_schema(db: sqlite3.Connection) -> None:
    """Schema version 6 tracks one upload attempt per declared attachment. Readiness stays on memory_assets."""
    failures = ", ".join(f"'{failure}'" for failure in UPLOAD_FAILURES)
    db.execute(f"""
        CREATE TABLE asset_uploads (
            owner_id TEXT NOT NULL,
            asset_id TEXT NOT NULL,
            staging_key TEXT NOT NULL UNIQUE CHECK (length(staging_key) = 32 AND staging_key NOT GLOB '*[^0-9a-f]*'),
            state TEXT NOT NULL CHECK (state IN ('staging', 'failed')),
            started_at TEXT NOT NULL,
            failure TEXT CHECK (failure IS NULL OR failure IN ({failures})),
            PRIMARY KEY (owner_id, asset_id),
            FOREIGN KEY (owner_id, asset_id) REFERENCES memory_assets(owner_id, id) ON DELETE CASCADE,
            CHECK ((state = 'staging') = (failure IS NULL))
        ) STRICT
        """)
    db.execute("""
        CREATE TRIGGER asset_upload_requires_pending BEFORE INSERT ON asset_uploads
        WHEN NOT EXISTS (SELECT 1 FROM memory_assets WHERE owner_id = NEW.owner_id AND id = NEW.asset_id AND state = 'pending')
        BEGIN SELECT RAISE(ABORT, 'Only a pending attachment can receive an upload'); END
        """)


def create_uploader_schema(db: sqlite3.Connection) -> None:
    """Schema version 7 records which authenticated principal may upload a pending memory's attachments.

    A NULL device means the owner browser session declared it. The owner session may always upload.
    """
    db.execute("""
        CREATE TABLE media_uploaders (
            owner_id TEXT NOT NULL,
            memory_id TEXT NOT NULL,
            device_id TEXT CHECK (device_id IS NULL OR (length(device_id) = 32 AND device_id NOT GLOB '*[^0-9a-f]*')),
            PRIMARY KEY (owner_id, memory_id),
            FOREIGN KEY (owner_id, memory_id) REFERENCES memories(owner_id, id) ON DELETE CASCADE
        ) STRICT
        """)


REFINEMENT_STATES = ("pending", "proposed", "unchanged", "failed", "rejected", "accepted", "interrupted")
REFINEMENT_FAILURES = (
    "source_changed", "provider_unavailable", "provider_throttled", "provider_timeout", "provider_rejected",
    "invalid_output", "empty_output", "oversized_output", "risky_output", "internal_error",
)


def create_refinement_schema(db: sqlite3.Connection) -> None:
    """Schema version 8 records AI refinement requests. Proposal text stays in immutable revision rows."""
    states = ", ".join(f"'{state}'" for state in REFINEMENT_STATES)
    failures = ", ".join(f"'{failure}'" for failure in REFINEMENT_FAILURES)
    db.execute(f"""
        CREATE TABLE refinement_requests (
            owner_id TEXT NOT NULL,
            id TEXT NOT NULL,
            memory_id TEXT NOT NULL,
            request_hash BLOB NOT NULL CHECK (length(request_hash) = 32),
            source TEXT NOT NULL CHECK (source IN ('original', 'current')),
            input_version INTEGER NOT NULL CHECK (input_version >= 0),
            source_revision_id TEXT,
            provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
            model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 64),
            prompt_version TEXT NOT NULL CHECK (length(prompt_version) BETWEEN 1 AND 64),
            state TEXT NOT NULL CHECK (state IN ({states})),
            failure TEXT CHECK (failure IS NULL OR failure IN ({failures})),
            proposal_id TEXT,
            accepted_revision_id TEXT,
            started_at TEXT NOT NULL,
            finished_at TEXT,
            decided_at TEXT,
            latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
            input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
            output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
            PRIMARY KEY (owner_id, id),
            FOREIGN KEY (owner_id, memory_id) REFERENCES memories(owner_id, id) ON DELETE CASCADE,
            FOREIGN KEY (owner_id, memory_id, proposal_id)
                REFERENCES memory_revisions(owner_id, memory_id, id) ON DELETE CASCADE,
            FOREIGN KEY (owner_id, memory_id, accepted_revision_id)
                REFERENCES memory_revisions(owner_id, memory_id, id) ON DELETE CASCADE,
            CHECK ((state = 'failed') = (failure IS NOT NULL)),
            CHECK ((state IN ('proposed', 'rejected', 'accepted')) = (proposal_id IS NOT NULL)),
            CHECK ((state = 'accepted') = (accepted_revision_id IS NOT NULL)),
            CHECK ((state IN ('rejected', 'accepted')) = (decided_at IS NOT NULL)),
            CHECK ((state = 'pending') = (finished_at IS NULL)),
            CHECK ((input_version = 0) = (source_revision_id IS NULL))
        ) STRICT
        """)
    db.execute("CREATE INDEX refinement_requests_by_memory ON refinement_requests (owner_id, memory_id)")
    # Single-owner V1 policy: at most one outbound provider call at a time.
    db.execute("CREATE UNIQUE INDEX one_pending_refinement ON refinement_requests (owner_id) WHERE state = 'pending'")
    db.execute("""
        CREATE TRIGGER refinement_identity_immutable BEFORE UPDATE OF
            owner_id, id, memory_id, request_hash, source, input_version, source_revision_id,
            provider, model, prompt_version, started_at ON refinement_requests
        BEGIN SELECT RAISE(ABORT, 'Refinement request identity is immutable'); END
        """)
