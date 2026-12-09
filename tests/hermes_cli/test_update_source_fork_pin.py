"""``updates.source: fork`` keeps updates and catalog refreshes on this checkout's own origin."""

import pytest

from hermes_cli import source_releases, update_cmd_git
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


def test_official_preview_channels_are_refused(monkeypatch):
    monkeypatch.setattr(source_releases, "_resolve_channel",
                        lambda name, repo: pytest.fail("official channel record read under the fork pin"))
    with pytest.raises(ValueError, match="pinned to your fork"):
        source_releases.resolve_source_target("pm-preview", repository="ItsmeAlei/hermes")
    target = source_releases.resolve_source_target("main", repository="ItsmeAlei/hermes")
    assert (target.branch, target.repository) == ("main", "ItsmeAlei/hermes")
