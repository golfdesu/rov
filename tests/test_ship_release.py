import sys

from scripts import ship_release


def test_local_build_context_is_exactly_the_vm_sparse_checkout():
    specs = ship_release.pathspecs()
    assert len(specs) == len(ship_release.SPARSE_PATHS)
    assert "server" in specs and "src/frontend" in specs and "Dockerfile" in specs
    assert all(not spec.startswith("/") and not spec.endswith("**") for spec in specs)
    assert not any(spec.startswith(("src/ml", "tests", "docs", "scripts")) for spec in specs)


def test_default_target_is_a_commit_with_production_changes():
    commit = ship_release.target_commit(None)
    files = ship_release.git("diff-tree", "--no-commit-id", "--name-only", "-r", "--root", commit).splitlines()
    assert any(ship_release.is_production_path(path) for path in files)


def test_systemd_runtime_refuses_vm_build(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["ship_release.py", "--build-on", "vm", "--runtime", "systemd", "--dry-run"])
    assert ship_release.main() == 1
    assert "--runtime systemd requires --build-on local" in capsys.readouterr().out
