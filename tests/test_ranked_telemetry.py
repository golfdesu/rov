"""Browser regression coverage for Ranked telemetry without sending PostHog events."""

import os
import shutil
import socket
import subprocess
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

import pytest

FRONTEND = Path(__file__).resolve().parents[1] / "src" / "frontend"
ANALYTICS_STUB = """
export function captureAnalyticsEvent(name, properties) {
  window.rankTestEvents.push({ name, ...properties });
}
export const initAnalytics = () => {};
export const isAnalyticsEnabled = () => true;
export const isFeatureFlagEnabled = (_key, fallback = false) => fallback;
export const identifyAnalyticsUser = () => {};
export const resetAnalyticsUser = () => {};
"""


@pytest.fixture(scope="module")
def ranked_browser():
    playwright = pytest.importorskip("playwright.sync_api")
    node = shutil.which("node")
    vite = FRONTEND / "node_modules" / "vite" / "bin" / "vite.js"
    if not node or not vite.is_file():
        pytest.skip("The Ranked browser test requires Node and frontend dependencies.")

    with playwright.sync_playwright() as runtime:
        if not Path(runtime.chromium.executable_path).is_file():
            pytest.skip("The Ranked browser test requires Playwright Chromium.")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        base_url = f"http://127.0.0.1:{port}"
        with subprocess.Popen(
            [node, str(vite), "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
            cwd=FRONTEND,
            env={**os.environ, "VITE_POSTHOG_KEY": ""},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ) as server:
            try:
                for _ in range(100):
                    try:
                        with urlopen(f"{base_url}/rank", timeout=0.5):
                            break
                    except (URLError, TimeoutError):
                        assert server.poll() is None, "Vite stopped before serving the Ranked page."
                        time.sleep(0.1)
                else:
                    pytest.fail("Vite did not serve the Ranked page.")
                with runtime.chromium.launch() as browser:
                    yield browser, base_url, playwright.expect
            finally:
                server.terminate()


def test_ranked_telemetry_attributes_only_current_user_actions(ranked_browser):
    browser, base_url, expect = ranked_browser
    with browser.new_context(viewport={"width": 1280, "height": 800}, service_workers="block") as context:
        context.route(
            "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
        )
        context.add_init_script("""
            window.rankTestEvents = [];
            localStorage.setItem('minidraft_language', 'en');
            localStorage.setItem('minidraft_announcement_v2:user:rank_test',
                JSON.stringify({status: 'seen', version: '2026-11-25'}));
        """)
        page = context.new_page()
        page.route(
            "**/src/utils/analytics.ts*",
            lambda route: route.fulfill(content_type="application/javascript", body=ANALYTICS_STUB),
        )
        page.route(
            "**/auth/me",
            lambda route: route.fulfill(
                json={
                    "authenticated": True,
                    "user": {"id": 1, "username": "rank_test", "display_name": "Rank Test"},
                }
            ),
        )
        page.route("**/telemetry/**", lambda route: route.fulfill(json={}))
        page.route("**/draft/**", lambda route: route.fulfill(json={}))
        page.route("**/heroes", lambda route: route.fulfill(json=[]))
        page.route("**/inbox**", lambda route: route.fulfill(json={"items": [], "unread_count": 0}))

        pool_reads = []
        pool_released = False
        remote_pool = {"position": "Jungle", "mode": "off", "lanes": {}, "updated_at": 1}

        def ranked_pool(route):
            if route.request.method == "GET" and not pool_released:
                pool_reads.append(route)
            else:
                route.fulfill(json=remote_pool)

        page.route("**/draft/ranked-pool", ranked_pool)
        requests = []
        held = []
        roam_response = "hold"

        def predict(route):
            body = route.request.post_data_json
            requests.append(body["position"])
            if body["position"] == "Roam":
                if roam_response == "hold":
                    held.append(route)
                    return
                if roam_response == "fail":
                    route.fulfill(status=503, json={"detail": "Fixture failure"})
                    return

            route.fulfill(
                json={
                    "recommendations": [
                        {"hero_name": name, "reason_code": "safe_first", "early_safety_pct": 70, "reason_heroes": []}
                        for name in ("Paine", "Thane")
                        if name not in body["excluded_heroes"]
                    ],
                    "open_enemy_lanes": [],
                }
            )

        page.route("**/predict/ranked", predict)

        def events(name):
            return page.evaluate("(name) => window.rankTestEvents.filter(event => event.name === name)", name)

        def wait_for_event(name, count):
            page.wait_for_function(
                "([name, count]) => window.rankTestEvents.filter(e => e.name === name).length >= count",
                arg=[name, count],
            )
            found = events(name)
            assert len(found) == count
            return found[-1]

        page.goto(f"{base_url}/rank")
        positions = page.get_by_role("group", name="Your position").get_by_role("button")
        suggested = page.get_by_role("region", name="Suggested heroes")
        expect(suggested.locator("article")).to_have_count(2)
        assert requests == ["DS_Lane"]
        assert pool_reads
        pool_released = True
        for read in pool_reads:
            read.fulfill(json=remote_pool)
        expect(positions.nth(1)).to_have_attribute("aria-pressed", "true")
        expect(suggested).to_have_attribute("aria-busy", "false")
        assert requests == ["DS_Lane", "Jungle"]
        assert not events("rank_engaged")
        assert not events("rank_results_shown")

        positions.nth(2).click()
        assert wait_for_event("rank_engaged", 1)["action"] == "position"
        first = wait_for_event("rank_results_shown", 1)
        assert first["position"] == "Mid" and not first["cache_hit"]
        assert first["visible_count"] == 2 and first["enemy_count"] == first["ally_count"] == 0

        positions.nth(1).click()
        cached = wait_for_event("rank_results_shown", 2)
        assert cached["cache_hit"] and cached["latency_ms"] == 0
        positions.nth(2).click()
        assert wait_for_event("rank_results_shown", 3)["cache_hit"]
        assert requests.count("Mid") == 1

        page.evaluate("history.pushState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate'))")
        expect(suggested).to_have_count(0)
        page.evaluate("history.pushState(null, '', '/rank'); dispatchEvent(new PopStateEvent('popstate'))")
        expect(suggested.locator("article")).to_have_count(2)
        assert len(events("rank_results_shown")) == 3
        assert requests.count("Jungle") == 1

        suggested.locator("article").first.get_by_role("button", name="Inspect Paine", exact=True).click()
        assert wait_for_event("rank_inspect_opened", 1) == {
            "name": "rank_inspect_opened",
            "hero_name": "Paine",
            "rank": 1,
            "reason_code": "safe_first",
            "has_enemies": False,
            "has_allies": False,
        }
        page.get_by_role("dialog").get_by_role("button", name="Hide this hero for this match").click()
        assert wait_for_event("rank_results_shown", 4)["hidden_count"] == 1
        assert len(events("rank_hide_hero")) == len(events("rank_engaged")) == 1

        positions.nth(4).click()
        expect(suggested).to_have_attribute("aria-busy", "true")
        for _ in range(25):
            if held:
                break
            page.wait_for_timeout(20)
        assert held, "Roam prediction should be in flight before switching lanes."
        positions.nth(3).click()
        assert wait_for_event("rank_results_shown", 5)["position"] == "Dragon_Lane"
        held[0].abort()
        assert not events("rank_results_failed")
        roam_response = "fail"
        positions.nth(4).click()
        assert wait_for_event("rank_results_failed", 1)["position"] == "Roam"
        assert len(events("rank_results_shown")) == 5
        roam_response = "success"
        page.get_by_role("button", name="Try again", exact=True).click()
        assert wait_for_event("rank_results_shown", 6)["action"] == "retry"
