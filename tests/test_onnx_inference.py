"""The Rust server serves the exported ONNX model with no PyTorch at all.

Torch-to-ONNX numerical parity is checked when the model is exported (`scripts/export_onnx.py` fails above a
1e-3 logit difference), and the Rust predictor is pinned to the Python one by
server/rov-core/tests/predict_parity.rs and to the golden snapshot by server/rov-server/tests/api/predictor_golden.rs.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from tests.rust_backend import fresh_ip

MODELS = Path(__file__).resolve().parents[1] / "models"


def test_rust_server_loads_and_serves_the_onnx_model(shared_backend):
    if not (MODELS / "sota_draft_gnn_transformer.onnx").exists():
        pytest.skip("Exported ONNX artifact not found; run python scripts/export_onnx.py")
    client, _ = shared_backend
    health = client.get("/health")
    assert health.status_code == 200 and health.json()["model_loaded"] is True
    reply = client.post("/predict", json={"mode": "pick", "phase": 1, "side": "blue", "top_k": 3}, headers=fresh_ip())
    assert reply.status_code == 200, reply.text
    assert len(reply.json()["recommendations"]) == 3
