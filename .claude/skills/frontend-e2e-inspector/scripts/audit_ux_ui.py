#!/usr/bin/env python3
"""RoV Frontend UX/UI & Interactive E2E Playwright Auditor.

Verifies responsive layouts (375x667, 390x844, 768x1024, 1280x800),
WCAG 2.2 AA touch target sizes (>= 24px), zero horizontal overflow,
portal ConfirmDialog stacking (no native window.confirm/alert),
mobile modal ergonomics (no auto-focused inputs, visible footer),
and explicit side control (no auto side-swap on game finish).

Usage:
    python .agents/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from playwright.sync_api import Browser, Page, expect, sync_playwright

# The gate runs this audit next to pytest, which keeps the CPU busy; drawing a share card from many hero images
# can then take longer than Playwright's 5 s default. A passing expect returns at once, so this costs nothing.
expect.set_options(timeout=15_000)

REPO_ROOT = Path(__file__).resolve().parents[4]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tests.rust_backend import RustDb, RustServer

SESSION_COOKIE_NAME = "rov_session"
# The owner account of the history-log check; the server starts with it as an admin.
HISTORY_LOG_OWNER = "history_log_owner"
# The audit server's database through `rov-cli db`; set in main().
DB: RustDb | None = None


def get_user_db() -> RustDb:
    return DB


# The board's reset button, named in Thai or English depending on the UI language.
RESET_DRAFT_NAME = re.compile(r"^(รีเซ็ตเกมนี้|Reset this game)$")


def _audit_viewport_metrics(page) -> tuple[bool, list[dict]]:
    return page.evaluate(
        """() => {
            const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth;
            const els = Array.from(document.querySelectorAll('button, a, select'));
            const undersized = [];
            for (const el of els) {
                const style = window.getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden') continue;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (r.height < 23.5 || r.width < 23.5) {
                    undersized.push({
                        tag: el.tagName,
                        text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40),
                        w: Math.round(r.width * 10) / 10,
                        h: Math.round(r.height * 10) / 10,
                    });
                }
            }
            return [overflowX, undersized];
        }"""
    )


def _audit_menu_and_dom_clipping(page, check_en_leaks: bool = False) -> dict:
    return page.evaluate(
        """(checkEnLeaks) => {
            const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
            const clipY = [];
            const escapeBox = [];
            const enLeaks = [];

            for (const el of document.querySelectorAll('button, a, [role="tab"], span, div, p, li, h1, h2, h3, label')) {
                const cs = window.getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || el.getAttribute('aria-hidden') === 'true' || el.classList.contains('sr-only')) continue;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;

                if (
                    (cs.overflowY === 'hidden' || cs.webkitLineClamp !== 'none') &&
                    el.scrollHeight > el.clientHeight + 3 &&
                    !el.className.includes('clip-chamfer')
                ) {
                    const txt = (el.innerText || '').trim().slice(0, 60);
                    if (txt) {
                        clipY.push({ tag: el.tagName, h: Math.round(el.clientHeight), sh: el.scrollHeight, txt });
                    }
                }

                if (
                    cs.overflowX === 'visible' &&
                    el.scrollWidth > el.clientWidth + 4 &&
                    el.clientWidth > 0 &&
                    !el.closest('.overflow-x-auto, .overflow-auto')
                ) {
                    const txt = (el.innerText || '').trim().slice(0, 60);
                    if (txt && !el.closest('button[title] > div.truncate')) {
                        escapeBox.push({ tag: el.tagName, w: Math.round(el.clientWidth), sw: el.scrollWidth, txt });
                    }
                }
            }

            const menu = document.querySelector("[role='menu']");
            let menuOverflow = null;
            if (menu) {
                const mr = menu.getBoundingClientRect();
                const badChildren = [];
                for (const el of menu.querySelectorAll("[role='menuitem'], span")) {
                    const r = el.getBoundingClientRect();
                    if (el.scrollWidth > el.clientWidth + 1 || r.right > mr.right + 1 || r.left < mr.left - 1) {
                        badChildren.push({ txt: (el.innerText || '').trim().slice(0, 40), cw: el.clientWidth, sw: el.scrollWidth });
                    }
                }
                if (mr.left < 0 || mr.right > window.innerWidth || badChildren.length > 0) {
                    menuOverflow = { left: Math.round(mr.left), right: Math.round(mr.right), vpW: window.innerWidth, badChildren };
                }
            }

            if (checkEnLeaks) {
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                let node;
                while ((node = walker.nextNode())) {
                    const s = (node.nodeValue || '').trim();
                    if (!s || !/[\\u0E00-\\u0E7F]/.test(s)) continue;
                    const p = node.parentElement;
                    if (!p) continue;
                    const cs = window.getComputedStyle(p);
                    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                    if (p.closest("[aria-hidden='true'], [lang='th']")) continue;
                    enLeaks.push(s.slice(0, 80));
                }
            }

            return {
                docOverflow,
                clipY: clipY.slice(0, 10),
                escapeBox: escapeBox.slice(0, 10),
                menuOverflow,
                enLeaks: [...new Set(enLeaks)].slice(0, 15),
            };
        }""",
        check_en_leaks,
    )


def _audit_tournament_assignment(page: Page, draft: dict) -> None:
    session_key = "rov_draft_session_v1:guest"
    existing = {"id": "qa-rpl-cup", "name": "RPL Cup"}
    other = {"id": "qa-other-cup", "name": "Other Cup"}
    games = [
        {
            **draft["seriesGames"][0],
            "id": f"qa-tournament-game-{i}",
            "seriesId": f"qa-tournament-series-{i}",
            "seriesTitle": name,
            "tournament": tournament,
        }
        for i, (name, tournament) in enumerate(
            [("Already assigned", existing), ("Unassigned match", None), ("Match from another cup", other)]
        )
    ]
    labels = {
        "th": (
            "ประวัติแมตช์",
            "จัดแมตช์เข้าทัวร์นาเมนต์",
            "จัดการ",
            "ชื่อทัวร์นาเมนต์",
            "สร้างทัวร์นาเมนต์",
            "เพิ่มเข้าทัวร์นี้แทน",
            "เพิ่มเข้าทัวร์นาเมนต์",
            "อยู่ในทัวร์นี้แล้ว",
            "เลือกแล้ว 2 แมตช์ (2 เกม)",
            "แมตช์ที่มีทัวร์อยู่แล้วจะย้ายเข้าทัวร์นาเมนต์ที่เลือก",
        ),
        "en": (
            "Match History",
            "Add matches to tournament",
            "Manage",
            "Tournament name",
            "Create tournament",
            "Add to this tournament instead",
            "Add to tournament",
            "Already in this tournament",
            "2 matches selected (2 games)",
            "Selected matches will move from their current tournaments.",
        ),
    }
    for lang, viewport in (("th", {"width": 390, "height": 844}), ("en", {"width": 1366, "height": 768})):
        history, title, manage, name, create, reuse, add, assigned, count, move = labels[lang]
        page.set_viewport_size(viewport)
        page.evaluate(
            """([key, draft, language]) => {
                localStorage.setItem(key, JSON.stringify({...draft, updatedAt: Date.now()}));
                localStorage.setItem('minidraft_language', language);
            }""",
            [session_key, {**draft, "seriesGames": games}, lang],
        )
        page.reload(wait_until="networkidle")
        expect(page.locator("html")).to_have_attribute("lang", lang)
        page.get_by_role("button", name=history, exact=True).click()
        manage_button = page.get_by_role("button", name=manage, exact=True)
        expect(page.get_by_role("menuitem", name=title, exact=True)).to_have_count(0)
        manage_button.click()
        assert _audit_menu_and_dom_clipping(page)["menuOverflow"] is None
        page.keyboard.press("Escape")
        expect(manage_button).to_be_focused()
        manage_button.click()
        page.get_by_role("menuitem", name=title, exact=True).click()
        dialog = page.get_by_role("dialog", name=title, exact=True)
        name_input = dialog.get_by_role("combobox", name=name, exact=True)

        name_input.fill("RPL")
        name_input.press("ArrowDown")
        name_input.press("Enter")
        expect(name_input).to_have_value(existing["name"])
        already_assigned = dialog.get_by_role("checkbox", name="Already assigned", exact=False)
        expect(already_assigned).to_be_disabled()
        add_all = dialog.get_by_role("button", name="เพิ่มทั้งหมด" if lang == "th" else "Add All", exact=True)
        clear_selection = dialog.get_by_role(
            "button", name="ล้างการเลือก" if lang == "th" else "Clear Selection", exact=True
        )
        add_all.click()
        expect(already_assigned).not_to_be_checked()
        expect(dialog.get_by_text(count, exact=True)).to_be_visible()
        clear_selection.click()
        expect(dialog.get_by_role("checkbox", checked=True)).to_have_count(0)
        name_input.fill("Another tournament")
        add_all.click()
        expect(dialog.get_by_role("checkbox", checked=True)).to_have_count(3)
        name_input.fill("  rPl cUp  ")
        expect(name_input).to_have_attribute("aria-invalid", "true")
        create_button = dialog.get_by_role("button", name=create, exact=True)
        expect(create_button).to_be_disabled()
        create_width = create_button.bounding_box()["width"]
        dialog.get_by_role("button", name=reuse, exact=True).click()
        expect(name_input).to_have_value(existing["name"])
        expect(dialog.get_by_text(assigned, exact=True)).to_be_visible()
        expect(dialog.get_by_text(count, exact=True)).to_be_visible()
        expect(dialog.get_by_text(move, exact=True)).to_be_visible()
        assert not _audit_viewport_metrics(page)[0], f"Tournament dialog has horizontal overflow ({lang})"
        assert dialog.evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
        add_button = dialog.get_by_role("button", name=add, exact=True)
        assert abs(add_button.bounding_box()["width"] - create_width) < 1
        add_button.click()
        dialog.wait_for(state="hidden")
        page.wait_for_function(
            """([key, target]) => {
                const games = JSON.parse(localStorage.getItem(key)).seriesGames;
                return games.length === 3 && games.every((game) =>
                    game.tournament?.id === target.id && game.tournament?.name === target.name);
            }""",
            arg=[session_key, existing],
        )


def _audit_series_share(browser: Browser, base_url: str, draft: dict) -> None:

    db = get_user_db()
    owner = db.register_user("series_card_owner", "audit-password")
    member = db.register_user("series_card_member", "audit-password")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'business', ?)",
            (owner.id, int(time.time()) + 86400),
        )
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)

    saved = draft["seriesGames"][0]
    tournament = {"id": "qa-series-cup", "name": "QA Secret Cup"}
    games = []
    for number in range(1, 8):
        side_swapped = number % 2 == 1
        game = {
            **saved,
            "id": f"qa-share-game-{number}",
            "gameNumber": number,
            "gameName": f"QA Secret Game {number}",
            "seriesId": "qa-share-series",
            "seriesTitle": "QA Secret Match",
            "tournament": tournament,
            "blueSideTeam": "B" if side_swapped else "A",
            "blueTeamName": "QA Secret B" if side_swapped else "QA Secret A",
            "redTeamName": "QA Secret A" if side_swapped else "QA Secret B",
            "winner": "A" if side_swapped else "B",
        }
        for slot in ("Picks", "Bans"):
            if side_swapped:
                game[f"blue{slot}"], game[f"red{slot}"] = saved[f"red{slot}"], saved[f"blue{slot}"]
        games.append(game)

    assert db.save_team_games(owner.id, owner.id, "business", [game["id"] for game in games], games)["copied"] == 7
    revision = int(time.time() * 1000)
    db.save_user_draft_state(member.id, {"seriesGames": games, "updatedAt": revision}, revision)
    token = db.create_session(member.id)
    copies = {
        "th": (
            "ประวัติแมตช์",
            "ประวัติทีม",
            "แชร์แมตช์",
            "ตัวอย่างการ์ดแมตช์",
            "แสดงตัวแบนแต่ละเกม",
            "แสดงชื่อทีมและแมตช์",
            "ปิดหน้าต่าง",
            "ดาวน์โหลด PNG",
        ),
        "en": (
            "Match History",
            "Team History",
            "Share Match",
            "Match card preview",
            "Show bans for each game",
            "Show team and match names",
            "Close Window",
            "Download PNG",
        ),
    }
    for lang, viewport in (("th", {"width": 390, "height": 844}), ("en", {"width": 1366, "height": 768})):
        history, team, share, preview, bans, names, close, download = copies[lang]
        with browser.new_context(viewport=viewport, service_workers="block") as context:
            context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": token, "url": base_url}])
            page = context.new_page()
            page.set_default_timeout(8000)
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
            page.route("**/telemetry/**", lambda route: route.fulfill(status=204))
            page.add_init_script(f"localStorage.setItem('minidraft_language', {json.dumps(lang)});")
            page.add_init_script(
                """(() => {
                    localStorage.setItem('minidraft_announcement_v2:user:series_card_member',
                        JSON.stringify({status:'seen', version:'2026-11-25', feedbackSent:true}));
                    const labels = new WeakMap();
                    const images = new WeakMap();
                    const originalText = CanvasRenderingContext2D.prototype.fillText;
                    const originalDraw = CanvasRenderingContext2D.prototype.drawImage;
                    const originalEncode = HTMLCanvasElement.prototype.toBlob;
                    window.shareCardLabels = [];
                    window.shareCardImages = [];
                    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
                        if (!labels.has(this.canvas)) labels.set(this.canvas, []);
                        labels.get(this.canvas).push({text, x, y});
                        return originalText.call(this, text, x, y, ...rest);
                    };
                    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
                        if (!images.has(this.canvas)) images.set(this.canvas, []);
                        images.get(this.canvas).push(image.src);
                        return originalDraw.call(this, image, ...args);
                    };
                    HTMLCanvasElement.prototype.toBlob = function (...args) {
                        if (this.width === 1200) {
                            window.shareCardLabels = labels.get(this) ?? [];
                            window.shareCardImages = images.get(this) ?? [];
                        }
                        return originalEncode.apply(this, args);
                    };
                })()"""
            )
            page.goto(base_url, wait_until="networkidle")
            page.get_by_role("button", name=history, exact=True).click()
            page.get_by_role("button", name=share, exact=True).click()
            dialog = page.get_by_role("dialog", name=share, exact=True)
            image = dialog.get_by_role("img", name=preview)
            expect(dialog.get_by_role("checkbox", name=names)).to_have_count(0)
            expect(dialog.get_by_role("button", name=download)).to_be_enabled()
            expect(image).to_have_js_property("naturalWidth", 1200)
            expect(image).to_have_js_property("naturalHeight", 1944)
            personal_labels = [item["text"] for item in page.evaluate("window.shareCardLabels")]
            assert "QA Secret A" in personal_labels and "QA Secret Game 7" in personal_labels
            dialog.get_by_role("button", name=close).click()
            expect(dialog).to_be_hidden()

            if lang == "en":
                page.get_by_role("dialog").get_by_title("Share draft card image").first.click()
                single = page.get_by_role("dialog", name="Share Draft Card")
                expect(single.get_by_role("img", name="Draft card preview")).to_have_js_property("naturalHeight", 1500)
                single.get_by_role("button", name=close).click()
                expect(single).to_be_hidden()

            page.get_by_role("radio", name=team, exact=True).click()
            page.get_by_role("button", name=share, exact=True).click()
            expect(image).to_have_js_property("naturalWidth", 1200)
            expect(image).to_have_js_property("naturalHeight", 1944)
            expect(dialog.get_by_role("checkbox", name=names)).not_to_be_checked()
            expect(dialog.get_by_role("checkbox", name=bans)).to_be_checked()
            labels = page.evaluate("window.shareCardLabels")
            text = [item["text"] for item in labels]
            assert all("QA Secret" not in value for value in text)
            assert [value for value in text if value in {f"G{n}" for n in range(1, 8)}] == [
                f"G{n}" for n in range(1, 8)
            ]
            assert "4 – 3" in text and text.count("WIN") == 7
            assert any("M I N I D R A F T" in v for v in text) or ("MINI" in text and "DRAFT" in text)
            ban_label = "แบน" if lang == "th" else "Ban"
            assert text.count(ban_label) == 14
            drawn_images = page.evaluate("window.shareCardImages")
            assert sum(src.startswith("blob:") for src in drawn_images) == 70, "Missing splash artwork"
            assert sum("/avatars/" in src for src in drawn_images) == 56, "Missing ban avatars"
            red = "แดง" if lang == "th" else "RED"
            blue = "น้ำเงิน" if lang == "th" else "BLUE"
            assert [item["text"] for item in labels if item["text"] in (red, blue) and item["x"] < 540][:2] == [
                red,
                blue,
            ]
            assert not _audit_viewport_metrics(page)[0], f"Match share dialog has horizontal overflow ({lang})"
            assert dialog.evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
            previous = image.get_attribute("src")
            dialog.get_by_role("checkbox", name=bans).uncheck()
            expect(image).not_to_have_attribute("src", previous)
            expect(image).to_have_js_property("naturalWidth", 1200)
            expect(image).to_have_js_property("naturalHeight", 1944)
            assert ban_label not in [item["text"] for item in page.evaluate("window.shareCardLabels")]
            assert all("/avatars/" not in src for src in page.evaluate("window.shareCardImages"))
            previous = image.get_attribute("src")
            dialog.get_by_role("checkbox", name=names).check()
            expect(image).not_to_have_attribute("src", previous)
            expect(image).to_have_js_property("naturalWidth", 1200)
            text = [item["text"] for item in page.evaluate("window.shareCardLabels")]
            assert "QA Secret Game 7" in text and "QA Secret A" in text and "QA Secret B" in text
            assert any("QA Secret Cup" in value and "QA Secret Match" in value for value in text)
            if lang == "en":
                with page.expect_download() as result:
                    dialog.get_by_role("button", name=download).click()
                assert result.value.suggested_filename == "minidraft-series-7g.png"
                assert result.value.path().read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
            assert not errors, f"Match share console errors ({lang}): {errors}"


def _audit_draft_promo(browser: Browser, base_url: str, draft: dict) -> None:

    db = get_user_db()
    free_user = db.register_user("draft_promo_free", "audit-password")
    paid_user = db.register_user("draft_promo_paid", "audit-password")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'duo', ?)",
            (paid_user.id, int(time.time()) + 86400),
        )

    saved = draft["seriesGames"][0]
    games = [{**saved, "id": f"qa-promo-game-{number}", "seriesId": f"qa-promo-series-{number}"} for number in range(3)]

    def complete_draft(count: int, revision: int) -> dict:
        return {
            **draft,
            **{key: saved[key] for key in ("bluePicks", "redPicks", "blueBans", "redBans", "pickLanes")},
            "stepIndex": 18,
            "seriesGames": games[:count],
            "updatedAt": revision,
            "globalBans": {
                **draft["globalBans"],
                "seriesId": "qa-promo-current",
                "gameNumber": 1,
                "teamAUsed": [],
                "teamBUsed": [],
                "universalBans": [],
            },
        }

    for user, count in ((None, 3), (free_user, 0), (paid_user, 2)):
        language = "th" if user is None else "en"
        history = "ประวัติแมตช์" if user is None else "Match History"
        region = "แจกสิทธิ์ Pro ฟรี" if user is None else "Free Pro Pass Available"
        scope = f"user:{user.username}" if user else "guest"
        revision = int(time.time() * 1000)
        payload = complete_draft(count, revision)
        with browser.new_context(viewport={"width": 360, "height": 800}, service_workers="block") as context:
            if user:
                db.save_user_draft_state(user.id, payload, revision)
                token = db.create_session(user.id)
                context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": token, "url": base_url}])
            page = context.new_page()
            page.route("**/telemetry/**", lambda route: route.fulfill(status=204))
            page.add_init_script(
                f"localStorage.setItem('minidraft_language', {json.dumps(language)});"
                f"localStorage.setItem('minidraft_announcement_v2:{scope}', "
                "JSON.stringify({status:'seen', version:'2026-11-25', feedbackSent:true}));"
            )
            if user is None:
                page.add_init_script(
                    f"localStorage.setItem('rov_draft_session_v1:guest', JSON.stringify({json.dumps(payload)}));"
                )
            page.goto(base_url, wait_until="networkidle")
            if user is None and not page.get_by_role("button", name=history, exact=True).is_visible():
                page.get_by_role("button", name="เข้าใช้งานแบบ Guest ทันที").click()
            page.get_by_role("button", name=history, exact=True).click()
            history_dialog = page.get_by_role("dialog")
            nudge = history_dialog.get_by_role("complementary", name=region)
            if user == paid_user:
                expect(nudge).to_have_count(0)
                continue
            expect(nudge).to_be_visible()
            assert not _audit_viewport_metrics(page)[0]
            assert nudge.evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
            if user is None:
                nudge.get_by_role("button", name="ซ่อนข้อเสนอ Pro ฟรี").click()
                expect(nudge).to_have_count(0)
                assert page.evaluate("localStorage.getItem('minidraft_free_pro_draft_nudge_v1')") == "1"
                history_dialog.get_by_role("button", name="ปิด", exact=True).first.click()
                page.get_by_role("button", name="บันทึกผลเกม", exact=True).click()
                cap_dialog = page.get_by_role("dialog", name="ประวัติเกมเต็มแล้ว")
                expect(cap_dialog.get_by_role("button", name="เข้าสู่ระบบเพื่อรับ Pro ฟรี")).to_be_visible()
                expect(cap_dialog.get_by_role("link", name="ดูแพ็ก")).to_have_attribute("href", "/plans")
                cap_dialog.get_by_role("button", name="เข้าสู่ระบบเพื่อรับ Pro ฟรี").click()
                expect(cap_dialog).to_be_hidden()
                expect(page.get_by_role("dialog")).to_be_visible()
            else:
                with page.expect_response("**/billing/promo/claim") as claim:
                    nudge.get_by_role("button", name="Claim Free Pro · 500 games").click()
                assert claim.value.ok
                assert claim.value.request.post_data_json == {"expected_username": free_user.username}
                expect(nudge).to_have_count(0)
                expect(history_dialog.get_by_role("status").filter(has_text="Free Pro claimed")).to_be_visible()
                expect(history_dialog.get_by_role("heading").filter(has_text="0/500")).to_be_visible()


def _audit_ranked_playmat(browser, base_url: str) -> None:
    print("[Rank] Auditing direct guest entry, TCG cards, and full pick input...")
    for language, width, height in (
        ("th", 360, 740),
        ("th", 375, 667),
        ("en", 390, 844),
        ("en", 1280, 800),
        ("en", 1440, 900),
    ):
        thai = language == "th"
        mobile = width < 640
        desktop = width >= 1024
        with browser.new_context(
            viewport={"width": width, "height": height},
            is_mobile=mobile,
            has_touch=mobile,
            service_workers="block",
            reduced_motion="reduce",
        ) as context:
            context.route(
                "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
            )
            context.add_init_script(f"localStorage.setItem('minidraft_language', '{language}')")
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            with page.expect_response(
                lambda response: response.url.endswith("/predict/ranked") and response.ok
            ) as first_result:
                page.goto(f"{base_url}/rank", wait_until="domcontentloaded")
            expect(page.get_by_role("heading", name="ตัวช่วยลงแร้งก์" if thai else "Ranked Helper")).to_have_count(1)
            positions = page.get_by_role("group", name="ตำแหน่งของคุณ" if thai else "Your position").get_by_role("button")
            expect(positions).to_have_count(5)
            expect(positions.first).to_have_attribute("aria-pressed", "true")
            assert first_result.value.request.post_data_json["position"] == "DS_Lane"
            suggested = page.get_by_role("region", name="ฮีโร่แนะนำ" if thai else "Suggested heroes")
            cards = suggested.locator("article")
            expect(cards).to_have_count(5)
            enemy = page.get_by_role("region", name="ฝั่งตรงข้าม" if thai else "Opponents", exact=True)
            ally = page.get_by_role("region", name="ทีมเรา" if thai else "Allies", exact=True)
            deck = page.get_by_role("complementary", name="Hero Deck", exact=True)
            sheet = page.get_by_role("dialog")
            picker = deck if desktop else sheet
            controls = page.locator("[data-rank-controls]")

            def finish_picker():
                if desktop:
                    expect(deck).to_be_visible()
                else:
                    sheet.get_by_role("button", name="เสร็จสิ้น" if thai else "Done", exact=True).click()
                expect(sheet).to_have_count(0)

            expect(ally.get_by_text("คุณ" if thai else "You", exact=True)).to_be_visible()

            boxes = [card.bounding_box() for card in cards.all()]
            assert all(box and abs(box["width"] - box["height"] * 3 / 5) < 1.2 for box in boxes), boxes
            assert all(box and abs(box["y"] - boxes[0]["y"]) < 1 for box in boxes), boxes
            scroller_box = suggested.locator("div.overflow-x-auto").bounding_box()
            assert scroller_box and scroller_box["x"] + scroller_box["width"] - boxes[3]["x"] >= 10, (
                scroller_box,
                boxes[3],
            )
            hand = suggested.bounding_box()
            mat = page.locator("[data-rank-playmat]").bounding_box()
            arena = page.locator("[data-rank-arena]").bounding_box()
            assert mat["y"] + mat["height"] <= hand["y"]
            bottom_limit = (
                page.locator('nav[aria-label="เมนูหลัก"], nav[aria-label="Main navigation"]')
                .locator("visible=true")
                .first.bounding_box()["y"]
            )
            assert hand["y"] + hand["height"] >= bottom_limit - 24
            assert hand["y"] + hand["height"] <= bottom_limit + 1
            assert mat["height"] + hand["height"] >= arena["height"] - 13
            assert page.evaluate("document.documentElement.scrollHeight <= innerHeight")
            if desktop:
                expect(deck).to_be_visible()
                expect(deck.get_by_role("button", name="Done", exact=True)).to_have_count(0)
                expect(
                    deck.get_by_role("heading", name="Picking for Opponents · Solo Lane", exact=True)
                ).to_be_visible()
                expect(enemy.locator('[data-lane="DS_Lane"]')).to_have_attribute("data-rank-target", "true")
                deck_box = deck.bounding_box()
                assert arena["width"] >= width * 0.90
                assert abs(mat["x"] - hand["x"]) < 1
                assert mat["x"] + mat["width"] <= deck_box["x"]
                assert abs(deck_box["y"] - mat["y"]) < 1
                assert abs(deck_box["y"] + deck_box["height"] - hand["y"] - hand["height"]) < 1
                assert controls.bounding_box()["height"] <= 44
                expect(deck.get_by_role("button", name="Liliana", exact=True)).to_have_count(1)
                assert deck.locator("div.overflow-y-auto").evaluate("el => el.scrollHeight > el.clientHeight")
                assert boxes[0]["x"] < boxes[1]["x"] < boxes[2]["x"] < boxes[3]["x"] < boxes[4]["x"]
            else:
                expect(deck).to_have_count(0)
            expect(
                suggested.get_by_text("พิกต้น · 0 ตัวศัตรู" if thai else "Early pick · 0 enemies", exact=True)
            ).to_be_visible()
            expect(ally.locator('[data-lane="DS_Lane"] img')).to_have_count(1)
            hide_action = re.compile("^ซ่อน .* ในเกมนี้$" if thai else "^Hide .* for this match$")
            inspect_action = re.compile("^ดูรายละเอียด " if thai else "^Inspect ")
            assert all(
                cards.nth(i).get_by_role("button", name=hide_action).bounding_box()["height"] >= 32 for i in range(3)
            )
            assert all(pos.bounding_box()["height"] >= 44 for pos in positions.all())
            assert ally.bounding_box()["y"] + ally.bounding_box()["height"] <= height
            assert not _audit_viewport_metrics(page)[0]

            cards.first.get_by_role("button", name=inspect_action).click()
            inspection = page.get_by_role("dialog")
            safety = int(first_result.value.json()["recommendations"][0]["early_safety_pct"] + 0.5)
            expect(inspection.get_by_text(f"{safety}%", exact=True)).to_be_visible()
            expect(inspection.get_by_text("เทียบฝั่งตรงข้าม" if thai else "Against opponents", exact=True)).to_have_count(0)
            expect(inspection.get_by_text("เข้าขากับทีมเรา" if thai else "Fit with allies", exact=True)).to_have_count(0)
            inspection.get_by_role("button", name="ปิด" if thai else "Close", exact=True).click()
            expect(inspection).to_have_count(0)

            pool = controls.get_by_role("button", name=re.compile("^ฮีโร่ถนัด" if thai else "^Comfort picks"))
            pool.click()
            pool_editor = page.get_by_role("dialog", name="ฮีโร่ถนัด" if thai else "Comfort picks")
            expect(pool_editor).to_be_visible()
            pool_lanes = pool_editor.get_by_role("group", name="ตำแหน่ง" if thai else "Position")
            expect(pool_lanes.get_by_role("button")).to_have_count(5)
            assert not _audit_viewport_metrics(page)[0]
            pool_editor.get_by_role("button", name="ยกเลิก" if thai else "Cancel", exact=True).click()
            expect(pool_editor).to_have_count(0)
            pool_mode = controls.get_by_role("button", name=re.compile("โหมดฮีโร่ถนัด" if thai else "Comfort pick mode"))
            expect(pool_mode).to_be_disabled()  # no comfort picks saved for this lane yet
            assert pool_mode.bounding_box()["height"] >= 32

            expected_lanes = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]
            for side in (enemy, ally):
                slots = side.locator("[data-lane]")
                assert [slot.get_attribute("data-lane") for slot in slots.all()] == expected_lanes
                assert all(slot.locator("svg[aria-label]").count() == 1 for slot in slots.all())
                for slot in slots.all():
                    box = slot.bounding_box()
                    assert box and abs(box["width"] - box["height"] * 3 / 5) < 1.2, box
            expect(
                ally.locator('[data-lane="DS_Lane"]').get_by_text("คุณ" if thai else "You", exact=True)
            ).to_be_visible()

            mid_slot = enemy.locator('[data-lane="Mid"]')
            dragon_slot = enemy.locator('[data-lane="Dragon_Lane"]')
            mid_slot.click()
            search = picker.get_by_role("searchbox")
            if desktop:
                expect(sheet).to_have_count(0)
                expect(mid_slot).to_have_attribute("data-rank-target", "true")
                expect(deck.get_by_role("heading", name="Picking for Opponents · Mid Lane", exact=True)).to_be_visible()
            expect(picker.get_by_role("group").get_by_role("button").nth(2)).to_have_attribute("aria-pressed", "true")
            for lane, name in ((2, "Liliana"), (3, "Hayate")):
                search.fill(name)
                picker.get_by_role("button", name=name, exact=True).click()
                expect(search).to_have_value("")
                expect(picker.get_by_role("group").get_by_role("button").nth(lane).locator("img")).to_have_count(1)
                if desktop and lane == 2:
                    expect(dragon_slot).to_have_attribute("data-rank-target", "true")
            finish_picker()
            expect(mid_slot.get_by_text("Liliana", exact=True)).to_be_visible()
            expect(dragon_slot.get_by_text("Hayate", exact=True)).to_be_visible()
            expect(
                suggested.get_by_text("เทียบฝั่งตรงข้าม 2 ตัว" if thai else "Opponent picks · 2", exact=True)
            ).to_be_visible()
            expect(
                page.locator("[data-rank-playmat]").get_by_text("เปิดเลนว่าง 3" if thai else "3 lanes open", exact=True)
            ).to_be_visible()
            expect(mid_slot.locator("img")).to_have_attribute("src", re.compile(r"^/cards/"))
            assert mid_slot.locator("img").evaluate("el => getComputedStyle(el).objectPosition") == "50% 0%"
            mid_slot.get_by_role("button", name="เอา Liliana ออก" if thai else "Remove Liliana", exact=True).click()
            expect(mid_slot.get_by_text("Liliana", exact=True)).to_have_count(0)
            expect(dragon_slot.get_by_text("Hayate", exact=True)).to_be_visible()
            page.get_by_role("button", name="เริ่มเกมใหม่" if thai else "New game").click()
            expect(suggested).to_have_attribute("aria-busy", "false")

            old_first = cards.first.locator("h2").inner_text()
            cards.first.get_by_role("button", name=hide_action).click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            expect(cards).to_have_count(5)
            expect(cards.first.locator("h2")).not_to_have_text(old_first)
            expect(suggested).to_have_attribute("aria-busy", "false")

            enemy.get_by_role("button").first.click()
            expect(picker).to_be_visible()
            if mobile:
                expect(search).not_to_be_focused()
                done = sheet.get_by_role("button", name="เสร็จสิ้น" if thai else "Done", exact=True)
                assert done.bounding_box()["height"] >= 44

            # Use the actual catalog and picker, excluding any hero hidden above.
            unresolved = [
                name
                for name in ("Paine", "Grakk", "Hayate", "Riktor", "Liliana", "Thane", "Zill", "Aoi", "Yorn", "Alice")
                if name != old_first
            ]
            enemies, allies = unresolved[:5], unresolved[5:9]
            for name in enemies:
                search.fill(name)
                picker.get_by_role("button", name=name, exact=True).click()
            picker.get_by_role("button", name="ทีมเรา (0/4)" if thai else "Allies (0/4)").click()
            search.fill(enemies[0])
            expect(picker.get_by_role("button", name=enemies[0], exact=True)).to_be_disabled()
            for name in allies[:-1]:
                search.fill(name)
                picker.get_by_role("button", name=name, exact=True).click()
            search.fill(allies[-1])
            with page.expect_response(
                lambda response: (
                    response.url.endswith("/predict/ranked")
                    and response.ok
                    and len(response.request.post_data_json["ally_picks"]) == 4
                )
            ) as ranked_response:
                picker.get_by_role("button", name=allies[-1], exact=True).click()
            finish_picker()
            assert ranked_response.value.ok
            assert ranked_response.value.request.post_data_json["enemy_pick_lanes"] == dict(
                zip(enemies, expected_lanes, strict=True)
            )
            expect(sheet).to_have_count(0)
            expect(enemy.get_by_text("5/5", exact=True)).to_be_visible()
            expect(ally.get_by_text("4/4", exact=True)).to_be_visible()
            positions.nth(2).click()
            expect(suggested).to_have_attribute("aria-busy", "false")
            expect(cards).to_have_count(5)
            expect(ally.locator('[data-lane="Mid"]').get_by_text("คุณ" if thai else "You", exact=True)).to_be_visible()
            expect(ally.locator('[data-lane="DS_Lane"]').get_by_text(allies[1], exact=True)).to_be_visible()
            expect(ally.get_by_text("4/4", exact=True)).to_be_visible()
            assert not {row.inner_text() for row in cards.locator("h2").all()} & set(enemies + allies + [old_first])
            assert all(btn.bounding_box()["height"] >= 24 for btn in enemy.get_by_role("button").all())
            assert not _audit_viewport_metrics(page)[0]
            top_hero = cards.first.get_by_role("heading").inner_text()
            cards.first.get_by_role("button", name=inspect_action).click()
            expect(inspection.get_by_text("เทียบฝั่งตรงข้าม" if thai else "Against opponents", exact=True)).to_be_visible()
            expect(inspection.get_by_text("เข้าขากับทีมเรา" if thai else "Fit with allies", exact=True)).to_be_visible()
            inspection.get_by_role(
                "button", name="ซ่อนตัวนี้ในเกมนี้" if thai else "Hide this hero for this match", exact=True
            ).click()
            expect(inspection).to_have_count(0)
            expect(cards.first.get_by_role("heading")).not_to_have_text(top_hero)

            page.get_by_role("button", name="เริ่มเกมใหม่" if thai else "New game").click()
            expect(enemy.get_by_text("0/5", exact=True)).to_be_visible()
            expect(ally.get_by_text("0/4", exact=True)).to_be_visible()
            expect(positions.nth(2)).to_have_attribute("aria-pressed", "true")
            expect(suggested).to_have_attribute("aria-busy", "false")
            if width == 360:
                reasons = iter(
                    (
                        ("safe_first", "comfort_pool", "counter_enemy"),
                        ("survives_lane", "combo_ally", "comp_magic"),
                        ("comp_physical", "comp_frontline", "anti_threat"),
                        ("fits_position", "safe_first", "counter_enemy"),
                    )
                )

                def serve_reasons(route):
                    payload = {
                        "recommendations": [
                            {
                                "hero_name": name,
                                "in_pool": False,
                                "early_safety_pct": 74.0,
                                "is_flex_pick": False,
                                "reason_code": code,
                                "reason_heroes": ["Flowborn (Marksman)"],
                            }
                            for name, code in zip(("Paine", "Thane", "Grakk"), next(reasons), strict=True)
                        ],
                        "needs_magic_damage": False,
                        "needs_frontline": False,
                    }
                    route.fulfill(json=payload)

                page.route("**/predict/ranked", serve_reasons)
                page.goto(f"{base_url}/rank", wait_until="domcontentloaded")
                expect(suggested).to_have_attribute("aria-busy", "false")
                for index in (0, 1, 3, 4):
                    if index != 0:
                        positions.nth(index).click()
                        expect(suggested).to_have_attribute("aria-busy", "false")
                    assert cards.locator("p").count() == 3
                    for reason in cards.locator("p").all():
                        assert reason.evaluate(
                            "el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight"
                        ), reason.inner_text()
                    assert ally.bounding_box()["y"] + ally.bounding_box()["height"] <= height
            assert not errors, errors


def _audit_sync_recovery(browser, base_url: str) -> None:
    """Edits made while the network or a save fails must still reach the account."""
    print("[Sync] Auditing offline comfort-pool edits, undo during a save, and telemetry on page exit...")

    def open_context(username: str | None = None):
        context = browser.new_context(
            viewport={"width": 1280, "height": 800}, service_workers="block", reduced_motion="reduce"
        )
        context.route(
            "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
        )
        context.add_init_script("localStorage.setItem('minidraft_language', 'en')")
        if username:
            created = context.request.post(
                f"{base_url}/auth/register",
                data={"username": username, "password": "audit-pass-123"},
                headers={"Origin": base_url},
            )
            assert created.status == 201, created.text()
        return context

    def wait_until(page, check, message: str) -> None:
        for _ in range(50):
            if check():
                return
            page.wait_for_timeout(200)
        raise AssertionError(message)

    # 1. A position changed while offline survives a reload and is saved once the network is back.
    pool_url = f"{base_url}/draft/ranked-pool"
    with open_context("sync_rank") as context:

        def server_pool() -> dict:
            return context.request.get(pool_url).json()

        def save_from_another_device(position: str) -> None:
            saved = context.request.put(
                pool_url,
                data={
                    "position": position,
                    "mode": "boost",
                    "lanes": {},
                    "base_updated_at": server_pool()["updated_at"],
                },
                headers={"Origin": base_url},
            )
            assert saved.ok, saved.text()

        save_from_another_device("DS_Lane")
        page = context.new_page()
        # Announcements are fetched per account; keep their popup from covering the board.
        page.route("**/inbox*", lambda route: route.abort())
        page.route(
            "**/announcements*",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
        )

        def lose_saves(route) -> None:
            if route.request.method == "PUT":
                route.abort("connectionfailed")
            else:
                route.continue_()

        def open_rank() -> None:
            with page.expect_response(lambda r: r.url == pool_url and r.request.method == "GET"):
                page.goto(f"{base_url}/rank", wait_until="domcontentloaded")

        def edit_position_offline(index: int):
            with page.expect_event("requestfailed", lambda r: r.url == pool_url and r.method == "PUT"):
                positions.nth(index).click()

        positions = page.get_by_role("group", name="Your position").get_by_role("button")
        open_rank()
        expect(positions.nth(0)).to_have_attribute("aria-pressed", "true")
        page.route("**/draft/ranked-pool", lose_saves)
        edit_position_offline(2)
        page.unroute("**/draft/ranked-pool")
        page.evaluate("window.dispatchEvent(new Event('online'))")
        wait_until(page, lambda: server_pool()["position"] == "Mid", "an edit lost offline was not retried")

        page.route("**/draft/ranked-pool", lose_saves)
        edit_position_offline(1)
        page.unroute("**/draft/ranked-pool")
        open_rank()
        expect(positions.nth(1)).to_have_attribute("aria-pressed", "true")
        wait_until(page, lambda: server_pool()["position"] == "Jungle", "an unsaved edit was lost after a reload")

        # Another device saved in the meantime: its pool still wins over the older unsaved edit.
        page.route("**/draft/ranked-pool", lose_saves)
        edit_position_offline(2)
        save_from_another_device("Roam")
        page.unroute("**/draft/ranked-pool")
        open_rank()
        expect(positions.nth(4)).to_have_attribute("aria-pressed", "true")
        page.wait_for_timeout(1000)
        assert server_pool()["position"] == "Roam", "an old unsaved edit overwrote a newer pool"

    # A position tapped on a new device before the account's pool has loaded must not erase the pool itself.
    with open_context("sync_rank_new") as context:
        lanes = {"DS_Lane": ["Florentino", "Yena"], "Mid": ["Liliana"]}
        seeded = context.request.put(
            pool_url, data={"position": "DS_Lane", "mode": "boost", "lanes": lanes}, headers={"Origin": base_url}
        )
        assert seeded.ok, seeded.text()
        page = context.new_page()
        page.route("**/inbox*", lambda route: route.abort())
        page.route(
            "**/announcements*",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
        )
        slow_loads: list = []

        def hold_load(route) -> None:
            if route.request.method == "GET" and not slow_loads:
                slow_loads.append(route)
            else:
                route.continue_()

        page.route("**/draft/ranked-pool", hold_load)
        page.goto(f"{base_url}/rank", wait_until="domcontentloaded")
        page.get_by_role("group", name="Your position").get_by_role("button").nth(2).click()
        page.wait_for_timeout(1500)
        slow_loads[0].continue_()
        wait_until(page, lambda: server_pool()["position"] == "Mid", "a position tapped early was not saved")
        kept = server_pool()["lanes"]
        assert kept["DS_Lane"] == lanes["DS_Lane"] and kept["Mid"] == lanes["Mid"], f"the comfort pool was lost: {kept}"

    # 2. Undo while the previous save is still in flight: the server must end up with the undone board.
    with open_context("sync_draft") as context:

        def server_bans() -> int:
            session = context.request.get(f"{base_url}/draft/session").json()
            return len(session["blueBans"]) + len(session["redBans"])

        page = context.new_page()
        page.route("**/inbox*", lambda route: route.abort())
        page.route(
            "**/announcements*",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
        )
        with page.expect_response("**/predict"):
            page.goto(base_url, wait_until="domcontentloaded")
        page.wait_for_timeout(500)
        for _ in range(3):
            if page.get_by_role("dialog").count():
                page.keyboard.press("Escape")
                page.wait_for_timeout(300)
        page.keyboard.press("Enter")
        wait_until(page, lambda: server_bans() == 1, "the first ban was not saved")
        page.wait_for_timeout(500)
        held = []

        def apply_but_hold_reply(route) -> None:
            if route.request.method == "PUT" and not held:
                held.append(route)
                route.fetch()
            else:
                route.continue_()

        page.route("**/draft/session", apply_but_hold_reply)
        page.keyboard.press("Enter")
        wait_until(page, lambda: server_bans() == 2, "the second ban was not saved")
        page.keyboard.press("Control+z")
        wait_until(page, lambda: server_bans() == 1, "undo during a save left the undone ban on the server")

        # Quick bans drop the reply of the save before: none may be refused as if another device had saved.
        page.unroute("**/draft/session")
        page.wait_for_timeout(500)
        statuses: list[int] = []

        def save_without_reply(route) -> None:
            if route.request.method == "PUT":
                statuses.append(route.fetch().status)
            else:
                route.continue_()

        page.route("**/draft/session", save_without_reply)
        for saves in range(1, 4):
            page.keyboard.press("Enter")
            wait_until(page, lambda saves=saves: len(statuses) == saves, f"quick ban {saves} was not sent")
        assert statuses == [200, 200, 200], f"quick bans were refused: {statuses}"
        assert server_bans() == 4, "the server fell behind during quick bans"

    # 3. A browser whose copy is old (slow load, failed load, tab left open) must not erase games saved elsewhere.
    session_url = f"{base_url}/draft/session"

    def saved_game(game_id: int) -> dict:
        return {
            "id": f"audit-{game_id}",
            "gameNumber": 1,
            "timestamp": "12 Dec 2026 10:00",
            "seriesName": f"Audit {game_id}",
            "blueSideTeam": "A",
            "blueTeamName": "AAA",
            "redTeamName": "BBB",
            "winner": "A",
            "bluePicks": ["Florentino", "Aoi", "Liliana", "Elsu", "Alice"],
            "redPicks": ["Yena", "Zephys", "Tulen", "Violet", "Thane"],
            "blueBans": ["Keera"],
            "redBans": ["Nakroth"],
            "pickLanes": {},
            "blueWinRate": 50,
            "globalBans": None,
        }

    def read_session(context) -> dict:
        return context.request.get(session_url).json()

    def saved_ids(context) -> set[str]:
        return {game["id"] for game in read_session(context)["seriesGames"]}

    def save_games(context, *game_ids: int) -> None:
        session = read_session(context)
        session.update(seriesGames=[saved_game(i) for i in game_ids], blueBans=[], redBans=[], history=[], stepIndex=0)
        session["updatedAt"] = max(int(time.time() * 1000), session["updatedAt"] + 1)
        saved = context.request.put(session_url, data=session, headers={"Origin": base_url})
        assert saved.ok, saved.text()

    def ban_count(context) -> int:
        session = read_session(context)
        return len(session["blueBans"]) + len(session["redBans"])

    for case in ("slow load", "failed load", "old tab"):
        with open_context(f"sync_{case.replace(' ', '_')}") as context:
            save_games(context, 1, 2)
            page = context.new_page()
            page.route("**/inbox*", lambda route: route.abort())
            page.route(
                "**/announcements*",
                lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
            )
            loads: list = []

            def first_load(route, *, case=case, loads=loads) -> None:
                is_first = route.request.method == "GET" and not loads
                if is_first:
                    loads.append(route)
                if is_first and case == "failed load":
                    route.abort("connectionfailed")
                elif not (is_first and case == "slow load"):
                    route.continue_()

            page.route("**/draft/session", first_load)
            with page.expect_response("**/predict"):
                page.goto(base_url, wait_until="domcontentloaded")
            page.wait_for_timeout(500)
            if case == "old tab":
                page.wait_for_timeout(1000)
                save_games(context, 3, 1, 2)
            page.keyboard.press("Enter")
            if case == "slow load":
                page.wait_for_timeout(1500)
                loads[0].continue_()
            wait_until(page, lambda context=context: ban_count(context) == 1, f"{case}: the new ban was not saved")
            expected = {"audit-1", "audit-2"} | ({"audit-3"} if case == "old tab" else set())
            assert expected <= saved_ids(context), f"{case}: saved games were lost, left {saved_ids(context)}"

    # 4. Events queued just before leaving the page are still sent. Playwright does not report requests made
    # while a page unloads, so count what the server stored. No other check in this file opens /practice first.

    def practice_visits() -> int:
        with get_user_db().connect() as conn:
            row = conn.execute("SELECT SUM(count) FROM site_events_daily WHERE metric_key = 'tab_practice'").fetchone()
        return row[0] or 0

    with open_context() as context:
        context.add_init_script("localStorage.setItem('minidraft_guest_entered_v1', '1')")
        page = context.new_page()
        before = practice_visits()
        page.goto(f"{base_url}/practice", wait_until="domcontentloaded")
        page.get_by_role("radio", name="Bo5", exact=True).wait_for()
        page.goto("about:blank")
        wait_until(page, lambda: practice_visits() > before, "queued telemetry was lost on page exit")


def _audit_pick_lanes(browser, base_url: str) -> None:
    """A pick stays in the lane its recommendation named, on the board and in the game plan."""
    print("[Lanes] Auditing that the board, the card and the game plan name the same lane...")
    session_url = f"{base_url}/draft/session"
    with browser.new_context(viewport={"width": 1440, "height": 900}, service_workers="block") as context:
        context.route(
            "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
        )
        context.add_init_script("localStorage.setItem('minidraft_language', 'en')")
        headers = {"Origin": base_url}
        created = context.request.post(
            f"{base_url}/auth/register", data={"username": "pick_lanes", "password": "audit-pass-123"}, headers=headers
        )
        assert created.status == 201, created.text()
        session = context.request.get(session_url).json()
        session.update(
            stepIndex=17,
            bluePicks=["Y'bneth", "Sinestrea", "Hayate", "Iggy", "Airi"],
            redPicks=["Baldum", "Edras", "Annette", "Taara"],
            blueBans=["Rouie", "Dolia", "Mina", "Marja"],
            redBans=["Tamyn", "Eland'orr", "Evita", "Zata"],
            pickLanes={"Edras": "Dragon_Lane"},
            updatedAt=int(time.time() * 1000),
        )
        saved = context.request.put(session_url, data=session, headers=headers)
        assert saved.ok, saved.text()
        page = context.new_page()
        page.route("**/inbox*", lambda route: route.abort())
        page.route(
            "**/announcements*",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
        )
        page.goto(base_url, wait_until="domcontentloaded")
        card = page.locator("li button:visible").filter(has_text="Murad").first
        # With unlocked flex Taara (DSL/JGL), both DS_Lane and Jungle are feasible before locking the 5th pick.
        expect(card).to_contain_text(re.compile(r"JGL|DSL"))

        plans: list[dict] = []
        page.on("request", lambda r: plans.append(r.post_data_json) if r.url.endswith("/draft/game-plan") else None)
        card.click()
        lanes = {0: "SUP", 1: "ADL", 2: "MID", 3: "DSL", 4: "JGL"}
        page.wait_for_timeout(1500)
        for index, lane in lanes.items():
            slot = page.locator(f"[data-draft-slot='red-pick-{index}']:visible").first
            expect(slot).to_contain_text(lane)
            assert "overlaps" not in (slot.get_attribute("aria-label") or "").lower(), f"red pick {index} shares a lane"
        # The finish dialog opens by itself after the last pick.
        for _ in range(3):
            if page.get_by_role("dialog").count():
                page.keyboard.press("Escape")
                page.wait_for_timeout(300)
        page.get_by_role("radio", name="Game plan", exact=False).first.click()
        page.wait_for_timeout(1000)
        assert plans and plans[-1]["pick_lanes"].get("Murad") == "Jungle", f"the game plan got other lanes: {plans}"
        stored = context.request.get(session_url).json()["pickLanes"]
        assert stored == {"Edras": "Dragon_Lane"}, f"AI lanes were saved as manual lanes: {stored}"

        if not page.get_by_role("dialog").count():
            page.get_by_role("button", name="Save Game 1").first.click()
        page.get_by_role("dialog").get_by_role("button", name="Save Game 1").click()
        page.wait_for_timeout(2000)
        games = context.request.get(session_url).json()["seriesGames"]
        shown = games[0]["shownLanes"] if games else None
        assert shown and len(shown) == 10, f"the saved game has no lanes: {shown}"
        red = {"Baldum": "Roam", "Edras": "Dragon_Lane", "Annette": "Mid", "Taara": "DS_Lane", "Murad": "Jungle"}
        assert {hero: shown.get(hero) for hero in red} == red, f"saved lanes differ from the board: {shown}"


def _audit_lane_sync(browser, base_url: str) -> None:
    """One saved game names the same lanes on every device, for teammates, in analytics and on share images."""
    print("[Lanes] Auditing that a saved game shows the same lanes everywhere...")

    short = {"DSL": "DS_Lane", "JGL": "Jungle", "MID": "Mid", "ADL": "Dragon_Lane", "SUP": "Roam"}
    db = get_user_db()
    owner = db.register_user("lane_sync_owner", "audit-password")
    member = db.register_user("lane_sync_member", "audit-password")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'business', ?)",
            (owner.id, int(time.time()) + 86400),
        )
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)

    def set_pool(lanes: dict) -> None:
        db.upsert_hero_pool(
            owner.id, "personal", "TEAM A", lanes, create_only=False, pool_id=None, base_updated_at=None
        )

    def lanes_in(text: str) -> str | None:
        return next((short[word] for word in text.replace("*", " ").split() if word in short), None)

    contexts = []

    def open_page(user):
        context = browser.new_context(viewport={"width": 1440, "height": 900}, service_workers="block")
        contexts.append(context)
        context.route(
            "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
        )
        context.add_init_script(
            """localStorage.setItem('minidraft_language', 'en');
            window.cardTexts = [];
            const fillText = CanvasRenderingContext2D.prototype.fillText;
            CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
                window.cardTexts.push(text);
                return fillText.call(this, text, ...rest);
            };"""
        )
        context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}])
        page = context.new_page()
        page.route("**/inbox*", lambda route: route.abort())
        page.route(
            "**/announcements*",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"announcements":[]}'),
        )
        return context, page

    def board(page) -> dict[str, str | None]:
        page.wait_for_timeout(2500)
        lanes = {}
        for side in ("blue", "red"):
            for index in range(5):
                text = page.locator(f"[data-draft-slot='{side}-pick-{index}']:visible").first.inner_text()
                lanes[text.split("\n")[0]] = lanes_in(text)
        return lanes

    def analytics(page, source: str) -> dict[str, str | None]:
        page.goto(f"{base_url}/analytics")
        page.locator(f"select option[value='{source}']").wait_for(state="attached")
        page.locator("select").first.select_option(source)
        hero_rows = page.locator("#scrim-heroes table tbody tr")
        hero_rows.filter(has_text="Murad").first.wait_for(state="visible", timeout=10000)
        rows = hero_rows.all_inner_texts()
        return {hero: lanes_in(row) for hero in expected for row in rows if hero in row}

    def card_lane_count(page, open_card) -> int:
        page.evaluate("window.cardTexts = []")
        open_card()
        page.wait_for_timeout(1500)
        texts = page.evaluate("window.cardTexts")
        dialog = page.get_by_role("dialog", name="Share Draft Card")
        dialog.get_by_role("button", name="Close Window").click()
        # The card is drawn once per preview, so count lanes per drawing.
        return sum(text in short for text in texts) // max(texts.count("MINI"), 1)

    # Statistics alone put Murad in DSL and Taara in JGL; the Hero Pool turns that around.
    expected = {
        "Murad": "Jungle", "Taara": "DS_Lane", "Baldum": "Roam", "Annette": "Mid", "Hayate": "Dragon_Lane",
        "Florentino": "DS_Lane", "Nakroth": "Jungle", "Liliana": "Mid", "Violet": "Dragon_Lane", "Y'bneth": "Roam",
    }  # fmt: skip
    heroes = list(expected)
    set_pool({"Jungle": ["Murad"]})
    context, page = open_page(owner)
    session_url = f"{base_url}/draft/session"
    session = context.request.get(session_url).json()
    session.update(
        stepIndex=18,
        bluePicks=heroes[:5],
        redPicks=heroes[5:],
        blueBans=["Rouie", "Dolia", "Mina", "Marja"],
        redBans=["Tamyn", "Eland'orr", "Evita", "Zata"],
        updatedAt=int(time.time() * 1000),
    )
    assert context.request.put(session_url, data=session, headers={"Origin": base_url}).ok
    page.goto(base_url, wait_until="domcontentloaded")
    assert (shown := board(page)) == expected, f"board: {shown}"
    page.get_by_role("button", name="Save Game 1").first.click()
    page.get_by_role("dialog").get_by_role("button", name="Save Game 1").click()
    page.wait_for_timeout(2000)
    game = context.request.get(session_url).json()["seriesGames"][0]
    assert game["shownLanes"] == expected, f"saved game: {game['shownLanes']}"
    assert (shown := analytics(page, "personal:*")) == expected, f"analytics: {shown}"

    # The saved lanes outlive a Hero Pool change, also on another device.
    set_pool({"Mid": ["Annette"]})
    _, other = open_page(owner)
    plans: list[dict] = []
    other.on("request", lambda r: plans.append(r.post_data_json) if r.url.endswith("/draft/game-plan") else None)
    other.goto(base_url, wait_until="domcontentloaded")
    assert (shown := board(other)) == expected, f"second device after a pool change: {shown}"
    other.get_by_role("radio", name="Game plan", exact=False).first.click()
    other.wait_for_timeout(1000)
    assert plans and plans[-1]["pick_lanes"] == expected, f"game plan: {plans}"
    count = card_lane_count(other, lambda: other.get_by_role("button", name="Share draft card image").first.click())
    assert count == 10, f"share image from the board names {count} lanes"
    other.get_by_role("button", name="Match History", exact=True).first.click()
    count = card_lane_count(
        other, lambda: other.get_by_role("dialog").get_by_title("Share draft card image").first.click()
    )
    assert count == 10, f"share image from history names {count} lanes"

    # A teammate has no Hero Pool, opens the game from team history and reloads.
    db.save_team_game(owner.id, owner.id, "business", game["id"])
    _, mate = open_page(member)
    assert (shown := analytics(mate, "team:*")) == expected, f"teammate analytics: {shown}"
    mate.goto(base_url, wait_until="domcontentloaded")
    mate.get_by_role("button", name="Match History", exact=True).first.click()
    mate.get_by_role("radio", name="Team History", exact=True).click()
    mate.get_by_role("dialog").get_by_role("button", name="Open game", exact=True).first.click()
    assert (shown := board(mate)) == expected, f"teammate board: {shown}"
    mate.reload(wait_until="domcontentloaded")
    assert (shown := board(mate)) == expected, f"teammate board after a reload: {shown}"
    for context in contexts:
        context.close()


def _audit_history_log(browser, base_url: str) -> None:
    """Each delete button is logged under its own cause, and a game lost without one stands out for the owner."""
    print("[History log] Auditing delete buttons, a lost game and the owner's view...")

    db = get_user_db()
    user = db.register_user(HISTORY_LOG_OWNER, "audit-password")
    with browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block") as context:
        context.add_init_script("localStorage.setItem('minidraft_language', 'en');")
        context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}])
        session_url = f"{base_url}/draft/session"
        session = context.request.get(session_url).json()
        games = [
            {
                "id": f"log-{series}-{number}",
                "gameNumber": number,
                "timestamp": "2026-12-12 13:00:00",
                "seriesName": series,
                "seriesId": f"{series}-id",
                "blueTeamName": "A",
                "redTeamName": "B",
                "bluePicks": ["Murad"],
                "redPicks": ["Violet"],
            }
            for series, number in (("ONE", 1), ("ONE", 2), ("TWO", 1), ("TWO", 2), ("SIX", 1), ("SIX", 2))
        ]
        session.update(seriesGames=games, updatedAt=int(time.time() * 1000))
        assert context.request.put(session_url, data=session, headers={"Origin": base_url}).ok
        page = context.new_page()
        page.route(f"{base_url}/inbox*", lambda route: route.abort())
        page.goto(base_url, wait_until="domcontentloaded")
        page.get_by_role("button", name="Match History", exact=True).first.click()

        def press(button, confirm: str) -> None:
            button.click()
            with page.expect_response(lambda r: r.url == session_url and r.request.method in ("PUT", "DELETE")):
                page.get_by_role("button", name=confirm, exact=True).last.click()
            page.wait_for_timeout(300)

        def lose_one_game(route) -> None:
            body = route.request.post_data_json
            if route.request.method == "PUT":
                route.continue_(post_data=json.dumps({**body, "seriesGames": body["seriesGames"][1:]}))
            else:
                route.continue_()

        match = page.locator("button[aria-label$='match history']")
        press(match.first, "Delete This Match")
        game = page.get_by_title("Delete This Game", exact=True)
        if not game.count():
            page.get_by_role("dialog").locator("button[aria-expanded='false']").last.click()
        press(game.first, "Delete This Game")
        # A fault that drops a game without any button.
        page.route(session_url, lose_one_game)
        lock = page.locator("button[aria-label*='ock game ']").first
        for _ in range(2):
            with page.expect_response(lambda r: r.url == session_url and r.request.method == "PUT"):
                lock.click()
            page.unroute(session_url)
        page.get_by_role("button", name="Manage", exact=True).click()
        press(page.get_by_role("menuitem", name="Clear All"), "Clear All")

        report = reversed(db.get_history_events(user.username)["items"])
        seen = [(e["action"], e["cause"], e["game_count"]) for e in report if e["action"] == "removed"]
        assert seen == [
            ("removed", "delete_series", 2),
            ("removed", "delete_game", 1),
            ("removed", "unknown", 1),
            ("removed", "clear_all", 3),
        ], seen
        page.goto(f"{base_url}/admin", wait_until="domcontentloaded")
        log = page.locator("section", has=page.get_by_role("heading", name="Saved Game Changes"))
        expect(log.get_by_text("Lost with unknown cause in 7 days: 1")).to_be_visible()
        log.get_by_label("Username").fill(user.username)
        log.get_by_label("Only unknown causes").check()
        expect(log.locator("tbody tr")).to_have_count(1)
        expect(log.locator("tbody tr")).to_contain_text("Lost, cause unknown")
        assert not _audit_viewport_metrics(page)[0], "Owner history log has horizontal overflow"


def _audit_history_trash(browser, base_url: str) -> None:
    """Deleted games come back from the trash with a pass; without one, only a game lost by a fault does."""
    print("[Trash] Auditing restoring deleted games with and without a pass...")

    db = get_user_db()
    user = db.register_user("trash_user", "audit-password")
    session_url = f"{base_url}/draft/session"
    trash_url = f"{session_url}/trash"

    def set_pass(active: bool) -> None:
        with db.connect() as conn:
            conn.execute("DELETE FROM billing_passes WHERE user_id = ?", (user.id,))
            if active:
                conn.execute(
                    "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)",
                    (user.id, int(time.time()) + 86400),
                )

    def game(number: int, blue: list[str], red: list[str]) -> dict:
        return {
            "id": f"trash-{number}",
            "gameNumber": number,
            "timestamp": "2026-12-12 13:00:00",
            "seriesName": "TRASH",
            "seriesId": "trash-id",
            "blueSideTeam": "A",
            "blueTeamName": "Very Long Blue Team Name",
            "redTeamName": "Very Long Red Team Name",
            "bluePicks": blue,
            "redPicks": red,
        }

    set_pass(True)
    with browser.new_context(viewport={"width": 375, "height": 667}, service_workers="block") as context:
        context.add_init_script("localStorage.setItem('minidraft_language', 'en');")
        context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}])
        session = context.request.get(session_url).json()
        heroes = sorted(context.request.get(f"{base_url}/heroes").json()["heroes"])
        games = [game(1, heroes[:5], heroes[5:10]), game(2, heroes[10:15], heroes[15:20])]
        session.update(seriesGames=games, updatedAt=int(time.time() * 1000))
        session["globalBans"].update(
            gameNumber=3,
            seriesName="TRASH",
            seriesId="trash-id",
            teamAName="Very Long Blue Team Name",
            teamBName="Very Long Red Team Name",
            teamAUsed=heroes[:5] + heroes[10:15],
            teamBUsed=heroes[5:10] + heroes[15:20],
        )
        assert context.request.put(session_url, data=session, headers={"Origin": base_url}).ok
        errors: list[str] = []

        def stored() -> dict:
            return context.request.get(session_url).json()

        def open_page():
            page = context.new_page()
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route(f"{base_url}/inbox*", lambda route: route.abort())
            page.goto(base_url, wait_until="domcontentloaded")
            return page

        def open_trash(page):
            page.get_by_role("button", name="Manage", exact=True).click()
            page.get_by_role("menuitem", name="Trash", exact=True).click()
            dialog = page.get_by_role("dialog", name="Trash", exact=True)
            expect(dialog).to_be_visible()
            return dialog

        def check_layout(page, trash) -> None:
            assert not _audit_viewport_metrics(page)[0], "Trash has horizontal overflow at 375px"
            heights = trash.locator("button, a").evaluate_all(
                "els => els.map((el) => el.getBoundingClientRect().height)"
            )
            assert min(heights) >= 24, f"Trash has undersized targets: {heights}"
            assert trash.evaluate("el => el.scrollWidth <= el.clientWidth"), "Trash content is wider than its window"

        def delete_game(page, note: str) -> None:
            if not page.get_by_title("Delete This Game", exact=True).count():
                page.get_by_role("dialog").locator("button[aria-expanded='false']").last.click()
            page.get_by_title("Delete This Game", exact=True).first.click()
            expect(page.get_by_text(note)).to_be_visible()
            with page.expect_response(lambda r: r.url == session_url and r.request.method == "PUT"):
                page.get_by_role("button", name="Delete This Game", exact=True).last.click()

        other_tab = open_page()
        page = open_page()
        page.get_by_role("button", name="Match History", exact=True).first.click()
        delete_game(page, "within 30 days from Manage > Trash")
        page.wait_for_timeout(400)
        assert [item["id"] for item in stored()["seriesGames"]] == ["trash-2"]
        trash = open_trash(page)
        expect(trash.get_by_role("listitem")).to_have_count(1)
        page.wait_for_timeout(300)
        check_layout(page, trash)
        with page.expect_response(lambda r: r.url == trash_url and r.request.method == "PUT"):
            trash.get_by_role("button", name="Restore TRASH", exact=False).click()
        expect(trash.get_by_text("Restored 1 game(s)")).to_be_visible()
        expect(trash.get_by_text("The trash is empty")).to_be_visible()
        page.wait_for_timeout(900)
        restored = stored()
        assert sorted(item["id"] for item in restored["seriesGames"]) == ["trash-1", "trash-2"], restored
        # Deleting game 1 moved the board to game 2 and dropped its Global Bans; restoring brings them back.
        bans = restored["globalBans"]
        assert bans["gameNumber"] == 2, bans
        assert (sorted(bans["teamAUsed"]), sorted(bans["teamBUsed"])) == (heroes[:5], heroes[5:10]), bans
        page.keyboard.press("Escape")
        expect(page.get_by_title("Delete This Game", exact=True)).to_have_count(2)

        # A tab that still holds the state from before must not undo the restore.
        other_tab.get_by_role("button", name="Match History", exact=True).first.click()
        if not other_tab.locator("button[aria-label*='ock game ']").count():
            other_tab.get_by_role("dialog").locator("button[aria-expanded='false']").last.click()
        other_tab.locator("button[aria-label*='ock game ']").first.click()
        other_tab.wait_for_timeout(1500)
        merged = stored()["seriesGames"]
        assert len(merged) == 2 and any(item.get("locked") for item in merged), merged
        other_tab.locator("button[aria-label*='ock game ']").first.click()
        other_tab.wait_for_timeout(1000)
        other_tab.close()
        page.close()

        set_pass(False)
        page = open_page()
        page.get_by_role("button", name="Match History", exact=True).first.click()
        delete_game(page, "With a Pro, Duo or Business pass")
        page.wait_for_timeout(400)
        trash = open_trash(page)
        expect(trash.get_by_role("img", name="Needs a pass")).to_be_visible()
        expect(trash.get_by_role("link", name="View plans")).to_have_attribute("href", "/plans")
        expect(trash.get_by_role("button", name="Restore TRASH", exact=False)).to_have_count(0)
        # A fault loses the other game: this one is free to restore.
        body = {**stored(), "seriesGames": []}
        body["updatedAt"] += 1
        assert context.request.put(session_url, data=body, headers={"Origin": base_url, "X-Client-Build": "audit"}).ok
        page.close()
        page = open_page()
        page.get_by_role("button", name="Match History", exact=True).first.click()
        trash = open_trash(page)
        expect(trash.get_by_text("Lost game; restore for free")).to_be_visible()
        check_layout(page, trash)
        trash.get_by_role("button", name="Restore TRASH", exact=False).click()
        expect(trash.get_by_text("Restored 1 game(s)")).to_be_visible()
        assert len(stored()["seriesGames"]) == 1
        trash.get_by_role("link", name="View plans").click()
        page.wait_for_url("**/plans")
        expect(page.get_by_role("dialog")).to_have_count(0)
        assert not errors, errors


def _audit_team_errors(browser, base_url: str) -> None:
    """A failed team action reloads the team right after; its error message must stay on screen."""
    print("[Team] Auditing that errors of failed team actions stay visible...")

    db = get_user_db()
    user = db.register_user("team_error_user", "audit-password")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'business', ?)",
            (user.id, int(time.time()) + 86400),
        )
    team_url = f"{base_url}/billing/team"
    for viewport in ({"width": 375, "height": 667}, {"width": 1280, "height": 800}):
        with browser.new_context(viewport=viewport, service_workers="block") as context:
            context.add_init_script("localStorage.setItem('minidraft_language', 'en');")
            context.add_cookies([{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}])
            heroes = sorted(context.request.get(f"{base_url}/heroes").json()["heroes"])
            shared = context.request.post(
                f"{team_url}/history",
                headers={"Origin": "http://localhost:8000"},
                data={
                    "owner_id": user.id,
                    "tier": "business",
                    "source_id": "team-error-game",
                    "game": {
                        "id": "team-error-game",
                        "gameNumber": 1,
                        "timestamp": "2026-12-13 13:00:00",
                        "seriesName": "TEAM",
                        "blueTeamName": "Blue Team",
                        "redTeamName": "Red Team",
                        "blueSideTeam": "A",
                        "bluePicks": heroes[:5],
                        "redPicks": heroes[5:10],
                    },
                },
            )
            assert shared.ok, shared.text()
            page = context.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
            page.route(f"{base_url}/inbox*", lambda route: route.abort())
            page.route(
                f"{team_url}/invite",
                lambda route: route.fulfill(status=404, json={"detail": "invite_unavailable"}),
            )

            def fail_delete(route) -> None:
                if route.request.method == "DELETE":
                    route.fulfill(status=500, json={"detail": "failed"})
                else:
                    route.continue_()

            page.route(f"{team_url}/history/*", fail_delete)

            page.goto(f"{base_url}/profile", wait_until="domcontentloaded")
            team = page.locator("#team-setup")
            team.locator("input").first.fill("nobody_here")
            with page.expect_response(lambda r: r.url == team_url and r.request.method == "GET"):
                team.locator("form button[type='submit']").click()
            page.wait_for_timeout(500)
            expect(team.get_by_role("alert")).to_have_text("User not found")

            page.goto(base_url, wait_until="domcontentloaded")
            page.get_by_role("button", name="Match History", exact=True).first.click()
            dialog = page.get_by_role("dialog").first
            dialog.get_by_role("radio", name="Team history", exact=False).first.click()
            delete = page.get_by_role("button", name="Delete This Game", exact=True)
            expect(dialog.get_by_text("TEAM", exact=True).first).to_be_visible()
            if not delete.count():
                dialog.locator("button[aria-expanded='false']").last.click()
            delete.first.click()
            expect(page.get_by_text("Remove this game from Team History?")).to_be_visible()
            with page.expect_response(lambda r: r.url == f"{team_url}/history" and r.request.method == "GET"):
                delete.last.click()
            page.wait_for_timeout(500)
            expect(dialog.get_by_role("alert")).to_be_visible()
            assert not errors, errors


def _audit_business_guide(browser, base_url: str) -> None:
    """Only the owner of a Business team gets the setup steps; they follow server data and can be hidden."""
    print("[Business] Auditing the Business setup steps...")

    db = get_user_db()
    origin = {"Origin": "http://localhost:8000"}
    people = {
        name: db.register_user(f"guide_{name}", "audit-password") for name in ("free", "pro", "duo", "owner", "member")
    }
    for name, tier in (("pro", "pro"), ("duo", "duo"), ("owner", "business")):
        db.grant_pass(people[name].id, tier, 30)
    owner, member = people["owner"], people["member"]

    def settled(page, load) -> None:
        """The team request decides what is shown, so "not there" only counts after its answer."""
        with page.expect_response(f"{base_url}/billing/team"):
            load()
        page.wait_for_timeout(700)

    def open_profile(context, name: str, language: str):
        context.add_init_script(f"localStorage.setItem('minidraft_language', '{language}');")
        context.add_cookies(
            [{"name": SESSION_COOKIE_NAME, "value": db.create_session(people[name].id), "url": base_url}]
        )
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route(f"{base_url}/inbox*", lambda route: route.abort())
        settled(page, lambda: page.goto(f"{base_url}/profile", wait_until="domcontentloaded"))
        return page, errors

    phone, desktop = {"width": 375, "height": 667}, {"width": 1280, "height": 800}
    for viewport in (phone, desktop):
        for language in ("th", "en"):
            with browser.new_context(viewport=viewport, service_workers="block") as context:
                page, errors = open_profile(context, "owner", language)
                guide = page.locator("[data-business-guide]")
                expect(guide.locator("li")).to_have_count(3)
                if language == "en":
                    assert not re.search("[\u0e00-\u0e7f]", guide.inner_text()), guide.inner_text()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                clipped = guide.evaluate(
                    "g => [...g.querySelectorAll('button, p, h3')].filter(e => !e.querySelector('.sr-only')"
                    " && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)"
                )
                assert not clipped, clipped
                for button in guide.get_by_role("button").all():
                    box = button.bounding_box()
                    assert box and min(box["width"], box["height"]) >= 24, box
                guide.locator("li button").nth(0).click()
                expect(page.locator("#team-setup form input")).to_be_focused()
                # Hidden on this device until the owner asks for it again.
                guide.get_by_role("button").first.click()
                expect(guide).to_have_count(0)
                settled(page, lambda page=page: page.reload(wait_until="domcontentloaded"))
                expect(guide).to_have_count(0)
                page.locator("#team-setup button.underline").click()
                expect(guide.locator("li")).to_have_count(3)
                guide.locator("li button").nth(1).click()
                expect(page.get_by_role("dialog")).to_be_visible()
                assert not errors, errors

    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, accept=True)
    for name in ("free", "pro", "duo", "member"):
        with browser.new_context(viewport=phone, service_workers="block") as context:
            page, errors = open_profile(context, name, "en")
            expect(page.locator("#profile-display-name-quota")).to_be_visible()
            expect(page.locator("[data-business-guide]")).to_have_count(0)
            if name == "duo":
                expect(page.locator("#team-setup")).to_contain_text("sign in once")
                expect(page.locator("#team-setup")).not_to_contain_text("Hero Pool")
            assert not errors, errors

    with browser.new_context(viewport=phone, service_workers="block") as context:
        page, errors = open_profile(context, "owner", "en")
        guide = page.locator("[data-business-guide]")
        expect(guide).to_contain_text("1/3 done")
        heroes = sorted(context.request.get(f"{base_url}/heroes").json()["heroes"])
        db.upsert_hero_pool(owner.id, "team", "Guide Team", {"Mid": heroes[:1]})
        saved = context.request.post(
            f"{base_url}/billing/team/history",
            headers=origin,
            data={
                "owner_id": owner.id,
                "tier": "business",
                "source_id": "guide-game",
                "game": {
                    "id": "guide-game",
                    "gameNumber": 1,
                    "timestamp": "2026-12-13 13:00:00",
                    "seriesName": "GUIDE",
                    "blueTeamName": "Blue Team",
                    "redTeamName": "Red Team",
                    "blueSideTeam": "A",
                    "bluePicks": heroes[:5],
                    "redPicks": heroes[5:10],
                },
            },
        )
        assert saved.ok, saved.text()
        settled(page, lambda page=page: page.reload(wait_until="domcontentloaded"))
        expect(page.locator("#team-setup")).to_be_visible()
        expect(guide).to_have_count(0)
        expect(page.locator("#team-setup button.underline")).to_have_count(0)
        assert not errors, errors


def _audit_dialog_loading(browser, base_url: str) -> None:
    """The board's dialogs load after the board: a click before that still works, and a failed preload is harmless."""
    print("[Dialogs] Auditing dialogs on a slow and a failing connection...")

    db = get_user_db()
    user = db.register_user("dialog_user", "audit-password")
    for viewport in ({"width": 390, "height": 844}, {"width": 1280, "height": 800}):
        for fault in (None, "slow", "fails once"):
            with browser.new_context(viewport=viewport, service_workers="block") as context:
                context.add_init_script("localStorage.setItem('minidraft_language', 'en');")
                context.add_cookies(
                    [{"name": SESSION_COOKIE_NAME, "value": db.create_session(user.id), "url": base_url}]
                )
                session_url = f"{base_url}/draft/session"
                session = context.request.get(session_url).json()
                heroes = context.request.get(f"{base_url}/heroes").json()["heroes"]
                session.update(stepIndex=1, blueBans=heroes[:1], updatedAt=int(time.time() * 1000))
                session["history"] = [{"stepIndex": 0, "side": "blue", "action": "ban", "hero": heroes[0]}]
                assert context.request.put(session_url, data=session, headers={"Origin": base_url}).ok
                page = context.new_page()
                errors: list[str] = []
                requests: list[str] = []
                page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
                page.route(f"{base_url}/inbox*", lambda route: route.abort())

                def serve(route, fault=fault, requests=requests) -> None:
                    requests.append(route.request.url)
                    if fault == "fails once" and len(requests) == 1:
                        route.abort()
                        return
                    if fault == "slow":
                        time.sleep(1.5)
                    route.continue_()

                page.route("**/assets/DraftBoardModals-*.js", serve)
                page.goto(base_url, wait_until="domcontentloaded")
                history = page.get_by_role("button", name="Match History", exact=True).first
                expect(history).to_be_visible()
                if fault != "slow":
                    page.wait_for_timeout(2500)
                    assert requests, "The dialogs were not loaded in the background"
                    expect(history).to_be_visible()
                history.click()
                expect(page.get_by_role("dialog")).to_have_count(1)
                page.keyboard.press("Escape")
                expect(page.get_by_role("dialog")).to_have_count(0)
                expect(page.get_by_role("alert").filter(has_text="Try again")).to_have_count(0)
                assert not errors, (fault, errors)


