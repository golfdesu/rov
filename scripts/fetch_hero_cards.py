"""Download vertical hero portraits for the shareable draft card UI.

Fetches official Default Skin splash art from Liquipedia Commons for all 130 heroes,
uses reviewed crops, face anchors, or the existing square avatar to frame the portrait,
and writes ``220x440`` or ``240x400`` JPEGs to
``src/frontend/public/cards/`` plus ``src/frontend/public/hero_cards.json``.

Usage:
    python scripts/fetch_hero_cards.py            # download missing cards only
    python scripts/fetch_hero_cards.py --force    # re-download and re-crop all cards
"""

from __future__ import annotations

import argparse
import io
import json
import re
import time
from pathlib import Path

import numpy as np
import requests
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
HEROES_JSON = REPO_ROOT / "data" / "heroes_130_full.json"
PUBLIC_DIR = REPO_ROOT / "src" / "frontend" / "public"
AVATAR_DIR = PUBLIC_DIR / "avatars"
HERO_IMAGES_JSON = PUBLIC_DIR / "hero_images.json"
CARD_DIR = PUBLIC_DIR / "cards"
OUT_PATH = PUBLIC_DIR / "hero_cards.json"

LIQUIPEDIA_API = "https://liquipedia.net/commons/api.php"
HEADERS = {"User-Agent": "RoVDraftResearch/1.0 (personal project)", "Accept-Encoding": "gzip"}
CARD_W = 220
CARD_H = 440
SHARE_FRAME_W = 240
SHARE_FRAME_H = 400
FACE_Y_IN_CARD = 0.45
FACE_HEIGHT_IN_CARD = 0.15

LIQUIPEDIA_CARD_OVERRIDES: dict[str, str] = {
    "Allain": "File:Allain_AoV_Default_poster.jpg",
    "Mortos": "File:Arthur_AoV_2018_Default_Skin.jpg",
    "Biron": "File:Biron_AoV_Default_Skin.jpg",
    "Celica": "File:Celica_Default_Skin.jpg",
    "Charlotte": "File:Charlotte_AoV_Default_Skin.jpg",
    "Diao Chan": "File:Diao_Chan_AoV_Default_Skin.jpg",
    "Dolia": "File:Dolia_AoV_Default_Skin.jpg",
    "Dyadia": "File:Dyadia_AoV_Default_Skin.jpg",
    "Erin": "File:Erin_AoV_Default_Skin.jpg",
    "Flowborn (Mage)": "File:Flowborn_(Mage)_Male_Default_poster.jpg",
    "Flowborn (Marksman)": "File:Flowborn_(Marksman)_Male_Default_poster.jpg",
    "Heino": "File:Heino_AoV_Default_Skin.jpg",
    "Lu Bu": "File:Lu_Bu_AoV_Default_Skin.jpg",
    "Ming": "File:Ming_AoV_Default_Skin.jpg",
    "Riktor": "File:Riktor_Default_Skin.jpg",
    "Wiro": "File:Wiro_Sableng_Default_Skin.jpg",
    "Wukong": "File:Wukong_AoV_Default_Skin.jpg",
}

# Verified horizontal face center fractions (0.0..1.0) for splash arts where NCC latches onto background
HERO_CROP_X_OVERRIDES: dict[str, float] = {
    "Annette": 0.50,
    "Arum": 0.70,
    "Baldum": 0.58,
    "Cresht": 0.53,
    "Hayate": 0.62,
    "Ilumia": 0.46,
    "Jinnar": 0.50,
    "Kriknak": 0.45,
    "Lindis": 0.24,
    "Maloch": 0.51,
    "Marja": 0.58,
    "Mortos": 0.74,
    "Ormarr": 0.51,
    "Preyta": 0.47,
    "Thane": 0.50,
    "Wiro": 0.49,
    "Yorn": 0.47,
}

