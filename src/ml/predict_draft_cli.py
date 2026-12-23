import argparse
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

_REPO_ROOT = str(Path(__file__).resolve().parents[2])
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from src.ml.train_sota_model import MAX_HISTORY_LEN, RoVDraftGNNTransformer, get_league_vector
from src.shared.draft_mcts import ModelInput, find_matching_step, sequence_events

BASE_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BASE_DIR / "data"
MODEL_DIR = BASE_DIR / "models"

LANE_NAMES = ["DS_Lane (ออฟเลน)", "Jungle (ป่า)", "Mid (เมจ)", "Dragon_Lane (แครี่)", "Roam (โรมมิ่ง)"]


def load_predictor():
    ckpt_path = MODEL_DIR / "sota_draft_gnn_transformer.pt"
    if not ckpt_path.exists() and (MODEL_DIR / "archive" / "sota_draft_gnn_transformer.pt").exists():
        ckpt_path = MODEL_DIR / "archive" / "sota_draft_gnn_transformer.pt"

    if not ckpt_path.exists():
        print(f"Warning: SOTA model checkpoint not found at {ckpt_path}. Please train the model first.", flush=True)
        return None, None, None, None, None, None

    ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    hero_names = ckpt["hero_names"]
    hero_to_id = ckpt["hero_to_id"]

    model_cfg = ckpt.get("model_config", {"d_model": 256, "nhead": 4, "num_layers": 1})
    model = RoVDraftGNNTransformer(
        num_heroes=len(hero_names),
        hero_features=ckpt["hero_features"],
        lane_probs=ckpt["lane_probs"],
        graphs=ckpt["graphs"],
        priors=ckpt["priors"],
        **model_cfg,
    )
    model.load_state_dict(ckpt["model_state_dict"])
    model.eval()

    heroes_df = pd.read_csv(DATA_DIR / "heroes_130_summary.csv").set_index("name")
    stats_df = pd.read_csv(DATA_DIR / "hero_draft_stats.csv").set_index("name")
    canonical_to_legacy = {"Mortos": "Arthur", "Celica": "Brunhilda", "Riktor": "Richter"}
    for can, leg in canonical_to_legacy.items():
        if leg in heroes_df.index and can not in heroes_df.index:
            heroes_df.loc[can] = heroes_df.loc[leg]
        elif can in heroes_df.index and leg not in heroes_df.index:
            heroes_df.loc[leg] = heroes_df.loc[can]
        if leg in stats_df.index and can not in stats_df.index:
            stats_df.loc[can] = stats_df.loc[leg]
        elif can in stats_df.index and leg not in stats_df.index:
            stats_df.loc[leg] = stats_df.loc[can]
    return model, ckpt, hero_names, hero_to_id, heroes_df, stats_df


def _build_cli_lookup(hero_to_id: dict) -> dict[str, str]:
    lookup = {k.lower(): k for k in hero_to_id}
    aliases = {
        "riktor": "Riktor",
        "richter": "Riktor",
        "mortos": "Mortos",
        "arthur": "Mortos",
        "celica": "Celica",
        "brunhilda": "Celica",
        "kaine": "Kaine",
        "batman": "Kaine",
        "stuart": "Stuart",
        "joker": "Stuart",
        "the joker": "Stuart",
        "helen": "Helen",
        "payna": "Helen",
        "peura": "Helen",
        "kilgroth": "Kil'Groth",
        "kil'groth": "Kil'Groth",
        "kilgrooth": "Kil'Groth",
        "kil'grooth": "Kil'Groth",
        "diaochan": "Diao Chan",
        "diao chan": "Diao Chan",
        "lubu": "Lu Bu",
        "telannas": "Tel'Annas",
        "flowborn": "Flowborn (Marksman)",
        "flowborn mm": "Flowborn (Marksman)",
        "flowborn (marksman)": "Flowborn (Marksman)",
        "flowborn marksman": "Flowborn (Marksman)",
        "flowborn mage": "Flowborn (Mage)",
        "flowborn (mage)": "Flowborn (Mage)",
    }
    lookup.update(aliases)
    for k, v in list(lookup.items()):
        lookup[re.sub(r"[^a-z0-9]", "", k.lower())] = v
    return lookup


