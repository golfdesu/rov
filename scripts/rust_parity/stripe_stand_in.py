"""A Stripe stand-in for dump_http_scenarios.py: answers the Python client's Checkout calls and records them.

The real `stripe.StripeClient` talks to it through a custom HTTP client, so the recorded requests are the exact
form bodies the Python client sends. The Rust parity test replays the recorded replies in order from a local
server and checks that the Rust client sends the same requests.

Python-only steps (the Rust test skips them; their effect is already in the recorded replies):
    {"stripe_fault": [{"status", "body"}, ...]}   answer the next calls with these replies
    {"stripe_set": session_id, "changes": {...}}  change a stored session (a payment completing, say)
    {"webhook": {...}}                            becomes a signed POST /billing/webhook request
"""

from __future__ import annotations

import copy
import hashlib
import hmac
import json
from urllib.parse import parse_qsl, urlsplit

import stripe

BASE = "http://stripe.test"
WEBHOOK_SECRET = "whsec_parity"


def make_session(order_id: str, session_id: str, amount: int) -> dict:
    return {
        "id": session_id,
        "object": "checkout.session",
        "mode": "payment",
        "livemode": False,
        "client_reference_id": order_id,
        "metadata": {"minidraft_order_id": order_id},
        "payment_method_types": ["promptpay"],
        "payment_intent": None,
        "currency": "thb",
        "amount_total": amount,
        "status": "open",
        "payment_status": "unpaid",
        "url": "https://checkout.stripe.com/c/pay/example",
    }


def _missing(sid: str) -> tuple[int, dict]:
    error = {"type": "invalid_request_error", "code": "resource_missing", "message": f"No such session: {sid}"}
    return 404, {"error": error}


class StripeStandIn(stripe.HTTPClient):
    name = "parity"

    def __init__(self) -> None:
        super().__init__()
        self.by_id: dict[str, dict] = {}
        self.by_key: dict[str, str] = {}
        self.orders: list[str] = []
        self.faults: list[tuple[int, dict]] = []
        self.exchanges: list[dict] = []

    def client(self, key: str) -> stripe.StripeClient:
        return stripe.StripeClient(key, http_client=self, base_addresses={"api": BASE}, max_network_retries=1)

    def request(self, method, url, headers, post_data=None):
        parts = urlsplit(url)
        body = post_data.decode("utf-8") if isinstance(post_data, bytes) else post_data
        key = headers.get("Idempotency-Key", "")
        if self.faults:
            status, reply = self.faults.pop(0)
        else:
            status, reply = self._answer(method.upper(), parts.path, body or "", key)
        self.exchanges.append(
            {
                "method": method.upper(),
                "path": parts.path + (f"?{parts.query}" if parts.query else ""),
                "body": body if method.upper() == "POST" else None,
                # Keys the client generates itself are random; only billing's own keys are compared.
                "idempotency_key": key if key.startswith("minidraft-") else None,
                "status": status,
                # A copy: stored sessions change later.
                "response": copy.deepcopy(reply),
            }
        )
        return json.dumps(reply), status, {}

    def request_stream(self, method, url, headers, post_data=None):
        raise NotImplementedError

    def close(self) -> None:
        pass

    def _answer(self, method: str, path: str, body: str, key: str) -> tuple[int, dict]:
        if method == "POST" and path == "/v1/checkout/sessions":
            if key not in self.by_key:
                params = dict(parse_qsl(body))
                sid = f"cs_test_example{len(self.by_key)}"
                order_id = params["client_reference_id"]
                self.orders.append(order_id)
                self.by_id[sid] = make_session(order_id, sid, int(params["line_items[0][price_data][unit_amount]"]))
                self.by_key[key] = sid
            return 200, self.by_id[self.by_key[key]]
        sid = path.split("/")[4]
        session = self.by_id.get(sid)
        if session is None:
            return _missing(sid)
        if path.endswith("/expire"):
            if session["status"] != "open":
                error = {"type": "invalid_request_error", "message": "Only open sessions can be expired."}
                return 400, {"error": error}
            session["status"] = "expired"
        return 200, session

    def python_step(self, step: dict) -> bool:
        """Apply a Python-only step; False for an ordinary request step."""
        if "stripe_fault" in step:
            self.faults.extend((r["status"], r["body"]) for r in step["stripe_fault"])
            return True
        if "stripe_set" in step:
            self.by_id[step["stripe_set"]].update(step["changes"])
            return True
        return False

    def resolve(self, step: dict, now: int) -> dict:
        """A request step with `{orderN}` filled in, or the signed request a webhook step stands for."""
        if "webhook" in step:
            spec = step["webhook"]
            if "raw" in spec:
                payload = spec["raw"]
            else:
                session = spec.get("object")
                if session is None:
                    session = {**self.by_id[spec["session"]], **spec.get("changes", {})}
                event_type = spec.get("type", "checkout.session.completed")
                event = {"id": "evt_parity", "object": "event", "type": event_type, "data": {"object": session}}
                payload = json.dumps(event)
            t = now + spec.get("t_offset", 0)
            secret = spec.get("secret", WEBHOOK_SECRET)
            sig = hmac.new(secret.encode(), f"{t}.{payload}".encode(), hashlib.sha256).hexdigest()
            header = spec.get("header", f"t={t},v1={sig}")
            headers = {} if header is None else {"stripe-signature": header}
            return {"method": "POST", "path": "/billing/webhook", "headers": headers, "body": payload}
        path = step["path"]
        for i, order_id in enumerate(self.orders):
            path = path.replace(f"{{order{i}}}", order_id)
        return {**step, "path": path}
