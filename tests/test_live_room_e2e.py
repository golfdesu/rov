"""Exercise the real Live Draft Room UI over separate coach and spectator sessions."""

import os
import re
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from tests.rust_backend import ROOT, SERVER_BIN, RustServer


@pytest.mark.frontend
def test_live_room_multi_client(tmp_path):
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
            browser = pw.chromium.launch(executable_path=executable, args=[f"--log-file={tmp_path / 'chromium.log'}"])
        except playwright.Error as exc:
            if "Executable doesn't exist" in str(exc):
                pytest.skip("Playwright Chromium is not installed")
            raise
        try:
            server = RustServer(tmp_path / "live-room.db")
            try:
                errors = []
                with ExitStack() as stack:

                    def new_page(role):
                        context = stack.enter_context(
                            browser.new_context(viewport={"width": 1280, "height": 800}, service_workers="block")
                        )
                        context.add_init_script("localStorage.setItem('minidraft_language', 'en')")
                        # Font CDN access is independent of the room and unavailable in offline CI.
                        context.route(
                            "https://fonts.googleapis.com/**",
                            lambda route: route.fulfill(content_type="text/css", body=""),
                        )
                        page = context.new_page()
                        page.on(
                            "console",
                            lambda msg: (
                                errors.append(f"{role}: {urlsplit(msg.location['url']).path}: {msg.text}")
                                if msg.type == "error"
                                else None
                            ),
                        )
                        page.on("pageerror", lambda exc: errors.append(f"{role}: {exc}"))
                        return context, page

                    host_context, host = new_page("host")
                    host_context.grant_permissions(["clipboard-read", "clipboard-write"], origin=server.base_url)
                    with host.expect_response(
                        lambda response: response.url == f"{server.base_url}/telemetry/event"
                    ) as visit:
                        host.goto(f"{server.base_url}/room")
                    assert visit.value.status == 200
                    expect(host.get_by_role("heading", name="Live Draft Room")).to_be_visible()
                    host.set_viewport_size({"width": 375, "height": 812})
                    expect(host.get_by_role("button", name="Create live draft room")).to_be_visible()
                    assert host.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
                    host.set_viewport_size({"width": 1280, "height": 800})
                    host.get_by_role("radio", name="Bo3", exact=True).click()
                    host.get_by_role("radio", name="No timer", exact=True).click()
                    host.get_by_role("button", name="Create live draft room").click()
                    expect(host.get_by_text("Waiting for both sides to ready up")).to_be_visible()
                    expect(host.get_by_role("dialog")).to_have_count(0)
                    expect(host.get_by_text("Room code", exact=True)).to_be_visible()
                    host.get_by_role("button", name="Room links", exact=True).click()
                    dialog = host.get_by_role("dialog")
                    expect(dialog).to_be_visible()
                    field = dialog.get_by_role("textbox", name="Join link", exact=True)
                    expect(field).to_be_visible()
                    url = field.input_value()
                    parsed = urlsplit(url)
                    assert parsed.path.startswith("/room/") and parsed.fragment.startswith("t=")
                    assert not parsed.query
                    field.locator("..").get_by_role("button", name="Copy", exact=True).click()
                    expect(field.locator("..").get_by_role("button", name="Copied", exact=True)).to_be_visible()
                    assert host.evaluate("navigator.clipboard.readText()") == url
                    host.set_viewport_size({"width": 375, "height": 812})
                    assert dialog.evaluate("element => element.scrollWidth <= element.clientWidth")
                    host.evaluate(
                        "() => { navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard blocked')); }"
                    )
                    field.locator("..").get_by_role("button", name="Copy", exact=True).click()
                    expect(dialog.get_by_text("Tap the link to select and copy it manually.")).to_be_visible()
                    field.click()
                    assert field.evaluate("el => el.selectionStart === 0 && el.selectionEnd === el.value.length")
                    host.set_viewport_size({"width": 1280, "height": 800})
                    dialog.get_by_role("button", name="Close", exact=True).first.click()
                    expect(host.get_by_text("Waiting for both sides to ready up")).to_be_visible()

                    _, blue = new_page("blue")
                    _, red = new_page("red")
                    _, spectator = new_page("spectator")
                    clients = (blue, red, spectator)
                    for client in clients:
                        client.goto(url)
                        expect(client.get_by_text("Spectators", exact=True)).to_be_visible()
                        expect(client.get_by_text("Connected", exact=True)).to_be_visible()
                        expect(client.get_by_text("Waiting for both sides to ready up")).to_be_visible()

                    blue.get_by_role("region", name="Team A", exact=True).get_by_role(
                        "button", name="Take seat"
                    ).click()
                    red.get_by_role("region", name="Team B", exact=True).get_by_role("button", name="Take seat").click()
                    expect(
                        blue.get_by_role("region", name="Spectators").get_by_role("button", name="Move to spectators")
                    ).to_be_visible()
                    expect(
                        blue.get_by_role("region", name="Team A", exact=True).get_by_role("button", name="Take seat")
                    ).to_have_count(0)
                    blue.reload()
                    expect(
                        blue.get_by_role("region", name="Spectators").get_by_role("button", name="Move to spectators")
                    ).to_be_visible()
                    expect(
                        blue.get_by_role("region", name="Team A", exact=True).get_by_role("button", name="Take seat")
                    ).to_have_count(0)
                    blue.get_by_role("button", name="Request side swap").click()
                    expect(red.get_by_role("dialog").get_by_text("Team A wants to swap sides")).to_be_visible()
                    expect(red.get_by_role("dialog").get_by_text("If accepted", exact=True)).to_be_visible()
                    red.get_by_role("dialog").get_by_role("button", name="Approve").click()
                    for client in clients:
                        expect(client.get_by_text("Sides swapped", exact=True)).to_be_visible()
                        expect(
                            client.get_by_role("region", name="Team A", exact=True).get_by_text("Red", exact=True)
                        ).to_be_visible()
                        expect(
                            client.get_by_role("region", name="Team B", exact=True).get_by_text("Blue", exact=True)
                        ).to_be_visible()

                    blue.get_by_role("button", name="Ready", exact=True).click()
                    red.get_by_role("button", name="Ready", exact=True).click()
                    for client in clients:
                        expect(client.get_by_text("Waiting for both sides to ready up")).to_have_count(0)
                        expect(
                            client.get_by_role("alertdialog", name=re.compile(r"^Draft starts in \d seconds$"))
                        ).to_be_visible()
                    for client in clients:
                        # The five-second start countdown clears before the first turn.
                        expect(client.get_by_role("alertdialog")).to_have_count(0, timeout=10_000)
                        expect(client.get_by_text("Blue Ban 1", exact=True)).to_be_visible()
                    # Team B plays blue after the swap, so its coach gets the turn cue and the others wait.
                    expect(red.locator("[data-my-turn]").get_by_text("Your turn · Ban", exact=True)).to_be_visible()
                    expect(red.get_by_text("It's your turn", exact=True)).to_have_count(1)
                    for client in (blue, spectator):
                        expect(client.locator("[data-my-turn]")).to_have_count(0)
                        # The scoreboard already names the turn, so the waiting bar stays hidden until a hover.
                        expect(client.get_by_text(re.compile(r"^Waiting for .+ to ban$"))).to_have_count(0)

                    hero = red.locator('[data-grid-hero="Krixi"]')
                    hero_name = hero.locator("span.truncate").first.inner_text()
                    hero.click()
                    for client in (blue, spectator):
                        preview = client.get_by_text("Hovering", exact=True).locator("..")
                        expect(preview.get_by_text(hero_name, exact=True)).to_be_visible()
                    expect(spectator.get_by_role("button", name="Confirm hero")).to_have_count(0)
                    red.get_by_role("button", name="Confirm hero").click()
                    for client in clients:
                        expect(client.get_by_text("Red Ban 1", exact=True)).to_be_visible()
                        expect(client.locator('[data-grid-hero="Krixi"]')).to_be_disabled()
                    expect(spectator.get_by_role("button", name="Confirm hero")).to_have_count(0)

                    # As on the Draft Board, only the hero grid scrolls; the board itself keeps a fixed height.
                    grid_height = """() => {
                        const grid = document.querySelector('[data-grid-hero]').closest('.overflow-y-auto');
                        const outer = [...document.querySelectorAll('*')].some(el => el !== grid && el.contains(grid)
                            && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 2);
                        const wide = document.documentElement.scrollWidth > document.documentElement.clientWidth;
                        return grid.scrollHeight > grid.clientHeight && !outer && !wide ? grid.clientHeight : 0;
                    }"""
                    for page in (spectator, blue):  # blue acts on Red Ban 1 after the swap
                        for width, height, floor in ((390, 664, 200), (360, 560, 120), (1024, 768, 200)):
                            page.set_viewport_size({"width": width, "height": height})
                            expect(page.get_by_text("Red Ban 1", exact=True)).to_be_visible()
                            assert page.evaluate(grid_height) >= floor, f"hero grid is too short at {width}x{height}"
                        page.set_viewport_size({"width": 1280, "height": 800})
                    spectator.set_viewport_size({"width": 375, "height": 812})

                    # A coach who opens another page mid-draft returns through the Live tab to the same seat and turn.
                    blue.get_by_role("link", name="Tier List", exact=True).click()
                    expect(blue).to_have_url(re.compile(r"/tier$"))
                    blue.get_by_role("link", name="Live Draft Room", exact=True).click()
                    expect(blue).to_have_url(re.compile(r"/room/[A-Z0-9]{8}#t="))
                    blue_room_url = blue.url
                    expect(blue.locator("[data-my-turn]").get_by_text("Your turn · Ban", exact=True)).to_be_visible()
                    expect(blue.get_by_text("Red Ban 1", exact=True)).to_be_visible()
                    # Leave forgets the room, so the Live tab opens the room list; the room link still rejoins.
                    blue.get_by_role("button", name="Leave", exact=True).click()
                    expect(blue).to_have_url(re.compile(r"/room$"))
                    blue.get_by_role("link", name="Tier List", exact=True).click()
                    blue.get_by_role("link", name="Live Draft Room", exact=True).click()
                    expect(blue).to_have_url(re.compile(r"/room$"))
                    expect(blue.get_by_role("heading", name="Live Draft Room")).to_be_visible()
                    blue.goto(blue_room_url)
                    expect(blue.locator("[data-my-turn]").get_by_text("Your turn · Ban", exact=True)).to_be_visible()

                    # Finish Game 1 through the team-bound controls and exercise the real summary overlay.
                    for turn in (
                        "Red Ban 1",
                        "Blue Ban 2",
                        "Red Ban 2",
                        "Blue Pick 1",
                        "Red Pick 1",
                        "Red Pick 2",
                        "Blue Pick 2",
                        "Blue Pick 3",
                        "Red Pick 3",
                        "Red Ban 3",
                        "Blue Ban 3",
                        "Red Ban 4",
                        "Blue Ban 4",
                        "Red Pick 4",
                        "Blue Pick 4",
                        "Blue Pick 5",
                        "Red Pick 5",
                    ):
                        acting = red if turn.startswith("Blue") else blue
                        expect(acting.get_by_text(turn, exact=True)).to_be_visible()
                        candidate = acting.locator("[data-grid-hero]:enabled").first
                        hero_key = candidate.get_attribute("data-grid-hero")
                        candidate.click()
                        acting.get_by_role("button", name="Confirm hero").click()
                        expect(acting.locator(f'[data-grid-hero="{hero_key}"]')).to_be_disabled()
                        # Keep the E2E driver within the server's five-actions-per-second limit.
                        acting.wait_for_timeout(250)

                    summary = host.get_by_role("dialog")
                    expect(summary.get_by_role("heading", name="Game 1 draft complete")).to_be_visible()
                    unset = summary.get_by_role("radio", name="Not set", exact=True)
                    expect(unset).to_have_attribute("aria-checked", "true")
                    summary.get_by_role("radio", name="Blue · Team B", exact=True).click()
                    expect(summary.get_by_role("radio", name="Blue · Team B", exact=True)).to_have_attribute(
                        "aria-checked", "true"
                    )
                    unset.click()
                    expect(unset).to_have_attribute("aria-checked", "true")
                    summary.get_by_role("button", name="Minimize", exact=True).click()
                    host.get_by_role("button", name="Open game summary", exact=True).click()
                    expect(summary).to_be_visible()
                    host.set_viewport_size({"width": 375, "height": 812})
                    assert summary.evaluate("element => element.scrollWidth <= element.clientWidth")
                    summary.get_by_role("button", name="Minimize", exact=True).click()
                    host.get_by_role("button", name="Open game summary", exact=True).click()
                    expect(summary).to_be_visible()
                    summary.get_by_role("button", name="Start next game now", exact=True).click()
                    expect(
                        host.get_by_role("alertdialog", name=re.compile(r"^Draft starts in \d seconds$"))
                    ).to_be_visible()
                    expect(host.get_by_text("Blue Ban 1", exact=True)).to_be_visible()

                    # Closing the room sends every other participant back to the room list.
                    host.get_by_role("button", name="Close room").click()
                    expect(host.get_by_role("heading", name="Live Draft Room")).to_be_visible()
                    for client in clients:
                        expect(client.get_by_text("The owner closed the room", exact=True)).to_be_visible()
                        expect(client.get_by_role("heading", name="Live Draft Room")).to_be_visible()
                    # A closed room is forgotten, so the Live tab opens the room list again.
                    blue.get_by_role("link", name="Tier List", exact=True).click()
                    blue.get_by_role("link", name="Live Draft Room", exact=True).click()
                    expect(blue).to_have_url(re.compile(r"/room$"))
                    expect(blue.get_by_role("heading", name="Live Draft Room")).to_be_visible()
                    assert not errors, errors
            finally:
                server.close()
        finally:
            browser.close()
