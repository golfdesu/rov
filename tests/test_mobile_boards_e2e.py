"""Phone layout of the draft boards: the hero grid keeps its height and scrolls on its own, as on main."""

import os
from pathlib import Path

import pytest

from tests.rust_backend import ROOT, SERVER_BIN, RustServer

# Grid scroll-area floors in px, a little under what main measured (Draft Board 171 / 74, Draft vs AI 197 / 100).
FLOORS = {"/": {(390, 664): 150, (360, 560): 60}, "/practice": {(390, 664): 160, (360, 560): 75}}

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
                # Board pages drop the bottom navigation on phones and open the menu from the header.
                expect(page.get_by_role("navigation", name="Main navigation")).to_have_count(0)
                expect(page.get_by_role("button", name="Open menu").first).to_be_visible()
                for (width, height), floor in floors.items():
                    page.set_viewport_size({"width": width, "height": height})
                    page.wait_for_timeout(200)
                    assert page.evaluate(GRID_HEIGHT) >= floor, f"{path} hero grid is too short at {width}x{height}"
                page.set_viewport_size({"width": 390, "height": 664})
            page.goto(server.base_url + "/tier", wait_until="domcontentloaded")
            expect(page.get_by_role("navigation", name="Main navigation")).to_be_visible()
            assert not errors, errors
        finally:
            server.close()
            browser.close()
