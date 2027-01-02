//! Server-rendered content of /tier and /counter/{slug}, their 404 page, and /sitemap.xml.
//!
//! People and search engines get the same URL: the app's own index.html, with the page's tags in <head> and its
//! content in #prerender. Every dynamic string goes through `esc`. The JSON-LD block is data, not a script.

use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate};
use regex::Regex;
use serde_json::{Value, json};

use super::{HeroFacts, ItemTip, MIN_GAMES, Pairing, SeoData, TIERS};
use crate::matchup_reasons::{ReasonCode, format_reasons_th};
use crate::pro_pools::ProPoolsSummary;
use crate::pyfloat::py_fixed;
use crate::pyjson;

pub const SITE: &str = "https://minidraft.app";
const MONTHS_TH: [&str; 12] =
    ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const EDGE: f64 = 10.0;
const ROOT: &str = r#"<div id="root"></div>"#;

/// Names players still search for; the same aliases redirect to the hero's page.
pub use crate::catalog::HERO_OTHER_NAMES as OTHER_NAMES;

/// Tags of index.html that describe the home page; each page brings its own.
static HOME_TAGS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?s)\s*(?:<title>.*?</title>|<meta\s+(?:name="(?:description|keywords|robots|twitter:[a-z]+)"|property="og:[a-z_]+")[^>]*>"#,
        r#"|<link\s+rel="canonical"[^>]*>)"#
    ))
    .unwrap()
});

/// Python `html.escape(s, quote=True)`.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(c),
        }
    }
    out
}

/// Python `urllib.parse.quote(s)` (safe="/").
pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Python `f"{n:,}"`.
fn commas(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 { format!("-{out}") } else { out }
}

fn lane_th(lane: &str) -> &'static str {
    match lane {
        "DS_Lane" => "ออฟเลน",
        "Jungle" => "ป่า",
        "Mid" => "เลนกลาง",
        "Dragon_Lane" => "เลนแครี่",
        "Roam" => "โรมมิ่ง",
        _ => "",
    }
}

pub fn counter_path(hero: &HeroFacts) -> String {
    format!("/counter/{}", hero.slug)
}

fn thai_date(d: NaiveDate) -> String {
    format!("{} {} {}", d.day(), MONTHS_TH[d.month0() as usize], d.year())
}

fn span(data: &SeoData) -> String {
    let (first, last) = &data.years;
    if first == last { first.clone() } else { format!("{first}–{last}") }
}

fn source_line(data: &SeoData) -> String {
    let until = data.last_game.map(|d| format!(" ถึง {}", thai_date(d))).unwrap_or_default();
    format!("นับจากเกมโปรลีก {} เกม ปี {}{until}", commas(data.games as i64), span(data))
}

fn json_ld(graph: Vec<Value>) -> String {
    let raw = pyjson::dumps(&json!({"@context": "https://schema.org", "@graph": graph}));
    format!(r#"<script type="application/ld+json">{}</script>"#, raw.replace('<', "\\u003c"))
}

fn breadcrumbs(items: &[(&str, &str)]) -> Value {
    let list: Vec<Value> = items
        .iter()
        .enumerate()
        .map(|(i, (name, path))| {
            json!({"@type": "ListItem", "position": i + 1, "name": name, "item": format!("{SITE}{path}")})
        })
        .collect();
    json!({"@type": "BreadcrumbList", "itemListElement": list})
}

struct Layout<'a> {
    title: &'a str,
    description: &'a str,
    path: Option<&'a str>,
    body: &'a str,
    css_href: &'a str,
    image: &'a str,
    index: bool,
    graph: Vec<Value>,
    startup_href: Option<&'a str>,
}