def _resolve_hero_seq(names: list[str] | tuple[str, ...], hero_to_id: dict) -> list[str]:
    if not names:
        return []
    lookup = _build_cli_lookup(hero_to_id)
    resolved = []
    for item in names:
        s = str(item).strip().lower()
        if not s:
            continue
        alnum = re.sub(r"[^a-z0-9]", "", s)
        if s in lookup:
            resolved.append(lookup[s])
        elif alnum in lookup:
            resolved.append(lookup[alnum])
        else:
            raise ValueError(f"ไม่พบชื่อฮีโร่: '{str(item).strip()}'")
    return resolved


def resolve_hero_list(raw_str: str, hero_to_id: dict):
    if not raw_str:
        return []
    return _resolve_hero_seq(raw_str.split(","), hero_to_id)


def build_sequence_tokens(ally_picks, enemy_picks, ally_bans, enemy_bans, hero_to_id, side="blue"):
    """Build relative sequence tokens (1=ALLY_PICK, 2=ENEMY_PICK, 3=ALLY_BAN, 4=ENEMY_BAN) in DRAFT_STEPS order."""
    is_red = 1.0 if str(side).lower() == "red" else 0.0
    inp = ModelInput(
        ally_picks=[hero_to_id[h] for h in ally_picks],
        enemy_picks=[hero_to_id[h] for h in enemy_picks],
        ally_bans=[hero_to_id[h] for h in ally_bans],
        enemy_bans=[hero_to_id[h] for h in enemy_bans],
        global_bans=[],
        meta=(0.0, 0.0, 1.0, is_red, 1.0, len(ally_picks) / 5.0, len(enemy_picks) / 5.0),
        act_type=1,
        phase=1,
    )
    events = sequence_events(inp)

    tok_heroes = np.zeros((1, MAX_HISTORY_LEN), dtype=np.int64)
    tok_types = np.zeros((1, MAX_HISTORY_LEN), dtype=np.int64)
    tok_steps = np.zeros((1, MAX_HISTORY_LEN), dtype=np.int64)
    tok_pad_mask = np.ones((1, MAX_HISTORY_LEN), dtype=np.bool_)

    for idx, (hid, ttype, step_idx) in enumerate(events[:MAX_HISTORY_LEN]):
        tok_heroes[0, idx] = hid
        tok_types[0, idx] = ttype
        tok_steps[0, idx] = step_idx
        tok_pad_mask[0, idx] = False

    return tok_heroes, tok_types, tok_steps, tok_pad_mask


