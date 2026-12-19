"""Exercise the real Live Draft Room UI over separate coach and spectator sessions."""

import os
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
                    host.get_by_role("button", name="Bo3", exact=True).click()
                    host.get_by_label("Turn time").select_option("off")
                    host.get_by_role("button", name="Create live draft room").click()
                    dialog = host.get_by_role("dialog")
                    expect(dialog).to_be_visible()
                    links = {}
                    for role in ("Blue Coach", "Red Coach", "Spectator"):
                        field = dialog.get_by_role("textbox", name=role, exact=True)
                        expect(field).to_be_visible()
                        url = field.input_value()
                        parsed = urlsplit(url)
                        assert parsed.path.startswith("/room/") and parsed.fragment.startswith("t=")
                        assert not parsed.query
                        field.locator("..").get_by_role("button", name="Copy", exact=True).click()
                        expect(field.locator("..").get_by_role("button", name="Copied", exact=True)).to_be_visible()
                        assert host.evaluate("navigator.clipboard.readText()") == url
                        links[role] = url
                    assert len(set(links.values())) == 3
                    host.set_viewport_size({"width": 375, "height": 812})
                    assert dialog.evaluate("element => element.scrollWidth <= element.clientWidth")
                    host.evaluate(
                        "() => { navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard blocked')); }"
                    )
                    field = dialog.get_by_role("textbox", name="Blue Coach", exact=True)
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
                    for role, client in zip(links, clients, strict=True):
                        client.goto(links[role])
                        expect(client.get_by_text(role, exact=True)).to_be_visible()
                        expect(client.get_by_text("Connected", exact=True)).to_be_visible()
                        expect(client.get_by_text("Waiting for both sides to ready up")).to_be_visible()

                    blue.get_by_role("button", name="Ready", exact=True).click()
                    red.get_by_role("button", name="Ready", exact=True).click()
                    for client in clients:
                        expect(client.get_by_text("Waiting for both sides to ready up")).to_have_count(0)
                        expect(client.get_by_text("Blue Ban 1", exact=True)).to_be_visible()

                    hero = blue.locator('[data-grid-hero="Krixi"]')
                    hero_name = hero.locator("span.truncate").first.inner_text()
                    hero.click()
                    for client in (red, spectator):
                        preview = client.get_by_text("Hovering", exact=True).locator("..")
                        expect(preview.get_by_text(hero_name, exact=True)).to_be_visible()
                    expect(spectator.get_by_role("button", name="Confirm hero")).to_have_count(0)
                    blue.get_by_role("button", name="Confirm hero").click()
                    for client in clients:
                        expect(client.get_by_text("Red Ban 1", exact=True)).to_be_visible()
                        expect(client.locator('[data-grid-hero="Krixi"]')).to_be_disabled()
                    expect(spectator.get_by_role("button", name="Confirm hero")).to_have_count(0)

                    spectator.set_viewport_size({"width": 375, "height": 812})
                    expect(spectator.get_by_text("Red Ban 1", exact=True)).to_be_visible()
                    assert spectator.evaluate(
                        "document.documentElement.scrollWidth <= document.documentElement.clientWidth"
                    )
                    assert not errors, errors
            finally:
                server.close()
        finally:
            browser.close()
