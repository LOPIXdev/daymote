"""Cross-process exclusion for the API and quiesced storage maintenance."""

import os
import stat
from contextlib import contextmanager
from pathlib import Path

from backend.media_policy import is_link

if os.name == "nt":
    import msvcrt
else:
    import fcntl


def database_lock_path(database: Path) -> Path:
    path = database.resolve()
    return path.with_name(path.name + ".daymote-lock")


@contextmanager
def exclusive_file(path: Path, *, create: bool = False):
    """Keep the lock file in place so another process cannot acquire a replacement inode."""
    if is_link(path):
        raise RuntimeError("Storage lock must be a regular private file.")
    flags = os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = os.open(path, flags | (os.O_CREAT if create else 0), 0o600)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise RuntimeError("Storage lock must be a regular private file.")
        try:
            if os.name == "nt":
                # Lock a byte beyond the marker's JSON so ordinary marker reads can continue.
                os.lseek(descriptor, 4096, os.SEEK_SET)
                msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("Daymote storage is in use. Stop the API and other maintenance processes first.") from error
        yield
    finally:
        os.close(descriptor)