# Face centers reviewed against the original splash art, as fractions of source width and height.
HERO_FACE_ANCHORS: dict[str, tuple[float, float]] = {
    "Allain": (0.668, 0.230),
    "Arum": (0.711, 0.170),
    "Baldum": (0.636, 0.150),
    "Capheny": (0.507, 0.311),
    "Hayate": (0.578, 0.418),
    "Heino": (0.503, 0.244),
    "Helen": (0.484, 0.247),
    "Kil'Groth": (0.564, 0.411),
    "Kriknak": (0.443, 0.466),
    "Lindis": (0.248, 0.223),
    "Lumburr": (0.319, 0.207),
    "Mortos": (0.812, 0.241),
    "Skud": (0.559, 0.351),
    "Violet": (0.466, 0.333),
    "Wiro": (0.454, 0.343),
    "Zuka": (0.402, 0.315),
}

# Fractions measured from the eyes to the chin or lower edge of the face mask.
# Capheny retains the scale of her previous crop while moving the face up.
HERO_FACE_HEIGHT: dict[str, float] = {
    "Allain": 64 / 852,
    "Arum": 71 / 852,
    "Capheny": HERO_FACE_ANCHORS["Capheny"][1] * FACE_HEIGHT_IN_CARD / FACE_Y_IN_CARD,
    "Hayate": 76 / 852,
    "Mortos": 74 / 852,
    "Violet": 52 / 852,
    "Zuka": 77 / 852,
}

HERO_FACE_TARGET_HEIGHT: dict[str, float] = {
    "Allain": 0.125,
    "Mortos": 0.125,
    "Violet": 0.125,
}

# Give these portraits more room below the face.
HERO_FACE_TARGET_Y: dict[str, float] = {
    "Arum": 0.35,
    "Baldum": 0.35,
    "Capheny": 0.34,
    "Heino": 0.375,
    "Lumburr": 0.375,
    "Skud": 0.36,
    "Zuka": 0.35,
}

