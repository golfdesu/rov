import shlex
import sqlite3
import subprocess
import sys
from contextlib import closing

from scripts import deploy_prod
from tests.rust_backend import CLI_BIN


def test_production_paths_match_the_wiki_and_exclude_docs_tests_and_offline_code():
    wiki = (deploy_prod.ROOT / ".wikiskill/wiki/production_deployment_and_ui.md").read_text(encoding="utf-8")
    sparse_section = wiki.split("### Production VM Sparse-Checkout Invariant", 1)[1].split("**One-time migration", 1)[0]
    assert len(set(deploy_prod.SPARSE_PATHS)) == 24
    assert all(f"`{pattern}`" in sparse_section for pattern in deploy_prod.SPARSE_PATHS)
    assert deploy_prod.is_production_path("server/rov-db/src/conn.rs")
    assert deploy_prod.is_production_path("src/frontend/src/App.tsx")
    assert deploy_prod.is_production_path("data/pro_hero_pools_2026.json")
    assert not any(
        deploy_prod.is_production_path(path)
        for path in (
            "docs/FEATURE.md",
            "src/ml/train_sota_model.py",
            "src/shared/tiers.py",
            "server/PORTING.md",
            "src/frontend/AGENTS.md",
            "src/frontend/src/utils/scrimStats.test.ts",
            "data/pro_rosters_2026.json",
            "data/other.json",
        )
    )


def test_dry_run_has_no_network_and_refuses_docs_only(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["deploy_prod.py", "--live", "live"])
    calls = []
    changed = "docs/changelog/current.md\0"

    def fake_run(*args):
        calls.append(args)
        if args[:2] == ("git", "rev-parse"):
            return args[-1].split("^")[0]
        assert args[:2] == ("git", "diff")
        return changed

    monkeypatch.setattr(deploy_prod, "run", fake_run)
    assert deploy_prod.main() == 1
    assert "Refused" in capsys.readouterr().out
    changed += "server/rov-db/src/schema.rs\0"
    assert deploy_prod.main() == 0
    output = capsys.readouterr().out
    assert "Dry run" in output and deploy_prod.BACKUP_COMMAND in output
    assert "Draft entry for docs/releases/" in output
    assert len(calls) == 6

    # Any rov-db change (queries, migrations) needs the backup.
    changed = "server/rov-db/src/teams.rs\0"
    assert deploy_prod.main() == 0
    assert deploy_prod.BACKUP_COMMAND in capsys.readouterr().out


def test_sparse_mismatch_prints_exact_owner_command(capsys):
    old = [path for path in deploy_prod.SPARSE_PATHS if not path.startswith("/src/")]
    old.extend(("/src/**", "/frontend/**"))
    assert len(old) == len(deploy_prod.SPARSE_PATHS) + 1
    assert not deploy_prod.check_sparse_checkout("\n".join(old))
    assert deploy_prod.SPARSE_COMMAND in capsys.readouterr().out
    assert deploy_prod.check_sparse_checkout("\n".join(reversed(deploy_prod.SPARSE_PATHS)))


def test_post_deploy_public_checks_fail_for_wrong_bundle_or_visible_admin(monkeypatch):
    bundle = "index-good.js"
    responses = {
        "/health": (200, "{}"),
        "/": (200, f'<script type="module" src="/assets/{bundle}"></script>'),
        "/admin/users": (404, ""),
        f"/assets/{bundle}": (200, ""),
    }
    monkeypatch.setattr(deploy_prod, "http_get", responses.__getitem__)
    assert deploy_prod.verify_public(bundle)
    responses["/"] = (200, '<script type="module" src="/assets/index-stale.js"></script>')
    assert not deploy_prod.verify_public(bundle)
    responses["/"] = (200, f'<script type="module" src="/assets/{bundle}"></script>')
    responses["/admin/users"] = (200, "")
    assert not deploy_prod.verify_public(bundle)


def test_online_backup_writes_to_unique_files(tmp_path):
    source = tmp_path / "rov_app.db"
    with closing(sqlite3.connect(source)) as db:
        db.execute("CREATE TABLE recorded (game TEXT)")
        db.execute("INSERT INTO recorded VALUES ('g1')")
        db.commit()
    original = source.read_bytes()
    command = shlex.split(deploy_prod.BACKUP_COMMAND)
    assert command[-3:] == ["backup", "/app/db/rov_app.db", "/app/db"]
    for _ in range(2):  # the release step runs `rov-cli backup` in the container; here the local release build
        subprocess.run([str(CLI_BIN), "backup", str(source), str(tmp_path)], check=True, capture_output=True)
    backups = list(tmp_path.glob("rov_app.db.bak-*"))
    assert len(backups) == 2
    for backup in backups:
        with closing(sqlite3.connect(backup)) as db:
            assert db.execute("SELECT game FROM recorded").fetchall() == [("g1",)]
    assert source.read_bytes() == original


def test_ssh_uses_the_owner_vm_key(monkeypatch):
    calls = []
    monkeypatch.setattr(deploy_prod, "run", lambda *args: calls.append(args) or "")
    deploy_prod.ssh("true")
    args = calls[0]
    assert args[:3] == ("ssh", "-i", str(deploy_prod.SSH_KEY))
    assert deploy_prod.SSH_KEY.name == "rov-draft-vm_key.pem"
    assert args[-2:] == (deploy_prod.VM, "true")


def test_systemd_runtime_uses_native_backup_command(monkeypatch, capsys):
    assert deploy_prod.backup_command("docker") == deploy_prod.BACKUP_COMMAND
    assert deploy_prod.backup_command("systemd") == deploy_prod.SYSTEMD_BACKUP_COMMAND
    monkeypatch.setattr(sys, "argv", ["deploy_prod.py", "--live", "live", "--runtime", "systemd"])

    def fake_run(*args):
        if args[:2] == ("git", "rev-parse"):
            return args[-1].split("^")[0]
        return "server/rov-db/src/schema.rs\0"

    monkeypatch.setattr(deploy_prod, "run", fake_run)
    assert deploy_prod.main() == 0
    assert deploy_prod.SYSTEMD_BACKUP_COMMAND in capsys.readouterr().out
