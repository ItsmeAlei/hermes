"""Patch a packaged desktop app with freshly built bundles instead of repackaging it.

``hermes update`` rebuilds ``apps/desktop/dist`` (seconds when the renderer is reused) and then
runs electron-builder, which re-extracts Electron, re-stamps the exe and repacks the archive:
about a minute on Windows, for a tree whose only changed bytes are ``dist``. When nothing
electron-builder reads has changed since the live app was packed, this module builds the staged
app from the live one instead: every file of the live app is hard-linked (copied where linking
fails) into staging, except the three that carry the build, which are rewritten:

- ``resources/app.asar`` + ``resources/app.asar.unpacked`` -- package.json kept, new dist inside
  (``apps/desktop/scripts/patch-packaged-asar.mjs``);
- ``resources/install-stamp.json`` -- the stamp the new main bundle baked;
- ``resources/hermes-packaging.json`` -- the packaging fingerprint, carried forward.

The staged tree then goes through the same integrity check and swap a full pack does, so a
failure keeps the previous app. A full electron-builder pack writes the fingerprint receipt; an
app packed without one, or with another fingerprint, is always packed in full.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable, Optional

PACKAGING_RECEIPT = "hermes-packaging.json"
_SCHEMA = 1

# apps/desktop children that only compile into dist/ (or are not build inputs at all). Everything
# else there -- packaging config, product identity, build/packaging scripts, assets, package.json,
# Vite config, public/ -- is part of the fingerprint, conservatively.
_COMPILED_OR_UNUSED = frozenset({
    "src", "electron", "dist", "build", "release", "node_modules", "e2e", "docs", "pr-assets",
    "coverage", "test-results", "playwright-report", ".cache", "oxlint-plugins",
})
_ROOT_INPUTS = (
    "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "pm/lock.json",
    "scripts/msix-shared.mjs", "scripts/release-content-types.json",
)
# Release packaging (flavors, payloads, channels, signing) never patches.
_RELEASE_ENV = (
    "HERMES_DESKTOP_VARIANT", "HERMES_PAYLOAD_TAG", "HERMES_PAYLOAD_VERSION", "HERMES_ARCHIVE_TAG",
    "HERMES_BUILD_COMMIT", "_HERMES_CHANNEL_REQUEST_JSON", "AZURE_SIGN_ENDPOINT", "CSC_LINK", "CSC_NAME",
    "WIN_CSC_LINK",
)
# Rewritten in the staged copy; never linked from the live app.
_REWRITTEN = ("app.asar", "app.asar.unpacked", "install-stamp.json", PACKAGING_RECEIPT)


def _skipped(rel: Path) -> bool:
    name = rel.name
    return (
        name.startswith((".staging-", ".dist-")) or name == "__pycache__"
        or name.endswith((".pyc", ".tsbuildinfo", ".log", ".tmp"))
        or ".test." in name or ".spec." in name
        or (len(rel.parts) == 1 and (
            name.endswith(".md")
            or name.startswith(("vitest.", "oxlint.", "playwright."))
            or name == "preview-demo.html"
        ))
    )


def _desktop_files(desktop_dir: Path) -> list[Path]:
    found: list[Path] = []
    for top, dirs, files in os.walk(desktop_dir):
        rel_top = Path(top).relative_to(desktop_dir)
        dirs[:] = sorted(d for d in dirs if not _skipped(rel_top / d)
                         and not (rel_top == Path(".") and d in _COMPILED_OR_UNUSED))
        found.extend(rel_top / f for f in sorted(files) if not _skipped(rel_top / f))
    return found


def _electron_version(desktop_dir: Path) -> Optional[str]:
    try:
        return json.loads((desktop_dir / "node_modules/electron/package.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def packaging_fingerprint(project_root: Path, env: dict) -> Optional[str]:
    """Digest of everything electron-builder reads besides ``dist``; None when patching must not apply."""
    if sys.platform == "darwin" or any(env.get(name) for name in _RELEASE_ENV):
        return None  # macOS bundles are signed whole; release packs always pack in full.
    desktop_dir = project_root / "apps/desktop"
    electron = _electron_version(desktop_dir)
    if electron is None:
        return None
    digest = hashlib.sha256(f"schema={_SCHEMA}\0{sys.platform}\0{platform.machine()}\0electron={electron}\0".encode())
    inputs = [(f"apps/desktop/{rel.as_posix()}", desktop_dir / rel) for rel in _desktop_files(desktop_dir)]
    inputs += [(name, project_root / name) for name in _ROOT_INPUTS]
    for name, path in inputs:
        try:
            data = path.read_bytes()
        except FileNotFoundError:
            data = b"\0missing"
        digest.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    return digest.hexdigest()


def write_packaging_receipt(resources: Path, fingerprint: Optional[str]) -> None:
    """Record what a full pack was built from; no fingerprint, no receipt (the next update packs in full)."""
    receipt = resources / PACKAGING_RECEIPT
    if fingerprint is None:
        receipt.unlink(missing_ok=True)
        return
    receipt.write_text(json.dumps({"schema": _SCHEMA, "fingerprint": fingerprint}), encoding="utf-8")


def _recorded_fingerprint(resources: Path) -> Optional[str]:
    try:
        data = json.loads((resources / PACKAGING_RECEIPT).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data.get("fingerprint") if isinstance(data, dict) and data.get("schema") == _SCHEMA else None


def _link_or_copy(src: Path, dst: Path) -> None:
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def _clone_app(live_root: Path, staged_root: Path) -> None:
    """Every live file except the rewritten ones, hard-linked: nothing below ever writes them in place."""
    resources = live_root / "resources"
    for top, dirs, files in os.walk(live_root):
        here = Path(top)
        if here == resources:
            dirs[:] = [d for d in dirs if d not in _REWRITTEN]
            files = [f for f in files if f not in _REWRITTEN]
        target = staged_root / here.relative_to(live_root)
        target.mkdir(parents=True, exist_ok=True)
        for name in files:
            _link_or_copy(here / name, target / name)


def patch_staged_desktop_app(
    desktop_dir: Path, staging_dir: Path, *, live_executable: Optional[Path], env: dict,
    run: Callable[[list], None],
) -> bool:
    """Build ``staging_dir`` from the live app plus the new ``dist``; False means pack in full.

    ``run`` executes the asar patch command (it raises ``CalledProcessError`` on failure). Any
    failure leaves ``staging_dir`` empty for electron-builder, which packs into it next.
    """
    if live_executable is None:
        return False
    project_root = desktop_dir.parents[1]
    live_root = desktop_dir / "release" / live_executable.relative_to(desktop_dir / "release").parts[0]
    resources = live_root / "resources"
    fingerprint = packaging_fingerprint(project_root, env)
    if fingerprint is None or _recorded_fingerprint(resources) != fingerprint:
        return False
    unpacked = resources / "app.asar.unpacked"
    if not (resources / "app.asar").is_file() or not unpacked.is_dir() or [p.name for p in unpacked.iterdir()] != ["dist"]:
        return False
    node = shutil.which("node", path=env.get("PATH"))
    stamp = desktop_dir / "build/install-stamp.json"
    if node is None or not stamp.is_file():
        return False
    staged_root = staging_dir / live_root.name
    staged_resources = staged_root / "resources"
    try:
        from hermes_cli.update_stage import publish_stage
        publish_stage("Patching the desktop app")
        _clone_app(live_root, staged_root)
        run([node, str(desktop_dir / "scripts/patch-packaged-asar.mjs"),
             "--live-asar", str(resources / "app.asar"), "--dist", str(desktop_dir / "dist"),
             "--out-asar", str(staged_resources / "app.asar"), "--scratch", str(staging_dir)])
        shutil.copy2(stamp, staged_resources / "install-stamp.json")
        write_packaging_receipt(staged_resources, fingerprint)
        from hermes_cli.desktop_update_verify import _verify_packaged_entry

        _verify_packaged_entry(staged_resources)
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"  ⚠ Could not patch the desktop app in place ({exc}); packaging it in full")
        shutil.rmtree(staging_dir, ignore_errors=True)
        staging_dir.mkdir(parents=True, exist_ok=True)
        return False
    return True
