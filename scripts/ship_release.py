"""Deploy a MiniDraft release, building the image either on the VM (cloud) or on this machine (local).

  python scripts/ship_release.py --build-on vm      # legacy Docker: the VM pulls and builds
  python scripts/ship_release.py --build-on local --runtime systemd   # local Docker build -> systemd VM
  add --dry-run to print the plan without touching anything

Deploys the newest origin/main commit that changes production paths (or --commit). A local build packs only the
sparse-checkout paths of that commit, reads optional PostHog build args from the VM without printing secrets,
unpacks into an immutable release directory under /opt/rov/releases/, verifies ldd + binaries, flips
/opt/rov/current atomically, verifies the live bundle, auto-rolls back on failed healthcheck, and prunes old
releases keeping the 4 newest plus active/rollback targets.
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zlib
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from deploy_prod import (
    BUNDLE,
    DB_PACKAGE,
    ROOT,
    SITE,
    SPARSE_PATHS,
    SSH_KEY,
    VM,
    backup_command,
    is_production_path,
    verify_public,
)

IMAGE = "deploy-app"
SYSTEMD_RELEASES = "/opt/rov/releases"
SYSTEMD_CURRENT = "/opt/rov/current"
KEEP_RELEASES = 4
RELEASE_NAME_RE = re.compile(r"^[0-9a-f]{7,40}(?:-[0-9]{8}T[0-9]{6}Z)?$")
BUILD_ARGS = ("VITE_POSTHOG_KEY", "VITE_POSTHOG_HOST")
DOCKER_DESKTOP = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Docker" / "Docker" / "Docker Desktop.exe"


def pathspecs() -> list[str]:
    """Sparse-checkout patterns as git pathspecs ("/server/**" -> "server")."""
    return [pattern.lstrip("/").removesuffix("/**") for pattern in SPARSE_PATHS]


def git(*args: str) -> str:
    return subprocess.run(
        ("git", *args), cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8"
    ).stdout.strip()


def ssh_args(command: str) -> list[str]:
    return ["ssh", "-i", str(SSH_KEY), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", VM, command]


def ssh(command: str, timeout: int = 120, quiet: bool = False) -> str:
    result = subprocess.run(
        ssh_args(command), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout
    )
    if result.returncode != 0:
        raise RuntimeError(f"VM command failed ({result.returncode}): {command}\n{result.stderr.strip()}")
    if not quiet and result.stdout.strip():
        print(result.stdout.rstrip())
    return result.stdout


def target_commit(ref: str | None) -> str:
    if ref:
        return git("rev-parse", "--verify", f"{ref}^{{commit}}")
    # Newest commit whose own changes include a production file (docs- or tests-only commits never ship).
    for candidate in git("log", "--format=%H", "-n", "200", "origin/main", "--", *pathspecs()).splitlines():
        files = git("diff-tree", "--no-commit-id", "--name-only", "-r", "--root", candidate).splitlines()
        if any(is_production_path(path) for path in files):
            return candidate
    raise RuntimeError("no production commit found in the last 200 origin/main commits on production paths")


def step(text: str) -> None:
    print(f"\n== {text}", flush=True)


def docker_ready() -> bool:
    return subprocess.run(("docker", "info"), capture_output=True).returncode == 0


def start_docker() -> bool:
    """Start Docker Desktop if needed; return True when this script started it."""
    if docker_ready():
        return False
    print("Starting Docker Desktop...", flush=True)
    subprocess.Popen([str(DOCKER_DESKTOP)])
    for _ in range(90):
        time.sleep(2)
        if docker_ready():
            return True
    raise RuntimeError("Docker Desktop did not become ready within 3 minutes")


def stop_docker() -> None:
    print("Stopping Docker Desktop and WSL to free memory...", flush=True)
    for name in ("Docker Desktop.exe", "com.docker.backend.exe", "com.docker.build.exe"):
        subprocess.run(("taskkill", "/IM", name, "/F"), capture_output=True)
    # The backend keeps the WSL VM alive while it exits, so shut WSL down until vmmemWSL is gone.
    for _ in range(10):
        time.sleep(3)
        subprocess.run(("wsl", "--shutdown"), capture_output=True)
        tasks = subprocess.run(("tasklist",), capture_output=True, text=True, errors="replace").stdout
        if "vmmem" not in tasks.lower() and "com.docker" not in tasks.lower():
            return
    print("WSL is still running; run `wsl --shutdown` by hand.")


def vm_posthog_env_command(runtime: str) -> str:
    """Read optional VITE_POSTHOG_* keys without masking sudo/permission errors or falling back to stale .env."""
    if runtime == "systemd":
        return (
            "if sudo test -f /etc/rov/env; then "
            "sudo awk '/^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=/' /etc/rov/env; "
            "elif test -f ~/rov/deploy/.env; then "
            "awk '/^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=/' ~/rov/deploy/.env; "
            "fi"
        )
    return "if test -f ~/rov/deploy/.env; then awk '/^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=/' ~/rov/deploy/.env; fi"


def build_local(commit: str, tag: str, runtime: str = "docker") -> None:
    lines = ssh(vm_posthog_env_command(runtime), quiet=True)
    env = dict(os.environ)
    for line in lines.splitlines():
        key, _, value = line.partition("=")
        env[key] = value.strip().strip("'\"")
    print("Build args from VM .env: " + ", ".join(f"{k}={'set' if env.get(k) else 'empty'}" for k in BUILD_ARGS))
    with tempfile.TemporaryDirectory(prefix="rov-build-") as context:
        archive = Path(context) / "src.tar"
        git("archive", "--format=tar", "-o", str(archive), commit, "--", *pathspecs())
        with tarfile.open(archive) as tar:
            tar.extractall(context, filter="data")
        archive.unlink()
        command = ["docker", "build", "--platform", "linux/amd64", "-t", tag, "--build-arg", "VITE_DRAFT_ONLY=true"]
        for key in BUILD_ARGS:
            command += ["--build-arg", key]  # value comes from env, so it never shows in the process list
        subprocess.run([*command, context], check=True, env=env)


def _stream_pipe(
    producer: subprocess.Popen[bytes],
    consumer: subprocess.Popen[bytes],
    label: str,
    gzip_stream: bool = False,
) -> int:
    """Stream producer stdout -> consumer stdin with safe BrokenPipeError cleanup and independent process waits."""
    packer = zlib.compressobj(6, zlib.DEFLATED, 31) if gzip_stream else None
    sent = 0
    write_error: BaseException | None = None
    assert producer.stdout and consumer.stdin
    try:
        for chunk in iter(lambda: producer.stdout.read(1 << 20), b""):
            data = packer.compress(chunk) if packer else chunk
            if data:
                consumer.stdin.write(data)
                sent += len(data)
        if packer:
            tail = packer.flush()
            if tail:
                consumer.stdin.write(tail)
                sent += len(tail)
    except (BrokenPipeError, OSError) as exc:
        write_error = exc
    finally:
        try:
            consumer.stdin.close()
        except OSError as exc:
            if write_error is None:
                write_error = exc
        if write_error is not None and producer.poll() is None:
            producer.terminate()
        try:
            producer.stdout.close()
        except OSError:
            pass
        prod_rc = producer.wait()
        cons_rc = consumer.wait()
    if write_error is not None or prod_rc != 0 or cons_rc != 0:
        raise RuntimeError(f"{label} failed (producer={prod_rc}, consumer={cons_rc}, error={write_error})")
    return sent


def ship_image(tag: str) -> None:
    """Stream `docker save` gzip-compressed into `docker load` on the VM."""
    save = subprocess.Popen(("docker", "save", tag), stdout=subprocess.PIPE)
    load = subprocess.Popen(ssh_args("gunzip | sudo docker load"), stdin=subprocess.PIPE)
    started = time.monotonic()
    sent = _stream_pipe(save, load, "image transfer", gzip_stream=True)
    print(f"Sent {sent / 1e6:.0f} MB in {time.monotonic() - started:.0f} s")


def choose_release_dir(short: str, existing_dirs: set[str], prev_release: str, stamp: str | None = None) -> str:
    """Return an unused immutable release directory path under /opt/rov/releases/."""
    base = f"{SYSTEMD_RELEASES}/{short}"
    if short not in existing_dirs and prev_release.rstrip("/") != base:
        return base
    ts = stamp or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return f"{SYSTEMD_RELEASES}/{short}-{ts}"


def select_releases_to_prune(
    entries_newest_first: list[str],
    protected_paths: set[str],
    keep: int = KEEP_RELEASES,
) -> list[str]:
    """Select validated older release directories to remove, always preserving `keep` newest + protected targets."""
    protected_names = {Path(p.rstrip("/")).name for p in protected_paths if p}
    valid = [name for name in entries_newest_first if RELEASE_NAME_RE.match(name)]
    kept = set(valid[:keep]) | protected_names
    return [f"{SYSTEMD_RELEASES}/{name}" for name in valid if name not in kept]


def ship_systemd_release(tag: str, short: str, prev_release: str) -> tuple[str, str | None]:
    """Unpack a locally built image into a hidden staging dir, verify binaries, and move to an immutable release dir."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    existing_out = ssh(
        f"sudo mkdir -p {shlex.quote(SYSTEMD_RELEASES)} "
        f"&& find {shlex.quote(SYSTEMD_RELEASES)} -mindepth 1 -maxdepth 1 -printf '%f\\n'",
        quiet=True,
    )
    existing_dirs = {line.strip() for line in existing_out.splitlines() if line.strip()}
    rel_dir = choose_release_dir(short, existing_dirs, prev_release, stamp=stamp)
    stage_dir = f"{SYSTEMD_RELEASES}/.staging-{short}-{stamp}"

    pack_script = (
        "mkdir -p /tmp/pkg/bin && cp /usr/local/bin/rov-server /usr/local/bin/rov-cli /tmp/pkg/bin/ "
        "&& tar -czf - -C /tmp/pkg bin -C /app data models configs src/frontend"
    )
    q_stage = shlex.quote(stage_dir)
    q_rel = shlex.quote(rel_dir)
    unpack_cmd = (
        f"set -eu; trap 'sudo rm -rf {q_stage}' EXIT; "
        f"sudo rm -rf {q_stage} && sudo mkdir -p {q_stage} "
        f"&& sudo tar -xzf - -C {q_stage} "
        f"&& sudo chown -R root:root {q_stage} "
        f"&& sudo chmod 755 {q_stage}/bin/rov-server {q_stage}/bin/rov-cli "
        f'&& ldd_out="$(ldd {q_stage}/bin/rov-server {q_stage}/bin/rov-cli)" '
        f"&& ! printf '%s\\n' \"$ldd_out\" | grep -q 'not found' "
        f"&& {q_stage}/bin/rov-server --openapi >/dev/null "
        f"&& {q_stage}/bin/rov-cli --help >/dev/null "
        f"&& sudo mv -T {q_stage} {q_rel}"
    )
    pack = subprocess.Popen(
        ("docker", "run", "--rm", "--platform", "linux/amd64", "--entrypoint", "sh", tag, "-c", pack_script),
        stdout=subprocess.PIPE,
    )
    unpack = subprocess.Popen(ssh_args(unpack_cmd), stdin=subprocess.PIPE)
    started = time.monotonic()
    sent = _stream_pipe(pack, unpack, "systemd release transfer or binary verification", gzip_stream=False)
    html = ssh(f"cat {q_rel}/src/frontend/dist-prod/index.html 2>/dev/null || true", quiet=True)
    bundles = sorted(set(BUNDLE.findall(html)))
    expected_bundle = bundles[0] if len(bundles) == 1 else None
    print(f"Shipped and verified {rel_dir} ({sent / 1e6:.1f} MB in {time.monotonic() - started:.0f} s)")
    return rel_dir, expected_bundle


