"""Daily request log that survives a new container: time, account id, client build, status and duration.

It never holds an IP address, cookie, request body or query string (OAuth codes travel in the query).
"""

from __future__ import annotations

import logging
import re
import time
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path

LOG_DAYS = 14
MAX_FILE_BYTES = 50 * 1024 * 1024
_THAILAND = timezone(timedelta(hours=7))
_SKIP_PREFIXES = ("/health", "/telemetry/", "/assets/")
_SAFE_BUILD = re.compile(r"[A-Za-z0-9_-]{1,32}")
_request_user: ContextVar[dict | None] = ContextVar("request_user", default=None)


def note_request_user(user_id: int) -> None:
    """Called by the auth dependency. The holder is shared with worker threads, unlike a value set there."""
    holder = _request_user.get()
    if holder is not None:
        holder["id"] = user_id


class _CappedFileHandler(TimedRotatingFileHandler):
    """Stops writing for the rest of the day once the file is full, so a flood cannot fill the disk."""

    def emit(self, record: logging.LogRecord) -> None:
        if self.stream is None or self.stream.tell() < MAX_FILE_BYTES or self.shouldRollover(record):
            super().emit(record)


def create_request_logger(directory: Path) -> logging.Logger | None:
    """A logger writing to ``directory``, or None when it cannot be written: logging must never stop the site."""
    try:
        directory.mkdir(parents=True, exist_ok=True)
        handler = _CappedFileHandler(
            directory / "requests.log", when="midnight", backupCount=LOG_DAYS, encoding="utf-8"
        )
    except OSError as error:
        logging.getLogger(__name__).warning("Request log is off: %s", error)
        return None
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger = logging.Logger("rov.requests", logging.INFO)
    logger.addHandler(handler)
    return logger


class RequestLogMiddleware:
    def __init__(self, app, logger: logging.Logger) -> None:
        self.app = app
        self.logger = logger

    async def __call__(self, scope, receive, send) -> None:
        path = scope.get("path", "")
        # Static files end in an extension and say nothing about an account.
        is_file = scope.get("method") in {"GET", "HEAD"} and "." in path.rsplit("/", 1)[-1]
        if scope["type"] != "http" or is_file or path.startswith(_SKIP_PREFIXES):
            await self.app(scope, receive, send)
            return
        holder: dict = {"id": None}
        token = _request_user.set(holder)
        started, status = time.perf_counter(), 500

        async def send_logged(message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_logged)
        finally:
            _request_user.reset(token)
            build = next((v.decode("latin-1") for k, v in scope["headers"] if k == b"x-client-build"), "")
            safe_path = "".join(ch if ch.isprintable() and not ch.isspace() else "?" for ch in path)[:200]
            self.logger.info(
                "%s %s %s %d %dms user=%s build=%s",
                datetime.now(_THAILAND).isoformat(timespec="seconds"),
                scope["method"],
                safe_path,
                status,
                (time.perf_counter() - started) * 1000,
                holder["id"] or "-",
                build if _SAFE_BUILD.fullmatch(build) else "-",
            )
