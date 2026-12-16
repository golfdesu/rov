"""Support CLI for passes and orders: stacking, dry runs, the action log, and settlement only on Stripe's word."""

import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from tests.rust_backend import CLI_BIN, ROOT, RustDb

DAY = 86_400
SECRET = "sk_test_never_print_me"
ACTION_LOG_NAME = "admin_actions.jsonl"


class StripeStandIn:
    """Answers `GET /v1/checkout/sessions?payment_intent=...` with the sessions a test sets, or an auth error."""

    def __init__(self) -> None:
        self.sessions: list[dict] = []
        self.fail_auth = False
        stand_in = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                if stand_in.fail_auth:
                    status, body = 401, {"error": {"type": "invalid_request_error", "message": f"Invalid key {SECRET}"}}
                else:
                    wanted = parse_qs(url.query).get("payment_intent", [""])[0]
                    rows = [s for s in stand_in.sessions if s["payment_intent"] == wanted]
                    status, body = 200, {"object": "list", "data": rows, "has_more": False}
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"


def _cli(*args, env):
    run = subprocess.run([str(CLI_BIN), "subscription", *map(str, args)], capture_output=True, text=True, env=env)
    return run.returncode, run.stdout, run.stderr


@pytest.fixture
def support(tmp_path):
    stand_in = StripeStandIn()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ROV_", "STRIPE_"))}
    env |= {
        "ROV_DOTENV_DISABLED": "1",
        "ROV_BASE_DIR": str(ROOT),
        "ROV_ENV": "development",
        "STRIPE_SECRET_KEY": SECRET,
        "STRIPE_WEBHOOK_SECRET": "whsec_fixture",
        "ROV_DB_PATH": str(tmp_path / "other.db"),
        "ROV_STRIPE_API_BASE": stand_in.url,
    }
    database = RustDb(tmp_path / "support.db")
    users = {name: database.register_user(name, "test-password") for name in ("customer", "owner", "friend")}

    def run(*args, code=0):
        returncode, out, err = _cli(*args, "--db", database.path, "--json", env=env)
        assert returncode == code, err
        assert SECRET not in out + err
        return json.loads(out) if code == 0 else err

    log = tmp_path / ACTION_LOG_NAME
    yield SimpleNamespace(
        db=database,
        users=users,
        run=run,
        cli=lambda *args: _cli(*args, env=env),
        stripe=stand_in,
        log=lambda: [json.loads(line) for line in log.read_text("utf-8").splitlines()] if log.exists() else [],
    )
    stand_in.server.shutdown()
    database.close()


def _fake_stripe(support, *sessions):
    support.stripe.sessions = list(sessions)


def _session(order_id, **changes):
    return {
        "id": "cs_test_one",
        "object": "checkout.session",
        "mode": "payment",
        "livemode": False,
        "client_reference_id": order_id,
        "metadata": {"minidraft_order_id": order_id},
        "payment_method_types": ["promptpay"],
        "payment_intent": "pi_real",
        "currency": "thb",
        "amount_total": 5900,
        "status": "complete",
        "payment_status": "paid",
        **changes,
    }


def test_grant_extends_without_counting_as_paid_and_is_logged(support):
    before = time.time()
    first = support.run("grant", "@Customer", "--tier", "pro", "--days", 7, "--reason", "  late   payment ")
    assert first["before"]["tier"] is None and first["after"]["active"]
    assert before + 7 * DAY - 2 <= first["after"]["expires_at"] <= time.time() + 7 * DAY
    second = support.run("grant", "customer", "--tier", "pro", "--days", 3, "--reason", "again")
    assert second["after"]["expires_at"] == first["after"]["expires_at"] + 3 * DAY
    assert second["after"]["paid_until"] is None
    assert support.run("inspect", "customer")["access"]["source"] == "manual"
    assert [(row["action"], row["reason"], row["days"]) for row in support.log()] == [
        ("grant", "late payment", 7),
        ("grant", "again", 3),
    ]


def test_dry_run_shows_the_result_and_changes_nothing(support):
    shown = support.run("grant", "customer", "--tier", "business", "--days", 30, "--reason", "trial", "--dry-run")
    assert shown["dry_run"] and shown["after"]["tier"] == "team_pro"
    assert support.db.user_pass_status(support.users["customer"].id) is None
    assert support.log() == []


def test_grant_refuses_team_members_and_lower_tiers(support):
    owner, friend = support.users["owner"].id, support.users["friend"].id
    support.db.grant_pass(owner, "team_pro", 30)
    support.db.invite_team_member(owner, "friend")
    support.db.respond_to_team_invite(friend, owner, accept=True)
    assert "leave that team" in support.run("grant", "friend", "--tier", "pro", "--days", 7, "--reason", "x y", code=1)
    lower = support.db.user_pass_status(owner)
    assert "higher pass" in support.run("grant", "owner", "--tier", "duo", "--days", 90, "--reason", "oops", code=1)
    assert support.db.user_pass_status(owner) == lower
    team = support.run("inspect", "friend")["team"]
    assert team == {"owner": "owner", "members": 2, "capacity": 5, "invites": 0}
    assert support.log() == []


