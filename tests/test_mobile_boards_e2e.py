"""Phone layout of the draft boards: only the hero grid scrolls and the bottom navigation floats over it."""

import os
import re
from pathlib import Path

import pytest

from tests.rust_backend import ROOT, SERVER_BIN, RustDb, RustServer

# Grid scroll-area floors in px; main measured Draft Board 171 / 74 and Draft vs AI 197 / 100. Phones have no top bar
# and the Draft Board's view switch shares the win-rate row, so both now measure well above main (301 / 204, 233 / 136).
FLOORS = {"/": {(390, 664): 280, (360, 560): 185}, "/practice": {(390, 664): 210, (360, 560): 115}}

GRID_HEIGHT = """() => {
    const grid = document.querySelector('[data-grid-hero]').closest('.overflow-y-auto');
    const outer = [...document.querySelectorAll('*')].some(el => el !== grid && el.contains(grid)
        && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 2);
    const wide = document.documentElement.scrollWidth > document.documentElement.clientWidth;
    return grid.scrollHeight > grid.clientHeight && !outer && !wide ? grid.clientHeight : 0;
}"""


@pytest.mark.frontend
def test_draft_boards_keep_the_hero_grid_tall_on_phones(tmp_path):
    playwright = pytest.importorskip("playwright.sync_api")
    expect = playwright.expect
    if not SERVER_BIN.is_file():
        pytest.skip("rov-server release binary is missing; run cargo build --release")
    if not (ROOT / "src/frontend/dist/index.html").is_file():
        pytest.skip("frontend bundle is missing; run npm.cmd run build")

    with playwright.sync_playwright() as pw:
        executable = os.environ.get("ROV_PLAYWRIGHT_CHROMIUM_EXECUTABLE")
        if executable and not Path(executable).is_file():
            pytest.skip("Playwright Chromium is not installed")
        try:
            browser = pw.chromium.launch(executable_path=executable)
        except playwright.Error as exc:
            if "Executable doesn't exist" in str(exc):
                pytest.skip("Playwright Chromium is not installed")
            raise
        server = RustServer(tmp_path / "boards.db")
        try:
            context = browser.new_context(
                viewport={"width": 390, "height": 664}, is_mobile=True, has_touch=True, service_workers="block"
            )
            context.add_init_script("localStorage.setItem('minidraft_language', 'en')")
            context.route(
                "https://fonts.googleapis.com/**", lambda route: route.fulfill(content_type="text/css", body="")
            )
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(server.base_url + "/", wait_until="domcontentloaded")
            page.get_by_role("button", name="Continue as Guest", exact=False).first.click()
            for path, floors in FLOORS.items():
                page.goto(server.base_url + path, wait_until="domcontentloaded")
                expect(page.locator("[data-grid-hero]").first).to_be_visible()
                # Phones have no top bar; profile, sign-in and the guide live in the bottom navigation's menu.
                expect(page.get_by_role("link", name="MiniDraft Home")).to_be_hidden()
                # The bottom navigation floats over the grid, slides away while the grid scrolls down and returns on scroll up.
                bar = page.locator("[data-bottom-nav]")
                expect(bar).to_have_attribute("data-bottom-nav", "shown")
                grid = "document.querySelector('[data-grid-hero]').closest('.overflow-y-auto')"
                page.evaluate(f"{grid}.scrollBy(0, 300)")
                expect(bar).to_have_attribute("data-bottom-nav", "hidden")
                page.evaluate(f"{grid}.scrollBy(0, -100)")
                expect(bar).to_have_attribute("data-bottom-nav", "shown")
                for (width, height), floor in floors.items():
                    page.set_viewport_size({"width": width, "height": height})
                    page.wait_for_timeout(200)
                    assert page.evaluate(GRID_HEIGHT) >= floor, f"{path} hero grid is too short at {width}x{height}"
                page.set_viewport_size({"width": 390, "height": 664})
            # The Draft Board's phone view switch sits in the win-rate row and still changes views.
            page.goto(server.base_url + "/", wait_until="domcontentloaded")
            page.get_by_role("button", name="Board and Bans", exact=False).click()
            expect(page.locator("[data-grid-hero]").first).to_be_hidden()
            page.get_by_role("button", name="Hero (", exact=False).click()
            expect(page.locator("[data-grid-hero]").first).to_be_visible()
            page.goto(server.base_url + "/tier", wait_until="domcontentloaded")
            bar = page.locator("[data-bottom-nav]")
            expect(bar).to_have_attribute("data-bottom-nav", "docked")
            # Every page's bar is icon-only; the page names stay for screen readers.
            nav = page.get_by_role("navigation", name="Main navigation")
            expect(nav.get_by_role("link", name="Tier", exact=True)).to_be_visible()
            assert nav.evaluate(
                "el => [...el.querySelectorAll('span')].filter(s => s.textContent.trim())"
                ".every(s => s.getBoundingClientRect().width <= 1)"
            ), "a bottom bar label is visible"
            # The bar collapses to a small pill like the desktop dock, and the choice survives a reload.
            page.get_by_role("button", name="Collapse sidebar").click()
            expect(bar).to_have_attribute("data-bottom-nav", "minimized")
            expect(page.get_by_role("navigation", name="Main navigation")).to_have_count(0)
            page.reload(wait_until="domcontentloaded")
            expect(bar).to_have_attribute("data-bottom-nav", "minimized")
            page.goto(server.base_url + "/", wait_until="domcontentloaded")
            expect(bar).to_have_attribute("data-bottom-nav", "minimized")
            page.get_by_role("button", name="Expand sidebar").click()
            expect(bar).to_have_attribute("data-bottom-nav", "shown")
            assert not errors, errors
        finally:
            server.close()
            browser.close()


