"""Plan a MiniDraft release locally, or run explicitly enabled read-only production checks."""

from __future__ import annotations

import argparse
import re
import shlex
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VM = "azureuser@20.2.210.230"
SSH_KEY = Path.home() / ".ssh" / "rov-draft-vm_key.pem"
SITE = "https://minidraft.app"
SPARSE_PATHS = (
    "/Dockerfile",
    "/.dockerignore",
    "/deploy/**",
    "/configs/**",
    "/server/**",
    "/src/frontend/**",
    "/models/sota_draft_gnn_transformer.onnx",
    "/models/sota_draft_gnn_transformer.meta.npz",
    "/data/heroes_130_summary.csv",
    "/data/hero_draft_stats.csv",
    "/data/dataset_metadata.json",
    "/data/matches_training.json",
    "/data/heroes_130_full.json",
    "/data/hero_level_stats.json",
    "/data/hero_skills_full.json",
    "/data/items.json",
    "/data/arcana.json",
    "/data/enchantments.json",
    "/data/mechanical_matchups_130x130.csv",
    "/data/counter_item_flips.csv",
    "/data/pro_counter_matchups.csv",
    "/data/pro_direct_lane_counters.csv",
    "/data/pro_synergy_combos.csv",
    "/data/pro_hero_pools_2026.json",
)
SPARSE_COMMAND = "cd ~/rov && " + shlex.join(["git", "sparse-checkout", "set", "--no-cone", *SPARSE_PATHS])
# A release that touches these needs the online SQLite backup first (schema, migrations and SQL live in rov-db).
DB_PATHS: tuple[str, ...] = ()
DB_PACKAGE = "server/rov-db/"
# `rov-cli backup`: a checked online copy (VACUUM INTO + integrity_check) next to the live database.
BACKUP_COMMAND = "cd ~/rov/deploy && " + shlex.join(
    ["sudo", "docker", "compose", "exec", "-T", "app", "rov-cli", "backup", "/app/db/rov_app.db", "/app/db"]
)
SYSTEMD_BACKUP_COMMAND = "sudo -u rov /opt/rov/current/bin/rov-cli backup /var/lib/rov/rov_app.db /var/lib/rov"
BUNDLE = re.compile(r"/assets/(index-[A-Za-z0-9_-]+\.js)\b")


def backup_command(runtime: str = "docker") -> str:
    return SYSTEMD_BACKUP_COMMAND if runtime == "systemd" else BACKUP_COMMAND


def run(*args: str) -> str:
    return subprocess.run(
        args, cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8", timeout=45
    ).stdout


def ssh_args(command: str, connect_timeout: int = 8) -> list[str]:
    return ["ssh", "-i", str(SSH_KEY), "-o", "BatchMode=yes", "-o", f"ConnectTimeout={connect_timeout}", VM, command]


def ssh(command: str) -> str:
    return run(*ssh_args(command))


def commit(ref: str) -> str:
    return run("git", "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}").strip()


def is_production_path(path: str) -> bool:
    file = Path(path)
    if file.suffix.lower() == ".md" or re.search(r"\.(?:test|spec)\.[^.]+$", file.name):
        return False
    anchored = f"/{path}"
    return any(
        anchored.startswith(pattern[:-2]) if pattern.endswith("/**") else anchored == pattern
        for pattern in SPARSE_PATHS
    )


def check_sparse_checkout(listing: str) -> bool:
    actual = {line.strip() for line in listing.splitlines() if line.strip()}
    desired = set(SPARSE_PATHS)
    if actual == desired:
        print(f"Sparse checkout: all {len(desired)} production patterns match.")
        return True
    for label, difference in (("Missing", desired - actual), ("Unexpected", actual - desired)):
        if difference:
            print(f"{label} patterns: {', '.join(sorted(difference))}")
    print(f"One-time migration command for the owner:\n{SPARSE_COMMAND}")
    return False


