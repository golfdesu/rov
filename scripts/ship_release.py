"""Deploy a MiniDraft release, building the image either on the VM (cloud) or on this machine (local).

  python scripts/ship_release.py --build-on vm      # the VM pulls and builds, as before
  python scripts/ship_release.py --build-on local   # Docker Desktop builds here, the image is streamed over SSH
  add --dry-run to print the plan without touching anything

Both ways deploy the newest origin/main commit that changes production paths (or --commit), tag the running
image as deploy-app:rollback-<vm commit> first, fast-forward the VM checkout (compose files), start the new
container and check the public site. A local build packs only the sparse-checkout paths of that commit, so the
image matches a VM build; the PostHog build args are read from the VM's deploy/.env and never printed.
"""

from __future__ import annotations

import argparse
import os
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zlib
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
)

IMAGE = "deploy-app"
SYSTEMD_RELEASES = "/opt/rov/releases"
SYSTEMD_CURRENT = "/opt/rov/current"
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


def build_local(commit: str, tag: str, runtime: str = "docker") -> None:
    env_cmd = (
        "sudo grep -E '^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=' /etc/rov/env 2>/dev/null "
        "|| grep -E '^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=' ~/rov/deploy/.env || true"
        if runtime == "systemd"
        else "grep -E '^(VITE_POSTHOG_KEY|VITE_POSTHOG_HOST)=' ~/rov/deploy/.env || true"
    )
    lines = ssh(env_cmd, quiet=True)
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


def ship_image(tag: str) -> None:
    """Stream `docker save` gzip-compressed into `docker load` on the VM."""
    save = subprocess.Popen(("docker", "save", tag), stdout=subprocess.PIPE)
    load = subprocess.Popen(ssh_args("gunzip | sudo docker load"), stdin=subprocess.PIPE)
    packer = zlib.compressobj(6, zlib.DEFLATED, 31)
    sent = 0
    started = time.monotonic()
    assert save.stdout and load.stdin
    for chunk in iter(lambda: save.stdout.read(1 << 20), b""):
        data = packer.compress(chunk)
        load.stdin.write(data)
        sent += len(data)
    tail = packer.flush()
    load.stdin.write(tail)
    load.stdin.close()
    sent += len(tail)
    if save.wait() != 0 or load.wait() != 0:
        raise RuntimeError("image transfer failed")
    print(f"Sent {sent / 1e6:.0f} MB in {time.monotonic() - started:.0f} s")


def ship_systemd_release(tag: str, short: str) -> None:
    """Extract binaries and /app runtime assets from a locally built image and unpack into /opt/rov/releases/<short>."""
    rel_dir = f"{SYSTEMD_RELEASES}/{short}"
    pack_script = (
        "mkdir -p /tmp/pkg/bin && cp /usr/local/bin/rov-server /usr/local/bin/rov-cli /tmp/pkg/bin/ "
        "&& tar -czf - -C /tmp/pkg bin -C /app data models configs src/frontend"
    )
    unpack_cmd = (
        f"sudo rm -rf {shlex.quote(rel_dir)} && sudo mkdir -p {shlex.quote(rel_dir)} "
        f"&& sudo tar -xzf - -C {shlex.quote(rel_dir)} "
        f"&& sudo chown -R root:root {shlex.quote(rel_dir)} "
        f"&& sudo chmod 755 {shlex.quote(rel_dir)}/bin/rov-server {shlex.quote(rel_dir)}/bin/rov-cli "
        f"&& ! ldd {shlex.quote(rel_dir)}/bin/rov-server {shlex.quote(rel_dir)}/bin/rov-cli | grep -q 'not found' "
        f"&& {shlex.quote(rel_dir)}/bin/rov-server --openapi >/dev/null"
    )
    pack = subprocess.Popen(
        ("docker", "run", "--rm", "--platform", "linux/amd64", "--entrypoint", "sh", tag, "-c", pack_script),
        stdout=subprocess.PIPE,
    )
    unpack = subprocess.Popen(ssh_args(unpack_cmd), stdin=subprocess.PIPE)
    sent = 0
    started = time.monotonic()
    assert pack.stdout and unpack.stdin
    for chunk in iter(lambda: pack.stdout.read(1 << 20), b""):
        unpack.stdin.write(chunk)
        sent += len(chunk)
    unpack.stdin.close()
    if pack.wait() != 0 or unpack.wait() != 0:
        raise RuntimeError("systemd release transfer or binary verification failed")
    print(f"Shipped and verified {rel_dir} ({sent / 1e6:.1f} MB in {time.monotonic() - started:.0f} s)")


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


def verify_site() -> bool:
    for _ in range(30):
        if http_get("/health")[0] == 200:
            break
        time.sleep(2)
    health = http_get("/health")[0]
    page_status, page = http_get("/")
    bundles = sorted(set(BUNDLE.findall(page)))
    assets = [http_get(f"/assets/{bundle}")[0] for bundle in bundles]
    print(f"/health {health}; / {page_status}; bundle {', '.join(bundles) or 'none'} {assets}")
    return health == page_status == 200 and bool(bundles) and all(status == 200 for status in assets)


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
            f"extract binaries + /app assets into {SYSTEMD_RELEASES}/{short} and verify with ldd",
            f"VM: git merge --ff-only {short}",
            f"VM: atomically swap {SYSTEMD_CURRENT} -> {SYSTEMD_RELEASES}/{short} and restart rov-server, then check site",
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
            ship_systemd_release(f"{IMAGE}:{short}", short)
            subprocess.run(("docker", "image", "rm", f"{IMAGE}:{short}"), capture_output=True)
            step("Update VM checkout")
            ssh(
                f"cd ~/rov && git fetch -q origin && git merge -q --ff-only {shlex.quote(commit)} && git log -1 --oneline"
            )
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
        rel_dir = f"{SYSTEMD_RELEASES}/{short}"
        ssh(
            f"sudo ln -sfn {shlex.quote(rel_dir)} {shlex.quote(SYSTEMD_CURRENT)}.next "
            f"&& sudo mv -Tf {shlex.quote(SYSTEMD_CURRENT)}.next {shlex.quote(SYSTEMD_CURRENT)} "
            f"&& sudo systemctl restart rov-server"
        )
        step("Verify")
        ok = verify_site()
        print(f"\n{'Deployed' if ok else 'CHECK FAILED for'} {short}.")
        if prev_release:
            print(
                f"Rollback on the VM: sudo ln -sfn {shlex.quote(prev_release)} {SYSTEMD_CURRENT} "
                f"&& sudo systemctl restart rov-server"
            )
    else:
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
