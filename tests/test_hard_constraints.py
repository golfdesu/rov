"""Deterministic guards for the AGENTS.md hard constraints that lint rules cannot express.

torch.compile and src/backend -> src/ml imports are banned by ruff TID251 (pyproject.toml, src/backend/ruff.toml).
"""

import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _production_params() -> dict:
    data = json.loads((ROOT / "configs" / "selected_production_params.json").read_text(encoding="utf-8"))
    return data["models"]["sota_rov_gnn_transformer"]["selected_for_production_safest"]["params"]


def test_production_capacity_is_locked():
    """Rule 3: production is d_model=256, num_layers=1, nhead=4 (3+ layers overfit)."""
    params = _production_params()
    assert (params["d_model"], params["num_layers"], params["nhead"]) == (256, 1, 4)


def test_augment_factor_never_exceeds_two(monkeypatch):
    """Rule 2: augment_factor > 2 pushes val loss above 4.30; production and HPO use 1 (HPO may try 2)."""
    assert _production_params()["augment_factor"] == 1
    hpo = (ROOT / "src" / "ml" / "hpo_sota_optuna.py").read_text(encoding="utf-8")
    for values in re.findall(r'suggest_categorical\(\s*"augment_factor",\s*\[([^\]]*)\]', hpo):
        assert all(int(v) <= 2 for v in values.split(",")), values
    assert all(int(v) <= 2 for v in re.findall(r"augment_factor\s*=\s*(\d+)", hpo))

    from src.ml.train_sota_model import parse_args

    monkeypatch.setattr(sys, "argv", ["train_sota_model.py", "--augment-factor", "3"])
    with pytest.raises(SystemExit):
        parse_args()


def test_predict_cli_uses_mode_flag_not_action():
    """Rule 5: the CLI action flag is --mode pick|ban, never --action."""
    cli = (ROOT / "src" / "ml" / "predict_draft_cli.py").read_text(encoding="utf-8")
    assert 'add_argument("--mode", choices=["pick", "ban"]' in cli
    assert '"--action"' not in cli