# The Draft Board toolbar: its right edge, the page width and the reset button's right edge.
TOOLBAR_FIT = """() => {
    const reset = document.querySelector('[aria-label="Reset this game"]');
    const bar = reset.parentElement.parentElement;
    return [bar.getBoundingClientRect().right, bar.scrollWidth - bar.clientWidth, reset.getBoundingClientRect().right,
        document.documentElement.clientWidth];
}"""


@pytest.mark.frontend
def test_draft_board_toolbar_fits_phones_with_a_hero_pool(tmp_path):
    playwright = pytest.importorskip("playwright.sync_api")
    expect = playwright.expect
    if not SERVER_BIN.is_file():
        pytest.skip("rov-server release binary is missing; run cargo build --release")
    if not (ROOT / "src/frontend/dist/index.html").is_file():
        pytest.skip("frontend bundle is missing; run npm.cmd run build")

    with playwright.sync_playwright() as pw:
        executable = os.environ.get("ROV_PLAYWRIGHT_CHROMIUM_EXECUTABLE")
        if executable and not Path(executable).is_file():
            pytest.skip("Playwright Chromium is not installed")
        try:
            browser = pw.chromium.launch(executable_path=executable)
        except playwright.Error as exc:
            if "Executable doesn't exist" in str(exc):
                pytest.skip("Playwright Chromium is not installed")
            raise
        db_path = tmp_path / "pool.db"
        # Test Stripe keys switch on the billing features, which hero pools need; nothing reaches Stripe.
        server = RustServer(db_path, stripe_secret_key="sk_test_e2e", stripe_webhook_secret="whsec_e2e")
        try:
            db = RustDb(db_path)
            coach = db.register_user("pool_coach", "pool-password")
            token = db.create_session(coach.id)
            with server.client() as api:
                api.cookies.set("rov_session", token)
                lanes = {"DS_Lane": ["Krixi"], "Jungle": [], "Mid": [], "Dragon_Lane": [], "Roam": []}
                for team in ("TEAM A", "TEAM B"):
                    saved = api.put(
                        "/billing/hero-pools",
                        json={"scope": "personal", "team_name": team, "lanes": lanes},
                        headers={"Origin": "http://localhost:3000"},
                    )
                    assert saved.status_code == 200, saved.text
            context = browser.new_context(
                viewport={"width": 393, "height": 643}, is_mobile=True, has_touch=True, service_workers="block"
            )
            context.add_cookies([{"name": "rov_session", "value": token, "url": server.base_url}])
            context.add_init_script("localStorage.setItem('minidraft_language', 'en')")
            context.route(
                "https://fonts.googleapis.com/**", lambda route: route.fulfill(content_type="text/css", body="")
            )
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(server.base_url + "/", wait_until="domcontentloaded")
            pool = page.get_by_role("button", name=re.compile(r"^Pool: "))
            expect(pool).to_be_visible()
            # Hidden, the pool note is a bare screen-reader region with no box; an empty outline once showed under it.
            idle = page.evaluate(
                "() => [...document.querySelectorAll('[role=status]')].filter(el => !el.textContent)"
                ".map(el => el.getBoundingClientRect()).filter(r => r.width > 1 || r.height > 1).length"
            )
            assert idle == 0, "an empty status region still draws a box"
            # Phones show the pool mode as an icon; after a tap the status note names it once, without the button label.
            pool.click()
            note = page.get_by_role("status").filter(has_text=re.compile(r"'s pool"))
            expect(note).to_be_visible()
            assert "Pool:" not in note.inner_text()
            for width in (393, 375, 360):
                page.set_viewport_size({"width": width, "height": 643})
                page.wait_for_timeout(150)
                right, overflow, reset_right, page_width = page.evaluate(TOOLBAR_FIT)
                assert overflow <= 0 and right <= page_width and reset_right <= page_width, (
                    f"toolbar overflows at {width}px: bar {right}, reset {reset_right}, overflow {overflow}"
                )
            assert not errors, errors
        finally:
            server.close()
            browser.close()