# Left, top, and crop-height fractions for portraits framed directly at 3:5.
SHARE_FRAME_CROPS: dict[str, tuple[float, float, float]] = {
    "Airi": (0.34768398, 0.06865217, 0.6),
    "Aleister": (0.42452814, 0.06741739, 0.59),
    "Amily": (0.44536147, 0.11633043, 0.59),
    "Aoi": (0.42220563, 0.15638261, 0.58),
    "Arduin": (0.45697403, 0.17685217, 0.64),
    "Astrid": (0.40172727, 0.095, 0.56),
    "Azzen'Ka": (0.21571645, 0.03777391, 0.57),
    "Bijan": (0.38887229, 0.10966087, 0.58),
    "Billow": (0.34071645, 0.0744913, 0.57),
    "Biron": (0.50458225, 0.1155913, 0.54),
    "Bolt Baron": (0.4054697, 0.05506957, 0.49),
    "Bonnie": (0.38607143, 0.11080435, 0.55),
    "Bright": (0.3916039, 0.11312174, 0.52),
    "Celica": (0.4666039, 0.17833913, 0.52),
    "Charlotte": (0.32357143, 0.10233333, 0.55),
    "D'Arcy": (0.43422727, 0.08545217, 0.56),
    "Dextra": (0.42589394, 0.11262609, 0.56),
    "Diao Chan": (0.41306981, 0.10331111, 0.59),
    "Dirak": (0.43294643, 0.09788889, 0.55),
    "Dolia": (0.46011472, 0.12275652, 0.51),
    "Edras": (0.44112554, 0.0726087, 0.5),
    "Eland'orr": (0.4041039, 0.10768696, 0.52),
    "Elsu": (0.39985227, 0.11146667, 0.56),
    "Enzo": (0.44624892, 0.06124348, 0.54),
    "Erin": (0.37077056, 0.05877391, 0.52),
    "Errol": (0.39351732, 0.07408696, 0.6),
    "Evita": (0.39440476, 0.1113913, 0.55),
    "Florentino": (0.38791558, 0.14208889, 0.54),
    "Flowborn (Mage)": (0.077, 0.0, 1500 / 1556),
    "Flowborn (Marksman)": (0.098, 0.0, 1500 / 1556),
    "Gildur": (0.41380303, 0.09311304, 0.49),
    "Goverra": (0.39720563, 0.02270435, 0.58),
    "Iggy": (0.4041039, 0.10225217, 0.52),
    "Ishar": (0.35881818, 0.03863913, 0.63),
    "Kahlii": (0.39167316, 0.01553913, 0.61),
    "Kaine": (0.37637229, 0.06618261, 0.58),
    "Keera": (0.36107143, 0.08421739, 0.55),
    "Krixi": (0.40874892, 0.10472174, 0.54),
    "Lauriel": (0.37966234, 0.051, 0.62),
    "Laville": (0.39112554, 0.11608696, 0.5),
    "Liliana": (0.32268398, 0.05495652, 0.6),
    "Lorion": (0.39399567, 0.07655652, 0.62),
    "Max": (0.35738312, 0.18318696, 0.57),
    "Ming": (0.37124892, 0.0558087, 0.54),
    "Murad": (0.35506061, 0.0474087, 0.56),
    "Natalya": (0.35642641, 0.08718261, 0.53),
    "Paine": (0.46202814, 0.08915652, 0.59),
    "Qi": (0.43372727, 0.104, 0.56),
    "Quillen": (0.4304697, 0.18006957, 0.49),
    "Riktor": (0.42493723, 0.08594783, 0.52),
    "Rouie": (0.3652381, 0.10052174, 0.55),
    "Sephera": (0.34440476, 0.10595652, 0.55),
    "Sinestrea": (0.38702814, 0.1272, 0.59),
    "Stuart": (0.35690476, 0.07878261, 0.55),
    "Taara": (0.45417316, 0.06988696, 0.61),
    "Tachi": (0.43887229, 0.08792174, 0.58),
    "Tamyn": (0.4541039, 0.08594783, 0.52),
    "Teeri": (0.34672727, 0.04197391, 0.56),
    "Tel'Annas": (0.42503896, 0.098, 0.58),
    "Tulen": (0.40779221, 0.0726087, 0.5),
    "Veres": (0.40178139, 0.14449565, 0.51),
    "Volkath": (0.4027381, 0.10052174, 0.55),
    "Wonder Woman": (0.42124892, 0.10472174, 0.54),
    "Y'bneth": (0.45137662, 0.003, 0.73),
    "Yan": (0.44440476, 0.08421739, 0.55),
    "Yena": (0.37357143, 0.09508696, 0.55),
    "Yue": (0.34256061, 0.06371304, 0.56),
    "Zanis": (0.4902381, 0.08965217, 0.55),
    "Zata": (0.38975974, 0.09805217, 0.53),
    "Zephys": (0.38518398, 0.06321739, 0.6),
    "Zill": (0.29353247, 0.015, 0.74),
}


def safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_]", "", name.replace("'", "_").replace(" ", "_")) + ".jpg"


def liquipedia_title_for_hero(name: str) -> str:
    if name in LIQUIPEDIA_CARD_OVERRIDES:
        return LIQUIPEDIA_CARD_OVERRIDES[name]
    return f"File:{name.replace(' ', '_')}_Default_Skin.jpg"


def resolve_liquipedia_urls(titles: list[str]) -> dict[str, str]:
    url_map: dict[str, str] = {}
    unique_titles = list(dict.fromkeys(titles))
    for i in range(0, len(unique_titles), 40):
        batch = unique_titles[i : i + 40]
        params = {
            "action": "query",
            "titles": "|".join(batch),
            "prop": "imageinfo",
            "iiprop": "url",
            "format": "json",
        }
        resp = requests.get(LIQUIPEDIA_API, params=params, headers=HEADERS, timeout=30)
        resp.raise_for_status()
        payload = resp.json()
        query = payload.get("query") or {}
        norm = {n["to"]: n["from"] for n in query.get("normalized", [])}
        for page in (query.get("pages") or {}).values():
            if "imageinfo" not in page:
                continue
            canonical_title = norm.get(page["title"], page["title"])
            url_map[canonical_title] = page["imageinfo"][0]["url"]
    return url_map


