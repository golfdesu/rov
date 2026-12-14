import json

import pandas as pd

from src.backend.config import config


def test_heroes_130_completeness():
    assert config.paths.heroes_json_path.exists()
    assert config.paths.heroes_csv_path.exists()

    with open(config.paths.heroes_json_path, "r", encoding="utf-8") as f:
        heroes = json.load(f)

    assert len(heroes) == 130
    names = {h["name"] for h in heroes}
    for must_have in [
        "Evita",
        "Tamyn",
        "Flowborn (Marksman)",
        "Flowborn (Mage)",
        "Dyadia",
        "Goverra",
        "Heino",
        "Billow",
    ]:
        assert must_have in names, f"Missing hero: {must_have}"

    for h in heroes:
        assert len(h.get("skills", [])) >= 4, f"Hero {h['name']} has < 4 skills"


def test_matches_draft_integrity():
    import re

    assert config.paths.matches_json_path.exists()
    with open(config.paths.matches_json_path, "r", encoding="utf-8") as f:
        matches = json.load(f)

    assert len(matches) >= 4000
    heroes_df = pd.read_csv(config.paths.heroes_csv_path)
    valid_names = set(heroes_df["name"].tolist())
    duration_re = re.compile(r"^(\d{1,2}):(\d{2})$")

    for g in matches:
        assert len(g["blue_picks"]) == 5
        assert len(g["red_picks"]) == 5
        assert 1 <= len(g["blue_bans"]) <= 4
        assert 1 <= len(g["red_bans"]) <= 4
        assert g.get("blue_win") in (0, 1)
        raw_len = str(g.get("length", "") or "").strip()
        m = duration_re.match(raw_len)
        assert m, f"Invalid game duration {raw_len!r} in {g.get('series_id')} G{g.get('game_number')}"
        mins, secs = int(m.group(1)), int(m.group(2))
        assert mins > 0 and 0 <= secs < 60, (
            f"Out-of-range duration {raw_len!r} in {g.get('series_id')} G{g.get('game_number')}"
        )
        for h in g["blue_picks"] + g["red_picks"] + g["blue_bans"] + g["red_bans"]:
            if h:
                assert h in valid_names, f"Unmapped hero in match data: {h}"


def test_items_catalog():
    assert config.paths.items_json_path.exists()
    with open(config.paths.items_json_path, "r", encoding="utf-8") as f:
        catalog = json.load(f)

    items = catalog["items"]
    assert catalog["count"] == len(items) >= 100
    assert len({i["slug"] for i in items}) == len(items), "Duplicate item slugs"
    assert sum(1 for i in items if i["tier"] == 3) >= 50

    units = catalog["stat_units"]
    for i in items:
        for key, value in i["stats"].items():
            assert key in units, f"{i['name']}: unknown stat {key}"
            assert value > 0, f"{i['name']}: non-positive {key}"

    by_name = {i["name"]: i for i in items}
    assert by_name["Fenrir's Tooth"]["stats"]["attack_damage"] == 180
    assert by_name["Boots of Speed"]["stats"]["movement_speed"] == 30

    # Patch-note overrides (data/items_overrides.json) must be applied on top of rovmeta
    assert by_name["Stealth Bracer"]["patch"] == "Beta 55"
    assert by_name["Light Shield"]["stats"]["max_hp"] == 1000
    assert by_name["Mail of Pain"]["stats"] == {"armor": 300, "attack_damage": 50, "max_hp": 700}
    carano = by_name.get("Carano's Pledge") or by_name.get("Carano's Vow")
    assert carano["stats"] == {"ability_power": 180, "magic_life_steal": 12, "movement_speed_pct": 5}

    # Verify all item icons are bundled locally in src/frontend/public/items/
    items_dir = config.paths.base_dir / "src" / "frontend" / "public" / "items"
    assert items_dir.is_dir(), "src/frontend/public/items directory is missing"
    for i in items:
        icon_url = i.get("icon_url")
        assert icon_url and icon_url.startswith("/items/"), f"{i['name']}: invalid icon_url {icon_url}"
        icon_file = config.paths.base_dir / "src" / "frontend" / "public" / icon_url.lstrip("/")
        assert icon_file.exists(), f"{i['name']}: missing local item icon file {icon_file}"


