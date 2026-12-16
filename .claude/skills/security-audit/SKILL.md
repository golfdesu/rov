---
name: security-audit
description: >-
  Audits path traversal, model pickle safety, input bounds, CORS/headers and secret leaks. Use before a release or when changing endpoints, uploads, auth or file serving.
---

# RoV Security Audit Skill

This skill adapts the **Cloudflare Multi-Phase Security Audit Framework** (`cloudflare/security-audit-skill`) to the RoV Pro Draft Intelligence codebase (Rust axum server + ONNX SOTA GNN-Transformer + React Vite + Local Media Storage).

---

## 1. Quick Programmatic Audit (Run First and Last)

```bash
python .agents/skills/security-audit/scripts/audit_security.py
pytest -q tests/test_security.py
cd server && cargo test -q --release -p rov-server --test api security && cd ..
```

These automated checks test:
1. **Path Traversal & Boundary Containment**: Fuzzes `/combat/hero-screenshots/{hero}` and `/combat/item-screenshots/{item_name}` with encoded and raw directory traversal vectors.
2. **PyTorch Pickle Safety**: Inspects model checkpoints in `models/` to ensure no arbitrary code execution or unvalidated callable opcodes exist.
3. **Input Boundaries & DoS Resistance**: Validates Pydantic schema boundaries on `/combat/duel`, `/combat/stats`, and `/predict` against negative numbers, excessive arrays, and `inf`/`nan` floats.
4. **Static Media Shadowing & Containment**: Verifies that `/heroes-media` and `/items-media` are properly contained and cannot expose parent directory assets.
5. **Secret Leakage Prevention**: Confirms that no API keys, private tokens, or `.env` files are tracked in git.

---

## 2. Multi-Phase Audit Methodology (Cloudflare Standard)

When conducting deep code reviews or adding new external endpoints, follow this 5-phase protocol:

### Phase 1: Reconnaissance (Attack Surface Mapping)
- Map all external entry points:
  - Public routes registered in `server/rov-server/src/lib.rs` (`/predict`, `/combat/*`, `/heroes/*`, `/draft/*`).
  - Static file mounts (`/`, `/heroes-media`, `/items-media`).
  - CLI entry points with user input arguments (`src/ml/predict_draft_cli.py`).
- Trace data flows from user input directly to filesystem calls, model forwards, and math loops.

### Phase 2: Coverage-Led Hunting (Vulnerability Classes)
Deploy targeted inspection across the project's critical vulnerability categories:

1. **Path Traversal & In-Game Media Security**:
   - Every file-system lookup accepting user strings MUST use `is_relative_to()` boundary checks and strict token validation (`..`, `/`, `\`).
   - Suffix filtering must be explicitly whitelisted (`.jpg`, `.jpeg`, `.png`).
2. **PyTorch Safe Model Deserialization**:
   - Check all `torch.load()` calls across `src/` and `scripts/`.
   - Ensure checkpoint provenance is validated, and avoid unpickling arbitrary user-supplied `.pt` files.
3. **Pydantic Validation & Resource Exhaustion (DoS)**:
   - Numerical parameters (`level`, `skill_level`, `skill_hits`) must have explicit Pydantic bounds (`ge=1, le=15`, etc.).
   - Simulation loops (e.g. `DUEL_MAX_SECONDS = 60.0` in `server/rov-core/src/combat/`) must have strict hard timeout caps to avoid CPU hanging.
4. **Cross-Origin & Header Policy**:
   - Review the CORS policy (`server/rov-server/src/lib.rs`, origins from `ROV_CORS_ORIGINS` in `config.rs`) and request guards in `security.rs`.
   - In production builds, verify static file headers prevent MIME-sniffing (`X-Content-Type-Options: nosniff`).

### Phase 3: Candidate Validation (False Positive Filtering)
- For every potential lead identified during hunting:
  - Formulate the threat hypothesis: *What attacker capability is enabled?*
  - Identify existing mitigations: *Does request validation (`validate.rs`, `model.rs`), axum, or path containment already block this?*
  - Discard purely theoretical issues that violate no real trust boundary.

### Phase 4: Independent Record Verification (Proof-of-Concept)
- For every validated finding:
  - Write an automated regression test in `server/rov-server/tests/api/security.rs` (server behaviour) or `tests/test_security.py` (repository checks).
  - Execute the test to verify the failure before fixing, and verify 100% green after remediation.

### Phase 5: Structured Reporting & Remediation
- Document findings with clear CVSS severity, exact code locations (`file:///...`), root cause, and verified remediation diffs.
- Append a permanent record in `CHANGELOG.md`.

---

## 3. Critical Security Invariants (NON-NEGOTIABLE)

1. **Path Traversal Shield**: Never construct a `Path` from user input without asserting `.resolve().is_relative_to(BASE_DIR)`.
2. **Pickle Boundary**: Never call `torch.load()` on unverified remote files. All production checkpoints in `models/` must be audited for safe globals.
3. **Infinite Loop Floor**: Every simulation loop in `server/rov-core/src/combat/` or search loops in `server/rov-core/src/predictor/` MUST possess an explicit step/time bound (`DUEL_MAX_SECONDS`, `max_steps`, `depth`).

---

## 4. Related Skills

- [`rov-draft-serving`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-draft-serving/SKILL.md): Implements the Rust server endpoints, static asset routing, and inference pipeline.
- [`frontend-e2e-inspector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/frontend-e2e-inspector/SKILL.md): Audits production frontend bundles, media assets, and endpoint health.
- [`regression-guard`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/regression-guard/SKILL.md): Protects against algorithmic regression and bounds simulation runtime.
- [`arch-perf-auditor`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/arch-perf-auditor/SKILL.md): Audits fail-closed config defaults, sync revisions, SQLite plans, and leakage hygiene.
- [`full-stack-bugfix-optimizer`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/full-stack-bugfix-optimizer/SKILL.md): Orchestrates full-stack bug scanning, fixes, and bundle/API optimizations across the repo.
