"""List or restore games an account lost in the last 30 days.

python -m src.backend.restore_games list <username>
python -m src.backend.restore_games restore <username> <row id> [<row id> ...]

The username is the account whose history it is; for team history, that is the team owner. Run it where ROV_DB_PATH
points to the database, for example inside the app container.
"""

import argparse
import sys
from datetime import datetime

from src.backend.config import config
from src.backend.db import THAILAND_TZ, UserDatabase


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("list", "restore"))
    parser.add_argument("username")
    parser.add_argument("ids", nargs="*", type=int)
    args = parser.parse_args(argv)
    if not config.paths.app_db_path.exists():
        print("Database not found; check ROV_DB_PATH.", file=sys.stderr)
        return 1
    database = UserDatabase(config.paths.app_db_path)
    if args.action == "list":
        for row in database.list_deleted_games(args.username):
            when = datetime.fromtimestamp(row["deleted_at"] / 1000, THAILAND_TZ)
            note = " (restored)" if row["restored_at"] else ""
            print(f"{row['id']:>6}  {when:%Y-%m-%d %H:%M}  {row['scope']:<8} {row['cause']:<13} {row['label']}{note}")
        return 0
    if not args.ids:
        parser.error("restore needs at least one row id from `list`")
    try:
        restored = database.restore_deleted_games(args.username, args.ids)
    except (LookupError, ValueError) as error:
        print(f"Nothing restored: {error}", file=sys.stderr)
        return 1
    print(f"Restored {len(restored)} game(s):", *restored, sep="\n  ")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
