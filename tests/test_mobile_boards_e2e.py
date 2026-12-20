"""Phone layout of the draft boards: only the hero grid scrolls and the bottom navigation floats over it."""

import os
from pathlib import Path

import pytest

from tests.rust_backend import ROOT, SERVER_BIN, RustServer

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
            expect(page.locator("[data-bottom-nav]")).to_have_attribute("data-bottom-nav", "docked")
            assert not errors, errors
        finally:
            server.close()
            browser.close()
