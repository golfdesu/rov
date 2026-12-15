"""Server-rendered content of /tier and /counter/{slug}, their 404 page, and /sitemap.xml.

People and search engines get the same URL: the app's own index.html, with the page's tags in <head> and its
content in #prerender. The app shows its own view of the same facts and then removes #prerender. Every dynamic
string goes through ``_e``. The JSON-LD block is data, not a script, so the CSP does not block it.
"""

import json
import re
from collections.abc import Iterable
from datetime import date
from html import escape as _e
from typing import Literal
from urllib.parse import quote

from src.backend.seo_data import MIN_GAMES, TIERS, HeroFacts, ItemTip, Pairing, SeoData

SITE = "https://minidraft.app"
LANE_TH = {
    "DS_Lane": "ออฟเลน",
    "Jungle": "ป่า",
    "Mid": "เลนกลาง",
    "Dragon_Lane": "เลนแครี่",
    "Roam": "โรมมิ่ง",
}
# Names players still search for; the same aliases redirect to the hero's page.
OTHER_NAMES = {
    "Mortos": "Arthur",
    "Celica": "Brunhilda",
    "Riktor": "Richter",
    "Kaine": "Batman",
    "Stuart": "Joker",
    "Helen": "Payna",
}
_MONTHS_TH = ("ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.")
_EDGE = 10.0  # same threshold as the /rank verdicts
# Tags of index.html that describe the home page; each page brings its own.
_HOME_TAGS = re.compile(
    r"""\s*(?:<title>.*?</title>|<meta\s+(?:name="(?:description|keywords|robots|twitter:[a-z]+)"|property="og:[a-z_]+")[^>]*>"""
    r"""|<link\s+rel="canonical"[^>]*>)""",
    re.DOTALL,
)
_ROOT = '<div id="root"></div>'


def counter_path(hero: HeroFacts) -> str:
    return f"/counter/{hero.slug}"


def _thai_date(value: date) -> str:
    return f"{value.day} {_MONTHS_TH[value.month - 1]} {value.year}"


def _span(data: SeoData) -> str:
    first, last = data.years
    return first if first == last else f"{first}–{last}"


def _source_line(data: SeoData) -> str:
    until = f" ถึง {_thai_date(data.last_game)}" if data.last_game else ""
    return f"นับจากเกมโปรลีก {data.games:,} เกม ปี {_span(data)}{until}"