def predict_next_action(
    model,
    ckpt,
    hero_names,
    hero_to_id,
    heroes_df,
    stats_df,
    action_mode="pick",
    side="blue",
    phase=1,
    ally_picks=None,
    enemy_picks=None,
    ally_bans=None,
    enemy_bans=None,
    global_bans=None,
    blue_global_bans=None,
    red_global_bans=None,
    top_k=5,
    league="GLOBAL",
):
    ally_picks = _resolve_hero_seq(ally_picks or [], hero_to_id)
    enemy_picks = _resolve_hero_seq(enemy_picks or [], hero_to_id)
    ally_bans = _resolve_hero_seq(ally_bans or [], hero_to_id)
    enemy_bans = _resolve_hero_seq(enemy_bans or [], hero_to_id)
    global_bans = _resolve_hero_seq(global_bans or [], hero_to_id)
    blue_global_bans = _resolve_hero_seq(blue_global_bans or [], hero_to_id)
    red_global_bans = _resolve_hero_seq(red_global_bans or [], hero_to_id)

    act_int = 1 if action_mode.lower() == "pick" else 0
    side_int = 1 if side.lower() == "red" else 0
    ally_gb_list = red_global_bans if side_int == 1 else blue_global_bans
    enemy_gb_list = blue_global_bans if side_int == 1 else red_global_bans

    n = len(hero_names)
    ap_vec = np.zeros((1, n), dtype=np.float32)
    ep_vec = np.zeros((1, n), dtype=np.float32)
    ab_vec = np.zeros((1, n), dtype=np.float32)
    eb_vec = np.zeros((1, n), dtype=np.float32)
    ally_gb_vec = np.zeros((1, n), dtype=np.float32)
    enemy_gb_vec = np.zeros((1, n), dtype=np.float32)
    mask = np.zeros((1, n), dtype=np.bool_)

    for h in ally_picks:
        hid = hero_to_id[h]
        ap_vec[0, hid] = 1.0
        mask[0, hid] = True
    for h in enemy_picks:
        hid = hero_to_id[h]
        ep_vec[0, hid] = 1.0
        mask[0, hid] = True
    for h in ally_bans:
        hid = hero_to_id[h]
        ab_vec[0, hid] = 1.0
        mask[0, hid] = True
    for h in enemy_bans:
        hid = hero_to_id[h]
        eb_vec[0, hid] = 1.0
        mask[0, hid] = True
    for h in global_bans:
        hid = hero_to_id[h]
        ally_gb_vec[0, hid] = 1.0
        enemy_gb_vec[0, hid] = 1.0
        mask[0, hid] = True
    for h in ally_gb_list:
        hid = hero_to_id[h]
        ally_gb_vec[0, hid] = 1.0
        if act_int == 1:
            mask[0, hid] = True
    for h in enemy_gb_list:
        hid = hero_to_id[h]
        enemy_gb_vec[0, hid] = 1.0
        if act_int == 0:
            mask[0, hid] = True

    if phase is None:
        phase = 2 if (len(ally_picks) >= 3 and len(enemy_picks) >= 3) else 1

    b_p, r_p = (enemy_picks, ally_picks) if side_int == 1 else (ally_picks, enemy_picks)
    b_b, r_b = (enemy_bans, ally_bans) if side_int == 1 else (ally_bans, enemy_bans)
    step_idx = min(find_matching_step(side_int, act_int, phase, len(b_p), len(r_p), len(b_b), len(r_b)), 17)

    mctx = np.array(
        [
            [
                step_idx / 17.0,
                float(phase == 2),
                float(act_int == 1),
                float(side_int == 1),
                1.0,  # 2026 tournament patch meta
                len(ally_picks) / 5.0,
                len(enemy_picks) / 5.0,
                *get_league_vector(league),
            ]
        ],
        dtype=np.float32,
    )

    th, tt, ts, tpad = build_sequence_tokens(ally_picks, enemy_picks, ally_bans, enemy_bans, hero_to_id, side=side)

    use_dual_gb = bool(getattr(model, "use_dual_global_ban", False))
    gb_kwargs = (
        {"ally_gb_vec": torch.from_numpy(ally_gb_vec), "enemy_gb_vec": torch.from_numpy(enemy_gb_vec)}
        if use_dual_gb
        else {}
    )

    with torch.no_grad():
        policy_logits, q_win_logits = model(
            torch.from_numpy(ap_vec),
            torch.from_numpy(ep_vec),
            torch.from_numpy(ab_vec),
            torch.from_numpy(eb_vec),
            torch.from_numpy(mask),
            torch.from_numpy(th),
            torch.from_numpy(tt),
            torch.from_numpy(ts),
            torch.from_numpy(tpad),
            torch.from_numpy(mctx),
            torch.tensor([act_int], dtype=torch.long),
            torch.tensor([phase], dtype=torch.long),
            **gb_kwargs,
        )
        policy_logits[0, mask[0]] = -1e9
        probs = F.softmax(policy_logits[0], dim=-1).numpy()
        probs[mask[0]] = 0.0
        win_probs = torch.sigmoid(q_win_logits[0]).numpy()

        # When both teams already completed 5 picks, evaluate the exact Step 17 matchup
        if len(b_p) == 5 and len(r_p) == 5:
            r4_picks = r_p[:4]
            ap17 = np.zeros((1, n), dtype=np.float32)
            ep17 = np.zeros((1, n), dtype=np.float32)
            ab17 = np.zeros((1, n), dtype=np.float32)
            eb17 = np.zeros((1, n), dtype=np.float32)
            mask17 = np.zeros((1, n), dtype=np.bool_)
            for h in r4_picks:
                ap17[0, hero_to_id[h]] = 1.0
                mask17[0, hero_to_id[h]] = True
            for h in b_p:
                ep17[0, hero_to_id[h]] = 1.0
                mask17[0, hero_to_id[h]] = True
            for h in r_b:
                ab17[0, hero_to_id[h]] = 1.0
                mask17[0, hero_to_id[h]] = True
            for h in b_b:
                eb17[0, hero_to_id[h]] = 1.0
                mask17[0, hero_to_id[h]] = True
            for h in global_bans:
                mask17[0, hero_to_id[h]] = True
            mctx17 = np.array(
                [[1.0, 1.0, 1.0, 1.0, 1.0, 4.0 / 5.0, 1.0, *get_league_vector(league)]],
                dtype=np.float32,
            )
            th17, tt17, ts17, tpad17 = build_sequence_tokens(r4_picks, b_p, r_b, b_b, hero_to_id, side="red")
            _, q_win17 = model(
                torch.from_numpy(ap17),
                torch.from_numpy(ep17),
                torch.from_numpy(ab17),
                torch.from_numpy(eb17),
                torch.from_numpy(mask17),
                torch.from_numpy(th17),
                torch.from_numpy(tt17),
                torch.from_numpy(ts17),
                torch.from_numpy(tpad17),
                torch.from_numpy(mctx17),
                torch.tensor([1], dtype=torch.long),
                torch.tensor([2], dtype=torch.long),
            )
            red_final_win = float(torch.sigmoid(q_win17[0, hero_to_id[r_p[4]]]).item())
            acting_final_win = (1.0 - red_final_win) if side_int == 0 else red_final_win
            win_probs = np.full(n, acting_final_win, dtype=np.float32)

    lane_probs = ckpt["lane_probs"]
    synergy_mat = ckpt["graphs"]["synergy_mat"]
    counter_mat = ckpt["graphs"]["counter_mat"]

    lane_keys = [lane.split(" ")[0] for lane in LANE_NAMES]
    if "main_pro_lane" in stats_df.columns:
        hero_main_lane_keys = [str(stats_df.loc[h, "main_pro_lane"]).split(" ")[0] for h in hero_names]
        hero_main_lane = np.array(
            [
                lane_keys.index(k) if k in lane_keys else int(np.argmax(lane_probs[i]))
                for i, k in enumerate(hero_main_lane_keys)
            ]
        )
    else:
        hero_main_lane = np.argmax(lane_probs, axis=1)

    def _needed_lanes_idx(picks_list, pick_vec):
        if not picks_list:
            return set(range(5))
        taken = {int(hero_main_lane[hero_to_id[h]]) for h in picks_list}
        cov = pick_vec @ lane_probs
        needed = {i for i in range(5) if cov[i] < 0.65} - taken
        unfilled = set(range(5)) - taken
        rem = max(0, 5 - len(picks_list))
        if len(needed) < min(rem, len(unfilled)):
            needed = unfilled
        return needed

    ally_needed_idx = _needed_lanes_idx(ally_picks, ap_vec[0])
    enemy_needed_idx = _needed_lanes_idx(enemy_picks, ep_vec[0])
    missing_lanes = [LANE_NAMES[i] for i in range(5) if i in ally_needed_idx]

    if act_int == 1 and (len(ally_picks) < 5 or len(enemy_picks) < 5):
        win_adv = np.clip(win_probs - 0.5, -0.20, 0.20)
        probs = probs * np.exp(0.60 * win_adv)
        total_p = float(probs.sum())
        if total_p > 0:
            probs = probs / total_p

    needed_lanes = ally_needed_idx if act_int == 1 else enemy_needed_idx

    if needed_lanes and len(needed_lanes) < 5:
        for hid_i in range(n):
            if int(hero_main_lane[hid_i]) not in needed_lanes:
                best_flex = max(float(lane_probs[hid_i, lane]) for lane in needed_lanes)
                if best_flex >= 0.12:
                    continue
                if best_flex >= 0.04:
                    probs[hid_i] *= 0.45
                else:
                    probs[hid_i] *= 0.05
        total_p = float(probs.sum())
        if total_p > 0:
            probs = probs / total_p

    top_indices = sorted(
        (int(i) for i in np.flatnonzero((probs > 0) & (~mask[0]))),
        key=lambda hid_i: (
            not needed_lanes
            or int(hero_main_lane[hid_i]) in needed_lanes
            or max(float(lane_probs[hid_i, lane]) for lane in needed_lanes) >= 0.12,
            float(probs[hid_i]),
        ),
        reverse=True,
    )[:top_k]
    recommendations = []

    for rank, hid in enumerate(top_indices, start=1):
        h_name = hero_names[hid]
        h_info = heroes_df.loc[h_name]
        s_info = stats_df.loc[h_name]
        main_lane_idx = int(np.argmax(lane_probs[hid]))

        syn_val = 0.0
        if ally_picks:
            syn_val = float(sum(synergy_mat[hid, hero_to_id[a]] * 100.0 for a in ally_picks))
        cnt_val = 0.0
        if enemy_picks:
            cnt_val = float(sum(counter_mat[hid, hero_to_id[e]] * 100.0 for e in enemy_picks))

        tags = []
        if h_info["has_hard_cc"]:
            tags.append("Hard CC")
        if h_info["has_suppress"]:
            tags.append("Suppress")
        if h_info["has_mobility"]:
            tags.append("Mobility")
        if h_info["has_true_damage"]:
            tags.append("True Dmg")
        if h_info["has_immunity"]:
            tags.append("Iron Body/Immune")
        if h_info["has_shield"] or h_info["has_heal_sustain"]:
            tags.append("Sustain/Shield")

        recommendations.append(
            {
                "rank": rank,
                "hero": h_name,
                "prob_pct": round(float(probs[hid]) * 100.0, 2),
                "pred_win_pct": round(float(win_probs[hid]) * 100.0, 1),
                "role": h_info["primary_role"],
                "main_lane": LANE_NAMES[main_lane_idx],
                "synergy_edge_pct": round(syn_val, 2),
                "counter_edge_pct": round(cnt_val, 2),
                "pro_presence_pct": float(s_info["presence_pct"]),
                "skill_tags": ", ".join(tags[:4]),
            }
        )

    return missing_lanes, recommendations, phase