def _audit_seo_pages(browser, base_url: str) -> None:
    """/tier and /counter/* are readable without JavaScript, and the app then shows the same page in their place."""
    print("[SEO] Auditing /tier and /counter pages...")
    paths = ("/tier", "/counter/florentino", "/counter/flowborn-marksman", "/counter/kaine", "/counter/not-a-hero")
    shots = os.environ.get("ROV_AUDIT_SHOTS")
    for w, h in [(375, 667), (1280, 800)]:
        server: dict[str, tuple[str, str]] = {}
        for scripts in (False, True):
            with browser.new_context(
                viewport={"width": w, "height": h},
                java_script_enabled=scripts,
                service_workers="block",
                locale="th-TH",
                timezone_id="Asia/Bangkok",
            ) as context:
                context.route(
                    "**/*", lambda route: route.continue_() if route.request.url.startswith(base_url) else route.abort()
                )
                page = context.new_page()
                errors: list[str] = []
                page.on("pageerror", lambda exc, errors=errors: errors.append(str(exc)))
                page.on(
                    "console",
                    # Web fonts are blocked above; the 404 page logs its own status.
                    lambda msg, errors=errors: (
                        errors.append(msg.text)
                        if msg.type == "error" and "Failed to load resource" not in msg.text
                        else None
                    ),
                )
                failed: list[str] = []
                page.on(
                    "response",
                    lambda r, failed=failed: (
                        failed.append(r.url) if r.status >= 400 and not r.url.endswith("not-a-hero") else None
                    ),
                )
                for path in paths:
                    where = f"{path} at {w}x{h}, scripts {scripts}"
                    page.goto(base_url + path, wait_until="load")
                    if scripts:
                        expect(page.locator("#prerender")).to_have_count(0)
                        expect(page.locator("h1")).to_have_text(server[path][0])
                        assert page.title() == server[path][1], (where, page.title())
                    else:
                        server[path] = (page.locator("h1").inner_text(), page.title())
                        if shots:
                            page.screenshot(path=f"{shots}/server{path.replace('/', '_')}_{w}.png")
                    expect(page.locator("h1")).to_have_count(1)
                    overflow_x, undersized = _audit_viewport_metrics(page)
                    assert not overflow_x, f"horizontal overflow on {where}"
                    assert not undersized, f"undersized (<24px) targets on {where}: {undersized}"
                assert not errors, f"console errors on the public pages: {errors}"
                assert not failed, f"failed requests on the public pages: {failed}"

    # A visit to these pages never becomes the shell that other pages start from offline.
    with browser.new_context() as context:
        page = context.new_page()
        page.goto(base_url, wait_until="load")
        page.evaluate(
            """() => navigator.serviceWorker.register('/sw.js')
                .then(() => navigator.serviceWorker.controller || new Promise((resolve) => {
                    navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
                }))"""
        )
        page.goto(base_url, wait_until="load")
        page.goto(f"{base_url}/tier", wait_until="load")
        expect(page.locator("#prerender")).to_have_count(0)
        shell = page.evaluate("caches.match('/').then((r) => (r ? r.text() : ''))")
        assert 'id="root"' in shell and "prerender" not in shell, "a hero page replaced the cached app shell"


