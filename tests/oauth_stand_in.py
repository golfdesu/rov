"""A local Google and Discord sign-in stand-in for the Rust server (`rust_backend(..., **stand_in.config)`).

Google: the token endpoint answers with a real RS256 ID token signed by a key made for this run, and the certs
endpoint serves its public JWKS, so the server verifies the signature for real. Discord: the token endpoint gives an
access token and `/users/@me` returns `discord_profile`. Token requests are kept (form fields) in `token_posts`.
"""

from __future__ import annotations

import base64
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qsl

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

KID = "test-key"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


class OAuthStandIn:
    def __init__(self, google_client_id: str) -> None:
        self.google_client_id = google_client_id
        self._key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        nums = self._key.public_key().public_numbers()
        as_bytes = lambda n: n.to_bytes((n.bit_length() + 7) // 8, "big")  # noqa: E731
        self.jwks = {
            "keys": [
                {
                    "kty": "RSA",
                    "alg": "RS256",
                    "use": "sig",
                    "kid": KID,
                    "n": _b64(as_bytes(nums.n)),
                    "e": _b64(as_bytes(nums.e)),
                }
            ]
        }
        self.google_claims: dict[str, Any] = {}
        self.discord_profile: dict[str, Any] = {}
        self.token_posts: list[dict[str, str]] = []
        stand_in = self

        class Handler(BaseHTTPRequestHandler):
            def _reply(self, body: dict, status: int = 200) -> None:
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:
                if self.path == "/google/certs":
                    return self._reply(stand_in.jwks)
                if self.path == "/discord/users/@me":
                    return self._reply(stand_in.discord_profile)
                return self._reply({"error": "not_found"}, 404)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                form = dict(parse_qsl(self.rfile.read(length).decode()))
                stand_in.token_posts.append(form)
                if self.path == "/google/token":
                    return self._reply({"id_token": stand_in.id_token(), "token_type": "Bearer"})
                if self.path == "/discord/oauth2/token":
                    return self._reply({"access_token": "disc-tok-1", "token_type": "Bearer"})
                return self._reply({"error": "not_found"}, 404)

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{self.server.server_port}"
        self.config = {
            "google_token_url": f"{base}/google/token",
            "google_certs_url": f"{base}/google/certs",
            "discord_api_base": f"{base}/discord",
        }

    def id_token(self) -> str:
        now = int(time.time())
        claims = {
            "iss": "https://accounts.google.com",
            "aud": self.google_client_id,
            "iat": now,
            "exp": now + 3600,
            **self.google_claims,
        }
        head = _b64(json.dumps({"alg": "RS256", "kid": KID, "typ": "JWT"}).encode())
        body = _b64(json.dumps(claims).encode())
        signature = self._key.sign(f"{head}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        return f"{head}.{body}.{_b64(signature)}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
