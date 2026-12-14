"""Measure how many requests the real server handles, and what the telemetry writes cost it.

python scripts/load_test.py                      # /predict alone at 1-32 clients, then mixed traffic
python scripts/load_test.py --compare            # the same with and without telemetry writes
python scripts/load_test.py --base-url http://127.0.0.1:8000 --json

By default it starts its own uvicorn with a temporary database, limited to 2 CPU cores like the production VM.
Another host than this computer is refused without --allow-remote: a load test of the live site is an outage.
Latency of paced traffic counts from the moment a request was due, so a stalled server cannot hide its queue.
"""

import argparse
import http.client
import itertools
import json
import os
import random
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

PREDICT_CLIENTS = (1, 4, 8, 16, 32)
MIXED_CLIENTS = 32
SAVED_GAMES = 30
LOCK_ERROR = "database is locked"
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


@dataclass(frozen=True)
class Call:
    name: str
    method: str
    path: str
    body: dict[str, Any] | None = None
    headers: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Sample:
    name: str
    status: int  # 0: no answer
    ms: float


def check_target(base_url: str, allow_remote: bool) -> None:
    if urlsplit(base_url).hostname not in LOCAL_HOSTS and not allow_remote:
        raise SystemExit(f"{base_url} is not this computer. Add --allow-remote only for a server you may overload.")


def percentile(values: list[float], share: float) -> float:
    """Nearest-rank percentile of a non-empty list."""
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * share))]


def summarize(samples: list[Sample], seconds: float) -> dict[str, dict[str, Any]]:
    groups: dict[str, list[Sample]] = defaultdict(list)
    for sample in samples:
        groups["all"].append(sample)
        groups[sample.name].append(sample)
    report = {}
    for name, group in groups.items():
        times = [sample.ms for sample in group]
        statuses: dict[str, int] = defaultdict(int)
        for sample in group:
            statuses[str(sample.status)] += 1
        report[name] = {
            "requests": len(group),
            "rps": round(len(group) / seconds, 1),
            "p50": round(percentile(times, 0.50), 2),
            "p95": round(percentile(times, 0.95), 2),
            "p99": round(percentile(times, 0.99), 2),
            "max": round(max(times), 2),
            "statuses": dict(sorted(statuses.items())),
        }
    return report