def _clock_seconds(text: str) -> int:
    minutes, seconds = text.split(":")
    return int(minutes) * 60 + int(seconds)


TIER_LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
TIERS = ("S+", "S", "A", "B", "C")


def _hero_facts(base_url: str) -> list[SimpleNamespace]:
    """The tier facts the /tier page shows, from the catalog the server serves (rov-core seo::build_seo_data)."""
    with urllib.request.urlopen(f"{base_url}/heroes", timeout=30) as resp:
        details = json.loads(resp.read())["hero_details"]
    facts = []
    for hero in details:
        lanes = [lane.strip() for lane in str(hero.get("lane") or "").split(",") if lane.strip() in TIER_LANES]
        main = hero.get("main_pro_lane")
        if main in TIER_LANES:
            lanes = [main] + [lane for lane in lanes if lane != main]
        lanes = lanes or ["DS_Lane"]
        tier = hero.get("tier") if hero.get("tier") in TIERS else "C"
        lane_tiers = {lane: (hero.get("lane_tiers") or {}).get(lane, tier) for lane in lanes}
        slug = re.sub("[^a-z0-9]+", "-", hero["name"].lower().replace("'", "")).strip("-")
        facts.append(SimpleNamespace(name=hero["name"], slug=slug, lanes=lanes, tier=tier, lane_tiers=lane_tiers))
    return facts