def http_get(path: str) -> tuple[int, str]:
    request = urllib.request.Request(
        SITE + path, headers={"Cache-Control": "no-cache", "User-Agent": "minidraft-release-check/1.0"}
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        return error.code, ""


def verify_public(expected_bundle: str) -> bool:
    health_status, _ = http_get("/health")
    page_status, page = http_get("/")
    bundles = set(BUNDLE.findall(page))
    admin_status, _ = http_get("/admin/users")
    asset_status, _ = http_get(f"/assets/{expected_bundle}")
    print(f"/health: {health_status}; /admin/users (anonymous): {admin_status}")
    print(f"Homepage: {page_status}; bundles: {', '.join(sorted(bundles)) or 'none'}")
    print(f"Expected asset {expected_bundle}: {asset_status}")
    return health_status == page_status == asset_status == 200 and admin_status == 404 and bundles == {expected_bundle}


def release_draft(live: str, head: str, db_changed: bool, bundle: str | None, verified: bool) -> None:
    print(
        f"\nDraft entry for docs/releases/\n"
        f"### YYYY-MM-DD HH:MM (UTC+7) — <release title> (`{head[:12]}`)\n"
        f"- **Deployed commit:** `{head}` (confirm before recording).\n"
        f"- **Changes:** <summarize production changes>.\n"
        f"- **Served bundle:** {bundle if verified else '<verify after deploy>'}.\n"
        f"- **Database backup:** {'<record path and integrity result>' if db_changed else 'No db.py changes in release diff.'}\n"
        f"- **Verification:** {'Public checks passed; review recent app logs above.' if verified else 'Pending post-deploy checks.'}\n"
        f"- **Rollback:** Rebuild app at `{live}`; review database compatibility before rollback."
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", required=True, help="Current live commit from docs/PRODUCTION_RELEASES.md")
    parser.add_argument("--sparse-list", type=Path, help="Check a previously captured sparse-checkout list offline")
    parser.add_argument("--ssh", action="store_true", help="Explicitly allow read-only SSH checks")
    parser.add_argument(
        "--post-deploy", action="store_true", help="Also check public endpoints and read recent app logs"
    )
    parser.add_argument("--bundle", help="Expected Vite entry filename from the rebuilt artifact")
    parser.add_argument("--runtime", choices=("docker", "systemd"), default="docker", help="VM serving runtime")
    args = parser.parse_args()
    if args.ssh and args.sparse_list:
        parser.error("choose either --ssh or --sparse-list")
    if args.post_deploy and not (args.ssh and args.bundle and BUNDLE.fullmatch(f"/assets/{args.bundle}")):
        parser.error("--post-deploy requires --ssh and --bundle index-<hash>.js")

    try:
        live, head = commit(args.live), commit("HEAD")
        paths = run("git", "diff", "--name-only", "--no-renames", "-z", live, head, "--").strip("\0").split("\0")
        production = [path for path in paths if is_production_path(path)]
        if not production:
            print("Refused: no production paths changed between the live commit and HEAD.")
            return 1

        print(f"{'Read-only checks' if args.ssh else 'Dry run'}: {live[:12]} -> {head[:12]}")
        print("Production paths:\n" + "\n".join(f"  {path}" for path in production))
        db_changed = any(path in DB_PATHS or path.startswith(DB_PACKAGE) for path in paths)
        if db_changed:
            print(f"Run this online SQLite backup before deployment:\n{backup_command(args.runtime)}")

        sparse_ok = True
        if args.ssh:
            listing = ssh("cd ~/rov && git sparse-checkout list")
            sparse_ok = check_sparse_checkout(listing)
        elif args.sparse_list:
            sparse_ok = check_sparse_checkout(args.sparse_list.read_text(encoding="utf-8-sig"))
        else:
            print(f"Sparse checkout pending. If the VM still has the old list:\n{SPARSE_COMMAND}")

        verified = False
        if args.post_deploy and sparse_ok:
            verified = verify_public(args.bundle)
            print("Recent app logs (review for errors):")
            log_cmd = (
                "sudo -n journalctl -u rov-server --since '10 minutes ago' -n 100 --no-pager"
                if args.runtime == "systemd"
                else "cd ~/rov/deploy && sudo -n docker compose logs --since 10m --tail 100 app"
            )
            print(ssh(log_cmd))
        release_draft(live, head, db_changed, args.bundle, verified)
        return 0 if sparse_ok and (not args.post_deploy or verified) else 1
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        print(f"Release checks failed: {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