def print_scenario_report(
    title, mode, side, phase, ally_picks, enemy_picks, ally_bans, enemy_bans, global_bans, missing_lanes, recs
):
    print("=" * 98)
    print(f"SCENARIO: {title}")
    print("-" * 98)
    print("  Model Architecture: SOTA RoVDraftGNNTransformer (Relational Hero GNN + Sequence Transformer)")
    print(f"  Action to Predict : {mode.upper()} (Phase {phase}) | Acting Team: {side.upper()} SIDE")
    print(f"  Ally Bans         : {ally_bans if ally_bans else 'None'}")
    print(f"  Enemy Bans        : {enemy_bans if enemy_bans else 'None'}")
    print(f"  Ally Picks        : {ally_picks if ally_picks else 'None'}")
    print(f"  Enemy Picks       : {enemy_picks if enemy_picks else 'None'}")
    if global_bans:
        print(f"  Global Bans (Used): {global_bans}")
    if mode.lower() == "pick":
        print(f"  Missing Ally Lanes: {', '.join(missing_lanes)}")
    print("-" * 98)
    print(
        f"  {'Rank':<4} | {'Hero':<16} | {'Prob%':<7} | {'PredWin%':<8} | {'Pro Lane':<20} | {'Syn%':<6} | {'Cnt%':<6} | {'Capabilities'}"
    )
    print("-" * 98)
    for r in recs:
        print(
            f"  #{r['rank']:<3} | {r['hero']:<16} | {r['prob_pct']:>6.2f}% | {r['pred_win_pct']:>7.1f}% | "
            f"{r['main_lane']:<20} | {r['synergy_edge_pct']:>+5.1f}% | {r['counter_edge_pct']:>+5.1f}% | {r['skill_tags']}"
        )
    print("=" * 98 + "\n")


