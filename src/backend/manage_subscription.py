"""Look up and correct passes and PromptPay orders for support cases.

python -m src.backend.manage_subscription inspect <username>
python -m src.backend.manage_subscription orders [--username NAME] [--status pending|paid|closed] [--limit 20]
python -m src.backend.manage_subscription grant <username> --tier pro|duo|business --days N --reason TEXT [--dry-run]
python -m src.backend.manage_subscription revoke <username> --reason TEXT [--dry-run]
python -m src.backend.manage_subscription reconcile-order <order id> --payment-intent pi_... [--dry-run]

Run it where ROV_DB_PATH points to the database, for example inside the app container. Before changing production,
take an online SQLite backup of /app/db/rov_app.db and try the command with --dry-run. Every change is added to
admin_actions.jsonl next to the database.
"""

import argparse
import json
import sqlite3
import sys
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import stripe

from src.backend.billing import apply_checkout_result, make_stripe_client
from src.backend.config import config
from src.backend.db import PASS_TIER_NAME, THAILAND_TZ, UserDatabase

MAX_GRANT_DAYS = 365
MAX_LIST_LIMIT = 200
ACTION_LOG_NAME = "admin_actions.jsonl"

ERRORS = {
    "group_member": "This account uses a seat in someone else's team. It must leave that team first.",
    "higher_tier_active": "A higher pass is already active. Grant that tier instead.",
    "no_active_pass": "This account has no active pass of its own.",
    "checkout_order_mismatch": "The Stripe payment does not match this order (amount or checkout session).",
    "checkout_session_mismatch": "The Stripe payment does not match this order (mode, currency or account).",
    "checkout_payment_mismatch": "Stripe reports another payment for this order.",
}


def _bounded(low: int, high: int) -> Callable[[str], int]:
    def parse(text: str) -> int:
        try:
            value = int(text)
        except ValueError:
            value = low - 1
        if not low <= value <= high:
            raise argparse.ArgumentTypeError(f"must be a whole number from {low} to {high}")
        return value

    return parse


def _reason(text: str) -> str:
    cleaned = " ".join(text.split())
    if not 3 <= len(cleaned) <= 300:
        raise argparse.ArgumentTypeError("must be 3 to 300 characters")
    return cleaned


def _payment_intent(text: str) -> str:
    if not text.startswith("pi_") or not text.replace("_", "").isalnum() or len(text) > 100:
        raise argparse.ArgumentTypeError("must look like pi_...")
    return text


def _when(stamp: int | None) -> str:
    return datetime.fromtimestamp(stamp, THAILAND_TZ).strftime("%Y-%m-%d %H:%M") if stamp else "-"


def _account(database: UserDatabase, username: str) -> sqlite3.Row:
    account = database.find_billing_account(username)
    if account is None:
        raise LookupError(f"No account named {username!r}.")
    return account


def _pass(account: sqlite3.Row) -> dict[str, Any]:
    active = bool(account["expires_at"] and account["expires_at"] > time.time())
    return {key: account[key] for key in ("tier", "expires_at", "paid_until")} | {"active": active}


def _pass_text(state: dict[str, Any]) -> str:
    if state["tier"] is None:
        return "none"
    paid = f", paid until {_when(state['paid_until'])}" if state["paid_until"] else ""
    return f"{PASS_TIER_NAME[state['tier']]} until {_when(state['expires_at'])}{'' if state['active'] else ' (ended)'}{paid}"


def _order_text(order: dict[str, Any]) -> str:
    return (
        f"{order['id']}  {_when(order['created_at'])}  @{order['username']}  {PASS_TIER_NAME[order['tier']]} "
        f"{order['days']}d  {order['amount'] / 100:g} THB  {order['status']}  paid {_when(order['paid_at'])}  "
        f"{order['stripe_payment_id'] or '-'}"
    )


