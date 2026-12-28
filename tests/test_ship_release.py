import io
import re
import sys
from pathlib import Path

import pytest

from scripts import ship_release

ROOT = Path(__file__).resolve().parents[1]


def test_local_build_context_is_exactly_the_vm_sparse_checkout():
    specs = ship_release.pathspecs()
    assert len(specs) == len(ship_release.SPARSE_PATHS)
    assert "server" in specs and "src/frontend" in specs and "Dockerfile" in specs
    assert "data/pro_hero_pools_2026.json" in specs
    assert "data/pro_rosters_2026.json" not in specs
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


def test_caddyfile_body_cap_matches_rust_draft_session_limit():
    security_rs = (ROOT / "server" / "rov-server" / "src" / "security.rs").read_text(encoding="utf-8")
    match = re.search(r"pub const MAX_DRAFT_SESSION_BODY_BYTES:\s*usize\s*=\s*([^;]+);", security_rs)
    assert match is not None
    factors = [int(part.strip()) for part in match.group(1).split("*")]
    rust_limit = 1
    for factor in factors:
        rust_limit *= factor

    for rel in ("deploy/systemd/Caddyfile", "deploy/Caddyfile"):
        caddy = (ROOT / rel).read_text(encoding="utf-8")
        size_match = re.search(r"max_size\s+(\d+)\b", caddy)
        assert size_match is not None, f"{rel} must specify exact byte max_size matching security.rs"
        assert int(size_match.group(1)) == rust_limit, f"{rel} max_size != {rust_limit}"


def test_systemd_unit_enables_memory_accounting_and_sandboxing_without_blind_cgroup_cap():
    unit = (ROOT / "deploy" / "systemd" / "rov-server.service").read_text(encoding="utf-8")
    for expected in (
        "MemoryAccounting=true",
        "UMask=0027",
        "NoNewPrivileges=true",
        "ProtectSystem=strict",
        "ProtectKernelTunables=true",
        "ProtectControlGroups=true",
        "RestrictSUIDSGID=true",
        "LockPersonality=true",
    ):
        assert expected in unit


def test_choose_release_dir_preserves_live_directory_on_same_commit_redeploy():
    assert ship_release.choose_release_dir("f3fba3a", set(), "") == "/opt/rov/releases/f3fba3a"
    # Re-shipping the live commit never overwrites /opt/rov/releases/f3fba3a in place.
    redeploy = ship_release.choose_release_dir(
        "f3fba3a",
        {"f3fba3a"},
        "/opt/rov/releases/f3fba3a",
        stamp="20261225T090000Z",
    )
    assert redeploy == "/opt/rov/releases/f3fba3a-20261225T090000Z"


def test_select_releases_to_prune_keeps_newest_four_and_protected_targets():
    newest_first = [
        "aaaaaaa-20261225T100000Z",
        "bbbbbbb",
        "ccccccc",
        "ddddddd",
        "eeeeeee",
        "fffffff",
        ".staging-aaaaaaa-20261225T095900Z",
        "not-a-release-dir!",
    ]
    pruned = ship_release.select_releases_to_prune(
        newest_first,
        protected_paths={"/opt/rov/releases/aaaaaaa-20261225T100000Z", "/opt/rov/releases/fffffff"},
        keep=4,
    )
    # Newest 4 (aaaaaaa.., bbbbbbb, ccccccc, ddddddd) and rollback target (fffffff) survive; only eeeeeee is pruned.
    assert pruned == ["/opt/rov/releases/eeeeeee"]


def test_vm_posthog_env_command_does_not_silence_sudo_errors():
    cmd = ship_release.vm_posthog_env_command("systemd")
    assert "2>/dev/null" not in cmd
    assert "|| true" not in cmd
    assert "sudo test -f /etc/rov/env" in cmd


def test_stream_pipe_handles_broken_pipe_and_waits_both_processes():
    class BrokenStdin:
        closed = False

        def write(self, _data: bytes) -> int:
            raise BrokenPipeError("remote closed early")

        def close(self) -> None:
            self.closed = True

    class FakeProc:
        def __init__(self, rc: int, stdout=None, stdin=None):
            self._rc = rc
            self.stdout = stdout
            self.stdin = stdin
            self.terminated = False
            self.waited = False

        def poll(self):
            return None if not self.terminated else self._rc

        def terminate(self) -> None:
            self.terminated = True

        def wait(self) -> int:
            self.waited = True
            return self._rc

    prod = FakeProc(0, stdout=io.BytesIO(b"payload-bytes"))
    cons = FakeProc(1, stdin=BrokenStdin())
    with pytest.raises(RuntimeError, match="consumer=1"):
        ship_release._stream_pipe(prod, cons, "test transfer")  # type: ignore[arg-type]
    assert prod.terminated
    assert prod.waited and cons.waited
    assert cons.stdin.closed
