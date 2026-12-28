"""Extract verified per-game 5v5 player lineups from 2026 broadcast draft screenshots.

Every 2026 broadcast draft bar seats players in fixed lane order:
  - Blue side (left -> right): DS_Lane, Jungle, Mid, Dragon_Lane, Roam
  - Red side  (right -> left): DS_Lane, Jungle, Mid, Dragon_Lane, Roam

Two-stage hybrid pipeline:
  1. Direct Native-Res WinRT OCR (4x upscale + MIN(B,G,R) white-text isolation +
     "PLAYER" baseline anchor) for the 6 WinRT-friendly broadcast layouts:
       rpl-2026-winter, rpl-2026-summer, aog-2026-spring, aog-2026-winter,
       apl-2026, aic-2026 (Swiss/Playoffs) -> 1,566 games.
  2. Shift-invariant NCC clustering + contact-sheet visual verification for the 3
     stylized-font layouts where WinRT struggles:
       gcs-2026-spring, gcs-2026-summer, aic-2026-wc -> 407 games.

All raw OCR strings and cluster memberships are saved in `data/pro_lineups_2026.json`
so alias/override updates re-match all 1,974 games in < 1 second via `--rematch`.

Usage:
    uv run python scripts/extract_pro_lineups_2026.py --workers 6
    uv run python scripts/extract_pro_lineups_2026.py --rematch
"""

from __future__ import annotations

import argparse
import concurrent.futures
import difflib
import json
import re
import subprocess
import sys
import tempfile
import unicodedata
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.build_pro_pools_2026 import (
    CANONICAL_LANES,
    MATCHES_ARCHIVE,
    ROSTERS_OUT,
    TEAM_HOME_LEAGUE,
    resolve_player_identity,
    tournament_id_for_match,
)
from src.ml.scrape_matches import normalize_team_for_year

DATA_DIR = ROOT / "data"
SCREENSHOTS_DIR = DATA_DIR / "draft_screenshots"
TRUE_PICK_ORDER = DATA_DIR / "true_pick_order.json"
LINEUPS_OUT = DATA_DIR / "pro_lineups_2026.json"
AUDIT_DIR_DEFAULT = ROOT / ".cache_pro_lineup_audit"

CLUSTER_ONLY_LAYOUTS = {"gcs-2026-spring", "gcs-2026-summer", "aic-2026-wc"}

