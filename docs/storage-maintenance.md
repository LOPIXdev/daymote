# Private storage maintenance and restore

Daymote stores metadata and immutable originals as a pair. Use one API worker, a dedicated local SQLite file and media root, and a private backup directory outside the web root. The API holds the database lock at `<database>.daymote-lock` and a lock on the media root's `.daymote-media` marker. Leave these files in place. On Windows, grant directory access through the service account's ACL. Keep the snapshot and its destination private at each stage.

## Reconcile or take a snapshot

Stop the API and pause automatic restart in its supervisor before running these commands. Let in-flight requests stop and keep other maintenance or direct SQLite tools away from the pair for the duration. The storage locks make these commands fail while a supported API process holds either path. Keep the lock files and media tree stable across the stop and restart.

Use explicit paths to the stopped database, its matching media root and a fresh backup directory. The parent of the destination must already exist.

```powershell
python -m backend.backup reconcile $DaymoteDatabase $DaymoteMediaRoot
python -m backend.backup create $DaymoteDatabase $DaymoteMediaRoot $NewSnapshotDirectory
python -m backend.backup verify $NewSnapshotDirectory
```

Run explicit reconciliation after interrupted promotion or if disk or staging quota remains occupied by abandoned files. Startup runs the same recovery. It re-verifies pending final files before promotion, leaves unreadable pending finals available for another check, reports unavailable ready originals, and reclaims unreferenced generated staging and object files. It leaves unexpected names and links for operator inspection. Stale attempts can be taken over for the same asset after 15 minutes during normal service. A quiesced pass clears abandoned attempt files across the store. Pending declarations and their verified partial originals remain available for same-ID retries until the owner deletes the memory.

The snapshot contains `daymote.sqlite3`, `media/` with the owner marker and verified originals, and `snapshot.json` with the format and database checksum. The copied SQLite database preserves memories, revisions, the owner ID, device enrollment metadata, pending manifests and tombstones. In-progress rows in the copy become interrupted and browser sessions are cleared. The copy includes every ready attachment, including an already-uploaded attachment in a pending memory. Staging bytes, orphan files, unknown entries and lock files are excluded. A final object with no committed ready state requires source reconciliation before snapshot creation.

Creation checks SQLite integrity and foreign keys, owner binding, asset keys, size, SHA-256, container signature and the exact object set. A detected error removes the destination created by that operation. After process interruption, verify any leftover directory before use. A snapshot with a missing completion marker or any verification failure is unusable. Restart the API only when the maintenance operation has ended. The inherited `metadata-only` command is available for SQLite diagnostics.

## Restore into a separate location

```powershell
python -m backend.backup verify $SnapshotDirectory
python -m backend.backup restore $SnapshotDirectory $NewRestoreDirectory
python -m backend.backup verify $NewRestoreDirectory
```

Use a fresh authorized destination on private storage. The restore checks the snapshot, copies the database and exactly the manifest originals, and verifies the new pair. Keep the original pair available for recovery or comparison. A usable restore includes both `$NewRestoreDirectory/daymote.sqlite3` and `$NewRestoreDirectory/media`. Set `DAYMOTE_DB_PATH` and `DAYMOTE_MEDIA_ROOT` to those two paths together before starting the isolated API. The directory becomes a live store on first use and its snapshot checksum then describes the pre-start copy.

Choose the intended recovery point before any cutover. A historical snapshot can still contain data deleted later, along with earlier settings and device enrollments. Rotate the owner secret and revoke restored device tokens while offline before exposing a restored installation. Re-enroll authorized devices against the same owner and destination when continuing their local outboxes. [Authentication operations](auth-contract.md)

An integrity error on a ready original keeps the manifest and fails the affected media request with `500 original_unavailable`. Use a verified paired snapshot to recover exact bytes. Retain any staged client originals until a validated finalize or explicit discard. If a snapshot predates the missing capture and a client still has the original, preserve that local copy for recovery or a new capture. Restoration operates on the pair at its recorded point in time.

## Space and retention

Defaults are 2 GiB of originals plus active staging reservations, a 512 MiB staging ceiling and a 64 MiB free-space reserve. Temporary backup and restore copies consume additional space outside that quota. Reserve room for both verified pairs plus SQLite working space. Snapshot retention, host permissions, encryption at rest and the authorized restore drill are host decisions tracked by DQA-005 and DQA-007. Live deletion removes the current record and files. Historical snapshot copies follow the host's retention and disposal policy. [Media limits](media-contract.md#limits-and-quota) · [Deferred QA](DEFERRED_QA_REGISTER.md)
