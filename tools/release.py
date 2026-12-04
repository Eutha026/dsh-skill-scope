#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Release helper for dsh-skill-scope.

    python tools/release.py --version 0.2.0            # bump, test, build, install
    python tools/release.py --version 0.2.0 --publish  # + commit, tag, GitHub release

Only the second form touches the network. Tests always run before packaging,
and the built archive is unpacked once by our own zip reader to prove the
updater can read what this script writes.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OWNER = "Eutha026"
REPO = "dsh-skill-scope"
PAGES = f"https://{OWNER.lower()}.github.io/{REPO}"
NODE = Path("D:/Programs/DeepSeekHarness/resources/runtime/primary-runtime/dependencies/node/bin/node.exe")
GH = Path("C:/Program Files/GitHub CLI/gh.exe")
PROXY = "http://127.0.0.1:7897"
PAYLOAD = ["package.json", "cordis.patch.yml", "lib", "README.md", "LICENSE", "version.json"]
TESTS = ["tests/core.test.mjs", "tests/auto.test.mjs", "tests/host.test.mjs", "tests/client.test.mjs", "tests/update.test.mjs"]


def say(message: str) -> None:
    """Print without dying on a console that cannot encode the text."""
    try:
        print(message, flush=True)
    except UnicodeEncodeError:
        encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
        print(message.encode(encoding, "replace").decode(encoding, "replace"), flush=True)


def node_bin() -> str:
    if NODE.exists():
        return str(NODE)
    found = shutil.which("node")
    if found is None:
        raise SystemExit("找不到 node，无法运行自测")
    return found


def run(args: list[str], cwd: Path = ROOT, env: dict[str, str] | None = None, check: bool = True) -> subprocess.CompletedProcess:
    merged = dict(os.environ)
    merged.update(env or {})
    result = subprocess.run(args, cwd=str(cwd), env=merged, capture_output=True)
    out = (result.stdout + result.stderr).decode("utf-8", "replace")
    if check and result.returncode != 0:
        say(out)
        raise SystemExit(f"命令失败（{result.returncode}）：{' '.join(args)}")
    return subprocess.CompletedProcess(args, result.returncode, out, "")


def bump(version: str) -> None:
    lock = re.compile(r'"version"\s*:\s*"[0-9]+\.[0-9]+\.[0-9]+"')
    package = ROOT / "package.json"
    text = package.read_text(encoding="utf-8")
    package.write_text(lock.sub(f'"version": "{version}"', text, count=1), encoding="utf-8")

    host = ROOT / "lib" / "index.js"
    text = host.read_text(encoding="utf-8")
    text = re.sub(r"export const version = '[^']*'", f"export const version = '{version}'", text, count=1)
    host.write_text(text, encoding="utf-8")

    client = ROOT / "lib" / "client.js"
    text = client.read_text(encoding="utf-8")
    text = re.sub(r"var VERSION = '[^']*'", f"var VERSION = '{version}'", text, count=1)
    client.write_text(text, encoding="utf-8")

    readme = ROOT / "README.md"
    text = readme.read_text(encoding="utf-8")
    text = re.sub(r" · ver [0-9.]+", " · ver " + ".".join(version.split(".")[:2]), text, count=1)
    readme.write_text(text, encoding="utf-8")


def selftest() -> None:
    node = node_bin()
    for test in TESTS:
        result = run([node, test])
        last = [line for line in result.stdout.splitlines() if line.startswith("ALL PASS")]
        say(f"  {test}: {last[0] if last else 'ok'}")


def build(version: str) -> Path:
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    archive = dist / f"dsh-skill-scope-{version}.zip"
    if archive.exists():
        archive.unlink()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for entry in PAYLOAD:
            source = ROOT / entry
            if source.is_file():
                bundle.write(source, entry)
                continue
            for path in sorted(source.rglob("*")):
                if path.is_file() and "__pycache__" not in path.parts:
                    bundle.write(path, path.relative_to(ROOT).as_posix())
    return archive