LAYOUTS: dict[str, dict] = {
    "rpl-2026-summer": {
        "rotate": None,
        "mode": "white_on_ribbon",
        "sx": 1.0,
        "blue": [
            (0.005, 0.895, 0.071, 0.978),
            (0.078, 0.895, 0.144, 0.978),
            (0.151, 0.895, 0.217, 0.978),
            (0.224, 0.895, 0.290, 0.978),
            (0.297, 0.895, 0.363, 0.978),
        ],
        "red": [
            (0.924, 0.895, 0.992, 0.978),
            (0.851, 0.895, 0.919, 0.978),
            (0.778, 0.895, 0.846, 0.978),
            (0.705, 0.895, 0.773, 0.978),
            (0.632, 0.895, 0.700, 0.978),
        ],
    },
    "rpl-2026-winter": {
        "rotate": None,
        "mode": "dark_on_light",
        "sx": 1.0,
        "blue": [
            (0.005, 0.895, 0.071, 0.978),
            (0.077, 0.895, 0.144, 0.978),
            (0.150, 0.895, 0.217, 0.978),
            (0.223, 0.895, 0.290, 0.978),
            (0.296, 0.895, 0.363, 0.978),
        ],
        "red": [
            (0.922, 0.895, 0.992, 0.978),
            (0.849, 0.895, 0.917, 0.978),
            (0.776, 0.895, 0.844, 0.978),
            (0.703, 0.895, 0.771, 0.978),
            (0.630, 0.895, 0.698, 0.978),
        ],
    },
    "aog-2026-spring": {
        "rotate": "ccw",
        "mode": "white_on_ribbon",
        "sx": 1.25,
        "blue": [
            (0.003, 0.060, 0.024, 0.960),
            (0.089, 0.060, 0.110, 0.960),
            (0.175, 0.060, 0.196, 0.960),
            (0.261, 0.060, 0.282, 0.960),
            (0.347, 0.060, 0.368, 0.960),
        ],
        "red": [
            (0.908, 0.060, 0.929, 0.960),
            (0.822, 0.060, 0.843, 0.960),
            (0.736, 0.060, 0.757, 0.960),
            (0.650, 0.060, 0.671, 0.960),
            (0.564, 0.060, 0.585, 0.960),
        ],
    },
    "aog-2026-winter": {
        "rotate": None,
        "mode": "auto_ribbon",
        "sx": 1.0,
        "blue": [
            (0.024, 0.862, 0.098, 0.928),
            (0.118, 0.862, 0.192, 0.928),
            (0.212, 0.862, 0.286, 0.928),
            (0.306, 0.862, 0.380, 0.928),
            (0.400, 0.862, 0.474, 0.928),
        ],
        "red": [
            (0.896, 0.862, 0.964, 0.928),
            (0.802, 0.862, 0.876, 0.928),
            (0.708, 0.862, 0.782, 0.928),
            (0.614, 0.862, 0.688, 0.928),
            (0.520, 0.862, 0.594, 0.928),
        ],
    },
    "gcs-2026-spring": {
        "rotate": None,
        "mode": "gcs_condensed",
        "sx": 2.2,
        "blue": [
            (0.002, 0.790, 0.086, 0.970),
            (0.088, 0.790, 0.172, 0.970),
            (0.174, 0.790, 0.258, 0.970),
            (0.260, 0.790, 0.344, 0.970),
            (0.346, 0.790, 0.430, 0.970),
        ],
        "red": [
            (0.912, 0.790, 0.998, 0.970),
            (0.826, 0.790, 0.911, 0.970),
            (0.740, 0.790, 0.825, 0.970),
            (0.654, 0.790, 0.739, 0.970),
            (0.568, 0.790, 0.653, 0.970),
        ],
    },
    "gcs-2026-summer": {
        "rotate": None,
        "mode": "gcs_condensed",
        "sx": 2.2,
        "blue": [
            (0.002, 0.790, 0.086, 0.970),
            (0.088, 0.790, 0.172, 0.970),
            (0.174, 0.790, 0.258, 0.970),
            (0.260, 0.790, 0.344, 0.970),
            (0.346, 0.790, 0.430, 0.970),
        ],
        "red": [
            (0.912, 0.790, 0.998, 0.970),
            (0.826, 0.790, 0.911, 0.970),
            (0.740, 0.790, 0.825, 0.970),
            (0.654, 0.790, 0.739, 0.970),
            (0.568, 0.790, 0.653, 0.970),
        ],
    },
    "apl-2026": {
        "rotate": None,
        "mode": "white_on_ribbon",
        "sx": 1.3,
        "blue": [
            (0.020, 0.865, 0.098, 0.938),
            (0.115, 0.865, 0.193, 0.938),
            (0.210, 0.865, 0.288, 0.938),
            (0.305, 0.865, 0.383, 0.938),
            (0.400, 0.865, 0.478, 0.938),
        ],
        "red": [
            (0.902, 0.865, 0.980, 0.938),
            (0.807, 0.865, 0.885, 0.938),
            (0.712, 0.865, 0.790, 0.938),
            (0.617, 0.865, 0.695, 0.938),
            (0.522, 0.865, 0.600, 0.938),
        ],
    },
    "aic-2026-wc": {
        "rotate": None,
        "mode": "white_on_ribbon",
        "sx": 1.0,
        "blue": [
            (0.004, 0.902, 0.072, 0.985),
            (0.077, 0.902, 0.146, 0.985),
            (0.150, 0.902, 0.220, 0.985),
            (0.224, 0.902, 0.294, 0.985),
            (0.298, 0.902, 0.368, 0.985),
        ],
        "red": [
            (0.924, 0.902, 0.996, 0.985),
            (0.850, 0.902, 0.922, 0.985),
            (0.776, 0.902, 0.848, 0.985),
            (0.702, 0.902, 0.774, 0.985),
            (0.628, 0.902, 0.700, 0.985),
        ],
    },
    "aic-2026": {
        "rotate": "cw",
        "mode": "white_on_ribbon",
        "sx": 1.25,
        "blue": [
            (0.008, 0.440, 0.028, 0.960),
            (0.093, 0.440, 0.113, 0.960),
            (0.178, 0.440, 0.198, 0.960),
            (0.263, 0.440, 0.283, 0.960),
            (0.348, 0.440, 0.368, 0.960),
        ],
        "red": [
            (0.907, 0.440, 0.927, 0.960),
            (0.822, 0.440, 0.842, 0.960),
            (0.737, 0.440, 0.757, 0.960),
            (0.652, 0.440, 0.672, 0.960),
            (0.567, 0.440, 0.587, 0.960),
        ],
    },
}

# Broadcast nameplate handle aliases -> canonical player_id (from visual inspection of broadcast graphics).
BROADCAST_HANDLE_ALIASES: dict[str, str] = {
    "noarje": "noar",
    "th": "sonic",
    "libr4": "penguin-vietnamese-player",
    "kenken": "ken-thai-player",
    "ken": "ken-thai-player",
    "xcaiii": "caiii",
    "jdust": "krataia",
    "odust": "krataia",
    "emper": "tinsr",
    "vinhhoang": "tinsr",
    "yiuling": "washi",
}

# Visually verified cluster-id -> player_id map (filled after inspecting GCS / AIC-WC contact sheets).
CLUSTER_PLAYER_OVERRIDES: dict[str, str] = {}

# Visually verified per-game side overrides: "{series_id}#g{n}:{blue|red}" -> [ds, jgl, mid, adl, sup]
SIDE_LINEUP_OVERRIDES: dict[str, list[str]] = {}

WINRT_OCR_PS1 = r"""
param([string]$ManifestPath, [string]$OutPath)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$items = Get-Content -Raw -Encoding UTF8 $ManifestPath | ConvertFrom-Json
$results = @{}

foreach ($item in $items) {
    $txt = ""
    try {
        $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($item.path)) ([Windows.Storage.StorageFile])
        $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $ocr = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
        $txt = $ocr.Text.Trim()
        $stream.Dispose()
    } catch {
        $txt = ""
    }
    $results[$item.key] = $txt
}
$results | ConvertTo-Json -Depth 3 -Compress | Set-Content -Encoding UTF8 $OutPath
"""


def layout_key_for_shot(tid: str, rel_shot: str) -> str:
    if tid == "aic-2026" and ("/wildcard/" in rel_shot.replace("\\", "/") or "_wc_" in rel_shot):
        return "aic-2026-wc"
    return tid


