# WikiSkill Knowledge Base Index — RoV Pro Draft Intelligence

Welcome to the **WikiSkill Knowledge Base** for **RoV Pro Draft Intelligence** (`golfdesu/rov`).
Constructed under the 3-layer **WikiSkill** institutional memory architecture (*Google Research, arXiv:2608.27454*), this directory compiles verified system architecture, non-negotiable domain invariants, H100 HPO benchmarks, combat engine physics, and production deployment lessons into cross-linked markdown pages and automated gating scripts so AI agents never repeat solved mistakes.

For file locations use the [architecture map](../../docs/ARCHITECTURE.md); for user workflows, API routes and covering tests use the [feature map](../../docs/FEATURE.md). Use the [changelog index](../../CHANGELOG.md) for development history and the [production release index](../../docs/PRODUCTION_RELEASES.md) for deploys. Deploy and hotfix history lives in 14-day period files under [`docs/releases/`](../../docs/releases/); the newest entry is the live production state. VM facts and rules live in Section 6 of [`production_deployment_and_ui.md`](production_deployment_and_ui.md). The changelog points to 14-day work logs under `docs/changelog/`, from Sunday through the second Saturday in Bangkok time.

---

## Wiki Catalog (`.wikiskill/wiki/`)

| Article | Topic | Purpose |
| :--- | :--- | :--- |
| [`system_architecture_and_data.md`](system_architecture_and_data.md) | **System Architecture & SSOT Data** | End-to-end map of the 130-hero dataset, screenshot provenance, `RoVDraftGNNTransformer`, Rust (axum) + SQLite/OAuth backend, Live Draft Room, React 19 UI, and uv/Node 24 tooling and CI |
| [`sota_v2_architecture_and_principles.md`](sota_v2_architecture_and_principles.md) | **SOTA v2 Architecture & Principles** | Parsimonious SOTA v2 upgrades, research foundations (R-GCN, AlphaZero/JueWuDraft, Temperature Scaling, Label Smoothing), Dual Global Ban, and anti-symmetric value head |
| [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md) | **Draft Invariants & Pitfalls** | Ranked matchup evidence, tournament Flex lanes, chronological picks, and dataset guardrails |
| [`production_hyperparameters_and_hpo.md`](production_hyperparameters_and_hpo.md) | **Production Hyperparameters & HPO** | Served SOTA v2 Trial #62 (45d Winter-2025-cutoff full refit), verified selector metrics, and model capacity locks |
| [`erawan_hpc_playbook.md`](erawan_hpc_playbook.md) | **ERAWAN HPC & H100 Playbook** | `compute4` (`gpu-h100`) SLURM rules, `torch.compile()` ban, fail-fast and CUDA guards in every `.sbatch`, `GPUTensorBatcher`, and vectorized evaluation requirements |
| [`combat_engine_and_mechanics.md`](combat_engine_and_mechanics.md) | **Combat Engine & 130x130 Matchups** | Mitigation math, stat stacking, `skill_mechanics.py` passives/overrides, 16,770 matchup duels, 235 counter-item flips, and known data gaps |
| [`production_deployment_and_ui.md`](production_deployment_and_ui.md) | **Production Deployment & UI/UX** | ONNX serving, Ranked telemetry, account quotas, Practice state, SQLite operations, navigation, themes, page transitions, shared UI primitives, and what is held on `design-2.0` |

---

## Decisions & experiments

Each wiki article ends with a **Decisions & experiments** section before Related Wiki Articles. Consult the matching article before revisiting a settled design question. Record new decisions and experiments, including failures, there. Link any superseding decision to the earlier record.

Use a dated heading (`### <Decision title> (<YYYY-MM-DD>)`) followed by **Tried**, **Result**, **Chosen**, **Why**, and **Sources** bullets in that order. Cite the relevant commits, changelog or releases, link to existing article sections for current rules and configuration, and keep each entry to about 12 lines.

---

## Operational Traces (`.wikiskill/traces/`)

| Trace | Scope |
| :--- | :--- |
| [`h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md) | Historical H100 HPO and True Pick Order experiments |
| [`production_cutover_and_ux_trace.md`](../traces/production_cutover_and_ux_trace.md) | Distilled engineering lessons from `CHANGELOG.md` and `docs/PRODUCTION_RELEASES.md` (`981b773` -> `5d6d320`, including stochastic telemetry, `/#admin` UX, and the 2026-12-09 admin growth counters) |
| [`rust_backend_port_trace.md`](../traces/rust_backend_port_trace.md) | Lessons from replacing the Python backend with the Rust workspace in `server/`: strict parity fixtures, Python numeric quirks, bugs found, tooling on `rov-cli`, and the cutover checklist |
| [`ranked_and_adl_flex_trace.md`](../traces/ranked_and_adl_flex_trace.md) | Regression cases for Ranked matchup labels, Ranked telemetry, and Game 1 Dragon Lane Flex |

---

## Executable Skills & Gating (`.wikiskill/skills/`)

- **Usage Guide**: [`skills/SKILL.md`](../skills/SKILL.md)
- **Preflight Scanner**: [`skills/scripts/preflight_check.py`](../skills/scripts/preflight_check.py) — Scans `src/`, `scripts/`, and `*.sbatch` for prohibited patterns (`torch.compile`, `set_per_process_memory_fraction`, `augment_factor > 2`, invalid SLURM partitions), validates `configs/selected_production_params.json`, and checks wiki coverage and decision-section placement.
- **Gating Validator**: [`skills/scripts/validate_gating.py`](../skills/scripts/validate_gating.py) — Orchestrates `preflight_check.py`, `rov-data-guardian`, `regression-guard` (72 golden states + 3 duel benchmarks), and `tests/test_skills_sync.py`.

---

## Live Verification Commands

```bash
# 1. Run WikiSkill preflight scan
python .wikiskill/skills/scripts/preflight_check.py

# 2. Run full WikiSkill gating suite
python .wikiskill/skills/scripts/validate_gating.py

# 3. Always re-quote live model metrics from the HPO selector
python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py

# 4. Stale docs, skills and wiki (docs-sync skill)
python .agents/skills/docs-sync/scripts/audit_docs_drift.py

# 5. One-command code gate (ruff, pytest, oxlint, vitest, build, bundle budget, OpenAPI drift, audits)
python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py
```
