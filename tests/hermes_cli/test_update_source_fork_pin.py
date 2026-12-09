"""``updates.source: fork`` keeps updates and catalog refreshes on this checkout's own origin."""

import json

import pytest

from hermes_cli import default_plugins, model_catalog, plugin_catalog, source_releases, update_cmd_git
from hermes_cli.update_source import pinned_to_fork, update_source

pytestmark = pytest.mark.fork_update_source


def _write_config(text: str) -> None:
    from hermes_constants import get_hermes_home

    home = get_hermes_home()
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(text, encoding="utf-8")


def _no_git(*args, **kwargs):
    raise AssertionError(f"git ran under the fork pin: {args}")


def test_source_values():
    assert update_source({}) == "fork"  # shipped default
    assert update_source({"updates": {"source": "official"}}) == "official"
    assert update_source({"updates": {"source": " Official "}}) == "official"
    assert update_source({"updates": {"source": "offical"}}) == "fork"  # a typo never reopens the feeds
    assert update_source({"updates": "broken"}) == "fork"


def test_config_yaml_is_read_through_load_config():
    _write_config("updates:\n  source: official\n")
    assert pinned_to_fork() is False
    _write_config("updates:\n  source: fork\n")
    assert pinned_to_fork() is True


def test_upstream_sync_and_fork_push_never_touch_git(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(update_cmd_git, "_git_stdout", _no_git)
    monkeypatch.setattr(update_cmd_git, "_git_ok", _no_git)
    from hermes_cli import update_custody

    monkeypatch.setattr(update_custody, "run_git", _no_git)

    assert update_cmd_git._sync_with_upstream_if_needed(["git"], tmp_path, assume_yes=True) is True
    assert "pinned to your fork" in capsys.readouterr().out
    update_cmd_git._push_synced_fork(["git"], tmp_path)


def test_plugin_catalog_reads_only_the_in_tree_catalog(monkeypatch):
    monkeypatch.setattr(plugin_catalog, "_download_live_catalog",
                        lambda httpx: pytest.fail("live plugin catalog fetched under the fork pin"))
    cache = plugin_catalog._live_cache_path()
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps({"entries": [], "removed": [{"name": "x", "reason": "official kill"}]}),
                     encoding="utf-8")
    sentinel = [object()]
    monkeypatch.setattr(plugin_catalog, "load_catalog", lambda catalog_dir=None: sentinel)

    assert plugin_catalog.fetch_live_catalog(force=True) is None
    assert plugin_catalog.load_catalog_live() is sentinel
    assert plugin_catalog.load_catalog_cached() is sentinel
    assert plugin_catalog.live_removed_list() == []
    assert plugin_catalog.live_cache_signature() == "fork"
    assert default_plugins._live_catalog_unreachable() is False


def test_model_catalog_uses_the_in_tree_manifest(monkeypatch, tmp_path):
    manifest = {"version": 1, "providers": {"openrouter": {"models": [{"id": "fork/model"}]}}}
    path = tmp_path / "model-catalog.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setattr(model_catalog, "_in_tree_manifest_path", lambda: path)
    monkeypatch.setattr(model_catalog, "_in_tree_cache", None)
    fetched: list[str] = []
    monkeypatch.setattr(model_catalog, "_fetch_manifest", lambda url, timeout: fetched.append(url) or None)

    assert model_catalog.get_catalog(force_refresh=True) == manifest
    assert fetched == []

    # A model_catalog.url of the user's own is still honoured.
    _write_config("model_catalog:\n  url: https://example.invalid/catalog.json\n")
    model_catalog.get_catalog(force_refresh=True)
    assert fetched and fetched[0] == "https://example.invalid/catalog.json"


def test_official_preview_channels_are_refused(monkeypatch):
    monkeypatch.setattr(source_releases, "_resolve_channel",
                        lambda name, repo: pytest.fail("official channel record read under the fork pin"))
    with pytest.raises(ValueError, match="pinned to your fork"):
        source_releases.resolve_source_target("pm-preview", repository="ItsmeAlei/hermes")
    target = source_releases.resolve_source_target("main", repository="ItsmeAlei/hermes")
    assert (target.branch, target.repository) == ("main", "ItsmeAlei/hermes")
