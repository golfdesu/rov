"""Load-test script: it stays on this computer, its numbers are right, and it runs against the real server."""

import random
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from scripts import load_test


@pytest.mark.parametrize("url", ["https://minidraft.app", "http://20.2.210.230", "http://localhost.evil.example"])
def test_other_computers_are_refused_without_the_flag(url):
    with pytest.raises(SystemExit, match="allow-remote"):
        load_test.main(["--base-url", url])
    load_test.check_target(url, allow_remote=True)
    load_test.check_target("http://127.0.0.1:8000", allow_remote=False)


def test_summary_and_median():
    samples = [load_test.Sample("a", 200, float(ms)) for ms in range(1, 101)] + [load_test.Sample("b", 500, 7.0)]
    report = load_test.summarize(samples, 10)
    assert (report["a"]["p50"], report["a"]["p95"], report["a"]["p99"], report["a"]["max"]) == (51, 96, 100, 100)
    assert report["a"]["rps"] == 10 and report["all"]["statuses"] == {"200": 100, "500": 1}
    slower = load_test.summarize([load_test.Sample("a", 200, 500.0)], 10)
    merged = load_test.median_of([{"s": report}, {"s": report}, {"s": slower}])["s"]
    assert merged["a"]["p50"] == 51 and merged["a"]["requests"] == 201
    assert merged["b"]["statuses"] == {"500": 2}


def test_new_boards_never_repeat():
    workload = load_test.Workload([])
    bodies = [str(workload.new_board().body) for _ in range(2000)]
    assert len(set(bodies)) == len(bodies)
    # Without accounts (--base-url) nothing is saved.
    rng = random.Random(1)
    assert "save draft" not in {workload.mixed(rng, 0).name for _ in range(500)}


def test_paced_latency_includes_the_time_a_request_waited_for_a_busy_server():
    class Slow(BaseHTTPRequestHandler):
        def do_GET(self):
            time.sleep(0.1)
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Slow)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = load_test.Call("slow", "GET", "/")
        report = load_test.drive(f"http://127.0.0.1:{server.server_port}", lambda _: call, 1, 0.5, rate=40)
    finally:
        server.shutdown()
        server.server_close()
    # 20 requests were due in 0.5 s and one connection needs 2 s for them, so the last ones waited over a second.
    assert report["slow"]["requests"] == 20
    assert report["slow"]["max"] > 1000