def _inspect(database: UserDatabase, args: argparse.Namespace) -> tuple[dict[str, Any], list[str]]:
    account = _account(database, args.username)
    status = database.user_pass_status(account["id"])
    team = database.team_overview(account["id"])["team"]
    orders = [dict(row) for row in database.list_billing_orders(user_id=account["id"], limit=10)]
    result = {
        "username": account["username"],
        "access": {"tier": status[0], "source": status[1], "expires_at": status[2]} if status else None,
        "own_pass": _pass(account),
        "team": team
        and {
            "owner": team["owner_username"],
            "members": len(team["members"]),
            "capacity": team["capacity"],
            "invites": len(team["sent"]),
        },
        "orders": orders,
    }
    lines = [
        f"Account:   @{account['username']}",
        f"Access:    {f'{PASS_TIER_NAME[status[0]]} ({status[1]}) until {_when(status[2])}' if status else 'Free'}",
        f"Own pass:  {_pass_text(result['own_pass'])}",
    ]
    if team:
        lines.append(
            f"Team:      @{team['owner_username']}, {len(team['members'])}/{team['capacity']} members, "
            f"{len(team['sent'])} open invites"
        )
    return result, [*lines, f"Orders:    {len(orders)}", *(f"  {_order_text(order)}" for order in orders)]


def _orders(database: UserDatabase, args: argparse.Namespace) -> tuple[dict[str, Any], list[str]]:
    user_id = _account(database, args.username)["id"] if args.username else None
    rows = database.list_billing_orders(user_id=user_id, status=args.status, limit=args.limit)
    orders = [dict(row) for row in rows]
    return {"orders": orders}, [_order_text(order) for order in orders] or ["No orders."]


def _change_pass(database: UserDatabase, args: argparse.Namespace) -> dict[str, Any]:
    account = _account(database, args.username)
    details: dict[str, Any] = {"username": account["username"], "reason": args.reason, "before": _pass(account)}
    if args.command == "grant":
        tier = "team_pro" if args.tier == "business" else args.tier
        database.grant_pass(account["id"], tier, args.days)
        details |= {"tier": tier, "days": args.days}
    else:
        database.revoke_pass(account["id"])
    return details | {"changed": True, "after": _pass(_account(database, account["username"]))}


def _reconcile(database: UserDatabase, args: argparse.Namespace) -> dict[str, Any]:
    rows = database.list_billing_orders(order_id=args.order_id, limit=1)
    if not rows:
        raise LookupError("No order with this id.")
    order = rows[0]
    before = _pass(_account(database, order["username"]))
    details = {
        "username": order["username"],
        "order_id": order["id"],
        "payment_intent": args.payment_intent,
        "before": before,
    }
    if order["status"] == "paid":
        if order["stripe_payment_id"] != args.payment_intent:
            raise ValueError("This order was already paid with another payment.")
        return details | {"changed": False, "after": before}
    if order["status"] == "closed":
        raise ValueError("This order is closed and stays closed. If the customer did pay, use `grant`.")
    if not config.stripe_secret_key:
        raise ValueError("Stripe is not configured here.")
    # The typed payment id is only a search key; Stripe decides which order it paid for, and whether it was paid.
    found = make_stripe_client(config.stripe_secret_key).v1.checkout.sessions.list(
        {"payment_intent": args.payment_intent, "limit": 1}
    )
    session = found.data[0] if found.data else None
    if session is None or session.client_reference_id != order["id"]:
        raise ValueError("Stripe has no checkout for this order with that payment.")
    if session.status != "complete" or session.payment_status != "paid":
        raise ValueError("Stripe does not report this payment as paid.")
    if session.payment_intent != args.payment_intent:
        raise ValueError("checkout_payment_mismatch")
    apply_checkout_result(database, session, "", expected_livemode=config.stripe_livemode)
    settled = database.list_billing_orders(order_id=order["id"], limit=1)[0]
    if settled["stripe_payment_id"] != args.payment_intent:
        raise ValueError("The order changed at the same time. Check it with `orders`.")
    return details | {"changed": True, "after": _pass(_account(database, order["username"]))}