def test_hero_patch_history():
    assert config.paths.hero_patch_history_path.exists()
    with open(config.paths.hero_patch_history_path, "r", encoding="utf-8") as f:
        history = json.load(f)

    changes = history.get("changes", [])
    assert len(changes) >= 300
    assert history.get("heroes", 0) >= 90

    import re

    cjk_re = re.compile(r"[一-鿿]")
    for c in changes:
        for field in ("hero", "skill", "field", "before", "after"):
            val = c.get(field)
            assert not (val and cjk_re.search(val)), f"Untranslated CJK in {c['hero']} {c['skill']} {field}: {val}"


def test_hero_level_stats():
    assert config.paths.hero_level_stats_json_path.exists()
    assert config.paths.hero_level_stats_csv_path.exists()

    with open(config.paths.hero_level_stats_json_path, "r", encoding="utf-8") as f:
        stats_data = json.load(f)

    heroes_dict = stats_data.get("heroes", {})
    assert len(heroes_dict) == 130, f"Expected 130 heroes, got {len(heroes_dict)}"
    assert stats_data.get("levels_count") == 15

    df = pd.read_csv(config.paths.hero_level_stats_csv_path)
    assert len(df) == 130 * 15 == 1950

    measured_count = sum(1 for d in heroes_dict.values() if d.get("growth_source") == "measured_lv15")
    assert measured_count == 130, f"Expected 130 measured Lv15 heroes, got {measured_count}"
    assert heroes_dict["Skud"]["levels"]["15"]["hp"] == 8856

    for name, data in heroes_dict.items():
        assert "base_stats" in data
        assert "growth_rates" in data
        levels = data["levels"]
        assert len(levels) == 15

        lv1 = levels["1"]
        lv15 = levels["15"]
        assert 2000 <= lv1["hp"] <= 5000, f"{name}: invalid Lv.1 HP {lv1['hp']}"
        assert lv15["hp"] > lv1["hp"], f"{name}: Lv.15 HP {lv15['hp']} not > Lv.1 HP {lv1['hp']}"
        assert lv15["armor"] > lv1["armor"], f"{name}: Armor does not scale"
        assert lv15["attack_damage"] > lv1["attack_damage"], f"{name}: AD does not scale"
        assert lv1["movement_speed"] >= 340, f"{name}: Speed too low"


def test_hero_base_stats_match_ingame_status():
    root = config.paths.heroes_json_path.parent
    status = json.loads((root / "hero_status_lv1.json").read_text(encoding="utf-8"))["heroes"]
    heroes = json.loads(config.paths.heroes_json_path.read_text(encoding="utf-8"))
    levels = json.loads(config.paths.hero_level_stats_json_path.read_text(encoding="utf-8"))["heroes"]
    assert len(status) == 130

    for h in heroes:
        s = status[h["name"]]
        assert h["attack_range"] in ("Melee", "Ranged"), f"{h['name']}: attack_range {h['attack_range']!r}"
        assert h["attack_range"] == s["attack_range"]
        assert 0 < h["base_stats"]["magic_defense"] <= 200, f"{h['name']}: magic_defense out of range"
        assert levels[h["name"]]["primary_class"] == h["primary_role"], f"{h['name']}: growth class mismatch"
        lv1 = levels[h["name"]]["levels"]["1"]
        assert lv1["hp"] == s["hp"] and lv1["armor"] == s["armor"], h["name"]
        assert lv1["attack_damage"] == s["attack_damage"] and lv1["magic_defense"] == s["magic_defense"], h["name"]
        assert lv1["movement_speed"] == s["movement_speed"], h["name"]

    status_lv15 = json.loads((root / "hero_status_lv15.json").read_text(encoding="utf-8"))["heroes"]
    assert len(status_lv15) == 130, f"Expected 130 measured Lv.15 heroes, got {len(status_lv15)}"
    for name, s in status_lv15.items():
        assert levels[name].get("growth_source") == "measured_lv15", f"{name}: not measured_lv15"
        lv15 = levels[name]["levels"]["15"]
        for key in ("hp", "attack_damage", "armor", "magic_defense", "movement_speed"):
            assert lv15[key] == s[key], f"{name}: Lv.15 {key} {lv15[key]} != in-game {s[key]}"


