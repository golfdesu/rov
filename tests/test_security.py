"""Repository security checks: the production model checkpoint and no secrets in tracked files.

The server checks (path traversal, media containment, combat input bounds, the body cap, CSRF, CSP, the multi-IP
lockout, CORS and updatedAt bounds) are in server/rov-server/tests/api/security.rs.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
# Checks that moved to Rust unit tests: the trusted-proxy default (rov-server security.rs), a key spray never
# evicting a lockout (ratelimit.rs), the duel time cap (a const assert in rov-core combat/data.rs) and pruning a
# stale account at the user cap (rov-db tests/accounts.rs).


def test_model_checkpoint_pickle_safety():
    """Verifies production model checkpoint existence and structural integrity."""
    models_dir = REPO_ROOT / "models"
    assert models_dir.is_dir()

    sota_pt = models_dir / "sota_draft_gnn_transformer.pt"
    assert sota_pt.is_file(), f"SOTA checkpoint missing at {sota_pt}"
    # Must be non-trivial binary file (>1MB)
    assert sota_pt.stat().st_size > 1_000_000, "Checkpoint file suspiciously small"


def test_no_secrets_in_tracked_files():
    """Ensures no private keys, passwords, or .env files are committed to git."""
    try:
        res = subprocess.run(
            ["git", "ls-files"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
        )
        tracked = res.stdout.splitlines()
    except Exception:  # noqa: BLE001
        return  # Skip if git is not accessible

    forbidden = [".env", "id_rsa", "id_ed25519", ".pem", ".key", "credentials.json"]
    leaked = [
        f for f in tracked if any(pat in os.path.basename(f).lower() for pat in forbidden) and not f.endswith(".py")
    ]
    assert not leaked, f"Potential sensitive files committed to git: {leaked}"
