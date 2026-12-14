"""Browser audit of the two-pick comparison on the draft board. Called by audit_ux_ui.py, which starts the server.

Set ROV_AUDIT_SHOTS to a folder to save a screenshot of every state.
"""

from __future__ import annotations

import os
import time
from collections.abc import Callable
from pathlib import Path

from playwright.sync_api import Browser, Page, expect

VIEWPORTS = ({"width": 375, "height": 667}, {"width": 1280, "height": 800})
# Blue Pick 3: the walk crosses the second bans, so the dialog shows every kind of row.
BOARD = {
    "stepIndex": 8,
    "blueBans": ["Sinestrea", "Dolia"],
    "redBans": ["Rouie", "Y'bneth"],
    "bluePicks": ["Tamyn", "Evita"],
    "redPicks": ["Astrid", "Violet"],
}
TEXT = {
    "th": {
        "open": "เทียบ 2 ตัว",
        "card": "เทียบ ",
        "likely": "คำตอบที่เจอบ่อย",
        "chosen": "คำตอบที่เลือก",
        "opponent": "ลองเปลี่ยนคำตอบของฝั่งตรงข้าม",
        "add": "เลือกฮีโร่",
        "plans": "ดูแพ็ก",
        "sign_in": "เข้าสู่ระบบ",
        "lock": "ล็อก ",
        "change": "เปลี่ยน ",
    },
    "en": {
        "open": "Compare 2 picks",
        "card": "Compare ",
        "likely": "Most likely answer",
        "chosen": "Chosen answer",
        "opponent": "Try another answer from the opponent",
        "add": "Pick a Hero",
        "plans": "View plans",
        "sign_in": "Log In",
        "lock": "Lock ",
        "change": "Change ",
    },
}


def audit_draft_compare(
    browser: Browser,
    base_url: str,
    viewport_metrics: Callable[[Page], tuple[bool, list[dict]]],
    dom_metrics: Callable[..., dict],
) -> None:
    print("[Compare] Auditing the two-pick comparison and its upgrade prompt (TH/EN, mobile/desktop)...")
    from src.backend.api import get_user_db
    from src.backend.db import SESSION_COOKIE_NAME

    db = get_user_db()
    paid = db.register_user("compare_paid_user", "audit-password")
    free = db.register_user("compare_free_user", "audit-password")
    with db._connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)",
            (paid.id, int(time.time()) + 86400),
        )
    shots = os.environ.get("ROV_AUDIT_SHOTS")

    for lang, text in TEXT.items():
        for viewport in VIEWPORTS:
            size = f"{lang} {viewport['width']}x{viewport['height']}"

            def check(page: Page, state: str, lang: str = lang, size: str = size) -> None:
                page.wait_for_timeout(250)
                if shots:
                    name = f"{size} {state}".replace(" ", "_")
                    page.screenshot(path=str(Path(shots) / f"{name}.png"))
                overflow, undersized = viewport_metrics(page)
                assert not overflow, f"Compare {state}: horizontal overflow ({size})"
                assert not undersized, f"Compare {state}: undersized targets ({size}): {undersized}"
                panel = page.get_by_role("dialog").last
                inner = panel.evaluate("(el) => el.scrollWidth - el.clientWidth")
                assert inner <= 1, f"Compare {state}: dialog scrolls sideways by {inner}px ({size})"
                dom = dom_metrics(page, check_en_leaks=(lang == "en"))
                assert not dom["enLeaks"], f"Compare {state}: Thai leaks in EN ({size}): {dom['enLeaks']}"

            for user in (paid, free, None):
                with browser.new_context(viewport=viewport, service_workers="block") as context:
                    context.add_init_script(f"localStorage.setItem('minidraft_language', '{lang}');")
                    if user is not None:
                        context.add_cookies(
                            [{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}]
                        )
                        session_url = f"{base_url}/draft/session"
                        session = context.request.get(session_url).json()
                        session.update(BOARD, updatedAt=int(time.time() * 1000))
                        saved = context.request.put(session_url, data=session, headers={"Origin": base_url})
                        assert saved.ok, saved.text()
                    page = context.new_page()
                    errors: list[str] = []
                    requests: list[str] = []
                    page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
                    page.on(
                        "request",
                        lambda r, requests=requests: (
                            requests.append(r.method) if r.url.endswith("/draft/compare") else None
                        ),
                    )
                    page.route(f"{base_url}/inbox*", lambda route: route.abort())
                    page.goto(base_url, wait_until="domcontentloaded")
                    if user is None:
                        _enter_as_guest(page, lang)

                    open_button = (
                        page.get_by_role("button", name=text["open"], exact=True).locator("visible=true").first
                    )
                    expect(open_button).to_be_enabled(timeout=10_000)
                    overflow, undersized = viewport_metrics(page)
                    assert not overflow and not undersized, f"Compare button breaks the board ({size}): {undersized}"
                    if shots:
                        page.screenshot(path=str(Path(shots) / f"{size.replace(' ', '_')}_board.png"))
                    if user is paid:
                        _audit_card_choice(page, text, viewport["width"], size, shots)
                    open_button.click()
                    dialog = page.get_by_role("dialog", name=text["open"])
                    expect(dialog).to_be_visible()

                    if user is not paid:
                        expect(dialog.locator("[data-compare-upgrade]")).to_be_visible()
                        check(page, "guest" if user is None else "free")
                        assert not requests, f"An account without the feature sent a comparison ({size})"
                        if user is None:
                            expect(dialog.get_by_role("button", name=text["sign_in"], exact=True)).to_be_visible()
                        else:
                            dialog.get_by_role("link", name=text["plans"], exact=True).click()
                            page.wait_for_url(f"{base_url}/plans")
                        assert not errors, errors
                        continue

                    _audit_paid_dialog(page, text, check)
                    assert not errors, errors