def run_demos():
    pred_res = load_predictor()
    if pred_res[0] is None:
        print("Demo skipped: No trained SOTA model checkpoint available yet.", flush=True)
        return
    model, ckpt, hero_names, hero_to_id, heroes_df, stats_df = pred_res

    scenarios = [
        {
            "title": "1) First Pick (Blue Pick 1) หลังจบ Ban Phase 1",
            "mode": "pick",
            "side": "blue",
            "phase": 1,
            "ally_bans": ["Rouie", "Eland'orr"],
            "enemy_bans": ["Valhein", "Sinestrea"],
            "ally_picks": [],
            "enemy_picks": [],
            "global_bans": [],
        },
        {
            "title": "2) คอมโบ Rouie: เมื่อทีมเราหยิบ Rouie + Billow แล้ว ต้องการตัวเติมไฟต์/ออฟเลน/แครี่",
            "mode": "pick",
            "side": "blue",
            "phase": 1,
            "ally_bans": ["Eland'orr", "Sinestrea"],
            "enemy_bans": ["Valhein", "Florentino"],
            "ally_picks": ["Rouie", "Billow"],
            "enemy_picks": ["TeeMee", "Hayate"],
            "global_bans": [],
        },
        {
            "title": "3) Pick Phase 2 (Last Pick): ทีมเราขาดแค่ Roam (ซัพพอร์ต) และมี Global Ban จากเกมก่อน",
            "mode": "pick",
            "side": "red",
            "phase": 2,
            "ally_bans": ["Rouie", "Marja", "Elsu", "Capheny"],
            "enemy_bans": ["Eland'orr", "Florentino", "Dolia", "Enzo"],
            "ally_picks": ["Skud", "Keera", "Iggy", "Stuart"],
            "enemy_picks": ["Biron", "Billow", "Liliana", "Hayate", "Grakk"],
            "global_bans": ["TeeMee", "Thane", "Toro"],
        },
        {
            "title": "4) Ban Phase 2: ศัตรูหยิบ Skud (DS) + Billow (JG) + Hayate (Carry) ไปแล้ว ควรแบนดักตำแหน่งไหน?",
            "mode": "ban",
            "side": "red",
            "phase": 2,
            "ally_bans": ["Eland'orr", "Valhein"],
            "enemy_bans": ["Sinestrea", "Florentino"],
            "ally_picks": ["Yena", "Aoi", "Liliana"],
            "enemy_picks": ["Skud", "Billow", "Hayate"],
            "global_bans": [],
        },
    ]

    for sc in scenarios:
        gb = [h for h in sc["global_bans"] if h in hero_to_id]
        missing_lanes, recs, _ = predict_next_action(
            model,
            ckpt,
            hero_names,
            hero_to_id,
            heroes_df,
            stats_df,
            action_mode=sc["mode"],
            side=sc["side"],
            phase=sc["phase"],
            ally_picks=sc["ally_picks"],
            enemy_picks=sc["enemy_picks"],
            ally_bans=sc["ally_bans"],
            enemy_bans=sc["enemy_bans"],
            global_bans=gb,
            top_k=5,
        )
        print_scenario_report(
            sc["title"],
            sc["mode"],
            sc["side"],
            sc["phase"],
            sc["ally_picks"],
            sc["enemy_picks"],
            sc["ally_bans"],
            sc["enemy_bans"],
            gb,
            missing_lanes,
            recs,
        )