def activate_systemd_release(target_dir: str) -> None:
    next_link = f"{SYSTEMD_CURRENT}.next.{os.getpid()}"
    q_target = shlex.quote(target_dir)
    q_next = shlex.quote(next_link)
    q_cur = shlex.quote(SYSTEMD_CURRENT)
    ssh(
        f"sudo rm -f {q_next} && sudo ln -s {q_target} {q_next} && sudo mv -Tf {q_next} {q_cur} && sudo systemctl restart rov-server"
    )


def prune_systemd_releases(active_dir: str, prev_release: str) -> None:
    listing = ssh(
        f"find {shlex.quote(SYSTEMD_RELEASES)} -mindepth 1 -maxdepth 1 -type d -printf '%T@\\t%f\\n' "
        f"&& find {shlex.quote(SYSTEMD_RELEASES)} -mindepth 1 -maxdepth 1 -type d -name '.staging-*' -mtime +1 -exec sudo rm -rf {{}} +",
        quiet=True,
    )
    rows: list[tuple[float, str]] = []
    for line in listing.splitlines():
        ts_str, sep, name = line.partition("\t")
        if not sep or name.startswith("."):
            continue
        try:
            rows.append((float(ts_str), name.strip()))
        except ValueError:
            continue
    rows.sort(key=lambda item: item[0], reverse=True)
    to_remove = select_releases_to_prune([name for _, name in rows], {active_dir, prev_release}, keep=KEEP_RELEASES)
    if to_remove:
        quoted = " ".join(shlex.quote(path) for path in to_remove)
        ssh(f"sudo rm -rf -- {quoted}", quiet=True)
        print(f"Pruned {len(to_remove)} old release(s): {', '.join(Path(p).name for p in to_remove)}")