def _audit_card_choice(page: Page, text: dict[str, str], width: int, size: str, shots: str | None) -> None:
    """Any two suggestion cards can be compared, not only the top two. Phones change the picks in the dialog."""
    toggles = page.locator("ol > li > button[aria-pressed]").locator("visible=true")
    if width < 768:
        expect(toggles).to_have_count(0)
        return
    expect(toggles).to_have_count(5)
    chosen = [(toggles.nth(i).get_attribute("aria-label") or "").removeprefix(text["card"]) for i in (3, 2)]
    toggles.nth(3).click()
    expect(toggles.nth(3)).to_have_attribute("aria-pressed", "true")
    if shots:
        page.screenshot(path=str(Path(shots) / f"{size.replace(' ', '_')}_choice.png"))
    toggles.nth(3).click()
    expect(toggles.nth(3)).to_have_attribute("aria-pressed", "false")
    toggles.nth(3).click()
    toggles.nth(2).click()
    dialog = page.get_by_role("dialog", name=text["open"])
    branches = dialog.locator("[data-compare-branch]")
    expect(branches).to_have_count(2)
    assert [branches.nth(i).get_attribute("aria-label") for i in (0, 1)] == chosen, f"wrong picks ({size})"
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    expect(toggles.nth(3)).to_have_attribute("aria-pressed", "false")


def _enter_as_guest(page: Page, lang: str) -> None:
    """Guests start on an empty board, so ban two heroes a side to reach the first pick."""
    name = "เข้าใช้งานแบบ Guest ทันที" if lang == "th" else "Continue as Guest"
    page.get_by_role("button", name=name).first.click()
    page.evaluate(
        """() => {
            const key = 'rov_draft_session_v1:guest';
            const saved = JSON.parse(localStorage.getItem(key) || '{}');
            Object.assign(saved, { stepIndex: 4, blueBans: ['Sinestrea', 'Dolia'], redBans: ['Rouie', "Y'bneth"] });
            localStorage.setItem(key, JSON.stringify(saved));
        }"""
    )
    page.reload(wait_until="domcontentloaded")
    page.wait_for_timeout(600)
    popup = page.get_by_role("dialog")
    if popup.count():
        page.keyboard.press("Escape")
        expect(popup).to_have_count(0)


def _audit_paid_dialog(page: Page, text: dict[str, str], check: Callable[[Page, str], None]) -> None:
    dialog = page.get_by_role("dialog", name=text["open"])
    branches = dialog.locator("[data-compare-branch]")
    expect(branches).to_have_count(2)
    expect(dialog.get_by_role("heading", name=text["likely"], exact=True)).to_have_count(2)
    check(page, "paid")
    boxes = [branches.nth(i).bounding_box() for i in (0, 1)]
    assert boxes[0] and boxes[1] and abs(boxes[0]["y"] - boxes[1]["y"]) < 2, "The two picks are not side by side"

    # A picked opponent answer replaces the predicted ones in both columns.
    dialog.get_by_role("region", name=text["opponent"]).get_by_role("button", name=text["add"], exact=True).click()
    picker = page.get_by_role("dialog").last
    assert picker.locator("button:disabled", has_text="Tamyn").count() == 1, "A picked hero is offered to the opponent"
    with page.expect_response("**/draft/compare") as answer:
        picker.locator("button:enabled", has_text="Murad").first.click()
    body = answer.value.json()
    assert all(body[key]["likely"]["steps"][0]["hero_name"] == "Murad" for key in ("candidate_a", "candidate_b"))
    expect(dialog.get_by_role("heading", name=text["chosen"], exact=True)).to_have_count(2)
    page.wait_for_timeout(250)
    dialog.evaluate("(el) => { el.scrollTop = el.scrollHeight; }")
    check(page, "opponent")

    # Swap one candidate, then lock it.
    dialog.evaluate("(el) => { el.scrollTop = 0; }")
    branches.nth(1).get_by_role("button", name=text["change"]).click()
    with page.expect_response("**/draft/compare") as answer:
        page.get_by_role("dialog").last.locator("button:enabled", has_text="Ryoma").first.click()
    assert answer.value.json()["candidate_b"]["hero_name"] == "Ryoma"
    branches.nth(1).get_by_role("button", name=f"{text['lock']}Ryoma", exact=True).click()
    expect(dialog).to_have_count(0)
    expect(page.locator('[data-draft-slot="blue-pick-2"]').locator("visible=true").first).to_contain_text("Ryoma")