class Workload:
    """Requests built from the replayed pro games of tests/golden_scenarios.py."""

    def __init__(self, sessions: list[str]):
        from tests.golden_scenarios import golden_requests

        boards = [request.model_dump(mode="json") for name, request in golden_requests() if name.endswith("_nola")]
        self.boards = [board for board in boards if board["ally_bans"] or board["enemy_bans"]]
        heroes = json.loads((ROOT / "data" / "heroes_130_full.json").read_text(encoding="utf-8"))
        names = sorted(row["name"] for row in (heroes.values() if isinstance(heroes, dict) else heroes))
        pairs = list(itertools.combinations(names, 2))
        random.Random(7).shuffle(pairs)
        self._pairs = itertools.cycle(pairs)
        self._count = itertools.count()
        self._lock = threading.Lock()
        self.sessions = sessions

    def _headers(self, number: int) -> dict[str, str]:
        # Many visitors, not one: the rate limiters and the per-visitor counters see a new address and browser.
        guest = number % 5000
        return {"X-Forwarded-For": f"10.1.{guest // 250}.{guest % 250 + 1}", "X-Client-Id": f"loadtest-{guest:06d}"}

    def new_board(self) -> Call:
        """A real board with two unused global bans, so that no earlier request has cached it."""
        with self._lock:
            number = next(self._count)
            board = self.boards[number % len(self.boards)]
            used = {h for key in ("ally_picks", "enemy_picks", "ally_bans", "enemy_bans") for h in board[key]}
            pair = next(pair for pair in self._pairs if not used & set(pair))
        return Call("predict new", "POST", "/predict", {**board, "global_bans": list(pair)}, self._headers(number))

    def mixed(self, rng: random.Random, client: int) -> Call:
        number = rng.randrange(10**6)
        headers = self._headers(number)
        roll = rng.random()
        if roll < 0.25:
            return self.new_board()
        if roll < 0.50:
            return Call("predict seen", "POST", "/predict", rng.choice(self.boards), headers)
        if roll < 0.70:
            board = rng.choice(self.boards)
            lane = rng.choice(("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"))
            picks = {"position": lane, "enemy_picks": board["enemy_picks"], "ally_picks": board["ally_picks"][:4]}
            return Call("ranked", "POST", "/predict/ranked", picks, headers)
        if roll < 0.80:
            return Call("heroes", "GET", "/heroes", None, headers)
        if roll < 0.85 or not self.sessions:
            return Call("sample analytics", "GET", "/analytics/sample", None, headers)
        return self.save(client, number)

    def save(self, client: int, number: int) -> Call:
        board = self.boards[-1]
        games = [
            {
                "id": f"load-{n}",
                "seriesName": f"S{n // 5}",
                "gameNumber": n % 5 + 1,
                "timestamp": "2026-12-13 13:00:00",
                "blueTeamName": "Blue",
                "redTeamName": "Red",
                "blueSideTeam": "A",
                "bluePicks": board["ally_picks"],
                "redPicks": board["enemy_picks"],
                "blueBans": board["ally_bans"],
                "redBans": board["enemy_bans"],
            }
            for n in range(SAVED_GAMES)
        ]
        # One account per client: two browsers saving over each other would answer 409.
        body = {"seriesGames": games, "stepIndex": number % 18, "updatedAt": time.time_ns() // 1_000_000}
        headers = {"Cookie": self.sessions[client % len(self.sessions)], "X-Forwarded-For": f"10.2.0.{client + 1}"}
        return Call("save draft", "PUT", "/draft/session", body, headers)


def drive(base_url: str, make: Callable[[int], Call], clients: int, seconds: float, rate: float | None = None) -> dict:
    """Send requests from ``clients`` threads, as fast as answers come or at ``rate`` per second in total."""
    target = urlsplit(base_url)
    connect = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    samples: list[list[Sample]] = [[] for _ in range(clients)]
    ticket = itertools.count()
    ticket_lock = threading.Lock()
    start = time.perf_counter() + 0.2
    end = start + seconds

    def work(client: int) -> None:
        connection = connect(target.hostname, target.port, timeout=30)
        time.sleep(max(0.0, start - time.perf_counter()))
        while True:
            call = make(client)
            payload = json.dumps(call.body).encode() if call.body is not None else None
            due = time.perf_counter()
            if rate:
                with ticket_lock:
                    due = start + next(ticket) / rate
            if due >= end:
                break
            time.sleep(max(0.0, due - time.perf_counter()))
            try:
                headers = {"Content-Type": "application/json", "Origin": base_url, **call.headers}
                connection.request(call.method, call.path, payload, headers)
                response = connection.getresponse()
                response.read()
                status = response.status
            except (OSError, http.client.HTTPException):
                connection.close()
                status = 0
            samples[client].append(Sample(call.name, status, (time.perf_counter() - due) * 1000))
        connection.close()

    threads = [threading.Thread(target=work, args=(n,)) for n in range(clients)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    elapsed = max(seconds, time.perf_counter() - start)
    return summarize([sample for group in samples for sample in group], elapsed)


def serve(port: int, cores: int, telemetry: bool) -> None:
    """The server process: the real app, pinned to a few cores."""
    if cores:
        try:
            import psutil
        except ImportError:
            print("psutil is not installed: the server uses every core", file=sys.stderr)
        else:
            psutil.Process().cpu_affinity(list(range(cores)))
    import uvicorn

    from src.backend.api import app
    from src.backend.db import UserDatabase

    if not telemetry:
        # The most that batching could ever save: the same request without its telemetry transaction.
        UserDatabase.record_predict_telemetry = lambda self, **_: None
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


@contextmanager
def local_server(cores: int, telemetry: bool = True) -> Iterator[tuple[str, list[str], Path]]:
    """Start the server on a temporary database; yield its URL, session cookies and log file."""
    from src.backend.db import SESSION_COOKIE_NAME, UserDatabase

    with tempfile.TemporaryDirectory(prefix="minidraft-load-", ignore_cleanup_errors=True) as folder:
        database = UserDatabase(Path(folder) / "load.db")
        cookies = []
        for n in range(MIXED_CLIENTS):
            user = database.register_user(f"load_user_{n}", "load-test-password")
            cookies.append(f"{SESSION_COOKIE_NAME}={database.create_session(user.id)}")
        database.close()
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        env = os.environ | {
            "ROV_DB_PATH": str(Path(folder) / "load.db"),
            "ROV_ENV": "development",
            "ROV_LOG_DIR": "",
            "ROV_INFERENCE_BACKEND": "onnx",
            # Empty values also stop .env from supplying the real ones.
            "STRIPE_SECRET_KEY": "",
            "STRIPE_WEBHOOK_SECRET": "",
            "ROV_GEMINI_API_KEY": "",
            "OMP_NUM_THREADS": "1",
            "MKL_NUM_THREADS": "1",
            "ROV_TORCH_NUM_THREADS": "1",
        }
        command = [sys.executable, str(Path(__file__).resolve()), "--serve", str(port), "--cores", str(cores)]
        log_path = Path(folder) / "server.log"
        with log_path.open("w", encoding="utf-8") as log:
            extra = [] if telemetry else ["--no-telemetry"]
            server = subprocess.Popen([*command, *extra], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                _wait_until_ready(port, server, log_path)
                yield f"http://127.0.0.1:{port}", cookies, log_path
            finally:
                server.terminate()
                server.wait(timeout=30)


def _wait_until_ready(port: int, server: subprocess.Popen, log_path: Path) -> None:
    for _ in range(240):
        if server.poll() is not None:
            break
        try:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            connection.request("GET", "/heroes")
            if connection.getresponse().status == 200:
                return
        except OSError:
            time.sleep(0.25)
        finally:
            connection.close()
    raise SystemExit("The server did not start:\n" + log_path.read_text(encoding="utf-8")[-2000:])


def run(base_url: str, sessions: list[str], args: argparse.Namespace) -> dict[str, dict]:
    workload = Workload(sessions)
    drive(base_url, lambda _: workload.new_board(), 2, min(2.0, args.seconds))  # warm up
    results = {}
    if not args.mixed_only:
        for clients in PREDICT_CLIENTS:
            results[f"predict, {clients} clients"] = drive(
                base_url, lambda _: workload.new_board(), clients, args.seconds
            )
    rngs = [random.Random(client) for client in range(MIXED_CLIENTS)]
    for rate in args.rates:
        results[f"mixed, {rate:g} requests/s"] = drive(
            base_url, lambda client: workload.mixed(rngs[client], client), MIXED_CLIENTS, args.seconds, rate
        )
    return results


def median_of(rounds: list[dict[str, dict]]) -> dict[str, dict]:
    """Median of each latency and rate over the rounds; requests and statuses are added up."""
    merged: dict[str, dict] = {}
    for scenario, first in rounds[0].items():
        merged[scenario] = {}
        for name in first:
            rows = [r[scenario][name] for r in rounds if name in r[scenario]]
            row: dict[str, Any] = {
                key: round(statistics.median(r[key] for r in rows), 2) for key in ("rps", "p50", "p95", "p99", "max")
            }
            statuses: dict[str, int] = defaultdict(int)
            for status, count in (pair for r in rows for pair in r["statuses"].items()):
                statuses[status] += count
            merged[scenario][name] = {"requests": sum(r["requests"] for r in rows), **row, "statuses": dict(statuses)}
    return merged


def show(title: str, results: dict[str, dict], locks: int | None) -> None:
    print(f"\n{title}" + ("" if locks is None else f" ({LOCK_ERROR}: {locks})"))
    print(f"{'':42}{'requests':>9}{'req/s':>8}{'p50':>9}{'p95':>9}{'p99':>9}{'max':>9}  statuses")
    for scenario, report in results.items():
        for name, row in report.items():
            if len(report) == 2 and name != "all":
                continue  # one kind of request: its row repeats the total
            label = scenario if name == "all" else f"    {name}"
            statuses = " ".join(f"{status}:{count}" for status, count in row["statuses"].items())
            numbers = "".join(f"{row[key]:>9.1f}" for key in ("p50", "p95", "p99", "max"))
            print(f"{label:42}{row['requests']:>9}{row['rps']:>8.1f}{numbers}  {statuses}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base-url", help="test a server that is already running (without signed-in saves)")
    parser.add_argument("--allow-remote", action="store_true")
    parser.add_argument("--compare", action="store_true", help="also run without telemetry writes")
    parser.add_argument("--mixed-only", action="store_true")
    parser.add_argument("--seconds", type=float, default=10.0, help="length of each scenario")
    parser.add_argument("--rates", type=float, nargs="*", default=[14.0, 70.0, 140.0], help="mixed requests per second")
    parser.add_argument("--rounds", type=int, default=1, help="repeat and report the median")
    parser.add_argument("--cores", type=int, default=2, help="CPU cores for the server, 0 for all")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--serve", type=int, help=argparse.SUPPRESS)
    parser.add_argument("--no-telemetry", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.serve:
        serve(args.serve, args.cores, not args.no_telemetry)
        return 0
    if args.seconds <= 0 or args.rounds < 1 or any(rate <= 0 for rate in args.rates):
        parser.error("--seconds, --rounds and --rates must be positive")
    if args.base_url:
        check_target(args.base_url, args.allow_remote)
        if args.compare:
            parser.error("--compare needs the server that this script starts")
        rounds = {"server": [run(args.base_url, [], args) for _ in range(args.rounds)]}
        locks: dict[str, int | None] = {"server": None}
    else:
        modes = {"with telemetry writes": True} | ({"without telemetry writes": False} if args.compare else {})
        rounds = {mode: [] for mode in modes}
        locks = dict.fromkeys(modes, 0)
        for number in range(args.rounds):
            # Alternate the order, so that a slowly warming computer does not favour one side.
            for mode in list(modes)[:: -1 if number % 2 else 1]:
                with local_server(args.cores, modes[mode]) as (url, cookies, log_path):
                    rounds[mode].append(run(url, cookies, args))
                    locks[mode] += log_path.read_text(encoding="utf-8", errors="replace").count(LOCK_ERROR)
    results = {mode: median_of(runs) for mode, runs in rounds.items()}
    if args.json:
        print(json.dumps({"lock_errors": locks, "results": results}, indent=2))
    else:
        for mode, result in results.items():
            show(mode, result, locks[mode])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
