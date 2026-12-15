# Archived — Legacy Deep Sets + MLP Baseline Trainer (2026-12-15)

`src/ml/train_draft_model.py` trained the original Deep Sets + MLP draft baseline (`models/draft_predictor.pt`). Production serves the SOTA GNN-Transformer ONNX model, and nothing in the app, tests or scripts imported this trainer or loaded its checkpoint, so it was moved here during the redundant-code cleanup before the Rust backend port.

- **Last live commit:** `8bae828`.
- **Also removed:** the unused `config.baseline_model_path` setting in `src/backend/config.py`.

## How to restore (from repo root)
```powershell
git mv archive/legacy-deepsets-baseline-2026-12-15/files/src/ml/train_draft_model.py src/ml/train_draft_model.py
python src/ml/train_draft_model.py
```
Then re-add the entries in `docs/ARCHITECTURE_MAP.md` and `.wikiskill/wiki/system_architecture_and_data.md`.
