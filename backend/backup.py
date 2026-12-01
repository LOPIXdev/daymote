import argparse
import os
import sqlite3
from contextlib import closing
from pathlib import Path


def copy_database(source: Path, destination: Path) -> None:
    source_uri = source.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(source_uri, uri=True)) as original:
        original.execute("PRAGMA foreign_keys = ON")
        os.close(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            with closing(sqlite3.connect(destination)) as copy:
                copy.execute("PRAGMA foreign_keys = ON")
                original.backup(copy)
                if copy.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise RuntimeError("SQLite integrity check failed.")
                if copy.execute("PRAGMA foreign_key_check").fetchone() is not None:
                    raise RuntimeError("SQLite foreign key check failed.")
        except BaseException:
            destination.unlink()
            raise


def main() -> None:
    parser = argparse.ArgumentParser(description="Copy a SQLite database to a new private file.")
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        copy_database(args.source, args.destination)
    except (OSError, sqlite3.Error, RuntimeError) as error:
        parser.exit(1, f"SQLite copy failed: {error}\n")
    print("SQLite copy passed its integrity check.")


if __name__ == "__main__":
    main()