def _detect_face_center_x(splash: Image.Image, avatar_path: Path | None) -> float | None:
    """Locate the square avatar inside landscape splash art using normalized cross-correlation."""
    if avatar_path is None or not avatar_path.is_file():
        return None
    w, h = splash.size
    thumb_w = 192
    thumb_h = max(32, int(round(h * thumb_w / w)))
    splash_gray = np.asarray(
        splash.convert("L").resize((thumb_w, thumb_h), Image.Resampling.BILINEAR), dtype=np.float32
    )

    try:
        avatar_img = Image.open(avatar_path).convert("L")
    except OSError:
        return None

    best_score = -1.0
    best_x = None
    for frac in (0.24, 0.32, 0.40, 0.50, 0.60):
        patch_size = int(round(thumb_h * frac))
        if patch_size < 14 or patch_size >= thumb_h or patch_size >= thumb_w:
            continue
        tpl = np.asarray(avatar_img.resize((patch_size, patch_size), Image.Resampling.BILINEAR), dtype=np.float32)
        tpl = tpl - tpl.mean()
        tpl_norm = float(np.sqrt(np.sum(tpl * tpl)))
        if tpl_norm < 1e-6:
            continue
        windows = np.lib.stride_tricks.sliding_window_view(splash_gray, (patch_size, patch_size))
        win_mean = windows.mean(axis=(-2, -1), keepdims=True)
        diff = windows - win_mean
        num = np.sum(diff * tpl, axis=(-2, -1))
        den = np.sqrt(np.sum(diff * diff, axis=(-2, -1))) * tpl_norm + 1e-6
        ncc = num / den
        idx = int(np.argmax(ncc))
        ry, rx = divmod(idx, ncc.shape[1])
        score = float(ncc[ry, rx])
        if score > best_score:
            best_score = score
            best_x = (rx + patch_size * 0.5) * (w / thumb_w)

    return best_x if best_score >= 0.48 else None


def face_centered_crop_box(
    image_size: tuple[int, int],
    anchor: tuple[float, float],
    target_y: float = FACE_Y_IN_CARD,
    *,
    face_height_fraction: float | None = None,
    target_face_height: float = FACE_HEIGHT_IN_CARD,
) -> tuple[float, float, float, float]:
    """Frame the face at the selected scale when a source measurement is available."""
    width, height = image_size
    face_x, face_y = width * anchor[0], height * anchor[1]
    aspect = CARD_W / CARD_H
    if face_height_fraction is None:
        crop_height = min(
            2 * min(face_x, width - face_x) / aspect,
            face_y / target_y,
            (height - face_y) / (1 - target_y),
        )
    else:
        crop_height = min(height * face_height_fraction / target_face_height, height, width / aspect)
    crop_width = crop_height * aspect
    left = max(0.0, min(face_x - crop_width / 2, width - crop_width))
    top = max(0.0, min(face_y - crop_height * target_y, height - crop_height))
    return left, top, left + crop_width, top + crop_height


