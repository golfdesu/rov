"""Combat lab (development only) and sample scrim analytics routes.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from src.backend import api
from src.backend.api import (
    HERO_FOLDER_ALIASES,
    _item_folder_aliases,
    _manifest_items_cache,
    _sample_analytics_limiter,
    require_development,
)
from src.backend.combat_calculator import Build, get_engine
from src.backend.sample_analytics import get_sample_analytics
from src.backend.schemas import (
    CombatCatalogResponse,
    CombatDuelRequest,
    CombatDuelResponse,
    CombatRuneRecommendationResponse,
    CombatStatsRequest,
    CombatStatsResponse,
)

router = APIRouter()


_combat_catalog_cache = None


@router.get("/combat/catalog", response_model=CombatCatalogResponse)
def combat_catalog(_guard: None = Depends(require_development)):
    global _combat_catalog_cache
    if _combat_catalog_cache is None:
        _combat_catalog_cache = get_engine().catalog()
    return _combat_catalog_cache


@router.post("/combat/stats", response_model=CombatStatsResponse)
def combat_stats(request: CombatStatsRequest, _guard: None = Depends(require_development)):
    engine = get_engine()
    try:
        build = Build(**request.build.model_dump())
        result = engine.build_stats(build)
        if request.target is not None:
            target = engine.build_stats(Build(**request.target.model_dump()))
            skills = engine.skill_damage(result, target, build)
            result["skills"] = skills
            result["basic_attack"] = engine.basic_attack(result, target)
            result["burst"] = round(engine.burst(build, target), 1)
            result["procs"] = engine._procs(result, build, target, skills=skills)
        return result
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/combat/duel", response_model=CombatDuelResponse)
def combat_duel(request: CombatDuelRequest, _guard: None = Depends(require_development)):
    try:
        scenario = request.scenario.model_dump() if request.scenario is not None else None
        return get_engine().duel(Build(**request.a.model_dump()), Build(**request.b.model_dump()), scenario=scenario)
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/combat/rune-recommendation", response_model=CombatRuneRecommendationResponse)
def get_rune_recommendation(
    my_hero: str = Query(..., description="My hero name"),
    enemy_hero: str = Query(..., description="Enemy hero name"),
    lane: Literal["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support"] = Query(
        "DS_Lane", description="Lane: DS_Lane, Jungle, Mid, Dragon_Lane, Roam"
    ),
    level: int = Query(2, ge=1, le=15, description="Hero level (1-15)"),
    _guard: None = Depends(require_development),
):
    try:
        return get_engine().recommend_matchup_runes(my_hero=my_hero, enemy_hero=enemy_hero, lane=lane, level=level)
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _natural_sort_key(file_path: Path):
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r"(\d+)", file_path.name)]


def _skill_sort_key(file_path: Path):
    stem = file_path.stem.lower()
    form_group = 1 if any(tag in stem for tag in ("_form2", "_fox", "_awakened")) else 0
    if stem.startswith("passive"):
        slot_rank = 0
    elif stem.startswith("skill1"):
        slot_rank = 1
    elif stem.startswith("skill2"):
        slot_rank = 2
    elif stem.startswith(("ultimate", "skill3")):
        slot_rank = 3
    elif stem.startswith("skill4"):
        slot_rank = 4
    elif stem.startswith("skill5"):
        slot_rank = 5
    else:
        slot_rank = 9
    variant_rank = 2 if "_v2" in stem else (1 if "_cannon" in stem else 0)
    return (form_group, slot_rank, variant_rank, _natural_sort_key(file_path))


@router.get("/combat/hero-screenshots/{hero}")
def get_hero_screenshots(hero: str, _guard: None = Depends(require_development)):
    # Security check: prevent directory traversal and drive-relative paths
    if not hero.strip() or hero.strip() == "." or ".." in hero or "/" in hero or "\\" in hero or ":" in hero:
        raise HTTPException(status_code=400, detail="Invalid hero name")

    folder_name = HERO_FOLDER_ALIASES.get(hero, hero)
    hero_dir = api.HEROES_DIR / folder_name
    actual_folder = folder_name
    if not hero_dir.is_dir() and (api.HEROES_DIR / hero).is_dir():
        hero_dir = api.HEROES_DIR / hero
        actual_folder = hero

    try:
        resolved_base = api.HEROES_DIR.resolve()
        resolved_target = hero_dir.resolve()
        if resolved_target.parent != resolved_base or not resolved_target.is_relative_to(resolved_base):
            raise HTTPException(status_code=400, detail="Invalid hero name")
    except (ValueError, RuntimeError):
        raise HTTPException(status_code=400, detail="Invalid hero name") from None

    if not hero_dir.is_dir():
        return {"hero": hero, "folder": actual_folder, "skill_screenshots": [], "status_screenshots": []}

    skill_dir = hero_dir / "skill"
    status_dir = hero_dir / "status"

    skill_files = []
    if skill_dir.is_dir():
        skill_files = [
            f"/heroes-media/{actual_folder}/skill/{f.name}"
            for f in sorted(
                [f for f in skill_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_skill_sort_key,
            )
        ]

    status_files = []
    if status_dir.is_dir():
        status_files = [
            f"/heroes-media/{actual_folder}/status/{f.name}"
            for f in sorted(
                [f for f in status_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_natural_sort_key,
            )
        ]

    return {
        "hero": hero,
        "folder": actual_folder,
        "skill_screenshots": skill_files,
        "status_screenshots": status_files,
    }


@router.get("/combat/item-screenshots/{item_name}")
def get_item_screenshots(item_name: str, _guard: None = Depends(require_development)):
    # Security check: prevent directory traversal and drive-relative paths
    if (
        not item_name.strip()
        or item_name.strip() == "."
        or ".." in item_name
        or "/" in item_name
        or "\\" in item_name
        or ":" in item_name
    ):
        raise HTTPException(status_code=400, detail="Invalid item name")

    item_aliases, item_aliases_lower = _item_folder_aliases()
    resolved_name = item_aliases.get(
        item_name,
        item_aliases_lower.get(item_name.lower(), item_name),
    )
    item_dir = api.ITEMS_DIR / resolved_name
    try:
        resolved_base = api.ITEMS_DIR.resolve()
        resolved_target = item_dir.resolve()
        if resolved_target.parent != resolved_base or not resolved_target.is_relative_to(resolved_base):
            raise HTTPException(status_code=400, detail="Invalid item name")
    except (ValueError, RuntimeError):
        raise HTTPException(status_code=400, detail="Invalid item name") from None

    pages_info = _manifest_items_cache.get(resolved_name, _manifest_items_cache.get(item_name, []))
    details = pages_info[0] if pages_info else None
    screenshots: list[str] = []
    if item_dir.is_dir():
        screenshots = [
            f"/items-media/{resolved_name}/{f.name}"
            for f in sorted(
                [f for f in item_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_natural_sort_key,
            )
        ]

    return {
        "item": item_name,
        "folder": resolved_name,
        "screenshots": screenshots,
        "details": details,
        "pages_info": pages_info,
    }


@lru_cache(maxsize=32)
def _sample_analytics_body(team: str, opponent: str, date_preset: str, period_mode: str, dataset: str) -> bytes:
    """Encode a sample analytics payload once. FastAPI re-encoding the ~0.5 MB dict took ~60 ms per request.

    The bytes are exactly what FastAPI would send for the dict (jsonable_encoder, then JSONResponse rendering).
    32 entries keep the cache under ~20 MB.
    """
    payload = get_sample_analytics(
        team=team,
        opponent=opponent,
        date_preset=date_preset,
        period_mode=period_mode,
        dataset=dataset,
    )
    return JSONResponse(jsonable_encoder(payload)).body


@router.get("/analytics/sample")
def get_sample_scrim_analytics(
    request: Request,
    team: str = Query(default="", max_length=32),
    opponent: str = Query(default="ALL", max_length=32),
    date_preset: Literal["all", "last7", "last30"] = Query(default="all"),
    period_mode: Literal["split_half", "last7_vs_prev"] = Query(default="split_half"),
    dataset: Literal["rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"] = Query(default="rpl-2026-winter"),
):
    """Return aggregated analytics for the RPL 2026 sample datasets without exposing raw drafts."""
    if not _sample_analytics_limiter.check_and_record(f"sample:{api._client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many analytics requests. Please slow down.")
    try:
        body = _sample_analytics_body(team.strip().lower(), opponent.strip().lower(), date_preset, period_mode, dataset)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return Response(content=body, media_type="application/json", headers={"Cache-Control": "public, max-age=300"})