def test_arcana_catalog():
    assert config.paths.arcana_json_path.exists()
    with open(config.paths.arcana_json_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    arcana = data.get("arcana", [])
    assert len(arcana) == 30
    assert data.get("count") == 30

    colors = {a["color"] for a in arcana}
    assert colors == {"Red", "Purple", "Green"}

    for a in arcana:
        assert a["tier"] == 3
        assert len(a["stats"]) >= 1
        for stat_name, stat_val in a["stats"].items():
            assert stat_val > 0, f"{a['name']}: non-positive {stat_name}"


def test_enchantments_catalog():
    assert config.paths.enchantments_json_path.exists()
    with open(config.paths.enchantments_json_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    enchantments = data.get("enchantments", [])
    assert len(enchantments) >= 25
    factions = {e["faction"] for e in enchantments}
    assert "Veda" in factions
    assert "Lokheim" in factions
    assert "Afata" in factions
    assert "Origin Alliance" in factions or "League of Humans" in factions

    for e in enchantments:
        assert e["name"]
        assert len(e["description"]) >= 10


def test_hero_skills_catalog():
    assert config.paths.hero_skills_json_path.exists()
    with open(config.paths.hero_skills_json_path, "r", encoding="utf-8") as f:
        catalog = json.load(f)

    assert catalog.get("hero_count") == 130
    assert catalog.get("total_skills") >= 520
    heroes = catalog.get("heroes", {})
    assert len(heroes) == 130

    valid_damage_types = {"physical", "magic", "true", "none"}

    for name, skills in heroes.items():
        assert len(skills) >= 4, f"{name}: expected >= 4 skills, got {len(skills)}"
        slots = [s["slot"] for s in skills]
        assert "Passive" in slots, f"{name}: missing Passive skill slot"
        assert "Ultimate" in slots, f"{name}: missing Ultimate skill slot"

        for s in skills:
            assert s["name"], f"{name}: skill missing name"
            assert s["slot"], f"{name}: skill missing slot"
            assert s["damage_type"] in valid_damage_types, f"{name} {s['name']}: invalid damage_type {s['damage_type']}"
            assert isinstance(s["cooldown"], list), f"{name} {s['name']}: cooldown must be a list"
            assert isinstance(s["mana_cost"], list), f"{name} {s['name']}: mana_cost must be a list"
            assert isinstance(s["base_damage"], list), f"{name} {s['name']}: base_damage must be a list"
            assert isinstance(s["scaling"], dict), f"{name} {s['name']}: scaling must be a dict"
            icon_url = s.get("icon_url")
            assert icon_url and icon_url.startswith("/skills/"), f"{name} {s['name']}: invalid icon_url {icon_url}"
            icon_file = config.paths.base_dir / "src" / "frontend" / "public" / icon_url.lstrip("/")
            assert icon_file.exists(), f"{name} {s['name']}: missing icon file {icon_file}"


def test_latest_patch_alignments():
    """Verify hero skills and enchantments match latest Beta 55 & 10.15 Hotfix."""
    with open(config.paths.hero_skills_json_path, "r", encoding="utf-8") as f:
        catalog = json.load(f)
    heroes = catalog["heroes"]

    # Preyta Rework
    preyta_skills = {s["slot"]: s for s in heroes["Preyta"]}
    assert preyta_skills["Passive"]["name"] == "Toxic Mutation"
    assert preyta_skills["Skill 1"]["name"] == "Plague Enchanting"
    assert preyta_skills["Skill 2"]["name"] == "Putrid Virus"
    assert preyta_skills["Ultimate"]["name"] == "Lethal Pathogen"
    assert preyta_skills["Ultimate"]["base_damage"] == [400, 600, 800]

    # Dirak Skill 4 Genesis Blast Split
    dirak_skills = {s["slot"]: s for s in heroes["Dirak"]}
    assert len(heroes["Dirak"]) == 5
    assert "Skill 4" in dirak_skills
    assert dirak_skills["Skill 4"]["name"] == "Genesis Blast"
    assert dirak_skills["Skill 4"]["base_damage"] == [500, 750, 1000]
    assert dirak_skills["Skill 2"]["cooldown"] == [10.0, 9.6, 9.2, 8.8, 8.4, 8.0]

    # Wukong
    wukong_passive = next(s for s in heroes["Wukong"] if s["slot"] == "Passive")
    assert wukong_passive["base_damage"] == [450]
    assert wukong_passive["scaling"]["ad_pct"] == 100.0

    # Raz
    raz_s1 = next(s for s in heroes["Raz"] if s["slot"] == "Skill 1")
    assert raz_s1["cooldown"] == [8.0, 7.7, 7.4, 7.1, 6.8, 6.5]

    # Astrid (Patch 2026-10-30 Nerf)
    astrid_skills = {s["slot"]: s for s in heroes["Astrid"]}
    assert astrid_skills["Passive"]["name"] == "Martial Soul"
    assert astrid_skills["Skill 1"]["name"] == "Spin Slash"
    assert astrid_skills["Skill 1"]["base_damage"] == [275, 330, 385, 440, 495, 550]
    assert astrid_skills["Skill 1"]["cooldown"] == [8.0, 8.0, 8.0, 8.0, 8.0, 8.0]
    assert astrid_skills["Skill 2"]["name"] == "Fearless Charge"
    assert astrid_skills["Skill 2"]["base_damage"] == [230, 276, 322, 368, 414, 460]
    assert astrid_skills["Skill 2"]["cooldown"] == [8.5, 8.2, 7.9, 7.6, 7.3, 7.0]
    assert astrid_skills["Ultimate"]["name"] == "Dire Blow"
    assert astrid_skills["Ultimate"]["base_damage"] == [200, 250, 300]
    assert astrid_skills["Ultimate"]["cooldown"] == [50.0, 45.0, 40.0]

    # Patch 2026-10-30 Validations
    evita_s1 = next(s for s in heroes["Evita"] if s["slot"] == "Skill 1")
    assert evita_s1["base_damage"] == [300, 360, 420, 480, 540, 600]
    assert evita_s1["scaling"]["ap_pct"] == 60.0

    erin_s1 = next(s for s in heroes["Erin"] if s["slot"] == "Skill 1")
    assert erin_s1["base_damage"] == [450, 540, 630, 720, 810, 900]
    assert erin_s1["scaling"]["ap_pct"] == 105.0

    xeniel_s1 = next(s for s in heroes["Xeniel"] if s["slot"] == "Skill 1")
    assert xeniel_s1["base_damage"] == [500, 600, 700, 800, 900, 1000]
    assert xeniel_s1["scaling"]["ap_pct"] == 50.0

    tamyn_passive = next(s for s in heroes["Tamyn"] if s["slot"] == "Passive")
    assert tamyn_passive["base_damage"] == [182]
    assert tamyn_passive["scaling"]["bonus_ad_pct"] == 28.0

    hayate_s1 = next(s for s in heroes["Hayate"] if s["slot"] == "Skill 1")
    assert hayate_s1["base_damage"] == [110, 132, 154, 176, 198, 220]
    assert hayate_s1["scaling"]["ad_pct"] == 18.0

    keera_s2 = next(s for s in heroes["Keera"] if s["slot"] == "Skill 2")
    assert keera_s2["base_damage"] == [400, 480, 560, 640, 720, 800]
    assert keera_s2["scaling"]["ap_pct"] == 80.0

    # Enchantments Beta 55
    with open(config.paths.enchantments_json_path, "r", encoding="utf-8") as f:
        ench_data = json.load(f)
    ench_names = {e["name"] for e in ench_data["enchantments"]} | {
        e.get("alias") for e in ench_data["enchantments"] if "alias" in e
    }
    assert "Turf Dominance" in ench_names
    assert "Vital Aid" in ench_names
    assert len(ench_data["enchantments"]) == 33


def test_true_pick_order_matches_liquipedia():
    path = config.paths.data_dir / "true_pick_order.json"
    assert path.exists()
    with open(path, "r", encoding="utf-8") as f:
        true_games = json.load(f)["games"]
    with open(config.paths.matches_json_path, "r", encoding="utf-8") as f:
        matches = {(g["series_id"], g["game_number"]): g for g in json.load(f)}

    assert len(true_games) >= 1810
    seen = set()
    for t in true_games:
        key = (t["series_id"], t["game_number"])
        assert key not in seen, f"Duplicate true-order game: {key}"
        seen.add(key)
        assert key in matches, f"True-order game not in matches_draft_full.json: {key}"
        g = matches[key]
        assert (t["blue_team"], t["red_team"]) == (g["blue_team"], g["red_team"]), key
        assert len(t["blue_picks"]) == 5 and len(t["red_picks"]) == 5, key
        assert sorted(t["blue_picks"]) == sorted(g["blue_picks"]), f"Blue pick set mismatch: {key}"
        assert sorted(t["red_picks"]) == sorted(g["red_picks"]), f"Red pick set mismatch: {key}"
        assert t["source"] in {"screenshot", "manual"}, key
        if t["source"] == "screenshot":
            shot_rel = str(t.get("screenshot") or "").strip()
            assert shot_rel, f"Empty screenshot path for {key}"
            assert (config.paths.data_dir / "draft_screenshots" / shot_rel).is_file() or not (
                config.paths.data_dir / "draft_screenshots"
            ).exists(), f"Missing screenshot for {key}"


def test_screenshots_manifest_integrity():
    manifest_path = config.paths.data_dir / "screenshots_manifest.json"
    assert manifest_path.exists(), "Missing data/screenshots_manifest.json"

    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    assert "summary" in manifest
    assert "hero_skills" in manifest
    assert "hero_statuses" in manifest
    assert "items" in manifest

    summary = manifest["summary"]
    assert summary["total_heroes"] == 130
    assert summary["total_hero_skill_screenshots"] >= 560
    assert summary["total_hero_status_screenshots"] >= 260
    assert summary["total_items"] == 114
    assert summary["total_item_screenshots"] >= 150

    # Verify hero skills entries have proper metadata and canonical ordering
    for hero, skills in manifest["hero_skills"].items():
        assert len(skills) >= 4, f"{hero} has fewer than 4 skill screenshots in manifest"
        assert skills[0]["slot"] == "Passive", f"{hero} first skill screenshot must be Passive"
        for s in skills:
            assert s["file"]
            assert s["relative_path"]
            assert s["slot"]
            assert s["skill_name"]

    assert [s["slot"] for s in manifest["hero_skills"]["Dirak"]] == [
        "Passive",
        "Skill 1",
        "Skill 2",
        "Ultimate",
        "Skill 4",
    ]
    assert manifest["hero_skills"]["Edras"][0]["form"] == "normal"

    # Verify hero status entries have valid variants (base, alt - 100% item/buff free)
    flowborn_statuses = [s["file"] for s in manifest["hero_statuses"]["Flowborn (Marksman)"]]
    assert flowborn_statuses == ["status_lv1.jpg", "status_lv15.jpg"]
    for hero, statuses in manifest["hero_statuses"].items():
        for st in statuses:
            assert st["variant"] in {"base", "alt"}, f"{hero} has invalid status variant: {st['variant']}"

    # Verify item entries have proper metadata and page index
    for item_name, items in manifest["items"].items():
        assert len(items) >= 1, f"Item {item_name} has no screenshot in manifest"
        for idx, it in enumerate(items, start=1):
            assert it["file"]
            assert it["relative_path"]
            assert it["item_name"]
            assert it["slug"]
            assert it["page"] == idx


def test_hero_tier_overrides_integrity():
    tier_overrides_path = getattr(
        config.paths, "hero_tier_overrides_path", config.paths.data_dir / "hero_tier_overrides.json"
    )
    assert tier_overrides_path.exists(), "hero_tier_overrides.json must exist"

    with open(tier_overrides_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    assert "overrides" in data
    overrides = data["overrides"]
    assert len(overrides) >= 10, "Expected at least 10 hand-maintained hero tier overrides"

    heroes_df = pd.read_csv(config.paths.heroes_csv_path)
    canonical_names = set(heroes_df["name"].tolist())
    valid_tiers = {"S+", "S", "A", "B", "C", "D"}

    for hero, info in overrides.items():
        assert hero in canonical_names, f"Override hero '{hero}' not in canonical 130-hero catalog"
        tier = info["tier"] if isinstance(info, dict) and "tier" in info else str(info)
        assert tier in valid_tiers, f"Hero '{hero}' has invalid tier '{tier}'"
        if isinstance(info, dict) and "reason" in info:
            assert len(info["reason"].strip()) > 0, f"Hero '{hero}' has empty override reason"


def test_dataset_metadata_freshness():
    from scripts.sync_metadata import DATA_DIR, sync_metadata

    metadata_path = DATA_DIR / "dataset_metadata.json"
    assert metadata_path.exists(), "data/dataset_metadata.json must exist"

    with open(metadata_path, "r", encoding="utf-8") as f:
        meta = json.load(f)

    assert meta["total_heroes"] == 130
    assert meta["total_matches"] >= 4300
    assert meta["training_matches"] >= 2700
    assert meta["true_order_pct"] > 50.0

    # Ensure sync_metadata in check mode succeeds without throwing SystemExit(1)
    fresh_metrics = sync_metadata(check=True, quiet=True)
    assert fresh_metrics["total_matches"] == meta["total_matches"]
    assert fresh_metrics["total_heroes"] == meta["total_heroes"]


def test_training_datasets_and_draft_stats_parity():
    with open(config.paths.matches_json_path, "r", encoding="utf-8") as f:
        archive = json.load(f)
    with open(config.paths.matches_training_path, "r", encoding="utf-8") as f:
        train = json.load(f)
    with open(config.paths.true_pick_order_path, "r", encoding="utf-8") as f:
        tpo_keys = {(g["series_id"], g["game_number"]) for g in json.load(f)["games"]}

    from datetime import date

    from src.ml.hero_releases import game_ordinal, load_hero_rework_ordinals

    assert len(train) >= 2700
    min_train_ord = date(2025, 8, 1).toordinal()
    for g in train:
        assert int(g["year"]) >= 2025, f"Legacy year in training set: {g.get('series_id')}"
        assert game_ordinal(g) >= min_train_ord, (
            f"Pre-2025-08-01 game in training set: {g.get('series_id')} ({g.get('date')})"
        )
        assert g.get("blue_win") in (0, 1)
        if int(g["year"]) >= 2026:
            assert g.get("is_true_order") is True, f"2026 game missing true order: {g.get('series_id')}"
            assert (g["series_id"], g["game_number"]) in tpo_keys

    heur_path = config.paths.data_dir / "matches_training_heuristic.json"
    if heur_path.exists():
        with open(heur_path, "r", encoding="utf-8") as f:
            heur = json.load(f)
        assert len(heur) >= 3400
        for g in heur:
            assert g.get("blue_win") in (0, 1)
            assert not g.get("is_true_order")

    stats_df = pd.read_csv(config.paths.hero_stats_csv_path)
    assert len(stats_df) == 130
    rework_ords = load_hero_rework_ordinals()
    pre_rework_picks = sum(
        1
        for g in archive
        for h in (*g.get("blue_picks", []), *g.get("red_picks", []))
        if h in rework_ords and game_ordinal(g) < rework_ords[h]
    )
    assert int(stats_df["picks"].sum()) == len(archive) * 10 - pre_rework_picks