def norm_handle(raw: str) -> str:
    s = unicodedata.normalize("NFKD", raw or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.replace("đ", "d").replace("Đ", "D").lower()
    return re.sub(r"[^a-z0-9]", "", s)


def strip_anchor(txt: str) -> str:
    # Remove the injected "PLAYER" baseline anchor word (tolerating minor OCR typo on anchor).
    cleaned = re.sub(r"^\s*P\s*L\s*A\s*Y\s*E\s*R\b[:\-]?\s*", "", txt, flags=re.IGNORECASE)
    cleaned = re.sub(r"\bPLAYER\b", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def prep_direct_ocr_crop(bgr: np.ndarray, layout: dict) -> np.ndarray:
    """Native-res 4x MIN(B,G,R) white-text isolation + 'PLAYER' baseline anchor for WinRT OCR."""
    if layout["rotate"] == "cw":
        bgr = cv2.rotate(bgr, cv2.ROTATE_90_CLOCKWISE)
    elif layout["rotate"] == "ccw":
        bgr = cv2.rotate(bgr, cv2.ROTATE_90_COUNTERCLOCKWISE)

    sx = float(layout["sx"])
    sy = max(3.5, 56.0 / max(1, bgr.shape[0]))
    up = cv2.resize(bgr, None, fx=sy * sx, fy=sy, interpolation=cv2.INTER_CUBIC)
    gray = cv2.cvtColor(up, cv2.COLOR_BGR2GRAY)

    mode = layout["mode"]
    if mode == "auto_ribbon":
        hh, ww = gray.shape
        mode = (
            "dark_on_light"
            if float(np.median(gray[hh // 4 : (3 * hh) // 4, ww // 5 : (4 * ww) // 5])) > 140
            else "white_on_ribbon"
        )

    if mode == "dark_on_light":
        p5, p85 = np.percentile(gray, [5, 85])
        img = np.clip((gray.astype(np.float32) - p5) * 255.0 / max(10.0, p85 - p5), 0, 255).astype(np.uint8)
    else:
        min_ch = np.min(up, axis=2)
        inv = 255 - min_ch
        p2, p75 = np.percentile(inv, [2, 75])
        img = np.clip((inv.astype(np.float32) - p2) * 255.0 / max(15.0, p75 - p2), 0, 255).astype(np.uint8)

    pad_y, pad_x_left, pad_x_right = 40, 220, 60
    canvas = np.full((img.shape[0] + pad_y * 2, img.shape[1] + pad_x_left + pad_x_right), 255, dtype=np.uint8)
    cv2.putText(
        canvas, "PLAYER", (20, pad_y + int(img.shape[0] * 0.72)), cv2.FONT_HERSHEY_SIMPLEX, 1.3, 15, 3, cv2.LINE_AA
    )
    canvas[pad_y : pad_y + img.shape[0], pad_x_left : pad_x_left + img.shape[1]] = img
    return canvas


def extract_cluster_feature(bgr: np.ndarray, layout: dict, side: str, slot_idx: int) -> np.ndarray:
    """Extract canonical 40x150 bright-white-text feature for GCS / AIC-WC clustering."""
    h, w = bgr.shape[:2]
    x0, y0, x1, y1 = layout[side][slot_idx]
    px0, px1 = max(0, int((x0 - 0.002) * w)), min(w, int((x1 + 0.002) * w))
    py0, py1 = max(0, int((y0 - 0.008) * h)), min(h, int((y1 + 0.008) * h))
    crop = bgr[py0:py1, px0:px1]
    if crop.size == 0:
        return np.zeros((40, 150), dtype=np.uint8)
    crop = cv2.resize(crop, (150, 40), interpolation=cv2.INTER_AREA)
    # MIN(B,G,R) isolates pure white lettering against ANY colored ribbon or hero art!
    min_ch = np.min(crop, axis=2)
    p15, p98 = np.percentile(min_ch, [15, 98])
    if p98 > p15 + 15:
        feat = np.clip((min_ch.astype(np.float32) - p15) * 255.0 / (p98 - p15), 0, 255).astype(np.uint8)
    else:
        feat = min_ch
    return feat


def cluster_crops_ncc(crops: list[np.ndarray], thresh: float = 0.68) -> list[dict]:
    clusters: list[dict] = []
    for idx, img in enumerate(crops):
        best_c, best_s, best_loc = -1, -1.0, (10, 5)
        if float(img.std()) >= 1.0:
            for ci, cl in enumerate(clusters):
                tmpl = cl["rep"][5:35, 10:140]
                if float(tmpl.std()) < 1.0:
                    continue
                res = cv2.matchTemplate(img, tmpl, cv2.TM_CCOEFF_NORMED)
                _, max_val, _, max_loc = cv2.minMaxLoc(res)
                if max_val > best_s:
                    best_s, best_c, best_loc = max_val, ci, max_loc
        if best_c >= 0 and best_s >= thresh:
            dx, dy = best_loc[0] - 10, best_loc[1] - 5
            mat = np.float32([[1, 0, -dx], [0, 1, -dy]])
            aligned = cv2.warpAffine(img, mat, (150, 40), borderValue=0)
            cl = clusters[best_c]
            cl["members"].append(idx)
            if len(cl["aligned"]) < 25:
                cl["aligned"].append(aligned)
                cl["rep"] = np.median(np.stack(cl["aligned"], axis=0), axis=0).astype(np.uint8)
        else:
            clusters.append({"rep": img.copy(), "members": [idx], "aligned": [img.copy()]})
    return clusters


def build_team_roster_index(rosters_doc: dict) -> dict[tuple[str, str], list[dict]]:
    index: dict[tuple[str, str], list[dict]] = {}
    for tid, teams in rosters_doc["tournaments"].items():
        for team_code, info in teams.items():
            home_league = TEAM_HOME_LEAGUE.get(team_code, "INTL")
            candidates: list[dict] = []
            seen_pids: set[str] = set()
            for entry in info["players"]:
                pid, display_name, _ = resolve_player_identity(entry, team_code, home_league)
                if pid in seen_pids:
                    continue
                seen_pids.add(pid)
                aliases = {
                    norm_handle(display_name),
                    norm_handle(entry["raw_name"]),
                    norm_handle(entry.get("raw_link", "").split("(")[0]),
                    norm_handle(pid.replace("-", "")),
                }
                for alias_raw, target_pid in BROADCAST_HANDLE_ALIASES.items():
                    if target_pid == pid or norm_handle(display_name) == target_pid:
                        aliases.add(alias_raw)
                aliases.discard("")
                candidates.append(
                    {
                        "id": pid,
                        "name": display_name,
                        "lanes": entry.get("lanes") or [],
                        "status": entry.get("status") or "",
                        "played": entry.get("played"),
                        "aliases": sorted(aliases),
                    }
                )
            index[(tid, team_code)] = candidates
    return index


def match_side_slots(
    raw_texts: list[str],
    candidates: list[dict],
    forced_pids: list[str | None] | None = None,
) -> tuple[list[str | None], list[float], bool]:
    if not candidates or len(candidates) < 5:
        return [None] * 5, [0.0] * 5, False

    if forced_pids and all(p is not None for p in forced_pids) and len(set(forced_pids)) == 5:
        return list(forced_pids), [1.0] * 5, True

    n_cand = len(candidates)
    scores = np.zeros((5, n_cand), dtype=np.float64)
    ocr_scores = np.zeros((5, n_cand), dtype=np.float64)

    for slot_idx in range(5):
        lane = CANONICAL_LANES[slot_idx]
        forced = forced_pids[slot_idx] if forced_pids else None
        clean = norm_handle(raw_texts[slot_idx])
        if clean in BROADCAST_HANDLE_ALIASES:
            clean = norm_handle(BROADCAST_HANDLE_ALIASES[clean])
        for c_idx, cand in enumerate(candidates):
            if forced is not None:
                best_txt = 1.0 if cand["id"] == forced else 0.0
                ocr_scores[slot_idx, c_idx] = best_txt
                scores[slot_idx, c_idx] = 5.0 if cand["id"] == forced else 0.0
                continue
            best_txt = 0.0
            if clean:
                for alias in cand["aliases"]:
                    if clean == alias:
                        best_txt = 1.0
                        break
                    if len(clean) >= 3 and (clean in alias or alias in clean):
                        ratio = min(len(clean), len(alias)) / max(len(clean), len(alias))
                        best_txt = max(best_txt, 0.72 + 0.25 * ratio)
                    else:
                        best_txt = max(best_txt, difflib.SequenceMatcher(None, clean, alias).ratio())
            ocr_scores[slot_idx, c_idx] = best_txt
            lane_prior = 0.08 if lane in cand["lanes"] else 0.0
            starter_prior = 0.02 if cand["status"] == "" else 0.0
            scores[slot_idx, c_idx] = best_txt + lane_prior + starter_prior

    best_total = -1.0
    best_assign: tuple[int, ...] | None = None

    def dfs(slot: int, used_mask: int, acc: float, cur: list[int]) -> None:
        nonlocal best_total, best_assign
        if slot == 5:
            if acc > best_total:
                best_total = acc
                best_assign = tuple(cur)
            return
        for c_idx in range(n_cand):
            if used_mask & (1 << c_idx):
                continue
            cur.append(c_idx)
            dfs(slot + 1, used_mask | (1 << c_idx), acc + scores[slot, c_idx], cur)
            cur.pop()

    dfs(0, 0, 0.0, [])
    assert best_assign is not None

    assigned_ids = [candidates[c]["id"] for c in best_assign]
    assigned_ocr = [round(float(ocr_scores[slot, c]), 3) for slot, c in enumerate(best_assign)]
    strong = sum(1 for s in assigned_ocr if s >= 0.65)
    # Confident if >= 4 slots have strong OCR OR exact 5-man roster with >= 3 strong slots
    confident = (strong >= 4 and min(assigned_ocr) >= 0.25) or (n_cand == 5 and strong >= 3)
    return assigned_ids, assigned_ocr, confident


def _run_ps_chunk(ps_script: Path, chunk_idx: int, chunk: list[dict], tmp_dir: Path) -> dict[str, str]:
    in_json = tmp_dir / f"in_{chunk_idx}.json"
    out_json = tmp_dir / f"out_{chunk_idx}.json"
    in_json.write_text(json.dumps(chunk, ensure_ascii=False), encoding="utf-8")
    proc = subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(ps_script),
            "-ManifestPath",
            str(in_json),
            "-OutPath",
            str(out_json),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=600,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"WinRT OCR failed (chunk {chunk_idx}): {proc.stderr or proc.stdout}")
    raw_out = out_json.read_text(encoding="utf-8-sig").strip()
    return json.loads(raw_out) if raw_out else {}


def run_winrt_ocr_parallel(
    manifest_items: list[dict], tmp_dir: Path, workers: int = 6, chunk_size: int = 600
) -> dict[str, str]:
    ps_script = tmp_dir / "winrt_ocr.ps1"
    ps_script.write_text(WINRT_OCR_PS1, encoding="utf-8")
    chunks = [manifest_items[i : i + chunk_size] for i in range(0, len(manifest_items), chunk_size)]
    raw_by_key: dict[str, str] = {}
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, max(1, len(chunks)))) as ex:
        futs = {ex.submit(_run_ps_chunk, ps_script, idx, ch, tmp_dir): len(ch) for idx, ch in enumerate(chunks)}
        for fut in concurrent.futures.as_completed(futs):
            raw_by_key.update(fut.result())
            done += futs[fut]
            print(f"  OCR processed {done}/{len(manifest_items)} crops...")
    return raw_by_key


def save_cluster_contact_sheets(cluster_records: list[dict], out_dir: Path, per_sheet: int = 96) -> None:
    """Export crisp black-on-white labeled contact sheets for GCS / AIC-WC clusters."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cols = 4
    cell_w, cell_h = 260, 56
    for sheet_idx in range(0, len(cluster_records), per_sheet):
        batch = cluster_records[sheet_idx : sheet_idx + per_sheet]
        rows = (len(batch) + cols - 1) // cols
        canvas = np.full((rows * cell_h, cols * cell_w, 3), 245, dtype=np.uint8)
        for i, rec in enumerate(batch):
            r, c = divmod(i, cols)
            y0, x0 = r * cell_h, c * cell_w
            cv2.rectangle(canvas, (x0, y0), (x0 + cell_w - 2, y0 + cell_h - 2), (200, 200, 200), 1)
            # Inverted (black text on white) averaged crop
            vis = cv2.cvtColor(255 - rec["rep"], cv2.COLOR_GRAY2BGR)
            canvas[y0 + 14 : y0 + 54, x0 + 4 : x0 + 154] = vis
            label = f"{rec['short_id']} {rec['team']} {rec['side'][0].upper()}L{rec['lane_idx']} n={rec['count']}"
            cv2.putText(canvas, label, (x0 + 4, y0 + 11), cv2.FONT_HERSHEY_SIMPLEX, 0.36, (20, 20, 140), 1, cv2.LINE_AA)
        out_p = out_dir / f"sheet_{sheet_idx // per_sheet:02d}.png"
        cv2.imencode(".png", canvas)[1].tofile(str(out_p))
    print(
        f"Saved {(len(cluster_records) + per_sheet - 1) // per_sheet} contact sheets ({len(cluster_records)} clusters) to {out_dir}"
    )


def merge_incremental_lineups(
    prev_doc: dict,
    game_records: list[dict],
    roster_index: dict[tuple[str, str], list[dict]],
    workers: int,
    audit_dir: Path | None = None,
) -> tuple[dict, int, list[str]]:
    """Preserve all existing entries in pro_lineups_2026.json and OCR only newly added 2026 games."""
    prev_games: dict[str, dict] = dict(prev_doc.get("games", {}))
    pending_recs: list[dict] = []
    for rec in game_records:
        existing = prev_games.get(rec["gkey"])
        if existing is None or existing.get("screenshot") is None and rec["shot_path"] is not None:
            pending_recs.append(rec)

    if not pending_recs:
        total_sides = len(prev_games) * 2
        verified_sides = sum(
            int(bool(g.get("blue_verified") or g.get("blue_confident")))
            + int(bool(g.get("red_verified") or g.get("red_confident")))
            for g in prev_games.values()
        )
        return (
            {
                **prev_doc,
                "total_games": len(prev_games),
                "verified_sides": verified_sides,
                "total_sides": total_sides,
                "unverified_sides": total_sides - verified_sides,
                "games": prev_games,
            },
            0,
            [],
        )

    ocr_by_game: dict[str, dict[str, list[str]]] = {
        r["gkey"]: {"blue": [""] * 5, "red": [""] * 5} for r in pending_recs
    }
    direct_recs = [r for r in pending_recs if r["shot_path"] is not None and r["lkey"] not in CLUSTER_ONLY_LAYOUTS]
    if direct_recs:
        with tempfile.TemporaryDirectory(prefix="rov_inc_ocr_") as td:
            tmp_dir = Path(td)
            manifest: list[dict] = []
            for idx, rec in enumerate(direct_recs):
                bgr = cv2.imdecode(np.fromfile(str(rec["shot_path"]), dtype=np.uint8), cv2.IMREAD_COLOR)
                if bgr is None:
                    raise RuntimeError(f"Decode failed: {rec['shot_path']}")
                h, w = bgr.shape[:2]
                lay = LAYOUTS[rec["lkey"]]
                for s_idx, (x0, y0, x1, y1) in enumerate(lay["blue"] + lay["red"]):
                    crop = bgr[max(0, int(y0 * h)) : min(h, int(y1 * h)), max(0, int(x0 * w)) : min(w, int(x1 * w))]
                    if crop.size == 0:
                        continue
                    proc = prep_direct_ocr_crop(crop, lay)
                    outp = tmp_dir / f"g{idx:04d}_{s_idx}.png"
                    cv2.imencode(".png", proc)[1].tofile(str(outp))
                    manifest.append({"key": f"{rec['gkey']}|{s_idx}", "path": str(outp)})

            raw_ocr = run_winrt_ocr_parallel(manifest, tmp_dir, workers=workers, chunk_size=200)
            for k, v in raw_ocr.items():
                gkey, s_str = k.rsplit("|", 1)
                s_idx = int(s_str)
                cleaned = strip_anchor(v)
                if s_idx < 5:
                    ocr_by_game[gkey]["blue"][s_idx] = cleaned
                else:
                    ocr_by_game[gkey]["red"][s_idx - 5] = cleaned

    unverified_warnings: list[str] = []
    strip_rows: list[np.ndarray] = []
    for rec in pending_recs:
        gkey = rec["gkey"]
        tid = rec["tid"]
        bt, rt = rec["blue_team"], rec["red_team"]
        b_ocr, r_ocr = ocr_by_game[gkey]["blue"], ocr_by_game[gkey]["red"]

        def _match_side(
            side_name: str,
            team_code: str,
            raw_list: list[str],
            *,
            _gkey: str = gkey,
            _tid: str = tid,
            _rec: dict = rec,
        ):
            ovr = SIDE_LINEUP_OVERRIDES.get(f"{_gkey}:{side_name}")
            if ovr:
                return list(ovr), True
            if _rec["shot_path"] is None or _rec["lkey"] in CLUSTER_ONLY_LAYOUTS:
                return [None] * 5, False
            ids, _scs, ok = match_side_slots(raw_list, roster_index.get((_tid, team_code), []))
            if ok and len(set(ids)) == 5 and all(ids):
                return ids, True
            return ids, False

        b_ids, b_ok = _match_side("blue", bt, b_ocr)
        r_ids, r_ok = _match_side("red", rt, r_ocr)
        prev_games[gkey] = {
            "tournament_id": tid,
            "blue_team": bt,
            "red_team": rt,
            "screenshot": rec["rel_shot"],
            "blue_players": b_ids,
            "blue_verified": b_ok,
            "red_players": r_ids,
            "red_verified": r_ok,
        }
        for side_name, team_code, ok, raw_list in (("blue", bt, b_ok, b_ocr), ("red", rt, r_ok, r_ocr)):
            if not ok:
                unverified_warnings.append(f"{gkey}:{side_name} ({team_code}) ocr={raw_list}")
                if audit_dir is not None and rec["shot_path"] is not None:
                    bgr = cv2.imdecode(np.fromfile(str(rec["shot_path"]), dtype=np.uint8), cv2.IMREAD_COLOR)
                    if bgr is not None:
                        hh, ww = bgr.shape[:2]
                        lay = LAYOUTS[rec["lkey"]]
                        parts = []
                        for x0, y0, x1, y1 in lay[side_name]:
                            crop = bgr[
                                max(0, int(y0 * hh)) : min(hh, int(y1 * hh)),
                                max(0, int(x0 * ww)) : min(ww, int(x1 * ww)),
                            ]
                            if lay["rotate"] == "cw":
                                crop = cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE)
                            elif lay["rotate"] == "ccw":
                                crop = cv2.rotate(crop, cv2.ROTATE_90_COUNTERCLOCKWISE)
                            parts.append(cv2.resize(crop, (140, 28), interpolation=cv2.INTER_CUBIC))
                        lbl = np.zeros((28, 160, 3), dtype=np.uint8)
                        cv2.putText(
                            lbl,
                            f"{gkey[-10:]} {team_code}",
                            (4, 20),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.45,
                            (255, 255, 255),
                            1,
                        )
                        strip_rows.append(np.hstack([lbl, *parts]))

    if strip_rows and audit_dir is not None:
        audit_dir.mkdir(parents=True, exist_ok=True)
        out_sheet = audit_dir / "new_unverified_lineups.png"
        cv2.imencode(".png", np.vstack(strip_rows))[1].tofile(str(out_sheet))

    total_sides = len(prev_games) * 2
    verified_sides = sum(
        int(bool(g.get("blue_verified") or g.get("blue_confident")))
        + int(bool(g.get("red_verified") or g.get("red_confident")))
        for g in prev_games.values()
    )
    out_doc = {
        "season": 2026,
        "source": "broadcast_draft_screenshots_2026",
        "total_games": len(prev_games),
        "verified_sides": verified_sides,
        "total_sides": total_sides,
        "unverified_sides": total_sides - verified_sides,
        "games": prev_games,
    }
    return out_doc, len(pending_recs), unverified_warnings


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract 2026 per-game lineups via hybrid OCR + visual cluster audit.")
    parser.add_argument(
        "--incremental",
        action="store_true",
        help="Preserve existing entries in data/pro_lineups_2026.json and OCR only newly added 2026 games.",
    )
    parser.add_argument(
        "--rematch", action="store_true", help="Re-match cached OCR/clusters from data/pro_lineups_2026.json."
    )
    parser.add_argument(
        "--audit-dir", type=str, default="", help="Directory to export GCS/AIC-WC cluster contact sheets."
    )
    parser.add_argument("--workers", type=int, default=6, help="Parallel worker count (1..6).")
    args = parser.parse_args()
    workers = max(1, min(6, args.workers))

    rosters_doc = json.loads(ROSTERS_OUT.read_text(encoding="utf-8"))
    roster_index = build_team_roster_index(rosters_doc)
    matches = [m for m in json.loads(MATCHES_ARCHIVE.read_text(encoding="utf-8")) if str(m.get("year")) == "2026"]
    tpo_doc = json.loads(TRUE_PICK_ORDER.read_text(encoding="utf-8"))
    shot_by_key = {(g["series_id"], int(g["game_number"])): g.get("screenshot") for g in tpo_doc["games"]}

    game_records: list[dict] = []
    for m in matches:
        key = (m["series_id"], int(m["game_number"]))
        rel_shot = shot_by_key.get(key)
        shot_path = (SCREENSHOTS_DIR / rel_shot) if rel_shot else None
        if shot_path is not None and not shot_path.is_file():
            raise RuntimeError(f"Screenshot file missing on disk: {shot_path}")
        tid = tournament_id_for_match(m)
        lkey = layout_key_for_shot(tid, rel_shot or "")
        game_records.append(
            {
                "gkey": f"{m['series_id']}#g{m['game_number']}",
                "tid": tid,
                "lkey": lkey,
                "blue_team": normalize_team_for_year(m["blue_team"], 2026),
                "red_team": normalize_team_for_year(m["red_team"], 2026),
                "shot_path": shot_path,
                "rel_shot": str(shot_path.relative_to(SCREENSHOTS_DIR)).replace("\\", "/") if shot_path else None,
            }
        )

    if args.incremental and LINEUPS_OUT.is_file():
        prev_doc = json.loads(LINEUPS_OUT.read_text(encoding="utf-8"))
        audit_dir = Path(args.audit_dir) if args.audit_dir else AUDIT_DIR_DEFAULT
        out_doc, added_games, warnings = merge_incremental_lineups(
            prev_doc, game_records, roster_index, workers=workers, audit_dir=audit_dir
        )
        if added_games == 0:
            print(
                f"[OK] All {out_doc['total_games']} 2026 games already present in {LINEUPS_OUT.name} "
                f"({out_doc['verified_sides']}/{out_doc['total_sides']} verified)."
            )
            return
        LINEUPS_OUT.write_text(json.dumps(out_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(
            f"[OK] Incrementally added {added_games} new game(s) to {LINEUPS_OUT.name} "
            f"({out_doc['verified_sides']}/{out_doc['total_sides']} verified)."
        )
        if warnings:
            print(f"[WARN] {len(warnings)} new side(s) need visual verification (contact sheet in {audit_dir}):")
            for w in warnings[:20]:
                print(f"  - {w}")
        return

    if args.rematch and LINEUPS_OUT.is_file():
        prev = json.loads(LINEUPS_OUT.read_text(encoding="utf-8"))
        ocr_by_game = {
            gkey: {"blue": g.get("blue_ocr") or [""] * 5, "red": g.get("red_ocr") or [""] * 5}
            for gkey, g in prev.get("games", {}).items()
        }
        cluster_by_game = {
            gkey: {"blue": g.get("blue_clusters") or [None] * 5, "red": g.get("red_clusters") or [None] * 5}
            for gkey, g in prev.get("games", {}).items()
        }
        cluster_index_doc = prev.get("clusters") or {}
        print(f"Loaded cached OCR + clusters for {len(ocr_by_game)} games from {LINEUPS_OUT.name}")
    else:
        direct_recs = [r for r in game_records if r["shot_path"] is not None and r["lkey"] not in CLUSTER_ONLY_LAYOUTS]
        cluster_recs = [r for r in game_records if r["shot_path"] is not None and r["lkey"] in CLUSTER_ONLY_LAYOUTS]
        print(f"Pass 1 (Direct Native-Res WinRT OCR): {len(direct_recs)} games...")

        ocr_by_game: dict[str, dict[str, list[str]]] = {
            r["gkey"]: {"blue": [""] * 5, "red": [""] * 5} for r in game_records
        }
        cluster_by_game: dict[str, dict[str, list[str | None]]] = {
            r["gkey"]: {"blue": [None] * 5, "red": [None] * 5} for r in game_records
        }

        with tempfile.TemporaryDirectory(prefix="rov_direct_ocr_") as td:
            tmp_dir = Path(td)
            manifest: list[dict] = []

            def _prep_direct(idx_rec: tuple[int, dict]) -> list[dict]:
                idx, rec = idx_rec
                bgr = cv2.imdecode(np.fromfile(str(rec["shot_path"]), dtype=np.uint8), cv2.IMREAD_COLOR)
                if bgr is None:
                    raise RuntimeError(f"Decode failed: {rec['shot_path']}")
                h, w = bgr.shape[:2]
                lay = LAYOUTS[rec["lkey"]]
                sub = tmp_dir / f"b{idx // 200:02d}"
                sub.mkdir(exist_ok=True)
                items: list[dict] = []
                for s_idx, (x0, y0, x1, y1) in enumerate(lay["blue"] + lay["red"]):
                    crop = bgr[max(0, int(y0 * h)) : min(h, int(y1 * h)), max(0, int(x0 * w)) : min(w, int(x1 * w))]
                    if crop.size == 0:
                        continue
                    proc = prep_direct_ocr_crop(crop, lay)
                    outp = sub / f"g{idx:04d}_{s_idx}.png"
                    cv2.imencode(".png", proc)[1].tofile(str(outp))
                    items.append({"key": f"{rec['gkey']}|{s_idx}", "path": str(outp)})
                return items

            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
                for items in ex.map(_prep_direct, enumerate(direct_recs)):
                    manifest.extend(items)

            raw_ocr = run_winrt_ocr_parallel(manifest, tmp_dir, workers=workers, chunk_size=700)
            for k, v in raw_ocr.items():
                gkey, s_str = k.rsplit("|", 1)
                s_idx = int(s_str)
                cleaned = strip_anchor(v)
                if s_idx < 5:
                    ocr_by_game[gkey]["blue"][s_idx] = cleaned
                else:
                    ocr_by_game[gkey]["red"][s_idx - 5] = cleaned

        print(f"Pass 2 (NCC Clustering for GCS + AIC-WC): {len(cluster_recs)} games...")
        buckets: dict[tuple[str, str, str, int], list[tuple[str, np.ndarray]]] = defaultdict(list)

        def _extract_cl(rec: dict) -> tuple[dict, list[np.ndarray]]:
            bgr = cv2.imdecode(np.fromfile(str(rec["shot_path"]), dtype=np.uint8), cv2.IMREAD_COLOR)
            lay = LAYOUTS[rec["lkey"]]
            feats = [extract_cluster_feature(bgr, lay, "blue", i) for i in range(5)] + [
                extract_cluster_feature(bgr, lay, "red", i) for i in range(5)
            ]
            return rec, feats

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            for rec, feats in ex.map(_extract_cl, cluster_recs):
                for i in range(5):
                    buckets[(rec["lkey"], rec["blue_team"], "blue", i)].append((rec["gkey"], feats[i]))
                    buckets[(rec["lkey"], rec["red_team"], "red", i)].append((rec["gkey"], feats[5 + i]))

        cluster_records_vis: list[dict] = []
        cluster_index_doc: dict[str, dict] = {}
        c_seq = 0
        for (lkey, team, side, lane_idx), items in sorted(buckets.items()):
            cls = cluster_crops_ncc([img for _, img in items], thresh=0.68)
            for ci, cl in enumerate(cls):
                short_id = f"C{c_seq:03d}"
                c_seq += 1
                cid = f"{lkey}|{team}|{side}|L{lane_idx}|C{ci}"
                cluster_index_doc[cid] = {
                    "short_id": short_id,
                    "layout": lkey,
                    "team": team,
                    "side": side,
                    "lane": CANONICAL_LANES[lane_idx],
                    "count": len(cl["members"]),
                    "sample_game": items[cl["members"][0]][0],
                }
                cluster_records_vis.append(
                    {
                        "cid": cid,
                        "short_id": short_id,
                        "lkey": lkey,
                        "team": team,
                        "side": side,
                        "lane_idx": lane_idx,
                        "count": len(cl["members"]),
                        "rep": cl["rep"],
                    }
                )
                for m_idx in cl["members"]:
                    gkey = items[m_idx][0]
                    cluster_by_game[gkey][side][lane_idx] = cid

        print(f"GCS + AIC-WC collapsed into {len(cluster_records_vis)} clusters!")
        if args.audit_dir:
            save_cluster_contact_sheets(cluster_records_vis, Path(args.audit_dir))

    # Match all games!
    games_out: dict[str, dict] = {}
    confident_sides = 0
    total_sides = 0
    low_conf: list[dict] = []
    by_layout_conf: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    lane_players_seen: dict[tuple[str, str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))

    for rec in game_records:
        gkey = rec["gkey"]
        tid = rec["tid"]
        lkey = rec["lkey"]
        bt, rt = rec["blue_team"], rec["red_team"]
        b_ocr, r_ocr = ocr_by_game[gkey]["blue"], ocr_by_game[gkey]["red"]
        b_cls, r_cls = cluster_by_game[gkey]["blue"], cluster_by_game[gkey]["red"]

        def _resolve_side(
            side_name: str,
            team_code: str,
            raw_ocr_list: list[str],
            cl_list: list[str | None],
            *,
            _gkey: str = gkey,
            _rec: dict = rec,
            _tid: str = tid,
        ):
            ovr = SIDE_LINEUP_OVERRIDES.get(f"{_gkey}:{side_name}")
            if ovr:
                return list(ovr), [1.0] * 5, True
            if _rec["shot_path"] is None:
                return [None] * 5, [0.0] * 5, False
            forced = [CLUSTER_PLAYER_OVERRIDES.get(cid) if cid else None for cid in cl_list]
            return match_side_slots(raw_ocr_list, roster_index.get((_tid, team_code), []), forced_pids=forced)

        b_ids, b_scores, b_ok = _resolve_side("blue", bt, b_ocr, b_cls)
        r_ids, r_scores, r_ok = _resolve_side("red", rt, r_ocr, r_cls)

        for side_name, team_code, raw_s, cl_s, ids, scs, ok in (
            ("blue", bt, b_ocr, b_cls, b_ids, b_scores, b_ok),
            ("red", rt, r_ocr, r_cls, r_ids, r_scores, r_ok),
        ):
            total_sides += 1
            by_layout_conf[lkey][1] += 1
            if ok:
                confident_sides += 1
                by_layout_conf[lkey][0] += 1
                for lane_idx, pid in enumerate(ids):
                    if pid:
                        lane_players_seen[(tid, team_code, CANONICAL_LANES[lane_idx])][pid] += 1
            else:
                low_conf.append(
                    {
                        "key": gkey,
                        "tournament_id": tid,
                        "layout": lkey,
                        "side": side_name,
                        "team": team_code,
                        "screenshot": rec["rel_shot"],
                        "raw_ocr": raw_s,
                        "clusters": cl_s,
                        "matched_ids": ids,
                        "scores": scs,
                    }
                )

        games_out[gkey] = {
            "tournament_id": tid,
            "blue_team": bt,
            "red_team": rt,
            "blue_players": b_ids,
            "red_players": r_ids,
            "blue_confident": b_ok,
            "red_confident": r_ok,
            "blue_ocr": b_ocr,
            "red_ocr": r_ocr,
            "blue_clusters": b_cls,
            "red_clusters": r_cls,
            "screenshot": rec["rel_shot"],
        }

    print(
        f"\nConfident team-games: {confident_sides}/{total_sides} ({confident_sides / max(1, total_sides) * 100:.1f}%)"
    )
    for lkey, (ok_n, tot_n) in sorted(by_layout_conf.items()):
        print(f"  {lkey:18s}: {ok_n:4d}/{tot_n:4d} ({ok_n / max(1, tot_n) * 100:5.1f}%)")

    print("\nSpot-check AIC 2026 TEN:")
    for lane in CANONICAL_LANES:
        counts = dict(lane_players_seen.get(("aic-2026", "TEN", lane), {}))
        print(f"  {lane:12s}: {counts}")

    out_doc = {
        "season": 2026,
        "total_games": len(games_out),
        "confident_sides": confident_sides,
        "total_sides": total_sides,
        "low_confidence_count": len(low_conf),
        "clusters": cluster_index_doc,
        "games": games_out,
        "low_confidence": low_conf,
    }
    LINEUPS_OUT.write_text(json.dumps(out_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nWrote {LINEUPS_OUT.relative_to(ROOT)} ({LINEUPS_OUT.stat().st_size / 1024:.1f} KiB)")


if __name__ == "__main__":
    main()
