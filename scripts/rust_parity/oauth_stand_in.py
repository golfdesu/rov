"""Google and Discord stand-ins for dump_http_scenarios.py.

The sign-in routes call the providers through `httpx.post` / `httpx.get` and fetch Google's signing keys through a
google-auth transport. Both are replaced here: replies come from a queue and every token or profile request is
recorded (method, provider host + path, form body, Authorization header), so the Rust test can serve the same
replies and check that it sends the same requests. ID tokens are real RS256 JWTs signed with a key made for each
run; the fixture keeps only its public JWKS (the Rust server reads Google's v3 JWKS, Python the v1 PEM map).

Step form: {"oauth_callback": {"provider", "query" (with {state}), "cookie": bool, "replies": [...]}}, where a
reply is {"status", "body"} or {"id_token": {claim overrides; null removes}, "tamper": bool}. It becomes a GET of
the callback with the state cookie of the last login redirect.
"""

from __future__ import annotations

import base64
import copy
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import google.auth._helpers as google_helpers
import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from google.auth import crypt
from google.auth import jwt as google_jwt

KID = "parity-key"
GOOGLE_CLIENT_ID = "gid.apps.googleusercontent.com"
CONFIG = {
    "google_client_id": GOOGLE_CLIENT_ID,
    "google_client_secret": "gsecret",
    "discord_client_id": "did",
    "discord_client_secret": "dsecret",
}


def _b64_int(n: int) -> str:
    return base64.urlsafe_b64encode(n.to_bytes((n.bit_length() + 7) // 8, "big")).rstrip(b"=").decode()


class OAuthStandIn:
    def __init__(self, clock) -> None:
        self.clock = clock
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.private_pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        public = key.public_key()
        pem = public.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        nums = public.public_numbers()
        jwk = {"kty": "RSA", "alg": "RS256", "use": "sig", "kid": KID, "n": _b64_int(nums.n), "e": _b64_int(nums.e)}
        self.jwks = {"keys": [jwk]}
        self.certs = {KID: pem.decode()}
        self.replies: list[tuple[int, object]] = []
        self.exchanges: list[dict] = []
        self.state_cookie: str | None = None
        self.state: str | None = None

    def install(self, auth_module) -> None:
        auth_module.httpx = SimpleNamespace(post=self._post, get=self._get)
        auth_module.google_auth_requests = SimpleNamespace(Request=self._certs_request)
        google_helpers.utcnow = lambda: datetime.fromtimestamp(self.clock.t, timezone.utc).replace(tzinfo=None)

    def _handler(self, request: httpx.Request) -> httpx.Response:
        status, body = self.replies.pop(0)
        self.exchanges.append(
            {
                "method": request.method,
                "path": "/" + request.url.host + request.url.path,
                "body": request.content.decode("utf-8") if request.method == "POST" else None,
                "authorization": request.headers.get("authorization"),
                "status": status,
                "response": copy.deepcopy(body),
            }
        )
        return httpx.Response(status, json=body)

    def _post(self, url, **kwargs):
        with httpx.Client(transport=httpx.MockTransport(self._handler)) as client:
            return client.post(url, **kwargs)

    def _get(self, url, **kwargs):
        with httpx.Client(transport=httpx.MockTransport(self._handler)) as client:
            return client.get(url, **kwargs)

    def _certs_request(self):
        def request(url, method="GET", body=None, headers=None, timeout=None, **kwargs):
            return SimpleNamespace(status=200, data=json.dumps(self.certs).encode(), headers={})

        return request

    def id_token(self, overrides: dict, tamper: bool) -> str:
        now = int(self.clock.t)
        claims = {
            "iss": "https://accounts.google.com",
            "aud": GOOGLE_CLIENT_ID,
            "sub": "g-123",
            "email": "gee@example.com",
            "email_verified": True,
            "name": "Gee",
            "iat": now,
            "exp": now + 3600,
        }
        claims.update(overrides)
        claims = {k: v for k, v in claims.items() if v is not None}
        signer = crypt.RSASigner.from_string(self.private_pem, key_id=KID)
        token = google_jwt.encode(signer, claims).decode()
        if tamper:
            head, _, sig = token.rpartition(".")
            token = f"{head}.{'A' if sig[0] != 'A' else 'B'}{sig[1:]}"
        return token

    def observe(self, resp: httpx.Response) -> None:
        """Remember the state cookie and state of a login redirect."""
        for raw in resp.headers.get_list("set-cookie"):
            name, _, rest = raw.partition("=")
            if name == "rov_oauth_state" and "Max-Age=0" not in raw:
                self.state_cookie = rest.split(";", 1)[0]
        location = resp.headers.get("location", "")
        if "state=" in location:
            self.state = parse_qs(urlsplit(location).query)["state"][0]

    def resolve(self, step: dict) -> dict:
        if "oauth_callback" not in step:
            return step
        spec = step["oauth_callback"]
        for reply in spec.get("replies", []):
            if "id_token" in reply:
                body = {
                    "id_token": self.id_token(reply["id_token"], reply.get("tamper", False)),
                    "token_type": "Bearer",
                }
            else:
                body = reply["body"]
            self.replies.append((reply.get("status", 200), body))
        query = spec["query"].replace("{state}", self.state or "")
        headers = {}
        if spec.get("cookie", True) and self.state_cookie:
            headers["cookie"] = f"rov_oauth_state={self.state_cookie}"
        return {"method": "GET", "path": f"/auth/{spec['provider']}/callback?{query}", "headers": headers}