def test_revoke_ends_the_pass_and_a_later_grant_is_not_reported_as_paid(support):
    user = support.users["customer"].id
    order = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")
    support.db.settle_billing_order(order["id"], "cs_test_one", 5900, "pi_real")
    assert support.db.user_pass_status(user)[1] == "paid"
    support.run("revoke", "customer", "--reason", "refunded")
    assert support.db.user_pass_status(user) is None
    assert "no active pass" in support.run("revoke", "customer", "--reason", "refunded", code=1)
    assert support.run("orders", "--username", "customer")["orders"][0]["status"] == "paid"
    support.run("grant", "customer", "--tier", "pro", "--days", 1, "--reason", "goodwill")
    assert support.db.user_pass_status(user)[1] == "manual"


def test_free_days_keep_a_bought_tier_paid_but_a_free_upgrade_is_not(support):
    user = support.users["customer"].id
    order = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")
    support.db.settle_billing_order(order["id"], "cs_test_one", 5900, "pi_real")
    same_tier = support.run("grant", "customer", "--tier", "pro", "--days", 5, "--reason", "goodwill")
    assert same_tier["after"]["paid_until"] == same_tier["before"]["paid_until"]
    assert support.db.user_pass_status(user)[1] == "paid"

    support.run("grant", "customer", "--tier", "business", "--days", 30, "--reason", "trial")
    assert tuple(support.db.user_pass_status(user)[:2]) == ("team_pro", "manual")
    billing = support.db.get_admin_stats()["billing"]
    assert (billing["active_paid_users"], billing["active_manual_users"]) == (0, 1)
    assert billing["total_paid_orders"] == 1

    # Buying again counts as paid again.
    support.run("revoke", "customer", "--reason", "trial over")
    order = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")
    support.db.settle_billing_order(order["id"], "cs_test_two", 5900, "pi_second")
    assert tuple(support.db.user_pass_status(user)[:2]) == ("pro", "paid")


def test_reconcile_settles_once_and_only_with_the_payment_stripe_reports(support):
    user = support.users["customer"].id
    order_id = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")["id"]
    support.db.attach_billing_session(order_id, "cs_test_one")
    command = ("reconcile-order", order_id, "--payment-intent", "pi_real")

    for wrong in (
        _session(order_id, payment_intent="pi_other"),
        _session("another-order"),
        _session(order_id, payment_status="unpaid", status="open"),
        _session(order_id, amount_total=100),
        _session(order_id, id="cs_test_two"),
        _session(order_id, livemode=True),
    ):
        _fake_stripe(support, wrong)
        support.run(*command, code=1)
        assert support.db.get_billing_order(user, order_id)["status"] == "pending"
    assert support.log() == []

    _fake_stripe(support, _session(order_id))
    assert support.run(*command, "--dry-run")["after"]["active"]
    assert support.db.get_billing_order(user, order_id)["status"] == "pending"
    settled = support.run(*command)
    assert settled["changed"] and settled["after"]["paid_until"] == settled["after"]["expires_at"]
    again = support.run(*command)
    assert not again["changed"] and again["after"] == settled["after"]
    assert "another payment" in support.run(*command[:3], "pi_other", code=1)
    assert len(support.log()) == 1


def test_reconcile_never_reopens_a_closed_order(support):
    user = support.users["customer"].id
    order_id = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")["id"]
    support.db.close_uncreated_billing_order(order_id)
    _fake_stripe(support, _session(order_id))
    assert "grant" in support.run("reconcile-order", order_id, "--payment-intent", "pi_real", code=1)
    assert support.run("orders", "--status", "closed")["orders"][0]["id"] == order_id
    assert support.run("orders", "--status", "paid")["orders"] == []


def test_stripe_errors_do_not_print_their_message(support):
    user = support.users["customer"].id
    order_id = support.db.reserve_billing_order(user, "pro", 30, 5900, "http://localhost:3000")["id"]
    support.stripe.fail_auth = True
    error = support.run("reconcile-order", order_id, "--payment-intent", "pi_real", code=1)
    assert "AuthenticationError" in error


@pytest.mark.parametrize("days", ["0", "-1", "366", str(2**63), "9" * 5000, "1.5", "x"])
def test_bad_day_counts_are_rejected(support, days):
    code, _, err = support.cli("grant", "customer", "--tier", "pro", f"--days={days}", "--reason", "test")
    assert code == 2 and "--days" in err


def test_unknown_account_and_missing_database(support, tmp_path):
    assert "No account" in support.run("inspect", "nobody", code=1)
    missing = tmp_path / "missing.db"
    assert support.cli("inspect", "customer", "--db", missing)[0] == 1
    assert not missing.exists()
    # Plain text output names Business, never the stored tier id.
    support.db.grant_pass(support.users["owner"].id, "team_pro", 30)
    code, text, _ = support.cli("inspect", "owner", "--db", support.db.path)
    assert code == 0
    assert "Business" in text and "team_pro" not in text
