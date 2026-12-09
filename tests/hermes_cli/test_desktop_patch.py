"""An update patches the packaged desktop app when only its bundles changed, and packs in full otherwise.

The asar rewrite itself is covered by apps/desktop/scripts/patch-packaged-asar.test.mjs; here the
command is replaced by a recorder that writes what the script would, so these tests pin the
decision (fingerprint, layout, fallbacks) and the staged tree the swap receives.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from hermes_cli import desktop_patch
from hermes_cli.desktop_patch import (
    PACKAGING_RECEIPT,
    packaging_fingerprint,
    patch_staged_desktop_app,
    write_packaging_receipt,
)

# The fixture is the Linux unpacked layout; macOS bundles are signed whole and always pack in full.
pytestmark = pytest.mark.platforms("linux")


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    """A checkout with a packaged app whose receipt matches the current packaging inputs."""
    root = tmp_path / "checkout"
    desktop = root / "apps/desktop"
    for name, text in {
        "package.json": '{"name":"hermes"}',
        "electron-builder.config.cjs": "module.exports = {}",
        "scripts/after-pack.mjs": "export default () => {}",
        "src/app.tsx": "export {}",
        "electron/main.ts": "export {}",
        "node_modules/electron/package.json": '{"version":"44.0.0"}',
        "build/install-stamp.json": '{"commit":"new"}',
        "dist/index.html": "<script type=module src=./a.js></script>",
    }.items():
        (desktop / name).parent.mkdir(parents=True, exist_ok=True)
        (desktop / name).write_text(text, encoding="utf-8")
    (root / "pnpm-lock.yaml").write_text("lock: 1\n", encoding="utf-8")
    live = desktop / "release/linux-unpacked"
    resources = live / "resources"
    (resources / "app.asar.unpacked/dist").mkdir(parents=True)
    (resources / "app.asar").write_bytes(b"old archive")
    (resources / "app.asar.unpacked/dist/index.html").write_text("old", encoding="utf-8")
    (resources / "install-stamp.json").write_text('{"commit":"old"}', encoding="utf-8")
    (resources / "icon.ico").write_bytes(b"icon")
    (live / "hermes").write_bytes(b"electron binary")
    (live / "locales").mkdir()
    (live / "locales/en-US.pak").write_bytes(b"pak")
    env = {"PATH": os.environ["PATH"]}
    write_packaging_receipt(resources, packaging_fingerprint(root, env))
    return root


def _fake_asar_script(command: list) -> None:
    """What patch-packaged-asar.mjs writes: a new archive and the unpacked dist beside it."""
    out = Path(command[command.index("--out-asar") + 1])
    dist = Path(command[command.index("--dist") + 1])
    out.write_bytes(b"new archive")
    (out.parent / "app.asar.unpacked/dist").mkdir(parents=True)
    (out.parent / "app.asar.unpacked/dist/index.html").write_text((dist / "index.html").read_text())


def _patch(root: Path, monkeypatch, run=_fake_asar_script, env=None) -> tuple[bool, Path, list]:
    desktop = root / "apps/desktop"
    staging = desktop / ".staging-test"
    staging.mkdir(exist_ok=True)
    calls: list = []
    monkeypatch.setattr("hermes_cli.desktop_update_verify._verify_packaged_entry", lambda resources: None)

    def recording_run(command):
        calls.append(command)
        run(command)

    patched = patch_staged_desktop_app(
        desktop, staging, live_executable=desktop / "release/linux-unpacked/hermes",
        env=env or {"PATH": os.environ["PATH"]}, run=recording_run)
    return patched, staging, calls


def test_only_bundles_changed_patches_the_staged_app(checkout, monkeypatch):
    (checkout / "apps/desktop/src/app.tsx").write_text("export const changed = 1", encoding="utf-8")
    (checkout / "apps/desktop/electron/main.ts").write_text("export const changed = 1", encoding="utf-8")

    patched, staging, calls = _patch(checkout, monkeypatch)

    assert patched and len(calls) == 1
    staged = staging / "linux-unpacked"
    live = checkout / "apps/desktop/release/linux-unpacked"
    assert (staged / "resources/app.asar").read_bytes() == b"new archive"
    assert (staged / "resources/app.asar.unpacked/dist/index.html").read_text().startswith("<script")
    assert json.loads((staged / "resources/install-stamp.json").read_text())["commit"] == "new"
    assert (staged / "hermes").read_bytes() == b"electron binary"
    assert (staged / "locales/en-US.pak").read_bytes() == b"pak"
    assert (staged / "resources/icon.ico").read_bytes() == b"icon"
    # The receipt travels with the patched app, so the next update can patch again.
    assert (staged / "resources" / PACKAGING_RECEIPT).read_text() == (live / "resources" / PACKAGING_RECEIPT).read_text()
    # The live app is untouched until the swap.
    assert (live / "resources/app.asar").read_bytes() == b"old archive"
    assert json.loads((live / "resources/install-stamp.json").read_text())["commit"] == "old"


@pytest.mark.parametrize("change", [
    "apps/desktop/package.json",
    "apps/desktop/electron-builder.config.cjs",
    "apps/desktop/scripts/after-pack.mjs",
    "apps/desktop/node_modules/electron/package.json",
    "pnpm-lock.yaml",
])
def test_a_packaging_input_change_packs_in_full(checkout, monkeypatch, change):
    path = checkout / change
    path.write_text(path.read_text().replace("44.0.0", "45.0.0") + "\n", encoding="utf-8")

    patched, staging, calls = _patch(checkout, monkeypatch)

    assert not patched and not calls
    assert list(staging.iterdir()) == []


def test_an_app_packed_without_a_receipt_packs_in_full(checkout, monkeypatch):
    (checkout / "apps/desktop/release/linux-unpacked/resources" / PACKAGING_RECEIPT).unlink()

    assert _patch(checkout, monkeypatch)[0] is False


def test_release_packaging_env_never_patches(checkout, monkeypatch):
    env = {"PATH": os.environ["PATH"], "HERMES_DESKTOP_VARIANT": "bundled"}

    assert packaging_fingerprint(checkout, env) is None
    assert _patch(checkout, monkeypatch, env=env)[0] is False


def test_an_unexpected_unpacked_tree_packs_in_full(checkout, monkeypatch):
    (checkout / "apps/desktop/release/linux-unpacked/resources/app.asar.unpacked/node_modules").mkdir()

    assert _patch(checkout, monkeypatch)[0] is False


def test_a_failed_patch_empties_staging_for_the_full_pack(checkout, monkeypatch):
    def failing(command):
        _fake_asar_script(command)
        raise subprocess.CalledProcessError(3, command)

    patched, staging, calls = _patch(checkout, monkeypatch, run=failing)

    assert not patched and len(calls) == 1
    assert staging.is_dir() and list(staging.iterdir()) == []
    live = checkout / "apps/desktop/release/linux-unpacked"
    assert (live / "resources/app.asar").read_bytes() == b"old archive"
    assert (live / "hermes").read_bytes() == b"electron binary"


def test_a_staged_archive_that_fails_verification_packs_in_full(checkout, monkeypatch):
    desktop = checkout / "apps/desktop"
    staging = desktop / ".staging-test"
    staging.mkdir()

    def broken(resources):
        raise RuntimeError("The updated Desktop archive or main entry is invalid")

    monkeypatch.setattr("hermes_cli.desktop_update_verify._verify_packaged_entry", broken)
    patched = patch_staged_desktop_app(
        desktop, staging, live_executable=desktop / "release/linux-unpacked/hermes",
        env={"PATH": os.environ["PATH"]}, run=_fake_asar_script)

    assert not patched and list(staging.iterdir()) == []


def test_tests_and_docs_are_not_packaging_inputs(checkout):
    env = {"PATH": os.environ["PATH"]}
    before = packaging_fingerprint(checkout, env)
    desktop = checkout / "apps/desktop"
    (desktop / "scripts/after-pack.test.mjs").write_text("test", encoding="utf-8")
    (desktop / "README.md").write_text("docs", encoding="utf-8")
    (desktop / "e2e").mkdir()
    (desktop / "e2e/flow.spec.ts").write_text("e2e", encoding="utf-8")
    (desktop / "tsconfig.tsbuildinfo").write_text('{"program":{}}', encoding="utf-8")
    (desktop / "tsconfig.e2e.tsbuildinfo").write_text('{"program":{}}', encoding="utf-8")
    (desktop / "vitest.config.ts").write_text("export default {}", encoding="utf-8")
    (desktop / "oxlint.config.ts").write_text("export default {}", encoding="utf-8")
    (desktop / "playwright.config.ts").write_text("export default {}", encoding="utf-8")
    (desktop / "oxlint-plugins").mkdir()
    (desktop / "oxlint-plugins/desktop-rules.mjs").write_text("export default {}", encoding="utf-8")

    assert packaging_fingerprint(checkout, env) == before


def test_a_full_pack_records_its_fingerprint_and_the_next_update_patches(checkout, monkeypatch):
    from hermes_cli import main_desktop, source_build

    desktop = checkout / "apps/desktop"
    (desktop / "release/linux-unpacked/resources" / PACKAGING_RECEIPT).unlink()
    commands: list = []

    def fake_custody(_root, command, label, **_kwargs):
        commands.append(label)
        if label == "Packaging the desktop app":  # electron-builder: a fresh app in staging
            staged = Path(command[-1].split("=", 1)[1]) / "linux-unpacked"
            (staged / "resources").mkdir(parents=True)
            (staged / "hermes").write_bytes(b"electron binary")
            (staged / "resources/app.asar").write_bytes(b"packed")
        else:
            _fake_asar_script(command)

    monkeypatch.setattr(source_build, "run_in_custody", fake_custody)
    monkeypatch.setattr("hermes_cli.desktop_update_verify._verify_packaged_entry", lambda resources: None)
    env = {"PATH": os.environ["PATH"]}

    first = desktop / ".staging-1"
    first.mkdir()
    main_desktop._package_desktop_into_staging(desktop, first, pnpm="pnpm", env=env)
    assert commands == ["Packaging the desktop app"]
    receipt = json.loads((first / "linux-unpacked/resources" / PACKAGING_RECEIPT).read_text())
    assert receipt["fingerprint"] == packaging_fingerprint(checkout, env)

    # That pack goes live; the next update changes only app code.
    live = desktop / "release/linux-unpacked"
    (live / "resources" / PACKAGING_RECEIPT).write_text(json.dumps(receipt))
    (desktop / "src/app.tsx").write_text("export const next = 2", encoding="utf-8")
    second = desktop / ".staging-2"
    second.mkdir()
    main_desktop._package_desktop_into_staging(desktop, second, pnpm="pnpm", env=env)
    assert commands == ["Packaging the desktop app", "Patching the desktop app"]