def _audit_tier_list(browser, base_url: str) -> None:
    """Tier List tab and hero pages: same facts as the server, real addresses, and guests can reach the plans."""
    print("[Tier List] Auditing the Tier List tab, the draft clock and the plans button...")
    facts = _hero_facts(base_url)
    get_user_db().register_user("links_user", "audit-password")
    for w, h in [(375, 667), (1024, 768), (1280, 800)]:
        for language, plans, board in (("th", "ดูแพ็กเกจ", "แข่งขัน"), ("en", "See plans", "Match")):
            with browser.new_context(viewport={"width": w, "height": h}, service_workers="block") as context:
                context.add_init_script(f"localStorage.setItem('minidraft_language', '{language}');")
                page = context.new_page()
                errors: list[str] = []
                page.on("pageerror", lambda exc, errors=errors: errors.append(str(exc)))
                page.route(f"{base_url}/inbox*", lambda route: route.abort())
                where = f"{language} {w}x{h}"
                shots = os.environ.get("ROV_AUDIT_SHOTS")

                page.goto(base_url, wait_until="networkidle")
                expect(page.get_by_role("link", name="Tier List", exact=True)).to_have_attribute("href", "/tier")
                overflow_x, undersized = _audit_viewport_metrics(page)
                assert not overflow_x and not undersized, f"sign-in page at {where}: {undersized}"

                page.evaluate(  # A guest with one ban on the board
                    """() => {
                        localStorage.setItem('minidraft_guest_entered_v1', '1');
                        localStorage.setItem('rov_draft_session_v1:guest', JSON.stringify({
                            stepIndex: 1, blueBans: ['Gildur'], redBans: [], bluePicks: [], redPicks: [],
                            history: [{ stepIndex: 0, bluePicks: [], redPicks: [], blueBans: [], redBans: [] }],
                            updatedAt: Date.now(),
                        }));
                    }"""
                )
                page.reload(wait_until="networkidle")
                page.evaluate("window.__sameDocument = true")
                menu = page.locator('button[aria-label^="เปิดเมนูเพิ่มเติม"], button[aria-label^="Open menu"]').locator(
                    "visible=true"
                )
                top_bar = (
                    page.locator('nav[aria-label="เมนูหลัก"], nav[aria-label="Main navigation"]')
                    .locator("visible=true")
                    .first
                )
                drawer = page.get_by_role("dialog")

                def open_tab(name: str, page=page, menu=menu, drawer=drawer, top_bar=top_bar, w=w) -> None:
                    direct = top_bar.get_by_role("link", name=name, exact=True)
                    if w >= 1024 and direct.count() and direct.first.is_visible():
                        direct.first.click()
                    else:
                        menu.click()
                        drawer.get_by_role("button", name=name, exact=True).click()
                        expect(drawer).to_have_count(0)

                def check_layout(what: str, page=page, where=where, language=language) -> None:
                    overflow_x, undersized = _audit_viewport_metrics(page)
                    assert not overflow_x and not undersized, f"{what} at {where}: {undersized}"
                    clipped = _audit_menu_and_dom_clipping(page, check_en_leaks=language == "en")
                    assert not any(clipped.values()), f"{what} at {where}: {clipped}"

                menu.click()
                expect(drawer).to_be_visible()
                page.wait_for_timeout(300)
                check_layout("menu")
                if shots:
                    page.screenshot(path=f"{shots}/menu_{language}_{w}.png")
                page.keyboard.press("Escape")
                expect(drawer).to_have_count(0)

                # With a lane filter on, the board shows the tier in that lane, as the Tier List does.
                for lane in ("Jungle", "Dragon_Lane"):
                    lane_chip = page.locator(f"[data-grid-lane='{lane}']:visible")
                    lane_chip.click()
                    titles = dict(
                        page.locator("[data-grid-hero]:visible").evaluate_all(
                            "(cards) => cards.map((card) => [card.dataset.gridHero, card.title])"
                        )
                    )
                    tiers = {name: title.split(" · Tier ")[1].split(" ")[0] for name, title in titles.items()}
                    expected = {hero.name: hero.lane_tiers[lane] for hero in facts if lane in hero.lanes}
                    assert tiers == expected, f"{lane} tiers on the board at {where}"
                    lane_chip.click()

                # Visit the Tier List with the clock running: the draft and the clock are still there on return.
                page.locator("[data-timer-entry]:visible").first.click()
                clock = page.locator("button[data-timer-entry] span.tabular-nums").locator("visible=true").first
                page.wait_for_timeout(2500)
                before = clock.inner_text()
                open_tab("Tier")
                expect(page.locator("[data-tier-row] a").first).to_be_visible()
                assert page.url == f"{base_url}/tier", page.url
                assert page.evaluate("window.__sameDocument === true"), f"the Tier List reloaded the app at {where}"
                expect(menu).to_be_visible()

                # One table: every hero, or every hero that pros play in one lane, as the server has them.
                def read_table(page=page) -> dict[str, list[str]]:
                    return page.evaluate(
                        """() => Object.fromEntries(Array.from(document.querySelectorAll('[data-tier-row]'), (row) => [
                            row.dataset.tierRow,
                            Array.from(row.querySelectorAll('a'), (hero) => hero.dataset.heroLink).sort(),
                        ]))"""
                    )

                everyone = read_table()
                shown = []
                lane_filter = page.locator("main:visible:not([aria-hidden='true'] *) [role='group'] button")
                for index, lane in enumerate(("ds_lane", "jungle", "mid", "dragon_lane", "roam"), start=1):
                    lane_filter.nth(index).click()
                    expect(lane_filter.nth(index)).to_have_attribute("aria-pressed", "true")
                    shown += [[lane, tier, names] for tier, names in read_table().items()]
                lane_filter.first.click()
                for tier, names in everyone.items():
                    assert names == sorted(h.name for h in facts if h.tier == tier), f"{tier} at {where}"
                expected = []
                for lane in ("ds_lane", "jungle", "mid", "dragon_lane", "roam"):
                    for tier in ("S+", "S", "A", "B", "C"):
                        names = sorted(
                            h.name for h in facts if (lane, tier) in {(k.lower(), v) for k, v in h.lane_tiers.items()}
                        )
                        expected += [[lane, tier, names]] if names else []
                assert shown == expected, f"tiers differ at {where}"
                assert sum(len(names) for names in everyone.values()) == 130, f"heroes missing at {where}"
                links = page.locator("[data-tier-row] a").evaluate_all(
                    "(all) => all.map((a) => a.getAttribute('href'))"
                )
                assert sorted(links) == sorted(f"/counter/{hero.slug}" for hero in facts), f"hero links at {where}"
                check_layout("Tier List")
                if shots:
                    page.screenshot(path=f"{shots}/tiers_{language}_{w}.png")

                # A hero has its own address; Back returns to the same place in the list.
                last_hero = page.locator("[data-tier-row] a").last
                last_hero.scroll_into_view_if_needed()
                vis_main_scroll = "(() => { const m = [...document.querySelectorAll('main')].find(e => e.offsetParent !== null); return m ? m.scrollTop : 0; })()"
                scrolled = page.evaluate(vis_main_scroll)
                opened = last_hero.get_attribute("data-hero-link")
                last_hero.click()
                expect(page.locator(f"[data-hero-counters='{opened}']")).to_be_visible()
                assert page.evaluate(vis_main_scroll) == 0, f"hero page scrolled at {where}"
                page.go_back()
                expect(page.locator("[data-tier-row] a")).to_have_count(130)
                assert scrolled > 0 and page.evaluate(vis_main_scroll) == scrolled, where

                page.locator("[data-hero-link='Toro']").click()
                expect(page.locator("[data-hero-counters='Toro']")).to_be_visible()
                assert page.url == f"{base_url}/counter/toro", page.url
                assert "Toro" in page.title(), page.title()
                canonical = page.locator("link[rel='canonical']").get_attribute("href")
                assert canonical == "https://minidraft.app/counter/toro", canonical
                check_layout("hero page")
                if shots:
                    page.screenshot(path=f"{shots}/hero_{language}_{w}.png")
                page.locator("[data-hero-counters] ol a").first.click()
                expect(page.locator("[data-hero-counters]:not([data-hero-counters='Toro'])")).to_be_visible()
                page.go_back()
                expect(page.locator("[data-hero-counters='Toro']")).to_be_visible()
                assert page.evaluate("window.__sameDocument === true"), f"a hero link reloaded the app at {where}"

                page.wait_for_timeout(1500)
                open_tab(board)
                expect(clock).to_be_visible()
                expect(page.get_by_role("button", name=RESET_DRAFT_NAME)).to_be_enabled()
                after = clock.inner_text()
                lost = _clock_seconds(before) - _clock_seconds(after)
                assert 0 <= lost <= 2, f"clock went {before} -> {after} at {where}"
                page.wait_for_timeout(1500)
                assert _clock_seconds(clock.inner_text()) < _clock_seconds(after), f"clock stopped at {where}"

                # Leaving through a full page load keeps it too, both ways back.
                for way_back in ("load", "back"):
                    before = clock.inner_text()
                    page.goto(f"{base_url}/privacy")
                    page.wait_for_timeout(2500)
                    if way_back == "back":
                        page.go_back()
                    else:
                        page.goto(base_url)
                    expect(clock).to_be_visible()
                    lost = _clock_seconds(before) - _clock_seconds(clock.inner_text())
                    assert 0 <= lost <= 2, f"clock lost {lost}s by {way_back} at {where}"

                # A reload stays on the Tier List, and a new visitor can open its address without signing in.
                page.goto(f"{base_url}/tier", wait_until="networkidle")
                expect(page.locator("[data-tier-row] a").first).to_be_visible()
                page.goto(base_url, wait_until="networkidle")

                # A guest who asks for the plans signs in first; closing the form goes back to the board.
                menu.click()
                page.get_by_role("button", name=plans, exact=True).click()
                expect(page.locator("#auth-modal-title")).to_be_visible()
                page.keyboard.press("Escape")
                expect(drawer).to_have_count(0)
                assert page.url.rstrip("/") == base_url, f"still on {page.url} at {where}"

                menu.click()
                page.get_by_role("button", name=plans, exact=True).click()
                expect(page.locator("#auth-modal-title")).to_be_visible()
                use_password = page.get_by_role("button", name="Username / Password")
                if use_password.count():
                    use_password.click()
                # The form focuses this field a moment after it opens; typing earlier would mix the two fields.
                expect(page.locator("input[autocomplete='username']")).to_be_focused()
                page.locator("input[autocomplete='username']").fill("links_user")
                page.locator("input[autocomplete='current-password']").fill("audit-password")
                page.locator("input[autocomplete='current-password']").press("Enter")
                # This guest has a draft, so the app first asks whether to move it.
                page.get_by_role("button", name="ข้าม" if language == "th" else "Skip", exact=True).click()
                expect(page.get_by_role("table").first).to_be_visible(timeout=10000)
                assert page.url.endswith("/plans"), f"sign-in did not open the plans at {where}: {page.url}"
                assert not errors, (where, errors)

    with browser.new_context(service_workers="block") as context:
        page = context.new_page()
        page.goto(f"{base_url}/tier", wait_until="networkidle")
        expect(page.locator("[data-tier-row] a")).to_have_count(130)
        page.route("**/heroes/*/counters", lambda route: route.fulfill(status=500, body="{}"))
        page.locator("[data-hero-link='Toro']").click()
        expect(page.get_by_role("alert")).to_be_visible()
        page.unroute("**/heroes/*/counters")
        page.get_by_role("alert").get_by_role("button").click()
        expect(page.locator("[data-hero-counters='Toro']")).to_be_visible()