def save_vertical_card(
    content: bytes,
    dest: Path,
    avatar_path: Path | None = None,
    hero_name: str | None = None,
) -> None:
    im = Image.open(io.BytesIO(content)).convert("RGB")
    w, h = im.size
    target_ratio = CARD_W / CARD_H

    if hero_name and (frame_crop := SHARE_FRAME_CROPS.get(hero_name)):
        left_fraction, top_fraction, height_fraction = frame_crop
        left, top = w * left_fraction, h * top_fraction
        frame_ratio = SHARE_FRAME_W / SHARE_FRAME_H
        crop_height = min(h * height_fraction, h - top, (w - left) / frame_ratio)
        crop = (left, top, left + crop_height * frame_ratio, top + crop_height)
        cropped = im.resize((SHARE_FRAME_W, SHARE_FRAME_H), Image.Resampling.LANCZOS, box=crop)
        cropped.save(dest, "JPEG", quality=94, optimize=True)
        return

    if hero_name and (face_anchor := HERO_FACE_ANCHORS.get(hero_name)):
        target_y = HERO_FACE_TARGET_Y.get(hero_name, FACE_Y_IN_CARD)
        cropped = im.resize(
            (CARD_W, CARD_H),
            Image.Resampling.LANCZOS,
            box=face_centered_crop_box(
                im.size,
                face_anchor,
                target_y,
                face_height_fraction=HERO_FACE_HEIGHT.get(hero_name),
                target_face_height=HERO_FACE_TARGET_HEIGHT.get(hero_name, FACE_HEIGHT_IN_CARD),
            ),
        )
        cropped.save(dest, "JPEG", quality=86, optimize=True)
        return

    if (w / h) > target_ratio:
        crop_h = h
        crop_w = max(1, int(round(h * target_ratio)))
        if hero_name and hero_name in HERO_CROP_X_OVERRIDES:
            center_x = w * HERO_CROP_X_OVERRIDES[hero_name]
        else:
            center_x = _detect_face_center_x(im, avatar_path)
            if center_x is None:
                center_x = w * 0.5
        left = max(0, min(w - crop_w, int(round(center_x - crop_w * 0.5))))
        top = 0
    else:
        crop_w = w
        crop_h = min(h, max(1, int(round(w / target_ratio))))
        left = 0
        top = int(round((h - crop_h) * 0.08))

    cropped = im.crop((left, top, left + crop_w, top + crop_h)).resize((CARD_W, CARD_H), Image.Resampling.LANCZOS)
    cropped.save(dest, "JPEG", quality=86, optimize=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--force", action="store_true", help="Re-download and re-crop all vertical hero cards")
    parser.add_argument(
        "--heroes",
        type=str,
        default="",
        help="Optional comma-separated hero names to re-download/re-crop when combined with --force",
    )
    args = parser.parse_args()

    raw = json.loads(HEROES_JSON.read_text(encoding="utf-8"))
    names = [h["name"] for h in (raw if isinstance(raw, list) else raw.get("heroes", []))]
    only_heroes = {h.strip() for h in args.heroes.split(",") if h.strip()}
    avatar_map: dict[str, str] = {}
    if HERO_IMAGES_JSON.is_file():
        avatar_map = json.loads(HERO_IMAGES_JSON.read_text(encoding="utf-8"))

    titles_by_hero = {name: liquipedia_title_for_hero(name) for name in names}
    target_titles = [
        titles_by_hero[n]
        for n in names
        if not only_heroes or n in only_heroes or not (CARD_DIR / safe_filename(n)).is_file()
    ]
    url_map = resolve_liquipedia_urls(target_titles)

    CARD_DIR.mkdir(parents=True, exist_ok=True)
    mapping: dict[str, str] = {}
    missing: list[str] = []

    for name in names:
        filename = safe_filename(name)
        dest = CARD_DIR / filename
        should_refresh = args.force and (not only_heroes or name in only_heroes)
        if dest.is_file() and not should_refresh:
            mapping[name] = f"/cards/{filename}"
            continue

        title = titles_by_hero[name]
        url = url_map.get(title)
        if not url:
            missing.append(f"{name} ({title})")
            continue

        avatar_rel = avatar_map.get(name, "")
        avatar_path = (PUBLIC_DIR / avatar_rel.lstrip("/")) if avatar_rel else None
        try:
            resp = requests.get(url, headers=HEADERS, timeout=25)
            resp.raise_for_status()
            save_vertical_card(resp.content, dest, avatar_path=avatar_path, hero_name=name)
            mapping[name] = f"/cards/{filename}"
        except (requests.RequestException, OSError) as exc:
            print(f"Failed {name}: {exc}")
            missing.append(name)
        time.sleep(0.2)

    print(f"Heroes: {len(names)} | with vertical card: {len(mapping)} | missing: {len(missing)}")
    if missing or len(mapping) < len(names):
        print("Aborting hero_cards.json update. Missing:", ", ".join(missing))
        raise SystemExit(1)

    OUT_PATH.write_text(json.dumps(dict(sorted(mapping.items())), ensure_ascii=False, indent=2), encoding="utf-8")
    total_mb = sum(p.stat().st_size for p in CARD_DIR.glob("*.jpg")) / (1024 * 1024)
    print(f"Saved {OUT_PATH} ({total_mb:.2f} MB across {len(mapping)} cards)")


if __name__ == "__main__":
    main()
