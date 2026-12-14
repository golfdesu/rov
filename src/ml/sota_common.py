"""Shared setup for SOTA training: MLflow probe, repo paths, global seed, draft steps and league helpers.

Importing this module seeds random/numpy/torch and creates models/ and best_params/, as the trainer always did.
Re-exported by src.ml.train_sota_model; import from there in scripts and jobs.
"""

import logging
import random
import sqlite3
import sys
import warnings
from pathlib import Path

import numpy as np
import torch

# Suppress PyTorch prototype nested tensor warning in TransformerEncoder
warnings.filterwarnings("ignore", message=".*nested tensors.*")
warnings.filterwarnings("ignore", category=UserWarning, module="torch.nn.modules.transformer")

try:
    import mlflow

    # MLflow SQL-based backend requires SQLite >= 3.31.0; silence and disable if incompatible
    sqlite_ver = tuple(map(int, sqlite3.sqlite_version.split(".")[:2]))
    if sqlite_ver < (3, 31):
        logging.getLogger("mlflow").setLevel(logging.ERROR)
        HAS_MLFLOW = False
    else:
        HAS_MLFLOW = True
except Exception:  # noqa: BLE001
    HAS_MLFLOW = False
    mlflow = None  # never used while HAS_MLFLOW is False; keeps `from src.ml.sota_common import mlflow` safe

BASE_DIR = Path(__file__).resolve().parents[2]
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))
DATA_DIR = BASE_DIR / "data"
MODEL_DIR = BASE_DIR / "models"
BEST_PARAMS_DIR = BASE_DIR / "best_params"
MODEL_DIR.mkdir(parents=True, exist_ok=True)
BEST_PARAMS_DIR.mkdir(parents=True, exist_ok=True)

SEED = 42
random.seed(SEED)
np.random.seed(SEED)
torch.manual_seed(SEED)

# 18 canonical draft steps in tournament mode:
# (step_idx, phase, action_type, side)  where action_type: 0=BAN, 1=PICK; side: 0=BLUE, 1=RED
DRAFT_STEPS = [
    (0, 1, 0, 0),  # Blue Ban 1
    (1, 1, 0, 1),  # Red Ban 1
    (2, 1, 0, 0),  # Blue Ban 2
    (3, 1, 0, 1),  # Red Ban 2
    (4, 1, 1, 0),  # Blue Pick 1
    (5, 1, 1, 1),  # Red Pick 1
    (6, 1, 1, 1),  # Red Pick 2
    (7, 1, 1, 0),  # Blue Pick 2
    (8, 1, 1, 0),  # Blue Pick 3
    (9, 1, 1, 1),  # Red Pick 3
    (10, 2, 0, 1),  # Red Ban 3
    (11, 2, 0, 0),  # Blue Ban 3
    (12, 2, 0, 1),  # Red Ban 4
    (13, 2, 0, 0),  # Blue Ban 4
    (14, 2, 1, 1),  # Red Pick 4
    (15, 2, 1, 0),  # Blue Pick 4
    (16, 2, 1, 0),  # Blue Pick 5
    (17, 2, 1, 1),  # Red Pick 5
]

from src.backend.league_utils import (
    LEAGUE_NAMES,
    LEAGUE_SAMPLE_WEIGHTS,
    PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
    encode_league_id,
)
from src.backend.league_utils import get_league_vector as get_league_vector
from src.ml.hero_releases import game_ordinal, load_hero_release_ordinals, load_hero_rework_ordinals

MAX_HISTORY_LEN = 17

__all__ = [
    "BASE_DIR",
    "BEST_PARAMS_DIR",
    "DATA_DIR",
    "DRAFT_STEPS",
    "HAS_MLFLOW",
    "LEAGUE_NAMES",
    "LEAGUE_SAMPLE_WEIGHTS",
    "MAX_HISTORY_LEN",
    "MODEL_DIR",
    "PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS",
    "SEED",
    "encode_league_id",
    "game_ordinal",
    "get_league_vector",
    "load_hero_release_ordinals",
    "load_hero_rework_ordinals",
    "mlflow",
]
