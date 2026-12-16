"""A local Stripe API stand-in for the Rust server and rov-cli (`stripe_api_base=stand_in.url`).

It serves the Checkout Session calls the backend makes: create (keyed by the idempotency key), retrieve, expire
and list by payment intent. Tests read `last_params` and `by_id`, change sessions in `by_id`, and set `after_create`
to act between Stripe creating a session and the server attaching it.
"""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qsl, unquote, urlsplit

SECRET = "sk_test_fixture"


def make_session(order_id: str, session_id: str, amount: int, **changes: Any) -> dict:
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
        **changes,
    }


def _value(text: str) -> Any:
    return int(text) if text.isdigit() else text


def parse_form(body: str) -> dict:
    """Undo the Stripe form encoding: `a[b][0]=x` becomes `{"a": {"b": ["x"]}}`; digit strings become ints."""
    root: dict = {}
    for key, value in parse_qsl(body, keep_blank_values=True):
        parts = re.findall(r"[^\[\]]+", key)
        node: Any = root
        for i, part in enumerate(parts):
            last = i == len(parts) - 1
            nxt = None if last else ([] if parts[i + 1].isdigit() else {})
            if isinstance(node, list):
                idx = int(part)
                while len(node) <= idx:
                    node.append(None)
                if last:
                    node[idx] = _value(value)
                elif node[idx] is None:
                    node[idx] = nxt
                node = node[idx]
            else:
                if last:
                    node[part] = _value(value)
                else:
                    node = node.setdefault(part, nxt)
    return root


class StripeStandIn:
    def __init__(self, secret: str = SECRET) -> None:
        self.by_id: dict[str, dict] = {}
        self.by_key: dict[str, str] = {}
        self.last_params: dict | None = None
        self.fail_auth = False
        self.live = False  # live-mode sessions (cs_live_...)
        self.last_key: str | None = None
        self.after_create: Callable[[dict], None] | None = None
        stand_in = self

        class Handler(BaseHTTPRequestHandler):
            def _reply(self, status: int, body: dict) -> None:
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _route(self, method: str) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length).decode() if length else ""
                if stand_in.fail_auth:
                    error = {"type": "invalid_request_error", "message": f"Invalid key {secret}"}
                    return self._reply(401, {"error": error})
                url = urlsplit(self.path)
                parts = [unquote(p) for p in url.path.strip("/").split("/")]
                if parts[:3] != ["v1", "checkout", "sessions"]:
                    return self._reply(404, {"error": {"type": "invalid_request_error", "message": "no route"}})
                rest = parts[3:]
                if method == "POST" and not rest:
                    return self._reply(200, stand_in._create(parse_form(body), self.headers.get("Idempotency-Key")))
                if method == "GET" and not rest:
                    wanted = dict(parse_qsl(url.query)).get("payment_intent", "")
                    rows = [s for s in stand_in.by_id.values() if s.get("payment_intent") == wanted]
                    return self._reply(200, {"object": "list", "data": rows, "has_more": False})
                session = stand_in.by_id.get(rest[0])
                if session is None:
                    error = {"type": "invalid_request_error", "code": "resource_missing", "message": "No such session"}
                    return self._reply(404, {"error": error})
                if method == "POST" and rest[1:] == ["expire"]:
                    session["status"] = "expired"
                return self._reply(200, session)

            def do_GET(self) -> None:
                self._route("GET")

            def do_POST(self) -> None:
                self._route("POST")

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def _create(self, params: dict, key: str | None) -> dict:
        self.last_params, self.last_key = params, key
        key = key or f"auto-{len(self.by_key)}"
        if key not in self.by_key:
            session_id = f"cs_{'live' if self.live else 'test'}_example{len(self.by_key)}"
            amount = params["line_items"][0]["price_data"]["unit_amount"]
            session = make_session(params["client_reference_id"], session_id, amount, livemode=self.live)
            self.by_id[session_id] = session
            self.by_key[key] = session_id
        session = self.by_id[self.by_key[key]]
        if self.after_create:
            self.after_create(params)
        return session

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