def http_get(path: str) -> tuple[int, str]:
    request = urllib.request.Request(
        SITE + path, headers={"Cache-Control": "no-cache", "User-Agent": "minidraft-release-check/1.0"}
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        return error.code, ""
    except OSError:
        return 0, ""


def verify_site(expected_bundle: str | None = None) -> bool:
    for _ in range(30):
        if http_get("/health")[0] == 200:
            break
        time.sleep(2)
    if expected_bundle:
        try:
            return verify_public(expected_bundle)
        except OSError:
            return False
    health = http_get("/health")[0]
    admin = http_get("/admin/users")[0]
    page_status, page = http_get("/")
    bundles = sorted(set(BUNDLE.findall(page)))
    assets = [http_get(f"/assets/{bundle}")[0] for bundle in bundles]
    print(f"/health {health}; /admin/users {admin}; / {page_status}; bundle {', '.join(bundles) or 'none'} {assets}")
    return health == page_status == 200 and admin == 404 and bool(bundles) and all(status == 200 for status in assets)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--build-on", choices=("vm", "local"), required=True, help="where the image is built")
    parser.add_argument("--runtime", choices=("docker", "systemd"), default="docker", help="VM serving runtime")
    parser.add_argument("--commit", help="commit to deploy (default: newest origin/main commit on production paths)")
    parser.add_argument("--dry-run", action="store_true", help="print the plan only")
    parser.add_argument("--keep-docker", action="store_true", help="local: leave Docker Desktop running afterwards")
    args = parser.parse_args()
    if args.runtime == "systemd" and args.build_on == "vm":
        print("Refused: --runtime systemd requires --build-on local (do not compile on a 1 GiB VM).")
        return 1

    git("fetch", "-q", "origin")
    commit = target_commit(args.commit)
    short = commit[:7]
    if subprocess.run(("git", "merge-base", "--is-ancestor", commit, "origin/main"), cwd=ROOT).returncode != 0:
        print(f"Refused: {short} is not on origin/main (push it first; the VM fast-forwards to it).")
        return 1

    step("VM preflight")
    state = ssh(
        "cd ~/rov && git status --porcelain && echo HEAD=$(git rev-parse HEAD) "
        "&& git sparse-checkout list | wc -l | sed 's/^/SPARSE=/'",
        quiet=True,
    )
    fields = dict(line.split("=", 1) for line in state.splitlines() if line.startswith(("HEAD=", "SPARSE=")))
    dirty = [line for line in state.splitlines() if not line.startswith(("HEAD=", "SPARSE="))]
    vm_head = fields.get("HEAD", "")
    if dirty or int(fields.get("SPARSE", "0")) != len(SPARSE_PATHS):
        print(f"Refused: VM checkout dirty or sparse list size {fields.get('SPARSE')} != {len(SPARSE_PATHS)}.")
        print("\n".join(dirty))
        return 1
    if subprocess.run(("git", "merge-base", "--is-ancestor", vm_head, commit), cwd=ROOT).returncode != 0:
        print(f"Refused: VM is at {vm_head[:7]}, which is not an ancestor of {short}.")
        return 1
    changed = git("diff", "--name-only", vm_head, commit).splitlines()
    db_changed = any(path.startswith(DB_PACKAGE) for path in changed)
    print(f"VM {vm_head[:7]} -> deploy {short} ({len(changed)} files changed), build on {args.build_on}")

    rollback = f"{IMAGE}:rollback-{vm_head[:7]}"
    if args.runtime == "systemd":
        plan = [
            "online SQLite backup (rov-db changed)" if db_changed else None,
            f"local docker build of {short} (sparse paths only)",
            f"extract binaries + /app assets into immutable {SYSTEMD_RELEASES}/{short}[...] and verify ldd + binaries",
            f"VM: atomically swap {SYSTEMD_CURRENT}, restart rov-server, and verify expected bundle (auto-rollback on failure)",
            f"VM: git merge --ff-only {short} and prune older releases (keep {KEEP_RELEASES} + rollback)",
        ]
    else:
        plan = [
            "online SQLite backup (rov-db changed)" if db_changed else None,
            f"tag running image as {rollback}",
            f"local docker build of {short} (sparse paths only) and stream it to the VM"
            if args.build_on == "local"
            else None,
            f"VM: git merge --ff-only {short}",
            "VM: docker compose build app" if args.build_on == "vm" else f"VM: tag {IMAGE}:{short} as {IMAGE}:latest",
            "VM: docker compose up -d --no-build app, then check the public site",
        ]
    print("Plan:\n" + "\n".join(f"  {i}. {item}" for i, item in enumerate(filter(None, plan), 1)))
    if args.dry_run:
        return 0

    started_docker = False
    prev_release = ""
    rel_dir = ""
    expected_bundle: str | None = None
    try:
        if args.build_on == "local":
            step("Local build")
            started_docker = start_docker()
            t0 = time.monotonic()
            build_local(commit, f"{IMAGE}:{short}", runtime=args.runtime)
            print(f"Built in {time.monotonic() - t0:.0f} s")

        if db_changed:
            step("Database backup")
            ssh(backup_command(args.runtime), timeout=600)

        if args.runtime == "systemd":
            prev_release = ssh(f"readlink -f {shlex.quote(SYSTEMD_CURRENT)} 2>/dev/null || true", quiet=True).strip()
            step("Ship systemd release")
            rel_dir, expected_bundle = ship_systemd_release(f"{IMAGE}:{short}", short, prev_release)
            subprocess.run(("docker", "image", "rm", f"{IMAGE}:{short}"), capture_output=True)
        else:
            step("Rollback tag")
            ssh(f"sudo docker tag {IMAGE}:latest {rollback} && echo tagged {rollback}")

            if args.build_on == "local":
                step("Ship image")
                ship_image(f"{IMAGE}:{short}")
                subprocess.run(("docker", "image", "rm", f"{IMAGE}:{short}"), capture_output=True)

            step("Update VM checkout")
            ssh(
                f"cd ~/rov && git fetch -q origin && git merge -q --ff-only {shlex.quote(commit)} && git log -1 --oneline"
            )

            if args.build_on == "vm":
                step("VM build (the site stays up meanwhile)")
                t0 = time.monotonic()
                ssh("cd ~/rov/deploy && sudo docker compose build -q app", timeout=3600)
                print(f"Built in {time.monotonic() - t0:.0f} s")
            else:
                ssh(
                    f"sudo docker tag {IMAGE}:{short} {IMAGE}:latest && sudo docker image rm {IMAGE}:{short} >/dev/null"
                )
    finally:
        if started_docker and not args.keep_docker:
            stop_docker()

    if args.runtime == "systemd":
        step("Swap systemd release")
        ok = False
        try:
            activate_systemd_release(rel_dir)
            step("Verify")
            ok = verify_site(expected_bundle)
        except (RuntimeError, subprocess.SubprocessError, OSError) as exc:
            print(f"Activation/verification error: {exc}")
            ok = False

        if ok:
            step("Update VM checkout & prune old releases")
            ssh(
                f"cd ~/rov && git fetch -q origin && git merge -q --ff-only {shlex.quote(commit)} && git log -1 --oneline"
            )
            prune_systemd_releases(rel_dir, prev_release)
            print(f"\nDeployed {short} ({rel_dir}).")
            if prev_release and prev_release != rel_dir:
                print(
                    f"Rollback on the VM: sudo ln -sfn {shlex.quote(prev_release)} {SYSTEMD_CURRENT} "
                    f"&& sudo systemctl restart rov-server"
                )
            return 0

        print(f"\nCHECK FAILED for {short} ({rel_dir}).")
        if prev_release and prev_release != rel_dir:
            if db_changed:
                print(
                    "Automatic rollback skipped because rov-db changed in this release; inspect DB schema compatibility before rolling back."
                )
            else:
                print(f"Rolling back {SYSTEMD_CURRENT} -> {prev_release}...")
                activate_systemd_release(prev_release)
                verify_site(None)
            print(
                f"Manual rollback command: sudo ln -sfn {shlex.quote(prev_release)} {SYSTEMD_CURRENT} "
                f"&& sudo systemctl restart rov-server"
            )
        return 1

    step("Swap container")
    ssh("cd ~/rov/deploy && sudo docker compose up -d --no-build app 2>&1")
    step("Verify")
    ok = verify_site()
    print(f"\n{'Deployed' if ok else 'CHECK FAILED for'} {short}.")
    print(
        f"Rollback on the VM: sudo docker tag {rollback} {IMAGE}:latest && cd ~/rov && git reset -q --keep {vm_head[:7]}"
    )
    print("  && cd deploy && sudo docker compose up -d --no-build app")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