def _json_ld(graph: list[dict]) -> str:
    raw = json.dumps({"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False)
    # "<" must not appear raw: "</script>" inside a value would end the block.
    return f'<script type="application/ld+json">{raw.replace("<", chr(92) + "u003c")}</script>'


def _breadcrumbs(items: list[tuple[str, str]]) -> dict:
    return {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": name, "item": SITE + path}
            for i, (name, path) in enumerate(items, start=1)
        ],
    }


def _layout(
    shell: str,
    *,
    title: str,
    description: str,
    path: str | None,
    body: str,
    css_href: str,
    image: str = "/logo.png",
    index: bool = True,
    graph: list[dict] | None = None,
    startup_href: str | None = None,
) -> bytes:
    title, description = _e(title), _e(description)
    head = [
        f"<title>{title}</title>",
        f'<meta name="description" content="{description}">',
        f'<meta name="robots" content="{"index, follow, max-image-preview:large" if index else "noindex, follow"}">',
    ]
    if path is not None:
        url = _e(SITE + path)
        head += [
            f'<link rel="canonical" href="{url}">',
            '<meta property="og:type" content="website">',
            '<meta property="og:site_name" content="MiniDraft">',
            '<meta property="og:locale" content="th_TH">',
            f'<meta property="og:url" content="{url}">',
            f'<meta property="og:title" content="{title}">',
            f'<meta property="og:description" content="{description}">',
            f'<meta property="og:image" content="{_e(SITE + image)}">',
            '<meta name="twitter:card" content="summary">',
        ]
    if startup_href is not None:
        head.append(f'<script src="{_e(startup_href)}"></script>')
    head.append(f'<link rel="stylesheet" href="{_e(css_href)}">')
    if graph:
        head.append(_json_ld(graph))
    content = (
        '<div id="prerender"><header class="top"><div class="wrap">'
        '<a class="brand" href="/"><img src="/favicon.svg?v=5" alt="" width="28" height="28">MINI<b>DRAFT</b></a>'
        '<nav><a href="/">กระดานดราฟต์</a><a href="/rank">ตัวช่วยลงแร้งก์</a><a href="/tier">Tier List</a></nav>'
        f'</div></header>\n<main class="wrap">\n{body}\n</main></div>\n'
    )
    before, _, after = _HOME_TAGS.sub("", shell).partition("</head>")
    tags = "\n    ".join(head)
    return f"{before}  {tags}\n  </head>{after.replace(_ROOT, content + _ROOT, 1)}".encode()


def _avatar(hero: HeroFacts, size: int, *, lazy: bool = True) -> str:
    loading = ' loading="lazy"' if lazy else ""
    return f'<img src="{_e(quote(hero.avatar))}" alt="{_e(hero.name)}" width="{size}" height="{size}"{loading}>'


def _lanes(hero: HeroFacts) -> str:
    return " / ".join(LANE_TH[lane] for lane in hero.lanes)


def _lane_tiers(hero: HeroFacts) -> str:
    return " · ".join(f"{LANE_TH[lane]} Tier {_e(tier)}" for lane, tier in hero.lane_tiers.items())


def _pairings(data: SeoData, rows: list[Pairing], empty: str) -> str:
    if not rows:
        return f'<p class="empty">{_e(empty)}</p>'
    items = []
    for row in rows:
        other = data.heroes[row.hero]
        if row.is_ban_counter and row.ban_lift is not None:
            rate_html = f'<span class="rate"><b>โปรแบนหนี</b><small>เจอกัน {row.games} เกม</small></span>'
        else:
            rate_html = (
                f'<span class="rate"><b>{row.win_pct:.0f}%</b><small>ชนะ {row.wins} จาก {row.games} เกม</small></span>'
            )
        items.append(
            f'<li><a href="{counter_path(other)}">{_avatar(other, 48)}'
            f'<span class="who"><b>{_e(other.name)}</b><small>{_lanes(other)}</small></span>'
            f"{rate_html}"
            "</a></li>"
        )
    return f'<ol class="rows">{"".join(items)}</ol>'


def duel_verdict(margin: float) -> Literal["ahead", "even", "behind"]:
    return "ahead" if margin >= _EDGE else "behind" if margin <= -_EDGE else "even"


def _verdict(margin: float) -> str:
    return {
        "ahead": '<td class="good">ได้เปรียบ</td>',
        "behind": '<td class="bad">เสียเปรียบ</td>',
        "even": "<td>สูสี</td>",
    }[duel_verdict(margin)]


def _duels(data: SeoData, hero: HeroFacts) -> str:
    if not hero.duels:
        return ""
    rows = "".join(
        f'<tr><th scope="row"><a href="{counter_path(data.heroes[duel.opponent])}">{_e(duel.opponent)}</a></th>'
        f"{''.join(_verdict(margin) for margin in duel.margins)}</tr>"
        for duel in hero.duels
    )
    name = _e(hero.name)
    return (
        f"<section><h2>{name} ดวล 1v1 กับคู่เลนเดียวกัน</h2>"
        "<p>ผลจำลองจากสเตตัสและสกิล ไม่ใช่สถิติจากเกมจริง เกมจริงยังขึ้นกับฝีมือ ไอเทม และเพื่อนร่วมทีม</p>"
        f'<table><thead><tr><th scope="col">{name} เจอ</th><th scope="col">Lv.4</th><th scope="col">Lv.10</th>'
        f'<th scope="col">Lv.15</th></tr></thead><tbody>{rows}</tbody></table></section>'
    )


def _hero_links(data: SeoData, names: Iterable[str]) -> str:
    return ", ".join(f'<a href="{counter_path(data.heroes[name])}">{_e(name)}</a>' for name in names)


def _items(data: SeoData, hero: HeroFacts) -> str:
    name = _e(hero.name)

    def block(title: str, tips: list[ItemTip], lead: str) -> str:
        if not tips:
            return ""
        rows = "".join(
            f"<li><b>{_e(tip.item)}</b><span>{_e(tip.reason)}</span>"
            f"<small>{lead} {_hero_links(data, tip.heroes)}</small></li>"
            for tip in tips
        )
        return f'<h3>{title}</h3><ul class="items">{rows}</ul>'

    blocks = block(f"ไอเทมที่ใช้แก้ {name}", hero.items_against, "เหมาะกับ") + block(
        f"ไอเทมที่ {name} ใช้แก้คู่ที่เสียเปรียบ", hero.items_for, "ใช้ตอนเจอ"
    )
    if not blocks:
        return ""
    return f"<section><h2>ไอเทมแก้ทาง</h2><p>ไอเทมที่พลิกผลดวลจำลองที่ Lv.15 จากแพ้เป็นชนะ</p>{blocks}</section>"


def _stat(label: str, value: str) -> str:
    return f"<div><dt>{label}</dt><dd>{value}</dd></div>"


def render_counter(shell: str, data: SeoData, hero: HeroFacts, css_href: str) -> bytes:
    name = _e(hero.name)
    path = counter_path(hero)
    title = f"{hero.name} แพ้ทางใคร? ตัวแก้ทาง RoV จากเกมโปรลีก | MiniDraft"
    if hero.counters:
        top = ", ".join(
            f"{p.hero} (โปรแบนหนี)"
            if p.is_ban_counter and p.ban_lift is not None
            else f"{p.hero} (ชนะ {p.wins} จาก {p.games} เกม)"
            for p in hero.counters[:3]
        )
        description = f"ตัวแก้ทาง {hero.name} ใน RoV: {top} พร้อมตัวที่ {hero.name} ชนะทาง คู่หูที่เข้ากัน และไอเทมแก้ทาง"
    else:
        description = f"{hero.name} ใน RoV: ตำแหน่ง {_lanes(hero)} ผลดวลจำลองกับคู่เลนเดียวกันและสถิติจากเกมโปรลีก {_span(data)}"

    other = OTHER_NAMES.get(hero.name)
    other_name = f" · ชื่ออื่น {_e(other)}" if other else ""
    win = "–" if hero.win_pct is None else f"{hero.win_pct:.1f}%"
    few = f"ยังไม่มีตัวที่ชนะเกินครึ่งและมีข้อมูลครบ {MIN_GAMES} เกม"
    body = f"""<p class="crumbs"><a href="/tier">← กลับ Tier List</a> / {name}</p>
<section class="hero">{_avatar(hero, 96, lazy=False)}<div><h1>{name} แพ้ทางใคร</h1>
<p>{_lane_tiers(hero)}{other_name}</p></div></section>
<dl class="stats">{_stat("Win Rate", win)}{_stat("Pick", f"{hero.pick_pct:.1f}%")}{_stat("Ban", f"{hero.ban_pct:.1f}%")}{_stat("เกมที่หยิบ", f"{hero.picks:,}")}</dl>
<p class="note">{_source_line(data)}</p>
<div class="cols">
<section><h2>ตัวแก้ทาง {name}</h2><p>ผลของทีมที่มีฮีโร่เหล่านี้ ในเกมที่เจอ {name}</p>{_pairings(data, hero.counters, few)}</section>
<section><h2>{name} ชนะทางใคร</h2><p>ผลของทีมที่มี {name} ในเกมที่เจอฮีโร่เหล่านี้</p>{_pairings(data, hero.strong_against, few)}</section>
<section><h2>คู่หูของ {name}</h2><p>ผลของทีมที่มี {name} คู่กับฮีโร่เหล่านี้</p>{_pairings(data, hero.allies, few)}</section>
</div>
{_duels(data, hero)}
{_items(data, hero)}"""
    page = {"@type": "WebPage", "name": title, "description": description, "url": SITE + path, "inLanguage": "th"}
    if data.updated:
        page["dateModified"] = data.updated.isoformat()
    crumbs = _breadcrumbs([("MiniDraft", "/"), ("Tier List", "/tier"), (hero.name, path)])
    return _layout(
        shell,
        title=title,
        description=description,
        path=path,
        body=body,
        css_href=css_href,
        image=quote(hero.card),
        index=hero.indexable,
        graph=[page, crumbs],
    )


def render_tier_list(shell: str, data: SeoData, css_href: str, startup_href: str = "/seo-tier-startup.js") -> bytes:
    heroes = sorted(data.heroes.values(), key=lambda h: h.name)
    rows = []
    for tier in TIERS:
        cells = "".join(
            f'<li><a href="{counter_path(h)}">{_avatar(h, 56)}<span>{_e(h.name)}</span></a></li>'
            for h in heroes
            if h.tier == tier
        )
        if cells:
            rows.append(f'<div class="tier"><h2>{tier}</h2><ul class="grid">{cells}</ul></div>')

    title = "Tier List RoV จากเกมโปรลีก | MiniDraft"
    description = f"Tier List ฮีโร่ RoV ครบ {len(heroes)} ตัว ทั้งออฟเลน ป่า กลาง แครี่ โรมมิ่ง กดที่ฮีโร่เพื่อดูตัวแก้ทาง ตัวที่ชนะทาง และคู่หูจากเกมโปรลีก"
    body = f"""<h1 id="tier-preview-title">Tier List RoV</h1>
<div class="tier-resume">
  <progress aria-labelledby="tier-preview-title"></progress>
</div>
<div class="tier-pro-preview">
<p>Tier ดูจากเกมโปรลีก และปรับเองบางตัว กดที่ฮีโร่เพื่อดูตัวแก้ทาง</p>
{"".join(rows)}
</div>"""
    listed = [h for h in data.heroes.values() if h.indexable]
    listed.sort(key=lambda h: (TIERS.index(h.tier), h.name))
    page = {"@type": "CollectionPage", "name": title, "url": SITE + "/tier", "inLanguage": "th"}
    if data.updated:
        page["dateModified"] = data.updated.isoformat()
    page["mainEntity"] = {
        "@type": "ItemList",
        "numberOfItems": len(listed),
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": h.name, "url": SITE + counter_path(h)}
            for i, h in enumerate(listed, start=1)
        ],
    }
    return _layout(
        shell,
        title=title,
        description=description,
        path="/tier",
        body=body,
        css_href=css_href,
        graph=[page, _breadcrumbs([("MiniDraft", "/"), ("Tier List", "/tier")])],
        startup_href=startup_href,
    )


def render_not_found(shell: str, css_href: str) -> bytes:
    body = '<h1>ไม่พบฮีโร่นี้</h1><p>ลองเลือกฮีโร่จาก Tier List</p><p><a href="/tier">ดูฮีโร่ทั้งหมด</a></p>'
    return _layout(
        shell,
        title="ไม่พบฮีโร่นี้ | MiniDraft",
        description="ไม่พบหน้าฮีโร่นี้",
        path=None,
        body=body,
        css_href=css_href,
        index=False,
    )


def render_sitemap(data: SeoData) -> bytes:
    """Only pages Google may index: a noindex hero page joins once its data passes the threshold."""
    lastmod = f"<lastmod>{data.updated.isoformat()}</lastmod>" if data.updated else ""
    urls = [f"<url><loc>{SITE}/</loc></url>", f"<url><loc>{SITE}/privacy</loc></url>"]
    paths = ["/tier", *(counter_path(h) for h in data.heroes.values() if h.indexable)]
    urls += [f"<url><loc>{SITE}{path}</loc>{lastmod}</url>" for path in paths]
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(urls)
        + "\n</urlset>\n"
    ).encode()