@contextmanager
def _rehearsal(path: Path) -> Iterator[UserDatabase]:
    """A throwaway copy, so that a dry run goes through exactly the same code as the real change."""
    with tempfile.TemporaryDirectory(prefix="minidraft-dry-run-") as folder:
        copy_path = Path(folder) / "copy.db"
        with closing(sqlite3.connect(path)) as source, closing(sqlite3.connect(copy_path)) as target:
            source.backup(target)
        database = UserDatabase(copy_path)
        try:
            yield database
        finally:
            database.close()


def _apply(path: Path, args: argparse.Namespace) -> tuple[dict[str, Any], list[str]]:
    action = _reconcile if args.command == "reconcile-order" else _change_pass
    if args.dry_run:
        with _rehearsal(path) as database:
            details = action(database, args)
    else:
        # Opened first: a change that could not be recorded must not happen.
        with path.with_name(ACTION_LOG_NAME).open("a", encoding="utf-8") as log, closing(UserDatabase(path)) as db:
            details = action(db, args)
            if details["changed"]:
                entry = {"at": datetime.now(THAILAND_TZ).isoformat(timespec="seconds"), "action": args.command}
                log.write(json.dumps(entry | details, ensure_ascii=False) + "\n")
    outcome = "Already settled; nothing changed." if not details["changed"] else "Done."
    if args.dry_run and details["changed"]:
        outcome = "Dry run: nothing was changed."
    return {"action": args.command, "dry_run": args.dry_run, **details}, [
        f"Account:  @{details['username']}",
        f"Before:   {_pass_text(details['before'])}",
        f"After:    {_pass_text(details['after'])}",
        outcome,
    ]


def _parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--db", type=Path, help="database file (default: ROV_DB_PATH)")
    common.add_argument("--json", action="store_true", help="print JSON")
    change = argparse.ArgumentParser(add_help=False)
    change.add_argument("--dry-run", action="store_true", help="show the result without changing anything")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    inspect = commands.add_parser("inspect", parents=[common], help="pass, team and orders of one account")
    inspect.add_argument("username")
    orders = commands.add_parser("orders", parents=[common], help="newest orders")
    orders.add_argument("--username")
    orders.add_argument("--status", choices=("pending", "paid", "closed"))
    orders.add_argument("--limit", type=_bounded(1, MAX_LIST_LIMIT), default=20)
    grant = commands.add_parser("grant", parents=[common, change], help="give or extend a pass for free")
    grant.add_argument("username")
    grant.add_argument("--tier", choices=("pro", "duo", "business", "team_pro"), required=True)
    grant.add_argument("--days", type=_bounded(1, MAX_GRANT_DAYS), required=True)
    grant.add_argument("--reason", type=_reason, required=True)
    revoke = commands.add_parser("revoke", parents=[common, change], help="end a pass now")
    revoke.add_argument("username")
    revoke.add_argument("--reason", type=_reason, required=True)
    reconcile = commands.add_parser(
        "reconcile-order", parents=[common, change], help="settle a pending order that Stripe reports as paid"
    )
    reconcile.add_argument("order_id")
    reconcile.add_argument("--payment-intent", type=_payment_intent, required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    path = args.db or config.paths.app_db_path
    if not path.is_file():
        print("Database not found; check --db or ROV_DB_PATH.", file=sys.stderr)
        return 1
    try:
        if args.command in ("inspect", "orders"):
            with closing(UserDatabase(path)) as database:
                handler = _inspect if args.command == "inspect" else _orders
                result, lines = handler(database, args)
        else:
            result, lines = _apply(path, args)
    except stripe.StripeError as error:
        # The message can quote request details, so only the kind is shown.
        print(f"Nothing changed: Stripe request failed ({type(error).__name__}).", file=sys.stderr)
        return 1
    except (LookupError, ValueError) as error:
        print(f"Nothing changed: {ERRORS.get(str(error), str(error))}", file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error) as error:
        print(f"Failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2) if args.json else "\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
