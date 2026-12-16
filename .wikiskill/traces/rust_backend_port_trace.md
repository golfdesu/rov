# Trace: Python Backend to Rust (`server/`)

Distilled lessons from the Rust port on branch `rust-backend` (2026-12-15 to 2026-12-16). The FastAPI backend was replaced by a Cargo workspace: `rov-core` (predictor, combat, analytics, SEO), `rov-db` (SQLite), `rov-server` (axum HTTP) and `rov-cli` (offline commands). Deploying the cutover is a separate release.

---

## 1. Parity Before Deletion

- **Record, then compare strictly**: each Python module was ported against fixtures recorded from the Python code (`tests/fixtures/rust_parity/`). Comparisons kept int vs float (`85` is not `85.0`), dict order and exact JSON text, because the frontend and the generated API types read them.
- **Python numerics leak into outputs**: `round()` is banker's rounding, `sum()` over floats is compensated in Python 3.12+, `json.dumps` has its own float repr and separators, and set iteration order is hash order. `rov-core/src/pyfloat.rs` and `pyjson.rs` reproduce what the outputs depend on.
- **Whole-table database checks**: `rov-db` replayed scripted `UserDatabase` scenarios on a fake clock and compared every result and every table row; the schema and migrations stay byte-for-byte, so the production database opens unchanged.
- **Last differential run**: before `src/backend` was deleted, every recorder was re-run at HEAD; only wall-clock cookie expiry and freshly signed test tokens changed, and `cargo test --release` passed on the new recordings. The fixtures were frozen from then on; on 2026-12-16 they became Rust snapshots that `UPDATE_SNAPSHOTS=1 cargo test --release` rewrites after a deliberate change (see `server/PORTING.md`).

---

## 2. Real Bugs the Port Found

- A body over the size limit got a connection reset instead of `413` on Windows clients; the server now drains up to 1 MiB of a refused body before answering.
- Repeated query parameters keep the last value (as Starlette did), coach-brief leases are released on every path, and Windows path containment for media routes is checked on the resolved path.

---

## 3. Tests and Tooling After the Cutover

- The pytest suite drives the release binaries (`tests/rust_backend.py`: `RustServer`, `RustDb` over `rov-cli db`; `tests/rust_combat.py`: `RustCombat` over `rov-cli combat`). Build with `cargo build --release` first; `scripts/verify.py test` does it.
- Scripts that used the Python engine call `rov-cli`: `discover_mechanical_matchups.py` reproduces the old CSVs row for row in about half the time; the audits (security, regression guard, arch-perf, Playwright UX) run against `rov-server` on a temporary database.
- `npm run gen:api` reads the spec from `rov-server --openapi`; `generated.ts` regenerated with no content change.
- The image has no Python: the release backup runs `rov-cli backup` (VACUUM INTO + integrity check), and support uses `rov-cli restore-games` / `rov-cli subscription` in the container.

---

## 4. Cutover Checklist (separate approval)

- Set the new sparse-checkout list on the VM (`/server/**` replaces `/src/backend/**`, `/src/__init__.py` and the requirements files) before `git pull`.
- Back up with the old image's command, because `rov-cli backup` exists only in the new image.
- Rollback is the previous Docker image; the database needs no migration either way.
