---
name: docs-sync
description: Finds and fixes stale agent docs, skills and wiki pages in the RoV repository (AGENTS.md, src/frontend/AGENTS.md, docs/ARCHITECTURE_MAP.md, docs/FEATURE_MAP.md, READMEs, DESIGN.md, ROADMAP.md, .agents/skills/*, .wikiskill/wiki/*). Use when the user asks to update or sync docs, skills, the wiki or AGENTS.md, after a refactor that moves or adds files, after adding a skill, script, test or npm script, or when a skill looks outdated.
---

# Docs, Skills & Wiki Sync

Docs drift whenever code moves. This skill finds the drift with one script, then fixes it from the code and data, never from memory.

## Phase 1 — Detect

```bash
python .agents/skills/docs-sync/scripts/audit_docs_drift.py            # errors fail, warnings listed
python .agents/skills/docs-sync/scripts/audit_docs_drift.py --strict   # warnings fail too
```

It scans living markdown, which is every tracked `*.md` except `.claude/` (mirror), `docs/changelog/`, `docs/releases/`, `docs/archive/`, `.wikiskill/traces/`, `archive/`, `data/` and `CHANGELOG.md`. History stays as written. It reports `file:line` for:

| Check | Source of truth |
| :--- | :--- |
| <!-- docs-sync: ignore (examples) -->Pre-restructure paths (`src/api.py`, `src.predictor`, `src/search/`, `frontend/src` without `src/`, `--prefix frontend`) and `cd src/frontend ... cd ..` (lands in `src/`) | `git ls-files src/backend src/ml` |
| Broken relative and `file:///` markdown links | The working tree |
| Archive / training game counts | `data/dataset_metadata.json` |
| VM sparse-checkout path count | `SPARSE_PATHS` in `scripts/deploy_prod.py` |
| `npm run <script>` names | `src/frontend/package.json` |
| Tree entries in `docs/ARCHITECTURE_MAP.md` exist; tracked backend/ml/tests/scripts/models files appear in it (warning) | `git ls-files` |
| Every skill listed in `AGENTS.md`, `README.md` and the architecture map; the `N skills` count; a closing **Related Skills** section; `.claude/skills/` mirror | `.agents/skills/*/SKILL.md` |
| `sync_metadata.py --check` and the WikiSkill preflight | Their own scripts |

The script catches what is mechanical. Also read the diff of recent commits (`git log --stat -15`) and ask what changed that the docs should mention: new commands, tests, CI checks, rules or UI behaviour.

A line that is deliberately historical (for example an old sparse count in a migration note) can carry `<!-- docs-sync: ignore -->`.

## Phase 2 — Fix

1. **Ground every value.** Re-read counts from `data/dataset_metadata.json` (or run `python scripts/sync_metadata.py`), model metrics from `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py`, file lists from `git ls-files`, commands from `package.json`, `pyproject.toml` and `.github/workflows/`. Never invent or round numbers.
2. **Files to keep in step:**
   - `AGENTS.md` (Section 1 status, Section 2 table, Section 3 commands).
   - `src/frontend/AGENTS.md` and `docs/ARCHITECTURE_MAP.md`.
   - `docs/FEATURE_MAP.md`, for new workflows, routes and covering tests.
   - `README.md` and `src/frontend/README.md`.
   - `DESIGN.md` and `docs/ROADMAP.md`.
   - Every `.agents/skills/*/SKILL.md` and the `.wikiskill/wiki/` pages, including `INDEX.md`.
3. **Skills:** edit only in `.agents/skills/`, then `cp -r .agents/skills/. .claude/skills/`. A new skill also needs:
   - Its row in `AGENTS.md` Section 2, with the count updated.
   - Its entries in `README.md` and the architecture map.
   - **Related Skills** links in its neighbours.
4. **English only** in every markdown file; say "Business", never the legacy tier name (`tests/test_repo_guardrails.py`).
5. **Production boundary.** Do not edit `configs/**`, `src/**` code, `models/**`, `deploy/**` or `/data/*` serving files in a docs sync. They ship to the VM, and a change there counts as a production change. List such drift for the owner instead.
6. **Never** read or touch `data/vod_analytics/`.

## Phase 3 — Verify & Record

```bash
python .agents/skills/docs-sync/scripts/audit_docs_drift.py --strict
python -m pytest -q --tb=short tests/test_docs_drift.py tests/test_repo_guardrails.py tests/test_skills_sync.py
python .agents/skills/frontend-e2e-inspector/scripts/audit_copy_i18n.py
python .wikiskill/skills/scripts/validate_gating.py
```

Then prepend an English entry to the current `docs/changelog/YYYY-MM-DD.md` period and commit locally. Do not push or deploy unless the user asks; docs-only commits never need a VM `git pull`.

**Related Skills**: [`full-stack-bugfix-optimizer`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/full-stack-bugfix-optimizer/SKILL.md) (runs this audit in its gate), [`rov-data-guardian`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-data-guardian/SKILL.md) (dataset counts and `sync_metadata.py`), [`hpo-parsimony-selector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/hpo-parsimony-selector/SKILL.md) (model metrics to quote), [`frontend-e2e-inspector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/frontend-e2e-inspector/SKILL.md) (UI copy rules)