def main() -> None:
    print("=" * 72)
    print("RoV Frontend UX/UI & Playwright E2E Auditor")
    print("=" * 72)

    global DB
    with (
        tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir,
        RustServer(
            Path(tmpdir) / "ux_audit.db",
            env="development",
            stripe_secret_key="sk_test_fixture",
            stripe_webhook_secret="whsec_fixture",
            free_promo_until=(datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
            admin_usernames=[HISTORY_LOG_OWNER],
        ) as server,
    ):
        base_url = server.base_url
        DB = RustDb(Path(tmpdir) / "ux_audit.db")

        try:
            with sync_playwright() as p:
                browser = p.chromium.launch()
                _audit_ranked_playmat(browser, base_url)
                _audit_sync_recovery(browser, base_url)
                _audit_pick_lanes(browser, base_url)
                _audit_lane_sync(browser, base_url)
                _audit_history_log(browser, base_url)
                _audit_history_trash(browser, base_url)
                _audit_dialog_loading(browser, base_url)
                _audit_team_errors(browser, base_url)
                _audit_business_guide(browser, base_url)
                _audit_seo_pages(browser, base_url)
                _audit_tier_list(browser, base_url)
                context = browser.new_context(
                    viewport={"width": 390, "height": 844}, locale="th-TH", timezone_id="Asia/Bangkok"
                )
                page = context.new_page()

                errors: list[str] = []
                native_dialogs: list[str] = []
                page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))
                page.on(
                    "console",
                    lambda msg: (
                        errors.append(f"console.{msg.type}: {msg.text}")
                        if (msg.type == "error" and "Pattern attribute value" not in msg.text)
                        else None
                    ),
                )
                page.on("dialog", lambda d: (native_dialogs.append(d.message), d.dismiss()))

                # 1. AuthLanding audit on mobile (390x844) & desktop (1280x800)
                print("[1/5] Auditing AuthLanding & touch targets across breakpoints...")
                for w, h in [(390, 844), (1280, 800)]:
                    page.set_viewport_size({"width": w, "height": h})
                    page.goto(base_url, wait_until="networkidle")
                    overflow_x, undersized = _audit_viewport_metrics(page)
                    assert not overflow_x, f"AuthLanding horizontal overflow at {w}x{h}"
                    assert not undersized, f"AuthLanding undersized (<24px) targets at {w}x{h}: {undersized}"

                # Enter Guest mode
                page.get_by_role("button", name="เข้าใช้งานแบบ Guest ทันที").click()
                page.wait_for_timeout(300)

                # If announcement & feedback modal auto-opened on first Guest Draft visit, verify its metrics then acknowledge it
                survey_heading = page.get_by_role("heading", name="อัปเดตใหม่ & Feedback MINIDRAFT")
                if survey_heading.is_visible():
                    overflow_x, undersized = _audit_viewport_metrics(page)
                    assert not overflow_x, "Announcement/Feedback modal horizontal overflow"
                    assert not undersized, f"Announcement/Feedback modal undersized (<24px) targets: {undersized}"
                    page.get_by_role("button", name="รับทราบ / ปิด").click()
                    survey_heading.wait_for(state="hidden", timeout=3000)

                # 2. Draft Board layout & touch target audit across 4 breakpoints
                print("[2/5] Auditing Draft Board layout (375x667, 390x844, 768x1024, 1280x800)...")
                for w, h in [(375, 667), (390, 844), (768, 1024), (1280, 800)]:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(200)
                    overflow_x, undersized = _audit_viewport_metrics(page)
                    assert not overflow_x, f"DraftBoard horizontal overflow at {w}x{h}"
                    assert not undersized, f"DraftBoard undersized (<24px) targets at {w}x{h}: {undersized}"

                # 3. Mobile GlobalBanModal ergonomics & Portal ConfirmDialog audit (375x667)
                print("[3/5] Auditing mobile GlobalBanModal ergonomics & Portal ConfirmDialog...")
                page.set_viewport_size({"width": 375, "height": 667})
                page.wait_for_timeout(200)
                page.locator('button[title^="Global Ban ของ"]').first.click()
                page.get_by_role("button", name="เสร็จสิ้น").wait_for(timeout=5000)

                active_tag = page.evaluate("() => document.activeElement?.tagName || ''")
                assert active_tag != "INPUT", f"Expected no auto-focused search input on mobile, got {active_tag}"
                footer_rect = page.get_by_role("button", name="เสร็จสิ้น").bounding_box()
                assert footer_rect is not None and footer_rect["y"] + footer_rect["height"] <= 668, (
                    f"GlobalBanModal footer pushed off-screen on 375x667: {footer_rect}"
                )
                page.get_by_role("button", name="เสร็จสิ้น").click()

                # Trigger ConfirmDialog portal from Reset button (requires non-empty history so Reset is enabled)
                page.evaluate(
                    """() => {
                        const raw = JSON.parse(localStorage.getItem('rov_draft_session_v1:guest') || '{}');
                        raw.stepIndex = 1;
                        raw.blueBans = ['Gildur'];
                        raw.history = [{ stepIndex: 0, bluePicks: [], redPicks: [], blueBans: [], redBans: [] }];
                        localStorage.setItem('rov_draft_session_v1:guest', JSON.stringify(raw));
                    }"""
                )
                page.reload(wait_until="networkidle")
                page.get_by_role("button", name=RESET_DRAFT_NAME).click()
                page.get_by_role("button", name="รีเซ็ตกระดาน").click()
                assert not native_dialogs, f"Native browser dialogs detected: {native_dialogs}"

                # 4. Open Swap Menu wrapping + Explicit Side Control audit (no auto-swap on game win)
                print("[4/5] Auditing open swap-menu wrapping & explicit side control...")
                page.set_viewport_size({"width": 1280, "height": 800})
                page.evaluate(
                    """() => {
                        localStorage.setItem('rov_draft_session_v1:guest', JSON.stringify({
                            stepIndex: 18,
                            blueBans: ['Gildur', 'Kaine', 'Zip', 'Dolia'],
                            redBans: ['Aya', 'Rouie', "Y'bneth", 'Bonnie'],
                            bluePicks: ['Florentino', 'Keera', 'Tulen', 'Capheny', 'Thane'],
                            redPicks: ['Riktor', 'Aoi', 'Krixi', 'Stuart', 'Helen'],
                            pickLanes: {},
                            history: [],
                            winHistory: [],
                            blueWinRate: 50,
                            engine: 'sota',
                            league: 'GLOBAL',
                            globalBans: {
                                seriesName: 'ALPHAX vs BETAY',
                                teamAName: 'ALPHAX',
                                teamBName: 'BETAY',
                                teamAUsed: [],
                                teamBUsed: [],
                                universalBans: [],
                                blueSideTeam: 'A',
                                gameNumber: 1
                            },
                            seriesGames: [],
                            updatedAt: Date.now()
                        }));
                    }"""
                )
                page.reload(wait_until="networkidle")
                for w, h in [(375, 667), (1280, 800)]:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(150)
                    page.locator("button[aria-haspopup='menu']").first.click()
                    page.wait_for_timeout(150)
                    dom_res = _audit_menu_and_dom_clipping(page)
                    assert dom_res["menuOverflow"] is None, f"Swap menu overflow at {w}x{h}: {dom_res['menuOverflow']}"
                    assert not dom_res["docOverflow"], f"Swap menu caused doc overflow at {w}x{h}"
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(100)

                session_key = "rov_draft_session_v1:guest"
                completed = page.evaluate("(key) => localStorage.getItem(key)", session_key)
                page.set_viewport_size({"width": 375, "height": 667})
                page.get_by_role("button", name="บันทึกผลเกม").click()
                result = page.get_by_role("dialog", name="เลือกผู้ชนะเกมนี้")
                assert not result.get_by_role("button", name="บันทึกเกม 1", exact=True).is_disabled()
                assert not result.get_by_role("button", name="บันทึก → เริ่มเกม 2", exact=True).is_disabled()
                result.get_by_role("button", name="ฝั่งแดง").click()
                assert result.get_by_role("button", name="ฝั่งแดง").get_attribute("aria-pressed") == "true"
                assert not json.loads(page.evaluate("(key) => localStorage.getItem(key)", session_key))["seriesGames"]
                result.get_by_role("button", name="ไว้ทีหลัง").click()
                result.wait_for(state="hidden")
                stored = json.loads(page.evaluate("(key) => localStorage.getItem(key)", session_key))
                assert stored["stepIndex"] == 18 and not stored["seriesGames"]

                page.get_by_role("button", name="บันทึกผลเกม").click()
                result.get_by_role("button", name="บันทึกเกม 1", exact=True).click()
                result.wait_for(state="hidden")
                stored = json.loads(page.evaluate("(key) => localStorage.getItem(key)", session_key))
                assert stored["globalBans"]["gameNumber"] == 1 and stored["stepIndex"] == 18
                assert stored["seriesGames"][0].get("winner") is None

                page.evaluate("([key, value]) => localStorage.setItem(key, value)", [session_key, completed])
                page.reload(wait_until="networkidle")
                page.get_by_role("button", name="บันทึกผลเกม").click()
                result.get_by_role("button", name="ฝั่งแดง").click()
                result.get_by_role("button", name="บันทึกเกม 1", exact=True).click()
                result.wait_for(state="hidden")
                stored = json.loads(page.evaluate("(key) => localStorage.getItem(key)", session_key))
                assert stored["globalBans"]["gameNumber"] == 1 and stored["stepIndex"] == 18
                assert stored["seriesGames"][0]["winner"] == "B"

                page.evaluate("([key, value]) => localStorage.setItem(key, value)", [session_key, completed])
                page.reload(wait_until="networkidle")
                page.get_by_role("button", name="บันทึกผลเกม").click()
                result.get_by_role("button", name="ฝั่งน้ำเงิน").click()
                result.get_by_role("button", name="บันทึก → เริ่มเกม 2", exact=True).click()
                result.wait_for(state="hidden")

                stored = json.loads(page.evaluate("() => localStorage.getItem('rov_draft_session_v1:guest')"))
                assert stored["globalBans"]["gameNumber"] == 2, (
                    f"Expected gameNumber=2 after finish, got {stored['globalBans']['gameNumber']}"
                )
                assert stored["globalBans"]["blueSideTeam"] == "A", (
                    f"Unexpected auto side-swap! Expected blueSideTeam='A', got {stored['globalBans']['blueSideTeam']}"
                )
                assert stored["seriesGames"][0]["winner"] == "A" and stored["stepIndex"] == 0
                assert set(stored["globalBans"]["teamAUsed"]) == set(stored["seriesGames"][0]["bluePicks"])

                print("[Tournament] Auditing bulk assignment, duplicate names, and layout...")
                _audit_tournament_assignment(page, stored)
                print("[Match Share] Auditing PNG exports, side swaps, names, and bans...")
                _audit_series_share(browser, base_url, stored)
                print("[Draft Promo] Auditing guest, Free, and paid history offers...")
                _audit_draft_promo(browser, base_url, stored)

                # 5. Multi-view clipping, overflow & EN localization audit (/analytics)
                print("[5/5] Auditing Scrim Analytics (th/en clipping & overflow)...")
                for lang in ("th", "en"):
                    page.evaluate(f"() => localStorage.setItem('minidraft_language', '{lang}')")
                    page.reload(wait_until="networkidle")
                    for w, h in [(375, 667), (1280, 800)]:
                        page.set_viewport_size({"width": w, "height": h})
                        for route, wait_ms in [("analytics", 400)]:
                            page.goto(f"{base_url}/{route}", wait_until="networkidle")
                            page.wait_for_timeout(wait_ms)
                            dom_res = _audit_menu_and_dom_clipping(page, check_en_leaks=(lang == "en"))
                            assert not dom_res["docOverflow"], f"{route} docOverflow ({lang}, {w}x{h})"
                            assert not dom_res["clipY"], f"{route} vertical clipY ({lang}, {w}x{h}): {dom_res['clipY']}"
                            assert not dom_res["escapeBox"], (
                                f"{route} escapeBox ({lang}, {w}x{h}): {dom_res['escapeBox']}"
                            )
                            assert not dom_res["enLeaks"], f"{route} Thai leaks in EN ({w}x{h}): {dom_res['enLeaks']}"
                page.evaluate("() => localStorage.removeItem('minidraft_language')")

                assert not errors, f"Console/page errors detected: {errors}"
                browser.close()
        finally:
            DB.close()

    print("=" * 72)
    print("[PASS] UX/UI accessibility, mobile layout, portal dialogs, and side-lock verified.")
    print("=" * 72)


if __name__ == "__main__":
    main()