fn layout(shell: &str, l: Layout) -> Vec<u8> {
    let (title, description) = (esc(l.title), esc(l.description));
    let robots = if l.index { "index, follow, max-image-preview:large" } else { "noindex, follow" };
    let mut head = vec![
        format!("<title>{title}</title>"),
        format!(r#"<meta name="description" content="{description}">"#),
        format!(r#"<meta name="robots" content="{robots}">"#),
    ];
    if let Some(path) = l.path {
        let url = esc(&format!("{SITE}{path}"));
        head.extend([
            format!(r#"<link rel="canonical" href="{url}">"#),
            r#"<meta property="og:type" content="website">"#.to_string(),
            r#"<meta property="og:site_name" content="MiniDraft">"#.to_string(),
            r#"<meta property="og:locale" content="th_TH">"#.to_string(),
            format!(r#"<meta property="og:url" content="{url}">"#),
            format!(r#"<meta property="og:title" content="{title}">"#),
            format!(r#"<meta property="og:description" content="{description}">"#),
            format!(r#"<meta property="og:image" content="{}">"#, esc(&format!("{SITE}{}", l.image))),
            r#"<meta name="twitter:card" content="summary">"#.to_string(),
        ]);
    }
    if let Some(s) = l.startup_href {
        head.push(format!(r#"<script src="{}"></script>"#, esc(s)));
    }
    head.push(format!(r#"<link rel="stylesheet" href="{}">"#, esc(l.css_href)));
    if !l.graph.is_empty() {
        head.push(json_ld(l.graph));
    }
    let content = format!(
        concat!(
            r#"<div id="prerender"><main class="wrap">"#,
            "\n{}\n",
            r#"</main><nav class="seo-dock" aria-label="เมนูหลัก">"#,
            r#"<a href="/">แข่งขัน</a><a href="/rank">แร้งก์</a><a href="/practice">บอท</a>"#,
            r#"<a href="/analytics">วิเคราะห์</a><a href="/room">ดวล</a><a href="/tier" aria-current="page">Tier</a>"#,
            "</nav></div>\n"
        ),
        l.body
    );
    let stripped = HOME_TAGS.replace_all(shell, "");
    let (before, after) = match stripped.find("</head>") {
        Some(i) => (&stripped[..i], &stripped[i + "</head>".len()..]),
        None => (&stripped[..], ""),
    };
    let tags = head.join("\n    ");
    let after = after.replacen(ROOT, &format!("{content}{ROOT}"), 1);
    format!("{before}  {tags}\n  </head>{after}").into_bytes()
}

fn avatar(hero: &HeroFacts, size: u32, lazy: bool) -> String {
    let loading = if lazy { r#" loading="lazy""# } else { "" };
    format!(
        r#"<img src="{}" alt="{}" width="{size}" height="{size}"{loading}>"#,
        esc(&quote(&hero.avatar)),
        esc(&hero.name)
    )
}

fn lanes(hero: &HeroFacts) -> String {
    hero.lanes.iter().map(|l| lane_th(l)).collect::<Vec<_>>().join(" / ")
}

fn lane_tiers(hero: &HeroFacts) -> String {
    hero.lane_tiers
        .iter()
        .map(|(lane, tier)| {
            let t = match tier {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            format!("{} Tier {}", lane_th(lane), esc(&t))
        })
        .collect::<Vec<_>>()
        .join(" · ")
}

fn pairings(data: &SeoData, rows: &[Pairing], empty: &str) -> String {
    if rows.is_empty() {
        return format!(r#"<p class="empty">{}</p>"#, esc(empty));
    }
    let items: String = rows
        .iter()
        .map(|row| {
            let other = &data.heroes[&row.hero];
            let show_ban = row.is_ban_counter() && row.ban_lift.is_some();
            let rate = if show_ban {
                format!(r#"<span class="rate"><b>โปรแบนหนี</b><small>เจอกัน {} เกม</small></span>"#, row.games)
            } else {
                format!(
                    r#"<span class="rate"><b>{}%</b><small>ชนะ {} จาก {} เกม</small></span>"#,
                    py_fixed(row.win_pct(), 0),
                    row.wins,
                    row.games
                )
            };
            let visible_reasons: Vec<ReasonCode> =
                row.reasons.iter().copied().filter(|c| !(show_ban && *c == ReasonCode::ProBanCounter)).collect();
            let reason_text = format_reasons_th(&visible_reasons);
            let sub = if reason_text.is_empty() {
                lanes(other)
            } else {
                format!("{} · {}", lanes(other), esc(&reason_text))
            };
            format!(
                r#"<li><a href="{}">{}<span class="who"><b>{}</b><small>{sub}</small></span>{rate}</a></li>"#,
                counter_path(other),
                avatar(other, 48, true),
                esc(&other.name),
            )
        })
        .collect();
    format!(r#"<ol class="rows">{items}</ol>"#)
}

/// "ahead" / "even" / "behind" for a 1v1 margin.
pub fn duel_verdict(margin: f64) -> &'static str {
    if margin >= EDGE {
        "ahead"
    } else if margin <= -EDGE {
        "behind"
    } else {
        "even"
    }
}

fn verdict_cell(margin: f64) -> &'static str {
    match duel_verdict(margin) {
        "ahead" => r#"<td class="good">ได้เปรียบ</td>"#,
        "behind" => r#"<td class="bad">เสียเปรียบ</td>"#,
        _ => "<td>สูสี</td>",
    }
}

fn duels(data: &SeoData, hero: &HeroFacts) -> String {
    if hero.duels.is_empty() {
        return String::new();
    }
    let rows: String = hero
        .duels
        .iter()
        .map(|d| {
            let cells: String = d.margins.iter().map(|m| verdict_cell(*m)).collect();
            let reason_text = format_reasons_th(&d.reasons);
            let reason_row = if reason_text.is_empty() {
                String::new()
            } else {
                format!(r#"<tr class="duel-reason"><td colspan="4">{}</td></tr>"#, esc(&reason_text))
            };
            format!(
                r#"<tr><th scope="row"><a href="{}">{}</a></th>{cells}</tr>{reason_row}"#,
                counter_path(&data.heroes[&d.opponent]),
                esc(&d.opponent)
            )
        })
        .collect();
    let name = esc(&hero.name);
    format!(
        concat!(
            "<section><h2>{name} ดวล 1v1 กับคู่เลนเดียวกัน</h2>",
            "<p>ผลจำลองจากสเตตัสและสกิล ไม่ใช่สถิติจากเกมจริง เกมจริงยังขึ้นกับฝีมือ ไอเทม และเพื่อนร่วมทีม</p>",
            r#"<table><thead><tr><th scope="col">{name} เจอ</th><th scope="col">Lv.4</th><th scope="col">Lv.10</th>"#,
            r#"<th scope="col">Lv.15</th></tr></thead><tbody>{rows}</tbody></table></section>"#
        ),
        name = name,
        rows = rows
    )
}

fn hero_links(data: &SeoData, names: &[String]) -> String {
    names
        .iter()
        .map(|n| format!(r#"<a href="{}">{}</a>"#, counter_path(&data.heroes[n]), esc(n)))
        .collect::<Vec<_>>()
        .join(", ")
}

fn items(data: &SeoData, hero: &HeroFacts) -> String {
    let name = esc(&hero.name);
    let block = |title: String, tips: &[ItemTip], lead: &str| -> String {
        if tips.is_empty() {
            return String::new();
        }
        let rows: String = tips
            .iter()
            .map(|t| {
                format!(
                    "<li><b>{}</b><span>{}</span><small>{lead} {}</small></li>",
                    esc(&t.item),
                    esc(&t.reason),
                    hero_links(data, &t.heroes)
                )
            })
            .collect();
        format!(r#"<h3>{title}</h3><ul class="items">{rows}</ul>"#)
    };
    let blocks = block(format!("ไอเทมที่ใช้แก้ {name}"), &hero.items_against, "เหมาะกับ")
        + &block(format!("ไอเทมที่ {name} ใช้แก้คู่ที่เสียเปรียบ"), &hero.items_for, "ใช้ตอนเจอ");
    if blocks.is_empty() {
        return String::new();
    }
    format!("<section><h2>ไอเทมแก้ทาง</h2><p>ไอเทมที่พลิกผลดวลจำลองที่ Lv.15 จากแพ้เป็นชนะ</p>{blocks}</section>")
}

fn stat(label: &str, value: &str) -> String {
    format!("<div><dt>{label}</dt><dd>{value}</dd></div>")
}

pub fn render_counter(shell: &str, data: &SeoData, hero: &HeroFacts, css_href: &str) -> Vec<u8> {
    let name = esc(&hero.name);
    let path = counter_path(hero);
    let title = format!("{} แพ้ทางใคร? ตัวแก้ทาง RoV จากเกมโปรลีก | MiniDraft", hero.name);
    let description = if hero.counters.is_empty() {
        format!("{} ใน RoV: ตำแหน่ง {} ผลดวลจำลองกับคู่เลนเดียวกันและสถิติจากเกมโปรลีก {}", hero.name, lanes(hero), span(data))
    } else {
        let top = hero
            .counters
            .iter()
            .take(3)
            .map(|p| {
                if p.is_ban_counter() && p.ban_lift.is_some() {
                    format!("{} (โปรแบนหนี)", p.hero)
                } else {
                    format!("{} (ชนะ {} จาก {} เกม)", p.hero, p.wins, p.games)
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!("ตัวแก้ทาง {n} ใน RoV: {top} พร้อมตัวที่ {n} ชนะทาง คู่หูที่เข้ากัน และไอเทมแก้ทาง", n = hero.name)
    };
    let other = OTHER_NAMES.iter().find(|(n, _)| *n == hero.name).map(|(_, o)| *o);
    let other_name = other.map(|o| format!(" · ชื่ออื่น {}", esc(o))).unwrap_or_default();
    let win = hero.win_pct().map_or_else(|| "–".to_string(), |w| format!("{}%", py_fixed(w, 1)));
    let few = format!("ยังไม่มีตัวที่ชนะเกินครึ่งและมีข้อมูลครบ {MIN_GAMES} เกม");
    let body = format!(
        "<p class=\"crumbs\"><a href=\"/tier\">← กลับ Tier List</a> / {name}</p>\n\
<section class=\"hero\">{av}<div><h1>{name} แพ้ทางใคร</h1>\n\
<p>{lt}{other_name}</p></div></section>\n\
<dl class=\"stats\">{s1}{s2}{s3}{s4}</dl>\n\
<p class=\"note\">{src}</p>\n\
<div class=\"cols\">\n\
<section><h2>ตัวแก้ทาง {name}</h2><p>ผลของทีมที่มีฮีโร่เหล่านี้ ในเกมที่เจอ {name}</p>{p1}</section>\n\
<section><h2>{name} ชนะทางใคร</h2><p>ผลของทีมที่มี {name} ในเกมที่เจอฮีโร่เหล่านี้</p>{p2}</section>\n\
<section><h2>คู่หูของ {name}</h2><p>ผลของทีมที่มี {name} คู่กับฮีโร่เหล่านี้</p>{p3}</section>\n\
</div>\n\
{duels}\n\
{items}",
        av = avatar(hero, 96, false),
        lt = lane_tiers(hero),
        s1 = stat("Win Rate", &win),
        s2 = stat("Pick", &format!("{}%", py_fixed(hero.pick_pct, 1))),
        s3 = stat("Ban", &format!("{}%", py_fixed(hero.ban_pct, 1))),
        s4 = stat("เกมที่หยิบ", &commas(hero.picks)),
        src = source_line(data),
        p1 = pairings(data, &hero.counters, &few),
        p2 = pairings(data, &hero.strong_against, &few),
        p3 = pairings(data, &hero.allies, &few),
        duels = duels(data, hero),
        items = items(data, hero),
    );
    let mut page = json!({
        "@type": "WebPage", "name": title, "description": description, "url": format!("{SITE}{path}"),
        "inLanguage": "th",
    });
    if let Some(u) = data.updated {
        page["dateModified"] = json!(u.format("%Y-%m-%d").to_string());
    }
    let crumbs = breadcrumbs(&[("MiniDraft", "/"), ("Tier List", "/tier"), (&hero.name, &path)]);
    let image = quote(&hero.card);
    layout(
        shell,
        Layout {
            title: &title,
            description: &description,
            path: Some(&path),
            body: &body,
            css_href,
            image: &image,
            index: hero.indexable,
            graph: vec![page, crumbs],
            startup_href: None,
        },
    )
}

/// Mode switcher tabs shared by `/tier` and `/meta` SEO prerenders and mirrored in `TierListView.tsx`.
pub const TIER_MODE_TABS: &[(&str, &str)] = &[("pro", "Pro Meta"), ("custom", "จัดเอง")];

fn tier_mode_switch(pro_href: &str) -> String {
    let links: String = TIER_MODE_TABS
        .iter()
        .map(|&(id, label)| {
            if id == "pro" {
                format!(r#"<a href="{pro_href}" aria-current="page">{label}</a>"#)
            } else {
                format!(r#"<a href="/tier">{label}</a>"#)
            }
        })
        .collect();
    format!(r#"<nav class="mode-switch" aria-label="โหมด Tier List">{links}</nav>"#)
}

pub fn render_tier_list(shell: &str, data: &SeoData, css_href: &str, startup_href: &str) -> Vec<u8> {
    let mut heroes: Vec<&HeroFacts> = data.heroes.values().collect();
    heroes.sort_by(|a, b| a.name.cmp(&b.name));
    let mut rows = String::new();
    for tier in TIERS {
        let cells: String = heroes
            .iter()
            .filter(|h| h.tier == tier)
            .map(|h| {
                format!(
                    r#"<li><a href="{}">{}<span>{}</span></a></li>"#,
                    counter_path(h),
                    avatar(h, 56, true),
                    esc(&h.name)
                )
            })
            .collect();
        if !cells.is_empty() {
            rows.push_str(&format!(r#"<div class="tier"><h2>{tier}</h2><ul class="grid">{cells}</ul></div>"#));
        }
    }
    let title = "Tier List RoV จากเกมโปรลีก | MiniDraft";
    let description = format!(
        "Tier List ฮีโร่ RoV ครบ {} ตัว ทั้งออฟเลน ป่า กลาง แครี่ โรมมิ่ง กดที่ฮีโร่เพื่อดูตัวแก้ทาง ตัวที่ชนะทาง และคู่หูจากเกมโปรลีก",
        heroes.len()
    );
    let switch = tier_mode_switch("/tier");
    let body = format!(
        "<div class=\"tier-head\"><h1 id=\"tier-preview-title\">สำรวจเมต้าโปร</h1>{switch}</div>\n\
<div class=\"tier-resume\">\n  <progress aria-labelledby=\"tier-preview-title\"></progress>\n</div>\n\
<div class=\"tier-pro-preview\">\n\
<p>กดที่ฮีโร่เพื่อดูตัวแก้ทาง</p>\n\
{rows}\n\
</div>"
    );
    let mut listed: Vec<&HeroFacts> = data.heroes.values().filter(|h| h.indexable).collect();
    let tier_idx = |h: &HeroFacts| TIERS.iter().position(|t| *t == h.tier).unwrap_or(TIERS.len());
    listed.sort_by(|a, b| tier_idx(a).cmp(&tier_idx(b)).then(a.name.cmp(&b.name)));
    let mut page = json!({"@type": "CollectionPage", "name": title, "url": format!("{SITE}/tier"), "inLanguage": "th"});
    if let Some(u) = data.updated {
        page["dateModified"] = json!(u.format("%Y-%m-%d").to_string());
    }
    let elements: Vec<Value> = listed
        .iter()
        .enumerate()
        .map(|(i, h)| {
            json!({"@type": "ListItem", "position": i + 1, "name": h.name, "url": format!("{SITE}{}", counter_path(h))})
        })
        .collect();
    page["mainEntity"] = json!({"@type": "ItemList", "numberOfItems": listed.len(), "itemListElement": elements});
    layout(
        shell,
        Layout {
            title,
            description: &description,
            path: Some("/tier"),
            body: &body,
            css_href,
            image: "/logo.png",
            index: true,
            graph: vec![page, breadcrumbs(&[("MiniDraft", "/"), ("Tier List", "/tier")])],
            startup_href: Some(startup_href),
        },
    )
}

pub fn render_meta_explorer(shell: &str, data: &SeoData, css_href: &str, startup_href: &str) -> Vec<u8> {
    let mut heroes: Vec<&HeroFacts> = data.heroes.values().collect();
    heroes.sort_by(|a, b| b.pick_pct.total_cmp(&a.pick_pct).then_with(|| b.ban_pct.total_cmp(&a.ban_pct)));
    let mut rows = String::new();
    for h in heroes.iter().take(20) {
        let link = counter_path(h);
        let name = esc(&h.name);
        let wr = h.win_pct().map_or_else(|| "—".into(), |v| format!("{v:.1}%"));
        rows.push_str(&format!(
            r#"<tr><td><a href="{link}">{name}</a></td><td>{:.1}%</td><td>{:.1}%</td><td>{wr}</td></tr>"#,
            h.pick_pct, h.ban_pct
        ));
    }
    let title = "Pro Meta Explorer RoV — สถิติ Pick/Ban, คู่หู Synergy & Counter | MiniDraft";
    let description = format!(
        "สำรวจเมต้าโปรลีก RoV จาก {} เกม ({}–{}): กรองตามลีก RPL, GCS, AOG, INTL ดูคู่หู Synergy วินเรตสูง ตัว Flex และ Matchup เคาน์เตอร์",
        data.games, data.years.0, data.years.1
    );
    let switch = tier_mode_switch("/meta");
    let body = format!(
        r#"<div class="tier-head"><h1>สำรวจเมต้าโปร</h1>{switch}</div><p>{}</p><table><thead><tr><th>ฮีโร่</th><th>Pick</th><th>Ban</th><th>WR</th></tr></thead><tbody>{rows}</tbody></table>"#,
        esc(&description)
    );
    let page = json!({
        "@type": "WebPage",
        "name": title,
        "url": format!("{SITE}/meta"),
        "description": description,
    });
    layout(
        shell,
        Layout {
            title,
            description: &description,
            path: Some("/meta"),
            body: &body,
            css_href,
            image: "/logo.png",
            index: true,
            graph: vec![page, breadcrumbs(&[("MiniDraft", "/"), ("Pro Meta", "/meta")])],
            startup_href: Some(startup_href),
        },
    )
}

pub fn render_pro_pools(shell: &str, summary: &ProPoolsSummary, css_href: &str, startup_href: &str) -> Vec<u8> {
    let title = format!("Hero Pool นักแข่งโปร RoV {} — ค้นหาตามผู้เล่น ทีม 5 เลน และฮีโร่ | MiniDraft", summary.season);
    let description = format!(
        "สำรวจ Hero Pool นักแข่งโปรและทีมแข่ง RoV ปี {} จาก {} เกม ({} ทีม · {} ผู้เล่น) แยก 5 ตำแหน่ง พร้อมแบนที่คู่แข่งนิยมแบนใส่และนำเข้า Draft Board",
        summary.season, summary.total_games, summary.total_teams, summary.total_players
    );
    let mut team_rows = String::new();
    for team in &summary.top_teams {
        let wr = if team.games > 0 {
            format!("{:.1}%", (team.wins as f64 / team.games as f64) * 100.0)
        } else {
            "—".into()
        };
        team_rows.push_str(&format!(
            r#"<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{wr}</td></tr>"#,
            esc(&team.code),
            esc(&team.name),
            esc(&team.league),
            team.games,
        ));
    }
    let player_list = summary
        .sample_players
        .iter()
        .map(|p| format!("<li>{} ({} · {})</li>", esc(&p.name), esc(&p.latest_team), esc(&p.primary_lane)))
        .collect::<Vec<_>>()
        .join("");
    let switch = tier_mode_switch("/meta");
    let disclaimer = format!(
        "สถิติปี {} จาก {} เกม ยืนยันรายชื่อผู้เล่นและตำแหน่งรายเกมจากหน้าดราฟต์ถ่ายทอดสด ({} พูลยืนยันรายเกม, {} พูลอนุมาน, {} พูลแชร์เลน)",
        summary.season, summary.total_games, summary.verified_lanes, summary.inferred_lanes, summary.shared_lanes
    );
    let body = format!(
        r#"<div class="tier-head"><h1>Hero Pool นักแข่งโปร {}</h1>{switch}</div><p>{}</p><p>{}</p><table><thead><tr><th>ทีม</th><th>ชื่อเต็ม</th><th>ลีก</th><th>เกม</th><th>WR</th></tr></thead><tbody>{team_rows}</tbody></table><ul>{player_list}</ul>"#,
        summary.season,
        esc(&description),
        esc(&disclaimer),
    );
    let page = json!({
        "@type": "WebPage",
        "name": title,
        "url": format!("{SITE}/pro-pools"),
        "description": description,
    });
    layout(
        shell,
        Layout {
            title: &title,
            description: &description,
            path: Some("/pro-pools"),
            body: &body,
            css_href,
            image: "/logo.png",
            index: true,
            graph: vec![
                page,
                breadcrumbs(&[("MiniDraft", "/"), ("Pro Meta", "/meta"), ("Pro Hero Pools", "/pro-pools")]),
            ],
            startup_href: Some(startup_href),
        },
    )
}

pub fn render_not_found(shell: &str, css_href: &str) -> Vec<u8> {
    let body = r#"<h1>ไม่พบฮีโร่นี้</h1><p>ลองเลือกฮีโร่จาก Tier List</p><p><a href="/tier">ดูฮีโร่ทั้งหมด</a></p>"#;
    layout(
        shell,
        Layout {
            title: "ไม่พบฮีโร่นี้ | MiniDraft",
            description: "ไม่พบหน้าฮีโร่นี้",
            path: None,
            body,
            css_href,
            image: "/logo.png",
            index: false,
            graph: vec![],
            startup_href: None,
        },
    )
}

/// Only pages Google may index: a noindex hero page joins once its data passes the threshold.
pub fn render_sitemap(data: &SeoData) -> Vec<u8> {
    render_sitemap_with_pro_pools(data, None)
}

pub fn render_sitemap_with_pro_pools(data: &SeoData, pro_pools_lastmod: Option<&str>) -> Vec<u8> {
    let lastmod = data.updated.map(|u| format!("<lastmod>{}</lastmod>", u.format("%Y-%m-%d"))).unwrap_or_default();
    let mut urls = vec![
        format!("<url><loc>{SITE}/</loc></url>"),
        format!("<url><loc>{SITE}/privacy</loc></url>"),
        format!("<url><loc>{SITE}/tier</loc>{lastmod}</url>"),
        format!("<url><loc>{SITE}/meta</loc>{lastmod}</url>"),
    ];
    if let Some(pp_date) = pro_pools_lastmod {
        let pp_tag = if pp_date.is_empty() { String::new() } else { format!("<lastmod>{}</lastmod>", esc(pp_date)) };
        urls.push(format!("<url><loc>{SITE}/pro-pools</loc>{pp_tag}</url>"));
    }
    urls.extend(
        data.heroes
            .values()
            .filter(|h| h.indexable)
            .map(|h| format!("<url><loc>{SITE}{}</loc>{lastmod}</url>", counter_path(h))),
    );
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n{}\n</urlset>\n",
        urls.join("\n")
    )
    .into_bytes()
}