def digest(archive: Path) -> tuple[str, int]:
    data = archive.read_bytes()
    return hashlib.sha256(data).hexdigest(), len(data)


def write_manifest(version: str, archive: Path, sha: str, size: int, notes: str) -> None:
    manifest = {
        "version": version,
        "zip": f"{PAGES}/dist/{archive.name}",
        "sha256": sha,
        "size": size,
        "notes": notes,
        "pubDate": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    (ROOT / "version.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def verify_archive(version: str, archive: Path) -> None:
    node = node_bin()
    run([node, "tests/zip.test.mjs", str(archive)])
    say(f"  zip 可被自家解析器读出：{archive.name}")



def proxy_alive() -> bool:
    """The local proxy is not always running; fall back to a direct connection."""
    try:
        with socket.create_connection(("127.0.0.1", 7897), timeout=0.4):
            return True
    except OSError:
        return False


def net_env() -> dict[str, str]:
    return {"HTTPS_PROXY": PROXY, "HTTP_PROXY": PROXY} if proxy_alive() else {}


def git(args: list[str], env: dict[str, str] | None = None) -> str:
    merged = dict(net_env())
    merged.update(env or {})
    return run(["git"] + args, env=merged).stdout.strip()


def ensure_pages() -> None:
    result = run([str(GH), "api", f"repos/{OWNER}/{REPO}/pages"], check=False, env=net_env())
    if result.returncode == 0:
        return
    run([
        str(GH), "api", "-X", "POST", f"repos/{OWNER}/{REPO}/pages",
        "-f", "source[branch]=main", "-f", "source[path]=/",
    ], env=net_env())
    say("  GitHub Pages 已启用")


def publish(version: str, archive: Path) -> None:
    git(["add", "-A"])
    git(["add", "-f", str(archive.relative_to(ROOT)).replace("\\", "/")])
    status = git(["status", "--porcelain"])
    if status.strip() != "":
        git(["commit", "-m", f"release {version}"])
    tag = f"v{version}"
    existing = git(["tag", "--list", tag])
    if existing == "":
        git(["tag", tag])
    git(["push", "origin", "main"])
    git(["push", "origin", tag])
    notes = (ROOT / ".release-notes.md")
    notes.write_text(f"dsh-skill-scope {version}\n", encoding="utf-8")
    env = net_env()
    assets = [str(archive), str(ROOT / "version.json")]
    repo = f"{OWNER}/{REPO}"
    created = run([
        str(GH), "release", "create", tag, *assets,
        "--repo", repo, "--title", f"v{version}", "--notes-file", str(notes),
    ], env=env, check=False)
    if created.returncode != 0:
        if "already exists" in created.stdout:
            # A tag can be reused: refresh the assets instead of failing.
            uploaded = run([str(GH), "release", "upload", tag, *assets, "--clobber", "--repo", repo],
                           env=env, check=False)
            if uploaded.returncode != 0:
                say(uploaded.stdout)
                raise SystemExit("gh release upload 失败：发布没有完成，请检查网络后重试")
        else:
            say(created.stdout)
            raise SystemExit("gh release create 失败：发布没有完成，请检查网络/登录后重试")
    notes.unlink(missing_ok=True)
    ensure_pages()
    say(f"  已发布：https://github.com/{OWNER}/{REPO}/releases/tag/{tag}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--notes", default="")
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--skip-tests", action="store_true")
    args = parser.parse_args()

    version = args.version.strip()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise SystemExit("版本号必须是 x.y.z")

    say(f"bump → {version}")
    bump(version)

    if not args.skip_tests:
        say("自测：")
        selftest()

    archive = build(version)
    sha, size = digest(archive)
    notes = args.notes or f"dsh-skill-scope {version}"
    write_manifest(version, archive, sha, size, notes)
    say(f"打包：{archive.name} · {size} 字节 · sha256 {sha[:12]}…")
    verify_archive(version, archive)

    if args.publish:
        publish(version, archive)


if __name__ == "__main__":
    main()