def main():
    parser = argparse.ArgumentParser(description="SOTA RoV Draft GNN-Transformer Predictor CLI")
    parser.add_argument("--demo", action="store_true", help="Run built-in pro draft prediction scenarios")
    parser.add_argument("--mode", choices=["pick", "ban"], default="pick", help="Action to predict: pick or ban")
    parser.add_argument("--side", choices=["blue", "red"], default="blue", help="Acting team side: blue or red")
    parser.add_argument("--phase", type=int, choices=[1, 2], default=None, help="Draft phase (1 or 2)")
    parser.add_argument(
        "--ally-picks", type=str, default="", help="Comma-separated heroes already picked by acting team"
    )
    parser.add_argument(
        "--enemy-picks", type=str, default="", help="Comma-separated heroes already picked by enemy team"
    )
    parser.add_argument("--ally-bans", type=str, default="", help="Comma-separated heroes banned by acting team")
    parser.add_argument("--enemy-bans", type=str, default="", help="Comma-separated heroes banned by enemy team")
    parser.add_argument(
        "--global-bans", type=str, default="", help="Comma-separated heroes unavailable due to Global Ban"
    )
    parser.add_argument(
        "--blue-global-bans", type=str, default="", help="Comma-separated heroes already used by Blue team"
    )
    parser.add_argument(
        "--red-global-bans", type=str, default="", help="Comma-separated heroes already used by Red team"
    )
    parser.add_argument(
        "--league",
        choices=["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"],
        default="GLOBAL",
        help="Regional league meta conditioning: RPL (TH), AOG (VN), GCS (TW), INTL (international), or GLOBAL",
    )
    parser.add_argument("--top-k", type=int, default=5, help="Number of recommendations to display")
    args = parser.parse_args()

    if args.demo or len(sys.argv) == 1:
        run_demos()
        return

    pred_res = load_predictor()
    if pred_res[0] is None:
        print("Prediction aborted: No trained SOTA model checkpoint available yet.", flush=True)
        return
    model, ckpt, hero_names, hero_to_id, heroes_df, stats_df = pred_res
    ap = resolve_hero_list(args.ally_picks, hero_to_id)
    ep = resolve_hero_list(args.enemy_picks, hero_to_id)
    ab = resolve_hero_list(args.ally_bans, hero_to_id)
    eb = resolve_hero_list(args.enemy_bans, hero_to_id)
    gb = resolve_hero_list(args.global_bans, hero_to_id)
    bgb = resolve_hero_list(args.blue_global_bans, hero_to_id)
    rgb = resolve_hero_list(args.red_global_bans, hero_to_id)

    missing_lanes, recs, effective_phase = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode=args.mode,
        side=args.side,
        phase=args.phase,
        ally_picks=ap,
        enemy_picks=ep,
        ally_bans=ab,
        enemy_bans=eb,
        global_bans=gb,
        blue_global_bans=bgb,
        red_global_bans=rgb,
        top_k=args.top_k,
        league=args.league,
    )
    print_scenario_report(
        "Custom Draft Query",
        args.mode,
        args.side,
        effective_phase,
        ap,
        ep,
        ab,
        eb,
        gb,
        missing_lanes,
        recs,
    )


if __name__ == "__main__":
    main()
